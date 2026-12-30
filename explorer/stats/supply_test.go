package main

import (
	"context"
	"encoding/json"
	"errors"
	"math/big"
	"net/url"
	"os"
	"strconv"
	"testing"
	"time"
)

func readJSON(t *testing.T, path string, into any) {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, into); err != nil {
		t.Fatal(err)
	}
}

// The subsidy rule against the reference model, for every network.
func TestSharedIssuanceVectors(t *testing.T) {
	var vectors struct {
		Treasury struct {
			Branch string `json:"branch_root"`
		} `json:"default_treasury"`
		Chains []struct {
			Name  string `json:"name"`
			Start struct {
				Bits      uint32 `json:"bits"`
				Reserve   string `json:"bootstrap_reserve"`
				Reference string `json:"ref_work_acc"`
			} `json:"start"`
			Blocks []struct {
				Bits      uint32 `json:"bits"`
				Subsidy   string `json:"subsidy"`
				Reserve   string `json:"bootstrap_reserve"`
				Reference string `json:"ref_work_acc"`
			} `json:"blocks"`
		} `json:"chains"`
	}
	readJSON(t, "../../tools/lotus-v2-reference/vectors/issuance_vectors.json", &vectors)
	if vectors.Treasury.Branch != defaultTreasuryBranch {
		t.Fatalf("treasury branch %s, want %s", defaultTreasuryBranch, vectors.Treasury.Branch)
	}
	seen := make(map[string]bool)
	for _, chain := range vectors.Chains {
		seen[chain.Name] = true
		state, err := genesisIssuance(chain.Start.Bits)
		if err != nil {
			t.Fatal(err)
		}
		if chain.Name == "reserve-runs-out" {
			state.reserve.SetString(chain.Start.Reserve, 10)
		}
		if state.reserve.String() != chain.Start.Reserve || state.reference.String() != chain.Start.Reference {
			t.Fatalf("%s starts at %s, %s", chain.Name, &state.reserve, &state.reference)
		}
		for i, want := range chain.Blocks {
			subsidy, err := state.next(want.Bits)
			if err != nil {
				t.Fatal(err)
			}
			if subsidy.String() != want.Subsidy || state.reserve.String() != want.Reserve || state.reference.String() != want.Reference {
				t.Fatalf("%s block %d: subsidy %s, reserve %s, reference %s; want %+v", chain.Name, i+1, subsidy, &state.reserve, &state.reference, want)
			}
		}
	}
	for _, name := range []string{"mainnet", "testnet", "regtest", "reserve-runs-out"} {
		if !seen[name] {
			t.Fatalf("no vectors for %s", name)
		}
	}
}

// Mainnet blocks 0 to 107 as the public API reported them: each row is the
// block's bits, atoms spent, atoms sent, coinbase payout and its last output.
// Every one claimed its whole subsidy and half its fees.
func TestMainnetSupply(t *testing.T) {
	var rows [][5]any
	readJSON(t, "testdata/mainnet-blocks-0-107-money.json", &rows)
	var chain supplyChain
	var last supplyRow
	for i, row := range rows {
		amount := func(n int) *big.Int { v, _ := new(big.Int).SetString(row[n].(string), 10); return v }
		fact := supplyFact{block: block{height: int64(i)}, bits: uint32(row[0].(float64)), fees: new(big.Int).Sub(amount(1), amount(2)), coinbase: amount(3), burned: new(big.Int)}
		var err error
		if last, err = chain.add(fact); err != nil {
			t.Fatal(err)
		}
		half := new(big.Int).Rsh(new(big.Int).Add(fact.fees, bigOne), 1)
		if last.protocolBurn.Cmp(half) != 0 {
			t.Fatalf("block %d burned %s, want half its fees, %s", i, last.protocolBurn, half)
		}
		if quarter := new(big.Int).Rsh(fact.coinbase, 2); quarter.Cmp(amount(4)) != 0 {
			t.Fatalf("block %d paid the treasury %s of %s", i, amount(4), fact.coinbase)
		}
	}
	if last.issued != "1186469496846440" || last.protocolBurned != "41873" || last.outputBurnt != "0" {
		t.Fatalf("totals through block 107: %+v", last)
	}
}

