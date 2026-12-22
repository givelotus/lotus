package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/givelotus/lotus/explorer/stats/chronikpb"
	"github.com/jackc/pgx/v5/pgxpool"
)

const firstDay = 1795824000 // 2026-11-28 00:00:00 UTC

func digest(n int) string { return fmt.Sprintf("%064x", n) }

func testChain() []block {
	return []block{
		{0, firstDay, 1, digest(1), zeroHash},
		{1, firstDay + 1, 2, digest(2), digest(1)},
		{2, firstDay + 86399, 4, digest(3), digest(2)},
		{3, firstDay + 86400, 8, digest(4), digest(3)},
	}
}

func testFork() []block {
	original := testChain()
	return append(original[:2:2], block{2, firstDay + 86400, 7, digest(5), digest(2)},
		block{3, firstDay + 172800, 9, digest(6), digest(5)})
}

type fakeChronik struct {
	mu         sync.Mutex
	binding    binding
	blocks     []block
	generation int
	mutation   string
	// pinsGenesis makes the fixture expect a mainnet reader, whose first
	// read stops at the genesis; otherwise it must cover block one.
	pinsGenesis bool
}

func (f *fakeChronik) set(chain []block, mutation string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.generation++
	f.blocks = chain
	f.mutation = mutation
}

func (f *fakeChronik) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	b := f.binding
	if f.mutation == "genesis" {
		b.Genesis = digest(20)
	}
	if f.mutation == "signing" {
		b.ChainID = digest(20)
	}
	if f.mutation == "index" {
		b.IndexProfile = digest(20)
	}
	tip := f.blocks[len(f.blocks)-1]
	height := strconv.FormatInt(tip.height, 10)
	generation := strconv.Itoa(f.generation)
	anchor := anchor{tip.hash, height}
	c := coverage{"0", height, f.mutation != "coverage", "canonical_confirmed"}
	snap := snapshot{b, tip.hash, height, "fixture-epoch", generation}
	token := "fixture-token-" + generation
	gen := uint64(f.generation)
	switch r.URL.Path {
	case "/status":
		writeProto(w, &chronikpb.LotusStatusResponse{
			Ready:               true,
			Reason:              "ready",
			IndexedAnchor:       toPBAnchor(anchor),
			AuthoritativeAnchor: toPBAnchor(anchor),
			ServiceEpoch:        epochBytes(snap.Epoch),
			Generation:          &gen,
			Binding:             toPBBinding(b),
			Coverage:            toPBCoverage(c),
			Capabilities:        &chronikpb.LotusCapabilities{Blocks: true},
		})
	case "/explorer/blocks":
		query := r.URL.Query()
		before, beforeErr := strconv.Atoi(query.Get("before_height"))
		size, sizeErr := strconv.Atoi(query.Get("page_size"))
		pin := query.Get("snapshot_token")
		if beforeErr != nil || sizeErr != nil || before < 1 || size < 1 || size > pageSize ||
			(pin == "" && !f.pinsGenesis && (before != 2 || size != 2)) ||
			(pin == "" && f.pinsGenesis && (before != 1 || size != 1)) {
			http.Error(w, "invalid range or missing pin", http.StatusBadRequest)
			return
		}
		if pin != "" && (f.mutation == "expired" || pin != token) {
			http.Error(w, "stale_snapshot", http.StatusConflict)
			return
		}
		if pin != "" && f.mutation == "mixed_epoch" {
			snap.Epoch = "another-fixture"
		}
		top := min(len(f.blocks)-1, before-1)
		items := make([]*chronikpb.LotusBlockSummary, 0, size)
		for i := top; i >= 0 && len(items) < size; i-- {
			blk := f.blocks[i]
			if f.mutation == "checkpoint" && i == 1 {
				blk.hash = digest(30)
			}
			if f.mutation == "gap" && i == 2 {
				blk.height = 1
			}
			if i == 2 {
				switch f.mutation {
				case "empty_block":
					blk.txs = 0
				case "zero_block":
					blk.hash = zeroHash
				case "zero_parent":
					blk.parent = zeroHash
				}
			}
			items = append(items, &chronikpb.LotusBlockSummary{
				BlockId: mustHex(blk.hash),
				PrevId:  mustHex(blk.parent),
				Height:  uint64(blk.height),
				Time:    uint64(blk.timestamp),
				TxCount: uint32(blk.txs),
				Status:  "confirmed",
			})
		}
		exhausted := top-len(items)+1 == 0
		next := ""
		if !exhausted {
			next = "fixture-cursor"
		}
		writeProto(w, &chronikpb.LotusBlocksResponse{
			SnapshotToken: token,
			Snapshot:      toPBSnapshot(snap),
			Coverage:      toPBCoverage(c),
			Items:         items,
			NextCursor:    next,
			Exhausted:     exhausted,
		})
	default:
		http.NotFound(w, r)
	}
}

