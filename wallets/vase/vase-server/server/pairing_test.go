package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestPairingSessionsFullHandshakeAndDelete(t *testing.T) {
	now := time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)
	handler := NewRouter(Config{
		Now: func() time.Time { return now },
	})

	// 1. Create session
	req := httptest.NewRequest(http.MethodPost, "/api/v1/pairing/sessions", nil)
	req.RemoteAddr = "203.0.113.10:12345"
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d, want 201 (%s)", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("Cache-Control") != "no-store" || rec.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("missing security headers: %v", rec.Header())
	}

	var created struct {
		SessionID     string `json:"session_id"`
		ExpiresInSecs int64  `json:"expires_in_secs"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}
	if !isValidPairingSessionID(created.SessionID) || created.ExpiresInSecs != 120 {
		t.Fatalf("unexpected create response: %+v", created)
	}

	postMsg := func(role, kind, envelope string) *httptest.ResponseRecorder {
		body := fmt.Sprintf(`{"role":%q,"kind":%q,"envelope":%s}`, role, kind, envelope)
		r := httptest.NewRequest(http.MethodPost, "/api/v1/pairing/sessions/"+created.SessionID+"/messages", strings.NewReader(body))
		r.RemoteAddr = "203.0.113.10:12345"
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}

	pollMsgs := func(role string, after uint64) []pairingMessage {
		url := fmt.Sprintf("/api/v1/pairing/sessions/%s/messages?role=%s&after=%d", created.SessionID, role, after)
		r := httptest.NewRequest(http.MethodGet, url, nil)
		r.RemoteAddr = "203.0.113.10:12345"
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != http.StatusOK {
			t.Fatalf("poll status = %d, want 200 (%s)", w.Code, w.Body.String())
		}
		var resp struct {
			Messages []pairingMessage `json:"messages"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatalf("decode poll response: %v", err)
		}
		return resp.Messages
	}

	// 2. Receiver posts pair-hello
	if w := postMsg("receiver", "pair-hello", `{"v":1}`); w.Code != http.StatusCreated {
		t.Fatalf("post pair-hello = %d, want 201", w.Code)
	}
	// Receiver polling sees nothing (filters out own role); sender sees seq 1.
	if got := pollMsgs("receiver", 0); len(got) != 0 {
		t.Fatalf("receiver should not see own messages, got %d", len(got))
	}
	senderMsgs := pollMsgs("sender", 0)
	if len(senderMsgs) != 1 || senderMsgs[0].Seq != 1 || senderMsgs[0].Kind != "pair-hello" {
		t.Fatalf("unexpected sender poll: %+v", senderMsgs)
	}

	// 3. Sender posts hello-reply, receiver posts pair-confirm, sender posts confirm-reply
	if w := postMsg("sender", "hello-reply", `{"sid":"aa","Ya":"bb"}`); w.Code != http.StatusCreated {
		t.Fatalf("post hello-reply = %d", w.Code)
	}
	recvMsgs := pollMsgs("receiver", 0)
	if len(recvMsgs) != 1 || recvMsgs[0].Seq != 2 || string(recvMsgs[0].Envelope) != `{"sid":"aa","Ya":"bb"}` {
		t.Fatalf("unexpected receiver poll: %+v", recvMsgs)
	}
	if w := postMsg("receiver", "pair-confirm", `{"Yb":"cc","Tb":"dd"}`); w.Code != http.StatusCreated {
		t.Fatalf("post pair-confirm = %d", w.Code)
	}
	if w := postMsg("sender", "confirm-reply", `{"Ta":"ee","ciphertext":"ff"}`); w.Code != http.StatusCreated {
		t.Fatalf("post confirm-reply = %d", w.Code)
	}
	recvMsgs2 := pollMsgs("receiver", 2)
	if len(recvMsgs2) != 1 || recvMsgs2[0].Seq != 4 || recvMsgs2[0].Kind != "confirm-reply" {
		t.Fatalf("unexpected receiver poll after=2: %+v", recvMsgs2)
	}

	// 4. DELETE removes session cleanly (204 -> subsequent GET/DELETE returns 404)
	delReq := httptest.NewRequest(http.MethodDelete, "/api/v1/pairing/sessions/"+created.SessionID, nil)
	delReq.RemoteAddr = "203.0.113.10:12345"
	delRec := httptest.NewRecorder()
	handler.ServeHTTP(delRec, delReq)
	if delRec.Code != http.StatusNoContent {
		t.Fatalf("delete status = %d, want 204", delRec.Code)
	}
	afterDel := httptest.NewRequest(http.MethodGet, "/api/v1/pairing/sessions/"+created.SessionID+"/messages?role=sender&after=0", nil)
	afterDel.RemoteAddr = "203.0.113.10:12345"
	afterDelRec := httptest.NewRecorder()
	handler.ServeHTTP(afterDelRec, afterDel)
	if afterDelRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 after delete, got %d", afterDelRec.Code)
	}
}

