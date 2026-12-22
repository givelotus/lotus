CREATE TABLE citizens.existing_account_notices (
    account_id uuid PRIMARY KEY REFERENCES citizens.accounts(id) ON DELETE CASCADE,
    token_digest bytea UNIQUE CHECK (octet_length(token_digest) = 32),
    expires_at timestamptz,
    window_started_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    sends_in_window integer NOT NULL DEFAULT 0 CHECK (sends_in_window BETWEEN 0 AND 5),
    next_send_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    CHECK ((token_digest IS NULL) = (expires_at IS NULL))
);

ALTER TABLE citizens.account_mail_queue
    DROP CONSTRAINT account_mail_queue_kind_check,
    ADD CONSTRAINT account_mail_queue_kind_check
        CHECK (kind IN ('verification', 'password-reset', 'enrollment', 'email-change', 'existing-account'));
