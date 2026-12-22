// Package address implements Lotus ("xpi1..." / "txpi1..." / "rxpi1...")
// address encoding, decoding, and script/branch-root helpers per
// docs/lotus/addresses.md and docs/lotus/serialization.md.
package address

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"strings"

	"lukechampine.com/blake3"
)

// Network identifies a Lotus consensus network and its address HRP.
type Network string

const (
	Mainnet Network = "xpi"
	Testnet Network = "txpi"
	Regtest Network = "rxpi"
)

// Type is the 5-bit address type selector.
type Type uint8

const (
	// TypeBranchRoot (0, 'q') carries an explicit 32-byte branch root.
	TypeBranchRoot Type = 0
	// TypeKeyHash (1, 'p') carries BLAKE3(xonly_pubkey), expanding to the standard
	// 37-byte keyhash program: DUP BLAKE3 PUSH32(keyhash) EQUALVERIFY CHECKSIG.
	TypeKeyHash Type = 1
)

// Address holds a decoded Lotus address.
type Address struct {
	Network Network
	Type    Type
	Payload [32]byte
}

// DecodeError records the exact consensus rejection reason from docs/lotus/addresses.md.
type DecodeError struct {
	Reason string
}

func (e *DecodeError) Error() string {
	return "address: " + e.Reason
}

const (
	charset     = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"
	bodyLen     = 61 // 1 type + 52 payload + 8 checksum
	payloadSyms = 52
	checkSyms   = 8
)

var (
	polymodGen = [5]uint64{
		0x98f2bc8e61,
		0x79b76d99e2,
		0xf33e5fb3c4,
		0xae2eabe2a8,
		0x1e4f43e470,
	}

	networkConstants = map[Network]uint64{
		Mainnet: 0xb70061479e,
		Testnet: 0xadda0f1635,
		Regtest: 0x8172b45d63,
	}

	charsetRev [128]int8
)

func init() {
	for i := range charsetRev {
		charsetRev[i] = -1
	}
	for i := 0; i < len(charset); i++ {
		charsetRev[charset[i]] = int8(i)
	}
}

// TaggedHash computes the Lotus consensus tagged BLAKE3 hash:
// H_label(data) = BLAKE3(ASCII(label) || 0x00 || data).
func TaggedHash(label string, parts ...[]byte) [32]byte {
	h := blake3.New(32, nil)
	_, _ = h.Write([]byte(label))
	_, _ = h.Write([]byte{0x00})
	for _, p := range parts {
		_, _ = h.Write(p)
	}
	var out [32]byte
	copy(out[:], h.Sum(nil))
	return out
}

// ChainID returns the 32-byte consensus ChainID for the given network.
func ChainID(net Network) ([32]byte, error) {
	switch net {
	case Mainnet:
		return TaggedHash("Lotus/chain", []byte("Lotus mainnet")), nil
	case Testnet:
		return TaggedHash("Lotus/chain", []byte("Lotus testnet")), nil
	case Regtest:
		return TaggedHash("Lotus/chain", []byte("Lotus regtest")), nil
	default:
		return [32]byte{}, fmt.Errorf("address: unknown network %q", net)
	}
}

// KeyHashFromXOnly computes the 32-byte unkeyed BLAKE3 digest of a 32-byte
// big-endian x-only secp256k1 public key.
func KeyHashFromXOnly(xonly [32]byte) [32]byte {
	return blake3.Sum256(xonly[:])
}

// KeyHashProgram returns the exact 37-byte standard Type-1 keyhash script:
// 7a ba 20 <keyhash:32> 92 bb (DUP BLAKE3 PUSH32(keyhash) EQUALVERIFY CHECKSIG).
func KeyHashProgram(keyHash [32]byte) []byte {
	prog := make([]byte, 37)
	prog[0] = 0x7a // DUP
	prog[1] = 0xba // BLAKE3
	prog[2] = 0x20 // PUSH32
	copy(prog[3:35], keyHash[:])
	prog[35] = 0x92 // EQUALVERIFY
	prog[36] = 0xbb // CHECKSIG
	return prog
}

// AppendCompactSize appends the canonical Lotus CompactSize encoding of n.
func AppendCompactSize(dst []byte, n uint64) []byte {
	switch {
	case n <= 252:
		return append(dst, byte(n))
	case n <= 0xffff:
		dst = append(dst, 0xfd)
		return binary.LittleEndian.AppendUint16(dst, uint16(n))
	case n <= 0xffffffff:
		dst = append(dst, 0xfe)
		return binary.LittleEndian.AppendUint32(dst, uint32(n))
	default:
		dst = append(dst, 0xff)
		return binary.LittleEndian.AppendUint64(dst, n)
	}
}

