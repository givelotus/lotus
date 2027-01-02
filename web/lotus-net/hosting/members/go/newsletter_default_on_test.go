package main

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestNewsletterDefaultOnPostgreSQL(t *testing.T) {
	dsn := os.Getenv("LOTUS_CITIZENS_HOSTED_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("Set LOTUS_CITIZENS_HOSTED_TEST_DATABASE_URL to a disposable PostgreSQL database")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if err := migrateSignup(ctx, pool); err != nil {
		t.Fatal(err)
	}
	tx, err := pool.Begin(ctx) // rolled back: the switch touches every account
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := tx.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec("DROP TABLE IF EXISTS citizens.newsletter_default_on")
	exec("DELETE FROM citizens.accounts")
	add := func(domain string, verified bool) uuid.UUID {
		id := uuid.New()
		exec(`INSERT INTO citizens.accounts(id, email, name, password_hash, created_at, email_verified_at)
			VALUES ($1::uuid, $1::text || $2, 'Updates Person', 'x', now(), CASE WHEN $3 THEN now() END)`, id, domain, verified)
		return id
	}
	prefer := func(id uuid.UUID, subscribed bool) {
		exec(`INSERT INTO citizens.newsletter_preferences
			(account_id, consent_email, email_verified_at, subscribed, consent_version, changed_at, revision)
			SELECT id, email, email_verified_at, $2, 'lotus-updates/1', now(), 1 FROM citizens.accounts WHERE id = $1`, id, subscribed)
	}
	expect := func(name string, id uuid.UUID, want string) {
		t.Helper()
		var got string
		if err := tx.QueryRow(ctx, `SELECT COALESCE((SELECT subscribed || ' ' || consent_version || ' ' || revision
			FROM citizens.newsletter_preferences WHERE account_id = $1), 'none')`, id).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != want {
			t.Errorf("%s: %q, want %q", name, got, want)
		}
	}

	const mailbox = "@updates.example.test"
	never, off, on, moved, blocked := add(mailbox, true), add(mailbox, true), add(mailbox, true), add(mailbox, true), add(mailbox, true)
	unverified, vase := add(mailbox, false), add("@identity.lotus.invalid", true)
	prefer(off, false)
	prefer(on, true)
	prefer(moved, true)
	exec("UPDATE citizens.accounts SET email = 'moved-' || email WHERE id = $1", moved)
	prefer(blocked, false)
	exec(`UPDATE citizens.newsletter_projection SET blocked_reason = 'unsubscribed', blocked_at = now()
		WHERE email = (SELECT email FROM citizens.accounts WHERE id = $1)`, blocked)

	exec(newsletterDefaultOnMigration)
	expect("never chose", never, "true default-on/1 1")
	expect("was off", off, "true default-on/1 2")
	expect("already on", on, "true lotus-updates/1 1")
	expect("on for an earlier address", moved, "true default-on/1 2")
	expect("unsubscribed at the provider", blocked, "false lotus-updates/1 1")
	expect("unverified", unverified, "none")
	expect("no mailbox", vase, "none")
	var accounts int
	if err := tx.QueryRow(ctx, "SELECT accounts FROM citizens.newsletter_default_on").Scan(&accounts); err != nil || accounts != 3 {
		t.Errorf("recorded %d switched accounts, want 3 (%v)", accounts, err)
	}

	// The next deploy must respect what members have chosen since.
	exec("UPDATE citizens.newsletter_preferences SET subscribed = false, revision = revision + 1 WHERE account_id = $1", never)
	declined := add(mailbox, true)
	exec(newsletterDefaultOnMigration)
	expect("turned off since", never, "false default-on/1 2")
	expect("declined at sign-up", declined, "none")
}
