package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type memVaseAuthStore struct {
	mu         sync.Mutex
	byNonce    map[string]*vaseAuthChallengeRecord
	byID       map[string]*vaseAuthChallengeRecord
	consumed   map[string]bool
	identities map[string]uuid.UUID
	sessions   map[[32]byte]uuid.UUID
}

func newMemVaseAuthStore() *memVaseAuthStore {
	return &memVaseAuthStore{
		byNonce:    make(map[string]*vaseAuthChallengeRecord),
		byID:       make(map[string]*vaseAuthChallengeRecord),
		consumed:   make(map[string]bool),
		identities: make(map[string]uuid.UUID),
		sessions:   make(map[[32]byte]uuid.UUID),
	}
}

func (m *memVaseAuthStore) CreateChallenge(_ context.Context, rec vaseAuthChallengeRecord) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	cp := rec
	m.byNonce[rec.Nonce] = &cp
	if rec.ChallengeID != "" {
		m.byID[rec.ChallengeID] = &cp
	}
	return nil
}

func (m *memVaseAuthStore) ConsumeChallenge(_ context.Context, nonce, origin string, now time.Time) (vaseAuthChallengeRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.byNonce[nonce]
	if !ok || rec.Origin != origin || m.consumed[nonce] || !rec.ExpiresAt.After(now) {
		return vaseAuthChallengeRecord{}, pgx.ErrNoRows
	}
	m.consumed[nonce] = true
	return *rec, nil
}

func (m *memVaseAuthStore) upsertIdentityLocked(pubkeyHex, lotusAddress string) vaseIdentityResult {
	if id, ok := m.identities[pubkeyHex]; ok {
		return vaseIdentityResult{AccountID: id, Created: false, StoredAddress: lotusAddress}
	}
	id := uuid.New()
	m.identities[pubkeyHex] = id
	return vaseIdentityResult{AccountID: id, Created: true, StoredAddress: lotusAddress}
}

func (m *memVaseAuthStore) UpsertIdentityAndCreateSession(_ context.Context, pubkeyHex, _, lotusAddress string, tokenDigest [32]byte, _ [32]byte, _ bool, _ time.Time) (vaseIdentityResult, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	res := m.upsertIdentityLocked(pubkeyHex, lotusAddress)
	m.sessions[tokenDigest] = res.AccountID
	return res, nil
}

func (m *memVaseAuthStore) UpsertIdentityAndApproveChallenge(_ context.Context, nonce, challengeID, pubkeyHex, _, lotusAddress string, now time.Time) (vaseIdentityResult, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.byNonce[nonce]
	if !ok || rec.ChallengeID != challengeID || rec.ApprovedAt != nil || rec.ClaimedAt != nil {
		return vaseIdentityResult{}, pgx.ErrNoRows
	}
	res := m.upsertIdentityLocked(pubkeyHex, lotusAddress)
	t := now
	rec.ApprovedAt = &t
	rec.ApprovedAccount = res.AccountID
	rec.ApprovedPubkey = pubkeyHex
	rec.ApprovedAddress = res.StoredAddress
	rec.ApprovedCreated = res.Created
	return res, nil
}

func (m *memVaseAuthStore) GetChallengeByID(_ context.Context, challengeID string) (vaseAuthChallengeRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.byID[challengeID]
	if !ok {
		return vaseAuthChallengeRecord{}, pgx.ErrNoRows
	}
	return *rec, nil
}

func (m *memVaseAuthStore) ClaimApprovedChallenge(_ context.Context, challengeID string, tokenDigest [32]byte, _ [32]byte, _ bool, now time.Time) (vaseAuthChallengeRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.byID[challengeID]
	if !ok || rec.ApprovedAt == nil || rec.ClaimedAt != nil || !rec.ExpiresAt.After(now) {
		return vaseAuthChallengeRecord{}, pgx.ErrNoRows
	}
	t := now
	rec.ClaimedAt = &t
	m.sessions[tokenDigest] = rec.ApprovedAccount
	return *rec, nil
}

