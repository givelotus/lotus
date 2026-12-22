package main

import (
	"bytes"
	"reflect"
	"testing"
	"time"
)

// A successful poll with an unchanged price retains the observation's original
// immutable release and ID. The poll ledger, not only that old record, must
// fence a subsequent provider response carrying an earlier release vintage.
func TestSourcePostgresRejectRegressedVerifiedVintage(t *testing.T) {
	pg := newTestPostgres(t)
	upstream, _ := testSource(t)
	db := store{db: pg.open(t, fixtureAdmin), id: upstream.id, hashOrder: upstream.nodeHashOrder()}
	ctx := t.Context()
	if err := db.init(ctx); err != nil {
		t.Fatal(err)
	}
	w, m, at := sourceFixture(t)
	from, _ := sourceDate("2026-09-01")
	to, _ := sourceDate("2026-10-01")
	read := func() sourceSeries {
		t.Helper()
		s, err := db.sourceHistory(ctx, sourceElectricity, from, to, "revised", time.Time{})
		if err != nil || len(s.Observations) != 2 {
			t.Fatalf("source history: %+v %v", s, err)
		}
		return s
	}
	original := read().Observations[1]
	newer := bytes.Replace(m, []byte("November 24, 2026"), []byte("December 1, 2026"), 1)
	older := bytes.Replace(m, []byte("November 24, 2026"), []byte("November 30, 2026"), 1)
	now := at.Add(24 * time.Hour)
	clock := func() time.Time { return now }
	if err := pollSourcesOnce(ctx, db, sourceMockClient(t, w, newer), clock); err != nil {
		t.Fatal(err)
	}
	verified := read()
	last := verified.Observations[1]
	if verified.Revision != "1" || last.ID != original.ID || last.SourceRelease != "2026-11-24" || !last.LastVerifiedAt.Equal(now) {
		t.Fatalf("unchanged newer vintage did not preserve immutable source record: %+v", verified)
	}
	var latestVerified string
	if err := db.db.QueryRow(ctx, `SELECT source_release FROM lotus_stats.source_poll_events WHERE outcome='verified' ORDER BY attempt DESC LIMIT 1`).Scan(&latestVerified); err != nil || latestVerified != "2026-12-01" {
		t.Fatalf("newer poll provenance missing: %q %v", latestVerified, err)
	}
	firstSuccess := now
	assertRejected := func(workbook []byte, failureCount int) {
		t.Helper()
		if err := pollSourcesOnce(ctx, db, sourceMockClient(t, workbook, older), clock); err == nil {
			t.Fatal("older same-period publication accepted after newer verified poll")
		}
		got := read()
		current := got.Observations[1]
		if got.Revision != "1" || current.ID != last.ID || current.Value != last.Value || current.SourceRelease != last.SourceRelease || !current.LastVerifiedAt.Equal(firstSuccess) ||
			got.Health.Status != "upstream_failed" || got.Health.Failures != failureCount || got.Health.LastSuccessAt == nil || !got.Health.LastSuccessAt.Equal(firstSuccess) {
			t.Fatalf("regressed publication changed prior verified data or health: %+v", got)
		}
	}
	now = now.Add(pollCadence + time.Minute)
	assertRejected(w, 1)
	// Even if the older vintage offers a different rate, it cannot rewrite the
	// latest verified value or mint a source revision.
	changed := mutateWorkbook(t, w, "xl/worksheets/sheet1.xml", `<c r="D50" s="7"><v>9.52</v>`, `<c r="D50" s="7"><v>9.53</v>`)
	now = now.Add(time.Hour)
	assertRejected(changed, 2)
	// Same-release corrections remain allowed and transactionally recover health.
	now = now.Add(2 * time.Hour)
	if err := pollSourcesOnce(ctx, db, sourceMockClient(t, changed, newer), clock); err != nil {
		t.Fatal(err)
	}
	recovered := read()
	current := recovered.Observations[1]
	if recovered.Revision != "2" || current.Value != "0.0953" || current.ID == last.ID || current.SourceRelease != "2026-12-01" || recovered.Health.Status != "current" || recovered.Health.Failures != 0 {
		t.Fatalf("same-release correction did not recover: %+v", recovered)
	}
	var outcomes []string
	if err := db.db.QueryRow(ctx, `SELECT array_agg(outcome ORDER BY attempt) FROM lotus_stats.source_poll_events`).Scan(&outcomes); err != nil || !reflect.DeepEqual(outcomes, []string{"verified", "failed", "failed", "verified"}) {
		t.Fatalf("poll ledger: %v %v", outcomes, err)
	}
}
