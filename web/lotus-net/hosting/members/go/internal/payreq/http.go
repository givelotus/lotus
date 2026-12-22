package payreq

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/bip340"
	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/push"
)

const (
	maxDropBodyBytes            = 16 << 10 // 16 KiB JSON wrapper around <= 8 KiB ciphertext
	maxTokenBodyBytes           = 4 << 10
	defaultRateLimitPerMin      = 30
	defaultTopicRateLimitPerMin = 5
	defaultAuthClockSkew        = 5 * time.Minute
	defaultContactTokenTTL      = 30 * 24 * time.Hour
	maxContactTokenTTL          = 365 * 24 * time.Hour
	maxContactTokensPerTopic    = 256
)

var topicHash64Re = regexp.MustCompile(`^[0-9a-f]{64}$`)

// Notifier dispatches a blind push wake-up nudge when a new opaque envelope is dropped.
type Notifier interface {
	NotifyTopic(ctx context.Context, topicHash string, kind push.NotifyKind) (push.NotifySummary, error)
}

// AddressAlerts turns transaction alerts for a Lotus address on or off for the
// inbox of pubkeyXOnly. Alerts arrive in that inbox as encrypted envelopes.
type AddressAlerts interface {
	Register(ctx context.Context, address, pubkeyXOnly string) error
	Unregister(ctx context.Context, address, pubkeyXOnly string) error
}

var (
	// ErrAlertAddress rejects an address that is malformed or on a network this
	// server does not watch.
	ErrAlertAddress = errors.New("not a Lotus address on a network this server watches")
	// ErrAlertsFull reports that no more addresses can be registered.
	ErrAlertsFull = errors.New("transaction alert registrations are full")
)

type HandlerConfig struct {
	Store    Store
	Notifier Notifier
	// AddressAlerts enables the address alert routes when set.
	AddressAlerts           AddressAlerts
	AllowedOrigins          []string
	TrustEdgeHeader         bool
	RateLimitPerMinute      int
	TopicRateLimitPerMinute int
	RequireStamp            bool
	StampVerifier           func(ctx context.Context, topicHash, stamp string) bool
	AuthClockSkew           time.Duration
	Now                     func() time.Time
}

type Handler struct {
	store           Store
	notifier        Notifier
	addressAlerts   AddressAlerts
	allowedOrigins  map[string]struct{}
	trustEdgeHeader bool
	requireStamp    bool
	stampVerifier   func(ctx context.Context, topicHash, stamp string) bool
	authClockSkew   time.Duration
	now             func() time.Time

	rateMu    sync.Mutex
	rateLimit int
	rateState map[string]*ipWindow

	topicRateMu    sync.Mutex
	topicRateLimit int
	topicRateState map[string]*ipWindow

	tokenMu       sync.RWMutex
	contactTokens map[string]map[string]time.Time // topicHash -> sha256(token) -> expiresAt
}

type ipWindow struct {
	count int
	reset time.Time
}

func NewHandler(cfg HandlerConfig) *Handler {
	limit := cfg.RateLimitPerMinute
	if limit <= 0 {
		limit = defaultRateLimitPerMin
	}
	topicLimit := cfg.TopicRateLimitPerMinute
	if topicLimit <= 0 {
		topicLimit = defaultTopicRateLimitPerMin
	}
	skew := cfg.AuthClockSkew
	if skew <= 0 {
		skew = defaultAuthClockSkew
	}
	nowFn := cfg.Now
	if nowFn == nil {
		nowFn = func() time.Time { return time.Now().UTC() }
	}
	origins := make(map[string]struct{}, len(cfg.AllowedOrigins))
	for _, o := range cfg.AllowedOrigins {
		if trimmed := strings.TrimSpace(o); trimmed != "" {
			origins[trimmed] = struct{}{}
		}
	}
	return &Handler{
		store:           cfg.Store,
		notifier:        cfg.Notifier,
		addressAlerts:   cfg.AddressAlerts,
		allowedOrigins:  origins,
		trustEdgeHeader: cfg.TrustEdgeHeader,
		requireStamp:    cfg.RequireStamp,
		stampVerifier:   cfg.StampVerifier,
		authClockSkew:   skew,
		now:             nowFn,
		rateLimit:       limit,
		rateState:       make(map[string]*ipWindow),
		topicRateLimit:  topicLimit,
		topicRateState:  make(map[string]*ipWindow),
		contactTokens:   make(map[string]map[string]time.Time),
	}
}