func testSource(t *testing.T) (source, *fakeChronik) {
	t.Helper()
	id := identity{"fixture-testnet", binding{digest(99), digest(1), digest(100)}, digest(2)}
	fake := &fakeChronik{binding: id.Binding}
	fake.set(testChain(), "")
	server := httptest.NewServer(fake)
	t.Cleanup(server.Close)
	base, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	return source{base: base, http: sourceClient(), id: id, hashOrder: defaultNodeHashOrder}, fake
}

func TestNativeSourceValidation(t *testing.T) {
	source, fixture := testSource(t)
	ctx := t.Context()
	if _, err := source.prepare(ctx, state{tipHeight: -1}, nil); err != nil {
		t.Fatal(err)
	}
	for _, failure := range []struct {
		kind string
		want error
	}{
		{"genesis", errIdentity}, {"signing", errIdentity}, {"index", errIdentity}, {"checkpoint", errIdentity},
		{"expired", errStalePin}, {"mixed_epoch", errStalePin}, {"coverage", nil}, {"gap", nil},
		{"empty_block", nil}, {"zero_block", nil}, {"zero_parent", nil},
	} {
		t.Run(failure.kind, func(t *testing.T) {
			fixture.set(testChain(), failure.kind)
			_, err := source.prepare(ctx, state{tipHeight: -1}, nil)
			if err == nil || (failure.want != nil && !errors.Is(err, failure.want)) {
				t.Fatalf("expected source rejection %v, got %v", failure.want, err)
			}
		})
	}
}

// Mainnet is identified by its genesis alone. It is read from the first
// moment the chain exists, and a replaced block 1 is an ordinary fork.
func TestMainnetSourcePinsGenesis(t *testing.T) {
	testnet, fixture := testSource(t)
	mainnet := testnet
	mainnet.id.BlockOne = mainnet.id.Binding.Genesis
	if !mainnet.id.valid() || mainnet.id.checkpointHeight() != 0 || testnet.id.checkpointHeight() != 1 {
		t.Fatal("mainnet is pinned at height 0 and testnet at height 1")
	}
	ctx := t.Context()
	chain := testChain()
	prepare := func(reader source, pinsGenesis bool, old state, retained map[int64]block) (plan, error) {
		fixture.mu.Lock()
		fixture.pinsGenesis = pinsGenesis
		fixture.mu.Unlock()
		return reader.prepare(ctx, old, retained)
	}

	fixture.set(chain[:1], "")
	first, err := prepare(mainnet, true, state{tipHeight: -1}, nil)
	if err != nil || first.source.height != 0 || len(first.suffix) != 1 || first.suffix[0] != chain[0] {
		t.Fatalf("mainnet with only its genesis = %+v, %v", first, err)
	}
	if _, err := prepare(testnet, false, state{tipHeight: -1}, nil); err == nil {
		t.Fatal("testnet was read before block one existed")
	}

	retained := map[int64]block{0: chain[0], 1: chain[1]}
	stored := state{revision: 1, tipHeight: 1, tipHash: chain[1].hash}
	replaced := []block{chain[0], {1, firstDay + 5, 3, digest(40), chain[0].hash}}
	fixture.set(replaced, "")
	fork, err := prepare(mainnet, true, stored, retained)
	if err != nil || fork.ancestor != 0 || len(fork.suffix) != 1 || fork.suffix[0] != replaced[1] {
		t.Fatalf("mainnet after block 1 was replaced = %+v, %v", fork, err)
	}
	if _, err := prepare(testnet, false, stored, retained); !errors.Is(err, errIdentity) {
		t.Fatalf("testnet after block 1 was replaced: %v, want %v", err, errIdentity)
	}

	fixture.set(chain[:1], "genesis")
	if _, err := prepare(mainnet, true, state{tipHeight: -1}, nil); !errors.Is(err, errIdentity) {
		t.Fatalf("mainnet on another genesis: %v, want %v", err, errIdentity)
	}
}

