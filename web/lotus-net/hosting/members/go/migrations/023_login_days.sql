-- The UTC days on which each account signed in. citizens.sessions cannot say:
-- a new sign-in deletes the browser's previous session and every expired one.
-- Migrations 024 and 025 start the recording and recover earlier days. Each of
-- the three commits before the next, so that none holds a lock on sessions and
-- on accounts together: a sign-in takes them in the other order, and could
-- deadlock. Safe to run more than once.
CREATE TABLE IF NOT EXISTS citizens.login_days (
    account_id uuid NOT NULL REFERENCES citizens.accounts(id) ON DELETE CASCADE,
    day date NOT NULL,
    -- Recovered from what was left when recording began, so days are missing
    -- around it. Retention starts at the first day that is not backfilled.
    backfilled boolean NOT NULL DEFAULT false,
    PRIMARY KEY (account_id, day)
);

-- Accounts of the team and of tests, left out of retention. Filled by hand.
CREATE TABLE IF NOT EXISTS citizens.team_accounts (
    account_id uuid PRIMARY KEY REFERENCES citizens.accounts(id) ON DELETE CASCADE
);

-- A trigger covers every way of signing in. It runs as its owner, so signing in
-- never depends on what the server's role may do with this table. pg_temp is
-- named last because PostgreSQL otherwise looks there first, and a caller could
-- put a type of its own in the function's way.
CREATE OR REPLACE FUNCTION citizens.record_login_day() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    INSERT INTO citizens.login_days (account_id, day)
    VALUES (NEW.account_id, (NEW.created_at AT TIME ZONE 'UTC')::date)
    ON CONFLICT DO NOTHING;
    RETURN NULL;
END
$$;
