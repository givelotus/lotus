CREATE TABLE IF NOT EXISTS citizens.patreon_oauth_states (
    state_digest bytea PRIMARY KEY CHECK (octet_length(state_digest) = 32),
    account_id uuid NOT NULL REFERENCES citizens.accounts(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS patreon_oauth_states_account_idx
    ON citizens.patreon_oauth_states (account_id);

CREATE TABLE IF NOT EXISTS citizens.patreon_links (
    account_id uuid PRIMARY KEY REFERENCES citizens.accounts(id) ON DELETE CASCADE,
    patreon_user_id text NOT NULL CHECK (char_length(patreon_user_id) BETWEEN 1 AND 128),
    patron_status text NOT NULL CHECK (patron_status IN ('active_patron', 'declined_patron', 'former_patron', 'none')),
    tier_id text CHECK (tier_id IS NULL OR char_length(tier_id) BETWEEN 1 AND 128),
    tier_title text CHECK (tier_title IS NULL OR char_length(tier_title) BETWEEN 1 AND 128),
    entitled_cents integer NOT NULL DEFAULT 0 CHECK (entitled_cents >= 0),
    show_title boolean NOT NULL DEFAULT false,
    linked_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    synced_at timestamptz NOT NULL DEFAULT statement_timestamp()
);

CREATE INDEX IF NOT EXISTS patreon_links_user_idx
    ON citizens.patreon_links (patreon_user_id);
