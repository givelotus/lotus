package server

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/decred/dcrd/dcrec/secp256k1/v4"

	"vase.givelotus.org/server/storage"
)

func fixedClock(t time.Time) func() time.Time {
	return func() time.Time { return t }
}

func mustKey(t *testing.T) *secp256k1.PrivateKey {
	t.Helper()
	key, err := secp256k1.GeneratePrivateKey()
	if err != nil {
		t.Fatalf("generate secp256k1 key: %v", err)
	}
	return key
}

func doPutHandle(router http.Handler, handle string, rec storage.HandleRecord, remoteAddr string) *httptest.ResponseRecorder {
	body, _ := json.Marshal(rec)
	req := httptest.NewRequest(http.MethodPut, "/v1/handles/"+handle, bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if remoteAddr != "" {
		req.RemoteAddr = remoteAddr
	}
	resp := httptest.NewRecorder()
	router.ServeHTTP(resp, req)
	return resp
}

func doGetHandle(router http.Handler, handle string, remoteAddr string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, "/v1/handles/"+handle, nil)
	if remoteAddr != "" {
		req.RemoteAddr = remoteAddr
	}
	resp := httptest.NewRecorder()
	router.ServeHTTP(resp, req)
	return resp
}

func TestHealthzAndLegacyUserInfoPurged(t *testing.T) {
	router := NewRouter(Config{
		Store:     storage.NewMemoryStore(),
		RateLimit: 1,
		RateBurst: 1,
	})

	// /healthz returns 200 OK and is not rate-limited.
	for i := 0; i < 5; i++ {
		resp := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
		req.RemoteAddr = "192.0.2.1:1234"
		router.ServeHTTP(resp, req)
		if resp.Code != http.StatusOK {
			t.Fatalf("healthz call %d: status = %d, body = %s", i, resp.Code, resp.Body.String())
		}
		var out map[string]string
		if err := json.Unmarshal(resp.Body.Bytes(), &out); err != nil || out["status"] != "ok" {
			t.Fatalf("unexpected healthz payload: %s", resp.Body.String())
		}
	}

	// Legacy unauthenticated POST /userinfo must be purged (404).
	for _, path := range []string{"/userinfo", "/userinfo/"} {
		resp := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(`{"PushToken":"t","Address":"a","Longitude":1,"Latitude":2}`))
		router.ServeHTTP(resp, req)
		if resp.Code != http.StatusNotFound {
			t.Fatalf("POST %s: expected 404, got %d", path, resp.Code)
		}
	}
}

