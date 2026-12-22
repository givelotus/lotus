package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	_ "embed"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

//go:embed migrations/013_shared_accounts.sql
var sharedAuthorityMigration string

const sharedAuthoritySchemaProbe = `
SELECT credential_epoch FROM citizens.accounts LIMIT 0;
SELECT auth_method,session_id FROM citizens.sessions LIMIT 0;
SELECT account_id, credential_id, record FROM citizens.opaque_credentials LIMIT 0;
SELECT token_digest, kind, account_id, credential_id, epoch, purpose_digest, email, client_mac, origin, lotus_updates, expires_at FROM citizens.opaque_flows LIMIT 0;
SELECT rate_key, hits, expires_at FROM citizens.authority_rate_limits LIMIT 0;
SELECT token_digest, session_digest, account_id, credential_epoch, scopes, expires_at FROM citizens.vase_assertions LIMIT 0;
SELECT singleton,fingerprint FROM citizens.authority_setup LIMIT 0;
SELECT account_id,new_email,credential_epoch,token_digest,expires_at FROM citizens.email_changes LIMIT 0
`

const authorityFreshSeconds = 300
const authorityIssuer = "lotus-accounts"
const vaseAudience = "vase-backup"
const maxCredentialEpoch = int64(9007199254740991)

var errAuthorityUnauthorized = errors.New("account authority denied request")
var errAuthorityRate = errors.New("account authority rate limit")

type authoritySession struct {
	AccountID          pgtype.UUID
	SessionID          pgtype.UUID
	Email              string
	CredentialEpoch    int64
	AuthenticatedAt    time.Time
	Digest             [32]byte
	AuthMethod         string
	OpaqueCredentialID pgtype.UUID
	HasLegacyPassword  bool
}

func (s *signup) authSession(ctx context.Context, r *http.Request, fresh bool) (authoritySession, error) {
	digest, ok := s.sessionDigest(r)
	if !ok {
		return authoritySession{}, errAuthorityUnauthorized
	}
	var result authoritySession
	result.Digest = digest
	err := s.pool.QueryRow(ctx, `
      SELECT a.id, a.email, a.credential_epoch, s.created_at, s.auth_method, o.credential_id, a.password_hash<>'', s.session_id
      FROM citizens.accounts a JOIN citizens.sessions s ON s.account_id=a.id
      LEFT JOIN citizens.opaque_credentials o ON o.account_id=a.id
      WHERE s.token_digest=$1 AND a.email_verified_at IS NOT NULL
      AND s.expires_at > clock_timestamp()
      AND (NOT $2 OR s.created_at > clock_timestamp() - interval '300 seconds')
    `, digest[:], fresh).Scan(&result.AccountID, &result.Email, &result.CredentialEpoch, &result.AuthenticatedAt, &result.AuthMethod, &result.OpaqueCredentialID, &result.HasLegacyPassword, &result.SessionID)
	if errors.Is(err, pgx.ErrNoRows) {
		return authoritySession{}, errAuthorityUnauthorized
	}
	return result, err
}

// Caller transaction locks the account first. Recheck current session under that
// lock before any credential or data mutation.
func lockAuthoritySession(ctx context.Context, tx pgx.Tx, p authoritySession, fresh bool) error {
	var valid bool
	err := tx.QueryRow(ctx, `SELECT credential_epoch=$2 AND email_verified_at IS NOT NULL FROM citizens.accounts WHERE id=$1 FOR UPDATE`, p.AccountID, p.CredentialEpoch).Scan(&valid)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && !valid) {
		return errAuthorityUnauthorized
	}
	if err != nil {
		return err
	}
	err = tx.QueryRow(ctx, `SELECT expires_at>clock_timestamp() AND (NOT $3 OR created_at>clock_timestamp()-interval '300 seconds')
        FROM citizens.sessions WHERE token_digest=$1 AND account_id=$2 FOR SHARE`, p.Digest[:], p.AccountID, fresh).Scan(&valid)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && !valid) {
		return errAuthorityUnauthorized
	}
	return err
}

