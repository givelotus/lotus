package oracle

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const (
	MaxRangePoints = 1000
	latestCache    = "public, max-age=600"
	pastRangeCache = "public, max-age=86400"
)

// Handler serves the Lotus AVU Oracle HTTP API:
//   - GET /api/v1/oracle/feed
//   - GET /api/v1/oracle/rates
type Handler struct {
	store         Store
	basket        BasketConfig
	staleAfterSec int64
	clock         func() time.Time
}

// NewHandler creates a new oracle HTTP handler backed by `store`.
// When `store` is nil, an in-memory store is allocated automatically.
func NewHandler(store Store, basket ...BasketConfig) *Handler {
	if store == nil {
		store = NewMemoryStore()
	}
	cfg := DefaultBasketConfig()
	if len(basket) > 0 && len(basket[0].Entries) > 0 {
		cfg = basket[0]
	}
	return &Handler{
		store:         store,
		basket:        cfg,
		staleAfterSec: DefaultStaleAfterSec,
		clock:         time.Now,
	}
}

// WithClock overrides the clock (for deterministic tests).
func (h *Handler) WithClock(fn func() time.Time) *Handler {
	if fn != nil {
		h.clock = fn
	}
	return h
}

// WithStaleAfter overrides the staleness threshold in seconds.
func (h *Handler) WithStaleAfter(seconds int64) *Handler {
	if seconds > 0 {
		h.staleAfterSec = seconds
	}
	return h
}

// Store returns the underlying Store.
func (h *Handler) Store() Store {
	return h.store
}

// Register mounts the canonical /api/v1/oracle/* routes.
func (h *Handler) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/oracle/feed", h.handleFeed)
	mux.HandleFunc("GET /api/v1/oracle/rates", h.handleRates)
}

type feedSeriesPayload struct {
	Points [][2]any `json:"points"`
	Stale  bool     `json:"stale,omitempty"`
}

type feedResponse struct {
	Version int                          `json:"version"`
	Now     int64                        `json:"now"`
	Basket  BasketConfig                 `json:"basket"`
	Series  map[string]feedSeriesPayload `json:"series"`
}

type ratesRangeResponse struct {
	From     int64        `json:"from"`
	To       int64        `json:"to"`
	Interval int64        `json:"interval"`
	Points   []RatesPoint `json:"points"`
}

func writeJSONError(w http.ResponseWriter, status int, code, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{
		"error":   code,
		"message": message,
	})
}

func writeCachedJSON(w http.ResponseWriter, r *http.Request, cacheControl string, payload any) {
	body, err := json.Marshal(payload)
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, "internal-error", "failed to serialize oracle response")
		return
	}
	sum := sha256.Sum256(body)
	etag := `"` + hex.EncodeToString(sum[:12]) + `"`
	w.Header().Set("Cache-Control", cacheControl)
	w.Header().Set("ETag", etag)

	if inm := r.Header.Get("If-None-Match"); inm != "" {
		for _, tag := range strings.Split(inm, ",") {
			if strings.TrimSpace(tag) == etag {
				w.WriteHeader(http.StatusNotModified)
				return
			}
		}
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(body)
}

func thinSamples(points []Sample, step int64) []Sample {
	if step <= 0 || len(points) == 0 {
		return points
	}
	out := make([]Sample, 0, len(points))
	for _, pt := range points {
		if len(out) > 0 && out[len(out)-1].ObservedAt/step == pt.ObservedAt/step {
			out[len(out)-1] = pt
		} else {
			out = append(out, pt)
		}
	}
	return out
}

func parseOptionalInt64(raw string) (int64, bool, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 0, false, nil
	}
	v, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || v < 0 {
		return 0, true, fmt.Errorf("invalid integer")
	}
	return v, true, nil
}

