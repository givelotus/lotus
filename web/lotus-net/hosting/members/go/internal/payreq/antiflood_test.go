package payreq_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/payreq"
	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/push"
)

func TestDistributedBotnet100IPsTriggersAtMostOnePushAndPerTopicCap(t *testing.T) {
	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	_, _, topicHash := testKeypair(t, 0x21)

	var pushes atomic.Int32
	upServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		pushes.Add(1)
		w.WriteHeader(http.StatusCreated)
	}))
	defer upServer.Close()

	pushStore := push.NewMemoryStore()
	if err := pushStore.UpsertDevice(context.Background(), push.Subscription{
		DeviceID:  "vase-victim-phone-01",
		Transport: push.TransportUnifiedPush,
		Endpoint:  upServer.URL + "/push",
		CreatedAt: now,
		UpdatedAt: now,
		ExpiresAt: now.Add(24 * time.Hour),
	}, []string{topicHash}); err != nil {
		t.Fatalf("upsert push device: %v", err)
	}

	dispatcher := &push.Dispatcher{
		Store:          pushStore,
		UnifiedPush:    push.NewUnifiedPushDispatcher(push.UnifiedPushConfig{AllowPrivateEndpoints: true}),
		TopicCooldown:  30 * time.Second,
		TopicHourlyCap: 12,
		Now:            func() time.Time { return now },
	}

	handler := payreq.NewHandler(payreq.HandlerConfig{
		Store:                   payreq.NewMemoryStore(),
		Notifier:                dispatcher,
		RateLimitPerMinute:      30,
		TopicRateLimitPerMinute: 5,
		Now:                     func() time.Time { return now },
	})
	mux := http.NewServeMux()
	handler.Register(mux)

	body, _ := json.Marshal(map[string]any{
		"topicHash":  topicHash,
		"ciphertext": base64.StdEncoding.EncodeToString([]byte("botnet-spam-blob")),
	})

	// Simulate 100 rapid drops from 100 distinct IPs for the same recipient topicHash.
	created := 0
	throttled := 0
	for i := 0; i < 100; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/payreq/v1/inbox", bytes.NewReader(body))
		req.RemoteAddr = fmt.Sprintf("198.51.100.%d:5000", (i%250)+1)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		switch rec.Code {
		case http.StatusCreated:
			created++
		case http.StatusTooManyRequests:
			throttled++
		default:
			t.Fatalf("unexpected status on drop #%d: %d (%s)", i, rec.Code, rec.Body.String())
		}
	}

	if created != 5 || throttled != 95 {
		t.Fatalf("expected 5 accepted + 95 per-topic throttled (429), got created=%d throttled=%d", created, throttled)
	}
	if pushes.Load() != 1 {
		t.Fatalf("expected at most 1 push across 100 distributed drops, got %d", pushes.Load())
	}
}

func TestZeroPushWhenInboxFullOrThrottled(t *testing.T) {
	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	_, _, topicHash := testKeypair(t, 0x22)

	var pushes atomic.Int32
	upServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		pushes.Add(1)
		w.WriteHeader(http.StatusCreated)
	}))
	defer upServer.Close()

	pushStore := push.NewMemoryStore()
	if err := pushStore.UpsertDevice(context.Background(), push.Subscription{
		DeviceID:  "vase-full-inbox-phone",
		Transport: push.TransportUnifiedPush,
		Endpoint:  upServer.URL + "/push",
		CreatedAt: now,
		UpdatedAt: now,
		ExpiresAt: now.Add(24 * time.Hour),
	}, []string{topicHash}); err != nil {
		t.Fatalf("upsert push device: %v", err)
	}

	// Fill inbox to MaxPendingPerTopic (50) directly in store.
	store := payreq.NewMemoryStore()
	for i := 0; i < payreq.MaxPendingPerTopic; i++ {
		if _, err := store.Put(context.Background(), topicHash, []byte("filled"), payreq.DefaultTTL, now); err != nil {
			t.Fatalf("prefill #%d: %v", i, err)
		}
	}

	dispatcher := &push.Dispatcher{
		Store:          pushStore,
		UnifiedPush:    push.NewUnifiedPushDispatcher(push.UnifiedPushConfig{AllowPrivateEndpoints: true}),
		TopicCooldown:  30 * time.Second,
		TopicHourlyCap: 12,
		Now:            func() time.Time { return now },
	}

	handler := payreq.NewHandler(payreq.HandlerConfig{
		Store:                   store,
		Notifier:                dispatcher,
		RateLimitPerMinute:      100,
		TopicRateLimitPerMinute: 100,
		Now:                     func() time.Time { return now },
	})
	mux := http.NewServeMux()
	handler.Register(mux)

	body, _ := json.Marshal(map[string]any{
		"topicHash":  topicHash,
		"ciphertext": base64.StdEncoding.EncodeToString([]byte("overflow-blob")),
	})
	req := httptest.NewRequest(http.MethodPost, "/api/payreq/v1/inbox", bytes.NewReader(body))
	req.RemoteAddr = "203.0.113.10:1234"
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)

	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 on full 50-item inbox, got %d", rec.Code)
	}
	if pushes.Load() != 0 {
		t.Fatalf("expected 0 pushes when inbox is full, got %d", pushes.Load())
	}
}

