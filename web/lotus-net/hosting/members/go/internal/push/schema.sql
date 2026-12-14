CREATE TABLE IF NOT EXISTS push_subscriptions (
    id UUID PRIMARY KEY,
    topic_hash TEXT NOT NULL,
    device_id TEXT NOT NULL,
    transport TEXT NOT NULL CHECK (transport IN ('vapid', 'apns', 'fcm', 'unifiedpush')),
    endpoint TEXT NOT NULL,
    p256dh TEXT NOT NULL DEFAULT '',
    auth_secret TEXT NOT NULL DEFAULT '',
    apns_sandbox BOOLEAN NOT NULL DEFAULT FALSE,
    fortunes_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    tz_offset_minutes INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT push_subscriptions_topic_device_unique UNIQUE (topic_hash, device_id)
);

ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS fortunes_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS tz_offset_minutes INTEGER NOT NULL DEFAULT 0;

DROP INDEX IF EXISTS idx_push_subscriptions_geo_cell;
ALTER TABLE push_subscriptions DROP COLUMN IF EXISTS geo_cell;

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_topic_hash
    ON push_subscriptions (topic_hash);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_device_id
    ON push_subscriptions (device_id);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_expires_at
    ON push_subscriptions (expires_at);

-- Client-noised device locations for radius bat-signal queries (joined to push_subscriptions by device_id).
-- Stored as pure Postgres DOUBLE PRECISION lat/lon (zero external extensions required).
CREATE TABLE IF NOT EXISTS push_device_locations (
    device_id TEXT PRIMARY KEY,
    lat DOUBLE PRECISION NOT NULL,
    lon DOUBLE PRECISION NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_push_device_locations_lat_lon
    ON push_device_locations (lat, lon);

CREATE INDEX IF NOT EXISTS idx_push_device_locations_expires_at
    ON push_device_locations (expires_at);
