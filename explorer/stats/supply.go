package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"math/big"
	"net/url"
	"strconv"
	"time"

	"github.com/givelotus/lotus/explorer/stats/chronikpb"
	"github.com/jackc/pgx/v5"
)

// The subsidy rule (docs/lotus/monetary.md). Every network runs it with these
// constants and differs only in the work of its genesis block. It is tested
// against the reference model's vectors.
const (
	bootstrapShift = 22
	referenceShift = 19
	genesisTail    = 2_400_000_000_000 // atoms
)

var (
	genesisReserve     = new(big.Int).Mul(big.NewInt(42_000_000_000_000), big.NewInt(1_000_000)) // atoms
	genesisTailSquared = new(big.Int).Mul(big.NewInt(genesisTail), big.NewInt(genesisTail))
)

// defaultTreasuryBranch is the output branch of the default treasury slate on
// the public networks, in the node's byte order (the same vector file).
const defaultTreasuryBranch = "06415db4080236962a19bded2a14d32fc4c9502553f21e84344050607669f055"

// Supply rows written per poll. Each block needs three small reads, and the
// node answers one client's detailed read at a time: a larger batch would
// crowd out the Explorer's own readers.
const supplyBlockBudget = 256

// issuance is what the subsidy of the next block depends on.
type issuance struct {
	reserve, reference, work big.Int
}

func genesisIssuance(bits uint32) (*issuance, error) {
	work, _, err := targetFacts(bits)
	if err != nil {
		return nil, err
	}
	s := &issuance{}
	s.reserve.Set(genesisReserve)
	s.work.Set(work)
	s.reference.Lsh(work, referenceShift)
	return s, nil
}

// next returns the subsidy of the block after s and moves s on to that block.
func (s *issuance) next(bits uint32) (*big.Int, error) {
	work, _, err := targetFacts(bits)
	if err != nil {
		return nil, err
	}
	average := new(big.Int).Rsh(&s.reference, referenceShift)
	if average.Sign() <= 0 {
		return nil, errors.New("invalid carried work average")
	}
	bootstrap := new(big.Int)
	if s.reserve.Sign() > 0 {
		bootstrap.Rsh(&s.reserve, bootstrapShift)
		if bootstrap.Sign() == 0 {
			bootstrap.SetInt64(1)
		}
	}
	tail := new(big.Int).Mul(genesisTailSquared, &s.work)
	tail.Sqrt(tail.Quo(tail, average))
	s.reserve.Sub(&s.reserve, bootstrap)
	s.work.Set(work)
	s.reference.Add(&s.reference, work).Sub(&s.reference, average)
	return tail.Add(tail, bootstrap), nil
}

// coinbaseSplit is who a coinbase paid.
type coinbaseSplit struct{ miner, staker, treasury int64 }

// splitCoinbase reads the split from the coinbase's own outputs, because it is
// node policy and not a consensus rule. A node pays the miner (in a pool, its
// workers and its fee), then the staking reward, then the treasury; the last
// two each get a quarter of the total, rounded down. The treasury share is
// recognized only as that exact amount paid to the default treasury in the last
// output, and the staking reward as the same amount just before it. Anything
// else, such as a treasury slate chosen by vote, is unknown (false).
func splitCoinbase(paid []paidOutput) (coinbaseSplit, bool) {
	var total int64
	for _, o := range paid {
		total += o.amount
	}
	quarter, last := total/4, len(paid)-1
	if last < 1 || quarter == 0 || paid[last] != (paidOutput{quarter, defaultTreasuryBranch}) {
		return coinbaseSplit{}, false
	}
	quarters := 0
	for _, o := range paid[:last] {
		if o.amount == quarter {
			quarters++
		}
	}
	if quarters > 1 {
		return coinbaseSplit{}, false // A worker's payout or the staking reward.
	}
	split := coinbaseSplit{miner: total - quarter, treasury: quarter}
	if last > 1 && paid[last-1].amount == quarter {
		split.miner -= quarter
		split.staker = quarter
	}
	return split, true
}

// supplyFact is what the node reports about one block's money.
type supplyFact struct {
	block                   block
	bits                    uint32
	fees, coinbase, burned  *big.Int
	miner, staker, treasury *string // nil together: the split is unknown
}

