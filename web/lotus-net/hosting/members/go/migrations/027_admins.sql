-- Accounts that may open the Citizens admin area. Nothing in the code adds a
-- row: the schema owner does, by hand. Safe to run more than once.
CREATE TABLE IF NOT EXISTS citizens.admins (
    account_id uuid PRIMARY KEY REFERENCES citizens.accounts(id) ON DELETE CASCADE,
    added_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
