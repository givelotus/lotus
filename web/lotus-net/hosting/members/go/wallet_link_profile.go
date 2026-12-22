package main

import (
	"context"
	"errors"
	"net/http"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"
)

type walletLinkProfile struct {
	ID               string `json:"id"`
	Checkpoint       string `json:"checkpoint"`
	AddressHRP       string `json:"addressHrp"`
	Network          string `json:"network"`
	name             string // "mainnet" or "testnet": what a request calls it
	chainID          string // the one chain this network can be, when it has one
	coinbaseMaturity uint64
	rpcHashOrder     string
}

const walletAddressAlphabet = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"

// What Citizens knows about a network without asking a node, all of it from
// the network registry (network_profiles.generated.go). Mainnet is one chain,
// so a node that reports another chain ID is not read. The testnet is reset
// from time to time, so nothing here identifies one particular testnet chain.
var walletNetworks = map[string]walletLinkProfile{
	"mainnet": {
		ID:           mainnetProfileID,
		AddressHRP:   mainnetAddressHRP,
		Network:      mainnetRpcNetwork,
		name:         "mainnet",
		chainID:      mainnetChainID,
		rpcHashOrder: mainnetRpcHashOrder,
	},
	"testnet": {
		ID:           activeTestnetProfileID,
		AddressHRP:   testnetAddressHRP,
		Network:      testnetRpcNetwork,
		name:         "testnet",
		rpcHashOrder: activeTestnetRpcHashOrder,
	},
}

const walletChainMaxAge = 30 * time.Second

var errWalletChainUnavailable = errors.New("Citizens cannot read the chain from its node")

// walletChain is the chain Citizens serves on one network. Block one is
// whatever that network's node reports. It labels the wallet links, payouts
// and test funds that belong to the running chain, so after a testnet reset
// they start empty and nothing has to be changed here.
type walletChain struct {
	network walletLinkProfile
	read    func(context.Context) (string, error)
	now     func() time.Time

	mu       sync.Mutex
	blockOne string
	readAt   time.Time
}

func newWalletChain(network walletLinkProfile, read func(context.Context) (string, error)) *walletChain {
	return &walletChain{network: network, read: read, now: time.Now}
}

// profile returns the network with the node's current block one. The node is
// asked again once the last answer is older than walletChainMaxAge. While the
// node cannot be reached the last answer stays in use.
func (c *walletChain) profile(ctx context.Context) (walletLinkProfile, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.blockOne == "" || c.now().Sub(c.readAt) >= walletChainMaxAge {
		blockOne, err := c.read(ctx)
		if err == nil && walletLinkHash.MatchString(blockOne) {
			c.blockOne = blockOne
		}
		if c.blockOne == "" {
			return walletLinkProfile{}, errWalletChainUnavailable
		}
		// A failed read also waits out the interval before the next try.
		c.readAt = c.now()
	}
	profile := c.network
	profile.Checkpoint = c.blockOne
	return profile, nil
}

var walletLinkHash = regexp.MustCompile(`^[a-f0-9]{64}$`)

// walletChains is every network Citizens serves. A request picks one with
// ?network=mainnet or ?network=testnet; a request that names none gets
// mainnet, or the testnet where mainnet is not served.
type walletChains struct {
	fallback string
	chains   map[string]*walletChain
	payouts  map[string]*miningPayoutIndex
}

// forRequest returns the chain the request asks for. It answers 404 for a
// network this server does not serve and 503 while the chain is not yet known.
func (c *walletChains) forRequest(w http.ResponseWriter, r *http.Request) (walletLinkProfile, bool) {
	name := c.fallback
	if named, given := r.URL.Query()["network"]; given {
		if len(named) != 1 {
			authError(w, http.StatusBadRequest, "Name one Lotus network.")
			return walletLinkProfile{}, false
		}
		name = named[0]
	}
	chain := c.chains[name]
	if chain == nil {
		authError(w, http.StatusNotFound, "This account service does not serve that Lotus network.")
		return walletLinkProfile{}, false
	}
	profile, err := chain.profile(r.Context())
	if err != nil {
		authError(w, http.StatusServiceUnavailable, "The Lotus network is temporarily unavailable.")
		return walletLinkProfile{}, false
	}
	profile.name = name
	return profile, true
}

