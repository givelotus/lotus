package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"github.com/givelotus/lotus/explorer/stats/chronikpb"
	"github.com/jackc/pgx/v5/pgxpool"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func explorerE2E(t *testing.T) bool {
	t.Helper()
	if os.Getenv("STATS_TEST_EXPLORER_E2E") != "1" {
		return false
	}
	if _, err := os.Stat("../dist/network-profiles.json"); err != nil {
		t.Fatal("run npm ci and npm run build:public-testnet in explorer before opt-in E2E")
	}
	if _, err := exec.LookPath("node"); err != nil {
		t.Fatal(err)
	}
	return true
}

func startExplorerE2E(t *testing.T, ctx context.Context, dir, chronik, stats, profile, rpcCheckpoint, kind, label, registry string) (*exec.Cmd, string) {
	t.Helper()
	mode := "--pinned"
	if kind == "captured-testnet" {
		mode = "--public-testnet"
	}
	cmd := exec.CommandContext(ctx, "node", "server.mjs", mode, "--port", "0", "--api", chronik, "--stats-api", stats)
	cmd.Dir = ".."
	if kind == "captured-testnet" {
		cmd.Dir = explorerForCapturedTestnet(t, dir, profile)
	}
	// Keep fixture identity independent of caller environment.
	for _, entry := range os.Environ() {
		key, _, _ := strings.Cut(entry, "=")
		if key != "LOTUS_PROFILE" && key != "LOTUS_BLOCK_ONE_RPC" && key != "LOTUS_PROFILE_REGISTRY" && key != "CHRONIK_API_PREFIX" {
			cmd.Env = append(cmd.Env, entry)
		}
	}
	cmd.Env = append(cmd.Env, "LOTUS_PROFILE="+profile, "LOTUS_BLOCK_ONE_RPC="+rpcCheckpoint)
	if registry != "" {
		cmd.Env = append(cmd.Env, "LOTUS_PROFILE_REGISTRY="+registry)
	}
	logfile := filepath.Join(dir, label+"-explorer.log")
	startRegtestProcess(t, cmd, logfile)
	endpoint := ""
	waitForStats(t, ctx, "Node Explorer HTTP listener", func() bool {
		data, err := os.ReadFile(logfile)
		if err != nil {
			t.Fatal(err)
		}
		_, line, found := strings.Cut(string(data), "Lotus Explorer: ")
		if found {
			address, _, ok := strings.Cut(line, "\n")
			if ok {
				endpoint = strings.TrimSuffix(address, "/")
			}
		}
		return endpoint != ""
	})
	return cmd, endpoint
}

