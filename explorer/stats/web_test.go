package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"maps"
	"math"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"github.com/givelotus/lotus/explorer/stats/chronikpb"
)

func TestOriginValidation(t *testing.T) {
	if _, err := validateChronikOrigin("http://127.0.0.1:18331", false); err != nil {
		t.Fatalf("expected loopback http to pass: %v", err)
	}
	if _, err := validateChronikOrigin("http://localhost:8331/", false); err != nil {
		t.Fatalf("expected localhost with trailing slash to pass: %v", err)
	}
	if _, err := validateChronikOrigin("https://chronik.internal:8331", true); err != nil {
		t.Fatalf("expected deployed https to pass: %v", err)
	}

	badCases := []struct {
		raw      string
		deployed bool
	}{
		{"https://127.0.0.1:8331", false},
		{"http://10.0.0.5:8331", false},
		{"http://user:pass@127.0.0.1:8331", true},
		{"http://127.0.0.1:8331/v1", true},
		{"http://127.0.0.1:8331?a=1", true},
		{"http://127.0.0.1:8331#frag", true},
		{"ftp://127.0.0.1:8331", true},
	}
	for _, tc := range badCases {
		if _, err := validateChronikOrigin(tc.raw, tc.deployed); err == nil {
			t.Errorf("expected validateChronikOrigin(%q, deployed=%v) to fail", tc.raw, tc.deployed)
		}
	}

	if _, err := validateStatsOrigin("http://127.0.0.1:8091", false, false); err == nil {
		t.Error("expected stats origin without pinned mode to fail")
	}
	if _, err := validateStatsOrigin("http://127.0.0.1:8091", true, false); err != nil {
		t.Fatalf("expected pinned loopback stats origin to pass: %v", err)
	}
	if _, err := validateStatsOrigin("http://10.0.0.5:8091", true, false); err == nil {
		t.Error("expected non-loopback stats origin in non-deployed mode to fail")
	}
}

func TestWebPublicTestnetChecksDeclaredHashOrder(t *testing.T) {
	raw, err := os.ReadFile("../../docs/lotus/network-profiles/v1.json")
	if err != nil {
		t.Fatal(err)
	}
	var registry networkProfileRegistry
	if err := json.Unmarshal(raw, &registry); err != nil {
		t.Fatal(err)
	}
	id := registry.ActiveProfiles["testnet"]
	commissioned := registry.Profiles[id]
	reverse := func(hash string) string {
		raw, err := hex.DecodeString(hash)
		if err != nil {
			t.Fatal(err)
		}
		slices.Reverse(raw)
		return hex.EncodeToString(raw)
	}
	checkpointWire := commissioned.Block1RPCHex
	if commissioned.RPCGenesisByteOrder == "reverse-native" {
		checkpointWire = reverse(checkpointWire)
	}
	for _, order := range []string{"native", "reverse-native"} {
		t.Run(order, func(t *testing.T) {
			profile := commissioned
			profile.RPCGenesisByteOrder = order
			profile.GenesisRPCHex = profile.GenesisChronikHex
			profile.Block1RPCHex = checkpointWire
			if order == "reverse-native" {
				profile.GenesisRPCHex = reverse(profile.GenesisChronikHex)
				profile.Block1RPCHex = reverse(checkpointWire)
			}
			values := map[string]string{"LOTUS_PROFILE": id, "LOTUS_BLOCK_ONE_RPC": profile.Block1RPCHex}
			getenv := func(key string) string { return values[key] }
			parse := func(mode string, candidate networkProfile) (webConfig, error) {
				t.Helper()
				registry.Profiles[id] = candidate
				data, err := json.Marshal(registry)
				if err != nil {
					t.Fatal(err)
				}
				return parseWebConfig([]string{mode, "--port", "0", "--api", "http://127.0.0.1:1"}, getenv,
					fstest.MapFS{"dist/network-profiles.json": &fstest.MapFile{Data: data}})
			}
			cfg, err := parse("--public-testnet", profile)
			if err != nil || !cfg.testnetReference || cfg.checkpointWire != checkpointWire || cfg.binding.Genesis != profile.GenesisChronikHex {
				t.Fatalf("public testnet binding = %+v, %v", cfg, err)
			}
			bad := profile
			bad.GenesisRPCHex = reverse(bad.GenesisRPCHex)
			if _, err := parse("--public-testnet", bad); err == nil {
				t.Fatal("accepted inconsistent genesis byte orders")
			}
			values["LOTUS_BLOCK_ONE_RPC"] = reverse(profile.Block1RPCHex)
			if _, err := parse("--public-testnet", profile); err == nil {
				t.Fatal("accepted an unregistered public checkpoint")
			}
			preview, err := parse("--pinned", profile)
			if err != nil || preview.testnetReference || preview.checkpointWire != reverse(checkpointWire) {
				t.Fatalf("pinned preview with its own checkpoint = %+v, %v", preview, err)
			}
			values["LOTUS_BLOCK_ONE_RPC"] = profile.Block1RPCHex
			values["LOTUS_GENESIS_CHRONIK"] = strings.Repeat("12", 32)
			if _, err := parse("--public-testnet", profile); err == nil {
				t.Fatal("accepted a public network identity override")
			}
		})
	}
}

