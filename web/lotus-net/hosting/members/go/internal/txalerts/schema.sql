-- Transaction alerts: which addresses to watch, and for which wallet inbox key.
-- The inbox key is public (it is part of the wallet's payment code).
CREATE TABLE IF NOT EXISTS tx_alert_addresses (
    address TEXT NOT NULL,
    pubkey_xonly TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (address, pubkey_xonly)
);

CREATE INDEX IF NOT EXISTS idx_tx_alert_addresses_pubkey
    ON tx_alert_addresses (pubkey_xonly);

-- One row per wallet and transaction. It holds no alert text: the text is
-- encrypted to the wallet when the row is delivered and stored only in the
-- blind inbox.
CREATE TABLE IF NOT EXISTS tx_alert_outbox (
    id BIGSERIAL PRIMARY KEY,
    pubkey_xonly TEXT NOT NULL,
    txid TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    dropped BOOLEAN NOT NULL DEFAULT FALSE,
    next_attempt_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    completed_at TIMESTAMPTZ,
    UNIQUE (pubkey_xonly, txid)
);

CREATE INDEX IF NOT EXISTS idx_tx_alert_outbox_due
    ON tx_alert_outbox (next_attempt_at) WHERE completed_at IS NULL;
