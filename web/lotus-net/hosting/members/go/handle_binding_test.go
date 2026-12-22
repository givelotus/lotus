package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/decred/dcrd/dcrec/secp256k1/v4"
	"github.com/decred/dcrd/dcrec/secp256k1/v4/ecdsa"
	"github.com/zeebo/blake3"
)

// --- test wallet: a key that can produce addresses and message proofs ---

type testWallet struct {
	key     *secp256k1.PrivateKey
	network lotusNetwork
}

func newTestWallet(t *testing.T, network lotusNetwork, seed byte) testWallet {
	t.Helper()
	var scalar [32]byte
	scalar[31], scalar[0] = seed, 0x01
	return testWallet{key: secp256k1.PrivKeyFromBytes(scalar[:]), network: network}
}

func (w testWallet) keyhash() [32]byte {
	return blake3.Sum256(w.key.PubKey().SerializeCompressed()[1:])
}

func (w testWallet) pubkeyHex() string {
	return hex.EncodeToString(w.key.PubKey().SerializeCompressed()[1:])
}

func (w testWallet) address() string {
	const polyGen = "98f2bc8e61 79b76d99e2 f33e5fb3c4 ae2eabe2a8 1e4f43e470"
	generators := []uint64{}
	for _, g := range strings.Fields(polyGen) {
		var v uint64
		for _, c := range g {
			v = v<<4 | uint64(strings.IndexRune("0123456789abcdef", c))
		}
		generators = append(generators, v)
	}
	keyhash := w.keyhash()
	// 256-bit payload + 4 zero bits as 52 five-bit symbols.
	symbols := []byte{1}
	var acc, bits uint64
	for _, b := range keyhash {
		acc, bits = acc<<8|uint64(b), bits+8
		for bits >= 5 {
			symbols = append(symbols, byte(acc>>(bits-5))&31)
			bits -= 5
		}
	}
	symbols = append(symbols, byte(acc<<(5-bits))&31)
	polymod := func(in []byte) uint64 {
		var c uint64 = 1
		for _, d := range in {
			c0 := c >> 35
			c = (c&0x07ffffffff)<<5 ^ uint64(d)
			for i, g := range generators {
				if c0>>i&1 == 1 {
					c ^= g
				}
			}
		}
		return c
	}
	mod := polymod(append(append([]byte{}, symbols...), make([]byte, 8)...)) ^ w.network.checksum
	for i := 0; i < 8; i++ {
		symbols = append(symbols, byte(mod>>(5*(7-i)))&31)
	}
	var out strings.Builder
	out.WriteString(w.network.HRP + "1")
	for _, s := range symbols {
		out.WriteByte(walletAddressAlphabet[s])
	}
	return out.String()
}

func (w testWallet) sign(message string) string {
	digest := lotusMessageDigest(w.network.ChainID, message)
	return base64.StdEncoding.EncodeToString(ecdsa.SignCompact(w.key, digest[:], true))
}

func TestTestWalletAddressMatchesSpecVector(t *testing.T) {
	var one [32]byte
	one[31] = 1
	w := testWallet{key: secp256k1.PrivKeyFromBytes(one[:]), network: lotusNetworks["regtest"]}
	if got := w.address(); got != vectorRegtestAddress {
		t.Fatalf("address = %s", got)
	}
}

// --- in-memory store ---

type memHandleStore struct {
	mu         sync.Mutex
	profiles   map[string]string // account -> handle
	public     map[string]bool   // account -> public_enabled
	names      map[string]string
	challenges map[string]*handleChallengeRecord
	used       map[string]bool
	bindings   map[string]handleBindingRecord
}

func newMemHandleStore() *memHandleStore {
	return &memHandleStore{
		profiles: map[string]string{}, public: map[string]bool{}, names: map[string]string{},
		challenges: map[string]*handleChallengeRecord{}, used: map[string]bool{}, bindings: map[string]handleBindingRecord{},
	}
}