// walletChainsFromEnvironment reads which networks Citizens serves. A network
// is served when it has a Chronik origin, in
// LOTUS_CITIZENS_MAINNET_CHRONIK_ORIGIN or LOTUS_CITIZENS_TESTNET_CHRONIK_ORIGIN.
// With neither, wallet linking is off.
//
// LOTUS_CITIZENS_NETWORK and LOTUS_CITIZENS_MINING_CHRONIK_ORIGIN are the
// earlier pair, from when one deployment served one network: the first names
// the network of the second. They are still read, so a deployment that sets
// only that pair serves that one network as before, and one that sets both
// forms serves both networks.
func walletChainsFromEnvironment() (*walletChains, error) {
	origins := map[string]string{
		"mainnet": os.Getenv("LOTUS_CITIZENS_MAINNET_CHRONIK_ORIGIN"),
		"testnet": os.Getenv("LOTUS_CITIZENS_TESTNET_CHRONIK_ORIGIN"),
	}
	earlierNetwork, earlierOrigin := os.Getenv("LOTUS_CITIZENS_NETWORK"), os.Getenv("LOTUS_CITIZENS_MINING_CHRONIK_ORIGIN")
	if _, known := walletNetworks[earlierNetwork]; earlierNetwork != "" && !known {
		return nil, errors.New("LOTUS_CITIZENS_NETWORK must be testnet or mainnet")
	}
	if earlierOrigin != "" {
		if earlierNetwork == "" {
			return nil, errors.New("LOTUS_CITIZENS_MINING_CHRONIK_ORIGIN requires LOTUS_CITIZENS_NETWORK to name its network")
		}
		if origins[earlierNetwork] == "" {
			origins[earlierNetwork] = earlierOrigin
		}
	}
	if earlierNetwork == "testnet" && origins["testnet"] == "" {
		return nil, errors.New("LOTUS_CITIZENS_NETWORK=testnet requires a testnet Chronik origin: Citizens reads the chain from that node")
	}
	order := os.Getenv("LOTUS_CITIZENS_RPC_HASH_ORDER")
	if order != "" && order != "native" && order != "reverse-native" {
		return nil, errors.New("LOTUS_CITIZENS_RPC_HASH_ORDER must be native or reverse-native")
	}
	served := &walletChains{fallback: "testnet", chains: map[string]*walletChain{}, payouts: map[string]*miningPayoutIndex{}}
	for name, origin := range origins {
		if origin == "" {
			continue
		}
		network := walletNetworks[name]
		// The override exists for a testnet whose node reports the other order.
		if order != "" && name == "testnet" {
			network.rpcHashOrder = order
		}
		index, err := newMiningPayoutIndex(origin, &network)
		if err != nil {
			return nil, err
		}
		served.chains[name], served.payouts[name] = index.chain, index
	}
	if len(served.chains) == 0 {
		return nil, nil
	}
	// Mainnet is the default wherever it is served.
	if served.chains["mainnet"] != nil {
		served.fallback = "mainnet"
	}
	return served, nil
}

// The distribution address accepts only type-1 native key-hash addresses on
// the profile's network. The address rules are decodeLotusKeyhashAddress's.
func canonicalWalletLinkAddress(input string, profile walletLinkProfile) (string, bool) {
	// Case folding maps a few non-ASCII letters onto ASCII ones.
	if strings.IndexFunc(input, func(value rune) bool { return value > 127 }) >= 0 {
		return "", false
	}
	for _, network := range lotusNetworks {
		if network.HRP == profile.AddressHRP {
			canonical, _, err := decodeLotusKeyhashAddress(input, network)
			return canonical, err == nil
		}
	}
	return "", false
}
