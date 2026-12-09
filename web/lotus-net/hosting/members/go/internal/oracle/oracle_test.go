package oracle

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func almostEqual(a, b, tol float64) bool {
	return math.Abs(a-b) <= tol
}

func seedRealisticPoWBasket(t *testing.T, store Store, ts int64) {
	t.Helper()
	// BTC: price = $80,000, reward = 0.0052083333 BTC/s (3.125 BTC / 600s),
	// hashrate = 700e18 H/s, efficiency = 1.44e17 H/kWh (~25 J/TH)
	// => $/kWh = 80000 * 0.0052083333333 / 700e18 * 1.44e17 = $0.085714... => ~11.6667 AVU/$
	// Merge-mined LTC + DOGE:
	// LTC: price = $80, reward = 6.25/150 LTC/s, hashrate = 1.2e15 H/s
	// DOGE: price = $0.15, reward = 10000/60 DOGE/s, hashrate = 1.2e15 H/s
	// scrypt efficiency = 1.80e13 H/kWh
	samples := []SeriesSample{
		{Series: "efficiency/sha256", ObservedAt: ts - 86400, Value: 1.44e17, Source: "curated"},
		{Series: "efficiency/scrypt", ObservedAt: ts - 86400, Value: 1.80e13, Source: "curated"},
		{Series: "price/btc-mainnet", ObservedAt: ts, Value: 80000.0, Source: "test"},
		{Series: "marketCap/btc-mainnet", ObservedAt: ts, Value: 1.6e12, Source: "test"},
		{Series: "hashrate/btc-mainnet", ObservedAt: ts, Value: 700e18, Source: "test"},
		{Series: "minerRevenue/btc-mainnet", ObservedAt: ts, Value: 3.125 / 600.0, Source: "test"},

		{Series: "price/ltc-mainnet", ObservedAt: ts, Value: 80.0, Source: "test"},
		{Series: "marketCap/ltc-mainnet", ObservedAt: ts, Value: 6e9, Source: "test"},
		{Series: "hashrate/ltc-mainnet", ObservedAt: ts, Value: 1.2e15, Source: "test"},
		{Series: "minerRevenue/ltc-mainnet", ObservedAt: ts, Value: 6.25 / 150.0, Source: "test"},

		{Series: "price/doge-mainnet", ObservedAt: ts, Value: 0.15, Source: "test"},
		{Series: "marketCap/doge-mainnet", ObservedAt: ts, Value: 22e9, Source: "test"},
		{Series: "hashrate/doge-mainnet", ObservedAt: ts, Value: 1.2e15, Source: "test"},
		{Series: "minerRevenue/doge-mainnet", ObservedAt: ts, Value: 10000.0 / 60.0, Source: "test"},

		{Series: ElectricityAggregateSeries, ObservedAt: ts, Value: 0.082, Source: "test"},
	}
	if err := store.PutBatch(context.Background(), samples); err != nil {
		t.Fatalf("PutBatch failed: %v", err)
	}
}

func TestBasketWeightsCap(t *testing.T) {
	caps := map[string]float64{
		"btc":      1600,
		"bch":      100,
		"ltc-doge": 300,
	}
	w := BasketWeights(caps, 0.60, "btc")
	if !almostEqual(w["btc"], 0.60, 1e-12) {
		t.Fatalf("expected btc weight 0.60, got %v", w["btc"])
	}
	if !almostEqual(w["bch"], 0.10, 1e-12) {
		t.Fatalf("expected bch weight 0.10, got %v", w["bch"])
	}
	if !almostEqual(w["ltc-doge"], 0.30, 1e-12) {
		t.Fatalf("expected ltc-doge weight 0.30, got %v", w["ltc-doge"])
	}

	// Single capped entry alone receives weight 1.0
	solo := BasketWeights(map[string]float64{"btc": 1600}, 0.60, "btc")
	if !almostEqual(solo["btc"], 1.0, 1e-12) {
		t.Fatalf("expected solo btc weight 1.0, got %v", solo["btc"])
	}
}

