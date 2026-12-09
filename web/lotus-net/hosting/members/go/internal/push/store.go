package push

import (
	"context"
	"fmt"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Store interface {
	UpsertDevice(ctx context.Context, sub Subscription, topicHashes []string) error
	DeleteDevice(ctx context.Context, deviceID string, topicHash string) (int64, error)
	ListByTopic(ctx context.Context, topicHash string, now time.Time) ([]Subscription, error)
	ListByGeoCells(ctx context.Context, geoCells []string, now time.Time) ([]Subscription, error)
	DeleteDeadEndpoint(ctx context.Context, transport Transport, endpoint string) (int64, error)
	PruneExpired(ctx context.Context, now time.Time) (int64, error)
}

// MemoryStore is an in-memory Store implementation for unit tests and --mode=public.
type MemoryStore struct {
	mu   sync.RWMutex
	rows map[string]Subscription // key: topicHash + "\x00" + deviceID
}

func NewMemoryStore() *MemoryStore {
	return &MemoryStore{
		rows: make(map[string]Subscription),
	}
}

func memKey(topicHash, deviceID string) string {
	return topicHash + "\x00" + deviceID
}

func (m *MemoryStore) UpsertDevice(_ context.Context, sub Subscription, topicHashes []string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := sub.UpdatedAt
	if now.IsZero() {
		now = time.Now().UTC()
	}
	for _, topic := range topicHashes {
		key := memKey(topic, sub.DeviceID)
		entry := sub
		entry.TopicHash = topic
		entry.UpdatedAt = now
		if existing, ok := m.rows[key]; ok {
			entry.ID = existing.ID
			entry.CreatedAt = existing.CreatedAt
		} else {
			if entry.ID == "" {
				entry.ID = uuid.NewString()
			}
			if entry.CreatedAt.IsZero() {
				entry.CreatedAt = now
			}
		}
		m.rows[key] = entry
	}
	return nil
}

func (m *MemoryStore) DeleteDevice(_ context.Context, deviceID string, topicHash string) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var deleted int64
	if topicHash != "" {
		key := memKey(topicHash, deviceID)
		if _, ok := m.rows[key]; ok {
			delete(m.rows, key)
			deleted = 1
		}
		return deleted, nil
	}
	for key, row := range m.rows {
		if row.DeviceID == deviceID {
			delete(m.rows, key)
			deleted++
		}
	}
	return deleted, nil
}

func (m *MemoryStore) ListByTopic(_ context.Context, topicHash string, now time.Time) ([]Subscription, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	var out []Subscription
	for _, row := range m.rows {
		if row.TopicHash == topicHash && row.ExpiresAt.After(now) {
			out = append(out, row)
		}
	}
	return out, nil
}

func (m *MemoryStore) ListByGeoCells(_ context.Context, geoCells []string, now time.Time) ([]Subscription, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	cellSet := make(map[string]struct{}, len(geoCells))
	for _, c := range geoCells {
		cellSet[c] = struct{}{}
	}
	seenDevices := make(map[string]struct{})
	var out []Subscription
	for _, row := range m.rows {
		if row.GeoCell == "" || !row.ExpiresAt.After(now) {
			continue
		}
		if _, ok := cellSet[row.GeoCell]; !ok {
			continue
		}
		if _, dup := seenDevices[row.DeviceID]; dup {
			continue
		}
		seenDevices[row.DeviceID] = struct{}{}
		out = append(out, row)
	}
	return out, nil
}

func (m *MemoryStore) DeleteDeadEndpoint(_ context.Context, transport Transport, endpoint string) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var deleted int64
	for key, row := range m.rows {
		if row.Transport == transport && row.Endpoint == endpoint {
			delete(m.rows, key)
			deleted++
		}
	}
	return deleted, nil
}

func (m *MemoryStore) PruneExpired(_ context.Context, now time.Time) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var deleted int64
	for key, row := range m.rows {
		if !row.ExpiresAt.After(now) {
			delete(m.rows, key)
			deleted++
		}
	}
	return deleted, nil
}

// PostgresStore persists multi-device push subscriptions in PostgreSQL via pgx/v5.
type PostgresStore struct {
	pool *pgxpool.Pool
}

func NewPostgresStore(pool *pgxpool.Pool) *PostgresStore {
	return &PostgresStore{pool: pool}
}

