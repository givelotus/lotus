package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/givelotus/lotus/explorer/stats/chronikpb"
)

func canonicalRegistry(t *testing.T) (networkProfileRegistry, fstest.MapFS) {
	t.Helper()
	raw, err := os.ReadFile("../../docs/lotus/network-profiles/v1.json")
	if err != nil {
		t.Fatal(err)
	}
	var registry networkProfileRegistry
	if err := json.Unmarshal(raw, &registry); err != nil {
		t.Fatal(err)
	}
	return registry, fstest.MapFS{"dist/network-profiles.json": {Data: raw}}
}

// mainnetNode serves a mainnet index. blockOne is "" while only the genesis
// exists. It records every path read.
type mainnetNode struct {
	mu       sync.Mutex
	binding  binding
	blockOne string
	paths    []string
}

func (n *mainnetNode) setBlockOne(hash string) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.blockOne = hash
}

func (n *mainnetNode) read() []string {
	n.mu.Lock()
	defer n.mu.Unlock()
	return append([]string(nil), n.paths...)
}

func (n *mainnetNode) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.paths = append(n.paths, r.URL.Path)
	tip := anchor{n.binding.Genesis, "0"}
	if n.blockOne != "" {
		tip = anchor{n.blockOne, "1"}
	}
	generation := uint64(len(n.blockOne) + 1)
	snap := toPBSnapshot(snapshot{n.binding, tip.Hash, tip.Height, "epoch-1", "1"})
	snap.Generation = generation
	cov := toPBCoverage(coverage{"0", tip.Height, true, "canonical_confirmed"})
	switch r.URL.Path {
	case "/status":
		writeProto(w, &chronikpb.LotusStatusResponse{
			Ready: true, Reason: "ready", ServiceEpoch: snap.GetServiceEpoch(), Generation: &generation,
			Binding: toPBBinding(n.binding), IndexedAnchor: toPBAnchor(tip), AuthoritativeAnchor: toPBAnchor(tip), Coverage: cov,
			Capabilities: &chronikpb.LotusCapabilities{Blocks: true, Transactions: true, Outputs: true},
		})
	case "/explorer/blocks/by-height/0":
		writeProto(w, &chronikpb.LotusBlockResponse{SnapshotToken: "tok", Snapshot: snap, Coverage: cov, Block: &chronikpb.LotusBlockDetail{
			Summary: &chronikpb.LotusBlockSummary{BlockId: mustHex(n.binding.Genesis), PrevId: mustHex(zeroHash), Status: "confirmed", TxCount: 1},
		}})
	default:
		w.WriteHeader(http.StatusNotFound)
		writeProto(w, &chronikpb.LotusError{Code: "not_in_covered_chain", Message: "Not in the covered chain", Snapshot: snap, Coverage: cov})
	}
}

// Mainnet needs no block-1 hash and no index profile in the registry: it is
// pinned to its genesis and takes the index profile from the node.
func TestWebMainnetPinsGenesis(t *testing.T) {
	registry, bundled := canonicalRegistry(t)
	mainnetID, testnetID := registry.SigningProfiles["mainnet"], registry.ActiveProfiles["testnet"]
	mainnet, testnet := registry.Profiles[mainnetID], registry.Profiles[testnetID]
	if !registry.pinsGenesis(mainnetID) || registry.pinsGenesis(testnetID) || registry.pinsGenesis("") {
		t.Fatal("only the registry's mainnet profile is pinned to its genesis")
	}
	parse := func(mode string, values map[string]string) (webConfig, error) {
		return parseWebConfig([]string{mode, "--port", "0", "--api", "http://127.0.0.1:1"},
			func(key string) string { return values[key] }, bundled)
	}

	cfg, err := parse("--pinned", map[string]string{"LOTUS_PROFILE": mainnetID})
	if err != nil || cfg.checkpointWire != mainnet.GenesisChronikHex || cfg.statsIdentity.checkpointHeight() != 0 ||
		!cfg.indexProfileFromNode || cfg.testnetReference || cfg.rewardBasis != mainnetRewardShare || cfg.networkLabel != "LOTUS" {
		t.Fatalf("mainnet = %+v, %v", cfg, err)
	}
	for name, values := range map[string]map[string]string{
		"mainnet with a block-1 hash":      {"LOTUS_PROFILE": mainnetID, "LOTUS_BLOCK_ONE_RPC": strings.Repeat("ab", 32)},
		"mainnet on another genesis":       {"LOTUS_PROFILE": mainnetID, "LOTUS_GENESIS_CHRONIK": strings.Repeat("12", 32)},
		"mainnet as the public testnet":    {"LOTUS_PROFILE": mainnetID, "mode": "--public-testnet"},
		"testnet without a block-1 hash":   {"LOTUS_PROFILE": testnetID},
		"testnet pinned to its genesis":    {"LOTUS_PROFILE": testnetID, "LOTUS_BLOCK_ONE_RPC": testnet.GenesisRPCHex},
		"testnet without an index profile": {"LOTUS_PROFILE": testnetID, "LOTUS_BLOCK_ONE_RPC": testnet.Block1RPCHex, "LOTUS_INDEX_PROFILE": "none"},
	} {
		mode := "--pinned"
		if values["mode"] != "" {
			mode = values["mode"]
		}
		if cfg, err := parse(mode, values); err == nil {
			t.Fatalf("%s was accepted: %+v", name, cfg)
		}
	}
	unchanged, err := parse("--public-testnet", map[string]string{"LOTUS_PROFILE": testnetID, "LOTUS_BLOCK_ONE_RPC": testnet.Block1RPCHex})
	if err != nil || !unchanged.testnetReference || unchanged.rewardBasis != testnetRewardBasis || unchanged.indexProfileFromNode || unchanged.statsIdentity.checkpointHeight() != 1 ||
		unchanged.checkpointWire != convertNodeHash(testnet.Block1RPCHex, testnet.RPCGenesisByteOrder) ||
		unchanged.binding.IndexProfile != testnet.ChronikIndexProfileID {
		t.Fatalf("testnet = %+v, %v", unchanged, err)
	}

	// The statistics processes read the same rule from their own environment.
	env := map[string]string{"STATS_PROFILE": mainnetID, "STATS_SIGNING_CHAIN": mainnet.SigningChainIDHex, "STATS_GENESIS": mainnet.GenesisChronikHex}
	getenv := func(key string) string { return env[key] }
	id, err := statsIdentityFromEnv(getenv, bundled)
	if err != nil || id.BlockOne != mainnet.GenesisChronikHex || id.Binding.IndexProfile != "" || id.valid() {
		t.Fatalf("mainnet statistics identity before the node is read = %+v, %v", id, err)
	}
	env["STATS_BLOCK_ONE"] = strings.Repeat("ab", 32)
	if _, err := statsIdentityFromEnv(getenv, bundled); err == nil {
		t.Fatal("accepted a block-1 hash for mainnet statistics")
	}
	env = map[string]string{"STATS_PROFILE": testnetID, "STATS_SIGNING_CHAIN": testnet.SigningChainIDHex,
		"STATS_GENESIS": testnet.GenesisChronikHex, "STATS_INDEX_PROFILE": testnet.ChronikIndexProfileID}
	if id, err := statsIdentityFromEnv(getenv, bundled); err != nil || id.valid() {
		t.Fatalf("testnet statistics without block one = %+v, %v", id, err)
	}
	env["STATS_BLOCK_ONE"] = testnet.GenesisChronikHex
	if _, err := statsIdentityFromEnv(getenv, bundled); err == nil {
		t.Fatal("accepted the genesis as testnet block one")
	}
	env["STATS_BLOCK_ONE"] = convertNodeHash(testnet.Block1RPCHex, testnet.RPCGenesisByteOrder)
	if id, err := statsIdentityFromEnv(getenv, bundled); err != nil || !id.valid() || id.checkpointHeight() != 1 {
		t.Fatalf("testnet statistics identity = %+v, %v", id, err)
	}
}

