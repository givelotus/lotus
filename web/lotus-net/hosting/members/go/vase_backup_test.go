package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
)

const (
	testBackupAccountID       = "11111111-1111-4111-8111-111111111111"
	testBackupWalletID        = "22222222-2222-4222-8222-222222222222"
	testBackupOpaqueCredID    = "33333333-3333-4333-8333-333333333333"
	testBackupPendingCredID   = "44444444-4444-4444-8444-444444444444"
	testBackupPRFCredID       = "55555555-5555-4555-8555-555555555555"
	testBackupRotationToken   = "rotation-service-token-0123456789abcdef"
	testBackupProfileID       = "lotus-public-testnet-2"
)

func testBackupProfileFixture() backupProfile {
	return backupProfile{
		ProfileID:  testBackupProfileID,
		ChainID:    strings.Repeat("a", 64),
		Genesis:    strings.Repeat("b", 64),
		Checkpoint: strings.Repeat("c", 64),
	}
}

func testBackupEnvelopeFixture(credID string, keyEpoch int64, extraWraps ...backupWrap) backupEnvelope {
	wraps := []backupWrap{
		{
			Kind:         backupWrapOpaque,
			CredentialID: credID,
			KeyEpoch:     keyEpoch,
			Salt:         bytes.Repeat([]byte{0x11}, 32),
			Nonce:        bytes.Repeat([]byte{0x22}, 12),
			Ciphertext:   bytes.Repeat([]byte{0x33}, 48),
		},
	}
	wraps = append(wraps, extraWraps...)
	return backupEnvelope{
		Version:        backupFormatVersion,
		SeedNonce:      bytes.Repeat([]byte{0x44}, 12),
		SeedCiphertext: bytes.Repeat([]byte{0x55}, 48),
		Wraps:          wraps,
	}
}

type fakeBackupAuthorizer struct {
	claims backupClaims
	err    error
}

func (f *fakeBackupAuthorizer) Introspect(_ context.Context, _ string) (backupClaims, error) {
	if f.err != nil {
		return backupClaims{}, f.err
	}
	return f.claims, nil
}

func testBoolPtr(v bool) *bool { return &v }

func testBackupClaimsFixture(now time.Time, epoch int64, scopes ...string) backupClaims {
	if len(scopes) == 0 {
		scopes = []string{backupReadScope, backupWriteScope, backupDeleteScope}
	}
	return backupClaims{
		Issuer:          backupIssuer,
		Subject:         testBackupAccountID,
		Audience:        backupAudience,
		Scopes:          scopes,
		ExpiresAt:       now.Add(2 * time.Minute),
		CredentialEpoch: epoch,
		AuthenticatedAt: now.Add(-30 * time.Second),
		Credentials: []backupCredentialClaim{
			{
				Kind:         string(backupWrapOpaque),
				CredentialID: testBackupOpaqueCredID,
				KeyEpoch:     1,
				Pending:      testBoolPtr(false),
			},
			{
				Kind:         string(backupWrapOpaque),
				CredentialID: testBackupPendingCredID,
				KeyEpoch:     2,
				Pending:      testBoolPtr(true),
			},
			{
				Kind:         string(backupWrapPRF),
				CredentialID: testBackupPRFCredID,
				KeyEpoch:     1,
				Pending:      testBoolPtr(false),
			},
		},
	}
}