func (p *PostgresStore) UpsertDevice(ctx context.Context, sub Subscription, topicHashes []string) error {
	if len(topicHashes) == 0 {
		return nil
	}
	now := sub.UpdatedAt
	if now.IsZero() {
		now = time.Now().UTC()
	}
	batch := &pgx.Batch{}
	const q = `
INSERT INTO push_subscriptions (
    id, topic_hash, device_id, transport, endpoint, p256dh, auth_secret,
    apns_sandbox, geo_cell, created_at, updated_at, expires_at
) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
ON CONFLICT (topic_hash, device_id) DO UPDATE SET
    transport = EXCLUDED.transport,
    endpoint = EXCLUDED.endpoint,
    p256dh = EXCLUDED.p256dh,
    auth_secret = EXCLUDED.auth_secret,
    apns_sandbox = EXCLUDED.apns_sandbox,
    geo_cell = EXCLUDED.geo_cell,
    updated_at = EXCLUDED.updated_at,
    expires_at = EXCLUDED.expires_at`
	for _, topic := range topicHashes {
		batch.Queue(q,
			uuid.NewString(),
			topic,
			sub.DeviceID,
			string(sub.Transport),
			sub.Endpoint,
			sub.P256DH,
			sub.AuthSecret,
			sub.APNSSandbox,
			sub.GeoCell,
			now,
			now,
			sub.ExpiresAt,
		)
	}
	br := p.pool.SendBatch(ctx, batch)
	defer br.Close()
	for range topicHashes {
		if _, err := br.Exec(); err != nil {
			return fmt.Errorf("upsert push subscription: %w", err)
		}
	}
	return br.Close()
}

func (p *PostgresStore) DeleteDevice(ctx context.Context, deviceID string, topicHash string) (int64, error) {
	if topicHash != "" {
		tag, err := p.pool.Exec(ctx,
			`DELETE FROM push_subscriptions WHERE device_id = $1 AND topic_hash = $2`,
			deviceID, topicHash,
		)
		if err != nil {
			return 0, err
		}
		return tag.RowsAffected(), nil
	}
	tag, err := p.pool.Exec(ctx,
		`DELETE FROM push_subscriptions WHERE device_id = $1`,
		deviceID,
	)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

func scanSubscriptions(rows pgx.Rows) ([]Subscription, error) {
	defer rows.Close()
	var out []Subscription
	for rows.Next() {
		var s Subscription
		var tr string
		if err := rows.Scan(
			&s.ID, &s.TopicHash, &s.DeviceID, &tr, &s.Endpoint,
			&s.P256DH, &s.AuthSecret, &s.APNSSandbox, &s.GeoCell,
			&s.CreatedAt, &s.UpdatedAt, &s.ExpiresAt,
		); err != nil {
			return nil, err
		}
		s.Transport = Transport(tr)
		out = append(out, s)
	}
	return out, rows.Err()
}

func (p *PostgresStore) ListByTopic(ctx context.Context, topicHash string, now time.Time) ([]Subscription, error) {
	rows, err := p.pool.Query(ctx, `
SELECT id::text, topic_hash, device_id, transport, endpoint, p256dh, auth_secret,
       apns_sandbox, geo_cell, created_at, updated_at, expires_at
FROM push_subscriptions
WHERE topic_hash = $1 AND expires_at > $2`,
		topicHash, now,
	)
	if err != nil {
		return nil, err
	}
	return scanSubscriptions(rows)
}

func (p *PostgresStore) ListByGeoCells(ctx context.Context, geoCells []string, now time.Time) ([]Subscription, error) {
	if len(geoCells) == 0 {
		return nil, nil
	}
	rows, err := p.pool.Query(ctx, `
SELECT DISTINCT ON (device_id)
       id::text, topic_hash, device_id, transport, endpoint, p256dh, auth_secret,
       apns_sandbox, geo_cell, created_at, updated_at, expires_at
FROM push_subscriptions
WHERE geo_cell = ANY($1::text[]) AND geo_cell <> '' AND expires_at > $2
ORDER BY device_id, updated_at DESC`,
		geoCells, now,
	)
	if err != nil {
		return nil, err
	}
	return scanSubscriptions(rows)
}

func (p *PostgresStore) DeleteDeadEndpoint(ctx context.Context, transport Transport, endpoint string) (int64, error) {
	tag, err := p.pool.Exec(ctx,
		`DELETE FROM push_subscriptions WHERE transport = $1 AND endpoint = $2`,
		string(transport), endpoint,
	)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

func (p *PostgresStore) PruneExpired(ctx context.Context, now time.Time) (int64, error) {
	tag, err := p.pool.Exec(ctx,
		`DELETE FROM push_subscriptions WHERE expires_at <= $1`,
		now,
	)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}
