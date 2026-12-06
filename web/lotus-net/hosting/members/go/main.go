package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	var err error
	switch {
	case len(os.Args) == 1:
		err = run(ctx)
	case len(os.Args) == 2 && os.Args[1] == "migrate":
		err = runMigrations(ctx)
	case len(os.Args) == 2 && os.Args[1] == "migrate-test-funds":
		err = runTestFundsMigration(ctx)
	case len(os.Args) == 2 && os.Args[1] == "migrate-patreon":
		err = runPatreonMigration(ctx)
	case len(os.Args) == 2 && os.Args[1] == "reconcile-newsletter":
		err = runNewsletterWorker(ctx)
	default:
		err = errors.New("usage: citizens [migrate|migrate-test-funds|migrate-patreon|reconcile-newsletter]")
	}
	if err != nil {
		log.Print(err)
		os.Exit(1)
	}
}

func databaseConfigFromEnvironment() (*pgxpool.Config, error) {
	databaseURL := os.Getenv("DATABASE_URL")
	if databaseURL == "" {
		return nil, errors.New("DATABASE_URL is required")
	}
	config, err := pgxpool.ParseConfig(databaseURL)
	if err != nil {
		return nil, errors.New("invalid PostgreSQL connection configuration")
	}
	return config, nil
}

func runMigrations(ctx context.Context) error {
	config, err := databaseConfigFromEnvironment()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return errors.New("could not initialize the PostgreSQL migration pool")
	}
	defer pool.Close()
	if err := migrateSignup(ctx, pool); err != nil {
		return errors.New("Citizens schema migration failed")
	}
	return nil
}

// Keep control traffic within the existing connection budget.
func miningPoolConfig(config *pgxpool.Config) (*pgxpool.Config, error) {
	if config.MaxConns < 2 {
		return nil, errors.New("Citizens mining requires at least two PostgreSQL connections")
	}
	control := config.Copy()
	control.MaxConns, control.MinConns, control.MinIdleConns = 1, 0, 0
	config.MaxConns--
	config.MinConns = min(config.MinConns, config.MaxConns)
	config.MinIdleConns = min(config.MinIdleConns, config.MaxConns)
	return control, nil
}

func run(ctx context.Context) error {
	databaseConfig, err := databaseConfigFromEnvironment()
	if err != nil {
		return err
	}

	listen := os.Getenv("LOTUS_CITIZENS_LISTEN")
	if listen == "" {
		listen = "127.0.0.1:8080"
	}
	hosted, err := hostedCitizensFromEnvironment()
	if err != nil {
		return err
	}
	var miningControl *pgxpool.Pool
	if hosted != nil && hosted.miningWorker != nil {
		control, err := miningPoolConfig(databaseConfig)
		if err != nil {
			return err
		}
		miningControl, err = pgxpool.NewWithConfig(ctx, control)
		if err != nil {
			return errors.New("could not initialize the PostgreSQL mining control pool")
		}
		defer miningControl.Close()
	}
	var privateSignup *signup
	switch os.Getenv("LOTUS_CITIZENS_PRIVATE_SIGNUP") {
	case "", "0":
	case "1":
		privateSignup, err = openSignup(databaseConfig, listen, os.Getenv("LOTUS_CITIZENS_ORIGIN"), os.Getenv("LOTUS_CITIZENS_OUTBOX"))
		if err != nil {
			return err
		}
		defer privateSignup.outbox.Close()
	default:
		return errors.New("LOTUS_CITIZENS_PRIVATE_SIGNUP must be 0 or 1")
	}
	pool, err := pgxpool.NewWithConfig(ctx, databaseConfig)
	if err != nil {
		return errors.New("could not initialize the PostgreSQL pool")
	}
	defer pool.Close()

	routes := http.NewServeMux()
	if privateSignup != nil {
		privateSignup.pool = pool
		migration, cancel := context.WithTimeout(ctx, 10*time.Second)
		err = migrateSignup(migration, pool)
		cancel()
		if err != nil {
			return errors.New("Citizens signup schema could not be prepared")
		}
		privateSignup.register(routes)
		privateSignup.registerSessions(routes)
		privateSignup.registerRecovery(routes, func(_ context.Context, entry outboxEntry) error {
			return writeOutbox(privateSignup.outbox, entry)
		})
	}
	if hosted != nil {
		probe, cancel := context.WithTimeout(ctx, 10*time.Second)
		err = preparedCitizensSchema(probe, pool)
		cancel()
		if err != nil {
			return errors.New("Citizens hosted auth requires the prepared schema")
		}
		if hosted.testFundsEnabled {
			probe, cancel := context.WithTimeout(ctx, 5*time.Second)
			err = preparedTestFundsSchema(probe, pool)
			cancel()
			if err != nil {
				return err
			}
		}
		hosted.register(routes, pool, miningControl)
		worker, stop := context.WithCancel(ctx)
		done := make(chan struct{})
		go func() {
			defer close(done)
			hosted.deliver(worker, pool)
		}()
		defer func() {
			stop()
			<-done
		}()
	}
	routes.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusNoContent)
	})
	routes.HandleFunc("GET /readyz", readiness(pool, privateSignup != nil || hosted != nil))
	routes.HandleFunc("GET /gateway-readyz", readinessWithStatus(pool, privateSignup != nil || hosted != nil, http.StatusOK))
	server := &http.Server{
		Addr: listen, Handler: routes,
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second,
		WriteTimeout: 10 * time.Second, IdleTimeout: time.Minute, MaxHeaderBytes: 16 << 10,
	}

	result := make(chan error, 1)
	go func() { result <- server.ListenAndServe() }()
	select {
	case err := <-result:
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdown); err != nil {
			_ = server.Close()
			return err
		}
		return nil
	}
}

func readiness(pool *pgxpool.Pool, signupEnabled bool) http.HandlerFunc {
	return readinessWithStatus(pool, signupEnabled, http.StatusNoContent)
}

func readinessWithStatus(pool *pgxpool.Pool, signupEnabled bool, status int) http.HandlerFunc {
	check := pool.Ping
	if signupEnabled {
		check = func(ctx context.Context) error {
			return preparedCitizensSchema(ctx, pool)
		}
	}
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		probe, cancel := context.WithTimeout(r.Context(), time.Second)
		defer cancel()
		if err := check(probe); err != nil {
			http.Error(w, "PostgreSQL is unavailable", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(status)
	}
}