func TestBackupStoreCASRetryEpochDeleteAndRotation(t *testing.T) {
	ctx := context.Background()
	store := newMemoryBackupStore()
	scope := backupScopeFor(testBackupProfileFixture(), testBackupAccountID, testBackupWalletID)
	env1 := testBackupEnvelopeFixture(testBackupOpaqueCredID, 1)

	// Missing backup returns errBackupNotFound
	if _, err := store.GetBackup(ctx, scope); err != errBackupNotFound {
		t.Fatalf("expected errBackupNotFound, got %v", err)
	}

	// Create revision 1
	rec1, err := store.CompareAndSwapBackup(ctx, scope, 0, 1, env1)
	if err != nil || rec1.Revision != 1 || rec1.AuthEpoch != 1 {
		t.Fatalf("create rev 1 failed: rec=%+v err=%v", rec1, err)
	}

	// Exact retry returns committed rev 1 without advancing
	retry1, err := store.CompareAndSwapBackup(ctx, scope, 0, 1, env1)
	if err != nil || retry1.Revision != 1 {
		t.Fatalf("idempotent retry failed: rec=%+v err=%v", retry1, err)
	}

	// Revision conflict
	if _, err := store.CompareAndSwapBackup(ctx, scope, 0, 2, env1); err != errBackupConflict {
		t.Fatalf("expected errBackupConflict, got %v", err)
	}

	// Rotation check fails before pending wrap is present
	rot := backupRotation{
		AccountID:              testBackupAccountID,
		CredentialID:           testBackupPendingCredID,
		KeyEpoch:               2,
		CurrentCredentialEpoch: 1,
	}
	ready, err := store.CheckRotation(ctx, rot)
	if err != nil || ready {
		t.Fatalf("expected rotation not ready, got ready=%v err=%v", ready, err)
	}

	// Add pending wrap and re-check rotation -> ready & fenced
	env2 := testBackupEnvelopeFixture(testBackupOpaqueCredID, 1, backupWrap{
		Kind:         backupWrapOpaque,
		CredentialID: testBackupPendingCredID,
		KeyEpoch:     2,
		Salt:         bytes.Repeat([]byte{0x61}, 32),
		Nonce:        bytes.Repeat([]byte{0x62}, 12),
		Ciphertext:   bytes.Repeat([]byte{0x63}, 48),
	})
	rec2, err := store.CompareAndSwapBackup(ctx, scope, 1, 1, env2)
	if err != nil || rec2.Revision != 2 {
		t.Fatalf("update rev 2 failed: rec=%+v err=%v", rec2, err)
	}
	ready, err = store.CheckRotation(ctx, rot)
	if err != nil || !ready {
		t.Fatalf("expected rotation ready, got ready=%v err=%v", ready, err)
	}

	// Same-epoch write is fenced by rotation
	if _, err := store.CompareAndSwapBackup(ctx, scope, 2, 1, env1); err != errBackupRotation {
		t.Fatalf("expected errBackupRotation while fenced, got %v", err)
	}

	// Cancel rotation unblocks same-epoch writes and permanently cancels exact rot at epoch 1
	if err := store.CancelRotation(ctx, rot); err != nil {
		t.Fatalf("CancelRotation failed: %v", err)
	}
	ready, err = store.CheckRotation(ctx, rot)
	if err != nil || ready {
		t.Fatalf("expected cancelled rotation to stay not ready, got ready=%v err=%v", ready, err)
	}

	// Delete creates tombstone at rev 3; stale epoch 1 rejected after epoch 2 write
	rec3, err := store.DeleteBackup(ctx, scope, 2, 2)
	if err != nil || rec3.Revision != 3 || !rec3.Deleted {
		t.Fatalf("delete failed: rec=%+v err=%v", rec3, err)
	}
	if _, err := store.CompareAndSwapBackup(ctx, scope, 3, 1, env1); err != errBackupEpoch {
		t.Fatalf("expected errBackupEpoch for stale epoch 1, got %v", err)
	}

	list, err := store.ListBackups(ctx, testBackupAccountID)
	if err != nil || len(list) != 1 || !list[0].Deleted || list[0].Revision != 3 {
		t.Fatalf("unexpected list: %+v err=%v", list, err)
	}
}

