package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

const (
	nativeArchiveSHA    = "a086af448d27a6faa93c16ab2d1c21cf3d2be1c2759af468e5860449751fd851"
	nativeArchiveSource = "0464de78596d78db30c769b09f7241ad15a99eb5"
	nativePayout        = "rxpi1q3kyn864ahcz30gf9pyvjmqedsar03qddua5g0utl8agd55kwzevs9fqtl4wf"
)

func nativeRegtestProfile(t *testing.T, archived bool) (string, networkProfile) {
	t.Helper()
	var name string
	var profile networkProfile
	if path := os.Getenv("STATS_TEST_REGTEST_CAPTURE"); path != "" {
		if archived {
			t.Fatal("the archived gate must use the registered historical profile")
		}
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		var capture struct {
			Profile networkProfile `json:"profile_pins"`
			Daemon  string         `json:"daemon_sha256"`
		}
		if err := json.Unmarshal(data, &capture); err != nil || !hashPattern.MatchString(capture.Daemon) {
			t.Fatalf("invalid captured regtest profile or daemon fingerprint: %v", err)
		}
		profile = capture.Profile
		profile.DaemonSHA256 = capture.Daemon
		name = "local-regtest-" + capture.Daemon[:12]
	} else {
		data, err := os.ReadFile("../../docs/lotus/network-profiles/v1.json")
		if err != nil {
			t.Fatal(err)
		}
		var registry networkProfileRegistry
		if err := json.Unmarshal(data, &registry); err != nil {
			t.Fatal(err)
		}
		name = registry.ActiveProfiles["regtest"]
		if archived {
			name = ""
			for id, p := range registry.Profiles {
				if p.RPCNetwork == "regtest" && p.SourceCommit == nativeArchiveSource {
					name = id
					break
				}
			}
		}
		profile = registry.Profiles[name]
	}
	if !profilePattern.MatchString(name) || profile.RPCNetwork != "regtest" || !hashPattern.MatchString(profile.GenesisChronikHex) ||
		!hashPattern.MatchString(profile.SigningChainIDHex) || !hashPattern.MatchString(profile.ChronikIndexProfileID) ||
		convertNodeHash(profile.GenesisRPCHex, profile.RPCGenesisByteOrder) != profile.GenesisChronikHex {
		t.Fatalf("invalid regtest profile %q", name)
	}
	return name, profile
}

func writeExplorerRegtestRegistry(t *testing.T, dir, daemonPath, name string, profile networkProfile) string {
	t.Helper()
	version, err := exec.Command(daemonPath, "--version").Output()
	if err != nil {
		t.Fatal(err)
	}
	source := regexp.MustCompile(`(?m)^Lotus version [^\s]*-([0-9a-f]{7,40})(?:[\s-]|$)`).FindSubmatch(version)
	if source == nil {
		t.Fatal("the copied daemon did not report its source revision")
	}
	profile.SourceCommit = string(source[1])
	canonical, err := os.ReadFile("../../docs/lotus/network-profiles/v1.json")
	if err != nil {
		t.Fatal(err)
	}
	var registry networkProfileRegistry
	if err := json.Unmarshal(canonical, &registry); err != nil {
		t.Fatal(err)
	}
	registry.Profiles = map[string]networkProfile{name: profile}
	registry.ActiveProfiles = map[string]string{"regtest": name}
	encoded, err := json.Marshal(registry)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "local-network-profiles.json")
	if err := os.WriteFile(path, encoded, 0600); err != nil {
		t.Fatal(err)
	}
	return path
}

