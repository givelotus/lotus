package bip340

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"math/big"
	"regexp"
	"strings"
)

// secp256k1 curve parameters for BIP-340 Schnorr signatures.
var (
	secpP, _  = new(big.Int).SetString("FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F", 16)
	secpN, _  = new(big.Int).SetString("FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141", 16)
	secpGx, _ = new(big.Int).SetString("79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798", 16)
	secpGy, _ = new(big.Int).SetString("483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8", 16)
	secpExp   = new(big.Int).Rsh(new(big.Int).Add(secpP, big.NewInt(1)), 2) // (p + 1) / 4
	bigTwo    = big.NewInt(2)
	bigThree  = big.NewInt(3)
	bigSeven  = big.NewInt(7)

	hex64Re  = regexp.MustCompile(`^[0-9a-f]{64}$`)
	hex128Re = regexp.MustCompile(`^[0-9a-f]{128}$`)
)

type point struct {
	x, y *big.Int
	inf  bool
}

func pointAdd(p1, p2 point) point {
	if p1.inf {
		return p2
	}
	if p2.inf {
		return p1
	}
	if p1.x.Cmp(p2.x) == 0 {
		if p1.y.Cmp(p2.y) != 0 || p1.y.Sign() == 0 {
			return point{inf: true}
		}
		// Point doubling: lambda = (3 * x1^2) / (2 * y1) mod p
		num := new(big.Int).Mul(p1.x, p1.x)
		num.Mod(num, secpP)
		num.Mul(num, bigThree)
		num.Mod(num, secpP)
		den := new(big.Int).Mul(p1.y, bigTwo)
		den.Mod(den, secpP)
		denInv := new(big.Int).ModInverse(den, secpP)
		if denInv == nil {
			return point{inf: true}
		}
		lam := new(big.Int).Mul(num, denInv)
		lam.Mod(lam, secpP)
		rx := new(big.Int).Mul(lam, lam)
		rx.Sub(rx, new(big.Int).Mul(bigTwo, p1.x))
		rx.Mod(rx, secpP)
		ry := new(big.Int).Sub(p1.x, rx)
		ry.Mul(lam, ry)
		ry.Sub(ry, p1.y)
		ry.Mod(ry, secpP)
		return point{x: rx, y: ry}
	}
	// Point addition: lambda = (y2 - y1) / (x2 - x1) mod p
	num := new(big.Int).Sub(p2.y, p1.y)
	num.Mod(num, secpP)
	den := new(big.Int).Sub(p2.x, p1.x)
	den.Mod(den, secpP)
	denInv := new(big.Int).ModInverse(den, secpP)
	if denInv == nil {
		return point{inf: true}
	}
	lam := new(big.Int).Mul(num, denInv)
	lam.Mod(lam, secpP)
	rx := new(big.Int).Mul(lam, lam)
	rx.Sub(rx, p1.x)
	rx.Sub(rx, p2.x)
	rx.Mod(rx, secpP)
	ry := new(big.Int).Sub(p1.x, rx)
	ry.Mul(lam, ry)
	ry.Sub(ry, p1.y)
	ry.Mod(ry, secpP)
	return point{x: rx, y: ry}
}

func scalarMul(p point, k *big.Int) point {
	res := point{inf: true}
	addend := p
	for i := 0; i < k.BitLen(); i++ {
		if k.Bit(i) == 1 {
			res = pointAdd(res, addend)
		}
		addend = pointAdd(addend, addend)
	}
	return res
}

func liftX(x *big.Int) (point, bool) {
	if x.Sign() < 0 || x.Cmp(secpP) >= 0 {
		return point{inf: true}, false
	}
	c := new(big.Int).Exp(x, bigThree, secpP)
	c.Add(c, bigSeven)
	c.Mod(c, secpP)
	y := new(big.Int).Exp(c, secpExp, secpP)
	check := new(big.Int).Mul(y, y)
	check.Mod(check, secpP)
	if check.Cmp(c) != 0 {
		return point{inf: true}, false
	}
	if y.Bit(0) != 0 {
		y.Sub(secpP, y)
	}
	return point{x: new(big.Int).Set(x), y: y}, true
}

func TaggedHash(tag string, parts ...[]byte) [32]byte {
	tagHash := sha256.Sum256([]byte(tag))
	h := sha256.New()
	h.Write(tagHash[:])
	h.Write(tagHash[:])
	for _, part := range parts {
		h.Write(part)
	}
	var out [32]byte
	copy(out[:], h.Sum(nil))
	return out
}

// ValidXOnlyPubkeyHex reports whether s is a 64-char lowercase hex x-only secp256k1 public key
// that lifts onto the curve.
func ValidXOnlyPubkeyHex(s string) bool {
	if !hex64Re.MatchString(s) {
		return false
	}
	raw, err := hex.DecodeString(s)
	if err != nil || len(raw) != 32 {
		return false
	}
	_, ok := liftX(new(big.Int).SetBytes(raw))
	return ok
}