func (h *Handler) handleFeed(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	now := h.clock().Unix()

	// Accept either Rapture's since/until/step or from/to/step.
	fromRaw := q.Get("from")
	if fromRaw == "" {
		fromRaw = q.Get("since")
	}
	toRaw := q.Get("to")
	if toRaw == "" {
		toRaw = q.Get("until")
	}
	stepRaw := q.Get("step")
	if stepRaw == "" {
		stepRaw = q.Get("interval")
	}

	hasRange := fromRaw != "" || toRaw != "" || stepRaw != ""
	if hasRange && q.Has("latest") {
		writeJSONError(w, http.StatusBadRequest, "invalid-request", "ask for latest or for a range, not both")
		return
	}

	// Optional ?series=price/btc-mainnet,electricity/aggregate filter.
	var requestedSeries []string
	if rawFilter := strings.TrimSpace(q.Get("series")); rawFilter != "" {
		for _, part := range strings.Split(rawFilter, ",") {
			if name := strings.TrimSpace(part); name != "" {
				requestedSeries = append(requestedSeries, name)
			}
		}
	} else {
		var err error
		requestedSeries, err = h.store.ListSeries(r.Context())
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, "store-error", "could not read oracle series")
			return
		}
	}

	if !hasRange {
		seriesMap := make(map[string]feedSeriesPayload, len(requestedSeries))
		for _, name := range requestedSeries {
			pt, ok, err := h.store.Latest(r.Context(), name, now)
			if err != nil {
				writeJSONError(w, http.StatusInternalServerError, "store-error", "could not read oracle sample")
				return
			}
			if !ok {
				continue
			}
			stale := !strings.HasPrefix(name, "efficiency/") && (now-pt.ObservedAt > h.staleAfterSec)
			seriesMap[name] = feedSeriesPayload{
				Points: [][2]any{{pt.ObservedAt, pt.Value}},
				Stale:  stale,
			}
		}
		writeCachedJSON(w, r, latestCache, feedResponse{
			Version: 1,
			Now:     now,
			Basket:  h.basket,
			Series:  seriesMap,
		})
		return
	}

	from, hasFrom, errFrom := parseOptionalInt64(fromRaw)
	to, hasTo, errTo := parseOptionalInt64(toRaw)
	step, hasStep, errStep := parseOptionalInt64(stepRaw)
	if errFrom != nil || errTo != nil || errStep != nil || !hasFrom || !hasTo {
		writeJSONError(w, http.StatusBadRequest, "invalid-request", "a range needs from/since and to/until as non-negative unix seconds")
		return
	}
	if from > to {
		writeJSONError(w, http.StatusBadRequest, "invalid-request", "from/since must not be after to/until")
		return
	}
	if !hasStep {
		// Choose a sensible default step bounded by MaxRangePoints.
		span := to - from
		step = 600
		if span/step > MaxRangePoints {
			step = (span / MaxRangePoints) + 1
		}
	}
	if step < 1 {
		writeJSONError(w, http.StatusBadRequest, "invalid-request", "step must be at least 1 second")
		return
	}
	if (to-from)/step > MaxRangePoints {
		minStep := ((to - from) / MaxRangePoints) + 1
		writeJSONError(
			w,
			http.StatusBadRequest,
			"invalid-request",
			fmt.Sprintf("at most %d steps per request: use a step of at least %d seconds", MaxRangePoints, minStep),
		)
		return
	}

	seriesMap := make(map[string]feedSeriesPayload, len(requestedSeries))
	for _, name := range requestedSeries {
		pts, err := h.store.Series(r.Context(), name, from, to)
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, "store-error", "could not read oracle range")
			return
		}
		if len(pts) == 0 {
			continue
		}
		// Keep optional floor point strictly before `from`, thin points inside `[from, to]`.
		var floor []Sample
		inRange := pts
		if pts[0].ObservedAt < from {
			floor = pts[:1]
			inRange = pts[1:]
		}
		thinned := append(floor, thinSamples(inRange, step)...)
		encoded := make([][2]any, len(thinned))
		for i, pt := range thinned {
			encoded[i] = [2]any{pt.ObservedAt, pt.Value}
		}
		last := thinned[len(thinned)-1]
		stale := !strings.HasPrefix(name, "efficiency/") && (now-last.ObservedAt > h.staleAfterSec)
		seriesMap[name] = feedSeriesPayload{
			Points: encoded,
			Stale:  stale,
		}
	}

	cache := latestCache
	if to < now {
		cache = pastRangeCache
	}
	writeCachedJSON(w, r, cache, feedResponse{
		Version: 1,
		Now:     now,
		Basket:  h.basket,
		Series:  seriesMap,
	})
}

