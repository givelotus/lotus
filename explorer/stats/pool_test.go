package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"
)

const livePoolStats = `{"enabled":true,"payout_ready":true,"payout_error":"","pool_address":"xpi1peq8jd3fy386y9jg6fr5t4fe6aveu64j2ekrujr2hrjevr4wzjnzqns809z7f","operator_fee_bps":500,"operator_address":"xpi1pmuv6d58e3n6hn3yursftdpsm0x4aml9nakzy5vntrvqu82f849vqacwkmxke","active_operations":0,"active_workers":110,"pool_hashrate":550123456789.4,"blocks_found":9,"block_held":false,"total_accepted_shares":1265034,"total_rejected_shares":3485,"total_work":3195976.09,"unpaid_recipients":28,"unpaid_weight":"91118706388","payout_round":10,"target_spacing_sec":5}`

func poolServer(t *testing.T, status int, body string) (*url.URL, *atomic.Int32) {
	t.Helper()
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if r.URL.Path != poolStatsPath {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	u, _ := url.Parse(srv.URL)
	return u, &hits
}

func getPool(t *testing.T, cfg webConfig, path string) (int, map[string]any) {
	t.Helper()
	h := newExplorerHandler(cfg, fstest.MapFS{"index.html": {Data: []byte("<html></html>")}}, nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
	var reply map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &reply); err != nil {
		t.Fatalf("GET %s: %d %q", path, rec.Code, rec.Body.String())
	}
	return rec.Code, reply
}

func TestPoolRoutePresent(t *testing.T) {
	origin, hits := poolServer(t, http.StatusOK, livePoolStats)
	cfg := webConfig{poolOrigin: origin}
	for _, path := range []string{"/api/v1/explorer/pool", "/v1/explorer/pool"} {
		code, reply := getPool(t, cfg, path)
		data, _ := reply["data"].(map[string]any)
		if code != http.StatusOK || data == nil {
			t.Fatalf("GET %s: %d %v", path, code, reply)
		}
		want := map[string]any{
			"host": origin.Host, "enabled": true, "active_workers": "110", "pool_hashrate": "550123456789",
			"blocks_found": "9", "accepted_shares": "1265034", "rejected_shares": "3485", "fee_bps": "500",
			"unpaid_recipients": "28", "pool_address": "xpi1peq8jd3fy386y9jg6fr5t4fe6aveu64j2ekrujr2hrjevr4wzjnzqns809z7f",
		}
		for k, v := range want {
			if data[k] != v {
				t.Fatalf("%s = %v, want %v", k, data[k], v)
			}
		}
		if _, err := time.Parse(time.RFC3339, data["observed_at"].(string)); err != nil {
			t.Fatalf("observed_at: %v", data["observed_at"])
		}
	}
	if hits.Load() != 2 {
		// Each handler has its own reader; within one reader readings are reused.
		t.Fatalf("pool read %d times", hits.Load())
	}
}

func TestPoolReaderReusesRecentReading(t *testing.T) {
	origin, hits := poolServer(t, http.StatusOK, livePoolStats)
	p := newPoolReader(origin)
	now := time.Unix(1000, 0)
	p.now = func() time.Time { return now }
	for range 3 {
		if _, err := p.read(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	now = now.Add(poolCacheFor)
	if _, err := p.read(t.Context()); err != nil {
		t.Fatal(err)
	}
	if hits.Load() != 2 {
		t.Fatalf("pool read %d times, want 2", hits.Load())
	}
}

func TestPoolRouteDisabled(t *testing.T) {
	for _, tc := range []struct {
		status int
		body   string
	}{
		{http.StatusServiceUnavailable, `{"error":"mining-pool-disabled","code":"disabled"}`},
		{http.StatusOK, `{"enabled":false}`},
	} {
		origin, _ := poolServer(t, tc.status, tc.body)
		code, reply := getPool(t, webConfig{poolOrigin: origin}, "/api/v1/explorer/pool")
		data, _ := reply["data"].(map[string]any)
		if code != http.StatusOK || data["enabled"] != false || data["host"] != origin.Host || data["active_workers"] != nil {
			t.Fatalf("%s: %d %v", tc.body, code, reply)
		}
	}
}

func TestPoolRouteUnavailable(t *testing.T) {
	unreachable, _ := url.Parse("http://127.0.0.1:1")
	bad := []string{
		`not json`,
		`{"enabled":true}`,
		`{"enabled":true,"active_workers":-1}`,
	}
	origins := []*url.URL{unreachable}
	for _, body := range bad {
		o, _ := poolServer(t, http.StatusOK, body)
		origins = append(origins, o)
	}
	o, _ := poolServer(t, http.StatusServiceUnavailable, `{"error":"mining-pool-unavailable","code":"unavailable"}`)
	origins = append(origins, o)
	o, _ = poolServer(t, http.StatusOK, `{"enabled":true,"pool_address":"<b>","operator_fee_bps":500,"active_workers":1,"pool_hashrate":1,"blocks_found":0,"total_accepted_shares":0,"total_rejected_shares":0,"unpaid_recipients":0}`)
	origins = append(origins, o)
	for _, origin := range origins {
		code, reply := getPool(t, webConfig{poolOrigin: origin}, "/api/v1/explorer/pool")
		errObj, _ := reply["error"].(map[string]any)
		if code != http.StatusServiceUnavailable || errObj["code"] != "pool_unavailable" {
			t.Fatalf("%s: %d %v", origin, code, reply)
		}
	}
}

func TestPoolRouteNotConfigured(t *testing.T) {
	code, reply := getPool(t, webConfig{}, "/api/v1/explorer/pool")
	errObj, _ := reply["error"].(map[string]any)
	if code != http.StatusNotFound || errObj["code"] != "pool_not_configured" {
		t.Fatalf("%d %v", code, reply)
	}
}

func TestPoolOriginSetting(t *testing.T) {
	env := func(v string) func(string) string {
		return func(k string) string {
			if k == "POOL_ORIGIN" {
				return v
			}
			return ""
		}
	}
	cfg, err := parseWebConfig([]string{"--port", "0"}, env("https://mainnet.lotus.net"), fstest.MapFS{})
	if err != nil || cfg.poolOrigin == nil || cfg.poolOrigin.Host != "mainnet.lotus.net" {
		t.Fatalf("%v %v", cfg.poolOrigin, err)
	}
	for _, bad := range []string{"https://mainnet.lotus.net/pool/stats", "ftp://x", "https://u:p@x", "https://x?y"} {
		if _, err := parseWebConfig([]string{"--port", "0"}, env(bad), fstest.MapFS{}); err == nil {
			t.Fatalf("%s accepted", bad)
		}
	}
}
