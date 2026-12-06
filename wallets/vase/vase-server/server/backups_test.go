package server

import (
	"bytes"
	"context"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"vase.givelotus.org/server/storage"
)

const backupWallet = "12345678-1234-4123-8123-123456789abd"
const backupOtherAccount = "12345678-1234-4123-8123-123456789aba"

var fixedBackupNow = time.Date(2026, 12, 5, 19, 0, 0, 0, time.UTC)

func testBackupProfile() BackupProfile {
	return BackupProfile{"lotus-testnet-v1", strings.Repeat("aa", 32), strings.Repeat("bb", 32), strings.Repeat("cc", 32)}
}
func testBackupEnvelope() storage.BackupEnvelope {
	return storage.BackupEnvelope{Version: 1, SeedNonce: bytes.Repeat([]byte{1}, 12), SeedCiphertext: bytes.Repeat([]byte{2}, 48), Wraps: []storage.BackupWrap{
		{Kind: storage.BackupWrapOpaque, CredentialID: "12345678-1234-4123-8123-123456789abe", KeyEpoch: 1, Salt: bytes.Repeat([]byte{3}, 32), Nonce: bytes.Repeat([]byte{4}, 12), Ciphertext: bytes.Repeat([]byte{5}, 48)},
	}}
}

type fakeBackupAuth struct {
	claims map[string]BackupClaims
	err    error
	calls  int
}

func (a *fakeBackupAuth) Introspect(_ context.Context, token string) (BackupClaims, error) {
	a.calls++
	if a.err != nil {
		return BackupClaims{}, a.err
	}
	c, ok := a.claims[token]
	if !ok {
		return BackupClaims{}, ErrBackupUnauthorized
	}
	return c, nil
}
func boolPtr(b bool) *bool { return &b }
func testClaims(subject string, scopes ...string) BackupClaims {
	return BackupClaims{Issuer: backupIssuer, Subject: subject, Audience: backupAudience, ExpiresAt: fixedBackupNow.Add(4 * time.Minute), AuthenticatedAt: fixedBackupNow.Add(-time.Minute), CredentialEpoch: 1, Scopes: scopes, Credentials: []BackupCredentialClaim{{Kind: "opaque-export", CredentialID: "12345678-1234-4123-8123-123456789abe", KeyEpoch: 1, Pending: boolPtr(false)}}}
}
func testBackupHandler(t *testing.T, auth BackupAuthorizer, store storage.BackupStore) http.Handler {
	t.Helper()
	backup, err := NewBackupService(BackupConfig{AccountBurst: 1000, GlobalBurst: 1000, Auth: auth, Store: store, Profiles: []BackupProfile{testBackupProfile()}, Now: func() time.Time { return fixedBackupNow }})
	if err != nil {
		t.Fatal(err)
	}
	return NewRouter(Config{Backup: backup, BackupOnly: true, RateBurst: 1000})
}
func backupRequest(t *testing.T, h http.Handler, method, path, token string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var data []byte
	if body != nil {
		var err error
		data, err = json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
	}
	return backupRawRequest(h, method, path, token, data)
}
func backupRawRequest(h http.Handler, method, path, token string, body []byte) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, bytes.NewReader(body))
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}
func wantStatus(t *testing.T, w *httptest.ResponseRecorder, status int) {
	t.Helper()
	if w.Code != status {
		t.Fatalf("got status %d body %s want %d", w.Code, w.Body.String(), status)
	}
	if w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("missing no-store")
	}
}

