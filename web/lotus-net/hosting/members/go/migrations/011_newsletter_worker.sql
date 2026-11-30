ALTER TABLE citizens.newsletter_projection
    ADD COLUMN retry_at timestamptz,
    ADD COLUMN resend_import_id uuid,
    ADD COLUMN resend_add_unsettled boolean NOT NULL DEFAULT false;

CREATE FUNCTION citizens.newsletter_work(address text DEFAULT NULL)
RETURNS TABLE (email text, revision bigint, contact_id text, import_id text, desired boolean, unsettled boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $work$
    SELECT p.email, p.revision, COALESCE(p.resend_contact_id::text, ''),
        COALESCE(p.resend_import_id::text, ''),
        p.blocked_reason IS NULL AND EXISTS (
            SELECT 1 FROM citizens.accounts a
            JOIN citizens.newsletter_preferences n ON n.account_id = a.id
            WHERE a.email = p.email AND n.consent_email = a.email
              AND n.email_verified_at = a.email_verified_at AND n.subscribed
        ), p.resend_add_unsettled
    FROM citizens.newsletter_projection p
    WHERE p.revision > p.applied_revision
      AND (address IS NULL OR p.email = address)
      AND (p.retry_at IS NULL OR p.retry_at <= statement_timestamp() OR address IS NOT NULL)
    ORDER BY p.requested_at, p.email
    LIMIT 1
$work$;

CREATE FUNCTION citizens.record_newsletter_work(
    address text, observed bigint, wanted boolean, contact uuid, imported uuid,
    finished boolean, retry_seconds integer, settled boolean
) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
AS $save$
    WITH changed AS (
        UPDATE citizens.newsletter_projection p
        SET resend_contact_id = COALESCE(p.resend_contact_id, contact),
            resend_import_id = COALESCE(p.resend_import_id, imported),
            resend_add_unsettled = p.resend_add_unsettled AND NOT settled,
            applied_revision = CASE WHEN finished THEN observed ELSE p.applied_revision END,
            retry_at = CASE WHEN retry_seconds > 0
                THEN statement_timestamp() + make_interval(secs => retry_seconds) END
        WHERE p.email = address AND p.revision = observed AND p.applied_revision < observed
          AND (contact IS NULL OR (wanted AND p.resend_contact_id IS NULL AND p.blocked_reason IS NULL))
          AND (imported IS NULL OR (wanted AND p.resend_import_id IS NULL AND p.blocked_reason IS NULL))
          AND EXISTS (SELECT 1 FROM citizens.newsletter_work(address) w
              WHERE w.revision = observed AND w.desired = wanted)
          AND (NOT finished OR (contact IS NULL AND imported IS NULL AND retry_seconds = 0
              AND (NOT wanted OR p.resend_contact_id IS NOT NULL)
              AND (wanted OR NOT p.resend_add_unsettled)))
          AND (NOT settled OR (wanted AND finished AND p.resend_add_unsettled))
          AND retry_seconds BETWEEN 0 AND 3600
        RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM changed)
$save$;

-- Each user decision should run promptly, even when an older import or API
-- retry was deferred. Preserve identity and import fences across revisions.
CREATE OR REPLACE FUNCTION citizens.request_newsletter_projection(address text) RETURNS void
LANGUAGE sql SET search_path = pg_catalog
AS $request$
    INSERT INTO citizens.newsletter_projection AS projection (email, revision, requested_at)
    VALUES (address, 1, statement_timestamp())
    ON CONFLICT (email) DO UPDATE SET
        revision = projection.revision + 1,
        requested_at = EXCLUDED.requested_at,
        retry_at = NULL
$request$;

-- Commit this fence independently before issuing a segment add. It may have
-- reached the provider even if the worker never receives a response.
CREATE FUNCTION citizens.arm_newsletter_admission(address text, observed bigint) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
AS $arm$
    WITH changed AS (
        UPDATE citizens.newsletter_projection p SET resend_add_unsettled = true
        WHERE p.email = address AND p.revision = observed
          AND p.resend_contact_id IS NOT NULL AND p.blocked_reason IS NULL
          AND EXISTS (SELECT 1 FROM citizens.newsletter_work(address) w
              WHERE w.revision = observed AND w.desired)
        RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM changed)
$arm$;

-- A provider read can observe a block whose webhook predated local binding.
-- Apply it with the same account-before-projection locking and sticky policy.
CREATE FUNCTION citizens.block_newsletter_work(address text, observed bigint) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
AS $block$
    SELECT citizens.apply_resend_newsletter_block(
        'worker-suppressed/' || md5(address) || '/' || observed,
        address, NULL, 'suppressed', statement_timestamp())
    WHERE EXISTS (SELECT 1 FROM citizens.newsletter_work(address) w
        WHERE observed > 0 AND w.revision >= observed)
$block$;

REVOKE EXECUTE ON FUNCTION citizens.newsletter_work(text),
    citizens.block_newsletter_work(text, bigint), citizens.arm_newsletter_admission(text, bigint),
    citizens.record_newsletter_work(text, bigint, boolean, uuid, uuid, boolean, integer, boolean) FROM PUBLIC;
