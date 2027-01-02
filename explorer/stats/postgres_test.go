package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	fixtureAdmin  = "lotus_stats_fixture_admin"
	fixtureOwner  = "lotus_stats_owner"
	fixtureIngest = "lotus_stats_ingest"
	fixtureReader = "lotus_stats_reader"
	fixturePort   = "55433"
	fixtureDB     = "lotus_stats_test"
)

type testPostgres struct {
	dir string
}

func newTestPostgres(t *testing.T) testPostgres {
	t.Helper()
	root := os.Getenv("STATS_TEST_POSTGRES_DIR")
	if root == "" {
		t.Skip("run ./test-postgres.sh for the socket-only PostgreSQL regression")
	}
	for _, setting := range os.Environ() {
		name, _, _ := strings.Cut(setting, "=")
		if strings.HasPrefix(name, "PG") {
			t.Setenv(name, "")
		}
	}
	// Short path for PostgreSQL's Unix socket, private to this test run.
	dir, err := os.MkdirTemp(root, "cluster.")
	if err != nil {
		t.Fatal(err)
	}
	pg := testPostgres{dir}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, "pg_ctl", "-D", pg.data(), "-m", "immediate", "-w", "-t", "10", "stop")
		if output, err := cmd.CombinedOutput(); err != nil {
			if _, statErr := os.Stat(filepath.Join(pg.data(), "postmaster.pid")); !os.IsNotExist(statErr) {
				t.Errorf("could not stop fixture PostgreSQL at %s: %v\n%s", dir, err, output)
				return
			}
		}
		if err := os.RemoveAll(dir); err != nil {
			t.Error(err)
		}
	})
	pgCommand(t, "initdb", "-D", pg.data(), "--auth=trust", "--no-locale", "--encoding=UTF8", "--username="+fixtureAdmin)
	pg.control(t, "start")
	pgCommand(t, "createdb", "-h", dir, "-p", fixturePort, "-U", fixtureAdmin, "-T", "template0", fixtureDB)
	return pg
}

func pgCommand(t *testing.T, name string, args ...string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	if output, err := exec.CommandContext(ctx, name, args...).CombinedOutput(); err != nil {
		t.Fatalf("%s %v: %v\n%s", name, args, err, output)
	}
}

func (pg testPostgres) data() string { return filepath.Join(pg.dir, "db") }

func (pg testPostgres) control(t *testing.T, action string) {
	t.Helper()
	pgCommand(t, "pg_ctl", "-D", pg.data(), "-l", filepath.Join(pg.dir, "postgres.log"),
		"-o", "-h '' -k "+pg.dir+" -p "+fixturePort, "-m", "immediate", "-w", "-t", "10", action)
}

func (pg testPostgres) dsn(role string) string {
	return fmt.Sprintf("host=%s port=%s dbname=%s user=%s sslmode=disable", pg.dir, fixturePort, fixtureDB, role)
}

func (pg testPostgres) open(t *testing.T, role string) *pgxpool.Pool {
	t.Helper()
	config, err := pgxpool.ParseConfig(pg.dsn(role))
	if err != nil {
		t.Fatal(err)
	}
	config.MaxConns = readConcurrency + 2
	pool, err := pgxpool.NewWithConfig(t.Context(), config)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := pool.Ping(t.Context()); err != nil {
		t.Fatal(err)
	}
	return pool
}

