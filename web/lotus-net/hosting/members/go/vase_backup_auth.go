package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

const (
	backupReadScope   = "wallet-backup:read"
	backupWriteScope  = "wallet-backup:write"
	backupDeleteScope = "wallet-backup:delete"
	backupIssuer      = "lotus-accounts"
	backupAudience    = "vase-backup"
	backupFreshness   = 5 * time.Minute
)

var (
	errBackupUnauthorized         = errors.New("invalid backup authorization")
	errBackupAuthorityUnavailable = errors.New("backup account authority unavailable")
)

type backupCredentialClaim struct {
	Kind         string `json:"kind"`
	CredentialID string `json:"credentialId"`
	KeyEpoch     int64  `json:"keyEpoch"`
	Pending      *bool  `json:"pending"`
}

type backupClaims struct {
	Issuer          string                  `json:"issuer"`
	Subject         string                  `json:"subject"`
	Audience        string                  `json:"audience"`
	Scopes          []string                `json:"scopes"`
	ExpiresAt       time.Time               `json:"expiresAt"`
	CredentialEpoch int64                   `json:"credentialEpoch"`
	AuthenticatedAt time.Time               `json:"authenticatedAt"`
	Credentials     []backupCredentialClaim `json:"credentials"`
}

type backupAuthorizer interface {
	Introspect(ctx context.Context, token string) (backupClaims, error)
}

type httpBackupAuthorizer struct {
	endpoint     string
	serviceToken string
	client       *http.Client
}

// newHTTPBackupAuthorizer configures TLS-verified introspection against the
// account authority with redirects disabled.
func newHTTPBackupAuthorizer(endpoint, serviceToken, caFile string) (*httpBackupAuthorizer, error) {
	u, err := url.Parse(endpoint)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil ||
		u.RawQuery != "" || u.Fragment != "" || u.Path != "/api/internal/vase-assertion/introspect" ||
		u.RawPath != "" || !validBackupBearer(serviceToken) || len(serviceToken) < 32 {
		return nil, errors.New("invalid backup authority configuration")
	}
	tlsConfig := &tls.Config{MinVersion: tls.VersionTLS12}
	if caFile != "" {
		ca, err := os.ReadFile(caFile)
		if err != nil {
			return nil, errors.New("unable to read account authority CA")
		}
		roots := x509.NewCertPool()
		if !roots.AppendCertsFromPEM(ca) {
			return nil, errors.New("invalid account authority CA")
		}
		tlsConfig.RootCAs = roots
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	transport.TLSClientConfig = tlsConfig
	transport.MaxIdleConnsPerHost = 16
	return &httpBackupAuthorizer{
		endpoint:     u.String(),
		serviceToken: serviceToken,
		client: &http.Client{
			Transport: transport,
			Timeout:   4 * time.Second,
			CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}, nil
}

func validBackupBearer(token string) bool {
	if token == "" || len(token) > 1024 {
		return false
	}
	for _, c := range token {
		if !(c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || strings.ContainsRune("-._~+/=", c)) {
			return false
		}
	}
	return true
}

func requestBackupBearer(r *http.Request) (string, bool) {
	values := r.Header.Values("Authorization")
	if len(values) != 1 {
		return "", false
	}
	prefix, token, ok := strings.Cut(values[0], " ")
	if !ok || !strings.EqualFold(prefix, "Bearer") || !validBackupBearer(token) {
		return "", false
	}
	return token, true
}

func (a *httpBackupAuthorizer) Introspect(ctx context.Context, token string) (backupClaims, error) {
	if !validBackupBearer(token) {
		return backupClaims{}, errBackupUnauthorized
	}
	data, err := json.Marshal(map[string]string{"token": token})
	if err != nil {
		return backupClaims{}, errBackupAuthorityUnavailable
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, a.endpoint, bytes.NewReader(data))
	if err != nil {
		return backupClaims{}, errBackupAuthorityUnavailable
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+a.serviceToken)
	req.Header.Set("Cache-Control", "no-store")
	res, err := a.client.Do(req)
	if err != nil {
		return backupClaims{}, errBackupAuthorityUnavailable
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden {
		return backupClaims{}, errBackupUnauthorized
	}
	if res.StatusCode != http.StatusOK {
		return backupClaims{}, errBackupAuthorityUnavailable
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, 8193))
	if err != nil || len(body) > 8192 {
		return backupClaims{}, errBackupAuthorityUnavailable
	}
	var claims backupClaims
	if decodeStrictBackupJSON(body, &claims) != nil {
		return backupClaims{}, errBackupAuthorityUnavailable
	}
	return claims, nil
}

// localBackupAuthorizer introspects Vase assertions in-process against the
// Citizens authority when both run in the same unified binary.
type localBackupAuthorizer struct {
	authority *signup
}

func (a *localBackupAuthorizer) Introspect(ctx context.Context, token string) (backupClaims, error) {
	if a == nil || a.authority == nil || a.authority.pool == nil {
		return backupClaims{}, errBackupAuthorityUnavailable
	}
	digest, ok := authorityTokenDigest(token)
	if !ok {
		return backupClaims{}, errBackupUnauthorized
	}
	claims := backupClaims{
		Issuer:      authorityIssuer,
		Audience:    vaseAudience,
		Credentials: make([]backupCredentialClaim, 0),
	}
	var opaqueIDs, pendingIDs, passkeyIDs []string
	err := a.authority.pool.QueryRow(ctx, `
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
	`, digest[:], a.authority.passkeyRPID).Scan(
		&claims.Subject, &claims.Scopes, &claims.ExpiresAt, &claims.CredentialEpoch, &claims.AuthenticatedAt,
		&opaqueIDs, &pendingIDs, &passkeyIDs,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return backupClaims{}, errBackupUnauthorized
	}
	if err != nil || !validVaseScopes(claims.Scopes) {
		return backupClaims{}, errBackupAuthorityUnavailable
	}
	f, t := false, true
	for _, id := range opaqueIDs {
		claims.Credentials = append(claims.Credentials, backupCredentialClaim{Kind: string(backupWrapOpaque), CredentialID: id, KeyEpoch: 1, Pending: &f})
	}
	for _, id := range pendingIDs {
		claims.Credentials = append(claims.Credentials, backupCredentialClaim{Kind: string(backupWrapOpaque), CredentialID: id, KeyEpoch: 1, Pending: &t})
	}
	for _, id := range passkeyIDs {
		claims.Credentials = append(claims.Credentials, backupCredentialClaim{Kind: string(backupWrapPRF), CredentialID: id, KeyEpoch: passkeyKeyEpoch, Pending: &f})
	}
	claims.ExpiresAt = claims.ExpiresAt.UTC()
	claims.AuthenticatedAt = claims.AuthenticatedAt.UTC()
	return claims, nil
}
