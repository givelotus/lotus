ALTER TABLE citizens.newsletter_projection
    ADD COLUMN resend_contact_id uuid UNIQUE,
    ADD COLUMN blocked_reason text CHECK (blocked_reason IN ('unsubscribed', 'contact_deleted', 'suppressed')),
    ADD COLUMN blocked_at timestamptz,
    ADD CONSTRAINT newsletter_projection_block_time CHECK ((blocked_reason IS NULL) = (blocked_at IS NULL));

CREATE TABLE citizens.newsletter_resend_receipts (
    message_id text PRIMARY KEY CHECK (length(message_id) BETWEEN 1 AND 128),
    received_at timestamptz NOT NULL DEFAULT statement_timestamp()
);

CREATE FUNCTION citizens.newsletter_blocked_reason(subject uuid, address text) RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $status$
    SELECT p.blocked_reason
    FROM citizens.newsletter_projection p
    JOIN citizens.accounts a ON a.email = p.email
    WHERE a.id = subject AND a.email = address AND a.email_verified_at IS NOT NULL
$status$;

CREATE FUNCTION citizens.apply_resend_newsletter_block(
    message text, address text, contact uuid, reason text, happened_at timestamptz
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $block$
DECLARE
    subject uuid;
BEGIN
    -- Preference writes and account updates lock the account before reaching
    -- the projection trigger. The callback takes the same order.
    SELECT id INTO subject FROM citizens.accounts WHERE email = address FOR UPDATE;
    PERFORM 1 FROM citizens.newsletter_projection
    WHERE email = address AND blocked_reason IS NULL
      AND (reason = 'suppressed' OR resend_contact_id = contact)
    FOR UPDATE;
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

    -- Keep the negative provider state for this address even if it no longer
    -- belongs to an account. Only the address's current consent is changed.
    UPDATE citizens.newsletter_preferences AS preference
    SET subscribed = false, revision = preference.revision + 1,
        changed_at = statement_timestamp()
    FROM citizens.accounts AS account
    WHERE account.id = subject AND preference.account_id = account.id
      AND preference.consent_email = account.email
      AND preference.email_verified_at = account.email_verified_at
      AND preference.subscribed;
    IF NOT FOUND THEN
        PERFORM citizens.request_newsletter_projection(address);
    END IF;
END
$block$;

REVOKE EXECUTE ON FUNCTION citizens.newsletter_blocked_reason(uuid, text),
    citizens.apply_resend_newsletter_block(text, text, uuid, text, timestamptz) FROM PUBLIC;