func TestValidRegistrationUpdateAndLookup(t *testing.T) {
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	router := NewRouter(Config{
		Store: storage.NewMemoryStore(),
		Now:   fixedClock(now),
	})
	key := mustKey(t)

	// Initial registration with compact 64-byte signature.
	rec1 := SignHandleRecordCompact(key, storage.HandleRecord{
		Handle:      "alice_01",
		PaymentCode: "PM8TJTLGkeys1",
		Seq:         1,
		Timestamp:   now.Unix(),
	})
	resp := doPutHandle(router, "alice_01", rec1, "192.0.2.10:5000")
	if resp.Code != http.StatusOK {
		t.Fatalf("initial PUT status = %d, body = %s", resp.Code, resp.Body.String())
	}

	// Lookup returns exact signed record, verifiable locally by client.
	getResp := doGetHandle(router, "alice_01", "192.0.2.10:5000")
	if getResp.Code != http.StatusOK {
		t.Fatalf("GET status = %d, body = %s", getResp.Code, getResp.Body.String())
	}
	var fetched storage.HandleRecord
	if err := json.Unmarshal(getResp.Body.Bytes(), &fetched); err != nil {
		t.Fatalf("unmarshal GET: %v", err)
	}
	if fetched != rec1 {
		t.Fatalf("fetched = %+v, want %+v", fetched, rec1)
	}
	if err := VerifyHandleSignature(fetched); err != nil {
		t.Fatalf("client verification of fetched record failed: %v", err)
	}

	// Hosted clients can read the public signed record cross-origin without cookies.
	corsReq := httptest.NewRequest(http.MethodGet, "/v1/handles/alice_01", nil)
	corsReq.Header.Set("Origin", "https://wallet.lotus.net")
	corsResp := httptest.NewRecorder()
	router.ServeHTTP(corsResp, corsReq)
	if corsResp.Code != http.StatusOK || corsResp.Header().Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("cross-origin GET status/header = %d/%q, want 200/*", corsResp.Code, corsResp.Header().Get("Access-Control-Allow-Origin"))
	}

	// Version 2 binds both the reusable code and a separate Lotus address.
	v2 := SignHandleRecordCompact(key, storage.HandleRecord{
		Version: 2, Handle: "alice_v2", PaymentCode: "PM8TJTLGkeys1",
		PaymentAddress: "rxpi1ptest-address", Seq: 1, Timestamp: now.Unix(),
	})
	v2Resp := doPutHandle(router, "alice_v2", v2, "192.0.2.10:5000")
	if v2Resp.Code != http.StatusOK {
		t.Fatalf("version 2 PUT status = %d, body = %s", v2Resp.Code, v2Resp.Body.String())
	}
	var fetchedV2 storage.HandleRecord
	if err := json.Unmarshal(doGetHandle(router, "alice_v2", "192.0.2.10:5000").Body.Bytes(), &fetchedV2); err != nil {
		t.Fatal(err)
	}
	if fetchedV2 != v2 {
		t.Fatalf("version 2 fetched = %+v, want %+v", fetchedV2, v2)
	}
	if err := VerifyHandleSignature(fetchedV2); err != nil {
		t.Fatalf("client verification of version 2 record failed: %v", err)
	}

	modifiedAddress := fetchedV2
	modifiedAddress.PaymentAddress = "rxpi1psubstituted-address"
	if err := VerifyHandleSignature(modifiedAddress); !errors.Is(err, ErrInvalidSignature) {
		t.Fatalf("substituted address verification error = %v, want invalid signature", err)
	}

	// Update by same owner with seq=2 and DER-encoded signature.
	rec2 := SignHandleRecordDER(key, storage.HandleRecord{
		Handle:      "alice_01",
		PaymentCode: "PM8TJTLGkeys2",
		Seq:         2,
		Timestamp:   now.Unix() + 10,
	})
	resp2 := doPutHandle(router, "alice_01", rec2, "192.0.2.10:5000")
	if resp2.Code != http.StatusOK {
		t.Fatalf("update PUT status = %d, body = %s", resp2.Code, resp2.Body.String())
	}
	getResp2 := doGetHandle(router, "alice_01", "192.0.2.10:5000")
	if getResp2.Code != http.StatusOK {
		t.Fatalf("GET after update status = %d", getResp2.Code)
	}
	var fetched2 storage.HandleRecord
	if err := json.Unmarshal(getResp2.Body.Bytes(), &fetched2); err != nil {
		t.Fatal(err)
	}
	if fetched2 != rec2 {
		t.Fatalf("fetched2 = %+v, want %+v", fetched2, rec2)
	}
	if err := VerifyHandleSignature(fetched2); err != nil {
		t.Fatalf("client verification of updated record failed: %v", err)
	}

	// Unknown handle returns 404.
	notFound := doGetHandle(router, "nonexistent", "192.0.2.10:5000")
	if notFound.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for unknown handle, got %d", notFound.Code)
	}
}

func TestReservedHandlesRejected(t *testing.T) {
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	router := NewRouter(Config{
		Store:     storage.NewMemoryStore(),
		Now:       fixedClock(now),
		RateLimit: 100,
		RateBurst: 100,
	})
	key := mustKey(t)

	reserved := []string{
		"admin", "support", "security", "vase", "lotus", "givelotus",
		"official", "system", "root", "help", "citizens", "explorer",
		"rapture", "frank", "wallet",
	}
	for _, h := range reserved {
		t.Run(h, func(t *testing.T) {
			rec := SignHandleRecordCompact(key, storage.HandleRecord{
				Handle:      h,
				PaymentCode: "PM8TJTLGkeys",
				Seq:         1,
				Timestamp:   now.Unix(),
			})
			resp := doPutHandle(router, h, rec, "192.0.2.20:5000")
			if resp.Code != http.StatusForbidden {
				t.Fatalf("reserved handle %q: status = %d, want 403, body = %s", h, resp.Code, resp.Body.String())
			}
		})
	}
}