// BranchLeaf computes Leaf(script) = H_branch(0x00 || Bytes(script)).
func BranchLeaf(script []byte) [32]byte {
	var lenBuf [9]byte
	cs := AppendCompactSize(lenBuf[:0], uint64(len(script)))
	return TaggedHash("Lotus/branch", []byte{0x00}, cs, script)
}

// CompareHashLE compares two 32-byte hashes as unsigned little-endian 256-bit
// integers (last byte is most significant), per docs/lotus/serialization.md.
func CompareHashLE(a, b [32]byte) int {
	for i := 31; i >= 0; i-- {
		if a[i] < b[i] {
			return -1
		}
		if a[i] > b[i] {
			return 1
		}
	}
	return 0
}

// BranchNode computes BranchNode(a, b) = H_branch(0x01 || min(a, b) || max(a, b)),
// ordering a and b as unsigned little-endian 256-bit integers.
func BranchNode(a, b [32]byte) [32]byte {
	if CompareHashLE(a, b) > 0 {
		a, b = b, a
	}
	return TaggedHash("Lotus/branch", []byte{0x01}, a[:], b[:])
}

// BranchRoot returns the 32-byte branch root committed by the address:
// - TypeBranchRoot: the payload directly.
// - TypeKeyHash: BranchLeaf(KeyHashProgram(payload)).
func (a Address) BranchRoot() [32]byte {
	if a.Type == TypeKeyHash {
		return BranchLeaf(KeyHashProgram(a.Payload))
	}
	return a.Payload
}

// Program returns the 37-byte spending program for TypeKeyHash addresses, or
// nil for opaque TypeBranchRoot addresses.
func (a Address) Program() []byte {
	if a.Type == TypeKeyHash {
		return KeyHashProgram(a.Payload)
	}
	return nil
}

// ScriptPubKey returns the canonical 45-byte Lotus output encoding with zero
// value placeholder (flags=0, value=0, branches=[BranchRoot()], paths=[[0]])
// or use EncodeOutput for a specific value. For script-level identification
// (e.g., Chronik branch queries), use BranchRoot().
func (a Address) EncodeOutput(value uint64) []byte {
	return EncodeNativeOutput(value, a.BranchRoot())
}

// EncodeNativeOutput encodes a standard single-branch, single-path native
// Lotus output: flags=0x00 || value:u64 LE || 0x01 || branchRoot:32 || 0x01 0x01 0x00.
func EncodeNativeOutput(value uint64, branchRoot [32]byte) []byte {
	out := make([]byte, 0, 45)
	out = append(out, 0x00) // flags = 0 (native, spendable, stateless)
	out = binary.LittleEndian.AppendUint64(out, value)
	out = append(out, 0x01) // 1 branch
	out = append(out, branchRoot[:]...)
	out = append(out, 0x01, 0x01, 0x00) // 1 path: [0]
	return out
}

// String encodes the address in lowercase canonical form.
func (a Address) String() string {
	s, err := Encode(a.Network, a.Type, a.Payload)
	if err != nil {
		return ""
	}
	return s
}

// EncodeBranchRoot encodes a Type-0 explicit branch root address.
func EncodeBranchRoot(net Network, root [32]byte) (string, error) {
	return Encode(net, TypeBranchRoot, root)
}

// EncodeKeyHash encodes a Type-1 keyhash address from a 32-byte BLAKE3(xonly) hash.
func EncodeKeyHash(net Network, keyHash [32]byte) (string, error) {
	return Encode(net, TypeKeyHash, keyHash)
}

// EncodeXOnlyPubKey encodes a Type-1 keyhash address directly from a 32-byte x-only pubkey.
func EncodeXOnlyPubKey(net Network, xonly [32]byte) (string, error) {
	return Encode(net, TypeKeyHash, KeyHashFromXOnly(xonly))
}

// Encode encodes a Lotus Type-0 or Type-1 address string.
func Encode(net Network, typ Type, payload [32]byte) (string, error) {
	k, ok := networkConstants[net]
	if !ok {
		return "", &DecodeError{Reason: "unknown prefix"}
	}
	if typ != TypeBranchRoot && typ != TypeKeyHash {
		return "", &DecodeError{Reason: "unknown version"}
	}

	var data [1 + payloadSyms + checkSyms]byte
	data[0] = byte(typ)

	// Pack 256 bits MSB-first, followed by 4 zero padding bits = 260 bits = 52 5-bit groups.
	var acc uint32
	var bits uint
	idx := 1
	for _, b := range payload {
		acc = (acc << 8) | uint32(b)
		bits += 8
		for bits >= 5 {
			bits -= 5
			data[idx] = byte((acc >> bits) & 31)
			idx++
		}
	}
	// Remaining 1 bit (256 % 5 == 1), shifted left by 4 zero bits.
	data[idx] = byte((acc << (5 - bits)) & 31)

	mod := polymod(data[:]) ^ k
	for i := 0; i < checkSyms; i++ {
		data[1+payloadSyms+i] = byte((mod >> (5 * (7 - i))) & 31)
	}

	var sb strings.Builder
	sb.Grow(len(net) + 1 + bodyLen)
	sb.WriteString(string(net))
	sb.WriteByte('1')
	for _, sym := range data {
		sb.WriteByte(charset[sym])
	}
	return sb.String(), nil
}

