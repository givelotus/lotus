package claims

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func newTestServer(t *testing.T, nowFn func() time.Time, rateLimit int) (*http.ServeMux, *MemoryStore) {
	t.Helper()
	store := NewMemoryStore()
	h := NewHandler(HandlerConfig{
		Store:              store,
		AllowedOrigins:     []string{"https://wallet.lotus.net", "https://xpi.cash"},
		TrustEdgeHeader:    true,
		RateLimitPerMinute: rateLimit,
		Now:                nowFn,
	})
	mux := http.NewServeMux()
	h.Register(mux)
	return mux, store
}

func TestClaimsCreateGetDeleteRoundtripJSONAndBinary(t *testing.T) {
	fixedNow := time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)
	mux, _ := newTestServer(t, func() time.Time { return fixedNow }, 20)

	// 1. JSON base64url upload
	payload := []byte("opaque-two-layer-ciphertext-bytes-0123456789")
	body, _ := json.Marshal(map[string]any{
		"blob": base64.RawURLEncoding.EncodeToString(payload),
	})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/claims", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.RemoteAddr = "198.51.100.10:1234"
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)

	if rec.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d: %s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("expected Cache-Control: no-store, got %q", got)
	}
	var created createResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}
	if len(created.ID) < 10 || len(created.ID) > 12 || !validIDRe.MatchString(created.ID) {
		t.Fatalf("unexpected short ID %q", created.ID)
	}
	if created.DeleteToken == "" {
		t.Fatalf("expected non-empty deleteToken")
	}
	wantExpires := fixedNow.Add(DefaultTTL).Unix()
	if created.ExpiresAt != wantExpires {
		t.Fatalf("expected expiresAt %d, got %d", wantExpires, created.ExpiresAt)
	}

	// 2. GET returns exact blob and Cache-Control: no-store
	getReq := httptest.NewRequest(http.MethodGet, "/api/v1/claims/"+created.ID, nil)
	getRec := httptest.NewRecorder()
	mux.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", getRec.Code, getRec.Body.String())
	}
	if got := getRec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("expected Cache-Control: no-store, got %q", got)
	}
	var fetched getResponse
	if err := json.Unmarshal(getRec.Body.Bytes(), &fetched); err != nil {
		t.Fatalf("decode get response: %v", err)
	}
	decoded, err := base64.RawURLEncoding.DecodeString(fetched.Blob)
	if err != nil {
		t.Fatalf("decode fetched blob: %v", err)
	}
	if !bytes.Equal(decoded, payload) {
		t.Fatalf("blob mismatch: got %q want %q", decoded, payload)
	}

	// 3. DELETE without token or with wrong token -> 403
	delMissing := httptest.NewRequest(http.MethodDelete, "/api/v1/claims/"+created.ID, nil)
	delMissingRec := httptest.NewRecorder()
	mux.ServeHTTP(delMissingRec, delMissing)
	if delMissingRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for missing token, got %d", delMissingRec.Code)
	}

	delWrong := httptest.NewRequest(http.MethodDelete, "/api/v1/claims/"+created.ID, nil)
	delWrong.Header.Set("X-Claim-Delete-Token", "wrong-token")
	delWrongRec := httptest.NewRecorder()
	mux.ServeHTTP(delWrongRec, delWrong)
	if delWrongRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for wrong token, got %d", delWrongRec.Code)
	}

	// 4. DELETE with valid token -> 204, then GET -> 404
	delOK := httptest.NewRequest(http.MethodDelete, "/api/v1/claims/"+created.ID, nil)
	delOK.Header.Set("X-Claim-Delete-Token", created.DeleteToken)
	delOKRec := httptest.NewRecorder()
	mux.ServeHTTP(delOKRec, delOK)
	if delOKRec.Code != http.StatusNoContent {
		t.Fatalf("expected 204, got %d", delOKRec.Code)
	}

	getAfter := httptest.NewRequest(http.MethodGet, "/api/v1/claims/"+created.ID, nil)
	getAfterRec := httptest.NewRecorder()
	mux.ServeHTTP(getAfterRec, getAfter)
	if getAfterRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 after delete, got %d", getAfterRec.Code)
	}

	// 5. Raw binary upload (application/octet-stream) + ttlSeconds query param
	binPayload := bytes.Repeat([]byte{0xab}, 256)
	binReq := httptest.NewRequest(http.MethodPost, "/api/v1/claims?ttlSeconds=7200", bytes.NewReader(binPayload))
	binReq.Header.Set("Content-Type", "application/octet-stream")
	binReq.RemoteAddr = "198.51.100.11:1234"
	binRec := httptest.NewRecorder()
	mux.ServeHTTP(binRec, binReq)
	if binRec.Code != http.StatusCreated {
		t.Fatalf("expected 201 for binary upload, got %d: %s", binRec.Code, binRec.Body.String())
	}
	var binCreated createResponse
	_ = json.Unmarshal(binRec.Body.Bytes(), &binCreated)
	if binCreated.ExpiresAt != fixedNow.Add(2*time.Hour).Unix() {
		t.Fatalf("unexpected binary expiresAt: %d", binCreated.ExpiresAt)
	}
}

