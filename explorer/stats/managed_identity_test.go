package main

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func TestManagedDatabaseTarget(t *testing.T) {
	modes := map[string]string{"init": "owner", "ingest": "chain", "serve": "reader", "sources-poll": "sources", "sources-poll-once": "sources", "sources-import-hardware": "sources"}
	for _, suffix := range []string{"stage", "prod", "mainnet_stage", "mainnet_prod"} {
		for mode, role := range modes {
			target, err := managedDatabaseTarget(suffix, mode)
			database := "lotus_stats_" + suffix
			user := database + "_" + role
			if err != nil || target.database != database || target.user != user || target.validate(database, user) != nil {
				t.Fatalf("bad target %s/%s: %+v %v", suffix, mode, target, err)
			}
			if target.validate("lotus_stats_other", user) == nil || target.validate(database, "other_role") == nil {
				t.Fatal("cross-environment or mode database accepted")
			}
		}
	}
	if _, err := managedDatabaseTarget("staging", "init"); err == nil {
		t.Fatal("invalid managed suffix accepted")
	}
	if _, err := managedDatabaseTarget("prod", "unknown"); err == nil {
		t.Fatal("invalid managed mode accepted")
	}
	// A mainnet process can only hold a mainnet database, and no other can.
	genesis := "11"
	mainnet, testnet := identity{BlockOne: genesis, Binding: binding{Genesis: genesis}}, identity{BlockOne: "22", Binding: binding{Genesis: genesis}}
	for suffix, id := range map[string]identity{"prod": mainnet, "stage": mainnet, "mainnet_prod": testnet, "mainnet_stage": testnet} {
		if managedChain(suffix, id) == nil {
			t.Fatalf("suffix %s accepted the other network's chain", suffix)
		}
	}
	for suffix, id := range map[string]identity{"prod": testnet, "mainnet_prod": mainnet, "": mainnet} {
		if err := managedChain(suffix, id); err != nil {
			t.Fatalf("suffix %q refused its own chain: %v", suffix, err)
		}
	}
	local, err := managedDatabaseTarget("", "serve")
	if err != nil || local.validate("local_db", "local_user") != nil {
		t.Fatal("unmanaged local configuration must remain supported")
	}
}

func TestPostgresManagedDatabaseIdentity(t *testing.T) {
	pg := newTestPostgres(t)
	admin := pg.open(t, fixtureAdmin)
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	if _, err := admin.Exec(ctx, "CREATE ROLE lotus_stats_stage_reader LOGIN"); err != nil {
		t.Fatal(err)
	}
	// Separate database, same ephemeral server; stage identity must not accept
	// another database or role just because its DSN parses successfully.
	if _, err := admin.Exec(ctx, "CREATE DATABASE lotus_stats_stage"); err != nil {
		t.Fatal(err)
	}
	config, err := pgxpool.ParseConfig(pg.dsn("lotus_stats_stage_reader"))
	if err != nil {
		t.Fatal(err)
	}
	config.ConnConfig.Database = "lotus_stats_stage"
	target, _ := managedDatabaseTarget("stage", "serve")
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if err := target.verify(ctx, pool); err != nil {
		t.Fatal("valid actual identity rejected", err)
	}
	prod, _ := managedDatabaseTarget("prod", "serve")
	if err := prod.verify(ctx, pool); err == nil {
		t.Fatal("actual stage database accepted for prod")
	}
	owner, _ := managedDatabaseTarget("stage", "init")
	if err := owner.verify(ctx, pool); err == nil {
		t.Fatal("actual reader accepted for init")
	}
	// Test the real startup path also rejects a stage-looking secret that
	// actually configures the wrong database/role before any data access.
	t.Setenv("STATS_MANAGED_ROLE_SUFFIX", "prod")
	t.Setenv("STATS_DATABASE_URL", pg.dsn("lotus_stats_stage_reader"))
	upstream, _ := economicTestSource(t)
	t.Setenv("STATS_PROFILE", upstream.id.Profile)
	t.Setenv("STATS_SIGNING_CHAIN", upstream.id.Binding.ChainID)
	t.Setenv("STATS_GENESIS", upstream.id.Binding.Genesis)
	t.Setenv("STATS_INDEX_PROFILE", upstream.id.Binding.IndexProfile)
	t.Setenv("STATS_BLOCK_ONE", upstream.id.BlockOne)
	if err := run(ctx, []string{"serve"}); err == nil {
		t.Fatal("managed startup accepted wrong parsed database identity")
	}
}
