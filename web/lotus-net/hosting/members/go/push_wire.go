package main

import (
	"context"
	"os"
	"strings"
	"time"

	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/payreq"
	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/push"
	"github.com/jackc/pgx/v5/pgxpool"
)

func pushAndPayreqHandlersFromEnvironment(pool *pgxpool.Pool, trustEdgeHeader bool) (*push.Handler, *payreq.Handler, error) {
	var (
		pushStore   push.Store
		payreqStore payreq.Store
	)
	if pool != nil {
		pushStore = push.NewPostgresStore(pool)
		payreqStore = payreq.NewPostgresStore(pool)
	} else {
		pushStore = push.NewMemoryStore()
		payreqStore = payreq.NewMemoryStore()
	}

	vapid, err := push.NewVAPIDDispatcher(push.VAPIDConfig{
		PrivateKey: os.Getenv("LOTUS_PUSH_VAPID_PRIVATE_KEY"),
		PublicKey:  os.Getenv("LOTUS_PUSH_VAPID_PUBLIC_KEY"),
		Subject:    os.Getenv("LOTUS_PUSH_VAPID_SUBJECT"),
	})
	if err != nil {
		return nil, nil, err
	}
	apns, err := push.NewAPNSDispatcher(push.APNSConfig{
		KeyPEM:   os.Getenv("APNS_KEY_PEM"),
		KeyID:    os.Getenv("APNS_KEY_ID"),
		TeamID:   os.Getenv("APNS_TEAM_ID"),
		BundleID: os.Getenv("APNS_BUNDLE_ID"),
	})
	if err != nil {
		return nil, nil, err
	}
	fcm, err := push.NewFCMDispatcher(push.FCMConfig{
		ProjectID:          os.Getenv("FCM_PROJECT_ID"),
		ServiceAccountJSON: os.Getenv("FCM_SERVICE_ACCOUNT_JSON"),
	})
	if err != nil {
		return nil, nil, err
	}
	up := push.NewUnifiedPushDispatcher(push.UnifiedPushConfig{})

	dispatcher := &push.Dispatcher{
		Store:       pushStore,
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

	pushHandler := push.NewHandler(push.HandlerConfig{
		Store:           pushStore,
		Dispatcher:      dispatcher,
		NotifyToken:     os.Getenv("LOTUS_PUSH_NOTIFY_TOKEN"),
		AllowedOrigins:  allowedOrigins,
		TrustEdgeHeader: trustEdgeHeader,
		ProtectedTopic: func(ctx context.Context, topicHash string) bool {
			has, err := payreqStore.HasTopic(ctx, topicHash, time.Now().UTC())
			return err == nil && has
		},
	})

	requireStamp := strings.EqualFold(strings.TrimSpace(os.Getenv("LOTUS_PAYREQ_REQUIRE_STAMP")), "1") ||
		strings.EqualFold(strings.TrimSpace(os.Getenv("LOTUS_PAYREQ_REQUIRE_STAMP")), "true")

	payreqHandler := payreq.NewHandler(payreq.HandlerConfig{
		Store:           payreqStore,
		Notifier:        dispatcher,
		AllowedOrigins:  allowedOrigins,
		TrustEdgeHeader: trustEdgeHeader,
		RequireStamp:    requireStamp,
	})

	return pushHandler, payreqHandler, nil
}
