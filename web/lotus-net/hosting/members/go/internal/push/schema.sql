CREATE TABLE IF NOT EXISTS push_subscriptions (
    id UUID PRIMARY KEY,
    topic_hash TEXT NOT NULL,
    device_id TEXT NOT NULL,
    transport TEXT NOT NULL CHECK (transport IN ('vapid', 'apns', 'fcm', 'unifiedpush')),
    endpoint TEXT NOT NULL,
    p256dh TEXT NOT NULL DEFAULT '',
    auth_secret TEXT NOT NULL DEFAULT '',
    apns_sandbox BOOLEAN NOT NULL DEFAULT FALSE,
    geo_cell TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT push_subscriptions_topic_device_unique UNIQUE (topic_hash, device_id)
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_topic_hash
    ON push_subscriptions (topic_hash);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_device_id
    ON push_subscriptions (device_id);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_geo_cell
    ON push_subscriptions (geo_cell)
    WHERE geo_cell <> '';

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_expires_at
    ON push_subscriptions (expires_at);