func TestCrossDeviceQRVaseAuthFlow(t *testing.T) {
	origin, _ := url.Parse("https://lotus.net")
	store := newMemVaseAuthStore()
	s := &signup{
		origin:    origin,
		listen:    "127.0.0.1:8080",
		vaseStore: store,
	}
	mux := http.NewServeMux()
	s.registerVaseAuth(mux)

	// 1. Desktop creates challenge.
	chReq := httptest.NewRequest(http.MethodPost, "https://lotus.net/api/member/vase-auth/challenge", strings.NewReader(`{"action":"login"}`))
	chReq.Host = "lotus.net"
	chReq.Header.Set("Origin", "https://lotus.net")
	chReq.Header.Set("Content-Type", "application/json")
	chRec := httptest.NewRecorder()
	mux.ServeHTTP(chRec, chReq)
	if chRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on challenge, got %d: %s", chRec.Code, chRec.Body.String())
	}

	var chResp struct {
		Origin      string `json:"origin"`
		Nonce       string `json:"nonce"`
		IssuedAt    string `json:"issuedAt"`
		ExpiresAt   string `json:"expiresAt"`
		Action      string `json:"action"`
		ChallengeID string `json:"challengeId"`
		PollToken   string `json:"pollToken"`
		QRURL       string `json:"qrUrl"`
		WebVaseURL  string `json:"webVaseUrl"`
	}
	if err := json.Unmarshal(chRec.Body.Bytes(), &chResp); err != nil {
		t.Fatalf("decode challenge: %v", err)
	}
	if len(chResp.ChallengeID) != 32 || chResp.PollToken == "" {
		t.Fatalf("expected challengeId and pollToken, got %+v", chResp)
	}
	qrParsed, err := url.Parse(chResp.QRURL)
	if err != nil || qrParsed.Host != "xpi.cash" || qrParsed.Path != "/a" {
		t.Fatalf("unexpected qrUrl: %q", chResp.QRURL)
	}
	if qrParsed.Query().Get("responseMode") != "post" || qrParsed.Query().Get("state") != chResp.ChallengeID {
		t.Fatalf("qrUrl missing post/state params: %q", chResp.QRURL)
	}
	if !strings.Contains(chResp.WebVaseURL, "responseMode=fragment") {
		t.Fatalf("expected fragment responseMode in webVaseUrl: %q", chResp.WebVaseURL)
	}

	// Verify __Host-lotus.vase_poll cookie was set.
	var pollCookie *http.Cookie
	for _, c := range chRec.Result().Cookies() {
		if c.Name == vasePollCookieName {
			pollCookie = c
		}
	}
	if pollCookie == nil || !pollCookie.HttpOnly || !pollCookie.Secure {
		t.Fatalf("expected HttpOnly Secure %s cookie, got %+v", vasePollCookieName, pollCookie)
	}

	// 2. Desktop polls status before phone approves -> pending.
	stReq := httptest.NewRequest(http.MethodGet, "https://lotus.net/api/member/vase-auth/status?challengeId="+chResp.ChallengeID, nil)
	stReq.Host = "lotus.net"
	stReq.AddCookie(pollCookie)
	stRec := httptest.NewRecorder()
	mux.ServeHTTP(stRec, stReq)
	if stRec.Code != http.StatusOK || !strings.Contains(stRec.Body.String(), `"pending"`) {
		t.Fatalf("expected pending status, got %d: %s", stRec.Code, stRec.Body.String())
	}

	// 3. Another browser without matching pollToken is rejected with 401.
	badPollReq := httptest.NewRequest(http.MethodGet, "https://lotus.net/api/member/vase-auth/status?challengeId="+chResp.ChallengeID, nil)
	badPollReq.Host = "lotus.net"
	badPollReq.AddCookie(&http.Cookie{Name: vasePollCookieName, Value: "wrong-token"})
	badPollRec := httptest.NewRecorder()
	mux.ServeHTTP(badPollRec, badPollReq)
	if badPollRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for mismatched pollToken, got %d", badPollRec.Code)
	}

	// 4. Phone (Dart Vase) POSTs BIP-340 proof directly with NO Origin header and NO cookies.
	digest := vaseAuthChallengeDigest(chResp.Origin, chResp.Nonce, chResp.IssuedAt, chResp.ExpiresAt, chResp.Action)
	sk := sha256.Sum256([]byte("phone-slip13-citizens-key"))
	pub, sig := signBIP340TestHelper(sk, digest)

	verifyBody, _ := json.Marshal(map[string]any{
		"pubkey":    hex.EncodeToString(pub[:]),
		"signature": hex.EncodeToString(sig[:]),
		"origin":    chResp.Origin,
		"nonce":     chResp.Nonce,
		"state":     chResp.ChallengeID,
	})
	phoneReq := httptest.NewRequest(http.MethodPost, "https://lotus.net/api/member/vase-auth/verify", bytes.NewReader(verifyBody))
	phoneReq.Host = "lotus.net"
	phoneReq.Header.Set("Content-Type", "application/json")
	phoneRec := httptest.NewRecorder()
	mux.ServeHTTP(phoneRec, phoneReq)
	if phoneRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on phone cross-device verify, got %d: %s", phoneRec.Code, phoneRec.Body.String())
	}
	if !strings.Contains(phoneRec.Body.String(), `"crossDevice":true`) {
		t.Fatalf("expected crossDevice:true on phone verify, got %s", phoneRec.Body.String())
	}
	for _, c := range phoneRec.Result().Cookies() {
		if c.Name == s.sessionCookieName() {
			t.Fatal("phone cross-device POST must not receive a desktop session cookie")
		}
	}

	// 5. Desktop polls status -> receives approved + Citizens session cookie.
	claimReq := httptest.NewRequest(http.MethodGet, "https://lotus.net/api/member/vase-auth/status?challengeId="+chResp.ChallengeID, nil)
	claimReq.Host = "lotus.net"
	claimReq.AddCookie(pollCookie)
	claimRec := httptest.NewRecorder()
	mux.ServeHTTP(claimRec, claimReq)
	if claimRec.Code != http.StatusOK || !strings.Contains(claimRec.Body.String(), `"approved"`) {
		t.Fatalf("expected approved status, got %d: %s", claimRec.Code, claimRec.Body.String())
	}
	var gotSession bool
	for _, c := range claimRec.Result().Cookies() {
		if c.Name == s.sessionCookieName() && c.Value != "" {
			gotSession = true
		}
	}
	if !gotSession {
		t.Fatalf("expected %s cookie on approved status poll", s.sessionCookieName())
	}

	// 6. Second poll on already-claimed challenge returns expired with NO session cookie.
	reclaimReq := httptest.NewRequest(http.MethodGet, "https://lotus.net/api/member/vase-auth/status?challengeId="+chResp.ChallengeID, nil)
	reclaimReq.Host = "lotus.net"
	reclaimReq.AddCookie(pollCookie)
	reclaimRec := httptest.NewRecorder()
	mux.ServeHTTP(reclaimRec, reclaimReq)
	if reclaimRec.Code != http.StatusOK || !strings.Contains(reclaimRec.Body.String(), `"expired"`) {
		t.Fatalf("expected expired on second claim, got %d: %s", reclaimRec.Code, reclaimRec.Body.String())
	}
}