func TestInvalidHandleFormatRejected(t *testing.T) {
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	router := NewRouter(Config{
		Store:     storage.NewMemoryStore(),
		Now:       fixedClock(now),
		RateLimit: 100,
		RateBurst: 100,
	})
	key := mustKey(t)

	invalid := []string{
		"ab",                        // too short (2 chars)
		"a",                         // too short (1 char)
		"abcdefghijklmnopqrstuvwxy", // too long (25 chars)
		"Alice",                     // uppercase
		"-alice",                    // leading hyphen
		"alice-",                    // trailing hyphen
		"_alice",                    // leading underscore
		"alice_",                    // trailing underscore
		"ali.ce",                    // dot not allowed
		"ali@ce",                    // @ not allowed
	}
	for _, h := range invalid {
		t.Run("PUT_"+h, func(t *testing.T) {
			rec := SignHandleRecordCompact(key, storage.HandleRecord{
				Handle:      h,
				PaymentCode: "PM8TJTLGkeys",
				Seq:         1,
				Timestamp:   now.Unix(),
			})
			resp := doPutHandle(router, h, rec, "192.0.2.21:5000")
			if resp.Code != http.StatusBadRequest {
				t.Fatalf("invalid handle %q PUT: status = %d, want 400, body = %s", h, resp.Code, resp.Body.String())
			}
		})
		t.Run("GET_"+h, func(t *testing.T) {
			resp := doGetHandle(router, h, "192.0.2.21:5000")
			if resp.Code != http.StatusBadRequest {
				t.Fatalf("invalid handle %q GET: status = %d, want 400, body = %s", h, resp.Code, resp.Body.String())
			}
		})
	}

	// Path handle vs body handle mismatch.
	rec := SignHandleRecordCompact(key, storage.HandleRecord{
		Handle:      "bob1",
		PaymentCode: "PM8TJTLGkeys",
		Seq:         1,
		Timestamp:   now.Unix(),
	})
	resp := doPutHandle(router, "alice1", rec, "192.0.2.21:5000")
	if resp.Code != http.StatusBadRequest {
		t.Fatalf("path/body mismatch: status = %d, want 400", resp.Code)
	}

	// Invalid payment_code (empty or newline injection).
	for _, badCode := range []string{"", "PM8T\ninjected", "PM8T with space", strings.Repeat("a", MaxPaymentCodeLength+1)} {
		rec := SignHandleRecordCompact(key, storage.HandleRecord{
			Handle:      "alice2",
			PaymentCode: badCode,
			Seq:         1,
			Timestamp:   now.Unix(),
		})
		resp := doPutHandle(router, "alice2", rec, "192.0.2.21:5000")
		if resp.Code != http.StatusBadRequest {
			t.Fatalf("bad payment_code %q: status = %d, want 400", badCode, resp.Code)
		}
	}
}