func initStatsRoles(t *testing.T, ctx context.Context, pg testPostgres, admin *pgxpool.Pool, id identity) store {
	t.Helper()
	if _, err := admin.Exec(ctx, `
CREATE ROLE lotus_stats_owner LOGIN;
CREATE ROLE lotus_stats_ingest LOGIN;
CREATE ROLE lotus_stats_reader LOGIN;
REVOKE ALL ON DATABASE lotus_stats_test FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CONNECT, CREATE ON DATABASE lotus_stats_test TO lotus_stats_owner;
GRANT CONNECT ON DATABASE lotus_stats_test TO lotus_stats_ingest, lotus_stats_reader;
`); err != nil {
		t.Fatal(err)
	}
	owner := store{db: pg.open(t, fixtureOwner), id: id}
	if err := owner.init(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.db.Exec(ctx, `
GRANT USAGE ON SCHEMA lotus_stats TO lotus_stats_ingest, lotus_stats_reader;
GRANT SELECT, INSERT, UPDATE, DELETE ON lotus_stats.state, lotus_stats.blocks, lotus_stats.daily, lotus_stats.economic_hourly, lotus_stats.economic_totals TO lotus_stats_ingest;
GRANT SELECT, UPDATE ON lotus_stats.address_state TO lotus_stats_ingest;
GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON `+addressTables+` TO lotus_stats_ingest;
GRANT SELECT ON lotus_stats.address_state, `+addressTables+` TO lotus_stats_reader;
GRANT SELECT ON lotus_stats.state, lotus_stats.daily, lotus_stats.economic_hourly, lotus_stats.economic_totals TO lotus_stats_reader;
GRANT SELECT (slot, height, timestamp_seconds, utc_hour, bits, gross_payout_atoms, subsidy_atoms, protocol_burn_atoms, output_burn_atoms, miner_atoms, staker_atoms, treasury_atoms, issued_total_atoms, protocol_burned_total_atoms, output_burned_total_atoms) ON lotus_stats.blocks TO lotus_stats_reader;
GRANT SELECT ON lotus_stats.source_state, lotus_stats.source_observations, lotus_stats.source_health TO lotus_stats_reader;
`); err != nil {
		t.Fatal(err)
	}
	return owner
}

// CI compiles the test and service binaries in a Go builder before running
// against the pinned PostgreSQL runtime image. Local runs still build -race.
func statsTestBinary(t *testing.T) string {
	t.Helper()
	if path := os.Getenv("STATS_TEST_PREBUILT_BINARY"); path != "" {
		if !filepath.IsAbs(path) {
			t.Fatal("STATS_TEST_PREBUILT_BINARY must be an absolute executable path")
		}
		info, err := os.Stat(path)
		if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0111 == 0 {
			t.Fatal("STATS_TEST_PREBUILT_BINARY must name an existing executable")
		}
		return path
	}
	path := filepath.Join(t.TempDir(), "stats")
	pgCommand(t, "go", "build", "-race", "-o", path, ".")
	return path
}

func TestPostgresWriterCrash(t *testing.T) {
	pg := newTestPostgres(t)
	binary := statsTestBinary(t)
	source, chronik := testSource(t)
	admin := pg.open(t, fixtureAdmin)
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()

	owner := initStatsRoles(t, ctx, pg, admin, source.id)
	if _, err := owner.db.Exec(ctx, `
CREATE FUNCTION lotus_stats.fence_publish() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.revision <> OLD.revision THEN
        PERFORM pg_advisory_xact_lock(8163, 72);
    END IF;
    RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER fence_publish AFTER UPDATE ON lotus_stats.state
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION lotus_stats.fence_publish();
`); err != nil {
		t.Fatal(err)
	}
	ingest := store{db: pg.open(t, fixtureIngest), id: source.id, hashOrder: source.nodeHashOrder()}
	if err := reconcile(ctx, ingest, source); err != nil {
		t.Fatal(err)
	}

	reader := store{db: pg.open(t, fixtureReader), id: source.id, hashOrder: source.nodeHashOrder()}
	var permissionErr *pgconn.PgError
	if _, err := reader.db.Exec(ctx, "UPDATE lotus_stats.state SET revision = revision"); !errors.As(err, &permissionErr) || permissionErr.Code != "42501" {
		t.Fatalf("expected reader write permission denial: %v", err)
	}
	oldDays := []dailyBucket{{"2026-11-28", "3", "7", false}, {"2026-11-29", "1", "8", false}}
	newDays := []dailyBucket{{"2026-11-28", "2", "3", false}, {"2026-11-29", "1", "7", false}, {"2026-11-30", "1", "9", false}}
	oldTip := anchor{convertNodeHash(digest(4), source.nodeHashOrder()), "3"}
	newTip := anchor{convertNodeHash(digest(6), source.nodeHashOrder()), "3"}
	seriesURL := "/api/v1/stats/daily?from=2026-11-28&to=2026-12-02"
	read := func(handler http.Handler) dailySeries {
		t.Helper()
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, seriesURL, nil).WithContext(ctx))
		var result dailySeries
		if err := json.Unmarshal(w.Body.Bytes(), &result); w.Code != http.StatusOK || err != nil {
			t.Fatalf("API status %d: %s", w.Code, w.Body)
		}
		return result
	}
	assertRevision := func(result dailySeries, revision string, tip anchor, days []dailyBucket) {
		t.Helper()
		want := append([]dailyBucket(nil), days...)
		for i := range want {
			want[i].Provisional = want[i].Day == time.Now().UTC().Format(dayLayout)
		}
		if result.Revision != revision || result.AsOf != tip || result.SourceTip != tip ||
			!result.Coverage.covers(tip.Height) || !reflect.DeepEqual(result.Buckets, want) {
			t.Fatalf("unexpected API snapshot: %+v", result)
		}
	}
	readOld := func(handler http.Handler) dailySeries {
		result := read(handler)
		assertRevision(result, "1", oldTip, oldDays)
		return result
	}

	lockCommit := func(pool *pgxpool.Pool) pgx.Tx {
		t.Helper()
		tx, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = tx.Rollback(context.Background()) })
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(8163, 72)"); err != nil {
			t.Fatal(err)
		}
		return tx
	}
	awaitCommit := func(pool *pgxpool.Pool) {
		t.Helper()
		deadline, cancel := context.WithTimeout(ctx, 8*time.Second)
		defer cancel()
		waitForStats(t, deadline, "ingest blocked inside COMMIT", func() bool {
			var waiting bool
			err := pool.QueryRow(ctx, `
SELECT EXISTS (
    SELECT 1 FROM pg_locks l JOIN pg_stat_activity a USING (pid)
    WHERE l.locktype = 'advisory' AND l.classid = 8163 AND l.objid = 72 AND l.objsubid = 2
      AND NOT l.granted AND a.datname = current_database()
      AND a.usename = 'lotus_stats_ingest' AND lower(a.query) = 'commit'
)`).Scan(&waiting)
			if err != nil {
				t.Fatal(err)
			}
			return waiting
		})
	}

	firstReader := reader.handler()
	before := readOld(firstReader)
	fork := testFork()
	chronik.set(fork, "")
	fence := lockCommit(admin)
	writer := startStatsWriter(t, ctx, binary, pg.dsn(fixtureIngest), source)
	awaitCommit(admin)
	readOld(firstReader)
	readOld(store{db: pg.open(t, fixtureReader), id: source.id, hashOrder: source.nodeHashOrder()}.handler())
	if err := writer.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	waitErr := writer.Wait()
	var exit *exec.ExitError
	if !errors.As(waitErr, &exit) || exit.Sys().(syscall.WaitStatus).Signal() != syscall.SIGKILL {
		t.Fatalf("expected ingest SIGKILL, got %v", waitErr)
	}
	readOld(firstReader)
	t.Log("SIGKILL at fenced COMMIT: reader still serves revision 1, tip 3, transaction counts 7/8")

	// Keep the fence held until immediate shutdown, so even a backend that
	// has not detected its dead client cannot commit the queued replacement.
	var started, restarted time.Time
	const startedAt = "SELECT pg_postmaster_start_time()"
	if err := admin.QueryRow(ctx, startedAt).Scan(&started); err != nil {
		t.Fatal(err)
	}
	pg.control(t, "restart")
	_ = fence.Rollback(ctx) // Its backend was terminated by PostgreSQL shutdown.
	admin = pg.open(t, fixtureAdmin)
	if err := admin.QueryRow(ctx, startedAt).Scan(&restarted); err != nil || !restarted.After(started) {
		t.Fatalf("expected a new PostgreSQL postmaster: previous %v, current %v: %v", started, restarted, err)
	}
	newReader := store{db: pg.open(t, fixtureReader), id: source.id, hashOrder: source.nodeHashOrder()}.handler()
	after := readOld(newReader)
	if !after.ObservedAt.Equal(before.ObservedAt) || !after.ValidatedAt.Equal(before.ValidatedAt) {
		t.Fatalf("database restart changed the prior observation: %+v", after)
	}
	t.Log("same PostgreSQL data directory restarted: a fresh reader still serves revision 1")

	fence = lockCommit(admin)
	startStatsWriter(t, ctx, binary, pg.dsn(fixtureIngest), source)
	awaitCommit(admin)
	readOld(newReader)
	if err := fence.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	var replacement dailySeries
	waitForStats(t, ctx, "replacement revision", func() bool {
		replacement = read(newReader)
		if replacement.Revision == "1" {
			assertRevision(replacement, "1", oldTip, oldDays)
			return false
		}
		assertRevision(replacement, "2", newTip, newDays)
		return true
	})
	waitForStats(t, ctx, "duplicate poll validation", func() bool {
		again := read(newReader)
		assertRevision(again, "2", newTip, newDays)
		if !again.ObservedAt.Equal(replacement.ObservedAt) {
			t.Fatalf("duplicate poll changed the replacement observation: %+v", again)
		}
		return again.ValidatedAt.After(replacement.ValidatedAt)
	})
	var hashes []string
	if err := admin.QueryRow(ctx, "SELECT array_agg(hash ORDER BY height) FROM lotus_stats.blocks").Scan(&hashes); err != nil {
		t.Fatal(err)
	}
	var wantHashes []string
	for _, b := range fork {
		wantHashes = append(wantHashes, b.hash)
	}
	if !reflect.DeepEqual(hashes, wantHashes) {
		t.Fatalf("canonical blocks after recovery: got %v, want %v", hashes, wantHashes)
	}
	assertBucketsMatchBlocks(ctx, t, admin)
	t.Log("fresh ingest atomically publishes revision 2, tip 3, transaction counts 3/7/9; duplicate poll retains revision and counts")
}

