package main

import (
	"context"
	_ "embed"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

//go:embed migrations/027_admins.sql
var adminsMigration string

// An account made with Vase alone has a placeholder here, not a mailbox.
const placeholderEmailSuffix = "@identity.lotus.invalid"

type adminSession struct {
	accountID, email string
	fresh            bool // signed in within the last 5 minutes
}

func (s *signup) registerAdmin(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/admin/people", s.protectAdmin("GET", s.adminPeople))
}

// protectAdmin answers everyone but a signed-in admin with the same 404,
// whether they are signed in or not.
func (s *signup) protectAdmin(method string, next func(http.ResponseWriter, *http.Request, adminSession)) http.HandlerFunc {
	return s.protect(method, func(w http.ResponseWriter, r *http.Request) {
		var admin adminSession
		err := pgx.ErrNoRows
		if digest, ok := s.sessionDigest(r); ok {
			err = s.pool.QueryRow(r.Context(), `
				SELECT a.id::text, a.email, s.created_at > statement_timestamp() - interval '5 minutes'
				FROM citizens.sessions s
				JOIN citizens.accounts a ON a.id = s.account_id
				JOIN citizens.admins USING (account_id)
				WHERE s.token_digest = $1 AND s.expires_at > statement_timestamp()
				  AND a.email_verified_at IS NOT NULL`, digest[:]).
				Scan(&admin.accountID, &admin.email, &admin.fresh)
		}
		if errors.Is(err, pgx.ErrNoRows) {
			authError(w, http.StatusNotFound, "Not found.")
			return
		}
		if err != nil {
			sessionUnavailable(w)
			return
		}
		next(w, r, admin)
	})
}

// isAdmin only decides whether the member's page offers the admin area. Every
// admin route checks again, so an error here just hides the tab.
func (s *signup) isAdmin(ctx context.Context, accountID string) bool {
	var admin bool
	err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT FROM citizens.admins WHERE account_id = $1::text::uuid)`, accountID).Scan(&admin)
	return err == nil && admin
}

type adminPerson struct {
	Email    *string `json:"email"` // null: made with Vase alone
	Verified bool    `json:"verified"`
	Updates  bool    `json:"updates"`
	// Who made the current choice: "member", "us", or "" when nobody has.
	UpdatesBy string `json:"updatesBy"`
	// Set when the mail provider reported an unsubscribe or a bad address.
	UpdatesBlocked string     `json:"updatesBlocked"`
	Address        *string    `json:"address"`
	Joined         time.Time  `json:"joined"`
	LastSignIn     *time.Time `json:"lastSignIn"`
}

func (s *signup) adminPeople(w http.ResponseWriter, r *http.Request, _ adminSession) {
	rows, err := s.pool.Query(r.Context(), `
		SELECT a.email, a.email_verified_at IS NOT NULL,
		       COALESCE(p.subscribed, false) AND b.reason IS NULL,
		       CASE WHEN p.consent_version IS NULL THEN '' WHEN p.consent_version LIKE 'default-on/%' THEN 'us' ELSE 'member' END,
		       COALESCE(b.reason, ''),
		       (SELECT address FROM citizens.wallet_links w
		        WHERE w.account_id = a.id AND w.address LIKE 'xpi1p%' ORDER BY w.revision DESC LIMIT 1),
		       a.created_at,
		       (SELECT max(day) FROM citizens.login_days d WHERE d.account_id = a.id)
		FROM citizens.accounts a
		LEFT JOIN citizens.newsletter_preferences p ON p.account_id = a.id
		     AND p.consent_email = a.email AND p.email_verified_at = a.email_verified_at
		CROSS JOIN LATERAL (SELECT citizens.newsletter_blocked_reason(a.id, a.email) AS reason) b
		ORDER BY a.created_at DESC, a.id`)
	if err != nil {
		sessionUnavailable(w)
		return
	}
	people, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (adminPerson, error) {
		var person adminPerson
		var email string
		err := row.Scan(&email, &person.Verified, &person.Updates, &person.UpdatesBy, &person.UpdatesBlocked,
			&person.Address, &person.Joined, &person.LastSignIn)
		if !strings.HasSuffix(email, placeholderEmailSuffix) {
			person.Email = &email
		}
		return person, err
	})
	if err != nil {
		sessionUnavailable(w)
		return
	}
	authJSON(w, http.StatusOK, map[string]any{"people": people})
}