func TestBadSignatureRejected(t *testing.T) {
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	router := NewRouter(Config{
		Store: storage.NewMemoryStore(),
		Now:   fixedClock(now),
	})
	key1 := mustKey(t)
	key2 := mustKey(t)

	valid := SignHandleRecordCompact(key1, storage.HandleRecord{
		Handle:      "carol",
		PaymentCode: "PM8TJTLGkeys",
		Seq:         1,
		Timestamp:   now.Unix(),
	})

	// 1. Tampered payment_code after signing.
	tampered := valid
	tampered.PaymentCode = "PM8T_TAMPERED"
	if resp := doPutHandle(router, "carol", tampered, "192.0.2.30:5000"); resp.Code != http.StatusUnauthorized {
		t.Fatalf("tampered payload: status = %d, want 401", resp.Code)
	}

	// 2. Signature from key2 paired with key1's pubkey.
	wrongKey := valid
	wrongKey.PubkeyHex = hex.EncodeToString(key2.PubKey().SerializeCompressed())
	if resp := doPutHandle(router, "carol", wrongKey, "192.0.2.30:5000"); resp.Code != http.StatusUnauthorized {
		t.Fatalf("wrong pubkey: status = %d, want 401", resp.Code)
	}

	// 3. Corrupted signature bytes.
	badSig := valid
	badSig.SignatureHex = strings.Repeat("00", 64)
	if resp := doPutHandle(router, "carol", badSig, "192.0.2.30:5000"); resp.Code != http.StatusUnauthorized {
		t.Fatalf("zero signature: status = %d, want 401", resp.Code)
	}

	// 4. Uncompressed 65-byte pubkey rejected as bad request.
	uncompressed := valid
	uncompressed.PubkeyHex = hex.EncodeToString(key1.PubKey().SerializeUncompressed())
	if resp := doPutHandle(router, "carol", uncompressed, "192.0.2.30:5000"); resp.Code != http.StatusBadRequest {
		t.Fatalf("uncompressed pubkey: status = %d, want 400", resp.Code)
	}
}

func TestHijackAndReplayRejected(t *testing.T) {
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	router := NewRouter(Config{
		Store: storage.NewMemoryStore(),
		Now:   fixedClock(now),
	})
	ownerKey := mustKey(t)
	attackerKey := mustKey(t)

	// Owner registers at seq=5.
	rec := SignHandleRecordCompact(ownerKey, storage.HandleRecord{
		Handle:      "dave",
		PaymentCode: "PM8T_OWNER",
		Seq:         5,
		Timestamp:   now.Unix(),
	})
	if resp := doPutHandle(router, "dave", rec, "192.0.2.40:5000"); resp.Code != http.StatusOK {
		t.Fatalf("owner register: status = %d, body = %s", resp.Code, resp.Body.String())
	}

	// Attacker tries to hijack with higher seq=6 and valid signature under attackerKey.
	hijack := SignHandleRecordCompact(attackerKey, storage.HandleRecord{
		Handle:      "dave",
		PaymentCode: "PM8T_ATTACKER",
		Seq:         6,
		Timestamp:   now.Unix(),
	})
	if resp := doPutHandle(router, "dave", hijack, "192.0.2.41:5000"); resp.Code != http.StatusForbidden {
		t.Fatalf("hijack attempt: status = %d, want 403, body = %s", resp.Code, resp.Body.String())
	}

	// Replay with equal seq=5 rejected with 409 Conflict.
	replayEq := SignHandleRecordCompact(ownerKey, storage.HandleRecord{
		Handle:      "dave",
		PaymentCode: "PM8T_OWNER_REPLAY",
		Seq:         5,
		Timestamp:   now.Unix(),
	})
	if resp := doPutHandle(router, "dave", replayEq, "192.0.2.40:5000"); resp.Code != http.StatusConflict {
		t.Fatalf("equal seq replay: status = %d, want 409, body = %s", resp.Code, resp.Body.String())
	}

	// Replay with lower seq=4 rejected with 409 Conflict.
	replayLow := SignHandleRecordCompact(ownerKey, storage.HandleRecord{
		Handle:      "dave",
		PaymentCode: "PM8T_OWNER_OLD",
		Seq:         4,
		Timestamp:   now.Unix(),
	})
	if resp := doPutHandle(router, "dave", replayLow, "192.0.2.40:5000"); resp.Code != http.StatusConflict {
		t.Fatalf("lower seq replay: status = %d, want 409, body = %s", resp.Code, resp.Body.String())
	}

	// Seq=0 rejected with 400 Bad Request.
	seqZero := SignHandleRecordCompact(ownerKey, storage.HandleRecord{
		Handle:      "dave2",
		PaymentCode: "PM8T_OWNER",
		Seq:         0,
		Timestamp:   now.Unix(),
	})
	if resp := doPutHandle(router, "dave2", seqZero, "192.0.2.40:5000"); resp.Code != http.StatusBadRequest {
		t.Fatalf("seq=0: status = %d, want 400", resp.Code)
	}

	// Original record must remain untouched.
	got := doGetHandle(router, "dave", "192.0.2.40:5000")
	var stored storage.HandleRecord
	if err := json.Unmarshal(got.Body.Bytes(), &stored); err != nil {
		t.Fatal(err)
	}
	if stored != rec {
		t.Fatalf("stored record mutated after hijack/replay: got %+v, want %+v", stored, rec)
	}
}