func statsCommand(ctx context.Context, binary, mode, dsn string, source source) *exec.Cmd {
	cmd := exec.CommandContext(ctx, binary, mode)
	cmd.Env = append(os.Environ(),
		"STATS_PROFILE="+source.id.Profile,
		"STATS_SIGNING_CHAIN="+source.id.Binding.ChainID,
		"STATS_GENESIS="+source.id.Binding.Genesis,
		"STATS_INDEX_PROFILE="+source.id.Binding.IndexProfile,
		"STATS_BLOCK_ONE="+source.id.BlockOne,
		"STATS_RPC_GENESIS_BYTE_ORDER="+source.nodeHashOrder(),
		"STATS_CHRONIK_ORIGIN="+source.base.String(),
		"STATS_DATABASE_URL="+dsn,
		"STATS_MANAGED_ROLE_SUFFIX=",
	)
	return cmd
}

func startStatsWriter(t *testing.T, ctx context.Context, binary, dsn string, source source) *exec.Cmd {
	t.Helper()
	cmd := statsCommand(ctx, binary, "ingest", dsn, source)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if cmd.ProcessState == nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
		if t.Failed() && stderr.Len() != 0 {
			t.Logf("ingest process stderr:\n%s", &stderr)
		}
	})
	return cmd
}

