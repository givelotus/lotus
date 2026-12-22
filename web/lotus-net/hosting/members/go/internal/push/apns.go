package push

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	defaultAPNSProdURL    = "https://api.push.apple.com"
	defaultAPNSSandboxURL = "https://api.sandbox.push.apple.com"
)

type APNSConfig struct {
	KeyPEM     string
	KeyID      string
	TeamID     string
	BundleID   string
	ProdURL    string
	SandboxURL string
	HTTPClient *http.Client
}

type APNSDispatcher struct {
	key        *ecdsa.PrivateKey
	keyID      string
	teamID     string
	bundleID   string
	prodURL    string
	sandboxURL string
	client     *http.Client

	mu          sync.Mutex
	cachedToken string
	tokenIssued time.Time
}

func NewAPNSDispatcher(cfg APNSConfig) (*APNSDispatcher, error) {
	if strings.TrimSpace(cfg.KeyPEM) == "" && strings.TrimSpace(cfg.KeyID) == "" &&
		strings.TrimSpace(cfg.TeamID) == "" && strings.TrimSpace(cfg.BundleID) == "" {
		return nil, nil
	}
	if strings.TrimSpace(cfg.KeyPEM) == "" || strings.TrimSpace(cfg.KeyID) == "" ||
		strings.TrimSpace(cfg.TeamID) == "" || strings.TrimSpace(cfg.BundleID) == "" {
		return nil, errors.New("APNs requires APNS_KEY_PEM, APNS_KEY_ID, APNS_TEAM_ID, and APNS_BUNDLE_ID")
	}
	priv, err := parseP256PrivateKey(cfg.KeyPEM)
	if err != nil {
		return nil, fmt.Errorf("invalid APNs private key: %w", err)
	}
	prodURL := strings.TrimRight(strings.TrimSpace(cfg.ProdURL), "/")
	if prodURL == "" {
		prodURL = defaultAPNSProdURL
	}
	sandboxURL := strings.TrimRight(strings.TrimSpace(cfg.SandboxURL), "/")
	if sandboxURL == "" {
		sandboxURL = defaultAPNSSandboxURL
	}
	client := cfg.HTTPClient
	if client == nil {
		client = &http.Client{
			Timeout: 10 * time.Second,
			Transport: &http.Transport{
				ForceAttemptHTTP2: true,
				MaxIdleConns:      32,
				IdleConnTimeout:   60 * time.Second,
			},
		}
	}
	return &APNSDispatcher{
		key:        priv,
		keyID:      strings.TrimSpace(cfg.KeyID),
		teamID:     strings.TrimSpace(cfg.TeamID),
		bundleID:   strings.TrimSpace(cfg.BundleID),
		prodURL:    prodURL,
		sandboxURL: sandboxURL,
		client:     client,
	}, nil
}

func (a *APNSDispatcher) bearerJWT(now time.Time) (string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.cachedToken != "" && now.Sub(a.tokenIssued) < 50*time.Minute {
		return a.cachedToken, nil
	}
	header, _ := json.Marshal(map[string]string{
		"alg": "ES256",
		"kid": a.keyID,
	})
	claims, _ := json.Marshal(map[string]any{
		"iss": a.teamID,
		"iat": now.Unix(),
	})
	tok, err := signES256JWT(a.key, header, claims)
	if err != nil {
		return "", err
	}
	a.cachedToken = tok
	a.tokenIssued = now
	return tok, nil
}

func (a *APNSDispatcher) Send(ctx context.Context, sub Subscription, payload NotifyPayload) error {
	if a == nil {
		return ErrTransportDisabled
	}
	jwtToken, err := a.bearerJWT(time.Now().UTC())
	if err != nil {
		return err
	}

	var apnsBody map[string]any
	pushType := "background"
	priority := "5"
	if payload.Kind == KindEvent && payload.Announcement != nil {
		pushType = "alert"
		priority = "10"
		apnsBody = map[string]any{
			"aps": map[string]any{
				"alert": map[string]any{
					"title": strings.TrimSpace(payload.Announcement.Title),
					"body":  strings.TrimSpace(payload.Announcement.Body),
				},
				"sound": "default",
			},
			"v":     1,
			"event": "announcement",
			"kind":  string(payload.Kind),
		}
		if payload.Announcement.URL != "" {
			apnsBody["url"] = payload.Announcement.URL
		}
	} else {
		// Strictly blind wake-up nudge: zero balances, addresses, txids, or memos.
		apnsBody = map[string]any{
			"aps": map[string]any{
				"content-available": 1,
			},
			"v":     1,
			"event": "new_activity",
			"kind":  string(payload.Kind),
		}
	}

	rawBody, err := json.Marshal(apnsBody)
	if err != nil {
		return err
	}

	baseURL := a.prodURL
	if sub.APNSSandbox {
		baseURL = a.sandboxURL
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/3/device/"+sub.Endpoint, bytes.NewReader(rawBody))
	if err != nil {
		return err
	}
	req.Header.Set("authorization", "bearer "+jwtToken)
	req.Header.Set("apns-topic", a.bundleID)
	req.Header.Set("apns-push-type", pushType)
	req.Header.Set("apns-priority", priority)
	req.Header.Set("content-type", "application/json")

	resp, err := a.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	respBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))

	if resp.StatusCode == http.StatusGone {
		return ErrDeadSubscription
	}
	if resp.StatusCode == http.StatusBadRequest {
		var apnsErr struct {
			Reason string `json:"reason"`
		}
		if json.Unmarshal(respBytes, &apnsErr) == nil {
			if apnsErr.Reason == "BadDeviceToken" || apnsErr.Reason == "Unregistered" {
				return ErrDeadSubscription
			}
		}
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("apns push failed with HTTP %d", resp.StatusCode)
	}
	return nil
}
