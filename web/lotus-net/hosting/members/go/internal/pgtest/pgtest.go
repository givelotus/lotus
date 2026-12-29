// Package pgtest gives storage tests their own PostgreSQL cluster.
package pgtest

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Isolated starts a throwaway PostgreSQL cluster for one test and returns a pool
// on it. Tests create their own cluster and never accept a database DSN.
// PostgreSQL binaries may be supplied via VASE_TEST_POSTGRES_BIN or PATH.
func Isolated(t *testing.T) *pgxpool.Pool {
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
