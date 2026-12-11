package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"regexp"
	"strings"
)

type walletLinkProfile struct {
	ID                        string `json:"id"`
	Checkpoint                string `json:"checkpoint"`
	AddressHRP                string `json:"addressHrp"`
	Network                   string `json:"network"`
	genesis, chainID, indexID string
	coinbaseMaturity          uint64
}

type walletRegistryEntry struct {
	Status           string `json:"status"`
	OwnerApproved    bool   `json:"owner_approved"`
	ReleaseEnabled   bool   `json:"release_eligible"`
	ExtSigning       *bool  `json:"extension_signing_enabled"`
	Network          string `json:"rpc_network"`
	AddressHRP       string `json:"native_address_hrp"`
	Version          int    `json:"native_transaction_version"`
	HashOrder        string `json:"rpc_genesis_byte_order"`
	Genesis          string `json:"genesis_rpc_hex"`
	ChronikGenesis   string `json:"genesis_chronik_hex"`
	ChainID          string `json:"signing_chain_id_hex"`
	IndexID          string `json:"chronik_index_profile_id"`
	Checkpoint       string `json:"block_1_rpc_hex"`
	DaemonSHA        string `json:"daemon_sha256"`
	Commit           string `json:"source_commit"`
	Tree             string `json:"source_tree"`
	CAIP2            string `json:"caip2"`
	CoinbaseMaturity uint64 `json:"coinbase_maturity_blocks"`
}

const walletAddressAlphabet = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"

var walletLinkHash = regexp.MustCompile(`^[a-f0-9]{64}$`)
var walletLinkRevision = regexp.MustCompile(`^[a-f0-9]{40}$`)

// walletChainIdentity is the identity of the running testnet chain: block
// one, and optionally the genesis block and the Chronik index profile.
type walletChainIdentity struct {
	checkpoint, genesis, indexID string
}

// qualifiedWalletLinkProfile accepts the registry only when its testnet entry
// records the given block one.
func qualifiedWalletLinkProfile(data []byte, digest, checkpoint string) (*walletLinkProfile, error) {
	return qualifiedWalletLinkProfileOn(data, digest, walletChainIdentity{checkpoint: checkpoint})
}

// qualifiedWalletLinkProfileOn checks the registry's testnet entry and binds
// it to a chain. With only block one given, the entry must record that block.
// With the genesis block and index profile given as well, the chain is the
// one the deployment names: the testnet is reset from time to time, and each
// reset replaces all three values while the registry entry stays as written.
func qualifiedWalletLinkProfileOn(data []byte, digest string, chain walletChainIdentity) (*walletLinkProfile, error) {
	failure := errors.New("Citizens wallet linking requires the pinned, owner-approved testnet registry")
	checkpoint := chain.checkpoint
	deployed := chain.genesis != "" || chain.indexID != ""
	got := sha256.Sum256(data)
	if hex.EncodeToString(got[:]) != digest {
		return nil, failure
	}
	var registry struct {
		Schema   string                         `json:"schema"`
		Active   map[string]string              `json:"active_profiles"`
		Profiles map[string]walletRegistryEntry `json:"profiles"`
	}
	if err := json.Unmarshal(data, &registry); err != nil || registry.Schema != "lotus-v2/network-profiles/1" {
		return nil, failure
	}
	id := registry.Active["testnet"]
	entry, found := registry.Profiles[id]
	if !found || id == "" || entry.Status != "implemented-testnet" || !entry.OwnerApproved || !entry.ReleaseEnabled ||
		entry.ExtSigning == nil || !*entry.ExtSigning || entry.Network != "test" || entry.AddressHRP != "txpi" ||
		entry.Version != 7 || entry.HashOrder != "native" || entry.Genesis != entry.ChronikGenesis ||
		(!deployed && entry.Checkpoint != checkpoint) ||
		!walletLinkRevision.MatchString(entry.Commit) || !walletLinkRevision.MatchString(entry.Tree) {
		return nil, failure
	}
	for _, field := range []string{entry.Genesis, entry.ChainID, entry.IndexID, entry.Checkpoint, entry.DaemonSHA} {
		if !walletLinkHash.MatchString(field) || field == strings.Repeat("0", 64) {
			return nil, failure
		}
	}
	if entry.CAIP2 != "bip122:"+entry.Genesis[:32] {
		return nil, failure
	}
	if deployed {
		for _, field := range []string{chain.genesis, chain.indexID, checkpoint} {
			if !walletLinkHash.MatchString(field) || field == strings.Repeat("0", 64) {
				return nil, failure
			}
		}
		entry.Genesis, entry.ChronikGenesis, entry.IndexID, entry.Checkpoint = chain.genesis, chain.genesis, chain.indexID, checkpoint
		entry.CAIP2 = "bip122:" + chain.genesis[:32]
	}
	for otherID, other := range registry.Profiles {
		if otherID != id && (other.CAIP2 == entry.CAIP2 || other.ChronikGenesis == entry.ChronikGenesis ||
			other.ChainID == entry.ChainID || other.IndexID == entry.IndexID || other.Checkpoint == entry.Checkpoint) {
			return nil, failure
		}
	}
	return &walletLinkProfile{ID: id, Checkpoint: checkpoint, AddressHRP: entry.AddressHRP, Network: entry.Network,
		genesis: entry.ChronikGenesis, chainID: entry.ChainID, indexID: entry.IndexID,
		coinbaseMaturity: entry.CoinbaseMaturity}, nil
}

func walletLinkFromEnvironment() (*walletLinkProfile, error) {
	file := os.Getenv("LOTUS_CITIZENS_WALLET_REGISTRY")
	digest := os.Getenv("LOTUS_CITIZENS_WALLET_REGISTRY_SHA256")
	chain := walletChainIdentity{
		checkpoint: os.Getenv("LOTUS_CITIZENS_WALLET_CHECKPOINT"),
		genesis:    os.Getenv("LOTUS_CITIZENS_WALLET_GENESIS"),
		indexID:    os.Getenv("LOTUS_CITIZENS_WALLET_INDEX_PROFILE"),
	}
	if file == "" && digest == "" && chain == (walletChainIdentity{}) {
		return nil, nil
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return nil, errors.New("Citizens cannot read the wallet link registry")
	}
	return qualifiedWalletLinkProfileOn(data, digest, chain)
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
