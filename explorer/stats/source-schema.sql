-- Versioned reference observations are independent of mutable canonical-chain
-- slots. The existing schema owner init transaction and advisory lock protect
-- this additive migration and the bundled seed.
CREATE TABLE IF NOT EXISTS lotus_stats.source_state (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    schema_version integer NOT NULL CHECK (schema_version = 1),
    revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0)
);
INSERT INTO lotus_stats.source_state(singleton,schema_version) VALUES (true,1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS lotus_stats.source_observations (
    id text PRIMARY KEY CHECK (id ~ '^[0-9a-f]{64}$'),
    series text NOT NULL CHECK (series IN ('electricity','efficiency')),
    variant text NOT NULL CHECK (variant IN ('retail','measured','scenario')),
    effective_from date NOT NULL,
    revision bigint NOT NULL CHECK (revision > 0),
    first_verified_at timestamptz NOT NULL,
    last_verified_at timestamptz NOT NULL CHECK (last_verified_at >= first_verified_at),
    record jsonb NOT NULL,
    UNIQUE(series, variant, effective_from, revision)
);
CREATE INDEX IF NOT EXISTS source_observations_lookup ON lotus_stats.source_observations(series, variant, effective_from, revision DESC);

CREATE TABLE IF NOT EXISTS lotus_stats.source_health (
    series text PRIMARY KEY CHECK (series IN ('electricity','efficiency')),
    status text NOT NULL CHECK (status IN ('unavailable','baseline','current','upstream_failed','curated')),
    attempt bigint NOT NULL DEFAULT 0 CHECK(attempt>=0),
    last_attempt_at timestamptz,
    last_success_at timestamptz,
    next_due_at timestamptz NOT NULL DEFAULT 'epoch',
    failures integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
    error_code text
);
INSERT INTO lotus_stats.source_health(series,status) VALUES ('electricity','unavailable'),('efficiency','unavailable') ON CONFLICT DO NOTHING;

-- Persist poll attempts separately from the latest health row. An interrupted
-- writer is explicitly marked expired when a later process acquires its lease.
CREATE TABLE IF NOT EXISTS lotus_stats.source_poll_events (
    attempt bigint PRIMARY KEY CHECK(attempt > 0),
    started_at timestamptz NOT NULL,
    completed_at timestamptz,
    outcome text NOT NULL CHECK(outcome IN ('started','verified','failed','lease_expired')),
    source_revision bigint CHECK(source_revision > 0),
    source_release text,
    workbook_sha256 text CHECK(workbook_sha256 ~ '^[0-9a-f]{64}$'),
    metadata_sha256 text CHECK(metadata_sha256 ~ '^[0-9a-f]{64}$'),
    records integer CHECK(records > 0),
    CHECK ((outcome = 'started') = (completed_at IS NULL)),
    CHECK (completed_at IS NULL OR completed_at >= started_at),
    CHECK ((outcome = 'verified') = (source_release IS NOT NULL AND workbook_sha256 IS NOT NULL AND metadata_sha256 IS NOT NULL AND records IS NOT NULL))
);
