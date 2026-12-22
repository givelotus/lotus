package server

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"sync"
	"time"
)

const (
	// DefaultPairingTTL is the ephemeral in-memory pairing session lifetime (2 minutes).
	DefaultPairingTTL = 2 * time.Minute
	// DefaultMaxPairingSessions caps concurrent active pairing sessions in memory.
	DefaultMaxPairingSessions = 256
	// DefaultMaxPairingMessageBytes strictly caps each handshake frame body (32 KiB).
	DefaultMaxPairingMessageBytes int64 = 32 * 1024
	// DefaultMaxPairingMessagesPerSession caps queued frames per session.
	DefaultMaxPairingMessagesPerSession = 16
	// DefaultPairingCreateRate and Burst bound session creations per client IP.
	DefaultPairingCreateRate  float64 = 20.0 / 60.0
	DefaultPairingCreateBurst float64 = 20
	// DefaultPairingOpRate and Burst bound message POST/GET/DELETE per client IP.
	DefaultPairingOpRate  float64 = 180.0 / 60.0
	DefaultPairingOpBurst float64 = 60

	pairingSessionIDBytes  = 16
	pairingSessionIDHexLen = pairingSessionIDBytes * 2
)

// PairingConfig configures the memory-only ephemeral pairing rendezvous store.
type PairingConfig struct {
	TTL                   time.Duration
	MaxSessions           int
	MaxMessageBytes       int64
	MaxMessagesPerSession int
	CreateRate            float64
	CreateBurst           float64
	OpRate                float64
	OpBurst               float64
}

// DefaultPairingConfig returns hardened production defaults matching the
// open-protocol /api/v1/pairing/sessions wire specification.
func DefaultPairingConfig() PairingConfig {
	return PairingConfig{
		TTL:                   DefaultPairingTTL,
		MaxSessions:           DefaultMaxPairingSessions,
		MaxMessageBytes:       DefaultMaxPairingMessageBytes,
		MaxMessagesPerSession: DefaultMaxPairingMessagesPerSession,
		CreateRate:            DefaultPairingCreateRate,
		CreateBurst:           DefaultPairingCreateBurst,
		OpRate:                DefaultPairingOpRate,
		OpBurst:               DefaultPairingOpBurst,
	}
}

type pairingMessage struct {
	Seq      uint64          `json:"seq"`
	Role     string          `json:"role"`
	Kind     string          `json:"kind"`
	Envelope json.RawMessage `json:"envelope"`
}

type pairingSession struct {
	expiresAt time.Time
	nextSeq   uint64
	messages  []pairingMessage
}

// PairingRendezvous is a concurrency-safe, memory-only zero-knowledge encrypted
// relay-bounce store for cross-device QR + PIN account pairing.
//
// Security invariants:
//   - Zero disk or database persistence; all state lives in process memory only.
//   - Bounded TTL, bounded active session cap, bounded per-session frame cap,
//     and bounded 32 KiB per-message body limit.
//   - Zero plaintext inspection of opaque envelopes; payloads, PINs, and
//     session IDs are never logged.
type PairingRendezvous struct {
	cfg           PairingConfig
	now           func() time.Time
	createLimiter *RateLimiter
	opLimiter     *RateLimiter

	mu       sync.Mutex
	sessions map[string]*pairingSession
}

// NewPairingRendezvous constructs a new memory-only PairingRendezvous.
func NewPairingRendezvous(cfg PairingConfig, now func() time.Time) *PairingRendezvous {
	if now == nil {
		now = time.Now
	}
	if cfg.TTL <= 0 {
		cfg.TTL = DefaultPairingTTL
	}
	if cfg.MaxSessions <= 0 {
		cfg.MaxSessions = DefaultMaxPairingSessions
	}
	if cfg.MaxMessageBytes <= 0 {
		cfg.MaxMessageBytes = DefaultMaxPairingMessageBytes
	}
	if cfg.MaxMessagesPerSession <= 0 {
		cfg.MaxMessagesPerSession = DefaultMaxPairingMessagesPerSession
	}
	if cfg.CreateRate <= 0 {
		cfg.CreateRate = DefaultPairingCreateRate
	}
	if cfg.CreateBurst < 1 {
		cfg.CreateBurst = DefaultPairingCreateBurst
	}
	if cfg.OpRate <= 0 {
		cfg.OpRate = DefaultPairingOpRate
	}
	if cfg.OpBurst < 1 {
		cfg.OpBurst = DefaultPairingOpBurst
	}
	return &PairingRendezvous{
		cfg:           cfg,
		now:           now,
		createLimiter: NewRateLimiter(cfg.CreateRate, cfg.CreateBurst, now),
		opLimiter:     NewRateLimiter(cfg.OpRate, cfg.OpBurst, now),
		sessions:      make(map[string]*pairingSession),
	}
}