func TestWebPublicTestnetKeepsBundledProfileWithCustomAssets(t *testing.T) {
	canonical, err := os.ReadFile("../../docs/lotus/network-profiles/v1.json")
	if err != nil {
		t.Fatal(err)
	}
	var format struct {
		Schema string `json:"schema"`
	}
	if err := json.Unmarshal(canonical, &format); err != nil {
		t.Fatal(err)
	}
	const id = "synthetic-testnet"
	genesis := "12" + strings.Repeat("34", 31)
	profile := networkProfile{
		Status: "implemented-testnet", OwnerApproved: true, ReleaseEligible: true,
		RPCNetwork: "test", NativeAddressHRP: "txpi", RPCGenesisByteOrder: "native",
		GenesisRPCHex: genesis, GenesisChronikHex: genesis,
		SigningChainIDHex: strings.Repeat("56", 32), ChronikIndexProfileID: strings.Repeat("78", 32),
		SourceCommit: strings.Repeat("a1", 20), SourceTree: strings.Repeat("b2", 20),
		DaemonSHA256: strings.Repeat("c3", 32), Block1RPCHex: "90" + strings.Repeat("ef", 31),
	}
	registry := networkProfileRegistry{
		Schema:         format.Schema,
		ActiveProfiles: map[string]string{"testnet": id},
		Profiles:       map[string]networkProfile{id: profile},
	}
	bundled, err := json.Marshal(registry)
	if err != nil {
		t.Fatal(err)
	}
	alternate := profile
	alternate.Block1RPCHex = strings.Repeat("ab", 32)
	registry.Profiles[id] = alternate
	custom, err := json.Marshal(registry)
	if err != nil {
		t.Fatal(err)
	}
	assets := t.TempDir()
	if err := os.Mkdir(filepath.Join(assets, "dist"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(assets, "dist", "network-profiles.json"), custom, 0644); err != nil {
		t.Fatal(err)
	}
	const customPage = "<html><body>Custom Explorer assets</body></html>"
	if err := os.WriteFile(filepath.Join(assets, "index.html"), []byte(customPage), 0644); err != nil {
		t.Fatal(err)
	}
	staticFS := fstest.MapFS{"dist/network-profiles.json": {Data: bundled}}
	for _, source := range []string{"flag", "environment"} {
		t.Run(source, func(t *testing.T) {
			flags := []string{"--port", "0", "--api", "http://127.0.0.1:1"}
			values := map[string]string{"LOTUS_PROFILE": id}
			if source == "flag" {
				flags = append(flags, "--static-dir", assets)
			} else {
				values["EXPLORER_STATIC_DIR"] = assets
			}
			getenv := func(key string) string { return values[key] }
			values["LOTUS_BLOCK_ONE_RPC"] = alternate.Block1RPCHex
			if _, err := parseWebConfig(append(flags, "--public-testnet"), getenv, staticFS); err == nil {
				t.Fatal("public mode accepted a checkpoint from the custom asset directory")
			}
			if _, err := parseWebConfig(append(flags, "--pinned"), getenv, staticFS); err != nil {
				t.Fatalf("private mode could not use its custom asset registry: %v", err)
			}

			values["LOTUS_BLOCK_ONE_RPC"] = profile.Block1RPCHex
			cfg, err := parseWebConfig(append(flags, "--public-testnet"), getenv, staticFS)
			if err != nil || !cfg.testnetReference {
				t.Fatalf("public mode could not use the bundled profile: %v", err)
			}
			request := httptest.NewRequest(http.MethodGet, "http://explorer.lotus.net/", nil)
			response := httptest.NewRecorder()
			newExplorerHandler(cfg, nil, nil).ServeHTTP(response, request)
			if response.Code != http.StatusOK || response.Body.String() != customPage {
				t.Fatalf("custom asset status = %d, body = %q", response.Code, response.Body.String())
			}
		})
	}
}

func TestNativeReadGateSerializesAndCancels(t *testing.T) {
	gate := newNativeReadGate(2)
	var active atomic.Int32
	var maxActive atomic.Int32
	releaseFirst := make(chan struct{})
	firstEntered := make(chan struct{})

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		err := gate.run(context.Background(), func() error {
			cur := active.Add(1)
			if cur > maxActive.Load() {
				maxActive.Store(cur)
			}
			close(firstEntered)
			<-releaseFirst
			active.Add(-1)
			return nil
		})
		if err != nil {
			t.Errorf("first waiter failed: %v", err)
		}
	}()
	<-firstEntered

	// Second waiter gets cancelled while queued.
	cancelCtx, cancel := context.WithCancel(context.Background())
	cancelledErr := make(chan error, 1)
	go func() {
		cancelledErr <- gate.run(cancelCtx, func() error { return nil })
	}()

	// Third waiter stays queued until first finishes.
	thirdDone := make(chan error, 1)
	go func() {
		thirdDone <- gate.run(context.Background(), func() error {
			cur := active.Add(1)
			if cur > maxActive.Load() {
				maxActive.Store(cur)
			}
			active.Add(-1)
			return nil
		})
	}()

	time.Sleep(15 * time.Millisecond)

	// Fourth waiter overflows maxWaiting=2.
	if err := gate.run(context.Background(), func() error { return nil }); err != errNativeReadQueueFull {
		t.Fatalf("expected queue full error, got %v", err)
	}

	cancel()
	if err := <-cancelledErr; err == nil {
		t.Fatal("expected cancelled waiter to return error")
	}

	close(releaseFirst)
	if err := <-thirdDone; err != nil {
		t.Fatalf("third waiter should succeed after first releases: %v", err)
	}
	wg.Wait()
	if maxActive.Load() != 1 {
		t.Fatalf("expected max concurrency 1, got %d", maxActive.Load())
	}
}

func TestStaticAssetsSecurityHeadersAndSPAFallback(t *testing.T) {
	memFS := fstest.MapFS{
		"index.html":           {Data: []byte(`<!doctype html><body data-watch-scope="" data-watch-hrp="" data-daily-stats=""><p>LOTUS EXPLORER</p><div aria-label="Network" hidden></div><form id="connect"></form></body>`)},
		"dist/app.js":          {Data: []byte(`console.log("lotus");`)},
		"favicon.png":          {Data: []byte{0x89, 0x50, 0x4e, 0x47}},
		"manifest.webmanifest": {Data: []byte(`{"name":"Lotus Explorer"}`)},
		"style.css":            {Data: []byte(`body{margin:0}`)},
	}
	handler := newExplorerHandler(webConfig{}, memFS, nil)

	tests := []struct {
		path     string
		wantCode int
		wantType string
		wantBody string
	}{
		{"/", http.StatusOK, "text/html; charset=utf-8", "LOTUS EXPLORER"},
		{"/index.html", http.StatusOK, "text/html; charset=utf-8", "LOTUS EXPLORER"},
		{"/dist/app.js", http.StatusOK, "text/javascript; charset=utf-8", `console.log("lotus");`},
		{"/favicon.png", http.StatusOK, "image/png", ""},
		{"/manifest.webmanifest", http.StatusOK, "application/manifest+json", `"Lotus Explorer"`},
		{"/style.css", http.StatusOK, "text/css; charset=utf-8", "body{margin:0}"},
		{"/blocks", http.StatusOK, "text/html; charset=utf-8", "LOTUS EXPLORER"}, // SPA fallback
		{"/missing.js", http.StatusNotFound, "", ""},
		{"/dist/missing.js", http.StatusNotFound, "", ""},
		{"/../etc/passwd", http.StatusBadRequest, "", ""},
	}

	for _, tc := range tests {
		req := httptest.NewRequest(http.MethodGet, tc.path, nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != tc.wantCode {
			t.Errorf("GET %s: status=%d, want %d", tc.path, rec.Code, tc.wantCode)
		}
		if rec.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("GET %s: missing Cache-Control: no-store", tc.path)
		}
		if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Errorf("GET %s: missing X-Content-Type-Options: nosniff", tc.path)
		}
		csp := rec.Header().Get("Content-Security-Policy")
		if !strings.Contains(csp, "frame-ancestors 'none'") ||
			!strings.Contains(csp, "script-src 'self' https://static.cloudflareinsights.com;") ||
			!strings.Contains(csp, "https://cloudflareinsights.com") {
			t.Errorf("GET %s: unexpected CSP header %q", tc.path, csp)
		}
		if tc.wantType != "" && rec.Header().Get("Content-Type") != tc.wantType {
			t.Errorf("GET %s: Content-Type=%q, want %q", tc.path, rec.Header().Get("Content-Type"), tc.wantType)
		}
		if tc.wantBody != "" && !strings.Contains(rec.Body.String(), tc.wantBody) {
			t.Errorf("GET %s: body %q does not contain %q", tc.path, rec.Body.String(), tc.wantBody)
		}
	}

	// Embedded placeholder FS works out of the box too.
	embeddedHandler := newExplorerHandler(webConfig{}, nil, nil)
	rec := httptest.NewRecorder()
	embeddedHandler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "Lotus Explorer") {
		t.Fatalf("expected embedded placeholder index.html to serve 200, got %d", rec.Code)
	}
}