func TestStaleAndFutureTimestampRejected(t *testing.T) {
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	router := NewRouter(Config{
		Store:        storage.NewMemoryStore(),
		Now:          fixedClock(now),
		MaxClockSkew: 5 * time.Minute,
	})
	key := mustKey(t)

	// Stale (5m01s in the past) rejected.
	stale := SignHandleRecordCompact(key, storage.HandleRecord{
		Handle:      "erin",
		PaymentCode: "PM8T_ERIN",
		Seq:         1,
		Timestamp:   now.Add(-5*time.Minute - time.Second).Unix(),
	})
	if resp := doPutHandle(router, "erin", stale, "192.0.2.50:5000"); resp.Code != http.StatusBadRequest {
		t.Fatalf("stale timestamp: status = %d, want 400", resp.Code)
	}

	// Too far in future (5m01s ahead) rejected.
	future := SignHandleRecordCompact(key, storage.HandleRecord{
		Handle:      "erin",
		PaymentCode: "PM8T_ERIN",
		Seq:         1,
		Timestamp:   now.Add(5*time.Minute + time.Second).Unix(),
	})
	if resp := doPutHandle(router, "erin", future, "192.0.2.50:5000"); resp.Code != http.StatusBadRequest {
		t.Fatalf("future timestamp: status = %d, want 400", resp.Code)
	}

	// Boundary (-5m00s) accepted.
	boundary := SignHandleRecordCompact(key, storage.HandleRecord{
		Handle:      "erin",
		PaymentCode: "PM8T_ERIN",
		Seq:         1,
		Timestamp:   now.Add(-5 * time.Minute).Unix(),
	})
	if resp := doPutHandle(router, "erin", boundary, "192.0.2.50:5000"); resp.Code != http.StatusOK {
		t.Fatalf("boundary timestamp: status = %d, want 200, body = %s", resp.Code, resp.Body.String())
	}
}

func TestBodySizeLimitAndStrictJSON(t *testing.T) {
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	router := NewRouter(Config{
		Store:        storage.NewMemoryStore(),
		Now:          fixedClock(now),
		MaxBodyBytes: DefaultMaxBodyBytes,
	})

	// > 4096 bytes must return 413 Request Entity Too Large.
	oversized := `{"handle":"franklin","payment_code":"` + strings.Repeat("A", 4200) + `"}`
	req := httptest.NewRequest(http.MethodPut, "/v1/handles/franklin", strings.NewReader(oversized))
	req.RemoteAddr = "192.0.2.60:5000"
	resp := httptest.NewRecorder()
	router.ServeHTTP(resp, req)
	if resp.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized body: status = %d, want 413, body = %s", resp.Code, resp.Body.String())
	}

	// Unknown field rejected.
	unknownField := `{"handle":"franklin","payment_code":"PM8T","pubkey_hex":"02","seq":1,"timestamp":1,"signature_hex":"aa","extra":"nope"}`
	req2 := httptest.NewRequest(http.MethodPut, "/v1/handles/franklin", strings.NewReader(unknownField))
	req2.RemoteAddr = "192.0.2.60:5000"
	resp2 := httptest.NewRecorder()
	router.ServeHTTP(resp2, req2)
	if resp2.Code != http.StatusBadRequest {
		t.Fatalf("unknown field: status = %d, want 400", resp2.Code)
	}

	// Trailing JSON object rejected.
	trailing := `{"handle":"franklin","payment_code":"PM8T","pubkey_hex":"02","seq":1,"timestamp":1,"signature_hex":"aa"}{"trailing":true}`
	req3 := httptest.NewRequest(http.MethodPut, "/v1/handles/franklin", strings.NewReader(trailing))
	req3.RemoteAddr = "192.0.2.60:5000"
	resp3 := httptest.NewRecorder()
	router.ServeHTTP(resp3, req3)
	if resp3.Code != http.StatusBadRequest {
		t.Fatalf("trailing JSON: status = %d, want 400", resp3.Code)
	}
}

