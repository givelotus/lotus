package push

import (
	"bytes"
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

const (
	defaultFCMTokenURL     = "https://oauth2.googleapis.com/token"
	defaultFCMEndpointBase = "https://fcm.googleapis.com"
	fcmOAuthScope          = "https://www.googleapis.com/auth/firebase.messaging"
)

type FCMConfig struct {
	ProjectID          string
	ServiceAccountJSON string
	TokenURL           string
	EndpointBase       string
	HTTPClient         *http.Client
}

type fcmServiceAccount struct {
	ClientEmail string `json:"client_email"`
	PrivateKey  string `json:"private_key"`
	TokenURI    string `json:"token_uri"`
	ProjectID   string `json:"project_id"`
}

type FCMDispatcher struct {
	projectID    string
	clientEmail  string
	privateKey   *rsa.PrivateKey
	tokenURL     string
	endpointBase string
	client       *http.Client

	mu          sync.Mutex
	accessToken string
	tokenExpiry time.Time
}

func NewFCMDispatcher(cfg FCMConfig) (*FCMDispatcher, error) {
	if strings.TrimSpace(cfg.ServiceAccountJSON) == "" && strings.TrimSpace(cfg.ProjectID) == "" {
		return nil, nil
	}
	if strings.TrimSpace(cfg.ServiceAccountJSON) == "" {
		return nil, errors.New("FCM requires FCM_SERVICE_ACCOUNT_JSON")
	}
	var sa fcmServiceAccount
	if err := json.Unmarshal([]byte(cfg.ServiceAccountJSON), &sa); err != nil {
		return nil, fmt.Errorf("parse FCM_SERVICE_ACCOUNT_JSON: %w", err)
	}
	projectID := strings.TrimSpace(cfg.ProjectID)
	if projectID == "" {
		projectID = strings.TrimSpace(sa.ProjectID)
	}
	if projectID == "" || strings.TrimSpace(sa.ClientEmail) == "" || strings.TrimSpace(sa.PrivateKey) == "" {
		return nil, errors.New("FCM service account JSON missing project_id, client_email, or private_key")
	}
	rsaKey, err := parseRSAPrivateKey(sa.PrivateKey)
	if err != nil {
		return nil, fmt.Errorf("parse FCM service account private_key: %w", err)
	}
	tokenURL := strings.TrimSpace(cfg.TokenURL)
	if tokenURL == "" {
		tokenURL = strings.TrimSpace(sa.TokenURI)
	}
	if tokenURL == "" {
		tokenURL = defaultFCMTokenURL
	}
	endpointBase := strings.TrimRight(strings.TrimSpace(cfg.EndpointBase), "/")
	if endpointBase == "" {
		endpointBase = defaultFCMEndpointBase
	}
	client := cfg.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}
	return &FCMDispatcher{
		projectID:    projectID,
		clientEmail:  strings.TrimSpace(sa.ClientEmail),
		privateKey:   rsaKey,
		tokenURL:     tokenURL,
		endpointBase: endpointBase,
		client:       client,
	}, nil
}

func parseRSAPrivateKey(pemText string) (*rsa.PrivateKey, error) {
	block, _ := pem.Decode([]byte(strings.TrimSpace(pemText)))
	if block == nil {
		return nil, errors.New("invalid PEM block")
	}
	if key, err := x509.ParsePKCS8PrivateKey(block.Bytes); err == nil {
		rsaKey, ok := key.(*rsa.PrivateKey)
		if !ok {
			return nil, errors.New("PKCS8 key is not RSA")
		}
		return rsaKey, nil
	}
	return x509.ParsePKCS1PrivateKey(block.Bytes)
}

func (f *FCMDispatcher) oauthToken(ctx context.Context, now time.Time) (string, error) {
	f.mu.Lock()
	if f.accessToken != "" && now.Add(2*time.Minute).Before(f.tokenExpiry) {
		tok := f.accessToken
		f.mu.Unlock()
		return tok, nil
	}
	f.mu.Unlock()

	header, _ := json.Marshal(map[string]string{
		"alg": "RS256",
		"typ": "JWT",
	})
	claims, _ := json.Marshal(map[string]any{
		"iss":   f.clientEmail,
		"scope": fcmOAuthScope,
		"aud":   f.tokenURL,
		"iat":   now.Unix(),
		"exp":   now.Add(time.Hour).Unix(),
	})
	signingInput := base64.RawURLEncoding.EncodeToString(header) + "." +
		base64.RawURLEncoding.EncodeToString(claims)
	digest := sha256.Sum256([]byte(signingInput))
	sig, err := rsa.SignPKCS1v15(rand.Reader, f.privateKey, crypto.SHA256, digest[:])
	if err != nil {
		return "", err
	}
	assertion := signingInput + "." + base64.RawURLEncoding.EncodeToString(sig)

	form := url.Values{
		"grant_type": {"urn:ietf:params:oauth:grant-type:jwt-bearer"},
		"assertion":  {assertion},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, f.tokenURL, strings.NewReader(form.Encode()))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")

	resp, err := f.client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 8192))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("fcm oauth token exchange failed with HTTP %d", resp.StatusCode)
	}
	var tokenResp struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int64  `json:"expires_in"`
	}
	if err := json.Unmarshal(body, &tokenResp); err != nil || tokenResp.AccessToken == "" {
		return "", errors.New("fcm oauth token response missing access_token")
	}
	ttl := time.Duration(tokenResp.ExpiresIn) * time.Second
	if ttl <= 0 {
		ttl = 55 * time.Minute
	}
	f.mu.Lock()
	f.accessToken = tokenResp.AccessToken
	f.tokenExpiry = now.Add(ttl)
	f.mu.Unlock()
	return tokenResp.AccessToken, nil
}

func (f *FCMDispatcher) Send(ctx context.Context, sub Subscription, payload NotifyPayload) error {
	if f == nil {
		return ErrTransportDisabled
	}
	accessToken, err := f.oauthToken(ctx, time.Now().UTC())
	if err != nil {
		return err
	}

	msg := map[string]any{
		"token": sub.Endpoint,
		"android": map[string]any{
			"priority": "high",
		},
	}
	if payload.Kind == KindEvent && payload.Announcement != nil {
		msg["notification"] = map[string]any{
			"title": strings.TrimSpace(payload.Announcement.Title),
			"body":  strings.TrimSpace(payload.Announcement.Body),
		}
		data := map[string]string{
			"v":     "1",
			"event": "announcement",
			"kind":  string(payload.Kind),
		}
		if payload.Announcement.URL != "" {
			data["url"] = payload.Announcement.URL
		}
		msg["data"] = data
	} else {
		// Strictly blind data-only wake-up nudge.
		msg["data"] = map[string]string{
			"v":     "1",
			"event": "new_activity",
			"kind":  string(payload.Kind),
		}
	}

	rawBody, err := json.Marshal(map[string]any{"message": msg})
	if err != nil {
		return err
	}

	endpoint := fmt.Sprintf("%s/v1/projects/%s/messages:send", f.endpointBase, f.projectID)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(rawBody))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	req.Header.Set("Content-Type", "application/json")

	resp, err := f.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	respBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 8192))

	if resp.StatusCode == http.StatusNotFound || strings.Contains(string(respBytes), "UNREGISTERED") {
		return ErrDeadSubscription
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("fcm push failed with HTTP %d", resp.StatusCode)
	}
	return nil
}