func TestCoinbaseSplit(t *testing.T) {
	treasury := func(amount int64) paidOutput { return paidOutput{amount, defaultTreasuryBranch} }
	to := func(amount int64) paidOutput { return paidOutput{amount, digest(9)} }
	for _, tc := range []struct {
		name string
		paid []paidOutput
		want coinbaseSplit
		ok   bool
	}{
		{"solo", []paidOutput{to(76), treasury(25)}, coinbaseSplit{76, 0, 25}, true},
		{"pool with its fee to the treasury's address", []paidOutput{to(40), to(56), treasury(4), treasury(33)}, coinbaseSplit{100, 0, 33}, true},
		{"solo with a staking reward", []paidOutput{to(51), to(25), treasury(25)}, coinbaseSplit{51, 25, 25}, true},
		{"pool with a staking reward", []paidOutput{to(30), to(19), to(2), to(25), treasury(25)}, coinbaseSplit{51, 25, 25}, true},
		{"staking reward to the treasury's address", []paidOutput{to(51), treasury(25), treasury(25)}, coinbaseSplit{51, 25, 25}, true},
		{"a worker paid as much as a staker", []paidOutput{to(25), to(51), treasury(25)}, coinbaseSplit{76, 0, 25}, true},
		{"three equal workers", []paidOutput{to(25), to(25), to(25), treasury(25)}, coinbaseSplit{}, false},
		{"two equal workers and a staker", []paidOutput{to(25), to(25), to(25), treasury(25)}, coinbaseSplit{}, false},
		{"another treasury slate", []paidOutput{to(76), to(25)}, coinbaseSplit{}, false},
		{"a slate of two", []paidOutput{to(76), to(13), treasury(12)}, coinbaseSplit{}, false},
		{"another share", []paidOutput{to(80), treasury(20)}, coinbaseSplit{}, false},
		{"no treasury", []paidOutput{to(101)}, coinbaseSplit{}, false},
		{"only the treasury", []paidOutput{treasury(25)}, coinbaseSplit{}, false},
		{"nothing", []paidOutput{to(0), treasury(0)}, coinbaseSplit{}, false},
		{"empty", nil, coinbaseSplit{}, false},
	} {
		if got, ok := splitCoinbase(tc.paid); ok != tc.ok || got != tc.want {
			t.Errorf("%s: %+v %v", tc.name, got, ok)
		}
	}
}

// fixtureMoney has every block after genesis spend 1,000 atoms and send 900,
// one of them to a burn output, and claim its whole entitlement: the subsidy
// and 50. Height 3 pays a staking reward too.
func fixtureMoney(t *testing.T) (func(block) (blockMoney, bool), []int64) {
	t.Helper()
	state, err := genesisIssuance(fixtureBits)
	if err != nil {
		t.Fatal(err)
	}
	subsidies := []int64{0}
	for range 8 {
		subsidy, err := state.next(fixtureBits)
		if err != nil {
			t.Fatal(err)
		}
		subsidies = append(subsidies, subsidy.Int64())
	}
	return func(b block) (blockMoney, bool) {
		if b.height == 0 {
			return blockMoney{paid: []paidOutput{{100_000_000, ""}}}, true
		}
		claim := subsidies[b.height] + 50
		quarter := claim / 4
		paid := []paidOutput{{claim - quarter, digest(9)}, {quarter, defaultTreasuryBranch}}
		if b.height == 3 {
			paid = []paidOutput{{claim - 2*quarter, digest(9)}, {quarter, digest(8)}, {quarter, defaultTreasuryBranch}}
		}
		return blockMoney{spent: 1000, sent: 900, burned: 1, paid: paid}, true
	}, subsidies
}

func supplyQuery(t *testing.T) economicQuery {
	t.Helper()
	q, err := parseEconomicQuery(url.Values{"from": {"2026-11-28T00:00:00Z"}, "to": {"2026-12-03T00:00:00Z"}, "interval": {"1d"}})
	if err != nil {
		t.Fatal(err)
	}
	return q
}