func TestBackupServiceHTTPRoutesAuthRateLimitAndRotation(t *testing.T) {
	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	store := newMemoryBackupStore()
	auth := &fakeBackupAuthorizer{claims: testBackupClaimsFixture(now, 1)}
	svc, err := newBackupService(backupServiceConfig{
		Store:                store,
		Auth:                 auth,
		Profiles:             []backupProfile{testBackupProfileFixture()},
		Now:                  func() time.Time { return now },
		RotationServiceToken: testBackupRotationToken,
		GlobalRate:           100,
		GlobalBurst:          100,
		AccountRate:          5,
		AccountBurst:         20,
	})
	if err != nil {
		t.Fatalf("newBackupService: %v", err)
	}

	mux := http.NewServeMux()
	svc.register(mux)

	doReq := func(method, path, token string, body any) *httptest.ResponseRecorder {
		var rBody *bytes.Reader
		if body != nil {
			raw, err := json.Marshal(body)
			if err != nil {
				t.Fatalf("marshal body: %v", err)
			}
			rBody = bytes.NewReader(raw)
		} else {
			rBody = bytes.NewReader(nil)
		}
		req := httptest.NewRequest(method, path, rBody)
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, req)
		return res
	}

	// Missing bearer -> 401 + WWW-Authenticate
	unauth := doReq(http.MethodGet, "/api/v1/backup-profiles", "", nil)
	if unauth.Code != http.StatusUnauthorized || unauth.Header().Get("WWW-Authenticate") != "Bearer" {
		t.Fatalf("expected 401 with WWW-Authenticate, got %d %q", unauth.Code, unauth.Header().Get("WWW-Authenticate"))
	}

	// GET /api/v1/backup-profiles returns configured profile
	profRes := doReq(http.MethodGet, "/api/v1/backup-profiles", "valid-token", nil)
	if profRes.Code != http.StatusOK || !strings.Contains(profRes.Body.String(), testBackupProfileID) {
		t.Fatalf("unexpected profiles response: %d %s", profRes.Code, profRes.Body.String())
	}

	// PUT /api/v1/backups/{profile}/{wallet} creates rev 1
	rev0 := int64(0)
	env1 := testBackupEnvelopeFixture(testBackupOpaqueCredID, 1)
	putRes := doReq(http.MethodPut, "/api/v1/backups/"+testBackupProfileID+"/"+testBackupWalletID, "valid-token", putBackupRequest{
		ExpectedRevision: &rev0,
		Envelope:         env1,
		Consent:          true,
	})
	if putRes.Code != http.StatusOK || !strings.Contains(putRes.Body.String(), `"revision":1`) {
		t.Fatalf("PUT rev 1 failed: %d %s", putRes.Code, putRes.Body.String())
	}

	// Duplicate JSON key rejected with 400
	dupReq := httptest.NewRequest(http.MethodPut, "/api/v1/backups/"+testBackupProfileID+"/"+testBackupWalletID, strings.NewReader(`{"consent":true,"Consent":true}`))
	dupReq.Header.Set("Authorization", "Bearer valid-token")
	dupRes := httptest.NewRecorder()
	mux.ServeHTTP(dupRes, dupReq)
	if dupRes.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on case-folded duplicate key, got %d", dupRes.Code)
	}

	// GET /api/v1/backups/{profile}/{wallet} returns rev 1
	getRes := doReq(http.MethodGet, "/api/v1/backups/"+testBackupProfileID+"/"+testBackupWalletID, "valid-token", nil)
	if getRes.Code != http.StatusOK || !strings.Contains(getRes.Body.String(), `"revision":1`) {
		t.Fatalf("GET rev 1 failed: %d %s", getRes.Code, getRes.Body.String())
	}

	// GET /api/v1/backups lists backup
	listRes := doReq(http.MethodGet, "/api/v1/backups", "valid-token", nil)
	if listRes.Code != http.StatusOK || !strings.Contains(listRes.Body.String(), testBackupWalletID) {
		t.Fatalf("GET list failed: %d %s", listRes.Code, listRes.Body.String())
	}

	// Internal rotation check requires RotationServiceToken
	badRot := doReq(http.MethodPost, "/api/internal/credential-rotation/check", "wrong-token", backupRotation{
		AccountID:              testBackupAccountID,
		CredentialID:           testBackupPendingCredID,
		KeyEpoch:               2,
		CurrentCredentialEpoch: 1,
	})
	if badRot.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on wrong rotation token, got %d", badRot.Code)
	}

	okRot := doReq(http.MethodPost, "/api/internal/credential-rotation/check", testBackupRotationToken, backupRotation{
		AccountID:              testBackupAccountID,
		CredentialID:           testBackupPendingCredID,
		KeyEpoch:               2,
		CurrentCredentialEpoch: 1,
	})
	if okRot.Code != http.StatusOK || !strings.Contains(okRot.Body.String(), `"ready":false`) {
		t.Fatalf("unexpected rotation check response: %d %s", okRot.Code, okRot.Body.String())
	}

	// DELETE /api/v1/backups/{profile}/{wallet} creates tombstone and GET returns 410 Gone
	rev1 := int64(1)
	delRes := doReq(http.MethodDelete, "/api/v1/backups/"+testBackupProfileID+"/"+testBackupWalletID, "valid-token", deleteBackupRequest{
		ExpectedRevision: &rev1,
		Confirm:          true,
	})
	if delRes.Code != http.StatusOK || !strings.Contains(delRes.Body.String(), `"deleted":true`) {
		t.Fatalf("DELETE failed: %d %s", delRes.Code, delRes.Body.String())
	}

	goneRes := doReq(http.MethodGet, "/api/v1/backups/"+testBackupProfileID+"/"+testBackupWalletID, "valid-token", nil)
	if goneRes.Code != http.StatusGone {
		t.Fatalf("expected 410 Gone after delete, got %d", goneRes.Code)
	}
}