func copyNativeTestExecutable(t *testing.T, source, dest string) {
	t.Helper()
	if !filepath.IsAbs(source) {
		t.Fatal("the local node and CLI paths must be absolute")
	}
	in, err := os.Open(source)
	if err != nil {
		t.Fatal(err)
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil || !info.Mode().IsRegular() {
		t.Fatalf("test executable %s must be a regular file: %v", source, err)
	}
	out, err := os.OpenFile(dest, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0700)
	if err != nil {
		t.Fatal(err)
	}
	_, copyErr := io.Copy(out, in)
	if err := errors.Join(copyErr, out.Close()); err != nil {
		t.Fatal(err)
	}
}

func checkNativeLaunchQuote(t *testing.T, status, monetaryState string) {
	t.Helper()
	data, err := os.ReadFile("../../tools/lotus-v2-reference/vectors/fee_vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	type rateVector struct {
		Name      string `json:"name"`
		Relay     uint64 `json:"rate_per_kcu,string"`
		Floor     uint64 `json:"floor_rate_per_kcu,string"`
		Base      string `json:"floor_base_per_kcu"`
		Dust      string `json:"dust_limit_atoms"`
		Rent      string `json:"rent_per_block_q32"`
		Recent    uint64 `json:"recent_block_cost,string"`
		BlockSize uint64 `json:"block_size_limit,string"`
		Subsidy   string `json:"subsidy"`
	}
	var vectors struct {
		Schema string       `json:"schema"`
		Rates  []rateVector `json:"rate_vectors"`
	}
	if err := json.Unmarshal(data, &vectors); err != nil || vectors.Schema != "lotus/fee-vectors/11" {
		t.Fatalf("invalid shared fee vectors: %v", err)
	}
	var got struct {
		Relay    uint64      `json:"indexed_feerate_per_kcu"`
		Floor    uint64      `json:"floor_feerate_per_kcu"`
		Dust     json.Number `json:"dust_limit"`
		Rent     string      `json:"rent_atoms_per_block_q32"`
		Recent   json.Number `json:"recent_block_cost"`
		Capacity uint64      `json:"block_cost_capacity"`
	}
	if err := json.Unmarshal([]byte(status), &got); err != nil {
		t.Fatal(err)
	}
	var state struct {
		Base    json.Number `json:"next_fee_floor_base_per_kcu"`
		Subsidy string      `json:"next_subsidy"`
	}
	if err := json.Unmarshal([]byte(monetaryState), &state); err != nil {
		t.Fatal(err)
	}
	if got.Floor == 0 || got.Relay < got.Floor || got.Recent == "" || got.Capacity == 0 {
		t.Fatalf("node did not publish a complete indexed fee quote: %+v", got)
	}
	rates := make(map[string]rateVector, len(vectors.Rates))
	for _, rate := range vectors.Rates {
		rates[rate.Name] = rate
	}
	genesis, hasGenesis := rates["regtest-launch-genesis"]
	lowFullness, hasLowFullness := rates["mainnet-F=1/1000"]
	if !hasGenesis || !hasLowFullness || genesis.Recent != 0 || lowFullness.Recent == 0 ||
		genesis.Base != lowFullness.Base || genesis.BlockSize != lowFullness.BlockSize ||
		genesis.Subsidy != lowFullness.Subsidy || genesis.Relay != lowFullness.Relay ||
		lowFullness.Floor != genesis.Floor+1 {
		t.Fatal("shared fee vectors no longer bracket a unique low-fullness quote")
	}
	if state.Base.String() != genesis.Base || state.Subsidy != genesis.Subsidy ||
		got.Dust.String() != genesis.Dust || got.Rent != genesis.Rent || got.Capacity != 2*genesis.BlockSize {
		t.Fatalf("launch parameters %+v and %+v differ from shared vector %+v", got, state, genesis)
	}
	recent, err := strconv.ParseUint(got.Recent.String(), 10, 64)
	if err != nil || recent > lowFullness.Recent {
		t.Fatalf("node genesis cost %q is outside the shared vector bracket", got.Recent)
	}
	// Positive cost strictly raises the exact floor above its integer base.
	// The matching low-fullness vector caps that increase at one rounded atom.
	wantFloor := genesis.Floor
	if recent > 0 {
		wantFloor = lowFullness.Floor
	}
	if got.Relay != genesis.Relay || got.Floor != wantFloor {
		t.Fatalf("node genesis quote at cost %d: got relay %d, floor %d, want relay %d, floor %d",
			recent, got.Relay, got.Floor, genesis.Relay, wantFloor)
	}
	t.Logf("indexed genesis quote: relay %d, floor %d, recent cost %d, capacity %d", got.Relay, got.Floor, recent, got.Capacity)
}

type nativeForkTotals struct {
	work, payout    big.Int
	difficultyByDay map[string]*big.Int
}

func unpackNativeRegtest(t *testing.T, archive, dir string) {
	t.Helper()
	data, err := os.ReadFile(archive)
	if err != nil {
		t.Fatal(err)
	}
	if digest := fmt.Sprintf("%x", sha256.Sum256(data)); digest != nativeArchiveSHA {
		t.Fatalf("unexpected native archive SHA-256: %s", digest)
	}
	gz, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	defer gz.Close()
	pins := map[string]string{
		"lotusd":    "fa5177a32b1b3589300b8dfacc861f27d9a553885a56a3f6a59e2462291792e7",
		"lotus-cli": "54ac91edeb296b3e5ab50f8c3cba2cbb267c0e6244d3cf2b05b6fe83424e0523",
	}
	files := tar.NewReader(gz)
	for len(pins) != 0 {
		header, err := files.Next()
		if err != nil {
			t.Fatalf("reading pinned daemon archive: %v", err)
		}
		name, ok := strings.CutPrefix(header.Name, "lotusd-0464de78596d-darwin-arm64/")
		pin := pins[name]
		if !ok || pin == "" {
			continue
		}
		file, err := io.ReadAll(files)
		if err != nil || header.Typeflag != tar.TypeReg || fmt.Sprintf("%x", sha256.Sum256(file)) != pin {
			t.Fatalf("could not verify pinned %s: %v", name, err)
		}
		if err := os.WriteFile(filepath.Join(dir, name), file, 0700); err != nil {
			t.Fatal(err)
		}
		delete(pins, name)
	}
	t.Logf("verified archive %s and both 0464de78596d executables", nativeArchiveSHA)
}

func startRegtestProcess(t *testing.T, cmd *exec.Cmd, logfile string) {
	t.Helper()
	log, err := os.Create(logfile)
	if err != nil {
		t.Fatal(err)
	}
	cmd.Stdout, cmd.Stderr = log, log
	err = cmd.Start()
	log.Close()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if cmd.ProcessState == nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
		if t.Failed() {
			if output, err := os.ReadFile(logfile); err == nil {
				t.Logf("%s log:\n%s", filepath.Base(logfile), output)
			}
		}
	})
}

