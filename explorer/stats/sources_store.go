package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
)

//go:embed source-schema.sql
var sourcesSchema string

const (
	pollCadence                 = 7 * 24 * time.Hour
	pollLease                   = 2 * time.Minute
	maxElectricityAge           = 100 * 24 * time.Hour
	maxElectricityValidationAge = 14 * 24 * time.Hour
	maxBenchmarkAge             = 365 * 24 * time.Hour
)

var errSourcePollDue = errors.New("source poll is not due")
var errSourceRange = errors.New("source history range exceeds available query bound")

type sourceHealth struct {
	Status          string     `json:"status"`
	LastAttemptAt   *time.Time `json:"last_attempt_at"`
	LastSuccessAt   *time.Time `json:"last_success_at"`
	NextDueAt       *time.Time `json:"next_due_at"`
	Failures        int        `json:"failures,string"`
	ErrorCode       *string    `json:"error_code"`
	Fresh           bool       `json:"fresh"`
	FreshnessReason string     `json:"freshness_reason"`
}

type sourceSeries struct {
	Series       string         `json:"series"`
	Revision     string         `json:"revision"`
	Mode         string         `json:"mode"`
	AsKnownAt    *time.Time     `json:"as_known_at"`
	Health       sourceHealth   `json:"health"`
	Observations []sourceRecord `json:"observations"`
}

func (s store) initSources(ctx context.Context, tx pgx.Tx) error {
	if _, err := tx.Exec(ctx, sourcesSchema); err != nil {
		return err
	}
	var revision int64
	var version int
	if err := tx.QueryRow(ctx, `SELECT schema_version, revision FROM lotus_stats.source_state WHERE singleton FOR UPDATE`).Scan(&version, &revision); err != nil {
		return err
	}
	if version != 1 {
		return errors.New("unknown reference source schema version")
	}
	if revision != 0 {
		return nil
	}
	b, err := readBundledSources()
	if err != nil {
		return err
	}
	for _, r := range append(append([]sourceRecord{}, b.Electricity...), b.Efficiency...) {
		if err := insertSourceRecord(ctx, tx, r, 1); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(ctx, `UPDATE lotus_stats.source_state SET revision=1 WHERE singleton`); err != nil {
		return err
	}
	for _, series := range []string{sourceElectricity, sourceEfficiency} {
		at := b.Electricity[0].LastVerifiedAt
		if series == sourceEfficiency {
			at = b.Efficiency[0].LastVerifiedAt
		}
		if _, err := tx.Exec(ctx, `UPDATE lotus_stats.source_health SET status='baseline', last_success_at=$2 WHERE series=$1`, series, at); err != nil {
			return err
		}
	}
	return nil
}

func insertSourceRecord(ctx context.Context, tx pgx.Tx, r sourceRecord, revision int64) error {
	data, err := json.Marshal(r)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `INSERT INTO lotus_stats.source_observations(id,series,variant,effective_from,revision,first_verified_at,last_verified_at,record) VALUES($1,$2,$3,$4::date,$5,$6,$7,$8)`, r.ID, r.Series, sourceVariant(r), r.EffectiveFrom, revision, r.FirstVerifiedAt, r.LastVerifiedAt, data)
	return err
}

