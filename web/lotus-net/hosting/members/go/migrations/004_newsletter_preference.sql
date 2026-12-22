CREATE TABLE citizens.newsletter_preferences (
    account_id uuid PRIMARY KEY REFERENCES citizens.accounts(id) ON DELETE CASCADE,
    consent_email text NOT NULL CHECK (length(consent_email) BETWEEN 3 AND 254 AND lower(consent_email) = consent_email),
    email_verified_at timestamptz NOT NULL,
    subscribed boolean NOT NULL,
    consent_version text NOT NULL CHECK (length(consent_version) > 0),
    changed_at timestamptz NOT NULL,
    revision bigint NOT NULL CHECK (revision > 0)
);