func TestPairingSessionsBoundsAndHardening(t *testing.T) {
	now := time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)
	var mu sync.Mutex
	clock := func() time.Time {
		mu.Lock()
		defer mu.Unlock()
		return now
	}
	cfg := DefaultPairingConfig()
	cfg.MaxSessions = 2
	cfg.MaxMessagesPerSession = 2
	cfg.MaxMessageBytes = 512

	pairing := NewPairingRendezvous(cfg, clock)
	handler := NewRouter(Config{Pairing: pairing, Now: clock})

	createSession := func() (int, string) {
		r := httptest.NewRequest(http.MethodPost, "/api/v1/pairing/sessions", nil)
		r.RemoteAddr = "198.51.100.5:1111"
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		var out struct {
			SessionID string `json:"session_id"`
		}
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out.SessionID
	}

	code1, sid1 := createSession()
	code2, _ := createSession()
	code3, _ := createSession()
	if code1 != http.StatusCreated || code2 != http.StatusCreated || code3 != http.StatusServiceUnavailable {
		t.Fatalf("capacity enforcement failed: codes=%d,%d,%d", code1, code2, code3)
	}

	// Role/kind mismatch rejected (400)
	badRole := httptest.NewRequest(http.MethodPost, "/api/v1/pairing/sessions/"+sid1+"/messages",
		strings.NewReader(`{"role":"sender","kind":"pair-hello","envelope":{}}`))
	badRole.RemoteAddr = "198.51.100.5:1111"
	wBad := httptest.NewRecorder()
	handler.ServeHTTP(wBad, badRole)
	if wBad.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for sender posting pair-hello, got %d", wBad.Code)
	}

	// Unknown JSON field rejected (400)
	unknownField := httptest.NewRequest(http.MethodPost, "/api/v1/pairing/sessions/"+sid1+"/messages",
		strings.NewReader(`{"role":"receiver","kind":"pair-hello","envelope":{},"extra":1}`))
	unknownField.RemoteAddr = "198.51.100.5:1111"
	wUnk := httptest.NewRecorder()
	handler.ServeHTTP(wUnk, unknownField)
	if wUnk.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for unknown field, got %d", wUnk.Code)
	}

	// Oversized payload rejected (413)
	bigPayload := fmt.Sprintf(`{"role":"receiver","kind":"pair-hello","envelope":%q}`, strings.Repeat("a", 600))
	bigReq := httptest.NewRequest(http.MethodPost, "/api/v1/pairing/sessions/"+sid1+"/messages", bytes.NewBufferString(bigPayload))
	bigReq.RemoteAddr = "198.51.100.5:1111"
	wBig := httptest.NewRecorder()
	handler.ServeHTTP(wBig, bigReq)
	if wBig.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 for oversized message, got %d", wBig.Code)
	}

	// Per-session message cap (MaxMessagesPerSession = 2 -> 3rd returns 429)
	for i := 0; i < 3; i++ {
		r := httptest.NewRequest(http.MethodPost, "/api/v1/pairing/sessions/"+sid1+"/messages",
			strings.NewReader(`{"role":"receiver","kind":"pair-hello","envelope":{"i":1}}`))
		r.RemoteAddr = "198.51.100.5:1111"
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if i < 2 && w.Code != http.StatusCreated {
			t.Fatalf("msg %d status = %d, want 201", i, w.Code)
		}
		if i == 2 && w.Code != http.StatusTooManyRequests {
			t.Fatalf("msg 3 status = %d, want 429", w.Code)
		}
	}

	// Advancing clock past TTL purges expired sessions -> 404 on poll and new create succeeds
	mu.Lock()
	now = now.Add(DefaultPairingTTL + time.Second)
	mu.Unlock()

	expReq := httptest.NewRequest(http.MethodGet, "/api/v1/pairing/sessions/"+sid1+"/messages?role=sender&after=0", nil)
	expReq.RemoteAddr = "198.51.100.5:1111"
	wExp := httptest.NewRecorder()
	handler.ServeHTTP(wExp, expReq)
	if wExp.Code != http.StatusNotFound {
		t.Fatalf("expected 404 after TTL expiry, got %d", wExp.Code)
	}
	if code4, _ := createSession(); code4 != http.StatusCreated {
		t.Fatalf("expected new session creation after expiry, got %d", code4)
	}
}
