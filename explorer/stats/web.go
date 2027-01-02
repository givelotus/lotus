package main

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	htmlpkg "html"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/givelotus/lotus/explorer/stats/chronikpb"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"google.golang.org/protobuf/proto"
)

const (
	dailyHistoryPath     = "/api/v1/stats/daily"
	maxRequestURLLen     = 32768
	defaultNodeHashOrder = "reverse-native"
)

var (
	publicHostPattern = regexp.MustCompile(`^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?(:[0-9]{1,5})?$`)
	networkIDPattern  = regexp.MustCompile(`^[a-z][a-z0-9]{0,15}$`)
	sha1HexPattern    = regexp.MustCompile(`^[0-9a-f]{40}$`)
	dailyQueryRe      = regexp.MustCompile(`^(?:from|to)=[0-9]{4}-[0-9]{2}-[0-9]{2}&(?:from|to)=[0-9]{4}-[0-9]{2}-[0-9]{2}$`)
)

type networkProfileRegistry struct {
	Schema          string                    `json:"schema"`
	ActiveProfiles  map[string]string         `json:"active_profiles"`
	SigningProfiles map[string]string         `json:"signing_profiles"`
	Profiles        map[string]networkProfile `json:"profiles"`
}

type networkProfile struct {
	Status                  string `json:"status"`
	RPCNetwork              string `json:"rpc_network"`
	NativeAddressHRP        string `json:"native_address_hrp"`
	OwnerApproved           bool   `json:"owner_approved"`
	ReleaseEligible         bool   `json:"release_eligible"`
	ExtensionSigningEnabled bool   `json:"extension_signing_enabled"`
	RPCGenesisByteOrder     string `json:"rpc_genesis_byte_order"`
	GenesisRPCHex           string `json:"genesis_rpc_hex"`
	GenesisChronikHex       string `json:"genesis_chronik_hex"`
	SigningChainIDHex       string `json:"signing_chain_id_hex"`
	SigningNetworkName      string `json:"signing_network_name"`
	ChronikIndexProfileID   string `json:"chronik_index_profile_id"`
	Block1RPCHex            string `json:"block_1_rpc_hex"`
	SourceCommit            string `json:"source_commit"`
	SourceTree              string `json:"source_tree"`
	DaemonSHA256            string `json:"daemon_sha256"`
}

// signs reports whether the registry names this profile as a network wallets
// sign for today.
func (r networkProfileRegistry) signs(profileID string) bool {
	for _, id := range r.SigningProfiles {
		if id == profileID {
			return true
		}
	}
	return false
}

// pinsGenesis is the one rule for which network is identified by its genesis
// block alone: Lotus mainnet, as named by the registry. Its first block can
// take days to mine and can be replaced like any other, so nothing may wait
// for it or pin it. Every other network keeps a block-1 checkpoint.
func (r networkProfileRegistry) pinsGenesis(profileID string) bool {
	profile, ok := r.Profiles[profileID]
	return ok && r.Schema == "lotus-v2/network-profiles/1" && profileID == r.SigningProfiles["mainnet"] &&
		profile.RPCNetwork == "main" && profile.NativeAddressHRP == "xpi" &&
		hashPattern.MatchString(profile.GenesisChronikHex) && profile.GenesisChronikHex != zeroHash &&
		convertNodeHash(profile.GenesisRPCHex, profile.RPCGenesisByteOrder) == profile.GenesisChronikHex
}

// networkInfo is one entry of the page's network selector. Base is the path
// prefix that names the network in a request: empty for the default network.
type networkInfo struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Base string `json:"base"`
}

type webConfig struct {
	deployed     bool
	hostedReview bool
	// public is the canonical public site: one Host, the read-route allowlist
	// and the registry bundled with the release. --public-testnet is the same
	// and also requires the testnet profile.
	public           bool
	publicTestnet    bool
	publicHost       string
	canonicalHost    bool
	pinned           bool
	listenAddr       string
	port             int
	chronikOrigin    *url.URL
	chronikAPIPrefix string
	statsOrigin      *url.URL
	poolOrigin       *url.URL
	nodesRPCPassword string
	staticDir        string
	profileRegistry  string
	statsDatabaseURL string
	managedSuffix    string

	binding          binding
	statsIdentity    identity
	checkpointWire   string
	nodeHashOrder    string
	watchResetBranch bool
	networkLabel     string
	testnetReference bool
	// rewardBasis is what this network's energy-spend reference divides by.
	rewardBasis rewardBasis
	liveTraffic bool
	// network and networks are set when one process serves several networks
	// (EXPLORER_NETWORKS); nativeHrp and networkName come from the profile.
	network     networkInfo
	networks    []networkInfo
	nativeHrp   string
	networkName string
	// indexProfileFromNode is set for mainnet when no index profile is
	// configured: it is read from the node before anything is served.
	indexProfileFromNode bool
}

func (cfg *webConfig) setIndexProfile(profile string) {
	cfg.binding.IndexProfile = profile
	cfg.statsIdentity.Binding.IndexProfile = profile
	cfg.indexProfileFromNode = false
}