func (m *memHandleStore) setHandle(account, handle string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.profiles[account] = handle
	// Mirrors the drop_stale_handle_binding trigger.
	if b, ok := m.bindings[account]; ok && b.Handle != handle {
		delete(m.bindings, account)
	}
}

func (m *memHandleStore) ProfileHandle(_ context.Context, account string) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.profiles[account], nil
}

func (m *memHandleStore) CreateChallenge(_ context.Context, rec handleChallengeRecord, now time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	open := 0
	for id, c := range m.challenges {
		if c.AccountID != rec.AccountID {
			continue
		}
		if !c.ExpiresAt.After(now) || m.used[id] {
			delete(m.challenges, id)
			continue
		}
		open++
	}
	if open >= handleMaxOpenChallenges {
		return errTooManyChallenges
	}
	m.challenges[rec.ChallengeID] = &rec
	return nil
}

func (m *memHandleStore) ConsumeChallenge(_ context.Context, id, account string, now time.Time) (handleChallengeRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	c, ok := m.challenges[id]
	if !ok || c.AccountID != account || m.used[id] || !c.ExpiresAt.After(now) {
		return handleChallengeRecord{}, errChallengeGone
	}
	m.used[id] = true
	return *c, nil
}

func (m *memHandleStore) SaveBinding(_ context.Context, rec handleBindingRecord) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.profiles[rec.AccountID] != rec.Handle {
		return errHandleChanged
	}
	for account, b := range m.bindings {
		if account != rec.AccountID && b.Network == rec.Network && (b.OwnerPKH == rec.OwnerPKH || b.Handle == rec.Handle) {
			return errWalletAlreadyBound
		}
	}
	m.bindings[rec.AccountID] = rec
	return nil
}

func (m *memHandleStore) DeleteBinding(_ context.Context, account string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.bindings, account)
	return nil
}

func (m *memHandleStore) Binding(_ context.Context, account, network string) (*handleBindingRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	b, ok := m.bindings[account]
	if !ok || b.Network != network {
		return nil, errHandleNotFound
	}
	return &b, nil
}

func (m *memHandleStore) publicOf(account string, b handleBindingRecord) *handlePublicRecord {
	if m.profiles[account] != b.Handle {
		return nil
	}
	return &handlePublicRecord{Handle: b.Handle, DisplayName: m.names[account], PublicEnabled: m.public[account],
		Address: b.Address, OwnerPKH: b.OwnerPKH, Pubkey: b.Pubkey, Network: b.Network, VerifiedAt: b.VerifiedAt}
}

func (m *memHandleStore) LookupByHandle(_ context.Context, network, handle string) (*handlePublicRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for account, b := range m.bindings {
		if b.Network == network && b.Handle == handle {
			if rec := m.publicOf(account, b); rec != nil {
				return rec, nil
			}
		}
	}
	return nil, errHandleNotFound
}

func (m *memHandleStore) LookupByOwner(_ context.Context, network, pkh string) (*handlePublicRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for account, b := range m.bindings {
		if b.Network == network && b.OwnerPKH == pkh {
			if rec := m.publicOf(account, b); rec != nil {
				return rec, nil
			}
		}
	}
	return nil, errHandleNotFound
}

// --- harness ---

type handleHarness struct {
	api   *handleAPI
	store *memHandleStore
	mux   *http.ServeMux
	now   time.Time
}

func newHandleHarness(t *testing.T) *handleHarness {
	t.Helper()
	h := &handleHarness{store: newMemHandleStore(), mux: http.NewServeMux(), now: time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)}
	h.api = &handleAPI{
		store:      h.store,
		network:    lotusNetworks["testnet"],
		siteOrigin: "https://lotus.net",
		accountID: func(r *http.Request) (string, bool, error) {
			account := r.Header.Get("X-Test-Account")
			return account, account != "", nil
		},
		hostAllowed: func(r *http.Request) bool { return r.Host == "lotus.net" },
		now:         func() time.Time { return h.now },
	}
	passthrough := func(_ string, next http.HandlerFunc) http.HandlerFunc { return next }
	h.api.register(h.mux, passthrough)
	return h
}

