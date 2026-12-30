package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
)

const (
	maxHistoryHours = 168
	maxHistoryDays  = 366
	economicLayout  = "2006-01-02T15:04:05Z"
	intervalBlock   = "block"
)

var errEconomicRevision = errors.New("economic revision changed")

// Same profile/coverage vocabulary as daily aggregates. Revision pins one
// immutable chain publication; consumers must check fresh and live tip before
// presenting the observation as current. A stale revision is historical only.
type economicSeries struct {
	Profile          string           `json:"profile"`
	Genesis          string           `json:"genesis"`
	SigningChain     string           `json:"signing_chain_id"`
	IndexProfile     string           `json:"index_profile_id"`
	BlockOne         string           `json:"block_one"`
	AsOf             anchor           `json:"as_of"`
	SourceTip        anchor           `json:"last_observed_source_tip"`
	Revision         string           `json:"revision"`
	DifficultyScale  string           `json:"difficulty_scale"`
	EconomicVersion  string           `json:"economic_version"`
	SourceRevision   string           `json:"source_revision"`
	Sources          economicSources  `json:"sources"`
	ObservedAt       time.Time        `json:"observed_at"`
	ValidatedAt      time.Time        `json:"validated_at"`
	Availability     string           `json:"freshness"`
	Fresh            bool             `json:"fresh"`
	Coverage         coverage         `json:"coverage"`
	From             string           `json:"from"`
	To               string           `json:"to"`
	Interval         string           `json:"interval"`
	TimestampFrom    string           `json:"timestamp_from"`
	TimestampThrough string           `json:"timestamp_through"`
	Accounting       string           `json:"accounting"`
	Items            []economicBucket `json:"items"`
	Points           []blockPoint     `json:"points,omitzero"` // interval=block only
	Totals           economicTotals   `json:"totals"`
	Supply           *chainSupply     `json:"supply"`  // null until known back to genesis
	Rewards          *blockRewards    `json:"rewards"` // of the as_of block
}

type economicSources struct {
	Electricity sourceSeries `json:"electricity"`
	Efficiency  sourceSeries `json:"efficiency"`
}

type economicBucket struct {
	BucketStart              string        `json:"bucket_start"`
	FirstHeight              string        `json:"first_height"`
	LastHeight               string        `json:"last_height"`
	FirstTime                string        `json:"first_time"`
	LastTime                 string        `json:"last_time"`
	BlockCount               string        `json:"block_count"`
	PricedBlockCount         string        `json:"priced_block_count"`
	WorkKnownBlocks          string        `json:"work_known_blocks"`
	PayoutKnownBlocks        string        `json:"payout_known_blocks"`
	BurnKnownBlocks          string        `json:"burn_known_blocks"`
	ExpectedWork             *string       `json:"expected_work"`
	GrossCoinbasePayoutAtoms *string       `json:"gross_coinbase_payout_atoms"`
	ExplicitBurnAtoms        *string       `json:"explicit_burn_atoms"`
	SumDifficultyScaled      *string       `json:"sum_difficulty_scaled"`
	Hashrate                 any           `json:"hashrate_hs"` // as of the last block
	NonCoinbaseTxCount       string        `json:"non_coinbase_tx_count"`
	Provisional              bool          `json:"provisional"`
	Supply                   *bucketSupply `json:"supply"`
}

// Lifetime totals reconcile the canonical prefix from genesis through as_of.
// They are never labeled supply or protocol burn totals: see chainSupply.
type economicTotals struct {
	BlockCount               string  `json:"block_count"`
	PricedBlockCount         string  `json:"priced_block_count"`
	WorkKnownBlocks          string  `json:"work_known_blocks"`
	PayoutKnownBlocks        string  `json:"payout_known_blocks"`
	BurnKnownBlocks          string  `json:"burn_known_blocks"`
	ExpectedWork             *string `json:"expected_work"`
	GrossCoinbasePayoutAtoms *string `json:"gross_coinbase_payout_atoms"`
	ExplicitBurnAtoms        *string `json:"explicit_burn_atoms"`
	NonCoinbaseTxCount       string  `json:"non_coinbase_tx_count"`
}

type economicQuery struct {
	from, to                           time.Time
	interval, revision, sourceRevision string
	asKnownAt                          time.Time
}

