package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	_ "embed"
	"errors"
	"log"
	"net/http"
	"net/url"
	"unicode/utf16"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

//go:embed migrations/007_mailbox_enrollments.sql
var hostedEnrollmentMigration string

//go:embed migrations/018_existing_account_mail.sql
var existingAccountMailMigration string

const hostedEnrollmentSchemaProbe = `
	SELECT email, token_digest, expires_at, window_started_at, sends_in_window, next_send_at
	FROM citizens.mailbox_enrollments LIMIT 0
`

const existingAccountNoticeSchemaProbe = `
	SELECT account_id, token_digest, expires_at, window_started_at, sends_in_window, next_send_at
	FROM citizens.existing_account_notices LIMIT 0
`

type enrollmentEnqueue func(context.Context, pgx.Tx, outboxEntry) (bool, error)

const (
	startEnrollmentPath     = "/api/auth/start-enrollment"
	completeEnrollmentPath  = "/api/auth/complete-enrollment"
	enrollmentDetailsPath   = "/api/auth/enrollment-details"
	enrollmentMailKind      = "enrollment"
	existingAccountMailKind = "existing-account"
)

var (
	errEnrollmentMailUnavailable = errors.New("Citizens enrollment mail queue unavailable")
	errEnrollmentExpired         = errors.New("Citizens enrollment link expired")
)

func (s *signup) registerHostedEnrollment(mux *http.ServeMux, enqueue enrollmentEnqueue) {
	mux.HandleFunc("POST "+startEnrollmentPath, s.protect("POST", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Email string `json:"email"`
		}
		if !readSignupJSON(w, r, &body) {
			return
		}
		email := normalizeEmail(body.Email)
		if email == "" {
			authError(w, http.StatusBadRequest, "Enter a valid email address.")
			return
		}
		if err := s.issueHostedEnrollment(r.Context(), email, r.Header.Get("Origin"), enqueue); err != nil {
			// A queue outage must not identify which addresses are eligible.
			log.Print("Citizens enrollment mail could not be queued")
		}
		authJSON(w, http.StatusOK, map[string]bool{"status": true})
	}))
	mux.HandleFunc("POST "+completeEnrollmentPath, s.protect("POST", s.completeHostedEnrollment))
	mux.HandleFunc("POST "+enrollmentDetailsPath, s.protect("POST", s.hostedEnrollmentDetails))
}

func (s *signup) enrollmentLinkURL(requestOrigin, rawToken string) string {
	walletOrigin := s.walletOrigin
	if s.edge != nil && s.edge.walletOrigin != nil {
		walletOrigin = s.edge.walletOrigin
	}
	var link url.URL
	if walletOrigin != nil && requestOrigin == walletOrigin.String() {
		link = *walletOrigin
		link.Path = "/"
	} else {
		link = *s.origin
		link.Path = "/citizens/"
	}
	link.Fragment = url.Values{"enroll": {rawToken}}.Encode()
	return link.String()
}

func (s *signup) existingAccountLinkURL(requestOrigin, rawToken string) string {
	walletOrigin := s.walletOrigin
	if s.edge != nil && s.edge.walletOrigin != nil {
		walletOrigin = s.edge.walletOrigin
	}
	var link url.URL
	if walletOrigin != nil && requestOrigin == walletOrigin.String() {
		link = *walletOrigin
		link.Path = "/"
	} else {
		link = *s.origin
		link.Path = "/citizens/"
	}
	link.Fragment = url.Values{"signin": {rawToken}}.Encode()
	return link.String()
}

