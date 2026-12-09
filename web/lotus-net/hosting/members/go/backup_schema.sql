-- Explicit wallet backup schema. Never installed by ordinary handle migration.
CREATE TABLE IF NOT EXISTS public.wallet_backups (
    account_id uuid NOT NULL CHECK (account_id <> '00000000-0000-0000-0000-000000000000'),
    wallet_id uuid NOT NULL CHECK (wallet_id <> '00000000-0000-0000-0000-000000000000'),
    profile_id text NOT NULL CHECK (profile_id ~ '^[a-z0-9][a-z0-9._-]{0,127}$'),
    chain_id text NOT NULL CHECK (chain_id ~ '^[0-9a-f]{64}$'),
    genesis text NOT NULL CHECK (genesis ~ '^[0-9a-f]{64}$'),
    checkpoint text NOT NULL CHECK (checkpoint ~ '^[0-9a-f]{64}$'),
    revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
    auth_epoch bigint NOT NULL CHECK (auth_epoch BETWEEN 1 AND 9007199254740991),
    envelope jsonb CHECK (jsonb_typeof(envelope) = 'object' AND octet_length(envelope::text) <= 524288),
    PRIMARY KEY (account_id, wallet_id, profile_id, chain_id, genesis, checkpoint)
);
-- NULL denotes a deleted envelope, preserving the scope/revision tombstone.
-- Previous internal-test schemas declared the envelope NOT NULL.
ALTER TABLE public.wallet_backups ALTER COLUMN envelope DROP NOT NULL;

-- Account-wide write fencing. A successfully committed write with a newer
-- credential epoch fences previously authorized writes to every wallet.
CREATE TABLE IF NOT EXISTS public.wallet_backup_epochs (
    account_id uuid PRIMARY KEY CHECK (account_id <> '00000000-0000-0000-0000-000000000000'),
    auth_epoch bigint NOT NULL CHECK (auth_epoch BETWEEN 1 AND 9007199254740991)
);
INSERT INTO public.wallet_backup_epochs(account_id,auth_epoch)
    SELECT account_id,max(auth_epoch) FROM public.wallet_backups GROUP BY account_id
    ON CONFLICT (account_id) DO UPDATE SET auth_epoch=GREATEST(wallet_backup_epochs.auth_epoch, EXCLUDED.auth_epoch);

-- A rotation fence is installed by the account authority only when every
-- current active backup is ready for credential activation. It shares the
-- account epoch row lock with every user mutation. A successful newer epoch
-- write supersedes it; trusted cancellation of an uncommitted activation
-- can remove an exact matching fence.
CREATE TABLE IF NOT EXISTS public.wallet_backup_rotations (
    account_id uuid PRIMARY KEY REFERENCES public.wallet_backup_epochs(account_id),
    credential_id uuid NOT NULL CHECK (credential_id <> '00000000-0000-0000-0000-000000000000'),
    key_epoch bigint NOT NULL CHECK (key_epoch BETWEEN 1 AND 9007199254740991),
    current_credential_epoch bigint NOT NULL CHECK (current_credential_epoch BETWEEN 1 AND 9007199254740990)
);

-- A cancellation is terminal for an exact pending credential at its
-- account epoch, even if no readiness fence was installed yet. Without
-- this row, delayed check retries could recreate a canceled write fence.
-- Markers are removed only after a strictly newer account epoch is observed.
CREATE TABLE IF NOT EXISTS public.wallet_backup_rotation_cancellations (
    account_id uuid NOT NULL REFERENCES public.wallet_backup_epochs(account_id),
    credential_id uuid NOT NULL CHECK (credential_id <> '00000000-0000-0000-0000-000000000000'),
    key_epoch bigint NOT NULL CHECK (key_epoch BETWEEN 1 AND 9007199254740991),
    current_credential_epoch bigint NOT NULL CHECK (current_credential_epoch BETWEEN 1 AND 9007199254740990),
    PRIMARY KEY (account_id, credential_id, key_epoch, current_credential_epoch)
);