func parseEconomicQuery(query url.Values) (economicQuery, error) {
	var q economicQuery
	fail := errors.New("use aligned RFC3339 UTC from (1970–2200) and exclusive to, interval 1h (168 hours max), 1d (366 days max) or block (hour-aligned, 366 days max), optional positive revision, source_revision and UTC as_known_at")
	for k, v := range query {
		if len(v) != 1 || (k != "from" && k != "to" && k != "interval" && k != "revision" && k != "source_revision" && k != "as_known_at") {
			return q, fail
		}
	}
	var err error
	q.from, err = time.Parse(economicLayout, query.Get("from"))
	if err != nil || q.from.Year() < 1970 || q.from.Year() > 2200 || q.from.Format(economicLayout) != query.Get("from") {
		return q, fail
	}
	q.to, err = time.Parse(economicLayout, query.Get("to"))
	if err != nil || q.to.Year() > 2200 || q.to.Format(economicLayout) != query.Get("to") || !q.from.Before(q.to) {
		return q, fail
	}
	q.interval = query.Get("interval")
	step, limit := time.Hour, maxHistoryHours
	switch q.interval {
	case "1h":
	case "1d":
		step, limit = 24*time.Hour, maxHistoryDays
	case intervalBlock:
		limit = 24 * maxHistoryDays
	default:
		return q, fail
	}
	if !q.from.Truncate(step).Equal(q.from) || !q.to.Truncate(step).Equal(q.to) || q.to.After(q.from.Add(step*time.Duration(limit))) {
		return q, fail
	}
	if query.Has("revision") {
		n, ok := unsigned(query.Get("revision"), 1<<63-1)
		if !ok || n == 0 {
			return q, fail
		}
		q.revision = query.Get("revision")
	}
	if query.Has("source_revision") {
		n, ok := unsigned(query.Get("source_revision"), 1<<63-1)
		if !ok || n == 0 {
			return q, fail
		}
		q.sourceRevision = query.Get("source_revision")
	}
	if query.Has("as_known_at") {
		q.asKnownAt, err = time.Parse(time.RFC3339Nano, query.Get("as_known_at"))
		if err != nil || q.asKnownAt.Year() < 1900 || q.asKnownAt.After(time.Now().UTC()) {
			return q, fail
		}
	}
	return q, nil
}

