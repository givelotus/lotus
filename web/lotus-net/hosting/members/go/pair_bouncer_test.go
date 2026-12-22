package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const testPairSessionID = "0123456789abcdef0123456789abcdef"

func newTestBouncerMux(cfg pairBouncerConfig) (*pairBouncer, *http.ServeMux) {
	b := newPairBouncer(cfg)
	mux := http.NewServeMux()
	b.register(mux)
	return b, mux
}

func TestPairBouncerDirectPostGetDeleteAndCursors(t *testing.T) {
	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	_, mux := newTestBouncerMux(pairBouncerConfig{
		Now: func() time.Time { return now },
	})

	// 1. Receiver posts pair-hello directly to /api/v1/pair/{sessionId}
	req1 := httptest.NewRequest(http.MethodPost, "/api/v1/pair/"+testPairSessionID, strings.NewReader(`{"role":"receiver","kind":"pair-hello","envelope":{"ct":"opaque-1"}}`))
	req1.Header.Set("Origin", "https://wallet.lotus.net")
	req1.RemoteAddr = "192.0.2.10:12345"
	res1 := httptest.NewRecorder()
	mux.ServeHTTP(res1, req1)

	if res1.Code != http.StatusCreated {
		t.Fatalf("expected 201 Created, got %d: %s", res1.Code, res1.Body.String())
	}
	if got := res1.Header().Get("Access-Control-Allow-Origin"); got != "https://wallet.lotus.net" {
		t.Fatalf("expected CORS ACAO wallet.lotus.net, got %q", got)
	}
	if got := res1.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("expected Cache-Control: no-store, got %q", got)
	}
	var msg1 pairMessage
	if err := json.Unmarshal(res1.Body.Bytes(), &msg1); err != nil {
		t.Fatalf("unmarshal msg1: %v", err)
	}
	if msg1.Seq != 1 || msg1.Role != "receiver" || msg1.Kind != "pair-hello" {
		t.Fatalf("unexpected msg1: %+v", msg1)
	}

	// 2. Sender posts hello-reply
	req2 := httptest.NewRequest(http.MethodPost, "/api/v1/pair/"+testPairSessionID, strings.NewReader(`{"role":"sender","kind":"hello-reply","envelope":{"ct":"opaque-2"}}`))
	req2.Header.Set("Origin", "chrome-extension://abcdefghijklmnop")
	req2.RemoteAddr = "192.0.2.11:54321"
	res2 := httptest.NewRecorder()
	mux.ServeHTTP(res2, req2)
	if res2.Code != http.StatusCreated {
		t.Fatalf("expected 201 Created for sender reply, got %d: %s", res2.Code, res2.Body.String())
	}
	if got := res2.Header().Get("Access-Control-Allow-Origin"); got != "chrome-extension://abcdefghijklmnop" {
		t.Fatalf("expected extension CORS origin, got %q", got)
	}

	// 3. GET all messages (no role filter)
	getAll := httptest.NewRequest(http.MethodGet, "/api/v1/pair/"+testPairSessionID+"?after=0", nil)
	getAll.RemoteAddr = "192.0.2.10:12345"
	resAll := httptest.NewRecorder()
	mux.ServeHTTP(resAll, getAll)
	if resAll.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d", resAll.Code)
	}
	var bodyAll struct {
		Messages []pairMessage `json:"messages"`
	}
	if err := json.Unmarshal(resAll.Body.Bytes(), &bodyAll); err != nil {
		t.Fatalf("unmarshal getAll: %v", err)
	}
	if len(bodyAll.Messages) != 2 || bodyAll.Messages[0].Seq != 1 || bodyAll.Messages[1].Seq != 2 {
		t.Fatalf("expected 2 messages with seq 1,2, got %+v", bodyAll.Messages)
	}

	// 4. GET with role=receiver returns only peer (sender) messages
	getPeer := httptest.NewRequest(http.MethodGet, "/api/v1/pair/"+testPairSessionID+"?role=receiver&after=0", nil)
	getPeer.RemoteAddr = "192.0.2.10:12345"
	resPeer := httptest.NewRecorder()
	mux.ServeHTTP(resPeer, getPeer)
	var bodyPeer struct {
		Messages []pairMessage `json:"messages"`
	}
	if err := json.Unmarshal(resPeer.Body.Bytes(), &bodyPeer); err != nil {
		t.Fatalf("unmarshal getPeer: %v", err)
	}
	if len(bodyPeer.Messages) != 1 || bodyPeer.Messages[0].Role != "sender" || bodyPeer.Messages[0].Seq != 2 {
		t.Fatalf("expected only sender msg seq 2, got %+v", bodyPeer.Messages)
	}

	// 5. GET with after=2 returns empty slice []
	getAfter := httptest.NewRequest(http.MethodGet, "/api/v1/pair/"+testPairSessionID+"?after=2", nil)
	getAfter.RemoteAddr = "192.0.2.10:12345"
	resAfter := httptest.NewRecorder()
	mux.ServeHTTP(resAfter, getAfter)
	if !strings.Contains(resAfter.Body.String(), `"messages":[]`) {
		t.Fatalf("expected empty JSON array, got %s", resAfter.Body.String())
	}

	// 6. DELETE removes session cleanly
	delReq := httptest.NewRequest(http.MethodDelete, "/api/v1/pair/"+testPairSessionID, nil)
	delReq.RemoteAddr = "192.0.2.10:12345"
	delRes := httptest.NewRecorder()
	mux.ServeHTTP(delRes, delReq)
	if delRes.Code != http.StatusNoContent {
		t.Fatalf("expected 204 No Content on DELETE, got %d", delRes.Code)
	}

	// 7. Subsequent GET returns 404
	getGone := httptest.NewRequest(http.MethodGet, "/api/v1/pair/"+testPairSessionID, nil)
	getGone.RemoteAddr = "192.0.2.10:12345"
	resGone := httptest.NewRecorder()
	mux.ServeHTTP(resGone, getGone)
	if resGone.Code != http.StatusNotFound {
		t.Fatalf("expected 404 after DELETE, got %d", resGone.Code)
	}
}

