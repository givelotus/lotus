package oracle

import (
	"context"
	_ "embed"
	"errors"
	"math"
	"sort"
	"sync"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed schema.sql
var SchemaSQL string

const defaultMaxMemoryPointsPerSeries = 10000

var ErrInvalidSample = errors.New("oracle sample must have a non-empty series and finite value")

// Sample is a single timestamped numeric reading in unix seconds.
type Sample struct {
	ObservedAt int64   `json:"observedAt"`
	Value      float64 `json:"value"`
}

// SeriesSample pairs a series key with its Sample and optional provenance source.
type SeriesSample struct {
	Series     string
	ObservedAt int64
	Value      float64
	Source     string
}

// Store persists time-series oracle samples for both live and historical queries.
type Store interface {
	Put(ctx context.Context, series string, observedAt int64, value float64, source string) error
	PutBatch(ctx context.Context, samples []SeriesSample) error
	// Series returns the floor sample at or before `from` (if one exists) plus
	// all samples in `[from, to]`, sorted ascending by ObservedAt.
	Series(ctx context.Context, series string, from, to int64) ([]Sample, error)
	// Latest returns the latest sample with ObservedAt <= at.
	Latest(ctx context.Context, series string, at int64) (Sample, bool, error)
	ListSeries(ctx context.Context) ([]string, error)
}

// MemoryStore is an in-memory bounded ring-buffer Store for tests and --mode=public.
type MemoryStore struct {
	mu               sync.RWMutex
	maxPointsPerKey  int
	series           map[string][]Sample
}

func NewMemoryStore(maxPointsPerSeries ...int) *MemoryStore {
	limit := defaultMaxMemoryPointsPerSeries
	if len(maxPointsPerSeries) > 0 && maxPointsPerSeries[0] > 0 {
		limit = maxPointsPerSeries[0]
	}
	return &MemoryStore{
		maxPointsPerKey: limit,
		series:          make(map[string][]Sample),
	}
}

func (m *MemoryStore) Put(_ context.Context, series string, observedAt int64, value float64, _ string) error {
	if series == "" || math.IsNaN(value) || math.IsInf(value, 0) {
		return ErrInvalidSample
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.putLocked(series, Sample{ObservedAt: observedAt, Value: value})
	return nil
}

func (m *MemoryStore) PutBatch(_ context.Context, samples []SeriesSample) error {
	for _, s := range samples {
		if s.Series == "" || math.IsNaN(s.Value) || math.IsInf(s.Value, 0) {
			return ErrInvalidSample
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, s := range samples {
		m.putLocked(s.Series, Sample{ObservedAt: s.ObservedAt, Value: s.Value})
	}
	return nil
}

func (m *MemoryStore) putLocked(series string, s Sample) {
	pts := m.series[series]
	idx := sort.Search(len(pts), func(i int) bool {
		return pts[i].ObservedAt >= s.ObservedAt
	})
	if idx < len(pts) && pts[idx].ObservedAt == s.ObservedAt {
		pts[idx] = s
	} else {
		pts = append(pts, Sample{})
		copy(pts[idx+1:], pts[idx:])
		pts[idx] = s
	}
	if len(pts) > m.maxPointsPerKey {
		pts = append([]Sample(nil), pts[len(pts)-m.maxPointsPerKey:]...)
	}
	m.series[series] = pts
}

func (m *MemoryStore) Series(_ context.Context, series string, from, to int64) ([]Sample, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	pts := m.series[series]
	if len(pts) == 0 || from > to {
		return nil, nil
	}
	start := sort.Search(len(pts), func(i int) bool {
		return pts[i].ObservedAt >= from
	})
	// Include one floor point strictly before `from` so callers can evaluate at `from`.
	if start > 0 && (start == len(pts) || pts[start].ObservedAt > from) {
		start--
	}
	end := sort.Search(len(pts), func(i int) bool {
		return pts[i].ObservedAt > to
	})
	if start >= end {
		return nil, nil
	}
	out := make([]Sample, end-start)
	copy(out, pts[start:end])
	return out, nil
}

func (m *MemoryStore) Latest(_ context.Context, series string, at int64) (Sample, bool, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	pts := m.series[series]
	if len(pts) == 0 {
		return Sample{}, false, nil
	}
	idx := sort.Search(len(pts), func(i int) bool {
		return pts[i].ObservedAt > at
	})
	if idx == 0 {
		return Sample{}, false, nil
	}
	return pts[idx-1], true, nil
}

func (m *MemoryStore) ListSeries(_ context.Context) ([]string, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	names := make([]string, 0, len(m.series))
	for k := range m.series {
		names = append(names, k)
	}
	sort.Strings(names)
	return names, nil
}

// PostgresStore persists oracle samples in public.oracle_samples.
type PostgresStore struct {
	pool *pgxpool.Pool
}

func NewPostgresStore(pool *pgxpool.Pool) *PostgresStore {
	return &PostgresStore{pool: pool}
}

func (p *PostgresStore) Put(ctx context.Context, series string, observedAt int64, value float64, source string) error {
	if series == "" || math.IsNaN(value) || math.IsInf(value, 0) {
		return ErrInvalidSample
	}
	_, err := p.pool.Exec(ctx, `
		INSERT INTO public.oracle_samples (series, observed_at, value, source)
		VALUES ($1, $2, $3, $4)
		ON CONFLICT (series, observed_at)
		DO UPDATE SET value = EXCLUDED.value, source = EXCLUDED.source
	`, series, observedAt, value, source)
	return err
}

func (p *PostgresStore) PutBatch(ctx context.Context, samples []SeriesSample) error {
	if len(samples) == 0 {
		return nil
	}
	batch := &pgx.Batch{}
	for _, s := range samples {
		if s.Series == "" || math.IsNaN(s.Value) || math.IsInf(s.Value, 0) {
			return ErrInvalidSample
		}
		batch.Queue(`
			INSERT INTO public.oracle_samples (series, observed_at, value, source)
			VALUES ($1, $2, $3, $4)
			ON CONFLICT (series, observed_at)
			DO UPDATE SET value = EXCLUDED.value, source = EXCLUDED.source
		`, s.Series, s.ObservedAt, s.Value, s.Source)
	}
	results := p.pool.SendBatch(ctx, batch)
	defer results.Close()
	for range samples {
		if _, err := results.Exec(); err != nil {
			return err
		}
	}
	return nil
}

func (p *PostgresStore) Series(ctx context.Context, series string, from, to int64) ([]Sample, error) {
	if from > to {
		return nil, nil
	}
	var out []Sample
	var floor Sample
	err := p.pool.QueryRow(ctx, `
		SELECT observed_at, value
		FROM public.oracle_samples
		WHERE series = $1 AND observed_at < $2
		ORDER BY observed_at DESC
		LIMIT 1
	`, series, from).Scan(&floor.ObservedAt, &floor.Value)
	if err == nil {
		out = append(out, floor)
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}

	rows, err := p.pool.Query(ctx, `
		SELECT observed_at, value
		FROM public.oracle_samples
		WHERE series = $1 AND observed_at >= $2 AND observed_at <= $3
		ORDER BY observed_at ASC
	`, series, from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var s Sample
		if err := rows.Scan(&s.ObservedAt, &s.Value); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	// Drop the floor point if there is an exact sample at `from`.
	if len(out) >= 2 && out[0].ObservedAt < from && out[1].ObservedAt == from {
		out = out[1:]
	}
	return out, nil
}

func (p *PostgresStore) Latest(ctx context.Context, series string, at int64) (Sample, bool, error) {
	var s Sample
	err := p.pool.QueryRow(ctx, `
		SELECT observed_at, value
		FROM public.oracle_samples
		WHERE series = $1 AND observed_at <= $2
		ORDER BY observed_at DESC
		LIMIT 1
	`, series, at).Scan(&s.ObservedAt, &s.Value)
	if errors.Is(err, pgx.ErrNoRows) {
		return Sample{}, false, nil
	}
	if err != nil {
		return Sample{}, false, err
	}
	return s, true, nil
}

func (p *PostgresStore) ListSeries(ctx context.Context) ([]string, error) {
	rows, err := p.pool.Query(ctx, `
		SELECT DISTINCT series FROM public.oracle_samples ORDER BY series ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var names []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		names = append(names, name)
	}
	return names, rows.Err()
}