func parseWebConfig(args []string, getenv func(string) string, staticFS fs.FS) (webConfig, error) {
	var cfg webConfig
	var portStr string
	var chronikStr string
	var statsStr string

	for i := 0; i < len(args); i++ {
		switch args[i] {
		case "--deployed":
			cfg.deployed = true
		case "--hosted-review":
			cfg.hostedReview = true
		case "--public":
			cfg.public = true
		case "--public-testnet":
			cfg.public, cfg.publicTestnet = true, true
		case "--pinned":
			cfg.pinned = true
		case "--port":
			if i+1 >= len(args) {
				return cfg, errors.New("missing value for --port")
			}
			i++
			portStr = args[i]
		case "--listen":
			if i+1 >= len(args) {
				return cfg, errors.New("missing value for --listen")
			}
			i++
			cfg.listenAddr = args[i]
		case "--chronik-origin", "--api":
			if i+1 >= len(args) {
				return cfg, errors.New("missing value for --chronik-origin")
			}
			i++
			chronikStr = args[i]
		case "--chronik-api-prefix":
			if i+1 >= len(args) {
				return cfg, errors.New("missing value for --chronik-api-prefix")
			}
			i++
			cfg.chronikAPIPrefix = args[i]
		case "--stats-api":
			if i+1 >= len(args) {
				return cfg, errors.New("missing value for --stats-api")
			}
			i++
			statsStr = args[i]
		case "--static-dir":
			if i+1 >= len(args) {
				return cfg, errors.New("missing value for --static-dir")
			}
			i++
			cfg.staticDir = args[i]
		case "--profile-registry":
			if i+1 >= len(args) {
				return cfg, errors.New("missing value for --profile-registry")
			}
			i++
			cfg.profileRegistry = args[i]
		default:
			return cfg, fmt.Errorf("unknown web flag: %s", args[i])
		}
	}

	if cfg.hostedReview && (cfg.deployed || cfg.public) {
		return cfg, errors.New("hosted review runs as a separate loopback mode")
	}
	cfg.canonicalHost = cfg.hostedReview || cfg.public
	cfg.publicHost = getenv("EXPLORER_PUBLIC_HOST")
	if !publicHostPattern.MatchString(cfg.host()) {
		return cfg, errors.New("EXPLORER_PUBLIC_HOST must be a lowercase host name, with an optional port")
	}
	cfg.pinned = cfg.pinned || cfg.deployed || cfg.canonicalHost

	if cfg.staticDir == "" {
		cfg.staticDir = getenv("EXPLORER_STATIC_DIR")
	}
	// Public admission always reads the release's embedded registry.
	if cfg.staticDir != "" && !cfg.public {
		staticFS = os.DirFS(cfg.staticDir)
	}

	if cfg.listenAddr == "" {
		if portStr == "" && cfg.deployed {
			portStr = getenv("PORT")
			if portStr == "" {
				portStr = "8080"
			}
		}
		if portStr == "" {
			return cfg, errors.New("supply --port 0 (ephemeral) or a local port")
		}
		p, err := strconv.Atoi(portStr)
		if err != nil || !digits.MatchString(portStr) || p < 0 || p > 65535 {
			return cfg, errors.New("supply --port 0 (ephemeral) or a local port")
		}
		cfg.port = p
		host := "127.0.0.1"
		if cfg.deployed {
			host = "0.0.0.0"
		}
		cfg.listenAddr = net.JoinHostPort(host, strconv.Itoa(p))
	}

	if chronikStr == "" {
		chronikStr = getenv("CHRONIK_ORIGIN")
	}
	if chronikStr != "" {
		u, err := validateChronikOrigin(chronikStr, cfg.deployed)
		if err != nil {
			return cfg, err
		}
		cfg.chronikOrigin = u
	} else if cfg.deployed {
		return cfg, errors.New("Chronik must use an HTTP(S) origin without credentials, a path, or a query")
	}

	if cfg.chronikAPIPrefix == "" {
		cfg.chronikAPIPrefix = getenv("CHRONIK_API_PREFIX")
	}
	if !chronikMountPrefixes[cfg.chronikAPIPrefix] {
		return cfg, errors.New("CHRONIK_API_PREFIX must be empty or /chronik")
	}

	if statsStr == "" {
		statsStr = getenv("STATS_API_ORIGIN")
	}
	if statsStr != "" {
		u, err := validateStatsOrigin(statsStr, cfg.pinned, cfg.deployed)
		if err != nil {
			return cfg, err
		}
		cfg.statsOrigin = u
	}

	if raw := getenv("POOL_ORIGIN"); raw != "" {
		u, err := validateOriginBase(raw)
		if err != nil {
			return cfg, errors.New("POOL_ORIGIN must be an HTTP(S) origin without credentials, a path, or a query")
		}
		cfg.poolOrigin = u
	}

	cfg.nodesRPCPassword = getenv("NODES_RPC_PASSWORD")
	cfg.statsDatabaseURL = getenv("STATS_DATABASE_URL")
	cfg.managedSuffix = getenv("STATS_MANAGED_ROLE_SUFFIX")
	liveEnv := strings.ToLower(strings.TrimSpace(getenv("EXPLORER_LIVE_TRAFFIC")))
	cfg.liveTraffic = cfg.chronikOrigin != nil && liveEnv != "0" && liveEnv != "false"

	if cfg.pinned {
		if err := loadPinnedProfile(&cfg, getenv, staticFS); err != nil {
			return cfg, err
		}
	} else {
		cfg.nodeHashOrder = defaultNodeHashOrder
	}

	return cfg, nil
}

func normalizeNodeHashOrder(order string) (string, error) {
	if order == "" {
		return defaultNodeHashOrder, nil
	}
	if order == "native" || order == "reverse-native" {
		return order, nil
	}
	return "", fmt.Errorf("unsupported node hash order: %s", order)
}

// host is the one Host the canonical public site answers to.
func (cfg webConfig) host() string {
	if cfg.publicHost != "" {
		return cfg.publicHost
	}
	return "explorer.lotus.net"
}

func (cfg webConfig) hashOrder() string {
	if cfg.nodeHashOrder != "" {
		return cfg.nodeHashOrder
	}
	return defaultNodeHashOrder
}

func formatHashBytes(b []byte, order string) string {
	if order == "" {
		order = defaultNodeHashOrder
	}
	if order == "reverse-native" && len(b) > 0 {
		out := slices.Clone(b)
		slices.Reverse(out)
		return hex.EncodeToString(out)
	}
	return hex.EncodeToString(b)
}

