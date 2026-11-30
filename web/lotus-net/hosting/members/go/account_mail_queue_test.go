package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"fmt"
	"net/http"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestAccountMailQueuePostgres(t *testing.T) {
	dsn := os.Getenv("LOTUS_CITIZENS_MAIL_QUEUE_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("Set LOTUS_CITIZENS_MAIL_QUEUE_TEST_DATABASE_URL to a disposable PostgreSQL database")
	}
	ctx := t.Context()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if err := migrateSignup(ctx, pool); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, accountMailQueueMigration); err != nil {
		t.Fatal(err)
	}
	defer pool.Exec(t.Context(), "DROP TABLE citizens.account_mail_queue")

	var key [32]byte
	rand.Read(key[:])
	queue, err := newAccountMailQueue(key[:])
	if err != nil {
		t.Fatal(err)
	}
	otherWorker, err := newAccountMailQueue(key[:])
	if err != nil {
		t.Fatal(err)
	}

	newIssue := func(t *testing.T, kind string, verified bool) (pgx.Tx, outboxEntry, [32]byte) {
		t.Helper()
		tx, err := pool.Begin(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { tx.Rollback(context.Background()) })
		entry := outboxEntry{To: "queue-" + rand.Text() + "@example.test", Kind: kind}
		entry.To = normalizeEmail(entry.To)
		var raw [32]byte
		rand.Read(raw[:])
		digest := sha256.Sum256(raw[:])
		value := tokenEncoding.EncodeToString(raw[:])
		var verifiedAt *time.Time
		if verified {
			now := time.Now()
			verifiedAt = &now
		}
		var accountID string
		if err := tx.QueryRow(t.Context(), `
			INSERT INTO citizens.accounts (id, email, name, password_hash, created_at, email_verified_at)
			VALUES (gen_random_uuid(), $1, 'Queue tester', 'test', statement_timestamp(), $2)
			RETURNING id::text
		`, entry.To, verifiedAt).Scan(&accountID); err != nil {
			t.Fatal(err)
		}
		var create string
		if kind == "verification" {
			create = "INSERT INTO citizens.email_verifications (account_id, token_digest, expires_at)"
			entry.URL = resendTestOrigin + verifyPath + "?token=" + value
		} else {
			create = "INSERT INTO citizens.password_resets (account_id, token_digest, expires_at)"
			entry.URL = resendTestOrigin + resetPagePath + "#reset=" + value
		}
		if _, err := tx.Exec(t.Context(), create+" VALUES ($1, $2, statement_timestamp() + interval '15 minutes')", accountID, digest[:]); err != nil {
			t.Fatal(err)
		}
		return tx, entry, digest
	}

	inserted := func(t *testing.T, tx pgx.Tx, entry outboxEntry, want bool) {
		t.Helper()
		ok, err := queue.Enqueue(t.Context(), tx, entry)
		if err != nil || ok != want {
			t.Fatalf("enqueue = %v, %v, want %v", ok, err, want)
		}
	}
	commit := func(t *testing.T, tx pgx.Tx) {
		t.Helper()
		if err := tx.Commit(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	payload := func(t *testing.T, digest [32]byte) ([]byte, int) {
		t.Helper()
		var secured []byte
		var attempts int
		if err := pool.QueryRow(t.Context(), `
			SELECT payload, attempts FROM citizens.account_mail_queue WHERE token_digest = $1
		`, digest[:]).Scan(&secured, &attempts); err != nil {
			t.Fatal(err)
		}
		return secured, attempts
	}
	readinessNow := func(t *testing.T, digest [32]byte) {
		t.Helper()
		_, err := pool.Exec(t.Context(), `
			UPDATE citizens.account_mail_queue SET next_attempt_at = statement_timestamp()
			WHERE token_digest = $1
		`, digest[:])
		if err != nil {
			t.Fatal(err)
		}
	}

	t.Run("atomic enqueue and encrypted retention", func(t *testing.T) {
		tx, entry, digest := newIssue(t, "verification", false)
		differentRecipient := entry
		differentRecipient.To = "wrong@example.test"
		inserted(t, tx, differentRecipient, false)
		inserted(t, tx, entry, true)
		alternate := entry
		alternate.URL += "&callbackURL=%2Freview%2Faccount%2F"
		inserted(t, tx, alternate, false)
		commit(t, tx)
		ciphertext, _ := payload(t, digest)
		if len(ciphertext) == 0 || bytes.Contains(ciphertext, []byte(entry.URL)) || bytes.Contains(ciphertext, []byte(entry.To)) {
			t.Fatal("credential payload should be encrypted in PostgreSQL")
		}
		if _, err := queue.protect.Open(nil, nil, ciphertext, accountMailAAD("password-reset", digest[:])); err == nil {
			t.Fatal("ciphertext should not authenticate for another message kind")
		}
		work, err := queue.ProcessNext(t.Context(), pool, func(_ context.Context, got outboxEntry) error {
			if got != entry {
				t.Error("process did not deliver the original immutable entry")
			}
			return nil
		})
		if work.Outcome != accountMailAccepted || err != nil {
			t.Fatalf("process = %v, %v", work, err)
		}
		if ciphertext, attempts := payload(t, digest); ciphertext != nil || attempts != 1 {
			t.Fatal("success should retain only a deduplication tombstone")
		}
		duplicate, err := pool.Begin(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		defer duplicate.Rollback(t.Context())
		inserted(t, duplicate, entry, false)
	})

	t.Run("rolled back challenge has no outbox", func(t *testing.T) {
		tx, entry, digest := newIssue(t, "verification", false)
		inserted(t, tx, entry, true)
		var exists bool
		if err := pool.QueryRow(t.Context(), "SELECT EXISTS (SELECT 1 FROM citizens.account_mail_queue WHERE token_digest = $1)", digest[:]).Scan(&exists); err != nil || exists {
			t.Fatalf("uncommitted record visible outside the issuance transaction: %v, %v", exists, err)
		}
		if err := tx.Rollback(t.Context()); err != nil {
			t.Fatal(err)
		}
		if err := pool.QueryRow(t.Context(), "SELECT EXISTS (SELECT 1 FROM citizens.account_mail_queue WHERE token_digest = $1)", digest[:]).Scan(&exists); err != nil || exists {
			t.Fatalf("rolled-back record visible: %v, %v", exists, err)
		}
	})

	t.Run("concurrent workers and stable Resend retry identity", func(t *testing.T) {
		tx, entry, digest := newIssue(t, "password-reset", true)
		inserted(t, tx, entry, true)
		commit(t, tx)
		claimed := make(chan string, 2)
		release := make(chan struct{})
		t.Cleanup(func() {
			select {
			case <-release:
			default:
				close(release)
			}
		})
		var calls atomic.Int32
		mailer := fixtureResendAccountMail(t, http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			call := calls.Add(1)
			claimed <- req.Header.Get("Idempotency-Key")
			if call == 1 {
				<-release
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			fmt.Fprint(w, `{"id":"accepted-by-test-provider"}`)
		}))
		workerDone := make(chan error, 1)
		go func() {
			work, err := queue.ProcessNext(t.Context(), pool, mailer.Send)
			if err == nil && work.Outcome != accountMailRetryScheduled {
				err = fmt.Errorf("worker did not schedule a retry: %s", work.Outcome)
			}
			workerDone <- err
		}()
		var firstKey string
		select {
		case firstKey = <-claimed:
		case err := <-workerDone:
			t.Fatalf("worker did not reach provider: %v", err)
		case <-time.After(5 * time.Second):
			t.Fatal("worker did not reach provider")
		}
		work, err := otherWorker.ProcessNext(t.Context(), pool, func(context.Context, outboxEntry) error {
			t.Error("competing worker duplicated an active claim")
			return nil
		})
		if work.Outcome != accountMailIdle || err != nil {
			t.Fatalf("competing worker: %v, %v", work, err)
		}
		close(release)
		if err := <-workerDone; err != nil {
			t.Fatal(err)
		}
		if ciphertext, attempts := payload(t, digest); ciphertext == nil || attempts != 1 {
			t.Fatal("transient failure should retain encrypted payload with counted attempt")
		}
		work, err = otherWorker.ProcessNext(t.Context(), pool, mailer.Send)
		if work.Outcome != accountMailIdle || err != nil {
			t.Fatal("retry backoff should prevent immediate reclaim")
		}
		readinessNow(t, digest)
		work, err = otherWorker.ProcessNext(t.Context(), pool, mailer.Send)
		if work.Outcome != accountMailAccepted || err != nil {
			t.Fatalf("second worker failed: %v, %v", work, err)
		}
		if nextKey := <-claimed; firstKey == "" || firstKey != nextKey {
			t.Fatal("repeated provider attempt changed its Resend key")
		}
		if ciphertext, attempts := payload(t, digest); ciphertext != nil || attempts != 2 {
			t.Fatal("second success retained credentials or lost attempt history")
		}
	})

	t.Run("abandoned claims are fenced and exhausted payloads are purged", func(t *testing.T) {
		tx, entry, digest := newIssue(t, "verification", false)
		inserted(t, tx, entry, true)
		commit(t, tx)
		var staleNonce [16]byte
		rand.Read(staleNonce[:])
		_, err := pool.Exec(t.Context(), `
			UPDATE citizens.account_mail_queue SET attempts = 5, claim_nonce = $2,
				next_attempt_at = statement_timestamp() - interval '1 second'
			WHERE token_digest = $1
		`, digest[:], staleNonce[:])
		if err != nil {
			t.Fatal(err)
		}
		work, err := queue.ProcessNext(t.Context(), pool, func(ctx context.Context, _ outboxEntry) error {
			stale := accountMailClaim{kind: entry.Kind, digest: digest[:], nonce: staleNonce[:]}
			if status, err := settleAccountMail(ctx, pool, stale, accountMailAccepted, 0); err != nil || status != accountMailStale {
				t.Errorf("stale worker outcome: %s, %v", status, err)
			}
			if ciphertext, attempts := payload(t, digest); ciphertext == nil || attempts != 6 {
				t.Error("stale worker settled a new live claim")
			}
			// Simulate an abandoned final claim by preventing the caller's update.
			_, err := pool.Exec(ctx, `
				UPDATE citizens.account_mail_queue SET claim_nonce = $2 WHERE token_digest = $1
			`, digest[:], staleNonce[:])
			if err != nil {
				t.Error(err)
			}
			return &resendMailError{retryable: true}
		})
		if work.Outcome != accountMailStale || err != nil {
			t.Fatalf("final claim: %v, %v", work, err)
		}
		readinessNow(t, digest)
		work, err = otherWorker.ProcessNext(t.Context(), pool, func(context.Context, outboxEntry) error {
			t.Error("exhausted work was delivered again")
			return nil
		})
		if work.Outcome != accountMailIdle || work.ExhaustedPruned != 1 || err != nil {
			t.Fatalf("exhausted claim: %v, %v", work, err)
		}
		if ciphertext, attempts := payload(t, digest); ciphertext != nil || attempts != 6 {
			t.Fatal("expired final lease did not scrub the payload")
		}
	})

	t.Run("expired and consumed credentials do not reach the provider", func(t *testing.T) {
		ctx := t.Context()
		tx, expired, expiredDigest := newIssue(t, "verification", false)
		inserted(t, tx, expired, true)
		commit(t, tx)
		tx, consumed, consumedDigest := newIssue(t, "verification", false)
		inserted(t, tx, consumed, true)
		commit(t, tx)
		_, err := pool.Exec(ctx, "UPDATE citizens.account_mail_queue SET expires_at = statement_timestamp() WHERE token_digest = $1", expiredDigest[:])
		if err != nil {
			t.Fatal(err)
		}
		_, err = pool.Exec(ctx, "UPDATE citizens.email_verifications SET consumed_at = statement_timestamp() WHERE token_digest = $1", consumedDigest[:])
		if err != nil {
			t.Fatal(err)
		}
		work, err := queue.ProcessNext(ctx, pool, func(context.Context, outboxEntry) error {
			t.Error("inactive credential reached provider")
			return nil
		})
		if work.Outcome != accountMailSuperseded || work.ExpiredPruned != 1 || err != nil {
			t.Fatalf("consumed issue should settle: %v, %v", work, err)
		}
		if ciphertext, _ := payload(t, consumedDigest); ciphertext != nil {
			t.Fatal("consumed issue retained its payload")
		}
		var expiredExists bool
		if err := pool.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM citizens.account_mail_queue WHERE token_digest = $1)", expiredDigest[:]).Scan(&expiredExists); err != nil || expiredExists {
			t.Fatalf("expired record was not pruned: %v, %v", expiredExists, err)
		}
	})

	for _, tc := range []struct {
		name     string
		provider int
		advance  string
		expect   accountMailOutcome
	}{
		{"provider rejection", http.StatusForbidden, "", accountMailRejected},
		{"attempt limit", http.StatusBadGateway, "attempts = 5", accountMailExhausted},
		{"retry would exceed expiry", http.StatusTooManyRequests, "expires_at = statement_timestamp() + interval '18 seconds'", accountMailExpired},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			tx, entry, digest := newIssue(t, "verification", false)
			inserted(t, tx, entry, true)
			commit(t, tx)
			if tc.advance != "" {
				_, err := pool.Exec(ctx, "UPDATE citizens.account_mail_queue SET "+tc.advance+" WHERE token_digest = $1", digest[:])
				if err != nil {
					t.Fatal(err)
				}
			}

			mailer := fixtureResendAccountMail(t, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(tc.provider)
				fmt.Fprint(w, entry.URL)
			}))
			got, err := queue.ProcessNext(ctx, pool, mailer.Send)
			if err != nil || got != (accountMailWork{Outcome: tc.expect}) {
				t.Fatal("expected a redacted worker status without provider diagnostics")
			}
			if ciphertext, _ := payload(t, digest); ciphertext != nil {
				t.Fatal("terminal outcome retained its credential payload")
			}
		})
	}
}
