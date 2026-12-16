-- Community mining of the Lotus mainnet genesis nonce.
-- Jobs are keyed by the exact 134-byte header digest so a new header starts a
-- new job and shares for an old header never count for a new one.

CREATE TABLE IF NOT EXISTS citizens.genesis_jobs (
    id bigserial PRIMARY KEY,
    network text NOT NULL DEFAULT 'mainnet' CHECK (length(network) BETWEEN 1 AND 32),
    header_bytes bytea NOT NULL CHECK (octet_length(header_bytes) = 134),
    body_hash bytea NOT NULL CHECK (octet_length(body_hash) = 32),
    nonce_offset integer NOT NULL DEFAULT 42 CHECK (nonce_offset >= 0 AND nonce_offset <= 126),
    nonce_width integer NOT NULL DEFAULT 8 CHECK (nonce_width = 8),
    id_function text NOT NULL CHECK (length(id_function) BETWEEN 1 AND 128),
    header_digest bytea NOT NULL UNIQUE CHECK (octet_length(header_digest) = 32),
    share_target bytea NOT NULL CHECK (octet_length(share_target) = 32),
    lotusd_commit text NOT NULL DEFAULT '' CHECK (length(lotusd_commit) <= 128),
    lotusd_tree text NOT NULL DEFAULT '' CHECK (length(lotusd_tree) <= 256),
    next_nonce_cursor numeric(20, 0) NOT NULL DEFAULT 0 CHECK (next_nonce_cursor >= 0),
    opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    closes_at timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'chosen')),
    chosen_nonce numeric(20, 0) CHECK (chosen_nonce IS NULL OR (chosen_nonce >= 0 AND chosen_nonce <= 18446744073709551615)),
    chosen_id bytea CHECK (chosen_id IS NULL OR octet_length(chosen_id) = 32),
    chosen_account_id uuid REFERENCES citizens.accounts(id) ON DELETE SET NULL,
    chosen_at timestamptz
);

CREATE INDEX IF NOT EXISTS genesis_jobs_status_opened_idx
    ON citizens.genesis_jobs (status, opened_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS citizens.genesis_assignments (
    id bigserial PRIMARY KEY,
    job_id bigint NOT NULL REFERENCES citizens.genesis_jobs(id) ON DELETE CASCADE,
    account_id uuid NOT NULL REFERENCES citizens.accounts(id) ON DELETE CASCADE,
    worker_label text NOT NULL DEFAULT '' CHECK (char_length(worker_label) <= 64),
    nonce_start numeric(20, 0) NOT NULL CHECK (nonce_start >= 0 AND nonce_start <= 18446744073709551615),
    nonce_end numeric(20, 0) NOT NULL CHECK (nonce_end >= nonce_start AND nonce_end <= 18446744073709551615),
    issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    last_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL,
    hashes_reported bigint NOT NULL DEFAULT 0 CHECK (hashes_reported >= 0),
    reissued_at timestamptz
);

CREATE INDEX IF NOT EXISTS genesis_assignments_job_account_idx
    ON citizens.genesis_assignments (job_id, account_id, issued_at DESC);

CREATE INDEX IF NOT EXISTS genesis_assignments_reissue_idx
    ON citizens.genesis_assignments (job_id, expires_at)
    WHERE reissued_at IS NULL;

CREATE TABLE IF NOT EXISTS citizens.genesis_shares (
    id bigserial PRIMARY KEY,
    job_id bigint NOT NULL REFERENCES citizens.genesis_jobs(id) ON DELETE CASCADE,
    assignment_id bigint NOT NULL REFERENCES citizens.genesis_assignments(id) ON DELETE CASCADE,
    account_id uuid NOT NULL REFERENCES citizens.accounts(id) ON DELETE CASCADE,
    nonce numeric(20, 0) NOT NULL CHECK (nonce >= 0 AND nonce <= 18446744073709551615),
    block_id bytea NOT NULL CHECK (octet_length(block_id) = 32),
    block_id_be bytea NOT NULL CHECK (octet_length(block_id_be) = 32),
    submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    verified boolean NOT NULL DEFAULT true,
    UNIQUE (job_id, nonce)
);

CREATE INDEX IF NOT EXISTS genesis_shares_job_best_idx
    ON citizens.genesis_shares (job_id, block_id_be ASC, submitted_at ASC, id ASC)
    WHERE verified = true;

CREATE INDEX IF NOT EXISTS genesis_shares_job_account_best_idx
    ON citizens.genesis_shares (job_id, account_id, block_id_be ASC, submitted_at ASC, id ASC)
    WHERE verified = true;

CREATE OR REPLACE VIEW citizens.genesis_best AS
WITH per_account AS (
    SELECT DISTINCT ON (s.job_id, s.account_id)
        s.job_id,
        s.account_id,
        s.nonce,
        s.block_id,
        s.block_id_be,
        s.submitted_at,
        COALESCE(
            NULLIF(btrim(p.display_name), ''),
            NULLIF(btrim(p.handle), ''),
            'Citizen #' || left(replace(s.account_id::text, '-', ''), 8)
        ) AS display_name
    FROM citizens.genesis_shares s
    LEFT JOIN citizens.profiles p ON p.account_id = s.account_id
    WHERE s.verified = true
    ORDER BY s.job_id, s.account_id, s.block_id_be ASC, s.submitted_at ASC, s.id ASC
)
SELECT
    pa.job_id,
    pa.account_id,
    pa.display_name,
    pa.nonce,
    pa.block_id,
    pa.block_id_be,
    pa.submitted_at,
    (ROW_NUMBER() OVER (PARTITION BY pa.job_id ORDER BY pa.block_id_be ASC, pa.submitted_at ASC, pa.account_id ASC) = 1) AS is_job_best
FROM per_account pa;
