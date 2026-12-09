package main

import (
	"os"
	"strings"

	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/push"
	"github.com/jackc/pgx/v5/pgxpool"
)

func pushHandlerFromEnvironment(pool *pgxpool.Pool, trustEdgeHeader bool) (*push.Handler, error) {
	var store push.Store
	if pool != nil {
		store = push.NewPostgresStore(pool)
	} else {
		store = push.NewMemoryStore()
	}

	vapid, err := push.NewVAPIDDispatcher(push.VAPIDConfig{
		PrivateKey: os.Getenv("LOTUS_PUSH_VAPID_PRIVATE_KEY"),
		PublicKey:  os.Getenv("LOTUS_PUSH_VAPID_PUBLIC_KEY"),
		Subject:    os.Getenv("LOTUS_PUSH_VAPID_SUBJECT"),
	})
	if err != nil {
		return nil, err
	}
	apns, err := push.NewAPNSDispatcher(push.APNSConfig{
		KeyPEM:   os.Getenv("APNS_KEY_PEM"),
		KeyID:    os.Getenv("APNS_KEY_ID"),
		TeamID:   os.Getenv("APNS_TEAM_ID"),
		BundleID: os.Getenv("APNS_BUNDLE_ID"),
	})
	if err != nil {
		return nil, err
	}
	fcm, err := push.NewFCMDispatcher(push.FCMConfig{
		ProjectID:          os.Getenv("FCM_PROJECT_ID"),
		ServiceAccountJSON: os.Getenv("FCM_SERVICE_ACCOUNT_JSON"),
	})
	if err != nil {
		return nil, err
	}
	up := push.NewUnifiedPushDispatcher(push.UnifiedPushConfig{})

	dispatcher := &push.Dispatcher{
		Store:       store,
		VAPID:       vapid,
		APNS:        apns,
		FCM:         fcm,
		UnifiedPush: up,
	}

	allowedOrigins := []string{"https://wallet.lotus.net", "https://lotus.net"}
	if extra := strings.TrimSpace(os.Getenv("LOTUS_PUSH_ALLOWED_ORIGINS")); extra != "" {
		for _, item := range strings.Split(extra, ",") {
			if trimmed := strings.TrimSpace(item); trimmed != "" {
				allowedOrigins = append(allowedOrigins, trimmed)
			}
		}
	}

	return push.NewHandler(push.HandlerConfig{
		Store:           store,
		Dispatcher:      dispatcher,
		NotifyToken:     os.Getenv("LOTUS_PUSH_NOTIFY_TOKEN"),
		AllowedOrigins:  allowedOrigins,
		TrustEdgeHeader: trustEdgeHeader,
	}), nil
}
