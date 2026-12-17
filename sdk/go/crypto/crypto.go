// Package crypto implements secp256k1 BIP-340 Schnorr signing and verification
// for Lotus CHECKSIG (0xbb) and CHECKDATASIG profile 0 (0xbd/0xc6) per
// docs/lotus/scripts.md.
package crypto

import (
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"

	"github.com/decred/dcrd/dcrec/secp256k1/v4"
	"lukechampine.com/blake3"

	"github.com/givelotus/lotus/sdk/go/address"
)

// CheckDataSigAlgorithm identifies a Lotus CHECKDATASIG algorithm selector (0..9).
type CheckDataSigAlgorithm uint8

const (
	// AlgBIP340 is CHECKDATASIG profile 0: 32-byte x-only secp256k1 key, 64-byte BIP340 sig.
	AlgBIP340 CheckDataSigAlgorithm = 0
	// AlgSHRINCS is CHECKDATASIG profile 7: 48-byte BIP 363 SHRINCS key, either path, empty ctx.
	AlgSHRINCS CheckDataSigAlgorithm = 7
	// AlgSHRINCSStateful is CHECKDATASIG profile 8: 48-byte BIP 363 SHRINCS key, stateful only, empty ctx.
	AlgSHRINCSStateful CheckDataSigAlgorithm = 8
	// AlgSHRINCSStateless is CHECKDATASIG profile 9: 48-byte BIP 363 SHRINCS key, stateless only, empty ctx.
	AlgSHRINCSStateless CheckDataSigAlgorithm = 9
)

// SigMode is the Lotus transaction signing mode for CHECKSIG.
type SigMode uint8

const (
	// SigModeFull (0x00) commits to all inputs, outputs, and reads (64-byte sig).
	SigModeFull SigMode = 0x00
	// SigModeAllOutputs (0x01) commits to own input + all outputs + reads (65-byte sig).
	SigModeAllOutputs SigMode = 0x01
	// SigModeSingleOutput (0x02) commits to own input + matching output + reads (65-byte sig).
	SigModeSingleOutput SigMode = 0x02
)

var (
	// ErrInvalidPrivateKey is returned when a private key scalar is 0 or >= N.
	ErrInvalidPrivateKey = errors.New("crypto: invalid secp256k1 private key")
	// ErrInvalidPublicKey is returned when an x-only public key is not on secp256k1.
	ErrInvalidPublicKey = errors.New("crypto: invalid x-only secp256k1 public key")
	// ErrInvalidSignature is returned when a signature has wrong length or fails checks.
	ErrInvalidSignature = errors.New("crypto: invalid signature")
)

// PrivateKey wraps a secp256k1 private scalar for BIP-340 Schnorr signing.
type PrivateKey struct {
	key *secp256k1.PrivateKey
}

// GenerateKey generates a fresh random secp256k1 private key.
func GenerateKey() (*PrivateKey, error) {
	k, err := secp256k1.GeneratePrivateKey()
	if err != nil {
		return nil, err
	}
	return &PrivateKey{key: k}, nil
}

// PrivateKeyFromBytes parses a 32-byte big-endian secp256k1 private key scalar.
func PrivateKeyFromBytes(b []byte) (*PrivateKey, error) {
	if len(b) != 32 {
		return nil, ErrInvalidPrivateKey
	}
	var scalar secp256k1.ModNScalar
	if overflow := scalar.SetByteSlice(b); overflow || scalar.IsZero() {
		return nil, ErrInvalidPrivateKey
	}
	return &PrivateKey{key: secp256k1.NewPrivateKey(&scalar)}, nil
}

// Bytes returns the 32-byte big-endian private scalar.
func (k *PrivateKey) Bytes() [32]byte {
	var out [32]byte
	copy(out[:], k.key.Serialize())
	return out
}

// XOnlyPubKey returns the 32-byte big-endian BIP-340 x-only public key.
func (k *PrivateKey) XOnlyPubKey() [32]byte {
	var out [32]byte
	pub := k.key.PubKey()
	copy(out[:], pub.SerializeCompressed()[1:33])
	return out
}

// KeyHash returns BLAKE3(XOnlyPubKey()), used for Lotus Type-1 addresses.
func (k *PrivateKey) KeyHash() [32]byte {
	return address.KeyHashFromXOnly(k.XOnlyPubKey())
}

// Address returns the Lotus Type-1 keyhash address for this key on net.
func (k *PrivateKey) Address(net address.Network) (string, error) {
	return address.EncodeXOnlyPubKey(net, k.XOnlyPubKey())
}