func TestBackupDatabaseConfigFallbackToCitizensDatabaseURL(t *testing.T) {
	t.Setenv("VASE_BACKUP_DATABASE_URL", "")
	t.Setenv("VASE_BACKUP_DB_STRING", "")
	t.Setenv("DATABASE_URL", "postgres://user:pass@127.0.0.1:5432/citizens?sslmode=disable")

	cfg, separate, err := backupDatabaseConfigFromEnvironment()
	if err != nil {
		t.Fatalf("expected fallback to DATABASE_URL, got err=%v", err)
	}
	if separate {
		t.Fatalf("expected separate=false when falling back to DATABASE_URL")
	}
	if cfg.ConnConfig.Database != "citizens" {
		t.Fatalf("expected database citizens, got %q", cfg.ConnConfig.Database)
	}

	t.Setenv("VASE_BACKUP_DATABASE_URL", "postgres://user:pass@127.0.0.1:5432/vase_backups?sslmode=disable")
	cfg, separate, err = backupDatabaseConfigFromEnvironment()
	if err != nil {
		t.Fatalf("expected VASE_BACKUP_DATABASE_URL to parse, got err=%v", err)
	}
	if !separate || cfg.ConnConfig.Database != "vase_backups" {
		t.Fatalf("expected separate=true database=vase_backups, got separate=%v db=%q", separate, cfg.ConnConfig.Database)
	}
}

func TestAuthorityRotationClientInProcessBackupStore(t *testing.T) {
	ctx := context.Background()
	store := newMemoryBackupStore()
	scope := backupScopeFor(testBackupProfileFixture(), testBackupAccountID, testBackupWalletID)
	env1 := testBackupEnvelopeFixture(testBackupOpaqueCredID, 1)
	if _, err := store.CompareAndSwapBackup(ctx, scope, 0, 1, env1); err != nil {
		t.Fatalf("seed backup: %v", err)
	}

	var accUUID, credUUID pgtype.UUID
	if err := accUUID.Scan(testBackupAccountID); err != nil {
		t.Fatalf("scan account uuid: %v", err)
	}
	if err := credUUID.Scan(testBackupPendingCredID); err != nil {
		t.Fatalf("scan cred uuid: %v", err)
	}
	flow := opaqueFlow{
		AccountID:    accUUID,
		CredentialID: credUUID,
		Epoch:        2,
	}
	client := &authorityRotationClient{local: store}

	// Before pending wrap is present, in-process check returns errRotationNotReady
	if err := client.operation(ctx, flow, "check"); err != errRotationNotReady {
		t.Fatalf("expected errRotationNotReady, got %v", err)
	}

	// Add pending wrap (KeyEpoch 1) -> check succeeds and installs fence
	env2 := testBackupEnvelopeFixture(testBackupOpaqueCredID, 1, backupWrap{
		Kind:         backupWrapOpaque,
		CredentialID: testBackupPendingCredID,
		KeyEpoch:     1,
		Salt:         bytes.Repeat([]byte{0x71}, 32),
		Nonce:        bytes.Repeat([]byte{0x72}, 12),
		Ciphertext:   bytes.Repeat([]byte{0x73}, 48),
	})
	if _, err := store.CompareAndSwapBackup(ctx, scope, 1, 1, env2); err != nil {
		t.Fatalf("update backup with pending wrap: %v", err)
	}
	if err := client.operation(ctx, flow, "check"); err != nil {
		t.Fatalf("expected in-process check to succeed, got %v", err)
	}

	// Cancel removes fence in-process
	if err := client.operation(ctx, flow, "cancel"); err != nil {
		t.Fatalf("expected in-process cancel to succeed, got %v", err)
	}
	if err := client.operation(ctx, flow, "check"); err != errRotationNotReady {
		t.Fatalf("expected cancelled rotation to return errRotationNotReady, got %v", err)
	}
}

