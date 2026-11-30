package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/argon2"
)

func TestSignupPostgreSQL(t *testing.T) {
	dsn := os.Getenv("LOTUS_CITIZENS_SIGNUP_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("Set LOTUS_CITIZENS_SIGNUP_TEST_DATABASE_URL to a disposable Unix socket PostgreSQL database")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	database, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal("could not configure PostgreSQL test database")
	}

	const origin = "http://127.0.0.1:8541"
	const signupPath = "/api/auth/sign-up/email"
	const resendPath = "/api/auth/send-verification-email"
	const callback = accountCallback + "#newsletter-heading"
	outbox := t.TempDir()
	if err := os.Chmod(outbox, 0o700); err != nil {
		t.Fatal(err)
	}
	service, err := openSignup(database, "127.0.0.1:8541", origin, outbox)
	if err != nil {
		t.Fatal(err)
	}
	defer service.outbox.Close()
	pool, err := pgxpool.NewWithConfig(ctx, database)
	if err != nil {
		t.Fatal("could not initialize PostgreSQL test database pool")
	}
	defer pool.Close()
	service.pool = pool

	var migrations sync.WaitGroup
	for range 2 {
		migrations.Go(func() {
			if err := migrateSignup(ctx, pool); err != nil {
				t.Error("migrate disposable PostgreSQL:", err)
			}
		})
	}
	migrations.Wait()
	if t.Failed() {
		t.FailNow()
	}
	routes := http.NewServeMux()
	service.register(routes)
	request := func(method, target, source, contentType, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, origin+target, strings.NewReader(body))
		if source != "" {
			req.Header.Set("Origin", source)
		}
		req.Header.Set("Content-Type", contentType)
		res := httptest.NewRecorder()
		routes.ServeHTTP(res, req)
		return res
	}
	post := func(path, body string) *httptest.ResponseRecorder {
		return request("POST", path, origin, "application/json", body)
	}
	get := func(path string) *httptest.ResponseRecorder {
		return request("GET", path, "", "", "")
	}
	newEmail := func() string { return strings.ToLower(rand.Text()) + "@example.test" }
	outboxLinks := func(email string) map[string]*url.URL {
		t.Helper()
		entries, err := os.ReadDir(outbox)
		if err != nil {
			t.Fatal(err)
		}
		links := make(map[string]*url.URL)
		for _, entry := range entries {
			path := filepath.Join(outbox, entry.Name())
			info, err := entry.Info()
			if err != nil || info.Mode().Perm() != 0o600 || !strings.HasSuffix(entry.Name(), ".json") {
				t.Fatal("expected a complete private outbox entry")
			}
			raw, err := os.ReadFile(path)
			if err != nil {
				t.Fatal("could not read outbox entry")
			}
			var delivery outboxEntry
			if json.Unmarshal(raw, &delivery) != nil || delivery.Kind != "verification" {
				t.Fatal("unexpected outbox entry")
			}
			if delivery.To != email {
				continue
			}
			link, err := url.Parse(delivery.URL)
			if err != nil || link.Scheme+"://"+link.Host != origin || link.Path != verifyPath {
				t.Fatal("unexpected verification URL origin or path")
			}
			links[link.Query().Get("token")] = link
		}
		return links
	}
	signupPayload := func(email, password, callback string) string {
		return fmt.Sprintf(`{"name":"Lotus member","email":%q,"password":%q,"callbackURL":%q}`, email, password, callback)
	}
	resendPayload := func(email string) string {
		return fmt.Sprintf(`{"email":%q,"callbackURL":%q}`, email, callback)
	}
	const password = "fake-integration-password"
	t.Run("browser request boundaries", func(t *testing.T) {
		email := newEmail()
		body := signupPayload(email, password, callback)
		cases := []struct {
			method, path, origin, contentType, body string
			status                                  int
		}{
			{"POST", signupPath, "", "application/json", body, 403},
			{"POST", signupPath, "http://127.0.0.1:9999", "application/json", body, 403},
			{"POST", signupPath, origin, "text/plain", body, 403},
			{"POST", signupPath, origin, "application/json", strings.Repeat(" ", 8193), 413},
			{"POST", signupPath, origin, "application/json", body + "{}", 400},
			{"POST", signupPath, origin, "application/json", signupPayload(email, "short", callback), 400},
			{"POST", signupPath, origin, "application/json", signupPayload(email, strings.Repeat("p", 129), callback), 400},
			{"POST", signupPath, origin, "application/json", signupPayload("name <"+email+">", password, callback), 400},
			{"POST", signupPath, origin, "application/json", signupPayload(email, password, "//outside.example"+callback), 400},
			{"POST", signupPath, origin, "application/json", signupPayload(email, password, "/review/account/?verified=1&next=//outside.example"), 400},
			{"GET", verifyPath + "?callbackURL=" + url.QueryEscape("https://127.0.0.1:8541"+callback), "", "", "", 400},
			{"GET", verifyPath + "?callbackURL=" + url.QueryEscape("/review%2faccount/?verified=1"), "", "", "", 400},
			{"GET", verifyPath + "?token=a&token=b", "", "", "", 400},
			{"HEAD", verifyPath, "", "", "", 405},
			{"POST", "/api/auth/sign-in/email", origin, "application/json", body, 404},
		}
		for i, tc := range cases {
			res := request(tc.method, tc.path, tc.origin, tc.contentType, tc.body)
			if res.Code != tc.status || res.Header().Get("Location") != "" {
				t.Errorf("request case %d returned %d, expected %d without a redirect", i, res.Code, tc.status)
			}
		}
		if found := outboxLinks(email); len(found) != 0 {
			t.Fatal("rejected requests wrote to the outbox")
		}
		for range cap(service.hashes) {
			service.hashes <- struct{}{}
		}
		if res := post(signupPath, body); res.Code != 429 {
			t.Fatalf("full Argon2id concurrency limit returned %d", res.Code)
		}
		for range cap(service.hashes) {
			<-service.hashes
		}
	})
	t.Run("signup resend consume replay and expire", func(t *testing.T) {
		email := newEmail()
		first := post(signupPath, signupPayload(" "+strings.ToUpper(email)+" ", password, origin+callback))
		var user struct {
			Token *string    `json:"token"`
			User  signupUser `json:"user"`
		}
		if first.Code != 200 || first.Header().Get("Set-Cookie") != "" ||
			json.Unmarshal(first.Body.Bytes(), &user) != nil || user.Token != nil ||
			user.User.Email != email || user.User.EmailVerified || user.User.ID == "" {
			t.Fatal("signup did not return a pending user without a session")
		}

		var hash string
		var verified bool
		if err := pool.QueryRow(ctx, `
			SELECT password_hash, email_verified_at IS NOT NULL
			FROM citizens.accounts WHERE email = $1`, email).Scan(&hash, &verified); err != nil || verified {
			t.Fatal("PostgreSQL did not store the account as pending")
		}
		fields := strings.Split(hash, "$")
		if len(fields) != 6 || fields[1] != "argon2id" || fields[2] != "v=19" || fields[3] != "m=19456,t=2,p=1" {
			t.Fatal("PostgreSQL did not store an explicit Argon2id credential")
		}
		salt, err := base64.RawStdEncoding.DecodeString(fields[4])
		if err != nil || len(salt) != 16 || base64.RawStdEncoding.EncodeToString(argon2.IDKey([]byte(password), salt, 2, 19456, 1, 32)) != fields[5] {
			t.Fatal("stored credential does not match the original password")
		}

		firstLinks := outboxLinks(email)
		if len(firstLinks) != 1 {
			t.Fatal("signup did not emit exactly one link")
		}
		duplicate := post(signupPath, signupPayload(email, "changed-fake-password", callback))
		var duplicateUser signupUser
		var fresh, synthetic map[string]json.RawMessage
		if duplicate.Code != 200 || json.Unmarshal(first.Body.Bytes(), &fresh) != nil ||
			json.Unmarshal(duplicate.Body.Bytes(), &synthetic) != nil || len(fresh) != len(synthetic) ||
			!reflect.DeepEqual(fresh["token"], synthetic["token"]) ||
			json.Unmarshal(synthetic["user"], &duplicateUser) != nil ||
			duplicateUser.ID == "" || duplicateUser.ID == user.User.ID || duplicateUser.EmailVerified ||
			len(outboxLinks(email)) != 1 {
			t.Fatal("duplicate signup did not preserve the generic response and outbox")
		}
		var retained string
		if err := pool.QueryRow(ctx, "SELECT password_hash FROM citizens.accounts WHERE email = $1", email).Scan(&retained); err != nil || retained != hash {
			t.Fatal("duplicate signup changed the credential")
		}

		resent := post(resendPath, resendPayload(email))
		unknownEmail := newEmail()
		unknown := post(resendPath, resendPayload(unknownEmail))
		if resent.Code != 200 || unknown.Code != 200 || resent.Body.String() != unknown.Body.String() ||
			len(outboxLinks(unknownEmail)) != 0 {
			t.Fatal("resend exposed whether the account exists")
		}
		if links := outboxLinks(email); len(links) != 2 {
			t.Fatal("resend did not emit a distinct link")
		}

		var previous, latest *url.URL
		for token, link := range outboxLinks(email) {
			raw, err := base64.RawURLEncoding.DecodeString(token)
			if err != nil || len(raw) != 32 {
				t.Fatal("malformed verification token")
			}
			digest := sha256.Sum256(raw)
			var expectedTTL bool
			if err := pool.QueryRow(ctx, `
				SELECT expires_at BETWEEN now()+interval '14 minutes' AND now()+interval '15 minutes'
				FROM citizens.email_verifications WHERE token_digest = $1`, digest[:]).Scan(&expectedTTL); err != nil || !expectedTTL {
				t.Fatal("PostgreSQL did not store a digest with a 15-minute expiry")
			}
			if firstLinks[token] != nil {
				previous = link
			} else {
				latest = link
			}
		}
		if previous == nil || latest == nil {
			t.Fatal("expected both signup and resend links")
		}
		tampered := *latest
		query := tampered.Query()
		query.Set("token", "invalid")
		tampered.RawQuery = query.Encode()
		if res := get(tampered.RequestURI()); res.Code != 302 || res.Header().Get("Location") != accountCallback+"&error=INVALID_TOKEN#newsletter-heading" {
			t.Fatal("invalid token did not preserve the chosen callback destination")
		}
		head := request("HEAD", latest.RequestURI(), "", "", "")
		if head.Code != 405 {
			t.Fatal("HEAD must not verify a token")
		}

		var checks sync.WaitGroup
		for range 4 {
			checks.Go(func() {
				res := get(latest.RequestURI())
				if res.Code != 302 || res.Header().Get("Location") != callback ||
					res.Header().Get("Cache-Control") != "no-store" || res.Header().Get("Referrer-Policy") != "no-referrer" ||
					res.Header().Get("Set-Cookie") != "" {
					t.Error("verification did not redirect privately without a session")
				}
			})
		}
		checks.Wait()
		var verifiedAt time.Time
		var consumed int
		if err := pool.QueryRow(ctx, `
			SELECT a.email_verified_at, count(*) FILTER (WHERE v.consumed_at IS NOT NULL)
			FROM citizens.accounts a JOIN citizens.email_verifications v ON a.id = v.account_id
			WHERE a.email = $1 GROUP BY a.id`, email).Scan(&verifiedAt, &consumed); err != nil || consumed != 1 {
			t.Fatal("concurrent verification did not consume exactly one digest")
		}
		if response := get(previous.RequestURI()); response.Code != 302 || response.Header().Get("Location") != callback {
			t.Fatal("the first still-valid link did not replay like the incumbent")
		}
		var after time.Time
		if err := pool.QueryRow(ctx, "SELECT email_verified_at FROM citizens.accounts WHERE email = $1", email).Scan(&after); err != nil || !after.Equal(verifiedAt) {
			t.Fatal("replay changed the account verification timestamp")
		}
		if finishedResend := post(resendPath, resendPayload(email)); finishedResend.Code != 200 ||
			finishedResend.Body.String() != resent.Body.String() || len(outboxLinks(email)) != 2 {
			t.Fatal("verified-account resend changed the generic response or outbox")
		}

		expiring := newEmail()
		if created := post(signupPath, signupPayload(expiring, password, callback)); created.Code != 200 {
			t.Fatal("could not make pending expiry fixture")
		}
		_, err = pool.Exec(ctx, `
			UPDATE citizens.email_verifications SET expires_at = statement_timestamp() - interval '1 second'
			WHERE account_id = (SELECT id FROM citizens.accounts WHERE email = $1)`, expiring)
		if err != nil {
			t.Fatal("could not expire verification fixture")
		}
		for _, link := range outboxLinks(expiring) {
			if res := get(link.RequestURI()); res.Code != 302 || res.Header().Get("Location") != accountCallback+"&error=TOKEN_EXPIRED#newsletter-heading" {
				t.Fatal("expired token did not redirect with the expected status")
			}
		}
		if err := pool.QueryRow(ctx, "SELECT email_verified_at IS NOT NULL FROM citizens.accounts WHERE email = $1", expiring).Scan(&verified); err != nil || verified {
			t.Fatal("expired link changed the pending account")
		}
	})
	t.Run("incomplete signup schema fails startup and readiness", func(t *testing.T) {
		check := func(enabled bool) int {
			res := httptest.NewRecorder()
			readiness(pool, enabled).ServeHTTP(res, httptest.NewRequest("GET", "/readyz", nil))
			return res.Code
		}
		if status := check(true); status != http.StatusNoContent {
			t.Fatalf("complete signup schema was not ready, status %d", status)
		}
		if _, err := pool.Exec(ctx, "ALTER TABLE citizens.email_verifications RENAME TO missing_verifications"); err != nil {
			t.Fatal("could not simulate an incomplete signup restore:", err)
		}
		t.Cleanup(func() {
			cleanup, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			if _, err := pool.Exec(cleanup, "ALTER TABLE citizens.missing_verifications RENAME TO email_verifications"); err != nil {
				t.Error("could not restore the test schema:", err)
			}
		})
		if err := migrateSignup(ctx, pool); err == nil {
			t.Error("accepted the signup version record without its verification table")
		}
		if status := check(true); status != http.StatusServiceUnavailable {
			t.Errorf("incomplete signup schema reported status %d", status)
		}
		if status := check(false); status != http.StatusNoContent {
			t.Errorf("readiness without signup should only check PostgreSQL, got status %d", status)
		}
	})
}

