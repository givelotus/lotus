package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func explorerE2E(t *testing.T) bool {
	t.Helper()
	if os.Getenv("STATS_TEST_EXPLORER_E2E") != "1" {
		return false
	}
	if _, err := os.Stat("../dist/network-profiles.json"); err != nil {
		t.Fatal("run npm ci and npm run build:public-testnet in explorer before opt-in E2E")
	}
	if _, err := exec.LookPath("node"); err != nil {
		t.Fatal(err)
	}
	return true
}

func startExplorerE2E(t *testing.T, ctx context.Context, dir, chronik, stats, profile, rpcCheckpoint, kind, label string) (*exec.Cmd, string) {
	t.Helper()
	mode := "--pinned"
	if kind == "captured-testnet" {
		mode = "--public-testnet"
	}
	cmd := exec.CommandContext(ctx, "node", "server.mjs", mode, "--port", "0", "--api", chronik, "--stats-api", stats)
	cmd.Dir = ".."
	// Keep fixture identity independent of caller environment.
	for _, entry := range os.Environ() {
		key, _, _ := strings.Cut(entry, "=")
		if key != "LOTUS_PROFILE" && key != "LOTUS_BLOCK_ONE_RPC" && key != "LOTUS_PROFILE_REGISTRY" && key != "CHRONIK_API_PREFIX" {
			cmd.Env = append(cmd.Env, entry)
		}
	}
	cmd.Env = append(cmd.Env, "LOTUS_PROFILE="+profile, "LOTUS_BLOCK_ONE_RPC="+rpcCheckpoint, "CHRONIK_API_PREFIX=/v2/explorer/v1")
	logfile := filepath.Join(dir, label+"-explorer.log")
	startRegtestProcess(t, cmd, logfile)
	endpoint := ""
	waitForStats(t, ctx, "Node Explorer HTTP listener", func() bool {
		data, err := os.ReadFile(logfile)
		if err != nil {
			t.Fatal(err)
		}
		_, line, found := strings.Cut(string(data), "Lotus Explorer: ")
		if found {
			address, _, ok := strings.Cut(line, "\n")
			if ok {
				endpoint = strings.TrimSuffix(address, "/")
			}
		}
		return endpoint != ""
	})
	return cmd, endpoint
}

func assertExplorerE2E(t *testing.T, ctx context.Context, endpoint, kind, revision string, buckets int, staleFile string) {
	t.Helper()
	cmd := exec.CommandContext(ctx, "node", "tests/economic-native-e2e.mjs", endpoint, kind, revision, strconv.Itoa(buckets), staleFile)
	cmd.Dir = ".."
	data, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("real HTTP Explorer/browser API gate: %v\n%s", err, data)
	}
	t.Logf("real HTTP Explorer/browser API: %s", strings.TrimSpace(string(data)))
}

