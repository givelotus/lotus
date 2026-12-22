-- Additive bootstrap for the Vase signed @handle directory.
-- No location coordinates, phone numbers, or unauthenticated PII are stored.
CREATE TABLE IF NOT EXISTS handles (
    handle text PRIMARY KEY,
    payment_code text NOT NULL,
    payment_address text,
    record_version smallint NOT NULL DEFAULT 0 CHECK (record_version IN (0, 1, 2)),
    pubkey_hex text NOT NULL,
    seq bigint NOT NULL CHECK (seq > 0),
    timestamp bigint NOT NULL,
    signature_hex text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE handles ADD COLUMN IF NOT EXISTS payment_address text;
ALTER TABLE handles ADD COLUMN IF NOT EXISTS record_version smallint NOT NULL DEFAULT 0 CHECK (record_version IN (0, 1, 2));
CREATE INDEX IF NOT EXISTS idx_handles_pubkey_hex ON handles (pubkey_hex);

-- Addresses to watch for push alerts. topic_hash is the opaque topic the
-- wallet's devices subscribed to at the push service; no device token is stored.
CREATE TABLE IF NOT EXISTS push_alerts (
    address text NOT NULL,
    topic_hash text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (address, topic_hash)
);