func TestPoWThermodynamicAvuAndXpiDerivation(t *testing.T) {
	const t0 int64 = 1750000000
	store := NewMemoryStore()
	seedRealisticPoWBasket(t, store, t0)

	// 1. Without XPI spot/mining input, xpiAvailable must be false (never fabricated).
	h := NewHandler(store).WithClock(func() time.Time { return time.Unix(t0+60, 0) })
	inputs, err := h.loadInputs(context.Background(), t0+60, t0+60)
	if err != nil {
		t.Fatalf("loadInputs: %v", err)
	}
	ratesNoXpi := ComputeRatesAt(inputs, t0+60, DefaultStaleAfterSec)
	if ratesNoXpi.AvuPerUsd == nil || *ratesNoXpi.AvuPerUsd <= 0 {
		t.Fatalf("expected positive avuPerUsd, got %v", ratesNoXpi.AvuPerUsd)
	}
	if ratesNoXpi.XpiAvailable || ratesNoXpi.AvuPerXpi != nil || ratesNoXpi.UsdPerXpi != nil || ratesNoXpi.XpiPerAvu != nil {
		t.Fatalf("expected XPI unavailable when no XPI series exists, got %+v", ratesNoXpi)
	}
	if ratesNoXpi.Stale {
		t.Fatalf("expected fresh rates at t0+60")
	}

	// Verify exact BTC + merge-mined LTC/DOGE weighted AVU/USD calculation:
	// BTC $/kWh = 80000 * (3.125/600) / 700e18 * 1.44e17 = 0.08571428571428572 => kWh/$ = 11.666666666666666
	btcUsdPerKwh := (80000.0 * (3.125 / 600.0) / 700e18) * 1.44e17
	ltcDogeUsdPerKwh := ((80.0*(6.25/150.0)/1.2e15) + (0.15*(10000.0/60.0)/1.2e15)) * 1.80e13
	expectedAvuPerUsd := 0.60*(1.0/btcUsdPerKwh) + 0.40*(1.0/ltcDogeUsdPerKwh)
	if !almostEqual(*ratesNoXpi.AvuPerUsd, expectedAvuPerUsd, 1e-9) {
		t.Fatalf("avuPerUsd mismatch: got %.12f want %.12f", *ratesNoXpi.AvuPerUsd, expectedAvuPerUsd)
	}

	// 2. Add direct Lotus energy-spend reading `avu/xpi-mainnet` = 0.05 AVU/XPI
	//    => xpiPerAvu = 20.0, usdPerXpi = avuPerXpi / avuPerUsd.
	if err := store.Put(context.Background(), SeriesXpiAvuDirect, t0, 0.05, "lotus-chronik"); err != nil {
		t.Fatalf("Put XPI direct: %v", err)
	}
	inputs, _ = h.loadInputs(context.Background(), t0+60, t0+60)
	ratesWithXpi := ComputeRatesAt(inputs, t0+60, DefaultStaleAfterSec)
	if !ratesWithXpi.XpiAvailable {
		t.Fatalf("expected xpiAvailable=true")
	}
	if !almostEqual(*ratesWithXpi.AvuPerXpi, 0.05, 1e-12) {
		t.Fatalf("expected avuPerXpi=0.05, got %v", *ratesWithXpi.AvuPerXpi)
	}
	if !almostEqual(*ratesWithXpi.XpiPerAvu, 20.0, 1e-12) {
		t.Fatalf("expected xpiPerAvu=20.0, got %v", *ratesWithXpi.XpiPerAvu)
	}
	wantUsdPerXpi := 0.05 / expectedAvuPerUsd
	if !almostEqual(*ratesWithXpi.UsdPerXpi, wantUsdPerXpi, 1e-12) {
		t.Fatalf("expected usdPerXpi=%.12f, got %.12f", wantUsdPerXpi, *ratesWithXpi.UsdPerXpi)
	}

	// 3. Staleness detection after > 2 hours.
	ratesStale := ComputeRatesAt(inputs, t0+DefaultStaleAfterSec+60, DefaultStaleAfterSec)
	if !ratesStale.Stale {
		t.Fatalf("expected stale=true when readings exceed staleAfterSec")
	}
}

func TestJudgeSampleAndEWMA(t *testing.T) {
	rules := DefaultSamplingRules()
	// Two agreeing providers -> mean
	v, val := JudgeSample([]float64{100.0, 100.2}, 2, false, nil, 1000, rules)
	if v != VerdictSample || !almostEqual(val, 100.1, 1e-9) {
		t.Fatalf("expected agreeing mean 100.1, got %v %v", v, val)
	}
	// Two wide providers with no 3rd -> NoSample
	v, _ = JudgeSample([]float64{100.0, 110.0}, 2, false, nil, 1000, rules)
	if v != VerdictNoSample {
		t.Fatalf("expected NoSample for wide 2-source spread, got %v", v)
	}
	// Three providers -> median
	v, val = JudgeSample([]float64{100.0, 150.0, 102.0}, 3, false, nil, 1000, rules)
	if v != VerdictSample || !almostEqual(val, 102.0, 1e-9) {
		t.Fatalf("expected median 102.0, got %v %v", v, val)
	}
	// EWMA smoothing
	prev := &Sample{ObservedAt: 1000, Value: 100.0}
	smoothed := SmoothEWMA(prev, 1900, 110.0, rules) // dt == tau -> 1 - 1/e
	want := 100.0 + (1.0-math.Exp(-1.0))*10.0
	if !almostEqual(smoothed, want, 1e-9) {
		t.Fatalf("EWMA mismatch: got %v want %v", smoothed, want)
	}
}

