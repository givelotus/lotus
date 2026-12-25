package main

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const typedTestnetAddress = "txpi1pqurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurskah8uj7m"

// The mainnet address of the key hash in docs/lotus/addresses.md, and the
// branch leaf that document gives for it.
const (
	typedMainnetAddress = "xpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlmsxn7e05rp"
	typedMainnetBranch  = "ca8f5799ed929f3228759c15646b8bf67e407ebf477261f4021093dce28f4f48"
)

// fixedWalletChains serves each profile, under its network name, as though
// its node had reported that block one. The first is the default.
func fixedWalletChains(profiles ...walletLinkProfile) *walletChains {
	served := &walletChains{fallback: profiles[0].name, chains: map[string]*walletChain{}, payouts: map[string]*miningPayoutIndex{}}
	for _, profile := range profiles {
		served.chains[profile.name] = fixedWalletChain(profile)
	}
	return served
}

// fixedWalletChain serves profile as though a node had reported its block one.
func fixedWalletChain(profile walletLinkProfile) *walletChain {
	network := profile
	network.Checkpoint = ""
	return newWalletChain(network, func(context.Context) (string, error) { return profile.Checkpoint, nil })
}

// A network is served when it has a Chronik origin, and mainnet is the
// default wherever it is served. The earlier pair of settings still names one
// network and its node.
func TestWalletNetworkSetting(t *testing.T) {
	const relay, mutual = "http://10.70.0.11:19445", "https://citizens-mining.example.test:19446"
	for _, example := range []struct {
		name, mainnet, testnet, earlierNetwork, earlierOrigin string
		served, fallback                                      string // served "error" refuses to start; "" is linking off
	}{
		{"nothing set", "", "", "", "", "", ""},
		{"earlier pair names mainnet, no node", "", "", "mainnet", "", "", ""},
		{"earlier pair alone: the testnet deployment before this change", "", "", "testnet", mutual, "testnet", "testnet"},
		{"earlier pair alone, on mainnet", "", "", "mainnet", relay, "mainnet", "mainnet"},
		{"earlier pair names the testnet, no node", "", "", "testnet", "", "error", ""},
		{"earlier origin without its network", "", "", "", mutual, "error", ""},
		{"both networks", relay, mutual, "", "", "mainnet,testnet", "mainnet"},
		{"both networks beside the earlier pair", relay, mutual, "testnet", mutual, "mainnet,testnet", "mainnet"},
		{"mainnet beside the earlier testnet pair", relay, "", "testnet", mutual, "mainnet,testnet", "mainnet"},
		{"a network's own origin wins over the earlier one", relay, "", "mainnet", "https://unused.example.test", "mainnet", "mainnet"},
		{"mainnet only", relay, "", "", "", "mainnet", "mainnet"},
		{"testnet only", "", mutual, "", "", "testnet", "testnet"},
		{"unknown network", "", "", "regtest", "", "error", ""},
		{"unknown network beside good origins", relay, mutual, "regtest", "", "error", ""},
		{"public plain HTTP", "http://203.0.113.7:19445", "", "", "", "error", ""},
		{"plain HTTP by name", "http://relay.example.test:19445", "", "", "", "error", ""},
		{"origin with a path", relay + "/chronik", "", "", "", "error", ""},
	} {
		t.Run(example.name, func(t *testing.T) {
			t.Setenv("LOTUS_CITIZENS_MAINNET_CHRONIK_ORIGIN", example.mainnet)
			t.Setenv("LOTUS_CITIZENS_TESTNET_CHRONIK_ORIGIN", example.testnet)
			t.Setenv("LOTUS_CITIZENS_NETWORK", example.earlierNetwork)
			t.Setenv("LOTUS_CITIZENS_MINING_CHRONIK_ORIGIN", example.earlierOrigin)
			served, err := walletChainsFromEnvironment()
			if example.served == "error" {
				if err == nil {
					t.Fatalf("accepted: %#v", served)
				}
				return
			}
			if err != nil || (example.served == "") != (served == nil) {
				t.Fatalf("%#v, %v", served, err)
			}
			if served == nil {
				return
			}
			var names []string
			for _, name := range []string{"mainnet", "testnet"} {
				chain, index := served.chains[name], served.payouts[name]
				if chain == nil {
					continue
				}
				names = append(names, name)
				want := walletNetworks[name]
				if index == nil || index.chain != chain || chain.network != want || chain.network.AddressHRP == "" || chain.network.Checkpoint != "" {
					t.Fatalf("%s: %#v", name, chain.network)
				}
			}
			if strings.Join(names, ",") != example.served || served.fallback != example.fallback || len(served.chains) != len(names) {
				t.Fatalf("served %v by default %q", names, served.fallback)
			}
		})
	}
	// The prefixes and names are the registry's, through the generated bindings.
	mainnet, testnet := walletNetworks["mainnet"], walletNetworks["testnet"]
	if mainnet.AddressHRP != "xpi" || mainnet.Network != "main" || mainnet.ID != "lotus-mainnet" || mainnet.chainID != mainnetChainID ||
		testnet.AddressHRP != "txpi" || testnet.Network != "test" || testnet.chainID != "" {
		t.Fatalf("network table: %#v %#v", mainnet, testnet)
	}
}

