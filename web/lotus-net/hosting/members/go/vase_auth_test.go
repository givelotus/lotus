package main

import (
	"crypto/sha256"
	"encoding/hex"
	"math/big"
	"testing"
)

// signBIP340TestHelper implements deterministic BIP-340 signing for unit tests
// (with aux = 32 zero bytes). Production code only verifies signatures.
func signBIP340TestHelper(skBytes [32]byte, msg32 [32]byte) ([32]byte, [64]byte) {
	d0 := new(big.Int).SetBytes(skBytes[:])
	G := secpPoint{x: secpGx, y: secpGy}
	P := secpScalarMul(G, d0)
	d := new(big.Int).Set(d0)
	if P.y.Bit(0) != 0 {
		d.Sub(secpN, d)
	}
	var pubkey [32]byte
	P.x.FillBytes(pubkey[:])

	var aux [32]byte
	tHash := bip340TaggedHash("BIP0340/aux", aux[:])
	var dBytes [32]byte
	d.FillBytes(dBytes[:])
	var t [32]byte
	for i := 0; i < 32; i++ {
		t[i] = dBytes[i] ^ tHash[i]
	}
	randHash := bip340TaggedHash("BIP0340/nonce", t[:], pubkey[:], msg32[:])
	k0 := new(big.Int).SetBytes(randHash[:])
	k0.Mod(k0, secpN)
	R := secpScalarMul(G, k0)
	k := new(big.Int).Set(k0)
	if R.y.Bit(0) != 0 {
		k.Sub(secpN, k)
	}
	var rxBytes [32]byte
	R.x.FillBytes(rxBytes[:])

	eHash := bip340TaggedHash("BIP0340/challenge", rxBytes[:], pubkey[:], msg32[:])
	e := new(big.Int).SetBytes(eHash[:])
	e.Mod(e, secpN)

	// s = (k + e * d) mod n
	s := new(big.Int).Mul(e, d)
	s.Add(s, k)
	s.Mod(s, secpN)

	var sig [64]byte
	copy(sig[:32], rxBytes[:])
	s.FillBytes(sig[32:])
	return pubkey, sig
}

func TestVerifyBIP340OfficialVector0(t *testing.T) {
	// Official BIP-340 test vector 0 (index 0 from bip-0340/test-vectors.csv)
	pubHex := "F9308A019258C31049344F85F89D5229B531C845836F99B08601F113BCE036F9"
	msgHex := "0000000000000000000000000000000000000000000000000000000000000000"
	sigHex := "E907831F80848D1069A5371B402410364BDF1C5F8307B0084C55F1CE2DCA821525F66A4A85EA8B71E482A74F382D2CE5EBEEE8FDB2172F477DF4900D310536C0"

	pubSlice, _ := hex.DecodeString(pubHex)
	msgSlice, _ := hex.DecodeString(msgHex)
	sigSlice, _ := hex.DecodeString(sigHex)

	var pub, msg [32]byte
	var sig [64]byte
	copy(pub[:], pubSlice)
	copy(msg[:], msgSlice)
	copy(sig[:], sigSlice)

	if !verifyBIP340(pub, msg, sig) {
		t.Fatal("expected official BIP-340 vector 0 to verify")
	}

	// Flip one bit in signature -> must fail
	sig[63] ^= 0x01
	if verifyBIP340(pub, msg, sig) {
		t.Fatal("expected tampered signature to fail verification")
	}
}

func TestVaseAuthChallengeDigestAndRoundTrip(t *testing.T) {
	origin := "https://lotus.net"
	nonce := "0123456789abcdef0123456789abcdef"
	issuedAt := "2026-12-08T08:00:00Z"
	expiresAt := "2026-12-08T08:05:00Z"
	action := "login"

	canonical := canonicalVaseAuthChallenge(origin, nonce, issuedAt, expiresAt, action)
	wantCanonical := "browser-connect-auth/1\norigin:https://lotus.net\nnonce:0123456789abcdef0123456789abcdef\nissuedAt:2026-12-08T08:00:00Z\nexpiresAt:2026-12-08T08:05:00Z\naction:login"
	if canonical != wantCanonical {
		t.Fatalf("canonical mismatch:\ngot:  %q\nwant: %q", canonical, wantCanonical)
	}

	// Verify exact tagged hash formula: SHA256(SHA256(tag) || SHA256(tag) || canonical)
	tagHash := sha256.Sum256([]byte("browser-connect-auth/1"))
	h := sha256.New()
	h.Write(tagHash[:])
	h.Write(tagHash[:])
	h.Write([]byte(canonical))
	var wantDigest [32]byte
	copy(wantDigest[:], h.Sum(nil))

	digest := vaseAuthChallengeDigest(origin, nonce, issuedAt, expiresAt, action)
	if digest != wantDigest {
		t.Fatalf("digest mismatch: got %x want %x", digest, wantDigest)
	}

	// Round-trip sign and verify
	sk := sha256.Sum256([]byte("test-slip13-citizens-key"))
	pub, sig := signBIP340TestHelper(sk, digest)
	if !verifyBIP340(pub, digest, sig) {
		t.Fatal("expected valid browser-connect-auth/1 signature to verify")
	}

	// Origin binding: signature for https://lotus.net must NOT verify for https://evil.example
	evilDigest := vaseAuthChallengeDigest("https://evil.example", nonce, issuedAt, expiresAt, action)
	if verifyBIP340(pub, evilDigest, sig) {
		t.Fatal("expected cross-origin signature replay to fail")
	}

	// Nonce binding: signature for one nonce must NOT verify for another
	otherNonceDigest := vaseAuthChallengeDigest(origin, "fedcba9876543210fedcba9876543210", issuedAt, expiresAt, action)
	if verifyBIP340(pub, otherNonceDigest, sig) {
		t.Fatal("expected different-nonce replay to fail")
	}
}

func TestVaseAuthPasswordlessMarkerRejectedByPasswordAuth(t *testing.T) {
	if matchesPassword("any-password-1234", vasePasswordlessMarker) {
		t.Fatal("passwordless Vase account marker must never match password auth")
	}
}
