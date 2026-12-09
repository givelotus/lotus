package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	pairDefaultTTL                   = 2 * time.Minute
	pairDefaultMaxSessions           = 2000
	pairDefaultMaxMessagesPerSession = 16
	pairDefaultMaxBodyBytes          = 64 << 10
	pairDefaultRateLimitPerMinute    = 60
	pairDefaultRateLimitBurst        = 20
	pairDefaultSweepInterval         = 30 * time.Second
)

var defaultPairingAllowedOrigins = []string{
	"https://wallet.lotus.net",
	"https://lotus.net",
}

type pairBouncerConfig struct {
	TTL                   time.Duration
	MaxSessions           int
	MaxMessagesPerSession int
	MaxBodyBytes          int64
	RateLimitPerMinute    int
	RateLimitBurst        int
	SweepInterval         time.Duration
	AllowedOrigins        []string
	AllowAllOrigins       bool
	TrustClientIPHeader   bool
	Now                   func() time.Time
}

type pairMessage struct {
	Seq      int             `json:"seq"`
	Role     string          `json:"role"`
	Kind     string          `json:"kind"`
	Envelope json.RawMessage `json:"envelope"`
}

type pairPostRequest struct {
	Role     string          `json:"role"`
	Kind     string          `json:"kind"`
	Envelope json.RawMessage `json:"envelope"`
}

type pairSession struct {
	createdAt time.Time
	expiresAt time.Time
	nextSeq   int
	messages  []pairMessage
}

type pairRateBucket struct {
	tokens     float64
	lastRefill time.Time
}

// pairBouncer is a blind, ephemeral, in-memory rendezvous relay for
// cross-device pairing. It stores only opaque ciphertext envelopes with a
// strict TTL and requires zero database state.
type pairBouncer struct {
	cfg            pairBouncerConfig
	allowedOrigins map[string]struct{}

	mu       sync.Mutex
	sessions map[string]*pairSession
	buckets  map[string]*pairRateBucket
}

func pairBouncerFromEnvironment(trustEdgeHeader bool) *pairBouncer {
	cfg := pairBouncerConfig{
		TrustClientIPHeader: trustEdgeHeader,
	}
	if raw := strings.TrimSpace(os.Getenv("LOTUS_PAIRING_ALLOWED_ORIGINS")); raw != "" {
		for part := range strings.SplitSeq(raw, ",") {
			origin := strings.TrimSpace(part)
			if origin == "" {
				continue
			}
			if origin == "*" {
				cfg.AllowAllOrigins = true
				continue
			}
			cfg.AllowedOrigins = append(cfg.AllowedOrigins, origin)
		}
	}
	return newPairBouncer(cfg)
}

func newPairBouncer(cfg pairBouncerConfig) *pairBouncer {
	if cfg.TTL <= 0 {
		cfg.TTL = pairDefaultTTL
	}
	if cfg.MaxSessions <= 0 {
		cfg.MaxSessions = pairDefaultMaxSessions
	}
	if cfg.MaxMessagesPerSession <= 0 {
		cfg.MaxMessagesPerSession = pairDefaultMaxMessagesPerSession
	}
	if cfg.MaxBodyBytes <= 0 {
		cfg.MaxBodyBytes = pairDefaultMaxBodyBytes
	}
	if cfg.RateLimitPerMinute <= 0 {
		cfg.RateLimitPerMinute = pairDefaultRateLimitPerMinute
	}
	if cfg.RateLimitBurst <= 0 {
		cfg.RateLimitBurst = pairDefaultRateLimitBurst
	}
	if cfg.SweepInterval <= 0 {
		cfg.SweepInterval = pairDefaultSweepInterval
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}

	allowed := make(map[string]struct{}, len(defaultPairingAllowedOrigins)+len(cfg.AllowedOrigins))
	for _, origin := range defaultPairingAllowedOrigins {
		allowed[origin] = struct{}{}
	}
	for _, origin := range cfg.AllowedOrigins {
		allowed[origin] = struct{}{}
	}

	return &pairBouncer{
		cfg:            cfg,
		allowedOrigins: allowed,
		sessions:       make(map[string]*pairSession),
		buckets:        make(map[string]*pairRateBucket),
	}
}

