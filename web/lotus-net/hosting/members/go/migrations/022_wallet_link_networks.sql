-- A member can save a receiving address on Lotus mainnet as well as on the
-- testnet. Rows are already keyed by network profile and chain, so a mainnet
-- address is a new row beside the member's testnet one; only the address
-- check has to admit the mainnet prefix. Safe to run more than once.
ALTER TABLE citizens.wallet_links DROP CONSTRAINT IF EXISTS wallet_links_address_check;
ALTER TABLE citizens.wallet_links ADD CONSTRAINT wallet_links_address_check
    CHECK (address ~ '^(xpi|txpi)1p[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{60}$');
