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
	if err := run(ctx); err != nil {
		log.Print(err)
		os.Exit(1)
	}
}

func run(ctx context.Context) error {
	databaseURL := os.Getenv("DATABASE_URL")
	if databaseURL == "" {
		return errors.New("DATABASE_URL is required")
	}
	databaseConfig, err := pgxpool.ParseConfig(databaseURL)
	if err != nil {
		return errors.New("invalid PostgreSQL connection configuration")
	}

	listen := os.Getenv("LOTUS_CITIZENS_LISTEN")
	if listen == "" {
		listen = "127.0.0.1:8080"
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
	routes.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusNoContent)
	})
	routes.HandleFunc("GET /readyz", readiness(pool, privateSignup != nil))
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
	check := pool.Ping
	if signupEnabled {
		check = func(ctx context.Context) error {
			_, err := pool.Exec(ctx, citizensSchemaProbe)
			return err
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
		w.WriteHeader(http.StatusNoContent)
	}
}
