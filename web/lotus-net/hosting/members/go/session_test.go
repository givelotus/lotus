package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func TestSessionsPostgreSQL(t *testing.T) {
	dsn := os.Getenv("LOTUS_CITIZENS_SIGNUP_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("Set LOTUS_CITIZENS_SIGNUP_TEST_DATABASE_URL to a disposable Unix socket PostgreSQL database")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal("configure disposable PostgreSQL:", err)
	}
	const origin = "http://127.0.0.1:8651"
	const email = "session-fixture@example.test"
	const password = "disposable-password"
	outbox := t.TempDir()
	if err := os.Chmod(outbox, 0o700); err != nil {
		t.Fatal(err)
	}
	first, err := openSignup(config, "127.0.0.1:8651", origin, outbox)
	if err != nil {
		t.Fatal(err)
	}
	defer first.outbox.Close()
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal("open disposable PostgreSQL:", err)
	}
	defer pool.Close()
	first.pool = pool
	if err := migrateSignup(ctx, pool); err != nil {
		t.Fatal("migrate disposable PostgreSQL:", err)
	}
	user, verification, err := first.createAccount(ctx, email, "Session fixture", passwordHash(password))
	if err != nil || verification == "" {
		t.Fatal("create session fixture:", err)
	}
	defer func() {
		if _, err := pool.Exec(ctx, "DELETE FROM citizens.accounts WHERE id = $1", user.ID); err != nil {
			t.Error("cleanup session fixture:", err)
		}
	}()
	mux := http.NewServeMux()
	first.registerSessions(mux)
	request := func(handler http.Handler, method, path, source, body string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, origin+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if source != "" {
			req.Header.Set("Origin", source)
		}
		for _, cookie := range cookies {
			req.AddCookie(cookie)
		}
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		if cache := res.Header().Get("Cache-Control"); cache != "no-store" {
			t.Errorf("%s must be non-cacheable, got %q", path, cache)
		}
		return res
	}
	const signInPath, signOutPath, memberPath = "/api/auth/sign-in/email", "/api/auth/sign-out", "/api/member"
	login := func(accountEmail, credential string) *httptest.ResponseRecorder {
		return request(mux, "POST", signInPath, origin,
			`{"email":"`+accountEmail+`","password":"`+credential+`"}`)
	}

	if res := request(mux, "GET", memberPath, "", ""); res.Code != 401 {
		t.Fatal("anonymous member read status:", res.Code)
	}
	if res := login(email, password); res.Code != 403 || len(res.Result().Cookies()) != 0 {
		t.Fatal("pending account received a session:", res.Code)
	}
	wrong := login(email, "incorrect-password")
	absent := login("unregistered-session-fixture@example.test", password)
	if wrong.Code != 401 || absent.Code != 401 || wrong.Body.String() != absent.Body.String() {
		t.Fatal("wrong password and absent user responses differ")
	}
	if _, err := pool.Exec(ctx, "UPDATE citizens.accounts SET email_verified_at = now() WHERE id = $1", user.ID); err != nil {
		t.Fatal("verify session fixture:", err)
	}

	newSession := func() *http.Cookie {
		t.Helper()
		res := login(strings.ToUpper(email), password)
		cookies := res.Result().Cookies()
		if res.Code != 200 || len(cookies) != 1 {
			t.Fatalf("verified sign-in status %d, cookies %d", res.Code, len(cookies))
		}
		cookie := cookies[0]
		if cookie.Name != sessionCookie || !cookie.HttpOnly || cookie.Secure ||
			cookie.Path != "/" || cookie.Domain != "" || cookie.SameSite != http.SameSiteLaxMode ||
			cookie.MaxAge != int(sessionLifetime/time.Second) || strings.Contains(res.Body.String(), cookie.Value) {
			t.Fatal("unexpected session cookie boundary")
		}
		return cookie
	}
	cookie, other := newSession(), newSession()
	if cookie.Value == other.Value {
		t.Fatal("same account received identical sessions")
	}

	second, err := openSignup(config, "127.0.0.1:8651", origin, outbox)
	if err != nil {
		t.Fatal(err)
	}
	defer second.outbox.Close()
	secondPool, err := pgxpool.NewWithConfig(ctx, config.Copy())
	if err != nil {
		t.Fatal("open second pool:", err)
	}
	defer secondPool.Close()
	second.pool = secondPool
	otherMux := http.NewServeMux()
	second.registerSessions(otherMux)
	member := func(handler http.Handler, cookies ...*http.Cookie) *httptest.ResponseRecorder {
		return request(handler, "GET", memberPath, "", "", cookies...)
	}
	account := member(otherMux, cookie)
	var memberState struct {
		Email string
		newsletterPreferenceFields
	}
	if account.Code != http.StatusOK || json.Unmarshal(account.Body.Bytes(), &memberState) != nil ||
		memberState.Email != email || memberState.Subscribed || memberState.NewsletterDelivery != "off" ||
		memberState.UpdatesSession == "" {
		t.Fatalf("second instance member read status %d or wrong account shape", account.Code)
	}
	if res := request(otherMux, "PUT", memberPath, "", `{"subscribed":true}`, cookie); res.Code != http.StatusForbidden {
		t.Fatal("accepted preference write without browser origin:", res.Code)
	}
	if res := member(otherMux, cookie, other); res.Code != 401 {
		t.Fatal("accepted repeated cookies:", res.Code)
	}
	if res := request(mux, "POST", signOutPath, "https://outside.example.test", "{}", cookie); res.Code != 403 {
		t.Fatal("allowed cross-origin sign-out:", res.Code)
	}
	if res := member(otherMux, cookie); res.Code != 200 {
		t.Fatal("foreign request revoked a session:", res.Code)
	}
	out := request(mux, "POST", signOutPath, origin, "{}", cookie)
	cleared := out.Result().Cookies()
	if out.Code != 200 || len(cleared) != 1 || cleared[0].MaxAge != -1 || cleared[0].Path != "/" {
		t.Fatal("sign-out did not clear cookie:", out.Code)
	}
	if res := member(otherMux, cookie); res.Code != 401 {
		t.Fatal("second instance accepted revoked cookie:", res.Code)
	}
	if res := member(otherMux, other); res.Code != 200 {
		t.Fatal("sign-out revoked the independent session:", res.Code)
	}
	if _, err := pool.Exec(ctx, `
		UPDATE citizens.sessions SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour'
		WHERE account_id = $1`, user.ID); err != nil {
		t.Fatal("expire session fixture:", err)
	}
	if res := member(otherMux, other); res.Code != 401 {
		t.Fatal("accepted expired cookie:", res.Code)
	}
}
