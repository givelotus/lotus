package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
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

// blockPoints is the whole series of blocks held in memory.
func blockPoints(blocks []oracleBlockMetric, from, to int64) []blockPoint {
	series := blockSeries{from: from, to: to, points: []blockPoint{}}
	inRange := func(b oracleBlockMetric) bool { return b.time >= from && b.time < to }
	first := slices.IndexFunc(blocks, inRange)
	if first < 0 {
		return series.points
	}
	last := len(blocks) - 1
	for !inRange(blocks[last]) {
		last--
	}
	series.low, series.high = blocks[first].height, blocks[last].height
	for _, b := range blocks[:last+1] {
		series.add(b)
	}
	return series.points
}

func TestBlockPoints(t *testing.T) {
	const bits, day = uint32(0x1c00ffff), int64(86400)
	work, _, err := targetFacts(bits)
	if err != nil {
		t.Fatal(err)
	}
	chain := func(times ...int64) []oracleBlockMetric {
		blocks := make([]oracleBlockMetric, len(times))
		for i, at := range times {
			blocks[i] = oracleBlockMetric{height: uint64(i), time: at, bits: bits}
		}
		return blocks
	}
	rate := func(n, span int64) any { return fmt.Sprint((work.Int64()*n*2 + span) / (2 * span)) }
	all := func(blocks []oracleBlockMetric) []blockPoint { return blockPoints(blocks, 0, math.MaxInt64) }

	// The chain's first day, then an hour with one block and two blocks 37 seconds apart.
	first := all(chain(0, 1848, day, day+7200, day+7237))
	if len(first) != 5 || first[0].Hashrate != nil || first[0].Interval != nil {
		t.Fatalf("genesis: %+v", first)
	}
	for i, want := range []blockPoint{
		{Time: "1848", Interval: "1848"},
		{Time: "86400", Hashrate: rate(2, day), Interval: "84552"},
		{Time: "93600", Hashrate: rate(2, day+7200-1848), Interval: "7200"},
		{Time: "93637", Hashrate: rate(3, day+7237-1848), Interval: "37"},
	} {
		got := first[i+1]
		if got.Time != want.Time || got.Hashrate != want.Hashrate || got.Interval != want.Interval || got.BlockCount != "1" || got.Difficulty == "0" {
			t.Fatalf("block %d: %+v, want %+v", i+1, got, want)
		}
	}

	// Hour and day buckets carry the figure of their last block, not one of their own.
	for _, route := range []string{"/stats/history", "/price/history"} {
		for interval, want := range map[string][]any{"1h": {nil, first[2].Hashrate, first[4].Hashrate}, "1d": {nil, first[4].Hashrate}} {
			items, _ := computeRecentHistoryItems(chain(0, 1848, day, day+7200, day+7237), route, interval, rewardShare, nil, nil)
			got := []any{}
			for _, item := range items {
				got = append(got, item.(map[string]any)["hashrate_hs"])
			}
			if !slices.Equal(got, want) {
				t.Fatalf("%s %s: %v, want %v", route, interval, got, want)
			}
		}
	}

	// A timestamp that goes backwards.
	reversed := all(chain(0, day+100, day))
	if reversed[2].Time != "86400" || reversed[2].Interval != "-100" || reversed[2].Hashrate != rate(2, day) {
		t.Fatalf("reversed: %+v", reversed[2])
	}

	// A range keeps the blocks before it for the day and the interval.
	spaced := chain(0, day/2, day, 3*day/2, 2*day)
	ranged := blockPoints(spaced, 3*day/2, 2*day)
	if len(ranged) != 1 || ranged[0].ThroughHeight != "3" || ranged[0].Hashrate != rate(2, day) || ranged[0].Interval != "43200" {
		t.Fatalf("range: %+v", ranged)
	}
	if none := blockPoints(spaced, 3*day, 4*day); none == nil || len(none) != 0 {
		t.Fatalf("empty range: %+v", none)
	}

	// The end agrees with the current figure.
	if points := all(spaced); points[4].Hashrate != recentHashrate(spaced, 2*day) {
		t.Fatalf("end: %+v", points[4])
	}

	// A year at the target interval: each point covers 365 blocks.
	times := make([]int64, 365*720)
	for i := range times {
		times[i] = int64(i) * 120
	}
	blocks := chain(times...)
	started := time.Now()
	year := all(blocks)
	t.Logf("%d blocks in %s", len(blocks), time.Since(started))
	last := year[len(year)-1]
	if len(year) != 720 || last.BlockCount != "365" || last.ThroughHeight != "262799" || last.FromHeight != "262435" ||
		last.Time != fmt.Sprint(262799*120) || last.Interval != "120" || last.Hashrate != rate(719, 719*120) || last.Hashrate != recentHashrate(blocks[len(blocks)-720:], 0) {
		t.Fatalf("year: %d points, %+v", len(year), last)
	}
	next := all(append(blocks, oracleBlockMetric{height: 262800, time: 262800 * 120, bits: bits}))
	if len(next) != 719 || next[0].FromHeight != "0" {
		t.Fatalf("one more block: %d points, %+v", len(next), next[0])
	}
}
