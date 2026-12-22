package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

func sourceFixture(t *testing.T) ([]byte, []byte, time.Time) {
	t.Helper()
	w, err := os.ReadFile("source-evidence/eia-epm-5-3-2026-11-24.xlsx")
	if err != nil {
		t.Fatal(err)
	}
	m, err := os.ReadFile("source-evidence/eia-epm-5-3-2026-11-24.html")
	if err != nil {
		t.Fatal(err)
	}
	at, err := time.Parse(time.RFC3339, baselineVerifiedAt)
	if err != nil {
		t.Fatal(err)
	}
	return w, m, at
}

func TestBundledSourceEvidence(t *testing.T) {
	w, m, _ := sourceFixture(t)
	if sha(w) != "1df4c291252a34d6f2574ec57370638b600c5970a0d4d0200fb41f48779d3191" || sha(m) != "a13219d299e8b224b4e64b999057c495fbb9c592f23697799f1c56479f92b0e5" {
		t.Fatal("source fixture hash changed")
	}
	want, err := makeSourceBaseline(w, m)
	if err != nil {
		t.Fatal(err)
	}
	got, err := readBundledSources()
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatal("bundled normalized observations differ from pinned artifacts")
	}
	if len(got.Electricity) != 33 || got.Electricity[0].EffectiveFrom != "2024-01-01" {
		t.Fatal("unexpected baseline period coverage")
	}
	last := got.Electricity[len(got.Electricity)-1]
	if last.Value != "0.0952" || last.OriginalValue != "9.52" || last.EffectiveFrom != "2026-09-01" || last.EffectiveTo == nil || *last.EffectiveTo != "2026-10-01" || last.PublishedAt == nil || *last.PublishedAt != "2026-11-24" || last.Status != "reported_preliminary" {
		t.Fatalf("incorrect September observation: %+v", last)
	}
	for _, r := range got.Electricity {
		if r.EffectiveFrom == "2026-01-01" && (r.Value != "0.0929" || r.SourceNumericToken != "9.2899999999999991" || r.OriginalValue != "9.29") {
			t.Fatalf("binary floating debris leaked: %+v", r)
		}
	}
	if got.Efficiency[0].Kind != "scenario" || got.Efficiency[0].Numerator != "500" || got.Efficiency[0].Denominator != "11" || got.Efficiency[0].Value != "45.454545454545454545" {
		t.Fatal("unexpected declared scenario")
	}
}

