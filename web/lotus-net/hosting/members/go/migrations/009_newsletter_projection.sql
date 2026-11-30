CREATE TABLE citizens.newsletter_projection (
    email text PRIMARY KEY CHECK (length(email) BETWEEN 3 AND 254 AND lower(email) = email),
    revision bigint NOT NULL CHECK (revision > 0),
    applied_revision bigint NOT NULL DEFAULT 0 CHECK (applied_revision BETWEEN 0 AND revision),
    requested_at timestamptz NOT NULL
);

CREATE INDEX newsletter_projection_pending
    ON citizens.newsletter_projection (requested_at, email)
    WHERE revision > applied_revision;

CREATE FUNCTION citizens.request_newsletter_projection(address text) RETURNS void
LANGUAGE sql
SET search_path = pg_catalog
AS $request$
    INSERT INTO citizens.newsletter_projection AS projection (email, revision, requested_at)
    VALUES (address, 1, statement_timestamp())
    ON CONFLICT (email) DO UPDATE SET
        revision = projection.revision + 1,
        requested_at = EXCLUDED.requested_at
$request$;

CREATE FUNCTION citizens.project_newsletter_preference_change() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $preference$
BEGIN
    IF TG_OP = 'DELETE' THEN
        PERFORM citizens.request_newsletter_projection(OLD.consent_email);
    ELSIF TG_OP = 'UPDATE' AND OLD.consent_email <> NEW.consent_email THEN
        -- Concurrent rebinding can touch the same two addresses. Lock them
        -- in the same order regardless of the direction of the change.
        PERFORM citizens.request_newsletter_projection(
            LEAST(OLD.consent_email COLLATE "C", NEW.consent_email COLLATE "C"));
        PERFORM citizens.request_newsletter_projection(
            GREATEST(OLD.consent_email COLLATE "C", NEW.consent_email COLLATE "C"));
    ELSE
        PERFORM citizens.request_newsletter_projection(NEW.consent_email);
    END IF;
    RETURN NULL;
END
$preference$;

CREATE TRIGGER project_newsletter_preference_change
AFTER INSERT OR DELETE OR UPDATE ON citizens.newsletter_preferences
FOR EACH ROW EXECUTE FUNCTION citizens.project_newsletter_preference_change();

CREATE FUNCTION citizens.project_verified_newsletter_address_change() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $address$
BEGIN
    PERFORM citizens.request_newsletter_projection(consent_email)
    FROM citizens.newsletter_preferences
    WHERE account_id = NEW.id
      AND consent_email = OLD.email
      AND email_verified_at = OLD.email_verified_at;
    RETURN NULL;
END
$address$;

CREATE TRIGGER project_verified_newsletter_address_change
AFTER UPDATE OF email, email_verified_at ON citizens.accounts
FOR EACH ROW
WHEN (OLD.email IS DISTINCT FROM NEW.email OR OLD.email_verified_at IS DISTINCT FROM NEW.email_verified_at)
EXECUTE FUNCTION citizens.project_verified_newsletter_address_change();

-- Only the table triggers request projection revisions. The runtime role
-- must not call the helpers directly or update the worker's acknowledgement.
REVOKE EXECUTE ON FUNCTION citizens.request_newsletter_projection(text),
    citizens.project_newsletter_preference_change(),
    citizens.project_verified_newsletter_address_change() FROM PUBLIC;