func TestRateLimitEnforcement(t *testing.T) {
	current := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	router := NewRouter(Config{
		Store:     storage.NewMemoryStore(),
		Now:       func() time.Time { return current },
		RateLimit: 1, // 1 token per second
		RateBurst: 2, // burst of 2
	})

	// First 2 requests from IP1 succeed (404 not found, not 429).
	for i := 0; i < 2; i++ {
		resp := doGetHandle(router, "alice", "192.0.2.70:1000")
		if resp.Code != http.StatusNotFound {
			t.Fatalf("req %d: status = %d, want 404", i, resp.Code)
		}
	}

	// 3rd request from IP1 is rate-limited (429 with Retry-After).
	limited := doGetHandle(router, "alice", "192.0.2.70:2000")
	if limited.Code != http.StatusTooManyRequests {
		t.Fatalf("3rd req from same IP: status = %d, want 429", limited.Code)
	}
	if limited.Header().Get("Retry-After") == "" {
		t.Fatal("expected Retry-After header on 429 response")
	}

	// Different IP is unaffected.
	otherIP := doGetHandle(router, "alice", "192.0.2.71:1000")
	if otherIP.Code != http.StatusNotFound {
		t.Fatalf("different IP: status = %d, want 404", otherIP.Code)
	}

	// Advancing clock by 1s refills 1 token for IP1.
	current = current.Add(time.Second)
	refilled := doGetHandle(router, "alice", "192.0.2.70:3000")
	if refilled.Code != http.StatusNotFound {
		t.Fatalf("after token refill: status = %d, want 404", refilled.Code)
	}
}

type failingStore struct {
	err   error
	panic bool
}

func (f failingStore) GetHandle(context.Context, string) (storage.HandleRecord, error) {
	if f.panic {
		panic("secret panic details")
	}
	return storage.HandleRecord{}, f.err
}

func (f failingStore) UpsertHandle(context.Context, storage.HandleRecord) error {
	if f.panic {
		panic("secret panic details")
	}
	return f.err
}

func TestPersistenceFailureAndPanicDoNotLeakSecrets(t *testing.T) {
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	key := mustKey(t)
	rec := SignHandleRecordCompact(key, storage.HandleRecord{
		Handle:      "grace",
		PaymentCode: "PM8T_GRACE",
		Seq:         1,
		Timestamp:   now.Unix(),
	})

	errRouter := NewRouter(Config{
		Store: failingStore{err: errors.New("postgres password=supersecret")},
		Now:   fixedClock(now),
	})
	resp := doPutHandle(errRouter, "grace", rec, "192.0.2.80:5000")
	if resp.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", resp.Code)
	}
	if strings.Contains(resp.Body.String(), "supersecret") {
		t.Fatal("response leaked internal persistence error")
	}

	panicRouter := NewRouter(Config{
		Store: failingStore{panic: true},
		Now:   fixedClock(now),
	})
	resp2 := doGetHandle(panicRouter, "grace", "192.0.2.80:5000")
	if resp2.Code != http.StatusInternalServerError {
		t.Fatalf("panic status = %d, want 500", resp2.Code)
	}
	if strings.Contains(resp2.Body.String(), "secret") {
		t.Fatal("response leaked panic details")
	}
}
