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

// fixedWalletChain serves profile as though a node had reported its block one.
func fixedWalletChain(profile walletLinkProfile) *walletChain {
	network := profile
	network.Checkpoint = ""
	return newWalletChain(network, func(context.Context) (string, error) { return profile.Checkpoint, nil })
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
			(err == nil && (profile.ID != "lotus-public-testnet-2" || profile.AddressHRP != "txpi" || profile.Network != "test")) {
			t.Fatalf("%s: %#v, %v after %d reads", step, profile, err, reads)
		}
	}
	expect("node not reachable yet", "", 1)
	recorder := httptest.NewRecorder()
	if _, ok := chain.forRequest(recorder, httptest.NewRequest("GET", walletLinkPath, nil)); ok || recorder.Code != http.StatusServiceUnavailable {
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