// This source uses captured real block-zero and block-one header/transaction
// records, not a fabricated price API. Its synthetic historic height-one
// observation adjusts only snapshot/confirmation metadata. The actual active
// public chain may be much longer and is not represented by this fixture.
func TestCapturedTestnetExplorerE2E(t *testing.T) {
	if !explorerE2E(t) {
		t.Skip("set STATS_TEST_EXPLORER_E2E=1 for real Go/Node HTTP gate")
	}
	pg := newTestPostgres(t)
	dir := t.TempDir()
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	var captured struct {
		Seed struct {
			Data struct {
				Items []map[string]any `json:"items"`
			} `json:"data"`
			Snapshot snapshot `json:"snapshot"`
		} `json:"seed"`
		Records map[string]map[string]any `json:"records"`
	}
	raw, err := os.ReadFile("testdata/public-testnet-blocks-0-1.json")
	if err != nil || json.Unmarshal(raw, &captured) != nil {
		t.Fatalf("unreadable testnet capture: %v", err)
	}
	id := identity{"lotus-v2-public-testnet-2", captured.Seed.Snapshot.binding, "a84e97d8699152d7f6e785b81a3b52df5fe7178cdc50ce62002e782bca060000"}
	snap := snapshot{id.Binding, id.BlockOne, "1", "captured-testnet-fixture", "1"}
	cover := coverage{"0", "1", true, "canonical_confirmed"}
	tip := anchor{id.BlockOne, "1"}
	token := "captured-testnet-pin"
	for _, b := range captured.Seed.Data.Items {
		height, _ := strconv.Atoi(b["height"].(string))
		b["confirmations"] = strconv.Itoa(2 - height)
	}
	for path, e := range captured.Records {
		e["snapshot"] = snap
		e["coverage"] = cover
		e["snapshot_token"] = token
		d := e["data"].(map[string]any)
		if height, ok := d["height"].(string); ok {
			n, _ := strconv.Atoi(height)
			d["confirmations"] = strconv.Itoa(2 - n)
		}
		if strings.HasSuffix(path, "/transactions") {
			for _, v := range d["items"].([]any) {
				tx := v.(map[string]any)
				n, _ := strconv.Atoi(tx["location"].(map[string]any)["height"].(string))
				tx["confirmations"] = strconv.Itoa(2 - n)
			}
		}
	}
	upstreamHTTP := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := strings.TrimPrefix(r.URL.Path, sourcePrefix)
		w.Header().Set("Content-Type", "application/json")
		pin := r.URL.Query().Get("snapshot_token")
		if pin != "" && pin != token {
			http.Error(w, "stale", 409)
			return
		}
		write := func(data any) {
			_ = json.NewEncoder(w).Encode(map[string]any{"api_version": "1", "snapshot": snap, "coverage": cover, "snapshot_token": token, "data": data})
		}
		switch path {
		case "status":
			_ = json.NewEncoder(w).Encode(map[string]any{"api_version": "1", "ready": true, "reason": "ready", "indexed_anchor": tip, "authoritative_anchor": tip, "binding": id.Binding, "coverage": cover, "generation": "1", "service_epoch": snap.Epoch, "capabilities": map[string]bool{"blocks": true, "transactions": true, "transaction_wire": true, "outputs": true, "assets": true, "asset_events": true, "branches": true, "accepted_pool": false, "detached_history": false, "finality": false}, "limits": map[string]string{"cursor_bytes": "2048", "examined_records": "1024", "key_reads": "4096", "page_size": "100", "request_bytes": "32768", "response_bytes": "262144", "wire_chunk_bytes": "32768"}})
		case "blocks":
			before, _ := strconv.Atoi(r.URL.Query().Get("before_height"))
			size, _ := strconv.Atoi(r.URL.Query().Get("page_size"))
			if before < 1 || size < 1 {
				http.Error(w, "range", 400)
				return
			}
			top := min(1, before-1)
			items := make([]map[string]any, 0, size)
			for i := top; i >= 0 && len(items) < size; i-- {
				items = append(items, captured.Seed.Data.Items[1-i])
			}
			exhausted := top-len(items)+1 == 0
			var next any
			if !exhausted {
				next = "more"
			}
			write(map[string]any{"items": items, "exhausted": exhausted, "next_cursor": next})
		case "blocks/by-height/1":
			_ = json.NewEncoder(w).Encode(captured.Records["blocks/"+id.BlockOne])
		case "blocks/by-height/0":
			_ = json.NewEncoder(w).Encode(captured.Records["blocks/"+id.Binding.Genesis])
		default:
			if record, ok := captured.Records[path]; ok {
				_ = json.NewEncoder(w).Encode(record)
			} else {
				http.NotFound(w, r)
			}
		}
	}))
	defer upstreamHTTP.Close()
	base, _ := url.Parse(upstreamHTTP.URL)
	upstream := source{base, sourceClient(), id}
	admin := pg.open(t, fixtureAdmin)
	initStatsRoles(t, ctx, pg, admin, id)
	chain := store{pg.open(t, fixtureIngest), id}
	if err := reconcile(ctx, chain, upstream); err != nil {
		t.Fatal(err)
	}
	// Actual Go handler backed by the separate read-only login and PostgreSQL;
	// no mock durable/source JSON bypasses validation.
	reader := store{pg.open(t, fixtureReader), id}
	statsHTTP := httptest.NewServer(reader.handler())
	defer statsHTTP.Close()
	node, endpoint := startExplorerE2E(t, ctx, dir, upstreamHTTP.URL, statsHTTP.URL, id.Profile, id.BlockOne, "captured-testnet", "testnet")
	assertExplorerE2E(t, ctx, endpoint, "captured-testnet", "1", 2, "")
	stopRegtestProcess(t, node)
	t.Logf("captured native facts replayed on isolated profile %s; not live production", id.Profile)
}