// Decode decodes and validates a Lotus Type-0 or Type-1 address string.
// It checks every consensus rule in the exact order specified by docs/lotus/addresses.md.
func Decode(s string) (Address, error) {
	// 1. mixed case
	lower := strings.ToLower(s)
	upper := strings.ToUpper(s)
	if s != lower && s != upper {
		return Address{}, &DecodeError{Reason: "mixed case"}
	}
	s = lower

	// 2. unknown prefix (split at last '1')
	sep := strings.LastIndexByte(s, '1')
	if sep < 0 {
		return Address{}, &DecodeError{Reason: "unknown prefix"}
	}
	net := Network(s[:sep])
	k, ok := networkConstants[net]
	if !ok {
		return Address{}, &DecodeError{Reason: "unknown prefix"}
	}

	// 3. bad length
	body := s[sep+1:]
	if len(body) != bodyLen {
		return Address{}, &DecodeError{Reason: "bad length"}
	}

	// 4. bad character
	var syms [bodyLen]byte
	for i := 0; i < bodyLen; i++ {
		ch := body[i]
		if ch >= 128 || charsetRev[ch] < 0 {
			return Address{}, &DecodeError{Reason: "bad character"}
		}
		syms[i] = byte(charsetRev[ch])
	}

	// 5. bad checksum
	if polymod(syms[:]) != k {
		return Address{}, &DecodeError{Reason: "bad checksum"}
	}

	// 6. unknown version
	typ := Type(syms[0])
	if typ != TypeBranchRoot && typ != TypeKeyHash {
		return Address{}, &DecodeError{Reason: "unknown version"}
	}

	// 7. nonzero padding (low 4 bits of the 52nd payload symbol must be 0)
	if (syms[payloadSyms] & 0x0f) != 0 {
		return Address{}, &DecodeError{Reason: "nonzero padding"}
	}

	// Unpack 52 5-bit groups into 32 bytes (256 bits) + 4 zero bits.
	var payload [32]byte
	var acc uint32
	var bits uint
	outIdx := 0
	for i := 1; i <= payloadSyms; i++ {
		acc = (acc << 5) | uint32(syms[i])
		bits += 5
		if bits >= 8 {
			bits -= 8
			if outIdx < 32 {
				payload[outIdx] = byte(acc >> bits)
				outIdx++
			}
		}
	}

	return Address{
		Network: net,
		Type:    typ,
		Payload: payload,
	}, nil
}

// DecodeForNetwork decodes an address and additionally enforces that it belongs
// to expectedNet.
func DecodeForNetwork(s string, expectedNet Network) (Address, error) {
	addr, err := Decode(s)
	if err != nil {
		return Address{}, err
	}
	if addr.Network != expectedNet {
		return Address{}, &DecodeError{Reason: "wrong network"}
	}
	return addr, nil
}

// ParsePaymentURI parses a BIP21-style "xpi:<address>[?amount=...]" URI or a
// bare address string.
func ParsePaymentURI(input string) (Address, error) {
	trimmed := strings.TrimSpace(input)
	if len(trimmed) >= 4 && strings.EqualFold(trimmed[:4], "xpi:") {
		trimmed = trimmed[4:]
		if q := strings.IndexByte(trimmed, '?'); q >= 0 {
			trimmed = trimmed[:q]
		}
	}
	return Decode(trimmed)
}

func polymod(symbols []byte) uint64 {
	c := uint64(1)
	for _, d := range symbols {
		c0 := c >> 35
		c = ((c & 0x07ffffffff) << 5) ^ uint64(d)
		for i := 0; i < 5; i++ {
			if (c0>>i)&1 != 0 {
				c ^= polymodGen[i]
			}
		}
	}
	return c
}

// Equal reports whether two addresses have the same network, type, and payload.
func (a Address) Equal(b Address) bool {
	return a.Network == b.Network && a.Type == b.Type && bytes.Equal(a.Payload[:], b.Payload[:])
}

// IsDecodeReason checks whether err is a *DecodeError with the given reason.
func IsDecodeReason(err error, reason string) bool {
	var de *DecodeError
	return errors.As(err, &de) && de.Reason == reason
}
