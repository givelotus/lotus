package main

import (
	"math/big"
	"testing"
)

func TestRewardShareRoundsOddPayoutDown(t *testing.T) {
	for payout, want := range map[int64]int64{0: 0, 1: 0, 2: 1, 3: 1, 11814330480703: 5907165240351} {
		if got := mainnetRewardShare.share(big.NewInt(payout)); got.Int64() != want {
			t.Fatalf("half of %d = %v, want %d", payout, got, want)
		}
	}
	if testnetRewardBasis.share(big.NewInt(7)).Int64() != 7 || unobservedReward.share(big.NewInt(7)) != nil || mainnetRewardShare.share(nil) != nil {
		t.Fatal("whole basis keeps the payout; unobserved and unknown payouts stay null")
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
	half := computePriceSnapshotData(blocks, 3, "x", mainnetRewardShare, elec, eff)
	whole := computePriceSnapshotData(blocks, 3, "x", testnetRewardBasis, elec, eff)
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
	if w := whole["assumptions"].(map[string]any); w["reward_basis"] != "native_coinbase_payout" || w["reward_share"] != nil ||
		whole["calculation_coverage"].(map[string]any)["matching_reward_atoms"] != "10000000001" {
		t.Fatalf("whole basis changed: %+v", whole)
	}
	h, _ := new(big.Rat).SetString(*half["avu_per_xpi"].(*string))
	w, _ := new(big.Rat).SetString(*whole["avu_per_xpi"].(*string))
	if r := new(big.Rat).Quo(h, w); r.Cmp(big.NewRat(2, 1)) < 0 || r.Cmp(big.NewRat(20000000004, 10000000000)) > 0 {
		t.Fatalf("half basis is about twice the whole: %v", r.FloatString(12))
	}
	if none["avu_per_xpi"] != (*string)(nil) || none["usd_per_xpi"] != (*string)(nil) {
		t.Fatalf("unobserved reward must stay null: %v %v", none["avu_per_xpi"], none["usd_per_xpi"])
	}
}

func TestPriceOracleCapabilityFollowsBasis(t *testing.T) {
	for basis, want := range map[rewardBasis]bool{mainnetRewardShare: true, testnetRewardBasis: true, unobservedReward: false} {
		state := jsonObject{"capabilities": jsonObject{"blocks": true, "transactions": true, "outputs": true}}
		injectStatusCapabilities(state, basis)
		if state["capabilities"].(jsonObject)["price_oracle"] != want {
			t.Fatalf("%s price_oracle = %v", basis.name, state["capabilities"])
		}
	}
}