// The capture is of an earlier testnet, which the registry keeps but no longer
// names as the active one. The public testnet Explorer reads only the registry
// packaged beside it, so run a copy of the built Explorer whose packaged
// registry names the captured chain as the active testnet. Nothing else in the
// registry changes: the Explorer still checks the capture against the recorded
// genesis, block one and daemon of that profile.
func explorerForCapturedTestnet(t *testing.T, dir, profile string) string {
	t.Helper()
	root := filepath.Join(dir, "captured-explorer")
	copyFiles := func(from, to string) {
		entries, err := os.ReadDir(from)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(to, 0o755); err != nil {
			t.Fatal(err)
		}
		for _, entry := range entries {
			if !entry.Type().IsRegular() {
				continue
			}
			data, err := os.ReadFile(filepath.Join(from, entry.Name()))
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(to, entry.Name()), data, 0o644); err != nil {
				t.Fatal(err)
			}
		}
	}
	copyFiles("..", root)
	copyFiles(filepath.Join("..", "dist"), filepath.Join(root, "dist"))
	// The Nuxt web UI (npm run build) is a directory tree served by server.mjs.
	webui := filepath.Join("..", "webui")
	if err := filepath.WalkDir(webui, func(path string, entry fs.DirEntry, err error) error {
		if err != nil || !entry.IsDir() {
			return err
		}
		rel, err := filepath.Rel(webui, path)
		if err != nil {
			return err
		}
		copyFiles(path, filepath.Join(root, "webui", rel))
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	baseline, err := os.ReadFile("source-baseline.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "stats"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "stats", "source-baseline.json"), baseline, 0o644); err != nil {
		t.Fatal(err)
	}
	if modules, err := filepath.Abs(filepath.Join("..", "node_modules")); err == nil {
		if _, err := os.Stat(modules); err == nil {
			if err := os.Symlink(modules, filepath.Join(root, "node_modules")); err != nil {
				t.Fatal(err)
			}
		}
	}
	packaged := filepath.Join(root, "dist", "network-profiles.json")
	var registry map[string]any
	raw, err := os.ReadFile(packaged)
	if err != nil || json.Unmarshal(raw, &registry) != nil {
		t.Fatalf("unreadable packaged registry: %v", err)
	}
	active, ok := registry["active_profiles"].(map[string]any)
	if !ok {
		t.Fatal("packaged registry names no active profiles")
	}
	active["testnet"] = profile
	if raw, err = json.Marshal(registry); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(packaged, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	return root
}

func assertExplorerE2E(t *testing.T, ctx context.Context, endpoint, kind, revision string, buckets int, staleFile, phase string, nativeTotals *nativeForkTotals) {
	t.Helper()
	cmd := exec.CommandContext(ctx, "node", "tests/economic-native-e2e.mjs", endpoint, kind, revision, strconv.Itoa(buckets), staleFile, phase)
	if nativeTotals != nil {
		cmd.Args = append(cmd.Args, nativeTotals.work.String(), nativeTotals.payout.String())
	}
	cmd.Dir = ".."
	data, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("real HTTP Explorer/browser API gate: %v\n%s", err, data)
	}
	t.Logf("real HTTP Explorer/browser API: %s", strings.TrimSpace(string(data)))
}

// This source uses captured real block-zero and block-one header/transaction
// records, not a fabricated price API. Its synthetic historic height-one
// observation adjusts only snapshot/confirmation metadata. The actual active
// public chain may be much longer and is not represented by this fixture.
func TestCapturedTestnetExplorerE2E(t *testing.T) {
	if !explorerE2E(t) {
		t.Skip("set STATS_TEST_EXPLORER_E2E=1 for real Go/Node HTTP gate")
	}
	pg := newTestPostgres(t)
	dir := t.TempDir()
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	var captured struct {
		Seed struct {
			Data struct {
				Items []map[string]any `json:"items"`
			} `json:"data"`
			Snapshot snapshot `json:"snapshot"`
		} `json:"seed"`
		Records map[string]map[string]any `json:"records"`
	}
	raw, err := os.ReadFile("testdata/public-testnet-blocks-0-1.json")
	if err != nil || json.Unmarshal(raw, &captured) != nil {
		t.Fatalf("unreadable testnet capture: %v", err)
	}
	id := identity{"lotus-public-testnet-2", captured.Seed.Snapshot.binding, "a84e97d8699152d7f6e785b81a3b52df5fe7178cdc50ce62002e782bca060000"}
	snap := snapshot{id.Binding, id.BlockOne, "1", "captured-testnet-fixture", "1"}
	cover := coverage{"0", "1", true, "canonical_confirmed"}
	tip := anchor{id.BlockOne, "1"}
	token := "captured-testnet-pin"
	for _, b := range captured.Seed.Data.Items {
		height, _ := strconv.Atoi(b["height"].(string))
		b["confirmations"] = strconv.Itoa(2 - height)
	}
	for path, e := range captured.Records {
		e["snapshot"] = snap
		e["coverage"] = cover
		e["snapshot_token"] = token
		d := e["data"].(map[string]any)
		if height, ok := d["height"].(string); ok {
			n, _ := strconv.Atoi(height)
			d["confirmations"] = strconv.Itoa(2 - n)
		}
		if strings.HasSuffix(path, "/transactions") {
			for _, v := range d["items"].([]any) {
				tx := v.(map[string]any)
				n, _ := strconv.Atoi(tx["location"].(map[string]any)["height"].(string))
				tx["confirmations"] = strconv.Itoa(2 - n)
			}
		}
	}
	upstreamHTTP := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		pin := r.URL.Query().Get("snapshot_token")
		if pin != "" && pin != token {
			http.Error(w, "stale", 409)
			return
		}
		gen := uint64(1)
		pbSnap := toPBSnapshot(snap)
		pbCov := toPBCoverage(cover)
		if r.URL.Path == "/status" {
			writeProto(w, &chronikpb.LotusStatusResponse{
				Ready:               true,
				Reason:              "ready",
				IndexedAnchor:       toPBAnchor(tip),
				AuthoritativeAnchor: toPBAnchor(tip),
				Binding:             toPBBinding(id.Binding),
				Coverage:            pbCov,
				Generation:          &gen,
				ServiceEpoch:        epochBytes(snap.Epoch),
				Capabilities: &chronikpb.LotusCapabilities{
					Blocks: true, Transactions: true, TransactionWire: true,
					Outputs: true, Assets: true, AssetEvents: true, Branches: true,
				},
				Limits: &chronikpb.LotusLimits{
					CursorBytes: 2048, ExaminedRecords: 1024, KeyReads: 4096,
					PageSize: 100, RequestBytes: 32768, ResponseBytes: 262144, WireChunkBytes: 32768,
				},
			})
			return
		}
		path := strings.TrimPrefix(r.URL.Path, "/explorer/")
		switch path {
		case "blocks":
			before, _ := strconv.Atoi(r.URL.Query().Get("before_height"))
			size, _ := strconv.Atoi(r.URL.Query().Get("page_size"))
			if before < 1 || size < 1 {
				http.Error(w, "range", 400)
				return
			}
			top := min(1, before-1)
			items := make([]*chronikpb.LotusBlockSummary, 0, size)
			for i := top; i >= 0 && len(items) < size; i-- {
				items = append(items, jsonBlockSummaryToPB(captured.Seed.Data.Items[1-i]))
			}
			exhausted := top-len(items)+1 == 0
			next := ""
			if !exhausted {
				next = "more"
			}
			writeProto(w, &chronikpb.LotusBlocksResponse{
				SnapshotToken: token, Snapshot: pbSnap, Coverage: pbCov,
				Items: items, Exhausted: exhausted, NextCursor: next,
			})
		case "blocks/by-height/1":
			rawRec, _ := json.Marshal(captured.Records["blocks/"+id.BlockOne])
			writeProto(w, capturedRecordToProto("blocks/"+id.BlockOne, rawRec))
		case "blocks/by-height/0":
			rawRec, _ := json.Marshal(captured.Records["blocks/"+id.Binding.Genesis])
			writeProto(w, capturedRecordToProto("blocks/"+id.Binding.Genesis, rawRec))
		default:
			if record, ok := captured.Records[path]; ok {
				rawRec, _ := json.Marshal(record)
				msg := capturedRecordToProto(path, rawRec)
				// Archived pre-reset capture predates Chronik serving coinbase inputs as mined.
				if resp, ok := msg.(*chronikpb.LotusTxInputsResponse); ok && len(resp.Items) == 1 {
					switch path {
					case "transactions/by-id/7884aea8589a013e788d054c1860c9c7287c5abf3c95d4d52f088a425acbfe14/inputs":
						resp.Items[0].PrevTxid = mustHex(zeroHash)
						resp.Items[0].PrevIndex = 0
					case "transactions/by-id/62e1a87b5cbd0f5372fb7783b9af23d2363b86e61fe630822eb731b5cde959e6/inputs":
						resp.Items[0].PrevTxid = mustHex(id.Binding.Genesis)
						resp.Items[0].PrevIndex = 1
					}
				}
				writeProto(w, msg)
			} else {
				http.NotFound(w, r)
			}
		}
	}))
	defer upstreamHTTP.Close()
	base, _ := url.Parse(upstreamHTTP.URL)
	upstream := source{base: base, http: sourceClient(), id: id, hashOrder: "native"}
	admin := pg.open(t, fixtureAdmin)
	owner := initStatsRoles(t, ctx, pg, admin, id)
	chain := store{db: pg.open(t, fixtureIngest), id: id, hashOrder: "native"}
	if err := reconcile(ctx, chain, upstream); err != nil {
		t.Fatal(err)
	}
	// Actual Go handler backed by the separate read-only login and PostgreSQL;
	// no mock durable/source JSON bypasses validation.
	reader := store{db: pg.open(t, fixtureReader), id: id, hashOrder: "native"}
	statsHTTP := httptest.NewServer(reader.handler())
	defer statsHTTP.Close()
	node, endpoint := startExplorerE2E(t, ctx, dir, upstreamHTTP.URL, statsHTTP.URL, id.Profile, id.BlockOne, "captured-testnet", "testnet", "")
	cursorFile := filepath.Join(dir, "source-cursor.json")
	assertExplorerE2E(t, ctx, endpoint, "captured-testnet", "1", 2, cursorFile, "baseline", nil)
	pollFreshEIAFixture(t, ctx, pg, admin, owner, id)
	assertExplorerE2E(t, ctx, endpoint, "captured-testnet", "1", 2, cursorFile, "verified-poll", nil)
	stopRegtestProcess(t, node)
	t.Logf("captured native facts replayed on isolated profile %s; not live production", id.Profile)
}

