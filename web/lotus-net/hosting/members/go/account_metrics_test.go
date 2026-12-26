package main

import (
	"context"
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
		cardOrdersMigration, citizenProfileV2Migration, vaseAuthMigration, handleBindingMigration} {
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
	if _, err := tx.Exec(ctx, `INSERT INTO citizens.card_orders(account_id, tier_id, edition, pack_size, qr_url,
		recipient_name, address_line1, city_locality, postal_code, country, next_eligible_at)
		VALUES ($1, 'steward', 'steward', 50, 'https://lotus.net/', 'Card Person', '1 Test Street', 'Testville', '00000', 'US', now())`, id); err != nil {
		t.Errorf("card order: %v", err)
	}
}