func (h *handleHarness) do(method, path, account, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, "https://lotus.net"+path, bytes.NewBufferString(body))
	req.Host = "lotus.net"
	if account != "" {
		req.Header.Set("X-Test-Account", account)
	}
	rec := httptest.NewRecorder()
	h.mux.ServeHTTP(rec, req)
	return rec
}

func decodeBody[T any](t *testing.T, rec *httptest.ResponseRecorder) T {
	t.Helper()
	var out T
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode %q: %v", rec.Body.String(), err)
	}
	return out
}

func (h *handleHarness) challenge(t *testing.T, account string, w testWallet) handleChallengeResponse {
	t.Helper()
	rec := h.do("POST", handlesPath+"/me/challenge", account, `{"address":"`+w.address()+`"}`)
	if rec.Code != 200 {
		t.Fatalf("challenge: %d %s", rec.Code, rec.Body.String())
	}
	return decodeBody[handleChallengeResponse](t, rec)
}

func (h *handleHarness) bind(account, challengeID, signature string) *httptest.ResponseRecorder {
	body, _ := json.Marshal(map[string]string{"challenge_id": challengeID, "signature": signature})
	return h.do("POST", handlesPath+"/me/bind", account, string(body))
}

func (h *handleHarness) bindWallet(t *testing.T, account string, w testWallet) {
	t.Helper()
	c := h.challenge(t, account, w)
	if rec := h.bind(account, c.ChallengeID, w.sign(c.Message)); rec.Code != 200 {
		t.Fatalf("bind: %d %s", rec.Code, rec.Body.String())
	}
}

// --- tests ---

func TestHandleBindingFlowAndLookups(t *testing.T) {
	h := newHandleHarness(t)
	h.store.setHandle("acct-1", "alice")
	h.store.names["acct-1"], h.store.public["acct-1"] = "Alice A.", true
	w := newTestWallet(t, h.api.network, 7)

	if rec := h.do("GET", handlesPath+"/alice", "", ""); rec.Code != 404 {
		t.Fatalf("unbound lookup = %d", rec.Code)
	}
	c := h.challenge(t, "acct-1", w)
	if c.Handle != "alice" || c.Address != w.address() || c.Network != "testnet" ||
		!strings.Contains(c.Message, "@alice") || !strings.Contains(c.Message, c.ChallengeID) || !strings.Contains(c.Message, w.address()) {
		t.Fatalf("challenge = %+v", c)
	}
	rec := h.bind("acct-1", c.ChallengeID, w.sign(c.Message))
	if rec.Code != 200 {
		t.Fatalf("bind = %d %s", rec.Code, rec.Body.String())
	}
	me := decodeBody[handleMeResponse](t, rec)
	if me.Binding == nil || me.Binding.Address != w.address() || me.Binding.Pubkey != w.pubkeyHex() ||
		me.Binding.OwnerPKH != hex.EncodeToString(func() []byte { k := w.keyhash(); return k[:] }()) {
		t.Fatalf("me = %+v", me)
	}

	fwd := h.do("GET", handlesPath+"/alice", "", "")
	if fwd.Code != 200 {
		t.Fatalf("forward = %d", fwd.Code)
	}
	got := decodeBody[handlePublicResponse](t, fwd)
	if !got.Verified || got.Handle != "alice" || got.Address != w.address() || got.OwnerPKH != me.Binding.OwnerPKH ||
		got.Pubkey != w.pubkeyHex() || got.DisplayName != "Alice A." || got.ProfileURL != "https://lotus.net/citizens/@alice" || got.Network != "testnet" {
		t.Fatalf("forward = %+v", got)
	}
	// @-prefixed and uppercase forms resolve to the same record.
	for _, path := range []string{handlesPath + "/@alice", handlesPath + "/%40Alice", handlesPath + "/ALICE"} {
		if rec := h.do("GET", path, "", ""); rec.Code != 200 {
			t.Errorf("%s = %d", path, rec.Code)
		}
	}
	for _, path := range []string{
		handlesPath + "?owner_pkh=" + me.Binding.OwnerPKH,
		handlesPath + "?address=" + w.address(),
		handlesPath + "?address=" + strings.ToUpper(w.address()),
	} {
		rev := h.do("GET", path, "", "")
		if rev.Code != 200 || decodeBody[handlePublicResponse](t, rev).Handle != "alice" {
			t.Errorf("reverse %s = %d %s", path, rev.Code, rev.Body.String())
		}
	}
	// Private profile: the binding is public, name and page are not.
	h.store.public["acct-1"] = false
	priv := decodeBody[handlePublicResponse](t, h.do("GET", handlesPath+"/alice", "", ""))
	if priv.DisplayName != "" || priv.ProfileURL != "" || priv.Address != w.address() {
		t.Fatalf("private profile leaked: %+v", priv)
	}
}