func (s source) blockSupply(ctx context.Context, obs observation, b block) (supplyFact, error) {
	fact := supplyFact{block: b, fees: new(big.Int), coinbase: new(big.Int), burned: new(big.Int)}
	var raw chronikpb.Block
	if err := s.get(ctx, "/block/"+strconv.FormatInt(b.height, 10), nil, &raw); err != nil {
		return fact, err
	}
	info := raw.GetBlockInfo()
	if hash, ok := pbHash(info.GetHash()); !ok || hash != b.hash || int64(info.GetHeight()) != b.height {
		return fact, errors.New("block totals belong to another block")
	}
	fact.bits = info.GetNBits()
	if b.height == 0 {
		// The genesis outputs never enter the coin set and are not issuance.
		zero := "0"
		fact.miner, fact.staker, fact.treasury = &zero, &zero, &zero
		return fact, nil
	}
	var sums [4]*big.Int
	for i, text := range []string{info.GetSumInputSats(), info.GetSumNormalOutputSats(), info.GetSumCoinbaseOutputSats(), info.GetSumBurnedSats()} {
		n, ok := new(big.Int).SetString(text, 10)
		if !ok || len(text) > 39 || !digits.MatchString(text) {
			return fact, errors.New("invalid block total")
		}
		sums[i] = n
	}
	fact.fees.Sub(sums[0], sums[1])
	if fact.fees.Sign() < 0 {
		return fact, errors.New("block spends less than it pays")
	}
	fact.coinbase, fact.burned = sums[2], sums[3]
	var txs chronikpb.LotusBlockTxsResponse
	if err := s.get(ctx, "/explorer/blocks/"+s.urlHash(b.hash)+"/transactions", url.Values{
		"page_size": {"1"}, "snapshot_token": {obs.token},
	}, &txs); err != nil {
		return fact, err
	}
	if err := s.checkPinnedEnvelope(obs, txs.GetSnapshotToken(), txs.GetSnapshot(), txs.GetCoverage()); err != nil {
		return fact, err
	}
	if _, err := exactNativePage(len(txs.GetItems()), txs.GetExhausted(), txs.GetNextCursor(), 1, b.txs == 1); err != nil {
		return fact, err
	}
	coinbase, err := validateTx(b, obs, txs.GetItems()[0], 0)
	if err != nil || coinbase.outputs > maxNativeOutputs {
		return fact, err // Too many outputs to read: the split stays unknown.
	}
	outputs, err := s.readTxOutputs(ctx, obs, b, coinbase, coinbase.outputs)
	if err != nil {
		return fact, err
	}
	if split, ok := splitCoinbase(outputs.paid); ok {
		fact.miner = decimal(big.NewInt(split.miner))
		fact.staker = decimal(big.NewInt(split.staker))
		fact.treasury = decimal(big.NewInt(split.treasury))
	}
	return fact, nil
}

// collectSupply reads ascending blocks and returns those it could read before
// the first failure.
func (s source) collectSupply(ctx context.Context, obs observation, blocks []block) ([]supplyFact, error) {
	facts := make([]supplyFact, 0, len(blocks))
	for _, b := range blocks {
		fact, err := s.blockSupply(ctx, obs, b)
		if err != nil {
			return facts, fmt.Errorf("supply facts at height %d: %w", b.height, err)
		}
		facts = append(facts, fact)
	}
	return facts, nil
}

// supplyRow is a block's own amounts, the issuance state it leaves and the
// totals from genesis through it.
type supplyRow struct {
	fact                                supplyFact
	subsidy, protocolBurn               *big.Int
	reserve, reference                  string
	issued, protocolBurned, outputBurnt string
}

// supplyChain carries the subsidy rule and the totals from block to block.
type supplyChain struct {
	state                               *issuance
	issued, protocolBurned, outputBurnt big.Int
}

func (c *supplyChain) add(fact supplyFact) (supplyRow, error) {
	row := supplyRow{fact: fact, subsidy: new(big.Int), protocolBurn: new(big.Int)}
	var err error
	if fact.block.height == 0 {
		c.state, err = genesisIssuance(fact.bits)
	} else {
		row.subsidy, err = c.state.next(fact.bits)
	}
	if err != nil {
		return row, err
	}
	// Half the fees, what token outputs burn and anything a miner left unclaimed.
	row.protocolBurn.Add(row.subsidy, fact.fees).Sub(row.protocolBurn, fact.coinbase)
	if row.protocolBurn.Sign() < 0 {
		return row, fmt.Errorf("block %d pays more than its subsidy and fees", fact.block.height)
	}
	row.reserve, row.reference = c.state.reserve.String(), c.state.reference.String()
	row.issued = c.issued.Add(&c.issued, row.subsidy).String()
	row.protocolBurned = c.protocolBurned.Add(&c.protocolBurned, row.protocolBurn).String()
	row.outputBurnt = c.outputBurnt.Add(&c.outputBurnt, fact.burned).String()
	return row, nil
}

