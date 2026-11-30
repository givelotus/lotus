package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestParseNewsletterChoice(t *testing.T) {
	cases := []struct {
		name, contentType, body string
		want, invalid           bool
	}{
		{"on", "application/json", `{"subscribed":true}`, true, false},
		{"off", "application/json; charset=utf-8", `{"subscribed":false}`, false, false},
		{"missing", "application/json", `{}`, false, true},
		{"null", "application/json", `{"subscribed":null}`, false, true},
		{"string", "application/json", `{"subscribed":"true"}`, false, true},
		{"extra JSON", "application/json", `{"subscribed":true} {}`, false, true},
		{"unexpected field", "application/json", `{"subscribed":true,"email":"other@example.test"}`, false, true},
		{"oversized", "application/json", `{"subscribed":true}` + strings.Repeat(" ", 129), false, true},
		{"form", "application/x-www-form-urlencoded", "subscribed=true", false, true},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodPut, "/api/member", strings.NewReader(test.body))
			request.Header.Set("Content-Type", test.contentType)
			got, err := parseNewsletterChoice(httptest.NewRecorder(), request)
			if got != test.want || errors.Is(err, errInvalidNewsletterChoice) != test.invalid || (!test.invalid && err != nil) {
				t.Fatalf("parsed (%v, %v), want (%v, invalid=%v)", got, err, test.want, test.invalid)
			}
		})
	}
}

