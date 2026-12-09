-- Blind E2E-encrypted Payment Request / Extensible Envelope Inbox.
-- Strictly blind: stores only opaque ciphertext bytes indexed by topic_hash.
CREATE TABLE IF NOT EXISTS payreq_inbox (
    id TEXT PRIMARY KEY,
    topic_hash TEXT NOT NULL,
    pubkey_xonly TEXT NOT NULL DEFAULT '',
    ciphertext BYTEA NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_payreq_inbox_topic_created
    ON payreq_inbox (topic_hash, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_payreq_inbox_expires
    ON payreq_inbox (expires_at);