func TestHandlePublicLookupCORSAndCaching(t *testing.T) {
	h := newHandleHarness(t)
	h.store.setHandle("acct-1", "alice")
	h.bindWallet(t, "acct-1", newTestWallet(t, h.api.network, 7))

	for _, path := range []string{handlesPath + "/alice", handlesPath + "/nobody", handlesPath + "?owner_pkh=" + strings.Repeat("a", 64)} {
		rec := h.do("GET", path, "", "")
		if rec.Header().Get("Access-Control-Allow-Origin") != "*" || rec.Header().Get("Set-Cookie") != "" ||
			rec.Header().Get("Access-Control-Allow-Credentials") != "" || !strings.HasPrefix(rec.Header().Get("Cache-Control"), "public, max-age=") {
			t.Errorf("%s headers = %v", path, rec.Header())
		}
	}
	pre := h.do("OPTIONS", handlesPath+"/alice", "", "")
	if pre.Code != 204 || pre.Header().Get("Access-Control-Allow-Origin") != "*" || !strings.Contains(pre.Header().Get("Access-Control-Allow-Methods"), "GET") {
		t.Fatalf("preflight = %d %v", pre.Code, pre.Header())
	}
	// Wrong host is refused, still with CORS headers so the browser can read why.
	req := httptest.NewRequest("GET", "https://evil.example"+handlesPath+"/alice", nil)
	rec := httptest.NewRecorder()
	h.mux.ServeHTTP(rec, req)
	if rec.Code != 403 {
		t.Fatalf("foreign host = %d", rec.Code)
	}
	// Authenticated routes never carry CORS wildcards.
	if me := h.do("GET", handlesPath+"/me", "acct-1", ""); me.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Fatal("member route has CORS")
	}
}

func TestHandleReverseLookupValidation(t *testing.T) {
	h := newHandleHarness(t)
	for _, q := range []string{"", "?owner_pkh=zz", "?owner_pkh=" + strings.Repeat("a", 63), "?address=nonsense",
		"?owner_pkh=" + strings.Repeat("a", 64) + "&address=x", "?handle=alice", "?owner_pkh=" + strings.Repeat("a", 64) + "&x=1"} {
		if rec := h.do("GET", handlesPath+q, "", ""); rec.Code != 400 {
			t.Errorf("%q = %d", q, rec.Code)
		}
	}
	if rec := h.do("GET", handlesPath+"?owner_pkh="+strings.Repeat("a", 64), "", ""); rec.Code != 404 {
		t.Errorf("unknown owner = %d", rec.Code)
	}
	other := newTestWallet(t, lotusNetworks["mainnet"], 3)
	if rec := h.do("GET", handlesPath+"?address="+other.address(), "", ""); rec.Code != 400 {
		t.Errorf("wrong-network address = %d", rec.Code)
	}
}