func TestHTTPFeedAndRatesEndpoints(t *testing.T) {
	const t0 int64 = 1750000000
	store := NewMemoryStore()
	seedRealisticPoWBasket(t, store, t0)
	// Add a second historical point 1 hour later with higher BTC price & XPI spot price
	seedRealisticPoWBasket(t, store, t0+3600)
	_ = store.Put(context.Background(), "price/btc-mainnet", t0+3600, 90000.0, "test")
	_ = store.Put(context.Background(), SeriesXpiUsdPrice, t0, 0.002, "test")
	_ = store.Put(context.Background(), SeriesXpiUsdPrice, t0+3600, 0.0025, "test")

	now := t0 + 4000
	mux := http.NewServeMux()
	NewHandler(store).WithClock(func() time.Time { return time.Unix(now, 0) }).Register(mux)

	// 1. GET /api/v1/oracle/feed?latest + ETag 304
	req := httptest.NewRequest(http.MethodGet, "/api/v1/oracle/feed?latest&series=price/btc-mainnet", nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("feed latest status = %d body = %s", rec.Code, rec.Body.String())
	}
	etag := rec.Header().Get("ETag")
	if etag == "" {
		t.Fatalf("expected ETag header")
	}
	var feedResp feedResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &feedResp); err != nil {
		t.Fatalf("unmarshal feed: %v", err)
	}
	if len(feedResp.Series) != 1 || len(feedResp.Series["price/btc-mainnet"].Points) != 1 {
		t.Fatalf("unexpected filtered feed: %+v", feedResp.Series)
	}

	// Conditional 304
	req304 := httptest.NewRequest(http.MethodGet, "/api/v1/oracle/feed?latest&series=price/btc-mainnet", nil)
	req304.Header.Set("If-None-Match", etag)
	rec304 := httptest.NewRecorder()
	mux.ServeHTTP(rec304, req304)
	if rec304.Code != http.StatusNotModified {
		t.Fatalf("expected 304 Not Modified, got %d", rec304.Code)
	}

	// 2. GET /api/v1/oracle/rates (latest)
	reqLatest := httptest.NewRequest(http.MethodGet, "/api/v1/oracle/rates", nil)
	recLatest := httptest.NewRecorder()
	mux.ServeHTTP(recLatest, reqLatest)
	if recLatest.Code != http.StatusOK {
		t.Fatalf("rates latest status = %d body = %s", recLatest.Code, recLatest.Body.String())
	}
	var latest RatesPoint
	if err := json.Unmarshal(recLatest.Body.Bytes(), &latest); err != nil {
		t.Fatalf("unmarshal rates: %v", err)
	}
	if !latest.XpiAvailable || latest.AvuPerUsd == nil || latest.UsdPerXpi == nil || latest.AvuPerXpi == nil || latest.XpiPerAvu == nil {
		t.Fatalf("expected complete XPI + AVU rates, got %+v", latest)
	}
	if !almostEqual(*latest.UsdPerXpi, 0.0025, 1e-12) {
		t.Fatalf("expected usdPerXpi 0.0025, got %v", *latest.UsdPerXpi)
	}

	// 3. GET /api/v1/oracle/rates?at=<t0> (historical point-in-time)
	reqAt := httptest.NewRequest(http.MethodGet, "/api/v1/oracle/rates?at=1750000000", nil)
	recAt := httptest.NewRecorder()
	mux.ServeHTTP(recAt, reqAt)
	if recAt.Code != http.StatusOK {
		t.Fatalf("rates at status = %d", recAt.Code)
	}
	if recAt.Header().Get("Cache-Control") != pastRangeCache {
		t.Fatalf("expected past cache header, got %q", recAt.Header().Get("Cache-Control"))
	}
	var ptAt RatesPoint
	_ = json.Unmarshal(recAt.Body.Bytes(), &ptAt)
	if !almostEqual(*ptAt.UsdPerXpi, 0.002, 1e-12) {
		t.Fatalf("expected historical usdPerXpi 0.002 at t0, got %v", *ptAt.UsdPerXpi)
	}

	// 4. GET /api/v1/oracle/rates?from=<t0>&to=<t0+3600>&interval=1800 (historical range)
	reqRange := httptest.NewRequest(http.MethodGet, "/api/v1/oracle/rates?from=1750000000&to=1750003600&interval=1800", nil)
	recRange := httptest.NewRecorder()
	mux.ServeHTTP(recRange, reqRange)
	if recRange.Code != http.StatusOK {
		t.Fatalf("rates range status = %d body = %s", recRange.Code, recRange.Body.String())
	}
	var rangeResp ratesRangeResponse
	if err := json.Unmarshal(recRange.Body.Bytes(), &rangeResp); err != nil {
		t.Fatalf("unmarshal range: %v", err)
	}
	if len(rangeResp.Points) != 3 {
		t.Fatalf("expected 3 range points (t0, t0+1800, t0+3600), got %d", len(rangeResp.Points))
	}
	if !almostEqual(*rangeResp.Points[0].UsdPerXpi, 0.002, 1e-12) || !almostEqual(*rangeResp.Points[2].UsdPerXpi, 0.0025, 1e-12) {
		t.Fatalf("unexpected range values: first=%v last=%v", *rangeResp.Points[0].UsdPerXpi, *rangeResp.Points[2].UsdPerXpi)
	}

	// 5. Invalid requests return 400 with Cache-Control: no-store
	for _, bad := range []string{
		"/api/v1/oracle/feed?latest&from=1&to=2",
		"/api/v1/oracle/feed?from=100&to=50&step=10",
		"/api/v1/oracle/feed?from=0&to=31536000&step=60",
		"/api/v1/oracle/rates?at=100&from=1&to=2",
		"/api/v1/oracle/rates?from=100&to=50",
		"/api/v1/oracle/rates?from=0&to=31536000&interval=10",
	} {
		recBad := httptest.NewRecorder()
		mux.ServeHTTP(recBad, httptest.NewRequest(http.MethodGet, bad, nil))
		if recBad.Code != http.StatusBadRequest {
			t.Fatalf("%s: expected 400, got %d", bad, recBad.Code)
		}
		if recBad.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s: expected Cache-Control: no-store", bad)
		}
	}
}

