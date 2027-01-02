package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf16"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"golang.org/x/crypto/argon2"
)

const (
	sessionCookie    = "lotus.citizens_session"
	sessionLifetime  = 7 * 24 * time.Hour
	passwordMemory   = 19456
	passwordPasses   = 2
	passwordLanes    = 1
	passwordKeyBytes = 32
	passwordSaltSize = 16
)

var errCredentialsChanged = errors.New("Citizens credentials changed")

func (s *signup) registerSessions(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/auth/sign-in/email", s.protect("POST", s.signIn))
	mux.HandleFunc("POST /api/auth/sign-out", s.protect("POST", s.signOut))
	mux.HandleFunc("GET /api/member", s.protect("GET", s.memberPreference))
	mux.HandleFunc("PUT /api/member", s.protect("PUT", s.memberPreference))
}

func matchesPassword(password, encoded string) bool {
	// Unknown accounts and invalid stored hashes still take one Argon2id check.
	var dummySalt [passwordSaltSize]byte
	var dummyKey [passwordKeyBytes]byte
	salt, expected, valid := dummySalt[:], dummyKey[:], false
	fields := strings.Split(encoded, "$")
	if len(fields) == 6 && fields[0] == "" && fields[1] == "argon2id" &&
		fields[2] == "v=19" && fields[3] == "m=19456,t=2,p=1" {
		decodedSalt, saltErr := base64.RawStdEncoding.Strict().DecodeString(fields[4])
		decodedKey, keyErr := base64.RawStdEncoding.Strict().DecodeString(fields[5])
		if saltErr == nil && keyErr == nil && len(decodedSalt) == passwordSaltSize && len(decodedKey) == passwordKeyBytes {
			salt, expected, valid = decodedSalt, decodedKey, true
		}
	}
	key := argon2.IDKey([]byte(password), salt, passwordPasses, passwordMemory, passwordLanes, passwordKeyBytes)
	return subtle.ConstantTimeCompare(key, expected) == 1 && valid
}

func (s *signup) signIn(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if !readSignupJSON(w, r, &body) {
		return
	}
	email := normalizeEmail(body.Email)
	length := len(utf16.Encode([]rune(body.Password)))
	if email == "" || length < 12 || length > 128 {
		invalidCredentials(w)
		return
	}

	if s.authorityConfig != nil {
		if !s.authorityConfig.admit(w) {
			return
		}
		defer s.authorityConfig.release()
		if !s.checkOpaqueRate(w, r, s.authorityConfig, "legacy-login", email) {
			return
		}
	}
	ctx := r.Context()
	var id pgtype.UUID
	var hash string
	var verified bool
	err := s.pool.QueryRow(ctx, `
		SELECT id, password_hash, email_verified_at IS NOT NULL
		FROM citizens.accounts WHERE email = $1`, email).Scan(&id, &hash, &verified)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		sessionUnavailable(w)
		return
	}
	select {
	case s.hashes <- struct{}{}:
	default:
		authError(w, http.StatusTooManyRequests, "Give it a moment and try again.")
		return
	}
	passwordMatches := matchesPassword(body.Password, hash)
	<-s.hashes
	if !passwordMatches || !id.Valid {
		invalidCredentials(w)
		return
	}
	if !verified {
		authJSON(w, http.StatusForbidden, map[string]string{
			"code": "EMAIL_NOT_VERIFIED", "message": "Verify your email before signing in.",
		})
		return
	}

	var randomToken [32]byte
	rand.Read(randomToken[:])
	digest := sha256.Sum256(randomToken[:])
	previous, hasPrevious := s.sessionDigest(r)
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var currentHash string
		var eligible bool
		// Serialize with password changes and account deletion. A check started
		// with an old password may finish after its sessions were revoked.
		err := tx.QueryRow(ctx, `
			SELECT password_hash, email_verified_at IS NOT NULL
			FROM citizens.accounts WHERE id = $1 FOR UPDATE`, id).Scan(&currentHash, &eligible)
		if errors.Is(err, pgx.ErrNoRows) {
			return errCredentialsChanged
		}
		if err != nil {
			return err
		}
		if !eligible || currentHash != hash {
			return errCredentialsChanged
		}
		if hasPrevious {
			if _, err := tx.Exec(ctx, `DELETE FROM citizens.sessions WHERE token_digest = $1`, previous[:]); err != nil {
				return err
			}
		}
		if err := trimAuthoritySessions(ctx, tx, id); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `
			INSERT INTO citizens.sessions (token_digest, account_id, created_at, expires_at)
			VALUES ($1, $2, statement_timestamp(), statement_timestamp() + $3::int * interval '1 second')`,
			digest[:], id, int(sessionLifetime/time.Second))
		return err
	})
	if errors.Is(err, errCredentialsChanged) {
		invalidCredentials(w)
		return
	}
	if err != nil {
		sessionUnavailable(w)
		return
	}
	s.setSessionCookie(w, tokenEncoding.EncodeToString(randomToken[:]), int(sessionLifetime/time.Second))
	authJSON(w, http.StatusOK, map[string]bool{"status": true})
}

