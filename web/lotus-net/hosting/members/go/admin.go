package main

import (
	"context"
	_ "embed"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

//go:embed migrations/031_account_roles.sql
var accountRolesMigration string

// An account made with Vase alone has a placeholder here, not a mailbox.
const placeholderEmailSuffix = "@identity.lotus.invalid"

type permission string

const (
	seePeople    permission = "people"
	seeRoles     permission = "roles"
	writeUpdates permission = "updates" // drafts, publishing, and a test to oneself
	sendUpdates  permission = "send"    // to everyone; needs writeUpdates too
)

// rolePermissions is the one place that says what a role may do. A new role is
// a line here and rows in citizens.account_roles. Who has no row is a citizen;
// a role that is not listed here may do nothing. The privacy page says what
// these people can see: keep the two in step.
var rolePermissions = map[string][]permission{
	"admin": {seePeople, seeRoles, writeUpdates, sendUpdates},
}

// permissionsOf is what all the roles of an account allow together, sorted.
func permissionsOf(roles []string) []permission {
	var all []permission
	for _, role := range roles {
		all = append(all, rolePermissions[role]...)
	}
	slices.Sort(all)
	return slices.Compact(all)
}

type adminSession struct {
	accountID, email string
	fresh            bool // signed in within the last 5 minutes
	permissions      []permission
}

func (s *signup) registerAdmin(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/admin/people", s.protectAdmin("GET", seePeople, s.adminPeople))
}

// protectAdmin lets in a signed-in account with a role that has the needed
// permission. Everyone else, signed in or not, gets the same 404.
func (s *signup) protectAdmin(method string, needed permission, next adminHandler) http.HandlerFunc {
	return s.protect(method, func(w http.ResponseWriter, r *http.Request) {
		var admin adminSession
		var roles []string
		err := pgx.ErrNoRows
		if digest, ok := s.sessionDigest(r); ok {
			err = s.pool.QueryRow(r.Context(), `
				SELECT a.id::text, a.email, s.created_at > statement_timestamp() - interval '5 minutes',
				       ARRAY(SELECT role FROM citizens.account_roles WHERE account_id = a.id)
				FROM citizens.sessions s
				JOIN citizens.accounts a ON a.id = s.account_id
				WHERE s.token_digest = $1 AND s.expires_at > statement_timestamp()
				  AND a.email_verified_at IS NOT NULL`, digest[:]).
				Scan(&admin.accountID, &admin.email, &admin.fresh, &roles)
		}
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			sessionUnavailable(w)
			return
		}
		admin.permissions = permissionsOf(roles)
		if !slices.Contains(admin.permissions, needed) {
			authError(w, http.StatusNotFound, "Not found.")
			return
		}
		next(w, r, admin)
	})
}

// permissions only decides what the member's page offers. Every admin route
// checks again, so an error here just hides the tab.
func (s *signup) permissions(ctx context.Context, accountID string) []permission {
	var roles []string
	_ = s.pool.QueryRow(ctx, `SELECT ARRAY(SELECT role FROM citizens.account_roles WHERE account_id = $1::text::uuid)`, accountID).Scan(&roles)
	return permissionsOf(roles)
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
	Roles          []string   `json:"roles"` // null: not for the reader to see
}

func (s *signup) adminPeople(w http.ResponseWriter, r *http.Request, admin adminSession) {
	rows, err := s.pool.Query(r.Context(), `
		SELECT a.email, a.email_verified_at IS NOT NULL,
		       COALESCE(p.subscribed, false) AND b.reason IS NULL,
		       CASE WHEN p.consent_version IS NULL THEN '' WHEN p.consent_version LIKE 'default-on/%' THEN 'us' ELSE 'member' END,
		       COALESCE(b.reason, ''),
		       (SELECT address FROM citizens.wallet_links w
		        WHERE w.account_id = a.id AND w.address LIKE 'xpi1p%' ORDER BY w.revision DESC LIMIT 1),
		       a.created_at,
		       (SELECT max(day) FROM citizens.login_days d WHERE d.account_id = a.id),
		       CASE WHEN $1 THEN ARRAY(SELECT role FROM citizens.account_roles r WHERE r.account_id = a.id ORDER BY role) END
		FROM citizens.accounts a
		LEFT JOIN citizens.newsletter_preferences p ON p.account_id = a.id
		     AND p.consent_email = a.email AND p.email_verified_at = a.email_verified_at
		CROSS JOIN LATERAL (SELECT citizens.newsletter_blocked_reason(a.id, a.email) AS reason) b
		ORDER BY a.created_at DESC, a.id`, slices.Contains(admin.permissions, seeRoles))
	if err != nil {
		sessionUnavailable(w)
		return
	}
	people, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (adminPerson, error) {
		var person adminPerson
		var email string
		err := row.Scan(&email, &person.Verified, &person.Updates, &person.UpdatesBy, &person.UpdatesBlocked,
			&person.Address, &person.Joined, &person.LastSignIn, &person.Roles)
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