func TestHandleLookupRejectsReservedAndInvalid(t *testing.T) {
	h := newHandleHarness(t)
	for _, handle := range []string{"admin", "lotus", "ab", "-bad", "a..b", "me"} {
		if rec := h.do("GET", handlesPath+"/"+handle, "", ""); rec.Code != 404 && handle != "me" {
			t.Errorf("%s = %d", handle, rec.Code)
		}
	}
}

func TestHandleChallengeRequiresSessionHandleAndValidAddress(t *testing.T) {
	h := newHandleHarness(t)
	w := newTestWallet(t, h.api.network, 7)
	body := `{"address":"` + w.address() + `"}`
	if rec := h.do("POST", handlesPath+"/me/challenge", "", body); rec.Code != 401 {
		t.Errorf("signed out = %d", rec.Code)
	}
	if rec := h.do("POST", handlesPath+"/me/challenge", "acct-1", body); rec.Code != 409 {
		t.Errorf("no handle = %d", rec.Code)
	}
	h.store.setHandle("acct-1", "alice")
	for _, addr := range []string{"", "xpi1nope", newTestWallet(t, lotusNetworks["mainnet"], 7).address()} {
		if rec := h.do("POST", handlesPath+"/me/challenge", "acct-1", `{"address":"`+addr+`"}`); rec.Code != 400 {
			t.Errorf("address %q = %d", addr, rec.Code)
		}
	}
	for i := 0; i < handleMaxOpenChallenges; i++ {
		h.challenge(t, "acct-1", w)
	}
	if rec := h.do("POST", handlesPath+"/me/challenge", "acct-1", body); rec.Code != 429 {
		t.Errorf("challenge flood = %d", rec.Code)
	}
}

func TestHandleBindRejectsBadProofsAndReplay(t *testing.T) {
	h := newHandleHarness(t)
	h.store.setHandle("acct-1", "alice")
	h.store.setHandle("acct-2", "bob")
	w, intruder := newTestWallet(t, h.api.network, 7), newTestWallet(t, h.api.network, 9)

	// Signed by a different key than the address.
	c := h.challenge(t, "acct-1", w)
	if rec := h.bind("acct-1", c.ChallengeID, intruder.sign(c.Message)); rec.Code != 401 {
		t.Fatalf("wrong key = %d", rec.Code)
	}
	// A failed attempt burns the challenge: the right signature no longer works.
	if rec := h.bind("acct-1", c.ChallengeID, w.sign(c.Message)); rec.Code != 401 {
		t.Fatalf("burned challenge = %d", rec.Code)
	}
	// Signature over a different message.
	c = h.challenge(t, "acct-1", w)
	if rec := h.bind("acct-1", c.ChallengeID, w.sign(c.Message+"\n")); rec.Code != 401 {
		t.Fatalf("altered message = %d", rec.Code)
	}
	// Signature for another chain.
	c = h.challenge(t, "acct-1", w)
	other := testWallet{key: w.key, network: lotusNetworks["mainnet"]}
	if rec := h.bind("acct-1", c.ChallengeID, other.sign(c.Message)); rec.Code != 401 {
		t.Fatalf("cross-chain proof = %d", rec.Code)
	}
	// Garbage, empty and malformed.
	c = h.challenge(t, "acct-1", w)
	for _, sig := range []string{"", "AAAA", strings.Repeat("A", 88), " " + w.sign(c.Message)[1:]} {
		c = h.challenge(t, "acct-1", w)
		if rec := h.bind("acct-1", c.ChallengeID, sig); rec.Code != 401 {
			t.Errorf("signature %q = %d", sig, rec.Code)
		}
	}
	if rec := h.bind("acct-1", "not-an-id", "x"); rec.Code != 400 {
		t.Errorf("bad id = %d", rec.Code)
	}
	if rec := h.do("GET", handlesPath+"/alice", "", ""); rec.Code != 404 {
		t.Fatalf("nothing should be bound, got %d", rec.Code)
	}

	// Success, then replay of the same proof.
	h.store.mu.Lock()
	h.store.challenges = map[string]*handleChallengeRecord{}
	h.store.mu.Unlock()
	c = h.challenge(t, "acct-1", w)
	sig := w.sign(c.Message)
	if rec := h.bind("acct-1", c.ChallengeID, sig); rec.Code != 200 {
		t.Fatalf("bind = %d %s", rec.Code, rec.Body.String())
	}
	if rec := h.bind("acct-1", c.ChallengeID, sig); rec.Code != 401 {
		t.Fatalf("replay = %d", rec.Code)
	}
	// Another account cannot redeem acct-1's challenge.
	c = h.challenge(t, "acct-1", w)
	if rec := h.bind("acct-2", c.ChallengeID, w.sign(c.Message)); rec.Code != 401 {
		t.Fatalf("cross-account challenge = %d", rec.Code)
	}
}

