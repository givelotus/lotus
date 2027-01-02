-- Lotus Updates are on unless a member turns them off (owner's decision,
-- 2027-01-01). Switch on, once, every account that had them off. Every deploy
-- runs this file again: the row in newsletter_default_on keeps a later run
-- from overruling a member who has turned updates off since.
-- The consent version says who made the choice, so that these are never
-- mistaken for a member's own opt-in.
CREATE TABLE IF NOT EXISTS citizens.newsletter_default_on (
    once boolean PRIMARY KEY DEFAULT true CHECK (once),
    switched_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    accounts bigint NOT NULL DEFAULT 0
);

DO $switch$
DECLARE
    switched bigint;
BEGIN
    INSERT INTO citizens.newsletter_default_on DEFAULT VALUES ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN
        RETURN;
    END IF;

    -- Live requests lock the account before its preference. Take the same
    -- order, or each could wait for the other.
    PERFORM 1 FROM citizens.accounts ORDER BY id FOR UPDATE;

    INSERT INTO citizens.newsletter_preferences AS p
        (account_id, consent_email, email_verified_at, subscribed, consent_version, changed_at, revision)
    SELECT a.id, a.email, a.email_verified_at, true, 'default-on/1', statement_timestamp(), 1
    FROM citizens.accounts a
    WHERE a.email_verified_at IS NOT NULL
      -- An account made with Vase alone has a placeholder, not a mailbox.
      AND a.email NOT LIKE '%@identity.lotus.invalid'
      -- The mail provider reported an unsubscribe, a deletion or a bounce.
      AND citizens.newsletter_blocked_reason(a.id, a.email) IS NULL
    ON CONFLICT (account_id) DO UPDATE SET
        consent_email = EXCLUDED.consent_email,
        email_verified_at = EXCLUDED.email_verified_at,
        subscribed = true,
        consent_version = EXCLUDED.consent_version,
        changed_at = EXCLUDED.changed_at,
        revision = p.revision + 1
    WHERE NOT (p.subscribed AND p.consent_email = EXCLUDED.consent_email
               AND p.email_verified_at = EXCLUDED.email_verified_at);
    GET DIAGNOSTICS switched = ROW_COUNT;
    UPDATE citizens.newsletter_default_on SET accounts = switched;
END
$switch$;