func TestBackupAPI(t *testing.T) {
	auth := &fakeBackupAuth{claims: map[string]BackupClaims{
		"owner": testClaims(fixtureUUID, BackupReadScope, BackupWriteScope, BackupDeleteScope),
		"other": testClaims(backupOtherAccount, BackupReadScope, BackupWriteScope, BackupDeleteScope),
		"read":  testClaims(fixtureUUID, BackupReadScope),
		"write": testClaims(fixtureUUID, BackupWriteScope),
	}}
	store := storage.NewMemoryBackupStore()
	h := testBackupHandler(t, auth, store)
	path := "/api/v1/backups/" + testBackupProfile().ProfileID + "/" + backupWallet
	put := map[string]any{"expectedRevision": 0, "consent": true, "envelope": testBackupEnvelope()}
	wantStatus(t, backupRequest(t, h, "GET", path, "", nil), 401)
	wantStatus(t, backupRequest(t, h, "GET", path, "owner", nil), 404)
	wantStatus(t, backupRequest(t, h, "PUT", path, "read", put), 403)
	wantStatus(t, backupRequest(t, h, "PUT", path, "owner", map[string]any{"expectedRevision": 0, "envelope": testBackupEnvelope()}), 400)
	wantStatus(t, backupRequest(t, h, "PUT", path, "owner", map[string]any{"expectedRevision": 0, "consent": true, "scope": scopeFor(testBackupProfile(), backupOtherAccount, backupWallet), "envelope": testBackupEnvelope()}), 400)
	w := backupRequest(t, h, "PUT", path, "owner", put)
	wantStatus(t, w, 200)
	var result backupResponse
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil || result.Scope.AccountID != fixtureUUID || result.Scope.ChainID != testBackupProfile().ChainID || result.Revision != 1 {
		t.Fatalf("response scope/rev: %+v %v", result, err)
	}
	wantStatus(t, backupRequest(t, h, "PUT", path, "owner", put), 200) // same CAS retried
	wantStatus(t, backupRequest(t, h, "GET", path, "other", nil), 404)
	wantStatus(t, backupRequest(t, h, "GET", path, "write", nil), 403)
	wantStatus(t, backupRequest(t, h, "GET", "/api/v1/backups/unconfigured/"+backupWallet, "owner", nil), 400)
	wantStatus(t, backupRequest(t, h, "GET", "/api/v1/backups", "owner", nil), 200)
	w = backupRequest(t, h, "GET", "/api/v1/backups", "other", nil)
	wantStatus(t, w, 200)
	if w.Body.String() != "{\"backups\":[]}" {
		t.Fatalf("cross-account backup list: %s", w.Body.String())
	}
	wantStatus(t, backupRequest(t, h, "GET", "/api/v1/backup-profiles", "owner", nil), 200)
	wantStatus(t, backupRequest(t, h, "DELETE", path, "write", map[string]any{"expectedRevision": 1, "confirm": true}), 403)
	wantStatus(t, backupRequest(t, h, "DELETE", path, "owner", map[string]any{"expectedRevision": 1, "confirm": false}), 400)
	wantStatus(t, backupRequest(t, h, "DELETE", path, "other", map[string]any{"expectedRevision": 1, "confirm": true}), 409)
	w = backupRequest(t, h, "DELETE", path, "owner", map[string]any{"expectedRevision": 1, "confirm": true})
	wantStatus(t, w, 200)
	if strings.Contains(w.Body.String(), "envelope") {
		t.Fatal("deleted response contains ciphertext")
	}
	w = backupRequest(t, h, "GET", path, "owner", nil)
	wantStatus(t, w, 410)
	if strings.Contains(w.Body.String(), "envelope") {
		t.Fatal("tombstone returned ciphertext")
	}
	wantStatus(t, backupRequest(t, h, "PUT", path, "owner", put), 409)
	put["expectedRevision"] = 2
	wantStatus(t, backupRequest(t, h, "PUT", path, "owner", put), 200)
	delete(auth.claims, "owner")
	wantStatus(t, backupRequest(t, h, "GET", path, "owner", nil), 401)
	auth.err = ErrBackupAuthorityUnavailable
	wantStatus(t, backupRequest(t, h, "GET", path, "read", nil), 503)
}