func TestHandleChallengeExpires(t *testing.T) {
	h := newHandleHarness(t)
	h.store.setHandle("acct-1", "alice")
	w := newTestWallet(t, h.api.network, 7)
	c := h.challenge(t, "acct-1", w)
	h.now = h.now.Add(handleChallengeTTL + time.Second)
	if rec := h.bind("acct-1", c.ChallengeID, w.sign(c.Message)); rec.Code != 401 {
		t.Fatalf("expired = %d", rec.Code)
	}
}

func TestHandleBindRejectsHandleChangedAfterChallenge(t *testing.T) {
	h := newHandleHarness(t)
	h.store.setHandle("acct-1", "alice")
	w := newTestWallet(t, h.api.network, 7)
	c := h.challenge(t, "acct-1", w)
	h.store.setHandle("acct-1", "alicia")
	if rec := h.bind("acct-1", c.ChallengeID, w.sign(c.Message)); rec.Code != 409 {
		t.Fatalf("stale handle = %d", rec.Code)
	}
}

func TestHandleWalletUniquenessAndRebind(t *testing.T) {
	h := newHandleHarness(t)
	h.store.setHandle("acct-1", "alice")
	h.store.setHandle("acct-2", "bob")
	w1, w2 := newTestWallet(t, h.api.network, 7), newTestWallet(t, h.api.network, 9)

	h.bindWallet(t, "acct-1", w1)
	// One wallet resolves to one handle.
	c := h.challenge(t, "acct-2", w1)
	if rec := h.bind("acct-2", c.ChallengeID, w1.sign(c.Message)); rec.Code != 409 {
		t.Fatalf("second handle on same wallet = %d", rec.Code)
	}
	// Re-binding to a new wallet replaces the old mapping.
	h.bindWallet(t, "acct-1", w2)
	if rec := h.do("GET", handlesPath+"?address="+w1.address(), "", ""); rec.Code != 404 {
		t.Fatalf("old wallet still resolves: %d", rec.Code)
	}
	rev := h.do("GET", handlesPath+"?address="+w2.address(), "", "")
	if rev.Code != 200 || decodeBody[handlePublicResponse](t, rev).Handle != "alice" {
		t.Fatalf("new wallet = %d %s", rev.Code, rev.Body.String())
	}
	// The freed wallet can now be bound by the other account.
	h.bindWallet(t, "acct-2", w1)
	// Re-binding the same wallet again is fine.
	h.bindWallet(t, "acct-2", w1)
}

