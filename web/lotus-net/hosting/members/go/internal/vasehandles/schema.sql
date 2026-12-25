-- The Vase signed @handle directory (GET/PUT /v1/handles/{handle}).
CREATE TABLE IF NOT EXISTS vase_handles (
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
CREATE INDEX IF NOT EXISTS idx_vase_handles_pubkey_hex ON vase_handles (pubkey_hex);