func formatHashBytes32(b []byte, order string) string {
	if len(b) == 0 {
		return zeroHash
	}
	return formatHashBytes(b, order)
}

func parseHashBytes(s, order string) ([]byte, error) {
	resolved, err := normalizeNodeHashOrder(order)
	if err != nil {
		return nil, err
	}
	if len(s) != 64 || !lowerHexPattern.MatchString(s) {
		return nil, errBranchQueryJSON
	}
	raw, err := hex.DecodeString(s)
	if err != nil {
		return nil, err
	}
	if resolved == "reverse-native" {
		slices.Reverse(raw)
	}
	return raw, nil
}

func displayBinding(b binding, order string) binding {
	if order == "" {
		order = defaultNodeHashOrder
	}
	return binding{
		ChainID:      b.ChainID,
		Genesis:      convertNodeHash(b.Genesis, order),
		IndexProfile: b.IndexProfile,
	}
}

func displayIdentity(id identity, order string) identity {
	if order == "" {
		order = defaultNodeHashOrder
	}
	return identity{
		Profile:  id.Profile,
		Binding:  displayBinding(id.Binding, order),
		BlockOne: convertNodeHash(id.BlockOne, order),
	}
}

func displayStatus(st sourceStatus, order string) sourceStatus {
	if order == "" {
		order = defaultNodeHashOrder
	}
	out := st
	out.Binding = displayBinding(st.Binding, order)
	if out.Indexed.Hash != "" {
		out.Indexed.Hash = convertNodeHash(out.Indexed.Hash, order)
	}
	if out.Authority.Hash != "" {
		out.Authority.Hash = convertNodeHash(out.Authority.Hash, order)
	}
	return out
}

func resolveStatsHashOrder(profileID string, getenv func(string) string, staticFS fs.FS) (string, error) {
	if envOrder := getenv("STATS_RPC_GENESIS_BYTE_ORDER"); envOrder != "" {
		if envOrder == "native" || envOrder == "reverse-native" {
			return envOrder, nil
		}
		return "", errors.New("STATS_RPC_GENESIS_BYTE_ORDER must be native or reverse-native")
	}
	if profileID != "" {
		for _, reg := range statsRegistries(getenv, staticFS) {
			profile, ok := reg.Profiles[profileID]
			if ok && (profile.RPCGenesisByteOrder == "native" || profile.RPCGenesisByteOrder == "reverse-native") {
				return profile.RPCGenesisByteOrder, nil
			}
		}
	}
	return defaultNodeHashOrder, nil
}

// statsRegistries lists the registries a statistics process can read, in the
// order it trusts them: the configured file, the one bundled with the
// release, then the repository's.
func statsRegistries(getenv func(string) string, staticFS fs.FS) []networkProfileRegistry {
	var blobs [][]byte
	if regPath := getenv("LOTUS_PROFILE_REGISTRY"); regPath != "" {
		if data, err := os.ReadFile(regPath); err == nil {
			blobs = append(blobs, data)
		}
	}
	if staticFS != nil {
		if data, err := fs.ReadFile(staticFS, "dist/network-profiles.json"); err == nil {
			blobs = append(blobs, data)
		}
	}
	if data, err := os.ReadFile(filepath.Join("..", "..", "docs", "lotus", "network-profiles", "v1.json")); err == nil {
		blobs = append(blobs, data)
	}
	var registries []networkProfileRegistry
	for _, data := range blobs {
		var reg networkProfileRegistry
		if json.Unmarshal(data, &reg) == nil {
			registries = append(registries, reg)
		}
	}
	return registries
}

// statsIdentityFromEnv reads the chain a statistics process is bound to.
// STATS_BLOCK_ONE is required, in Chronik byte order, for every network but
// mainnet. Mainnet is pinned to its genesis block: STATS_BLOCK_ONE must be
// unset, and STATS_INDEX_PROFILE may be unset too, in which case the caller
// reads the index profile from the node (the identity is not valid until then).
func statsIdentityFromEnv(getenv func(string) string, staticFS fs.FS) (identity, error) {
	id := identity{Profile: getenv("STATS_PROFILE"), BlockOne: getenv("STATS_BLOCK_ONE"), Binding: binding{
		ChainID: getenv("STATS_SIGNING_CHAIN"), Genesis: getenv("STATS_GENESIS"),
		IndexProfile: getenv("STATS_INDEX_PROFILE"),
	}}
	mainnet := false
	for _, reg := range statsRegistries(getenv, staticFS) {
		if profile, ok := reg.Profiles[id.Profile]; ok {
			mainnet = reg.pinsGenesis(id.Profile) && id.Binding.Genesis == profile.GenesisChronikHex &&
				id.Binding.ChainID == profile.SigningChainIDHex
			break
		}
	}
	switch {
	case mainnet && id.BlockOne != "":
		return identity{}, errors.New("mainnet is pinned to its genesis block: unset STATS_BLOCK_ONE")
	case mainnet:
		id.BlockOne = id.Binding.Genesis
	case id.BlockOne == id.Binding.Genesis:
		return identity{}, errors.New("STATS_BLOCK_ONE must be the block-1 hash; only mainnet is pinned to its genesis block")
	}
	return id, nil
}

