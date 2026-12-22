package main

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"errors"
	"net/url"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed migrations/005_account_mail_queue.sql
var accountMailQueueMigration string

//go:embed migrations/008_account_mail_enrollment.sql
var accountMailEnrollmentMigration string

const accountMailQueueSchemaProbe = `
	SELECT kind, token_digest, payload, expires_at, next_attempt_at, attempts, claim_nonce
	FROM citizens.account_mail_queue LIMIT 0
`

const pendingAccountMailIssue = `
	SELECT a.email, v.expires_at
	FROM citizens.email_verifications AS v
	JOIN citizens.accounts AS a ON a.id = v.account_id
	WHERE $1 = 'verification' AND v.token_digest = $2 AND v.consumed_at IS NULL
		AND a.email_verified_at IS NULL
	UNION ALL
	SELECT a.email, r.expires_at
	FROM citizens.password_resets AS r
	JOIN citizens.accounts AS a ON a.id = r.account_id
	WHERE $1 = 'password-reset' AND r.token_digest = $2 AND a.email_verified_at IS NOT NULL
	UNION ALL
	SELECT e.email, e.expires_at
	FROM citizens.mailbox_enrollments AS e
	WHERE $1 = 'enrollment' AND e.token_digest = $2
		AND NOT EXISTS (
			SELECT 1 FROM citizens.accounts AS a WHERE a.email = e.email AND a.email_verified_at IS NOT NULL
		)
    UNION ALL
    SELECT e.new_email,e.expires_at FROM citizens.email_changes e
    JOIN citizens.accounts a ON a.id=e.account_id
    WHERE $1='email-change' AND e.token_digest=$2 AND a.credential_epoch=e.credential_epoch
    UNION ALL
    SELECT a.email, n.expires_at
    FROM citizens.existing_account_notices AS n
    JOIN citizens.accounts AS a ON a.id = n.account_id
    WHERE $1 = 'existing-account' AND n.token_digest = $2 AND a.email_verified_at IS NOT NULL
`

const accountMailMaxAttempts = 6

type accountMailQueue struct {
	protect cipher.AEAD
}

func newAccountMailQueue(key []byte) (*accountMailQueue, error) {
	if len(key) != 32 {
		return nil, errors.New("Citizens account mail queue requires a 32-byte private encryption key")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, errors.New("could not initialize Citizens account mail encryption")
	}
	protect, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return nil, errors.New("could not initialize Citizens account mail encryption")
	}
	return &accountMailQueue{protect: protect}, nil
}

func accountMailIssuance(entry outboxEntry) ([32]byte, error) {
	var empty [32]byte
	invalid := errors.New("invalid Citizens account mail issuance")
	link, err := url.Parse(entry.URL)
	if err != nil || link.Scheme != "https" || link.Host == "" || link.User != nil || !bareMailAddress(entry.To) {
		return empty, invalid
	}
	if entry.Kind == enrollmentMailKind {
		raw, valid := enrollmentAccountMailToken(link)
		if !valid {
			return empty, invalid
		}
		return sha256.Sum256(raw), nil
	}
	if entry.Kind == existingAccountMailKind {
		raw, valid := existingAccountMailToken(link)
		if !valid {
			return empty, invalid
		}
		return sha256.Sum256(raw), nil
	}

	var values string
	var field string
	switch {
	case entry.Kind == "verification" && link.EscapedPath() == verifyPath:
		values, field = link.RawQuery, "token"
	case entry.Kind == "email-change" && link.EscapedPath() == "/citizens/" && link.RawQuery == "":
		values, field = link.Fragment, "email-change"
	case entry.Kind == "password-reset" && link.EscapedPath() == resetPagePath:
		values, field = link.Fragment, "reset"
	default:
		return empty, invalid
	}
	query, err := url.ParseQuery(values)
	if err != nil || len(query[field]) != 1 {
		return empty, invalid
	}
	raw, err := tokenEncoding.DecodeString(query.Get(field))
	if err != nil || len(raw) != 32 || tokenEncoding.EncodeToString(raw) != query.Get(field) {
		return empty, invalid
	}
	return sha256.Sum256(raw), nil
}

func accountMailAAD(kind string, digest []byte) []byte {
	return append([]byte("citizens/account-mail/v1/"+kind+"/"), digest...)
}