func (s store) economicHistory(ctx context.Context, q economicQuery) (economicSeries, error) {
	now := time.Now().UTC()
	order := s.nodeHashOrder()
	disp := displayIdentity(s.id, order)
	result := economicSeries{Profile: disp.Profile, Genesis: disp.Binding.Genesis, SigningChain: disp.Binding.ChainID, IndexProfile: disp.Binding.IndexProfile, BlockOne: disp.BlockOne,
		From: q.from.Format(economicLayout), To: q.to.Format(economicLayout), Interval: q.interval, DifficultyScale: strconv.FormatInt(difficultyScale, 10), Items: make([]economicBucket, 0),
		Accounting: "header_timestamp_buckets; genesis_excluded_from_price_work_and_payout; gross_plain_native_coinbase_payout_not_subsidy_or_miner_share; explicit_native_burn_outputs_only; supply_includes_rewards_too_recent_to_spend; empty_time_buckets_omitted"}
	err := pgx.BeginTxFunc(ctx, s.db, readOnly, func(tx pgx.Tx) error {
		v, err := s.load(ctx, tx, false)
		if err != nil {
			return err
		}
		if v.revision == 0 || v.economicVersion != 1 {
			return errNoRevision
		}
		result.Revision = strconv.FormatInt(v.revision, 10)
		if q.revision != "" && q.revision != result.Revision {
			return errEconomicRevision
		}
		result.AsOf = anchor{convertNodeHash(v.tipHash, order), strconv.FormatInt(v.tipHeight, 10)}
		result.SourceTip = anchor{convertNodeHash(v.sourceHash, order), strconv.FormatInt(v.sourceHeight, 10)}
		result.EconomicVersion = strconv.FormatInt(int64(v.economicVersion), 10)
		result.ObservedAt, result.ValidatedAt = v.observed.UTC(), v.validated.UTC()
		result.Availability = v.freshness
		if v.freshness == "current" && now.Sub(v.validated) > maxAge {
			result.Availability = "observation_expired"
		}
		result.Fresh = result.Availability == "current"
		result.Coverage = coverage{"0", result.AsOf.Height, true, "canonical_confirmed"}
		// MIN and MAX each resolve through (slot,timestamp_seconds) index.
		if err := tx.QueryRow(ctx, `SELECT min(timestamp_seconds)::text,max(timestamp_seconds)::text FROM lotus_stats.blocks WHERE slot=$1`, v.activeSlot).Scan(&result.TimestampFrom, &result.TimestampThrough); err != nil {
			return err
		}
		t := &result.Totals
		if err := tx.QueryRow(ctx, `
SELECT blocks::text,priced_blocks::text,work_known::text,payout_known::text,burn_known::text,
CASE WHEN priced_blocks>0 AND work_known=priced_blocks THEN expected_work::text END,
CASE WHEN priced_blocks>0 AND payout_known=priced_blocks THEN gross_payout_atoms::text END,
CASE WHEN burn_known=blocks THEN explicit_burn_atoms::text END,non_coinbase_txs::text
FROM lotus_stats.economic_totals WHERE slot=$1`, v.activeSlot).Scan(&t.BlockCount, &t.PricedBlockCount, &t.WorkKnownBlocks, &t.PayoutKnownBlocks, &t.BurnKnownBlocks, &t.ExpectedWork, &t.GrossCoinbasePayoutAtoms, &t.ExplicitBurnAtoms, &t.NonCoinbaseTxCount); err != nil {
			return err
		}
		if t.BlockCount != strconv.FormatInt(v.tipHeight+1, 10) {
			return errors.New("economic aggregates do not cover published height")
		}
		if result.Supply, result.Rewards, err = readSupply(ctx, tx, v.activeSlot, v.tipHeight); err != nil {
			return err
		}
		if q.interval == intervalBlock {
			result.Points, err = readPoints(ctx, tx, v.activeSlot, q, result.Supply != nil)
		} else {
			err = readBuckets(ctx, tx, v.activeSlot, q, now, &result)
		}
		if err != nil {
			return err
		}
		// Read both source datasets inside the same repeatable-read transaction
		// as chain facts. Rate and efficiency apply on UTC dates; include the
		// entire final day for an hourly range ending mid-day.
		fromDay, toDay := q.from.Truncate(24*time.Hour), q.to.Truncate(24*time.Hour)
		if !q.to.Equal(toDay) {
			toDay = toDay.Add(24 * time.Hour)
		}
		mode := "revised"
		if !q.asKnownAt.IsZero() {
			mode = "as_known"
		}
		result.Sources.Electricity, err = s.sourceHistoryTx(ctx, tx, sourceElectricity, fromDay, toDay, mode, q.asKnownAt)
		if err != nil {
			return err
		}
		result.Sources.Efficiency, err = s.sourceHistoryTx(ctx, tx, sourceEfficiency, fromDay, toDay, mode, q.asKnownAt)
		if err != nil {
			return err
		}
		result.SourceRevision = result.Sources.Electricity.Revision
		if result.SourceRevision != result.Sources.Efficiency.Revision {
			return errors.New("inconsistent source revisions")
		}
		if q.sourceRevision != "" && q.sourceRevision != result.SourceRevision {
			return errEconomicRevision
		}
		return nil
	})
	return result, err
}

func readBuckets(ctx context.Context, tx pgx.Tx, slot int16, q economicQuery, now time.Time, result *economicSeries) error {
	width := int64(1)
	if q.interval == "1d" {
		width = 24
	}
	rows, err := tx.Query(ctx, `
SELECT (utc_hour/$4)*$4 AS bucket,
       min(first_height)::text,max(last_height)::text,
       (array_agg(first_time ORDER BY first_height))[1]::text,
       (array_agg(last_time ORDER BY last_height DESC))[1]::text,
       sum(blocks)::text,sum(priced_blocks)::text,sum(work_known)::text,sum(payout_known)::text,sum(burn_known)::text,
       CASE WHEN sum(priced_blocks)>0 AND sum(work_known)=sum(priced_blocks) THEN sum(expected_work)::text END,
       CASE WHEN sum(priced_blocks)>0 AND sum(payout_known)=sum(priced_blocks) THEN sum(gross_payout_atoms)::text END,
       CASE WHEN sum(burn_known)=sum(blocks) THEN sum(explicit_burn_atoms)::text END,
       CASE WHEN sum(difficulty_known)=sum(blocks) THEN sum(difficulty_scaled)::text END,
       sum(non_coinbase_txs)::text
FROM lotus_stats.economic_hourly WHERE slot=$1 AND utc_hour >=$2 AND utc_hour <$3
GROUP BY bucket ORDER BY bucket`, slot, q.from.Unix()/3600, q.to.Unix()/3600, width)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var bucket economicBucket
		var hour int64
		if err := rows.Scan(&hour, &bucket.FirstHeight, &bucket.LastHeight, &bucket.FirstTime, &bucket.LastTime, &bucket.BlockCount, &bucket.PricedBlockCount, &bucket.WorkKnownBlocks, &bucket.PayoutKnownBlocks, &bucket.BurnKnownBlocks, &bucket.ExpectedWork, &bucket.GrossCoinbasePayoutAtoms, &bucket.ExplicitBurnAtoms, &bucket.SumDifficultyScaled, &bucket.NonCoinbaseTxCount); err != nil {
			return err
		}
		start := time.Unix(hour*3600, 0).UTC()
		bucket.BucketStart = start.Format(economicLayout)
		bucket.Provisional = !result.Fresh || start.Add(time.Duration(width)*time.Hour).After(now)
		result.Items = append(result.Items, bucket)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if result.Supply != nil {
		if err := readBucketSupply(ctx, tx, slot, q, width, result.Items); err != nil {
			return err
		}
	}
	ending := make(map[uint64]*economicBucket, len(result.Items))
	for i := range result.Items {
		height, err := strconv.ParseUint(result.Items[i].LastHeight, 10, 64)
		if err != nil {
			return err
		}
		ending[height] = &result.Items[i]
	}
	low, high, err := heightSpan(ctx, tx, slot, q)
	if err != nil {
		return err
	}
	var chain chainWindow
	return readBlocks(ctx, tx, slot, low, high, func(b oracleBlockMetric) {
		chain.add(b)
		if bucket := ending[b.height]; bucket != nil {
			bucket.Hashrate = chain.historicHashrate()
		}
	})
}

