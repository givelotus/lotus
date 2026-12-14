package push

import (
	"context"
	"crypto/rand"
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

	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/bip340"
)

const (
	maxSubscriptionBodyBytes = 32 << 10
	maxNotifyBodyBytes       = 16 << 10
	defaultRateLimitPerMin   = 30
	defaultChallengeTTL      = 5 * time.Minute
	maxActiveChallenges      = 10000
)

type HandlerConfig struct {
	Store                 Store
	Dispatcher            *Dispatcher
	FortuneScheduler      FortuneScheduler
	NotifyToken           string
	AllowedOrigins        []string
	TrustEdgeHeader       bool
	AllowPrivateEndpoints bool
	SubscriptionTTL       time.Duration
	ChallengeTTL          time.Duration
	RateLimitPerMinute    int
	Now                   func() time.Time
	ProtectedTopic        func(ctx context.Context, topicHash string) bool
}

type Handler struct {
	store            Store
	dispatcher       *Dispatcher
	fortuneScheduler FortuneScheduler
	notifyToken      string
	allowedOrigins  map[string]struct{}
	trustEdgeHeader bool
	allowPrivate    bool
	subscriptionTTL time.Duration
	challengeTTL    time.Duration
	now             func() time.Time
	protectedTopic  func(ctx context.Context, topicHash string) bool

	rateMu    sync.Mutex
	rateLimit int
	rateState map[string]*ipWindow

	challengeMu sync.Mutex
	challenges  map[string]time.Time

	boundMu     sync.RWMutex
	boundTopics map[string]string // topicHash -> pubkeyXOnly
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
	challengeTTL := cfg.ChallengeTTL
	if challengeTTL <= 0 {
		challengeTTL = defaultChallengeTTL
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
		store:            cfg.Store,
		dispatcher:       cfg.Dispatcher,
		fortuneScheduler: cfg.FortuneScheduler,
		notifyToken:      strings.TrimSpace(cfg.NotifyToken),
		allowedOrigins:  origins,
		trustEdgeHeader: cfg.TrustEdgeHeader,
		allowPrivate:    cfg.AllowPrivateEndpoints,
		subscriptionTTL: ttl,
		challengeTTL:    challengeTTL,
		now:             nowFn,
		protectedTopic:  cfg.ProtectedTopic,
		rateLimit:       limit,
		rateState:       make(map[string]*ipWindow),
		challenges:      make(map[string]time.Time),
		boundTopics:     make(map[string]string),
	}
}