func TestPairBouncerSessionsEndpointCompatibility(t *testing.T) {
	_, mux := newTestBouncerMux(pairBouncerConfig{})

	// POST /api/v1/pair/sessions creates a 32-hex session
	createReq := httptest.NewRequest(http.MethodPost, "/api/v1/pair/sessions", nil)
	createReq.RemoteAddr = "192.0.2.20:1000"
	createRes := httptest.NewRecorder()
	mux.ServeHTTP(createRes, createReq)
	if createRes.Code != http.StatusCreated {
		t.Fatalf("expected 201 Created, got %d: %s", createRes.Code, createRes.Body.String())
	}
	var created struct {
		SessionID     string `json:"session_id"`
		ExpiresInSecs int    `json:"expires_in_secs"`
	}
	if err := json.Unmarshal(createRes.Body.Bytes(), &created); err != nil {
		t.Fatalf("unmarshal session create: %v", err)
	}
	if !isValidPairSessionID(created.SessionID) || created.ExpiresInSecs != 120 {
		t.Fatalf("unexpected created session: %+v", created)
	}

	// POST /api/v1/pair/sessions/{id}/messages appends
	postReq := httptest.NewRequest(
		http.MethodPost,
		"/api/v1/pair/sessions/"+created.SessionID+"/messages",
		strings.NewReader(`{"role":"receiver","kind":"pair-hello","envelope":{"a":1}}`),
	)
	postReq.RemoteAddr = "192.0.2.20:1000"
	postRes := httptest.NewRecorder()
	mux.ServeHTTP(postRes, postReq)
	if postRes.Code != http.StatusCreated {
		t.Fatalf("expected 201 Created, got %d: %s", postRes.Code, postRes.Body.String())
	}

	// GET /api/v1/pair/sessions/{id}/messages polls
	getReq := httptest.NewRequest(http.MethodGet, "/api/v1/pair/sessions/"+created.SessionID+"/messages?role=sender&after=0", nil)
	getReq.RemoteAddr = "192.0.2.21:2000"
	getRes := httptest.NewRecorder()
	mux.ServeHTTP(getRes, getReq)
	if getRes.Code != http.StatusOK || !strings.Contains(getRes.Body.String(), `"pair-hello"`) {
		t.Fatalf("unexpected poll response: %d %s", getRes.Code, getRes.Body.String())
	}

	// DELETE /api/v1/pair/sessions/{id}
	delReq := httptest.NewRequest(http.MethodDelete, "/api/v1/pair/sessions/"+created.SessionID, nil)
	delReq.RemoteAddr = "192.0.2.20:1000"
	delRes := httptest.NewRecorder()
	mux.ServeHTTP(delRes, delReq)
	if delRes.Code != http.StatusNoContent {
		t.Fatalf("expected 204 No Content, got %d", delRes.Code)
	}
}

