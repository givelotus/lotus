-- Allow stateless genesis share submissions without an assignment lease,
-- and track per-account hash totals directly per (job_id, account_id).
ALTER TABLE citizens.genesis_shares
    ALTER COLUMN assignment_id DROP NOT NULL;

CREATE TABLE IF NOT EXISTS citizens.genesis_account_hashes (
    job_id bigint NOT NULL REFERENCES citizens.genesis_jobs(id) ON DELETE CASCADE,
    account_id uuid NOT NULL REFERENCES citizens.accounts(id) ON DELETE CASCADE,
    hashes_reported bigint NOT NULL DEFAULT 0 CHECK (hashes_reported >= 0),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (job_id, account_id)
);