// newAuthoritySession is shared by OPAQUE and passkey logins after their
// independent authentication ceremony verifies. Lock epoch and verified mailbox
// before inserting session. An assertion is tied to the session digest.
func newAuthoritySession(ctx context.Context, tx pgx.Tx, accountID pgtype.UUID, expectedEpoch int64, previousDigest *[32]byte) (string, error) {
	var current int64
	err := tx.QueryRow(ctx, `SELECT credential_epoch FROM citizens.accounts WHERE id=$1 AND email_verified_at IS NOT NULL FOR UPDATE`, accountID).Scan(&current)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && current != expectedEpoch) {
		return "", errAuthorityUnauthorized
	}
	if err != nil {
		return "", err
	}
	if previousDigest != nil {
		if _, err := tx.Exec(ctx, `DELETE FROM citizens.sessions WHERE token_digest=$1`, previousDigest[:]); err != nil {
			return "", err
		}
	}
	if err := trimAuthoritySessions(ctx, tx, accountID); err != nil {
		return "", err
	}
	raw, digest := newAuthorityToken()
	_, err = tx.Exec(ctx, `INSERT INTO citizens.sessions(token_digest,account_id,created_at,expires_at,auth_method)
       VALUES($1,$2,clock_timestamp(),clock_timestamp()+$3::int*interval '1 second','strong')`, digest[:], accountID, int(sessionLifetime/time.Second))
	if err != nil {
		return "", err
	}
	return raw, nil
}

func newAuthorityToken() (string, [32]byte) {
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		panic("secure randomness unavailable")
	}
	return tokenEncoding.EncodeToString(raw[:]), sha256.Sum256(raw[:])
}

func authorityTokenDigest(value string) ([32]byte, bool) {
	if len(value) != 43 {
		return [32]byte{}, false
	}
	raw, err := tokenEncoding.Strict().DecodeString(value)
	if err != nil || len(raw) != 32 {
		return [32]byte{}, false
	}
	return sha256.Sum256(raw), true
}

func readAuthorityJSON(w http.ResponseWriter, r *http.Request, value any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 8<<10)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(value); err != nil {
		authError(w, http.StatusBadRequest, "Invalid account request.")
		return false
	}
	if err := dec.Decode(new(any)); err != io.EOF {
		authError(w, http.StatusBadRequest, "Invalid account request.")
		return false
	}
	return true
}

func authorityFailure(w http.ResponseWriter, err error) {
	if errors.Is(err, errAuthorityUnauthorized) {
		memberUnauthorized(w)
	} else {
		sessionUnavailable(w)
	}
}

func (s *signup) registerSharedAuthority(mux *http.ServeMux, serviceSecret [32]byte) {
	mux.HandleFunc("GET /api/auth/account", s.protect("GET", s.authorityAccount))
	mux.HandleFunc("GET /api/auth/sessions", s.protect("GET", s.authoritySessions))
	mux.HandleFunc("POST /api/auth/sessions/revoke", s.protect("POST", s.revokeAuthoritySession))
	mux.HandleFunc("POST /api/auth/vase-assertion", s.protect("POST", s.issueVaseAssertion))
}
func (s *signup) registerInternalAuthority(mux *http.ServeMux, serviceSecret [32]byte) {
	mux.HandleFunc("POST /api/internal/vase-assertion/introspect", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		headers := r.Header.Values("Authorization")
		if len(headers) != 1 || !strings.HasPrefix(headers[0], "Bearer ") {
			memberUnauthorized(w)
			return
		}
		raw, err := tokenEncoding.Strict().DecodeString(strings.TrimPrefix(headers[0], "Bearer "))
		if err != nil || subtle.ConstantTimeCompare(raw, serviceSecret[:]) != 1 {
			memberUnauthorized(w)
			return
		}
		if r.Header.Get("Origin") != "" {
			memberUnauthorized(w)
			return
		}
		s.introspectVaseAssertion(w, r)
	})
}

