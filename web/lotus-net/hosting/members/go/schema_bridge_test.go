package main

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func TestSharedAuthoritySchemaBridge(t *testing.T) {
	dsn := os.Getenv("LOTUS_CITIZENS_BRIDGE_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("disposable Unix socket PostgreSQL database required")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	db, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal("invalid fixture DB")
	}
	if len(db.ConnConfig.Host) == 0 || db.ConnConfig.Host[0] != '/' {
		t.Fatal("fixture must use local Unix socket")
	}
	pool, err := pgxpool.NewWithConfig(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if err = migrateSignup(ctx, pool); err != nil {
		t.Fatal(err)
	}
	if err = preparedCitizensSchema(ctx, pool); err != nil {
		t.Fatal("legacy schema not ready", err)
	}
	if _, err = pool.Exec(ctx, `INSERT INTO citizens.schema_migrations values(13)`); err != nil {
		t.Fatal(err)
	}
	if err = preparedCitizensSchema(ctx, pool); err == nil {
		t.Fatal("incomplete suffix accepted")
	}
	// Synthetic migration shape fixture. The real authority migration and
	// deployment compatibility test are separately reviewed in that release.
	if _, err = pool.Exec(ctx, `
      ALTER TABLE citizens.accounts ADD COLUMN credential_epoch bigint NOT NULL DEFAULT 1;
      ALTER TABLE citizens.sessions ADD COLUMN auth_method text NOT NULL DEFAULT 'legacy';
      CREATE TABLE citizens.opaque_credentials(account_id uuid,credential_id uuid,record bytea);
      CREATE TABLE citizens.opaque_flows(account_id uuid,credential_id uuid,epoch bigint);
      CREATE TABLE citizens.authority_rate_limits(rate_key bytea,hits integer,expires_at timestamptz);
      CREATE TABLE citizens.vase_assertions(token_digest bytea,session_digest bytea,account_id uuid,credential_epoch bigint,scopes text[]);
      CREATE TABLE citizens.authority_setup(singleton boolean,fingerprint bytea);
      CREATE TABLE citizens.email_changes(account_id uuid,new_email text,credential_epoch bigint);
    `); err != nil {
		t.Fatal(err)
	}
	if err = preparedCitizensSchema(ctx, pool); err != nil {
		t.Fatal("prepared 013 suffix incompatible", err)
	}
	if err = migrateSignup(ctx, pool); err == nil {
		t.Fatal("old migration tool accepted future schema")
	}
	if _, err = pool.Exec(ctx, `INSERT INTO citizens.schema_migrations VALUES(15)`); err != nil {
		t.Fatal(err)
	}
	if err = preparedCitizensSchema(ctx, pool); err == nil {
		t.Fatal("gap in suffix accepted")
	}
	if _, err = pool.Exec(ctx, `DELETE FROM citizens.schema_migrations WHERE version=15; INSERT INTO citizens.schema_migrations VALUES(14)`); err != nil {
		t.Fatal(err)
	}
	if err = preparedCitizensSchema(ctx, pool); err == nil {
		t.Fatal("incomplete 014 accepted")
	}
	if _, err = pool.Exec(ctx, `CREATE TABLE citizens.passkeys(id uuid,account_id uuid,credential jsonb); CREATE TABLE citizens.passkey_ceremonies(account_id uuid)`); err != nil {
		t.Fatal(err)
	}
	if err = preparedCitizensSchema(ctx, pool); err != nil {
		t.Fatal("prepared 014 suffix incompatible", err)
	}
	if _, err = pool.Exec(ctx, `INSERT INTO citizens.schema_migrations VALUES(15)`); err != nil {
		t.Fatal(err)
	}
	if err = preparedCitizensSchema(ctx, pool); err == nil {
		t.Fatal("unknown suffix accepted")
	}
	if _, err = pool.Exec(ctx, `DELETE FROM citizens.schema_migrations WHERE version=15; INSERT INTO citizens.passkeys VALUES(gen_random_uuid(),gen_random_uuid(),'{}'::jsonb)`); err != nil {
		t.Fatal(err)
	}
	if err = preparedCitizensSchema(ctx, pool); err == nil {
		t.Fatal("legacy bridge served active passkeys")
	}
	if _, err = pool.Exec(ctx, `DELETE FROM citizens.passkeys; INSERT INTO citizens.accounts(id,email,name,password_hash,created_at,email_verified_at) VALUES(gen_random_uuid(),'bridge-only@example.test','Fixture','',clock_timestamp(),clock_timestamp())`); err != nil {
		t.Fatal(err)
	}
	if err = preparedCitizensSchema(ctx, pool); err == nil {
		t.Fatal("legacy bridge served OPAQUE-only account")
	}
}