func testBindingAndHeader(t *testing.T) (identity, string, string) {
	t.Helper()
	genesis := "11" + strings.Repeat("10", 30) + "1a"
	blockOne := "22" + strings.Repeat("20", 30) + "2b"
	chainID := "33" + strings.Repeat("30", 30) + "3c"
	profileID := "44" + strings.Repeat("40", 30) + "4d"
	id := identity{
		Profile:  "lotus-testnet",
		BlockOne: blockOne,
		Binding:  binding{ChainID: chainID, Genesis: genesis, IndexProfile: profileID},
	}

	// Build a valid 134-byte header wire for block 1.
	wire := make([]byte, 134)
	prevBytes, _ := hex.DecodeString(genesis)
	copy(wire[0:32], prevBytes)
	binary.LittleEndian.PutUint32(wire[32:36], 0x1d00ffff)
	// time = 1764000000 (6 bytes LE)
	ts := uint64(1764000000)
	for i := 0; i < 6; i++ {
		wire[36+i] = byte(ts >> (8 * i))
	}
	binary.LittleEndian.PutUint32(wire[50:54], 2)
	binary.LittleEndian.PutUint64(wire[54:62], 250)
	binary.LittleEndian.PutUint64(wire[62:70], 1)

	return id, hex.EncodeToString(wire), "55" + strings.Repeat("50", 30) + "5e"
}

// makeSyntheticChronik serves the node's confirmed-index API the way the
// daemon does: binary protobuf, with status and branch queries at the root
// and block and transaction reads under /explorer. Old JSON paths get 404.
func makeSyntheticChronik(t *testing.T, id identity, headerWire, cbTxID, order string) *httptest.Server {
	t.Helper()
	if order == "" {
		order = defaultNodeHashOrder
	}
	blockOneURL := convertNodeHash(id.BlockOne, order)
	cbTxIDURL := convertNodeHash(cbTxID, order)
	snap := toPBSnapshot(snapshot{id.Binding, id.BlockOne, "1", "epoch-1", "7"})
	cov := toPBCoverage(coverage{"0", "1", true, "canonical_confirmed"})
	tip := toPBAnchor(anchor{id.BlockOne, "1"})
	generation := uint64(7)
	block1 := map[string]any{
		"block_id":          id.BlockOne,
		"prev_id":           id.Binding.Genesis,
		"height":            "1",
		"time":              "1764000000",
		"size":              "250",
		"tx_count":          "1",
		"status":            "confirmed",
		"confirmations":     "1",
		"body_availability": "complete",
		"header_wire":       headerWire,
		"header": map[string]string{
			"prev_id": id.Binding.Genesis,
			"bits":    "486604799", // 0x1d00ffff
			"time":    "1764000000",
			"version": "2",
			"size":    "250",
			"height":  "1",
		},
	}
	blockOne := &chronikpb.LotusBlockResponse{SnapshotToken: "tok-1", Snapshot: snap, Coverage: cov, Block: jsonBlockDetailToPB(block1)}
	// The genesis block: block 1's header with no parent, at height 0.
	genesisURL := convertNodeHash(id.Binding.Genesis, order)
	genesisWire := mustHex(headerWire)
	clear(genesisWire[0:32])
	clear(genesisWire[62:70])
	genesis := maps.Clone(block1)
	genesisHeader := maps.Clone(block1["header"].(map[string]string))
	genesisHeader["prev_id"], genesisHeader["height"] = zeroHash, "0"
	genesis["block_id"], genesis["prev_id"], genesis["height"] = id.Binding.Genesis, zeroHash, "0"
	genesis["header_wire"], genesis["header"] = hex.EncodeToString(genesisWire), genesisHeader
	coinbasePage := func(blockID, height string) *chronikpb.LotusBlockTxsResponse {
		return &chronikpb.LotusBlockTxsResponse{
			SnapshotToken: "tok-1", Snapshot: snap, Coverage: cov, Exhausted: true,
			Items: []*chronikpb.LotusTxSummary{jsonTxSummaryToPB(map[string]any{
				"txid":         cbTxID,
				"txhash":       cbTxID,
				"input_count":  "1",
				"output_count": "1",
				"location":     map[string]string{"block_id": blockID, "height": height, "tx_index": "0"},
			})},
		}
	}

	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Accept") != "application/x-protobuf" {
			w.WriteHeader(http.StatusNotAcceptable)
			return
		}
		switch r.URL.Path {
		case "/status":
			writeProto(w, &chronikpb.LotusStatusResponse{
				Ready: true, Reason: "ready", ServiceEpoch: snap.GetServiceEpoch(), Generation: &generation,
				Binding: toPBBinding(id.Binding), IndexedAnchor: tip, AuthoritativeAnchor: tip, Coverage: cov,
				Capabilities: &chronikpb.LotusCapabilities{Blocks: true, Transactions: true, Outputs: true},
			})
		case "/explorer/blocks/by-height/1", "/explorer/blocks/" + blockOneURL:
			writeProto(w, blockOne)
		case "/block/1":
			writeProto(w, &chronikpb.Block{BlockInfo: &chronikpb.BlockInfo{
				Hash: mustHex(id.BlockOne), Height: 1,
				SumInputSats: "42000000000000000001", SumCoinbaseOutputSats: "260000000",
				SumNormalOutputSats: "42000000000000000000", SumBurnedSats: "1",
			}})
		case "/explorer/blocks":
			items := []*chronikpb.LotusBlockSummary{jsonBlockSummaryToPB(block1), jsonBlockSummaryToPB(genesis)}
			if r.URL.Query().Get("page_size") == "1" {
				items = items[:1]
			}
			writeProto(w, &chronikpb.LotusBlocksResponse{SnapshotToken: "tok-1", Snapshot: snap, Coverage: cov, Items: items})
		case "/explorer/blocks/" + genesisURL:
			writeProto(w, &chronikpb.LotusBlockResponse{SnapshotToken: "tok-1", Snapshot: snap, Coverage: cov, Block: jsonBlockDetailToPB(genesis)})
		case "/explorer/blocks/" + blockOneURL + "/transactions":
			writeProto(w, coinbasePage(id.BlockOne, "1"))
		case "/explorer/blocks/" + genesisURL + "/transactions":
			writeProto(w, coinbasePage(id.Binding.Genesis, "0"))
		case "/explorer/transactions/by-id/" + cbTxIDURL + "/inputs":
			writeProto(w, &chronikpb.LotusTxInputsResponse{
				SnapshotToken: "tok-1", Snapshot: snap, Coverage: cov, Exhausted: true,
				Items: []*chronikpb.LotusTxInputRecord{{Kind: "coinbase", Flags: 2}},
			})
		case "/explorer/transactions/by-id/" + cbTxIDURL + "/outputs":
			writeProto(w, &chronikpb.LotusTxOutputsResponse{
				SnapshotToken: "tok-1", Snapshot: snap, Coverage: cov, Exhausted: true,
				Items: []*chronikpb.LotusOutputRecord{{Txid: mustHex(cbTxID), Value: 260000000}},
			})
		case "/branches/outputs":
			if r.Method == http.MethodPost && r.Header.Get("Content-Type") != "application/x-protobuf" {
				w.WriteHeader(http.StatusUnsupportedMediaType)
				return
			}
			writeProto(w, &chronikpb.BranchQueryResponse{SnapshotToken: "tok-1", Snapshot: snap, Coverage: cov, Exhausted: true})
		default:
			w.WriteHeader(http.StatusNotFound)
			writeProto(w, &chronikpb.LotusError{Code: "not_in_covered_chain", Message: "Not in the covered chain", Snapshot: snap, Coverage: cov})
		}
	}))
}