var errSupplyFacts = errors.New("supply facts disagree with the subsidy rule")

// storeSupply fills the supply columns of consecutive ascending blocks. It
// writes nothing until the block before the first has them, so a filled block
// always means that every block back to genesis is filled. The totals live in
// the block's own row: a reorganization removes them with the block.
func storeSupply(ctx context.Context, tx pgx.Tx, slot int16, facts []supplyFact) (bool, error) {
	if len(facts) == 0 {
		return false, nil
	}
	var chain supplyChain
	if height := facts[0].block.height; height > 0 {
		var bits int64
		var values [5]*string
		if err := tx.QueryRow(ctx, `
SELECT bits, bootstrap_reserve_atoms::text, reference_work::text, issued_total_atoms::text, protocol_burned_total_atoms::text, output_burned_total_atoms::text
FROM lotus_stats.blocks WHERE slot = $1 AND height = $2`, slot, height-1).Scan(&bits, &values[0], &values[1], &values[2], &values[3], &values[4]); err != nil {
			return false, err
		}
		if values[0] == nil {
			return false, nil
		}
		work, _, err := targetFacts(uint32(bits))
		if err != nil {
			return false, err
		}
		chain.state = &issuance{}
		chain.state.work.Set(work)
		for i, into := range []*big.Int{&chain.state.reserve, &chain.state.reference, &chain.issued, &chain.protocolBurned, &chain.outputBurnt} {
			if _, ok := into.SetString(*values[i], 10); !ok {
				return false, errors.New("invalid stored supply state")
			}
		}
	}
	batch := &pgx.Batch{}
	for _, fact := range facts {
		row, err := chain.add(fact)
		if err != nil {
			return false, fmt.Errorf("%w: %w", errSupplyFacts, err)
		}
		batch.Queue(`
UPDATE lotus_stats.blocks SET fees_atoms = $4::text::numeric, subsidy_atoms = $5::text::numeric,
    protocol_burn_atoms = $6::text::numeric, output_burn_atoms = $7::text::numeric,
    miner_atoms = $8::text::numeric, staker_atoms = $9::text::numeric, treasury_atoms = $10::text::numeric,
    bootstrap_reserve_atoms = $11::text::numeric, reference_work = $12::text::numeric,
    issued_total_atoms = $13::text::numeric, protocol_burned_total_atoms = $14::text::numeric, output_burned_total_atoms = $15::text::numeric
WHERE slot = $1 AND height = $2 AND hash = $3 AND bits = $16`, slot, fact.block.height, fact.block.hash,
			fact.fees.String(), row.subsidy.String(), row.protocolBurn.String(), fact.burned.String(), fact.miner, fact.staker, fact.treasury,
			row.reserve, row.reference, row.issued, row.protocolBurned, row.outputBurnt, int64(fact.bits))
	}
	results := tx.SendBatch(ctx, batch)
	for range facts {
		if tag, err := results.Exec(); err != nil || tag.RowsAffected() != 1 {
			_ = results.Close()
			return false, errors.Join(err, errOtherWriter)
		}
	}
	return true, results.Close()
}

// backfillSupply fills the supply columns of blocks stored without them, oldest
// first, in the served slot. The served data stays available throughout, and
// supply values appear with the last block. ctx bounds the reads; what they
// returned in time is stored.
func backfillSupply(ctx context.Context, db store, upstream source) error {
	v, missing, err := db.missingSupply(ctx)
	if err != nil || len(missing) == 0 {
		return err
	}
	obs, err := upstream.open(ctx)
	if err != nil {
		return err
	}
	facts, readErr := upstream.collectSupply(ctx, obs, missing)
	if ctx.Err() != nil && len(facts) > 0 {
		readErr = nil // Out of time: the next poll goes on from here.
	}
	if len(facts) == 0 {
		return readErr
	}
	storeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	last := facts[len(facts)-1].block.height
	err = pgx.BeginFunc(storeCtx, db.db, func(tx pgx.Tx) error {
		current, err := db.load(storeCtx, tx, true)
		if err != nil {
			return err
		}
		if current.activeSlot != v.activeSlot || current.rebuildPhase != "idle" {
			return errOtherWriter
		}
		stored, err := storeSupply(storeCtx, tx, v.activeSlot, facts)
		if err != nil || !stored || last != current.tipHeight {
			return err
		}
		// The published blocks are the same, but what they say has changed.
		_, err = tx.Exec(storeCtx, "UPDATE lotus_stats.state SET revision = revision + 1 WHERE singleton")
		return err
	})
	if err == nil {
		log.Printf("supply: filled blocks %d to %d of %d", facts[0].block.height, last, v.tipHeight)
	}
	return errors.Join(readErr, err)
}

