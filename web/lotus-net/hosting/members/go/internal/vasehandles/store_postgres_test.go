package vasehandles

import (
	"context"
	"errors"
	"testing"

	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/pgtest"
)

func TestPostgresHandleStore(t *testing.T) {
	pool := pgtest.Isolated(t)
	ctx := context.Background()

	// Migration must be idempotent.
	if _, err := pool.Exec(ctx, SchemaSQL); err != nil {
		t.Fatalf("first migrate failed: %v", err)
	}
	if _, err := pool.Exec(ctx, SchemaSQL); err != nil {
		t.Fatalf("second migrate failed: %v", err)
	}

	store := NewPostgresStore(pool)
	if _, err := store.GetHandle(ctx, "alice"); !errors.Is(err, ErrHandleNotFound) {
		t.Fatalf("expected ErrHandleNotFound, got %v", err)
	}

	rec1 := HandleRecord{
		Handle:       "alice",
		PaymentCode:  "PM8TJTLGkeys1",
		PubkeyHex:    "02" + "1111111111111111111111111111111111111111111111111111111111111111",
		Seq:          1,
		Timestamp:    1733300000,
		SignatureHex: "aa",
	}
	if err := store.UpsertHandle(ctx, rec1); err != nil {
		t.Fatalf("initial upsert failed: %v", err)
	}
	got, err := store.GetHandle(ctx, "alice")
	if err != nil {
		t.Fatalf("get failed: %v", err)
	}
	if got != rec1 {
		t.Fatalf("got %+v, want %+v", got, rec1)
	}

	// Hijack by different pubkey must fail.
	hijack := rec1
	hijack.PubkeyHex = "03" + "2222222222222222222222222222222222222222222222222222222222222222"
	hijack.Seq = 2
	if err := store.UpsertHandle(ctx, hijack); !errors.Is(err, ErrHandleOwnerMismatch) {
		t.Fatalf("expected ErrHandleOwnerMismatch, got %v", err)
	}

	// Replay must fail.
	if err := store.UpsertHandle(ctx, rec1); !errors.Is(err, ErrHandleReplay) {
		t.Fatalf("expected ErrHandleReplay, got %v", err)
	}

	// Valid owner update with strictly greater seq succeeds.
	rec2 := rec1
	rec2.PaymentCode = "PM8TJTLGkeys2"
	rec2.Seq = 2
	rec2.Timestamp = 1733300010
	rec2.SignatureHex = "bb"
	if err := store.UpsertHandle(ctx, rec2); err != nil {
		t.Fatalf("owner update failed: %v", err)
	}
	got, err = store.GetHandle(ctx, "alice")
	if err != nil {
		t.Fatalf("get after update failed: %v", err)
	}
	if got != rec2 {
		t.Fatalf("got %+v, want %+v", got, rec2)
	}

	// Cancelled context must fail.
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if err := store.UpsertHandle(cancelled, rec2); err == nil {
		t.Fatal("expected cancelled request to fail")
	}
}
