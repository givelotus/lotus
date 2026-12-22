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
	"time"
	"unicode/utf16"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

//go:embed migrations/003_password_reset.sql
var recoveryMigration string

//go:embed migrations/006_password_reset_cooldown.sql
var recoveryCooldownMigration string

const recoverySchemaProbe = "SELECT account_id, token_digest, expires_at FROM citizens.password_resets LIMIT 0"
const recoveryCooldownSchemaProbe = "SELECT password_reset_issued_at FROM citizens.accounts LIMIT 0"

const (
	requestResetPath    = "/api/auth/request-password-reset"
	resetPasswordPath   = "/api/auth/reset-password"
	resetPagePath       = "/review/reset-password/"
	hostedResetCooldown = time.Minute
	resetResponse       = "If this email belongs to a verified account, check for a reset link."
)

func (s *signup) registerRecovery(mux *http.ServeMux, deliver func(context.Context, outboxEntry) error) {
	s.registerRecoveryWithCooldown(mux, deliver, 0)
}

func (s *signup) registerRecoveryWithCooldown(mux *http.ServeMux, deliver func(context.Context, outboxEntry) error, cooldown time.Duration) {
	s.registerRecoveryRoutes(mux, deliver, nil, cooldown)
}

func (s *signup) registerRecoveryRoutes(mux *http.ServeMux, deliver func(context.Context, outboxEntry) error, enqueue enrollmentEnqueue, cooldown time.Duration) {
	mux.HandleFunc("POST "+requestResetPath, s.protect("POST", func(w http.ResponseWriter, r *http.Request) {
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
		token, err := s.issuePasswordReset(r.Context(), email, cooldown, enqueue)
		if err != nil {
			if enqueue == nil {
				signupUnavailable(w)
				return
			}
			log.Print("Citizens password reset could not be queued")
		}
		if token != "" && deliver != nil {
			if err := deliver(r.Context(), s.passwordResetMail(email, token)); err != nil {
				log.Print("Citizens password reset delivery failed")
			}
		}
		authJSON(w, http.StatusOK, map[string]any{"status": true, "message": resetResponse})
	}))
	mux.HandleFunc("POST "+resetPasswordPath, s.protect("POST", s.resetPassword))
}

func (s *signup) passwordResetMail(email, token string) outboxEntry {
	link := *s.origin
	link.Path = resetPagePath
	link.Fragment = url.Values{"reset": {token}}.Encode()
	return outboxEntry{To: email, URL: link.String(), Kind: "password-reset"}
}

func (s *signup) issuePasswordReset(ctx context.Context, email string, cooldown time.Duration, enqueue enrollmentEnqueue) (string, error) {
	var token string
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var accountID pgtype.UUID
		err := tx.QueryRow(ctx, `
			SELECT id FROM citizens.accounts
			WHERE email = $1 AND email_verified_at IS NOT NULL FOR UPDATE
		`, email).Scan(&accountID)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if cooldown > 0 {
			// Keep the last issuance on the account so redemption cannot reset
			// the cooldown. The account lock also serializes concurrent requests.
			result, err := tx.Exec(ctx, `
				UPDATE citizens.accounts
				SET password_reset_issued_at = statement_timestamp()
				WHERE id = $1 AND (password_reset_issued_at IS NULL OR
					password_reset_issued_at <= statement_timestamp() - ($2::double precision * interval '1 second'))
			`, accountID, cooldown.Seconds())
			if err != nil || result.RowsAffected() == 0 {
				return err
			}
		}
		var raw [32]byte
		rand.Read(raw[:])
		digest := sha256.Sum256(raw[:])
		_, err = tx.Exec(ctx, `
			INSERT INTO citizens.password_resets (account_id, token_digest, expires_at)
			VALUES ($1, $2, statement_timestamp() + interval '15 minutes')
			ON CONFLICT (account_id) DO UPDATE
			SET token_digest = EXCLUDED.token_digest, expires_at = EXCLUDED.expires_at
		`, accountID, digest[:])
		if err != nil {
			return err
		}
		token = tokenEncoding.EncodeToString(raw[:])
		if enqueue != nil {
			queued, err := enqueue(ctx, tx, s.passwordResetMail(email, token))
			if err != nil {
				return err
			}
			if !queued {
				return errors.New("Citizens password reset mail was not queued")
			}
		}
		return nil
	})
	return token, err
}

