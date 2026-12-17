// Package statehash implements canonical Lotus contract state commitment
// hashing (H_contractstate / STATEHASH 0xc3) and the canonical 16-byte signed
// little-endian int128 VM integer codec per docs/lotus/scripts.md and
// docs/lotus/lotus-language.md.
package statehash

import (
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"math/big"

	"github.com/givelotus/lotus/sdk/go/address"
)

const (
	// MaxItems is the maximum number of tuple items accepted by STATEHASH (0xc3).
	MaxItems = 64
	// IntBytes is the fixed byte width of canonical Lotus VM int128 values.
	IntBytes = 16
	// Tag is the consensus BLAKE3 tagged-hash label for STATEHASH.
	Tag = "Lotus/contractstate"
)

var (
	// ErrTooManyItems is returned when more than MaxItems (64) items are hashed.
	ErrTooManyItems = errors.New("statehash: item count exceeds 64")
	// ErrInvalidIntLength is returned when decoding an int128 from a slice whose length != 16.
	ErrInvalidIntLength = errors.New("statehash: int128 must be exactly 16 bytes")
	// ErrIntOverflow is returned when a value falls outside the target integer range.
	ErrIntOverflow = errors.New("statehash: integer out of range")
	// ErrInvalidBool is returned when decoding a bool that is neither N(0) nor N(1).
	ErrInvalidBool = errors.New("statehash: bool must be canonical N(0) or N(1)")

	minInt128 = new(big.Int).Neg(new(big.Int).Lsh(big.NewInt(1), 127))               // -2^127
	maxInt128 = new(big.Int).Sub(new(big.Int).Lsh(big.NewInt(1), 127), big.NewInt(1)) // 2^127 - 1
	two128    = new(big.Int).Lsh(big.NewInt(1), 128)                                  // 2^128
	maxUint64 = new(big.Int).SetUint64(math.MaxUint64)
)

// Hash computes the canonical STATEHASH (0xc3) commitment over items:
// H_contractstate(CS(k) || CS(len(item_1)) || item_1 || ... || CS(len(item_k)) || item_k).
func Hash(items ...[]byte) ([32]byte, error) {
	if len(items) > MaxItems {
		return [32]byte{}, ErrTooManyItems
	}
	size := 9
	for _, item := range items {
		size += 9 + len(item)
	}
	preimage := make([]byte, 0, size)
	preimage = address.AppendCompactSize(preimage, uint64(len(items)))
	for _, item := range items {
		preimage = address.AppendCompactSize(preimage, uint64(len(item)))
		preimage = append(preimage, item...)
	}
	return address.TaggedHash(Tag, preimage), nil
}

// MustHash calls Hash and panics if len(items) > MaxItems.
func MustHash(items ...[]byte) [32]byte {
	h, err := Hash(items...)
	if err != nil {
		panic(err)
	}
	return h
}

// EncodeInt64 encodes a signed int64 as a canonical 16-byte two's-complement
// little-endian VM int128.
func EncodeInt64(v int64) [IntBytes]byte {
	var out [IntBytes]byte
	binary.LittleEndian.PutUint64(out[0:8], uint64(v))
	if v < 0 {
		for i := 8; i < IntBytes; i++ {
			out[i] = 0xff
		}
	}
	return out
}

// EncodeUint64 encodes an unsigned uint64 (0 .. 2^64-1, always fits in signed
// int128) as a canonical 16-byte little-endian VM int128.
func EncodeUint64(v uint64) [IntBytes]byte {
	var out [IntBytes]byte
	binary.LittleEndian.PutUint64(out[0:8], v)
	return out
}

// EncodeBool encodes a Lotus VM Boolean as canonical 16-byte N(1) or N(0).
func EncodeBool(v bool) [IntBytes]byte {
	var out [IntBytes]byte
	if v {
		out[0] = 1
	}
	return out
}

// EncodeBigInt encodes a *big.Int in [-2^127, 2^127-1] as a canonical 16-byte
// two's-complement little-endian VM int128.
func EncodeBigInt(v *big.Int) ([IntBytes]byte, error) {
	var out [IntBytes]byte
	if v == nil {
		return out, nil
	}
	if v.Cmp(minInt128) < 0 || v.Cmp(maxInt128) > 0 {
		return out, fmt.Errorf("%w: %s outside int128", ErrIntOverflow, v.String())
	}
	n := new(big.Int).Set(v)
	if n.Sign() < 0 {
		n.Add(n, two128)
	}
	var be [IntBytes]byte
	n.FillBytes(be[:])
	for i := 0; i < IntBytes; i++ {
		out[i] = be[IntBytes-1-i]
	}
	return out, nil
}