func mutateWorkbook(t *testing.T, data []byte, path, old, updated string) []byte {
	t.Helper()
	z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	buf := new(bytes.Buffer)
	out := zip.NewWriter(buf)
	changed := false
	for _, f := range z.File {
		r, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		raw, err := io.ReadAll(r)
		r.Close()
		if err != nil {
			t.Fatal(err)
		}
		if f.Name == path {
			if !bytes.Contains(raw, []byte(old)) {
				t.Fatal("mutation target absent")
			}
			raw = bytes.Replace(raw, []byte(old), []byte(updated), 1)
			changed = true
		}
		writer, err := out.Create(f.Name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = writer.Write(raw); err != nil {
			t.Fatal(err)
		}
	}
	if err := out.Close(); err != nil || !changed {
		t.Fatal("failed to mutate workbook")
	}
	return buf.Bytes()
}

func TestEIAWorkbookValidation(t *testing.T) {
	w, m, at := sourceFixture(t)
	for _, test := range []struct{ name, path, old, new string }{
		{"units", "xl/sharedStrings.xml", "Cents per Kilowatthour", "Dollars per Kilowatthour"},
		{"sector", "xl/sharedStrings.xml", "<t>Industrial</t>", "<t>Commercial</t>"},
		{"region", "xl/sharedStrings.xml", "Geographic coverage is the 50 States and the District of Columbia.", "Geographic coverage is California."},
		{"precision_drift", "xl/worksheets/sheet1.xml", `<c r="D50" s="7"><v>9.52</v>`, `<c r="D50" s="7"><v>9.521</v>`},
		{"format_drift", "xl/worksheets/sheet1.xml", `<c r="D50" s="7"><v>9.52</v>`, `<c r="D50" s="0"><v>9.52</v>`},
		{"negative_rate", "xl/worksheets/sheet1.xml", `<c r="D50" s="7"><v>9.52</v>`, `<c r="D50" s="7"><v>-9.52</v>`},
		{"formula", "xl/worksheets/sheet1.xml", `<c r="D50" s="7"><v>9.52</v>`, `<c r="D50" s="7"><f>1+1</f><v>9.52</v>`},
		{"duplicate_period", "xl/worksheets/sheet1.xml", `<c r="A50" s="6" t="s"><v>18</v>`, `<c r="A50" s="6" t="s"><v>17</v>`},
	} {
		t.Run(test.name, func(t *testing.T) {
			bad := mutateWorkbook(t, w, test.path, test.old, test.new)
			if _, err := parseEIAWorkbook(bad, m, at); err == nil {
				t.Fatal("accepted malformed workbook")
			}
		})
	}
	for name, bad := range map[string][]byte{"release_mismatch": bytes.Replace(m, []byte("Data for September 2026"), []byte("Data for August 2026"), 1), "no_metadata": []byte("HTML error"), "future_release": bytes.Replace(m, []byte("November 24, 2026"), []byte("December 20, 2026"), 1)} {
		t.Run(name, func(t *testing.T) {
			if _, err := parseEIAWorkbook(w, bad, at); err == nil {
				t.Fatal("accepted invalid metadata")
			}
		})
	}
	if _, err := parseEIAWorkbook(make([]byte, eiaWorkbookLimit+1), m, at); err == nil {
		t.Fatal("accepted oversized workbook")
	}
}

type sourceFixtureTransport func(*http.Request) (*http.Response, error)

func (fn sourceFixtureTransport) RoundTrip(r *http.Request) (*http.Response, error) { return fn(r) }
func sourceMockClient(t *testing.T, workbook, metadata []byte) *http.Client {
	t.Helper()
	return &http.Client{Transport: sourceFixtureTransport(func(r *http.Request) (*http.Response, error) {
		if r.Method != http.MethodGet {
			t.Error("unexpected upstream method")
		}
		if got := r.Header.Get("User-Agent"); !strings.HasPrefix(got, "LotusExplorer/") || !strings.HasSuffix(got, " (+https://lotus.net)") {
			t.Errorf("upstream client name %q lacks the contact URL EIA requires", got)
		}
		var data []byte
		switch r.URL.String() {
		case eiaWorkbookURL:
			data = workbook
		case eiaMetadataURL:
			data = metadata
		default:
			t.Errorf("unexpected upstream %s", r.URL)
			return nil, errors.New("unknown upstream")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(data)), ContentLength: int64(len(data)), Header: make(http.Header), Request: r}, nil
	}), Timeout: time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

func TestSourceHTTPBounds(t *testing.T) {
	w, m, at := sourceFixture(t)
	if got, err := retrieveEIA(t.Context(), sourceMockClient(t, w, m), func() time.Time { return at }); err != nil || len(got) != 33 {
		t.Fatalf("fixture retrieval: %d %v", len(got), err)
	}
	for name, client := range map[string]*http.Client{
		"oversized": sourceMockClient(t, make([]byte, eiaWorkbookLimit+1), m),
		"unavailable": {Transport: sourceFixtureTransport(func(r *http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: 429, Body: io.NopCloser(strings.NewReader("throttle")), Header: make(http.Header), Request: r}, nil
		})},
		"transport": {Transport: sourceFixtureTransport(func(r *http.Request) (*http.Response, error) { return nil, errors.New("down") })},
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := retrieveEIA(t.Context(), client, func() time.Time { return at }); err == nil {
				t.Fatal("accepted failed upstream")
			}
		})
	}
}

func hardwareFixture(at time.Time) (hardwareImport, []byte) {
	// Synthetic unit/integration fixture only. Never bundled or presented as
	// observed hardware. These values exercise exact ratio and import checks.
	evidence := []byte("SYNTHETIC TEST FIXTURE: 1000 J, 25000000000 trials over 60 s")
	return hardwareImport{EffectiveFrom: at.UTC().Format(dayLayout), PublishedAt: nil, SourceURL: "https://example.invalid/test-only", SHA256: sha(evidence), Hardware: "Synthetic fixture", Algorithm: "BLAKE3", Workload: "Lotus full PoW nonce trial", Methodology: "Synthetic fixture; no real measurement", TrialCount: "25000000000", ElapsedSeconds: "60", EnergyJoules: "1000", PowerBoundary: "whole_device_wall", SoftwareRevision: strings.Repeat("a", 40)}, evidence
}

