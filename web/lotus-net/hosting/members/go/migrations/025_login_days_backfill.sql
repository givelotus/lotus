-- Recover the sign-in days that can still be told. See migration 023. Each
-- account is locked before its day is written, in the order a sign-in does it:
-- the other way round, each could wait for the other.
INSERT INTO citizens.login_days (account_id, day, backfilled)
SELECT a.id, d.day, true
FROM (
    SELECT account_id, (created_at AT TIME ZONE 'UTC')::date AS day FROM citizens.sessions
    UNION
    SELECT account_id, (last_used_at AT TIME ZONE 'UTC')::date FROM citizens.vase_identities WHERE last_used_at IS NOT NULL
) d
JOIN citizens.accounts a ON a.id = d.account_id
WHERE NOT EXISTS (SELECT FROM citizens.login_days l WHERE l.account_id = d.account_id AND l.day = d.day)
FOR KEY SHARE OF a
ON CONFLICT DO NOTHING;
