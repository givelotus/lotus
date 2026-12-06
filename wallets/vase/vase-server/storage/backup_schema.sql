-- Candidate internal backup persistence. Not included in the production
-- handle bootstrap; the deployment/authentication contract is not qualified.
CREATE TABLE IF NOT EXISTS wallet_backups (
    account_id uuid NOT NULL CHECK (account_id <> '00000000-0000-0000-0000-000000000000'),
    wallet_id uuid NOT NULL CHECK (wallet_id <> '00000000-0000-0000-0000-000000000000'),
    profile_id text NOT NULL CHECK (profile_id ~ '^[a-z0-9][a-z0-9._-]{0,127}$'),
    chain_id text NOT NULL CHECK (chain_id ~ '^[0-9a-f]{64}$'),
    genesis text NOT NULL CHECK (genesis ~ '^[0-9a-f]{64}$'),
    checkpoint text NOT NULL CHECK (checkpoint ~ '^[0-9a-f]{64}$'),
    revision bigint NOT NULL CHECK (revision > 0),
    auth_epoch bigint NOT NULL CHECK (auth_epoch > 0),
    envelope jsonb NOT NULL CHECK (jsonb_typeof(envelope) = 'object' AND octet_length(envelope::text) <= 16384),
    PRIMARY KEY (account_id, wallet_id, profile_id, chain_id, genesis, checkpoint)
);
