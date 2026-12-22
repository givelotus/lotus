package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"math/big"
	"testing"
	"time"

	"github.com/givelotus/lotus/sdk/go/browserconnect"
)

var (
	testSecpP, _  = new(big.Int).SetString("FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F", 16)
	testSecpN, _  = new(big.Int).SetString("FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141", 16)
	testSecpGx, _ = new(big.Int).SetString("79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798", 16)
	testSecpGy, _ = new(big.Int).SetString("483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8", 16)
	testBigTwo    = big.NewInt(2)
	testBigThree  = big.NewInt(3)
)

type testSecpPoint struct {
	x, y *big.Int
	inf  bool
}

func testSecpAdd(p1, p2 testSecpPoint) testSecpPoint {
	if p1.inf {
		return p2
	}
	if p2.inf {
		return p1
	}
	if p1.x.Cmp(p2.x) == 0 {
		if p1.y.Cmp(p2.y) != 0 || p1.y.Sign() == 0 {
			return testSecpPoint{inf: true}
		}
		num := new(big.Int).Mul(p1.x, p1.x)
		num.Mod(num, testSecpP)
		num.Mul(num, testBigThree)
		num.Mod(num, testSecpP)
		den := new(big.Int).Mul(p1.y, testBigTwo)
		den.Mod(den, testSecpP)
		denInv := new(big.Int).ModInverse(den, testSecpP)
		if denInv == nil {
			return testSecpPoint{inf: true}
		}
		lam := new(big.Int).Mul(num, denInv)
		lam.Mod(lam, testSecpP)
		rx := new(big.Int).Mul(lam, lam)
		rx.Sub(rx, new(big.Int).Mul(testBigTwo, p1.x))
		rx.Mod(rx, testSecpP)
		ry := new(big.Int).Sub(p1.x, rx)
		ry.Mul(lam, ry)
		ry.Sub(ry, p1.y)
		ry.Mod(ry, testSecpP)
		return testSecpPoint{x: rx, y: ry}
	}
	num := new(big.Int).Sub(p2.y, p1.y)
	num.Mod(num, testSecpP)
	den := new(big.Int).Sub(p2.x, p1.x)
	den.Mod(den, testSecpP)
	denInv := new(big.Int).ModInverse(den, testSecpP)
	if denInv == nil {
		return testSecpPoint{inf: true}
	}
	lam := new(big.Int).Mul(num, denInv)
	lam.Mod(lam, testSecpP)
	rx := new(big.Int).Mul(lam, lam)
	rx.Sub(rx, p1.x)
	rx.Sub(rx, p2.x)
	rx.Mod(rx, testSecpP)
	ry := new(big.Int).Sub(p1.x, rx)
	ry.Mul(lam, ry)
	ry.Sub(ry, p1.y)
	ry.Mod(ry, testSecpP)
	return testSecpPoint{x: rx, y: ry}
}

func testSecpScalarMul(p testSecpPoint, k *big.Int) testSecpPoint {
	res := testSecpPoint{inf: true}
	addend := p
	for i := 0; i < k.BitLen(); i++ {
		if k.Bit(i) == 1 {
			res = testSecpAdd(res, addend)
		}
		addend = testSecpAdd(addend, addend)
	}
	return res
}

// signBIP340TestHelper implements deterministic BIP-340 signing for unit tests
// (with aux = 32 zero bytes). Production code only verifies signatures via sdk/go/browserconnect.
func signBIP340TestHelper(skBytes [32]byte, msg32 [32]byte) ([32]byte, [64]byte) {
	d0 := new(big.Int).SetBytes(skBytes[:])
	G := testSecpPoint{x: testSecpGx, y: testSecpGy}
	P := testSecpScalarMul(G, d0)
	d := new(big.Int).Set(d0)
	if P.y.Bit(0) != 0 {
		d.Sub(testSecpN, d)
	}
	var pubkey [32]byte
	P.x.FillBytes(pubkey[:])

	var aux [32]byte
	tHash := browserconnect.TaggedHash("BIP0340/aux", aux[:])
	var dBytes [32]byte
	d.FillBytes(dBytes[:])
	var t [32]byte
	for i := 0; i < 32; i++ {
		t[i] = dBytes[i] ^ tHash[i]
	}
	randHash := browserconnect.TaggedHash("BIP0340/nonce", t[:], pubkey[:], msg32[:])
	k0 := new(big.Int).SetBytes(randHash[:])
	k0.Mod(k0, testSecpN)
	R := testSecpScalarMul(G, k0)
	k := new(big.Int).Set(k0)
	if R.y.Bit(0) != 0 {
		k.Sub(testSecpN, k)
	}
	var rxBytes [32]byte
	R.x.FillBytes(rxBytes[:])

	eHash := browserconnect.TaggedHash("BIP0340/challenge", rxBytes[:], pubkey[:], msg32[:])
	e := new(big.Int).SetBytes(eHash[:])
	e.Mod(e, testSecpN)

	s := new(big.Int).Mul(e, d)
	s.Add(s, k)
	s.Mod(s, testSecpN)

	var sig [64]byte
	copy(sig[:32], rxBytes[:])
	s.FillBytes(sig[32:])
	return pubkey, sig
}

func TestVaseAuthPasswordlessMarkerRejectedByPasswordAuth(t *testing.T) {
	if matchesPassword("any-password-1234", vasePasswordlessMarker) {
		t.Fatal("passwordless Vase account marker must never match password auth")
	}
}