// awaitNodeIndexProfile reads the Chronik index profile from the node's
// status, once the node reports the expected signing chain and genesis. The
// index profile is not written in the registry for mainnet; the node is its
// source. It retries until the node answers or ctx ends, so a node that is
// down delays the caller instead of failing it.
func awaitNodeIndexProfile(ctx context.Context, client *http.Client, statusURL *url.URL, want binding) (string, error) {
	for attempt := 0; ; attempt++ {
		readCtx, cancel := context.WithTimeout(ctx, readyCheckDeadline)
		remote, err := readBoundedURL(readCtx, client, statusURL, http.MethodGet, nil, proxyMaxResponseBytes,
			http.Header{"Accept": {"application/x-protobuf"}})
		cancel()
		var status chronikpb.LotusStatusResponse
		reason := "the node did not answer"
		if err == nil && remote.status == http.StatusOK && proto.Unmarshal(remote.bytes, &status) == nil {
			got, ok := pbBinding(status.GetBinding())
			if ok && got.ChainID == want.ChainID && got.Genesis == want.Genesis && got.IndexProfile != zeroHash {
				return got.IndexProfile, nil
			}
			reason = "the node is on another chain"
		}
		if attempt%30 == 0 {
			log.Printf("waiting to read the index profile from the node: %s", reason)
		}
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(2 * time.Second):
		}
	}
}

// convertNodeHash maps between digest hex and a node hash field in either direction.
func convertNodeHash(hash, order string) string {
	if !hashPattern.MatchString(hash) {
		return ""
	}
	switch order {
	case "native":
		return hash
	case "reverse-native":
		raw, _ := hex.DecodeString(hash)
		slices.Reverse(raw)
		return hex.EncodeToString(raw)
	default:
		return ""
	}
}

func loadPinnedProfile(cfg *webConfig, getenv func(string) string, staticFS fs.FS) error {
	envRegistry := getenv("LOTUS_PROFILE_REGISTRY")
	if cfg.public && (envRegistry != "" || cfg.profileRegistry != "") {
		return errors.New("the public explorer uses the canonical registry bundled with its release")
	}
	regPath := cfg.profileRegistry
	if regPath == "" {
		regPath = envRegistry
	}

	var regBytes []byte
	var err error
	if regPath != "" {
		regBytes, err = os.ReadFile(regPath)
	} else if cfg.public || cfg.deployed {
		regBytes, err = fs.ReadFile(staticFS, "dist/network-profiles.json")
	} else {
		regBytes, err = fs.ReadFile(staticFS, "dist/network-profiles.json")
		if err != nil {
			regBytes, err = os.ReadFile(filepath.Join("..", "..", "docs", "lotus", "network-profiles", "v1.json"))
		}
	}
	if err != nil {
		return fmt.Errorf("could not load network profile registry: %w", err)
	}

	var registry networkProfileRegistry
	if err := json.Unmarshal(regBytes, &registry); err != nil {
		return fmt.Errorf("invalid network profile registry: %w", err)
	}
	profileID := getenv("LOTUS_PROFILE")
	profile, ok := registry.Profiles[profileID]
	checkpoint := getenv("LOTUS_BLOCK_ONE_RPC")
	mainnet := registry.pinsGenesis(profileID)
	if cfg.publicTestnet && mainnet {
		return errors.New("select the owner-approved, qualified public testnet from the canonical profile registry")
	}
	if mainnet && checkpoint != "" {
		return errors.New("mainnet is pinned to its genesis block: unset LOTUS_BLOCK_ONE_RPC")
	}

	privateTestnetReview := !cfg.deployed && !cfg.public &&
		registry.Schema == "lotus-v2/release-testnet-review/1" &&
		ok && profile.Status == "provisional-daemon" && profile.RPCNetwork == "test" &&
		profile.NativeAddressHRP == "txpi" && !profile.OwnerApproved &&
		!profile.ReleaseEligible && !profile.ExtensionSigningEnabled

	qualifiedPublicTestnet := registry.Schema == "lotus-v2/network-profiles/1" &&
		ok && profileID == registry.ActiveProfiles["testnet"] &&
		profile.Status == "implemented-testnet" && profile.OwnerApproved &&
		profile.ReleaseEligible && profile.RPCNetwork == "test" &&
		profile.NativeAddressHRP == "txpi" && hashPattern.MatchString(profile.GenesisChronikHex) &&
		convertNodeHash(profile.GenesisRPCHex, profile.RPCGenesisByteOrder) == profile.GenesisChronikHex &&
		sha1HexPattern.MatchString(profile.SourceCommit) &&
		sha1HexPattern.MatchString(profile.SourceTree) &&
		hashPattern.MatchString(profile.DaemonSHA256)

	if cfg.public && !mainnet {
		if !qualifiedPublicTestnet {
			return errors.New("select mainnet or the owner-approved, qualified public testnet from the canonical profile registry")
		}
		if !hashPattern.MatchString(checkpoint) {
			return errors.New("the explorer checkpoint must be a 64-hex block-1 RPC hash")
		}
		if checkpoint != profile.Block1RPCHex {
			return errors.New("the explorer checkpoint differs from the canonical public testnet")
		}
	}

	signingChain := profile.SigningChainIDHex
	if v := getenv("LOTUS_SIGNING_CHAIN"); v != "" {
		signingChain = v
	}
	genesisChronik := profile.GenesisChronikHex
	if v := getenv("LOTUS_GENESIS_CHRONIK"); v != "" {
		genesisChronik = v
	} else if v := getenv("LOTUS_GENESIS"); v != "" {
		genesisChronik = v
	}
	indexProfile := profile.ChronikIndexProfileID
	if v := getenv("LOTUS_INDEX_PROFILE"); v != "" {
		indexProfile = v
	}
	matchesRegistry := signingChain == profile.SigningChainIDHex && genesisChronik == profile.GenesisChronikHex &&
		indexProfile == profile.ChronikIndexProfileID
	if cfg.public && !mainnet && !matchesRegistry {
		return errors.New("the explorer chain binding differs from the canonical public testnet")
	}
	checkpointWire := convertNodeHash(checkpoint, profile.RPCGenesisByteOrder)
	if mainnet {
		if signingChain != profile.SigningChainIDHex || genesisChronik != profile.GenesisChronikHex {
			return errors.New("the explorer chain binding differs from mainnet in the profile registry")
		}
		checkpointWire = genesisChronik
		cfg.indexProfileFromNode = indexProfile == ""
	} else if checkpointWire != "" && checkpointWire == genesisChronik {
		return errors.New("LOTUS_BLOCK_ONE_RPC must be the block-1 hash; only mainnet is pinned to its genesis block")
	}

	if cfg.chronikOrigin == nil || !ok ||
		(cfg.hostedReview && !privateTestnetReview) ||
		(registry.Schema != "lotus-v2/network-profiles/1" && !privateTestnetReview) ||
		profile.SourceCommit == "" ||
		!hashPattern.MatchString(signingChain) ||
		!hashPattern.MatchString(genesisChronik) ||
		(!hashPattern.MatchString(indexProfile) && !cfg.indexProfileFromNode) ||
		checkpointWire == "" {
		return errors.New("select a generated Lotus profile and, except on mainnet, a trusted instance block-1 RPC hash")
	}

	cfg.testnetReference = qualifiedPublicTestnet && matchesRegistry && checkpoint == profile.Block1RPCHex
	cfg.rewardBasis = unobservedReward
	if cfg.testnetReference || mainnet {
		cfg.rewardBasis = rewardShare
	}
	switch {
	case profile.RPCNetwork == "regtest":
		cfg.networkLabel = "PRIVATE REGTEST · LOTUS · TEST FUNDS ONLY"
	case profile.RPCNetwork == "test" && (cfg.canonicalHost || cfg.deployed):
		cfg.networkLabel = "TESTNET · LOTUS"
	case profile.RPCNetwork == "test":
		cfg.networkLabel = "PRIVATE TESTNET · LOTUS"
	default:
		cfg.networkLabel = "LOTUS"
	}
	// The profile's address prefix names the network's addresses, for watches
	// and for sending an address opened under the wrong network to its own.
	cfg.nativeHrp = profile.NativeAddressHRP
	cfg.networkName = map[string]string{"main": "Mainnet", "test": "Testnet", "regtest": "Regtest"}[profile.RPCNetwork]
	cfg.binding = binding{
		ChainID:      signingChain,
		Genesis:      genesisChronik,
		IndexProfile: indexProfile,
	}
	cfg.checkpointWire = checkpointWire
	cfg.nodeHashOrder = profile.RPCGenesisByteOrder
	// Every network the registry signs for hashes branches with the current
	// label; only an older retained profile keeps the earlier one.
	cfg.watchResetBranch = matchesRegistry && profile.SigningNetworkName != "" && registry.signs(profileID)
	cfg.statsIdentity = identity{
		Profile:  profileID,
		Binding:  cfg.binding,
		BlockOne: cfg.checkpointWire,
	}
	return nil
}