func TestBackupAPIRejectsBadClaimsAndMalformedBody(t *testing.T) {
	c := testClaims(fixtureUUID, BackupReadScope, BackupWriteScope)
	auth := &fakeBackupAuth{claims: map[string]BackupClaims{"token": c}}
	h := testBackupHandler(t, auth, storage.NewMemoryBackupStore())
	path := "/api/v1/backups/" + testBackupProfile().ProfileID + "/" + backupWallet
	put := map[string]any{"expectedRevision": 0, "consent": true, "envelope": testBackupEnvelope()}
	for _, mutate := range []func(*BackupClaims){
		func(v *BackupClaims) { v.Issuer = "other" },
		func(v *BackupClaims) { v.Audience = "other" },
		func(v *BackupClaims) { v.Subject = "alice@example.test" },
		func(v *BackupClaims) { v.CredentialEpoch = 0 },
		func(v *BackupClaims) { v.CredentialEpoch = storage.MaxBackupInteger + 1 },
		func(v *BackupClaims) { v.ExpiresAt = fixedBackupNow },
		func(v *BackupClaims) { v.ExpiresAt = fixedBackupNow.Add(6 * time.Minute) },
		func(v *BackupClaims) { v.AuthenticatedAt = fixedBackupNow.Add(time.Second) },
	} {
		bad := c
		mutate(&bad)
		auth.claims["token"] = bad
		wantStatus(t, backupRequest(t, h, "GET", path, "token", nil), 401)
	}
	old := c
	old.AuthenticatedAt = fixedBackupNow.Add(-6 * time.Minute)
	auth.claims["token"] = old
	wantStatus(t, backupRequest(t, h, "PUT", path, "token", put), 403)
	auth.claims["token"] = c
	for _, body := range []string{`{"expectedRevision":0,"ExpectedRevision":1,"consent":true}`, `{"expectedRevision":0,"consent":true}{}`, `{"expectedRevision":null,"consent":true}`, `{"expectedRevision":9007199254740992,"consent":true}`, `{"expectedRevision":0,"consent":true,"accountId":"arbitrary"}`} {
		wantStatus(t, backupRawRequest(h, "PUT", path, "token", []byte(body)), 400)
	}
	wantStatus(t, backupRawRequest(h, "PUT", path, "token", bytes.Repeat([]byte(" "), int(maxBackupRequestSize)+1)), 413)
	envelope := testBackupEnvelope()
	envelope.Wraps[0].KeyEpoch = 2
	put["envelope"] = envelope
	wantStatus(t, backupRequest(t, h, "PUT", path, "token", put), 400)
	envelope = testBackupEnvelope()
	pending := envelope.Wraps[0]
	pending.CredentialID = "12345678-1234-4123-8123-123456789abb"
	pending.KeyEpoch = 2
	envelope.Wraps = append(envelope.Wraps, pending)
	put["envelope"] = envelope
	wantStatus(t, backupRequest(t, h, "PUT", path, "token", put), 400)
	c.Credentials = append(c.Credentials, BackupCredentialClaim{Kind: "opaque-export", CredentialID: pending.CredentialID, KeyEpoch: pending.KeyEpoch, Pending: boolPtr(true)})
	auth.claims["token"] = c
	// Pending-only envelope cannot discard old active recovery route.
	onlyPending := envelope
	onlyPending.Wraps = onlyPending.Wraps[1:]
	put["envelope"] = onlyPending
	wantStatus(t, backupRequest(t, h, "PUT", path, "token", put), 400)
	put["envelope"] = envelope
	wantStatus(t, backupRequest(t, h, "PUT", path, "token", put), 200)
}

func TestBackupAuthorityTLSAndRedirect(t *testing.T) {
	serviceToken := strings.Repeat("a", 40)
	calls := 0
	authority := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.Header.Get("Authorization") != "Bearer "+serviceToken {
			t.Error("wrong internal service credential")
		}
		var data struct {
			Token string `json:"token"`
		}
		if err := json.NewDecoder(r.Body).Decode(&data); err != nil || data.Token != "user-token" {
			t.Error("wrong introspection body")
		}
		writeJSON(w, 200, testClaims(fixtureUUID, BackupReadScope))
	}))
	defer authority.Close()
	pemFile := t.TempDir() + "/ca.pem"
	if err := os.WriteFile(pemFile, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: authority.Certificate().Raw}), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := x509.ParseCertificate(authority.Certificate().Raw); err != nil {
		t.Fatal(err)
	}
	a, err := NewHTTPBackupAuthorizer(authority.URL+"/api/internal/vase-assertion/introspect", serviceToken, pemFile)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = a.Introspect(context.Background(), "user-token"); err != nil || calls != 1 {
		t.Fatalf("introspection: %v calls %d", err, calls)
	}
	if _, err = NewHTTPBackupAuthorizer("http://example.invalid/api/internal/vase-assertion/introspect", serviceToken, pemFile); err == nil {
		t.Fatal("HTTP authority accepted")
	}
	if _, err = NewHTTPBackupAuthorizer(authority.URL+"/other", serviceToken, pemFile); err == nil {
		t.Fatal("wrong authority path accepted")
	}
	redirected := false
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { redirected = true }))
	defer target.Close()
	redirect := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusTemporaryRedirect)
	}))
	defer redirect.Close()
	// httptest typically reuses a cert; configure both explicitly.
	if err = os.WriteFile(pemFile, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: redirect.Certificate().Raw}), 0600); err != nil {
		t.Fatal(err)
	}
	a, err = NewHTTPBackupAuthorizer(redirect.URL+"/api/internal/vase-assertion/introspect", serviceToken, pemFile)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = a.Introspect(context.Background(), "user-token"); !errors.Is(err, ErrBackupAuthorityUnavailable) || redirected {
		t.Fatal("redirect was followed or not failed closed")
	}
}

