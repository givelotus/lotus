package main

import (
	"math/big"
	"testing"
)

// Shared with tests/block-header.test.mjs, which checks the page's difficulty.
func TestDifficultyVectors(t *testing.T) {
	diffOne, _ := compactTarget(0x1d00ffff)
	for bits, want := range map[uint32]string{441396081: "211911.393940211604010049", 486604799: "1", 438831152: "419088.913039"} {
		target, err := compactTarget(bits)
		if err != nil {
			t.Fatal(err)
		}
		got := decimalTextRat(new(big.Rat).SetFrac(diffOne, target), 24)
		if len(got) > len(want) {
			got = got[:len(want)]
		}
		if got != want {
			t.Fatalf("bits %d: difficulty %s, want %s", bits, got, want)
		}
	}
}
