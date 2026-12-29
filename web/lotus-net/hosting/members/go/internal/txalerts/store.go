// Package txalerts tells a wallet about transactions on its addresses while the
// app is closed.
//
// A wallet registers its addresses with the public key of its encrypted inbox
// (internal/payreq). The watcher follows those addresses on Chronik. For each
// transaction it queues one alert per wallet; delivery encrypts the alert text
// to the wallet's inbox key, puts the ciphertext in the inbox and sends the
// inbox's usual blind wake-up through internal/push. The wallet wakes, pulls
// its inbox, decrypts and shows the text. Nothing readable is stored here or
// passes through a push provider.
package txalerts

import (
	"context"
	_ "embed"
	"errors"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// SchemaSQL creates the tables; it is additive and repeatable.
//
//go:embed schema.sql
var SchemaSQL string

const (
	// MaxRegistrations bounds how many address registrations are kept.
	MaxRegistrations = 10000
	// Horizon is how long an alert is retried and remembered.
	Horizon = 7 * 24 * time.Hour
	// claimLease keeps a claimed alert away from other workers while it is sent.
	claimLease = 2 * time.Minute
)

// ErrFull indicates the registration limit has been reached.
var ErrFull = errors.New("transaction alert registrations are full")

// Registration asks for alerts on Address, delivered to the inbox of Pubkey
// (lowercase hex x-only key).
type Registration struct {
	Address string
	Pubkey  string
}

// Delivery is one queued alert claimed for an attempt.
type Delivery struct {
	ID        int64
	Pubkey    string
	TxID      string
	Attempts  int
	Dropped   bool // the ciphertext is already in the inbox
	CreatedAt time.Time
}

// Store persists registrations and the alert queue.
type Store interface {
	Register(ctx context.Context, reg Registration) error
	Unregister(ctx context.Context, reg Registration) error
	Registrations(ctx context.Context) ([]Registration, error)
	// Enqueue queues one alert per wallet for txid; a wallet already queued or
	// alerted for txid within Horizon is left alone.
	Enqueue(ctx context.Context, pubkeys []string, txid string, now time.Time) error
	// Next claims the alert that has been due longest, or returns nil. Alerts of
	// wallets that have since removed every address are not claimed.
	Next(ctx context.Context, now time.Time) (*Delivery, error)
	// Settle records an attempt: whether the ciphertext is now in the inbox,
	// whether the alert is finished, and otherwise when to try again.
	Settle(ctx context.Context, id int64, dropped, done bool, next time.Time) error
	// Prune forgets alerts older than Horizon.
	Prune(ctx context.Context, now time.Time) error
}

type memAlert struct {
	Delivery
	next time.Time
	done bool
}

// MemoryStore is a Store for tests and for running without a database.
type MemoryStore struct {
	mu     sync.Mutex
	regs   map[Registration]struct{}
	alerts []*memAlert
	nextID int64
}

// NewMemoryStore returns an empty MemoryStore.
func NewMemoryStore() *MemoryStore {
	return &MemoryStore{regs: make(map[Registration]struct{})}
}

func (m *MemoryStore) Register(_ context.Context, reg Registration) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.regs[reg]; !ok && len(m.regs) >= MaxRegistrations {
		return ErrFull
	}
	m.regs[reg] = struct{}{}
	return nil
}

func (m *MemoryStore) Unregister(_ context.Context, reg Registration) error {
	m.mu.Lock()
	delete(m.regs, reg)
	m.mu.Unlock()
	return nil
}

func (m *MemoryStore) Registrations(_ context.Context) ([]Registration, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]Registration, 0, len(m.regs))
	for reg := range m.regs {
		out = append(out, reg)
	}
	return out, nil
}

func (m *MemoryStore) Enqueue(_ context.Context, pubkeys []string, txid string, now time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
next:
	for _, pubkey := range pubkeys {
		for _, a := range m.alerts {
			if a.Pubkey == pubkey && a.TxID == txid {
				continue next
			}
		}
		m.nextID++
		m.alerts = append(m.alerts, &memAlert{Delivery: Delivery{ID: m.nextID, Pubkey: pubkey, TxID: txid, CreatedAt: now}, next: now})
	}
	return nil
}

func (m *MemoryStore) Next(_ context.Context, now time.Time) (*Delivery, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var due *memAlert
	for _, a := range m.alerts {
		if a.done || a.next.After(now) || (due != nil && !a.next.Before(due.next)) {
			continue
		}
		for reg := range m.regs {
			if reg.Pubkey == a.Pubkey {
				due = a
				break
			}
		}
	}
	if due == nil {
		return nil, nil
	}
	due.next = now.Add(claimLease)
	claimed := due.Delivery
	return &claimed, nil
}