func (s store) missingSupply(ctx context.Context) (state, []block, error) {
	var v state
	var missing []block
	err := pgx.BeginTxFunc(ctx, s.db, readOnly, func(tx pgx.Tx) error {
		var err error
		v, err = s.load(ctx, tx, false)
		if err != nil || v.rebuildPhase != "idle" || v.economicVersion != 1 {
			return err
		}
		rows, err := tx.Query(ctx, `
SELECT height, timestamp_seconds, transactions, hash, parent FROM lotus_stats.blocks
WHERE slot = $1 AND issued_total_atoms IS NULL ORDER BY height LIMIT $2`, v.activeSlot, supplyBlockBudget)
		if err != nil {
			return err
		}
		records, err := pgx.CollectRows(rows, pgx.RowToStructByPos[retainedBlock])
		for _, r := range records {
			missing = append(missing, block{r.Height, r.Time, r.Txs, r.Hash, r.Parent})
		}
		return err
	})
	return v, missing, err
}

// chainSupply is the money that exists after the published tip. It counts every
// reward paid, including those too recent to spend. Protocol burns are half of
// the fees, token output burns and unclaimed rewards; coins sent to a burn
// output are subtracted from the supply too, but listed as explicit burns.
type chainSupply struct {
	ThroughHeight         string `json:"through_height"`
	CirculatingAtoms      string `json:"circulating_atoms"`
	CumulativeBurnedAtoms string `json:"cumulative_burned_atoms"`
	GrossIssuanceAtoms    string `json:"gross_issuance_atoms"`
	// Not calculated.
	AnnualizedInflationPct *string `json:"annualized_inflation_pct"`
}

// blockRewards is what the published tip itself issued, paid and burned. The
// miner's part includes a pool's fee.
type blockRewards struct {
	Height              string  `json:"height"`
	TotalSubsidyAtoms   string  `json:"total_subsidy_atoms"`
	MinerAtoms          *string `json:"miner_atoms"`
	StakerAtoms         *string `json:"staker_atoms"`
	TreasuryAtoms       *string `json:"treasury_atoms"`
	NetIssuanceAtoms    string  `json:"net_issuance_atoms"`
	BurnedFeesAtoms     string  `json:"burned_fees_atoms"`
	CoinbasePayoutAtoms *string `json:"coinbase_payout_atoms"`
}

// bucketSupply is the same for the blocks of one bucket; the cumulative values
// and the supply are as of its last block.
type bucketSupply struct {
	IssuanceAtoms           string  `json:"issuance_atoms"`
	BurnedAtoms             string  `json:"burned_atoms"`
	NetIssuanceAtoms        string  `json:"net_issuance_atoms"`
	MinerAtoms              *string `json:"miner_atoms"`
	TreasuryAtoms           *string `json:"treasury_atoms"`
	CumulativeIssuanceAtoms string  `json:"cumulative_issuance_atoms"`
	CumulativeBurnedAtoms   string  `json:"cumulative_burned_atoms"`
	CirculatingAtoms        string  `json:"circulating_atoms"`
}

// addTo sets the bucket's fields in an API item: null while s is nil.
func (s *bucketSupply) addTo(item map[string]any) {
	known := s != nil
	if !known {
		s = &bucketSupply{}
	}
	for name, value := range map[string]*string{
		"issuance_atoms": &s.IssuanceAtoms, "burned_atoms": &s.BurnedAtoms, "net_issuance_atoms": &s.NetIssuanceAtoms,
		"miner_atoms": s.MinerAtoms, "treasury_atoms": s.TreasuryAtoms,
		"cumulative_issuance_atoms": &s.CumulativeIssuanceAtoms, "cumulative_burned_atoms": &s.CumulativeBurnedAtoms,
		"circulating_atoms": &s.CirculatingAtoms,
	} {
		item[name] = nil
		if known && value != nil {
			item[name] = *value
		}
	}
}