func (s *signup) issueExistingAccountNoticeTx(ctx context.Context, tx pgx.Tx, email, requestOrigin string, enqueue enrollmentEnqueue) error {
	var accountID pgtype.UUID
	err := tx.QueryRow(ctx, `
		SELECT id FROM citizens.accounts WHERE email = $1 AND email_verified_at IS NOT NULL FOR SHARE
	`, email).Scan(&accountID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO citizens.existing_account_notices (account_id)
		VALUES ($1)
		ON CONFLICT (account_id) DO NOTHING
	`, accountID); err != nil {
		return err
	}
	var lockedID pgtype.UUID
	if err := tx.QueryRow(ctx, `
		SELECT account_id FROM citizens.existing_account_notices WHERE account_id = $1 FOR UPDATE
	`, accountID).Scan(&lockedID); err != nil {
		return err
	}
	var token [32]byte
	rand.Read(token[:])
	digest := sha256.Sum256(token[:])
	result, err := tx.Exec(ctx, `
		UPDATE citizens.existing_account_notices
		SET token_digest = $2,
		    expires_at = statement_timestamp() + interval '15 minutes',
		    next_send_at = statement_timestamp() + interval '2 minutes',
		    sends_in_window = CASE
		        WHEN window_started_at + interval '1 hour' <= statement_timestamp() THEN 1
		        ELSE sends_in_window + 1
		    END,
		    window_started_at = CASE
		        WHEN window_started_at + interval '1 hour' <= statement_timestamp() THEN statement_timestamp()
		        ELSE window_started_at
		    END
		WHERE account_id = $1 AND next_send_at <= statement_timestamp()
		  AND (sends_in_window < 5 OR window_started_at + interval '1 hour' <= statement_timestamp())
	`, lockedID, digest[:])
	if err != nil || result.RowsAffected() == 0 {
		return err
	}
	href := s.existingAccountLinkURL(requestOrigin, tokenEncoding.EncodeToString(token[:]))
	queued, err := enqueue(ctx, tx, outboxEntry{To: email, URL: href, Kind: existingAccountMailKind})
	if err == nil && !queued {
		return errEnrollmentMailUnavailable
	}
	return err
}

func (s *signup) issueHostedEnrollment(ctx context.Context, email, requestOrigin string, enqueue enrollmentEnqueue) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `
			INSERT INTO citizens.mailbox_enrollments (email)
			SELECT $1 WHERE NOT EXISTS (
				SELECT 1 FROM citizens.accounts WHERE email = $1 AND email_verified_at IS NOT NULL
			)
			ON CONFLICT (email) DO NOTHING
		`, email); err != nil {
			return err
		}

		// Both issuing and consuming a link take this row lock. Read again
		// after the lock to get a current view of the account and DB clock.
		var lockedEmail string
		err := tx.QueryRow(ctx, `
			SELECT email FROM citizens.mailbox_enrollments WHERE email = $1 FOR UPDATE
		`, email).Scan(&lockedEmail)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}

		var token [32]byte
		rand.Read(token[:])
		digest := sha256.Sum256(token[:])
		result, err := tx.Exec(ctx, `
			UPDATE citizens.mailbox_enrollments
			SET token_digest = $2,
			    expires_at = statement_timestamp() + interval '15 minutes',
			    next_send_at = statement_timestamp() + interval '2 minutes',
			    sends_in_window = CASE
			        WHEN window_started_at + interval '1 hour' <= statement_timestamp() THEN 1
			        ELSE sends_in_window + 1
			    END,
			    window_started_at = CASE
			        WHEN window_started_at + interval '1 hour' <= statement_timestamp() THEN statement_timestamp()
			        ELSE window_started_at
			    END
			WHERE email = $1 AND next_send_at <= statement_timestamp()
			  AND (sends_in_window < 5 OR window_started_at + interval '1 hour' <= statement_timestamp())
			  AND NOT EXISTS (
			      SELECT 1 FROM citizens.accounts WHERE email = $1 AND email_verified_at IS NOT NULL
			  )
		`, lockedEmail, digest[:])
		if err != nil {
			return err
		}
		if result.RowsAffected() == 0 {
			return s.issueExistingAccountNoticeTx(ctx, tx, email, requestOrigin, enqueue)
		}

		href := s.enrollmentLinkURL(requestOrigin, tokenEncoding.EncodeToString(token[:]))
		queued, err := enqueue(ctx, tx, outboxEntry{To: lockedEmail, URL: href, Kind: enrollmentMailKind})
		if err == nil && !queued {
			return errEnrollmentMailUnavailable
		}
		return err
	})
}

// hostedEnrollmentDetails lets a mailbox-link holder see the username without
// consuming the link or changing account state. The token stays in a POST body.
func (s *signup) hostedEnrollmentDetails(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Token string `json:"token"`
	}
	if !readSignupJSON(w, r, &body) {
		return
	}
	if len(body.Token) != tokenEncoding.EncodedLen(32) {
		invalidHostedEnrollment(w)
		return
	}
	raw, err := tokenEncoding.DecodeString(body.Token)
	if err != nil || len(raw) != 32 {
		invalidHostedEnrollment(w)
		return
	}
	email, err := s.activeEnrollmentEmail(r.Context(), sha256.Sum256(raw))
	if errors.Is(err, pgx.ErrNoRows) {
		invalidHostedEnrollment(w)
		return
	}
	if err != nil {
		signupUnavailable(w)
		return
	}
	authJSON(w, http.StatusOK, map[string]string{"email": email})
}

func (s *signup) activeEnrollmentEmail(ctx context.Context, digest [32]byte) (string, error) {
	var email string
	err := s.pool.QueryRow(ctx, `
  SELECT email FROM citizens.mailbox_enrollments WHERE token_digest = $1 AND expires_at > statement_timestamp()
 `, digest[:]).Scan(&email)
	return email, err
}

func (s *signup) completeHostedEnrollment(w http.ResponseWriter, r *http.Request) {
	if s.sharedAuthEnabled {
		authError(w, http.StatusConflict, "Refresh the account page to finish using secure registration.")
		return
	}
	var body struct {
		Token        string `json:"token"`
		Password     string `json:"password"`
		LotusUpdates bool   `json:"lotusUpdates"`
	}
	if !readSignupJSON(w, r, &body) {
		return
	}
	if len(body.Token) != tokenEncoding.EncodedLen(32) {
		invalidHostedEnrollment(w)
		return
	}
	raw, err := tokenEncoding.DecodeString(body.Token)
	if err != nil || len(raw) != 32 {
		invalidHostedEnrollment(w)
		return
	}
	if length := len(utf16.Encode([]rune(body.Password))); length < 12 || length > 128 {
		authError(w, http.StatusBadRequest, "Choose a password of 12 to 128 characters.")
		return
	}
	digest := sha256.Sum256(raw)
	ctx := r.Context()

	email, err := s.activeEnrollmentEmail(ctx, digest)
	if errors.Is(err, pgx.ErrNoRows) {
		invalidHostedEnrollment(w)
		return
	}
	if err != nil {
		signupUnavailable(w)
		return
	}

	select {
	case s.hashes <- struct{}{}:
	default:
		authError(w, http.StatusTooManyRequests, "Give it a moment and try again.")
		return
	}
	hash := passwordHash(body.Password)
	<-s.hashes

	complete, err := s.activateHostedEnrollment(ctx, email, digest, hash, body.LotusUpdates)
	if err != nil {
		signupUnavailable(w)
		return
	}
	if !complete {
		invalidHostedEnrollment(w)
		return
	}
	authJSON(w, http.StatusOK, map[string]bool{"status": true})
}

func (s *signup) activateHostedEnrollment(ctx context.Context, email string, digest [32]byte, hash string, lotusUpdates bool) (bool, error) {
	var activated bool
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var lockedEmail string
		err := tx.QueryRow(ctx, `
			SELECT email FROM citizens.mailbox_enrollments WHERE email = $1 FOR UPDATE
		`, email).Scan(&lockedEmail)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}

		// Check expiry after the lock. Waiting for a concurrent request must
		// not extend the lifetime of a link.
		var active bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (
			    SELECT 1 FROM citizens.mailbox_enrollments
			    WHERE email = $1 AND token_digest = $2 AND expires_at > statement_timestamp()
			)
		`, lockedEmail, digest[:]).Scan(&active); err != nil || !active {
			return err
		}

		var id pgtype.UUID
		rand.Read(id.Bytes[:])
		id.Bytes[6] = id.Bytes[6]&0x0f | 0x40
		id.Bytes[8] = id.Bytes[8]&0x3f | 0x80
		id.Valid = true
		err = tx.QueryRow(ctx, `
			INSERT INTO citizens.accounts AS account (id, email, name, password_hash, created_at, email_verified_at)
			VALUES ($1, $2, 'Lotus member', $3, statement_timestamp(), statement_timestamp())
			ON CONFLICT (email) DO UPDATE SET
			    name = EXCLUDED.name,
			    password_hash = EXCLUDED.password_hash,
			    email_verified_at = EXCLUDED.email_verified_at
			WHERE account.email_verified_at IS NULL
			RETURNING id
		`, id, lockedEmail, hash).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}

		if lotusUpdates {
			if err := optInAtEnrollment(ctx, tx, id); err != nil {
				return err
			}
		}

		// An unverified legacy record may contain attacker-chosen details.
		// Replace its password and invalidate all handles bound to that row.
		for _, query := range []string{
			"DELETE FROM citizens.email_verifications WHERE account_id = $1",
			"DELETE FROM citizens.password_resets WHERE account_id = $1",
			"DELETE FROM citizens.sessions WHERE account_id = $1",
		} {
			if _, err := tx.Exec(ctx, query, id); err != nil {
				return err
			}
		}
		result, err := tx.Exec(ctx, `
			UPDATE citizens.mailbox_enrollments SET token_digest = NULL, expires_at = NULL
			WHERE email = $1 AND expires_at > clock_timestamp()
		`, lockedEmail)
		if err != nil {
			return err
		}
		if result.RowsAffected() != 1 {
			// The account lock could have delayed this write past expiry.
			return errEnrollmentExpired
		}
		activated = true
		return nil
	})
	if errors.Is(err, errEnrollmentExpired) {
		return false, nil
	}
	return activated && err == nil, err
}