func TestSignupDefaultPortOrigin(t *testing.T) {
	database, err := pgxpool.ParseConfig("host=/tmp dbname=disposable")
	if err != nil {
		t.Fatal(err)
	}
	outbox := t.TempDir()
	if err := os.Chmod(outbox, 0o700); err != nil {
		t.Fatal(err)
	}
	service, err := openSignup(database, "127.0.0.1:8000", "http://127.0.0.1:80", outbox)
	if err != nil {
		t.Fatal(err)
	}
	defer service.outbox.Close()
	origin := "http://127.0.0.1"
	handler := service.protect("POST", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	req := httptest.NewRequest("POST", origin+"/api/auth/sign-up/email", nil)
	req.Header.Set("Origin", origin)
	req.Header.Set("Content-Type", "application/json")
	res := httptest.NewRecorder()
	handler.ServeHTTP(res, req)
	if res.Code != http.StatusNoContent || service.origin.String() != origin {
		t.Errorf("browser's canonical default-port origin failed with status %d", res.Code)
	}
	for _, raw := range []string{origin + accountCallback, origin + ":80" + accountCallback} {
		if callback, ok := service.callback(raw); !ok || callback.String() != accountCallback {
			t.Error("same-origin default-port callback was rejected")
		}
	}
}

func TestSignupPrivateConfiguration(t *testing.T) {
	database, err := pgxpool.ParseConfig("host=/tmp dbname=disposable")
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	if err := os.Chmod(root, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := openSignup(database, "127.0.0.1:8000", "http://127.0.0.1:8001", root); err == nil {
		t.Fatal("enabled signup with group or world access to the outbox")
	}
	if err := os.Chmod(root, 0o700); err != nil {
		t.Fatal(err)
	}
	for _, origin := range []string{"https://lotus.net", "http://localhost:8001", "http://127.0.0.1:8001/", "http://user@127.0.0.1:8001"} {
		if _, err := openSignup(database, "127.0.0.1:8000", origin, root); err == nil {
			t.Fatal("enabled signup for noncanonical origin")
		}
	}
	if _, err := openSignup(database, "0.0.0.0:8000", "http://127.0.0.1:8001", root); err == nil {
		t.Fatal("enabled signup on a wildcard listener")
	}
	for _, dsn := range []string{"host=127.0.0.1 dbname=disposable", "host=/tmp,127.0.0.1 dbname=disposable"} {
		tcpConfig, err := pgxpool.ParseConfig(dsn)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := openSignup(tcpConfig, "127.0.0.1:8000", "http://127.0.0.1:8001", root); err == nil {
			t.Fatal("enabled signup with a TCP PostgreSQL destination")
		}
	}
}

func TestRootedOutbox(t *testing.T) {
	root, err := os.OpenRoot(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	root.Close()
	if err := writeOutbox(root, outboxEntry{}); err == nil {
		t.Fatal("write to a closed outbox did not report a delivery error")
	}
}
