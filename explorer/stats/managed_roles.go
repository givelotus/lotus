package main

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// The stage and production databases deliberately share a testnet chain
// identity. Fail closed on the managed database and login identity separately
// from the chain checkpoint, including actual server identity on every pool
// connection (not just credential parsing or secret name conventions).
// Mainnet statistics live in databases of their own (lotus_stats_mainnet_stage
// and lotus_stats_mainnet_prod), so a mainnet process can never be pointed at
// a testnet database or the reverse.
type managedDatabaseIdentity struct{ database, user string }

var managedSuffixes = map[string]bool{"stage": true, "prod": true, "mainnet_stage": true, "mainnet_prod": true}

func managedDatabaseTarget(suffix, mode string) (managedDatabaseIdentity, error) {
	if suffix == "" {
		return managedDatabaseIdentity{}, nil
	}
	if !managedSuffixes[suffix] {
		return managedDatabaseIdentity{}, errors.New("STATS_MANAGED_ROLE_SUFFIX must be stage, prod, mainnet_stage or mainnet_prod")
	}
	role := ""
	switch mode {
	case "init":
		role = "owner"
	case "ingest":
		role = "chain"
	case "serve":
		role = "reader"
	case "sources-poll", "sources-poll-once", "sources-import-hardware":
		role = "sources"
	default:
		return managedDatabaseIdentity{}, errors.New("invalid managed statistics mode")
	}
	database := "lotus_stats_" + suffix
	return managedDatabaseIdentity{database, database + "_" + role}, nil
}

// managedChain keeps each managed database with its own network: the mainnet
// databases hold only the chain pinned to its genesis block, and the others
// never do. `init` rebinds a database to the chain it is given and discards
// the rows of the chain it held, so a wrong pairing must stop before it.
func managedChain(suffix string, id identity) error {
	if suffix != "" && strings.HasPrefix(suffix, "mainnet_") != (id.checkpointHeight() == 0) {
		return errors.New("mainnet statistics use STATS_MANAGED_ROLE_SUFFIX mainnet_stage or mainnet_prod, and no other network does")
	}
	return nil
}

func (target managedDatabaseIdentity) validate(database, user string) error {
	if target.database != "" && (database != target.database || user != target.user) {
		return errors.New("managed statistics database or role does not match deployment mode")
	}
	return nil
}

type databaseIdentityReader interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

func (target managedDatabaseIdentity) verify(ctx context.Context, db databaseIdentityReader) error {
	if target.database == "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	var database, user string
	if err := db.QueryRow(ctx, "SELECT current_database(), current_user").Scan(&database, &user); err != nil {
		return errors.New("could not verify managed statistics database identity")
	}
	return target.validate(database, user)
}

// A deployment DB administrator creates these roles and grants CONNECT. The
// schema owner performs only scoped grants after schema/baseline initialization,
// inside the same advisory-locked transaction. No application process creates
// logins, passwords, role memberships or cross-database privileges.
func grantManagedRoles(ctx context.Context, tx pgx.Tx, suffix string) error {
	if !managedSuffixes[suffix] {
		return errors.New("invalid managed statistics role suffix")
	}
	role := func(kind string) string { return pgx.Identifier{"lotus_stats_" + suffix + "_" + kind}.Sanitize() }
	chain, sources, reader := role("chain"), role("sources"), role("reader")
	roles := strings.Join([]string{chain, sources, reader}, ", ")
	// This dedicated schema must not retain default PUBLIC privileges or broader
	// direct table privileges on the managed logins from a prior migration.
	statements := []string{
		"REVOKE ALL ON SCHEMA lotus_stats FROM PUBLIC",
		"REVOKE ALL ON ALL TABLES IN SCHEMA lotus_stats FROM PUBLIC",
		"REVOKE ALL ON SCHEMA lotus_stats FROM " + roles,
		"REVOKE ALL ON ALL TABLES IN SCHEMA lotus_stats FROM " + roles,
		"GRANT USAGE ON SCHEMA lotus_stats TO " + roles,
		"GRANT SELECT, INSERT, UPDATE, DELETE ON lotus_stats.state, lotus_stats.blocks, lotus_stats.daily, lotus_stats.economic_hourly, lotus_stats.economic_totals TO " + chain,
		"GRANT SELECT, UPDATE ON lotus_stats.address_state TO " + chain,
		"GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON " + addressTables + " TO " + chain,
		"GRANT SELECT ON lotus_stats.state, lotus_stats.source_state, lotus_stats.source_observations, lotus_stats.source_health, lotus_stats.source_poll_events TO " + sources,
		"GRANT UPDATE ON lotus_stats.source_state, lotus_stats.source_health TO " + sources,
		"GRANT INSERT ON lotus_stats.source_observations TO " + sources,
		"GRANT UPDATE(last_verified_at) ON lotus_stats.source_observations TO " + sources,
		"GRANT INSERT, UPDATE ON lotus_stats.source_poll_events TO " + sources,
		"GRANT SELECT ON lotus_stats.state, lotus_stats.daily, lotus_stats.economic_hourly, lotus_stats.economic_totals, lotus_stats.source_state, lotus_stats.source_observations, lotus_stats.source_health TO " + reader,
		"GRANT SELECT(slot,height,timestamp_seconds,utc_hour,bits,gross_payout_atoms,subsidy_atoms,protocol_burn_atoms,output_burn_atoms,miner_atoms,staker_atoms,treasury_atoms,issued_total_atoms,protocol_burned_total_atoms,output_burned_total_atoms) ON lotus_stats.blocks TO " + reader,
		"GRANT SELECT ON lotus_stats.address_state, " + addressTables + " TO " + reader,
	}
	for i, query := range statements {
		if _, err := tx.Exec(ctx, query); err != nil {
			return fmt.Errorf("apply managed statistics permissions step %d: %w", i+1, err)
		}
	}
	return nil
}