// Enqueue belongs in the same transaction as token issuance. The existing
// challenge is the authority for the recipient and expiry, and its digest
// makes re-enqueuing the same issuance a no-op even if its callback differs.
func (q *accountMailQueue) Enqueue(ctx context.Context, tx pgx.Tx, entry outboxEntry) (bool, error) {
	digest, err := accountMailIssuance(entry)
	if err != nil {
		return false, err
	}
	plain, err := json.Marshal(entry)
	if err != nil || len(plain)+q.protect.Overhead() > 4096 {
		return false, errors.New("invalid Citizens account mail payload")
	}
	payload := q.protect.Seal(nil, nil, plain, accountMailAAD(entry.Kind, digest[:]))
	result, err := tx.Exec(ctx, `
		INSERT INTO citizens.account_mail_queue (kind, token_digest, payload, expires_at)
		SELECT $1, $2, $3, issue.expires_at - interval '5 minutes'
		FROM (`+pendingAccountMailIssue+`) AS issue
		WHERE issue.email = $4 AND issue.expires_at > statement_timestamp() + interval '5 minutes'
		ON CONFLICT (kind, token_digest) DO NOTHING
	`, entry.Kind, digest[:], payload, entry.To)
	if err != nil {
		return false, errors.New("could not queue Citizens account email")
	}
	return result.RowsAffected() == 1, nil
}

type accountMailClaim struct {
	kind          string
	digest, nonce []byte
	payload       []byte
	attempt       int
}

type accountMailOutcome string

const (
	accountMailIdle           accountMailOutcome = "idle"
	accountMailAccepted       accountMailOutcome = "provider_accepted"
	accountMailRejected       accountMailOutcome = "permanent_failure"
	accountMailRetryScheduled accountMailOutcome = "retry_scheduled"
	accountMailExhausted      accountMailOutcome = "retry_exhausted"
	accountMailExpired        accountMailOutcome = "expired"
	accountMailSuperseded     accountMailOutcome = "superseded"
	accountMailStale          accountMailOutcome = "stale_claim"
)

// accountMailWork is safe for worker metrics. Pruning counts only rows that
// still carried encrypted credentials, not deduplication tombstones.
type accountMailWork struct {
	Outcome         accountMailOutcome
	ExpiredPruned   int64
	ExhaustedPruned int64
}

// ProcessNext claims at most one email. A committed lease counts as an attempt
// even if the process dies before the provider call. Call on a short loop when
// busy and back off when idle. Every worker must use the same private key and
// sender settings. Drain before rotating them.
func (q *accountMailQueue) ProcessNext(ctx context.Context, pool *pgxpool.Pool, send func(context.Context, outboxEntry) error) (accountMailWork, error) {
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	result, err := pruneAccountMail(ctx, pool)
	if err != nil {
		return result, err
	}

	var row accountMailClaim
	nonce := make([]byte, 16)
	rand.Read(nonce)
	err = pool.QueryRow(ctx, `
		WITH next AS (
			SELECT kind, token_digest
			FROM citizens.account_mail_queue
			WHERE payload IS NOT NULL AND attempts < $1 AND next_attempt_at <= statement_timestamp()
				AND expires_at > statement_timestamp() + interval '10 seconds'
			ORDER BY next_attempt_at, kind, token_digest
			LIMIT 1 FOR UPDATE SKIP LOCKED
		)
		UPDATE citizens.account_mail_queue AS q
		SET attempts = q.attempts + 1, claim_nonce = $2,
			next_attempt_at = statement_timestamp() + interval '15 seconds'
		FROM next WHERE q.kind = next.kind AND q.token_digest = next.token_digest
		RETURNING q.kind, q.token_digest, q.claim_nonce, q.payload, q.attempts
	`, accountMailMaxAttempts, nonce).Scan(&row.kind, &row.digest, &row.nonce, &row.payload, &row.attempt)
	if errors.Is(err, pgx.ErrNoRows) {
		result.Outcome = accountMailIdle
		return result, nil
	}
	if err != nil {
		return result, errors.New("could not claim Citizens account email")
	}
	result.Outcome, err = q.processClaim(ctx, pool, row, send)
	return result, err
}

