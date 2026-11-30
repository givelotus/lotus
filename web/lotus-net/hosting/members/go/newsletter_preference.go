package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed migrations/004_newsletter_preference.sql
var newsletterPreferenceMigration string

//go:embed migrations/009_newsletter_projection.sql
var newsletterProjectionMigration string

const newsletterProjectionSchemaProbe = `
	SELECT revision, applied_revision, requested_at FROM citizens.newsletter_projection LIMIT 0
`

const newsletterPreferenceSchemaVersion = 4
const newsletterConsentVersion = "lotus-updates/1"
const newsletterPreferenceSchemaProbe = `
	SELECT account_id, consent_email, email_verified_at, subscribed, consent_version, changed_at, revision
	FROM citizens.newsletter_preferences LIMIT 0
`

var (
	errNewsletterOptInBlocked  = errors.New("newsletter opt-in blocked during save")
	errNewsletterScopeChanged  = errors.New("newsletter session or preference changed")
	errInvalidNewsletterChoice = errors.New("choose whether to receive Lotus Updates")
)

type newsletterPreferenceFields struct {
	Subscribed         bool   `json:"subscribed"`
	NewsletterDelivery string `json:"newsletterDelivery"`
	UpdatesSession     string `json:"updatesSession"`
}

type newsletterPreferenceState struct {
	verifiedAt    time.Time
	revision      int64
	subscribed    bool
	blockedReason string
}

const selectNewsletterPreference = `
	SELECT a.email_verified_at, COALESCE(p.revision, 0),
	       COALESCE(p.subscribed AND p.consent_email = a.email AND p.email_verified_at = a.email_verified_at, false),
	       COALESCE(citizens.newsletter_blocked_reason(a.id, a.email), '')
	FROM citizens.accounts a
	LEFT JOIN citizens.newsletter_preferences p ON p.account_id = a.id
	WHERE a.id = $1::text::uuid AND a.email = $2 AND a.email_verified_at IS NOT NULL
`

type newsletterPreferenceQueryer interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

func queryNewsletterPreference(ctx context.Context, database newsletterPreferenceQueryer, accountID, email string) (newsletterPreferenceState, error) {
	var preference newsletterPreferenceState
	err := database.QueryRow(ctx, selectNewsletterPreference, accountID, email).
		Scan(&preference.verifiedAt, &preference.revision, &preference.subscribed, &preference.blockedReason)
	if errors.Is(err, pgx.ErrNoRows) {
		err = errNewsletterScopeChanged
	}
	return preference, err
}

func (state newsletterPreferenceState) fields(accountID, email string, sessionDigest [sha256.Size]byte) newsletterPreferenceFields {
	// The session digest stays server-side. Bind the visible request scope to
	// the verified address generation and revision as well as this session.
	key := hmac.New(sha256.New, sessionDigest[:])
	fmt.Fprintf(key, "lotus-updates-session/v1\x00%s\x00%s\x00%d\x00%d",
		accountID, email, state.verifiedAt.UnixMicro(), state.revision)

	delivery := "off"
	switch {
	case state.blockedReason == "unsubscribed":
		delivery = "unsubscribed"
	case state.blockedReason != "":
		delivery = "suppressed"
	case state.subscribed:
		delivery = "unconfirmed"
	}
	return newsletterPreferenceFields{
		Subscribed: state.subscribed && state.blockedReason == "", NewsletterDelivery: delivery,
		UpdatesSession: base64.RawURLEncoding.EncodeToString(key.Sum(nil)),
	}
}

// The caller supplies the subject and secret digest of an authenticated session.
func readNewsletterPreference(ctx context.Context, pool *pgxpool.Pool, accountID, email string, sessionDigest [sha256.Size]byte) (newsletterPreferenceFields, error) {
	state, err := queryNewsletterPreference(ctx, pool, accountID, email)
	if err != nil {
		return newsletterPreferenceFields{}, err
	}
	return state.fields(accountID, email, sessionDigest), nil
}

