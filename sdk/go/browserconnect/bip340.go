package browserconnect

import (
	"crypto/sha256"
	"math/big"
)

// secp256k1 curve parameters for pure-Go BIP-340 Schnorr verification.
var (
	secpP, _  = new(big.Int).SetString("FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F", 16)
	secpN, _  = new(big.Int).SetString("FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141", 16)
	secpGx, _ = new(big.Int).SetString("79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798", 16)
	secpGy, _ = new(big.Int).SetString("483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8", 16)
	secpExp   = new(big.Int).Rsh(new(big.Int).Add(secpP, big.NewInt(1)), 2) // (p + 1) / 4
	bigTwo    = big.NewInt(2)
	bigThree  = big.NewInt(3)
	bigSeven  = big.NewInt(7)
)

type secpPoint struct {
	x, y *big.Int
	inf  bool
}

func secpAdd(p1, p2 secpPoint) secpPoint {
	if p1.inf {
		return p2
	}
	if p2.inf {
		return p1
	}
	if p1.x.Cmp(p2.x) == 0 {
		if p1.y.Cmp(p2.y) != 0 || p1.y.Sign() == 0 {
			return secpPoint{inf: true}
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
			return secpPoint{inf: true}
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
		return secpPoint{x: rx, y: ry}
	}
	// Point addition: lambda = (y2 - y1) / (x2 - x1) mod p
	num := new(big.Int).Sub(p2.y, p1.y)
	num.Mod(num, secpP)
	den := new(big.Int).Sub(p2.x, p1.x)
	den.Mod(den, secpP)
	denInv := new(big.Int).ModInverse(den, secpP)
	if denInv == nil {
		return secpPoint{inf: true}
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
	return secpPoint{x: rx, y: ry}
}

func secpScalarMul(p secpPoint, k *big.Int) secpPoint {
	res := secpPoint{inf: true}
	addend := p
	for i := 0; i < k.BitLen(); i++ {
		if k.Bit(i) == 1 {
			res = secpAdd(res, addend)
		}
		addend = secpAdd(addend, addend)
	}
	return res
}

func liftX(x *big.Int) (secpPoint, bool) {
	if x.Sign() < 0 || x.Cmp(secpP) >= 0 {
		return secpPoint{inf: true}, false
	}
	// c = x^3 + 7 mod p
	c := new(big.Int).Exp(x, bigThree, secpP)
	c.Add(c, bigSeven)
	c.Mod(c, secpP)
	// y = c^((p+1)/4) mod p
	y := new(big.Int).Exp(c, secpExp, secpP)
	// Verify y^2 == c mod p
	check := new(big.Int).Mul(y, y)
	check.Mod(check, secpP)
	if check.Cmp(c) != 0 {
		return secpPoint{inf: true}, false
	}
	if y.Bit(0) != 0 {
		y.Sub(secpP, y)
	}
	return secpPoint{x: new(big.Int).Set(x), y: y}, true
}

// TaggedHash computes the BIP-340 tagged hash SHA256(SHA256(tag) || SHA256(tag) || parts...).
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

// VerifyBIP340 verifies a 64-byte BIP-340 Schnorr signature against a 32-byte
// x-only secp256k1 public key and a 32-byte message digest.
func VerifyBIP340(pubkey [32]byte, msg32 [32]byte, sig [64]byte) bool {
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

	// R = s*G - e*P = s*G + (n - e)*P
	G := secpPoint{x: secpGx, y: secpGy}
	sG := secpScalarMul(G, s)
	negE := new(big.Int).Sub(secpN, e)
	negE.Mod(negE, secpN)
	negEP := secpScalarMul(P, negE)
	R := secpAdd(sG, negEP)
	if R.inf || R.y.Bit(0) != 0 || R.x.Cmp(r) != 0 {
		return false
	}
	return true
}
