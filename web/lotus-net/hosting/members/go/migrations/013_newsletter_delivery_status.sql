CREATE FUNCTION citizens.newsletter_delivery_status(subject_id uuid, subject_email text)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $delivery$
    SELECT CASE WHEN projection.revision = projection.applied_revision
        THEN 'confirmed' ELSE 'pending' END
    FROM citizens.accounts AS account
    JOIN citizens.newsletter_preferences AS preference
        ON preference.account_id = account.id
        AND preference.consent_email = account.email
        AND preference.email_verified_at = account.email_verified_at
    JOIN citizens.newsletter_projection AS projection
        ON projection.email = account.email AND projection.requested_at >= preference.changed_at
    WHERE account.id = subject_id AND account.email = subject_email
      AND account.email_verified_at IS NOT NULL
$delivery$;

REVOKE EXECUTE ON FUNCTION citizens.newsletter_delivery_status(uuid, text) FROM PUBLIC;
