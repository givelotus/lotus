CREATE TABLE citizens.mailbox_enrollments (
    email text PRIMARY KEY CHECK (length(email) BETWEEN 3 AND 254 AND lower(email) = email),
    token_digest bytea UNIQUE CHECK (octet_length(token_digest) = 32),
    expires_at timestamptz,
    window_started_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    sends_in_window integer NOT NULL DEFAULT 0 CHECK (sends_in_window BETWEEN 0 AND 5),
    next_send_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    CHECK ((token_digest IS NULL) = (expires_at IS NULL))
);
