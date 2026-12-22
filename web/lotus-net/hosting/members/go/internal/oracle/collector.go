package oracle

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// Curated hardware mining efficiency baselines (hashes per kWh) matching
// Rapture's energy-basket documentation.
//   - SHA-256: ~25 J/TH -> 1.44e17 H/kWh (3.6e6 J/kWh / 25e-12 J/H)
//   - Scrypt:  ~0.20 J/MH -> 1.80e13 H/kWh (3.6e6 J/kWh / 0.20e-6 J/H)
//   - RandomX: ~250 H/W -> 9.0e8 H/kWh (250 H/s/W * 3600 s * 1000 W/kW)
var defaultEfficiencySteps = []SeriesSample{
	{Series: "efficiency/sha256", ObservedAt: 1704067200, Value: 1.44e17, Source: "curated"},
	{Series: "efficiency/scrypt", ObservedAt: 1704067200, Value: 1.80e13, Source: "curated"},
	{Series: "efficiency/randomx", ObservedAt: 1704067200, Value: 9.0e8, Source: "curated"},
}

// SeedDefaultEfficiency populates baseline hardware efficiency series if absent
// so PoW AVU_hash calculations can run as soon as chain/price readings arrive.
func SeedDefaultEfficiency(ctx context.Context, store Store) error {
	if store == nil {
		return nil
	}
	var missing []SeriesSample
	for _, s := range defaultEfficiencySteps {
		if _, ok, err := store.Latest(ctx, s.Series, time.Now().Unix()); err == nil && !ok {
			missing = append(missing, s)
		}
	}
	if len(missing) == 0 {
		return nil
	}
	return store.PutBatch(ctx, missing)
}

// CollectorConfig configures optional background polling of public spot/chain providers.
type CollectorConfig struct {
	Interval        time.Duration
	CoinbaseURL     string
	LotusEnergyURL  string // Optional Explorer / Chronik XPI energy-spend endpoint (returns avuPerXpi or usdPerXpi)
	HTTPClient      *http.Client
	Rules           SamplingRules
}

// Collector periodically fetches public market/mining observations and writes
// EWMA-smoothed samples into Store.
type Collector struct {
	store Store
	cfg   CollectorConfig
	clock func() time.Time
}

func NewCollector(store Store, cfg CollectorConfig) *Collector {
	if cfg.Interval <= 0 {
		cfg.Interval = 10 * time.Minute
	}
	if cfg.HTTPClient == nil {
		cfg.HTTPClient = &http.Client{Timeout: 8 * time.Second}
	}
	if cfg.Rules == (SamplingRules{}) {
		cfg.Rules = DefaultSamplingRules()
	}
	return &Collector{
		store: store,
		cfg:   cfg,
		clock: time.Now,
	}
}

// Start runs a background polling loop until ctx is canceled.
func (c *Collector) Start(ctx context.Context) {
	go func() {
		_ = SeedDefaultEfficiency(ctx, c.store)
		c.CollectOnce(ctx)
		ticker := time.NewTicker(c.cfg.Interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				c.CollectOnce(ctx)
			}
		}
	}()
}

// CollectOnce performs a single bounded collection pass across configured providers.
func (c *Collector) CollectOnce(ctx context.Context) {
	now := c.clock().Unix()
	if strings.TrimSpace(c.cfg.CoinbaseURL) != "" {
		if quotes, err := c.fetchCoinbaseQuotes(ctx, c.cfg.CoinbaseURL); err == nil {
			for series, val := range quotes {
				c.recordSmoothed(ctx, series, now, val, "coinbase")
			}
		}
	}
	if strings.TrimSpace(c.cfg.LotusEnergyURL) != "" {
		if avuPerXpi, usdPerXpi, err := c.fetchLotusXpiInput(ctx, c.cfg.LotusEnergyURL); err == nil {
			if isPositiveFinite(avuPerXpi) {
				c.recordSmoothed(ctx, SeriesXpiAvuDirect, now, avuPerXpi, "lotus-explorer")
			}
			if isPositiveFinite(usdPerXpi) {
				c.recordSmoothed(ctx, SeriesXpiUsdPrice, now, usdPerXpi, "lotus-explorer")
			}
		}
	}
}

