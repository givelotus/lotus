package main

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
)

// A deployment DB administrator creates these roles and grants CONNECT. The
// schema owner performs only scoped grants after schema/baseline initialization,
// inside the same advisory-locked transaction. No application process creates
// logins, passwords, role memberships or cross-database privileges.
func grantManagedRoles(ctx context.Context, tx pgx.Tx, suffix string) error {
	if suffix != "stage" && suffix != "prod" {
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
		"GRANT SELECT ON lotus_stats.state, lotus_stats.source_state, lotus_stats.source_observations, lotus_stats.source_health, lotus_stats.source_poll_events TO " + sources,
		"GRANT UPDATE ON lotus_stats.source_state, lotus_stats.source_health TO " + sources,
		"GRANT INSERT ON lotus_stats.source_observations TO " + sources,
		"GRANT UPDATE(last_verified_at) ON lotus_stats.source_observations TO " + sources,
		"GRANT INSERT, UPDATE ON lotus_stats.source_poll_events TO " + sources,
		"GRANT SELECT ON lotus_stats.state, lotus_stats.daily, lotus_stats.economic_hourly, lotus_stats.economic_totals, lotus_stats.source_state, lotus_stats.source_observations, lotus_stats.source_health TO " + reader,
		"GRANT SELECT(slot,timestamp_seconds) ON lotus_stats.blocks TO " + reader,
	}
	for i, query := range statements {
		if _, err := tx.Exec(ctx, query); err != nil {
			return fmt.Errorf("apply managed statistics permissions step %d: %w", i+1, err)
		}
	}
	return nil
}