func waitForStats(t *testing.T, ctx context.Context, subject string, ready func() bool) {
	t.Helper()
	ticker := time.NewTicker(50 * time.Millisecond)
	defer ticker.Stop()
	for !ready() {
		select {
		case <-ctx.Done():
			t.Fatalf("waiting for %s: %v", subject, ctx.Err())
		case <-ticker.C:
		}
	}
}

func TestPostgresManagedRoles(t *testing.T) {
	pg := newTestPostgres(t)
	admin := pg.open(t, fixtureAdmin)
	upstream, fixture := economicTestSource(t)
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	if _, err := admin.Exec(ctx, `CREATE ROLE lotus_stats_owner LOGIN; REVOKE ALL ON DATABASE lotus_stats_test FROM PUBLIC; GRANT CONNECT,CREATE ON DATABASE lotus_stats_test TO lotus_stats_owner; CREATE ROLE lotus_stats_stage_chain LOGIN; GRANT CONNECT ON DATABASE lotus_stats_test TO lotus_stats_stage_chain;`); err != nil {
		t.Fatal(err)
	}
	owner := store{db: pg.open(t, fixtureOwner), id: upstream.id, hashOrder: upstream.nodeHashOrder()}
	if err := owner.initManaged(ctx, "stage"); err == nil {
		t.Fatal("missing managed roles should abort init")
	}
	var created bool
	if err := admin.QueryRow(ctx, `SELECT EXISTS(SELECT FROM pg_namespace WHERE nspname='lotus_stats')`).Scan(&created); err != nil || created {
		t.Fatalf("failed grants leaked partial schema: %t %v", created, err)
	}
	if err := owner.initManaged(ctx, "stage; invalid"); err == nil {
		t.Fatal("invalid suffix accepted")
	}
	if _, err := admin.Exec(ctx, `CREATE ROLE lotus_stats_stage_sources LOGIN; CREATE ROLE lotus_stats_stage_reader LOGIN; CREATE ROLE outsider LOGIN; GRANT CONNECT ON DATABASE lotus_stats_test TO lotus_stats_stage_sources,lotus_stats_stage_reader,outsider;`); err != nil {
		t.Fatal(err)
	}
	if err := owner.initManaged(ctx, "stage"); err != nil {
		t.Fatal(err)
	}
	chain := store{db: pg.open(t, "lotus_stats_stage_chain"), id: upstream.id, hashOrder: upstream.nodeHashOrder()}
	sources := store{db: pg.open(t, "lotus_stats_stage_sources"), id: upstream.id, hashOrder: upstream.nodeHashOrder()}
	reader := store{db: pg.open(t, "lotus_stats_stage_reader"), id: upstream.id, hashOrder: upstream.nodeHashOrder()}
	outsider := pg.open(t, "outsider")
	if err := reconcile(ctx, chain, upstream); err != nil {
		t.Fatal(err)
	}
	q, err := parseEconomicQuery(map[string][]string{"from": {"2026-11-28T00:00:00Z"}, "to": {"2026-12-02T00:00:00Z"}, "interval": {"1d"}})
	if err != nil {
		t.Fatal(err)
	}
	series, err := reader.economicHistory(ctx, q)
	if err != nil || series.SourceRevision != "1" || series.Revision != "1" {
		t.Fatalf("managed reader cannot read initialized history+sources: %+v %v", series, err)
	}
	perBlock := q
	perBlock.interval = intervalBlock
	if points, err := reader.economicHistory(ctx, perBlock); err != nil || len(points.Points) != 4 {
		t.Fatalf("managed reader cannot read block points: %+v %v", points.Points, err)
	}
	if _, err := sources.db.Exec(ctx, `UPDATE lotus_stats.source_observations SET last_verified_at=last_verified_at WHERE false`); err != nil {
		t.Fatal("source writer verification permission", err)
	}
	forbidden := []struct {
		pool *pgxpool.Pool
		sql  string
	}{
		{chain.db, `SELECT record FROM lotus_stats.source_observations WHERE false`},
		{chain.db, `UPDATE lotus_stats.source_state SET revision=revision WHERE false`},
		{sources.db, `DELETE FROM lotus_stats.source_observations WHERE false`},
		{sources.db, `UPDATE lotus_stats.source_observations SET record=record WHERE false`},
		{sources.db, `UPDATE lotus_stats.state SET revision=revision WHERE false`},
		{sources.db, `SELECT expected_work FROM lotus_stats.blocks WHERE false`},
		{reader.db, `UPDATE lotus_stats.state SET revision=revision WHERE false`},
		{reader.db, `DELETE FROM lotus_stats.source_observations WHERE false`},
		{reader.db, `SELECT hash FROM lotus_stats.blocks WHERE false`},
		{outsider, `SELECT revision FROM lotus_stats.source_state WHERE false`},
	}
	for _, f := range forbidden {
		var denied *pgconn.PgError
		if _, err := f.pool.Exec(ctx, f.sql); !errors.As(err, &denied) || denied.Code != "42501" {
			t.Fatalf("managed privilege unexpectedly allowed: %s %v", f.sql, err)
		}
	}
	if err := owner.initManaged(ctx, "stage"); err != nil {
		t.Fatal("repeat managed migration", err)
	}
	again, err := reader.economicHistory(ctx, q)
	if err != nil || again.Revision != series.Revision || again.SourceRevision != series.SourceRevision {
		t.Fatalf("idempotent migration changed revision: %+v %v", again, err)
	}

	// An existing database: blocks without supply columns, and a reader granted
	// only the columns it had then. The next init adds both.
	columns, err := pgx.CollectRows(must(owner.db.Query(ctx, `SELECT column_name FROM information_schema.columns WHERE table_schema='lotus_stats' AND table_name='blocks'
AND (column_name LIKE '%total_atoms' OR column_name IN ('fees_atoms','subsidy_atoms','protocol_burn_atoms','output_burn_atoms','miner_atoms','staker_atoms','treasury_atoms','bootstrap_reserve_atoms','reference_work'))`)), pgx.RowTo[string])
	if err != nil || len(columns) != 12 {
		t.Fatalf("supply columns: %v %v", columns, err)
	}
	for _, column := range columns {
		if _, err := owner.db.Exec(ctx, "ALTER TABLE lotus_stats.blocks DROP COLUMN "+column); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := owner.db.Exec(ctx, `REVOKE ALL ON lotus_stats.blocks FROM lotus_stats_stage_reader; GRANT SELECT(slot,height,timestamp_seconds,bits) ON lotus_stats.blocks TO lotus_stats_stage_reader`); err != nil {
		t.Fatal(err)
	}
	if err := owner.initManaged(ctx, "stage"); err != nil {
		t.Fatal("upgrade", err)
	}
	upgraded, err := reader.economicHistory(ctx, q)
	if err != nil || !upgraded.Fresh || upgraded.Supply != nil || upgraded.Revision != series.Revision {
		t.Fatalf("upgraded database before its backfill: %+v %v", upgraded, err)
	}
	money, _ := fixtureMoney(t)
	fixture.setMoney(money)
	if err := backfillSupply(ctx, chain, upstream); err != nil {
		t.Fatal(err)
	}
	filled, err := reader.economicHistory(ctx, q)
	if err != nil || filled.Supply == nil || filled.Rewards == nil || filled.Rewards.MinerAtoms == nil || len(filled.Items) == 0 || filled.Items[0].Supply == nil {
		t.Fatalf("managed reader cannot read supply: %+v %v", filled, err)
	}
}

func must[T any](value T, err error) T {
	if err != nil {
		panic(err)
	}
	return value
}

// A chain reset needs only the init step with the new identity: it rebinds the
// database, but only when the native source proves the configured identity.
func TestPostgresRebindAfterChainReset(t *testing.T) {
	pg := newTestPostgres(t)
	admin := pg.open(t, fixtureAdmin)
	ctx, cancel := context.WithTimeout(t.Context(), 60*time.Second)
	defer cancel()
	old, _ := economicTestSource(t)
	oldDB := store{db: admin, id: old.id, hashOrder: old.nodeHashOrder()}
	if err := oldDB.init(ctx); err != nil {
		t.Fatal(err)
	}
	if err := reconcile(ctx, oldDB, old); err != nil {
		t.Fatal(err)
	}
	// Leave rows in the inactive slot too, as an interrupted rebuild would.
	if _, err := admin.Exec(ctx, `
INSERT INTO lotus_stats.blocks(slot,height,hash,parent,timestamp_seconds,transactions) SELECT 1,height,hash,parent,timestamp_seconds,transactions FROM lotus_stats.blocks;
INSERT INTO lotus_stats.daily(slot,utc_day,blocks,transactions) SELECT 1,utc_day,blocks,transactions FROM lotus_stats.daily;
INSERT INTO lotus_stats.economic_hourly SELECT (jsonb_populate_record(h, '{"slot":1}')).* FROM lotus_stats.economic_hourly h;
INSERT INTO lotus_stats.economic_totals SELECT (jsonb_populate_record(e, '{"slot":1}')).* FROM lotus_stats.economic_totals e;
INSERT INTO lotus_stats.address_balances VALUES ('other', 5, 0);
UPDATE lotus_stats.address_state SET height = 3, total_atoms = 5, complete = true;
`); err != nil {
		t.Fatal(err)
	}
	type contents struct {
		state, sources string
		rows           [4]int64 // blocks, daily, economic_hourly, economic_totals
	}
	snapshot := func() (c contents) {
		t.Helper()
		if err := admin.QueryRow(ctx, `
SELECT (SELECT to_jsonb(s)::text FROM lotus_stats.state s),
       (SELECT jsonb_agg(to_jsonb(o) ORDER BY id)::text FROM lotus_stats.source_observations o) ||
       (SELECT jsonb_agg(to_jsonb(h) ORDER BY series)::text FROM lotus_stats.source_health h) ||
       (SELECT to_jsonb(s)::text FROM lotus_stats.source_state s) ||
       (SELECT count(*)::text FROM lotus_stats.source_poll_events),
       (SELECT count(*) FROM lotus_stats.blocks), (SELECT count(*) FROM lotus_stats.daily),
       (SELECT count(*) FROM lotus_stats.economic_hourly), (SELECT count(*) FROM lotus_stats.economic_totals)`).
			Scan(&c.state, &c.sources, &c.rows[0], &c.rows[1], &c.rows[2], &c.rows[3]); err != nil {
			t.Fatal(err)
		}
		return c
	}
	load := func(db store) (v state, err error) {
		err = pgx.BeginTxFunc(ctx, admin, readOnly, func(tx pgx.Tx) error {
			v, err = db.load(ctx, tx, false)
			return err
		})
		return v, err
	}
	want := snapshot()
	before, err := load(oldDB)
	if err != nil || before.revision == 0 || before.tipHeight != 3 || want.rows != [4]int64{8, 4, 6, 2} {
		t.Fatalf("old chain fixture not published: %+v %+v %v", before, want.rows, err)
	}
	stalePlan, err := old.prepare(ctx, state{tipHeight: -1}, nil)
	if err != nil {
		t.Fatal(err)
	}

	reset := identity{"fixture-reset", binding{digest(199), digest(201), digest(200)}, digest(202)}
	resetDB := store{db: admin, id: reset}
	resetNode := &fakeChronik{binding: reset.Binding}
	resetChain := []block{
		{0, firstDay + 864000, 1, digest(201), zeroHash},
		{1, firstDay + 864001, 2, digest(202), digest(201)},
		{2, firstDay + 864002, 3, digest(203), digest(202)},
	}
	resetNode.set(resetChain, "")
	resetServer := httptest.NewServer(resetNode)
	t.Cleanup(resetServer.Close)
	stopped := httptest.NewServer(http.NotFoundHandler())
	stopped.Close()

	// The real init entry point, as the migration container runs it.
	initAs := func(id identity, origin string) error {
		t.Helper()
		t.Setenv("STATS_PROFILE", id.Profile)
		t.Setenv("STATS_SIGNING_CHAIN", id.Binding.ChainID)
		t.Setenv("STATS_GENESIS", id.Binding.Genesis)
		t.Setenv("STATS_INDEX_PROFILE", id.Binding.IndexProfile)
		t.Setenv("STATS_BLOCK_ONE", id.BlockOne)
		t.Setenv("STATS_CHRONIK_ORIGIN", origin)
		t.Setenv("STATS_DATABASE_URL", pg.dsn(fixtureAdmin))
		t.Setenv("STATS_MANAGED_ROLE_SUFFIX", "")
		return run(ctx, []string{"init"})
	}
	unchanged := func(subject string) {
		t.Helper()
		if got := snapshot(); got != want {
			t.Fatalf("%s changed the database:\n%+v\n%+v", subject, got, want)
		}
	}

	if err := initAs(old.id, stopped.URL); err != nil {
		t.Fatal("init with the bound identity must not need the native source", err)
	}
	unchanged("init with the bound identity")

	for _, refusal := range []struct{ subject, origin, mutation string }{
		{"an unset native source", "", ""},
		{"an unreachable native source", stopped.URL, ""},
		{"a native source serving the old chain", old.base.String(), ""},
		{"a native source with another block one", resetServer.URL, "checkpoint"},
		{"a native source without complete coverage", resetServer.URL, "coverage"},
	} {
		resetNode.set(resetChain, refusal.mutation)
		if err := initAs(reset, refusal.origin); !errors.Is(err, errOtherChain) {
			t.Fatalf("init rebound to %s: %v", refusal.subject, err)
		}
		unchanged("init against " + refusal.subject)
		if err := resetDB.init(ctx); !errors.Is(err, errOtherChain) {
			t.Fatalf("init without a proof rebound: %v", err)
		}
		if _, err := load(oldDB); err != nil {
			t.Fatal("old identity lost its database", err)
		}
	}
	unchanged("init without a proof")

	resetNode.set(resetChain, "")
	if err := initAs(reset, resetServer.URL); err != nil {
		t.Fatal(err)
	}
	got := snapshot()
	if got.rows != [4]int64{} || got.sources != want.sources {
		t.Fatalf("rebind kept chain rows or changed source observations: %+v", got)
	}
	var addressesKept bool
	if err := admin.QueryRow(ctx, `SELECT complete OR height <> -1 OR EXISTS (SELECT FROM lotus_stats.address_balances) FROM lotus_stats.address_state`).Scan(&addressesKept); err != nil || addressesKept {
		t.Fatalf("rebind kept the balances of the old chain: %v", err)
	}
	var revision, attempt int64
	var fresh bool
	if err := pgx.BeginFunc(ctx, admin, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "CREATE TEMP TABLE fresh_state (LIKE lotus_stats.state INCLUDING DEFAULTS) ON COMMIT DROP"); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "INSERT INTO fresh_state (profile, genesis, signing_chain, index_profile, block_one) VALUES ($1, $2, $3, $4, $5)",
			reset.Profile, reset.Binding.Genesis, reset.Binding.ChainID, reset.Binding.IndexProfile, reset.BlockOne); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `
SELECT s.revision, s.attempt, to_jsonb(s) - 'revision' - 'attempt' = to_jsonb(f) - 'revision' - 'attempt'
  FROM lotus_stats.state s, fresh_state f`).Scan(&revision, &attempt, &fresh)
	}); err != nil {
		t.Fatal(err)
	}
	if !fresh || revision != before.revision+1 || attempt != before.attempt+1 {
		t.Fatalf("rebound state is not a fresh row with a later revision: fresh=%v revision=%d attempt=%d after %+v\n%s",
			fresh, revision, attempt, before, got.state)
	}
	if v, err := load(resetDB); err != nil || v.tipHeight != -1 || v.revision != revision {
		t.Fatalf("configured identity cannot load the rebound database: %+v %v", v, err)
	}
	response := httptest.NewRecorder()
	resetDB.handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/v1/stats/daily?from=2026-11-28&to=2026-12-02", nil))
	if response.Code != http.StatusServiceUnavailable {
		t.Fatalf("rebound database served a revision before its first publication: %d %s", response.Code, response.Body)
	}

	// Processes of the previous rollout still hold the old identity and state.
	want = got
	if _, err := load(oldDB); !errors.Is(err, errOtherChain) {
		t.Fatalf("old identity loaded the rebound database: %v", err)
	}
	if err := reconcile(ctx, oldDB, old); !errors.Is(err, errOtherChain) {
		t.Fatalf("old ingester reconciled the rebound database: %v", err)
	}
	if err := oldDB.publish(ctx, before, stalePlan); !errors.Is(err, errOtherChain) {
		t.Fatalf("old ingester published into the rebound database: %v", err)
	}
	if err := oldDB.clearInactive(ctx, before.attempt); !errors.Is(err, errOtherChain) {
		t.Fatalf("old ingester cleared the rebound database: %v", err)
	}
	if err := oldDB.resetStaging(ctx, before); !errors.Is(err, errOtherWriter) {
		t.Fatalf("old ingester reset staging in the rebound database: %v", err)
	}
	if err := oldDB.markStale(ctx, before, "identity_mismatch"); err != nil {
		t.Fatal(err)
	}
	unchanged("an old-identity writer")

	if err := initAs(reset, stopped.URL); err != nil {
		t.Fatal(err)
	}
	unchanged("a repeated init")
	if err := reconcile(ctx, resetDB, source{base: mustParseURL(t, resetServer.URL), http: sourceClient(), id: reset}); err != nil {
		t.Fatal(err)
	}
	if v, err := load(resetDB); err != nil || v.tipHeight != 2 || v.tipHash != digest(203) || v.revision != revision+1 || v.freshness != "current" {
		t.Fatalf("reset chain was not published: %+v %v", v, err)
	}
	assertBucketsMatchBlocks(ctx, t, admin)
}

func mustParseURL(t *testing.T, value string) *url.URL {
	t.Helper()
	u, err := url.Parse(value)
	if err != nil {
		t.Fatal(err)
	}
	return u
}
