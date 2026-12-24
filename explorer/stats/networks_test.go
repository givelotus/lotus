package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

const networkMarkers = `<body data-hash-order="" data-live-traffic="" data-networks="" data-network-base="">` +
	`<p class="network-label">LOTUS EXPLORER</p><div aria-label="Network" hidden></div><form id="connect"></form>`

// servedPair is the public site's configuration: mainnet by default and
// testnet beside it, each read from its own prefixed variables.
func servedPair(t *testing.T, mainnetNode string, extra map[string]string) ([]servedNetwork, fstest.MapFS, error) {
	t.Helper()
	registry, bundled := canonicalRegistry(t)
	bundled["index.html"] = &fstest.MapFile{Data: []byte(networkMarkers)}
	testnetID := registry.ActiveProfiles["testnet"]
	env := map[string]string{
		"EXPLORER_NETWORKS":           "mainnet,testnet",
		"PORT":                        "0",
		"MAINNET_CHRONIK_ORIGIN":      mainnetNode,
		"MAINNET_LOTUS_PROFILE":       registry.SigningProfiles["mainnet"],
		"TESTNET_CHRONIK_ORIGIN":      "http://127.0.0.1:1",
		"TESTNET_LOTUS_PROFILE":       testnetID,
		"TESTNET_LOTUS_BLOCK_ONE_RPC": registry.Profiles[testnetID].Block1RPCHex,
	}
	for key, value := range extra {
		env[key] = value
	}
	args := []string{"--deployed", "--public"}
	if env["args"] != "" {
		args = strings.Fields(env["args"])
	}
	served, err := parseServedNetworks(args, func(key string) string { return env[key] }, bundled)
	return served, bundled, err
}

func TestServedNetworksReadTheirOwnConfiguration(t *testing.T) {
	registry, _ := canonicalRegistry(t)
	mainnet := registry.Profiles[registry.SigningProfiles["mainnet"]]
	testnet := registry.Profiles[registry.ActiveProfiles["testnet"]]
	served, _, err := servedPair(t, "http://127.0.0.1:2", map[string]string{
		"TESTNET_STATS_DATABASE_URL": "postgres://reader@db/lotus_stats_prod", "TESTNET_STATS_MANAGED_ROLE_SUFFIX": "prod",
		"MAINNET_STATS_DATABASE_URL": "postgres://reader@db/lotus_stats_mainnet_prod", "MAINNET_STATS_MANAGED_ROLE_SUFFIX": "mainnet_prod",
		// Unprefixed chain settings belong to no network here.
		"LOTUS_BLOCK_ONE_RPC": testnet.Block1RPCHex, "STATS_DATABASE_URL": "postgres://other@db/other",
	})
	if err != nil || len(served) != 2 {
		t.Fatalf("served = %+v, %v", served, err)
	}
	main, test := served[0].cfg, served[1].cfg
	want := []networkInfo{{"mainnet", "Mainnet", ""}, {"testnet", "Testnet", "/testnet"}}
	if main.network != want[0] || test.network != want[1] || len(main.networks) != 2 || main.networks[1] != want[1] || test.networks[0] != want[0] {
		t.Fatalf("networks = %+v / %+v", main.networks, test.networks)
	}
	if !main.canonicalHost || !main.indexProfileFromNode || main.testnetReference || main.rewardBasis != rewardShare || main.checkpointWire != mainnet.GenesisChronikHex ||
		main.nativeHrp != "xpi" || !main.watchResetBranch || !test.watchResetBranch || main.managedSuffix != "mainnet_prod" || !strings.HasSuffix(main.statsDatabaseURL, "/lotus_stats_mainnet_prod") ||
		main.chronikOrigin.Host != "127.0.0.1:2" {
		t.Fatalf("mainnet = %+v", main)
	}
	if !test.canonicalHost || !test.testnetReference || test.rewardBasis != rewardShare || test.statsIdentity.checkpointHeight() != 1 || test.nativeHrp != "txpi" ||
		test.managedSuffix != "prod" || !strings.HasSuffix(test.statsDatabaseURL, "/lotus_stats_prod") || test.chronikOrigin.Host != "127.0.0.1:1" {
		t.Fatalf("testnet = %+v", test)
	}

	for name, extra := range map[string]map[string]string{
		"a network named like a page":      {"EXPLORER_NETWORKS": "mainnet,blocks"},
		"a network listed twice":           {"EXPLORER_NETWORKS": "mainnet,mainnet"},
		"a network name in capitals":       {"EXPLORER_NETWORKS": "mainnet,Testnet"},
		"an empty network name":            {"EXPLORER_NETWORKS": "mainnet,"},
		"a network without its variables":  {"EXPLORER_NETWORKS": "mainnet,testnet,regtest"},
		"one Chronik origin for all":       {"args": "--deployed --public --api http://127.0.0.1:3"},
		"mainnet under --public-testnet":   {"args": "--deployed --public-testnet"},
		"mainnet with a block-1 hash":      {"MAINNET_LOTUS_BLOCK_ONE_RPC": testnet.Block1RPCHex},
		"testnet without its block-1 hash": {"TESTNET_LOTUS_BLOCK_ONE_RPC": ""},
		"a registry override in public":    {"TESTNET_LOTUS_PROFILE_REGISTRY": "/tmp/registry.json"},
		"a public host with a path":        {"EXPLORER_PUBLIC_HOST": "explorer.lotus.net/x"},
	} {
		if served, _, err := servedPair(t, "http://127.0.0.1:2", extra); err == nil {
			t.Fatalf("%s was accepted: %+v", name, served)
		}
	}

	// Without EXPLORER_NETWORKS the process serves one network, as before.
	_, bundled := canonicalRegistry(t)
	single, err := parseServedNetworks([]string{"--deployed", "--public-testnet"}, func(key string) string {
		return map[string]string{"CHRONIK_ORIGIN": "http://127.0.0.1:1", "LOTUS_PROFILE": registry.ActiveProfiles["testnet"],
			"LOTUS_BLOCK_ONE_RPC": testnet.Block1RPCHex}[key]
	}, bundled)
	if err != nil || len(single) != 1 || single[0].cfg.networks != nil || single[0].cfg.network.Base != "" || !single[0].cfg.testnetReference {
		t.Fatalf("single network = %+v, %v", single, err)
	}
}