func readPoints(ctx context.Context, tx pgx.Tx, slot int16, q economicQuery, supplyKnown bool) ([]blockPoint, error) {
	low, high, err := heightSpan(ctx, tx, slot, q)
	if err != nil {
		return nil, err
	}
	series := blockSeries{from: q.from.Unix(), to: q.to.Unix(), low: uint64(low), high: uint64(high), points: []blockPoint{}}
	if err := readBlocks(ctx, tx, slot, low, high, series.add); err != nil {
		return nil, err
	}
	if supplyKnown && len(series.points) > 0 {
		err = readBlockIssuance(ctx, tx, slot, low, high, series.run(), series.points)
	}
	return series.points, err
}

// heightSpan is the lowest and highest block with a timestamp in the query's
// range, or an empty span.
func heightSpan(ctx context.Context, tx pgx.Tx, slot int16, q economicQuery) (low, high int64, err error) {
	err = tx.QueryRow(ctx, `
SELECT COALESCE(min(first_height),0),COALESCE(max(last_height),-1)
FROM lotus_stats.economic_hourly WHERE slot=$1 AND utc_hour>=$2 AND utc_hour<$3`, slot, q.from.Unix()/3600, q.to.Unix()/3600).Scan(&low, &high)
	return low, high, err
}

// readBlocks passes on the blocks low to high in height order, and before them
// the ones the first one's hashrate looks back over. It holds one at a time: a
// year is 262,800 blocks.
func readBlocks(ctx context.Context, tx pgx.Tx, slot int16, low, high int64, add func(oracleBlockMetric)) error {
	rows, err := tx.Query(ctx, `
SELECT height,timestamp_seconds,bits FROM lotus_stats.blocks
WHERE slot=$1 AND height BETWEEN $2 AND $3 ORDER BY height`, slot, low-oracleMaxWindow+1, high)
	if err != nil {
		return err
	}
	var b oracleBlockMetric
	_, err = pgx.ForEachRow(rows, []any{&b.height, &b.time, &b.bits}, func() error {
		add(b)
		return nil
	})
	return err
}

func (s store) serveEconomic(w http.ResponseWriter, r *http.Request, active chan struct{}) {
	w.Header().Set("Cache-Control", "no-store")
	query, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		http.Error(w, "invalid economic query", http.StatusBadRequest)
		return
	}
	q, err := parseEconomicQuery(query)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	select {
	case active <- struct{}{}:
		defer func() { <-active }()
	default:
		http.Error(w, "statistics API is busy", http.StatusServiceUnavailable)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	result, err := s.economicHistory(ctx, q)
	if err != nil {
		if errors.Is(err, errEconomicRevision) {
			http.Error(w, "economic revision changed", http.StatusConflict)
			return
		}
		if !errors.Is(err, errNoRevision) {
			log.Print("could not read economic history revision")
		}
		http.Error(w, "economic history unavailable", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(result)
}