func TestHardwareImportValidation(t *testing.T) {
	_, _, at := sourceFixture(t)
	h, evidence := hardwareFixture(at)
	r, err := validateHardwareImport(h, evidence, at)
	if err != nil || r.Value != "40" || r.Numerator != "40" || r.Denominator != "1" || r.Kind != "measured" || r.PublishedAt != nil {
		t.Fatalf("fixture import %+v %v", r, err)
	}
	for name, mutate := range map[string]func(*hardwareImport){"sha256": func(h *hardwareImport) { h.SHA256 = strings.Repeat("0", 64) }, "bitcoin": func(h *hardwareImport) { h.Algorithm = "SHA256" }, "generic_blake3": func(h *hardwareImport) { h.Workload = "generic byte hashing" }, "power_assumption": func(h *hardwareImport) { h.PowerBoundary = "assumed_TDP" }, "url": func(h *hardwareImport) { h.SourceURL = "http://example.invalid/" }, "duration": func(h *hardwareImport) { h.ElapsedSeconds = "1" }, "future_date": func(h *hardwareImport) { h.EffectiveFrom = "2099-01-01" }, "noncanonical": func(h *hardwareImport) { h.EnergyJoules = "1e3" }} {
		t.Run(name, func(t *testing.T) {
			bad := h
			mutate(&bad)
			if _, err := validateHardwareImport(bad, evidence, at); err == nil {
				t.Fatal("accepted invalid benchmark")
			}
		})
	}
}