// responseBuffer captures an in-process http.Handler response with zero TCP hop.
type responseBuffer struct {
	header http.Header
	code   int
	body   bytes.Buffer
}

func newResponseBuffer() *responseBuffer {
	return &responseBuffer{header: make(http.Header), code: http.StatusOK}
}

func (b *responseBuffer) Header() http.Header         { return b.header }
func (b *responseBuffer) WriteHeader(statusCode int)  { b.code = statusCode }
func (b *responseBuffer) Write(p []byte) (int, error) { return b.body.Write(p) }

func makeInProcessStatsReader(h http.Handler) statsReadFunc {
	return func(ctx context.Context, pathAndQuery string) ([]byte, error) {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://in-process"+pathAndQuery, nil)
		if err != nil {
			return nil, err
		}
		buf := newResponseBuffer()
		h.ServeHTTP(buf, req)
		if buf.code != http.StatusOK {
			return nil, fmt.Errorf("in-process stats returned HTTP %d", buf.code)
		}
		return buf.body.Bytes(), nil
	}
}

func makeHTTPStatsReader(client *http.Client, origin *url.URL) statsReadFunc {
	return func(ctx context.Context, pathAndQuery string) ([]byte, error) {
		resp, err := readBoundedHTTP(ctx, client, origin, pathAndQuery, http.MethodGet, nil, statsMaxResponseBytes)
		if err != nil {
			return nil, err
		}
		if resp.status != http.StatusOK {
			return nil, fmt.Errorf("stats origin returned HTTP %d", resp.status)
		}
		return resp.bytes, nil
	}
}

type explorerServer struct {
	cfg       webConfig
	staticFS  fs.FS
	proxy     *chronikProxy
	statsRead statsReadFunc
	hasStats  bool
	pool      *poolReader
	nodes     *nodesReader
	csp       string
}

// rekaSelectViewportStyleHash allows the single fixed inline <style> that Reka UI's
// SelectViewport renders (explorer/tests/csp-reka-select.test.mjs keeps it in sync).
const rekaSelectViewportStyleHash = "'sha256-60LHlRjW/B3CtzIoE/Lf1/NEDvko9efWMFaGVhHu/cs='"

func newExplorerHandler(cfg webConfig, staticFS fs.FS, inProcessStats http.Handler) http.Handler {
	if staticFS == nil {
		if cfg.staticDir != "" {
			staticFS = os.DirFS(cfg.staticDir)
		} else {
			staticFS = embeddedWebUI()
		}
	}

	var statsRead statsReadFunc
	if inProcessStats != nil {
		statsRead = makeInProcessStatsReader(inProcessStats)
	} else if cfg.statsOrigin != nil {
		transport := http.DefaultTransport.(*http.Transport).Clone()
		transport.Proxy = nil
		statsClient := &http.Client{
			Transport: transport,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return errors.New("redirects are disabled")
			},
		}
		statsRead = makeHTTPStatsReader(statsClient, cfg.statsOrigin)
	}

	connectPolicy := "'self' https://cloudflareinsights.com http://127.0.0.1:* http://localhost:*"
	if cfg.pinned {
		connectPolicy = "'self' https://cloudflareinsights.com"
	}
	csp := "default-src 'self'; connect-src " + connectPolicy +
		"; style-src 'self' " + rekaSelectViewportStyleHash + "; script-src 'self' https://static.cloudflareinsights.com; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"

	srv := &explorerServer{
		cfg:       cfg,
		staticFS:  staticFS,
		statsRead: statsRead,
		hasStats:  statsRead != nil,
		csp:       csp,
	}
	if cfg.chronikOrigin != nil {
		srv.proxy = newChronikProxy(cfg, statsRead)
		if cfg.nodesRPCPassword != "" {
			srv.nodes = newNodesReader(cfg.chronikOrigin, cfg.nodesRPCPassword)
		}
	}
	if cfg.poolOrigin != nil {
		srv.pool = newPoolReader(cfg.poolOrigin)
	}
	return srv
}

