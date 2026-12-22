package main

import (
	"os"
	"strings"

	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/claims"
	"github.com/jackc/pgx/v5/pgxpool"
)

func claimsHandlerFromEnvironment(pool *pgxpool.Pool, trustEdgeHeader bool) *claims.Handler {
	var store claims.Store
	if pool != nil {
		store = claims.NewPostgresStore(pool)
	} else {
		store = claims.NewMemoryStore()
	}

	allowedOrigins := []string{
		"https://wallet.lotus.net",
		"https://xpi.cash",
		"https://lotus.net",
	}
	for _, envKey := range []string{"LOTUS_CLAIMS_ALLOWED_ORIGINS", "LOTUS_PUSH_ALLOWED_ORIGINS"} {
		if extra := strings.TrimSpace(os.Getenv(envKey)); extra != "" {
			for _, item := range strings.Split(extra, ",") {
				if trimmed := strings.TrimSpace(item); trimmed != "" {
					allowedOrigins = append(allowedOrigins, trimmed)
				}
			}
		}
	}

	return claims.NewHandler(claims.HandlerConfig{
		Store:           store,
		AllowedOrigins:  allowedOrigins,
		TrustEdgeHeader: trustEdgeHeader,
	})
}