// The caller must enforce the production origin and authenticate the session.
func saveNewsletterPreference(ctx context.Context, pool *pgxpool.Pool, accountID, email string, sessionDigest [sha256.Size]byte, suppliedScope string, subscribed bool) (newsletterPreferenceFields, error) {
	var fields newsletterPreferenceFields
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		// Lock the account even when its default-off preference has no row yet.
		// Read the preference in a second statement after acquiring this lock so
		// a competing writer's committed revision is visible.
		var locked int
		err := tx.QueryRow(ctx, `
			SELECT 1 FROM citizens.accounts
			WHERE id = $1::text::uuid AND email = $2 AND email_verified_at IS NOT NULL
			FOR UPDATE
		`, accountID, email).Scan(&locked)
		if errors.Is(err, pgx.ErrNoRows) {
			return errNewsletterScopeChanged
		}
		if err != nil {
			return err
		}

		// Recovery locks the account first and then revokes its sessions.
		// Take the matching session lock in that order to serialize with
		// recovery and sign-out. Check expiry after acquiring it.
		var active bool
		err = tx.QueryRow(ctx, `
			WITH locked_session AS MATERIALIZED (
				SELECT expires_at FROM citizens.sessions
				WHERE token_digest = $1 AND account_id = $2::text::uuid
				FOR SHARE
			)
			SELECT expires_at > clock_timestamp() FROM locked_session
		`, sessionDigest[:], accountID).Scan(&active)
		if errors.Is(err, pgx.ErrNoRows) {
			return errNewsletterScopeChanged
		}
		if err != nil {
			return err
		}
		if !active {
			return errNewsletterScopeChanged
		}

		state, err := queryNewsletterPreference(ctx, tx, accountID, email)
		if err != nil {
			return err
		}
		fields = state.fields(accountID, email, sessionDigest)
		if !hmac.Equal([]byte(suppliedScope), []byte(fields.UpdatesSession)) {
			return errNewsletterScopeChanged
		}
		if (subscribed && state.blockedReason != "") || state.subscribed == subscribed {
			return nil
		}

		var nextRevision int64
		err = tx.QueryRow(ctx, `
			INSERT INTO citizens.newsletter_preferences AS preference
				(account_id, consent_email, email_verified_at, subscribed, consent_version, changed_at, revision)
			VALUES ($1::text::uuid, $2, $3, $4, $5, statement_timestamp(), 1)
			ON CONFLICT (account_id) DO UPDATE SET
				consent_email = excluded.consent_email,
				email_verified_at = excluded.email_verified_at,
				subscribed = excluded.subscribed,
				consent_version = excluded.consent_version,
				changed_at = excluded.changed_at,
				revision = preference.revision + 1
			RETURNING revision
		`, accountID, email, state.verifiedAt, subscribed, newsletterConsentVersion).Scan(&nextRevision)
		if err != nil {
			return err
		}
		if subscribed {
			// The write trigger now holds the email's projection lock. A callback
			// can have acquired it first while the email had no account to lock.
			err := tx.QueryRow(ctx, `
				SELECT COALESCE(citizens.newsletter_blocked_reason($1::text::uuid, $2), '')
			`, accountID, email).Scan(&state.blockedReason)
			if err != nil {
				return err
			}
			if state.blockedReason != "" {
				fields = state.fields(accountID, email, sessionDigest)
				return errNewsletterOptInBlocked
			}
		}
		state.revision = nextRevision
		state.subscribed = subscribed
		fields = state.fields(accountID, email, sessionDigest)
		return nil
	})
	if errors.Is(err, errNewsletterOptInBlocked) {
		return fields, nil
	}
	if err != nil {
		return newsletterPreferenceFields{}, err
	}
	return fields, nil
}

func parseNewsletterChoice(w http.ResponseWriter, r *http.Request) (bool, error) {
	contentType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || contentType != "application/json" {
		return false, errInvalidNewsletterChoice
	}
	var body struct {
		Subscribed *bool `json:"subscribed"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&body); err != nil || body.Subscribed == nil {
		return false, errInvalidNewsletterChoice
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return false, errInvalidNewsletterChoice
	}
	return *body.Subscribed, nil
}