// Register mounts the canonical /api/v1/push/* routes.
func (h *Handler) Register(mux *http.ServeMux) {
	mux.HandleFunc("OPTIONS /api/v1/push/vapid-public-key", h.handleCORS)
	mux.HandleFunc("GET /api/v1/push/vapid-public-key", h.handleVAPIDPublicKey)
	mux.HandleFunc("OPTIONS /api/v1/push/challenge", h.handleCORS)
	mux.HandleFunc("GET /api/v1/push/challenge", h.handleChallenge)
	mux.HandleFunc("POST /api/v1/push/challenge", h.handleChallenge)
	mux.HandleFunc("OPTIONS /api/v1/push/subscriptions", h.handleCORS)
	mux.HandleFunc("POST /api/v1/push/subscriptions", h.handleUpsertSubscriptions)
	mux.HandleFunc("OPTIONS /api/v1/push/subscriptions/{deviceId}", h.handleCORS)
	mux.HandleFunc("DELETE /api/v1/push/subscriptions/{deviceId}", h.handleDeleteSubscription)
	mux.HandleFunc("POST /api/v1/push/notify", h.handleNotify)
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

// TopicProof proves possession of the BIP-340 x-only private key backing a
// pubkey-bound push topic (e.g. sha256("payreq:" + pubkeyXOnly) or sha256("acn:" + pubkeyXOnly)).
type TopicProof struct {
	PubkeyXOnly string `json:"pubkeyXOnly"`
	Nonce       string `json:"nonce"`
	Signature   string `json:"signature"`
	TopicHash   string `json:"topicHash,omitempty"`
}

type upsertSubscriptionRequest struct {
	DeviceID        string       `json:"deviceId"`
	Transport       Transport    `json:"transport"`
	Endpoint        string       `json:"endpoint"`
	P256DH          string       `json:"p256dh,omitempty"`
	AuthSecret      string       `json:"authSecret,omitempty"`
	APNSSandbox     bool         `json:"apnsSandbox,omitempty"`
	FortunesEnabled *bool        `json:"fortunesEnabled,omitempty"`
	TZOffsetMinutes *int         `json:"tzOffsetMinutes,omitempty"`
	Topics          []string     `json:"topics,omitempty"`
	Location        *Location    `json:"location,omitempty"`
	Proof           *TopicProof  `json:"proof,omitempty"`
	TopicProofs     []TopicProof `json:"topicProofs,omitempty"`
}

// SubscribeProofDigest computes sha256("lotus/push/v1:subscribe:" + deviceId + ":" + topicHash + ":" + nonce).
func SubscribeProofDigest(deviceID, topicHash, nonce string) [32]byte {
	return sha256.Sum256([]byte("lotus/push/v1:subscribe:" + deviceID + ":" + topicHash + ":" + nonce))
}

func (h *Handler) handleChallenge(w http.ResponseWriter, r *http.Request) {
	h.applyCORS(w, r)
	if !h.allowIP(r) {
		writeError(w, http.StatusTooManyRequests, "rate limit exceeded")
		return
	}
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		writeError(w, http.StatusInternalServerError, "could not generate challenge nonce")
		return
	}
	nonce := hex.EncodeToString(raw[:])
	now := h.now()
	expiresAt := now.Add(h.challengeTTL)

	h.challengeMu.Lock()
	if len(h.challenges) >= maxActiveChallenges {
		for k, exp := range h.challenges {
			if !exp.After(now) {
				delete(h.challenges, k)
			}
		}
	}
	h.challenges[nonce] = expiresAt
	h.challengeMu.Unlock()

	writeJSON(w, http.StatusOK, map[string]any{
		"nonce":     nonce,
		"expiresAt": expiresAt.Format(time.RFC3339),
	})
}

func (h *Handler) consumeChallenge(nonce string, now time.Time) bool {
	if nonce == "" {
		return false
	}
	h.challengeMu.Lock()
	defer h.challengeMu.Unlock()
	exp, ok := h.challenges[nonce]
	if !ok {
		return false
	}
	delete(h.challenges, nonce)
	return exp.After(now)
}

func (h *Handler) isBoundTopic(ctx context.Context, topicHash string) (string, bool) {
	h.boundMu.RLock()
	pk, ok := h.boundTopics[topicHash]
	h.boundMu.RUnlock()
	if ok {
		return pk, true
	}
	if h.protectedTopic != nil && h.protectedTopic(ctx, topicHash) {
		return "", true
	}
	return "", false
}

func (h *Handler) recordBoundTopic(topicHash, pubkeyXOnly string) {
	h.boundMu.Lock()
	h.boundTopics[topicHash] = pubkeyXOnly
	h.boundMu.Unlock()
}

// parsePubkeyBoundTopic parses an explicit "payreq:<64-hex>" or "acn:<64-hex>" topic specifier
// and returns (topicHash, pubkeyXOnly, isBound, err).
func parsePubkeyBoundTopic(raw string) (string, string, bool, error) {
	for _, prefix := range []string{"payreq:", "acn:"} {
		if strings.HasPrefix(raw, prefix) {
			pk := strings.TrimPrefix(raw, prefix)
			if !bip340.ValidXOnlyPubkeyHex(pk) {
				return "", "", true, errors.New("invalid pubkey in pubkey-bound topic")
			}
			return bip340.TopicHash(strings.TrimSuffix(prefix, ":"), pk), pk, true, nil
		}
	}
	return "", "", false, nil
}

