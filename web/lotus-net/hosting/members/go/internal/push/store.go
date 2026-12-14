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
	GetByDevice(ctx context.Context, deviceID string, now time.Time) (*Subscription, error)
	ListByTopic(ctx context.Context, topicHash string, now time.Time) ([]Subscription, error)
	ListWithinRadius(ctx context.Context, area NotifyArea, now time.Time) ([]Subscription, error)
	DeleteDeadEndpoint(ctx context.Context, transport Transport, endpoint string) (int64, error)
	PruneExpired(ctx context.Context, now time.Time) (int64, error)
}

type storedDeviceLocation struct {
	Location  Location
	UpdatedAt time.Time
	ExpiresAt time.Time
}

// MemoryStore is an in-memory Store implementation for unit tests and --mode=public.
type MemoryStore struct {
	mu        sync.RWMutex
	rows      map[string]Subscription         // key: topicHash + "\x00" + deviceID
	locations map[string]storedDeviceLocation // key: deviceID
}

func NewMemoryStore() *MemoryStore {
	return &MemoryStore{
		rows:      make(map[string]Subscription),
		locations: make(map[string]storedDeviceLocation),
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
		entry.Location = nil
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
	if sub.Location != nil {
		m.locations[sub.DeviceID] = storedDeviceLocation{
			Location:  *sub.Location,
			UpdatedAt: now,
			ExpiresAt: sub.ExpiresAt,
		}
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
	delete(m.locations, deviceID)
	return deleted, nil
}

func (m *MemoryStore) GetByDevice(_ context.Context, deviceID string, now time.Time) (*Subscription, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	var latest *Subscription
	for _, row := range m.rows {
		if row.DeviceID != deviceID || !row.ExpiresAt.After(now) {
			continue
		}
		if latest == nil || row.UpdatedAt.After(latest.UpdatedAt) {
			copyRow := row
			latest = &copyRow
		}
	}
	return latest, nil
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

// ListWithinRadius uses exact Haversine great-circle distance in meters to match
// PostGIS ST_DWithin(location, ST_SetSRID(ST_MakePoint(lon, lat), 4326)::geography, radiusMeters).
func (m *MemoryStore) ListWithinRadius(_ context.Context, area NotifyArea, now time.Time) ([]Subscription, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	matchedDevices := make(map[string]Location)
	for deviceID, loc := range m.locations {
		if !loc.ExpiresAt.After(now) {
			continue
		}
		if HaversineMeters(loc.Location.Lat, loc.Location.Lon, area.Lat, area.Lon) <= area.RadiusMeters {
			matchedDevices[deviceID] = loc.Location
		}
	}
	seenDevices := make(map[string]struct{}, len(matchedDevices))
	var out []Subscription
	for _, row := range m.rows {
		if !row.ExpiresAt.After(now) {
			continue
		}
		loc, ok := matchedDevices[row.DeviceID]
		if !ok {
			continue
		}
		if _, dup := seenDevices[row.DeviceID]; dup {
			continue
		}
		seenDevices[row.DeviceID] = struct{}{}
		locCopy := loc
		row.Location = &locCopy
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
	for deviceID, loc := range m.locations {
		if !loc.ExpiresAt.After(now) {
			delete(m.locations, deviceID)
		}
	}
	return deleted, nil
}

// PostgresStore persists multi-device push subscriptions and PostGIS device locations via pgx/v5.
type PostgresStore struct {
	pool *pgxpool.Pool
}

func NewPostgresStore(pool *pgxpool.Pool) *PostgresStore {
	return &PostgresStore{pool: pool}
}

func (p *PostgresStore) UpsertDevice(ctx context.Context, sub Subscription, topicHashes []string) error {
	if len(topicHashes) == 0 && sub.Location == nil {
		return nil
	}
	now := sub.UpdatedAt
	if now.IsZero() {
		now = time.Now().UTC()
	}
	batch := &pgx.Batch{}
	const subQuery = `
INSERT INTO push_subscriptions (
    id, topic_hash, device_id, transport, endpoint, p256dh, auth_secret,
    apns_sandbox, fortunes_enabled, tz_offset_minutes, created_at, updated_at, expires_at
) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
ON CONFLICT (topic_hash, device_id) DO UPDATE SET
    transport = EXCLUDED.transport,
    endpoint = EXCLUDED.endpoint,
    p256dh = EXCLUDED.p256dh,
    auth_secret = EXCLUDED.auth_secret,
    apns_sandbox = EXCLUDED.apns_sandbox,
    fortunes_enabled = EXCLUDED.fortunes_enabled,
    tz_offset_minutes = EXCLUDED.tz_offset_minutes,
    updated_at = EXCLUDED.updated_at,
    expires_at = EXCLUDED.expires_at`
	for _, topic := range topicHashes {
		batch.Queue(subQuery,
			uuid.NewString(),
			topic,
			sub.DeviceID,
			string(sub.Transport),
			sub.Endpoint,
			sub.P256DH,
			sub.AuthSecret,
			sub.APNSSandbox,
			sub.FortunesEnabled,
			sub.TZOffsetMinutes,
			now,
			now,
			sub.ExpiresAt,
		)
	}
	totalOps := len(topicHashes)
	if sub.Location != nil {
		const locQuery = `
INSERT INTO push_device_locations (device_id, lat, lon, updated_at, expires_at)
VALUES ($1, $2, $3, $4, $5)
ON CONFLICT (device_id) DO UPDATE SET
    lat = EXCLUDED.lat,
    lon = EXCLUDED.lon,
    updated_at = EXCLUDED.updated_at,
    expires_at = EXCLUDED.expires_at`
		batch.Queue(locQuery, sub.DeviceID, sub.Location.Lat, sub.Location.Lon, now, sub.ExpiresAt)
		totalOps++
	}
	br := p.pool.SendBatch(ctx, batch)
	defer br.Close()
	for range totalOps {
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
	_, _ = p.pool.Exec(ctx, `DELETE FROM push_device_locations WHERE device_id = $1`, deviceID)
	return tag.RowsAffected(), nil
}

func (p *PostgresStore) GetByDevice(ctx context.Context, deviceID string, now time.Time) (*Subscription, error) {
	row := p.pool.QueryRow(ctx, `
SELECT id::text, topic_hash, device_id, transport, endpoint, p256dh, auth_secret,
       apns_sandbox, fortunes_enabled, tz_offset_minutes, created_at, updated_at, expires_at
FROM push_subscriptions
WHERE device_id = $1 AND expires_at > $2
ORDER BY updated_at DESC
LIMIT 1`,
		deviceID, now,
	)
	var s Subscription
	var tr string
	err := row.Scan(
		&s.ID, &s.TopicHash, &s.DeviceID, &tr, &s.Endpoint,
		&s.P256DH, &s.AuthSecret, &s.APNSSandbox,
		&s.FortunesEnabled, &s.TZOffsetMinutes,
		&s.CreatedAt, &s.UpdatedAt, &s.ExpiresAt,
	)
	if err != nil {
		if err == pgx.ErrNoRows {
			return nil, nil
		}
		return nil, err
	}
	s.Transport = Transport(tr)
	return &s, nil
}

func (p *PostgresStore) ListByTopic(ctx context.Context, topicHash string, now time.Time) ([]Subscription, error) {
	rows, err := p.pool.Query(ctx, `
SELECT id::text, topic_hash, device_id, transport, endpoint, p256dh, auth_secret,
       apns_sandbox, fortunes_enabled, tz_offset_minutes, created_at, updated_at, expires_at
FROM push_subscriptions
WHERE topic_hash = $1 AND expires_at > $2`,
		topicHash, now,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Subscription
	for rows.Next() {
		var s Subscription
		var tr string
		if err := rows.Scan(
			&s.ID, &s.TopicHash, &s.DeviceID, &tr, &s.Endpoint,
			&s.P256DH, &s.AuthSecret, &s.APNSSandbox,
			&s.FortunesEnabled, &s.TZOffsetMinutes,
			&s.CreatedAt, &s.UpdatedAt, &s.ExpiresAt,
		); err != nil {
			return nil, err
		}
		s.Transport = Transport(tr)
		out = append(out, s)
	}
	return out, rows.Err()
}

// ListWithinRadius queries push_device_locations using a bounding-box pre-filter
// and pure-SQL Haversine distance (no PostGIS extension required) and joins
// matching devices to their active push_subscriptions (deduplicated per device_id).
func (p *PostgresStore) ListWithinRadius(ctx context.Context, area NotifyArea, now time.Time) ([]Subscription, error) {
	latDelta := (area.RadiusMeters / 111320.0) + 0.05
	rows, err := p.pool.Query(ctx, `
SELECT DISTINCT ON (s.device_id)
       s.id::text, s.topic_hash, s.device_id, s.transport, s.endpoint,
       s.p256dh, s.auth_secret, s.apns_sandbox,
       l.lat, l.lon,
       s.created_at, s.updated_at, s.expires_at
FROM push_device_locations l
INNER JOIN push_subscriptions s ON s.device_id = l.device_id
WHERE l.lat BETWEEN $1 - $5 AND $1 + $5
  AND 2.0 * 6371000.0 * ASIN(SQRT(LEAST(1.0,
      POWER(SIN(RADIANS(l.lat - $1) / 2.0), 2) +
      COS(RADIANS($1)) * COS(RADIANS(l.lat)) * POWER(SIN(RADIANS(l.lon - $2) / 2.0), 2)
  ))) <= $3
  AND l.expires_at > $4
  AND s.expires_at > $4
ORDER BY s.device_id, s.updated_at DESC`,
		area.Lat, area.Lon, area.RadiusMeters, now, latDelta,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Subscription
	for rows.Next() {
		var s Subscription
		var tr string
		var lat, lon float64
		if err := rows.Scan(
			&s.ID, &s.TopicHash, &s.DeviceID, &tr, &s.Endpoint,
			&s.P256DH, &s.AuthSecret, &s.APNSSandbox,
			&lat, &lon,
			&s.CreatedAt, &s.UpdatedAt, &s.ExpiresAt,
		); err != nil {
			return nil, err
		}
		s.Transport = Transport(tr)
		s.Location = &Location{Lat: lat, Lon: lon}
		out = append(out, s)
	}
	return out, rows.Err()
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
	_, _ = p.pool.Exec(ctx, `DELETE FROM push_device_locations WHERE expires_at <= $1`, now)
	return tag.RowsAffected(), nil
}