func (b *pairBouncer) startCleanup(ctx context.Context) {
	ticker := time.NewTicker(b.cfg.SweepInterval)
	go func() {
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				b.pruneExpired()
			}
		}
	}()
}

func (b *pairBouncer) pruneExpired() {
	now := b.cfg.Now()
	b.mu.Lock()
	defer b.mu.Unlock()
	b.pruneExpiredLocked(now)
}

func (b *pairBouncer) pruneExpiredLocked(now time.Time) {
	for id, session := range b.sessions {
		if !now.Before(session.expiresAt) {
			delete(b.sessions, id)
		}
	}
	staleCutoff := now.Add(-5 * time.Minute)
	for ip, bucket := range b.buckets {
		if bucket.lastRefill.Before(staleCutoff) {
			delete(b.buckets, ip)
		}
	}
}

func (b *pairBouncer) register(mux *http.ServeMux) {
	// RelayPairingClient-compatible /api/v1/pair/sessions endpoints
	mux.HandleFunc("OPTIONS /api/v1/pair/sessions", b.handleOptions)
	mux.HandleFunc("POST /api/v1/pair/sessions", b.handleCreateSession)
	mux.HandleFunc("OPTIONS /api/v1/pair/sessions/{sessionId}", b.handleOptions)
	mux.HandleFunc("DELETE /api/v1/pair/sessions/{sessionId}", b.handleDeleteSession)
	mux.HandleFunc("OPTIONS /api/v1/pair/sessions/{sessionId}/messages", b.handleOptions)
	mux.HandleFunc("POST /api/v1/pair/sessions/{sessionId}/messages", b.handlePostSessionMessage)
	mux.HandleFunc("GET /api/v1/pair/sessions/{sessionId}/messages", b.handleGetMessages)

	// Direct /api/v1/pair/{sessionId} endpoints
	mux.HandleFunc("OPTIONS /api/v1/pair/{sessionId}", b.handleOptions)
	mux.HandleFunc("POST /api/v1/pair/{sessionId}", b.handlePostDirectMessage)
	mux.HandleFunc("GET /api/v1/pair/{sessionId}", b.handleGetMessages)
	mux.HandleFunc("DELETE /api/v1/pair/{sessionId}", b.handleDeleteSession)
}

func (b *pairBouncer) originAllowed(origin string) bool {
	if origin == "" {
		return false
	}
	if b.cfg.AllowAllOrigins {
		return isWellFormedOrigin(origin)
	}
	if _, ok := b.allowedOrigins[origin]; ok {
		return true
	}
	return isExtensionOrigin(origin)
}

func isWellFormedOrigin(origin string) bool {
	if strings.ContainsAny(origin, " \t\r\n") {
		return false
	}
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || u.User != nil {
		return false
	}
	return u.Scheme == "https" || u.Scheme == "http" || isExtensionScheme(u.Scheme)
}

func isExtensionScheme(scheme string) bool {
	return scheme == "chrome-extension" || scheme == "moz-extension" || scheme == "safari-web-extension"
}

func isExtensionOrigin(origin string) bool {
	if strings.ContainsAny(origin, " \t\r\n") {
		return false
	}
	u, err := url.Parse(origin)
	if err != nil || !isExtensionScheme(u.Scheme) || u.Host == "" || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || u.User != nil {
		return false
	}
	return origin == u.Scheme+"://"+u.Host
}

func (b *pairBouncer) applyHeaders(w http.ResponseWriter, r *http.Request) bool {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Add("Vary", "Origin")

	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	if !b.originAllowed(origin) {
		return false
	}
	w.Header().Set("Access-Control-Allow-Origin", origin)
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Accept")
	w.Header().Set("Access-Control-Max-Age", "600")
	return true
}

