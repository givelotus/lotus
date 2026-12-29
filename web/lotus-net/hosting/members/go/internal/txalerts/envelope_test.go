package txalerts

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"strings"
	"testing"
	"time"

	"github.com/decred/dcrd/dcrec/secp256k1/v4"
	"github.com/fxamacker/cbor/v2"
	"golang.org/x/crypto/hkdf"
)

// testWallet returns a wallet inbox secret key and its x-only public key.
func testWallet(seed byte) (*secp256k1.PrivateKey, string) {
	key := secp256k1.PrivKeyFromBytes(bytes.Repeat([]byte{seed}, 32))
	return key, hex.EncodeToString(key.PubKey().SerializeCompressed()[1:])
}

// open decrypts an inbox blob the way the wallet does.
func open(t *testing.T, key *secp256k1.PrivateKey, pubkey string, blob []byte) []byte {
	t.Helper()
	if len(blob) < 62 || blob[0] != 1 {
		t.Fatalf("malformed blob of %d bytes", len(blob))
	}
	ephemeral, err := secp256k1.ParsePubKey(blob[1:34])
	if err != nil {
		t.Fatal(err)
	}
	aesKey := make([]byte, 32)
	kdf := hkdf.New(sha256.New, secp256k1.GenerateSharedSecret(key, ephemeral), blob[1:34], []byte("lotus/payreq/v1:ecies-aes256gcm:"+pubkey))
	if _, err := io.ReadFull(kdf, aesKey); err != nil {
		t.Fatal(err)
	}
	block, _ := aes.NewCipher(aesKey)
	gcm, _ := cipher.NewGCM(block)
	xonly, _ := hex.DecodeString(pubkey)
	plaintext, err := gcm.Open(nil, blob[34:46], blob[46:], append(append([]byte{}, blob[:34]...), xonly...))
	if err != nil {
		t.Fatalf("wallet could not decrypt the alert: %v", err)
	}
	return plaintext
}

type alertEnvelope struct {
	Type      uint64 `cbor:"0,keyasint"`
	Schema    uint64 `cbor:"1,keyasint"`
	MinReader uint64 `cbor:"2,keyasint"`
	Inner     []byte `cbor:"3,keyasint"`
}

type alertInner struct {
	ID      []byte           `cbor:"0,keyasint"`
	Created map[uint64]int64 `cbor:"1,keyasint"`
	Expires map[uint64]int64 `cbor:"2,keyasint"`
	Body    struct {
		Note  string `cbor:"1,keyasint"`
		TxID  []byte `cbor:"4,keyasint"`
		Title string `cbor:"5,keyasint"`
	} `cbor:"5,keyasint"`
}

func decodeAlert(t *testing.T, plaintext []byte) (alertEnvelope, alertInner) {
	t.Helper()
	var outer alertEnvelope
	var inner alertInner
	if err := cbor.Unmarshal(plaintext, &outer); err != nil {
		t.Fatal(err)
	}
	if err := cbor.Unmarshal(outer.Inner, &inner); err != nil {
		t.Fatal(err)
	}
	return outer, inner
}

// vector is shared with the Vase client: its inbox decryption must read what
// this server writes (wallets/vase/vase-client/test/tx_alert_envelope_test.dart).
const (
	vectorTxID = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff"
	vectorBlob = "01034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa2222222222222222222222224f528eaf2b9e4ae99356c9a1bd3af2ac8d6f6c262ee43d4bb3cc027f958b5b26f812d97772b2f1d631d173eb39112775450bf6832cb191f336629f56c44e8ed7fe458c5bd7338c45a500c3dc3f35e29f8baf95e09cfe7bfd9cc44ea1ea6d95d2b2c6aad09004290848d5e04e1719247c119f29c1b4e7698f52f71015de561ca94190e4529cf13a9973eff67ea5c3a17b1e3f50e37779c2d2e7dfb652baf6043293"
)

func TestSealMatchesTheWalletInboxFormat(t *testing.T) {
	key, pubkey := testWallet(0x07)
	created := time.Unix(1797800000, 0)
	plaintext, err := alertPlaintext(vectorTxID, [16]byte{0xa1, 0xa2, 0xa3, 0xa4}, created, created.Add(Horizon))
	if err != nil {
		t.Fatal(err)
	}
	random := append(bytes.Repeat([]byte{0x11}, 32), bytes.Repeat([]byte{0x22}, 12)...)
	blob, err := seal(pubkey, plaintext, bytes.NewReader(random))
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(blob); got != vectorBlob {
		t.Fatalf("the shared vector changed; update it here and in the Vase client test:\n%s", got)
	}

	outer, inner := decodeAlert(t, open(t, key, pubkey, blob))
	if outer.Type != KindWalletActivity || outer.Schema != 1 || outer.MinReader != 1 {
		t.Fatalf("envelope header = %+v", outer)
	}
	if inner.Body.Title != "Lotus wallet activity" || inner.Body.Note != "Open Vase to refresh your wallet." {
		t.Fatalf("alert text = %q / %q", inner.Body.Title, inner.Body.Note)
	}
	if hex.EncodeToString(inner.Body.TxID) != vectorTxID || len(inner.ID) != 16 {
		t.Fatalf("alert body = %+v", inner)
	}
	if inner.Created[0] != created.Unix() || inner.Expires[0] != created.Add(Horizon).Unix() {
		t.Fatalf("alert times = %v .. %v", inner.Created, inner.Expires)
	}
}

func TestSealHidesTheAlertAndRejectsBadInput(t *testing.T) {
	_, pubkey := testWallet(0x07)
	now := time.Unix(1797800000, 0)
	first, err := Seal(pubkey, vectorTxID, now, now.Add(Horizon))
	if err != nil {
		t.Fatal(err)
	}
	second, err := Seal(pubkey, vectorTxID, now, now.Add(Horizon))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(first, second) {
		t.Fatal("two alerts for the same transaction encrypted to the same bytes")
	}
	rawTxID, _ := hex.DecodeString(vectorTxID)
	for _, clear := range [][]byte{[]byte(Title), []byte(Body), rawTxID} {
		if bytes.Contains(first, clear) {
			t.Fatalf("ciphertext contains %q in the clear", clear)
		}
	}

	for name, call := range map[string]func() ([]byte, error){
		"short key":      func() ([]byte, error) { return Seal("abcd", vectorTxID, now, now) },
		"key off curve":  func() ([]byte, error) { return Seal(strings.Repeat("0", 64), vectorTxID, now, now) },
		"short txid":     func() ([]byte, error) { return Seal(pubkey, "abcd", now, now) },
		"non-hex txid":   func() ([]byte, error) { return Seal(pubkey, strings.Repeat("z", 64), now, now) },
		"exhausted rand": func() ([]byte, error) { return seal(pubkey, []byte("x"), bytes.NewReader(nil)) },
	} {
		if _, err := call(); err == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
}
