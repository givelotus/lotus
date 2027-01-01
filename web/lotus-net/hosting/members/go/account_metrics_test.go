package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestAccountMetricsPostgreSQL(t *testing.T) {
	dsn := os.Getenv("LOTUS_CITIZENS_HOSTED_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("Set LOTUS_CITIZENS_HOSTED_TEST_DATABASE_URL to a disposable PostgreSQL database")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if err := migrateSignup(ctx, pool); err != nil {
		t.Fatal(err)
	}
	for _, migration := range []string{walletLinkNetworksMigration, patreonLinkMigration, citizenProfileMigration,
		cardOrdersMigration, citizenProfileV2Migration, vaseAuthMigration, handleBindingMigration, loginDaysMigration} {
		if _, err := pool.Exec(ctx, migration); err != nil {
			t.Fatal(err)
		}
	}
	// Other tests share this database: compare totals before and after.
	if _, err := pool.Exec(ctx, "DELETE FROM citizens.accounts WHERE email LIKE '%@metrics.example.test'"); err != nil {
		t.Fatal(err)
	}
	read := func() string {
		reply := httptest.NewRecorder()
		(&accountMetricsHandler{pool: pool}).ServeHTTP(reply, httptest.NewRequest(http.MethodGet, "/metrics", nil))
		return reply.Body.String()
	}
	value := func(text, series string) int64 {
		t.Helper()
		for line := range strings.Lines(text) {
			if count, ok := strings.CutPrefix(strings.TrimSpace(line), series+" "); ok {
				var n int64
				for _, c := range count {
					n = n*10 + int64(c-'0')
				}
				return n
			}
		}
		return 0
	}
	for _, metric := range accountMetrics {
		if _, err := metric.read(ctx, pool); err != nil {
			t.Errorf("%s: %v", metric.name, err)
		}
	}

	before := read()
	add := func(name string, age time.Duration, verified bool) uuid.UUID {
		id := uuid.New()
		created := time.Now().Add(-age)
		var at *time.Time
		if verified {
			at = &created
		}
		if _, err := pool.Exec(ctx, `INSERT INTO citizens.accounts(id, email, name, password_hash, created_at, email_verified_at)
			VALUES ($1, $2, 'Metrics Person', 'x', $3, $4)`, id, name+"@metrics.example.test", created, at); err != nil {
			t.Fatal(err)
		}
		return id
	}
	signedIn := add("today", time.Minute, true)
	add("week", 3*24*time.Hour, false)
	add("old", 90*24*time.Hour, true)
	defer pool.Exec(context.Background(), "DELETE FROM citizens.accounts WHERE email LIKE '%@metrics.example.test'")
	for i, expires := range []time.Duration{time.Hour, 2 * time.Hour, -time.Minute} {
		digest := make([]byte, 32)
		copy(digest, "metrics")
		digest[31] = byte(i)
		if _, err := pool.Exec(ctx, `INSERT INTO citizens.sessions(token_digest, account_id, created_at, expires_at)
			VALUES ($1, $2, now() - interval '2 minutes', now() + $3::interval)`, digest, signedIn, expires); err != nil {
			t.Fatal(err)
		}
	}
	// One linked address and one the person removed, which keeps its row.
	for i, address := range []any{"txpi1p" + strings.Repeat("q", 60), nil} {
		if _, err := pool.Exec(ctx, `INSERT INTO citizens.wallet_links(account_id, profile_id, checkpoint, address, revision)
			VALUES ($1, $2, repeat('a', 64), $3, 1)`, signedIn, []string{"linked", "removed"}[i], address); err != nil {
			t.Fatal(err)
		}
	}
	after := read()
	for series, want := range map[string]int64{
		`citizens_accounts{email="verified"}`:   2,
		`citizens_accounts{email="unverified"}`: 1,
		`citizens_signups{window="1d"}`:         1,
		`citizens_signups{window="7d"}`:         2,
		`citizens_signups{window="30d"}`:        2,
		`citizens_signups_on_day{day="` + time.Now().Add(-3*24*time.Hour).UTC().Format(time.DateOnly) + `"}`: 1,
		`citizens_signed_in_accounts`:                      1,
		`citizens_sign_ins_last_day`:                       1,
		`citizens_wallet_link_accounts{network="testnet"}`: 1,
		`citizens_wallet_link_accounts{network="mainnet"}`: 0,
	} {
		if got := value(after, series) - value(before, series); got != want {
			t.Errorf("%s grew by %d, want %d", series, got, want)
		}
	}
	if days := strings.Count(after, "citizens_signups_on_day{"); days != 30 {
		t.Errorf("%d days of signups, want 30", days)
	}
	if strings.Contains(after, "metrics.example.test") || strings.Contains(after, signedIn.String()) {
		t.Error("the totals name an account")
	}
}

