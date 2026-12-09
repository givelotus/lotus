package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

const (
	nativeArchiveSHA = "a086af448d27a6faa93c16ab2d1c21cf3d2be1c2759af468e5860449751fd851"
	nativePayout     = "rxpi1q3kyn864ahcz30gf9pyvjmqedsar03qddua5g0utl8agd55kwzevs9fqtl4wf"
)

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
	if archive == "" {
		t.Skip("set STATS_TEST_NATIVE_ARCHIVE to the local pinned Darwin arm64 archive")
	}
	if runtime.GOOS != "darwin" || runtime.GOARCH != "arm64" || os.Getenv("STATS_TEST_POSTGRES_DIR") == "" {
		t.Fatal("run the native gate using ./test-postgres.sh on Darwin arm64")
	}
	dir := t.TempDir()
	unpackNativeRegtest(t, archive, dir)
	pg := newTestPostgres(t)
	binary := statsTestBinary(t)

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
	conf := filepath.Join(dataDir, "lotus.conf")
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
	daemon := exec.CommandContext(ctx, filepath.Join(dir, "lotusd"), append(slices.Clone(config),
		"-server=1", "-rpcbind=127.0.0.1", "-rpcallowip=127.0.0.1",
		"-chronik=1", "-chronikbind="+chronikAddr, "-chronikpubliconrpcport=0",
		"-networkactive=0", "-listen=0", "-connect=0", "-dnsseed=0", "-discover=0", "-dbcache=64", "-printtoconsole")...)
	startRegtestProcess(t, daemon, filepath.Join(dir, "daemon.log"))

	rpcArgs := append(slices.Clone(config), "-rpcconnect=127.0.0.1", "-rpcclienttimeout=3", "-rpcwait")
	rpc := func(args ...string) string {
		t.Helper()
		command := exec.CommandContext(ctx, filepath.Join(dir, "lotus-cli"), append(slices.Clone(rpcArgs), args...)...)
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
	const rpcGenesis = "1974af31d01f0a6fdc73ce1d3cd26074a3581bf5fdb137bcff96739339917afe"
	if rpc("getblockcount") != "0" || rpc("getblockhash", "0") != rpcGenesis {
		t.Fatal("fixture did not start on the pinned empty regtest")
	}
	t.Log("fresh pinned regtest, loopback-only RPC and Chronik, peer networking disabled")
	mine := func(timestamp int64) {
		t.Helper()
		rpc("setmocktime", strconv.FormatInt(timestamp, 10))
		rpc("generatetoaddress", "1", nativePayout)
	}
	mine(firstDay + 60)
	checkpoint := nativeBlockHash(t, rpc("getblockhash", "1"))
	mine(firstDay + 86390)
	mine(firstDay + 86430)

	base, err := url.Parse("http://" + chronikAddr)
	if err != nil {
		t.Fatal(err)
	}
	id := identity{"lotus-v2-regtest-0464de78", binding{zeroHash, nativeBlockHash(t, rpcGenesis),
		"79cfff930f7bf113d3f301ea962e090aa4da1c2ed04c54ecb91096a33fae3d96"}, checkpoint}
	upstream := source{base, sourceClient(), id}
	admin := pg.open(t, fixtureAdmin)
	owner := initStatsRoles(t, ctx, pg, admin, id)

	chain := func() (observation, []block) {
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
		for _, b := range blocks {
			rpcHash := rpc("getblockhash", strconv.FormatInt(b.height, 10))
			var header struct {
				Time   int64  `json:"time"`
				Count  int64  `json:"nTx"`
				Parent string `json:"previousblockhash"`
			}
			if err := json.Unmarshal([]byte(rpc("getblockheader", rpcHash)), &header); err != nil {
				t.Fatal(err)
			}
			parent := zeroHash
			if b.height > 0 {
				parent = nativeBlockHash(t, header.Parent)
			}
			if b.hash != nativeBlockHash(t, rpcHash) || b.parent != parent ||
				b.timestamp != header.Time || b.txs != header.Count {
				t.Fatalf("pinned native record disagrees with RPC at height %d: %+v != %+v", b.height, b, header)
			}
		}
		return obs, blocks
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
		tip := anchor{blocks[3].hash, "3"}
		if series.Revision != revision || series.AsOf != tip || series.SourceTip != tip ||
			series.Profile != id.Profile || series.Genesis != id.Binding.Genesis || series.SigningChain != id.Binding.ChainID ||
			series.IndexProfile != id.Binding.IndexProfile || series.BlockOne != checkpoint ||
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

	readEconomic := func(endpoint, revision string, expectedBuckets int) {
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
		if result.Revision != revision || !result.Fresh || result.Totals.BlockCount != "4" || result.Totals.PricedBlockCount != "3" || result.Totals.BurnKnownBlocks != "4" || len(result.Items) != expectedBuckets {
			t.Fatalf("native economic coverage failed: %+v", result)
		}
		assertDecimal(t, result.Totals.ExpectedWork, "6")
		assertDecimal(t, result.Totals.GrossCoinbasePayoutAtoms, "14999999265")
		assertDecimal(t, result.Totals.ExplicitBurnAtoms, "0")
		if result.DifficultyScale != "1000000000000000000" {
			t.Fatalf("unexpected difficulty scale %s", result.DifficultyScale)
		}
		for _, b := range result.Items {
			count, err := strconv.ParseInt(b.BlockCount, 10, 64)
			if err != nil {
				t.Fatal(err)
			}
			assertDecimal(t, b.SumDifficultyScaled, strconv.FormatInt(count*465654237, 10))
		}
	}
	oldPin, old := chain()
	api, endpoint := startAPI("serve")
	writer := startStatsWriter(t, ctx, binary, pg.dsn(fixtureIngest), upstream)
	assertSeries(waitSeries(endpoint, "1"), old, "1", []string{"2026-11-28", "2026-11-28", "2026-11-29"})
	readEconomic(endpoint, "1", 2)
	stopRegtestProcess(t, writer)
	var node *exec.Cmd
	var explorerURL string
	cursorFile := filepath.Join(dir, "history-cursor.json")
	if e2e {
		node, explorerURL = startExplorerE2E(t, ctx, dir, base.String(), strings.Split(endpoint, "/api/v1/stats/daily")[0], id.Profile, rpc("getblockhash", "1"), "regtest", "regtest")
		assertExplorerE2E(t, ctx, explorerURL, "regtest", "1", 2, cursorFile, "baseline")
	}

	rpc("invalidateblock", rpc("getblockhash", "2"))
	if rpc("getblockcount") != "1" {
		t.Fatal("invalidating height 2 must roll the chain back to the block-one checkpoint")
	}
	mine(firstDay + 86460)
	mine(firstDay + 172860)
	_, replacement := chain()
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
	readEconomic(endpoint, "2", 3)
	stopRegtestProcess(t, writer)
	if e2e {
		assertExplorerE2E(t, ctx, explorerURL, "regtest", "2", 3, cursorFile, "baseline")
		pollFreshEIAFixture(t, ctx, pg, admin, owner, id)
		assertExplorerE2E(t, ctx, explorerURL, "regtest", "2", 3, cursorFile, "verified-poll")
		stopRegtestProcess(t, node)
	}
	stopRegtestProcess(t, api)
	pg.control(t, "restart")
	admin = pg.open(t, fixtureAdmin)
	api, endpoint = startAPI("serve-restarted")
	reopened := waitSeries(endpoint, "2")
	assertSeries(reopened, replacement, "2", newDates)
	readEconomic(endpoint, "2", 3)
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

func nativeBlockHash(t *testing.T, rpc string) string {
	t.Helper()
	digest, err := hex.DecodeString(rpc)
	if err != nil || len(digest) != 32 {
		t.Fatalf("invalid RPC block hash %q: %v", rpc, err)
	}
	slices.Reverse(digest)
	return hex.EncodeToString(digest)
}