// Register mounts the canonical /api/v1/payreq/* routes.
func (h *Handler) Register(mux *http.ServeMux) {
	mux.HandleFunc("OPTIONS /api/v1/payreq/inbox", h.handleCORS)
	mux.HandleFunc("POST /api/v1/payreq/inbox", h.handleDrop)
	mux.HandleFunc("OPTIONS /api/v1/payreq/inbox/{topicHash}", h.handleCORS)
	mux.HandleFunc("GET /api/v1/payreq/inbox/{topicHash}", h.handlePull)
	mux.HandleFunc("OPTIONS /api/v1/payreq/inbox/{topicHash}/{id}", h.handleCORS)
	mux.HandleFunc("DELETE /api/v1/payreq/inbox/{topicHash}/{id}", h.handleDelete)
	mux.HandleFunc("OPTIONS /api/v1/payreq/tokens", h.handleCORS)
	mux.HandleFunc("POST /api/v1/payreq/tokens", h.handleIssueContactToken)
	if h.addressAlerts != nil {
		mux.HandleFunc("OPTIONS /api/v1/payreq/inbox/{topicHash}/addresses/{address}", h.handleCORS)
		mux.HandleFunc("PUT /api/v1/payreq/inbox/{topicHash}/addresses/{address}", h.handleAddressAlert)
		mux.HandleFunc("DELETE /api/v1/payreq/inbox/{topicHash}/addresses/{address}", h.handleAddressAlert)
	}
}