func (s *explorerServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", s.csp)

	if len(r.RequestURI) > maxRequestURLLen || len(r.URL.String()) > maxRequestURLLen {
		w.WriteHeader(http.StatusRequestEntityTooLarge)
		return
	}

	if s.cfg.canonicalHost && r.Host != s.cfg.host() {
		w.WriteHeader(http.StatusMisdirectedRequest)
		return
	}

	if hasUnsafeRequestPath(r.URL) {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	reqPath := path.Clean(r.URL.Path)

	if r.Method == http.MethodGet && reqPath == "/healthz" {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
		return
	}

	if r.Method == http.MethodGet && s.cfg.pinned {
		switch reqPath {
		case "/readyz":
			if s.proxy != nil {
				if _, ok := s.proxy.ready(r.Context()); ok {
					w.WriteHeader(http.StatusOK)
					_, _ = w.Write([]byte("ready"))
					return
				}
			}
			writeUnavailableJSON(w, "Chronik is unready or its network binding differs from the configured binding", "index_unavailable")
			return
		case "/economic-readyz":
			s.handleEconomicReadyz(w, r)
			return
		}
	}

	if reqPath == dailyHistoryPath && s.hasStats {
		s.handleDailyStats(w, r)
		return
	}

	for _, prefix := range explorerAPIPrefixes {
		if reqPath == prefix+poolRoute {
			s.handlePool(w, r)
			return
		}
		if reqPath == prefix+nodesRoute {
			s.handleNodes(w, r)
			return
		}
		if reqPath == prefix+addressesRoute {
			s.handleTopAddresses(w, r)
			return
		}
	}

	if s.proxy != nil {
		for _, prefix := range explorerAPIPrefixes {
			if strings.HasPrefix(reqPath, prefix+"/") {
				routePath := strings.TrimPrefix(reqPath, prefix)
				s.proxy.handleProxy(w, r, routePath)
				return
			}
		}
	}

	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}

	s.serveStatic(w, r, reqPath)
}

func (s *explorerServer) handleEconomicReadyz(w http.ResponseWriter, r *http.Request) {
	if !s.hasStats {
		writeUnavailableJSON(w, "Durable economic history not configured", "index_unavailable")
		return
	}
	if s.proxy == nil {
		writeUnavailableJSON(w, "Native chain is unready", "index_unavailable")
		return
	}
	live, ok := s.proxy.ready(r.Context())
	if !ok {
		writeUnavailableJSON(w, "Native chain is unready", "index_unavailable")
		return
	}
	now := time.Now().UTC()
	end := now.Truncate(24 * time.Hour).Add(24 * time.Hour)
	start := end.Add(-24 * time.Hour)
	q := url.Values{
		"from":     {start.Format(economicLayout)},
		"to":       {end.Format(economicLayout)},
		"interval": {"1d"},
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2500*time.Millisecond)
	defer cancel()
	raw, err := s.statsRead(ctx, "/api/v1/stats/economic?"+q.Encode())
	if err != nil {
		writeUnavailableJSON(w, "Durable economic history has not reached the qualified native anchor", "index_unavailable")
		return
	}
	var series economicSeries
	order := s.cfg.hashOrder()
	expectedID := displayIdentity(s.cfg.statsIdentity, order)
	snap := snapshot{
		binding:    expectedID.Binding,
		Tip:        convertNodeHash(live.state.Indexed.Hash, order),
		Height:     live.state.Indexed.Height,
		Epoch:      live.state.Epoch,
		Generation: live.state.Generation,
	}
	if json.Unmarshal(raw, &series) != nil ||
		!series.atSnapshot(snap) || !validateSeries(series, expectedID, snap, now, start.Format(economicLayout), end.Format(economicLayout), "1d", 1) ||
		len(series.Sources.Electricity.Observations) == 0 ||
		len(series.Sources.Efficiency.Observations) == 0 ||
		series.Sources.Electricity.Health.Status != "current" ||
		!series.Sources.Electricity.Health.Fresh {
		writeUnavailableJSON(w, "Durable economic history has not reached the qualified native anchor", "index_unavailable")
		return
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte("economic ready"))
}

