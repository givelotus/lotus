package push

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	maxSubscriptionBodyBytes = 32 << 10
	maxNotifyBodyBytes       = 16 << 10
	defaultRateLimitPerMin   = 30
)

type HandlerConfig struct {
	Store                 Store
	Dispatcher            *Dispatcher
	NotifyToken           string
	AllowedOrigins        []string
	TrustEdgeHeader       bool
	AllowPrivateEndpoints bool
	SubscriptionTTL       time.Duration
	RateLimitPerMinute    int
	Now                   func() time.Time
}

type Handler struct {
	store           Store
	dispatcher      *Dispatcher
	notifyToken     string
	allowedOrigins  map[string]struct{}
	trustEdgeHeader bool
	allowPrivate    bool
	subscriptionTTL time.Duration
	now             func() time.Time

	rateMu    sync.Mutex
	rateLimit int
	rateState map[string]*ipWindow
}

type ipWindow struct {
	count int
	reset time.Time
}

func NewHandler(cfg HandlerConfig) *Handler {
	ttl := cfg.SubscriptionTTL
	if ttl <= 0 {
		ttl = DefaultSubscriptionTTL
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
		store:           cfg.Store,
		dispatcher:      cfg.Dispatcher,
		notifyToken:     strings.TrimSpace(cfg.NotifyToken),
		allowedOrigins:  origins,
		trustEdgeHeader: cfg.TrustEdgeHeader,
		allowPrivate:    cfg.AllowPrivateEndpoints,
		subscriptionTTL: ttl,
		now:             nowFn,
		rateLimit:       limit,
		rateState:       make(map[string]*ipWindow),
	}
}

func (h *Handler) Register(mux *http.ServeMux) {
	mux.HandleFunc("OPTIONS /api/push/v1/vapid-public-key", h.handleCORS)
	mux.HandleFunc("GET /api/push/v1/vapid-public-key", h.handleVAPIDPublicKey)
	mux.HandleFunc("OPTIONS /api/push/v1/subscriptions", h.handleCORS)
	mux.HandleFunc("POST /api/push/v1/subscriptions", h.handleUpsertSubscriptions)
	mux.HandleFunc("OPTIONS /api/push/v1/subscriptions/{deviceId}", h.handleCORS)
	mux.HandleFunc("DELETE /api/push/v1/subscriptions/{deviceId}", h.handleDeleteSubscription)
	mux.HandleFunc("POST /api/push/v1/notify", h.handleNotify)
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

func (h *Handler) applyCORS(w http.ResponseWriter, r *http.Request) {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" {
		return
	}
	_, allowed := h.allowedOrigins[origin]
	if !allowed && (strings.HasPrefix(origin, "chrome-extension://") ||
		strings.HasPrefix(origin, "moz-extension://") ||
		strings.HasPrefix(origin, "safari-web-extension://")) {
		allowed = true
	}
	if !allowed {
		return
	}
	w.Header().Set("Vary", "Origin")
	w.Header().Set("Access-Control-Allow-Origin", origin)
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
	w.Header().Set("Access-Control-Max-Age", "600")
}

func (h *Handler) handleCORS(w http.ResponseWriter, r *http.Request) {
	h.applyCORS(w, r)
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) allowIP(r *http.Request) bool {
	ip := h.clientIP(r)
	now := h.now()
	h.rateMu.Lock()
	defer h.rateMu.Unlock()
	win, ok := h.rateState[ip]
	if !ok || !now.Before(win.reset) {
		h.rateState[ip] = &ipWindow{count: 1, reset: now.Add(time.Minute)}
		return true
	}
	if win.count >= h.rateLimit {
		return false
	}
	win.count++
	return true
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

func (h *Handler) handleVAPIDPublicKey(w http.ResponseWriter, r *http.Request) {
	h.applyCORS(w, r)
	transports := h.dispatcher.ConfiguredTransports()
	if transports == nil {
		transports = []Transport{}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"vapidPublicKey": h.dispatcher.VAPIDPublicKey(),
		"transports":     transports,
	})
}

type upsertSubscriptionRequest struct {
	DeviceID    string    `json:"deviceId"`
	Transport   Transport `json:"transport"`
	Endpoint    string    `json:"endpoint"`
	P256DH      string    `json:"p256dh,omitempty"`
	AuthSecret  string    `json:"authSecret,omitempty"`
	APNSSandbox bool      `json:"apnsSandbox,omitempty"`
	Topics      []string  `json:"topics,omitempty"`
	GeoCell     string    `json:"geoCell,omitempty"`
}

func geoFallbackTopicHash(geoCell string) string {
	sum := sha256.Sum256([]byte("geo:" + geoCell))
	return hex.EncodeToString(sum[:])
}

