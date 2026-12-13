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

// fixedWalletChain serves profile as though a node had reported its genesis and block one.
func fixedWalletChain(profile walletLinkProfile) *walletChain {
	network := profile
	network.Genesis = ""
	network.CAIP2 = ""
	network.Checkpoint = ""
	return newWalletChain(network, func(context.Context) (walletChainAnchor, error) {
		return walletChainAnchor{genesis: profile.Genesis, blockOne: profile.Checkpoint}, nil
	})
}

func TestWalletNetworkSetting(t *testing.T) {
	for value, want := range map[string]string{"": "", "mainnet": "", "testnet": "txpi"} {
		t.Setenv("LOTUS_CITIZENS_NETWORK", value)
		network, err := walletNetworkFromEnvironment()
		if err != nil || (want == "") != (network == nil) || (network != nil && (network.AddressHRP != want || network.Checkpoint != "")) {
			t.Fatalf("%q: %#v, %v", value, network, err)
		}
	}
	t.Setenv("LOTUS_CITIZENS_NETWORK", "regtest")
	if _, err := walletNetworkFromEnvironment(); err == nil {
		t.Fatal("an unknown network was accepted")
	}
}

// Block one is the node's answer: it is not compared with anything, it is
// re-read after the interval, and a reset testnet simply reports another one.
func TestWalletChainFollowsTheNode(t *testing.T) {
	first, second := strings.Repeat("1", 64), strings.Repeat("2", 64)
	firstGenesis, secondGenesis := strings.Repeat("a", 64), strings.Repeat("b", 64)
	answer, genesisAnswer, failure, reads := "", "", errors.New("node unreachable"), 0
	clock := time.Unix(1_800_000_000, 0)
	chain := newWalletChain(walletNetworks["testnet"], func(context.Context) (walletChainAnchor, error) {
		reads++
		if answer == "" {
			return walletChainAnchor{}, failure
		}
		return walletChainAnchor{genesis: genesisAnswer, blockOne: answer}, nil
	})
	chain.now = func() time.Time { return clock }
	expect := func(step, want, wantGenesis string, wantReads int) {
		t.Helper()
		profile, err := chain.profile(t.Context())
		wantCAIP2 := ""
		if wantGenesis != "" {
			wantCAIP2 = "bip122:" + wantGenesis[:32]
		}
		if (want == "") != (err != nil) || profile.Checkpoint != want || profile.Genesis != wantGenesis || profile.CAIP2 != wantCAIP2 || reads != wantReads ||
			(err == nil && (profile.ID != "lotus-public-testnet-2" || profile.AddressHRP != "txpi" || profile.Network != "test")) {
			t.Fatalf("%s: %#v, %v after %d reads", step, profile, err, reads)
		}
	}
	expect("node not reachable yet", "", "", 1)
	recorder := httptest.NewRecorder()
	if _, ok := chain.forRequest(recorder, httptest.NewRequest("GET", walletLinkPath, nil)); ok || recorder.Code != http.StatusServiceUnavailable {
		t.Fatal("a request was served before the chain was known:", recorder.Code)
	}
	answer, genesisAnswer = first, firstGenesis
	expect("first answer", first, firstGenesis, 3)
	expect("answer reused inside the interval", first, firstGenesis, 3)
	clock = clock.Add(walletChainMaxAge)
	answer = ""
	expect("last answer kept while the node is unreachable", first, firstGenesis, 4)
	expect("a failed read waits out the interval", first, firstGenesis, 4)
	clock = clock.Add(walletChainMaxAge)
	answer = "not a block hash"
	expect("malformed answer ignored", first, firstGenesis, 5)
	clock = clock.Add(walletChainMaxAge)
	answer, genesisAnswer = second, secondGenesis
	expect("testnet reset", second, secondGenesis, 6)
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