func TestParseServerModeBackupOnly(t *testing.T) {
	t.Setenv("VASE_BACKUP_ONLY", "true")
	mode, err := parseServerMode("")
	if err != nil {
		t.Fatalf("parseServerMode with VASE_BACKUP_ONLY=true: %v", err)
	}
	if mode != serverModeBackup {
		t.Fatalf("expected serverModeBackup, got %q", mode)
	}
	mode, err = parseServerMode("backup")
	if err != nil || mode != serverModeBackup {
		t.Fatalf("expected explicit backup mode, got mode=%q err=%v", mode, err)
	}
}

func TestBuildBackupOnlyHandlerRoutesAndHealth(t *testing.T) {
	store := newMemoryBackupStore()
	readyErr := error(nil)
	svc, err := newBackupService(backupServiceConfig{
		Store:                store,
		Auth:                 &fakeBackupAuthorizer{err: errBackupUnauthorized},
		Profiles:             []backupProfile{testBackupProfileFixture()},
		Ready:                func(context.Context) error { return readyErr },
		RotationServiceToken: strings.Repeat("a", 43),
	})
	if err != nil {
		t.Fatalf("newBackupService: %v", err)
	}
	h := buildBackupOnlyHandler(svc)

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if rec.Code != http.StatusNoContent {
		t.Fatalf("expected /healthz 204, got %d", rec.Code)
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if rec.Code != http.StatusNoContent {
		t.Fatalf("expected /readyz 204, got %d", rec.Code)
	}

	readyErr = errors.New("db down")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected /readyz 503 when store unhealthy, got %d", rec.Code)
	}

	// Unauthenticated /api/v1/backups must reject with 401
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/backups", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected /api/v1/backups 401, got %d", rec.Code)
	}

	// Internal rotation endpoint is registered and rejects missing bearer token
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/internal/credential-rotation/check", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected rotation check 401, got %d", rec.Code)
	}
}

