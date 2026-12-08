-- Single-use challenges for SLIP-0013 "Sign in with Vase" (browser-connect-auth/1).
CREATE TABLE IF NOT EXISTS citizens.vase_auth_challenges (
    nonce text PRIMARY KEY CHECK (length(nonce) BETWEEN 32 AND 128),
    origin text NOT NULL CHECK (length(origin) BETWEEN 1 AND 255),
    action text NOT NULL DEFAULT 'login' CHECK (action IN ('login', 'signup', 'link')),
    issued_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz
);
CREATE INDEX IF NOT EXISTS vase_auth_challenges_expires ON citizens.vase_auth_challenges(expires_at);

-- Per-origin SLIP-0013 BIP-340 identities linked to Citizens accounts.
CREATE TABLE IF NOT EXISTS citizens.vase_identities (
    slip13_pubkey text PRIMARY KEY CHECK (length(slip13_pubkey) = 64 AND slip13_pubkey ~ '^[0-9a-f]{64}$'),
    account_id uuid NOT NULL REFERENCES citizens.accounts(id) ON DELETE CASCADE,
    origin text NOT NULL CHECK (length(origin) BETWEEN 1 AND 255),
    lotus_address text CHECK (lotus_address IS NULL OR length(lotus_address) BETWEEN 14 AND 128),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    last_used_at timestamptz
);
CREATE INDEX IF NOT EXISTS vase_identities_account ON citizens.vase_identities(account_id);
