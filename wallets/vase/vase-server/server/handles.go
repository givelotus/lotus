package server

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"regexp"
	"strconv"
	"unicode"

	"github.com/decred/dcrd/dcrec/secp256k1/v4"
	"github.com/decred/dcrd/dcrec/secp256k1/v4/ecdsa"

	"vase.givelotus.org/server/storage"
)

const (
	// HandleDomainPrefix domain-separates handle directory signatures from all other signatures.
	HandleDomainPrefix = "vase-handle/1"
	// MaxPaymentCodeLength caps payment_code size to prevent abuse.
	MaxPaymentCodeLength = 512
)

var (
	handlePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{1,22}[a-z0-9]$`)

	reservedHandles = map[string]struct{}{
		"admin":     {},
		"support":   {},
		"security":  {},
		"vase":      {},
		"lotus":     {},
		"givelotus": {},
		"official":  {},
		"system":    {},
		"root":      {},
		"help":      {},
		"citizens":  {},
		"explorer":  {},
		"rapture":   {},
		"frank":     {},
		"wallet":    {},
	}

	// ErrInvalidHandle indicates a handle failed format validation.
	ErrInvalidHandle = errors.New("invalid handle format")
	// ErrReservedHandle indicates a handle is on the reserved blocklist.
	ErrReservedHandle = errors.New("handle is reserved")
	// ErrInvalidPaymentCode indicates an empty or malformed payment_code.
	ErrInvalidPaymentCode = errors.New("invalid payment_code")
	// ErrInvalidPubkey indicates a malformed or non-compressed secp256k1 public key.
	ErrInvalidPubkey = errors.New("invalid compressed secp256k1 pubkey_hex")
	// ErrInvalidSignature indicates a malformed or non-verifying signature.
	ErrInvalidSignature = errors.New("invalid signature")
)

// ValidateHandleFormat checks only the syntactic rules for a handle.
func ValidateHandleFormat(handle string) error {
	if !handlePattern.MatchString(handle) {
		return ErrInvalidHandle
	}
	return nil
}

// ValidateHandleForRegistration checks both syntax and the reserved handle blocklist.
func ValidateHandleForRegistration(handle string) error {
	if err := ValidateHandleFormat(handle); err != nil {
		return err
	}
	if _, reserved := reservedHandles[handle]; reserved {
		return ErrReservedHandle
	}
	return nil
}

// ValidatePaymentCode ensures payment_code is non-empty, bounded, and contains
// no whitespace or control characters that could break the newline-delimited canonical message.
func ValidatePaymentCode(code string) error {
	if len(code) == 0 || len(code) > MaxPaymentCodeLength {
		return ErrInvalidPaymentCode
	}
	for _, r := range code {
		if unicode.IsSpace(r) || unicode.IsControl(r) {
			return ErrInvalidPaymentCode
		}
	}
	return nil
}

// CanonicalHandleMessage constructs the domain-separated message signed by the handle owner:
// "vase-handle/1\n" + handle + "\n" + payment_code + "\n" + seq + "\n" + timestamp
func CanonicalHandleMessage(handle, paymentCode string, seq uint64, timestamp int64) string {
	return HandleDomainPrefix + "\n" +
		handle + "\n" +
		paymentCode + "\n" +
		strconv.FormatUint(seq, 10) + "\n" +
		strconv.FormatInt(timestamp, 10)
}

// CanonicalHandleAddressMessage binds both the reusable payment code and the
// network-specific Lotus payment address in the version 2 record.
func CanonicalHandleAddressMessage(handle, paymentCode, paymentAddress string, seq uint64, timestamp int64) string {
	return "vase-handle/2\n" + handle + "\n" + paymentCode + "\n" + paymentAddress + "\n" +
		strconv.FormatUint(seq, 10) + "\n" + strconv.FormatInt(timestamp, 10)
}

func canonicalRecordMessage(rec storage.HandleRecord) (string, error) {
	switch rec.Version {
	case 0, 1:
		if rec.PaymentAddress != "" {
			return "", errors.New("version 1 record cannot contain a payment address")
		}
		return CanonicalHandleMessage(rec.Handle, rec.PaymentCode, rec.Seq, rec.Timestamp), nil
	case 2:
		if err := ValidatePaymentCode(rec.PaymentCode); err != nil {
			return "", err
		}
		if err := ValidatePaymentCode(rec.PaymentAddress); err != nil {
			return "", errors.New("invalid payment address")
		}
		return CanonicalHandleAddressMessage(rec.Handle, rec.PaymentCode, rec.PaymentAddress, rec.Seq, rec.Timestamp), nil
	default:
		return "", errors.New("unsupported handle record version")
	}
}

// VerifyHandleSignature verifies that rec.SignatureHex is a valid secp256k1 ECDSA
// signature by the compressed 33-byte public key rec.PubkeyHex over SHA-256 of
// CanonicalHandleMessage(rec.Handle, rec.PaymentCode, rec.Seq, rec.Timestamp).
//
// Both 64-byte compact (r || s) and DER-encoded ECDSA signatures are accepted.
func VerifyHandleSignature(rec storage.HandleRecord) error {
	pubBytes, err := hex.DecodeString(rec.PubkeyHex)
	if err != nil || len(pubBytes) != secp256k1.PubKeyBytesLenCompressed {
		return ErrInvalidPubkey
	}
	if pubBytes[0] != secp256k1.PubKeyFormatCompressedEven && pubBytes[0] != secp256k1.PubKeyFormatCompressedOdd {
		return ErrInvalidPubkey
	}
	pubKey, err := secp256k1.ParsePubKey(pubBytes)
	if err != nil {
		return ErrInvalidPubkey
	}

	sigBytes, err := hex.DecodeString(rec.SignatureHex)
	if err != nil || len(sigBytes) == 0 {
		return ErrInvalidSignature
	}
	sig, err := parseECDSASignature(sigBytes)
	if err != nil {
		return ErrInvalidSignature
	}

	message, err := canonicalRecordMessage(rec)
	if err != nil {
		return err
	}
	digest := sha256.Sum256([]byte(message))
	if !sig.Verify(digest[:], pubKey) {
		return ErrInvalidSignature
	}
	return nil
}

func parseECDSASignature(sigBytes []byte) (*ecdsa.Signature, error) {
	if len(sigBytes) == 64 {
		var r, s secp256k1.ModNScalar
		if overflow := r.SetByteSlice(sigBytes[:32]); overflow || r.IsZero() {
			return nil, ErrInvalidSignature
		}
		if overflow := s.SetByteSlice(sigBytes[32:]); overflow || s.IsZero() {
			return nil, ErrInvalidSignature
		}
		return ecdsa.NewSignature(&r, &s), nil
	}
	return ecdsa.ParseDERSignature(sigBytes)
}

// SignHandleRecordCompact signs a HandleRecord with a secp256k1 private key,
// populating PubkeyHex (33-byte compressed hex) and SignatureHex (64-byte compact r||s hex).
func SignHandleRecordCompact(priv *secp256k1.PrivateKey, rec storage.HandleRecord) storage.HandleRecord {
	rec.PubkeyHex = hex.EncodeToString(priv.PubKey().SerializeCompressed())
	message, err := canonicalRecordMessage(rec)
	if err != nil {
		panic(err)
	}
	digest := sha256.Sum256([]byte(message))
	sig := ecdsa.Sign(priv, digest[:])
	r := sig.R()
	s := sig.S()
	var compact [64]byte
	r.PutBytesUnchecked(compact[:32])
	s.PutBytesUnchecked(compact[32:])
	rec.SignatureHex = hex.EncodeToString(compact[:])
	return rec
}

// SignHandleRecordDER signs a HandleRecord with a secp256k1 private key,
// populating PubkeyHex (33-byte compressed hex) and SignatureHex (DER hex).
func SignHandleRecordDER(priv *secp256k1.PrivateKey, rec storage.HandleRecord) storage.HandleRecord {
	rec.PubkeyHex = hex.EncodeToString(priv.PubKey().SerializeCompressed())
	message, err := canonicalRecordMessage(rec)
	if err != nil {
		panic(err)
	}
	digest := sha256.Sum256([]byte(message))
	sig := ecdsa.Sign(priv, digest[:])
	rec.SignatureHex = hex.EncodeToString(sig.Serialize())
	return rec
}