func TestPairBouncerValidationAndMaxBodySize(t *testing.T) {
	_, mux := newTestBouncerMux(pairBouncerConfig{
		RateLimitBurst: 100,
	})

	cases := []struct {
		name     string
		method   string
		path     string
		body     string
		wantCode int
	}{
		{"short session id", http.MethodPost, "/api/v1/pair/abc123", `{"role":"sender","kind":"pair-hello","envelope":{}}`, http.StatusBadRequest},
		{"uppercase session id", http.MethodPost, "/api/v1/pair/0123456789ABCDEF0123456789ABCDEF", `{"role":"sender","kind":"pair-hello","envelope":{}}`, http.StatusBadRequest},
		{"invalid role", http.MethodPost, "/api/v1/pair/" + testPairSessionID, `{"role":"observer","kind":"pair-hello","envelope":{}}`, http.StatusBadRequest},
		{"invalid kind", http.MethodPost, "/api/v1/pair/" + testPairSessionID, `{"role":"sender","kind":"unknown","envelope":{}}`, http.StatusBadRequest},
		{"null envelope", http.MethodPost, "/api/v1/pair/" + testPairSessionID, `{"role":"sender","kind":"pair-hello","envelope":null}`, http.StatusBadRequest},
		{"unknown field", http.MethodPost, "/api/v1/pair/" + testPairSessionID, `{"role":"sender","kind":"pair-hello","envelope":{},"extra":1}`, http.StatusBadRequest},
		{"trailing garbage", http.MethodPost, "/api/v1/pair/" + testPairSessionID, `{"role":"sender","kind":"pair-hello","envelope":{}}{}`, http.StatusBadRequest},
		{"oversized body > 64KiB", http.MethodPost, "/api/v1/pair/" + testPairSessionID, `{"role":"sender","kind":"pair-hello","envelope":"` + strings.Repeat("x", 65<<10) + `"}`, http.StatusRequestEntityTooLarge},
		{"negative after", http.MethodGet, "/api/v1/pair/" + testPairSessionID + "?after=-1", "", http.StatusBadRequest},
		{"invalid role filter", http.MethodGet, "/api/v1/pair/" + testPairSessionID + "?role=admin", "", http.StatusBadRequest},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, tc.path, bytes.NewBufferString(tc.body))
			req.RemoteAddr = "192.0.2.30:1000"
			res := httptest.NewRecorder()
			mux.ServeHTTP(res, req)
			if res.Code != tc.wantCode {
				t.Fatalf("expected %d, got %d: %s", tc.wantCode, res.Code, res.Body.String())
			}
		})
	}
}