func (s *signup) authorityAccount(w http.ResponseWriter, r *http.Request) {
	p, err := s.authSession(r.Context(), r, false)
	if err != nil {
		authorityFailure(w, err)
		return
	}
	result := struct {
		AccountID          string    `json:"accountId"`
		SessionID          string    `json:"sessionId"`
		Email              string    `json:"email"`
		CredentialEpoch    int64     `json:"credentialEpoch"`
		OpaqueCredentialID string    `json:"opaqueCredentialId,omitempty"`
		AuthenticatedAt    time.Time `json:"authenticatedAt"`
		AuthMethod         string    `json:"authMethod"`
		HasLegacyPassword  bool      `json:"hasLegacyPassword"`
	}{AccountID: p.AccountID.String(), SessionID: p.SessionID.String(), Email: p.Email, CredentialEpoch: p.CredentialEpoch, AuthenticatedAt: p.AuthenticatedAt.UTC(), AuthMethod: p.AuthMethod, HasLegacyPassword: p.HasLegacyPassword}
	if p.OpaqueCredentialID.Valid {
		result.OpaqueCredentialID = p.OpaqueCredentialID.String()
	}
	authJSON(w, http.StatusOK, result)
}

func validVaseScopes(scopes []string) bool {
	if len(scopes) < 1 || len(scopes) > 3 {
		return false
	}
	seen := map[string]bool{}
	for _, scope := range scopes {
		if !slices.Contains([]string{"wallet-backup:read", "wallet-backup:write", "wallet-backup:delete"}, scope) || seen[scope] {
			return false
		}
		seen[scope] = true
	}
	return true
}
func needsFreshVase(scopes []string) bool {
	return slices.Contains(scopes, "wallet-backup:write") || slices.Contains(scopes, "wallet-backup:delete")
}

func (s *signup) issueVaseAssertion(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Scopes []string `json:"scopes"`
	}
	if !readAuthorityJSON(w, r, &body) {
		return
	}
	if !validVaseScopes(body.Scopes) {
		authError(w, http.StatusBadRequest, "Invalid wallet permission.")
		return
	}
	fresh := needsFreshVase(body.Scopes)
	p, err := s.authSession(r.Context(), r, fresh)
	if err != nil {
		authorityFailure(w, err)
		return
	}
	if p.AuthMethod != "strong" {
		memberUnauthorized(w)
		return
	}
	token, digest := newAuthorityToken()
	var expiresAt time.Time
	err = pgx.BeginFunc(r.Context(), s.pool, func(tx pgx.Tx) error {
		if err := lockAuthoritySession(r.Context(), tx, p, fresh); err != nil {
			return err
		}
		if _, err := tx.Exec(r.Context(), `DELETE FROM citizens.vase_assertions WHERE expires_at<=clock_timestamp()`); err != nil {
			return err
		}
		var active int
		if err := tx.QueryRow(r.Context(), `SELECT count(*) FROM citizens.vase_assertions WHERE session_digest=$1`, p.Digest[:]).Scan(&active); err != nil {
			return err
		}
		if active >= 64 {
			return errAuthorityRate
		}
		return tx.QueryRow(r.Context(), `
         INSERT INTO citizens.vase_assertions(token_digest,session_digest,account_id,credential_epoch,scopes,expires_at)
         SELECT $1,$2,$3,$4,$5,LEAST(expires_at,clock_timestamp()+interval '5 minutes')
         FROM citizens.sessions WHERE token_digest=$2 RETURNING expires_at
        `, digest[:], p.Digest[:], p.AccountID, p.CredentialEpoch, body.Scopes).Scan(&expiresAt)
	})
	if errors.Is(err, errAuthorityRate) {
		authError(w, http.StatusTooManyRequests, "Give it a moment and try again.")
		return
	}
	if err != nil {
		authorityFailure(w, err)
		return
	}
	authJSON(w, http.StatusOK, struct {
		Token           string    `json:"token"`
		SessionID       string    `json:"sessionId"`
		AccountID       string    `json:"accountId"`
		CredentialEpoch int64     `json:"credentialEpoch"`
		ExpiresAt       time.Time `json:"expiresAt"`
	}{token, p.SessionID.String(), p.AccountID.String(), p.CredentialEpoch, expiresAt.UTC()})
}

