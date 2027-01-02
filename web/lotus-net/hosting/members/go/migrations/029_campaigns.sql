-- Sending one message to many people. A campaign holds the message, and one
-- delivery row per person says whether that person has it, so that a restart
-- or a second press of Send never sends twice. {{name}} in the message is
-- replaced by that person's own value from fields. Safe to run more than once.
CREATE TABLE IF NOT EXISTS citizens.campaigns (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    -- The update this campaign announces: people who have updates off are
    -- skipped, and taking the post down stops the sending.
    post_id uuid REFERENCES citizens.update_posts(id) ON DELETE CASCADE,
    subject text NOT NULL,
    html text NOT NULL,
    plain text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT statement_timestamp()
);

CREATE TABLE IF NOT EXISTS citizens.campaign_deliveries (
    campaign_id uuid NOT NULL REFERENCES citizens.campaigns(id) ON DELETE CASCADE,
    account_id uuid NOT NULL REFERENCES citizens.accounts(id) ON DELETE CASCADE,
    fields jsonb NOT NULL DEFAULT '{}',
    -- skipped: had turned updates off. failed: the provider refused it.
    -- unknown: it may have been delivered, and it is too late to ask again
    -- without risking a second copy.
    state text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'sent', 'skipped', 'failed', 'unknown')),
    attempts integer NOT NULL DEFAULT 0,
    next_attempt_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    -- Since when the provider may have accepted it without our knowing.
    unsure_since timestamptz,
    PRIMARY KEY (campaign_id, account_id)
);

CREATE INDEX IF NOT EXISTS campaign_deliveries_waiting
    ON citizens.campaign_deliveries (next_attempt_at) WHERE state = 'waiting';

-- The link in each message that turns updates off without signing in.
CREATE TABLE IF NOT EXISTS citizens.unsubscribe_links (
    account_id uuid PRIMARY KEY REFERENCES citizens.accounts(id) ON DELETE CASCADE,
    token uuid NOT NULL UNIQUE DEFAULT gen_random_uuid()
);