func (q *accountMailQueue) processClaim(ctx context.Context, pool *pgxpool.Pool, row accountMailClaim, send func(context.Context, outboxEntry) error) (accountMailOutcome, error) {
	plain, err := q.protect.Open(nil, nil, row.payload, accountMailAAD(row.kind, row.digest))
	if err != nil {
		// Leave the encrypted entry intact and let the bounded lease expire.
		return "", errors.New("could not decrypt Citizens account email")
	}
	var entry outboxEntry
	if json.Unmarshal(plain, &entry) != nil || entry.Kind != row.kind {
		return "", errors.New("could not decode Citizens account email")
	}

	// A later reset request or completed verification can supersede this email.
	var expired, pending bool
	err = pool.QueryRow(ctx, `
		SELECT q.expires_at <= statement_timestamp() + interval '5 seconds', EXISTS (
			SELECT 1 FROM (`+pendingAccountMailIssue+`) AS issue
			WHERE issue.email = $3 AND issue.expires_at > statement_timestamp()
		)
		FROM citizens.account_mail_queue AS q
		WHERE q.kind = $1 AND q.token_digest = $2 AND q.claim_nonce = $4
	`, row.kind, row.digest, entry.To, row.nonce).Scan(&expired, &pending)
	if errors.Is(err, pgx.ErrNoRows) {
		return accountMailStale, nil
	}
	if err != nil {
		return "", errors.New("could not confirm pending Citizens account email")
	}
	if expired {
		return settleAccountMail(ctx, pool, row, accountMailExpired, 0)
	}
	if !pending {
		return settleAccountMail(ctx, pool, row, accountMailSuperseded, 0)
	}

	sendCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	deliveryErr := send(sendCtx, entry)
	cancel()
	outcome, delaySeconds := accountMailAccepted, 0
	if deliveryErr != nil {
		var retryable interface{ Retryable() bool }
		switch {
		case errors.Is(deliveryErr, context.DeadlineExceeded),
			errors.Is(deliveryErr, context.Canceled),
			errors.As(deliveryErr, &retryable) && retryable.Retryable():
			if row.attempt == accountMailMaxAttempts {
				outcome = accountMailExhausted
			} else {
				outcome, delaySeconds = accountMailRetryScheduled, 15*(1<<uint(row.attempt-1))
			}
		default:
			outcome = accountMailRejected
		}
	}
	return settleAccountMail(ctx, pool, row, outcome, delaySeconds)
}

// A stale worker cannot settle another worker's claim. Clearing the payload
// retains a deduplication tombstone until the queue deadline.
func settleAccountMail(ctx context.Context, pool *pgxpool.Pool, row accountMailClaim, outcome accountMailOutcome, delaySeconds int) (accountMailOutcome, error) {
	var scheduled bool
	err := pool.QueryRow(ctx, `
		UPDATE citizens.account_mail_queue
		SET claim_nonce = NULL,
			payload = CASE WHEN $4 = 0 OR expires_at <= statement_timestamp() +
				make_interval(secs => $4::int + 10) THEN NULL ELSE payload END,
			next_attempt_at = statement_timestamp() + make_interval(secs => $4::int)
		WHERE kind = $1 AND token_digest = $2 AND claim_nonce = $3
		RETURNING payload IS NOT NULL
	`, row.kind, row.digest, row.nonce, delaySeconds).Scan(&scheduled)
	if errors.Is(err, pgx.ErrNoRows) {
		return accountMailStale, nil
	}
	if err != nil {
		return "", errors.New("could not settle Citizens account email")
	}
	if outcome == accountMailRetryScheduled && !scheduled {
		return accountMailExpired, nil
	}
	return outcome, nil
}

func pruneAccountMail(ctx context.Context, pool *pgxpool.Pool) (accountMailWork, error) {
	// Clear the bounded set of expired credentials even after worker death.
	var result accountMailWork
	err := pool.QueryRow(ctx, `
		WITH expired AS (
			SELECT kind, token_digest FROM citizens.account_mail_queue
			WHERE expires_at <= statement_timestamp()
			ORDER BY expires_at LIMIT 64 FOR UPDATE SKIP LOCKED
		), deleted AS (
			DELETE FROM citizens.account_mail_queue AS q USING expired
			WHERE q.kind = expired.kind AND q.token_digest = expired.token_digest
			RETURNING q.payload IS NOT NULL AS had_credential
		)
		SELECT count(*) FROM deleted WHERE had_credential
	`).Scan(&result.ExpiredPruned)
	if err != nil {
		return result, errors.New("could not prune expired Citizens account email")
	}
	exhausted, err := pool.Exec(ctx, `
		WITH exhausted AS (
			SELECT kind, token_digest FROM citizens.account_mail_queue
			WHERE payload IS NOT NULL AND attempts = $1 AND next_attempt_at <= statement_timestamp()
			ORDER BY next_attempt_at LIMIT 64 FOR UPDATE SKIP LOCKED
		)
		UPDATE citizens.account_mail_queue AS q SET payload = NULL, claim_nonce = NULL
		FROM exhausted WHERE q.kind = exhausted.kind AND q.token_digest = exhausted.token_digest
	`, accountMailMaxAttempts)
	if err != nil {
		return result, errors.New("could not prune exhausted Citizens account email")
	}
	result.ExhaustedPruned = exhausted.RowsAffected()
	return result, nil
}
