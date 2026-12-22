-- Blind two-layer encrypted claim envelopes for short xpi.cash/c/<id>#<url-secret> links.
-- Strictly blind: stores only opaque ciphertext bytes and a SHA-256 hash of the delete token.
CREATE TABLE IF NOT EXISTS public.claim_envelopes (
    id TEXT PRIMARY KEY,
    blob BYTEA NOT NULL,
    delete_token_hash BYTEA NOT NULL,
    created_at BIGINT NOT NULL,
    expires_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_claim_envelopes_expires_at
    ON public.claim_envelopes (expires_at);