func TestBackupRoutesDisabledByDefault(t *testing.T) {
	h := NewRouter(Config{})
	w := backupRequest(t, h, "GET", "/api/v1/backups", "token", nil)
	if w.Code != 404 {
		t.Fatal("backup routes enabled implicitly")
	}
}

func TestPrivateRotationEndpoints(t *testing.T) {
	auth := &fakeBackupAuth{claims: map[string]BackupClaims{"owner": testClaims(fixtureUUID, BackupReadScope, BackupWriteScope)}}
	store := storage.NewMemoryBackupStore()
	token := strings.Repeat("x", 40)
	backup, err := NewBackupService(BackupConfig{AccountBurst: 1000, GlobalBurst: 1000, Auth: auth, Store: store, Profiles: []BackupProfile{testBackupProfile()}, RotationServiceToken: token, Now: func() time.Time { return fixedBackupNow }})
	if err != nil {
		t.Fatal(err)
	}
	h := NewRouter(Config{Backup: backup, BackupOnly: true, RateBurst: 1000})
	check := "/api/internal/credential-rotation/check"
	cancel := "/api/internal/credential-rotation/cancel"
	rotation := storage.BackupRotation{AccountID: fixtureUUID, CredentialID: "12345678-1234-4123-8123-123456789abe", KeyEpoch: 1, CurrentCredentialEpoch: 1}
	wantStatus(t, backupRequest(t, h, "POST", check, "owner", rotation), 401)
	wantStatus(t, backupRequest(t, h, "POST", cancel, "owner", rotation), 401)
	w := backupRequest(t, h, "POST", check, token, rotation)
	wantStatus(t, w, 200)
	if w.Body.String() != "{\"ready\":true}" {
		t.Fatalf("check response: %s", w.Body.String())
	}
	path := "/api/v1/backups/" + testBackupProfile().ProfileID + "/" + backupWallet
	put := map[string]any{"expectedRevision": 0, "consent": true, "envelope": testBackupEnvelope()}
	wantStatus(t, backupRequest(t, h, "PUT", path, "owner", put), 409)
	w = backupRequest(t, h, "POST", cancel, token, rotation)
	wantStatus(t, w, 200)
	if w.Body.String() != "{\"cancelled\":true}" {
		t.Fatalf("cancel response: %s", w.Body.String())
	}
	w = backupRequest(t, h, "POST", check, token, rotation)
	wantStatus(t, w, 200)
	if w.Body.String() != "{\"ready\":false}" {
		t.Fatalf("late duplicate readiness check: %s", w.Body.String())
	}
	wantStatus(t, backupRequest(t, h, "PUT", path, "owner", put), 200)
}

func TestBackupBudgetSeparatesVerifiedAccountsBehindProxy(t *testing.T) {
	auth := &fakeBackupAuth{claims: map[string]BackupClaims{
		"alice": testClaims(fixtureUUID, BackupReadScope),
		"bob":   testClaims(backupOtherAccount, BackupReadScope),
	}}
	backup, err := NewBackupService(BackupConfig{Auth: auth, Store: storage.NewMemoryBackupStore(), Profiles: []BackupProfile{testBackupProfile()}, AccountRate: 1, AccountBurst: 2, GlobalRate: 1, GlobalBurst: 6, Now: func() time.Time { return fixedBackupNow }})
	if err != nil {
		t.Fatal(err)
	}
	router := NewRouter(Config{Backup: backup, BackupOnly: true, RateBurst: 1})
	request := func(token, spoof string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", "/api/v1/backups", nil)
		req.RemoteAddr = "10.2.3.4:4000" // all requests share BFF peer
		req.Header.Set("X-Forwarded-For", spoof)
		req.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w
	}
	wantStatus(t, request("alice", "203.0.113.1"), 200)
	wantStatus(t, request("alice", "203.0.113.2"), 200)
	limited := request("alice", "203.0.113.3")
	wantStatus(t, limited, 429)
	if limited.Header().Get("Retry-After") == "" {
		t.Fatal("missing retry guidance")
	}
	wantStatus(t, request("bob", "203.0.113.1"), 200)
	wantStatus(t, request("unknown", "203.0.113.150"), 401)
	wantStatus(t, request("unknown", "203.0.113.151"), 401)
	if auth.calls != 6 {
		t.Fatalf("unexpected auth count %d", auth.calls)
	}
	wantStatus(t, request("bob", "203.0.113.152"), 429) // process-wide budget drains even with spoofed IP
	if auth.calls != 6 {
		t.Fatalf("global gate failed to bound introspection calls: %d", auth.calls)
	}
}