// A request names its network; one that names none gets the default.
func TestWalletChainsPickTheRequestedNetwork(t *testing.T) {
	mainnet, testnet := walletNetworks["mainnet"], walletNetworks["testnet"]
	mainnet.Checkpoint, testnet.Checkpoint = strings.Repeat("a", 64), strings.Repeat("b", 64)
	for _, fallback := range []walletLinkProfile{mainnet, testnet} {
		other := testnet
		if fallback.name == "testnet" {
			other = mainnet
		}
		served := fixedWalletChains(fallback, other)
		for query, want := range map[string]struct {
			code    int
			profile walletLinkProfile
		}{
			"":                                 {http.StatusOK, fallback},
			"?network=mainnet":                 {http.StatusOK, mainnet},
			"?network=testnet":                 {http.StatusOK, testnet},
			"?network=regtest":                 {http.StatusNotFound, walletLinkProfile{}},
			"?network=":                        {http.StatusNotFound, walletLinkProfile{}},
			"?network=mainnet&network=testnet": {http.StatusBadRequest, walletLinkProfile{}},
		} {
			recorder := httptest.NewRecorder()
			profile, ok := served.forRequest(recorder, httptest.NewRequest("GET", walletLinkPath+query, nil))
			if ok != (want.code == http.StatusOK) || profile != want.profile || (!ok && recorder.Code != want.code) {
				t.Errorf("default %s, %q: %#v ok=%v status=%d", fallback.name, query, profile, ok, recorder.Code)
			}
		}
	}
	only := fixedWalletChains(testnet)
	recorder := httptest.NewRecorder()
	if _, ok := only.forRequest(recorder, httptest.NewRequest("GET", walletLinkPath+"?network=mainnet", nil)); ok || recorder.Code != http.StatusNotFound {
		t.Fatal("served a network that has no node:", recorder.Code)
	}
}

// Block one is the node's answer: it is not compared with anything, it is
// re-read after the interval, and a reset testnet simply reports another one.
func TestWalletChainFollowsTheNode(t *testing.T) {
	first, second := strings.Repeat("1", 64), strings.Repeat("2", 64)
	answer, failure, reads := "", errors.New("node unreachable"), 0
	clock := time.Unix(1_800_000_000, 0)
	chain := newWalletChain(walletNetworks["testnet"], func(context.Context) (string, error) {
		reads++
		if answer == "" {
			return "", failure
		}
		return answer, nil
	})
	chain.now = func() time.Time { return clock }
	expect := func(step, want string, wantReads int) {
		t.Helper()
		profile, err := chain.profile(t.Context())
		if (want == "") != (err != nil) || profile.Checkpoint != want || reads != wantReads ||
			(err == nil && (profile.ID != activeTestnetProfileID || profile.AddressHRP != "txpi" || profile.Network != "test")) {
			t.Fatalf("%s: %#v, %v after %d reads", step, profile, err, reads)
		}
	}
	expect("node not reachable yet", "", 1)
	recorder := httptest.NewRecorder()
	served := &walletChains{fallback: "testnet", chains: map[string]*walletChain{"testnet": chain}}
	if _, ok := served.forRequest(recorder, httptest.NewRequest("GET", walletLinkPath, nil)); ok || recorder.Code != http.StatusServiceUnavailable {
		t.Fatal("a request was served before the chain was known:", recorder.Code)
	}
	answer = first
	expect("first answer", first, 3)
	expect("answer reused inside the interval", first, 3)
	clock = clock.Add(walletChainMaxAge)
	answer = ""
	expect("last answer kept while the node is unreachable", first, 4)
	expect("a failed read waits out the interval", first, 4)
	clock = clock.Add(walletChainMaxAge)
	answer = "not a block hash"
	expect("malformed answer ignored", first, 5)
	clock = clock.Add(walletChainMaxAge)
	answer = second
	expect("testnet reset", second, 6)
}

