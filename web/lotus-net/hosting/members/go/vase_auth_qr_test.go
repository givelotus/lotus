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

	"github.com/givelotus/lotus/sdk/go/browserconnect"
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

const (
	testVaseAuthGenesis = "a5333ff94c5e5c1d82649917d3f6ed5def793feebd91a9afbf4ec7e349d5c440"
	testVaseAuthCAIP2   = "bip122:a5333ff94c5e5c1d82649917d3f6ed5d"
)

func testVaseAuthWalletChain() *walletChain {
	return fixedWalletChain(walletLinkProfile{
		ID:         "lotus-test-fixture",
		Genesis:    testVaseAuthGenesis,
		Checkpoint: strings.Repeat("d", 64),
		AddressHRP: "txpi",
		Network:    "test",
	})
}

func TestCrossDeviceQRVaseAuthFlow(t *testing.T) {
	origin, _ := url.Parse("https://lotus.net")
	store := newMemVaseAuthStore()
	s := &signup{
		origin:    origin,
		listen:    "127.0.0.1:8080",
		chain:     testVaseAuthWalletChain(),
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
		Origin          string   `json:"origin"`
		Nonce           string   `json:"nonce"`
		IssuedAt        string   `json:"issuedAt"`
		ExpiresAt       string   `json:"expiresAt"`
		Action          string   `json:"action"`
		ChallengeID     string   `json:"challengeId"`
		PollToken       string   `json:"pollToken"`
		QRURL           string   `json:"qrUrl"`
		WebVaseURL      string   `json:"webVaseUrl"`
		RequestedChains []string `json:"requestedChains"`
	}
	if err := json.Unmarshal(chRec.Body.Bytes(), &chResp); err != nil {
		t.Fatalf("decode challenge: %v", err)
	}
	if len(chResp.RequestedChains) != 1 || chResp.RequestedChains[0] != testVaseAuthCAIP2 {
		t.Fatalf("expected requestedChains [%s], got %+v", testVaseAuthCAIP2, chResp.RequestedChains)
	}
	if len(chResp.ChallengeID) != 32 || chResp.PollToken == "" {
		t.Fatalf("expected challengeId and pollToken, got %+v", chResp)
	}
	if strings.Contains(chResp.QRURL, chResp.PollToken) {
		t.Fatalf("qrUrl must NEVER contain pollToken: %q", chResp.QRURL)
	}
	qrParsed, err := url.Parse(chResp.QRURL)
	if err != nil || qrParsed.Host != "xpi.cash" || qrParsed.Path != "/a" {
		t.Fatalf("unexpected qrUrl: %q", chResp.QRURL)
	}
	if qrParsed.Query().Get("responseMode") != "post" || qrParsed.Query().Get("state") != chResp.ChallengeID || qrParsed.Query().Get("requestedChains") != testVaseAuthCAIP2 {
		t.Fatalf("qrUrl missing post/state/requestedChains params: %q", chResp.QRURL)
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

	// 4. Phone POSTs normative browser-connect/1 callback envelope with full WalletAuthenticateResult
	// and canonical Lotus mainnet CAIP-2 address (NO Origin header and NO cookies).
	digest, err := browserconnect.ChallengeDigest(chResp.Origin, chResp.Nonce, chResp.IssuedAt, chResp.ExpiresAt, chResp.Action, false)
	if err != nil {
		t.Fatalf("ChallengeDigest: %v", err)
	}
	sk := sha256.Sum256([]byte("phone-slip13-citizens-key"))
	pub, sig := signBIP340TestHelper(sk, digest)

	canonicalAddr := "xpi1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq4t7w3n"
	verifyBody, _ := json.Marshal(map[string]any{
		"protocol": browserconnect.Protocol,
		"state":    chResp.ChallengeID,
		"status":   "ok",
		"result": map[string]any{
			"scheme":    browserconnect.AuthScheme,
			"pubkey":    hex.EncodeToString(pub[:]),
			"signature": hex.EncodeToString(sig[:]),
			"origin":    chResp.Origin,
			"nonce":     chResp.Nonce,
			"issuedAt":  chResp.IssuedAt,
			"expiresAt": chResp.ExpiresAt,
			"action":    chResp.Action,
			"chainAddresses": map[string]string{
				testVaseAuthCAIP2: canonicalAddr,
			},
		},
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
	if !strings.Contains(phoneRec.Body.String(), canonicalAddr) {
		t.Fatalf("expected canonical lotusAddress in response, got %s", phoneRec.Body.String())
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

func TestVaseAuthVerifyRejectsLegacyFieldsAndShorthandCAIP2(t *testing.T) {
	origin, _ := url.Parse("https://lotus.net")
	store := newMemVaseAuthStore()
	s := &signup{
		origin:    origin,
		listen:    "127.0.0.1:8080",
		chain:     testVaseAuthWalletChain(),
		vaseStore: store,
	}
	mux := http.NewServeMux()
	s.registerVaseAuth(mux)

	issue := func() (nonce, issuedAt, expiresAt, action string) {
		req := httptest.NewRequest(http.MethodPost, "https://lotus.net/api/member/vase-auth/challenge", strings.NewReader(`{"action":"login"}`))
		req.Host = "lotus.net"
		req.Header.Set("Origin", "https://lotus.net")
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("challenge status %d", rec.Code)
		}
		var out struct {
			Nonce     string `json:"nonce"`
			IssuedAt  string `json:"issuedAt"`
			ExpiresAt string `json:"expiresAt"`
			Action    string `json:"action"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return out.Nonce, out.IssuedAt, out.ExpiresAt, out.Action
	}

	// 1. Legacy lotusAddress field MUST be rejected (unknown key in strict WalletAuthenticateResult).
	nonce, issuedAt, expiresAt, action := issue()
	digest, _ := browserconnect.ChallengeDigest("https://lotus.net", nonce, issuedAt, expiresAt, action, false)
	sk := sha256.Sum256([]byte("direct-key"))
	pub, sig := signBIP340TestHelper(sk, digest)

	legacyBody, _ := json.Marshal(map[string]any{
		"scheme":       browserconnect.AuthScheme,
		"pubkey":       hex.EncodeToString(pub[:]),
		"signature":    hex.EncodeToString(sig[:]),
		"origin":       "https://lotus.net",
		"nonce":        nonce,
		"issuedAt":     issuedAt,
		"expiresAt":    expiresAt,
		"action":       action,
		"lotusAddress": "xpi1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq4t7w3n",
	})
	req1 := httptest.NewRequest(http.MethodPost, "https://lotus.net/api/member/vase-auth/verify", bytes.NewReader(legacyBody))
	req1.Host = "lotus.net"
	req1.Header.Set("Origin", "https://lotus.net")
	req1.Header.Set("Content-Type", "application/json")
	rec1 := httptest.NewRecorder()
	mux.ServeHTTP(rec1, req1)
	if rec1.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 rejecting legacy lotusAddress, got %d: %s", rec1.Code, rec1.Body.String())
	}

	// 2. Legacy bip122:lotus shorthand in chainAddresses MUST be rejected.
	shorthandBody, _ := json.Marshal(map[string]any{
		"scheme":    browserconnect.AuthScheme,
		"pubkey":    hex.EncodeToString(pub[:]),
		"signature": hex.EncodeToString(sig[:]),
		"origin":    "https://lotus.net",
		"nonce":     nonce,
		"issuedAt":  issuedAt,
		"expiresAt": expiresAt,
		"action":    action,
		"chainAddresses": map[string]string{
			"bip122:lotus": "xpi1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq4t7w3n",
		},
	})
	req2 := httptest.NewRequest(http.MethodPost, "https://lotus.net/api/member/vase-auth/verify", bytes.NewReader(shorthandBody))
	req2.Host = "lotus.net"
	req2.Header.Set("Origin", "https://lotus.net")
	req2.Header.Set("Content-Type", "application/json")
	rec2 := httptest.NewRecorder()
	mux.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 rejecting bip122:lotus shorthand, got %d: %s", rec2.Code, rec2.Body.String())
	}

	// 3. Valid direct browser WalletAuthenticateResult with canonical CAIP-2 succeeds and mints session cookie.
	canonicalAddr := "xpi1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq4t7w3n"
	validBody, _ := json.Marshal(map[string]any{
		"scheme":    browserconnect.AuthScheme,
		"pubkey":    hex.EncodeToString(pub[:]),
		"signature": hex.EncodeToString(sig[:]),
		"origin":    "https://lotus.net",
		"nonce":     nonce,
		"issuedAt":  issuedAt,
		"expiresAt": expiresAt,
		"action":    action,
		"chainAddresses": map[string]string{
			testVaseAuthCAIP2: canonicalAddr,
		},
	})
	req3 := httptest.NewRequest(http.MethodPost, "https://lotus.net/api/member/vase-auth/verify", bytes.NewReader(validBody))
	req3.Host = "lotus.net"
	req3.Header.Set("Origin", "https://lotus.net")
	req3.Header.Set("Content-Type", "application/json")
	rec3 := httptest.NewRecorder()
	mux.ServeHTTP(rec3, req3)
	if rec3.Code != http.StatusOK {
		t.Fatalf("expected 200 on valid direct verify, got %d: %s", rec3.Code, rec3.Body.String())
	}
	if !strings.Contains(rec3.Body.String(), canonicalAddr) {
		t.Fatalf("expected canonical address stored, got %s", rec3.Body.String())
	}

	// 4. An address keyed under a different bip122:* chain id is ignored even if it has an xpi1 prefix.
	nonce4, issuedAt4, expiresAt4, action4 := issue()
	digest4, _ := browserconnect.ChallengeDigest("https://lotus.net", nonce4, issuedAt4, expiresAt4, action4, false)
	sk4 := sha256.Sum256([]byte("other-chain-key"))
	pub4, sig4 := signBIP340TestHelper(sk4, digest4)
	otherChainAddr := "xpi1zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz4t7w3n"
	otherChainBody, _ := json.Marshal(map[string]any{
		"scheme":    browserconnect.AuthScheme,
		"pubkey":    hex.EncodeToString(pub4[:]),
		"signature": hex.EncodeToString(sig4[:]),
		"origin":    "https://lotus.net",
		"nonce":     nonce4,
		"issuedAt":  issuedAt4,
		"expiresAt": expiresAt4,
		"action":    action4,
		"chainAddresses": map[string]string{
			"bip122:5041555a85275ac0428b7aa9c65b65f7": otherChainAddr,
		},
	})
	req4 := httptest.NewRequest(http.MethodPost, "https://lotus.net/api/member/vase-auth/verify", bytes.NewReader(otherChainBody))
	req4.Host = "lotus.net"
	req4.Header.Set("Origin", "https://lotus.net")
	req4.Header.Set("Content-Type", "application/json")
	rec4 := httptest.NewRecorder()
	mux.ServeHTTP(rec4, req4)
	if rec4.Code != http.StatusOK {
		t.Fatalf("expected 200 on other-chain verify, got %d: %s", rec4.Code, rec4.Body.String())
	}
	if strings.Contains(rec4.Body.String(), otherChainAddr) {
		t.Fatalf("must not store address from a different CAIP-2 chain id: %s", rec4.Body.String())
	}
}