// publishSourceBatch is called only with a fully validated candidate.
// Global revision + per-series health are in a single transaction. A
// transaction-wide lock serializes source writers even across different kinds.
func publishSourceBatch(ctx context.Context, tx pgx.Tx, series string, records []sourceRecord, at time.Time) error {
	if len(records) == 0 || len(records) > sourceMaxRecords {
		return errors.New("invalid source batch size")
	}
	var revision int64
	if err := tx.QueryRow(ctx, `SELECT revision FROM lotus_stats.source_state WHERE singleton FOR UPDATE`).Scan(&revision); err != nil {
		return err
	}
	if revision < 1 {
		return errors.New("reference source migration required")
	}
	if series == sourceElectricity {
		// Do not regress an already verified source's latest period or release.
		var raw []byte
		if err := tx.QueryRow(ctx, `SELECT record FROM lotus_stats.source_observations WHERE series=$1 ORDER BY effective_from DESC, revision DESC LIMIT 1`, series).Scan(&raw); err != nil {
			return err
		}
		var previous sourceRecord
		if json.Unmarshal(raw, &previous) != nil {
			return errors.New("invalid stored source record")
		}
		latest := records[len(records)-1]
		if latest.EffectiveFrom < previous.EffectiveFrom || latest.SourceRelease < previous.SourceRelease {
			return errors.New("EIA publication older than stored release")
		}
		// Unchanged values intentionally retain their first verified release
		// and ID. The electricity-only poll ledger records newer verified
		// publication vintages even when no semantic observation changes.
		// Compare against the maximum successful release, not merely the last
		// poll (which could be a failure or an older, pre-upgrade response).
		// The source-state row lock above serializes this guard with publication;
		// finishSourcePoll records the verified event in the same transaction.
		var verifiedRelease string
		if err := tx.QueryRow(ctx, `SELECT COALESCE(max(source_release),'') FROM lotus_stats.source_poll_events WHERE outcome='verified'`).Scan(&verifiedRelease); err != nil {
			return err
		}
		if verifiedRelease != "" && latest.SourceRelease < verifiedRelease {
			return errors.New("EIA publication older than verified poll release")
		}
	}
	changed := false
	keys := map[string]bool{}
	for _, r := range records {
		if r.Series != series || r.FirstVerifiedAt.After(at) || r.LastVerifiedAt.After(at) {
			return errors.New("inconsistent source batch")
		}
		key := sourceVariant(r) + ":" + r.EffectiveFrom
		if keys[key] {
			return errors.New("duplicate source batch period")
		}
		keys[key] = true
		var raw []byte
		err := tx.QueryRow(ctx, `SELECT record FROM lotus_stats.source_observations WHERE series=$1 AND variant=$2 AND effective_from=$3::date ORDER BY revision DESC LIMIT 1`, series, sourceVariant(r), r.EffectiveFrom).Scan(&raw)
		if err == nil {
			var previous sourceRecord
			if json.Unmarshal(raw, &previous) != nil {
				return errors.New("invalid stored source record")
			}
			if sameSourceValue(previous, r) {
				// First verification and initial provenance are immutable; an
				// unchanged observation is merely revalidated.
				if _, err := tx.Exec(ctx, `UPDATE lotus_stats.source_observations SET last_verified_at=GREATEST(last_verified_at,$2) WHERE id=$1`, previous.ID, at); err != nil {
					return err
				}
				continue
			}
			if r.FirstVerifiedAt.Before(previous.FirstVerifiedAt) {
				return errors.New("source revision verification time regressed")
			}
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if err := insertSourceRecord(ctx, tx, r, revision+1); err != nil {
			return err
		}
		changed = true
	}
	if changed {
		_, err := tx.Exec(ctx, `UPDATE lotus_stats.source_state SET revision=revision+1 WHERE singleton`)
		return err
	}
	return nil
}

func (s store) claimSourcePoll(ctx context.Context, now time.Time) (int64, error) {
	var attempt int64
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `UPDATE lotus_stats.source_health SET attempt=attempt+1,last_attempt_at=$1,next_due_at=$2 WHERE series='electricity' AND next_due_at <= $1 RETURNING attempt`, now, now.Add(pollLease)).Scan(&attempt)
		if errors.Is(err, pgx.ErrNoRows) {
			return errSourcePollDue
		}
		if err != nil {
			return err
		}
		// Any prior started event left by a dead process is durably fenced.
		if _, err := tx.Exec(ctx, `UPDATE lotus_stats.source_poll_events SET completed_at=$1,outcome='lease_expired' WHERE attempt=$2 AND outcome='started'`, now, attempt-1); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO lotus_stats.source_poll_events(attempt,started_at,outcome) VALUES($1,$2,'started')`, attempt, now)
		return err
	})
	return attempt, err
}

func (s store) finishSourcePoll(ctx context.Context, attempt int64, records []sourceRecord, now time.Time, failed bool) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var current int64
		var failures int
		if err := tx.QueryRow(ctx, `SELECT attempt, failures FROM lotus_stats.source_health WHERE series='electricity' FOR UPDATE`).Scan(&current, &failures); err != nil {
			return err
		}
		if current != attempt {
			return errOtherWriter
		}
		if failed {
			if failures < 30 {
				failures++
			}
			delay := time.Hour * time.Duration(1<<min(failures-1, 4))
			if _, err := tx.Exec(ctx, `UPDATE lotus_stats.source_health SET status='upstream_failed',next_due_at=$1,failures=$2,error_code='source_validation_or_retrieval_failed' WHERE series='electricity'`, now.Add(delay), failures); err != nil {
				return err
			}
			result, err := tx.Exec(ctx, `UPDATE lotus_stats.source_poll_events SET completed_at=$1,outcome='failed',source_revision=(SELECT revision FROM lotus_stats.source_state WHERE singleton) WHERE attempt=$2 AND outcome='started'`, now, attempt)
			if err == nil && result.RowsAffected() != 1 {
				return errOtherWriter
			}
			return err
		}
		if err := publishSourceBatch(ctx, tx, sourceElectricity, records, now); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE lotus_stats.source_health SET status='current',last_success_at=$1,next_due_at=$2,failures=0,error_code=NULL WHERE series='electricity'`, now, now.Add(pollCadence)); err != nil {
			return err
		}
		latest := records[len(records)-1]
		result, err := tx.Exec(ctx, `UPDATE lotus_stats.source_poll_events SET completed_at=$1,outcome='verified',source_revision=(SELECT revision FROM lotus_stats.source_state WHERE singleton),source_release=$2,workbook_sha256=$3,metadata_sha256=$4,records=$5 WHERE attempt=$6 AND outcome='started'`, now, latest.SourceRelease, latest.SHA256, latest.ReleaseSHA256, len(records), attempt)
		if err == nil && result.RowsAffected() != 1 {
			return errOtherWriter
		}
		return err
	})
}

