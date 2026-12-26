package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"testing/fstest"
	"time"
)

func getNodes(t *testing.T, cfg webConfig, method string) (int, map[string]any) {
	t.Helper()
	h := newExplorerHandler(cfg, fstest.MapFS{"index.html": {Data: []byte("<html></html>")}}, nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(method, "/api/v1/explorer/nodes", nil))
	var reply map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &reply)
	return rec.Code, reply
}

func nodesOrigin(t *testing.T, status int, body string) *url.URL {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/nodes" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	u, _ := url.Parse(srv.URL)
	return u
}

func TestNodesCarryTheirCountry(t *testing.T) {
	origin := nodesOrigin(t, http.StatusOK, fmt.Sprintf(`{"observed_at":%d,"nodes":[
		{"address":"8.8.8.8","name":"seed.example","version":"Lotus:20.0.0","connected_since":1798181778},
		{"address":"2600::1"},{"address":"203.0.113.9","version":"Lotus:20.0.1"}]}`, time.Now().Unix()))
	code, reply := getNodes(t, webConfig{chronikOrigin: origin}, http.MethodGet)
	if code != http.StatusOK {
		t.Fatalf("%d %v", code, reply)
	}
	nodes := reply["data"].(map[string]any)["nodes"].([]any)
	first, second, third := nodes[0].(map[string]any), nodes[1].(map[string]any), nodes[2].(map[string]any)
	if first["country"] != "US" || first["name"] != "seed.example" || first["version"] != "Lotus:20.0.0" || first["connected_since"] != 1798181778.0 {
		t.Fatalf("first: %v", first)
	}
	if second["country"] != "US" || second["version"] != nil {
		t.Fatalf("second: %v", second)
	}
	// A documentation address is in no country: it is listed without one.
	if third["address"] != "203.0.113.9" || third["country"] != nil {
		t.Fatalf("third: %v", third)
	}
}

func TestNodesUnavailable(t *testing.T) {
	for _, origin := range []*url.URL{
		nodesOrigin(t, http.StatusNotFound, ``),
		nodesOrigin(t, http.StatusOK, `not json`),
		nodesOrigin(t, http.StatusOK, `{"observed_at":1}`),
		nodesOrigin(t, http.StatusOK, fmt.Sprintf(`{"observed_at":%d,"nodes":[{"address":"<b>"}]}`, time.Now().Unix())),
		nodesOrigin(t, http.StatusOK, fmt.Sprintf(`{"observed_at":%d,"nodes":[]}`, time.Now().Add(-11*time.Minute).Unix())),
	} {
		code, reply := getNodes(t, webConfig{chronikOrigin: origin}, http.MethodGet)
		if code != http.StatusServiceUnavailable || reply["error"].(map[string]any)["code"] != "nodes_unavailable" {
			t.Fatalf("%d %v", code, reply)
		}
	}
	if code, _ := getNodes(t, webConfig{}, http.MethodGet); code != http.StatusNotFound {
		t.Fatalf("unconfigured: %d", code)
	}
	if code, _ := getNodes(t, webConfig{chronikOrigin: nodesOrigin(t, http.StatusOK, `{}`)}, http.MethodPost); code != http.StatusMethodNotAllowed {
		t.Fatalf("POST: %d", code)
	}
}

func TestRecentHashrateFallsWhileNoBlockArrives(t *testing.T) {
	const bits = 0x1c00ffff
	work, _, err := targetFacts(bits)
	if err != nil {
		t.Fatal(err)
	}
	day := int64(24 * time.Hour / time.Second)
	// An old burst of blocks, then one every six hours.
	blocks := []oracleBlockMetric{{time: 0, bits: bits}, {time: 10, bits: bits}, {time: 20, bits: bits}}
	for i := int64(1); i <= 4; i++ {
		blocks = append(blocks, oracleBlockMetric{time: 20 + i*day/4, bits: bits})
	}
	tip := blocks[len(blocks)-1].time
	want := func(n, span int64) string {
		// round(n*work/span)
		return fmt.Sprint((work.Int64()*n*2 + span) / (2 * span))
	}
	if got := recentHashrate(blocks, tip); got != want(4, day) {
		t.Fatalf("at the tip: %v, want %v", got, want(4, day))
	}
	if got := recentHashrate(blocks, tip+day/4+1); got != want(3, day+1) {
		t.Fatalf("six hours on: %v, want %v", got, want(3, day+1))
	}
	// After a day without blocks it still covers the last one.
	if got := recentHashrate(blocks, tip+2*day); got != want(1, day/4+2*day) {
		t.Fatalf("two days on: %v, want %v", got, want(1, day/4+2*day))
	}
	if recentHashrate(blocks[:1], tip) != nil {
		t.Fatal("one block says nothing about hashrate")
	}
}