func TestOracleCoinbasePayoutAmountRange(t *testing.T) {
	var fixture struct {
		Totals  map[string]string
		Invalid []string
	}
	raw, err := os.ReadFile("../../sdk/fixtures/chronik-block-totals.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}

	id, _, txID := testBindingAndHeader(t)
	txPath := "/transactions/by-id/" + txID
	check := func(t *testing.T, amounts []string, expected string) {
		t.Helper()
		outputs := make([]jsonObject, len(amounts))
		for i, amount := range amounts {
			outputs[i] = jsonObject{"txid": txID, "out_idx": dec64(uint64(i)), "flags": "0", "value": amount}
		}
		pinnedGet := func(path string, _ url.Values) (json.RawMessage, error) {
			switch path {
			case "/blocks/" + id.BlockOne + "/transactions":
				return mustJSON(t, jsonObject{"items": []jsonObject{{
					"txid": txID, "input_count": "1", "output_count": dec64(uint64(len(outputs))),
					"location": jsonObject{"block_id": id.BlockOne, "tx_index": "0"},
				}}}), nil
			case txPath + "/inputs":
				return mustJSON(t, jsonObject{"items": []jsonObject{{"kind": "coinbase", "flags": "2", "input_index": "0"}}}), nil
			case txPath + "/outputs":
				return mustJSON(t, jsonObject{"items": outputs, "exhausted": true}), nil
			default:
				t.Fatalf("unexpected payout lookup %q", path)
				return nil, nil
			}
		}
		payout, single, err := collectOracleCoinbase(pinnedGet, id.BlockOne, id.Binding.Genesis, 1)
		if expected == "" {
			if err == nil || payout != nil || single {
				t.Fatalf("accepted malformed payout %q: payout=%v single=%t err=%v", amounts, payout, single, err)
			}
			return
		}
		if err != nil || payout == nil || payout.String() != expected || single != (len(amounts) == 1) {
			t.Fatalf("payout for %q: payout=%v single=%t err=%v, want %s", amounts, payout, single, err, expected)
		}
	}

	const max = "4611686018427387904"
	for _, tc := range []struct {
		name     string
		amounts  []string
		expected string
	}{
		{"exact amount above JavaScript safe integer", []string{fixture.Totals["sent_atoms"]}, fixture.Totals["sent_atoms"]},
		{"maximum single output", []string{max}, max},
		{"maximum split payout", []string{"4611686018427387903", "1"}, max},
		{"output above maximum", []string{"4611686018427387905"}, ""},
		{"split payout above maximum", []string{max, "1"}, ""},
		{"split payout above signed range", []string{max, max}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) { check(t, tc.amounts, tc.expected) })
	}
	for _, amount := range fixture.Invalid {
		t.Run("malformed="+amount, func(t *testing.T) { check(t, []string{amount}, "") })
	}
}

// The node binds an output cursor to the page size that issued it and answers
// stale_cursor to any other, so every page must ask for the same size.
func TestOracleCoinbasePayoutKeepsPageSizeAcrossPages(t *testing.T) {
	id, _, txID := testBindingAndHeader(t)
	txPath := "/transactions/by-id/" + txID
	for _, count := range []int{outputPageSize, outputPageSize + 1, 2 * outputPageSize, 2*outputPageSize + 3} {
		t.Run(strconv.Itoa(count), func(t *testing.T) {
			firstSize := ""
			pinnedGet := func(path string, q url.Values) (json.RawMessage, error) {
				switch path {
				case "/blocks/" + id.BlockOne + "/transactions":
					return mustJSON(t, jsonObject{"items": []jsonObject{{
						"txid": txID, "input_count": "1", "output_count": strconv.Itoa(count),
						"location": jsonObject{"block_id": id.BlockOne, "tx_index": "0"},
					}}}), nil
				case txPath + "/inputs":
					return mustJSON(t, jsonObject{"items": []jsonObject{{"kind": "coinbase", "flags": "2", "input_index": "0"}}}), nil
				case txPath + "/outputs":
					start := 0
					if q.Get("cursor") == "" {
						firstSize = q.Get("page_size")
					} else if q.Get("page_size") != firstSize {
						return nil, errors.New("stale_cursor")
					} else {
						start, _ = strconv.Atoi(q.Get("cursor"))
					}
					size, _ := strconv.Atoi(q.Get("page_size"))
					end := min(start+size, count)
					items := make([]jsonObject, 0, size)
					for i := start; i < end; i++ {
						items = append(items, jsonObject{"txid": txID, "out_idx": strconv.Itoa(i), "flags": "0", "value": "2"})
					}
					page := jsonObject{"items": items, "exhausted": end == count}
					if end < count {
						page["next_cursor"] = strconv.Itoa(end)
					}
					return mustJSON(t, page), nil
				}
				t.Fatalf("unexpected payout lookup %q", path)
				return nil, nil
			}
			payout, _, err := collectOracleCoinbase(pinnedGet, id.BlockOne, id.Binding.Genesis, 1)
			if err != nil || payout == nil || payout.Int64() != int64(2*count) {
				t.Fatalf("payout=%v err=%v, want %d", payout, err, 2*count)
			}
		})
	}
}

func TestPinnedProxyInProcessStatsAndOracle(t *testing.T) {
	for _, order := range []string{"reverse-native", "native"} {
		t.Run(order, func(t *testing.T) {
			testPinnedProxyInProcessStatsAndOracleOrder(t, order)
		})
	}
}