func TestFetchLotusXpiInputFormats(t *testing.T) {
	cases := []struct {
		name    string
		body    string
		wantAvu float64
		wantUsd float64
	}{
		{
			name:    "top-level camelCase floats",
			body:    `{"avuPerXpi":0.05,"usdPerXpi":0.0042}`,
			wantAvu: 0.05,
			wantUsd: 0.0042,
		},
		{
			name:    "top-level snake_case strings",
			body:    `{"avu_per_xpi":"0.051","usd_per_xpi":"0.0043"}`,
			wantAvu: 0.051,
			wantUsd: 0.0043,
		},
		{
			name:    "nested data snake_case strings (lotus-explorer /v1/explorer/price)",
			body:    `{"data":{"avu_per_xpi":"0.05","usd_per_xpi":"0.0042"}}`,
			wantAvu: 0.05,
			wantUsd: 0.0042,
		},
		{
			name:    "nested data camelCase floats",
			body:    `{"data":{"avuPerXpi":0.0625,"usdPerXpi":0.005}}`,
			wantAvu: 0.0625,
			wantUsd: 0.005,
		},
		{
			name:    "nested data null usd_per_xpi with valid avu_per_xpi",
			body:    `{"data":{"avu_per_xpi":"0.04","usd_per_xpi":null}}`,
			wantAvu: 0.04,
			wantUsd: 0,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(tc.body))
			}))
			defer srv.Close()

			c := NewCollector(NewMemoryStore(), CollectorConfig{
				LotusEnergyURL: srv.URL,
				HTTPClient:     srv.Client(),
			})
			avu, usd, err := c.fetchLotusXpiInput(context.Background(), srv.URL)
			if err != nil {
				t.Fatalf("fetchLotusXpiInput: %v", err)
			}
			if !almostEqual(avu, tc.wantAvu, 1e-12) {
				t.Fatalf("avuPerXpi = %v, want %v", avu, tc.wantAvu)
			}
			if !almostEqual(usd, tc.wantUsd, 1e-12) {
				t.Fatalf("usdPerXpi = %v, want %v", usd, tc.wantUsd)
			}
		})
	}
}
