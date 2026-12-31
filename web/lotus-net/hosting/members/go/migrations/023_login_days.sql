-- The UTC days on which each account signed in. citizens.sessions cannot say:
-- a new sign-in deletes the browser's previous session and every expired one.
-- Safe to run more than once.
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
-- never depends on what the server's role may do with this table.
CREATE OR REPLACE FUNCTION citizens.record_login_day() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
    INSERT INTO citizens.login_days (account_id, day)
    VALUES (NEW.account_id, (NEW.created_at AT TIME ZONE 'UTC')::date)
    ON CONFLICT DO NOTHING;
    RETURN NULL;
END
$$;
CREATE OR REPLACE TRIGGER sessions_record_login_day AFTER INSERT ON citizens.sessions
    FOR EACH ROW EXECUTE FUNCTION citizens.record_login_day();

INSERT INTO citizens.login_days (account_id, day, backfilled)
SELECT account_id, (created_at AT TIME ZONE 'UTC')::date, true FROM citizens.sessions
UNION
SELECT account_id, (last_used_at AT TIME ZONE 'UTC')::date, true FROM citizens.vase_identities WHERE last_used_at IS NOT NULL
ON CONFLICT DO NOTHING;
