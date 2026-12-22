package payreq

import (
	"context"
	_ "embed"
	"encoding/base64"
	"errors"
	"fmt"
	"sort"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed schema.sql
var SchemaSQL string

const (
	MaxCiphertextBytes = 8 * 1024 // 8 KiB
	DefaultTTL         = 7 * 24 * time.Hour
	MinTTL             = 60 * time.Second
	MaxTTL             = 30 * 24 * time.Hour
	MaxPendingPerTopic = 50
)

var (
	ErrTopicFull = errors.New("inbox has reached the maximum number of pending items for this topic")
	ErrNotFound  = errors.New("inbox item not found")
)

// Item represents an opaque E2E-encrypted envelope stored in the blind inbox.
// The server never inspects or stores plaintext amounts, memos, message kinds, or sender identities.
type Item struct {
	ID          string    `json:"id"`
	TopicHash   string    `json:"topicHash,omitempty"`
	PubkeyXOnly string    `json:"-"`
	Ciphertext  string    `json:"ciphertext"`
	CreatedAt   time.Time `json:"createdAt"`
	ExpiresAt   time.Time `json:"expiresAt"`
}

// Store persists blind inbox ciphertext envelopes.
type Store interface {
	Put(ctx context.Context, topicHash string, rawCiphertext []byte, ttl time.Duration, now time.Time) (Item, error)
	ListByTopic(ctx context.Context, topicHash string, now time.Time) ([]Item, error)
	Delete(ctx context.Context, topicHash, id string) (bool, error)
	HasTopic(ctx context.Context, topicHash string, now time.Time) (bool, error)
	PruneExpired(ctx context.Context, now time.Time) (int64, error)
}

type memEntry struct {
	id         string
	topicHash  string
	ciphertext []byte
	createdAt  time.Time
	expiresAt  time.Time
}

// MemoryStore is an in-memory Store for unit tests and --mode=public.
type MemoryStore struct {
	mu      sync.RWMutex
	entries map[string]memEntry // key: id
}

func NewMemoryStore() *MemoryStore {
	return &MemoryStore{
		entries: make(map[string]memEntry),
	}
}

func (m *MemoryStore) Put(_ context.Context, topicHash string, rawCiphertext []byte, ttl time.Duration, now time.Time) (Item, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if now.IsZero() {
		now = time.Now().UTC()
	}
	if ttl <= 0 {
		ttl = DefaultTTL
	}

	// Prune expired items for this topic while counting active pending items.
	active := 0
	for id, e := range m.entries {
		if !e.expiresAt.After(now) {
			delete(m.entries, id)
			continue
		}
		if e.topicHash == topicHash {
			active++
		}
	}
	if active >= MaxPendingPerTopic {
		return Item{}, ErrTopicFull
	}

	buf := make([]byte, len(rawCiphertext))
	copy(buf, rawCiphertext)

	entry := memEntry{
		id:         uuid.NewString(),
		topicHash:  topicHash,
		ciphertext: buf,
		createdAt:  now,
		expiresAt:  now.Add(ttl),
	}
	m.entries[entry.id] = entry

	return Item{
		ID:         entry.id,
		TopicHash:  entry.topicHash,
		Ciphertext: base64.StdEncoding.EncodeToString(entry.ciphertext),
		CreatedAt:  entry.createdAt,
		ExpiresAt:  entry.expiresAt,
	}, nil
}

func (m *MemoryStore) ListByTopic(_ context.Context, topicHash string, now time.Time) ([]Item, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	if now.IsZero() {
		now = time.Now().UTC()
	}
	var out []Item
	for _, e := range m.entries {
		if e.topicHash == topicHash && e.expiresAt.After(now) {
			out = append(out, Item{
				ID:         e.id,
				Ciphertext: base64.StdEncoding.EncodeToString(e.ciphertext),
				CreatedAt:  e.createdAt,
				ExpiresAt:  e.expiresAt,
			})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].CreatedAt.Equal(out[j].CreatedAt) {
			return out[i].ID < out[j].ID
		}
		return out[i].CreatedAt.Before(out[j].CreatedAt)
	})
	return out, nil
}

func (m *MemoryStore) Delete(_ context.Context, topicHash, id string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	e, ok := m.entries[id]
	if !ok || e.topicHash != topicHash {
		return false, nil
	}
	delete(m.entries, id)
	return true, nil
}

func (m *MemoryStore) HasTopic(_ context.Context, topicHash string, now time.Time) (bool, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	if now.IsZero() {
		now = time.Now().UTC()
	}
	for _, e := range m.entries {
		if e.topicHash == topicHash && e.expiresAt.After(now) {
			return true, nil
		}
	}
	return false, nil
}

func (m *MemoryStore) PruneExpired(_ context.Context, now time.Time) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if now.IsZero() {
		now = time.Now().UTC()
	}
	var removed int64
	for id, e := range m.entries {
		if !e.expiresAt.After(now) {
			delete(m.entries, id)
			removed++
		}
	}
	return removed, nil
}

