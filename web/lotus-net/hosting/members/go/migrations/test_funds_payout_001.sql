-- The payout role may insert the signed transaction and update observations.
-- The web runtime has no access to the signed bytes.
CREATE TABLE IF NOT EXISTS citizens.test_funds_payouts (
    request_id uuid PRIMARY KEY REFERENCES citizens.test_funds_requests (id),
    txid text UNIQUE NOT NULL CHECK (txid ~ '^[a-f0-9]{64}$'),
    signed_bytes bytea NOT NULL CHECK (octet_length(signed_bytes) BETWEEN 1 AND 100000),
    wire_sha256 text GENERATED ALWAYS AS (encode(sha256(signed_bytes), 'hex')) STORED,
    state text NOT NULL DEFAULT 'prepared' CHECK (state IN ('prepared', 'pending', 'unseen', 'confirmed')),
    revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
    observed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    block_height bigint,
    block_id text,
    CHECK (
        (state = 'confirmed' AND block_height IS NOT NULL AND block_height > 0
            AND block_id IS NOT NULL AND block_id ~ '^[a-f0-9]{64}$')
        OR (state <> 'confirmed' AND block_height IS NULL AND block_id IS NULL)
    )
);

ALTER TABLE citizens.test_funds_payouts
    ADD COLUMN IF NOT EXISTS observed_at timestamptz NOT NULL DEFAULT statement_timestamp();

REVOKE ALL ON TABLE citizens.test_funds_payouts FROM PUBLIC;

-- Prevent two prepared payouts from spending the same input even when both
-- pass testmempoolaccept before either has reached the mempool.
CREATE TABLE IF NOT EXISTS citizens.test_funds_payout_inputs (
    profile_id text NOT NULL,
    checkpoint text NOT NULL,
    previous_txid text NOT NULL CHECK (previous_txid ~ '^[a-f0-9]{64}$'),
    previous_index bigint NOT NULL CHECK (previous_index BETWEEN 0 AND 4294967295),
    request_id uuid NOT NULL REFERENCES citizens.test_funds_payouts (request_id),
    PRIMARY KEY (profile_id, checkpoint, previous_txid, previous_index)
);

REVOKE ALL ON TABLE citizens.test_funds_payout_inputs FROM PUBLIC;

CREATE OR REPLACE FUNCTION citizens.read_test_funds(
    session_token_digest bytea,
    network_profile text,
    network_checkpoint text
)
RETURNS TABLE (eligible boolean, request_id uuid, recipient text, amount_atoms bigint, outcome text, txid text, block_height bigint)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path TO pg_catalog
AS $read$
    SELECT
        r.id IS NULL AND COALESCE(
            c.is_open AND c.budget_atoms - c.reserved_atoms >= c.amount_atoms
            AND l.address IS NOT NULL AND l.address <> c.funding_address AND NOT EXISTS (
                SELECT 1 FROM citizens.test_funds_requests peer
                WHERE peer.profile_id = network_profile AND peer.checkpoint = network_checkpoint AND peer.address = l.address
            ), false),
        r.id, r.address, COALESCE(r.amount_atoms, c.amount_atoms),
        CASE
            WHEN r.id IS NULL THEN NULL
            WHEN p.state = 'confirmed' THEN 'confirmed'
            WHEN p.state = 'pending' THEN 'pending'
            ELSE 'reserved'
        END,
        CASE WHEN p.state IN ('confirmed', 'pending') THEN p.txid END,
        p.block_height
    FROM citizens.sessions s
    JOIN citizens.accounts a ON a.id = s.account_id
    LEFT JOIN citizens.wallet_links l
      ON l.account_id = a.id AND l.profile_id = network_profile AND l.checkpoint = network_checkpoint
    LEFT JOIN citizens.test_funds_campaigns c
      ON c.profile_id = network_profile AND c.checkpoint = network_checkpoint
    LEFT JOIN citizens.test_funds_requests r
      ON r.account_id = a.id AND r.profile_id = network_profile AND r.checkpoint = network_checkpoint
    LEFT JOIN citizens.test_funds_payouts p ON p.request_id = r.id
    WHERE s.token_digest = session_token_digest AND s.expires_at > statement_timestamp() AND a.email_verified_at IS NOT NULL
$read$;

REVOKE EXECUTE ON FUNCTION citizens.read_test_funds(bytea, text, text) FROM PUBLIC;