func (c *Collector) recordSmoothed(ctx context.Context, series string, now int64, raw float64, source string) {
	if !isPositiveFinite(raw) {
		return
	}
	var prevPtr *Sample
	if prev, ok, err := c.store.Latest(ctx, series, now); err == nil && ok {
		prevPtr = &prev
	}
	verdict, sample := JudgeSample([]float64{raw}, 1, false, prevPtr, now, c.cfg.Rules)
	if verdict != VerdictSample || !isPositiveFinite(sample) {
		return
	}
	smoothed := SmoothEWMA(prevPtr, now, sample, c.cfg.Rules)
	_ = c.store.Put(ctx, series, now, smoothed, source)
}

func (c *Collector) fetchCoinbaseQuotes(ctx context.Context, url string) (map[string]float64, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	resp, err := c.cfg.HTTPClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, http.ErrNotSupported
	}
	var payload struct {
		Data struct {
			Rates map[string]string `json:"rates"`
		} `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil, err
	}
	// Coinbase /v2/exchange-rates?currency=USD returns units-per-USD; invert for USD-per-coin.
	symbolMap := map[string]string{
		"BTC":  "price/btc-mainnet",
		"BCH":  "price/bch-mainnet",
		"LTC":  "price/ltc-mainnet",
		"DOGE": "price/doge-mainnet",
		"XEC":  "price/xec-mainnet",
		"XMR":  "price/xmr-mainnet",
	}
	out := make(map[string]float64, len(symbolMap))
	for sym, series := range symbolMap {
		raw, ok := payload.Data.Rates[sym]
		if !ok {
			continue
		}
		perUsd, err := strconv.ParseFloat(raw, 64)
		if err != nil || !isPositiveFinite(perUsd) {
			continue
		}
		out[series] = 1.0 / perUsd
	}
	return out, nil
}

type lotusXpiFields struct {
	AvuPerXpi      json.RawMessage `json:"avuPerXpi"`
	UsdPerXpi      json.RawMessage `json:"usdPerXpi"`
	AvuPerXpiSnake json.RawMessage `json:"avu_per_xpi"`
	UsdPerXpiSnake json.RawMessage `json:"usd_per_xpi"`
}

func parseFlexiblePositiveFloat(raw json.RawMessage) float64 {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return 0
	}
	var f float64
	if err := json.Unmarshal(raw, &f); err == nil {
		if isPositiveFinite(f) {
			return f
		}
		return 0
	}
	var s string
	if err := json.Unmarshal(raw, &s); err == nil {
		if parsed, err := strconv.ParseFloat(strings.TrimSpace(s), 64); err == nil && isPositiveFinite(parsed) {
			return parsed
		}
	}
	return 0
}

func firstPositiveFloat(candidates ...json.RawMessage) float64 {
	for _, raw := range candidates {
		if v := parseFlexiblePositiveFloat(raw); isPositiveFinite(v) {
			return v
		}
	}
	return 0
}

func (c *Collector) fetchLotusXpiInput(ctx context.Context, url string) (avuPerXpi float64, usdPerXpi float64, err error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return 0, 0, err
	}
	resp, err := c.cfg.HTTPClient.Do(req)
	if err != nil {
		return 0, 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return 0, 0, http.ErrNotSupported
	}
	var payload struct {
		lotusXpiFields
		Data *lotusXpiFields `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return 0, 0, err
	}
	avuCandidates := []json.RawMessage{payload.AvuPerXpi, payload.AvuPerXpiSnake}
	usdCandidates := []json.RawMessage{payload.UsdPerXpi, payload.UsdPerXpiSnake}
	if payload.Data != nil {
		avuCandidates = append(avuCandidates, payload.Data.AvuPerXpi, payload.Data.AvuPerXpiSnake)
		usdCandidates = append(usdCandidates, payload.Data.UsdPerXpi, payload.Data.UsdPerXpiSnake)
	}
	return firstPositiveFloat(avuCandidates...), firstPositiveFloat(usdCandidates...), nil
}
