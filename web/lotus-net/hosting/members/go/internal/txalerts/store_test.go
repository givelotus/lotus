package txalerts

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/pgtest"
)

func key(c string) string { return strings.Repeat(c, 64) }

func testStore(t *testing.T, store Store) {
	ctx := context.Background()
	now := time.Date(2026, 12, 21, 12, 0, 0, 0, time.UTC)
	a := Registration{Address: "addr-a", Pubkey: key("a")}
	b := Registration{Address: "addr-b", Pubkey: key("b")}
	for _, reg := range []Registration{a, b, a} { // registering twice is harmless
		if err := store.Register(ctx, reg); err != nil {
			t.Fatal(err)
		}
	}
	if regs, err := store.Registrations(ctx); err != nil || len(regs) != 2 {
		t.Fatalf("registrations = %v, %v", regs, err)
	}

	// One alert per wallet and transaction, however often it is reported.
	tx := key("1")
	for range 2 {
		if err := store.Enqueue(ctx, []string{a.Pubkey, b.Pubkey}, tx, now); err != nil {
			t.Fatal(err)
		}
	}
	first, err := store.Next(ctx, now)
	if err != nil || first == nil || first.TxID != tx || first.Attempts != 0 || first.Dropped || !first.CreatedAt.Equal(now) {
		t.Fatalf("first claim = %+v, %v", first, err)
	}
	second, err := store.Next(ctx, now)
	if err != nil || second == nil || second.Pubkey == first.Pubkey {
		t.Fatalf("second claim = %+v, %v", second, err)
	}
	if third, err := store.Next(ctx, now); err != nil || third != nil {
		t.Fatalf("claimed alerts were handed out again: %+v, %v", third, err)
	}

	// A failed attempt waits for its retry time and remembers its progress.
	retry := now.Add(8 * time.Second)
	if err := store.Settle(ctx, first.ID, true, false, retry); err != nil {
		t.Fatal(err)
	}
	if err := store.Settle(ctx, second.ID, true, true, retry); err != nil {
		t.Fatal(err)
	}
	if early, err := store.Next(ctx, retry.Add(-time.Second)); err != nil || early != nil {
		t.Fatalf("alert retried early: %+v, %v", early, err)
	}
	again, err := store.Next(ctx, retry)
	if err != nil || again == nil || again.ID != first.ID || again.Attempts != 1 || !again.Dropped {
		t.Fatalf("retry claim = %+v, %v", again, err)
	}
	// An abandoned claim comes back after its lease.
	if lost, err := store.Next(ctx, retry.Add(claimLease)); err != nil || lost == nil || lost.ID != first.ID {
		t.Fatalf("abandoned claim = %+v, %v", lost, err)
	}
	if err := store.Settle(ctx, first.ID, true, true, retry); err != nil {
		t.Fatal(err)
	}

	// A finished alert is remembered, so the same transaction does not alert
	// again; it is forgotten after the horizon.
	if err := store.Enqueue(ctx, []string{a.Pubkey}, tx, now.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if dup, err := store.Next(ctx, now.Add(2*time.Hour)); err != nil || dup != nil {
		t.Fatalf("finished alert was queued again: %+v, %v", dup, err)
	}
	if err := store.Prune(ctx, now.Add(Horizon+time.Minute)); err != nil {
		t.Fatal(err)
	}
	later := now.Add(Horizon + time.Hour)
	if err := store.Enqueue(ctx, []string{a.Pubkey}, tx, later); err != nil {
		t.Fatal(err)
	}
	// Turning alerts off stops queued ones from being sent.
	if err := store.Unregister(ctx, a); err != nil {
		t.Fatal(err)
	}
	if off, err := store.Next(ctx, later); err != nil || off != nil {
		t.Fatalf("alert sent after the wallet turned alerts off: %+v, %v", off, err)
	}
	if err := store.Register(ctx, a); err != nil {
		t.Fatal(err)
	}
	if on, err := store.Next(ctx, later); err != nil || on == nil || on.Pubkey != a.Pubkey {
		t.Fatalf("alert not sent after the wallet turned alerts back on: %+v, %v", on, err)
	}
}

func testStoreLimit(t *testing.T, store Store, fill func(n int)) {
	ctx := context.Background()
	held := Registration{Address: "held", Pubkey: key("a")}
	if err := store.Register(ctx, held); err != nil {
		t.Fatal(err)
	}
	fill(MaxRegistrations - 1)
	if err := store.Register(ctx, Registration{Address: "one-more", Pubkey: key("a")}); !errors.Is(err, ErrFull) {
		t.Fatalf("registration over the limit: %v", err)
	}
	if err := store.Register(ctx, held); err != nil {
		t.Fatalf("an existing registration must still be accepted when full: %v", err)
	}
}

func TestMemoryStore(t *testing.T) {
	testStore(t, NewMemoryStore())
	store := NewMemoryStore()
	testStoreLimit(t, store, func(n int) {
		for i := range n {
			store.regs[Registration{Address: fmt.Sprint(i), Pubkey: key("f")}] = struct{}{}
		}
	})
}

func TestPostgresStore(t *testing.T) {
	pool := pgtest.Isolated(t)
	ctx := context.Background()
	for range 2 { // the schema is repeatable
		if _, err := pool.Exec(ctx, SchemaSQL); err != nil {
			t.Fatal(err)
		}
	}
	testStore(t, NewPostgresStore(pool))
	if _, err := pool.Exec(ctx, `TRUNCATE tx_alert_addresses, tx_alert_outbox`); err != nil {
		t.Fatal(err)
	}
	testStoreLimit(t, NewPostgresStore(pool), func(n int) {
		if _, err := pool.Exec(ctx, `INSERT INTO tx_alert_addresses (address, pubkey_xonly) SELECT g::text, $1 FROM generate_series(1, $2) g`, key("f"), n); err != nil {
			t.Fatal(err)
		}
	})

	// No column can hold alert text.
	var textColumns int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM information_schema.columns WHERE table_name = 'tx_alert_outbox' AND column_name NOT IN ('id','pubkey_xonly','txid','attempts','dropped','next_attempt_at','created_at','completed_at')`).Scan(&textColumns); err != nil || textColumns != 0 {
		t.Fatalf("unexpected outbox columns: %d, %v", textColumns, err)
	}
}
