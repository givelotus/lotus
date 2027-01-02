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

-- Version 1 economic facts are rebuilt from native genesis in the inactive
-- slot before replacing an older daily-only revision. No old rows are
-- assigned invented zeros for unavailable economic measurements.
ALTER TABLE lotus_stats.state ADD COLUMN IF NOT EXISTS economic_version smallint NOT NULL DEFAULT 0 CHECK (economic_version IN (0, 1));
ALTER TABLE lotus_stats.state ADD COLUMN IF NOT EXISTS staged_economic_version smallint NOT NULL DEFAULT 0 CHECK (staged_economic_version IN (0, 1));
ALTER TABLE lotus_stats.blocks ADD COLUMN IF NOT EXISTS utc_hour bigint GENERATED ALWAYS AS (timestamp_seconds / 3600) STORED;
ALTER TABLE lotus_stats.blocks ADD COLUMN IF NOT EXISTS bits bigint CHECK (bits BETWEEN 0 AND 4294967295);
ALTER TABLE lotus_stats.blocks ADD COLUMN IF NOT EXISTS expected_work numeric(78,0) CHECK (expected_work > 0);
ALTER TABLE lotus_stats.blocks ADD COLUMN IF NOT EXISTS difficulty_scaled numeric(96,0) CHECK (difficulty_scaled >= 0);
ALTER TABLE lotus_stats.blocks ADD COLUMN IF NOT EXISTS gross_payout_atoms numeric(78,0) CHECK (gross_payout_atoms >= 0);
ALTER TABLE lotus_stats.blocks ADD COLUMN IF NOT EXISTS explicit_burn_atoms numeric(78,0) CHECK (explicit_burn_atoms >= 0);
-- Supply facts: filled together, in height order from genesis, for blocks new
-- and old. A block without them has null in all of these; one with them has a
-- null miner, staker and treasury when its coinbase does not show the split.
ALTER TABLE lotus_stats.blocks ADD COLUMN IF NOT EXISTS fees_atoms numeric(78,0) CHECK (fees_atoms >= 0);
ALTER TABLE lotus_stats.blocks ADD COLUMN IF NOT EXISTS subsidy_atoms numeric(78,0) CHECK (subsidy_atoms >= 0);
ALTER TABLE lotus_stats.blocks ADD COLUMN IF NOT EXISTS protocol_burn_atoms numeric(78,0) CHECK (protocol_burn_atoms >= 0);
ALTER TABLE lotus_stats.blocks ADD COLUMN IF NOT EXISTS output_burn_atoms numeric(78,0) CHECK (output_burn_atoms >= 0);
ALTER TABLE lotus_stats.blocks ADD COLUMN IF NOT EXISTS miner_atoms numeric(78,0) CHECK (miner_atoms >= 0);
ALTER TABLE lotus_stats.blocks ADD COLUMN IF NOT EXISTS staker_atoms numeric(78,0) CHECK (staker_atoms >= 0);
ALTER TABLE lotus_stats.blocks ADD COLUMN IF NOT EXISTS treasury_atoms numeric(78,0) CHECK (treasury_atoms >= 0);
ALTER TABLE lotus_stats.blocks ADD COLUMN IF NOT EXISTS bootstrap_reserve_atoms numeric(78,0) CHECK (bootstrap_reserve_atoms >= 0);
ALTER TABLE lotus_stats.blocks ADD COLUMN IF NOT EXISTS reference_work numeric(96,0) CHECK (reference_work > 0);
ALTER TABLE lotus_stats.blocks ADD COLUMN IF NOT EXISTS issued_total_atoms numeric(78,0) CHECK (issued_total_atoms >= 0);
ALTER TABLE lotus_stats.blocks ADD COLUMN IF NOT EXISTS protocol_burned_total_atoms numeric(78,0) CHECK (protocol_burned_total_atoms >= 0);
ALTER TABLE lotus_stats.blocks ADD COLUMN IF NOT EXISTS output_burned_total_atoms numeric(78,0) CHECK (output_burned_total_atoms >= 0);
CREATE INDEX IF NOT EXISTS stats_block_no_supply ON lotus_stats.blocks (slot, height) WHERE issued_total_atoms IS NULL;
CREATE INDEX IF NOT EXISTS stats_block_hour_height ON lotus_stats.blocks (slot, utc_hour, height) INCLUDE (timestamp_seconds);
CREATE INDEX IF NOT EXISTS stats_block_time ON lotus_stats.blocks (slot, timestamp_seconds);
CREATE TABLE IF NOT EXISTS lotus_stats.economic_hourly (
    slot smallint NOT NULL CHECK (slot IN (0, 1)),
    utc_hour bigint NOT NULL,
    blocks bigint NOT NULL CHECK (blocks >= 0),
    priced_blocks bigint NOT NULL CHECK (priced_blocks BETWEEN 0 AND blocks),
    work_known bigint NOT NULL CHECK (work_known BETWEEN 0 AND priced_blocks),
    payout_known bigint NOT NULL CHECK (payout_known BETWEEN 0 AND priced_blocks),
    burn_known bigint NOT NULL CHECK (burn_known BETWEEN 0 AND blocks),
    difficulty_known bigint NOT NULL CHECK (difficulty_known BETWEEN 0 AND blocks),
    expected_work numeric NOT NULL CHECK (expected_work >= 0),
    gross_payout_atoms numeric NOT NULL CHECK (gross_payout_atoms >= 0),
    explicit_burn_atoms numeric NOT NULL CHECK (explicit_burn_atoms >= 0),
    difficulty_scaled numeric NOT NULL CHECK (difficulty_scaled >= 0),
    non_coinbase_txs numeric NOT NULL CHECK (non_coinbase_txs >= 0),
    first_height bigint,
    last_height bigint,
    first_time bigint,
    last_time bigint,
    PRIMARY KEY (slot, utc_hour)
);
CREATE TABLE IF NOT EXISTS lotus_stats.economic_totals (
    slot smallint PRIMARY KEY CHECK (slot IN (0, 1)),
    blocks bigint NOT NULL CHECK (blocks > 0),
    priced_blocks bigint NOT NULL CHECK (priced_blocks BETWEEN 0 AND blocks),
    work_known bigint NOT NULL CHECK (work_known BETWEEN 0 AND priced_blocks),
    payout_known bigint NOT NULL CHECK (payout_known BETWEEN 0 AND priced_blocks),
    burn_known bigint NOT NULL CHECK (burn_known BETWEEN 0 AND blocks),
    difficulty_known bigint NOT NULL CHECK (difficulty_known BETWEEN 0 AND blocks),
    expected_work numeric NOT NULL CHECK (expected_work >= 0),
    gross_payout_atoms numeric NOT NULL CHECK (gross_payout_atoms >= 0),
    explicit_burn_atoms numeric NOT NULL CHECK (explicit_burn_atoms >= 0),
    difficulty_scaled numeric NOT NULL CHECK (difficulty_scaled >= 0),
    non_coinbase_txs numeric NOT NULL CHECK (non_coinbase_txs >= 0)
);

