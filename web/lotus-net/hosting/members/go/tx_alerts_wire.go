package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"strings"

	"github.com/givelotus/lotus/sdk/go/address"
	"github.com/givelotus/lotus/sdk/go/chronik"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/payreq"
	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/push"
	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/txalerts"
	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/vasehandles"
)

// txAlertsFromEnvironment starts transaction alerts for each network that has a
// Chronik URL and returns the registration the inbox routes use. With no
// Chronik URL the feature is off and the routes are not mounted.
func txAlertsFromEnvironment(ctx context.Context, pool *pgxpool.Pool, inbox payreq.Store, dispatcher *push.Dispatcher) payreq.AddressAlerts {
	urls := map[address.Network]string{
		address.Mainnet: strings.TrimSpace(os.Getenv("LOTUS_TX_ALERTS_CHRONIK_URL")),
		address.Testnet: strings.TrimSpace(os.Getenv("LOTUS_TX_ALERTS_TESTNET_CHRONIK_URL")),
	}
	var networks []address.Network
	for _, network := range []address.Network{address.Mainnet, address.Testnet} {
		if urls[network] != "" {
			networks = append(networks, network)
		}
	}
	if len(networks) == 0 {
		log.Print("transaction alerts are off: no Chronik URL is set")
		return nil
	}
	if dispatcher.VAPID == nil && dispatcher.APNS == nil && dispatcher.FCM == nil {
		log.Print("transaction alerts: no push credential is set; alerts wait in the wallet's inbox until it next opens")
	}
	var store txalerts.Store = txalerts.NewMemoryStore()
	if pool != nil {
		store = txalerts.NewPostgresStore(pool)
	}
	for _, network := range networks {
		watcher := &txalerts.Watcher{Store: store, Network: network, Chronik: chronik.NewClient(urls[network])}
		go watcher.Run(ctx)
	}
	deliverer := &txalerts.Deliverer{Store: store, Inbox: inbox, Notifier: dispatcher}
	go deliverer.Run(ctx)
	return txalerts.Registrar{Store: store, Networks: networks}
}

// registerVaseHandles mounts the Vase signed @handle directory.
func registerVaseHandles(routes *http.ServeMux, pool *pgxpool.Pool, trustEdgeHeader bool) {
	var store vasehandles.HandleStore = vasehandles.NewMemoryStore()
	if pool != nil {
		store = vasehandles.NewPostgresStore(pool)
	}
	visitor := &pairBouncer{cfg: pairBouncerConfig{TrustClientIPHeader: trustEdgeHeader}}
	vasehandles.Register(routes, vasehandles.Config{Store: store, ClientIP: visitor.clientIP})
}