type authorityWrappingCredential struct {
	Kind         string `json:"kind"`
	CredentialID string `json:"credentialId"`
	KeyEpoch     int64  `json:"keyEpoch"`
	Pending      bool   `json:"pending"`
}
type vaseAssertionClaims struct {
	Issuer          string                        `json:"issuer"`
	Subject         string                        `json:"subject"`
	Audience        string                        `json:"audience"`
	Scopes          []string                      `json:"scopes"`
	ExpiresAt       time.Time                     `json:"expiresAt"`
	CredentialEpoch int64                         `json:"credentialEpoch"`
	AuthenticatedAt time.Time                     `json:"authenticatedAt"`
	Credentials     []authorityWrappingCredential `json:"credentials"`
}

func (s *signup) introspectVaseAssertion(w http.ResponseWriter, r *http.Request) {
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
	claims := vaseAssertionClaims{Issuer: authorityIssuer, Audience: vaseAudience, Credentials: make([]authorityWrappingCredential, 0)}
	var opaqueIDs, pendingIDs, passkeyIDs []string
	err := s.pool.QueryRow(r.Context(), `
      SELECT a.id::text,v.scopes,v.expires_at,a.credential_epoch,s.created_at,
        ARRAY(SELECT o.credential_id::text FROM citizens.opaque_credentials o WHERE o.account_id=a.id),
        ARRAY(SELECT f.credential_id::text FROM citizens.opaque_flows f WHERE f.account_id=a.id AND f.kind='change'
              AND f.epoch=a.credential_epoch+1 AND f.purpose_digest=v.session_digest AND f.expires_at>clock_timestamp()),
        ARRAY(SELECT p.id::text FROM citizens.passkeys p WHERE p.account_id=a.id AND p.rp_id=$2 ORDER BY p.id)
      FROM citizens.vase_assertions v
      JOIN citizens.sessions s ON s.token_digest=v.session_digest AND s.account_id=v.account_id
      JOIN citizens.accounts a ON a.id=v.account_id
      WHERE v.token_digest=$1 AND v.expires_at>clock_timestamp() AND s.expires_at>clock_timestamp()
      AND s.auth_method='strong' AND a.email_verified_at IS NOT NULL AND a.credential_epoch=v.credential_epoch
    `, digest[:], s.passkeyRPID).Scan(&claims.Subject, &claims.Scopes, &claims.ExpiresAt, &claims.CredentialEpoch, &claims.AuthenticatedAt, &opaqueIDs, &pendingIDs, &passkeyIDs)
	if errors.Is(err, pgx.ErrNoRows) {
		memberUnauthorized(w)
		return
	}
	if err != nil {
		sessionUnavailable(w)
		return
	}
	if !validVaseScopes(claims.Scopes) {
		sessionUnavailable(w)
		return
	}
	for _, id := range opaqueIDs {
		claims.Credentials = append(claims.Credentials, authorityWrappingCredential{"opaque-export", id, 1, false})
	}
	for _, id := range pendingIDs {
		claims.Credentials = append(claims.Credentials, authorityWrappingCredential{"opaque-export", id, 1, true})
	}
	for _, id := range passkeyIDs {
		claims.Credentials = append(claims.Credentials, authorityWrappingCredential{"webauthn-prf", id, passkeyKeyEpoch, false})
	}
	claims.ExpiresAt = claims.ExpiresAt.UTC()
	claims.AuthenticatedAt = claims.AuthenticatedAt.UTC()
	authJSON(w, http.StatusOK, claims)
}

// Both strong and legacy sign-in use this account-locked bounded session
// inventory. Cascading assertion deletion keeps old evicted sessions invalid.
func trimAuthoritySessions(ctx context.Context, tx pgx.Tx, accountID pgtype.UUID) error {
	if _, err := tx.Exec(ctx, `DELETE FROM citizens.sessions WHERE account_id=$1 AND expires_at<=clock_timestamp()`, accountID); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `DELETE FROM citizens.sessions WHERE account_id=$1 AND token_digest IN (
      SELECT token_digest FROM citizens.sessions WHERE account_id=$1 ORDER BY created_at DESC,token_digest DESC OFFSET 63
    )`, accountID)
	return err
}
