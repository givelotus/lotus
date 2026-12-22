package storage

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Integration tests create their own cluster and never accept a database DSN.
// PostgreSQL binaries may be supplied via VASE_TEST_POSTGRES_BIN or PATH.
func isolatedPostgres(t *testing.T) *pgxpool.Pool {
	t.Helper()
	bin := os.Getenv("VASE_TEST_POSTGRES_BIN")
	if bin == "" {
		path, err := exec.LookPath("initdb")
		if err != nil {
			t.Skip("PostgreSQL initdb/pg_ctl are required for isolated integration tests")
		}
		bin = filepath.Dir(path)
	}
	if os.Geteuid() == 0 {
		t.Skip("initdb cannot run as root")
	}
	dir, err := os.MkdirTemp("", "vase-pg-")
	if err != nil {
		t.Fatal(err)
	}
	// macOS's default temporary paths can exceed Unix socket path limits.
	socket, err := os.MkdirTemp("/tmp", "vase-pg-socket-")
	if err != nil {
		_ = os.RemoveAll(dir)
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir); _ = os.RemoveAll(socket) })
	run := func(name string, args ...string) {
		t.Helper()
		if out, err := exec.Command(filepath.Join(bin, name), args...).CombinedOutput(); err != nil {
			t.Fatalf("isolated PostgreSQL %s failed: %v\n%s", name, err, out)
		}
	}
	data := filepath.Join(dir, "data")
	run("initdb", "-D", data, "-U", "vase_test", "--auth=trust", "--encoding=UTF8", "--no-locale")
	// The cluster listens only on its own Unix socket, with no TCP port exposed.
	run("pg_ctl", "-D", data, "-l", filepath.Join(dir, "postgres.log"), "-o", "-h '' -k "+socket, "-w", "start")
	t.Cleanup(func() {
		if out, err := exec.Command(filepath.Join(bin, "pg_ctl"), "-D", data, "-m", "fast", "-w", "stop").CombinedOutput(); err != nil {
			t.Errorf("isolated PostgreSQL shutdown failed: %v\n%s", err, out)
		}
	})
	pool, err := pgxpool.New(context.Background(), "host="+socket+" user=vase_test dbname=postgres sslmode=disable")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := pool.Ping(context.Background()); err != nil {
		t.Fatal(err)
	}
	return pool
}

func TestPostgresHandleStore(t *testing.T) {
	pool := isolatedPostgres(t)
	ctx := context.Background()

	// Migration must be idempotent.
	if err := Migrate(ctx, pool); err != nil {
		t.Fatalf("first migrate failed: %v", err)
	}
	if err := Migrate(ctx, pool); err != nil {
		t.Fatalf("second migrate failed: %v", err)
	}

	// Verify no legacy locations table is created.
	var hasLocations bool
	if err := pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='locations')`).Scan(&hasLocations); err != nil {
		t.Fatal(err)
	}
	if hasLocations {
		t.Fatal("legacy locations table must not be created")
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

func TestPostgresPushAlerts(t *testing.T) {
	pool := isolatedPostgres(t)
	ctx := context.Background()
	if err := Migrate(ctx, pool); err != nil {
		t.Fatal(err)
	}
	store := NewPostgresStore(pool)
	exercisePushAlerts(t, store)

	// Fill to the limit: one registration is left from the exercise above.
	if _, err := pool.Exec(ctx, `INSERT INTO push_alerts (address, topic_hash) SELECT 'xpi1fill' || n, 'c' FROM generate_series(2, $1::int) n`, MaxPushAlerts); err != nil {
		t.Fatal(err)
	}
	existing := PushAlert{Address: "xpi1first", Topic: strings.Repeat("b", 64)}
	if err := store.AddPushAlert(ctx, existing); err != nil {
		t.Fatalf("re-registering at the limit: %v", err)
	}
	if err := store.AddPushAlert(ctx, PushAlert{Address: "xpi1extra", Topic: "c"}); !errors.Is(err, ErrPushAlertsFull) {
		t.Fatalf("expected ErrPushAlertsFull, got %v", err)
	}
	var count int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM push_alerts`).Scan(&count); err != nil || count != MaxPushAlerts {
		t.Fatalf("stored registrations = %d (%v), want %d", count, err, MaxPushAlerts)
	}
}