func TestPostgresReconciliation(t *testing.T) {
	postgres := newTestPostgres(t)
	pool := postgres.open(t, fixtureAdmin)
	source, fixture := testSource(t)
	db := store{db: pool, id: source.id, hashOrder: source.nodeHashOrder()}
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	if err := db.init(ctx); err != nil {
		t.Fatal(err)
	}
	seriesURL := "/api/v1/stats/daily?from=2026-11-28&to=2026-12-02"
	response := httptest.NewRecorder()
	db.handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, seriesURL, nil))
	if response.Code != http.StatusServiceUnavailable {
		t.Fatalf("uninitialized API status: %d", response.Code)
	}
	read := func(wantRevision, wantTip, wantFreshness string, wantDays []dailyBucket) dailySeries {
		t.Helper()
		w := httptest.NewRecorder()
		db.handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, seriesURL, nil))
		if w.Code != http.StatusOK {
			t.Fatalf("API status: %d %s", w.Code, w.Body)
		}
		var result dailySeries
		if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		wantBuckets := append([]dailyBucket(nil), wantDays...)
		for i := range wantBuckets {
			wantBuckets[i].Provisional = wantBuckets[i].Day == time.Now().UTC().Format(dayLayout)
		}
		dispID := displayIdentity(source.id, db.nodeHashOrder())
		wantTipDisplay := convertNodeHash(wantTip, db.nodeHashOrder())
		if result.Revision != wantRevision || result.AsOf.Hash != wantTipDisplay || result.Availability != wantFreshness ||
			result.Fresh != (wantFreshness == "current") || result.Profile != dispID.Profile ||
			result.Genesis != dispID.Binding.Genesis || result.SigningChain != dispID.Binding.ChainID ||
			result.IndexProfile != dispID.Binding.IndexProfile || result.BlockOne != dispID.BlockOne ||
			!result.Coverage.covers(result.AsOf.Height) || result.ObservedAt.IsZero() || result.ValidatedAt.Before(result.ObservedAt) ||
			!reflect.DeepEqual(result.Buckets, wantBuckets) {
			t.Fatalf("unexpected API snapshot: %+v", result)
		}
		return result
	}
	poll := func() {
		t.Helper()
		if err := reconcile(ctx, db, source); err != nil {
			t.Fatal(err)
		}
	}
	poll()
	oldDays := []dailyBucket{{"2026-11-28", "3", "7", false}, {"2026-11-29", "1", "8", false}}
	first := read("1", digest(4), "current", oldDays)
	poll()
	beforeFork := read("1", digest(4), "current", oldDays)
	if beforeFork.ObservedAt != first.ObservedAt || !beforeFork.ValidatedAt.After(first.ValidatedAt) {
		t.Fatalf("duplicate poll did not preserve observation and advance validation: %+v, %+v", first, beforeFork)
	}
	if beforeFork.AsOf != beforeFork.SourceTip || beforeFork.AsOf.Height != "3" {
		t.Fatalf("unexpected source pin: %+v", beforeFork)
	}
	fork := testFork()
	fixture.set(fork, "expired")
	if err := reconcile(ctx, db, source); !errors.Is(err, errStalePin) {
		t.Fatalf("expected stale source pin, got %v", err)
	}
	stale := read("1", digest(4), "source_pin_changed", oldDays)
	if stale.ObservedAt != beforeFork.ObservedAt || stale.ValidatedAt != beforeFork.ValidatedAt {
		t.Fatalf("failed poll changed observation or validation: %+v", stale)
	}
	fixture.set(fork, "checkpoint")
	if err := reconcile(ctx, db, source); !errors.Is(err, errIdentity) {
		t.Fatalf("expected checkpoint identity rejection, got %v", err)
	}
	read("1", digest(4), "identity_mismatch", oldDays)
	fixture.set(fork, "")

	// Block a writer inside its deferred commit trigger after it has replaced
	// rows and updated the revision. Readers must still see the old snapshot.
	// Then fail the commit and verify the restart can replay the same fork.
	_, err := pool.Exec(ctx, `
CREATE FUNCTION lotus_stats.fail_publish() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.revision <> OLD.revision THEN
        PERFORM pg_advisory_xact_lock(8163, 71);
        RAISE EXCEPTION 'fixture aborts publication';
    END IF;
    RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER fail_publish AFTER UPDATE ON lotus_stats.state
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION lotus_stats.fail_publish();
`)
	if err != nil {
		t.Fatal(err)
	}
	held, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer held.Rollback(ctx)
	if _, err := held.Exec(ctx, "SELECT pg_advisory_xact_lock(8163, 71)"); err != nil {
		t.Fatal(err)
	}
	publishErr := make(chan error, 1)
	go func() { publishErr <- reconcile(ctx, db, source) }()
	for {
		var waiting bool
		err := pool.QueryRow(ctx, `
SELECT EXISTS(SELECT FROM pg_locks WHERE locktype = 'advisory' AND classid = 8163 AND objid = 71 AND NOT granted)
`).Scan(&waiting)
		if err != nil {
			t.Fatal(err)
		}
		if waiting {
			break
		}
		select {
		case err := <-publishErr:
			t.Fatalf("writer exited before reaching commit: %v", err)
		case <-time.After(10 * time.Millisecond):
		}
	}
	read("1", digest(4), "identity_mismatch", oldDays)
	if err := held.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-publishErr; err == nil || !strings.Contains(err.Error(), "fixture aborts publication") {
		t.Fatalf("expected deferred commit abort, got %v", err)
	}
	pool.Close()
	pool = postgres.open(t, fixtureAdmin)
	db = store{db: pool, id: source.id, hashOrder: source.nodeHashOrder()}
	read("1", digest(4), "storage_error", oldDays)
	if _, err := pool.Exec(ctx, "DROP TRIGGER fail_publish ON lotus_stats.state"); err != nil {
		t.Fatal(err)
	}

	old, retained, err := db.retained(ctx)
	if err != nil {
		t.Fatal(err)
	}
	racingPlan, err := source.prepare(ctx, old, retained)
	if err != nil {
		t.Fatal(err)
	}
	poll()
	if err := db.publish(ctx, old, racingPlan); !errors.Is(err, errOtherWriter) {
		t.Fatalf("expected stale plan to lose the writer guard, got %v", err)
	}
	poll()
	newDays := []dailyBucket{{"2026-11-28", "2", "3", false}, {"2026-11-29", "1", "7", false}, {"2026-11-30", "1", "9", false}}
	read("2", digest(6), "current", newDays)
	assertBucketsMatchBlocks(ctx, t, pool)

	// A shorter valid source detaches an entire day and makes that bucket absent.
	fixture.set(fork[:3], "")
	poll()
	read("3", digest(5), "current", newDays[:2])
	assertBucketsMatchBlocks(ctx, t, pool)

	long := append([]block(nil), fork[:3]...)
	for i := 3; i <= blockBudget+3; i++ {
		long = append(long, block{int64(i), firstDay + 5*86400, 1, digest(1000 + i), long[i-1].hash})
	}
	fixture.set(long, "")
	poll()
	staged := read("4", long[blockBudget+2].hash, "catching_up", newDays[:2])
	if staged.SourceTip.Hash != convertNodeHash(long[len(long)-1].hash, db.nodeHashOrder()) {
		t.Fatalf("catchup reports the wrong source target: %+v", staged)
	}
	poll()
	beforeDeep := read("5", long[len(long)-1].hash, "current", newDays[:2])
	assertBucketsMatchBlocks(ctx, t, pool)

	deep := append([]block(nil), long[:2]...)
	for i := 2; i < len(long); i++ {
		deep = append(deep, block{int64(i), firstDay, 32, digest(2000 + i), deep[i-1].hash})
	}
	fixture.set(deep, "")
	poll() // Detect the deep fork and schedule the replacement.
	read("5", long[len(long)-1].hash, "rebuilding", newDays[:2])
	poll() // Prepare the inactive slot.
	poll() // Stage a bounded prefix from genesis.
	rebuilding := read("5", long[len(long)-1].hash, "rebuilding", newDays[:2])
	deepTip := deep[len(deep)-1]
	if rebuilding.SourceTip != (anchor{convertNodeHash(deepTip.hash, db.nodeHashOrder()), strconv.FormatInt(deepTip.height, 10)}) {
		t.Fatalf("partial rebuild reports the wrong source tip: %+v", rebuilding)
	}
	if rebuilding.AsOf != beforeDeep.AsOf || rebuilding.ObservedAt != beforeDeep.ObservedAt ||
		rebuilding.ValidatedAt != beforeDeep.ValidatedAt {
		t.Fatalf("partial rebuild changed the published anchor or timestamps: %+v", rebuilding)
	}
	assertInactiveRows(ctx, t, pool, blockBudget)
	pool.Close()
	pool = postgres.open(t, fixtureAdmin)
	db = store{db: pool, id: source.id, hashOrder: source.nodeHashOrder()}
	fixture.set(deep, "expired")
	if err := reconcile(ctx, db, source); !errors.Is(err, errStalePin) {
		t.Fatalf("expected interrupted rebuild to reject the expired pin, got %v", err)
	}
	read("5", long[len(long)-1].hash, "source_pin_changed", newDays[:2])
	assertInactiveRows(ctx, t, pool, blockBudget)

	fixture.set(deep, "")
	if _, err := pool.Exec(ctx, `
CREATE CONSTRAINT TRIGGER fail_publish AFTER UPDATE ON lotus_stats.state
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION lotus_stats.fail_publish()
`); err != nil {
		t.Fatal(err)
	}
	if err := reconcile(ctx, db, source); err == nil || !strings.Contains(err.Error(), "fixture aborts publication") {
		t.Fatalf("expected failed slot switch, got %v", err)
	}
	read("5", long[len(long)-1].hash, "storage_error", newDays[:2])
	assertInactiveRows(ctx, t, pool, blockBudget)
	if _, err := pool.Exec(ctx, "DROP TRIGGER fail_publish ON lotus_stats.state"); err != nil {
		t.Fatal(err)
	}
	poll() // Resume the staged chain and atomically switch the read revision.
	deepDays := []dailyBucket{{"2026-11-28", strconv.Itoa(len(deep)), strconv.Itoa(3 + (len(deep)-2)*32), false}}
	read("6", deep[len(deep)-1].hash, "current", deepDays)
	assertBucketsMatchBlocks(ctx, t, pool)

	// Another deep fork clears the retired slot in bounded batches before reuse.
	fixture.set(long, "")
	poll()
	poll()
	read("6", deep[len(deep)-1].hash, "rebuilding", deepDays)
	assertInactiveRows(ctx, t, pool, len(long)-blockBudget)
	poll()
	assertInactiveRows(ctx, t, pool, 0)
	poll()
	read("6", deep[len(deep)-1].hash, "rebuilding", deepDays)
	poll()
	beforeCleanup := read("7", long[len(long)-1].hash, "current", newDays[:2])
	assertBucketsMatchBlocks(ctx, t, pool)
	assertInactiveRows(ctx, t, pool, len(deep))

	// With a stable source, normal polls reclaim the retired slot in bounded
	// batches. The read revision stays current and progress survives reconnect.
	poll()
	read("7", long[len(long)-1].hash, "current", newDays[:2])
	assertInactiveRows(ctx, t, pool, len(deep)-blockBudget)
	pool.Close()
	pool = postgres.open(t, fixtureAdmin)
	db = store{db: pool, id: source.id, hashOrder: source.nodeHashOrder()}
	poll()
	afterCleanup := read("7", long[len(long)-1].hash, "current", newDays[:2])
	assertInactiveRows(ctx, t, pool, 0)
	assertBucketsMatchBlocks(ctx, t, pool)
	var retiredDays int
	if err := pool.QueryRow(ctx, `
SELECT count(*) FROM lotus_stats.daily WHERE slot <> (SELECT active_slot FROM lotus_stats.state)
`).Scan(&retiredDays); err != nil || retiredDays != 0 {
		t.Fatalf("expected reclaimed UTC buckets, found %d: %v", retiredDays, err)
	}
	if beforeCleanup.ObservedAt != afterCleanup.ObservedAt || !afterCleanup.ValidatedAt.After(beforeCleanup.ValidatedAt) {
		t.Fatalf("cleanup changed the revision observation or suppressed validation: %+v", afterCleanup)
	}

	// A stopped ingest process eventually leaves even its last current observation stale.
	if _, err := pool.Exec(ctx, `
UPDATE lotus_stats.state SET observed_at = now() - interval '3 minutes', validated_at = now() - interval '2 minutes', freshness = 'current'`); err != nil {
		t.Fatal(err)
	}
	read("7", long[len(long)-1].hash, "observation_expired", newDays[:2])

	today := time.Now().UTC().Truncate(time.Hour * 24)
	todayChain := append(long, block{int64(len(long)), today.Unix(), 10, digest(4999), long[len(long)-1].hash})
	fixture.set(todayChain, "")
	poll()
	w := httptest.NewRecorder()
	request := "/api/v1/stats/daily?from=" + today.Format(dayLayout) + "&to=" + today.AddDate(0, 0, maxDays).Format(dayLayout)
	db.handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, request, nil))
	var provisional dailySeries
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &provisional) != nil ||
		len(provisional.Buckets) == 0 || !provisional.Buckets[0].Provisional ||
		provisional.Buckets[0].Day != today.Format(dayLayout) {
		t.Fatalf("expected current-day bucket to be provisional: %d %s", w.Code, w.Body)
	}

	assertReadAdmission(ctx, t, pool, db, seriesURL)
}

