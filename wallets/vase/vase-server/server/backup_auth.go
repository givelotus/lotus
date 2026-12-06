package server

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
)

const (
	BackupReadScope   = "wallet-backup:read"
	BackupWriteScope  = "wallet-backup:write"
	BackupDeleteScope = "wallet-backup:delete"
	backupIssuer      = "lotus-accounts"
	backupAudience    = "vase-backup"
	backupFreshness   = 5 * time.Minute
)

var (
	ErrBackupUnauthorized         = errors.New("invalid backup authorization")
	ErrBackupAuthorityUnavailable = errors.New("backup account authority unavailable")
)

// BackupClaims is a verified live account-authority response, never a
// client-asserted identity. The authority must validate current credential
// epoch, token/session revocation and expiry on every introspection.
type BackupCredentialClaim struct {
	Kind         string `json:"kind"`
	CredentialID string `json:"credentialId"`
	KeyEpoch     int64  `json:"keyEpoch"`
	Pending      *bool  `json:"pending"`
}

type BackupClaims struct {
	Issuer          string                  `json:"issuer"`
	Subject         string                  `json:"subject"`
	Audience        string                  `json:"audience"`
	Scopes          []string                `json:"scopes"`
	ExpiresAt       time.Time               `json:"expiresAt"`
	CredentialEpoch int64                   `json:"credentialEpoch"`
	AuthenticatedAt time.Time               `json:"authenticatedAt"`
	Credentials     []BackupCredentialClaim `json:"credentials"`
}

type BackupAuthorizer interface {
	Introspect(ctx context.Context, token string) (BackupClaims, error)
}

type HTTPBackupAuthorizer struct {
	endpoint     string
	serviceToken string
	client       *http.Client
}

// NewHTTPBackupAuthorizer fixes the account authority URL and uses normal TLS
// verification. Redirects are disabled so neither token is forwarded to
// another host. A private CA, if configured, replaces trust roots for this
// internal service only.
func NewHTTPBackupAuthorizer(endpoint, serviceToken, caFile string) (*HTTPBackupAuthorizer, error) {
	u, err := url.Parse(endpoint)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Path != "/api/internal/vase-assertion/introspect" || u.RawPath != "" || !validBearer(serviceToken) || len(serviceToken) < 32 {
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
	return &HTTPBackupAuthorizer{endpoint: u.String(), serviceToken: serviceToken, client: &http.Client{
		Transport: transport, Timeout: 4 * time.Second,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse },
	}}, nil
}

func validBearer(token string) bool {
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

func requestBearer(r *http.Request) (string, bool) {
	values := r.Header.Values("Authorization")
	if len(values) != 1 {
		return "", false
	}
	prefix, token, ok := strings.Cut(values[0], " ")
	if !ok || !strings.EqualFold(prefix, "Bearer") || !validBearer(token) {
		return "", false
	}
	return token, true
}

func (a *HTTPBackupAuthorizer) Introspect(ctx context.Context, token string) (BackupClaims, error) {
	if !validBearer(token) {
		return BackupClaims{}, ErrBackupUnauthorized
	}
	data, err := json.Marshal(map[string]string{"token": token})
	if err != nil {
		return BackupClaims{}, ErrBackupAuthorityUnavailable
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, a.endpoint, bytes.NewReader(data))
	if err != nil {
		return BackupClaims{}, ErrBackupAuthorityUnavailable
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+a.serviceToken)
	req.Header.Set("Cache-Control", "no-store")
	res, err := a.client.Do(req)
	if err != nil {
		return BackupClaims{}, ErrBackupAuthorityUnavailable
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden {
		return BackupClaims{}, ErrBackupUnauthorized
	}
	if res.StatusCode != http.StatusOK {
		return BackupClaims{}, ErrBackupAuthorityUnavailable
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, 8193))
	if err != nil || len(body) > 8192 {
		return BackupClaims{}, ErrBackupAuthorityUnavailable
	}
	var claims BackupClaims
	if decodeStrictJSON(body, &claims) != nil {
		return BackupClaims{}, ErrBackupAuthorityUnavailable
	}
	return claims, nil
}
