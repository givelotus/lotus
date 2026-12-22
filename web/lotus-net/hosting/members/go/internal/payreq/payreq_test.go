package payreq_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/bip340"
	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/payreq"
	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/push"
)

func testKeypair(t *testing.T, privByte byte) ([32]byte, string, string) {
	t.Helper()
	var priv, zero [32]byte
	priv[31] = privByte
	pk, _, err := bip340.Sign(priv, zero, zero)
	if err != nil {
		t.Fatalf("derive pubkey: %v", err)
	}
	pkHex := hex.EncodeToString(pk[:])
	topicHash := bip340.TopicHash("payreq", pkHex)
	return priv, pkHex, topicHash
}

func signPullHeaders(t *testing.T, priv [32]byte, pkHex, topicHash string, ts int64) (string, string, string) {
	t.Helper()
	tsStr := strconv.FormatInt(ts, 10)
	digest := payreq.PullAuthDigest(topicHash, tsStr)
	var aux [32]byte
	_, sig, err := bip340.Sign(priv, digest, aux)
	if err != nil {
		t.Fatalf("sign pull: %v", err)
	}
	return pkHex, tsStr, hex.EncodeToString(sig[:])
}

func TestBlindInboxE2EDropPushFanOutPullAndDelete(t *testing.T) {
	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	priv, pkHex, topicHash := testKeypair(t, 0x07)

	// Wire a real push.Dispatcher with a UnifiedPush test endpoint to verify blind wake-up fan-out.
	var pushReceived atomic.Int32
	var lastPushBody []byte
	upServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		lastPushBody = body
		pushReceived.Add(1)
		w.WriteHeader(http.StatusCreated)
	}))
	defer upServer.Close()

	pushStore := push.NewMemoryStore()
	if err := pushStore.UpsertDevice(context.Background(), push.Subscription{
		DeviceID:  "vase-device-payreq-01",
		Transport: push.TransportUnifiedPush,
		Endpoint:  upServer.URL + "/push",
		CreatedAt: now,
		UpdatedAt: now,
		ExpiresAt: now.Add(24 * time.Hour),
	}, []string{topicHash}); err != nil {
		t.Fatalf("upsert push device: %v", err)
	}

	dispatcher := &push.Dispatcher{
		Store:       pushStore,
		UnifiedPush: push.NewUnifiedPushDispatcher(push.UnifiedPushConfig{AllowPrivateEndpoints: true}),
		Now:         func() time.Time { return now },
	}

	store := payreq.NewMemoryStore()
	handler := payreq.NewHandler(payreq.HandlerConfig{
		Store:    store,
		Notifier: dispatcher,
		Now:      func() time.Time { return now },
	})
	mux := http.NewServeMux()
	handler.Register(mux)

	// 1. Blind drop of opaque ciphertext (extensible E2E envelope — server never inspects contents).
	opaqueBytes := []byte("opaque-ecies-ciphertext-v1-any-envelope-kind")
	ciphertextB64 := base64.StdEncoding.EncodeToString(opaqueBytes)
	dropBody, _ := json.Marshal(map[string]any{
		"topicHash":  topicHash,
		"ciphertext": ciphertextB64,
		"ttlSeconds": 604800,
	})
	dropReq := httptest.NewRequest(http.MethodPost, "/api/v1/payreq/inbox", bytes.NewReader(dropBody))
	dropReq.RemoteAddr = "198.51.100.10:12345"
	dropRec := httptest.NewRecorder()
	mux.ServeHTTP(dropRec, dropReq)
	if dropRec.Code != http.StatusCreated {
		t.Fatalf("expected 201 Created, got %d: %s", dropRec.Code, dropRec.Body.String())
	}
	var dropResp struct {
		ID        string `json:"id"`
		ExpiresAt string `json:"expiresAt"`
	}
	if err := json.Unmarshal(dropRec.Body.Bytes(), &dropResp); err != nil {
		t.Fatalf("decode drop response: %v", err)
	}
	if dropResp.ID == "" || dropResp.ExpiresAt == "" {
		t.Fatalf("expected non-empty id and expiresAt, got %+v", dropResp)
	}

	// Verify blind push wake-up nudge was fanned out with zero plaintext.
	if pushReceived.Load() != 1 {
		t.Fatalf("expected 1 push wake-up nudge, got %d", pushReceived.Load())
	}
	var pushPayload map[string]any
	if err := json.Unmarshal(lastPushBody, &pushPayload); err != nil {
		t.Fatalf("decode push payload: %v", err)
	}
	if pushPayload["kind"] != "payreq" || pushPayload["event"] != "new_activity" {
		t.Fatalf("unexpected blind push payload: %+v", pushPayload)
	}
	if bytes.Contains(lastPushBody, opaqueBytes) {
		t.Fatal("push payload must be strictly blind and never contain ciphertext or plaintext")
	}

	// 2. Unauthorized GETs must be rejected with 401.
	// 2a. Missing auth headers
	unauthRec := httptest.NewRecorder()
	mux.ServeHTTP(unauthRec, httptest.NewRequest(http.MethodGet, "/api/v1/payreq/inbox/"+topicHash, nil))
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for missing headers, got %d", unauthRec.Code)
	}

	// 2b. Wrong keypair attempting to read someone else's inbox
	otherPriv, otherPK, _ := testKeypair(t, 0x09)
	opk, ots, osig := signPullHeaders(t, otherPriv, otherPK, topicHash, now.Unix())
	wrongKeyReq := httptest.NewRequest(http.MethodGet, "/api/v1/payreq/inbox/"+topicHash, nil)
	wrongKeyReq.Header.Set("X-Lotus-Pubkey", opk)
	wrongKeyReq.Header.Set("X-Lotus-Timestamp", ots)
	wrongKeyReq.Header.Set("X-Lotus-Signature", osig)
	wrongKeyRec := httptest.NewRecorder()
	mux.ServeHTTP(wrongKeyRec, wrongKeyReq)
	if wrongKeyRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for wrong pubkey, got %d", wrongKeyRec.Code)
	}

	// 2c. Expired timestamp (> 5 minutes skew)
	epk, ets, esig := signPullHeaders(t, priv, pkHex, topicHash, now.Add(-6*time.Minute).Unix())
	expiredAuthReq := httptest.NewRequest(http.MethodGet, "/api/v1/payreq/inbox/"+topicHash, nil)
	expiredAuthReq.Header.Set("X-Lotus-Pubkey", epk)
	expiredAuthReq.Header.Set("X-Lotus-Timestamp", ets)
	expiredAuthReq.Header.Set("X-Lotus-Signature", esig)
	expiredAuthRec := httptest.NewRecorder()
	mux.ServeHTTP(expiredAuthRec, expiredAuthReq)
	if expiredAuthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for expired auth timestamp, got %d", expiredAuthRec.Code)
	}

	// 2d. Forged signature
	pk, tsStr, sig := signPullHeaders(t, priv, pkHex, topicHash, now.Unix())
	forgedSig := "00" + sig[2:]
	if forgedSig == sig {
		forgedSig = "ff" + sig[2:]
	}
	forgedReq := httptest.NewRequest(http.MethodGet, "/api/v1/payreq/inbox/"+topicHash, nil)
	forgedReq.Header.Set("X-Lotus-Pubkey", pk)
	forgedReq.Header.Set("X-Lotus-Timestamp", tsStr)
	forgedReq.Header.Set("X-Lotus-Signature", forgedSig)
	forgedRec := httptest.NewRecorder()
	mux.ServeHTTP(forgedRec, forgedReq)
	if forgedRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for forged signature, got %d", forgedRec.Code)
	}

	// 3. Valid BIP-340 signed GET returns the opaque ciphertext.
	getReq := httptest.NewRequest(http.MethodGet, "/api/v1/payreq/inbox/"+topicHash, nil)
	getReq.Header.Set("X-Lotus-Pubkey", pk)
	getReq.Header.Set("X-Lotus-Timestamp", tsStr)
	getReq.Header.Set("X-Lotus-Signature", sig)
	getRec := httptest.NewRecorder()
	mux.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d: %s", getRec.Code, getRec.Body.String())
	}
	var pullResp struct {
		TopicHash string        `json:"topicHash"`
		Items     []payreq.Item `json:"items"`
	}
	if err := json.Unmarshal(getRec.Body.Bytes(), &pullResp); err != nil {
		t.Fatalf("decode pull response: %v", err)
	}
	if len(pullResp.Items) != 1 || pullResp.Items[0].ID != dropResp.ID || pullResp.Items[0].Ciphertext != ciphertextB64 {
		t.Fatalf("unexpected pull items: %+v", pullResp.Items)
	}

	// 4. Unauthorized DELETE rejected with 401.
	unauthDelRec := httptest.NewRecorder()
	mux.ServeHTTP(unauthDelRec, httptest.NewRequest(http.MethodDelete, "/api/v1/payreq/inbox/"+topicHash+"/"+dropResp.ID, nil))
	if unauthDelRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated DELETE, got %d", unauthDelRec.Code)
	}

	// 5. Valid BIP-340 signed DELETE removes the item.
	delReq := httptest.NewRequest(http.MethodDelete, "/api/v1/payreq/inbox/"+topicHash+"/"+dropResp.ID, nil)
	delReq.Header.Set("X-Lotus-Pubkey", pk)
	delReq.Header.Set("X-Lotus-Timestamp", tsStr)
	delReq.Header.Set("X-Lotus-Signature", sig)
	delRec := httptest.NewRecorder()
	mux.ServeHTTP(delRec, delReq)
	if delRec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK on DELETE, got %d: %s", delRec.Code, delRec.Body.String())
	}

	// Subsequent GET returns empty array, and second DELETE returns 404.
	get2Req := httptest.NewRequest(http.MethodGet, "/api/v1/payreq/inbox/"+topicHash, nil)
	get2Req.Header.Set("X-Lotus-Pubkey", pk)
	get2Req.Header.Set("X-Lotus-Timestamp", tsStr)
	get2Req.Header.Set("X-Lotus-Signature", sig)
	get2Rec := httptest.NewRecorder()
	mux.ServeHTTP(get2Rec, get2Req)
	if get2Rec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK on second GET, got %d", get2Rec.Code)
	}
	var pullResp2 struct {
		Items []payreq.Item `json:"items"`
	}
	if err := json.Unmarshal(get2Rec.Body.Bytes(), &pullResp2); err != nil {
		t.Fatalf("decode second pull response: %v", err)
	}
	if len(pullResp2.Items) != 0 {
		t.Fatalf("expected 0 items after delete, got %d", len(pullResp2.Items))
	}

	del2Req := httptest.NewRequest(http.MethodDelete, "/api/v1/payreq/inbox/"+topicHash+"/"+dropResp.ID, nil)
	del2Req.Header.Set("X-Lotus-Pubkey", pk)
	del2Req.Header.Set("X-Lotus-Timestamp", tsStr)
	del2Req.Header.Set("X-Lotus-Signature", sig)
	del2Rec := httptest.NewRecorder()
	mux.ServeHTTP(del2Rec, del2Req)
	if del2Rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 on deleting missing item, got %d", del2Rec.Code)
	}
}