func assertReadAdmission(ctx context.Context, t *testing.T, pool *pgxpool.Pool, db store, request string) {
	t.Helper()
	held, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer held.Rollback(ctx)
	if _, err := held.Exec(ctx, "LOCK TABLE lotus_stats.state IN ACCESS EXCLUSIVE MODE"); err != nil {
		t.Fatal(err)
	}
	handler := db.handler()
	statuses := make(chan int, readConcurrency)
	for i := 0; i < readConcurrency; i++ {
		go func() {
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, request, nil))
			statuses <- w.Code
		}()
	}
	for {
		if pool.Stat().AcquiredConns() >= int32(readConcurrency)+1 {
			break
		}
		select {
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case status := <-statuses:
			t.Fatalf("blocked API request finished early with status %d", status)
		case <-time.After(10 * time.Millisecond):
		}
	}
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, request, nil))
	if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), "busy") {
		t.Fatalf("expected busy response, got %d %s", w.Code, w.Body)
	}
	if err := held.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < readConcurrency; i++ {
		if status := <-statuses; status != http.StatusOK {
			t.Fatalf("admitted API request finished with status %d", status)
		}
	}
}

func assertBucketsMatchBlocks(ctx context.Context, t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	var equal bool
	err := pool.QueryRow(ctx, `
WITH facts AS (
    SELECT utc_day, count(*) AS blocks, sum(transactions) AS transactions FROM lotus_stats.blocks
    WHERE slot = (SELECT active_slot FROM lotus_stats.state) GROUP BY utc_day
), buckets AS (
    SELECT utc_day, blocks, transactions FROM lotus_stats.daily
    WHERE slot = (SELECT active_slot FROM lotus_stats.state)
)
SELECT NOT EXISTS (
    SELECT FROM buckets d FULL OUTER JOIN facts f USING (utc_day)
    WHERE (d.blocks, d.transactions) IS DISTINCT FROM (f.blocks, f.transactions)
)`).Scan(&equal)
	if err != nil || !equal {
		t.Fatalf("published buckets differ from canonical block facts: %v", err)
	}
}

func assertInactiveRows(ctx context.Context, t *testing.T, pool *pgxpool.Pool, want int) {
	t.Helper()
	var actual int
	err := pool.QueryRow(ctx, `
SELECT count(*) FROM lotus_stats.blocks WHERE slot <> (SELECT active_slot FROM lotus_stats.state)
`).Scan(&actual)
	if err != nil || actual != want {
		t.Fatalf("inactive block slot has %d rows, expected %d: %v", actual, want, err)
	}
}

func TestAPIBounds(t *testing.T) {
	handler := (store{}).handler()
	for _, query := range []string{
		"", "from=2026-11-28&from=2026-11-28&to=2026-11-29", "from=2026-11-28&to=2028-01-01",
		"from=2026-11-29&to=2026-11-28", "from=2026-11-01&to=2026-12-03", "from=2026-11-28&to=2026-11-29&x=y", "from=2026-2-01&to=2026-11-29",
	} {
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/v1/stats/daily?"+query, nil))
		if response.Code != http.StatusBadRequest {
			t.Fatalf("expected bad request for %q, got %d", query, response.Code)
		}
	}
}
