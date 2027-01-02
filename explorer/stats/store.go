package main

import (
	"context"
	_ "embed"
	"errors"
	"fmt"
	"log"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed schema.sql
var schema string

var (
	errOtherWriter = errors.New("another reconciler updated the database")
	errOtherChain  = errors.New("statistics database belongs to a different source identity")
	readOnly       = pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}
)

type store struct {
	db        *pgxpool.Pool
	id        identity
	hashOrder string
}

func (s store) nodeHashOrder() string {
	if s.hashOrder != "" {
		return s.hashOrder
	}
	return defaultNodeHashOrder
}

type state struct {
	activeSlot                             int16
	rebuildPhase                           string
	retiredPending                         bool
	stagedHeight                           int64
	stagedHash                             string
	revision, attempt                      int64
	tipHeight, sourceHeight                int64
	tipHash, sourceHash                    string
	observed, validated                    time.Time
	freshness                              string
	economicVersion, stagedEconomicVersion int16
}

func (v state) workPosition() (slot int16, height int64, hash string) {
	if v.rebuildPhase == "building" {
		return 1 - v.activeSlot, v.stagedHeight, v.stagedHash
	}
	return v.activeSlot, v.tipHeight, v.tipHash
}

type plan struct {
	ancestor            int64
	suffix              []block // Descending, with the new tip first.
	source              observation
	observed, validated time.Time
	economic            map[int64]economicFact
	supply              []supplyFact // Ascending from ancestor+1; may stop early.
}

func (s store) init(ctx context.Context) error { return s.initManaged(ctx, "") }

func (s store) initManaged(ctx context.Context, suffix string) error {
	return s.initProving(ctx, suffix, nil)
}

// initProving migrates the schema and binds the database to the configured
// chain. prove asks the native source whether it serves that chain; it is
// consulted only when the database is bound to another chain.
func (s store) initProving(ctx context.Context, suffix string, prove func(context.Context) error) error {
	if _, err := managedDatabaseTarget(suffix, "init"); err != nil {
		return err
	}
	if err := managedChain(suffix, s.id); err != nil {
		return err
	}
	var rebound string
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(108258, 117565)"); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, schema); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
INSERT INTO lotus_stats.state (profile, genesis, signing_chain, index_profile, block_one)
VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
			s.id.Profile, s.id.Binding.Genesis, s.id.Binding.ChainID, s.id.Binding.IndexProfile, s.id.BlockOne); err != nil {
			return err
		}
		var err error
		if rebound, err = s.rebind(ctx, tx, prove); err != nil {
			return err
		}
		if _, err := s.load(ctx, tx, false); err != nil {
			return err
		}
		if err := s.initSources(ctx, tx); err != nil {
			return err
		}
		if suffix != "" {
			return grantManagedRoles(ctx, tx, suffix)
		}
		return nil
	})
	if err == nil && rebound != "" {
		log.Print(rebound)
	}
	return err
}

// rebind follows a chain reset. A database bound to another chain is emptied
// of everything derived from that chain and bound to the configured identity,
// but only once the native source proves it serves the configured chain with
// the same checks the ingester applies. Otherwise nothing changes: a mistaken
// environment must not discard the statistics of the chain still being served.
// Reference source observations do not depend on the chain and are kept. The
// result describes what was discarded, to be logged once it is committed.
func (s store) rebind(ctx context.Context, tx pgx.Tx, prove func(context.Context) error) (string, error) {
	var old identity
	var tipHeight int64
	var tipHash string
	if err := tx.QueryRow(ctx, `
SELECT profile, genesis, signing_chain, index_profile, block_one, COALESCE(tip_height, -1), COALESCE(tip_hash, '')
  FROM lotus_stats.state WHERE singleton FOR UPDATE`).Scan(&old.Profile, &old.Binding.Genesis, &old.Binding.ChainID,
		&old.Binding.IndexProfile, &old.BlockOne, &tipHeight, &tipHash); err != nil {
		return "", err
	}
	if old.Binding == s.id.Binding && old.BlockOne == s.id.BlockOne {
		return "", nil
	}
	if prove == nil {
		return "", fmt.Errorf("%w: no native source was asked for the configured identity", errOtherChain)
	}
	if err := prove(ctx); err != nil {
		return "", fmt.Errorf("%w: native source did not prove the configured identity: %v", errOtherChain, err)
	}
	for _, table := range []string{"blocks", "daily", "economic_hourly", "economic_totals"} {
		if _, err := tx.Exec(ctx, "DELETE FROM lotus_stats."+table); err != nil {
			return "", err
		}
	}
	if err := resetAddresses(ctx, tx); err != nil {
		return "", err
	}
	// Revision and attempt stay monotonic: clients cache by revision, and a
	// writer that read the old row must fail its attempt guard.
	if _, err := tx.Exec(ctx, `
UPDATE lotus_stats.state
SET profile = $1, genesis = $2, signing_chain = $3, index_profile = $4, block_one = $5,
    revision = revision + 1, attempt = attempt + 1, active_slot = 0, rebuild_phase = 'idle', retired_pending = false,
    staged_height = NULL, staged_hash = NULL, tip_height = NULL, tip_hash = NULL, source_height = NULL, source_hash = NULL,
    observed_at = NULL, validated_at = NULL, freshness = 'initializing', economic_version = 0, staged_economic_version = 0
WHERE singleton`, s.id.Profile, s.id.Binding.Genesis, s.id.Binding.ChainID, s.id.Binding.IndexProfile, s.id.BlockOne); err != nil {
		return "", err
	}
	return fmt.Sprintf("statistics database rebound after a chain reset: discarded profile %s genesis %s signing chain %s index profile %s block one %s at tip %d %s; now profile %s genesis %s signing chain %s index profile %s block one %s",
		old.Profile, old.Binding.Genesis, old.Binding.ChainID, old.Binding.IndexProfile, old.BlockOne, tipHeight, tipHash,
		s.id.Profile, s.id.Binding.Genesis, s.id.Binding.ChainID, s.id.Binding.IndexProfile, s.id.BlockOne), nil
}

