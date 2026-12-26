package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"slices"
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

// nodeRPC is a node that accepts the explorer's login on the relay's path.
func nodeRPC(t *testing.T, body string) *url.URL {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, password, _ := r.BasicAuth()
		sent, _ := io.ReadAll(r.Body)
		if r.Method != http.MethodPost || r.URL.Path != "/rpc" || user != "explorer" || password != "secret" || string(sent) != nodesRequest {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	u, _ := url.Parse(srv.URL)
	return u
}

const nodesAnswer = `[
	{"id":2,"error":null,"result":[{"address":"seed.example"},{"address":"open.example"},{"address":"connected.example"},
		{"address":"impostor.example"},{"address":"private.example"},{"address":"gone.example"},{"address":"1.0.0.1"}]},
	{"id":0,"error":null,"result":{"subversion":"/Lotus:20.0.0/","localaddresses":[{"address":"seed.example"}]}},
	{"id":1,"error":null,"result":[
		{"addr":"8.8.8.8:5","subver":"/Lotus:20.0.1/","services":"0000000000000409","conntime":200},
		{"addr":"8.8.8.8:6","subver":"/Lotus:20.0.1/","services":"0000000000000409","conntime":100},
		{"addr":"[2600::1]:7","subver":"/Lotus:20.0.2/","services":"0000000000000409","conntime":300},
		{"addr":"dialed.example:10605","subver":"/Lotus:20.0.1/","services":"0000000000000409","conntime":400},
		{"addr":"1.1.1.1:8","subver":"/Wallet:1/","services":"0000000000000400","conntime":1},
		{"addr":"1.0.0.2:8","subver":"","services":"0000000000000409","conntime":1},
		{"addr":"10.70.0.11:9","subver":"/Lotus:20.0.0/","services":"0000000000000409","conntime":1}]}]`

func TestNodesFromTheSeed(t *testing.T) {
	reader := newNodesReader(nodeRPC(t, nodesAnswer), "secret")
	names := map[string]string{"seed.example": "9.9.9.9", "open.example": "4.4.4.4", "connected.example": "8.8.8.8",
		"impostor.example": "9.9.9.9", "private.example": "10.0.0.1", "dialed.example": "4.2.2.2"}
	reader.lookup = func(_ context.Context, host string) ([]netip.Addr, error) {
		if address, ok := names[host]; ok {
			return []netip.Addr{netip.MustParseAddr(address)}, nil
		}
		return nil, errors.New("no such host")
	}
	list, err := reader.read(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	for i := range list.Nodes {
		if list.Nodes[i].Country == "" {
			t.Errorf("no country for %s", list.Nodes[i].Address)
		}
		list.Nodes[i].Country = ""
	}
	want := []networkNode{
		{Address: "9.9.9.9", Name: "seed.example", Version: "Lotus:20.0.0"},
		{Address: "8.8.8.8", Name: "connected.example", Version: "Lotus:20.0.1", ConnectedSince: 100},
		{Address: "2600::1", Version: "Lotus:20.0.2", ConnectedSince: 300},
		{Address: "4.2.2.2", Version: "Lotus:20.0.1", ConnectedSince: 400},
		{Address: "4.4.4.4", Name: "open.example"},
		{Address: "1.0.0.1"},
	}
	if !slices.Equal(list.Nodes, want) {
		t.Fatalf("got %+v", list.Nodes)
	}
}

func TestNodesStalledNamesDoNotHideOthers(t *testing.T) {
	reader := newNodesReader(nil, "")
	reader.lookup = func(ctx context.Context, host string) ([]netip.Addr, error) {
		if host == "good.example" {
			return []netip.Addr{netip.MustParseAddr("8.8.8.8")}, nil
		}
		<-ctx.Done()
		return nil, ctx.Err()
	}
	entries := slices.Repeat([]advertised{{"stalled.example"}}, nodesLookups)
	found := reader.resolve(context.Background(), append(entries, advertised{"good.example"}))
	if !found[nodesLookups].IsValid() {
		t.Fatal("a name after the stalled ones was not looked up")
	}
}

func TestNodesRoute(t *testing.T) {
	empty := `[{"id":0,"result":{"subversion":"","localaddresses":[]}},{"id":1,"result":[]},{"id":2,"result":[]}]`
	cfg := webConfig{chronikOrigin: nodeRPC(t, empty), nodesRPCPassword: "secret"}
	if code, reply := getNodes(t, cfg, http.MethodGet); code != http.StatusOK || reply["data"].(map[string]any)["nodes"] == nil {
		t.Fatalf("%d %v", code, reply)
	}
	if code, _ := getNodes(t, cfg, http.MethodPost); code != http.StatusMethodNotAllowed {
		t.Fatalf("POST: %d", code)
	}
	cfg.nodesRPCPassword = "wrong"
	if code, reply := getNodes(t, cfg, http.MethodGet); code != http.StatusServiceUnavailable || reply["error"].(map[string]any)["code"] != "nodes_unavailable" {
		t.Fatalf("refused login: %d %v", code, reply)
	}
	for _, body := range []string{`not json`, `[]`, `[{"id":0,"result":{}},{"id":0,"result":{}},{"id":2,"result":[]}]`,
		`[{"id":0,"result":{}},{"id":1,"result":null,"error":{"code":-32601}},{"id":2,"result":[]}]`} {
		if code, _ := getNodes(t, webConfig{chronikOrigin: nodeRPC(t, body), nodesRPCPassword: "secret"}, http.MethodGet); code != http.StatusServiceUnavailable {
			t.Fatalf("%s: %d", body, code)
		}
	}
	// Without a login for this network there is no list to serve.
	if code, _ := getNodes(t, webConfig{chronikOrigin: cfg.chronikOrigin}, http.MethodGet); code != http.StatusNotFound {
		t.Fatalf("unconfigured: %d", code)
	}
}

func TestNodesFailureIsShared(t *testing.T) {
	asked := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		asked++
		w.WriteHeader(http.StatusBadGateway)
	}))
	defer srv.Close()
	origin, _ := url.Parse(srv.URL)
	reader, now := newNodesReader(origin, "secret"), time.Now()
	reader.now = func() time.Time { return now }
	for i := 0; i < 3; i++ {
		if _, err := reader.read(context.Background()); err == nil {
			t.Fatal("a failed read must say so")
		}
	}
	now = now.Add(nodesRetryAfter)
	_, _ = reader.read(context.Background())
	if asked != 2 {
		t.Fatalf("asked %d times, want 2", asked)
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
	// A small block window does not shorten the day.
	if got := computeNetworkStatsData(blocks, 1, time.Unix(tip, 0).UTC().Format(time.RFC3339))["hashrate_hs"]; got != want(4, day) {
		t.Fatalf("window of one block: %v, want %v", got, want(4, day))
	}
	if recentHashrate(blocks[:1], tip) != nil {
		t.Fatal("one block says nothing about hashrate")
	}
}
