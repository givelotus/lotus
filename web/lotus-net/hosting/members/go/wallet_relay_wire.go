package main

import (
	"context"
	"io"
	"log/slog"
	"os"
	"strconv"
	"time"

	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/relay"
)

func walletRelayServerFromEnvironment(ctx context.Context, databaseURL string) (*relay.Server, func(), error) {
	logger := slog.Default()

	var (
		broker relay.RelayBroker
		closer io.Closer
	)
	if databaseURL != "" {
		pgBroker, err := relay.NewPostgresBroker(ctx, relay.PostgresBrokerConfig{
			DatabaseURL:    databaseURL,
			ReaperInterval: 30 * time.Second,
			Logger:         logger,
		})
		if err != nil {
			return nil, nil, err
		}
		broker = pgBroker
		closer = pgBroker
	} else {
		memBroker := relay.NewMemoryBroker()
		memBroker.StartReaper(ctx, 30*time.Second)
		broker = memBroker
		closer = memBroker
	}

	rateLimit := parseRelayEnvFloat("PUBLISH_RATE_LIMIT", 20)
	burst := parseRelayEnvInt("PUBLISH_BURST", relay.MaxTopicMessages)

	srv, err := relay.NewServer(relay.ServerConfig{
		Broker:           broker,
		Logger:           logger,
		PingPeriod:       relay.DefaultPingPeriod,
		PongWait:         relay.DefaultPongWait,
		WriteWait:        relay.DefaultWriteWait,
		PublishRateLimit: rateLimit,
		PublishBurst:     burst,
	})
	if err != nil {
		if closer != nil {
			_ = closer.Close()
		}
		return nil, nil, err
	}

	cleanup := func() {
		if closer != nil {
			_ = closer.Close()
		}
	}
	return srv, cleanup, nil
}

func parseRelayEnvFloat(key string, fallback float64) float64 {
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

func parseRelayEnvInt(key string, fallback int) int {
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