// TaggedHashSHA256 computes BIP-340's SHA256(SHA256(tag) || SHA256(tag) || parts...).
func TaggedHashSHA256(tag string, parts ...[]byte) [32]byte {
	tagHash := sha256.Sum256([]byte(tag))
	h := sha256.New()
	_, _ = h.Write(tagHash[:])
	_, _ = h.Write(tagHash[:])
	for _, p := range parts {
		_, _ = h.Write(p)
	}
	var out [32]byte
	copy(out[:], h.Sum(nil))
	return out
}

// Blake3 returns the unkeyed 32-byte BLAKE3 digest of data.
func Blake3(data []byte) [32]byte {
	return blake3.Sum256(data)
}

// ValidateXOnlyPubKey checks that pubkey is a valid 32-byte BIP-340 x-only
// secp256k1 point (lifts to a point with even Y).
func ValidateXOnlyPubKey(pubkey [32]byte) error {
	_, err := liftX(pubkey)
	return err
}

// SignBIP340 produces a 64-byte BIP-340 Schnorr signature over a 32-byte
// message digest. If auxRand is nil, 32 cryptographically random bytes are
// generated; pass a fixed *[32]byte for deterministic test vectors.
func SignBIP340(priv *PrivateKey, msg32 [32]byte, auxRand *[32]byte) ([64]byte, error) {
	var sig [64]byte
	if priv == nil || priv.key == nil {
		return sig, ErrInvalidPrivateKey
	}

	// d' = priv.key.Key; P = d' * G
	var d secp256k1.ModNScalar
	d.Set(&priv.key.Key)
	if d.IsZero() {
		return sig, ErrInvalidPrivateKey
	}

	var P secp256k1.JacobianPoint
	secp256k1.ScalarBaseMultNonConst(&d, &P)
	P.ToAffine()
	if P.Y.IsOdd() {
		d.Negate()
	}

	var px [32]byte
	P.X.PutBytesUnchecked(px[:])

	var aux [32]byte
	if auxRand != nil {
		aux = *auxRand
	} else {
		if _, err := rand.Read(aux[:]); err != nil {
			return sig, fmt.Errorf("crypto: rand: %w", err)
		}
	}

	// t = bytes(d) XOR tagged_hash("BIP0340/aux", aux)
	auxHash := TaggedHashSHA256("BIP0340/aux", aux[:])
	var dBytes [32]byte
	d.PutBytes(&dBytes)
	var t [32]byte
	for i := 0; i < 32; i++ {
		t[i] = dBytes[i] ^ auxHash[i]
	}

	// rand = tagged_hash("BIP0340/nonce", t || bytes(P) || msg32)
	randHash := TaggedHashSHA256("BIP0340/nonce", t[:], px[:], msg32[:])
	var k secp256k1.ModNScalar
	k.SetBytes(&randHash)
	if k.IsZero() {
		return sig, errors.New("crypto: BIP340 nonce is zero")
	}

	// R = k * G; negate k if R.Y is odd
	var R secp256k1.JacobianPoint
	secp256k1.ScalarBaseMultNonConst(&k, &R)
	R.ToAffine()
	if R.Y.IsOdd() {
		k.Negate()
	}

	var rx [32]byte
	R.X.PutBytesUnchecked(rx[:])

	// e = int(tagged_hash("BIP0340/challenge", rx || px || msg32)) mod n
	eHash := TaggedHashSHA256("BIP0340/challenge", rx[:], px[:], msg32[:])
	var e secp256k1.ModNScalar
	e.SetBytes(&eHash)

	// s = (k + e * d) mod n
	var s secp256k1.ModNScalar
	s.Mul2(&e, &d).Add(&k)

	copy(sig[0:32], rx[:])
	var sBytes [32]byte
	s.PutBytes(&sBytes)
	copy(sig[32:64], sBytes[:])

	if !VerifyBIP340(px, msg32, sig) {
		return [64]byte{}, errors.New("crypto: BIP340 self-verify failed")
	}
	return sig, nil
}

