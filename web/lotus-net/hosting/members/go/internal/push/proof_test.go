package push_test

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/bip340"
	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/push"
)

func fetchChallengeNonce(t *testing.T, mux *http.ServeMux, method string) string {
	t.Helper()
	req := httptest.NewRequest(method, "/api/push/v1/challenge", nil)
	req.RemoteAddr = "198.51.100.50:4321"
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 from %s /api/push/v1/challenge, got %d: %s", method, rec.Code, rec.Body.String())
	}
	var resp struct {
		Nonce     string `json:"nonce"`
		ExpiresAt string `json:"expiresAt"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode challenge response: %v", err)
	}
	if len(resp.Nonce) != 64 || resp.ExpiresAt == "" {
		t.Fatalf("invalid challenge response: %+v", resp)
	}
	return resp.Nonce
}

func TestPushTopicProofOfPossessionAntiHijack(t *testing.T) {
	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	store := push.NewMemoryStore()
	handler := push.NewHandler(push.HandlerConfig{
		Store:                 store,
		Dispatcher:            &push.Dispatcher{Store: store},
		AllowPrivateEndpoints: true,
		RateLimitPerMinute:    100,
		Now:                   func() time.Time { return now },
	})
	mux := http.NewServeMux()
	handler.Register(mux)

	var priv, zero [32]byte
	priv[31] = 0x15
	pk, _, err := bip340.Sign(priv, zero, zero)
	if err != nil {
		t.Fatalf("derive pubkey: %v", err)
	}
	pkHex := hex.EncodeToString(pk[:])
	topicHash := bip340.TopicHash("payreq", pkHex)
	deviceID := "vase-device-owner-01"

	// 1. Unauthenticated subscription to explicit pubkey-bound topic ("payreq:<pubkey>") -> 401.
	unauthBody, _ := json.Marshal(map[string]any{
		"deviceId":  "vase-attacker-01",
		"transport": "unifiedpush",
		"endpoint":  "https://push.example.com/attacker",
		"topics":    []string{"payreq:" + pkHex},
	})
	unauthReq := httptest.NewRequest(http.MethodPost, "/api/push/v1/subscriptions", bytes.NewReader(unauthBody))
	unauthReq.RemoteAddr = "198.51.100.51:1000"
	unauthRec := httptest.NewRecorder()
	mux.ServeHTTP(unauthRec, unauthReq)
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated pubkey-bound topic, got %d: %s", unauthRec.Code, unauthRec.Body.String())
	}

	// 2. Fetch single-use challenge nonce via GET and POST; sign with valid BIP-340 key -> 200 OK.
	_ = fetchChallengeNonce(t, mux, http.MethodGet)
	nonce := fetchChallengeNonce(t, mux, http.MethodPost)
	digest := push.SubscribeProofDigest(deviceID, topicHash, nonce)
	_, sig, err := bip340.Sign(priv, digest, zero)
	if err != nil {
		t.Fatalf("sign subscribe proof: %v", err)
	}
	sigHex := hex.EncodeToString(sig[:])

	validBody, _ := json.Marshal(map[string]any{
		"deviceId":  deviceID,
		"transport": "unifiedpush",
		"endpoint":  "https://push.example.com/owner",
		"topics":    []string{topicHash},
		"proof": map[string]any{
			"pubkeyXOnly": pkHex,
			"nonce":       nonce,
			"signature":   sigHex,
		},
	})
	validReq := httptest.NewRequest(http.MethodPost, "/api/push/v1/subscriptions", bytes.NewReader(validBody))
	validReq.RemoteAddr = "198.51.100.50:4321"
	validRec := httptest.NewRecorder()
	mux.ServeHTTP(validRec, validReq)
	if validRec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK for valid BIP-340 proof, got %d: %s", validRec.Code, validRec.Body.String())
	}

	// 3. Replaying the same nonce MUST be rejected with 401.
	replayReq := httptest.NewRequest(http.MethodPost, "/api/push/v1/subscriptions", bytes.NewReader(validBody))
	replayReq.RemoteAddr = "198.51.100.50:4321"
	replayRec := httptest.NewRecorder()
	mux.ServeHTTP(replayRec, replayReq)
	if replayRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on replayed nonce, got %d: %s", replayRec.Code, replayRec.Body.String())
	}

	// 4. Now that topicHash is bound to pkHex, an unauthenticated hijacker trying to subscribe
	//    to the raw topicHash without a valid proof MUST be rejected with 401.
	hijackBody, _ := json.Marshal(map[string]any{
		"deviceId":  "vase-attacker-02",
		"transport": "unifiedpush",
		"endpoint":  "https://push.example.com/hijack",
		"topics":    []string{topicHash},
	})
	hijackReq := httptest.NewRequest(http.MethodPost, "/api/push/v1/subscriptions", bytes.NewReader(hijackBody))
	hijackReq.RemoteAddr = "198.51.100.52:1000"
	hijackRec := httptest.NewRecorder()
	mux.ServeHTTP(hijackRec, hijackReq)
	if hijackRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 when hijacking bound topicHash without proof, got %d: %s", hijackRec.Code, hijackRec.Body.String())
	}

	// 5. Forged signature with fresh nonce -> 401.
	nonce2 := fetchChallengeNonce(t, mux, http.MethodPost)
	forgedSig := "00" + sigHex[2:]
	if forgedSig == sigHex {
		forgedSig = "ff" + sigHex[2:]
	}
	forgedBody, _ := json.Marshal(map[string]any{
		"deviceId":  deviceID,
		"transport": "unifiedpush",
		"endpoint":  "https://push.example.com/owner",
		"topics":    []string{topicHash},
		"proof": map[string]any{
			"pubkeyXOnly": pkHex,
			"nonce":       nonce2,
			"signature":   forgedSig,
		},
	})
	forgedReq := httptest.NewRequest(http.MethodPost, "/api/push/v1/subscriptions", bytes.NewReader(forgedBody))
	forgedReq.RemoteAddr = "198.51.100.50:4321"
	forgedRec := httptest.NewRecorder()
	mux.ServeHTTP(forgedRec, forgedReq)
	if forgedRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on forged signature, got %d: %s", forgedRec.Code, forgedRec.Body.String())
	}

	// 6. Expired nonce (> 5 min) -> 401.
	nonce3 := fetchChallengeNonce(t, mux, http.MethodPost)
	now = now.Add(6 * time.Minute)
	digest3 := push.SubscribeProofDigest(deviceID, topicHash, nonce3)
	_, sig3, _ := bip340.Sign(priv, digest3, zero)
	expiredBody, _ := json.Marshal(map[string]any{
		"deviceId":  deviceID,
		"transport": "unifiedpush",
		"endpoint":  "https://push.example.com/owner",
		"topics":    []string{topicHash},
		"proof": map[string]any{
			"pubkeyXOnly": pkHex,
			"nonce":       nonce3,
			"signature":   hex.EncodeToString(sig3[:]),
		},
	})
	expiredReq := httptest.NewRequest(http.MethodPost, "/api/push/v1/subscriptions", bytes.NewReader(expiredBody))
	expiredReq.RemoteAddr = "198.51.100.50:4321"
	expiredRec := httptest.NewRecorder()
	mux.ServeHTTP(expiredRec, expiredReq)
	if expiredRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on expired nonce, got %d: %s", expiredRec.Code, expiredRec.Body.String())
	}
}