func TestLoginDaysAndRetentionPostgreSQL(t *testing.T) {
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
	if _, err := pool.Exec(ctx, vaseAuthMigration+loginDaysMigration+loginDaysTriggerMigration); err != nil {
		t.Fatal(err)
	}
	tx, err := pool.Begin(ctx) // rolled back: retention reads every account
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
	exec("DELETE FROM citizens.accounts")
	add := func(joined int, verified bool) uuid.UUID {
		id := uuid.New()
		exec(`INSERT INTO citizens.accounts(id, email, name, password_hash, created_at, email_verified_at)
			VALUES ($1::uuid, $1::text || '@metrics.example.test', 'Metrics Person', 'x', now() - $2 * interval '1 day', CASE WHEN $3 THEN now() END)`, id, joined, verified)
		return id
	}
	signIn := func(id uuid.UUID, ago int) {
		digest := uuid.New()
		exec(`INSERT INTO citizens.sessions(token_digest, account_id, created_at, expires_at)
			VALUES ($1, $2, now() - $3 * interval '1 day', now() - $3 * interval '1 day' + interval '7 days')`, append(digest[:], digest[:]...), id, ago)
	}
	days := func(id uuid.UUID) (total, backfilled int) {
		t.Helper()
		if err := tx.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE backfilled) FROM citizens.login_days WHERE account_id = $1`, id).Scan(&total, &backfilled); err != nil {
			t.Fatal(err)
		}
		return
	}
	retention := func() string {
		t.Helper()
		var out strings.Builder
		for _, metric := range accountMetrics {
			if !strings.HasPrefix(metric.name, "retention_") {
				continue
			}
			rows, err := tx.Query(ctx, metric.query+" ORDER BY 1")
			if err != nil {
				t.Fatal(err)
			}
			for rows.Next() {
				var week string
				var count int
				if err := rows.Scan(&week, &count); err != nil {
					t.Fatal(err)
				}
				fmt.Fprintf(&out, "%s %s=%d;", strings.TrimPrefix(metric.name, "retention_"), week, count)
			}
			if err := rows.Err(); err != nil {
				t.Fatal(err)
			}
		}
		return out.String()
	}

	// Sessions from before recording began give backfilled days, which do not
	// make their weeks countable.
	older := add(42, true)
	exec("ALTER TABLE citizens.sessions DISABLE TRIGGER sessions_record_login_day")
	signIn(older, 30)
	exec("ALTER TABLE citizens.sessions ENABLE TRIGGER sessions_record_login_day")
	exec(loginDaysMigration + loginDaysTriggerMigration + loginDaysBackfillMigration)
	exec(loginDaysMigration + loginDaysTriggerMigration + loginDaysBackfillMigration)
	if total, backfilled := days(older); total != 1 || backfilled != 1 {
		t.Errorf("backfill left %d days, %d marked", total, backfilled)
	}
	if got := retention(); got != "" {
		t.Errorf("retention before recording began: %s", got)
	}

	// Recording begins 21 days ago. The day is kept once, and outlives the session.
	stayed := add(21, true)
	signIn(stayed, 21)
	signIn(stayed, 21)
	signIn(stayed, 14) // the first day of week 1
	signIn(stayed, 1)  // the last whole day of week 2
	exec("DELETE FROM citizens.sessions")
	if total, backfilled := days(stayed); total != 3 || backfilled != 0 {
		t.Errorf("%d days, %d marked, want 3 and 0", total, backfilled)
	}
	left := add(21, true)
	signIn(left, 15) // the last day of week 0: not a return
	add(21, false)   // never verified
	add(13, true)    // week 1 is not over
	team := add(21, true)
	signIn(team, 14)
	exec("INSERT INTO citizens.team_accounts VALUES ($1)", team)
	// The account of 42 days ago counts from week 3, which starts on the day
	// recording did. It came back on the first day of week 4, not in week 3.
	signIn(older, 14)
	if got, want := retention(), "accounts 01=2;accounts 02=2;accounts 03=1;accounts 04=1;accounts 05=1;"+
		"returned 01=1;returned 02=1;returned 03=0;returned 04=1;returned 05=0;"; got != want {
		t.Errorf("retention\n got %s\nwant %s", got, want)
	}
	exec("DELETE FROM citizens.accounts WHERE id = $1", stayed)
	if total, _ := days(stayed); total != 0 {
		t.Error("deleting an account keeps its sign-in days")
	}
}

// A sign-in locks the account, then writes its session. One that is under way
// while a deploy migrates must go through, and so must the migration.
func TestSignInDuringLoginDaysMigrationPostgreSQL(t *testing.T) {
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
	t.Setenv("DATABASE_URL", dsn)
	t.Setenv("LOTUS_CITIZENS_AUTH_RUNTIME_ROLE", "")
	if err := runMigrations(ctx); err != nil {
		t.Fatal(err)
	}
	id := uuid.New()
	const session = `INSERT INTO citizens.sessions(token_digest, account_id, created_at, expires_at)
		VALUES (decode(repeat($2, 32), 'hex'), $1, now(), now() + interval '1 day')`
	if _, err := pool.Exec(ctx, `INSERT INTO citizens.accounts(id, email, name, password_hash, created_at)
		VALUES ($1::uuid, $1::text || '@metrics.example.test', 'Metrics Person', 'x', now())`, id); err != nil {
		t.Fatal(err)
	}
	defer pool.Exec(context.Background(), "DELETE FROM citizens.accounts WHERE id = $1", id)
	if _, err := pool.Exec(ctx, session, id, "c1"); err != nil {
		t.Fatal(err)
	}
	// As before the first deploy: a session whose day is still to be recovered.
	if _, err := pool.Exec(ctx, "DELETE FROM citizens.login_days WHERE account_id = $1", id); err != nil {
		t.Fatal(err)
	}
	signIn, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = signIn.Rollback(context.Background()) }()
	if _, err := signIn.Exec(ctx, "SELECT FROM citizens.accounts WHERE id = $1 FOR UPDATE", id); err != nil {
		t.Fatal(err)
	}
	migrated := make(chan error, 1)
	go func() { migrated <- runMigrations(ctx) }()
	for waiting := false; !waiting; time.Sleep(10 * time.Millisecond) {
		if err := pool.QueryRow(ctx, `SELECT EXISTS (SELECT FROM pg_stat_activity
			WHERE datname = current_database() AND wait_event_type = 'Lock')`).Scan(&waiting); err != nil {
			t.Fatalf("the migration never met the sign-in: %v", err)
		}
	}
	if _, err := signIn.Exec(ctx, session, id, "c2"); err != nil {
		t.Errorf("sign-in during the migration: %v", err)
	}
	if err := signIn.Commit(ctx); err != nil {
		t.Errorf("sign-in during the migration: %v", err)
	}
	if err := <-migrated; err != nil {
		t.Errorf("migration during a sign-in: %v", err)
	}
}

// The server runs as a role that owns no tables. After the real migration it
// must be able to read every count, link Patreon and take a card order.
func TestRuntimeRoleAfterMigrationPostgreSQL(t *testing.T) {
	dsn := os.Getenv("LOTUS_CITIZENS_HOSTED_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("Set LOTUS_CITIZENS_HOSTED_TEST_DATABASE_URL to a disposable PostgreSQL database")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	owner, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer owner.Close()
	const role = "citizens_stage_api" // the migration accepts only the deployed role names
	identifier := pgx.Identifier{role}.Sanitize()
	if _, err := owner.Exec(ctx, "CREATE ROLE "+identifier+" NOLOGIN"); err != nil {
		t.Fatal(err)
	}
	defer func() {
		_, _ = owner.Exec(context.Background(), "DROP OWNED BY "+identifier)
		_, _ = owner.Exec(context.Background(), "DROP ROLE "+identifier)
	}()
	t.Setenv("DATABASE_URL", dsn)
	t.Setenv("LOTUS_CITIZENS_AUTH_RUNTIME_ROLE", role)
	if err := runMigrations(ctx); err != nil {
		t.Fatal(err)
	}
	// Access that production set up before the migration managed grants.
	if _, err := owner.Exec(ctx, "GRANT USAGE ON SCHEMA citizens TO "+identifier); err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"accounts", "sessions", "wallet_links", "newsletter_preferences", "account_mail_queue"} {
		if _, err := owner.Exec(ctx, "GRANT SELECT, INSERT, UPDATE, DELETE ON "+pgx.Identifier{"citizens", table}.Sanitize()+" TO "+identifier); err != nil {
			t.Fatal(err)
		}
	}
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	config.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error {
		_, err := conn.Exec(ctx, "SET ROLE "+identifier)
		return err
	}
	runtime, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	defer runtime.Close()

	for _, metric := range accountMetrics {
		if _, err := metric.read(ctx, runtime); err != nil {
			t.Errorf("%s: %v", metric.name, err)
		}
	}
	if !(&signup{pool: runtime}).patreonSchemaReady(ctx) {
		t.Error("Patreon tables are not readable")
	}
	for _, table := range []string{"card_orders", "patreon_links", "patreon_oauth_states"} {
		var allowed bool
		if err := owner.QueryRow(ctx, `SELECT bool_and(has_table_privilege($1, $2, p))
			FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p`, role, "citizens."+table).Scan(&allowed); err != nil || !allowed {
			t.Errorf("%s: runtime access %v, %v", table, allowed, err)
		}
	}
	tx, err := runtime.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	id := uuid.New()
	if _, err := tx.Exec(ctx, `INSERT INTO citizens.accounts(id, email, name, password_hash, created_at)
		VALUES ($1, $2, 'Card Person', 'x', now())`, id, id.String()+"@metrics.example.test"); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.Exec(ctx, "REVOKE ALL ON citizens.login_days FROM "+identifier); err != nil {
		t.Fatal(err)
	}
	// A type of the caller's own must not reach the function that records the day.
	if _, err := tx.Exec(ctx, "CREATE DOMAIN pg_temp.date AS pg_catalog.date CHECK (false)"); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO citizens.sessions(token_digest, account_id, created_at, expires_at)
		VALUES (decode(repeat('ab', 32), 'hex'), $1, now(), now() + interval '1 day')`, id); err != nil {
		t.Fatalf("signing in must not need access to the sign-in days: %v", err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO citizens.card_orders(account_id, tier_id, edition, pack_size, qr_url,
		recipient_name, address_line1, city_locality, postal_code, country, next_eligible_at)
		VALUES ($1, 'steward', 'steward', 50, 'https://lotus.net/', 'Card Person', '1 Test Street', 'Testville', '00000', 'US', now())`, id); err != nil {
		t.Errorf("card order: %v", err)
	}
}