func TestContactTokenBypassesStampGateAndColdLimit(t *testing.T) {
	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	priv, pkHex, topicHash := testKeypair(t, 0x23)

	var pushes atomic.Int32
	upServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		pushes.Add(1)
		w.WriteHeader(http.StatusCreated)
	}))
	defer upServer.Close()

	pushStore := push.NewMemoryStore()
	_ = pushStore.UpsertDevice(context.Background(), push.Subscription{
		DeviceID:  "vase-token-phone-01",
		Transport: push.TransportUnifiedPush,
		Endpoint:  upServer.URL + "/push",
		CreatedAt: now,
		UpdatedAt: now,
		ExpiresAt: now.Add(24 * time.Hour),
	}, []string{topicHash})

	dispatcher := &push.Dispatcher{
		Store:          pushStore,
		UnifiedPush:    push.NewUnifiedPushDispatcher(push.UnifiedPushConfig{AllowPrivateEndpoints: true}),
		TopicCooldown:  30 * time.Second,
		TopicHourlyCap: 12,
		Now:            func() time.Time { return now },
	}

	handler := payreq.NewHandler(payreq.HandlerConfig{
		Store:                   payreq.NewMemoryStore(),
		Notifier:                dispatcher,
		RateLimitPerMinute:      100,
		TopicRateLimitPerMinute: 2,
		RequireStamp:            true,
		StampVerifier: func(_ context.Context, _ string, stamp string) bool {
			return stamp == "valid-xpi-stamp"
		},
		Now: func() time.Time { return now },
	})
	mux := http.NewServeMux()
	handler.Register(mux)

	dropBody, _ := json.Marshal(map[string]any{
		"topicHash":  topicHash,
		"ciphertext": base64.StdEncoding.EncodeToString([]byte("msg-blob")),
	})

	// 1. Stranger without stamp or contactToken -> 402 Payment Required, 0 pushes.
	strangerReq := httptest.NewRequest(http.MethodPost, "/api/payreq/v1/inbox", bytes.NewReader(dropBody))
	strangerReq.RemoteAddr = "203.0.113.20:1000"
	strangerRec := httptest.NewRecorder()
	mux.ServeHTTP(strangerRec, strangerReq)
	if strangerRec.Code != http.StatusPaymentRequired {
		t.Fatalf("expected 402 for unstamped stranger, got %d", strangerRec.Code)
	}
	if pushes.Load() != 0 {
		t.Fatalf("expected 0 pushes on 402 rejection, got %d", pushes.Load())
	}

	// 2. Recipient issues a contactToken via BIP-340 signed POST /api/payreq/v1/tokens.
	tokBody, _ := json.Marshal(map[string]any{"topicHash": topicHash, "ttlSeconds": 3600})
	pk, tsStr, sig := signPullHeaders(t, priv, pkHex, topicHash, now.Unix())
	tokReq := httptest.NewRequest(http.MethodPost, "/api/payreq/v1/tokens", bytes.NewReader(tokBody))
	tokReq.RemoteAddr = "203.0.113.21:1000"
	tokReq.Header.Set("X-Lotus-Pubkey", pk)
	tokReq.Header.Set("X-Lotus-Timestamp", tsStr)
	tokReq.Header.Set("X-Lotus-Signature", sig)
	tokRec := httptest.NewRecorder()
	mux.ServeHTTP(tokRec, tokReq)
	if tokRec.Code != http.StatusCreated {
		t.Fatalf("expected 201 issuing contactToken, got %d: %s", tokRec.Code, tokRec.Body.String())
	}
	var tokResp struct {
		ContactToken string `json:"contactToken"`
	}
	_ = json.Unmarshal(tokRec.Body.Bytes(), &tokResp)
	if len(tokResp.ContactToken) != 64 {
		t.Fatalf("expected 64-hex contactToken, got %q", tokResp.ContactToken)
	}

	// 3. Mutual contact with Bearer contactToken bypasses stamp gate AND cold 2/min limit,
	//    while push coalescing still caps pushes to 1 within 30s!
	for i := 0; i < 4; i++ {
		cReq := httptest.NewRequest(http.MethodPost, "/api/payreq/v1/inbox", bytes.NewReader(dropBody))
		cReq.RemoteAddr = "203.0.113.22:1000"
		cReq.Header.Set("Authorization", "Bearer "+tokResp.ContactToken)
		cRec := httptest.NewRecorder()
		mux.ServeHTTP(cRec, cReq)
		if cRec.Code != http.StatusCreated {
			t.Fatalf("trusted contact drop #%d expected 201, got %d: %s", i, cRec.Code, cRec.Body.String())
		}
	}
	if pushes.Load() != 1 {
		t.Fatalf("expected 1 coalesced push for 4 rapid trusted contact drops, got %d", pushes.Load())
	}
}