// A mainnet Explorer is ready with only the genesis block, never reads block
// 1 to decide that, and stays ready when block 1 is mined and then replaced.
func TestMainnetExplorerServesFromGenesis(t *testing.T) {
	registry, _ := canonicalRegistry(t)
	mainnet := registry.Profiles[registry.SigningProfiles["mainnet"]]
	want := binding{ChainID: mainnet.SigningChainIDHex, Genesis: mainnet.GenesisChronikHex}
	node := &mainnetNode{binding: want}
	node.binding.IndexProfile = strings.Repeat("5a", 32)
	server := httptest.NewServer(node)
	defer server.Close()
	origin, _ := url.Parse(server.URL)

	profile, err := awaitNodeIndexProfile(t.Context(), sourceClient(), origin.JoinPath("status"), want)
	if err != nil || profile != node.binding.IndexProfile {
		t.Fatalf("index profile read from the node = %q, %v", profile, err)
	}
	other := want
	other.Genesis = strings.Repeat("12", 32)
	short, cancel := context.WithTimeout(t.Context(), 200*time.Millisecond)
	defer cancel()
	if profile, err := awaitNodeIndexProfile(short, sourceClient(), origin.JoinPath("status"), other); err == nil {
		t.Fatalf("took index profile %q from a node on another genesis", profile)
	}

	id := identity{Profile: "lotus-mainnet", Binding: node.binding, BlockOne: want.Genesis}
	handler := newExplorerHandler(webConfig{
		deployed: true, pinned: true, chronikOrigin: origin, binding: id.Binding, statsIdentity: id,
		checkpointWire: id.BlockOne, nodeHashOrder: mainnet.RPCGenesisByteOrder,
	}, fstest.MapFS{"index.html": {Data: []byte("ok")}}, nil)
	get := func(target string) (int, string) {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, target, nil))
		return rec.Code, rec.Body.String()
	}
	ready := func(when string) {
		t.Helper()
		if code, body := get("/readyz"); code != http.StatusOK {
			t.Fatalf("%s: /readyz = %d %s", when, code, body)
		}
		if code, body := get("/api/v1/explorer/status"); code != http.StatusOK || !strings.Contains(body, mainnet.GenesisRPCHex) {
			t.Fatalf("%s: status = %d %s", when, code, body)
		}
	}
	ready("only the genesis exists")
	if code, body := get("/api/v1/explorer/blocks/by-height/1"); code != http.StatusNotFound || !strings.Contains(body, "not_in_covered_chain") {
		t.Fatalf("block 1 before it is mined = %d %s", code, body)
	}
	node.setBlockOne(strings.Repeat("b1", 32))
	ready("block 1 is mined")
	node.setBlockOne(strings.Repeat("c1", 32))
	ready("block 1 is replaced")
	genesisReads, blockOneReads := 0, 0
	for _, path := range node.read() {
		switch path {
		case "/explorer/blocks/by-height/0":
			genesisReads++
		case "/explorer/blocks/by-height/1":
			blockOneReads++
		}
	}
	// Block 1 was read once, for the request that asked for it.
	if genesisReads < 6 || blockOneReads != 1 {
		t.Fatalf("readiness read the genesis %d times and block 1 %d times", genesisReads, blockOneReads)
	}

	node.mu.Lock()
	node.binding.Genesis = strings.Repeat("12", 32)
	node.mu.Unlock()
	if code, _ := get("/readyz"); code != http.StatusServiceUnavailable {
		t.Fatalf("a node on another genesis is ready: %d", code)
	}
}
