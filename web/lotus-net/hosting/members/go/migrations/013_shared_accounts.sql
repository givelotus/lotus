ALTER TABLE citizens.accounts
    ADD COLUMN credential_epoch bigint NOT NULL DEFAULT 1
    CHECK (credential_epoch BETWEEN 1 AND 9007199254740991);
ALTER TABLE citizens.sessions
    ADD COLUMN auth_method text NOT NULL DEFAULT 'legacy'
    CHECK (auth_method IN ('legacy', 'strong')),
    ADD COLUMN session_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE;

CREATE TABLE citizens.opaque_credentials (
    account_id uuid PRIMARY KEY REFERENCES citizens.accounts(id) ON DELETE CASCADE,
    credential_id uuid UNIQUE NOT NULL,
    record bytea NOT NULL CHECK (octet_length(record) = 192),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE citizens.opaque_flows (
    token_digest bytea PRIMARY KEY CHECK (octet_length(token_digest)=32),
    kind text NOT NULL CHECK (kind IN ('login','enroll','reset','migrate','change')),
    account_id uuid NOT NULL,
    credential_id uuid NOT NULL,
    epoch bigint NOT NULL CHECK (epoch BETWEEN 1 AND 9007199254740991),
    purpose_digest bytea CHECK (purpose_digest IS NULL OR octet_length(purpose_digest)=32),
    email text,
    client_mac bytea CHECK (client_mac IS NULL OR octet_length(client_mac)=64),
    origin text NOT NULL,
    lotus_updates boolean NOT NULL DEFAULT false,
    expires_at timestamptz NOT NULL
);
CREATE INDEX opaque_flows_expiry ON citizens.opaque_flows(expires_at);
CREATE TABLE citizens.authority_rate_limits (
    rate_key bytea PRIMARY KEY CHECK (octet_length(rate_key)=32),
    hits integer NOT NULL CHECK (hits > 0),
    expires_at timestamptz NOT NULL
);
CREATE INDEX authority_rate_expiry ON citizens.authority_rate_limits(expires_at);
CREATE TABLE citizens.vase_assertions (
    token_digest bytea PRIMARY KEY CHECK (octet_length(token_digest)=32),
    session_digest bytea NOT NULL REFERENCES citizens.sessions(token_digest) ON DELETE CASCADE,
    account_id uuid NOT NULL REFERENCES citizens.accounts(id) ON DELETE CASCADE,
    credential_epoch bigint NOT NULL CHECK (credential_epoch BETWEEN 1 AND 9007199254740991),
    scopes text[] NOT NULL CHECK (cardinality(scopes) BETWEEN 1 AND 3),
    expires_at timestamptz NOT NULL
);
CREATE INDEX vase_assertions_expiry ON citizens.vase_assertions(expires_at);
CREATE UNIQUE INDEX opaque_one_pending_change ON citizens.opaque_flows(account_id) WHERE kind='change';

CREATE TABLE citizens.authority_setup (
    singleton boolean PRIMARY KEY CHECK(singleton),
    fingerprint bytea NOT NULL CHECK(octet_length(fingerprint)=32)
);
CREATE TABLE citizens.email_changes (
    account_id uuid PRIMARY KEY REFERENCES citizens.accounts(id) ON DELETE CASCADE,
    new_email text NOT NULL CHECK(length(new_email) BETWEEN 3 AND 254 AND lower(new_email)=new_email),
    credential_epoch bigint NOT NULL CHECK(credential_epoch BETWEEN 1 AND 9007199254740991),
    token_digest bytea UNIQUE NOT NULL CHECK(octet_length(token_digest)=32),
    expires_at timestamptz NOT NULL
);
ALTER TABLE citizens.account_mail_queue
    DROP CONSTRAINT account_mail_queue_kind_check,
    ADD CONSTRAINT account_mail_queue_kind_check
      CHECK (kind IN ('verification','password-reset','enrollment','email-change'));
