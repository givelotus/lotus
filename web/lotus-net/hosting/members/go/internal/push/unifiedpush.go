package push

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"time"
)

type UnifiedPushConfig struct {
	HTTPClient            *http.Client
	AllowPrivateEndpoints bool
}

type UnifiedPushDispatcher struct {
	client       *http.Client
	allowPrivate bool
}

func NewUnifiedPushDispatcher(cfg UnifiedPushConfig) *UnifiedPushDispatcher {
	client := cfg.HTTPClient
	if client == nil {
		client = NewSSRFSafeHTTPClient(10*time.Second, cfg.AllowPrivateEndpoints)
	}
	return &UnifiedPushDispatcher{
		client:       client,
		allowPrivate: cfg.AllowPrivateEndpoints,
	}
}

func (u *UnifiedPushDispatcher) Send(ctx context.Context, sub Subscription, payload NotifyPayload) error {
	if err := ValidatePushEndpointURL(sub.Endpoint, u.allowPrivate); err != nil {
		return err
	}
	raw, err := payload.MarshalPayload()
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, sub.Endpoint, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("TTL", "86400")
	req.Header.Set("Urgency", "normal")

	resp, err := u.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))

	if resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone {
		return ErrDeadSubscription
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("unifiedpush failed with HTTP %d", resp.StatusCode)
	}
	return nil
}