func TestHandleChangeInvalidatesBindingAndReleasedHandleDoesNotResolve(t *testing.T) {
	h := newHandleHarness(t)
	h.store.setHandle("acct-1", "alice")
	w := newTestWallet(t, h.api.network, 7)
	h.bindWallet(t, "acct-1", w)

	h.store.setHandle("acct-1", "alicia")
	if rec := h.do("GET", handlesPath+"/alice", "", ""); rec.Code != 404 {
		t.Fatalf("released handle resolves: %d", rec.Code)
	}
	if rec := h.do("GET", handlesPath+"?address="+w.address(), "", ""); rec.Code != 404 {
		t.Fatalf("wallet resolves to renamed profile: %d", rec.Code)
	}
	me := decodeBody[handleMeResponse](t, h.do("GET", handlesPath+"/me", "acct-1", ""))
	if me.Handle != "alicia" || me.Binding != nil {
		t.Fatalf("me = %+v", me)
	}
	// Someone else claiming the released handle gets no inherited wallet.
	h.store.setHandle("acct-2", "alice")
	if rec := h.do("GET", handlesPath+"/alice", "", ""); rec.Code != 404 {
		t.Fatalf("handle inherited a wallet: %d", rec.Code)
	}
}

func TestHandleUnbindAndMe(t *testing.T) {
	h := newHandleHarness(t)
	if rec := h.do("GET", handlesPath+"/me", "", ""); rec.Code != 401 {
		t.Fatalf("signed-out me = %d", rec.Code)
	}
	if rec := h.do("DELETE", handlesPath+"/me/bind", "", ""); rec.Code != 401 {
		t.Fatalf("signed-out unbind = %d", rec.Code)
	}
	h.store.setHandle("acct-1", "alice")
	me := decodeBody[handleMeResponse](t, h.do("GET", handlesPath+"/me", "acct-1", ""))
	if me.Handle != "alice" || me.Binding != nil || me.Network != "testnet" || me.AddressHRP != "txpi" || me.SigningScheme != lotusMessageSigningScheme {
		t.Fatalf("me = %+v", me)
	}
	h.bindWallet(t, "acct-1", newTestWallet(t, h.api.network, 7))
	rec := h.do("DELETE", handlesPath+"/me/bind", "acct-1", "")
	if rec.Code != 200 || decodeBody[handleMeResponse](t, rec).Binding != nil {
		t.Fatalf("unbind = %d %s", rec.Code, rec.Body.String())
	}
	if rec := h.do("GET", handlesPath+"/alice", "", ""); rec.Code != 404 {
		t.Fatalf("unbound still resolves: %d", rec.Code)
	}
}

func TestHandleNetworkFromEnvironment(t *testing.T) {
	t.Setenv("LOTUS_CITIZENS_NETWORK", "")
	if _, err := handleNetworkFromEnvironment(); err == nil {
		t.Fatal("unset network must disable handle binding")
	}
	t.Setenv("LOTUS_CITIZENS_NETWORK", "mainnet")
	if n, err := handleNetworkFromEnvironment(); err != nil || n.HRP != "xpi" {
		t.Fatalf("mainnet = %+v %v", n, err)
	}
	t.Setenv("LOTUS_CITIZENS_NETWORK", "testnet")
	if n, err := handleNetworkFromEnvironment(); err != nil || n.HRP != "txpi" {
		t.Fatalf("testnet = %+v %v", n, err)
	}
	t.Setenv("LOTUS_CITIZENS_NETWORK", "bogus")
	if _, err := handleNetworkFromEnvironment(); err == nil {
		t.Fatal("bogus network accepted")
	}
}

func TestHandleBindingMigrationShape(t *testing.T) {
	for _, want := range []string{"citizens.handle_challenges", "citizens.handle_bindings", "UNIQUE (network, owner_pkh)",
		"drop_stale_handle_binding", "REFERENCES citizens.accounts(id) ON DELETE CASCADE"} {
		if !strings.Contains(handleBindingMigration, want) {
			t.Errorf("migration missing %q", want)
		}
	}
}