func testPinnedProxyInProcessStatsAndOracleOrder(t *testing.T, order string) {
	var behind atomic.Bool
	id, headerWire, cbTxID := testBindingAndHeader(t)
	dispID := displayIdentity(id, order)
	chronik := makeSyntheticChronik(t, id, headerWire, cbTxID, order)
	defer chronik.Close()
	chronikURL, _ := url.Parse(chronik.URL)

	// In-process stats handler (zero TCP hop).
	var inProcessCalls atomic.Int32
	inProcessStats := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		inProcessCalls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/stats/daily":
			q := r.URL.Query()
			_ = json.NewEncoder(w).Encode(dailySeries{
				Profile:      dispID.Profile,
				Genesis:      dispID.Binding.Genesis,
				SigningChain: dispID.Binding.ChainID,
				IndexProfile: dispID.Binding.IndexProfile,
				BlockOne:     dispID.BlockOne,
				AsOf:         anchor{Hash: dispID.BlockOne, Height: "1"},
				SourceTip:    anchor{Hash: dispID.BlockOne, Height: "1"},
				Revision:     "1",
				Availability: "current",
				Fresh:        true,
				Coverage:     coverage{From: "0", Through: "1", Complete: true, Scope: "canonical_confirmed"},
				From:         q.Get("from"),
				To:           q.Get("to"),
				Buckets:      []dailyBucket{{Day: q.Get("from"), Blocks: "2", Transactions: "2"}},
			})
		case "/api/v1/stats/economic":
			q := r.URL.Query()
			baseline, _ := readBundledSources()
			var points []blockPoint
			if q.Get("interval") == intervalBlock {
				points = blockPoints([]oracleBlockMetric{{time: 1763999963, bits: fixtureBits}, {height: 1, time: 1764000000, bits: fixtureBits}}, 0, math.MaxInt64)
			}
			asOf := anchor{Hash: dispID.BlockOne, Height: "1"}
			if behind.Load() {
				asOf = anchor{Hash: dispID.Binding.Genesis, Height: "0"}
			}
			_ = json.NewEncoder(w).Encode(economicSeries{
				Supply:           &chainSupply{ThroughHeight: asOf.Height, CirculatingAtoms: "95", CumulativeBurnedAtoms: "5", GrossIssuanceAtoms: "100"},
				Rewards:          &blockRewards{Height: asOf.Height, TotalSubsidyAtoms: "100", NetIssuanceAtoms: "95", BurnedFeesAtoms: "5"},
				Points:           points,
				Profile:          dispID.Profile,
				Genesis:          dispID.Binding.Genesis,
				SigningChain:     dispID.Binding.ChainID,
				IndexProfile:     dispID.Binding.IndexProfile,
				BlockOne:         dispID.BlockOne,
				AsOf:             asOf,
				SourceTip:        asOf,
				Revision:         "1",
				DifficultyScale:  "1000000000000000000",
				EconomicVersion:  "1",
				SourceRevision:   "1",
				Availability:     "current",
				Fresh:            true,
				Coverage:         coverage{From: "0", Through: asOf.Height, Complete: true, Scope: "canonical_confirmed"},
				From:             q.Get("from"),
				To:               q.Get("to"),
				Interval:         q.Get("interval"),
				TimestampFrom:    "1764000000",
				TimestampThrough: "1764000000",
				Sources: economicSources{
					Electricity: sourceSeries{
						Revision:     "1",
						Observations: baseline.Electricity,
						Health:       sourceHealth{Status: "current", Fresh: true, Failures: 0},
					},
					Efficiency: sourceSeries{
						Revision:     "1",
						Observations: baseline.Efficiency,
						Health:       sourceHealth{Status: "curated", Fresh: true, Failures: 0},
					},
				},
			})
		case "/api/v1/stats/sources/electricity":
			baseline, _ := readBundledSources()
			_ = json.NewEncoder(w).Encode(sourceSeries{
				Revision:     "1",
				Observations: baseline.Electricity,
				Health:       sourceHealth{Status: "current", Fresh: true, Failures: 0},
			})
		case "/api/v1/stats/sources/efficiency":
			baseline, _ := readBundledSources()
			_ = json.NewEncoder(w).Encode(sourceSeries{
				Revision:     "1",
				Observations: baseline.Efficiency,
				Health:       sourceHealth{Status: "curated", Fresh: true, Failures: 0},
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	})

	cfg := webConfig{
		deployed:         true,
		canonicalHost:    true,
		pinned:           true,
		chronikOrigin:    chronikURL,
		binding:          id.Binding,
		statsIdentity:    id,
		checkpointWire:   id.BlockOne,
		nodeHashOrder:    order,
		networkLabel:     "TESTNET · LOTUS",
		nativeHrp:        "txpi",
		testnetReference: true,
		rewardBasis:      rewardShare,
	}
	memFS := fstest.MapFS{
		"index.html": {Data: []byte(`<body data-watch-scope="" data-watch-hrp="" data-watch-branch-domain="" data-hash-order="" data-daily-stats=""><div aria-label="Network" hidden></div><p>LOTUS EXPLORER</p><form id="connect"></form></body>`)},
	}
	handler := newExplorerHandler(cfg, memFS, inProcessStats)

	// 1. Canonical host enforcement (421 on wrong host).
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	req.Host = "evil.example"
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusMisdirectedRequest {
		t.Fatalf("expected 421 on wrong Host, got %d", rec.Code)
	}

	// Helper for canonical host requests.
	doCanon := func(method, target string, body []byte) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, target, bytes.NewReader(body))
		r.Host = "explorer.lotus.net"
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}

	// 2. Pinned HTML rewriting.
	rec = doCanon(http.MethodGet, "/", nil)
	wantScope := dispID.Binding.ChainID + ":" + dispID.Binding.Genesis + ":" + dispID.Binding.IndexProfile
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "TESTNET · LOTUS") ||
		!strings.Contains(rec.Body.String(), `data-daily-stats="true"`) ||
		!strings.Contains(rec.Body.String(), `data-watch-hrp="txpi"`) ||
		!strings.Contains(rec.Body.String(), `data-hash-order="`+order+`"`) ||
		!strings.Contains(rec.Body.String(), `data-watch-scope="`+wantScope+`"`) ||
		!strings.Contains(rec.Body.String(), `<form id="connect" hidden>`) {
		t.Fatalf("unexpected rewritten index.html: %s", rec.Body.String())
	}

	// 2b. Nuxt client routes fall back to the rewritten index.html; other paths stay 404.
	for _, spa := range []string{"/blocks", "/block/12", "/tx/" + strings.Repeat("a", 64), "/address/txpi1abc", "/token/" + strings.Repeat("b", 64), "/mining", "/pool", "/nodes", "/charts/block-time", "/economics", "/branches"} {
		if w := doCanon(http.MethodGet, spa, nil); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `<form id="connect" hidden>`) {
			t.Fatalf("GET %s: expected SPA index fallback, got %d", spa, w.Code)
		}
	}
	for _, missing := range []string{"/not-a-route", "/block/", "/_nuxt/missing", "/_nuxt/missing.js"} {
		if w := doCanon(http.MethodGet, missing, nil); w.Code != http.StatusNotFound {
			t.Fatalf("GET %s: expected 404, got %d", missing, w.Code)
		}
	}

	// 3. Health & readiness probes.
	if w := doCanon(http.MethodGet, "/healthz", nil); w.Code != http.StatusOK || w.Body.String() != "ok" {
		t.Fatalf("/healthz failed: %d %q", w.Code, w.Body.String())
	}
	if w := doCanon(http.MethodGet, "/readyz", nil); w.Code != http.StatusOK || w.Body.String() != "ready" {
		t.Fatalf("/readyz failed: %d %q", w.Code, w.Body.String())
	}
	if w := doCanon(http.MethodGet, "/economic-readyz", nil); w.Code != http.StatusOK || w.Body.String() != "economic ready" {
		t.Fatalf("/economic-readyz failed: %d %s", w.Code, w.Body.String())
	}

	// 4. Status capability injection and hash order formatting.
	rec = doCanon(http.MethodGet, "/api/v1/explorer/status", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("/api/v1/explorer/status failed: %d %s", rec.Code, rec.Body.String())
	}
	var stResp map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &stResp)
	caps, _ := stResp["capabilities"].(map[string]any)
	if caps["stats"] != true || caps["price_oracle"] != true {
		t.Fatalf("expected stats & price_oracle capabilities true, got %#v", caps)
	}
	stBinding, _ := stResp["binding"].(map[string]any)
	stAnchor, _ := stResp["indexed_anchor"].(map[string]any)
	if stBinding["genesis"] != dispID.Binding.Genesis || stBinding["chain_id"] != dispID.Binding.ChainID ||
		stBinding["profile_id"] != dispID.Binding.IndexProfile || stAnchor["block_id"] != dispID.BlockOne {
		t.Fatalf("unexpected status hashes for %s: %#v", order, stResp)
	}

	// 5. Branch POST allowed, non-branch POST rejected with 405, unknown canonical route rejected with 404.
	if w := doCanon(http.MethodPost, "/api/v1/explorer/branches/outputs", []byte(`{}`)); w.Code != http.StatusOK {
		t.Fatalf("branch POST failed: %d %s", w.Code, w.Body.String())
	}
	if w := doCanon(http.MethodPost, "/api/v1/explorer/blocks", []byte(`{}`)); w.Code != http.StatusMethodNotAllowed {
		t.Fatalf("expected 405 on non-branch POST, got %d", w.Code)
	}
	if w := doCanon(http.MethodGet, "/api/v1/explorer/admin/debug", nil); w.Code != http.StatusNotFound {
		t.Fatalf("expected 404 on disallowed canonical route, got %d", w.Code)
	}

	// 6. In-process /api/v1/stats/daily serving.
	rec = doCanon(http.MethodGet, "/api/v1/stats/daily?from=2026-11-28&to=2026-12-01", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("/api/v1/stats/daily failed: %d %s", rec.Code, rec.Body.String())
	}
	if inProcessCalls.Load() < 2 {
		t.Fatalf("expected in-process stats handler to be called directly, got %d calls", inProcessCalls.Load())
	}

	// 7. In-process oracle routes (/oracle/methodology, /stats, /price, /electricity/history).
	for _, route := range []string{
		"/api/v1/explorer/oracle/methodology",
		"/api/v1/explorer/stats?window_blocks=1",
		"/api/v1/explorer/price?window_blocks=1",
		"/api/v1/explorer/electricity/history",
	} {
		w := doCanon(http.MethodGet, route, nil)
		if w.Code != http.StatusOK {
			t.Errorf("GET %s: status=%d body=%s", route, w.Code, w.Body.String())
		}
		var env map[string]any
		if json.Unmarshal(w.Body.Bytes(), &env) != nil || env["api_version"] != "1" || env["data"] == nil {
			t.Errorf("GET %s: invalid oracle envelope: %s", route, w.Body.String())
		}
	}

	// 7b. A block series carries each block at its own time.
	rec = doCanon(http.MethodGet, "/api/v1/explorer/stats/history?interval=block&from=2025-11-24T00:00:00Z&to=2025-11-25T00:00:00Z", nil)
	var perBlock struct {
		Data struct {
			Items     []blockPoint `json:"items"`
			Exhausted bool         `json:"exhausted"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &perBlock); err != nil || rec.Code != http.StatusOK || !perBlock.Data.Exhausted || len(perBlock.Data.Items) != 2 {
		t.Fatalf("block series: %d %v %s", rec.Code, err, rec.Body.String())
	}
	if p := perBlock.Data.Items[1]; p.Time != "1764000000" || p.Interval != "37" || p.Hashrate != nil {
		t.Fatalf("block series point: %+v", p)
	}
	for _, bad := range []string{"/price/history?interval=block", "/stats/history?interval=block&page_size=721", "/stats/history?interval=1d&page_size=101"} {
		if w := doCanon(http.MethodGet, "/api/v1/explorer"+bad, nil); w.Code != http.StatusBadRequest {
			t.Fatalf("GET %s: expected 400, got %d", bad, w.Code)
		}
	}

	// 7c. The supply names its own block, so /stats keeps it while the
	// statistics follow a new one; the lifetime totals wait. The history stays,
	// complete through the block it names.
	for _, late := range []bool{false, true} {
		behind.Store(late)
		var stats struct {
			Data struct {
				Supply     chainSupply    `json:"supply"`
				Rewards    blockRewards   `json:"rewards"`
				Accounting map[string]any `json:"accounting"`
			} `json:"data"`
		}
		rec = doCanon(http.MethodGet, "/api/v1/explorer/stats?window_blocks=1", nil)
		if err := json.Unmarshal(rec.Body.Bytes(), &stats); err != nil {
			t.Fatal(err)
		}
		want := "1"
		if late {
			want = "0"
		}
		if d := stats.Data; d.Supply.CirculatingAtoms != "95" || d.Supply.ThroughHeight != want || d.Rewards.Height != want ||
			(d.Accounting["totals"] == nil) != late || (d.Accounting["history_unavailable"] == true) != late {
			t.Fatalf("behind=%v: %s", late, rec.Body)
		}
		for _, route := range []string{"/stats/history", "/price/history"} {
			w := doCanon(http.MethodGet, "/api/v1/explorer"+route+"?interval=1d&from=2025-11-24&to=2025-11-25", nil)
			if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"through_height":"`+want+`"`) {
				t.Fatalf("behind=%v: %s %d %s", late, route, w.Code, w.Body)
			}
		}
	}
	behind.Store(false)

	// 8. Strict price rejects noncommercial testnet reference with 503.
	if w := doCanon(http.MethodGet, "/api/v1/explorer/price?window_blocks=1&strict=true", nil); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected strict=true to return 503, got %d", w.Code)
	}
}

