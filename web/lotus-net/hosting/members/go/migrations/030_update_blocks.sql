-- Citizens sends Lotus Updates itself, so the worker that copied each choice
-- to a contact list at the mail provider is gone, and with it the functions it
-- used. newsletter_projection stays: it holds what the provider reported
-- about an address. Safe to run more than once.
DROP FUNCTION IF EXISTS citizens.block_newsletter_work(text, bigint);
DROP FUNCTION IF EXISTS citizens.arm_newsletter_admission(text, bigint);
DROP FUNCTION IF EXISTS citizens.record_newsletter_work(text, bigint, boolean, uuid, uuid, boolean, integer, boolean);
DROP FUNCTION IF EXISTS citizens.newsletter_work(text);
DROP FUNCTION IF EXISTS citizens.apply_resend_newsletter_block(text, text, uuid, text, timestamptz);

-- Stop updates to an address that bounced, complained or unsubscribed at the
-- provider. There is no contact ID to match any more: the address is enough.
CREATE OR REPLACE FUNCTION citizens.block_updates(
    message text, address text, reason text, happened_at timestamptz
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $block$
DECLARE
    subject uuid;
BEGIN
    -- Preference writes and account updates lock the account before reaching
    -- the projection trigger. This takes the same order.
    SELECT id INTO subject FROM citizens.accounts WHERE email = address FOR UPDATE;
    IF FOUND THEN
        INSERT INTO citizens.newsletter_projection (email, revision, requested_at)
        VALUES (address, 1, statement_timestamp()) ON CONFLICT DO NOTHING;
    END IF;
    PERFORM 1 FROM citizens.newsletter_projection
    WHERE email = address AND blocked_reason IS NULL FOR UPDATE;
    IF NOT FOUND THEN
        RETURN;
    END IF;

    INSERT INTO citizens.newsletter_resend_receipts(message_id) VALUES (message)
    ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN
        RETURN;
    END IF;

    UPDATE citizens.newsletter_projection
    SET blocked_reason = reason, blocked_at = happened_at
    WHERE email = address;

    -- Keep the block for this address even if it no longer belongs to an
    -- account. Only the address's current choice is changed.
    UPDATE citizens.newsletter_preferences AS preference
    SET subscribed = false, revision = preference.revision + 1,
        changed_at = statement_timestamp()
    FROM citizens.accounts AS account
    WHERE account.id = subject AND preference.account_id = account.id
      AND preference.consent_email = account.email
      AND preference.email_verified_at = account.email_verified_at
      AND preference.subscribed;
END
$block$;
REVOKE EXECUTE ON FUNCTION citizens.block_updates(text, text, text, timestamptz) FROM PUBLIC;
