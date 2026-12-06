package main

import (
	"errors"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type authoritySessionInfo struct {
	SessionID       string    `json:"sessionId"`
	AuthenticatedAt time.Time `json:"authenticatedAt"`
	ExpiresAt       time.Time `json:"expiresAt"`
	Method          string    `json:"method"`
	Current         bool      `json:"current"`
}

func (s *signup) authoritySessions(w http.ResponseWriter, r *http.Request) {
	p, err := s.authSession(r.Context(), r, true)
	if err != nil {
		authorityFailure(w, err)
		return
	}
	if p.AuthMethod != "strong" {
		memberUnauthorized(w)
		return
	}
	sessions := make([]authoritySessionInfo, 0)
	ctx := r.Context()
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lockAuthoritySession(ctx, tx, p, true); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `SELECT session_id::text,created_at,expires_at,auth_method,token_digest=$2
          FROM citizens.sessions WHERE account_id=$1 AND expires_at>clock_timestamp()
          ORDER BY created_at DESC,session_id`, p.AccountID, p.Digest[:])
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var v authoritySessionInfo
			if err := rows.Scan(&v.SessionID, &v.AuthenticatedAt, &v.ExpiresAt, &v.Method, &v.Current); err != nil {
				return err
			}
			v.AuthenticatedAt = v.AuthenticatedAt.UTC()
			v.ExpiresAt = v.ExpiresAt.UTC()
			sessions = append(sessions, v)
		}
		return rows.Err()
	})
	if err != nil {
		authorityFailure(w, err)
		return
	}
	authJSON(w, http.StatusOK, map[string]any{"sessions": sessions})
}

func (s *signup) revokeAuthoritySession(w http.ResponseWriter, r *http.Request) {
	var body struct {
		SessionID string `json:"sessionId"`
	}
	if !readAuthorityJSON(w, r, &body) {
		return
	}
	id, err := uuid.Parse(body.SessionID)
	if err != nil || id.String() != body.SessionID || id == uuid.Nil {
		authError(w, http.StatusBadRequest, "Invalid session.")
		return
	}
	p, err := s.authSession(r.Context(), r, true)
	if err != nil {
		authorityFailure(w, err)
		return
	}
	if p.AuthMethod != "strong" {
		memberUnauthorized(w)
		return
	}
	var current bool
	ctx := r.Context()
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lockAuthoritySession(ctx, tx, p, true); err != nil {
			return err
		}
		// Deleting the session cascades to all outstanding Vase assertion
		// digests. The online verification endpoint immediately denies them.
		err := tx.QueryRow(ctx, `DELETE FROM citizens.sessions WHERE account_id=$1 AND session_id=$2 RETURNING token_digest=$3`,
			p.AccountID, id.String(), p.Digest[:]).Scan(&current)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		} // do not disclose another account
		return err
	})
	if err != nil {
		authorityFailure(w, err)
		return
	}
	if current {
		s.setSessionCookie(w, "", -1)
	}
	authJSON(w, http.StatusOK, map[string]bool{"status": true, "current": current})
}