func isValidPairingSessionID(id string) bool {
	if len(id) != pairingSessionIDHexLen {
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

func isValidPairingRole(role string) bool {
	return role == "sender" || role == "receiver"
}

func isAllowedPairingRoleKind(role, kind string) bool {
	switch role {
	case "receiver":
		return kind == "pair-hello" || kind == "pair-confirm"
	case "sender":
		return kind == "hello-reply" || kind == "confirm-reply"
	default:
		return false
	}
}

func (p *PairingRendezvous) purgeExpiredLocked(now time.Time) {
	for id, sess := range p.sessions {
		if !sess.expiresAt.After(now) {
			delete(p.sessions, id)
		}
	}
}

func writePairingJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Referrer-Policy", "no-referrer")
	writeJSON(w, status, value)
}

func (p *PairingRendezvous) register(mux *http.ServeMux) {
	mux.Handle("POST /api/v1/pairing/sessions", p.createLimiter.Middleware(http.HandlerFunc(p.handleCreateSession)))
	mux.Handle("POST /api/v1/pairing/sessions/{session_id}/messages", p.opLimiter.Middleware(http.HandlerFunc(p.handlePostMessage)))
	mux.Handle("GET /api/v1/pairing/sessions/{session_id}/messages", p.opLimiter.Middleware(http.HandlerFunc(p.handlePollMessages)))
	mux.Handle("DELETE /api/v1/pairing/sessions/{session_id}", p.opLimiter.Middleware(http.HandlerFunc(p.handleDeleteSession)))
}

func (p *PairingRendezvous) handleCreateSession(w http.ResponseWriter, _ *http.Request) {
	now := p.now().UTC()

	p.mu.Lock()
	p.purgeExpiredLocked(now)
	if len(p.sessions) >= p.cfg.MaxSessions {
		p.mu.Unlock()
		writePairingJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "pairing capacity reached"})
		return
	}

	var raw [pairingSessionIDBytes]byte
	if _, err := rand.Read(raw[:]); err != nil {
		p.mu.Unlock()
		writePairingJSON(w, http.StatusInternalServerError, map[string]string{"error": "unable to create pairing session"})
		return
	}
	sessionID := hex.EncodeToString(raw[:])
	p.sessions[sessionID] = &pairingSession{
		expiresAt: now.Add(p.cfg.TTL),
		nextSeq:   1,
	}
	p.mu.Unlock()

	writePairingJSON(w, http.StatusCreated, map[string]any{
		"session_id":      sessionID,
		"expires_in_secs": int64(p.cfg.TTL.Seconds()),
	})
}

func (p *PairingRendezvous) handlePostMessage(w http.ResponseWriter, r *http.Request) {
	sessionID := r.PathValue("session_id")
	if !isValidPairingSessionID(sessionID) {
		writePairingJSON(w, http.StatusNotFound, map[string]string{"error": "pairing session not found"})
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, p.cfg.MaxMessageBytes)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()

	var req struct {
		Role     string          `json:"role"`
		Kind     string          `json:"kind"`
		Envelope json.RawMessage `json:"envelope"`
	}
	if err := dec.Decode(&req); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writePairingJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "pairing message too large"})
			return
		}
		writePairingJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid pairing message payload"})
		return
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		writePairingJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid pairing message payload"})
		return
	}
	if !isAllowedPairingRoleKind(req.Role, req.Kind) || len(req.Envelope) == 0 {
		writePairingJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid role, kind, or envelope"})
		return
	}

	// Copy envelope bytes so stored payload is decoupled from decoder buffers.
	envCopy := make(json.RawMessage, len(req.Envelope))
	copy(envCopy, req.Envelope)

	now := p.now().UTC()
	p.mu.Lock()
	p.purgeExpiredLocked(now)
	sess, ok := p.sessions[sessionID]
	if !ok {
		p.mu.Unlock()
		writePairingJSON(w, http.StatusNotFound, map[string]string{"error": "pairing session not found"})
		return
	}
	if len(sess.messages) >= p.cfg.MaxMessagesPerSession {
		p.mu.Unlock()
		writePairingJSON(w, http.StatusTooManyRequests, map[string]string{"error": "pairing session message limit reached"})
		return
	}
	seq := sess.nextSeq
	sess.nextSeq++
	sess.messages = append(sess.messages, pairingMessage{
		Seq:      seq,
		Role:     req.Role,
		Kind:     req.Kind,
		Envelope: envCopy,
	})
	p.mu.Unlock()

	writePairingJSON(w, http.StatusCreated, map[string]any{"seq": seq})
}

func (p *PairingRendezvous) handlePollMessages(w http.ResponseWriter, r *http.Request) {
	sessionID := r.PathValue("session_id")
	if !isValidPairingSessionID(sessionID) {
		writePairingJSON(w, http.StatusNotFound, map[string]string{"error": "pairing session not found"})
		return
	}
	role := r.URL.Query().Get("role")
	if !isValidPairingRole(role) {
		writePairingJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid role parameter"})
		return
	}
	var after uint64
	if rawAfter := r.URL.Query().Get("after"); rawAfter != "" {
		parsed, err := strconv.ParseUint(rawAfter, 10, 64)
		if err != nil {
			writePairingJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid after parameter"})
			return
		}
		after = parsed
	}

	now := p.now().UTC()
	p.mu.Lock()
	p.purgeExpiredLocked(now)
	sess, ok := p.sessions[sessionID]
	if !ok {
		p.mu.Unlock()
		writePairingJSON(w, http.StatusNotFound, map[string]string{"error": "pairing session not found"})
		return
	}
	out := make([]pairingMessage, 0)
	for _, msg := range sess.messages {
		if msg.Role != role && msg.Seq > after {
			out = append(out, msg)
		}
	}
	p.mu.Unlock()

	writePairingJSON(w, http.StatusOK, map[string]any{"messages": out})
}

func (p *PairingRendezvous) handleDeleteSession(w http.ResponseWriter, r *http.Request) {
	sessionID := r.PathValue("session_id")
	if !isValidPairingSessionID(sessionID) {
		writePairingJSON(w, http.StatusNotFound, map[string]string{"error": "pairing session not found"})
		return
	}

	now := p.now().UTC()
	p.mu.Lock()
	p.purgeExpiredLocked(now)
	_, existed := p.sessions[sessionID]
	delete(p.sessions, sessionID)
	p.mu.Unlock()

	if !existed {
		writePairingJSON(w, http.StatusNotFound, map[string]string{"error": "pairing session not found"})
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusNoContent)
}
