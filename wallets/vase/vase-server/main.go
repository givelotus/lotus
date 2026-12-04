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

	"vase.givelotus.org/server/initializers"
	"vase.givelotus.org/server/server"
	"vase.givelotus.org/server/storage"
)

func openStore(ctx context.Context) (storage.HandleStore, func(), error) {
	if os.Getenv("STORAGE_BACKEND") == "memory" {
		return storage.NewMemoryStore(), func() {}, nil
	}
	startup, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	pool, err := initializers.ConnectToDB(startup)
	if err != nil {
		return nil, nil, err
	}
	return storage.NewPostgresStore(pool), pool.Close, nil
}

func run(ctx context.Context) error {
	if err := initializers.LoadEnvVariables(); err != nil {
		return err
	}
	store, closeStore, err := openStore(ctx)
	if err != nil {
		return err
	}
	defer closeStore()

	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	httpServer := &http.Server{
		Addr: ":" + port,
		Handler: server.NewRouter(server.Config{
			Store: store,
		}),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	finished := make(chan struct{})
	shutdown := make(chan error, 1)
	go func() {
		select {
		case <-ctx.Done():
			grace, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			shutdown <- httpServer.Shutdown(grace)
		case <-finished:
		}
	}()
	err = httpServer.ListenAndServe()
	close(finished)
	if errors.Is(err, http.ErrServerClosed) {
		if err := <-shutdown; err != nil {
			_ = httpServer.Close()
			return errors.New("HTTP shutdown failed")
		}
		return nil
	}
	return errors.New("HTTP server failed to listen")
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx); err != nil {
		log.Fatal(err)
	}
}