// A new block reaches the statistics seconds after the chain. Until then the
// history stays readable, whole and through the block it names.
func TestHistoryStaysWhileABlockArrives(t *testing.T) {
	id, _, _ := testBindingAndHeader(t)
	now := time.Unix(1764000300, 0).UTC()
	chain := []oracleBlockMetric{
		{blockID: id.Binding.Genesis, prevID: zeroHash, time: 1763999963, bits: fixtureBits},
		{blockID: id.BlockOne, prevID: id.Binding.Genesis, height: 1, time: 1764000000, bits: fixtureBits},
		{blockID: digest(2), prevID: id.BlockOne, height: 2, time: 1764000120, bits: fixtureBits},
		{blockID: digest(3), prevID: digest(2), height: 3, time: 1764000240, bits: fixtureBits},
	}
	at := func(height int) anchor { return anchor{chain[height].blockID, strconv.Itoa(height)} }
	tip := 1
	status := func() sourceStatus {
		st := sourceStatus{Version: "1", Ready: true, Reason: "ready", Indexed: at(tip), Authority: at(tip), Epoch: "e", Generation: "7",
			Binding: id.Binding, Coverage: coverage{"0", strconv.Itoa(tip), true, "canonical_confirmed"}}
		st.Caps.Blocks, st.Caps.Transactions, st.Caps.Outputs = true, true, true
		return st
	}
	native := func(_ context.Context, path string) ([]byte, error) {
		if path == "/status" {
			return mustJSON(t, status()), nil
		}
		target, _ := url.Parse(path)
		var data any
		switch target.Path {
		case "/blocks/by-height/1":
			data = jsonObject{"block_id": id.BlockOne, "prev_id": id.Binding.Genesis, "height": "1"}
		case "/blocks":
			top, _ := strconv.Atoi(target.Query().Get("before_height"))
			size, _ := strconv.Atoi(target.Query().Get("page_size"))
			items := []jsonObject{}
			for height := top - 1; height > top-1-size; height-- {
				b := chain[height]
				items = append(items, jsonObject{"block_id": b.blockID, "prev_id": b.prevID, "height": strconv.Itoa(height),
					"time": strconv.FormatInt(b.time, 10), "size": "250", "tx_count": "1", "status": "confirmed"})
			}
			data = jsonObject{"items": items, "exhausted": false}
		default:
			t.Fatalf("unexpected native read %s", path)
		}
		st := status()
		return mustJSON(t, jsonObject{"api_version": "1", "snapshot_token": "tok-" + st.Indexed.Height, "coverage": st.Coverage, "data": data,
			"snapshot": snapshot{id.Binding, st.Indexed.Hash, st.Indexed.Height, "e", "7"}}), nil
	}
	published, freshness, validated := at(1), "current", now
	during := func() {}
	stats := func(_ context.Context, path string) ([]byte, error) {
		target, _ := url.Parse(path)
		q := target.Query()
		through, _ := strconv.Atoi(published.Height)
		series := economicSeries{Genesis: id.Binding.Genesis, SigningChain: id.Binding.ChainID, IndexProfile: id.Binding.IndexProfile, BlockOne: id.BlockOne,
			AsOf: published, SourceTip: published, Revision: strconv.Itoa(through + 1), DifficultyScale: "1000000000000000000", EconomicVersion: "1", SourceRevision: "1",
			Availability: freshness, Fresh: freshness == "current", ValidatedAt: validated, Coverage: coverage{"0", published.Height, true, "canonical_confirmed"},
			From: q.Get("from"), To: q.Get("to"), Interval: q.Get("interval"), Points: blockPoints(chain[:through+1], 0, math.MaxInt64)}
		series.Sources.Electricity.Revision, series.Sources.Efficiency.Revision = "1", "1"
		during()
		return mustJSON(t, series), nil
	}
	o := newOracleService(id, "", true, rewardShare, native, stats, func(_ context.Context, snap snapshot) bool { return snap.Tip == chain[tip].blockID })
	o.now = func() time.Time { return now }
	for _, b := range chain {
		o.cachePut(b)
	}
	type answer struct {
		Token    string   `json:"snapshot_token"`
		Snapshot snapshot `json:"snapshot"`
		Data     struct {
			Items    []blockPoint `json:"items"`
			Cursor   string       `json:"next_cursor"`
			Coverage struct {
				Height string `json:"through_height"`
				Block  string `json:"through_block_id"`
			} `json:"history_coverage"`
		} `json:"data"`
	}
	const route = "interval=block&from=2025-11-24T00:00:00Z&to=2025-11-25T00:00:00Z"
	read := func(query string) (int, answer) {
		q, _ := url.ParseQuery(query)
		got := o.read(t.Context(), "/stats/history", q, status())
		var a answer
		if err := json.Unmarshal(got.bytes, &a); err != nil {
			t.Fatal(err)
		}
		return got.status, a
	}
	through := func(when string, tipHeight, height int) answer {
		t.Helper()
		code, a := read(route)
		if code != http.StatusOK || a.Snapshot.Tip != chain[tipHeight].blockID || a.Data.Coverage.Height != strconv.Itoa(height) ||
			a.Data.Coverage.Block != chain[height].blockID || len(a.Data.Items) != height+1 || a.Data.Items[height].ThroughHeight != strconv.Itoa(height) {
			t.Fatalf("%s: %d %+v", when, code, a)
		}
		return a
	}
	unavailable := func(when string) {
		t.Helper()
		if code, a := read(route); code != http.StatusServiceUnavailable {
			t.Fatalf("%s: %d %+v", when, code, a)
		}
	}

	through("before the block", 1, 1)
	// The block comes while the history is being read: that answer would name a
	// tip that is gone, so the client asks again and gets the same history.
	during = func() { tip = 2 }
	unavailable("block during the read")
	during = func() {}
	through("just after the block", 2, 1)
	freshness = "source_pin_changed"
	through("the block came while the writer was reading", 2, 1)
	validated = now.Add(-maxAge - time.Second)
	unavailable("a writer that stopped")
	freshness, validated = "current", now
	tip = 3
	through("two blocks", 3, 1)
	code, first := read(route + "&page_size=1")
	if code != http.StatusOK || first.Data.Cursor == "" {
		t.Fatalf("first page: %d %+v", code, first)
	}
	published = at(3)
	if code, _ := read(route + "&page_size=1&snapshot_token=" + first.Token + "&cursor=" + first.Data.Cursor); code != http.StatusConflict {
		t.Fatalf("a page of the next history after one of the last: %d", code)
	}
	through("once the statistics have them", 3, 3)
	published = anchor{digest(9), "2"}
	unavailable("a block that is no longer in the chain")
}

