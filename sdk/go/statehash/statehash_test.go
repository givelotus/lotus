package statehash

import (
	"encoding/hex"
	"errors"
	"math"
	"math/big"
	"testing"
)

func TestDaemonStateHashVectors(t *testing.T) {
	// Official daemon/lotusd test_vm.cpp StateHashAndVerify vectors
	// (mirrored in tools/lotus-v2-reference/tests/test_vm_later_opcodes.py).
	mustHex := func(s string) []byte {
		b, err := hex.DecodeString(s)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}

	empty64 := make([][]byte, 64)
	for i := range empty64 {
		empty64[i] = []byte{}
	}

	cases := []struct {
		name  string
		items [][]byte
		want  string
	}{
		{
			name:  "k=0",
			items: nil,
			want:  "96eee33bbe46bf236d8d62e0eed81c6f7695ac95df2071fab56229ff07b548c1",
		},
		{
			name:  "k=1 empty",
			items: [][]byte{{}},
			want:  "a21a3e0b769a1ad0436b71d2f44346b83bfaae60742b7271f5c0fbbabeb0206f",
		},
		{
			name:  "k=2 aa and 16-byte seq",
			items: [][]byte{mustHex("aa"), mustHex("000102030405060708090a0b0c0d0e0f")},
			want:  "2459ef9db65892721e3e323af861f9c34df13b8003a0cbfce1bd50ceb6d45342",
		},
		{
			name:  "k=3 mixed",
			items: [][]byte{mustHex("01"), {}, mustHex("0203")},
			want:  "32fea5ab7432774b343fa014c66d162363c1edf00c3431c30fe978d8dc702422",
		},
		{
			name:  "k=64 empty",
			items: empty64,
			want:  "dccb34299c06fae7abc5fd3ffe75216eca873b89e9d819d05aa79292e13aa410",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := Hash(tc.items...)
			if err != nil {
				t.Fatalf("Hash error: %v", err)
			}
			if hex.EncodeToString(got[:]) != tc.want {
				t.Fatalf("Hash = %x, want %s", got, tc.want)
			}
		})
	}

	// k=65 must fail.
	tooMany := make([][]byte, 65)
	if _, err := Hash(tooMany...); !errors.Is(err, ErrTooManyItems) {
		t.Fatalf("expected ErrTooManyItems, got %v", err)
	}
}

func TestInt128CodecRoundTrip(t *testing.T) {
	int64Vals := []int64{0, 1, -1, 42, -42, math.MaxInt64, math.MinInt64}
	for _, v := range int64Vals {
		enc := EncodeInt64(v)
		got, err := DecodeInt64(enc[:])
		if err != nil || got != v {
			t.Fatalf("int64 round-trip(%d): got %d, err %v", v, got, err)
		}
		// Must match EncodeBigInt.
		bigEnc, err := EncodeBigInt(big.NewInt(v))
		if err != nil || bigEnc != enc {
			t.Fatalf("EncodeBigInt(%d) = %x, want %x (err=%v)", v, bigEnc, enc, err)
		}
	}

	uint64Vals := []uint64{0, 1, 1000, math.MaxInt64, math.MaxUint64}
	for _, v := range uint64Vals {
		enc := EncodeUint64(v)
		got, err := DecodeUint64(enc[:])
		if err != nil || got != v {
			t.Fatalf("uint64 round-trip(%d): got %d, err %v", v, got, err)
		}
	}

	// Extreme int128 bounds.
	for _, v := range []*big.Int{minInt128, maxInt128} {
		enc, err := EncodeBigInt(v)
		if err != nil {
			t.Fatalf("EncodeBigInt(%s) failed: %v", v, err)
		}
		got, err := DecodeBigInt(enc[:])
		if err != nil || got.Cmp(v) != 0 {
			t.Fatalf("DecodeBigInt(%s) = %s, err=%v", v, got, err)
		}
	}

	// Out-of-range int128.
	overMax := new(big.Int).Add(maxInt128, big.NewInt(1))
	underMin := new(big.Int).Sub(minInt128, big.NewInt(1))
	if _, err := EncodeBigInt(overMax); !errors.Is(err, ErrIntOverflow) {
		t.Fatalf("expected ErrIntOverflow for max+1, got %v", err)
	}
	if _, err := EncodeBigInt(underMin); !errors.Is(err, ErrIntOverflow) {
		t.Fatalf("expected ErrIntOverflow for min-1, got %v", err)
	}
}

func TestBoolAndTupleBuilder(t *testing.T) {
	f := EncodeBool(false)
	tr := EncodeBool(true)
	if b, err := DecodeBool(f[:]); err != nil || b {
		t.Fatalf("DecodeBool(false) = %v, %v", b, err)
	}
	if b, err := DecodeBool(tr[:]); err != nil || !b {
		t.Fatalf("DecodeBool(true) = %v, %v", b, err)
	}
	bad := EncodeInt64(2)
	if _, err := DecodeBool(bad[:]); !errors.Is(err, ErrInvalidBool) {
		t.Fatalf("expected ErrInvalidBool for N(2), got %v", err)
	}

	var pkh [20]byte
	pkh[0] = 0xab
	var gridHash [32]byte
	gridHash[31] = 0xcd

	h1, err := NewTuple().
		Bytes20(pkh).
		Int64(2).
		Uint64(500).
		Bool(true).
		Bytes32(gridHash).
		Hash()
	if err != nil {
		t.Fatalf("Tuple.Hash failed: %v", err)
	}
	e2 := EncodeInt64(2)
	e500 := EncodeUint64(500)
	h2 := MustHash(pkh[:], e2[:], e500[:], tr[:], gridHash[:])
	if h1 != h2 {
		t.Fatalf("Tuple.Hash mismatch: %x != %x", h1, h2)
	}
}
