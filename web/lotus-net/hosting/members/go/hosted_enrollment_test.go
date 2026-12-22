package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestEnrollmentLinkURL(t *testing.T) {
	siteOrigin, err := url.Parse("https://lotus.net")
	if err != nil {
		t.Fatal(err)
	}
	walletOrigin, err := url.Parse("https://wallet.lotus.net")
	if err != nil {
		t.Fatal(err)
	}
	svc := &signup{
		origin: siteOrigin,
		edge:   &hostedEdge{browserOrigin: siteOrigin, walletOrigin: walletOrigin},
	}
	const tok = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

	if got, want := svc.enrollmentLinkURL("https://wallet.lotus.net", tok), "https://wallet.lotus.net/#enroll="+tok; got != want {
		t.Fatalf("wallet origin link = %q, want %q", got, want)
	}
	if got, want := svc.enrollmentLinkURL("https://lotus.net", tok), "https://lotus.net/citizens/#enroll="+tok; got != want {
		t.Fatalf("site origin link = %q, want %q", got, want)
	}
	if got, want := svc.enrollmentLinkURL("https://evil.example", tok), "https://lotus.net/citizens/#enroll="+tok; got != want {
		t.Fatalf("untrusted origin link = %q, want %q", got, want)
	}
}

func TestExistingAccountLinkURLAndIssuance(t *testing.T) {
	siteOrigin, err := url.Parse("https://lotus.net")
	if err != nil {
		t.Fatal(err)
	}
	walletOrigin, err := url.Parse("https://wallet.lotus.net")
	if err != nil {
		t.Fatal(err)
	}
	svc := &signup{
		origin: siteOrigin,
		edge:   &hostedEdge{browserOrigin: siteOrigin, walletOrigin: walletOrigin},
	}
	tok := tokenEncoding.EncodeToString(make([]byte, 32))

	if got, want := svc.existingAccountLinkURL("https://wallet.lotus.net", tok), "https://wallet.lotus.net/#signin="+tok; got != want {
		t.Fatalf("wallet origin existing-account link = %q, want %q", got, want)
	}
	if got, want := svc.existingAccountLinkURL("https://lotus.net", tok), "https://lotus.net/citizens/#signin="+tok; got != want {
		t.Fatalf("site origin existing-account link = %q, want %q", got, want)
	}
	if got, want := svc.existingAccountLinkURL("https://evil.example", tok), "https://lotus.net/citizens/#signin="+tok; got != want {
		t.Fatalf("untrusted origin existing-account link = %q, want %q", got, want)
	}
	if _, err := accountMailIssuance(outboxEntry{
		To:   "member@example.test",
		Kind: existingAccountMailKind,
		URL:  "https://wallet.lotus.net/#signin=" + tok,
	}); err != nil {
		t.Fatalf("expected valid wallet existing-account issuance, got %v", err)
	}
	if _, err := accountMailIssuance(outboxEntry{
		To:   "member@example.test",
		Kind: existingAccountMailKind,
		URL:  "https://lotus.net/citizens/#signin=" + tok,
	}); err != nil {
		t.Fatalf("expected valid site existing-account issuance, got %v", err)
	}
	if _, err := accountMailIssuance(outboxEntry{
		To:   "member@example.test",
		Kind: existingAccountMailKind,
		URL:  "https://wallet.lotus.net/#signin=not-valid",
	}); err == nil {
		t.Fatal("expected invalid token to be rejected")
	}
}