// VerifyBIP340 verifies a 64-byte BIP-340 Schnorr signature against a 32-byte
// x-only secp256k1 public key and a 32-byte message digest.
func VerifyBIP340(pubkey [32]byte, msg32 [32]byte, sig [64]byte) bool {
	P, err := liftX(pubkey)
	if err != nil {
		return false
	}

	var r secp256k1.FieldVal
	if overflow := r.SetByteSlice(sig[0:32]); overflow {
		return false
	}

	var s secp256k1.ModNScalar
	if overflow := s.SetByteSlice(sig[32:64]); overflow {
		return false
	}

	eHash := TaggedHashSHA256("BIP0340/challenge", sig[0:32], pubkey[:], msg32[:])
	var e secp256k1.ModNScalar
	e.SetBytes(&eHash)
	e.Negate()

	// R = s*G + (-e)*P
	var sG, negEP, R secp256k1.JacobianPoint
	secp256k1.ScalarBaseMultNonConst(&s, &sG)
	secp256k1.ScalarMultNonConst(&e, &P, &negEP)
	secp256k1.AddNonConst(&sG, &negEP, &R)

	if R.X.IsZero() && R.Y.IsZero() {
		return false
	}
	R.ToAffine()
	if R.Y.IsOdd() {
		return false
	}
	return R.X.Equals(&r)
}

// SignCheckDataSig signs a 32-byte digest for Lotus CHECKDATASIG profile 0 (BIP-340).
func SignCheckDataSig(priv *PrivateKey, msg32 [32]byte) ([64]byte, error) {
	return SignBIP340(priv, msg32, nil)
}

// VerifyCheckDataSig verifies a Lotus CHECKDATASIG profile 0 (BIP-340) signature.
func VerifyCheckDataSig(xonlyPubKey [32]byte, msg32 [32]byte, sig []byte) bool {
	if len(sig) != 64 {
		return false
	}
	var s [64]byte
	copy(s[:], sig)
	return VerifyBIP340(xonlyPubKey, msg32, s)
}

// SignDataBlake3 hashes data with unkeyed BLAKE3 and signs the 32-byte digest
// under CHECKDATASIG profile 0 (matching checkdatasig(sig, blake3(blob), pk)).
func SignDataBlake3(priv *PrivateKey, data []byte) ([64]byte, [32]byte, error) {
	digest := blake3.Sum256(data)
	sig, err := SignBIP340(priv, digest, nil)
	return sig, digest, err
}

// VerifyDataBlake3 verifies a CHECKDATASIG profile 0 signature over blake3(data).
func VerifyDataBlake3(xonlyPubKey [32]byte, data []byte, sig []byte) bool {
	digest := blake3.Sum256(data)
	return VerifyCheckDataSig(xonlyPubKey, digest, sig)
}

// SignDomainData hashes data with Lotus tagged BLAKE3 (domain || 0x00 || data)
// and signs the 32-byte digest under CHECKDATASIG profile 0.
func SignDomainData(priv *PrivateKey, domain string, data []byte) ([64]byte, [32]byte, error) {
	digest := address.TaggedHash(domain, data)
	sig, err := SignBIP340(priv, digest, nil)
	return sig, digest, err
}

// VerifyDomainData verifies a CHECKDATASIG profile 0 signature over TaggedHash(domain, data).
func VerifyDomainData(xonlyPubKey [32]byte, domain string, data []byte, sig []byte) bool {
	digest := address.TaggedHash(domain, data)
	return VerifyCheckDataSig(xonlyPubKey, digest, sig)
}

// EncodeCheckSigOperand encodes a 64-byte BIP340 signature for a Lotus CHECKSIG
// witness argument: 64 bytes for SigModeFull (0x00), or 65 bytes (sig || mode)
// for SigModeAllOutputs (0x01) / SigModeSingleOutput (0x02).
func EncodeCheckSigOperand(sig [64]byte, mode SigMode) ([]byte, error) {
	switch mode {
	case SigModeFull:
		out := make([]byte, 64)
		copy(out, sig[:])
		return out, nil
	case SigModeAllOutputs, SigModeSingleOutput:
		out := make([]byte, 65)
		copy(out, sig[:])
		out[64] = byte(mode)
		return out, nil
	default:
		return nil, fmt.Errorf("crypto: unknown signing mode 0x%02x", mode)
	}
}

func liftX(xBytes [32]byte) (secp256k1.JacobianPoint, error) {
	// Compressed encoding with even Y prefix (0x02).
	var compressed [33]byte
	compressed[0] = 0x02
	copy(compressed[1:], xBytes[:])
	pub, err := secp256k1.ParsePubKey(compressed[:])
	if err != nil {
		return secp256k1.JacobianPoint{}, ErrInvalidPublicKey
	}
	var P secp256k1.JacobianPoint
	pub.AsJacobian(&P)
	return P, nil
}