func optInAtEnrollment(ctx context.Context, tx pgx.Tx, id pgtype.UUID) error {
	err := pgx.BeginFunc(ctx, tx, func(preference pgx.Tx) error {
		_, err := preference.Exec(ctx, `
			INSERT INTO citizens.newsletter_preferences AS previous
			    (account_id, consent_email, email_verified_at, subscribed, consent_version, changed_at, revision)
			SELECT id, email, email_verified_at, true, $2, statement_timestamp(), 1
			FROM citizens.accounts WHERE id = $1
			ON CONFLICT (account_id) DO UPDATE SET consent_email = excluded.consent_email,
			    email_verified_at = excluded.email_verified_at, subscribed = true,
			    consent_version = excluded.consent_version, changed_at = excluded.changed_at,
			    revision = previous.revision + 1
		`, id, newsletterConsentVersion)
		if err != nil {
			return err
		}
		var blocked bool
		err = preference.QueryRow(ctx, `
			SELECT citizens.newsletter_blocked_reason(id, email) IS NOT NULL
			FROM citizens.accounts WHERE id = $1
		`, id).Scan(&blocked)
		if err != nil {
			return err
		}
		if blocked {
			return errNewsletterOptInBlocked
		}
		return nil
	})
	if errors.Is(err, errNewsletterOptInBlocked) {
		return nil
	}
	return err
}

func invalidHostedEnrollment(w http.ResponseWriter) {
	authJSON(w, http.StatusBadRequest, map[string]string{
		"code": "INVALID_ENROLLMENT_TOKEN", "message": "This account link is invalid or has expired.",
	})
}