// handleAddressAlert turns transaction alerts for one address on (PUT) or off
// (DELETE) for the caller's inbox. Only the inbox owner can change them: the
// request carries the same signed headers as reading the inbox.
func (h *Handler) handleAddressAlert(w http.ResponseWriter, r *http.Request) {
	h.applyCORS(w, r)
	if !h.allowIP(r) {
		writeError(w, http.StatusTooManyRequests, "rate limit exceeded")
		return
	}
	topicHash := r.PathValue("topicHash")
	if !topicHash64Re.MatchString(topicHash) {
		writeError(w, http.StatusBadRequest, "topicHash must be 64 lowercase hex characters")
		return
	}
	if err := h.authenticateBIP340(r, topicHash); err != nil {
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}
	pubkey := strings.ToLower(strings.TrimSpace(r.Header.Get("X-Lotus-Pubkey")))
	apply := h.addressAlerts.Register
	if r.Method == http.MethodDelete {
		apply = h.addressAlerts.Unregister
	}
	switch err := apply(r.Context(), r.PathValue("address"), pubkey); {
	case errors.Is(err, ErrAlertAddress):
		writeError(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, ErrAlertsFull):
		writeError(w, http.StatusServiceUnavailable, err.Error())
	case err != nil:
		writeError(w, http.StatusInternalServerError, "could not update transaction alerts")
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

func (h *Handler) StartPruner(ctx context.Context) {
	if h.store == nil {
		return
	}
	go func() {
		ticker := time.NewTicker(15 * time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				pruneCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
				_, _ = h.store.PruneExpired(pruneCtx, h.now())
				cancel()
			}
		}
	}()
}

// PullAuthDigest computes sha256("lotus/payreq/v1:pull:" + topicHash + ":" + timestamp).
func PullAuthDigest(topicHash, timestamp string) [32]byte {
	return sha256.Sum256([]byte("lotus/payreq/v1:pull:" + topicHash + ":" + timestamp))
}

func (h *Handler) applyCORS(w http.ResponseWriter, r *http.Request) {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin != "" {
		if _, ok := h.allowedOrigins[origin]; ok {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Lotus-Contact-Token, X-Lotus-Stamp, X-Lotus-Pubkey, X-Lotus-Timestamp, X-Lotus-Signature")
			w.Header().Set("Access-Control-Max-Age", "600")
		}
	}
}

func (h *Handler) handleCORS(w http.ResponseWriter, r *http.Request) {
	h.applyCORS(w, r)
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) allowIP(r *http.Request) bool {
	ip := h.clientIP(r)
	now := h.now()
	h.rateMu.Lock()
	defer h.rateMu.Unlock()

	if len(h.rateState) > 4096 {
		for k, w := range h.rateState {
			if now.After(w.reset) {
				delete(h.rateState, k)
			}
		}
	}
	win, ok := h.rateState[ip]
	if !ok || now.After(win.reset) {
		h.rateState[ip] = &ipWindow{count: 1, reset: now.Add(time.Minute)}
		return true
	}
	if win.count >= h.rateLimit {
		return false
	}
	win.count++
	return true
}

func (h *Handler) allowTopicDrop(topicHash string) bool {
	now := h.now()
	h.topicRateMu.Lock()
	defer h.topicRateMu.Unlock()

	if len(h.topicRateState) > 4096 {
		for k, w := range h.topicRateState {
			if now.After(w.reset) {
				delete(h.topicRateState, k)
			}
		}
	}
	win, ok := h.topicRateState[topicHash]
	if !ok || now.After(win.reset) {
		h.topicRateState[topicHash] = &ipWindow{count: 1, reset: now.Add(time.Minute)}
		return true
	}
	if win.count >= h.topicRateLimit {
		return false
	}
	win.count++
	return true
}

func extractContactToken(r *http.Request) string {
	if tok := strings.TrimSpace(r.Header.Get("X-Lotus-Contact-Token")); tok != "" {
		return tok
	}
	auth := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(auth) > 7 && strings.EqualFold(auth[:7], "Bearer ") {
		return strings.TrimSpace(auth[7:])
	}
	return ""
}

func hashContactToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func (h *Handler) hasValidContactToken(topicHash, rawToken string, now time.Time) bool {
	if rawToken == "" {
		return false
	}
	tokenHash := hashContactToken(rawToken)
	h.tokenMu.RLock()
	defer h.tokenMu.RUnlock()
	bucket := h.contactTokens[topicHash]
	if bucket == nil {
		return false
	}
	exp, ok := bucket[tokenHash]
	return ok && exp.After(now)
}

func (h *Handler) clientIP(r *http.Request) string {
	if h.trustEdgeHeader {
		if cf := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); cf != "" {
			return cf
		}
		if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
			if first, _, ok := strings.Cut(xff, ","); ok {
				return strings.TrimSpace(first)
			}
			return xff
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func decodeStrictJSON(r *http.Request, maxBytes int64, dst any) error {
	dec := json.NewDecoder(io.LimitReader(r.Body, maxBytes+1))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return err
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		return errors.New("unexpected trailing JSON content")
	}
	return nil
}

type dropRequest struct {
	TopicHash  string `json:"topicHash"`
	Ciphertext string `json:"ciphertext"`
	TTLSeconds int64  `json:"ttlSeconds,omitempty"`
}

func (h *Handler) handleDrop(w http.ResponseWriter, r *http.Request) {
	h.applyCORS(w, r)
	if !h.allowIP(r) {
		writeError(w, http.StatusTooManyRequests, "rate limit exceeded")
		return
	}
	var req dropRequest
	if err := decodeStrictJSON(r, maxDropBodyBytes, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid inbox drop request JSON")
		return
	}
	if !topicHash64Re.MatchString(req.TopicHash) {
		writeError(w, http.StatusBadRequest, "topicHash must be 64 lowercase hex characters")
		return
	}
	if strings.TrimSpace(req.Ciphertext) == "" {
		writeError(w, http.StatusBadRequest, "ciphertext is required")
		return
	}
	raw, err := base64.StdEncoding.DecodeString(req.Ciphertext)
	if err != nil || len(raw) == 0 {
		writeError(w, http.StatusBadRequest, "ciphertext must be non-empty standard base64")
		return
	}
	if len(raw) > MaxCiphertextBytes {
		writeError(w, http.StatusRequestEntityTooLarge, "ciphertext exceeds 8 KiB limit")
		return
	}

	ttl := DefaultTTL
	if req.TTLSeconds != 0 {
		if req.TTLSeconds < int64(MinTTL/time.Second) || req.TTLSeconds > int64(MaxTTL/time.Second) {
			writeError(w, http.StatusBadRequest, "ttlSeconds must be between 60 and 2592000 seconds")
			return
		}
		ttl = time.Duration(req.TTLSeconds) * time.Second
	}

	now := h.now()
	isTrustedContact := h.hasValidContactToken(req.TopicHash, extractContactToken(r), now)

	// Strangers (without a recipient-issued contactToken) are subject to the
	// optional stamp gate and strict per-topicHash drop rate ceiling.
	if !isTrustedContact {
		if h.requireStamp {
			stamp := strings.TrimSpace(r.Header.Get("X-Lotus-Stamp"))
			valid := stamp != ""
			if valid && h.stampVerifier != nil {
				valid = h.stampVerifier(r.Context(), req.TopicHash, stamp)
			}
			if !valid {
				writeError(w, http.StatusPaymentRequired, "valid stamp or contactToken required")
				return
			}
		}
		if !h.allowTopicDrop(req.TopicHash) {
			writeError(w, http.StatusTooManyRequests, "recipient inbox drop rate limit exceeded")
			return
		}
	}

	item, err := h.store.Put(r.Context(), req.TopicHash, raw, ttl, now)
	if err != nil {
		if errors.Is(err, ErrTopicFull) {
			writeError(w, http.StatusTooManyRequests, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, "could not store inbox envelope")
		return
	}

	// Trigger a strictly blind push wake-up nudge to all registered devices for this topic.
	// Never fires if the drop was rate-limited, stamp-rejected, or rejected on full inbox.
	if h.notifier != nil {
		_, _ = h.notifier.NotifyTopic(r.Context(), req.TopicHash, push.KindPayReq)
	}

	writeJSON(w, http.StatusCreated, map[string]any{
		"id":        item.ID,
		"expiresAt": item.ExpiresAt.Format(time.RFC3339),
	})
}

type issueTokenRequest struct {
	TopicHash  string `json:"topicHash"`
	TTLSeconds int64  `json:"ttlSeconds,omitempty"`
}

func (h *Handler) handleIssueContactToken(w http.ResponseWriter, r *http.Request) {
	h.applyCORS(w, r)
	if !h.allowIP(r) {
		writeError(w, http.StatusTooManyRequests, "rate limit exceeded")
		return
	}
	var req issueTokenRequest
	if err := decodeStrictJSON(r, maxTokenBodyBytes, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid contact token request JSON")
		return
	}
	if !topicHash64Re.MatchString(req.TopicHash) {
		writeError(w, http.StatusBadRequest, "topicHash must be 64 lowercase hex characters")
		return
	}
	if err := h.authenticateBIP340(r, req.TopicHash); err != nil {
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}

	ttl := defaultContactTokenTTL
	if req.TTLSeconds != 0 {
		if req.TTLSeconds < int64(MinTTL/time.Second) || req.TTLSeconds > int64(maxContactTokenTTL/time.Second) {
			writeError(w, http.StatusBadRequest, "ttlSeconds must be between 60 and 31536000 seconds")
			return
		}
		ttl = time.Duration(req.TTLSeconds) * time.Second
	}

	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		writeError(w, http.StatusInternalServerError, "could not generate contact token")
		return
	}
	token := hex.EncodeToString(raw[:])
	tokenHash := hashContactToken(token)
	now := h.now()
	expiresAt := now.Add(ttl)

	h.tokenMu.Lock()
	bucket := h.contactTokens[req.TopicHash]
	if bucket == nil {
		bucket = make(map[string]time.Time)
		h.contactTokens[req.TopicHash] = bucket
	}
	for k, exp := range bucket {
		if !exp.After(now) {
			delete(bucket, k)
		}
	}
	if len(bucket) >= maxContactTokensPerTopic {
		h.tokenMu.Unlock()
		writeError(w, http.StatusTooManyRequests, "maximum active contact tokens reached for topic")
		return
	}
	bucket[tokenHash] = expiresAt
	h.tokenMu.Unlock()

	writeJSON(w, http.StatusCreated, map[string]any{
		"contactToken": token,
		"topicHash":    req.TopicHash,
		"expiresAt":    expiresAt.Format(time.RFC3339),
	})
}

func (h *Handler) authenticateBIP340(r *http.Request, topicHash string) error {
	pubkeyHex := strings.ToLower(strings.TrimSpace(r.Header.Get("X-Lotus-Pubkey")))
	tsRaw := strings.TrimSpace(r.Header.Get("X-Lotus-Timestamp"))
	sigHex := strings.ToLower(strings.TrimSpace(r.Header.Get("X-Lotus-Signature")))

	if pubkeyHex == "" || tsRaw == "" || sigHex == "" {
		return errors.New("missing BIP-340 authentication headers")
	}
	if !bip340.ValidXOnlyPubkeyHex(pubkeyHex) {
		return errors.New("invalid X-Lotus-Pubkey")
	}
	ts, err := strconv.ParseInt(tsRaw, 10, 64)
	if err != nil {
		return errors.New("invalid X-Lotus-Timestamp")
	}
	nowUnix := h.now().Unix()
	skewSec := int64(h.authClockSkew / time.Second)
	diff := nowUnix - ts
	if diff < 0 {
		diff = -diff
	}
	if diff > skewSec {
		return errors.New("authentication timestamp outside allowed clock skew window")
	}

	expectedTopic := bip340.TopicHash("payreq", pubkeyHex)
	if topicHash != expectedTopic {
		return errors.New("topicHash does not match X-Lotus-Pubkey")
	}

	digest := PullAuthDigest(topicHash, tsRaw)
	if !bip340.VerifyHex(pubkeyHex, digest, sigHex) {
		return errors.New("invalid BIP-340 signature")
	}
	return nil
}

func (h *Handler) handlePull(w http.ResponseWriter, r *http.Request) {
	h.applyCORS(w, r)
	topicHash := r.PathValue("topicHash")
	if !topicHash64Re.MatchString(topicHash) {
		writeError(w, http.StatusBadRequest, "topicHash must be 64 lowercase hex characters")
		return
	}
	if err := h.authenticateBIP340(r, topicHash); err != nil {
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}
	items, err := h.store.ListByTopic(r.Context(), topicHash, h.now())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not read inbox")
		return
	}
	if items == nil {
		items = []Item{}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"topicHash": topicHash,
		"items":     items,
	})
}

func (h *Handler) handleDelete(w http.ResponseWriter, r *http.Request) {
	h.applyCORS(w, r)
	topicHash := r.PathValue("topicHash")
	id := strings.TrimSpace(r.PathValue("id"))
	if !topicHash64Re.MatchString(topicHash) || id == "" {
		writeError(w, http.StatusBadRequest, "valid topicHash and id are required")
		return
	}
	if err := h.authenticateBIP340(r, topicHash); err != nil {
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}
	deleted, err := h.store.Delete(r.Context(), topicHash, id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not delete inbox item")
		return
	}
	if !deleted {
		writeError(w, http.StatusNotFound, ErrNotFound.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"deleted": true,
		"id":      id,
	})
}