func TestBlindInboxOversizeExpiryCapAndRateLimit(t *testing.T) {
	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	priv, pkHex, topicHash := testKeypair(t, 0x0b)

	store := payreq.NewMemoryStore()
	handler := payreq.NewHandler(payreq.HandlerConfig{
		Store:                   store,
		RateLimitPerMinute:      100,
		TopicRateLimitPerMinute: 100,
		Now:                     func() time.Time { return now },
	})
	mux := http.NewServeMux()
	handler.Register(mux)

	// 1. Oversize ciphertext (> 8 KiB) rejected with 413.
	tooBig := bytes.Repeat([]byte{0xab}, payreq.MaxCiphertextBytes+1)
	bigBody, _ := json.Marshal(map[string]any{
		"topicHash":  topicHash,
		"ciphertext": base64.StdEncoding.EncodeToString(tooBig),
	})
	bigReq := httptest.NewRequest(http.MethodPost, "/api/v1/payreq/inbox", bytes.NewReader(bigBody))
	bigReq.RemoteAddr = "198.51.100.11:1234"
	bigRec := httptest.NewRecorder()
	mux.ServeHTTP(bigRec, bigReq)
	if bigRec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 for >8 KiB ciphertext, got %d: %s", bigRec.Code, bigRec.Body.String())
	}

	// 2. Expired item is hidden on GET and pruned cleanly.
	shortBody, _ := json.Marshal(map[string]any{
		"topicHash":  topicHash,
		"ciphertext": base64.StdEncoding.EncodeToString([]byte("short-lived-blob")),
		"ttlSeconds": 60,
	})
	shortReq := httptest.NewRequest(http.MethodPost, "/api/v1/payreq/inbox", bytes.NewReader(shortBody))
	shortReq.RemoteAddr = "198.51.100.11:1234"
	shortRec := httptest.NewRecorder()
	mux.ServeHTTP(shortRec, shortReq)
	if shortRec.Code != http.StatusCreated {
		t.Fatalf("expected 201 for short-lived drop, got %d", shortRec.Code)
	}

	// Advance clock past TTL.
	now = now.Add(2 * time.Minute)
	pk, tsStr, sig := signPullHeaders(t, priv, pkHex, topicHash, now.Unix())
	getReq := httptest.NewRequest(http.MethodGet, "/api/v1/payreq/inbox/"+topicHash, nil)
	getReq.Header.Set("X-Lotus-Pubkey", pk)
	getReq.Header.Set("X-Lotus-Timestamp", tsStr)
	getReq.Header.Set("X-Lotus-Signature", sig)
	getRec := httptest.NewRecorder()
	mux.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d", getRec.Code)
	}
	var pullResp struct {
		Items []payreq.Item `json:"items"`
	}
	_ = json.Unmarshal(getRec.Body.Bytes(), &pullResp)
	if len(pullResp.Items) != 0 {
		t.Fatalf("expected expired item to be filtered out, got %d items", len(pullResp.Items))
	}

	// 3. Enforce per-topic cap (MaxPendingPerTopic = 50).
	smallBody, _ := json.Marshal(map[string]any{
		"topicHash":  topicHash,
		"ciphertext": base64.StdEncoding.EncodeToString([]byte("msg")),
	})
	for i := 0; i < payreq.MaxPendingPerTopic; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/payreq/inbox", bytes.NewReader(smallBody))
		req.RemoteAddr = "198.51.100.12:1234"
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusCreated {
			t.Fatalf("drop #%d failed with %d: %s", i, rec.Code, rec.Body.String())
		}
	}
	overCapReq := httptest.NewRequest(http.MethodPost, "/api/v1/payreq/inbox", bytes.NewReader(smallBody))
	overCapReq.RemoteAddr = "198.51.100.12:1234"
	overCapRec := httptest.NewRecorder()
	mux.ServeHTTP(overCapRec, overCapReq)
	if overCapRec.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 when exceeding per-topic cap, got %d", overCapRec.Code)
	}

	// 4. Enforce IP rate limit on POST.
	rlHandler := payreq.NewHandler(payreq.HandlerConfig{
		Store:              payreq.NewMemoryStore(),
		RateLimitPerMinute: 2,
		Now:                func() time.Time { return now },
	})
	rlMux := http.NewServeMux()
	rlHandler.Register(rlMux)
	for i := 0; i < 2; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/payreq/inbox", bytes.NewReader(smallBody))
		req.RemoteAddr = "203.0.113.5:9999"
		rec := httptest.NewRecorder()
		rlMux.ServeHTTP(rec, req)
		if rec.Code != http.StatusCreated {
			t.Fatalf("rate-limited test drop #%d expected 201, got %d", i, rec.Code)
		}
	}
	thirdReq := httptest.NewRequest(http.MethodPost, "/api/v1/payreq/inbox", bytes.NewReader(smallBody))
	thirdReq.RemoteAddr = "203.0.113.5:9999"
	thirdRec := httptest.NewRecorder()
	rlMux.ServeHTTP(thirdRec, thirdReq)
	if thirdRec.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 on rate limit exceeded, got %d", thirdRec.Code)
	}
}