func TestSourcePostgresRevisionAndHealth(t *testing.T) {
	pg := newTestPostgres(t)
	upstream, _ := testSource(t)
	admin := pg.open(t, fixtureAdmin)
	ctx, cancel := context.WithTimeout(t.Context(), 40*time.Second)
	defer cancel()
	owner := initStatsRoles(t, ctx, pg, admin, upstream.id)
	if _, err := admin.Exec(ctx, `CREATE ROLE lotus_reference_writer LOGIN; GRANT CONNECT ON DATABASE lotus_stats_test TO lotus_reference_writer;`); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.db.Exec(ctx, `GRANT USAGE ON SCHEMA lotus_stats TO lotus_reference_writer;
GRANT SELECT ON lotus_stats.state,lotus_stats.source_state,lotus_stats.source_health,lotus_stats.source_observations,lotus_stats.source_poll_events TO lotus_reference_writer;
GRANT UPDATE ON lotus_stats.source_state,lotus_stats.source_health TO lotus_reference_writer;
GRANT INSERT ON lotus_stats.source_observations TO lotus_reference_writer;
GRANT UPDATE(last_verified_at) ON lotus_stats.source_observations TO lotus_reference_writer;
GRANT INSERT,UPDATE ON lotus_stats.source_poll_events TO lotus_reference_writer;
GRANT SELECT ON lotus_stats.source_state,lotus_stats.source_health,lotus_stats.source_observations TO lotus_stats_reader;`); err != nil {
		t.Fatal(err)
	}
	writer := store{db: pg.open(t, "lotus_reference_writer"), id: upstream.id, hashOrder: upstream.nodeHashOrder()}
	reader := store{db: pg.open(t, fixtureReader), id: upstream.id, hashOrder: upstream.nodeHashOrder()}
	var denied *pgconn.PgError
	if _, err := reader.db.Exec(ctx, `UPDATE lotus_stats.source_health SET status=status`); !errors.As(err, &denied) || denied.Code != "42501" {
		t.Fatalf("expected read-only denial: %v", err)
	}
	if _, err := writer.db.Exec(ctx, `DELETE FROM lotus_stats.source_observations WHERE false`); !errors.As(err, &denied) || denied.Code != "42501" {
		t.Fatalf("expected append-and-verify role denial: %v", err)
	}
	if err := owner.init(ctx); err != nil {
		t.Fatal(err)
	} // migration is idempotent
	w, m, at := sourceFixture(t)
	from, _ := sourceDate("2026-09-01")
	to, _ := sourceDate("2026-10-01")
	read := func(mode string, cutoff time.Time) sourceSeries {
		t.Helper()
		got, err := reader.sourceHistory(ctx, sourceElectricity, from, to, mode, cutoff)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	last := func(s sourceSeries) sourceRecord {
		t.Helper()
		if len(s.Observations) != 2 {
			t.Fatalf("expected preceding + effective record: %+v", s)
		}
		return s.Observations[1]
	}
	before := read("revised", time.Time{})
	if before.Revision != "1" || last(before).Value != "0.0952" {
		t.Fatalf("bad baseline %+v", before)
	}
	unknown := read("as_known", at.Add(-time.Second))
	if len(unknown.Observations) != 0 {
		t.Fatal("look-ahead in as-known history")
	}

	now := at.Add(time.Hour)
	clock := func() time.Time { return now }
	if err := pollSourcesOnce(ctx, writer, sourceMockClient(t, w, m), clock); err != nil {
		t.Fatal(err)
	}
	verified := read("revised", time.Time{})
	if verified.Revision != "1" || last(verified).ID != last(before).ID || !last(verified).LastVerifiedAt.Equal(now) || verified.Health.Status != "current" {
		t.Fatalf("duplicate observation changed revision: %+v", verified)
	}
	if err := pollSourcesOnce(ctx, writer, sourceMockClient(t, w, m), clock); !errors.Is(err, errSourcePollDue) {
		t.Fatalf("poll cadence not enforced: %v", err)
	}

	// One repeatable-read transaction must retain its original source revision
	// across a concurrent publication that changes the data.
	tx, err := reader.db.BeginTx(ctx, readOnly)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	pinned, err := reader.sourceHistoryTx(ctx, tx, sourceElectricity, from, to, "revised", time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	now = now.Add(pollCadence)
	changedWorkbook := mutateWorkbook(t, w, "xl/worksheets/sheet1.xml", `<c r="D50" s="7"><v>9.52</v>`, `<c r="D50" s="7"><v>9.53</v>`)
	if err := pollSourcesOnce(ctx, writer, sourceMockClient(t, changedWorkbook, m), clock); err != nil {
		t.Fatal(err)
	}
	latest := read("revised", time.Time{})
	if latest.Revision != "2" || last(latest).Value != "0.0953" || last(latest).ID == last(before).ID {
		t.Fatalf("missing new source revision: %+v", latest)
	}
	stillPinned, err := reader.sourceHistoryTx(ctx, tx, sourceElectricity, from, to, "revised", time.Time{})
	if err != nil || !reflect.DeepEqual(pinned, stillPinned) {
		t.Fatalf("repeatable read changed: %v", err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	then := read("as_known", at.Add(2*time.Hour))
	if last(then).Value != "0.0952" || last(then).LastVerifiedAt.After(at.Add(2*time.Hour)) {
		t.Fatal("historical knowledge was rewritten")
	}
	revisions, err := reader.sourceRevisionRows(ctx, sourceElectricity, from, to)
	if err != nil || revisions.Revision != "2" || len(revisions.Observations) != 2 || revisions.Observations[0].Value != "0.0952" || revisions.Observations[1].Value != "0.0953" {
		t.Fatalf("revision audit: %+v %v", revisions, err)
	}

	// Failure after successful publication retains data and schedules durable backoff.
	now = now.Add(pollCadence)
	if err := pollSourcesOnce(ctx, writer, sourceMockClient(t, []byte("invalid"), m), clock); err == nil {
		t.Fatal("invalid poll succeeded")
	}
	failed := read("revised", time.Time{})
	if failed.Revision != "2" || last(failed).Value != "0.0953" || failed.Health.Status != "upstream_failed" || failed.Health.Failures != 1 || failed.Health.NextDueAt == nil || !failed.Health.NextDueAt.Equal(now.Add(time.Hour)) {
		t.Fatalf("failed poll changed verified revision or omitted backoff %+v", failed)
	}
	if err := pollSourcesOnce(ctx, writer, sourceMockClient(t, w, m), clock); !errors.Is(err, errSourcePollDue) {
		t.Fatalf("backoff was not durable: %v", err)
	}

	// A batch with one provisional INSERT followed by a duplicate period must
	// roll back both the row and the source revision.
	records, err := parseEIAWorkbook(w, m, now)
	if err != nil {
		t.Fatal(err)
	}
	records = append(records, records[len(records)-1])
	err = pgx.BeginFunc(ctx, writer.db, func(tx pgx.Tx) error { return publishSourceBatch(ctx, tx, sourceElectricity, records, now) })
	if err == nil {
		t.Fatal("duplicate source batch succeeded")
	}
	if got := read("revised", time.Time{}); got.Revision != "2" || last(got).Value != "0.0953" {
		t.Fatal("failed batch published partial revision")
	}

	// A second process cannot claim an already leased source poll.
	now = now.Add(time.Hour)
	attempt, err := writer.claimSourcePoll(ctx, now)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := writer.claimSourcePoll(ctx, now); !errors.Is(err, errSourcePollDue) {
		t.Fatal("concurrent poll lease failed")
	}
	newAttempt, err := writer.claimSourcePoll(ctx, now.Add(pollLease))
	if err != nil || newAttempt <= attempt {
		t.Fatalf("expired poll lease not resumed: %v", err)
	}
	if err := writer.finishSourcePoll(ctx, attempt, nil, now.Add(pollLease), true); !errors.Is(err, errOtherWriter) {
		t.Fatalf("old lease fenced incorrectly: %v", err)
	}
	if err := writer.finishSourcePoll(ctx, newAttempt, nil, now.Add(pollLease), true); err != nil {
		t.Fatal(err)
	}

	var outcomes []string
	if err := owner.db.QueryRow(ctx, `SELECT array_agg(outcome ORDER BY attempt) FROM lotus_stats.source_poll_events`).Scan(&outcomes); err != nil || !reflect.DeepEqual(outcomes, []string{"verified", "verified", "failed", "lease_expired", "failed"}) {
		t.Fatalf("durable poll outcomes: %v %v", outcomes, err)
	}

	// Curated benchmark records remain a separate variant from scenario data.
	h, evidence := hardwareFixture(at)
	hardware, err := validateHardwareImport(h, evidence, at)
	if err != nil {
		t.Fatal(err)
	}
	if err := writer.importHardware(ctx, hardware, at); err != nil {
		t.Fatal(err)
	}
	if err := writer.importHardware(ctx, hardware, at); err != nil {
		t.Fatal(err)
	}
	efficiency, err := reader.sourceHistory(ctx, sourceEfficiency, time.Time{}, time.Time{}, "revised", time.Time{})
	if err != nil || efficiency.Revision != "3" || len(efficiency.Observations) != 2 || efficiency.Observations[0].Kind != "scenario" || efficiency.Observations[1].Kind != "measured" {
		t.Fatalf("separate benchmark import: %+v %v", efficiency, err)
	}

	for _, tc := range []struct {
		route  string
		status int
	}{{"/api/v1/stats/sources/electricity", 200}, {"/api/v1/stats/sources/electricity?from=2026-09-01&to=2026-10-01&revisions=all", 200}, {"/api/v1/stats/sources/efficiency", 200}, {"/api/v1/stats/sources/electricity?from=2026-09-01", 400}, {"/api/v1/stats/sources/electricity?from=2026-09-01&to=2026-10-01&from=2026-09-02", 400}, {"/api/v1/stats/sources/electricity?as_known_at=2099-01-01T00:00:00Z", 400}, {"/api/v1/stats/sources/electricity?revisions=all", 400}, {"/api/v1/stats/sources/other", 404}} {
		resp := httptest.NewRecorder()
		reader.handler().ServeHTTP(resp, httptest.NewRequest(http.MethodGet, tc.route, nil))
		if resp.Code != tc.status {
			t.Fatalf("%s HTTP %d %s", tc.route, resp.Code, resp.Body)
		}
		if tc.status == 200 {
			var parsed sourceSeries
			if json.Unmarshal(resp.Body.Bytes(), &parsed) != nil || parsed.Revision != "3" {
				t.Fatalf("invalid source response: %s", resp.Body)
			}
		}
	}

	pg.control(t, "restart")
	restarted := store{db: pg.open(t, fixtureReader), id: upstream.id, hashOrder: upstream.nodeHashOrder()}
	got, err := restarted.sourceHistory(ctx, sourceElectricity, from, to, "revised", time.Time{})
	if err != nil || got.Revision != "3" || last(got).Value != "0.0953" || got.Health.Status != "upstream_failed" {
		t.Fatalf("source restart lost revision/health: %+v %v", got, err)
	}
}

func TestEIALiveProvider(t *testing.T) {
	if os.Getenv("STATS_TEST_EIA_LIVE") != "1" {
		t.Skip("set STATS_TEST_EIA_LIVE=1 for an explicit read-only provider smoke")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 35*time.Second)
	defer cancel()
	client := eiaClient()
	defer client.CloseIdleConnections()
	records, err := retrieveEIA(ctx, client, time.Now)
	if err != nil {
		t.Fatal(err)
	}
	last := records[len(records)-1]
	t.Logf("verified EIA release %s, latest monthly period %s, USD/kWh %s, workbook SHA-256 %s", last.SourceRelease, last.EffectiveFrom, last.Value, last.SHA256)
}