func (h *Handler) handleUpsertSubscriptions(w http.ResponseWriter, r *http.Request) {
	h.applyCORS(w, r)
	if !h.allowIP(r) {
		writeError(w, http.StatusTooManyRequests, "rate limit exceeded")
		return
	}
	var req upsertSubscriptionRequest
	if err := decodeStrictJSON(r, maxSubscriptionBodyBytes, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid subscription request JSON")
		return
	}
	if err := ValidateDeviceID(req.DeviceID); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := ValidateTransport(req.Transport); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := ValidateEndpointForTransport(req.Transport, req.Endpoint, req.P256DH, req.AuthSecret, h.allowPrivate); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if req.GeoCell != "" {
		if err := ValidateGeoCell(req.GeoCell); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}

	seen := make(map[string]struct{}, len(req.Topics))
	topics := make([]string, 0, len(req.Topics))
	for _, topic := range req.Topics {
		if err := ValidateTopicHash(topic); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if _, dup := seen[topic]; dup {
			continue
		}
		seen[topic] = struct{}{}
		topics = append(topics, topic)
	}
	if len(topics) == 0 && req.GeoCell != "" {
		topics = append(topics, geoFallbackTopicHash(req.GeoCell))
	}
	if len(topics) == 0 || len(topics) > MaxTopicsPerDevice {
		writeError(w, http.StatusBadRequest, "topics must contain 1 to 64 valid topic hashes (or specify opt-in geoCell)")
		return
	}

	now := h.now()
	expiresAt := now.Add(h.subscriptionTTL)
	sub := Subscription{
		DeviceID:    req.DeviceID,
		Transport:   req.Transport,
		Endpoint:    req.Endpoint,
		P256DH:      req.P256DH,
		AuthSecret:  req.AuthSecret,
		APNSSandbox: req.APNSSandbox,
		GeoCell:     req.GeoCell,
		CreatedAt:   now,
		UpdatedAt:   now,
		ExpiresAt:   expiresAt,
	}
	if err := h.store.UpsertDevice(r.Context(), sub, topics); err != nil {
		writeError(w, http.StatusInternalServerError, "could not store push subscription")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"deviceId":  req.DeviceID,
		"topics":    len(topics),
		"expiresAt": expiresAt.Format(time.RFC3339),
	})
}

func (h *Handler) handleDeleteSubscription(w http.ResponseWriter, r *http.Request) {
	h.applyCORS(w, r)
	if !h.allowIP(r) {
		writeError(w, http.StatusTooManyRequests, "rate limit exceeded")
		return
	}
	deviceID := r.PathValue("deviceId")
	if err := ValidateDeviceID(deviceID); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	topicHash := strings.TrimSpace(r.URL.Query().Get("topicHash"))
	if topicHash != "" {
		if err := ValidateTopicHash(topicHash); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	deleted, err := h.store.DeleteDevice(r.Context(), deviceID, topicHash)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not delete push subscription")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"deleted": deleted,
	})
}

type notifyRequest struct {
	TopicHash    string        `json:"topicHash,omitempty"`
	GeoCells     []string      `json:"geoCells,omitempty"`
	Kind         NotifyKind    `json:"kind"`
	Announcement *Announcement `json:"announcement,omitempty"`
}

func (h *Handler) authorizeNotify(r *http.Request) int {
	if h.notifyToken == "" {
		return http.StatusServiceUnavailable
	}
	auth := strings.TrimSpace(r.Header.Get("Authorization"))
	const prefix = "Bearer "
	if !strings.HasPrefix(auth, prefix) {
		return http.StatusUnauthorized
	}
	provided := strings.TrimSpace(strings.TrimPrefix(auth, prefix))
	if subtle.ConstantTimeCompare([]byte(provided), []byte(h.notifyToken)) != 1 {
		return http.StatusUnauthorized
	}
	return 0
}

func (h *Handler) handleNotify(w http.ResponseWriter, r *http.Request) {
	if errStatus := h.authorizeNotify(r); errStatus != 0 {
		writeError(w, errStatus, "unauthorized")
		return
	}
	var req notifyRequest
	if err := decodeStrictJSON(r, maxNotifyBodyBytes, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid notify request JSON")
		return
	}
	if err := ValidateNotifyKind(req.Kind); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	var (
		subs []Subscription
		err  error
	)
	now := h.now()

	if req.Kind == KindEvent {
		if req.TopicHash != "" {
			writeError(w, http.StatusBadRequest, "event notifications must target geoCells, not topicHash")
			return
		}
		if len(req.GeoCells) == 0 || len(req.GeoCells) > MaxGeoCellsPerNotify {
			writeError(w, http.StatusBadRequest, "geoCells must contain 1 to 32 coarse geohash cells")
			return
		}
		seen := make(map[string]struct{}, len(req.GeoCells))
		cells := make([]string, 0, len(req.GeoCells))
		for _, c := range req.GeoCells {
			if err := ValidateGeoCell(c); err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
			if _, dup := seen[c]; dup {
				continue
			}
			seen[c] = struct{}{}
			cells = append(cells, c)
		}
		if err := ValidateAnnouncement(req.Announcement); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		subs, err = h.store.ListByGeoCells(r.Context(), cells, now)
	} else {
		// Blind payload invariant: acn / account / sync MUST NEVER carry plaintext announcements or geoCells.
		if req.Announcement != nil {
			writeError(w, http.StatusBadRequest, "announcement is only permitted for kind=event notifications")
			return
		}
		if len(req.GeoCells) > 0 {
			writeError(w, http.StatusBadRequest, "geoCells is only permitted for kind=event notifications")
			return
		}
		if err := ValidateTopicHash(req.TopicHash); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		subs, err = h.store.ListByTopic(r.Context(), req.TopicHash, now)
	}

	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not query push subscriptions")
		return
	}

	summary := h.dispatcher.FanOut(r.Context(), subs, NotifyPayload{
		Kind:         req.Kind,
		Announcement: req.Announcement,
	})
	writeJSON(w, http.StatusOK, summary)
}
