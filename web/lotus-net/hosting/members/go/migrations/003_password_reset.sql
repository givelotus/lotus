CREATE TABLE citizens.password_resets (
    account_id uuid PRIMARY KEY REFERENCES citizens.accounts(id) ON DELETE CASCADE,
    token_digest bytea UNIQUE NOT NULL CHECK (octet_length(token_digest) = 32),
    expires_at timestamptz NOT NULL
);
