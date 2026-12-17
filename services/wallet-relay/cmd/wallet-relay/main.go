package main

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/givelotus/lotus/services/wallet-relay/internal/relay"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{
		Level: parseLogLevel(os.Getenv("LOG_LEVEL")),
	}))

	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	addr := ":" + port

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	var (
		broker relay.RelayBroker
		closer io.Closer
	)

	if dbURL := os.Getenv("DATABASE_URL"); dbURL != "" {
		pgBroker, err := relay.NewPostgresBroker(ctx, relay.PostgresBrokerConfig{
			DatabaseURL:    dbURL,
			ReaperInterval: 30 * time.Second,
			Logger:         logger,
		})
		if err != nil {
			logger.Error("failed to initialize postgres broker", "err", err)
			os.Exit(1)
		}
		broker = pgBroker
		closer = pgBroker
		logger.Info("initialized postgres relay broker", "shards", relay.NumNotifyShards)
	} else {
		memBroker := relay.NewMemoryBroker()
		memBroker.StartReaper(ctx, 30*time.Second)
		broker = memBroker
		closer = memBroker
		logger.Info("initialized in-memory relay broker")
	}
	defer func() {
		if closer != nil {
			_ = closer.Close()
		}
	}()

	rateLimit := parseEnvFloat("PUBLISH_RATE_LIMIT", 20)
	burst := parseEnvInt("PUBLISH_BURST", relay.MaxTopicMessages)

	relayServer, err := relay.NewServer(relay.ServerConfig{
		Broker:           broker,
		Logger:           logger,
		PingPeriod:       relay.DefaultPingPeriod,
		PongWait:         relay.DefaultPongWait,
		WriteWait:        relay.DefaultWriteWait,
		PublishRateLimit: rateLimit,
		PublishBurst:     burst,
	})
	if err != nil {
		logger.Error("failed to initialize relay server", "err", err)
		os.Exit(1)
	}

	httpServer := &http.Server{
		Addr:              addr,
		Handler:           relayServer.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		logger.Info("starting lotus-wallet-relay", "addr", addr)
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()

	select {
	case <-ctx.Done():
		logger.Info("shutdown signal received")
	case err := <-errCh:
		if err != nil {
			logger.Error("http server error", "err", err)
			os.Exit(1)
		}
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	if err := relayServer.Shutdown(shutdownCtx); err != nil {
		logger.Warn("relay websocket shutdown incomplete", "err", err)
	}
	if err := httpServer.Shutdown(shutdownCtx); err != nil {
		logger.Warn("http server shutdown incomplete", "err", err)
	}
	logger.Info("lotus-wallet-relay stopped")
}

func parseLogLevel(raw string) slog.Level {
	switch raw {
	case "debug", "DEBUG":
		return slog.LevelDebug
	case "warn", "WARN":
		return slog.LevelWarn
	case "error", "ERROR":
		return slog.LevelError
	default:
		return slog.LevelInfo
	}
}

func parseEnvFloat(key string, fallback float64) float64 {
	raw := os.Getenv(key)
	if raw == "" {
		return fallback
	}
	v, err := strconv.ParseFloat(raw, 64)
	if err != nil || v < 0 {
		return fallback
	}
	return v
}

func parseEnvInt(key string, fallback int) int {
	raw := os.Getenv(key)
	if raw == "" {
		return fallback
	}
	v, err := strconv.Atoi(raw)
	if err != nil || v < 0 {
		return fallback
	}
	return v
}
