package main

import (
	"math/big"
	"testing"
)

func TestRewardShareRoundsOddPayoutDown(t *testing.T) {
	for payout, want := range map[int64]int64{0: 0, 1: 0, 2: 1, 3: 1, 11814330480703: 5907165240351} {
		if got := rewardShare.share(big.NewInt(payout)); got.Int64() != want {
			t.Fatalf("half of %d = %v, want %d", payout, got, want)
		}
	}
	if unobservedReward.share(big.NewInt(7)) != nil || rewardShare.share(nil) != nil {
		t.Fatal("unobserved and unknown payouts stay null")
	}
}

func TestPriceSnapshotBasis(t *testing.T) {
	gross := func(v int64) *big.Int { return big.NewInt(v) }
	blocks := []oracleBlockMetric{
		{height: 0, time: 1767225600, bits: 0x1e7fffff, grossNativeCoinbasePayout: gross(999)},
		{height: 1, time: 1767225720, bits: 0x1e7fffff, grossNativeCoinbasePayout: gross(5_000_000_001)},
		{height: 2, time: 1767225840, bits: 0x1e7fffff, grossNativeCoinbasePayout: gross(5_000_000_000)},
	}
	elec := []sourceRecord{{ID: "e", EffectiveFrom: "2026-01-01", Value: "0.1"}}
	eff := []sourceRecord{{ID: "f", EffectiveFrom: "2026-01-01", Value: "50"}}
	half := computePriceSnapshotData(blocks, 3, "x", rewardShare, elec, eff)
	none := computePriceSnapshotData(blocks, 3, "x", unobservedReward, elec, eff)
	cov := half["calculation_coverage"].(map[string]any)
	// Genesis is excluded; floor((5000000001 + 5000000000) / 2).
	if cov["matching_reward_atoms"] != "5000000000" || cov["payout_known_blocks"] != "2" || cov["priced_blocks"] != "2" {
		t.Fatalf("half coverage = %+v", cov)
	}
	a := half["assumptions"].(map[string]any)
	share, _ := a["reward_share"].(map[string]any)
	if a["reward_basis"] != "native_coinbase_payout_share" || share["numerator"] != "1" || share["denominator"] != "2" {
		t.Fatalf("half assumptions = %+v", a)
	}
	if half["avg_coinbase_payout_atoms"] != "5000000000" {
		t.Fatalf("average coinbase payout stays gross: %v", half["avg_coinbase_payout_atoms"])
	}
	// 2 blocks × 2^9 expected hashes × 50 J/GH over 5000000000 matching atoms.
	work := new(big.Int).Mul(big.NewInt(2), expectedHashesFor(t, 0x1e7fffff))
	want := new(big.Rat).Quo(new(big.Rat).Mul(new(big.Rat).SetFrac(work, big.NewInt(joulesPerKwhPerGiga)), big.NewRat(50, 1)), big.NewRat(5000000000, atomsPerXPI))
	if got := *half["avu_per_xpi"].(*string); got != decimalTextRat(want, 24) {
		t.Fatalf("avu_per_xpi = %s, want %s", got, decimalTextRat(want, 24))
	}
	if none["avu_per_xpi"] != (*string)(nil) || none["usd_per_xpi"] != (*string)(nil) || none["assumptions"].(map[string]any)["reward_share"] != nil {
		t.Fatalf("unobserved reward must stay null: %+v", none)
	}
}

func expectedHashesFor(t *testing.T, bits uint32) *big.Int {
	w, _, _ := targetFacts(bits)
	if w == nil {
		t.Fatal("invalid bits")
	}
	return w
}

func TestPriceOracleCapabilityFollowsBasis(t *testing.T) {
	for basis, want := range map[rewardBasis]bool{rewardShare: true, unobservedReward: false} {
		state := jsonObject{"capabilities": jsonObject{"blocks": true, "transactions": true, "outputs": true}}
		injectStatusCapabilities(state, basis)
		if state["capabilities"].(jsonObject)["price_oracle"] != want {
			t.Fatalf("%s price_oracle = %v", basis.name, state["capabilities"])
		}
	}
}
