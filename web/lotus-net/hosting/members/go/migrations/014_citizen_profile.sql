CREATE TABLE IF NOT EXISTS citizens.profiles (
    account_id uuid PRIMARY KEY REFERENCES citizens.accounts(id) ON DELETE CASCADE,
    handle text UNIQUE CHECK (handle IS NULL OR handle ~ '^[a-z0-9][a-z0-9_-]{1,22}[a-z0-9]$'),
    display_name text NOT NULL DEFAULT '' CHECK (char_length(display_name) <= 60),
    bio text NOT NULL DEFAULT '' CHECK (char_length(bio) <= 220),
    city text NOT NULL DEFAULT '' CHECK (char_length(city) <= 60),
    preferred_edition text NOT NULL DEFAULT '' CHECK (preferred_edition IN ('', 'citizen', 'supporter', 'steward', 'patron', 'benefactor')),
    links jsonb NOT NULL DEFAULT '[]'::jsonb,
    public_enabled boolean NOT NULL DEFAULT false,
    show_receive_address boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT statement_timestamp()
);

CREATE INDEX IF NOT EXISTS profiles_public_handle_idx
    ON citizens.profiles (handle)
    WHERE public_enabled = true AND handle IS NOT NULL;