func TestProxyRejectsPathTraversalAndSmuggling(t *testing.T) {
	id, headerWire, cbTxID := testBindingAndHeader(t)
	inner := makeSyntheticChronik(t, id, headerWire, cbTxID, defaultNodeHashOrder)
	defer inner.Close()

	var adminHit atomic.Int32
	var smuggledQuery atomic.Int32
	chronik := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/admin" || strings.Contains(r.URL.Path, "admin") {
			adminHit.Add(1)
		}
		if r.URL.Query().Get("foo") == "bar" {
			smuggledQuery.Add(1)
		}
		inner.Config.Handler.ServeHTTP(w, r)
	}))
	defer chronik.Close()
	chronikURL, _ := url.Parse(chronik.URL)

	// Deployed (non-canonicalHost) mode matching Dockerfile CMD ["web", "--deployed"].
	cfg := webConfig{
		deployed:       true,
		canonicalHost:  false,
		pinned:         true,
		chronikOrigin:  chronikURL,
		binding:        id.Binding,
		statsIdentity:  id,
		checkpointWire: id.BlockOne,
	}
	handler := newExplorerHandler(cfg, fstest.MapFS{"index.html": {Data: []byte("ok")}}, nil)

	maliciousTargets := []string{
		"/api/v1/explorer/../../admin",
		"/api/v1/explorer/%2e%2e/%2e%2e/admin",
		"/api/v1/explorer/%2E%2E/admin",
		"/api/v1/explorer/status%3Ffoo=bar",
		"/api/v1/explorer/status%3ffoo=bar",
		"/api/v1/explorer/status%23frag",
		"/api/v1/explorer/blocks%5c..%5cadmin",
	}
	for _, target := range maliciousTargets {
		req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8080"+target, nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest && rec.Code != http.StatusNotFound {
			t.Errorf("GET %s: expected 400 or 404, got %d", target, rec.Code)
		}
	}
	if adminHit.Load() != 0 {
		t.Fatalf("traversal request reached upstream /admin (%d times)", adminHit.Load())
	}
	if smuggledQuery.Load() != 0 {
		t.Fatalf("percent-encoded query smuggled to upstream (%d times)", smuggledQuery.Load())
	}
}