func TestWalletLinkNativeAddress(t *testing.T) {
	profile := walletLinkProfile{AddressHRP: "txpi"}
	// Vectors from the shared Node PWA codec using a fixed 32-byte payload.
	for input, want := range map[string]bool{
		strings.Replace(strings.ToUpper(typedTestnetAddress), "K", "K", 1): false,
		typedTestnetAddress: true, " " + strings.ToUpper(typedTestnetAddress) + " ": true,
		"TXPI" + typedTestnetAddress[4:]:                                     false,
		typedTestnetAddress[:len(typedTestnetAddress)-1]:                     false,
		typedTestnetAddress[:len(typedTestnetAddress)-1] + "q":               false,
		"txpi1qqurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurslqenyxx2": false,
		"rxpi1pqurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qursn0rv2qyd": false,
		"txpi1pqurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qur397wv93d6": false,
	} {
		canonical, valid := canonicalWalletLinkAddress(input, profile)
		if valid != want || (want && canonical != typedTestnetAddress) {
			t.Errorf("unexpected validation for %q: %q valid=%v", input, canonical, valid)
		}
	}
}

// An address belongs to exactly one network: the same key hash is a different
// address on each, and neither network accepts the other's.
func TestWalletLinkAddressBelongsToOneNetwork(t *testing.T) {
	const testnetTwin = "txpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlms9cnlnqw2"
	mainnet, testnet := walletNetworks["mainnet"], walletNetworks["testnet"]
	for _, example := range []struct {
		input   string
		profile walletLinkProfile
		want    string
	}{
		{typedMainnetAddress, mainnet, typedMainnetAddress},
		{" " + strings.ToUpper(typedMainnetAddress) + " ", mainnet, typedMainnetAddress},
		{testnetTwin, testnet, testnetTwin},
		{typedMainnetAddress, testnet, ""},
		{testnetTwin, mainnet, ""},
		{typedTestnetAddress, mainnet, ""},
		{"t" + typedMainnetAddress, testnet, ""},
		{testnetTwin[1:], mainnet, ""},
		{"XPI" + typedMainnetAddress[3:], mainnet, ""},
		{typedMainnetAddress[:len(typedMainnetAddress)-1] + "q", mainnet, ""},
		{"rxpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlmsq2859j5u", mainnet, ""},
		{typedMainnetAddress, walletLinkProfile{AddressHRP: "rxpi"}, ""},
		{typedMainnetAddress, walletLinkProfile{}, ""},
	} {
		canonical, valid := canonicalWalletLinkAddress(example.input, example.profile)
		if valid != (example.want != "") || canonical != example.want {
			t.Errorf("%q on %q: %q valid=%v", example.input, example.profile.AddressHRP, canonical, valid)
		}
	}
}

// The saved-address check in the database admits the prefixes the registry
// names for mainnet and testnet, and no other.
func TestWalletLinkMigrationAdmitsBothNetworks(t *testing.T) {
	check := "CHECK (address ~ '^(" + mainnetAddressHRP + "|" + testnetAddressHRP + ")1p[" + walletAddressAlphabet + "]{60}$')"
	if !strings.Contains(walletLinkNetworksMigration, check) ||
		!strings.Contains(walletLinkNetworksMigration, "DROP CONSTRAINT IF EXISTS wallet_links_address_check") {
		t.Fatal("the wallet link migration does not admit exactly the registry's mainnet and testnet prefixes")
	}
}
