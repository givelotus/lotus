CREATE TABLE citizens.accounts (
    id uuid PRIMARY KEY,
    email text UNIQUE NOT NULL CHECK (length(email) BETWEEN 3 AND 254 AND lower(email) = email),
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    password_hash text NOT NULL,
    created_at timestamptz NOT NULL,
    email_verified_at timestamptz
);

CREATE TABLE citizens.email_verifications (
    token_digest bytea PRIMARY KEY CHECK (octet_length(token_digest) = 32),
    account_id uuid NOT NULL REFERENCES citizens.accounts(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz
);
CREATE INDEX email_verifications_account ON citizens.email_verifications(account_id);
