// Package storage persists Vase-key-signed @handle directory records.
package storage

import (
	"context"
	"errors"
	"math"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// HandleRecord is a self-authenticating @handle binding signed by the owner's
// compressed secp256k1 public key. Version 1 binds a reusable payment code;
// version 2 additionally binds a Lotus payment address.
type HandleRecord struct {
	Version        uint8  `json:"version,omitempty"`
	Handle         string `json:"handle"`
	PaymentCode    string `json:"payment_code"`
	PaymentAddress string `json:"payment_address,omitempty"`
	PubkeyHex      string `json:"pubkey_hex"`
	Seq            uint64 `json:"seq"`
	Timestamp      int64  `json:"timestamp"`
	SignatureHex   string `json:"signature_hex"`
}

var (
	// ErrHandleNotFound indicates that no record exists for the requested handle.
	ErrHandleNotFound = errors.New("handle not found")
	// ErrHandleOwnerMismatch indicates an update attempted by a key other than the handle owner.
	ErrHandleOwnerMismatch = errors.New("handle is owned by a different key")
	// ErrHandleReplay indicates an update whose sequence number is not strictly greater than the stored sequence.
	ErrHandleReplay = errors.New("sequence number must be strictly greater than current sequence")
	// ErrInvalidSeq indicates a sequence number outside the supported range [1, MaxInt64].
	ErrInvalidSeq = errors.New("sequence number out of range")
)

// HandleStore defines persistence operations for signed @handle records.
type HandleStore interface {
	GetHandle(ctx context.Context, handle string) (HandleRecord, error)
	UpsertHandle(ctx context.Context, record HandleRecord) error
}

// Store is everything the public server persists.
type Store interface {
	HandleStore
	PushAlertStore
}

// MemoryStore is an in-memory HandleStore suitable for tests and ephemeral deployments.
type MemoryStore struct {
	mu      sync.RWMutex
	records map[string]HandleRecord
	alerts  map[PushAlert]struct{}
}

// NewMemoryStore creates an empty, concurrency-safe in-memory HandleStore.
func NewMemoryStore() *MemoryStore {
	return &MemoryStore{
		records: make(map[string]HandleRecord),
	}
}

// GetHandle returns the stored HandleRecord for handle, or ErrHandleNotFound.
func (s *MemoryStore) GetHandle(ctx context.Context, handle string) (HandleRecord, error) {
	if err := ctx.Err(); err != nil {
		return HandleRecord{}, err
	}
	s.mu.RLock()
	rec, ok := s.records[handle]
	s.mu.RUnlock()
	if !ok {
		return HandleRecord{}, ErrHandleNotFound
	}
	return rec, nil
}

// UpsertHandle atomically inserts a new handle or updates an existing handle
// owned by the same public key with a strictly increasing sequence number.
func (s *MemoryStore) UpsertHandle(ctx context.Context, record HandleRecord) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if record.Seq == 0 || record.Seq > math.MaxInt64 {
		return ErrInvalidSeq
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if existing, ok := s.records[record.Handle]; ok {
		if existing.PubkeyHex != record.PubkeyHex {
			return ErrHandleOwnerMismatch
		}
		if record.Seq <= existing.Seq {
			return ErrHandleReplay
		}
	}
	s.records[record.Handle] = record
	return nil
}

// PostgresStore persists HandleRecords in PostgreSQL using pgxpool.
type PostgresStore struct {
	pool *pgxpool.Pool
}

// NewPostgresStore creates a PostgreSQL-backed HandleStore.
func NewPostgresStore(pool *pgxpool.Pool) *PostgresStore {
	return &PostgresStore{pool: pool}
}

// GetHandle returns the stored HandleRecord for handle, or ErrHandleNotFound.
func (s *PostgresStore) GetHandle(ctx context.Context, handle string) (HandleRecord, error) {
	var rec HandleRecord
	var seq int64
	err := s.pool.QueryRow(ctx, `
		SELECT handle, payment_code, COALESCE(payment_address, ''), record_version, pubkey_hex, seq, timestamp, signature_hex
		FROM handles
		WHERE handle = $1`, handle).Scan(
		&rec.Handle, &rec.PaymentCode, &rec.PaymentAddress, &rec.Version, &rec.PubkeyHex, &seq, &rec.Timestamp, &rec.SignatureHex,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return HandleRecord{}, ErrHandleNotFound
	}
	if err != nil {
		return HandleRecord{}, err
	}
	if seq <= 0 {
		return HandleRecord{}, ErrInvalidSeq
	}
	rec.Seq = uint64(seq)
	return rec, nil
}

// UpsertHandle atomically inserts a new handle or updates an existing handle
// owned by the same public key with a strictly increasing sequence number.
func (s *PostgresStore) UpsertHandle(ctx context.Context, record HandleRecord) error {
	if record.Seq == 0 || record.Seq > math.MaxInt64 {
		return ErrInvalidSeq
	}
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		now := time.Now().UTC()
		var existingPubkey string
		var existingSeq int64
		err := tx.QueryRow(ctx, `
			SELECT pubkey_hex, seq
			FROM handles
			WHERE handle = $1
			FOR UPDATE`, record.Handle).Scan(&existingPubkey, &existingSeq)
		if errors.Is(err, pgx.ErrNoRows) {
			_, err = tx.Exec(ctx, `
				INSERT INTO handles (handle, payment_code, payment_address, record_version, pubkey_hex, seq, timestamp, signature_hex, created_at, updated_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)`,
				record.Handle, record.PaymentCode, record.PaymentAddress, record.Version, record.PubkeyHex, int64(record.Seq),
				record.Timestamp, record.SignatureHex, now)
			return err
		}
		if err != nil {
			return err
		}
		if existingPubkey != record.PubkeyHex {
			return ErrHandleOwnerMismatch
		}
		if int64(record.Seq) <= existingSeq {
			return ErrHandleReplay
		}
		_, err = tx.Exec(ctx, `
			UPDATE handles
			SET payment_code = $2, payment_address = $3, record_version = $4, seq = $5, timestamp = $6, signature_hex = $7, updated_at = $8
			WHERE handle = $1`,
			record.Handle, record.PaymentCode, record.PaymentAddress, record.Version, int64(record.Seq),
			record.Timestamp, record.SignatureHex, now)
		return err
	})
}