func TestClaimsSizeAndTTLBounds(t *testing.T) {
	fixedNow := time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)
	mux, _ := newTestServer(t, func() time.Time { return fixedNow }, 100)

	// Exact 16 KiB succeeds
	exact16K := bytes.Repeat([]byte{0x42}, MaxBlobBytes)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/claims", bytes.NewReader(exact16K))
	req.Header.Set("Content-Type", "application/octet-stream")
	req.RemoteAddr = "198.51.100.20:1000"
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("expected 201 for exact 16 KiB, got %d: %s", rec.Code, rec.Body.String())
	}

	// 16 KiB + 1 byte -> 413 (binary)
	over16K := bytes.Repeat([]byte{0x42}, MaxBlobBytes+1)
	reqOver := httptest.NewRequest(http.MethodPost, "/api/v1/claims", bytes.NewReader(over16K))
	reqOver.Header.Set("Content-Type", "application/octet-stream")
	reqOver.RemoteAddr = "198.51.100.20:1000"
	recOver := httptest.NewRecorder()
	mux.ServeHTTP(recOver, reqOver)
	if recOver.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 for >16 KiB binary, got %d", recOver.Code)
	}

	// 16 KiB + 1 byte -> 413 (JSON)
	overJSON, _ := json.Marshal(map[string]any{"blob": base64.RawURLEncoding.EncodeToString(over16K)})
	reqOverJSON := httptest.NewRequest(http.MethodPost, "/api/v1/claims", bytes.NewReader(overJSON))
	reqOverJSON.Header.Set("Content-Type", "application/json")
	reqOverJSON.RemoteAddr = "198.51.100.20:1000"
	recOverJSON := httptest.NewRecorder()
	mux.ServeHTTP(recOverJSON, reqOverJSON)
	if recOverJSON.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 for >16 KiB JSON, got %d", recOverJSON.Code)
	}

	// TTL below 1h and above 90d -> 400
	for _, badTTL := range []int64{60, 3599, 90*86400 + 1} {
		b, _ := json.Marshal(map[string]any{
			"blob":       base64.RawURLEncoding.EncodeToString([]byte("hi")),
			"ttlSeconds": badTTL,
		})
		r := httptest.NewRequest(http.MethodPost, "/api/v1/claims", bytes.NewReader(b))
		r.Header.Set("Content-Type", "application/json")
		r.RemoteAddr = "198.51.100.21:1000"
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for ttlSeconds=%d, got %d", badTTL, w.Code)
		}
	}
}

func TestClaimsExpiryAndAutoPrune(t *testing.T) {
	now := time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)
	mux, store := newTestServer(t, func() time.Time { return now }, 20)

	body, _ := json.Marshal(map[string]any{
		"blob":       base64.RawURLEncoding.EncodeToString([]byte("ephemeral")),
		"ttlSeconds": 3600,
	})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/claims", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.RemoteAddr = "198.51.100.30:1000"
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d", rec.Code)
	}
	var created createResponse
	_ = json.Unmarshal(rec.Body.Bytes(), &created)

	// Advance clock past expiry
	now = now.Add(3601 * time.Second)
	getReq := httptest.NewRequest(http.MethodGet, "/api/v1/claims/"+created.ID, nil)
	getRec := httptest.NewRecorder()
	mux.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 after expiry, got %d", getRec.Code)
	}

	// Verify PruneExpired works cleanly
	if pruned, err := store.PruneExpired(context.Background(), now.Unix()); err != nil || pruned != 0 {
		t.Fatalf("expected already auto-pruned (0), got %d err=%v", pruned, err)
	}
}