// TopicHash computes sha256(prefix + ":" + lowercase(pubkeyXOnly)) as lowercase 64-hex.
func TopicHash(prefix, pubkeyXOnly string) string {
	sum := sha256.Sum256([]byte(prefix + ":" + strings.ToLower(pubkeyXOnly)))
	return hex.EncodeToString(sum[:])
}

// Verify verifies a 64-byte BIP-340 Schnorr signature against a 32-byte x-only
// secp256k1 public key and a 32-byte message digest.
func Verify(pubkey [32]byte, msg32 [32]byte, sig [64]byte) bool {
	px := new(big.Int).SetBytes(pubkey[:])
	P, ok := liftX(px)
	if !ok {
		return false
	}
	r := new(big.Int).SetBytes(sig[:32])
	s := new(big.Int).SetBytes(sig[32:])
	if r.Cmp(secpP) >= 0 || s.Cmp(secpN) >= 0 {
		return false
	}
	eHash := TaggedHash("BIP0340/challenge", sig[:32], pubkey[:], msg32[:])
	e := new(big.Int).SetBytes(eHash[:])
	e.Mod(e, secpN)

	G := point{x: secpGx, y: secpGy}
	sG := scalarMul(G, s)
	negE := new(big.Int).Sub(secpN, e)
	negE.Mod(negE, secpN)
	negEP := scalarMul(P, negE)
	R := pointAdd(sG, negEP)
	if R.inf || R.y.Bit(0) != 0 || R.x.Cmp(r) != 0 {
		return false
	}
	return true
}

// VerifyHex verifies a lowercase 128-hex BIP-340 Schnorr signature against a
// lowercase 64-hex x-only public key and a 32-byte message digest.
func VerifyHex(pubkeyHex string, msg32 [32]byte, sigHex string) bool {
	if !hex64Re.MatchString(pubkeyHex) || !hex128Re.MatchString(sigHex) {
		return false
	}
	pkBytes, err := hex.DecodeString(pubkeyHex)
	if err != nil || len(pkBytes) != 32 {
		return false
	}
	sigBytes, err := hex.DecodeString(sigHex)
	if err != nil || len(sigBytes) != 64 {
		return false
	}
	var pk [32]byte
	var sig [64]byte
	copy(pk[:], pkBytes)
	copy(sig[:], sigBytes)
	return Verify(pk, msg32, sig)
}

func pad32(n *big.Int) [32]byte {
	var out [32]byte
	b := n.Bytes()
	copy(out[32-len(b):], b)
	return out
}

// Sign produces a BIP-340 Schnorr signature for a 32-byte private key, 32-byte message,
// and 32-byte auxiliary randomness, returning (xOnlyPubkey, signature).
func Sign(privKey [32]byte, msg32 [32]byte, auxRand [32]byte) ([32]byte, [64]byte, error) {
	var zeroPK [32]byte
	var zeroSig [64]byte

	d0 := new(big.Int).SetBytes(privKey[:])
	if d0.Sign() <= 0 || d0.Cmp(secpN) >= 0 {
		return zeroPK, zeroSig, errors.New("private key out of range")
	}
	G := point{x: secpGx, y: secpGy}
	P := scalarMul(G, d0)
	d := new(big.Int).Set(d0)
	if P.y.Bit(0) != 0 {
		d.Sub(secpN, d)
	}
	pk := pad32(P.x)

	auxHash := TaggedHash("BIP0340/aux", auxRand[:])
	dBytes := pad32(d)
	var t [32]byte
	for i := 0; i < 32; i++ {
		t[i] = dBytes[i] ^ auxHash[i]
	}
	randHash := TaggedHash("BIP0340/nonce", t[:], pk[:], msg32[:])
	k0 := new(big.Int).SetBytes(randHash[:])
	k0.Mod(k0, secpN)
	if k0.Sign() == 0 {
		return zeroPK, zeroSig, errors.New("degenerate nonce")
	}
	R := scalarMul(G, k0)
	k := new(big.Int).Set(k0)
	if R.y.Bit(0) != 0 {
		k.Sub(secpN, k)
	}
	rBytes := pad32(R.x)
	eHash := TaggedHash("BIP0340/challenge", rBytes[:], pk[:], msg32[:])
	e := new(big.Int).SetBytes(eHash[:])
	e.Mod(e, secpN)

	s := new(big.Int).Mul(e, d)
	s.Add(s, k)
	s.Mod(s, secpN)
	sBytes := pad32(s)

	var sig [64]byte
	copy(sig[:32], rBytes[:])
	copy(sig[32:], sBytes[:])
	return pk, sig, nil
}