func (s *signup) resetPassword(w http.ResponseWriter, r *http.Request) {
	if s.sharedAuthEnabled {
		authError(w, http.StatusConflict, "Refresh the account page to finish resetting your password.")
		return
	}
	var body struct {
		Token       string `json:"token"`
		NewPassword string `json:"newPassword"`
	}
	if !readSignupJSON(w, r, &body) {
		return
	}
	if len(body.Token) != tokenEncoding.EncodedLen(32) {
		invalidResetToken(w)
		return
	}
	raw, err := tokenEncoding.DecodeString(body.Token)
	if err != nil || len(raw) != 32 {
		invalidResetToken(w)
		return
	}
	if length := len(utf16.Encode([]rune(body.NewPassword))); length < 12 || length > 128 {
		authError(w, http.StatusBadRequest, "Enter a password between 12 and 128 characters.")
		return
	}
	digest := sha256.Sum256(raw)
	accountID, err := s.activePasswordReset(r.Context(), digest)
	if err != nil {
		signupUnavailable(w)
		return
	}
	if !accountID.Valid {
		invalidResetToken(w)
		return
	}
	select {
	case s.hashes <- struct{}{}:
	default:
		authError(w, http.StatusTooManyRequests, "Give it a moment and try again.")
		return
	}
	hash := passwordHash(body.NewPassword)
	<-s.hashes
	changed, err := s.replacePassword(r.Context(), accountID, digest, hash)
	if err != nil {
		signupUnavailable(w)
		return
	}
	if !changed {
		invalidResetToken(w)
		return
	}
	authJSON(w, http.StatusOK, map[string]bool{"status": true})
}

func invalidResetToken(w http.ResponseWriter) {
	authJSON(w, http.StatusBadRequest, map[string]string{
		"code": "INVALID_TOKEN", "message": "This reset link can’t be used.",
	})
}

// Preflight avoids invoking Argon2id for random tokens. The write transaction
// rechecks the token after taking the account lock.
func (s *signup) activePasswordReset(ctx context.Context, digest [32]byte) (pgtype.UUID, error) {
	var accountID pgtype.UUID
	err := s.pool.QueryRow(ctx, `
		SELECT account_id FROM citizens.password_resets
		WHERE token_digest = $1 AND expires_at > statement_timestamp()
	`, digest[:]).Scan(&accountID)
	if errors.Is(err, pgx.ErrNoRows) {
		return pgtype.UUID{}, nil
	}
	return accountID, err
}

func (s *signup) replacePassword(ctx context.Context, accountID pgtype.UUID, digest [32]byte, hash string) (bool, error) {
	var changed bool
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// Reset issuance and session creation take the same account lock.
		var locked bool
		err := tx.QueryRow(ctx, `
			SELECT true FROM citizens.accounts
			WHERE id = $1 AND email_verified_at IS NOT NULL AND password_hash<>'' FOR UPDATE
		`, accountID).Scan(&locked)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		result, err := tx.Exec(ctx, `
			DELETE FROM citizens.password_resets WHERE account_id = $1
			AND token_digest = $2 AND expires_at > statement_timestamp()
		`, accountID, digest[:])
		if err != nil || result.RowsAffected() == 0 {
			return err
		}
		if _, err := tx.Exec(ctx, `
			UPDATE citizens.accounts SET password_hash = $2, credential_epoch=credential_epoch+1 WHERE id = $1
		`, accountID, hash); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, "DELETE FROM citizens.sessions WHERE account_id = $1", accountID)
		changed = err == nil
		return err
	})
	return changed && err == nil, err
}
