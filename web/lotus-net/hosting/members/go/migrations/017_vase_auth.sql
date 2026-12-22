-- Single-use challenges for SLIP-0013 "Sign in with Vase" (browser-connect-auth/1),
-- supporting both same-device extension/fragment flows and cross-device QR + poll login.
CREATE TABLE IF NOT EXISTS citizens.vase_auth_challenges (
    nonce text PRIMARY KEY CHECK (length(nonce) BETWEEN 32 AND 128),
    origin text NOT NULL CHECK (length(origin) BETWEEN 1 AND 255),
    action text NOT NULL DEFAULT 'login' CHECK (action IN ('login', 'signup', 'link')),
    issued_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz,
    challenge_id text UNIQUE CHECK (challenge_id IS NULL OR (length(challenge_id) = 32 AND challenge_id ~ '^[0-9a-f]{32}$')),
    poll_token_digest bytea,
    approved_at timestamptz,
    approved_account_id uuid,
    approved_pubkey text,
    approved_address text,
    approved_created boolean NOT NULL DEFAULT false,
    claimed_at timestamptz
);
ALTER TABLE citizens.vase_auth_challenges
    ADD COLUMN IF NOT EXISTS challenge_id text UNIQUE CHECK (challenge_id IS NULL OR (length(challenge_id) = 32 AND challenge_id ~ '^[0-9a-f]{32}$')),
    ADD COLUMN IF NOT EXISTS poll_token_digest bytea,
    ADD COLUMN IF NOT EXISTS approved_at timestamptz,
    ADD COLUMN IF NOT EXISTS approved_account_id uuid,
    ADD COLUMN IF NOT EXISTS approved_pubkey text,
    ADD COLUMN IF NOT EXISTS approved_address text,
    ADD COLUMN IF NOT EXISTS approved_created boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS claimed_at timestamptz;
CREATE INDEX IF NOT EXISTS vase_auth_challenges_expires ON citizens.vase_auth_challenges(expires_at);
CREATE INDEX IF NOT EXISTS vase_auth_challenges_challenge_id ON citizens.vase_auth_challenges(challenge_id) WHERE challenge_id IS NOT NULL;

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