func TestNetworkRouterNamesTheNetworkByPath(t *testing.T) {
	type seen struct{ network, path, rawPath, query string }
	var got seen
	networks := []webConfig{
		{network: networkInfo{"mainnet", "Mainnet", ""}, nativeHrp: "xpi"},
		{network: networkInfo{"testnet", "Testnet", "/testnet"}, nativeHrp: "txpi"},
	}
	router := newNetworkRouter([]servedNetwork{{cfg: networks[0]}, {cfg: networks[1]}})
	request := func(method, target string) *httptest.ResponseRecorder {
		got = seen{}
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(method, target, nil))
		return rec
	}
	if rec := request(http.MethodGet, "/blocks"); rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("a network that is not open yet answered %d", rec.Code)
	}
	if rec := request(http.MethodGet, "/healthz"); rec.Code != http.StatusOK || rec.Body.String() != "ok" {
		t.Fatalf("/healthz before any network is open = %d", rec.Code)
	}
	for i, config := range networks {
		rec := request(http.MethodGet, "/servingz")
		if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), config.network.ID) {
			t.Fatalf("/servingz with %s not open = %d %s", config.network.ID, rec.Code, rec.Body.String())
		}
		var handler http.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			got = seen{config.network.ID, r.URL.Path, r.URL.RawPath, r.URL.RawQuery}
		})
		router.handlers[i].Store(&handler)
	}
	if rec := request(http.MethodGet, "/servingz"); rec.Code != http.StatusOK || rec.Body.String() != "ok" || got != (seen{}) {
		t.Fatalf("/servingz with every network open = %d %q, reached %+v", rec.Code, rec.Body.String(), got)
	}

	for target, want := range map[string]seen{
		"/":                                  {"mainnet", "/", "", ""},
		"/blocks?x=1":                        {"mainnet", "/blocks", "", "x=1"},
		"/api/v1/explorer/blocks":            {"mainnet", "/api/v1/explorer/blocks", "", ""},
		"/testnetwork":                       {"mainnet", "/testnetwork", "", ""},
		"/address/xpi1qq":                    {"mainnet", "/address/xpi1qq", "", ""},
		"/address/rxpi1qq":                   {"mainnet", "/address/rxpi1qq", "", ""},
		"/testnet":                           {"testnet", "/", "", ""},
		"/testnet/":                          {"testnet", "/", "", ""},
		"/testnet/readyz":                    {"testnet", "/readyz", "", ""},
		"/testnet/api/v1/explorer/blocks?a=": {"testnet", "/api/v1/explorer/blocks", "", "a="},
		"/testnet/address/txpi1qq":           {"testnet", "/address/txpi1qq", "", ""},
		"/testnet/tx/a%2fb":                  {"testnet", "/tx/a/b", "/tx/a%2fb", ""},
	} {
		if rec := request(http.MethodGet, target); rec.Code != http.StatusOK || got != want {
			t.Fatalf("GET %s = %d %+v, want %+v", target, rec.Code, got, want)
		}
	}
	for target, want := range map[string]string{
		"/mainnet":                   "/",
		"/mainnet/blocks?x=1":        "/blocks?x=1",
		"/address/txpi1qq":           "/testnet/address/txpi1qq",
		"/address/TXPI1QQ?tab=utxos": "/testnet/address/TXPI1QQ?tab=utxos",
		"/testnet/address/xpi1qq":    "/address/xpi1qq",
	} {
		rec := request(http.MethodGet, target)
		if rec.Code != http.StatusFound || rec.Header().Get("Location") != want || got.network != "" {
			t.Fatalf("GET %s = %d to %q, want a redirect to %q", target, rec.Code, rec.Header().Get("Location"), want)
		}
	}
	// A request that reads or writes data is never redirected, and an escaped
	// prefix cannot hide the escaped rest of the path from the path checks.
	if rec := request(http.MethodPost, "/mainnet/api/v1/explorer/branches/outputs"); rec.Code != http.StatusOK || got.network != "mainnet" {
		t.Fatalf("POST under the default network's name = %d %+v", rec.Code, got)
	}
	if rec := request(http.MethodGet, "/%74estnet/tx/a%2fb"); rec.Code != http.StatusBadRequest || got.network != "" {
		t.Fatalf("escaped network prefix = %d %+v", rec.Code, got)
	}
}

