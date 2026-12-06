package initializers

import (
	"context"
	"errors"
	"os"

	"github.com/jackc/pgx/v5/pgxpool"
)

func ConnectToDB(ctx context.Context) (*pgxpool.Pool, error) {
	return connect(ctx, "DB_STRING")
}

func ConnectToBackupDB(ctx context.Context) (*pgxpool.Pool, error) {
	return connect(ctx, "VASE_BACKUP_DB_STRING")
}

func connect(ctx context.Context, variable string) (*pgxpool.Pool, error) {
	dsn := os.Getenv(variable)
	if dsn == "" {
		return nil, errors.New(variable + " is required")
	}
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, errors.New("invalid database configuration")
	}
	if variable == "VASE_BACKUP_DB_STRING" {
		config.ConnConfig.RuntimeParams["search_path"] = "pg_catalog,public,pg_temp"
	}
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return nil, errors.New("invalid database configuration")
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		// Connection errors can contain credentials from a DSN; keep logs generic.
		return nil, errors.New("failed to connect to database")
	}
	return pool, nil
}
