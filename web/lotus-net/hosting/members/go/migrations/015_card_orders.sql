CREATE TABLE IF NOT EXISTS citizens.card_orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id uuid NOT NULL REFERENCES citizens.accounts(id) ON DELETE CASCADE,
    tier_id text NOT NULL CHECK (tier_id IN ('steward', 'patron', 'benefactor')),
    edition text NOT NULL CHECK (edition IN ('citizen', 'supporter', 'steward', 'patron', 'benefactor')),
    pack_size integer NOT NULL CHECK (pack_size IN (50, 100)),
    qr_url text NOT NULL CHECK (char_length(qr_url) BETWEEN 8 AND 300),
    display_name text NOT NULL DEFAULT '' CHECK (char_length(display_name) <= 60),
    card_city text NOT NULL DEFAULT '' CHECK (char_length(card_city) <= 60),
    recipient_name text NOT NULL CHECK (char_length(recipient_name) BETWEEN 2 AND 100),
    address_line1 text NOT NULL CHECK (char_length(address_line1) BETWEEN 3 AND 140),
    address_line2 text NOT NULL DEFAULT '' CHECK (char_length(address_line2) <= 140),
    city_locality text NOT NULL CHECK (char_length(city_locality) BETWEEN 2 AND 80),
    region text NOT NULL DEFAULT '' CHECK (char_length(region) <= 80),
    postal_code text NOT NULL CHECK (char_length(postal_code) BETWEEN 2 AND 24),
    country char(2) NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'submitted', 'shipped', 'cancelled')),
    created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    next_eligible_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS card_orders_account_created_idx
    ON citizens.card_orders (account_id, created_at DESC);