func (s store) load(ctx context.Context, tx pgx.Tx, lock bool) (state, error) {
	query := `
SELECT profile, genesis, signing_chain, index_profile, block_one, revision, attempt,
       COALESCE(tip_height, -1), COALESCE(tip_hash, ''),
       COALESCE(source_height, -1), COALESCE(source_hash, ''),
       COALESCE(observed_at, 'epoch'), COALESCE(validated_at, 'epoch'), freshness, active_slot, rebuild_phase, retired_pending,
       COALESCE(staged_height, -1), COALESCE(staged_hash, ''), economic_version, staged_economic_version
  FROM lotus_stats.state WHERE singleton`
	if lock {
		query += " FOR UPDATE"
	}
	var id identity
	var v state
	err := tx.QueryRow(ctx, query).Scan(&id.Profile, &id.Binding.Genesis, &id.Binding.ChainID, &id.Binding.IndexProfile,
		&id.BlockOne, &v.revision, &v.attempt, &v.tipHeight, &v.tipHash, &v.sourceHeight, &v.sourceHash, &v.observed, &v.validated, &v.freshness,
		&v.activeSlot, &v.rebuildPhase, &v.retiredPending, &v.stagedHeight, &v.stagedHash, &v.economicVersion, &v.stagedEconomicVersion)
	// The chain is identified by its binding and block one. The profile is a
	// name for that chain and is reported, not compared.
	if err == nil && (id.Binding != s.id.Binding || id.BlockOne != s.id.BlockOne) {
		return state{}, errOtherChain
	}
	return v, err
}

func (s store) retained(ctx context.Context) (state, map[int64]block, error) {
	var v state
	blocks := make(map[int64]block)
	err := pgx.BeginTxFunc(ctx, s.db, readOnly, func(tx pgx.Tx) error {
		var err error
		v, err = s.load(ctx, tx, false)
		if err != nil || v.rebuildPhase == "clearing" {
			return err
		}
		slot, height, hash := v.workPosition()
		if height < 0 {
			return nil
		}
		bottom := max(0, height-blockBudget)
		rows, err := tx.Query(ctx, `
SELECT height, timestamp_seconds, transactions, hash, parent FROM lotus_stats.blocks
WHERE slot = $1 AND height >= $2 AND height <= $3 ORDER BY height DESC`, slot, bottom, height)
		if err != nil {
			return err
		}
		records, err := pgx.CollectRows(rows, pgx.RowToStructByPos[retainedBlock])
		if err != nil {
			return err
		}
		if int64(len(records)) != height-bottom+1 || len(records) == 0 || records[0].Hash != hash {
			return errors.New("statistics database does not cover its published tip")
		}
		for i, r := range records {
			if r.Height != height-int64(i) || (i > 0 && records[i-1].Parent != r.Hash) {
				return errors.New("statistics database has a gap in retained ancestry")
			}
			blocks[r.Height] = block{r.Height, r.Time, r.Txs, r.Hash, r.Parent}
		}
		return nil
	})
	return v, blocks, err
}

type retainedBlock struct {
	Height, Time, Txs int64
	Hash, Parent      string
}

func (s store) markStale(ctx context.Context, old state, reason string) error {
	_, err := s.db.Exec(ctx, `
UPDATE lotus_stats.state SET freshness = $1, attempt = attempt + 1
WHERE singleton AND attempt = $2`, reason, old.attempt)
	return err
}