// One process serves mainnet at the root and testnet under /testnet, each
// page carrying its own network's configuration and the selector's list.
func TestOneProcessServesBothNetworks(t *testing.T) {
	registry, _ := canonicalRegistry(t)
	mainnet := registry.Profiles[registry.SigningProfiles["mainnet"]]
	node := &mainnetNode{binding: binding{ChainID: mainnet.SigningChainIDHex, Genesis: mainnet.GenesisChronikHex, IndexProfile: strings.Repeat("5a", 32)}}
	upstream := httptest.NewServer(node)
	defer upstream.Close()
	served, static, err := servedPair(t, upstream.URL, map[string]string{"EXPLORER_PUBLIC_HOST": "explorer.example"})
	if err != nil {
		t.Fatal(err)
	}
	router := newNetworkRouter(served)
	for i, network := range served {
		handler, closeNetwork, err := openNetwork(t.Context(), network.cfg, static, network.getenv)
		if err != nil || handler == nil {
			t.Fatalf("%s: %v", network.cfg.network.ID, err)
		}
		defer closeNetwork()
		router.handlers[i].Store(&handler)
	}
	get := func(host, target string) (int, string) {
		req := httptest.NewRequest(http.MethodGet, target, nil)
		req.Host = host
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec.Code, rec.Body.String()
	}
	list := `data-networks="[{&#34;id&#34;:&#34;mainnet&#34;,&#34;name&#34;:&#34;Mainnet&#34;,&#34;base&#34;:&#34;&#34;},` +
		`{&#34;id&#34;:&#34;testnet&#34;,&#34;name&#34;:&#34;Testnet&#34;,&#34;base&#34;:&#34;/testnet&#34;}]"`
	for target, want := range map[string][]string{
		"/":               {list, `data-network-base=""`, `<p class="network-label">LOTUS</p>`, `aria-label="Network" hidden`},
		"/blocks":         {list, `data-network-base=""`},
		"/testnet":        {list, `data-network-base="/testnet"`, "TESTNET · LOTUS", `aria-label="Network">`},
		"/testnet/blocks": {list, `data-network-base="/testnet"`},
	} {
		code, body := get("explorer.example", target)
		for _, text := range want {
			if code != http.StatusOK || !strings.Contains(body, text) {
				t.Fatalf("GET %s = %d %s, want %s", target, code, body, text)
			}
		}
	}
	// Mainnet with only its genesis is ready and answers; block 1 is absent, not an error.
	if code, body := get("explorer.example", "/readyz"); code != http.StatusOK {
		t.Fatalf("mainnet /readyz = %d %s", code, body)
	}
	if code, body := get("explorer.example", "/api/v1/explorer/status"); code != http.StatusOK || !strings.Contains(body, mainnet.GenesisRPCHex) {
		t.Fatalf("mainnet status = %d %s", code, body)
	}
	if code, body := get("explorer.example", "/api/v1/explorer/blocks/by-height/1"); code != http.StatusNotFound || !strings.Contains(body, "not_in_covered_chain") {
		t.Fatalf("mainnet block 1 = %d %s", code, body)
	}
	// The testnet node here is unreachable: only testnet is unready.
	if code, _ := get("explorer.example", "/testnet/readyz"); code != http.StatusServiceUnavailable {
		t.Fatalf("testnet /readyz with its node down = %d", code)
	}
	if code, _ := get("explorer.example", "/testnet/api/v1/explorer/status"); code != http.StatusServiceUnavailable {
		t.Fatalf("testnet status with its node down = %d", code)
	}
	for _, path := range node.read() {
		if strings.Contains(path, "testnet") {
			t.Fatalf("the mainnet node was asked for %s", path)
		}
	}
	// The public site answers to its one configured Host, on every network.
	for _, target := range []string{"/", "/testnet/blocks", "/testnet/api/v1/explorer/status"} {
		if code, _ := get("explorer.lotus.net", target); code != http.StatusMisdirectedRequest {
			t.Fatalf("GET %s for another Host = %d", target, code)
		}
	}
	if code, _ := get("explorer.example", "/testnet/not-a-page"); code != http.StatusNotFound {
		t.Fatalf("an unknown path under a network = %d", code)
	}
}
