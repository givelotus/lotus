CREATE SCHEMA IF NOT EXISTS lotus_stats;

CREATE TABLE IF NOT EXISTS lotus_stats.state (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    profile text NOT NULL,
    genesis text NOT NULL,
    signing_chain text NOT NULL,
    index_profile text NOT NULL,
    block_one text NOT NULL,
    revision bigint NOT NULL DEFAULT 0,
    attempt bigint NOT NULL DEFAULT 0,
    active_slot smallint NOT NULL DEFAULT 0 CHECK (active_slot IN (0, 1)),
    rebuild_phase text NOT NULL DEFAULT 'idle' CHECK (rebuild_phase IN ('idle', 'clearing', 'building')),
    retired_pending boolean NOT NULL DEFAULT false,
    staged_height bigint,
    staged_hash text,
    tip_height bigint,
    tip_hash text,
    source_height bigint,
    source_hash text,
    observed_at timestamptz,
    validated_at timestamptz,
    freshness text NOT NULL DEFAULT 'initializing'
        CHECK (freshness IN ('initializing', 'current', 'catching_up', 'source_unavailable',
                            'identity_mismatch', 'source_pin_changed', 'rebuilding', 'storage_error')),
    CHECK ((staged_height IS NULL) = (staged_hash IS NULL)),
    CHECK (rebuild_phase = 'building' OR staged_height IS NULL),
    CHECK (rebuild_phase = 'idle' OR NOT retired_pending)
);

CREATE TABLE IF NOT EXISTS lotus_stats.blocks (
    slot smallint NOT NULL CHECK (slot IN (0, 1)),
    height bigint NOT NULL CHECK (height >= 0),
    hash text NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$'),
    parent text NOT NULL CHECK (parent ~ '^[0-9a-f]{64}$'),
    timestamp_seconds bigint NOT NULL CHECK (timestamp_seconds >= 0 AND timestamp_seconds < 281474976710656),
    utc_day bigint GENERATED ALWAYS AS (timestamp_seconds / 86400) STORED,
    transactions bigint NOT NULL CHECK (transactions BETWEEN 0 AND 4294967295),
    PRIMARY KEY (slot, height),
    UNIQUE (slot, hash)
);

CREATE TABLE IF NOT EXISTS lotus_stats.daily (
    slot smallint NOT NULL CHECK (slot IN (0, 1)),
    utc_day bigint NOT NULL,
    blocks bigint NOT NULL CHECK (blocks >= 0),
    transactions numeric NOT NULL CHECK (transactions >= 0),
    PRIMARY KEY (slot, utc_day)
);