// resetStaging leaves the active slot available while discarding any partial
// or retired data from the other slot in bounded transactions.
func (s store) resetStaging(ctx context.Context, old state) error {
	result, err := s.db.Exec(ctx, `
UPDATE lotus_stats.state
SET attempt = attempt + 1, rebuild_phase = 'clearing', retired_pending = false,
    staged_height = NULL, staged_hash = NULL, staged_economic_version = 0, freshness = 'rebuilding'
WHERE singleton AND attempt = $1`, old.attempt)
	if err == nil && result.RowsAffected() == 0 {
		return errOtherWriter
	}
	return err
}

func (s store) clearInactive(ctx context.Context, attempt int64) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		v, err := s.load(ctx, tx, true)
		if err != nil {
			return err
		}
		if v.attempt != attempt {
			return errOtherWriter
		}
		if v.rebuildPhase != "clearing" && !v.retiredPending {
			return nil
		}
		slot := 1 - v.activeSlot
		// Select physical row locations in index order. Deleting by this
		// bounded array also prevents a generic plan scanning the whole slot.
		blocks, err := tx.Exec(ctx, `
DELETE FROM lotus_stats.blocks WHERE ctid = ANY(ARRAY(
    SELECT ctid FROM lotus_stats.blocks WHERE slot = $1 ORDER BY height LIMIT $2
))`, slot, blockBudget)
		if err != nil {
			return err
		}
		days, err := tx.Exec(ctx, `
DELETE FROM lotus_stats.daily WHERE ctid = ANY(ARRAY(
    SELECT ctid FROM lotus_stats.daily WHERE slot = $1 ORDER BY utc_day LIMIT $2
))`, slot, blockBudget)
		if err != nil {
			return err
		}
		hours, err := tx.Exec(ctx, `
DELETE FROM lotus_stats.economic_hourly WHERE ctid = ANY(ARRAY(
    SELECT ctid FROM lotus_stats.economic_hourly WHERE slot = $1 ORDER BY utc_hour LIMIT $2
))`, slot, blockBudget)
		if err != nil {
			return err
		}
		phase, retired := v.rebuildPhase, v.retiredPending
		if blocks.RowsAffected() < blockBudget && days.RowsAffected() < blockBudget && hours.RowsAffected() < blockBudget {
			if _, err := tx.Exec(ctx, "DELETE FROM lotus_stats.economic_totals WHERE slot=$1", slot); err != nil {
				return err
			}
			if phase == "clearing" {
				phase = "building"
			}
			retired = false
		}
		_, err = tx.Exec(ctx, `
UPDATE lotus_stats.state SET attempt = attempt + 1, rebuild_phase = $1, retired_pending = $2
WHERE singleton`, phase, retired)
		return err
	})
}

func (s store) publish(ctx context.Context, old state, p plan) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		current, err := s.load(ctx, tx, true)
		if err != nil {
			return err
		}
		if current.attempt != old.attempt {
			return errOtherWriter
		}
		height, hash := p.ancestor, p.source.snapshot.Tip
		if len(p.suffix) != 0 {
			height, hash = p.suffix[0].height, p.suffix[0].hash
		}
		slot, workHeight, workHash := current.workPosition()
		if height != workHeight || hash != workHash {
			if err := replaceSuffix(ctx, tx, slot, p.ancestor, p.suffix, p.economic); err != nil {
				return err
			}
			// Without supply facts the blocks are still published, and
			// backfillSupply completes them.
			if _, err := storeSupply(ctx, tx, slot, p.supply); errors.Is(err, errSupplyFacts) {
				log.Printf("supply: %v", err)
			} else if err != nil {
				return err
			}
		}
		economicVersion := int16(0)
		if p.source.economic {
			economicVersion = 1
		}
		freshness := "current"
		if height != p.source.height {
			if current.rebuildPhase == "building" {
				_, err = tx.Exec(ctx, `
UPDATE lotus_stats.state
SET attempt = attempt + 1, staged_height = $1, staged_hash = $2,
    source_height = $3, source_hash = $4, staged_economic_version = $5, freshness = 'rebuilding'
WHERE singleton`, height, hash, p.source.height, p.source.snapshot.Tip, economicVersion)
				return err
			}
			freshness = "catching_up"
		}
		revision := current.revision
		if height != current.tipHeight || hash != current.tipHash || economicVersion != current.economicVersion {
			revision++
		}
		_, err = tx.Exec(ctx, `
UPDATE lotus_stats.state
SET revision = $1, attempt = attempt + 1, tip_height = $2, tip_hash = $3,
    source_height = $4, source_hash = $5,
    observed_at = CASE WHEN revision = $1 THEN observed_at ELSE $6 END,
    freshness = $7, active_slot = $8, validated_at = $9,
    retired_pending = retired_pending OR active_slot <> $8,
    rebuild_phase = 'idle', staged_height = NULL, staged_hash = NULL, staged_economic_version = 0, economic_version = $10
WHERE singleton`, revision, height, hash, p.source.height, p.source.snapshot.Tip, p.observed, freshness, slot, p.validated, economicVersion)
		return err
	})
}