func (s *explorerServer) handleDailyStats(w http.ResponseWriter, r *http.Request) {
	if !s.cfg.deployed && !s.cfg.canonicalHost {
		host, _, err := net.SplitHostPort(r.Host)
		if err != nil || (host != "127.0.0.1" && host != "localhost" && host != "::1") {
			w.WriteHeader(http.StatusMisdirectedRequest)
			return
		}
	}
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if len(r.TransferEncoding) > 0 || r.ContentLength > 0 {
		w.Header().Set("Connection", "close")
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	if !dailyQueryRe.MatchString(r.URL.RawQuery) {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	q := r.URL.Query()
	fromStr, toStr := q.Get("from"), q.Get("to")
	from, err1 := time.Parse(dayLayout, fromStr)
	to, err2 := time.Parse(dayLayout, toStr)
	if len(q) != 2 || err1 != nil || err2 != nil || from.Year() < 1 ||
		from.Format(dayLayout) != fromStr || to.Format(dayLayout) != toStr ||
		!from.Before(to) || to.After(from.AddDate(0, 0, maxDays)) {
		w.WriteHeader(http.StatusBadRequest)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), proxyRequestDeadline)
	defer cancel()
	raw, err := s.statsRead(ctx, dailyHistoryPath+"?"+url.Values{"from": {fromStr}, "to": {toStr}}.Encode())
	if err != nil {
		writeUnavailableJSON(w, "Daily chain history is temporarily unavailable", "index_unavailable")
		return
	}
	var series dailySeries
	expectedID := displayIdentity(s.cfg.statsIdentity, s.cfg.hashOrder())
	if json.Unmarshal(raw, &series) != nil ||
		series.Genesis != expectedID.Binding.Genesis ||
		series.SigningChain != expectedID.Binding.ChainID ||
		series.IndexProfile != expectedID.Binding.IndexProfile ||
		series.BlockOne != expectedID.BlockOne ||
		series.From != fromStr || series.To != toStr {
		writeUnavailableJSON(w, "Daily statistics network, checkpoint or range differs", "stats_identity_mismatch")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(raw)
}

func hasUnsafeRequestPath(u *url.URL) bool {
	if strings.ContainsAny(u.Path, "\x00\\?#") || strings.Contains(u.Path, "..") {
		return true
	}
	if u.RawPath != "" {
		lower := strings.ToLower(u.RawPath)
		for _, bad := range []string{"%2e", "%2f", "%5c", "%3f", "%23", "%00", "..", "\\"} {
			if strings.Contains(lower, bad) {
				return true
			}
		}
	}
	return false
}

func (s *explorerServer) serveStatic(w http.ResponseWriter, r *http.Request, reqPath string) {
	if strings.Contains(reqPath, "\x00") || strings.Contains(reqPath, "..") || strings.Contains(reqPath, "\\") {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	clean := path.Clean(reqPath)
	if clean == "/" || clean == "/index.html" {
		s.serveIndexHTML(w, r)
		return
	}
	fsPath := strings.TrimPrefix(clean, "/")
	if !fs.ValidPath(fsPath) {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	data, err := fs.ReadFile(s.staticFS, fsPath)
	if err != nil {
		// SPA fallback for extensionless non-API UI routes (e.g. /blocks, /tx/...).
		// The canonical public host only falls back for the Explorer's own client
		// routes so arbitrary paths still return 404.
		if !strings.HasPrefix(clean, "/v1/") && !strings.HasPrefix(clean, "/v2/") &&
			!strings.HasPrefix(clean, "/api/") && !strings.HasPrefix(clean, "/dist/") &&
			!strings.HasPrefix(clean, "/_nuxt/") && path.Ext(clean) == "" &&
			(!s.cfg.canonicalHost || isSPARoute(clean)) {
			s.serveIndexHTML(w, r)
			return
		}
		w.WriteHeader(http.StatusNotFound)
		return
	}
	contentType := detectAssetContentType(fsPath)
	w.Header().Set("Content-Type", contentType)
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(data)
	}
}

// spaRoutePrefixes are the Nuxt client routes served by index.html. Keep in
// sync with explorer/app/utils/routes.ts (SPA_ROUTE_PREFIXES) and server.mjs.
var spaRoutePrefixes = []string{
	"/stats", "/economics", "/history", "/blocks", "/block/", "/transactions", "/tx/", "/output/",
	"/tokens", "/token/", "/address/", "/watches", "/status", "/mining", "/pool", "/addresses", "/nodes", "/charts/", "/branches", "/live",
}

func isSPARoute(clean string) bool {
	for _, prefix := range spaRoutePrefixes {
		if strings.HasSuffix(prefix, "/") {
			if strings.HasPrefix(clean, prefix) && len(clean) > len(prefix) {
				return true
			}
		} else if clean == prefix || strings.HasPrefix(clean, prefix+"/") {
			return true
		}
	}
	return false
}

func (s *explorerServer) serveIndexHTML(w http.ResponseWriter, r *http.Request) {
	data, err := fs.ReadFile(s.staticFS, "index.html")
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	order := s.cfg.hashOrder()
	html := string(data)
	html = strings.Replace(html, `data-hash-order=""`, `data-hash-order="`+order+`"`, 1)
	liveFlag := "0"
	if s.cfg.liveTraffic {
		liveFlag = "1"
	}
	html = strings.Replace(html, `data-live-traffic=""`, `data-live-traffic="`+liveFlag+`"`, 1)
	if len(s.cfg.networks) > 1 {
		// The selector's whole list comes from here; the page keeps no copy.
		list, _ := json.Marshal(s.cfg.networks)
		html = strings.Replace(html, `data-networks=""`, `data-networks="`+htmlpkg.EscapeString(string(list))+`"`, 1)
		html = strings.Replace(html, `data-network-base=""`, `data-network-base="`+s.cfg.network.Base+`"`, 1)
	}
	if s.cfg.pinned {
		html = strings.Replace(html, "LOTUS EXPLORER", s.cfg.networkLabel, 1)
		if s.cfg.testnetReference {
			html = strings.Replace(html, `aria-label="Network" hidden`, `aria-label="Network"`, 1)
		}
		html = strings.Replace(html, `data-watch-hrp=""`, `data-watch-hrp="`+s.cfg.nativeHrp+`"`, 1)
		watchDomain := "commissioned"
		if s.cfg.watchResetBranch {
			watchDomain = "reset"
		}
		html = strings.Replace(html, `data-watch-branch-domain=""`, `data-watch-branch-domain="`+watchDomain+`"`, 1)
		dailyFlag := ""
		if s.hasStats {
			dailyFlag = "true"
		}
		html = strings.Replace(html, `data-daily-stats=""`, `data-daily-stats="`+dailyFlag+`"`, 1)
		dispBinding := displayBinding(s.cfg.binding, order)
		scope := dispBinding.ChainID + ":" + dispBinding.Genesis + ":" + dispBinding.IndexProfile
		html = strings.Replace(html, `data-watch-scope=""`, `data-watch-scope="`+scope+`"`, 1)
		html = strings.Replace(html, `<form id="connect">`, `<form id="connect" hidden>`, 1)
	}
	data = []byte(html)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(data)
	}
}

func detectAssetContentType(name string) string {
	switch strings.ToLower(path.Ext(name)) {
	case ".html":
		return "text/html; charset=utf-8"
	case ".js", ".mjs":
		return "text/javascript; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".png":
		return "image/png"
	case ".svg":
		return "image/svg+xml"
	case ".ico":
		return "image/x-icon"
	case ".webmanifest":
		return "application/manifest+json"
	case ".json":
		return "application/json"
	default:
		if mt := mime.TypeByExtension(path.Ext(name)); mt != "" {
			return mt
		}
		return "application/octet-stream"
	}
}

func runWeb(ctx context.Context, args []string) error {
	staticFS := embeddedWebUI()
	served, err := parseServedNetworks(args, os.Getenv, staticFS)
	if err != nil {
		return err
	}
	if dir := served[0].cfg.staticDir; dir != "" {
		staticFS = os.DirFS(dir)
	}

	// Listen before anything that waits for a node, so the local health
	// check answers while a node is down.
	listener, err := net.Listen("tcp", served[0].cfg.listenAddr)
	if err != nil {
		return err
	}
	router := newNetworkRouter(served)
	server := &http.Server{
		Handler:           router,
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       620 * time.Second,
		MaxHeaderBytes:    16 << 10,
	}
	serverErr := make(chan error, 1+len(served))
	go func() { serverErr <- server.Serve(listener) }()
	defer server.Close()
	log.Printf("Lotus Explorer: http://%s/", listener.Addr())

	// Each network waits for its own node and opens its own statistics
	// database, so one network being down does not hold back another.
	for i, network := range served {
		go func() {
			handler, closeNetwork, err := openNetwork(ctx, network.cfg, staticFS, network.getenv)
			if err != nil {
				serverErr <- err
				return
			}
			if handler == nil {
				return // Asked to stop before the node answered.
			}
			go func() { <-ctx.Done(); closeNetwork() }()
			router.handlers[i].Store(&handler)
		}()
	}

	select {
	case err := <-serverErr:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return fmt.Errorf("HTTP service: %w", err)
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return server.Shutdown(shutdown)
	}
}

// openNetwork builds the handler for one network: it reads the index profile
// from the node when the registry does not record it, and opens the network's
// own statistics database when one is configured. The web process only reads
// it; `ingest` and `sources-poll` are the per-network writers.
func openNetwork(ctx context.Context, cfg webConfig, staticFS fs.FS, getenv func(string) string) (http.Handler, func(), error) {
	if cfg.indexProfileFromNode {
		statusURL := *cfg.chronikOrigin
		statusURL.Path = cfg.chronikAPIPrefix + "/status"
		profile, err := awaitNodeIndexProfile(ctx, sourceClient(), &statusURL, cfg.binding)
		if err != nil {
			return nil, nil, nil
		}
		cfg.setIndexProfile(profile)
	}

	var inProcessStats http.Handler
	closeNetwork := func() {}
	if cfg.statsDatabaseURL != "" {
		dbID := cfg.statsIdentity
		var err error
		if !dbID.valid() {
			if dbID, err = statsIdentityFromEnv(getenv, staticFS); err != nil {
				return nil, nil, err
			}
		}
		if !dbID.valid() {
			return nil, nil, errors.New("set pinned Lotus profile or STATS_PROFILE/STATS_SIGNING_CHAIN/STATS_GENESIS/STATS_INDEX_PROFILE/STATS_BLOCK_ONE (mainnet: no STATS_BLOCK_ONE) when using STATS_DATABASE_URL")
		}
		pgCfg, err := pgxpool.ParseConfig(cfg.statsDatabaseURL)
		if err != nil {
			return nil, nil, errors.New("invalid STATS_DATABASE_URL")
		}
		target, err := managedDatabaseTarget(cfg.managedSuffix, "serve")
		if err != nil {
			return nil, nil, err
		}
		if err := managedChain(cfg.managedSuffix, dbID); err != nil {
			return nil, nil, err
		}
		if err := target.validate(pgCfg.ConnConfig.Database, pgCfg.ConnConfig.User); err != nil {
			return nil, nil, err
		}
		if cfg.managedSuffix != "" {
			pgCfg.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error { return target.verify(ctx, conn) }
		}
		pgCfg.MaxConns = 4
		pgCfg.ConnConfig.ConnectTimeout = 3 * time.Second
		pool, err := pgxpool.NewWithConfig(ctx, pgCfg)
		if err != nil {
			if cfg.managedSuffix != "" {
				return nil, nil, errors.New("could not configure managed statistics database connection")
			}
			return nil, nil, err
		}
		closeNetwork = pool.Close
		if cfg.managedSuffix != "" {
			verifyCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			err := pool.Ping(verifyCtx)
			cancel()
			if err != nil {
				pool.Close()
				return nil, nil, errors.New("managed statistics database identity verification failed")
			}
		}
		storeOrder := cfg.hashOrder()
		if !cfg.pinned {
			storeOrder, err = resolveStatsHashOrder(dbID.Profile, getenv, staticFS)
			if err != nil {
				pool.Close()
				return nil, nil, err
			}
		}
		db := store{db: pool, id: dbID, hashOrder: storeOrder}
		inProcessStats = db.handler()
	}

	return newExplorerHandler(cfg, staticFS, inProcessStats), closeNetwork, nil
}