func TestBackupEnvelopeOptionalStateCiphertext(t *testing.T) {
	now := time.Now().UTC()
	pending := false
	store := newMemoryBackupStore()
	svc, err := newBackupService(backupServiceConfig{
		Store: store,
		Auth: &fakeBackupAuthorizer{
			claims: backupClaims{
				Issuer:          backupIssuer,
				Audience:        backupAudience,
				Subject:         testBackupAccountID,
				CredentialEpoch: 1,
				ExpiresAt:       now.Add(2 * time.Minute),
				AuthenticatedAt: now.Add(-10 * time.Second),
				Scopes:          []string{backupReadScope, backupWriteScope},
				Credentials: []backupCredentialClaim{
					{
						Kind:         string(backupWrapOpaque),
						CredentialID: testBackupOpaqueCredID,
						KeyEpoch:     1,
						Pending:      &pending,
					},
				},
			},
		},
		Profiles:             []backupProfile{testBackupProfileFixture()},
		Now:                  func() time.Time { return now },
		Ready:                func(context.Context) error { return nil },
		RotationServiceToken: testBackupRotationToken,
	})
	if err != nil {
		t.Fatalf("newBackupService: %v", err)
	}
	h := buildBackupOnlyHandler(svc)
	path := "/api/v1/backups/" + testBackupProfileID + "/" + testBackupWalletID

	// 1. Valid envelope with optional StateNonce + StateCiphertext (including max 256 KiB boundary)
	envWithState := testBackupEnvelopeFixture(testBackupOpaqueCredID, 1)
	envWithState.StateNonce = bytes.Repeat([]byte{0x66}, 12)
	envWithState.StateCiphertext = bytes.Repeat([]byte{0x77}, maxBackupStateCiphertextBytes)

	rev0 := int64(0)
	putBody, err := json.Marshal(putBackupRequest{
		ExpectedRevision: &rev0,
		Envelope:         envWithState,
		Consent:          true,
	})
	if err != nil {
		t.Fatalf("marshal put request: %v", err)
	}
	req := httptest.NewRequest(http.MethodPut, path, bytes.NewReader(putBody))
	req.Header.Set("Authorization", "Bearer test-token")
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for valid 256 KiB StateCiphertext, got %d: %s", rec.Code, rec.Body.String())
	}

	// GET returns exact StateNonce + StateCiphertext
	getReq := httptest.NewRequest(http.MethodGet, path, nil)
	getReq.Header.Set("Authorization", "Bearer test-token")
	getRec := httptest.NewRecorder()
	h.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on GET, got %d", getRec.Code)
	}
	var got backupResponse
	if err := json.Unmarshal(getRec.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal GET response: %v", err)
	}
	if !bytes.Equal(got.Envelope.StateNonce, envWithState.StateNonce) ||
		!bytes.Equal(got.Envelope.StateCiphertext, envWithState.StateCiphertext) {
		t.Fatalf("StateNonce/StateCiphertext mismatch after round-trip")
	}

	// 2. Invalid state combinations MUST fail validation
	invalidCases := []struct {
		name   string
		mutate func(*backupEnvelope)
	}{
		{"only_state_nonce", func(e *backupEnvelope) { e.StateNonce = bytes.Repeat([]byte{0x66}, 12) }},
		{"only_state_ciphertext", func(e *backupEnvelope) { e.StateCiphertext = bytes.Repeat([]byte{0x77}, 32) }},
		{"short_state_nonce", func(e *backupEnvelope) {
			e.StateNonce = bytes.Repeat([]byte{0x66}, 11)
			e.StateCiphertext = bytes.Repeat([]byte{0x77}, 32)
		}},
		{"short_state_ciphertext", func(e *backupEnvelope) {
			e.StateNonce = bytes.Repeat([]byte{0x66}, 12)
			e.StateCiphertext = bytes.Repeat([]byte{0x77}, 15)
		}},
		{"oversized_state_ciphertext", func(e *backupEnvelope) {
			e.StateNonce = bytes.Repeat([]byte{0x66}, 12)
			e.StateCiphertext = bytes.Repeat([]byte{0x77}, maxBackupStateCiphertextBytes+1)
		}},
	}
	for _, tc := range invalidCases {
		t.Run(tc.name, func(t *testing.T) {
			e := testBackupEnvelopeFixture(testBackupOpaqueCredID, 1)
			tc.mutate(&e)
			if err := e.validate(); !errors.Is(err, errInvalidBackup) {
				t.Fatalf("expected errInvalidBackup for %s, got %v", tc.name, err)
			}
		})
	}

	// 3. v1-only envelope without StateNonce/StateCiphertext omits those JSON keys
	v1Only := testBackupEnvelopeFixture(testBackupOpaqueCredID, 1)
	rawV1, err := json.Marshal(v1Only)
	if err != nil {
		t.Fatalf("marshal v1 envelope: %v", err)
	}
	if strings.Contains(string(rawV1), "StateNonce") || strings.Contains(string(rawV1), "StateCiphertext") {
		t.Fatalf("v1-only envelope should omit StateNonce/StateCiphertext, got %s", string(rawV1))
	}
}