// A deterministic synthetic provider workbook for the last complete month.
// Existing pinned historical values are copied unchanged; only later test
// periods use synthetic values. This fixture never enters production data or
// claims a real current observation and does not depend on calendar age of the
// captured September release. The actual provider parser and poll transaction
// must accept it before Node readiness is allowed to pass.
func syntheticFreshEIA(t *testing.T, now time.Time) ([]byte, []byte) {
	t.Helper()
	baseline, err := readBundledSources()
	if err != nil {
		t.Fatal(err)
	}
	historical := map[string]string{}
	for _, r := range baseline.Electricity {
		historical[r.EffectiveFrom] = r.OriginalValue
	}
	period := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC).AddDate(0, -1, 0)
	latest := baseline.Electricity[len(baseline.Electricity)-1].EffectiveFrom
	if period.Format(dayLayout) <= latest {
		t.Fatal("synthetic future readiness fixture requires a clock after the pinned latest period")
	}
	year := period.Year()
	labels := []string{
		"Table 5.3. Average Price of Electricity to Ultimate Customers:",
		fmt.Sprintf("Total by End-Use Sector, %d - %s (Cents per Kilowatthour)", year, period.Format("January 2006")),
		"Period", "Residential", "Commercial", "Industrial", "Transportation", "All Sectors",
		fmt.Sprintf("Year %d", year),
	}
	var sheet strings.Builder
	sheet.WriteString(`<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c></row><row><c r="A2" t="s"><v>1</v></c></row><row>`)
	for i := 0; i < 6; i++ {
		fmt.Fprintf(&sheet, `<c r="%c3" t="s"><v>%d</v></c>`, 'A'+i, i+2)
	}
	sheet.WriteString(`</row><row><c r="A4" t="s"><v>8</v></c></row>`)
	for month := time.January; month <= period.Month(); month++ {
		labelIndex := len(labels)
		labels = append(labels, month.String())
		key := time.Date(year, month, 1, 0, 0, 0, 0, time.UTC).Format(dayLayout)
		value := historical[key]
		if value == "" {
			value = "9.52"
		} // Synthetic later-period test data only.
		row := int(month) + 4
		fmt.Fprintf(&sheet, `<row><c r="A%d" t="s"><v>%d</v></c><c r="D%d" s="0"><v>%s</v></c></row>`, row, labelIndex, row, value)
	}
	sheet.WriteString(`</sheetData></worksheet>`)
	labels = append(labels, "Geographic coverage is the 50 States and the District of Columbia.", fmt.Sprintf("Values for %d and prior years are final.", year-1), fmt.Sprintf("Values for %d are preliminary estimates", year))
	var shared bytes.Buffer
	shared.WriteString(`<sst>`)
	for _, label := range labels {
		shared.WriteString(`<si><t>`)
		if err := xml.EscapeText(&shared, []byte(label)); err != nil {
			t.Fatal(err)
		}
		shared.WriteString(`</t></si>`)
	}
	shared.WriteString(`</sst>`)
	var workbook bytes.Buffer
	z := zip.NewWriter(&workbook)
	for _, entry := range []struct{ name, data string }{{"xl/sharedStrings.xml", shared.String()}, {"xl/worksheets/sheet1.xml", sheet.String()}, {"xl/styles.xml", `<styleSheet><cellXfs><xf numFmtId="2"/></cellXfs></styleSheet>`}} {
		w, err := z.Create(entry.name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(entry.data)); err != nil {
			t.Fatal(err)
		}
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	metadata := fmt.Sprintf(`<span>Data for %s</span><span>Release Date:</span><span class="date">%s</span><span>Next Release Date:</span><span class="date">%s</span>`, period.Format("January 2006"), now.Format("January 2, 2006"), now.AddDate(0, 1, 0).Format("January 2, 2006"))
	return workbook.Bytes(), []byte(metadata)
}