func (h *Handler) loadInputs(ctx context.Context, from, to int64) (FeedInputs, error) {
	names, err := h.store.ListSeries(ctx)
	if err != nil {
		return FeedInputs{}, err
	}
	series := make(map[string]SeriesData, len(names))
	for _, name := range names {
		pts, err := h.store.Series(ctx, name, from, to)
		if err != nil {
			return FeedInputs{}, err
		}
		if len(pts) > 0 {
			series[name] = SeriesData{Points: pts}
		}
	}
	return FeedInputs{
		Basket: h.basket,
		Series: series,
	}, nil
}

func (h *Handler) handleRates(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	now := h.clock().Unix()

	atRaw := q.Get("at")
	fromRaw := q.Get("from")
	toRaw := q.Get("to")
	intervalRaw := q.Get("interval")

	hasRange := fromRaw != "" || toRaw != "" || intervalRaw != ""
	if atRaw != "" && hasRange {
		writeJSONError(w, http.StatusBadRequest, "invalid-request", "specify either at or from/to, not both")
		return
	}

	if !hasRange {
		target := now
		if atRaw != "" {
			parsed, _, err := parseOptionalInt64(atRaw)
			if err != nil {
				writeJSONError(w, http.StatusBadRequest, "invalid-request", "at must be a non-negative unix timestamp in seconds")
				return
			}
			target = parsed
		}
		inputs, err := h.loadInputs(r.Context(), target, target)
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, "store-error", "could not read oracle inputs")
			return
		}
		point := ComputeRatesAt(inputs, target, h.staleAfterSec)
		cache := latestCache
		if target < now {
			cache = pastRangeCache
		}
		writeCachedJSON(w, r, cache, point)
		return
	}

	from, hasFrom, errFrom := parseOptionalInt64(fromRaw)
	to, hasTo, errTo := parseOptionalInt64(toRaw)
	interval, hasInterval, errInterval := parseOptionalInt64(intervalRaw)
	if errFrom != nil || errTo != nil || errInterval != nil || !hasFrom || !hasTo {
		writeJSONError(w, http.StatusBadRequest, "invalid-request", "historical rates require from and to as non-negative unix seconds")
		return
	}
	if from > to {
		writeJSONError(w, http.StatusBadRequest, "invalid-request", "from must not be after to")
		return
	}
	if !hasInterval {
		interval = 3600
		if (to-from)/interval > MaxRangePoints {
			interval = ((to - from) / MaxRangePoints) + 1
		}
	}
	if interval < 1 {
		writeJSONError(w, http.StatusBadRequest, "invalid-request", "interval must be at least 1 second")
		return
	}
	steps := (to - from) / interval
	if steps > MaxRangePoints {
		minInterval := ((to - from) / MaxRangePoints) + 1
		writeJSONError(
			w,
			http.StatusBadRequest,
			"invalid-request",
			fmt.Sprintf("at most %d points per request: use interval >= %d seconds", MaxRangePoints, minInterval),
		)
		return
	}

	inputs, err := h.loadInputs(r.Context(), from, to)
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, "store-error", "could not read oracle inputs")
		return
	}

	points := make([]RatesPoint, 0, steps+1)
	for ts := from; ts <= to; ts += interval {
		points = append(points, ComputeRatesAt(inputs, ts, h.staleAfterSec))
		if ts > to-interval {
			break
		}
	}
	// Always include exact `to` endpoint if not already emitted.
	if len(points) == 0 || points[len(points)-1].At != to {
		if len(points) <= MaxRangePoints {
			points = append(points, ComputeRatesAt(inputs, to, h.staleAfterSec))
		}
	}

	cache := latestCache
	if to < now {
		cache = pastRangeCache
	}
	writeCachedJSON(w, r, cache, ratesRangeResponse{
		From:     from,
		To:       to,
		Interval: interval,
		Points:   points,
	})
}