// readSupply returns nil until the supply columns reach the tip.
func readSupply(ctx context.Context, tx pgx.Tx, slot int16, tip int64) (*chainSupply, *blockRewards, error) {
	height := strconv.FormatInt(tip, 10)
	supply, rewards := chainSupply{ThroughHeight: height}, blockRewards{Height: height}
	err := tx.QueryRow(ctx, `
SELECT (issued_total_atoms-protocol_burned_total_atoms-output_burned_total_atoms)::text,protocol_burned_total_atoms::text,issued_total_atoms::text,
       subsidy_atoms::text,miner_atoms::text,staker_atoms::text,treasury_atoms::text,
       (subsidy_atoms-protocol_burn_atoms-output_burn_atoms)::text,protocol_burn_atoms::text,gross_payout_atoms::text
FROM lotus_stats.blocks WHERE slot=$1 AND height=$2 AND issued_total_atoms IS NOT NULL`, slot, tip).Scan(
		&supply.CirculatingAtoms, &supply.CumulativeBurnedAtoms, &supply.GrossIssuanceAtoms,
		&rewards.TotalSubsidyAtoms, &rewards.MinerAtoms, &rewards.StakerAtoms, &rewards.TreasuryAtoms,
		&rewards.NetIssuanceAtoms, &rewards.BurnedFeesAtoms, &rewards.CoinbasePayoutAtoms)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil, nil
	}
	return &supply, &rewards, err
}

// readBucketSupply adds the supply values to buckets of width hours.
func readBucketSupply(ctx context.Context, tx pgx.Tx, slot int16, q economicQuery, width int64, items []economicBucket) error {
	rows, err := tx.Query(ctx, `
SELECT s.issued,s.burned,s.net,s.miner,s.treasury,t.issued_total_atoms::text,t.protocol_burned_total_atoms::text,
       (t.issued_total_atoms-t.protocol_burned_total_atoms-t.output_burned_total_atoms)::text
FROM (SELECT utc_hour/$4 AS bucket,max(height) AS last_height,sum(subsidy_atoms)::text AS issued,sum(protocol_burn_atoms)::text AS burned,
             (sum(subsidy_atoms)-sum(protocol_burn_atoms)-sum(output_burn_atoms))::text AS net,
             CASE WHEN count(miner_atoms)=count(*) THEN sum(miner_atoms)::text END AS miner,
             CASE WHEN count(treasury_atoms)=count(*) THEN sum(treasury_atoms)::text END AS treasury
      FROM lotus_stats.blocks WHERE slot=$1 AND utc_hour>=$2 AND utc_hour<$3 GROUP BY bucket) s
JOIN lotus_stats.blocks t ON t.slot=$1 AND t.height=s.last_height ORDER BY s.bucket`, slot, q.from.Unix()/3600, q.to.Unix()/3600, width)
	if err != nil {
		return err
	}
	supplies, err := pgx.CollectRows(rows, pgx.RowToAddrOfStructByPos[bucketSupply])
	if err != nil {
		return err
	}
	if len(supplies) != len(items) {
		return errors.New("supply buckets disagree with the hourly aggregates")
	}
	for i := range items {
		items[i].Supply = supplies[i]
	}
	return nil
}

// readBlockIssuance adds what the blocks of each point created and paid out to
// the points of the blocks low to high, size blocks each.
// Genesis issues nothing: it is left out of the means and has no amounts itself.
func readBlockIssuance(ctx context.Context, tx pgx.Tx, slot int16, low, high int64, size uint64, points []blockPoint) error {
	rows, err := tx.Query(ctx, `
SELECT max(height)::text,div(sum(subsidy_atoms),count(*))::text,
       CASE WHEN count(miner_atoms)=count(*) THEN div(sum(miner_atoms),count(*))::text END,
       CASE WHEN count(treasury_atoms)=count(*) THEN div(sum(treasury_atoms),count(*))::text END
FROM lotus_stats.blocks WHERE slot=$1 AND height BETWEEN greatest($2,1) AND $3 GROUP BY ($3-height)/$4`,
		slot, low, high, int64(size))
	if err != nil {
		return err
	}
	runs := make(map[string]blockIssuance, len(points))
	var through string
	var issued blockIssuance
	if _, err := pgx.ForEachRow(rows, []any{&through, &issued.IssuanceAtoms, &issued.MinerAtoms, &issued.TreasuryAtoms}, func() error {
		runs[through] = issued
		return nil
	}); err != nil {
		return err
	}
	for i := range points {
		points[i].blockIssuance = runs[points[i].ThroughHeight]
	}
	return nil
}