func pollFreshEIAFixture(t *testing.T, ctx context.Context, pg testPostgres, admin *pgxpool.Pool, owner store, id identity) {
	t.Helper()
	if _, err := admin.Exec(ctx, `CREATE ROLE lotus_stats_e2e_sources LOGIN; GRANT CONNECT ON DATABASE lotus_stats_test TO lotus_stats_e2e_sources`); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.db.Exec(ctx, `GRANT USAGE ON SCHEMA lotus_stats TO lotus_stats_e2e_sources;
GRANT SELECT ON lotus_stats.state,lotus_stats.source_state,lotus_stats.source_health,lotus_stats.source_observations,lotus_stats.source_poll_events TO lotus_stats_e2e_sources;
GRANT UPDATE ON lotus_stats.source_state,lotus_stats.source_health TO lotus_stats_e2e_sources;
GRANT INSERT ON lotus_stats.source_observations TO lotus_stats_e2e_sources;
GRANT UPDATE(last_verified_at) ON lotus_stats.source_observations TO lotus_stats_e2e_sources;
GRANT INSERT,UPDATE ON lotus_stats.source_poll_events TO lotus_stats_e2e_sources`); err != nil {
		t.Fatal(err)
	}
	writer := store{db: pg.open(t, "lotus_stats_e2e_sources"), id: id, hashOrder: "native"}
	now := time.Now().UTC()
	workbook, metadata := syntheticFreshEIA(t, now)
	if err := pollSourcesOnce(ctx, writer, sourceMockClient(t, workbook, metadata), func() time.Time { return now }); err != nil {
		t.Fatal("synthetic current EIA poll publication", err)
	}
}