func (m *MemoryStore) Settle(_ context.Context, id int64, dropped, done bool, next time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, a := range m.alerts {
		if a.ID == id {
			a.Attempts++
			a.Dropped, a.done, a.next = dropped, done, next
		}
	}
	return nil
}

func (m *MemoryStore) Prune(_ context.Context, now time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	kept := m.alerts[:0]
	for _, a := range m.alerts {
		if now.Sub(a.CreatedAt) < Horizon {
			kept = append(kept, a)
		}
	}
	m.alerts = kept
	return nil
}

// PostgresStore is the Store on the backend's database.
type PostgresStore struct{ pool *pgxpool.Pool }

// NewPostgresStore returns a Store on pool.
func NewPostgresStore(pool *pgxpool.Pool) *PostgresStore { return &PostgresStore{pool: pool} }

func (p *PostgresStore) Register(ctx context.Context, reg Registration) error {
	// An existing row always matches, so only a new row can hit the limit.
	tag, err := p.pool.Exec(ctx, `
		INSERT INTO tx_alert_addresses (address, pubkey_xonly)
		SELECT $1, $2
		WHERE EXISTS (SELECT 1 FROM tx_alert_addresses WHERE address = $1 AND pubkey_xonly = $2)
		   OR (SELECT count(*) FROM tx_alert_addresses) < $3
		ON CONFLICT (address, pubkey_xonly) DO UPDATE SET pubkey_xonly = EXCLUDED.pubkey_xonly`,
		reg.Address, reg.Pubkey, MaxRegistrations)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrFull
	}
	return nil
}

func (p *PostgresStore) Unregister(ctx context.Context, reg Registration) error {
	_, err := p.pool.Exec(ctx, `DELETE FROM tx_alert_addresses WHERE address = $1 AND pubkey_xonly = $2`, reg.Address, reg.Pubkey)
	return err
}

func (p *PostgresStore) Registrations(ctx context.Context) ([]Registration, error) {
	rows, err := p.pool.Query(ctx, `SELECT address, pubkey_xonly FROM tx_alert_addresses`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Registration, error) {
		var reg Registration
		return reg, row.Scan(&reg.Address, &reg.Pubkey)
	})
}

func (p *PostgresStore) Enqueue(ctx context.Context, pubkeys []string, txid string, now time.Time) error {
	if len(pubkeys) == 0 {
		return nil
	}
	_, err := p.pool.Exec(ctx, `
		INSERT INTO tx_alert_outbox (pubkey_xonly, txid, next_attempt_at, created_at)
		SELECT pubkey, $2, $3, $3 FROM unnest($1::text[]) AS pubkey
		ON CONFLICT (pubkey_xonly, txid) DO NOTHING`, pubkeys, txid, now)
	return err
}

func (p *PostgresStore) Next(ctx context.Context, now time.Time) (*Delivery, error) {
	var d Delivery
	err := p.pool.QueryRow(ctx, `
		UPDATE tx_alert_outbox SET next_attempt_at = $2
		WHERE id = (
			SELECT o.id FROM tx_alert_outbox o
			WHERE o.completed_at IS NULL AND o.next_attempt_at <= $1
			  AND EXISTS (SELECT 1 FROM tx_alert_addresses a WHERE a.pubkey_xonly = o.pubkey_xonly)
			ORDER BY o.next_attempt_at, o.id
			LIMIT 1
			FOR UPDATE SKIP LOCKED)
		RETURNING id, pubkey_xonly, txid, attempts, dropped, created_at`,
		now, now.Add(claimLease)).Scan(&d.ID, &d.Pubkey, &d.TxID, &d.Attempts, &d.Dropped, &d.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &d, nil
}

func (p *PostgresStore) Settle(ctx context.Context, id int64, dropped, done bool, next time.Time) error {
	_, err := p.pool.Exec(ctx, `
		UPDATE tx_alert_outbox
		SET attempts = attempts + 1, dropped = $2, next_attempt_at = $4,
		    completed_at = CASE WHEN $3 THEN now() END
		WHERE id = $1`, id, dropped, done, next)
	return err
}

func (p *PostgresStore) Prune(ctx context.Context, now time.Time) error {
	_, err := p.pool.Exec(ctx, `DELETE FROM tx_alert_outbox WHERE created_at < $1`, now.Add(-Horizon))
	return err
}