// A profile bound to a network rather than to one chain instance carries zeros
// in the two chain fields. Backups stored under an older chain-bound profile
// stay stored and readable beside it.
func TestBackupNetworkBoundProfileBesideChainBoundProfiles(t *testing.T) {
	now := time.Now().UTC()
	pending := false
	anyChain := strings.Repeat("0", 64)
	profiles, err := parseBackupProfiles(`[
		{"ProfileID":"lotus-testnet","ChainID":"` + strings.Repeat("a", 64) + `","Genesis":"` + anyChain + `","Checkpoint":"` + anyChain + `"},
		{"ProfileID":"` + testBackupProfileID + `","ChainID":"` + strings.Repeat("a", 64) + `","Genesis":"` + strings.Repeat("b", 64) + `","Checkpoint":"` + strings.Repeat("c", 64) + `"}
	]`)
	if err != nil {
		t.Fatalf("parseBackupProfiles: %v", err)
	}
	store := newMemoryBackupStore()
	svc, err := newBackupService(backupServiceConfig{
		Store: store,
		Auth: &fakeBackupAuthorizer{claims: backupClaims{
			Issuer: backupIssuer, Audience: backupAudience, Subject: testBackupAccountID,
			CredentialEpoch: 1, ExpiresAt: now.Add(2 * time.Minute), AuthenticatedAt: now.Add(-10 * time.Second),
			Scopes: []string{backupReadScope, backupWriteScope},
			Credentials: []backupCredentialClaim{
				{Kind: string(backupWrapOpaque), CredentialID: testBackupOpaqueCredID, KeyEpoch: 1, Pending: &pending},
			},
		}},
		Profiles:             profiles,
		Now:                  func() time.Time { return now },
		Ready:                func(context.Context) error { return nil },
		RotationServiceToken: testBackupRotationToken,
	})
	if err != nil {
		t.Fatalf("newBackupService: %v", err)
	}
	h := buildBackupOnlyHandler(svc)
	do := func(method, path string, body any) *httptest.ResponseRecorder {
		var reader *bytes.Reader
		if body != nil {
			raw, err := json.Marshal(body)
			if err != nil {
				t.Fatalf("marshal: %v", err)
			}
			reader = bytes.NewReader(raw)
		} else {
			reader = bytes.NewReader(nil)
		}
		req := httptest.NewRequest(method, path, reader)
		req.Header.Set("Authorization", "Bearer test-token")
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}
	rev0 := int64(0)
	envelope := testBackupEnvelopeFixture(testBackupOpaqueCredID, 1)
	oldWallet := "66666666-6666-4666-8666-666666666666"
	for _, path := range []string{
		"/api/v1/backups/" + testBackupProfileID + "/" + oldWallet,
		"/api/v1/backups/lotus-testnet/" + testBackupWalletID,
	} {
		if rec := do(http.MethodPut, path, putBackupRequest{ExpectedRevision: &rev0, Envelope: envelope, Consent: true}); rec.Code != http.StatusOK {
			t.Fatalf("PUT %s: %d %s", path, rec.Code, rec.Body.String())
		}
	}
	rec := do(http.MethodGet, "/api/v1/backups/lotus-testnet/"+testBackupWalletID, nil)
	var got backupResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &got) != nil {
		t.Fatalf("GET network-bound backup: %d %s", rec.Code, rec.Body.String())
	}
	want := backupScope{AccountID: testBackupAccountID, WalletID: testBackupWalletID, ProfileID: "lotus-testnet",
		ChainID: strings.Repeat("a", 64), Genesis: anyChain, Checkpoint: anyChain}
	if got.Scope != want || got.Revision != 1 {
		t.Fatalf("network-bound scope = %+v revision %d", got.Scope, got.Revision)
	}
	// The network profile does not reach a backup stored under a chain profile.
	if rec := do(http.MethodGet, "/api/v1/backups/lotus-testnet/"+oldWallet, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 across profiles, got %d", rec.Code)
	}
	rec = do(http.MethodGet, "/api/v1/backups", nil)
	var listed struct {
		Backups []backupSummaryResponse `json:"backups"`
	}
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &listed) != nil || len(listed.Backups) != 2 {
		t.Fatalf("list: %d %s", rec.Code, rec.Body.String())
	}
	if listed.Backups[0].Scope.ProfileID != testBackupProfileID || listed.Backups[0].Scope.Genesis != strings.Repeat("b", 64) ||
		listed.Backups[1].Scope != want {
		t.Fatalf("list scopes = %+v", listed.Backups)
	}
}

func TestDefaultBackupProfilesWhenEnvUnset(t *testing.T) {
	profiles, err := parseBackupProfiles("")
	if err != nil {
		t.Fatalf("parseBackupProfiles empty: %v", err)
	}
	svc, err := newBackupService(backupServiceConfig{
		Store:    newMemoryBackupStore(),
		Auth:     &fakeBackupAuthorizer{},
		Profiles: profiles,
	})
	if err != nil {
		t.Fatalf("newBackupService with default profiles: %v", err)
	}
	for _, wantID := range []string{"lotus-testnet", "lotus-mainnet"} {
		p, ok := svc.profiles[wantID]
		if !ok {
			t.Fatalf("missing built-in profile %q", wantID)
		}
		if p.Genesis != backupAnyChain || p.Checkpoint != backupAnyChain {
			t.Fatalf("profile %q should be network-bound, got %+v", wantID, p)
		}
	}
}
