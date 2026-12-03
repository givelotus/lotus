package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func TestRecoveryPostgreSQL(t *testing.T) {
	dsn := os.Getenv("LOTUS_CITIZENS_RECOVERY_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("Set LOTUS_CITIZENS_RECOVERY_TEST_DATABASE_URL to a disposable PostgreSQL database")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	database, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	const (
		origin   = "http://127.0.0.1:8543"
		verified = "verified@example.test"
		pending  = "pending@example.test"
		other    = "other@example.test"
	)
	outbox := t.TempDir()
	if err := os.Chmod(outbox, 0o700); err != nil {
		t.Fatal(err)
	}
	service, err := openSignup(database, "127.0.0.1:8543", origin, outbox)
	if err != nil {
		t.Fatal(err)
	}
	defer service.outbox.Close()
	pool, err := pgxpool.NewWithConfig(ctx, database)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	service.pool = pool
	if _, err := pool.Exec(ctx, "CREATE SCHEMA citizens;"+signupMigration); err != nil {
		t.Fatal(err)
	}
	// Only session persistence is needed here. The session HTTP routes belong
	// to another slice and run together with recovery in the browser test.
	if _, err := pool.Exec(ctx, `
		CREATE TABLE IF NOT EXISTS citizens.sessions (
			token_digest bytea PRIMARY KEY,
			account_id uuid NOT NULL REFERENCES citizens.accounts(id) ON DELETE CASCADE,
			created_at timestamptz NOT NULL,
			expires_at timestamptz NOT NULL
		)
	`); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, recoveryMigration+recoveryCooldownMigration); err != nil {
		t.Fatal(err)
	}
	exec := func(stmt string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, stmt, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`
		INSERT INTO citizens.accounts (id, email, name, password_hash, created_at, email_verified_at)
		VALUES ('a0000000-0000-0000-0000-000000000001', $1, 'Verified', 'old hash', now(), now()),
		       ('a0000000-0000-0000-0000-000000000002', $2, 'Pending', 'old hash', now(), NULL),
		       ('a0000000-0000-0000-0000-000000000003', $3, 'Other', 'old hash', now(), now())
	`, verified, pending, other)
	exec(`
		INSERT INTO citizens.sessions (token_digest, account_id, created_at, expires_at)
		VALUES (decode(repeat('01', 32), 'hex'), 'a0000000-0000-0000-0000-000000000001', now(), now() + interval '1 hour'),
		       (decode(repeat('02', 32), 'hex'), 'a0000000-0000-0000-0000-000000000003', now(), now() + interval '1 hour')
	`)

	var mail []outboxEntry
	routes := http.NewServeMux()
	service.registerRecovery(routes, func(_ context.Context, message outboxEntry) error {
		mail = append(mail, message)
		return nil
	})
	postTo := func(mux *http.ServeMux, path, from string, values map[string]string) *httptest.ResponseRecorder {
		t.Helper()
		body, err := json.Marshal(values)
		if err != nil {
			t.Error(err)
			return nil
		}
		request := httptest.NewRequest(http.MethodPost, origin+path, bytes.NewReader(body))
		request.Header.Set("Origin", from)
		request.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, request)
		return response
	}
	post := func(path, from string, values map[string]string) *httptest.ResponseRecorder {
		return postTo(routes, path, from, values)
	}
	request := func(address string) *httptest.ResponseRecorder {
		return post(requestResetPath, origin, map[string]string{"email": address})
	}
	tokenFor := func(message outboxEntry) string {
		t.Helper()
		link, err := url.Parse(message.URL)
		if err != nil || link.Scheme+"://"+link.Host != origin || link.Path != resetPagePath || link.RawQuery != "" ||
			message.Kind != "password-reset" || message.To != verified {
			t.Fatal("Expected a scoped password reset email with a fragment link")
		}
		fragment, err := url.ParseQuery(link.Fragment)
		if err != nil || len(fragment) != 1 || fragment.Get("reset") == "" {
			t.Fatal("Expected a reset token in the fragment")
		}
		return fragment.Get("reset")
	}
	reset := func(token string) *httptest.ResponseRecorder {
		return post(resetPasswordPath, origin, map[string]string{"token": token, "newPassword": "correct replacement password"})
	}
	assertInvalid := func(response *httptest.ResponseRecorder) {
		t.Helper()
		if response.Code != 400 || !strings.Contains(response.Body.String(), "INVALID_TOKEN") {
			t.Fatalf("Expected INVALID_TOKEN, got HTTP %d %s", response.Code, response.Body.String())
		}
	}

	if response := post(requestResetPath, "http://localhost:7777", map[string]string{"email": verified}); response.Code != 403 {
		t.Fatalf("Cross-origin recovery returned HTTP %d", response.Code)
	}
	unknownResult, pendingResult, verifiedResult := request("absent@example.test"), request(pending), request(verified)
	if unknownResult.Code != 200 || unknownResult.Body.String() != pendingResult.Body.String() ||
		unknownResult.Body.String() != verifiedResult.Body.String() || len(mail) != 1 {
		t.Fatal("Recovery responses must match and mail may be queued only for the verified account")
	}
	if verifiedResult.Header().Get("Cache-Control") != "no-store" || verifiedResult.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Fatal("Recovery responses must prohibit caching and referrers")
	}
	first := tokenFor(mail[0])
	request(verified)
	newest := tokenFor(mail[1])
	assertInvalid(reset(first))

	exec("UPDATE citizens.password_resets SET expires_at = statement_timestamp() - interval '1 second'")
	assertInvalid(reset(newest))
	request(verified)
	token := tokenFor(mail[2])

	// Force the final session revocation write to fail. The credential update
	// and token consumption must roll back together.
	exec("ALTER TABLE citizens.sessions RENAME TO unavailable_sessions")
	if response := reset(token); response.Code != 503 {
		t.Fatalf("Expected the reset to fail closed, got HTTP %d", response.Code)
	}
	exec("ALTER TABLE citizens.unavailable_sessions RENAME TO sessions")
	var hash string
	if err := pool.QueryRow(ctx, "SELECT password_hash FROM citizens.accounts WHERE email = $1", verified).Scan(&hash); err != nil || hash != "old hash" {
		t.Fatal("Failed password reset changed the stored credential")
	}

	var firstResponse, secondResponse *httptest.ResponseRecorder
	var racers sync.WaitGroup
	racers.Go(func() { firstResponse = reset(token) })
	racers.Go(func() { secondResponse = reset(token) })
	racers.Wait()
	if firstResponse.Code != 200 {
		firstResponse, secondResponse = secondResponse, firstResponse
	}
	if firstResponse.Code != 200 {
		t.Fatal("Expected exactly one successful use")
	}
	assertInvalid(secondResponse)
	assertInvalid(reset(token))
	err = pool.QueryRow(ctx, "SELECT password_hash FROM citizens.accounts WHERE email = $1", verified).Scan(&hash)
	if err != nil || !strings.HasPrefix(hash, "$argon2id$") {
		t.Fatal("Expected a replacement Argon2id credential")
	}
	rows, err := pool.Query(ctx, "SELECT a.email FROM citizens.sessions s JOIN citizens.accounts a ON a.id = s.account_id")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	if !rows.Next() {
		t.Fatal("Reset erased unrelated sessions")
	}
	var survivor string
	if err := rows.Scan(&survivor); err != nil || survivor != other || rows.Next() || rows.Err() != nil {
		t.Fatal("Reset must revoke only the affected account's sessions")
	}

	t.Run("hosted requests share a durable cooldown", func(t *testing.T) {
		var deliveriesMu sync.Mutex
		deliver := func(_ context.Context, entry outboxEntry) error {
			deliveriesMu.Lock()
			defer deliveriesMu.Unlock()
			mail = append(mail, entry)
			return nil
		}
		mail = nil
		secondPool, err := pgxpool.NewWithConfig(ctx, database)
		if err != nil {
			t.Fatal(err)
		}
		defer secondPool.Close()
		secondService := &signup{pool: secondPool, origin: service.origin, listen: service.listen, hashes: make(chan struct{}, 2)}
		firstMux, secondMux := http.NewServeMux(), http.NewServeMux()
		service.registerRecoveryWithCooldown(firstMux, deliver, hostedResetCooldown)
		secondService.registerRecoveryWithCooldown(secondMux, deliver, hostedResetCooldown)
		hostedRequest := func(mux *http.ServeMux, email string) *httptest.ResponseRecorder {
			return postTo(mux, requestResetPath, origin, map[string]string{"email": email})
		}
		var responses [2]*httptest.ResponseRecorder
		var requests sync.WaitGroup
		requests.Go(func() { responses[0] = hostedRequest(firstMux, verified) })
		requests.Go(func() { responses[1] = hostedRequest(secondMux, verified) })
		requests.Wait()
		baseline := unknownResult.Body.String()
		for _, response := range responses {
			if response.Code != http.StatusOK || response.Body.String() != baseline {
				t.Fatal("Hosted issuance and suppression must look like a request for an unknown account")
			}
		}
		if len(mail) != 1 {
			t.Fatal("Exactly one of two concurrent hosted requests should send a link")
		}
		activeToken := tokenFor(mail[0])
		readClock := func() (time.Time, time.Time) {
			t.Helper()
			var issued, expires time.Time
			err := pool.QueryRow(ctx, `
				SELECT a.password_reset_issued_at, r.expires_at
				FROM citizens.accounts a JOIN citizens.password_resets r ON r.account_id = a.id
				WHERE a.email = $1
			`, verified).Scan(&issued, &expires)
			if err != nil {
				t.Fatal(err)
			}
			return issued, expires
		}
		issuedAt, expiresAt := readClock()
		response := hostedRequest(secondMux, verified)
		afterIssuedAt, afterExpiresAt := readClock()
		if len(mail) != 1 || response.Body.String() != baseline ||
			!afterIssuedAt.Equal(issuedAt) || !afterExpiresAt.Equal(expiresAt) {
			t.Fatal("Suppression must preserve both the existing issuance and link expiry")
		}
		routes = firstMux
		if response := reset(activeToken); response.Code != http.StatusOK {
			t.Fatalf("The existing link should remain usable, got HTTP %d", response.Code)
		}
		response = hostedRequest(secondMux, verified)
		if len(mail) != 1 || response.Body.String() != baseline {
			t.Fatal("Redeeming a link must not clear a still-active issuance cooldown")
		}
		response = hostedRequest(firstMux, other)
		if len(mail) != 2 || mail[1].To != other || response.Body.String() != baseline {
			t.Fatal("The cooldown must be scoped to the account")
		}
		exec("UPDATE citizens.accounts SET password_reset_issued_at = statement_timestamp() - interval '61 seconds' WHERE email = $1", verified)
		response = hostedRequest(secondMux, verified)
		if len(mail) != 3 || mail[2].To != verified || response.Body.String() != baseline {
			t.Fatal("An account must be allowed to receive a fresh link after the cooldown")
		}
	})
}
