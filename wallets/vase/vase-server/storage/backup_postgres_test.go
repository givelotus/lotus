package storage

import (
	"context"
	"errors"
	"reflect"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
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
		if _, err := pool.Exec(ctx, "TRUNCATE wallet_backups, wallet_backup_epochs, wallet_backup_rotations, wallet_backup_rotation_cancellations"); err != nil {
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
	deleted, err := fresh.DeleteBackup(ctx, scope, prior.Revision, prior.AuthEpoch)
	if err != nil || !deleted.Deleted {
		t.Fatalf("explicit corrupt delete: %v", err)
	}
	var isNull bool
	if err := pool.QueryRow(ctx, "SELECT envelope IS NULL FROM wallet_backups").Scan(&isNull); err != nil || !isNull {
		t.Fatalf("ciphertext persisted after deletion: %v", err)
	}
}

func TestBackupRuntimeRoleGrants(t *testing.T) {
	ctx := context.Background()
	pool := isolatedPostgres(t)
	if _, err := pool.Exec(ctx, "CREATE ROLE vase_backup_stage_api LOGIN; REVOKE CREATE ON SCHEMA public FROM PUBLIC"); err != nil {
		t.Fatal(err)
	}
	// Ensure explicit owner migration works with a production-style path where
	// pg_catalog is first; unqualified CREATE would target that schema.
	cfg := pool.Config()
	cfg.ConnConfig.RuntimeParams["search_path"] = "pg_catalog,public,pg_temp"
	migratePool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer migratePool.Close()
	if err = MigrateBackupStorageWithRuntimeRole(ctx, migratePool, "vase_backup_stage_api"); err != nil {
		t.Fatal(err)
	}
	if err = MigrateBackupStorageWithRuntimeRole(ctx, migratePool, "unapproved_role"); err == nil {
		t.Fatal("unexpected role accepted")
	}
	runtimeConfig := cfg.Copy()
	runtimeConfig.ConnConfig.User = "vase_backup_stage_api"
	runtime, err := pgxpool.NewWithConfig(ctx, runtimeConfig)
	if err != nil {
		t.Fatal(err)
	}
	defer runtime.Close()
	store := NewPostgresBackupStore(runtime)
	if err = store.Ready(ctx); err != nil {
		t.Fatalf("runtime ready: %v", err)
	}
	scope := backupScopeFixture()
	envelope := backupEnvelopeFixture(1)
	if _, err = store.CompareAndSwapBackup(ctx, scope, 0, 1, envelope); err != nil {
		t.Fatalf("runtime create: %v", err)
	}
	r := BackupRotation{AccountID: scope.AccountID, CredentialID: envelope.Wraps[0].CredentialID, KeyEpoch: 1, CurrentCredentialEpoch: 1}
	if ready, err := store.CheckRotation(ctx, r); err != nil || !ready {
		t.Fatalf("runtime fence: %t %v", ready, err)
	}
	if err = store.CancelRotation(ctx, r); err != nil {
		t.Fatalf("runtime cancel: %v", err)
	}
	// A new service instance must observe the terminal cancellation from PG.
	freshStore := NewPostgresBackupStore(runtime)
	if ready, err := freshStore.CheckRotation(ctx, r); err != nil || ready {
		t.Fatalf("terminal cancellation lost on store recreation: %t %v", ready, err)
	}
	if _, err = store.DeleteBackup(ctx, scope, 1, 1); err != nil {
		t.Fatalf("runtime logical deletion: %v", err)
	}
	for _, statement := range []string{"DELETE FROM wallet_backups", "TRUNCATE wallet_backup_epochs", "ALTER TABLE wallet_backups ADD COLUMN forbidden int", "CREATE TABLE forbidden (x int)"} {
		if _, err = runtime.Exec(ctx, statement); err == nil {
			t.Fatalf("runtime unexpectedly has DDL/raw delete permission")
		}
	}
}
