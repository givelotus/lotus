-- Credential records contain the public key and verification metadata only.
CREATE TABLE IF NOT EXISTS citizens.passkeys (
    id uuid PRIMARY KEY,
    account_id uuid NOT NULL REFERENCES citizens.accounts(id) ON DELETE CASCADE,
    rp_id text NOT NULL CHECK (octet_length(rp_id) BETWEEN 1 AND 253),
    public_credential_id bytea NOT NULL CHECK (octet_length(public_credential_id) BETWEEN 1 AND 1024),
    credential jsonb NOT NULL CHECK (jsonb_typeof(credential) = 'object' AND octet_length(credential::text) <= 65536),
    label text NOT NULL CHECK (octet_length(label) BETWEEN 1 AND 256),
    created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    last_used_at timestamptz,
    UNIQUE (rp_id, public_credential_id)
);
CREATE INDEX IF NOT EXISTS passkeys_account_rp ON citizens.passkeys(account_id, rp_id);

-- Ceremony data is consumed before verification (including failed verification).
-- Digests of opaque browser-bound handles are scoped to the configured origin.
CREATE TABLE IF NOT EXISTS citizens.passkey_ceremonies (
    token_digest bytea PRIMARY KEY CHECK (octet_length(token_digest) = 32),
    browser_digest bytea NOT NULL CHECK (octet_length(browser_digest) = 32),
    rp_id text NOT NULL,
    origin text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('register', 'login')),
    account_id uuid REFERENCES citizens.accounts(id) ON DELETE CASCADE,
    epoch bigint,
    session_digest bytea,
    label text,
    ceremony jsonb NOT NULL CHECK (jsonb_typeof(ceremony) = 'object' AND octet_length(ceremony::text) <= 65536),
    expires_at timestamptz NOT NULL,
    CHECK (
      (kind = 'register' AND account_id IS NOT NULL AND epoch IS NOT NULL AND epoch > 0
         AND session_digest IS NOT NULL AND octet_length(session_digest) = 32 AND label IS NOT NULL)
      OR
      (kind = 'login' AND account_id IS NULL AND epoch IS NULL AND session_digest IS NULL AND label IS NULL)
    )
);
CREATE INDEX IF NOT EXISTS passkey_ceremonies_expiration ON citizens.passkey_ceremonies(expires_at);

-- One-minute start budgets shared by all replicas, keyed by an edge-verified
-- opaque visitor digest. This table has no email, raw visitor IP, or credential.
CREATE TABLE IF NOT EXISTS citizens.passkey_rate (
    rp_id text NOT NULL,
    rate_key bytea NOT NULL CHECK (octet_length(rate_key) = 32),
    window_start timestamptz NOT NULL,
    attempts integer NOT NULL CHECK (attempts > 0),
    PRIMARY KEY (rp_id, rate_key, window_start)
);
CREATE INDEX IF NOT EXISTS passkey_rate_expiration ON citizens.passkey_rate(window_start);
