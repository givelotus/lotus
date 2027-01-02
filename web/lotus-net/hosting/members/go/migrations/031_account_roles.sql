-- Which roles an account has. An account without a row is a citizen. What a
-- role may do is in admin.go. Nothing in the code adds a row: the schema owner
-- does, by hand.
--
-- This takes over from the table citizens.admins. Its rows and its readers are
-- carried over in one step. A view of that name stays for the previous version
-- of the server, which reads it during a rollout and after going back. Remove
-- the view once that version is no longer one to go back to.
-- Safe to run more than once.
DO $$
DECLARE
    readers text;
BEGIN
    -- The running server reads accounts, then admins. Locking in the same order
    -- avoids a deadlock. Later deploys have nothing to move and skip this.
    IF EXISTS (SELECT FROM pg_class WHERE oid = to_regclass('citizens.admins') AND relkind = 'r') THEN
        LOCK TABLE citizens.accounts IN ACCESS EXCLUSIVE MODE;
    END IF;
    CREATE TABLE IF NOT EXISTS citizens.account_roles (
        account_id uuid NOT NULL REFERENCES citizens.accounts(id) ON DELETE CASCADE,
        role text NOT NULL,
        added_at timestamptz NOT NULL DEFAULT statement_timestamp(),
        PRIMARY KEY (account_id, role)
    );
    IF EXISTS (SELECT FROM pg_class WHERE oid = to_regclass('citizens.admins') AND relkind = 'r') THEN
        LOCK TABLE citizens.admins IN ACCESS EXCLUSIVE MODE;
        INSERT INTO citizens.account_roles (account_id, role, added_at)
            SELECT account_id, 'admin', added_at FROM citizens.admins ON CONFLICT DO NOTHING;
        SELECT string_agg(grantee::regrole::text, ', ') INTO readers
            FROM pg_class, aclexplode(relacl)
            WHERE oid = 'citizens.admins'::regclass AND privilege_type = 'SELECT' AND grantee <> 0;
        DROP TABLE citizens.admins;
    END IF;
    IF to_regclass('citizens.admins') IS NULL THEN
        CREATE VIEW citizens.admins AS
            SELECT account_id, added_at FROM citizens.account_roles WHERE role = 'admin';
    END IF;
    IF readers IS NOT NULL THEN
        EXECUTE 'GRANT SELECT ON citizens.admins, citizens.account_roles TO ' || readers;
    END IF;
END $$;
