package claims

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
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
)

const (
	// JSON wrapper around <= 16 KiB base64url blob (~22 KiB encoded) + small metadata.
	maxJSONBodyBytes       = 32 << 10
	defaultRateLimitPerMin = 20
	idRandomBytes          = 9  // 72 bits -> 12 URL-safe base64url chars
	deleteTokenRandomBytes = 32 // 256 bits
	deleteTokenHeader      = "X-Claim-Delete-Token"
)

var validIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{8,32}$`)

type HandlerConfig struct {
	Store              Store
	AllowedOrigins     []string
	TrustEdgeHeader    bool
	RateLimitPerMinute int
	Now                func() time.Time
}

type ipWindow struct {
	count int
	reset time.Time
}

type Handler struct {
	store           Store
	allowedOrigins  map[string]struct{}
	trustEdgeHeader bool
	now             func() time.Time

	rateMu    sync.Mutex
	rateLimit int
	rateState map[string]*ipWindow
}

func NewHandler(cfg HandlerConfig) *Handler {
	store := cfg.Store
	if store == nil {
		store = NewMemoryStore()
	}
	limit := cfg.RateLimitPerMinute
	if limit <= 0 {
		limit = defaultRateLimitPerMin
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
		store:           store,
		allowedOrigins:  origins,
		trustEdgeHeader: cfg.TrustEdgeHeader,
		now:             nowFn,
		rateLimit:       limit,
		rateState:       make(map[string]*ipWindow),
	}
}

// Register mounts ONLY the canonical /api/v1/claims and /api/v1/claims/{id} routes.
func (h *Handler) Register(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v1/claims", h.handleCreate)
	mux.HandleFunc("OPTIONS /api/v1/claims", h.handleOptions)
	mux.HandleFunc("GET /api/v1/claims/{id}", h.handleGet)
	mux.HandleFunc("DELETE /api/v1/claims/{id}", h.handleDelete)
	mux.HandleFunc("OPTIONS /api/v1/claims/{id}", h.handleOptions)
}

// StartPruner periodically removes expired claim envelopes in the background.
func (h *Handler) StartPruner(ctx context.Context) {
	go func() {
		ticker := time.NewTicker(15 * time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				pruneCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
				_, _ = h.store.PruneExpired(pruneCtx, h.now().Unix())
				cancel()
			}
		}
	}()
}

func (h *Handler) applyCORS(w http.ResponseWriter, r *http.Request) {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" {
		return
	}
	if _, ok := h.allowedOrigins[origin]; ok {
		w.Header().Set("Access-Control-Allow-Origin", origin)
		w.Header().Add("Vary", "Origin")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, "+deleteTokenHeader)
		w.Header().Set("Access-Control-Max-Age", "86400")
	}
}

func (h *Handler) handleOptions(w http.ResponseWriter, r *http.Request) {
	h.applyCORS(w, r)
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) clientIP(r *http.Request) string {
	if h.trustEdgeHeader {
		if ip := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); ip != "" {
			return ip
		}
		if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
			if first, _, ok := strings.Cut(xff, ","); ok {
				if trimmed := strings.TrimSpace(first); trimmed != "" {
					return trimmed
				}
			} else {
				return xff
			}
		}
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err == nil && host != "" {
		return host
	}
	return strings.TrimSpace(r.RemoteAddr)
}

func (h *Handler) allowCreate(ip string, now time.Time) bool {
	h.rateMu.Lock()
	defer h.rateMu.Unlock()

	if len(h.rateState) > 4096 {
		for k, win := range h.rateState {
			if !win.reset.After(now) {
				delete(h.rateState, k)
			}
		}
	}
	win, ok := h.rateState[ip]
	if !ok || !win.reset.After(now) {
		h.rateState[ip] = &ipWindow{count: 1, reset: now.Add(time.Minute)}
		return true
	}
	if win.count >= h.rateLimit {
		return false
	}
	win.count++
	return true
}

func decodeBase64Flexible(s string) ([]byte, error) {
	trimmed := strings.TrimSpace(s)
	if trimmed == "" {
		return nil, errors.New("empty blob")
	}
	if strings.ContainsAny(trimmed, "-_") {
		if strings.Contains(trimmed, "=") {
			return base64.URLEncoding.DecodeString(trimmed)
		}
		return base64.RawURLEncoding.DecodeString(trimmed)
	}
	if strings.Contains(trimmed, "=") {
		return base64.StdEncoding.DecodeString(trimmed)
	}
	if raw, err := base64.RawURLEncoding.DecodeString(trimmed); err == nil {
		return raw, nil
	}
	return base64.RawStdEncoding.DecodeString(trimmed)
}

type createRequest struct {
	Blob       string `json:"blob"`
	TTLSeconds int64  `json:"ttlSeconds"`
}

type createResponse struct {
	ID          string `json:"id"`
	ExpiresAt   int64  `json:"expiresAt"`
	DeleteToken string `json:"deleteToken"`
}

type getResponse struct {
	ID        string `json:"id"`
	Blob      string `json:"blob"`
	ExpiresAt int64  `json:"expiresAt"`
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

func parseTTL(ttlSeconds int64) (time.Duration, error) {
	if ttlSeconds == 0 {
		return DefaultTTL, nil
	}
	ttl := time.Duration(ttlSeconds) * time.Second
	if ttl < MinTTL || ttl > MaxTTL {
		return 0, errors.New("ttlSeconds must be between 3600 (1h) and 7776000 (90d)")
	}
	return ttl, nil
}

func randomBase64URL(n int) (string, error) {
	buf := make([]byte, n)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

func (h *Handler) handleCreate(w http.ResponseWriter, r *http.Request) {
	h.applyCORS(w, r)
	now := h.now().UTC()
	if !h.allowCreate(h.clientIP(r), now) {
		w.Header().Set("Retry-After", "60")
		writeError(w, http.StatusTooManyRequests, "rate limit exceeded")
		return
	}

	var (
		rawBlob    []byte
		ttlSeconds int64
	)

	ct := strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Type")))
	if strings.HasPrefix(ct, "application/octet-stream") {
		limited := io.LimitReader(r.Body, MaxBlobBytes+1)
		data, err := io.ReadAll(limited)
		if err != nil {
			writeError(w, http.StatusBadRequest, "failed to read request body")
			return
		}
		if len(data) > MaxBlobBytes {
			writeError(w, http.StatusRequestEntityTooLarge, "blob exceeds 16 KiB limit")
			return
		}
		if len(data) == 0 {
			writeError(w, http.StatusBadRequest, "blob is required")
			return
		}
		rawBlob = data
		if q := strings.TrimSpace(r.URL.Query().Get("ttlSeconds")); q != "" {
			parsed, err := strconv.ParseInt(q, 10, 64)
			if err != nil || parsed <= 0 {
				writeError(w, http.StatusBadRequest, "invalid ttlSeconds query parameter")
				return
			}
			ttlSeconds = parsed
		}
	} else {
		limited := io.LimitReader(r.Body, maxJSONBodyBytes+1)
		body, err := io.ReadAll(limited)
		if err != nil {
			writeError(w, http.StatusBadRequest, "failed to read request body")
			return
		}
		if len(body) > maxJSONBodyBytes {
			writeError(w, http.StatusRequestEntityTooLarge, "request body too large")
			return
		}
		var req createRequest
		if err := json.Unmarshal(body, &req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid JSON body")
			return
		}
		if req.TTLSeconds < 0 {
			writeError(w, http.StatusBadRequest, "ttlSeconds must be positive")
			return
		}
		decoded, err := decodeBase64Flexible(req.Blob)
		if err != nil || len(decoded) == 0 {
			writeError(w, http.StatusBadRequest, "blob must be non-empty base64url or base64")
			return
		}
		if len(decoded) > MaxBlobBytes {
			writeError(w, http.StatusRequestEntityTooLarge, "blob exceeds 16 KiB limit")
			return
		}
		rawBlob = decoded
		ttlSeconds = req.TTLSeconds
	}

	ttl, err := parseTTL(ttlSeconds)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	deleteToken, err := randomBase64URL(deleteTokenRandomBytes)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to generate delete token")
		return
	}
	tokenHash := sha256.Sum256([]byte(deleteToken))

	createdAt := now.Unix()
	expiresAt := now.Add(ttl).Unix()

	var id string
	for attempt := 0; attempt < 5; attempt++ {
		candidate, err := randomBase64URL(idRandomBytes)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to generate claim id")
			return
		}
		err = h.store.Put(r.Context(), candidate, rawBlob, tokenHash[:], createdAt, expiresAt)
		if errors.Is(err, ErrConflict) {
			continue
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to store claim envelope")
			return
		}
		id = candidate
		break
	}
	if id == "" {
		writeError(w, http.StatusInternalServerError, "failed to allocate unique claim id")
		return
	}

	writeJSON(w, http.StatusCreated, createResponse{
		ID:          id,
		ExpiresAt:   expiresAt,
		DeleteToken: deleteToken,
	})
}

func (h *Handler) handleGet(w http.ResponseWriter, r *http.Request) {
	h.applyCORS(w, r)
	id := strings.TrimSpace(r.PathValue("id"))
	if !validIDRe.MatchString(id) {
		writeError(w, http.StatusNotFound, "claim envelope not found")
		return
	}
	env, err := h.store.Get(r.Context(), id, h.now().UTC().Unix())
	if errors.Is(err, ErrNotFound) {
		writeError(w, http.StatusNotFound, "claim envelope not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load claim envelope")
		return
	}
	writeJSON(w, http.StatusOK, getResponse{
		ID:        env.ID,
		Blob:      base64.RawURLEncoding.EncodeToString(env.Blob),
		ExpiresAt: env.ExpiresAt,
	})
}

func (h *Handler) handleDelete(w http.ResponseWriter, r *http.Request) {
	h.applyCORS(w, r)
	id := strings.TrimSpace(r.PathValue("id"))
	if !validIDRe.MatchString(id) {
		writeError(w, http.StatusNotFound, "claim envelope not found")
		return
	}
	token := strings.TrimSpace(r.Header.Get(deleteTokenHeader))
	if token == "" {
		writeError(w, http.StatusForbidden, "missing delete token")
		return
	}
	tokenHash := sha256.Sum256([]byte(token))
	err := h.store.Delete(r.Context(), id, tokenHash[:], h.now().UTC().Unix())
	if errors.Is(err, ErrForbidden) {
		writeError(w, http.StatusForbidden, "invalid delete token")
		return
	}
	if errors.Is(err, ErrNotFound) {
		writeError(w, http.StatusNotFound, "claim envelope not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete claim envelope")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}
