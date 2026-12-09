package bip340

import (
	"crypto/sha256"
	"encoding/hex"
	"testing"
)

func TestBIP340OfficialVector0(t *testing.T) {
	// Official BIP-340 test vector 0
	privHex := "0000000000000000000000000000000000000000000000000000000000000003"
	pubHex := "f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9"
	auxHex := "0000000000000000000000000000000000000000000000000000000000000000"
	msgHex := "0000000000000000000000000000000000000000000000000000000000000000"
	sigHex := "e907831f80848d1069a5371b402410364bdf1c5f8307b0084c55f1ce2dca821525f66a4a85ea8b71e482a74f382d2ce5ebeee8fdb2172f477df4900d310536c0"

	var priv, aux, msg [32]byte
	mustHex := func(dst []byte, s string) {
		b, err := hex.DecodeString(s)
		if err != nil {
			t.Fatal(err)
		}
		copy(dst, b)
	}
	mustHex(priv[:], privHex)
	mustHex(aux[:], auxHex)
	mustHex(msg[:], msgHex)

	pk, sig, err := Sign(priv, msg, aux)
	if err != nil {
		t.Fatalf("Sign failed: %v", err)
	}
	if hex.EncodeToString(pk[:]) != pubHex {
		t.Fatalf("pubkey mismatch: got %x want %s", pk, pubHex)
	}
	if hex.EncodeToString(sig[:]) != sigHex {
		t.Fatalf("sig mismatch: got %x want %s", sig, sigHex)
	}
	if !VerifyHex(pubHex, msg, sigHex) {
		t.Fatal("VerifyHex rejected official BIP-340 vector 0")
	}

	// Mutating message must fail verification.
	badMsg := msg
	badMsg[0] ^= 0x01
	if VerifyHex(pubHex, badMsg, sigHex) {
		t.Fatal("VerifyHex accepted mutated message")
	}
}

func TestTopicHashAndPubkeyValidation(t *testing.T) {
	pubHex := "f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9"
	if !ValidXOnlyPubkeyHex(pubHex) {
		t.Fatal("expected valid x-only pubkey")
	}
	if ValidXOnlyPubkeyHex("not-a-pubkey") {
		t.Fatal("expected invalid pubkey")
	}
	want := sha256.Sum256([]byte("payreq:" + pubHex))
	if got := TopicHash("payreq", pubHex); got != hex.EncodeToString(want[:]) {
		t.Fatalf("TopicHash mismatch: got %s want %x", got, want)
	}
}