func TestBrowserConnectAuthGoldenVectorsViaSDK(t *testing.T) {
	vectors := []struct {
		name          string
		origin        string
		nonce         string
		issuedAt      string
		expiresAt     string
		action        string
		wantPrivHex   string
		wantPubHex    string
		wantDigestHex string
		wantSigHex    string
	}{
		{
			name:          "Vector 1 (64-byte BIP-39)",
			origin:        "https://lotus.net",
			nonce:         "0123456789abcdef0123456789abcdef",
			issuedAt:      "2026-12-08T00:00:00Z",
			expiresAt:     "2026-12-08T00:05:00Z",
			action:        "login",
			wantPrivHex:   "6e9935fdabc0e86ef493979b3466a0e68c3ee8b1625bf84b4e985c512c7c8919",
			wantPubHex:    "879b1e70626977cf301ad180701d88b6a93e6bc23ba9ee3cb578b262fb5a931a",
			wantDigestHex: "f4cabba396ba0e43a446965cbb6cdc69135b6097125502bcd9fc6034395a0978",
			wantSigHex:    "c065e3f7d2b1dda7d0fa10f6f6d4a877610dd25233b9e6303ac8e89af660b5c86b1f691b14be533f029bd184cea9cc661cf927fc0626d799aa5cf9f59eab5d2f",
		},
		{
			name:          "Vector 2 (32-byte root32)",
			origin:        "https://example.org",
			nonce:         "r0ot32_Test-Nonce_0123456789abcdef012345678",
			issuedAt:      "2026-12-08T00:00:00Z",
			expiresAt:     "2026-12-08T00:05:00Z",
			action:        "login",
			wantPrivHex:   "5625fa4f6c532fba755a3013e48ad20c37804f5e09d65de555b2ad6d52976903",
			wantPubHex:    "afbbb2a2f08df17c870ca2ad8edea6e0a7c6a5b1c0cda94b588dbb7534bc7d8e",
			wantDigestHex: "dea092c32ade201e1d0406e345bfa4e358c9230e7a45a3d97f48e9d19eda51e6",
			wantSigHex:    "b48f6341eb49ee75b823f36ed396cc4e0695b313c7f272016bd460f063405f726992242034ba8bd8570db3678411ff6d6fed06fad16be6962e999b9f043f5ce3",
		},
	}

	now := time.Date(2026, 12, 8, 0, 2, 0, 0, time.UTC)
	for _, vec := range vectors {
		t.Run(vec.name, func(t *testing.T) {
			digest, err := browserconnect.ChallengeDigest(vec.origin, vec.nonce, vec.issuedAt, vec.expiresAt, vec.action, false)
			if err != nil {
				t.Fatalf("ChallengeDigest: %v", err)
			}
			if got := hex.EncodeToString(digest[:]); got != vec.wantDigestHex {
				t.Fatalf("digest mismatch: got %s want %s", got, vec.wantDigestHex)
			}

			rawJSON, _ := json.Marshal(map[string]any{
				"scheme":    browserconnect.AuthScheme,
				"pubkey":    vec.wantPubHex,
				"signature": vec.wantSigHex,
				"origin":    vec.origin,
				"nonce":     vec.nonce,
				"issuedAt":  vec.issuedAt,
				"expiresAt": vec.expiresAt,
				"action":    vec.action,
			})
			verified, err := browserconnect.VerifyAuth(rawJSON, browserconnect.VerifyAuthOptions{
				ExpectedOrigin: vec.origin,
				ExpectedNonce:  vec.nonce,
				ExpectedAction: vec.action,
				Now:            now,
			})
			if err != nil {
				t.Fatalf("VerifyAuth failed: %v", err)
			}
			if verified.Pubkey != vec.wantPubHex || verified.DigestHex != vec.wantDigestHex {
				t.Fatalf("unexpected verified payload: %+v", verified)
			}

			// Independently reproduce deterministic zero-aux signature
			privSlice, _ := hex.DecodeString(vec.wantPrivHex)
			var sk [32]byte
			copy(sk[:], privSlice)
			gotPub, gotSig := signBIP340TestHelper(sk, digest)
			if hex.EncodeToString(gotPub[:]) != vec.wantPubHex {
				t.Fatalf("derived pubkey mismatch: got %x want %s", gotPub, vec.wantPubHex)
			}
			if hex.EncodeToString(gotSig[:]) != vec.wantSigHex {
				t.Fatalf("signature mismatch: got %x want %s", gotSig, vec.wantSigHex)
			}
		})
	}
}

func TestVaseAuthRoundTripHelper(t *testing.T) {
	origin := "https://lotus.net"
	nonce := "0123456789abcdef0123456789abcdef"
	issuedAt := "2026-12-08T08:00:00Z"
	expiresAt := "2026-12-08T08:05:00Z"
	digest, err := browserconnect.ChallengeDigest(origin, nonce, issuedAt, expiresAt, "login", false)
	if err != nil {
		t.Fatalf("ChallengeDigest: %v", err)
	}
	sk := sha256.Sum256([]byte("test-slip13-citizens-key"))
	pub, sig := signBIP340TestHelper(sk, digest)
	if !browserconnect.VerifyBIP340(pub, digest, sig) {
		t.Fatal("expected valid BIP-340 signature to verify")
	}
}