// DecodeBigInt decodes a 16-byte signed two's-complement little-endian VM int128.
func DecodeBigInt(b []byte) (*big.Int, error) {
	if len(b) != IntBytes {
		return nil, ErrInvalidIntLength
	}
	var be [IntBytes]byte
	for i := 0; i < IntBytes; i++ {
		be[i] = b[IntBytes-1-i]
	}
	n := new(big.Int).SetBytes(be[:])
	if (b[IntBytes-1] & 0x80) != 0 {
		n.Sub(n, two128)
	}
	return n, nil
}

// DecodeInt64 decodes a 16-byte VM int128 that fits within int64.
func DecodeInt64(b []byte) (int64, error) {
	n, err := DecodeBigInt(b)
	if err != nil {
		return 0, err
	}
	if !n.IsInt64() {
		return 0, fmt.Errorf("%w: %s outside int64", ErrIntOverflow, n.String())
	}
	return n.Int64(), nil
}

// DecodeUint64 decodes a 16-byte VM int128 that fits within uint64.
func DecodeUint64(b []byte) (uint64, error) {
	n, err := DecodeBigInt(b)
	if err != nil {
		return 0, err
	}
	if n.Sign() < 0 || n.Cmp(maxUint64) > 0 {
		return 0, fmt.Errorf("%w: %s outside uint64", ErrIntOverflow, n.String())
	}
	return n.Uint64(), nil
}

// DecodeBool decodes a canonical 16-byte VM Boolean (strictly N(0) or N(1)).
func DecodeBool(b []byte) (bool, error) {
	if len(b) != IntBytes {
		return false, ErrInvalidIntLength
	}
	for i := 1; i < IntBytes; i++ {
		if b[i] != 0 {
			return false, ErrInvalidBool
		}
	}
	switch b[0] {
	case 0:
		return false, nil
	case 1:
		return true, nil
	default:
		return false, ErrInvalidBool
	}
}

// Tuple builds an ordered sequence of Lotus contract state fields for STATEHASH.
type Tuple struct {
	items [][]byte
	err   error
}

// NewTuple creates an empty STATEHASH tuple builder.
func NewTuple() *Tuple {
	return &Tuple{}
}

// Bytes appends a raw byte slice item (copied defensively).
func (t *Tuple) Bytes(b []byte) *Tuple {
	if t.err != nil {
		return t
	}
	cp := make([]byte, len(b))
	copy(cp, b)
	t.items = append(t.items, cp)
	return t
}

// Bytes20 appends a fixed 20-byte item (e.g., owner_pkh).
func (t *Tuple) Bytes20(b [20]byte) *Tuple {
	return t.Bytes(b[:])
}

// Bytes32 appends a fixed 32-byte item (e.g., grid_hash, kingdom_id).
func (t *Tuple) Bytes32(b [32]byte) *Tuple {
	return t.Bytes(b[:])
}

// Int64 appends a canonical 16-byte LE int128 item.
func (t *Tuple) Int64(v int64) *Tuple {
	enc := EncodeInt64(v)
	return t.Bytes(enc[:])
}

// Uint64 appends a canonical 16-byte LE int128 item from an unsigned 64-bit integer.
func (t *Tuple) Uint64(v uint64) *Tuple {
	enc := EncodeUint64(v)
	return t.Bytes(enc[:])
}

// BigInt appends a canonical 16-byte LE int128 item from a *big.Int.
func (t *Tuple) BigInt(v *big.Int) *Tuple {
	if t.err != nil {
		return t
	}
	enc, err := EncodeBigInt(v)
	if err != nil {
		t.err = err
		return t
	}
	return t.Bytes(enc[:])
}

// Bool appends a canonical 16-byte LE VM Boolean (N(0) or N(1)).
func (t *Tuple) Bool(v bool) *Tuple {
	enc := EncodeBool(v)
	return t.Bytes(enc[:])
}

// Items returns the encoded tuple items.
func (t *Tuple) Items() [][]byte {
	return t.items
}

// Hash computes H_contractstate over all appended tuple items.
func (t *Tuple) Hash() ([32]byte, error) {
	if t.err != nil {
		return [32]byte{}, t.err
	}
	return Hash(t.items...)
}