func TestResolveStatsHashOrder(t *testing.T) {
	env := func(values map[string]string) func(string) string {
		return func(key string) string { return values[key] }
	}
	if order, err := resolveStatsHashOrder("lotus-testnet", env(nil), nil); err != nil || order != "reverse-native" {
		t.Fatalf("lotus-testnet order = %q, %v (want reverse-native)", order, err)
	}
	if order, err := resolveStatsHashOrder("lotus-regtest-40c4d549", env(nil), nil); err != nil || order != "reverse-native" {
		t.Fatalf("lotus-regtest-40c4d549 order = %q, %v (want reverse-native)", order, err)
	}
	if order, err := resolveStatsHashOrder("lotus-mainnet", env(nil), nil); err != nil || order != "reverse-native" {
		t.Fatalf("lotus-mainnet order = %q, %v (want reverse-native)", order, err)
	}
	if order, err := resolveStatsHashOrder("unknown-profile", env(nil), nil); err != nil || order != "reverse-native" {
		t.Fatalf("unknown profile default order = %q, %v (want reverse-native)", order, err)
	}
	if order, err := resolveStatsHashOrder("lotus-testnet", env(map[string]string{"STATS_RPC_GENESIS_BYTE_ORDER": "native"}), nil); err != nil || order != "native" {
		t.Fatalf("env override native = %q, %v", order, err)
	}
	if order, err := resolveStatsHashOrder("lotus-testnet", env(map[string]string{"STATS_RPC_GENESIS_BYTE_ORDER": "reverse-native"}), nil); err != nil || order != "reverse-native" {
		t.Fatalf("env override reverse-native = %q, %v", order, err)
	}
	if _, err := resolveStatsHashOrder("lotus-testnet", env(map[string]string{"STATS_RPC_GENESIS_BYTE_ORDER": "bogus"}), nil); err == nil {
		t.Fatal("accepted invalid STATS_RPC_GENESIS_BYTE_ORDER")
	}
}

func TestDecimalTextRatPrecision(t *testing.T) {
	if got := decimalTextRat(big.NewRat(0, 1), 24); got != "0" {
		t.Fatalf("got %q want 0", got)
	}
	if got := decimalTextRat(big.NewRat(1, 2), 24); got != "0.5" {
		t.Fatalf("got %q want 0.5", got)
	}
	// Very small positive value must not use exponent notation.
	tiny := new(big.Rat).SetFrac(big.NewInt(1), new(big.Int).Exp(big.NewInt(10), big.NewInt(35), nil))
	got := decimalTextRat(tiny, 24)
	if strings.ContainsAny(got, "eE") || !strings.HasPrefix(got, "0.00000000000000000000000000000000001") {
		t.Fatalf("unexpected tiny decimal formatting: %q", got)
	}
}

func TestEmbedDirectiveIncludesUnderscoreAssets(t *testing.T) {
	src, err := os.ReadFile("embed.go")
	if err != nil {
		t.Fatalf("read embed.go: %v", err)
	}
	if !strings.Contains(string(src), "//go:embed all:webui") {
		t.Fatalf("embed.go must use //go:embed all:webui so Nuxt _nuxt/ assets are embedded")
	}
}

func TestHistoryItemSupply(t *testing.T) {
	miner := "71"
	bucket := economicBucket{BucketStart: "2026-11-28T00:00:00Z", FirstHeight: "1", LastHeight: "1", FirstTime: "1", LastTime: "1", BlockCount: "1", PricedBlockCount: "1"}
	known := bucket
	known.Supply = &bucketSupply{IssuanceAtoms: "100", BurnedAtoms: "5", NetIssuanceAtoms: "-2", MinerAtoms: &miner,
		CumulativeIssuanceAtoms: "200", CumulativeBurnedAtoms: "6", CirculatingAtoms: "190"}
	items := buildDurableItems(economicSeries{Items: []economicBucket{bucket, known}}, oracleDataset{}, "/stats/history", rewardBasis{}, time.Time{})
	for name, want := range map[string]any{
		"issuance_atoms": "100", "burned_atoms": "5", "net_issuance_atoms": "-2", "miner_atoms": "71", "treasury_atoms": nil,
		"cumulative_issuance_atoms": "200", "cumulative_burned_atoms": "6", "circulating_atoms": "190",
	} {
		unknown, present := items[0].(map[string]any)[name]
		if got := items[1].(map[string]any)[name]; got != want || !present || unknown != nil {
			t.Errorf("%s: %v (unknown bucket %v), want %v", name, got, unknown, want)
		}
	}
}
