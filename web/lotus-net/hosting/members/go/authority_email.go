package main

import (
	"errors"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"net/http"
	"net/url"
	"time"
)

func (s *signup) registerAuthorityEmail(mux *http.ServeMux, c *sharedAuthConfig, enqueue enrollmentEnqueue) {
	mux.HandleFunc("POST /api/auth/email-change/start", s.protect("POST", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Email string `json:"email"`
		}
		if !readAuthorityJSON(w, r, &body) {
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
		email := normalizeEmail(body.Email)
		if email == "" || email == p.Email {
			authError(w, http.StatusBadRequest, "Choose a different valid email address.")
			return
		}
		if !s.checkOpaqueRate(w, r, c, "email-change", p.AccountID.String()) {
			return
		}
		ctx := r.Context()
		err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
			if err := lockAuthoritySession(ctx, tx, p, true); err != nil {
				return err
			}
			var unavailable bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM citizens.accounts WHERE email=$1)`, email).Scan(&unavailable); err != nil {
				return err
			}
			if unavailable {
				return nil
			}
			token, digest := newAuthorityToken()
			// One active challenge per account and bounded sends. Do not allow
			// replacing a live challenge until at least two minutes have passed.
			result, err := tx.Exec(ctx, `
                INSERT INTO citizens.email_changes(account_id,new_email,credential_epoch,token_digest,expires_at)
                VALUES($1,$2,$3,$4,clock_timestamp()+interval '15 minutes')
                ON CONFLICT(account_id) DO UPDATE SET new_email=EXCLUDED.new_email,credential_epoch=EXCLUDED.credential_epoch,token_digest=EXCLUDED.token_digest,expires_at=EXCLUDED.expires_at
                WHERE citizens.email_changes.expires_at<=clock_timestamp()+interval '13 minutes' OR citizens.email_changes.credential_epoch<>EXCLUDED.credential_epoch
            `, p.AccountID, email, p.CredentialEpoch, digest[:])
			if err != nil || result.RowsAffected() == 0 {
				return err
			}
			link := *s.origin
			link.Path = "/citizens/"
			link.Fragment = url.Values{"email-change": {token}}.Encode()
			queued, err := enqueue(ctx, tx, outboxEntry{To: email, Kind: "email-change", URL: link.String()})
			if err != nil {
				return err
			}
			if !queued {
				return errors.New("email change mail queue unavailable")
			}
			return nil
		})
		if errors.Is(err, errAuthorityUnauthorized) {
			memberUnauthorized(w)
			return
		}
		// Do not distinguish existing address or mail outage.
		authJSON(w, http.StatusOK, map[string]bool{"status": true})
	}))
	mux.HandleFunc("POST /api/auth/email-change/finish", s.protect("POST", s.finishAuthorityEmail))
}
func (s *signup) finishAuthorityEmail(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Token string `json:"token"`
	}
	if !readAuthorityJSON(w, r, &body) {
		return
	}
	digest, ok := authorityTokenDigest(body.Token)
	if !ok {
		memberUnauthorized(w)
		return
	}
	ctx := r.Context()
	p, err := s.authSession(ctx, r, true)
	if err != nil {
		authorityFailure(w, err)
		return
	}
	if p.AuthMethod != "strong" || p.CredentialEpoch >= maxCredentialEpoch {
		memberUnauthorized(w)
		return
	}
	var email, token string
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lockAuthoritySession(ctx, tx, p, true); err != nil {
			return err
		}
		var pending bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM citizens.opaque_flows WHERE account_id=$1 AND kind='change')`, p.AccountID).Scan(&pending); err != nil {
			return err
		}
		if pending {
			return errRotationNotReady
		}
		err := tx.QueryRow(ctx, `DELETE FROM citizens.email_changes WHERE account_id=$1 AND credential_epoch=$2 AND token_digest=$3 AND expires_at>clock_timestamp() RETURNING new_email`,
			p.AccountID, p.CredentialEpoch, digest[:]).Scan(&email)
		if errors.Is(err, pgx.ErrNoRows) {
			return errAuthorityUnauthorized
		}
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE citizens.accounts SET email=$2,email_verified_at=clock_timestamp(),credential_epoch=credential_epoch+1 WHERE id=$1`, p.AccountID, email)
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return errAuthorityUnauthorized
		}
		if err != nil {
			return err
		}
		for _, query := range []string{"DELETE FROM citizens.password_resets WHERE account_id=$1", "DELETE FROM citizens.email_verifications WHERE account_id=$1", "DELETE FROM citizens.sessions WHERE account_id=$1"} {
			if _, err := tx.Exec(ctx, query, p.AccountID); err != nil {
				return err
			}
		}
		token, err = newAuthoritySession(ctx, tx, p.AccountID, p.CredentialEpoch+1, nil)
		return err
	})
	if errors.Is(err, errRotationNotReady) {
		authError(w, http.StatusConflict, "Finish or cancel your password change first.")
		return
	}
	if err != nil {
		authorityFailure(w, err)
		return
	}
	s.setSessionCookie(w, token, int(sessionLifetime/time.Second))
	authJSON(w, http.StatusOK, struct {
		AccountID       string `json:"accountId"`
		Email           string `json:"email"`
		CredentialEpoch int64  `json:"credentialEpoch"`
	}{p.AccountID.String(), email, p.CredentialEpoch + 1})
}