func replaceSuffix(ctx context.Context, tx pgx.Tx, slot int16, ancestor int64, suffix []block, economic map[int64]economicFact) error {
	detached, err := tx.Query(ctx, "DELETE FROM lotus_stats.blocks WHERE slot = $1 AND height > $2 RETURNING utc_day, transactions, utc_hour, height, expected_work::text, difficulty_scaled::text, gross_payout_atoms::text, explicit_burn_atoms::text", slot, ancestor)
	if err != nil {
		return err
	}
	type change struct {
		day, blocks, transactions int64
		hour, height              int64
		fact                      economicFact
	}
	deltas, err := pgx.CollectRows(detached, func(row pgx.CollectableRow) (change, error) {
		d := change{blocks: -1}
		err := row.Scan(&d.day, &d.transactions, &d.hour, &d.height, &d.fact.work, &d.fact.difficultyScaled, &d.fact.payout, &d.fact.explicitBurn)
		d.transactions = -d.transactions
		return d, err
	})
	if err != nil {
		return err
	}
	if len(suffix) != 0 {
		_, err = tx.CopyFrom(ctx, pgx.Identifier{"lotus_stats", "blocks"},
			[]string{"slot", "height", "hash", "parent", "timestamp_seconds", "transactions", "expected_work", "difficulty_scaled", "gross_payout_atoms", "explicit_burn_atoms", "bits"},
			pgx.CopyFromSlice(len(suffix), func(i int) ([]any, error) {
				b := suffix[i]
				fact := economic[b.height]
				values := make([]pgtype.Numeric, 4)
				for j, v := range []*string{fact.work, fact.difficultyScaled, fact.payout, fact.explicitBurn} {
					if v != nil {
						if err := values[j].Scan(*v); err != nil {
							return nil, err
						}
					}
				}
				return []any{slot, b.height, b.hash, b.parent, b.timestamp, b.txs, values[0], values[1], values[2], values[3], fact.bits}, nil
			}))
		if err != nil {
			return fmt.Errorf("store canonical blocks: %w", err)
		}
		for _, b := range suffix {
			deltas = append(deltas, change{b.timestamp / 86400, 1, b.txs, b.timestamp / 3600, b.height, economic[b.height]})
		}
	}
	days := make([]int64, 0, len(deltas))
	blockCounts := make([]int64, 0, len(deltas))
	transactionCounts := make([]int64, 0, len(deltas))
	for _, d := range deltas {
		days = append(days, d.day)
		blockCounts = append(blockCounts, d.blocks)
		transactionCounts = append(transactionCounts, d.transactions)
	}
	// Recompute each affected day from the prior totals and the exact facts
	// removed and added in this revision. Work is bounded by suffix size even
	// when an affected day already contains many retained blocks.
	if _, err := tx.Exec(ctx, `
WITH changes AS (
    SELECT day, sum(blocks)::bigint AS blocks, sum(transactions) AS transactions
    FROM unnest($1::bigint[], $2::bigint[], $3::bigint[]) AS d(day, blocks, transactions)
    GROUP BY day
)
INSERT INTO lotus_stats.daily (slot, utc_day, blocks, transactions)
SELECT $4, day, COALESCE(prior.blocks, 0) + changes.blocks,
       COALESCE(prior.transactions, 0) + changes.transactions
FROM changes LEFT JOIN lotus_stats.daily AS prior ON prior.slot = $4 AND prior.utc_day = changes.day
ON CONFLICT (slot, utc_day) DO UPDATE SET blocks = EXCLUDED.blocks, transactions = EXCLUDED.transactions`,
		days, blockCounts, transactionCounts, slot); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, "DELETE FROM lotus_stats.daily WHERE slot = $1 AND utc_day = ANY($2) AND blocks = 0", slot, days); err != nil {
		return err
	}
	if economic != nil {
		changes := make(map[int64]*hourDelta)
		for _, d := range deltas {
			h := changes[d.hour]
			if h == nil {
				h = &hourDelta{}
				changes[d.hour] = h
			}
			h.add(d.blocks, d.height, d.transactions, d.fact)
		}
		return updateHours(ctx, tx, slot, changes)
	}
	return nil
}