type recordedAlerts struct {
	calls []string
	err   error
}

func (r *recordedAlerts) Register(_ context.Context, address, pubkey string) error {
	r.calls = append(r.calls, "on "+address+" "+pubkey)
	return r.err
}

func (r *recordedAlerts) Unregister(_ context.Context, address, pubkey string) error {
	r.calls = append(r.calls, "off "+address+" "+pubkey)
	return r.err
}

func TestAddressAlertsBelongToTheInboxOwner(t *testing.T) {
	now := time.Date(2026, 12, 21, 12, 0, 0, 0, time.UTC)
	priv, pkHex, topicHash := testKeypair(t, 0x07)
	otherPriv, otherPk, _ := testKeypair(t, 0x08)
	alerts := &recordedAlerts{}
	mux := http.NewServeMux()
	payreq.NewHandler(payreq.HandlerConfig{
		Store:         payreq.NewMemoryStore(),
		AddressAlerts: alerts,
		Now:           func() time.Time { return now },
	}).Register(mux)

	do := func(method string, signer [32]byte, signerPk string, ts time.Time) int {
		t.Helper()
		req := httptest.NewRequest(method, "/api/v1/payreq/inbox/"+topicHash+"/addresses/lotus-address", nil)
		if signerPk != "" {
			pk, tsStr, sig := signPullHeaders(t, signer, signerPk, topicHash, ts.Unix())
			req.Header.Set("X-Lotus-Pubkey", pk)
			req.Header.Set("X-Lotus-Timestamp", tsStr)
			req.Header.Set("X-Lotus-Signature", sig)
		}
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		return rec.Code
	}

	// Only the wallet that owns the inbox may change its alerts.
	if code := do(http.MethodPut, priv, "", now); code != http.StatusUnauthorized {
		t.Fatalf("unsigned request: status %d, want 401", code)
	}
	if code := do(http.MethodPut, otherPriv, otherPk, now); code != http.StatusUnauthorized {
		t.Fatalf("request signed by another wallet: status %d, want 401", code)
	}
	if code := do(http.MethodDelete, priv, pkHex, now.Add(-time.Hour)); code != http.StatusUnauthorized {
		t.Fatalf("stale signature: status %d, want 401", code)
	}
	if len(alerts.calls) != 0 {
		t.Fatalf("rejected requests changed alerts: %v", alerts.calls)
	}

	if code := do(http.MethodPut, priv, pkHex, now); code != http.StatusNoContent {
		t.Fatalf("turning alerts on: status %d, want 204", code)
	}
	if code := do(http.MethodDelete, priv, pkHex, now); code != http.StatusNoContent {
		t.Fatalf("turning alerts off: status %d, want 204", code)
	}
	want := []string{"on lotus-address " + pkHex, "off lotus-address " + pkHex}
	if len(alerts.calls) != 2 || alerts.calls[0] != want[0] || alerts.calls[1] != want[1] {
		t.Fatalf("calls = %v, want %v", alerts.calls, want)
	}

	for err, status := range map[error]int{
		payreq.ErrAlertAddress:   http.StatusBadRequest,
		payreq.ErrAlertsFull:     http.StatusServiceUnavailable,
		context.DeadlineExceeded: http.StatusInternalServerError,
	} {
		alerts.err = err
		if code := do(http.MethodPut, priv, pkHex, now); code != status {
			t.Fatalf("%v: status %d, want %d", err, code, status)
		}
	}

	// Without transaction alerts configured the routes do not exist.
	plain := http.NewServeMux()
	payreq.NewHandler(payreq.HandlerConfig{Store: payreq.NewMemoryStore()}).Register(plain)
	rec := httptest.NewRecorder()
	plain.ServeHTTP(rec, httptest.NewRequest(http.MethodPut, "/api/v1/payreq/inbox/"+topicHash+"/addresses/lotus-address", nil))
	if rec.Code != http.StatusNotFound && rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("alerts off: status %d, want 404 or 405", rec.Code)
	}
}
