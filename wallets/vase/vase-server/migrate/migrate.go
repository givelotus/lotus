package main

import (
	"context"
	"log"
	"os"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"vase.givelotus.org/server/initializers"
	"vase.givelotus.org/server/storage"
)

func main() {
	if err := initializers.LoadEnvVariables(); err != nil {
		log.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	backupOnly := os.Getenv("VASE_MIGRATE_BACKUPS_ONLY") == "true"
	connect := initializers.ConnectToDB
	migrate := storage.Migrate
	if backupOnly {
		connect = initializers.ConnectToBackupDB
		migrate = func(ctx context.Context, pool *pgxpool.Pool) error {
			return storage.MigrateBackupStorageWithRuntimeRole(ctx, pool, os.Getenv("VASE_BACKUP_RUNTIME_ROLE"))
		}
	}
	pool, err := connect(ctx)
	if err != nil {
		log.Fatal(err)
	}
	defer pool.Close()
	if err := migrate(ctx, pool); err != nil {
		// Do not log database details or connection strings.
		log.Fatal("database migration failed")
	}
}