func (b *pairBouncer) handleOptions(w http.ResponseWriter, r *http.Request) {
	if !b.applyHeaders(w, r) {
		writePairJSONError(w, http.StatusForbidden, "origin not allowed")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (b *pairBouncer) clientIP(r *http.Request) string {
	if b.cfg.TrustClientIPHeader {
		if raw := strings.TrimSpace(r.Header.Get(hostedVisitorHeader)); raw != "" {
			if addr, err := netip.ParseAddr(raw); err == nil && addr.Zone() == "" {
				return addr.Unmap().String()
			}
		}
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err != nil {
		host = strings.TrimSpace(r.RemoteAddr)
	}
	if addr, err := netip.ParseAddr(host); err == nil {
		return addr.Unmap().String()
	}
	if host == "" {
		return "unknown"
	}
	return host
}

func (b *pairBouncer) allowRateLocked(ip string, now time.Time) bool {
	bucket, ok := b.buckets[ip]
	if !ok {
		b.buckets[ip] = &pairRateBucket{
			tokens:     float64(b.cfg.RateLimitBurst - 1),
			lastRefill: now,
		}
		return true
	}
	elapsed := now.Sub(bucket.lastRefill).Seconds()
	if elapsed > 0 {
		refill := elapsed * (float64(b.cfg.RateLimitPerMinute) / 60.0)
		bucket.tokens = min(float64(b.cfg.RateLimitBurst), bucket.tokens+refill)
		bucket.lastRefill = now
	}
	if bucket.tokens < 1.0 {
		return false
	}
	bucket.tokens -= 1.0
	return true
}

func (b *pairBouncer) checkOriginAndRate(w http.ResponseWriter, r *http.Request) bool {
	if !b.applyHeaders(w, r) {
		writePairJSONError(w, http.StatusForbidden, "origin not allowed")
		return false
	}
	now := b.cfg.Now()
	ip := b.clientIP(r)
	b.mu.Lock()
	b.pruneExpiredLocked(now)
	allowed := b.allowRateLocked(ip, now)
	b.mu.Unlock()
	if !allowed {
		w.Header().Set("Retry-After", "5")
		writePairJSONError(w, http.StatusTooManyRequests, "pairing rate limit exceeded")
		return false
	}
	return true
}

func isValidPairSessionID(id string) bool {
	if len(id) != 32 {
		return false
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

func isValidPairRole(role string) bool {
	return role == "sender" || role == "receiver"
}

func isValidPairKind(kind string) bool {
	switch kind {
	case "pair-hello", "hello-reply", "pair-confirm", "confirm-reply":
		return true
	default:
		return false
	}
}

func (b *pairBouncer) handleCreateSession(w http.ResponseWriter, r *http.Request) {
	if !b.checkOriginAndRate(w, r) {
		return
	}
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		writePairJSONError(w, http.StatusInternalServerError, "could not generate pairing session")
		return
	}
	sessionID := hex.EncodeToString(raw[:])
	now := b.cfg.Now()

	b.mu.Lock()
	b.pruneExpiredLocked(now)
	if len(b.sessions) >= b.cfg.MaxSessions {
		b.mu.Unlock()
		w.Header().Set("Retry-After", "10")
		writePairJSONError(w, http.StatusTooManyRequests, "pairing bouncer is at capacity")
		return
	}
	b.sessions[sessionID] = &pairSession{
		createdAt: now,
		expiresAt: now.Add(b.cfg.TTL),
	}
	b.mu.Unlock()

	writePairJSON(w, http.StatusCreated, map[string]any{
		"session_id":      sessionID,
		"expires_in_secs": int(b.cfg.TTL.Seconds()),
	})
}

func (b *pairBouncer) handlePostDirectMessage(w http.ResponseWriter, r *http.Request) {
	b.postMessage(w, r, true)
}

func (b *pairBouncer) handlePostSessionMessage(w http.ResponseWriter, r *http.Request) {
	b.postMessage(w, r, false)
}

func (b *pairBouncer) postMessage(w http.ResponseWriter, r *http.Request, autoCreate bool) {
	if !b.checkOriginAndRate(w, r) {
		return
	}
	sessionID := r.PathValue("sessionId")
	if !isValidPairSessionID(sessionID) {
		writePairJSONError(w, http.StatusBadRequest, "invalid pairing session id")
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, b.cfg.MaxBodyBytes)
	bodyBytes, err := io.ReadAll(r.Body)
	if err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writePairJSONError(w, http.StatusRequestEntityTooLarge, "pairing envelope exceeds maximum size")
			return
		}
		writePairJSONError(w, http.StatusBadRequest, "could not read pairing payload")
		return
	}

	var req pairPostRequest
	dec := json.NewDecoder(bytes.NewReader(bodyBytes))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writePairJSONError(w, http.StatusBadRequest, "invalid pairing JSON payload")
		return
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		writePairJSONError(w, http.StatusBadRequest, "unexpected trailing data in pairing payload")
		return
	}
	if !isValidPairRole(req.Role) {
		writePairJSONError(w, http.StatusBadRequest, "invalid pairing role")
		return
	}
	if !isValidPairKind(req.Kind) {
		writePairJSONError(w, http.StatusBadRequest, "invalid pairing message kind")
		return
	}
	trimmedEnvelope := bytes.TrimSpace(req.Envelope)
	if len(trimmedEnvelope) == 0 || bytes.Equal(trimmedEnvelope, []byte("null")) {
		writePairJSONError(w, http.StatusBadRequest, "pairing envelope is required")
		return
	}

	now := b.cfg.Now()
	b.mu.Lock()
	b.pruneExpiredLocked(now)
	session, ok := b.sessions[sessionID]
	if !ok {
		if !autoCreate {
			b.mu.Unlock()
			writePairJSONError(w, http.StatusNotFound, "pairing session not found or expired")
			return
		}
		if len(b.sessions) >= b.cfg.MaxSessions {
			b.mu.Unlock()
			w.Header().Set("Retry-After", "10")
			writePairJSONError(w, http.StatusTooManyRequests, "pairing bouncer is at capacity")
			return
		}
		session = &pairSession{
			createdAt: now,
			expiresAt: now.Add(b.cfg.TTL),
		}
		b.sessions[sessionID] = session
	}
	if len(session.messages) >= b.cfg.MaxMessagesPerSession {
		b.mu.Unlock()
		writePairJSONError(w, http.StatusTooManyRequests, "pairing session message limit reached")
		return
	}
	session.nextSeq++
	msg := pairMessage{
		Seq:      session.nextSeq,
		Role:     req.Role,
		Kind:     req.Kind,
		Envelope: append(json.RawMessage(nil), trimmedEnvelope...),
	}
	session.messages = append(session.messages, msg)
	b.mu.Unlock()

	writePairJSON(w, http.StatusCreated, msg)
}

func (b *pairBouncer) handleGetMessages(w http.ResponseWriter, r *http.Request) {
	if !b.checkOriginAndRate(w, r) {
		return
	}
	sessionID := r.PathValue("sessionId")
	if !isValidPairSessionID(sessionID) {
		writePairJSONError(w, http.StatusBadRequest, "invalid pairing session id")
		return
	}

	after := 0
	if rawAfter := r.URL.Query().Get("after"); rawAfter != "" {
		parsed, err := strconv.Atoi(rawAfter)
		if err != nil || parsed < 0 {
			writePairJSONError(w, http.StatusBadRequest, "invalid after cursor")
			return
		}
		after = parsed
	}

	callerRole := r.URL.Query().Get("role")
	if callerRole != "" && !isValidPairRole(callerRole) {
		writePairJSONError(w, http.StatusBadRequest, "invalid pairing role filter")
		return
	}

	now := b.cfg.Now()
	b.mu.Lock()
	b.pruneExpiredLocked(now)
	session, ok := b.sessions[sessionID]
	if !ok {
		b.mu.Unlock()
		writePairJSONError(w, http.StatusNotFound, "pairing session not found or expired")
		return
	}
	filtered := make([]pairMessage, 0, len(session.messages))
	for _, msg := range session.messages {
		if msg.Seq <= after {
			continue
		}
		if callerRole != "" && msg.Role == callerRole {
			continue
		}
		filtered = append(filtered, msg)
	}
	b.mu.Unlock()

	writePairJSON(w, http.StatusOK, map[string]any{
		"messages": filtered,
	})
}

func (b *pairBouncer) handleDeleteSession(w http.ResponseWriter, r *http.Request) {
	if !b.checkOriginAndRate(w, r) {
		return
	}
	sessionID := r.PathValue("sessionId")
	if !isValidPairSessionID(sessionID) {
		writePairJSONError(w, http.StatusBadRequest, "invalid pairing session id")
		return
	}
	b.mu.Lock()
	delete(b.sessions, sessionID)
	b.mu.Unlock()
	w.WriteHeader(http.StatusNoContent)
}

func writePairJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writePairJSONError(w http.ResponseWriter, status int, message string) {
	writePairJSON(w, status, map[string]string{"error": message})
}