-- What each address holds and who found each block (addresses.go), for the
-- served chain through address_state.height. A key is the one branch an output
-- pays to, or 'other' for the coins of outputs that have no single address.
CREATE TABLE IF NOT EXISTS lotus_stats.address_state (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    height bigint NOT NULL DEFAULT -1,
    hash text NOT NULL DEFAULT '',
    addresses bigint NOT NULL DEFAULT 0 CHECK (addresses >= 0),
    total_atoms numeric NOT NULL DEFAULT 0 CHECK (total_atoms >= 0),
    complete boolean NOT NULL DEFAULT false, -- The count has reached the tip once since it began.
    -- Set while the count repeats blocks whose balances did not match the
    -- supply: up to which height, and under which rules (addressCountVersion).
    mismatch_height bigint,
    mismatch_version integer,
    stopped boolean NOT NULL DEFAULT false -- It did not match the second time either.
);
INSERT INTO lotus_stats.address_state DEFAULT VALUES ON CONFLICT DO NOTHING;
-- The rules that made the count (addressCountVersion). Counts older than this
-- column were made under version 1.
ALTER TABLE lotus_stats.address_state ADD COLUMN IF NOT EXISTS count_version integer NOT NULL DEFAULT 1;
-- The finder is a key, 'shared' for a block that paid several addresses, or
-- 'unknown' when the coinbase does not show it.
CREATE TABLE IF NOT EXISTS lotus_stats.address_blocks (
    height bigint PRIMARY KEY,
    hash text NOT NULL,
    coinbase_txid text NOT NULL UNIQUE,
    finder text
);
CREATE TABLE IF NOT EXISTS lotus_stats.address_finders (
    finder text PRIMARY KEY,
    blocks bigint NOT NULL CHECK (blocks > 0)
);
CREATE INDEX IF NOT EXISTS address_finder_rank ON lotus_stats.address_finders (blocks DESC, finder);
CREATE TABLE IF NOT EXISTS lotus_stats.address_balances (
    key text PRIMARY KEY,
    atoms numeric NOT NULL CHECK (atoms >= 0),
    mined_atoms numeric NOT NULL CHECK (mined_atoms BETWEEN 0 AND atoms)
);
CREATE INDEX IF NOT EXISTS address_balance_rank ON lotus_stats.address_balances (atoms DESC, key);
-- What the last blocks changed, to undo them. mined_in is the reward of the
-- block itself, which cannot be spent at first.
CREATE TABLE IF NOT EXISTS lotus_stats.address_changes (
    height bigint NOT NULL,
    key text NOT NULL,
    atoms bigint NOT NULL,
    mined_atoms bigint NOT NULL,
    mined_in bigint NOT NULL,
    PRIMARY KEY (height, key)
);
CREATE INDEX IF NOT EXISTS address_change_reward ON lotus_stats.address_changes (height) WHERE mined_in > 0;