func assertSupply(t *testing.T, series economicSeries, issued, blocks int64) {
	t.Helper()
	if series.Supply == nil || series.Rewards == nil {
		t.Fatalf("no supply through %s", series.AsOf.Height)
	}
	if series.Supply.ThroughHeight != series.AsOf.Height || series.Rewards.Height != series.AsOf.Height {
		t.Fatalf("supply of another block: %+v %+v", series.Supply, series.Rewards)
	}
	number := func(n int64) string { return strconv.FormatInt(n, 10) }
	if series.Supply.GrossIssuanceAtoms != number(issued) || series.Supply.CumulativeBurnedAtoms != number(50*blocks) ||
		series.Supply.CirculatingAtoms != number(issued-51*blocks) {
		t.Fatalf("supply %+v, want %d issued over %d blocks", *series.Supply, issued, blocks)
	}
	last := series.Items[len(series.Items)-1].Supply
	if last.CirculatingAtoms != series.Supply.CirculatingAtoms || last.CumulativeBurnedAtoms != series.Supply.CumulativeBurnedAtoms ||
		last.CumulativeIssuanceAtoms != series.Supply.GrossIssuanceAtoms {
		t.Fatalf("the last bucket ends at %+v, the supply is %+v", last, series.Supply)
	}
	var sums [3]int64
	for _, item := range series.Items {
		for i, text := range []string{item.Supply.IssuanceAtoms, item.Supply.BurnedAtoms, item.Supply.NetIssuanceAtoms} {
			n, err := strconv.ParseInt(text, 10, 64)
			if err != nil {
				t.Fatal(err)
			}
			sums[i] += n
		}
	}
	if sums != [3]int64{issued, 50 * blocks, issued - 51*blocks} {
		t.Fatalf("buckets add up to %v", sums)
	}
}

