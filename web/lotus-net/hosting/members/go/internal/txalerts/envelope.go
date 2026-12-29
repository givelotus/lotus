package txalerts

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"time"

	"github.com/decred/dcrd/dcrec/secp256k1/v4"
	"github.com/fxamacker/cbor/v2"
	"golang.org/x/crypto/hkdf"
)

// The alert a wallet shows. This is the wording of the original alerts; there
// is one wording for every kind of activity.
const (
	Title = "Lotus wallet activity"
	Body  = "Open Vase to refresh your wallet."
)

// KindWalletActivity is the inbox envelope type of a transaction alert. The
// inbox's other types are 1 payment request, 2 payment receipt and 3 gift
// claimed; wallets ignore types they do not know.
const KindWalletActivity = 4

var detCBOR = func() cbor.EncMode {
	mode, err := cbor.CoreDetEncOptions().EncMode()
	if err != nil {
		panic(err)
	}
	return mode
}()

func timestamp(t time.Time) map[uint64]any {
	return map[uint64]any{0: t.Unix(), 1: 0}
}

// alertPlaintext builds the inbox envelope for one transaction: the same CBOR
// framing as the wallet-to-wallet envelopes in the Vase clients
// (payreq_crypto.dart, rapture-cbor.js). The body uses the existing keys 1
// (note) and 4 (transaction id) and adds 5 for the title.
func alertPlaintext(txid string, id [16]byte, created, expires time.Time) ([]byte, error) {
	rawTxID, err := hex.DecodeString(txid)
	if err != nil || len(rawTxID) != 32 {
		return nil, errors.New("txalerts: transaction id must be 64 hex characters")
	}
	inner, err := detCBOR.Marshal(map[uint64]any{
		0: id[:],
		1: timestamp(created),
		2: timestamp(expires),
		5: map[uint64]any{1: Body, 4: rawTxID, 5: Title},
	})
	if err != nil {
		return nil, err
	}
	return detCBOR.Marshal(map[uint64]any{0: KindWalletActivity, 1: 1, 2: 1, 3: inner})
}

// seal encrypts plaintext to a wallet's x-only inbox key exactly as the Vase
// clients encrypt inbox envelopes, so the wallet's existing decryption reads
// it: ECDH on secp256k1 with a fresh key, HKDF-SHA256, AES-256-GCM, laid out as
// 0x01 || ephemeral public key (33) || nonce (12) || ciphertext and tag.
func seal(pubkeyXOnly string, plaintext []byte, random io.Reader) ([]byte, error) {
	xonly, err := hex.DecodeString(pubkeyXOnly)
	if err != nil || len(xonly) != 32 {
		return nil, errors.New("txalerts: inbox key must be 64 hex characters")
	}
	recipient, err := secp256k1.ParsePubKey(append([]byte{secp256k1.PubKeyFormatCompressedEven}, xonly...))
	if err != nil {
		return nil, errors.New("txalerts: inbox key is not a valid public key")
	}
	var seed [32]byte
	var ephemeral *secp256k1.PrivateKey
	for ephemeral == nil {
		if _, err := io.ReadFull(random, seed[:]); err != nil {
			return nil, err
		}
		var scalar secp256k1.ModNScalar
		if overflow := scalar.SetBytes(&seed); overflow == 0 && !scalar.IsZero() {
			ephemeral = secp256k1.NewPrivateKey(&scalar)
		}
	}
	ephemeralPub := ephemeral.PubKey().SerializeCompressed()
	shared := secp256k1.GenerateSharedSecret(ephemeral, recipient)
	key := make([]byte, 32)
	info := []byte("lotus/payreq/v1:ecies-aes256gcm:" + pubkeyXOnly)
	if _, err := io.ReadFull(hkdf.New(sha256.New, shared, ephemeralPub, info), key); err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(random, nonce); err != nil {
		return nil, err
	}
	header := append([]byte{1}, ephemeralPub...)
	aad := append(append([]byte{}, header...), xonly...)
	return gcm.Seal(append(header, nonce...), nonce, plaintext, aad), nil
}

// Seal returns the encrypted alert for txid, readable only by the wallet that
// holds the inbox key.
func Seal(pubkeyXOnly, txid string, created, expires time.Time) ([]byte, error) {
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return nil, err
	}
	plaintext, err := alertPlaintext(txid, id, created, expires)
	if err != nil {
		return nil, err
	}
	return seal(pubkeyXOnly, plaintext, rand.Reader)
}