func stopRegtestProcess(t *testing.T, cmd *exec.Cmd) {
	t.Helper()
	if err := cmd.Process.Signal(syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
	if err := cmd.Wait(); err != nil {
		t.Fatal(err)
	}
}

func TestNativeRegtestFork(t *testing.T) {
	archive := os.Getenv("STATS_TEST_NATIVE_ARCHIVE")
	localDaemon := os.Getenv("STATS_TEST_LOTUSD")
	if archive == "" && localDaemon == "" {
		t.Skip("set STATS_TEST_LOTUSD for the launch regtest gate or STATS_TEST_NATIVE_ARCHIVE for the archived gate")
	}
	if os.Getenv("STATS_TEST_POSTGRES_DIR") == "" {
		t.Fatal("run the native gate using ./test-postgres.sh")
	}
	if archive != "" && (localDaemon != "" || runtime.GOOS != "darwin" || runtime.GOARCH != "arm64") {
		t.Fatal("select either the historical Darwin arm64 archive or a local daemon")
	}
	profileID, profile := nativeRegtestProfile(t, archive != "")
	dir := t.TempDir()
	daemonPath, cliPath := filepath.Join(dir, "lotusd"), filepath.Join(dir, "lotus-cli")
	var launchArgs []string
	if archive != "" {
		unpackNativeRegtest(t, archive, dir)
	} else {
		cli := os.Getenv("STATS_TEST_LOTUS_CLI")
		if cli == "" {
			cli = filepath.Join(filepath.Dir(localDaemon), "lotus-cli")
		}
		copyNativeTestExecutable(t, localDaemon, daemonPath)
		copyNativeTestExecutable(t, cli, cliPath)
		if os.Getenv("STATS_TEST_REGTEST_CAPTURE") != "" {
			daemonBytes, err := os.ReadFile(daemonPath)
			if err != nil || fmt.Sprintf("%x", sha256.Sum256(daemonBytes)) != profile.DaemonSHA256 {
				t.Fatalf("copied daemon does not match captured regtest profile: %v", err)
			}
		}
		helpCtx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
		help, err := exec.CommandContext(helpCtx, daemonPath, "-help-debug").Output()
		cancel()
		if err != nil {
			t.Fatalf("read supported local node options: %v", err)
		}
		if slices.ContainsFunc(strings.Split(string(help), "\n"), func(line string) bool {
			return strings.TrimSpace(line) == "-regtestlaunchissuance"
		}) {
			launchArgs = []string{"-regtestlaunchissuance=1"}
		}
	}

	e2e := explorerE2E(t)
	deadline := 55 * time.Second
	if e2e {
		deadline = 100 * time.Second
	}
	ctx, cancel := context.WithTimeout(t.Context(), deadline)
	defer cancel()
	dataDir := filepath.Join(dir, "chain")
	if err := os.Mkdir(dataDir, 0700); err != nil {
		t.Fatal(err)
	}
	conf := filepath.Join(dir, "regtest.conf")
	if err := os.WriteFile(conf, nil, 0600); err != nil {
		t.Fatal(err)
	}
	// Reserve distinct ports until both have been selected. The RPC client
	// authenticates with a cookie in this run's own newly created directory.
	var ports [2]net.Listener
	for i := range ports {
		listener, err := net.Listen("tcp4", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer listener.Close()
		ports[i] = listener
	}
	_, rpcPort, _ := net.SplitHostPort(ports[0].Addr().String())
	chronikAddr := ports[1].Addr().String()
	for _, port := range ports {
		port.Close()
	}
	config := []string{"-regtest", "-conf=" + conf, "-datadir=" + dataDir, "-rpcport=" + rpcPort}
	daemon := exec.CommandContext(ctx, daemonPath, append(append(slices.Clone(config), launchArgs...),
		"-server=1", "-rpcbind=127.0.0.1", "-rpcallowip=127.0.0.1",
		"-chronik=1", "-chronikbind="+chronikAddr, "-chronikpubliconrpcport=0",
		"-networkactive=0", "-listen=0", "-connect=0", "-dnsseed=0", "-discover=0", "-dbcache=64", "-acceptnonstdtxn=0", "-printtoconsole")...)
	startRegtestProcess(t, daemon, filepath.Join(dir, "daemon.log"))

	rpcArgs := append(slices.Clone(config), "-rpcconnect=127.0.0.1", "-rpcclienttimeout=3", "-rpcwait")
	rpc := func(args ...string) string {
		t.Helper()
		command := exec.CommandContext(ctx, cliPath, append(slices.Clone(rpcArgs), args...)...)
		out, err := command.CombinedOutput()
		if err != nil {
			t.Fatalf("regtest RPC %s: %v\n%s", args[0], err, out)
		}
		return strings.TrimSpace(string(out))
	}
	var network struct {
		Active      *bool `json:"networkactive"`
		Connections int   `json:"connections"`
	}
	if err := json.Unmarshal([]byte(rpc("getnetworkinfo")), &network); err != nil ||
		network.Active == nil || *network.Active || network.Connections != 0 {
		t.Fatalf("fixture has unexpected peer networking: %+v, %v", network, err)
	}
	if genesis := rpc("getblockhash", "0"); genesis != profile.GenesisRPCHex || rpc("getblockcount") != "0" {
		t.Fatalf("fixture did not start on empty regtest profile %q: genesis %s, expected %s", profileID, genesis, profile.GenesisRPCHex)
	}
	if localDaemon != "" {
		checkNativeLaunchQuote(t, rpc("getfeerateinfo"), rpc("getblockmonetarystate", profile.GenesisRPCHex))
	}
	t.Log("fresh pinned regtest, loopback-only RPC and Chronik, peer networking disabled")
	pg := newTestPostgres(t)
	binary := statsTestBinary(t)
	mine := func(timestamp int64) {
		t.Helper()
		rpc("setmocktime", strconv.FormatInt(timestamp, 10))
		rpc("generatetoaddress", "1", nativePayout)
	}
	mine(firstDay + 60)
	checkpoint := nativeBlockHash(t, rpc("getblockhash", "1"), profile.RPCGenesisByteOrder)
	mine(firstDay + 86390)
	mine(firstDay + 86430)

	base, err := url.Parse("http://" + chronikAddr)
	if err != nil {
		t.Fatal(err)
	}
	id := identity{profileID, binding{profile.SigningChainIDHex, profile.GenesisChronikHex, profile.ChronikIndexProfileID}, checkpoint}
	upstream := source{base: base, http: sourceClient(), id: id, hashOrder: profile.RPCGenesisByteOrder}
	admin := pg.open(t, fixtureAdmin)
	owner := initStatsRoles(t, ctx, pg, admin, id)

	chain := func() (observation, []block, *nativeForkTotals) {
		t.Helper()
		var obs observation
		waitForStats(t, ctx, "Chronik ready at height 3", func() bool {
			var err error
			obs, err = upstream.open(ctx)
			return err == nil && obs.height == 3
		})
		top, _, err := upstream.page(ctx, obs, 3, 2)
		if err != nil {
			t.Fatal(err)
		}
		bottom, _, err := upstream.page(ctx, obs, 1, 2)
		if err != nil {
			t.Fatal(err)
		}
		blocks := append(top, bottom...)
		slices.Reverse(blocks)
		var genesisWork *big.Int
		totals := &nativeForkTotals{difficultyByDay: make(map[string]*big.Int)}
		for _, b := range blocks {
			rpcHash := rpc("getblockhash", strconv.FormatInt(b.height, 10))
			var header struct {
				Time   int64  `json:"time"`
				Count  int64  `json:"nTx"`
				Parent string `json:"previousblockhash"`
				Work   string `json:"chainwork"`
				Bits   string `json:"bits"`
				Tx     []struct {
					ID      string `json:"txid"`
					Outputs []struct {
						Value json.Number `json:"value"`
					} `json:"vout"`
				} `json:"tx"`
			}
			if err := json.Unmarshal([]byte(rpc("getblock", rpcHash, "2")), &header); err != nil {
				t.Fatal(err)
			}
			parent := zeroHash
			if b.height > 0 {
				parent = nativeBlockHash(t, header.Parent, profile.RPCGenesisByteOrder)
			}
			if b.hash != nativeBlockHash(t, rpcHash, profile.RPCGenesisByteOrder) || b.parent != parent ||
				b.timestamp != header.Time || b.txs != 1 || header.Count != 1 || len(header.Tx) != 1 {
				t.Fatalf("pinned native record disagrees with RPC at height %d: %+v != %+v", b.height, b, header)
			}
			chainWork, ok := new(big.Int).SetString(header.Work, 16)
			if !ok || chainWork.Sign() <= 0 {
				t.Fatalf("invalid RPC chain work at height %d", b.height)
			}
			if b.height == 0 {
				genesisWork = chainWork
				continue
			}
			if genesisWork == nil || chainWork.Cmp(genesisWork) <= 0 {
				t.Fatalf("missing chain work after genesis at height %d", b.height)
			}
			totals.work.Sub(chainWork, genesisWork)
			coinbase := header.Tx[0]
			if !hashPattern.MatchString(coinbase.ID) {
				t.Fatalf("missing RPC coinbase ID at height %d", b.height)
			}
			for i, output := range coinbase.Outputs {
				// This chain only mines coinbases. A missing output therefore never entered the UTXO set.
				if coin := rpc("gettxout", coinbase.ID, strconv.Itoa(i), "false"); coin == "" || coin == "null" {
					continue
				}
				value, ok := new(big.Rat).SetString(output.Value.String())
				if !ok || value.Sign() < 0 || !value.Mul(value, big.NewRat(1_000_000, 1)).IsInt() {
					t.Fatalf("invalid RPC coinbase output at height %d", b.height)
				}
				totals.payout.Add(&totals.payout, value.Num())
			}
			bits, err := strconv.ParseUint(header.Bits, 16, 32)
			if err != nil {
				t.Fatal(err)
			}
			_, difficulty, err := targetFacts(uint32(bits))
			if err != nil {
				t.Fatal(err)
			}
			day := time.Unix(header.Time, 0).UTC().Truncate(24 * time.Hour).Format(economicLayout)
			if totals.difficultyByDay[day] == nil {
				totals.difficultyByDay[day] = new(big.Int)
			}
			totals.difficultyByDay[day].Add(totals.difficultyByDay[day], difficulty)
		}
		return obs, blocks, totals
	}

	startAPI := func(label string) (*exec.Cmd, string) {
		t.Helper()
		cmd := statsCommand(ctx, binary, "serve", pg.dsn(fixtureReader), upstream)
		cmd.Env = append(cmd.Env, "STATS_HTTP_ADDR=127.0.0.1:0")
		logfile := filepath.Join(dir, label+".log")
		startRegtestProcess(t, cmd, logfile)
		var endpoint string
		waitForStats(t, ctx, "statistics HTTP listener", func() bool {
			log, err := os.ReadFile(logfile)
			if err != nil {
				t.Fatal(err)
			}
			_, address, found := strings.Cut(string(log), "statistics API listening at ")
			line, _, complete := strings.Cut(address, "\n")
			if found && complete {
				endpoint = "http://" + line + "/api/v1/stats/daily?from=2026-11-28&to=2026-12-02"
			}
			return endpoint != ""
		})
		return cmd, endpoint
	}
	client := sourceClient()
	read := func(endpoint string) dailySeries {
		t.Helper()
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
		if err != nil {
			t.Fatal(err)
		}
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var series dailySeries
		if res.StatusCode == http.StatusServiceUnavailable {
			return series
		}
		if err := json.NewDecoder(res.Body).Decode(&series); err != nil || res.StatusCode != http.StatusOK {
			t.Fatalf("statistics HTTP status %d: %v", res.StatusCode, err)
		}
		return series
	}
	assertSeries := func(series dailySeries, blocks []block, revision string, dates []string) {
		t.Helper()
		dispID := displayIdentity(id, profile.RPCGenesisByteOrder)
		tip := anchor{convertNodeHash(blocks[3].hash, profile.RPCGenesisByteOrder), "3"}
		if series.Revision != revision || series.AsOf != tip || series.SourceTip != tip ||
			series.Profile != dispID.Profile || series.Genesis != dispID.Binding.Genesis || series.SigningChain != dispID.Binding.ChainID ||
			series.IndexProfile != dispID.Binding.IndexProfile || series.BlockOne != dispID.BlockOne ||
			!series.Coverage.covers("3") || !series.Fresh || series.Availability != "current" {
			t.Fatalf("statistics revision does not match pinned native tip: %+v", series)
		}
		counts := make(map[string][2]int64)
		for i, b := range blocks[1:] {
			day := time.Unix(b.timestamp, 0).UTC().Format(dayLayout)
			if day != dates[i] {
				t.Fatalf("height %d mined on %s, want %s", b.height, day, dates[i])
			}
			counts[day] = [2]int64{counts[day][0] + 1, counts[day][1] + b.txs}
		}
		var want []dailyBucket
		for _, day := range slices.Compact(slices.Clone(dates)) {
			count := counts[day]
			want = append(want, dailyBucket{day, strconv.FormatInt(count[0], 10),
				strconv.FormatInt(count[1], 10), day == time.Now().UTC().Format(dayLayout)})
		}
		if !slices.Equal(series.Buckets, want) {
			t.Fatalf("statistics buckets %+v disagree with native UTC counts %+v", series.Buckets, want)
		}
		var hashes []string
		if err := admin.QueryRow(ctx, "SELECT array_agg(hash ORDER BY height) FROM lotus_stats.blocks").Scan(&hashes); err != nil {
			t.Fatal(err)
		}
		var wantHashes []string
		for _, b := range blocks {
			wantHashes = append(wantHashes, b.hash)
		}
		if !slices.Equal(hashes, wantHashes) {
			t.Fatalf("stored blocks %v disagree with native hashes %v", hashes, wantHashes)
		}
		t.Logf("revision %s: hashes %v, counts %+v", revision, hashes, want)
	}
	waitSeries := func(endpoint, revision string) dailySeries {
		t.Helper()
		var result dailySeries
		waitForStats(t, ctx, "statistics revision "+revision, func() bool {
			result = read(endpoint)
			return result.Revision == revision
		})
		return result
	}

	readEconomic := func(endpoint, revision string, totals *nativeForkTotals) {
		t.Helper()
		endpoint = strings.Split(endpoint, "/api/v1/stats/daily")[0] + "/api/v1/stats/economic?from=2026-11-28T00:00:00Z&to=2026-12-02T00:00:00Z&interval=1d&revision=" + revision
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
		if err != nil {
			t.Fatal(err)
		}
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var result economicSeries
		if err := json.NewDecoder(res.Body).Decode(&result); err != nil || res.StatusCode != 200 {
			t.Fatalf("native economic HTTP %d: %v", res.StatusCode, err)
		}
		if result.Revision != revision || !result.Fresh || result.Totals.BlockCount != "4" || result.Totals.PricedBlockCount != "3" || result.Totals.BurnKnownBlocks != "4" || len(result.Items) != len(totals.difficultyByDay) {
			t.Fatalf("native economic coverage failed: %+v", result)
		}
		assertDecimal(t, result.Totals.ExpectedWork, totals.work.String())
		assertDecimal(t, result.Totals.GrossCoinbasePayoutAtoms, totals.payout.String())
		assertDecimal(t, result.Totals.ExplicitBurnAtoms, "0")
		if result.DifficultyScale != strconv.FormatInt(difficultyScale, 10) {
			t.Fatalf("unexpected difficulty scale %s", result.DifficultyScale)
		}
		for _, b := range result.Items {
			difficulty, ok := totals.difficultyByDay[b.BucketStart]
			if !ok {
				t.Fatalf("no blocks mined during economic bucket %s", b.BucketStart)
			}
			assertDecimal(t, b.SumDifficultyScaled, difficulty.String())
		}
	}
	oldPin, old, oldTotals := chain()
	api, endpoint := startAPI("serve")
	writer := startStatsWriter(t, ctx, binary, pg.dsn(fixtureIngest), upstream)
	assertSeries(waitSeries(endpoint, "1"), old, "1", []string{"2026-11-28", "2026-11-28", "2026-11-29"})
	readEconomic(endpoint, "1", oldTotals)
	stopRegtestProcess(t, writer)
	var node *exec.Cmd
	var explorerURL string
	cursorFile := filepath.Join(dir, "history-cursor.json")
	if e2e {
		registry := ""
		if os.Getenv("STATS_TEST_REGTEST_CAPTURE") != "" {
			registry = writeExplorerRegtestRegistry(t, dir, daemonPath, id.Profile, profile)
		}
		node, explorerURL = startExplorerE2E(t, ctx, dir, base.String(), strings.Split(endpoint, "/api/v1/stats/daily")[0], id.Profile, rpc("getblockhash", "1"), "regtest", "regtest", registry)
		assertExplorerE2E(t, ctx, explorerURL, "regtest", "1", 2, cursorFile, "baseline", oldTotals)
	}

	rpc("invalidateblock", rpc("getblockhash", "2"))
	if rpc("getblockcount") != "1" {
		t.Fatal("invalidating height 2 must roll the chain back to the block-one checkpoint")
	}
	mine(firstDay + 86460)
	mine(firstDay + 172860)
	_, replacement, replacementTotals := chain()
	if old[0] != replacement[0] || old[1] != replacement[1] ||
		old[2].hash == replacement[2].hash || old[3].hash == replacement[3].hash {
		t.Fatal("expected exactly the two blocks above the checkpoint to be replaced")
	}
	if _, _, err := upstream.page(ctx, oldPin, 3, 2); !errors.Is(err, errStalePin) {
		t.Fatalf("old native pin should expire after the fork: %v", err)
	}
	writer = startStatsWriter(t, ctx, binary, pg.dsn(fixtureIngest), upstream)
	afterFork := waitSeries(endpoint, "2")
	newDates := []string{"2026-11-28", "2026-11-29", "2026-11-30"}
	assertSeries(afterFork, replacement, "2", newDates)
	readEconomic(endpoint, "2", replacementTotals)
	stopRegtestProcess(t, writer)
	if e2e {
		assertExplorerE2E(t, ctx, explorerURL, "regtest", "2", 3, cursorFile, "baseline", replacementTotals)
		pollFreshEIAFixture(t, ctx, pg, admin, owner, id)
		assertExplorerE2E(t, ctx, explorerURL, "regtest", "2", 3, cursorFile, "verified-poll", replacementTotals)
		stopRegtestProcess(t, node)
	}
	stopRegtestProcess(t, api)
	pg.control(t, "restart")
	admin = pg.open(t, fixtureAdmin)
	api, endpoint = startAPI("serve-restarted")
	reopened := waitSeries(endpoint, "2")
	assertSeries(reopened, replacement, "2", newDates)
	readEconomic(endpoint, "2", replacementTotals)
	if !reopened.ObservedAt.Equal(afterFork.ObservedAt) || !reopened.ValidatedAt.Equal(afterFork.ValidatedAt) {
		t.Fatal("restarted PostgreSQL changed the persisted observation")
	}
	writer = startStatsWriter(t, ctx, binary, pg.dsn(fixtureIngest), upstream)
	var repolled dailySeries
	waitForStats(t, ctx, "unchanged revision to be revalidated", func() bool {
		repolled = read(endpoint)
		return repolled.ValidatedAt.After(reopened.ValidatedAt)
	})
	assertSeries(repolled, replacement, "2", newDates)
	if !repolled.ObservedAt.Equal(afterFork.ObservedAt) {
		t.Fatal("repoll changed the original observation")
	}
	t.Log("same database reopened before replay; duplicate poll advanced validation with revision, tip and counts preserved")
	stopRegtestProcess(t, writer)
	stopRegtestProcess(t, api)
	rpc("stop")
	if err := daemon.Wait(); err != nil {
		t.Fatal(err)
	}
}

func nativeBlockHash(t *testing.T, rpc, order string) string {
	t.Helper()
	digest := convertNodeHash(rpc, order)
	if digest == "" {
		t.Fatalf("invalid RPC block hash %q for byte order %q", rpc, order)
	}
	return digest
}