// A database filled before the supply columns existed keeps serving while they
// are filled, and shows no supply until they reach the tip.
func TestPostgresSupply(t *testing.T) {
	pg := newTestPostgres(t)
	admin := pg.open(t, fixtureAdmin)
	s, fixture := economicTestSource(t)
	ctx, cancel := context.WithTimeout(t.Context(), 40*time.Second)
	defer cancel()
	initStatsRoles(t, ctx, pg, admin, s.id)
	writer := store{db: pg.open(t, "lotus_stats_ingest"), id: s.id, hashOrder: s.nodeHashOrder()}
	reader := store{db: pg.open(t, "lotus_stats_reader"), id: s.id, hashOrder: s.nodeHashOrder()}
	q := supplyQuery(t)
	read := func() economicSeries {
		t.Helper()
		series, err := reader.economicHistory(ctx, q)
		if err != nil {
			t.Fatal(err)
		}
		return series
	}
	text := func(n int64) string { return strconv.FormatInt(n, 10) }
	readBlocks := func() []blockPoint {
		t.Helper()
		perBlock := q
		perBlock.interval = intervalBlock
		series, err := reader.economicHistory(ctx, perBlock)
		if err != nil {
			t.Fatal(err)
		}
		return series.Points
	}
	poll := func() {
		t.Helper()
		if err := reconcile(ctx, writer, s); err != nil {
			t.Fatal(err)
		}
	}
	poll()
	money, subsidies := fixtureMoney(t)
	issued := func(tip int) (total int64) {
		for _, subsidy := range subsidies[:tip+1] {
			total += subsidy
		}
		return total
	}

	// The node answers only through height 1: two blocks are stored, and the
	// published revision stays as it is.
	fixture.setMoney(func(b block) (blockMoney, bool) {
		if b.height > 1 {
			return blockMoney{}, false
		}
		return money(b)
	})
	if err := backfillSupply(ctx, writer, s); err == nil {
		t.Fatal("a missing block total was not reported")
	}
	var filled int
	if err := admin.QueryRow(ctx, `SELECT count(issued_total_atoms) FROM lotus_stats.blocks`).Scan(&filled); err != nil || filled != 2 {
		t.Fatalf("filled %d blocks: %v", filled, err)
	}
	partial := read()
	if partial.Supply != nil || partial.Rewards != nil || partial.Revision != "1" || !partial.Fresh || partial.Items[0].Supply != nil {
		t.Fatalf("partial totals shown: %+v", partial)
	}
	if points := readBlocks(); len(points) != 4 || points[0].blockIssuance != (blockIssuance{}) {
		t.Fatalf("partial issuance shown: %+v", points)
	}

	fixture.setMoney(money)
	if err := backfillSupply(ctx, writer, s); err != nil {
		t.Fatal(err)
	}
	complete := read()
	if complete.Revision != "2" || !complete.Fresh {
		t.Fatalf("completed supply did not publish a revision: %+v", complete)
	}
	assertSupply(t, complete, issued(3), 3)
	rewards, claim := complete.Rewards, subsidies[3]+50
	assertDecimal(t, rewards.TreasuryAtoms, strconv.FormatInt(claim/4, 10))
	assertDecimal(t, rewards.StakerAtoms, strconv.FormatInt(claim/4, 10))
	assertDecimal(t, rewards.MinerAtoms, strconv.FormatInt(claim-2*(claim/4), 10))
	assertDecimal(t, rewards.CoinbasePayoutAtoms, "5003")
	if rewards.TotalSubsidyAtoms != strconv.FormatInt(subsidies[3], 10) || rewards.BurnedFeesAtoms != "50" || rewards.NetIssuanceAtoms != strconv.FormatInt(subsidies[3]-51, 10) {
		t.Fatalf("rewards of the tip: %+v", rewards)
	}
	// Each block's own subsidy, and what it paid.
	points := readBlocks()
	if len(points) != 4 || points[0].blockIssuance != (blockIssuance{}) {
		t.Fatalf("genesis is not a block of issuance: %+v", points)
	}
	for i, p := range points[1:] {
		i++
		claim := subsidies[i] + 50
		if p.IssuanceAtoms == nil || *p.IssuanceAtoms != text(subsidies[i]) {
			t.Fatalf("issuance of block %d: %+v", i, p)
		}
		if i == 1 || i == 2 {
			assertDecimal(t, p.MinerAtoms, text(claim-claim/4))
			assertDecimal(t, p.TreasuryAtoms, text(claim/4))
		}
	}
	// Genesis does not lower the mean of its run. Runs of two count back from the last block, whose height finds the point.
	pairs := []blockPoint{{ThroughHeight: "1"}, {ThroughHeight: "3"}}
	tx := must(reader.db.Begin(ctx))
	if err := readBlockIssuance(ctx, tx, 0, 0, 3, 2, pairs); err != nil {
		t.Fatal(err)
	}
	_ = tx.Rollback(ctx)
	assertDecimal(t, pairs[0].IssuanceAtoms, text(subsidies[1]))
	assertDecimal(t, pairs[1].IssuanceAtoms, text((subsidies[2]+subsidies[3])/2))
	if err := backfillSupply(ctx, writer, s); err != nil || read().Revision != "2" {
		t.Fatalf("a filled database was filled again: %v", err)
	}

	// New blocks carry their supply from the first revision that has them.
	extended := append(testChain(), block{4, firstDay + 86500, 2, digest(14), digest(4)}, block{5, firstDay + 90000, 2, digest(15), digest(14)})
	fixture.set(extended, "", true)
	poll()
	assertSupply(t, read(), issued(5), 5)

	// A reorganization to fewer blocks takes the detached amounts with it.
	fork := testFork()
	fixture.set(fork, "", true)
	poll()
	forked := read()
	assertSupply(t, forked, issued(3), 3)

	// A voted treasury slate leaves the split unknown and the supply known.
	fixture.setMoney(func(b block) (blockMoney, bool) {
		m, ok := money(b)
		if b.height == 4 {
			m.paid[1].branch = digest(7)
		}
		return m, ok
	})
	fork = append(fork, block{4, firstDay + 172900, 2, digest(7), digest(6)})
	fixture.set(fork, "", true)
	poll()
	voted := read()
	assertSupply(t, voted, issued(4), 4)
	if voted.Rewards.MinerAtoms != nil || voted.Rewards.StakerAtoms != nil || voted.Rewards.TreasuryAtoms != nil {
		t.Fatalf("guessed a split: %+v", voted.Rewards)
	}
	if last := voted.Items[len(voted.Items)-1].Supply; last.MinerAtoms != nil || last.TreasuryAtoms != nil || voted.Items[0].Supply.MinerAtoms == nil {
		t.Fatalf("a bucket's split does not follow its blocks: %+v", last)
	}
	if last := readBlocks()[4]; last.MinerAtoms != nil || last.TreasuryAtoms != nil || last.IssuanceAtoms == nil {
		t.Fatalf("guessed a block's split: %+v", last)
	}

	// Facts that break the subsidy rule hide the supply, never the blocks.
	fixture.setMoney(func(b block) (blockMoney, bool) {
		m, ok := money(b)
		if b.height == 5 {
			m.paid[0].amount += 51
		}
		return m, ok
	})
	fork = append(fork, block{5, firstDay + 173000, 2, digest(11), digest(7)})
	fixture.set(fork, "", true)
	poll()
	if broken := read(); broken.AsOf.Height != "5" || !broken.Fresh || broken.Supply != nil {
		t.Fatalf("impossible supply: %+v", broken)
	}
	if err := backfillSupply(ctx, writer, s); !errors.Is(err, errSupplyFacts) {
		t.Fatalf("impossible supply was not reported: %v", err)
	}
	fixture.setMoney(money)
	if err := backfillSupply(ctx, writer, s); err != nil {
		t.Fatal(err)
	}
	assertSupply(t, read(), issued(5), 5)
}