func (s *signup) signOut(w http.ResponseWriter, r *http.Request) {
	var body struct{}
	if !readSignupJSON(w, r, &body) {
		return
	}
	if digest, ok := s.sessionDigest(r); ok {
		if _, err := s.pool.Exec(r.Context(),
			`DELETE FROM citizens.sessions WHERE token_digest = $1`, digest[:]); err != nil {
			sessionUnavailable(w)
			return
		}
	}
	s.setSessionCookie(w, "", -1)
	authJSON(w, http.StatusOK, map[string]bool{"success": true})
}

func (s *signup) memberPreference(w http.ResponseWriter, r *http.Request) {
	digest, ok := s.sessionDigest(r)
	if !ok {
		memberUnauthorized(w)
		return
	}
	var accountID, email string
	ctx := r.Context()
	err := s.pool.QueryRow(ctx, `
        SELECT a.id::text, a.email FROM citizens.sessions AS s
        JOIN citizens.accounts AS a ON a.id = s.account_id
        WHERE s.token_digest = $1 AND s.expires_at > statement_timestamp()
        AND a.email_verified_at IS NOT NULL`, digest[:]).Scan(&accountID, &email)
	if errors.Is(err, pgx.ErrNoRows) {
		memberUnauthorized(w)
		return
	}
	if err != nil {
		sessionUnavailable(w)
		return
	}
	var preference newsletterPreferenceFields
	if r.Method == http.MethodPut {
		headers := r.Header.Values("X-Lotus-Updates-Session")
		if len(headers) != 1 {
			authJSON(w, http.StatusUnauthorized, map[string]string{
				"code": "session_changed", "error": "Reload to use the current account.",
			})
			return
		}
		subscribed, parseErr := parseNewsletterChoice(w, r)
		if parseErr != nil {
			authError(w, http.StatusBadRequest, "Choose whether to receive Lotus Updates.")
			return
		}
		preference, err = saveNewsletterPreference(ctx, s.pool, accountID, email, digest, headers[0], subscribed)
	} else {
		preference, err = readNewsletterPreference(ctx, s.pool, accountID, email, digest)
	}
	if errors.Is(err, errNewsletterScopeChanged) {
		authJSON(w, http.StatusUnauthorized, map[string]string{
			"code": "session_changed", "error": "Reload to use the current account.",
		})
		return
	}
	if err != nil {
		sessionUnavailable(w)
		return
	}
	permissions := s.permissions(ctx, accountID)
	authJSON(w, http.StatusOK, struct {
		Email         string `json:"email"`
		Sponsorship   any    `json:"sponsorship"`
		CanLinkWallet bool   `json:"canLinkWallet,omitempty"`
		// What the account's roles allow in the Admin area.
		Permissions []permission `json:"permissions,omitempty"`
		// For a page from before the line above. Remove with the view citizens.admins.
		Admin bool `json:"admin,omitempty"`
		newsletterPreferenceFields
	}{Email: email, CanLinkWallet: s.canLinkWallet, Permissions: permissions, Admin: len(permissions) > 0, newsletterPreferenceFields: preference})
}

func (s *signup) sessionDigest(r *http.Request) ([32]byte, bool) {
	cookies := r.CookiesNamed(s.sessionCookieName())
	if len(cookies) == 1 && len(cookies[0].Value) == tokenEncoding.EncodedLen(32) {
		raw, err := tokenEncoding.DecodeString(cookies[0].Value)
		if err == nil && len(raw) == 32 {
			return sha256.Sum256(raw), true
		}
	}
	return [32]byte{}, false
}

func (s *signup) sessionCookieName() string {
	if s.edge != nil || s.origin.Scheme == "https" {
		return hostedSessionCookie
	}
	return sessionCookie
}

func (s *signup) setSessionCookie(w http.ResponseWriter, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name: s.sessionCookieName(), Value: value, Path: "/", HttpOnly: true,
		Secure: s.origin.Scheme == "https", SameSite: http.SameSiteLaxMode, MaxAge: maxAge,
	})
}

func invalidCredentials(w http.ResponseWriter) {
	authError(w, http.StatusUnauthorized, "Invalid email or password.")
}

func memberUnauthorized(w http.ResponseWriter) {
	authError(w, http.StatusUnauthorized, "Sign in with a verified email first.")
}

func sessionUnavailable(w http.ResponseWriter) {
	authError(w, http.StatusServiceUnavailable, "The member service is unavailable.")
}

func lockVerifiedMemberSession(ctx context.Context, tx pgx.Tx, accountID, email string, digest [32]byte) error {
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
	// Use the same lock order as recovery. Check expiry after taking the lock.
	var active bool
	err = tx.QueryRow(ctx, `
		WITH locked AS MATERIALIZED (
			SELECT expires_at FROM citizens.sessions
			WHERE token_digest = $1 AND account_id = $2::text::uuid
			FOR SHARE
		)
		SELECT expires_at > clock_timestamp() FROM locked
	`, digest[:], accountID).Scan(&active)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && !active) {
		err = errNewsletterScopeChanged
	}
	return err
}