func locationFallbackTopicHash(deviceID string) string {
	sum := sha256.Sum256([]byte("location:" + deviceID))
	return hex.EncodeToString(sum[:])
}

func fortuneFallbackTopicHash(deviceID string) string {
	sum := sha256.Sum256([]byte("fortune:" + deviceID))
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
	if req.Location != nil {
		if err := ValidateLocation(req.Location); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	tzOffsetMinutes := 0
	if req.TZOffsetMinutes != nil {
		if err := ValidateTZOffsetMinutes(*req.TZOffsetMinutes); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		tzOffsetMinutes = *req.TZOffsetMinutes
	}
	// Default weekly Lotus Fortunes ON for Web Push (VAPID) subscribers;
	// native APNS/FCM/UnifiedPush clients default OFF unless explicitly requested
	// because Dart Vase schedules offline local notifications on-device.
	fortunesEnabled := req.Transport == TransportVAPID
	if req.FortunesEnabled != nil {
		fortunesEnabled = *req.FortunesEnabled
	}

	seen := make(map[string]struct{}, len(req.Topics))
	topics := make([]string, 0, len(req.Topics))
	requiredPubkeys := make(map[string]string) // topicHash -> required pubkeyXOnly (empty if any valid owner)
	for _, rawTopic := range req.Topics {
		topic := rawTopic
		if boundHash, boundPK, isBound, err := parsePubkeyBoundTopic(rawTopic); isBound {
			if err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
			topic = boundHash
			requiredPubkeys[topic] = boundPK
		} else if err := ValidateTopicHash(topic); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if _, dup := seen[topic]; dup {
			continue
		}
		seen[topic] = struct{}{}
		topics = append(topics, topic)
	}
	if len(topics) == 0 && req.Location != nil {
		topics = append(topics, locationFallbackTopicHash(req.DeviceID))
	}
	if len(topics) == 0 && fortunesEnabled {
		topics = append(topics, fortuneFallbackTopicHash(req.DeviceID))
	}
	if len(topics) == 0 || len(topics) > MaxTopicsPerDevice {
		writeError(w, http.StatusBadRequest, "topics must contain 1 to 64 valid topic hashes (or specify opt-in location or fortunes)")
		return
	}

	now := h.now()

	// Verify any provided BIP-340 proofs of possession.
	var proofs []TopicProof
	if req.Proof != nil {
		proofs = append(proofs, *req.Proof)
	}
	proofs = append(proofs, req.TopicProofs...)

	verifiedTopics := make(map[string]string, len(proofs)) // topicHash -> pubkeyXOnly
	for _, proof := range proofs {
		pk := strings.ToLower(strings.TrimSpace(proof.PubkeyXOnly))
		sig := strings.ToLower(strings.TrimSpace(proof.Signature))
		nonce := strings.TrimSpace(proof.Nonce)
		if !bip340.ValidXOnlyPubkeyHex(pk) || nonce == "" || sig == "" {
			writeError(w, http.StatusUnauthorized, "invalid topic proof")
			return
		}
		payreqHash := bip340.TopicHash("payreq", pk)
		acnHash := bip340.TopicHash("acn", pk)

		var candidates []string
		if proof.TopicHash != "" {
			th := strings.ToLower(strings.TrimSpace(proof.TopicHash))
			if th != payreqHash && th != acnHash {
				writeError(w, http.StatusUnauthorized, "proof topicHash does not match pubkey")
				return
			}
			if _, ok := seen[th]; !ok {
				writeError(w, http.StatusUnauthorized, "proof topicHash is not in subscribed topics")
				return
			}
			candidates = []string{th}
		} else {
			if _, ok := seen[payreqHash]; ok {
				candidates = append(candidates, payreqHash)
			}
			if _, ok := seen[acnHash]; ok {
				candidates = append(candidates, acnHash)
			}
		}
		if len(candidates) == 0 {
			writeError(w, http.StatusUnauthorized, "proof pubkey does not match any subscribed topic")
			return
		}
		if !h.consumeChallenge(nonce, now) {
			writeError(w, http.StatusUnauthorized, "invalid, expired, or replayed challenge nonce")
			return
		}
		matchedTopic := ""
		for _, candidate := range candidates {
			digest := SubscribeProofDigest(req.DeviceID, candidate, nonce)
			if bip340.VerifyHex(pk, digest, sig) {
				matchedTopic = candidate
				break
			}
		}
		if matchedTopic == "" {
			writeError(w, http.StatusUnauthorized, "invalid BIP-340 topic proof signature")
			return
		}
		verifiedTopics[matchedTopic] = pk
	}

	// Enforce proof-of-possession for every pubkey-bound or previously claimed topic.
	for _, topic := range topics {
		if reqPK, mustProve := requiredPubkeys[topic]; mustProve {
			gotPK, ok := verifiedTopics[topic]
			if !ok || (reqPK != "" && gotPK != reqPK) {
				writeError(w, http.StatusUnauthorized, "BIP-340 proof of possession required for pubkey-bound topic")
				return
			}
		}
		if existingPK, bound := h.isBoundTopic(r.Context(), topic); bound {
			gotPK, ok := verifiedTopics[topic]
			if !ok || (existingPK != "" && gotPK != existingPK) {
				writeError(w, http.StatusUnauthorized, "BIP-340 proof of possession required for protected topic")
				return
			}
		}
	}

	expiresAt := now.Add(h.subscriptionTTL)
	sub := Subscription{
		DeviceID:        req.DeviceID,
		Transport:       req.Transport,
		Endpoint:        req.Endpoint,
		P256DH:          req.P256DH,
		AuthSecret:      req.AuthSecret,
		APNSSandbox:     req.APNSSandbox,
		FortunesEnabled: fortunesEnabled,
		TZOffsetMinutes: tzOffsetMinutes,
		Location:        req.Location,
		CreatedAt:       now,
		UpdatedAt:       now,
		ExpiresAt:       expiresAt,
	}
	if err := h.store.UpsertDevice(r.Context(), sub, topics); err != nil {
		writeError(w, http.StatusInternalServerError, "could not store push subscription")
		return
	}
	for topicHash, pk := range verifiedTopics {
		h.recordBoundTopic(topicHash, pk)
	}
	if h.fortuneScheduler != nil {
		syncCtx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		_ = h.fortuneScheduler.SyncDevice(syncCtx, req.DeviceID, fortunesEnabled, tzOffsetMinutes)
		cancel()
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"deviceId":        req.DeviceID,
		"topics":          len(topics),
		"fortunesEnabled": fortunesEnabled,
		"expiresAt":       expiresAt.Format(time.RFC3339),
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
	if topicHash == "" && h.fortuneScheduler != nil {
		cancelCtx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		_ = h.fortuneScheduler.CancelDevice(cancelCtx, deviceID)
		cancel()
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"deleted": deleted,
	})
}

type notifyRequest struct {
	TopicHash    string        `json:"topicHash,omitempty"`
	Area         *NotifyArea   `json:"area,omitempty"`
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
			writeError(w, http.StatusBadRequest, "event notifications must target area, not topicHash")
			return
		}
		if err := ValidateNotifyArea(req.Area); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if err := ValidateAnnouncement(req.Announcement); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		subs, err = h.store.ListWithinRadius(r.Context(), *req.Area, now)
	} else {
		// Blind payload invariant: acn / account / sync MUST NEVER carry plaintext announcements or area.
		if req.Announcement != nil {
			writeError(w, http.StatusBadRequest, "announcement is only permitted for kind=event notifications")
			return
		}
		if req.Area != nil {
			writeError(w, http.StatusBadRequest, "area is only permitted for kind=event notifications")
			return
		}
		if err := ValidateTopicHash(req.TopicHash); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		summary, err := h.dispatcher.NotifyTopic(r.Context(), req.TopicHash, req.Kind)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "could not query push subscriptions")
			return
		}
		writeJSON(w, http.StatusOK, summary)
		return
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