func (s store) importHardware(ctx context.Context, r sourceRecord, now time.Time) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		// Consistent lock order: series health before global source state.
		var ignored int64
		if err := tx.QueryRow(ctx, `SELECT attempt FROM lotus_stats.source_health WHERE series='efficiency' FOR UPDATE`).Scan(&ignored); err != nil {
			return err
		}
		if err := publishSourceBatch(ctx, tx, sourceEfficiency, []sourceRecord{r}, now); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE lotus_stats.source_health SET status='curated',last_attempt_at=$1,last_success_at=$1,error_code=NULL WHERE series='efficiency'`, now)
		return err
	})
}

func (s store) sourceHistoryTx(ctx context.Context, tx pgx.Tx, series string, from, to time.Time, mode string, asOf time.Time) (sourceSeries, error) {
	result := sourceSeries{Series: series, Mode: mode, Observations: make([]sourceRecord, 0)}
	if series != sourceElectricity && series != sourceEfficiency {
		return result, errors.New("unknown reference series")
	}
	if mode != "revised" && mode != "as_known" {
		return result, errors.New("invalid source revision mode")
	}
	if (mode == "as_known") != (!asOf.IsZero()) {
		return result, errors.New("invalid source cutoff")
	}
	if from.IsZero() != to.IsZero() || (!from.IsZero() && (!from.Before(to) || to.After(from.AddDate(20, 0, 0)))) {
		return result, errSourceRange
	}
	var cutoff *time.Time
	if !asOf.IsZero() {
		t := asOf.UTC()
		cutoff = &t
		result.AsKnownAt = cutoff
	}
	var revision int64
	if err := tx.QueryRow(ctx, `SELECT revision FROM lotus_stats.source_state WHERE singleton`).Scan(&revision); err != nil {
		return result, err
	}
	if revision < 1 {
		return result, errors.New("reference source schema not initialized")
	}
	result.Revision = strconv.FormatInt(revision, 10)
	if err := tx.QueryRow(ctx, `SELECT status,last_attempt_at,last_success_at,NULLIF(next_due_at,'epoch'::timestamptz),failures,error_code FROM lotus_stats.source_health WHERE series=$1`, series).Scan(&result.Health.Status, &result.Health.LastAttemptAt, &result.Health.LastSuccessAt, &result.Health.NextDueAt, &result.Health.Failures, &result.Health.ErrorCode); err != nil {
		return result, err
	}
	var rows pgx.Rows
	var err error
	if from.IsZero() {
		rows, err = tx.Query(ctx, `SELECT record,last_verified_at FROM (SELECT DISTINCT ON(variant,effective_from) record,last_verified_at,effective_from,variant FROM lotus_stats.source_observations WHERE series=$1 AND ($2::timestamptz IS NULL OR first_verified_at<=$2) ORDER BY variant,effective_from,revision DESC) q ORDER BY effective_from,variant LIMIT $3`, series, cutoff, sourceMaxRecords+1)
	} else {
		// Include the most recent applicable observation before the requested
		// range for each variant (measured versus scenario are not identical).
		rows, err = tx.Query(ctx, `WITH ranged AS (SELECT DISTINCT ON(variant,effective_from) record,last_verified_at,effective_from,variant FROM lotus_stats.source_observations WHERE series=$1 AND effective_from >= $3::date AND effective_from < $4::date AND ($2::timestamptz IS NULL OR first_verified_at<=$2) ORDER BY variant,effective_from,revision DESC), prior AS (SELECT DISTINCT ON(variant) record,last_verified_at,effective_from,variant FROM lotus_stats.source_observations WHERE series=$1 AND effective_from < $3::date AND ($2::timestamptz IS NULL OR first_verified_at<=$2) ORDER BY variant,effective_from DESC,revision DESC) SELECT record,last_verified_at FROM (SELECT * FROM ranged UNION ALL SELECT * FROM prior) q ORDER BY effective_from,variant LIMIT $5`, series, cutoff, from.Format(dayLayout), to.Format(dayLayout), sourceMaxRecords+1)
	}
	if err != nil {
		return result, err
	}
	defer rows.Close()
	for rows.Next() {
		var raw []byte
		var last time.Time
		if err := rows.Scan(&raw, &last); err != nil {
			return result, err
		}
		var r sourceRecord
		if json.Unmarshal(raw, &r) != nil {
			return result, errors.New("invalid stored source record")
		}
		// A later validation is not a fact known at the historical cutoff.
		// Without per-poll vintage evidence, retain only the known first time.
		if cutoff != nil && last.After(*cutoff) {
			last = r.FirstVerifiedAt
		}
		r.LastVerifiedAt = last.UTC()
		result.Observations = append(result.Observations, r)
	}
	if err := rows.Err(); err != nil {
		return result, err
	}
	if len(result.Observations) > sourceMaxRecords {
		return result, errSourceRange
	}
	// Health is a current series-wide observation, independent of the caller's
	// date range or historical knowledge cutoff. Per-record dates below allow
	// consumers to assess applicability and vintage separately.
	var latestRaw []byte
	variant := "retail"
	if series == sourceEfficiency {
		variant = "measured"
	}
	err = tx.QueryRow(ctx, `SELECT record FROM lotus_stats.source_observations WHERE series=$1 AND variant=$2 ORDER BY effective_from DESC,revision DESC LIMIT 1`, series, variant).Scan(&latestRaw)
	freshness := sourceSeries{Series: series, Health: result.Health}
	if err == nil {
		var latest sourceRecord
		if json.Unmarshal(latestRaw, &latest) != nil {
			return result, errors.New("invalid latest source record")
		}
		freshness.Observations = []sourceRecord{latest}
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return result, err
	}
	setSourceFreshness(&freshness, time.Now().UTC())
	result.Health = freshness.Health
	return result, nil
}

func setSourceFreshness(s *sourceSeries, now time.Time) {
	h := &s.Health
	h.FreshnessReason = "no_verified_observation"
	var latest *sourceRecord
	for i := range s.Observations {
		r := &s.Observations[i]
		if s.Series == sourceEfficiency && r.Kind != "measured" {
			continue
		}
		if latest == nil || r.EffectiveFrom > latest.EffectiveFrom {
			latest = r
		}
	}
	if latest == nil {
		if s.Series == sourceEfficiency {
			h.FreshnessReason = "no_measured_benchmark"
		}
		return
	}
	if s.Series == sourceElectricity {
		if latest.EffectiveTo == nil {
			return
		}
		end, err := sourceDate(*latest.EffectiveTo)
		if err != nil {
			return
		}
		if now.Sub(end) > maxElectricityAge {
			h.FreshnessReason = "effective_period_expired"
			return
		}
		if h.Status == "upstream_failed" {
			h.FreshnessReason = "latest_poll_failed"
			return
		}
		if h.LastSuccessAt == nil || h.LastSuccessAt.After(now) || now.Sub(*h.LastSuccessAt) > maxElectricityValidationAge {
			h.FreshnessReason = "validation_expired"
			return
		}
		if h.Status != "current" && h.Status != "baseline" {
			h.FreshnessReason = "not_validated"
			return
		}
		h.Fresh = true
		h.FreshnessReason = "within_publication_lag"
		return
	}
	at, err := sourceDate(latest.EffectiveFrom)
	if err != nil {
		return
	}
	if at.After(now) || now.Sub(at) > maxBenchmarkAge {
		h.FreshnessReason = "benchmark_review_expired"
		return
	}
	if h.Status != "curated" {
		h.FreshnessReason = "not_curated"
		return
	}
	h.Fresh = true
	h.FreshnessReason = "curated_measurement_current"
}

func (s store) sourceHistory(ctx context.Context, series string, from, to time.Time, mode string, asOf time.Time) (sourceSeries, error) {
	var result sourceSeries
	err := pgx.BeginTxFunc(ctx, s.db, readOnly, func(tx pgx.Tx) error {
		if _, err := s.load(ctx, tx, false); err != nil {
			return err
		}
		var err error
		result, err = s.sourceHistoryTx(ctx, tx, series, from, to, mode, asOf)
		return err
	})
	return result, err
}

func (s store) sourceRevisionRows(ctx context.Context, series string, from, to time.Time) (sourceSeries, error) {
	var result sourceSeries
	// Revision audit queries are bounded to an explicit window and retain
	// the same transaction's source revision + current health metadata.
	if from.IsZero() || to.IsZero() || !from.Before(to) || to.After(from.AddDate(2, 0, 0)) {
		return result, errSourceRange
	}
	err := pgx.BeginTxFunc(ctx, s.db, readOnly, func(tx pgx.Tx) error {
		if _, err := s.load(ctx, tx, false); err != nil {
			return err
		}
		var err error
		result, err = s.sourceHistoryTx(ctx, tx, series, from, to, "revised", time.Time{})
		if err != nil {
			return err
		}
		result.Mode = "all_revisions"
		result.Observations = make([]sourceRecord, 0)
		rows, err := tx.Query(ctx, `SELECT record,last_verified_at FROM lotus_stats.source_observations WHERE series=$1 AND effective_from >= $2::date AND effective_from < $3::date ORDER BY effective_from,variant,revision LIMIT $4`, series, from.Format(dayLayout), to.Format(dayLayout), sourceMaxRecords+1)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var raw []byte
			var last time.Time
			if err := rows.Scan(&raw, &last); err != nil {
				return err
			}
			var r sourceRecord
			if err := json.Unmarshal(raw, &r); err != nil {
				return fmt.Errorf("invalid source revision: %w", err)
			}
			r.LastVerifiedAt = last.UTC()
			result.Observations = append(result.Observations, r)
		}
		return rows.Err()
	})
	if len(result.Observations) > sourceMaxRecords {
		return result, errSourceRange
	}
	return result, err
}
