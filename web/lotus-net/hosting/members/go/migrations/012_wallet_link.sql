ALTER TABLE citizens.accounts
    ADD COLUMN wallet_link_generation uuid NOT NULL DEFAULT gen_random_uuid();

CREATE TABLE citizens.wallet_links (
    account_id uuid NOT NULL REFERENCES citizens.accounts(id) ON DELETE CASCADE,
    profile_id text NOT NULL,
    checkpoint text NOT NULL CHECK (checkpoint ~ '^[a-f0-9]{64}$'),
    address text CHECK (address ~ '^txpi1p[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{60}$'),
    revision bigint NOT NULL CHECK (revision > 0),
    PRIMARY KEY (account_id, profile_id, checkpoint)
);

CREATE FUNCTION citizens.retire_wallet_links() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $retire$
BEGIN
    DELETE FROM citizens.wallet_links WHERE account_id = OLD.id;
    NEW.wallet_link_generation := gen_random_uuid();
    RETURN NEW;
END
$retire$;

CREATE TRIGGER retire_wallet_links
BEFORE UPDATE OF email, email_verified_at ON citizens.accounts
FOR EACH ROW
WHEN (OLD.email IS DISTINCT FROM NEW.email OR OLD.email_verified_at IS DISTINCT FROM NEW.email_verified_at)
EXECUTE FUNCTION citizens.retire_wallet_links();

REVOKE EXECUTE ON FUNCTION citizens.retire_wallet_links() FROM PUBLIC;
