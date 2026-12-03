CREATE TABLE IF NOT EXISTS citizens.test_funds_campaigns (
    profile_id text NOT NULL,
    checkpoint text NOT NULL CHECK (checkpoint ~ '^[a-f0-9]{64}$'),
    amount_atoms bigint NOT NULL CHECK (amount_atoms > 0),
    budget_atoms bigint NOT NULL CHECK (budget_atoms > 0 AND amount_atoms <= budget_atoms),
    reserved_atoms bigint NOT NULL DEFAULT 0 CHECK (reserved_atoms BETWEEN 0 AND budget_atoms),
    is_open boolean NOT NULL DEFAULT false,
    funding_address text,
    PRIMARY KEY (profile_id, checkpoint)
);

-- Upgrade closed pilot campaigns before opting them into the funded worker.
ALTER TABLE citizens.test_funds_campaigns ADD COLUMN IF NOT EXISTS funding_address text;
ALTER TABLE citizens.test_funds_campaigns DROP CONSTRAINT IF EXISTS test_funds_open_wallet;
ALTER TABLE citizens.test_funds_campaigns ADD CONSTRAINT test_funds_open_wallet CHECK (
    (funding_address IS NULL AND NOT is_open)
    OR (funding_address IS NOT NULL AND funding_address ~ '^txpi1p[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{60}$')
);

-- Claims remain reserved after the account or address link is removed.
-- Otherwise creating a new account could consume the same allocation again.
CREATE TABLE IF NOT EXISTS citizens.test_funds_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    profile_id text NOT NULL,
    checkpoint text NOT NULL,
    account_id uuid NOT NULL,
    address text NOT NULL CHECK (address ~ '^txpi1p[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{60}$'),
    amount_atoms bigint NOT NULL CHECK (amount_atoms > 0),
    requested_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    UNIQUE (profile_id, checkpoint, account_id),
    UNIQUE (profile_id, checkpoint, address),
    FOREIGN KEY (profile_id, checkpoint) REFERENCES citizens.test_funds_campaigns (profile_id, checkpoint)
);

CREATE OR REPLACE FUNCTION citizens.reserve_test_funds(
    session_token_digest bytea,
    network_profile text,
    network_checkpoint text,
    wallet_generation uuid,
    address_revision bigint
)
RETURNS TABLE (outcome text, request_id uuid, reserved_amount bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog
AS $reserve$
DECLARE
    member_id uuid;
    session_active boolean;
    recipient text;
    offer citizens.test_funds_campaigns%ROWTYPE;
    claim citizens.test_funds_requests%ROWTYPE;
BEGIN
    SELECT a.id INTO member_id
    FROM citizens.accounts a
    JOIN citizens.sessions s ON s.account_id = a.id
    WHERE s.token_digest = session_token_digest AND a.email_verified_at IS NOT NULL
    FOR UPDATE OF a;
    IF member_id IS NULL THEN
        RETURN QUERY SELECT 'unauthorized'::text, NULL::uuid, NULL::bigint;
        RETURN;
    END IF;

    -- Use the same account-then-session lock order as recovery and wallet linking.
    WITH locked AS MATERIALIZED (
        SELECT s.expires_at FROM citizens.sessions s
        WHERE s.account_id = member_id AND s.token_digest = session_token_digest
        FOR SHARE
    )
    SELECT expires_at > clock_timestamp() INTO session_active FROM locked;
    IF session_active IS DISTINCT FROM true THEN
        RETURN QUERY SELECT 'unauthorized'::text, NULL::uuid, NULL::bigint;
        RETURN;
    END IF;

    SELECT c.* INTO offer FROM citizens.test_funds_campaigns c
    WHERE c.profile_id = network_profile AND c.checkpoint = network_checkpoint
    FOR UPDATE;
    IF NOT FOUND THEN
        RETURN QUERY SELECT 'unavailable'::text, NULL::uuid, NULL::bigint;
        RETURN;
    END IF;

    SELECT l.address INTO recipient
    FROM citizens.wallet_links l
    JOIN citizens.accounts a ON a.id = l.account_id
    WHERE l.account_id = member_id AND a.wallet_link_generation = wallet_generation
      AND l.profile_id = network_profile AND l.checkpoint = network_checkpoint
      AND l.revision = address_revision;
    IF recipient IS NULL THEN
        RETURN QUERY SELECT 'wallet_changed'::text, NULL::uuid, NULL::bigint;
        RETURN;
    END IF;

    SELECT r.* INTO claim FROM citizens.test_funds_requests r
    WHERE r.account_id = member_id AND r.profile_id = network_profile AND r.checkpoint = network_checkpoint;
    IF FOUND THEN
        IF claim.address = recipient THEN
            RETURN QUERY SELECT 'reserved'::text, claim.id, claim.amount_atoms;
        ELSE
            RETURN QUERY SELECT 'claimed_to_previous_address'::text, NULL::uuid, NULL::bigint;
        END IF;
        RETURN;
    END IF;

    IF NOT offer.is_open OR offer.funding_address = recipient OR offer.budget_atoms - offer.reserved_atoms < offer.amount_atoms
       OR EXISTS (
           SELECT 1 FROM citizens.test_funds_requests r
           WHERE r.profile_id = network_profile AND r.checkpoint = network_checkpoint
             AND r.address = recipient
       ) THEN
        RETURN QUERY SELECT 'unavailable'::text, NULL::uuid, NULL::bigint;
        RETURN;
    END IF;

    INSERT INTO citizens.test_funds_requests
        (profile_id, checkpoint, account_id, address, amount_atoms)
    VALUES (network_profile, network_checkpoint, member_id, recipient, offer.amount_atoms)
    RETURNING * INTO claim;

    UPDATE citizens.test_funds_campaigns c
    SET reserved_atoms = c.reserved_atoms + claim.amount_atoms
    WHERE c.profile_id = network_profile AND c.checkpoint = network_checkpoint;

    RETURN QUERY SELECT 'reserved'::text, claim.id, claim.amount_atoms;
END
$reserve$;

REVOKE EXECUTE ON FUNCTION citizens.reserve_test_funds(bytea, text, text, uuid, bigint) FROM PUBLIC;
