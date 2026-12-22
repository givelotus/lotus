package claims

import (
	"context"
	"crypto/subtle"
	_ "embed"
	"errors"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed schema.sql
var SchemaSQL string

const (
	MaxBlobBytes = 16 * 1024 // 16 KiB
	DefaultTTL   = 14 * 24 * time.Hour
	MinTTL       = 1 * time.Hour
	MaxTTL       = 90 * 24 * time.Hour
)

var (
	ErrNotFound  = errors.New("claim envelope not found")
	ErrForbidden = errors.New("invalid claim delete token")
	ErrConflict  = errors.New("claim envelope id already exists")
)

// Envelope represents an opaque encrypted claim blob stored by the blind relay.
type Envelope struct {
	ID        string
	Blob      []byte
	CreatedAt int64
	ExpiresAt int64
}

// Store persists blind claim envelopes.
type Store interface {
	Put(ctx context.Context, id string, blob []byte, deleteTokenHash []byte, createdAt, expiresAt int64) error
	Get(ctx context.Context, id string, nowUnix int64) (Envelope, error)
	Delete(ctx context.Context, id string, deleteTokenHash []byte, nowUnix int64) error
	PruneExpired(ctx context.Context, nowUnix int64) (int64, error)
}

type memEntry struct {
	blob            []byte
	deleteTokenHash []byte
	createdAt       int64
	expiresAt       int64
}

// MemoryStore is an in-memory Store used when no Postgres pool is configured (dev/tests/--mode=public).
type MemoryStore struct {
	mu      sync.RWMutex
	entries map[string]memEntry
}

func NewMemoryStore() *MemoryStore {
	return &MemoryStore{
		entries: make(map[string]memEntry),
	}
}

func (m *MemoryStore) Put(_ context.Context, id string, blob []byte, deleteTokenHash []byte, createdAt, expiresAt int64) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	if existing, ok := m.entries[id]; ok && existing.expiresAt > createdAt {
		return ErrConflict
	}
	blobCopy := make([]byte, len(blob))
	copy(blobCopy, blob)
	hashCopy := make([]byte, len(deleteTokenHash))
	copy(hashCopy, deleteTokenHash)
	m.entries[id] = memEntry{
		blob:            blobCopy,
		deleteTokenHash: hashCopy,
		createdAt:       createdAt,
		expiresAt:       expiresAt,
	}
	return nil
}

func (m *MemoryStore) Get(_ context.Context, id string, nowUnix int64) (Envelope, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	entry, ok := m.entries[id]
	if !ok {
		return Envelope{}, ErrNotFound
	}
	if entry.expiresAt <= nowUnix {
		delete(m.entries, id)
		return Envelope{}, ErrNotFound
	}
	blobCopy := make([]byte, len(entry.blob))
	copy(blobCopy, entry.blob)
	return Envelope{
		ID:        id,
		Blob:      blobCopy,
		CreatedAt: entry.createdAt,
		ExpiresAt: entry.expiresAt,
	}, nil
}

func (m *MemoryStore) Delete(_ context.Context, id string, deleteTokenHash []byte, nowUnix int64) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	entry, ok := m.entries[id]
	if !ok {
		return ErrNotFound
	}
	if entry.expiresAt <= nowUnix {
		delete(m.entries, id)
		return ErrNotFound
	}
	if len(entry.deleteTokenHash) == 0 || subtle.ConstantTimeCompare(entry.deleteTokenHash, deleteTokenHash) != 1 {
		return ErrForbidden
	}
	delete(m.entries, id)
	return nil
}

func (m *MemoryStore) PruneExpired(_ context.Context, nowUnix int64) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	var pruned int64
	for id, entry := range m.entries {
		if entry.expiresAt <= nowUnix {
			delete(m.entries, id)
			pruned++
		}
	}
	return pruned, nil
}

// PostgresStore persists blind claim envelopes in public.claim_envelopes.
type PostgresStore struct {
	pool *pgxpool.Pool
}

func NewPostgresStore(pool *pgxpool.Pool) *PostgresStore {
	return &PostgresStore{pool: pool}
}

func (p *PostgresStore) Put(ctx context.Context, id string, blob []byte, deleteTokenHash []byte, createdAt, expiresAt int64) error {
	tag, err := p.pool.Exec(
		ctx,
		`INSERT INTO public.claim_envelopes (id, blob, delete_token_hash, created_at, expires_at)
		 VALUES ($1, $2, $3, $4, $5)
		 ON CONFLICT (id) DO NOTHING`,
		id, blob, deleteTokenHash, createdAt, expiresAt,
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrConflict
	}
	return nil
}

func (p *PostgresStore) Get(ctx context.Context, id string, nowUnix int64) (Envelope, error) {
	var env Envelope
	err := p.pool.QueryRow(
		ctx,
		`SELECT id, blob, created_at, expires_at
		 FROM public.claim_envelopes
		 WHERE id = $1`,
		id,
	).Scan(&env.ID, &env.Blob, &env.CreatedAt, &env.ExpiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Envelope{}, ErrNotFound
	}
	if err != nil {
		return Envelope{}, err
	}
	if env.ExpiresAt <= nowUnix {
		_, _ = p.pool.Exec(ctx, `DELETE FROM public.claim_envelopes WHERE id = $1 AND expires_at <= $2`, id, nowUnix)
		return Envelope{}, ErrNotFound
	}
	return env, nil
}

func (p *PostgresStore) Delete(ctx context.Context, id string, deleteTokenHash []byte, nowUnix int64) error {
	var storedHash []byte
	var expiresAt int64
	err := p.pool.QueryRow(
		ctx,
		`SELECT delete_token_hash, expires_at
		 FROM public.claim_envelopes
		 WHERE id = $1`,
		id,
	).Scan(&storedHash, &expiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if expiresAt <= nowUnix {
		_, _ = p.pool.Exec(ctx, `DELETE FROM public.claim_envelopes WHERE id = $1 AND expires_at <= $2`, id, nowUnix)
		return ErrNotFound
	}
	if len(storedHash) == 0 || subtle.ConstantTimeCompare(storedHash, deleteTokenHash) != 1 {
		return ErrForbidden
	}
	_, err = p.pool.Exec(ctx, `DELETE FROM public.claim_envelopes WHERE id = $1`, id)
	return err
}

func (p *PostgresStore) PruneExpired(ctx context.Context, nowUnix int64) (int64, error) {
	tag, err := p.pool.Exec(ctx, `DELETE FROM public.claim_envelopes WHERE expires_at <= $1`, nowUnix)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}