func TestClaimsRateLimitAndCORS(t *testing.T) {
	now := time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)
	mux, _ := newTestServer(t, func() time.Time { return now }, 2)

	makeCreate := func(ip, origin string) *httptest.ResponseRecorder {
		body, _ := json.Marshal(map[string]any{"blob": base64.RawURLEncoding.EncodeToString([]byte("abc"))})
		req := httptest.NewRequest(http.MethodPost, "/api/v1/claims", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("CF-Connecting-IP", ip)
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		return rec
	}

	if r := makeCreate("203.0.113.5", "https://wallet.lotus.net"); r.Code != http.StatusCreated {
		t.Fatalf("expected 201 #1, got %d", r.Code)
	} else if r.Header().Get("Access-Control-Allow-Origin") != "https://wallet.lotus.net" {
		t.Fatalf("expected CORS header for wallet.lotus.net")
	}
	if r := makeCreate("203.0.113.5", "https://evil.example"); r.Code != http.StatusCreated {
		t.Fatalf("expected 201 #2, got %d", r.Code)
	} else if r.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Fatalf("unexpected CORS header for untrusted origin")
	}
	if r := makeCreate("203.0.113.5", "https://xpi.cash"); r.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 on 3rd request, got %d", r.Code)
	}
	// Different IP is unaffected
	if r := makeCreate("203.0.113.6", "https://xpi.cash"); r.Code != http.StatusCreated {
		t.Fatalf("expected 201 for other IP, got %d", r.Code)
	}
	// Window resets after 1 minute
	now = now.Add(61 * time.Second)
	if r := makeCreate("203.0.113.5", "https://xpi.cash"); r.Code != http.StatusCreated {
		t.Fatalf("expected 201 after window reset, got %d", r.Code)
	}

	// OPTIONS preflight
	opt := httptest.NewRequest(http.MethodOptions, "/api/v1/claims/abcdefghijkl", nil)
	opt.Header.Set("Origin", "https://xpi.cash")
	optRec := httptest.NewRecorder()
	mux.ServeHTTP(optRec, opt)
	if optRec.Code != http.StatusNoContent || optRec.Header().Get("Access-Control-Allow-Origin") != "https://xpi.cash" {
		t.Fatalf("unexpected OPTIONS response: %d origin=%q", optRec.Code, optRec.Header().Get("Access-Control-Allow-Origin"))
	}
}

func TestClaimsConcurrentRaceSafety(t *testing.T) {
	mux, store := newTestServer(t, func() time.Time { return time.Now().UTC() }, 1000)

	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			body, _ := json.Marshal(map[string]any{"blob": base64.RawURLEncoding.EncodeToString([]byte("concurrent-blob"))})
			req := httptest.NewRequest(http.MethodPost, "/api/v1/claims", bytes.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			req.RemoteAddr = "198.51.100.99:1000"
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)
			if rec.Code != http.StatusCreated {
				t.Errorf("goroutine %d: create status %d", idx, rec.Code)
				return
			}
			var created createResponse
			_ = json.Unmarshal(rec.Body.Bytes(), &created)

			getReq := httptest.NewRequest(http.MethodGet, "/api/v1/claims/"+created.ID, nil)
			getRec := httptest.NewRecorder()
			mux.ServeHTTP(getRec, getReq)
			if getRec.Code != http.StatusOK {
				t.Errorf("goroutine %d: get status %d", idx, getRec.Code)
			}

			delReq := httptest.NewRequest(http.MethodDelete, "/api/v1/claims/"+created.ID, nil)
			delReq.Header.Set("X-Claim-Delete-Token", created.DeleteToken)
			delRec := httptest.NewRecorder()
			mux.ServeHTTP(delRec, delReq)
			if delRec.Code != http.StatusNoContent {
				t.Errorf("goroutine %d: delete status %d", idx, delRec.Code)
			}

			_, _ = store.PruneExpired(context.Background(), time.Now().UTC().Unix())
		}(i)
	}
	wg.Wait()
}

func TestSchemaSQLContainsRequiredObjects(t *testing.T) {
	for _, needle := range []string{
		"public.claim_envelopes",
		"delete_token_hash",
		"expires_at",
		"idx_claim_envelopes_expires_at",
	} {
		if !strings.Contains(SchemaSQL, needle) {
			t.Fatalf("SchemaSQL missing %q", needle)
		}
	}
}