// PostgresStore backs the blind inbox with PostgreSQL.
type PostgresStore struct {
	pool *pgxpool.Pool
}

func NewPostgresStore(pool *pgxpool.Pool) *PostgresStore {
	return &PostgresStore{pool: pool}
}

func (p *PostgresStore) Put(ctx context.Context, topicHash string, rawCiphertext []byte, ttl time.Duration, now time.Time) (Item, error) {
	if now.IsZero() {
		now = time.Now().UTC()
	}
	if ttl <= 0 {
		ttl = DefaultTTL
	}
	expiresAt := now.Add(ttl)

	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return Item{}, fmt.Errorf("begin payreq put: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// Clean expired rows for this topic before enforcing the per-topic cap.
	if _, err := tx.Exec(ctx,
		`DELETE FROM payreq_inbox WHERE topic_hash = $1 AND expires_at <= $2`,
		topicHash, now,
	); err != nil {
		return Item{}, fmt.Errorf("prune expired topic rows: %w", err)
	}

	var count int
	if err := tx.QueryRow(ctx,
		`SELECT COUNT(*) FROM payreq_inbox WHERE topic_hash = $1 AND expires_at > $2`,
		topicHash, now,
	).Scan(&count); err != nil {
		return Item{}, fmt.Errorf("count topic rows: %w", err)
	}
	if count >= MaxPendingPerTopic {
		return Item{}, ErrTopicFull
	}

	id := uuid.NewString()
	if _, err := tx.Exec(ctx,
		`INSERT INTO payreq_inbox (id, topic_hash, pubkey_xonly, ciphertext, created_at, expires_at)
		 VALUES ($1, $2, '', $3, $4, $5)`,
		id, topicHash, rawCiphertext, now, expiresAt,
	); err != nil {
		return Item{}, fmt.Errorf("insert payreq row: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return Item{}, fmt.Errorf("commit payreq put: %w", err)
	}

	return Item{
		ID:         id,
		TopicHash:  topicHash,
		Ciphertext: base64.StdEncoding.EncodeToString(rawCiphertext),
		CreatedAt:  now,
		ExpiresAt:  expiresAt,
	}, nil
}

func (p *PostgresStore) ListByTopic(ctx context.Context, topicHash string, now time.Time) ([]Item, error) {
	if now.IsZero() {
		now = time.Now().UTC()
	}
	rows, err := p.pool.Query(ctx,
		`SELECT id, ciphertext, created_at, expires_at
		   FROM payreq_inbox
		  WHERE topic_hash = $1 AND expires_at > $2
		  ORDER BY created_at ASC, id ASC`,
		topicHash, now,
	)
	if err != nil {
		return nil, fmt.Errorf("list payreq rows: %w", err)
	}
	defer rows.Close()

	var out []Item
	for rows.Next() {
		var (
			id         string
			raw        []byte
			createdAt  time.Time
			expiresAt  time.Time
		)
		if err := rows.Scan(&id, &raw, &createdAt, &expiresAt); err != nil {
			return nil, fmt.Errorf("scan payreq row: %w", err)
		}
		out = append(out, Item{
			ID:         id,
			Ciphertext: base64.StdEncoding.EncodeToString(raw),
			CreatedAt:  createdAt.UTC(),
			ExpiresAt:  expiresAt.UTC(),
		})
	}
	return out, rows.Err()
}

func (p *PostgresStore) Delete(ctx context.Context, topicHash, id string) (bool, error) {
	tag, err := p.pool.Exec(ctx,
		`DELETE FROM payreq_inbox WHERE topic_hash = $1 AND id = $2`,
		topicHash, id,
	)
	if err != nil {
		return false, fmt.Errorf("delete payreq row: %w", err)
	}
	return tag.RowsAffected() > 0, nil
}

func (p *PostgresStore) HasTopic(ctx context.Context, topicHash string, now time.Time) (bool, error) {
	if now.IsZero() {
		now = time.Now().UTC()
	}
	var exists bool
	err := p.pool.QueryRow(ctx,
		`SELECT EXISTS(SELECT 1 FROM payreq_inbox WHERE topic_hash = $1 AND expires_at > $2)`,
		topicHash, now,
	).Scan(&exists)
	if err != nil {
		return false, fmt.Errorf("check payreq topic: %w", err)
	}
	return exists, nil
}

func (p *PostgresStore) PruneExpired(ctx context.Context, now time.Time) (int64, error) {
	if now.IsZero() {
		now = time.Now().UTC()
	}
	tag, err := p.pool.Exec(ctx, `DELETE FROM payreq_inbox WHERE expires_at <= $1`, now)
	if err != nil {
		return 0, fmt.Errorf("prune expired payreq rows: %w", err)
	}
	return tag.RowsAffected(), nil
}
