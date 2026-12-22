CREATE TABLE citizens.account_mail_queue (
    kind text NOT NULL CHECK (kind IN ('verification', 'password-reset')),
    token_digest bytea NOT NULL CHECK (octet_length(token_digest) = 32),
    payload bytea CHECK (octet_length(payload) BETWEEN 28 AND 4096),
    expires_at timestamptz NOT NULL,
    next_attempt_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 6),
    claim_nonce bytea CHECK (octet_length(claim_nonce) = 16),
    CHECK (payload IS NOT NULL OR claim_nonce IS NULL),
    PRIMARY KEY (kind, token_digest)
);

CREATE INDEX account_mail_queue_ready
    ON citizens.account_mail_queue (next_attempt_at)
    WHERE payload IS NOT NULL AND attempts < 6;

CREATE INDEX account_mail_queue_expiry ON citizens.account_mail_queue (expires_at);
