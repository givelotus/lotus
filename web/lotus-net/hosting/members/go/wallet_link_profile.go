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
	Genesis          string `json:"genesis,omitempty"`
	CAIP2            string `json:"caip2,omitempty"`
	Checkpoint       string `json:"checkpoint"`
	AddressHRP       string `json:"addressHrp"`
	Network          string `json:"network"`
	coinbaseMaturity uint64
}

const walletAddressAlphabet = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"

// What Citizens knows about a network without asking a node. Nothing here
// identifies one particular chain: the testnet is reset from time to time.
var walletNetworks = map[string]walletLinkProfile{
	"testnet": {ID: "lotus-public-testnet-2", AddressHRP: "txpi", Network: "test"},
}

const walletChainMaxAge = 30 * time.Second

var errWalletChainUnavailable = errors.New("Citizens cannot read the chain from its node")

type walletChainAnchor struct {
	genesis  string
	blockOne string
}

// walletChain is the chain Citizens serves on its configured network. Genesis
// and block one are whatever the node reports. They label the wallet links,
// payouts, test funds, and wallet-auth chain requests that belong to the
// running chain, so after a testnet reset they follow the node automatically.
type walletChain struct {
	network walletLinkProfile
	read    func(context.Context) (walletChainAnchor, error)
	now     func() time.Time

	mu       sync.Mutex
	genesis  string
	blockOne string
	readAt   time.Time
}

func newWalletChain(network walletLinkProfile, read func(context.Context) (walletChainAnchor, error)) *walletChain {
	return &walletChain{network: network, read: read, now: time.Now}
}

// profile returns the network with the node's current genesis and block one.
// The node is asked again once the last answer is older than walletChainMaxAge.
// While the node cannot be reached the last answer stays in use.
func (c *walletChain) profile(ctx context.Context) (walletLinkProfile, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.blockOne == "" || c.now().Sub(c.readAt) >= walletChainMaxAge {
		anchor, err := c.read(ctx)
		if err == nil && walletLinkHash.MatchString(anchor.blockOne) &&
			(anchor.genesis == "" || walletLinkHash.MatchString(anchor.genesis)) {
			c.blockOne = anchor.blockOne
			if anchor.genesis != "" {
				c.genesis = anchor.genesis
			}
		}
		if c.blockOne == "" {
			return walletLinkProfile{}, errWalletChainUnavailable
		}
		// A failed read also waits out the interval before the next try.
		c.readAt = c.now()
	}
	profile := c.network
	profile.Checkpoint = c.blockOne
	if c.genesis != "" {
		profile.Genesis = c.genesis
		profile.CAIP2 = "bip122:" + c.genesis[:32]
	}
	return profile, nil
}

// forRequest is profile for a handler: it answers 503 when the chain is not
// yet known.
func (c *walletChain) forRequest(w http.ResponseWriter, r *http.Request) (walletLinkProfile, bool) {
	profile, err := c.profile(r.Context())
	if err != nil {
		authError(w, http.StatusServiceUnavailable, "The Lotus network is temporarily unavailable.")
		return walletLinkProfile{}, false
	}
	return profile, true
}

var walletLinkHash = regexp.MustCompile(`^[a-f0-9]{64}$`)

// walletNetworkFromEnvironment reads the one network setting. Unset means
// wallet linking is off.
//
// Mainnet, once it exists, has a fixed genesis block that belongs in this
// table and can be compared with the node's. The testnet has none to compare.
func walletNetworkFromEnvironment() (*walletLinkProfile, error) {
	name := os.Getenv("LOTUS_CITIZENS_NETWORK")
	if name == "" {
		return nil, nil
	}
	if name == "mainnet" {
		// Wallet linking and member mining exist only on the testnet so far.
		return nil, nil
	}
	network, known := walletNetworks[name]
	if !known {
		return nil, errors.New("LOTUS_CITIZENS_NETWORK must be testnet or mainnet")
	}
	return &network, nil
}

// The distribution address accepts only type-1 native key-hash addresses.
// The wire checksum constant is for the qualified testnet HRP.
func canonicalWalletLinkAddress(input string, profile walletLinkProfile) (string, bool) {
	address := strings.TrimSpace(input)
	if strings.IndexFunc(address, func(value rune) bool { return value > 127 }) >= 0 {
		return "", false
	}
	canonical := strings.ToLower(address)
	prefix := profile.AddressHRP + "1"
	if (address != canonical && address != strings.ToUpper(address)) ||
		profile.AddressHRP != "txpi" || !strings.HasPrefix(canonical, prefix) {
		return "", false
	}
	body := canonical[len(prefix):]
	if len(body) != 61 || body[0] != 'p' {
		return "", false
	}

	generators := [...]uint64{0x98f2bc8e61, 0x79b76d99e2, 0xf33e5fb3c4, 0xae2eabe2a8, 0x1e4f43e470}
	var checksum uint64 = 1
	for i := range len(body) {
		symbol := strings.IndexByte(walletAddressAlphabet, body[i])
		if symbol < 0 || (i == 52 && symbol&15 != 0) {
			return "", false
		}
		high := checksum >> 35
		checksum = (checksum&0x07ffffffff)<<5 ^ uint64(symbol)
		for j, generator := range generators {
			if high&(1<<j) != 0 {
				checksum ^= generator
			}
		}
	}
	if checksum != 0xadda0f1635 {
		return "", false
	}
	return canonical, true
}