func TestHostedEnrollmentPostgreSQL(t *testing.T) {
	dsn := os.Getenv("LOTUS_CITIZENS_SIGNUP_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("Set LOTUS_CITIZENS_SIGNUP_TEST_DATABASE_URL to a disposable Unix socket PostgreSQL database")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal("parse disposable database:", err)
	}
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal("open disposable database:", err)
	}
	defer pool.Close()
	secondPool, err := pgxpool.NewWithConfig(ctx, config.Copy())
	if err != nil {
		t.Fatal("open second instance:", err)
	}
	defer secondPool.Close()
	if err := migrateSignup(ctx, pool); err != nil {
		t.Fatal("migrate existing schema:", err)
	}
	var present bool
	if err := pool.QueryRow(ctx, "SELECT to_regclass('citizens.mailbox_enrollments') IS NOT NULL").Scan(&present); err != nil {
		t.Fatal("check enrollment migration:", err)
	}
	if !present {
		if _, err := pool.Exec(ctx, hostedEnrollmentMigration); err != nil {
			t.Fatal("apply enrollment migration to v4 fixture:", err)
		}
	}
	if _, err := pool.Exec(ctx, hostedEnrollmentSchemaProbe); err != nil {
		t.Fatal("probe enrollment schema:", err)
	}
	if _, err := pool.Exec(ctx, `
		CREATE TABLE citizens.enrollment_delivery_fixture (
			ordinal bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
			email text NOT NULL, kind text NOT NULL, href text NOT NULL
		)
	`); err != nil {
		t.Fatal("create transaction mail fixture:", err)
	}
	defer func() {
		if _, err := pool.Exec(ctx, "DROP TABLE citizens.enrollment_delivery_fixture"); err != nil {
			t.Error("clear transaction mail fixture:", err)
		}
	}()

	const origin = "http://127.0.0.1:8661"
	browserOrigin, err := url.Parse(origin)
	if err != nil {
		t.Fatal(err)
	}
	first := &signup{pool: pool, origin: browserOrigin, listen: browserOrigin.Host, hashes: make(chan struct{}, 2)}
	second := &signup{pool: secondPool, origin: browserOrigin, listen: browserOrigin.Host, hashes: make(chan struct{}, 2)}
	var refuseMail atomic.Bool
	enqueue := func(ctx context.Context, tx pgx.Tx, entry outboxEntry) (bool, error) {
		_, err := tx.Exec(ctx, "INSERT INTO citizens.enrollment_delivery_fixture (email, kind, href) VALUES ($1, $2, $3)",
			entry.To, entry.Kind, entry.URL)
		if err == nil && refuseMail.Load() {
			return false, errors.New("forced queue rejection")
		}
		return err == nil, err
	}
	router := func(service *signup) *http.ServeMux {
		mux := http.NewServeMux()
		service.registerHostedEnrollment(mux, enqueue)
		service.registerSessions(mux)
		return mux
	}
	one, two := router(first), router(second)
	request := func(handler http.Handler, method, path, source, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, origin+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if source != "" {
			req.Header.Set("Origin", source)
		}
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		return res
	}
	post := func(handler http.Handler, path string, body map[string]string) *httptest.ResponseRecorder {
		payload, err := json.Marshal(body)
		if err != nil {
			t.Error(err)
		}
		return request(handler, http.MethodPost, path, origin, string(payload))
	}
	start := func(handler http.Handler, email string) *httptest.ResponseRecorder {
		return post(handler, startEnrollmentPath, map[string]string{"email": email})
	}
	complete := func(handler http.Handler, token, password string) *httptest.ResponseRecorder {
		return post(handler, completeEnrollmentPath, map[string]string{"token": token, "password": password})
	}
	count := func(query, email string) int {
		t.Helper()
		var count int
		if err := pool.QueryRow(ctx, query, email).Scan(&count); err != nil {
			t.Fatal("check fixture count:", err)
		}
		return count
	}
	queued := func(email string) int {
		return count("SELECT count(*) FROM citizens.enrollment_delivery_fixture WHERE email = $1", email)
	}
	queuedKind := func(email, kind string) int {
		t.Helper()
		var n int
		if err := pool.QueryRow(ctx, "SELECT count(*) FROM citizens.enrollment_delivery_fixture WHERE email = $1 AND kind = $2", email, kind).Scan(&n); err != nil {
			t.Fatal("check fixture kind count:", err)
		}
		return n
	}
	accounts := func(email string) int {
		return count("SELECT count(*) FROM citizens.accounts WHERE email = $1", email)
	}
	latestToken := func(email string) string {
		t.Helper()
		var kind, href string
		if err := pool.QueryRow(ctx, `
			SELECT kind, href FROM citizens.enrollment_delivery_fixture
			WHERE email = $1 ORDER BY ordinal DESC LIMIT 1
		`, email).Scan(&kind, &href); err != nil {
			t.Fatal("read queued fixture:", err)
		}
		link, err := url.Parse(href)
		if err != nil || kind != enrollmentMailKind || link.Host != browserOrigin.Host ||
			link.Scheme != browserOrigin.Scheme || link.Path != "/citizens/" || link.RawQuery != "" {
			t.Fatal("unexpected enrollment link structure")
		}
		values, err := url.ParseQuery(link.Fragment)
		if err != nil || len(values) != 1 || len(values["enroll"]) != 1 {
			t.Fatal("expected a single enrollment fragment parameter")
		}
		token := values.Get("enroll")
		raw, err := tokenEncoding.DecodeString(token)
		if err != nil || len(raw) != 32 {
			t.Fatal("invalid enrollment token representation")
		}
		digest := sha256.Sum256(raw)
		var matches bool
		if err := pool.QueryRow(ctx, "SELECT token_digest = $2 FROM citizens.mailbox_enrollments WHERE email = $1",
			email, digest[:]).Scan(&matches); err != nil || !matches {
			t.Fatal("enrollment digest mismatch")
		}
		return token
	}
	latestExistingAccountToken := func(email string) string {
		t.Helper()
		var kind, href string
		if err := pool.QueryRow(ctx, `
			SELECT kind, href FROM citizens.enrollment_delivery_fixture
			WHERE email = $1 ORDER BY ordinal DESC LIMIT 1
		`, email).Scan(&kind, &href); err != nil {
			t.Fatal("read queued existing-account fixture:", err)
		}
		link, err := url.Parse(href)
		if err != nil || kind != existingAccountMailKind || link.Host != browserOrigin.Host ||
			link.Scheme != browserOrigin.Scheme || link.Path != "/citizens/" || link.RawQuery != "" {
			t.Fatal("unexpected existing-account link structure")
		}
		values, err := url.ParseQuery(link.Fragment)
		if err != nil || len(values) != 1 || len(values["signin"]) != 1 {
			t.Fatal("expected a single signin fragment parameter")
		}
		token := values.Get("signin")
		raw, err := tokenEncoding.DecodeString(token)
		if err != nil || len(raw) != 32 {
			t.Fatal("invalid existing-account token representation")
		}
		digest := sha256.Sum256(raw)
		var matches bool
		if err := pool.QueryRow(ctx, `
			SELECT n.token_digest = $2
			FROM citizens.existing_account_notices AS n
			JOIN citizens.accounts AS a ON a.id = n.account_id
			WHERE a.email = $1
		`, email, digest[:]).Scan(&matches); err != nil || !matches {
			t.Fatal("existing-account digest mismatch")
		}
		return token
	}

	const email = "hosted-enrollment@example.test"
	const chosen = "recipient-chosen-password"
	const legacy = "legacy-guessed-password"
	const failed = "failed-enrollment@example.test"
	const expiry = "expired-enrollment@example.test"
	const clean = "fresh-enrollment@example.test"
	emailFixtures := []string{email, failed, expiry, clean}
	defer func() {
		if _, err := pool.Exec(ctx, "DELETE FROM citizens.mailbox_enrollments WHERE email = ANY($1)", emailFixtures); err != nil {
			t.Error("clear enrollment fixtures:", err)
		}
		if _, err := pool.Exec(ctx, "DELETE FROM citizens.accounts WHERE email = ANY($1)", emailFixtures); err != nil {
			t.Error("clear account fixtures:", err)
		}
	}()

	if req := request(one, http.MethodPost, startEnrollmentPath, "https://other.example.test", "{}"); req.Code != http.StatusForbidden {
		t.Fatal("enrollment request passed false origin:", req.Code)
	}
	const generic = "{\"status\":true}\n"
	if res := start(one, clean); res.Code != http.StatusOK || res.Body.String() != generic ||
		res.Header().Get("Cache-Control") != "no-store" || len(res.Result().Cookies()) != 0 {
		t.Fatal("invalid request acknowledgement:", res.Code)
	}
	token := latestToken(clean)
	for range 2 {
		res := post(one, enrollmentDetailsPath, map[string]string{"token": token})
		var details struct{ Email string }
		if res.Code != http.StatusOK || res.Header().Get("Cache-Control") != "no-store" ||
			json.Unmarshal(res.Body.Bytes(), &details) != nil || details.Email != clean {
			t.Fatal("enrollment details did not return the verified-link account email:", res.Code)
		}
	}
	if res := request(one, http.MethodPost, enrollmentDetailsPath, "https://other.example.test", "{}"); res.Code != http.StatusForbidden {
		t.Fatal("enrollment details accepted a foreign origin")
	}
	for _, method := range []string{http.MethodGet, http.MethodHead} {
		for _, path := range []string{"/citizens/", verifyPath + "?token=" + token, completeEnrollmentPath + "?token=" + token} {
			if res := request(one, method, path, "", ""); res.Code < 400 || len(res.Result().Cookies()) != 0 {
				t.Fatalf("%s changed hosted enrollment: %d", method, res.Code)
			}
		}
	}
	if accounts(clean) != 0 || latestToken(clean) != token {
		t.Fatal("request or scan created an account or consumed its proof")
	}
	if res := complete(two, token, chosen); res.Code != http.StatusOK || len(res.Result().Cookies()) != 0 || accounts(clean) != 1 {
		t.Fatal("mailbox enrollment did not create a verified account only:", res.Code)
	}
	if res := post(one, enrollmentDetailsPath, map[string]string{"token": token}); res.Code != http.StatusBadRequest {
		t.Fatal("consumed enrollment still revealed the account email")
	}
	if count("SELECT count(*) FROM citizens.newsletter_preferences WHERE consent_email = $1 AND subscribed", clean) != 0 {
		t.Fatal("account-only signup opted into updates")
	}
	const updatesAddress = "hosted-enrollment-updates@example.test"
	emailFixtures = append(emailFixtures, updatesAddress)
	start(one, updatesAddress)
	withUpdates, err := json.Marshal(map[string]any{"token": latestToken(updatesAddress), "password": chosen, "lotusUpdates": true})
	if err != nil {
		t.Fatal(err)
	}
	if res := request(one, http.MethodPost, completeEnrollmentPath, origin, string(withUpdates)); res.Code != http.StatusOK ||
		count("SELECT count(*) FROM citizens.newsletter_preferences WHERE consent_email = $1 AND subscribed", updatesAddress) != 1 {
		t.Fatal("explicit enrollment choice was not recorded")
	}
	if res := complete(one, token, legacy); res.Code != http.StatusBadRequest || !strings.Contains(res.Body.String(), "INVALID_ENROLLMENT_TOKEN") {
		t.Fatal("completion accepted a consumed token:", res.Code)
	}
	if res := start(one, clean); res.Code != http.StatusOK || res.Body.String() != generic ||
		res.Header().Get("Cache-Control") != "no-store" || len(res.Result().Cookies()) != 0 {
		t.Fatal("existing email changed response")
	}
	if queuedKind(clean, enrollmentMailKind) != 1 || queuedKind(clean, existingAccountMailKind) != 1 || queued(clean) != 2 {
		t.Fatalf("existing email did not queue 1 existing-account reminder (enrollment=%d, existing-account=%d, total=%d)",
			queuedKind(clean, enrollmentMailKind), queuedKind(clean, existingAccountMailKind), queued(clean))
	}
	_ = latestExistingAccountToken(clean)
	if res := start(two, clean); res.Code != http.StatusOK || res.Body.String() != generic ||
		queuedKind(clean, enrollmentMailKind) != 1 || queuedKind(clean, existingAccountMailKind) != 1 || queued(clean) != 2 {
		t.Fatal("repeat request within 2-minute cooldown changed response or queued additional mail")
	}

	old, oldToken, err := first.createAccount(ctx, email, "Unverified legacy name", passwordHash(legacy))
	if err != nil || oldToken == "" {
		t.Fatal("create legacy pending fixture:", err)
	}
	var requests sync.WaitGroup
	for i := range 8 {
		requests.Go(func() {
			handler := one
			if i%2 != 0 {
				handler = two
			}
			if res := start(handler, strings.ToUpper(email)); res.Code != http.StatusOK || res.Body.String() != generic {
				t.Errorf("unexpected concurrent enrollment response %d", res.Code)
			}
		})
	}
	requests.Wait()
	if queued(email) != 1 {
		t.Fatal("cross-instance pacing produced duplicate enrollment messages")
	}
	oldEnrollment := latestToken(email)
	if _, err := pool.Exec(ctx, `
		UPDATE citizens.mailbox_enrollments SET next_send_at = statement_timestamp() - interval '1 second' WHERE email = $1
	`, email); err != nil {
		t.Fatal("settle cooldown in fixture:", err)
	}
	start(two, email)
	replacement := latestToken(email)
	if queued(email) != 2 || replacement == oldEnrollment {
		t.Fatal("eligible retry did not rotate enrollment")
	}
	for _, invalid := range []string{oldToken, oldEnrollment} {
		if res := complete(one, invalid, legacy); res.Code != http.StatusBadRequest {
			t.Fatal("accepted a legacy or rotated proof:", res.Code)
		}
	}
	var completed atomic.Int32
	for i := range 2 {
		requests.Go(func() {
			handler := one
			if i == 1 {
				handler = two
			}
			if res := complete(handler, replacement, chosen); res.Code == http.StatusOK {
				completed.Add(1)
			} else if res.Code != http.StatusBadRequest {
				t.Errorf("unexpected parallel completion status %d", res.Code)
			}
		})
	}
	requests.Wait()
	if completed.Load() != 1 || accounts(email) != 1 {
		t.Fatal("parallel completion did not produce exactly one account activation")
	}
	if count("SELECT count(*) FROM citizens.email_verifications WHERE account_id = $1", old.ID) != 0 {
		t.Fatal("legacy verification survived mailbox proof")
	}
	login := func(password string) int {
		return post(one, "/api/auth/sign-in/email", map[string]string{"email": email, "password": password}).Code
	}
	if login(legacy) != http.StatusUnauthorized || login(chosen) != http.StatusOK {
		t.Fatal("legacy password accepted or mailbox-selected password rejected")
	}

	refuseMail.Store(true)
	if res := start(one, failed); res.Code != http.StatusOK || res.Body.String() != generic || queued(failed) != 0 ||
		count("SELECT count(*) FROM citizens.mailbox_enrollments WHERE email = $1", failed) != 0 {
		t.Fatal("queue failure was observable or left half of the transaction behind")
	}
	refuseMail.Store(false)
	start(two, failed)
	if queued(failed) != 1 {
		t.Fatal("successful retry after transaction rollback did not deliver once")
	}

	start(one, expiry)
	expired := latestToken(expiry)
	if _, err := pool.Exec(ctx, `
		UPDATE citizens.mailbox_enrollments SET expires_at = statement_timestamp() - interval '1 second',
		    next_send_at = statement_timestamp() - interval '1 second', sends_in_window = 5
		WHERE email = $1
	`, expiry); err != nil {
		t.Fatal("expire proof and exhaust send window:", err)
	}
	if res := complete(two, expired, chosen); res.Code != http.StatusBadRequest || accounts(expiry) != 0 {
		t.Fatal("expired proof could activate an account")
	}
	start(two, expiry)
	if queued(expiry) != 1 {
		t.Fatal("persisted hourly cap did not suppress delivery")
	}
	if _, err := pool.Exec(ctx, `
		UPDATE citizens.mailbox_enrollments SET window_started_at = statement_timestamp() - interval '1 hour' WHERE email = $1
	`, expiry); err != nil {
		t.Fatal("roll over send window:", err)
	}
	start(one, expiry)
	if queued(expiry) != 2 {
		t.Fatal("a new send window still suppressed delivery")
	}
}
