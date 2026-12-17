-- Cryptographic @handle <-> Lotus wallet binding.
--
-- A binding exists only after the account holder signs a server-issued challenge
-- with the key behind a type-1 Lotus address (lotus-chain-bound-compact-ecdsa-v1,
-- docs/lotus/message-signing.md). Nothing here is custodial: the server stores the
-- public proof, never a key.
--
-- owner_pkh is the address payload: the 32-byte BLAKE3 key hash of the x-only
-- public key (not HASH160). pubkey is that recovered x-only key.

CREATE TABLE IF NOT EXISTS citizens.handle_challenges (
    challenge_id text PRIMARY KEY CHECK (challenge_id ~ '^[0-9a-f]{32}$'),
    account_id uuid NOT NULL REFERENCES citizens.accounts(id) ON DELETE CASCADE,
    handle text NOT NULL CHECK (handle ~ '^[a-z0-9][a-z0-9_-]{1,22}[a-z0-9]$'),
    network text NOT NULL CHECK (network IN ('mainnet', 'testnet', 'regtest')),
    address text NOT NULL CHECK (char_length(address) BETWEEN 60 AND 70),
    owner_pkh text NOT NULL CHECK (owner_pkh ~ '^[0-9a-f]{64}$'),
    message text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 1024),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz
);

CREATE INDEX IF NOT EXISTS handle_challenges_account_idx
    ON citizens.handle_challenges (account_id, expires_at);

CREATE TABLE IF NOT EXISTS citizens.handle_bindings (
    account_id uuid PRIMARY KEY REFERENCES citizens.accounts(id) ON DELETE CASCADE,
    handle text NOT NULL CHECK (handle ~ '^[a-z0-9][a-z0-9_-]{1,22}[a-z0-9]$'),
    network text NOT NULL CHECK (network IN ('mainnet', 'testnet', 'regtest')),
    address text NOT NULL CHECK (char_length(address) BETWEEN 60 AND 70),
    owner_pkh text NOT NULL CHECK (owner_pkh ~ '^[0-9a-f]{64}$'),
    pubkey text NOT NULL CHECK (pubkey ~ '^[0-9a-f]{64}$'),
    signature text NOT NULL CHECK (char_length(signature) = 88),
    message text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 1024),
    verified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (network, handle),
    UNIQUE (network, owner_pkh)
);

-- A binding is a signature over one specific handle. Whenever the profile's
-- handle changes or is cleared, any binding of the old handle is discarded so a
-- released handle can never resolve to its previous owner's wallet.
CREATE OR REPLACE FUNCTION citizens.drop_stale_handle_binding() RETURNS trigger
LANGUAGE plpgsql
AS $drop$
BEGIN
    DELETE FROM citizens.handle_bindings
    WHERE account_id = NEW.account_id
      AND handle IS DISTINCT FROM NEW.handle;
    RETURN NEW;
END
$drop$;

DROP TRIGGER IF EXISTS drop_stale_handle_binding ON citizens.profiles;
CREATE TRIGGER drop_stale_handle_binding
AFTER UPDATE OF handle ON citizens.profiles
FOR EACH ROW
WHEN (OLD.handle IS DISTINCT FROM NEW.handle)
EXECUTE FUNCTION citizens.drop_stale_handle_binding();