func TestPairBouncerTTLExpiryCapsAndRateLimit(t *testing.T) {
	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	bouncer, mux := newTestBouncerMux(pairBouncerConfig{
		TTL:                   2 * time.Minute,
		MaxSessions:           2,
		MaxMessagesPerSession: 2,
		RateLimitPerMinute:    60,
		RateLimitBurst:        3,
		SweepInterval:         10 * time.Millisecond,
		Now:                   func() time.Time { return now },
	})

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	bouncer.startCleanup(ctx)

	post := func(ip, sid string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/pair/"+sid, strings.NewReader(`{"role":"sender","kind":"pair-hello","envelope":{"v":1}}`))
		req.RemoteAddr = ip + ":1234"
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, req)
		return res
	}

	s1 := "11111111111111111111111111111111"
	s2 := "22222222222222222222222222222222"
	s3 := "33333333333333333333333333333333"

	// MaxMessagesPerSession = 2
	if r := post("198.51.100.1", s1); r.Code != http.StatusCreated {
		t.Fatalf("msg 1 failed: %d", r.Code)
	}
	if r := post("198.51.100.1", s1); r.Code != http.StatusCreated {
		t.Fatalf("msg 2 failed: %d", r.Code)
	}
	if r := post("198.51.100.1", s1); r.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 on 3rd message in session, got %d", r.Code)
	}

	// Per-IP rate limit burst = 3 -> 4th request from same IP is rate limited
	if r := post("198.51.100.1", s2); r.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 on 4th request from same IP, got %d", r.Code)
	}

	// Different IP can create session 2, but session 3 hits MaxSessions = 2
	if r := post("198.51.100.2", s2); r.Code != http.StatusCreated {
		t.Fatalf("session 2 failed: %d", r.Code)
	}
	if r := post("198.51.100.2", s3); r.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 on MaxSessions cap, got %d", r.Code)
	}

	// Advance clock past 2-minute TTL -> sessions expire and s3 can now be created
	now = now.Add(2*time.Minute + time.Second)
	getExpired := httptest.NewRequest(http.MethodGet, "/api/v1/pair/"+s1, nil)
	getExpired.RemoteAddr = "198.51.100.3:1234"
	resExpired := httptest.NewRecorder()
	mux.ServeHTTP(resExpired, getExpired)
	if resExpired.Code != http.StatusNotFound {
		t.Fatalf("expected 404 after TTL expiry, got %d", resExpired.Code)
	}

	if r := post("198.51.100.3", s3); r.Code != http.StatusCreated {
		t.Fatalf("expected s3 to succeed after expiry freed capacity, got %d", r.Code)
	}
}

func TestPairBouncerCORS(t *testing.T) {
	_, mux := newTestBouncerMux(pairBouncerConfig{
		AllowedOrigins: []string{"https://selfhosted.example"},
	})

	allowed := []string{
		"https://wallet.lotus.net",
		"https://lotus.net",
		"https://selfhosted.example",
		"chrome-extension://abcdefghijklmnop",
		"moz-extension://12345678-1234-1234-1234-123456789abc",
		"safari-web-extension://12345678-1234-1234-1234-123456789abc",
	}
	for _, origin := range allowed {
		req := httptest.NewRequest(http.MethodOptions, "/api/v1/pair/"+testPairSessionID, nil)
		req.Header.Set("Origin", origin)
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, req)
		if res.Code != http.StatusNoContent {
			t.Fatalf("expected 204 for allowed origin %q, got %d", origin, res.Code)
		}
		if got := res.Header().Get("Access-Control-Allow-Origin"); got != origin {
			t.Fatalf("expected ACAO %q, got %q", origin, got)
		}
	}

	disallowed := []string{
		"https://evil.example",
		"chrome-extension://abc/extra/path",
	}
	for _, origin := range disallowed {
		req := httptest.NewRequest(http.MethodOptions, "/api/v1/pair/"+testPairSessionID, nil)
		req.Header.Set("Origin", origin)
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, req)
		if res.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for disallowed origin %q, got %d", origin, res.Code)
		}
		if got := res.Header().Get("Access-Control-Allow-Origin"); got != "" {
			t.Fatalf("expected no ACAO for disallowed origin %q, got %q", origin, got)
		}
	}
}