func TestNewsletterPreferencePostgreSQL(t *testing.T) {
	databaseURL := os.Getenv("LOTUS_CITIZENS_NEWSLETTER_TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("Set LOTUS_CITIZENS_NEWSLETTER_TEST_DATABASE_URL to a disposable Unix socket database")
	}
	config, err := pgxpool.ParseConfig(databaseURL)
	if err != nil || !filepath.IsAbs(config.ConnConfig.Host) || len(config.ConnConfig.Fallbacks) != 0 {
		t.Fatal("expected a disposable PostgreSQL Unix socket database without fallbacks")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	connect := func() *pgxpool.Pool {
		t.Helper()
		pool, err := pgxpool.NewWithConfig(ctx, config)
		if err != nil {
			t.Fatal(err)
		}
		return pool
	}
	pool := connect()
	sessionFixtureMigration, err := os.ReadFile("migrations/002_sessions.sql")
	if err != nil {
		t.Fatal(err)
	}
	if err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		for _, statement := range []string{
			"CREATE SCHEMA citizens", signupMigration, string(sessionFixtureMigration),
			newsletterPreferenceMigration, newsletterProjectionMigration, newsletterResendEventsMigration, newsletterWorkerMigration, newsletterDeliveryStatusMigration, newsletterPreferenceSchemaProbe,
		} {
			if _, err := tx.Exec(ctx, statement); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	accountID, email := "", strings.ToLower(rand.Text())+"@example.test"
	err = pool.QueryRow(ctx, `
		INSERT INTO citizens.accounts (id, email, name, password_hash, created_at)
		VALUES (gen_random_uuid(), $1, 'Newsletter test', 'unused', statement_timestamp())
		RETURNING id::text
	`, email).Scan(&accountID)
	if err != nil {
		t.Fatal(err)
	}

	session := sha256.Sum256([]byte("verified test session"))
	otherSession := sha256.Sum256([]byte("other test session"))
	read := func() newsletterPreferenceFields {
		t.Helper()
		got, err := readNewsletterPreference(ctx, pool, accountID, email, session)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	save := func(scope string, subscribed bool) newsletterPreferenceFields {
		t.Helper()
		got, err := saveNewsletterPreference(ctx, pool, accountID, email, session, scope, subscribed)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	reject := func(digest [32]byte, scope string, subscribed bool) {
		t.Helper()
		_, err := saveNewsletterPreference(ctx, pool, accountID, email, digest, scope, subscribed)
		if !errors.Is(err, errNewsletterScopeChanged) {
			t.Fatalf("stale or unauthorized preference write returned %v", err)
		}
	}

	if _, err := readNewsletterPreference(ctx, pool, accountID, email, session); !errors.Is(err, errNewsletterScopeChanged) {
		t.Fatalf("pending account read returned %v", err)
	}
	reject(session, "", true)
	if _, err := pool.Exec(ctx, `
		UPDATE citizens.accounts SET email_verified_at = statement_timestamp() WHERE id = $1::text::uuid
	`, accountID); err != nil {
		t.Fatal(err)
	}

	recordSession := func() {
		t.Helper()
		if _, err := pool.Exec(ctx, `
			INSERT INTO citizens.sessions (token_digest, account_id, created_at, expires_at)
			VALUES ($1, $2::text::uuid, statement_timestamp() - interval '2 minutes', statement_timestamp() + interval '5 minutes')
		`, session[:], accountID); err != nil {
			t.Fatal(err)
		}
	}
	recordSession()
	validScope := read().UpdatesSession
	if _, err := pool.Exec(ctx, `
		UPDATE citizens.sessions SET expires_at = statement_timestamp() - interval '1 minute'
		WHERE token_digest = $1
	`, session[:]); err != nil {
		t.Fatal(err)
	}
	reject(session, validScope, true)
	if _, err := pool.Exec(ctx, `
		UPDATE citizens.sessions SET expires_at = statement_timestamp() + interval '5 minutes'
		WHERE token_digest = $1
	`, session[:]); err != nil {
		t.Fatal(err)
	}
	revokedScope := read().UpdatesSession
	if _, err := pool.Exec(ctx, "DELETE FROM citizens.sessions WHERE token_digest = $1", session[:]); err != nil {
		t.Fatal(err)
	}
	reject(session, revokedScope, true)
	recordSession()

	checkProjection := func(wantRevision, wantApplied int64) {
		t.Helper()
		var revision, applied int64
		if err := pool.QueryRow(ctx, `
			SELECT revision, applied_revision FROM citizens.newsletter_projection WHERE email = $1
		`, email).Scan(&revision, &applied); err != nil {
			t.Fatal(err)
		}
		if revision != wantRevision || applied != wantApplied {
			t.Fatalf("projection (%d, %d), want (%d, %d)", revision, applied, wantRevision, wantApplied)
		}
	}
	checkEmptyProjection := func() {
		t.Helper()
		var pending int
		if err := pool.QueryRow(ctx, "SELECT count(*) FROM citizens.newsletter_projection").Scan(&pending); err != nil || pending != 0 {
			t.Fatalf("unexpected projection rows: %d, err=%v", pending, err)
		}
	}

	initial := read()
	if initial.Subscribed || initial.NewsletterDelivery != "off" || initial.UpdatesSession == "" {
		t.Fatalf("unexpected initial preference: %#v", initial)
	}
	if stillOff := save(initial.UpdatesSession, false); stillOff != initial {
		t.Fatal("an unchanged choice advanced the revision")
	}
	var rows int
	if err := pool.QueryRow(ctx, `
		SELECT count(*) FROM citizens.newsletter_preferences WHERE account_id = $1::text::uuid
	`, accountID).Scan(&rows); err != nil || rows != 0 {
		t.Fatalf("default off created a row, count=%d err=%v", rows, err)
	}
	reject(otherSession, initial.UpdatesSession, true)
	checkEmptyProjection()

	// A fault in the projection write must roll back the consent change.
	if _, err := pool.Exec(ctx, "ALTER TABLE citizens.newsletter_projection ADD CONSTRAINT simulate_projection_failure CHECK (false)"); err != nil {
		t.Fatal(err)
	}
	if _, err := saveNewsletterPreference(ctx, pool, accountID, email, session, initial.UpdatesSession, true); err == nil {
		t.Fatal("consent saved when projection write failed")
	}
	if current := read(); current != initial {
		t.Fatal("failed projection changed consent")
	}
	checkEmptyProjection()
	if _, err := pool.Exec(ctx, "ALTER TABLE citizens.newsletter_projection DROP CONSTRAINT simulate_projection_failure"); err != nil {
		t.Fatal(err)
	}

	results := make(chan error, 2)
	for range 2 {
		go func() {
			_, err := saveNewsletterPreference(ctx, pool, accountID, email, session, initial.UpdatesSession, true)
			results <- err
		}()
	}
	first, second := <-results, <-results
	if !((first == nil && errors.Is(second, errNewsletterScopeChanged)) ||
		(second == nil && errors.Is(first, errNewsletterScopeChanged))) {
		t.Fatalf("expected one writer and one stale scope, got %v and %v", first, second)
	}
	enabled := read()
	checkProjection(1, 0)
	if !enabled.Subscribed || enabled.NewsletterDelivery != "pending" || enabled.UpdatesSession == initial.UpdatesSession {
		t.Fatalf("unexpected pending preference: %#v", enabled)
	}
	expectTrue := func(query string, args ...any) {
		t.Helper()
		var ok bool
		if err := pool.QueryRow(ctx, query, args...).Scan(&ok); err != nil || !ok {
			t.Fatalf("reconciliation fixture failed, ok=%v err=%v", ok, err)
		}
	}
	expectTrue("SELECT citizens.record_newsletter_work($1, 1, true, gen_random_uuid(), NULL, false, 0, false)", email)
	expectTrue("SELECT citizens.arm_newsletter_admission($1, 1)", email)
	expectTrue("SELECT citizens.record_newsletter_work($1, 1, true, NULL, NULL, true, 0, true)", email)
	pool.Close()
	pool = connect()
	defer pool.Close()
	confirmed := read()
	if !confirmed.Subscribed || confirmed.NewsletterDelivery != "subscribed" || confirmed.UpdatesSession != enabled.UpdatesSession {
		t.Fatalf("provider confirmation changed consent or failed to appear: %#v", confirmed)
	}
	checkProjection(1, 1)
	disabled := save(confirmed.UpdatesSession, false)
	checkProjection(2, 1)
	if disabled.Subscribed || disabled.NewsletterDelivery != "pending" || disabled.UpdatesSession == enabled.UpdatesSession {
		t.Fatalf("unexpected pending opt-out: %#v", disabled)
	}
	expectTrue("SELECT citizens.record_newsletter_work($1, 2, false, NULL, NULL, true, 0, false)", email)
	if reconciled := read(); reconciled.Subscribed || reconciled.NewsletterDelivery != "unsubscribed" ||
		reconciled.UpdatesSession != disabled.UpdatesSession {
		t.Fatalf("provider opt-out confirmation changed consent or failed to appear: %#v", reconciled)
	}
	reject(session, enabled.UpdatesSession, true)

	enabledAgain := save(disabled.UpdatesSession, true)
	if !enabledAgain.Subscribed {
		t.Fatal("a fresh scope could not opt in again")
	}
	if _, err := pool.Exec(ctx, `
		UPDATE citizens.accounts SET email = $2, email_verified_at = NULL WHERE id = $1::text::uuid
	`, accountID, "replacement-"+email); err != nil {
		t.Fatal(err)
	}
	reject(session, enabledAgain.UpdatesSession, true)
	checkProjection(4, 2)
	if _, err := pool.Exec(ctx, `
		UPDATE citizens.accounts SET email = $2, email_verified_at = statement_timestamp() + interval '1 second'
		WHERE id = $1::text::uuid
	`, accountID, email); err != nil {
		t.Fatal(err)
	}
	reverified := read()
	if reverified.Subscribed || reverified.NewsletterDelivery != "off" || reverified.UpdatesSession == enabledAgain.UpdatesSession {
		t.Fatalf("new verification inherited the old address consent: %#v", reverified)
	}
	reject(session, enabledAgain.UpdatesSession, true)
	save(reverified.UpdatesSession, true)
	checkProjection(5, 2)
	if _, err := pool.Exec(ctx, "DELETE FROM citizens.accounts WHERE id = $1::text::uuid", accountID); err != nil {
		t.Fatal(err)
	}
	checkProjection(6, 2)

	// Force the callback past its missing-account lookup before enrolling the
	// address again. Then queue the callback ahead of the opt-in on the same row.
	lock, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Rollback(ctx)
	if _, err := lock.Exec(ctx, "SELECT 1 FROM citizens.newsletter_projection WHERE email = $1 FOR UPDATE", email); err != nil {
		t.Fatal(err)
	}
	namedPool := func(name string) *pgxpool.Pool {
		t.Helper()
		named := config.Copy()
		named.ConnConfig.RuntimeParams["application_name"] = name
		p, err := pgxpool.NewWithConfig(ctx, named)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(p.Close)
		return p
	}
	waitForLock := func(name string) {
		t.Helper()
		for {
			var waiting bool
			err := pool.QueryRow(ctx, `
				SELECT EXISTS (SELECT 1 FROM pg_stat_activity
				WHERE application_name = $1 AND cardinality(pg_blocking_pids(pid)) > 0)
			`, name).Scan(&waiting)
			if err != nil {
				t.Fatalf("waiting for %s: %v", name, err)
			}
			if waiting {
				return
			}
			time.Sleep(5 * time.Millisecond)
		}
	}
	callback := namedPool("newsletter-test-callback")
	callbackDone := make(chan error, 1)
	go func() {
		_, err := callback.Exec(ctx, `
			SELECT citizens.apply_resend_newsletter_block('reenrollment', $1, NULL, 'suppressed', now())
		`, email)
		callbackDone <- err
	}()
	waitForLock("newsletter-test-callback")
	err = pool.QueryRow(ctx, `
		INSERT INTO citizens.accounts (id, email, name, password_hash, created_at, email_verified_at)
		VALUES (gen_random_uuid(), $1, 'Re-enrolled', 'unused', now(), now())
		RETURNING id::text
	`, email).Scan(&accountID)
	if err != nil {
		t.Fatal(err)
	}
	recordSession()
	reenrolled := read()
	optIn := namedPool("newsletter-test-opt-in")
	type optInResult struct {
		fields newsletterPreferenceFields
		err    error
	}
	optInDone := make(chan optInResult, 1)
	go func() {
		fields, err := saveNewsletterPreference(ctx, optIn, accountID, email, session, reenrolled.UpdatesSession, true)
		optInDone <- optInResult{fields, err}
	}()
	waitForLock("newsletter-test-opt-in")
	if err := lock.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-callbackDone; err != nil {
		t.Fatal(err)
	}
	if result := <-optInDone; result.err != nil || result.fields.Subscribed ||
		result.fields.NewsletterDelivery != "suppressed" || result.fields.UpdatesSession != reenrolled.UpdatesSession {
		t.Fatalf("provider block lost during opt-in: %#v", result)
	}
	var preferences int
	if err := pool.QueryRow(ctx, `
		SELECT count(*) FROM citizens.newsletter_preferences WHERE account_id = $1::text::uuid
	`, accountID).Scan(&preferences); err != nil || preferences != 0 {
		t.Fatalf("refused opt-in persisted a preference: %d, err=%v", preferences, err)
	}
	checkProjection(7, 2)
}
