package storage

import (
	"context"
	"errors"
	"reflect"
	"testing"
)

func TestPostgresBackupStore(t *testing.T) {
	ctx := context.Background()
	pool := isolatedPostgres(t)
	if err := Migrate(ctx, pool); err != nil {
		t.Fatal(err)
	}
	var exists bool
	if err := pool.QueryRow(ctx, "SELECT to_regclass('wallet_backups') IS NOT NULL").Scan(&exists); err != nil || exists {
		t.Fatalf("ordinary handle migration must not enable backup schema: %v", err)
	}
	for i := 0; i < 2; i++ {
		if err := MigrateBackupStorage(ctx, pool); err != nil {
			t.Fatal(err)
		}
	}
	checkBackupStore(t, func() BackupStore {
		if _, err := pool.Exec(ctx, "TRUNCATE wallet_backups"); err != nil {
			t.Fatal(err)
		}
		return NewPostgresBackupStore(pool)
	})
	// A fresh store sees persistent state, and an unsupported representation
	// remains intact for explicit recovery rather than silently overwritten.
	scope := backupScopeFixture()
	first := NewPostgresBackupStore(pool)
	prior, err := first.GetBackup(ctx, scope)
	if err != nil {
		t.Fatal(err)
	}
	fresh := NewPostgresBackupStore(pool)
	got, err := fresh.GetBackup(ctx, scope)
	if err != nil || !reflect.DeepEqual(got, prior) {
		t.Fatalf("fresh store failed to read prior record: %v", err)
	}
	if _, err := pool.Exec(ctx, "UPDATE wallet_backups SET envelope = jsonb_set(envelope, '{Version}', '99')"); err != nil {
		t.Fatal(err)
	}
	if _, err := fresh.GetBackup(ctx, scope); !errors.Is(err, ErrInvalidBackup) {
		t.Fatalf("corrupt record read: %v", err)
	}
	if _, err := fresh.CompareAndSwapBackup(ctx, scope, prior.Revision, prior.AuthEpoch, backupEnvelopeFixture(9)); !errors.Is(err, ErrInvalidBackup) {
		t.Fatalf("corrupt record overwrite: %v", err)
	}
	var version int
	if err := pool.QueryRow(ctx, "SELECT (envelope->>'Version')::int FROM wallet_backups").Scan(&version); err != nil || version != 99 {
		t.Fatalf("corrupt record should remain: %d, %v", version, err)
	}
}