// With mainnet the default and the testnet still served, a binding made on
// the testnet stays readable everywhere, an address picks its own network, and
// a new binding without a named network goes to mainnet.
func TestHandleBindingServesMainnetAndTestnet(t *testing.T) {
	h := newHandleHarness(t)
	h.api.network, h.api.others = lotusNetworks["mainnet"], []lotusNetwork{lotusNetworks["testnet"]}
	h.store.setHandle("acct-1", "alice")
	h.store.setHandle("acct-2", "bob")
	earlier := newTestWallet(t, lotusNetworks["testnet"], 7)
	h.bindWallet(t, "acct-1", earlier)

	me := decodeBody[handleMeResponse](t, h.do("GET", handlesPath+"/me", "acct-1", ""))
	if me.Network != "mainnet" || me.AddressHRP != "xpi" || len(me.Networks) != 2 ||
		me.Networks[0] != (handleNetworkView{"mainnet", "xpi"}) || me.Networks[1] != (handleNetworkView{"testnet", "txpi"}) ||
		me.Binding == nil || me.Binding.Network != "testnet" || me.Binding.Address != earlier.address() {
		t.Fatalf("me = %+v, binding = %+v", me, me.Binding)
	}
	pkh := me.Binding.OwnerPKH
	for _, path := range []string{handlesPath + "/alice", handlesPath + "?address=" + earlier.address(), handlesPath + "?owner_pkh=" + pkh} {
		rec := h.do("GET", path, "", "")
		got := decodeBody[handlePublicResponse](t, rec)
		if rec.Code != 200 || got.Handle != "alice" || got.Network != "testnet" || got.Address != earlier.address() {
			t.Errorf("testnet binding at %s = %d %s", path, rec.Code, rec.Body.String())
		}
	}

	// The same key is a different address on mainnet, and nobody holds it there.
	mainnetTwin := newTestWallet(t, lotusNetworks["mainnet"], 7)
	if rec := h.do("GET", handlesPath+"?address="+mainnetTwin.address(), "", ""); rec.Code != 404 {
		t.Fatalf("a testnet binding answered for a mainnet address: %d", rec.Code)
	}
	if rec := h.do("GET", handlesPath+"?address="+newTestWallet(t, lotusNetworks["regtest"], 7).address(), "", ""); rec.Code != 400 {
		t.Fatalf("an address on a network that is not served = %d", rec.Code)
	}

	// A mainnet wallet signs for mainnet: its challenge names that network and
	// a signature made for the testnet chain does not prove it.
	wallet := newTestWallet(t, lotusNetworks["mainnet"], 9)
	c := h.challenge(t, "acct-2", wallet)
	if c.Network != "mainnet" || !strings.Contains(c.Message, "Network: mainnet") {
		t.Fatalf("challenge = %+v", c)
	}
	wrongChain := testWallet{key: wallet.key, network: lotusNetworks["testnet"]}
	if rec := h.bind("acct-2", c.ChallengeID, wrongChain.sign(c.Message)); rec.Code != 401 {
		t.Fatalf("a testnet signature bound a mainnet address: %d", rec.Code)
	}
	h.bindWallet(t, "acct-2", wallet)
	got := decodeBody[handlePublicResponse](t, h.do("GET", handlesPath+"/bob", "", ""))
	if got.Network != "mainnet" || got.Address != wallet.address() {
		t.Fatalf("mainnet binding = %+v", got)
	}

	// An account has one binding: a mainnet one takes the place of the testnet one.
	h.bindWallet(t, "acct-1", newTestWallet(t, lotusNetworks["mainnet"], 11))
	moved := decodeBody[handleMeResponse](t, h.do("GET", handlesPath+"/me", "acct-1", ""))
	if moved.Binding == nil || moved.Binding.Network != "mainnet" {
		t.Fatalf("rebinding on mainnet = %+v", moved.Binding)
	}
	if rec := h.do("GET", handlesPath+"?address="+earlier.address(), "", ""); rec.Code != 404 {
		t.Fatalf("the replaced testnet binding still resolves: %d", rec.Code)
	}
}
