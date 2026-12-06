package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func assertAuthorityProbeStatus(t *testing.T, pool *pgxpool.Pool, ready bool) {
	t.Helper()
	probes := []struct {
		path   string
		status int
		probe  http.HandlerFunc
	}{
		{"/readyz", http.StatusNoContent, readiness(pool, true)},
		{"/gateway-readyz", http.StatusOK, readinessWithStatus(pool, true, http.StatusOK)},
	}
	for _, probe := range probes {
		expected := probe.status
		if !ready {
			expected = http.StatusServiceUnavailable
		}
		reply := httptest.NewRecorder()
		probe.probe.ServeHTTP(reply, httptest.NewRequest(http.MethodGet, probe.path, nil))
		if reply.Code != expected {
			t.Errorf("%s after shared credential activation: got %d; want %d", probe.path, reply.Code, expected)
		}
	}
}

func requireActivatedAuthorityReadiness(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	assertAuthorityProbeStatus(t, pool, true)
}

// Only called by the passkey fixture, which requires a fresh disposable local
// Unix-socket database and has already enrolled a synthetic real passkey.
// Restore the ledger even if the assertion fails, leaving the fixture intact
// for the rest of the credential lifecycle tests.
func testActivatedAuthorityMigrationLedger(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	last := len(citizensMigrations)
	t.Run("unknown_extra_migration_not_ready", func(t *testing.T) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, err := pool.Exec(ctx, "INSERT INTO citizens.schema_migrations VALUES ($1)", last+1); err != nil {
			t.Fatal("add unknown migration fixture:", err)
		}
		defer func() {
			cleanup, stop := context.WithTimeout(context.Background(), 5*time.Second)
			defer stop()
			if _, err := pool.Exec(cleanup, "DELETE FROM citizens.schema_migrations WHERE version=$1", last+1); err != nil {
				t.Error("restore migration fixture:", err)
			}
		}()
		assertAuthorityProbeStatus(t, pool, false)
	})
	t.Run("same_count_gapped_migration_not_ready", func(t *testing.T) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, err := pool.Exec(ctx, "UPDATE citizens.schema_migrations SET version=$1 WHERE version=$2", last+1, last); err != nil {
			t.Fatal("introduce migration gap fixture:", err)
		}
		defer func() {
			cleanup, stop := context.WithTimeout(context.Background(), 5*time.Second)
			defer stop()
			if _, err := pool.Exec(cleanup, "UPDATE citizens.schema_migrations SET version=$1 WHERE version=$2", last, last+1); err != nil {
				t.Error("restore migration fixture:", err)
			}
		}()
		assertAuthorityProbeStatus(t, pool, false)
	})
	requireActivatedAuthorityReadiness(t, pool)
}
