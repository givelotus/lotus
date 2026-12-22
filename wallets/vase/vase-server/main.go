package main

import (
	"context"
	"crypto/tls"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/givelotus/lotus/sdk/go/address"
	"github.com/givelotus/lotus/sdk/go/chronik"

	"vase.lotus.net/server/initializers"
	"vase.lotus.net/server/notifications"
	"vase.lotus.net/server/server"
	"vase.lotus.net/server/storage"
)

func openStore(ctx context.Context) (storage.Store, func(), error) {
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

// startPushAlerts starts one watcher per network that has a Chronik URL and
// returns those networks. Push alerts need no switch to turn them on: they run
// whenever the server can reach a node and holds the push service credential.
// Without the credential the server still takes registrations and sends nothing.
func startPushAlerts(ctx context.Context, store storage.PushAlertStore) ([]address.Network, func()) {
	urls := map[address.Network]string{
		address.Mainnet: os.Getenv("VASE_CHRONIK_URL"),
		address.Testnet: os.Getenv("VASE_CHRONIK_TESTNET_URL"),
	}
	var networks []address.Network
	for _, network := range []address.Network{address.Mainnet, address.Testnet} {
		if urls[network] != "" {
			networks = append(networks, network)
		}
	}
	token := os.Getenv("VASE_PUSH_NOTIFY_TOKEN")
	switch {
	case len(networks) == 0:
		log.Print("push alerts are off: no Chronik URL is set")
		return nil, func() {}
	case token == "":
		log.Print("push alerts are not being sent: VASE_PUSH_NOTIFY_TOKEN is not set")
		return networks, func() {}
	}
	origin := os.Getenv("VASE_PUSH_ORIGIN")
	if origin == "" {
		origin = "https://lotus.net"
	}
	ctx, cancel := context.WithCancel(ctx)
	var workers sync.WaitGroup
	for _, network := range networks {
		watcher := &notifications.Watcher{
			Store:   store,
			Sender:  notifications.PushService{Origin: origin, Token: token},
			Network: network,
			Chronik: chronik.NewClient(urls[network]),
		}
		workers.Go(func() { watcher.Run(ctx) })
	}
	return networks, func() { cancel(); workers.Wait() }
}

func run(ctx context.Context) error {
	if err := initializers.LoadEnvVariables(); err != nil {
		return err
	}
	backupOnly := os.Getenv("VASE_BACKUP_ONLY") == "true"
	enableBackup := os.Getenv("VASE_ENABLE_BACKUPS") == "true"
	if backupOnly && !enableBackup {
		return errors.New("backup-only service requires explicit enablement")
	}
	var store storage.Store
	var alertNetworks []address.Network
	if !backupOnly {
		var closeStore func()
		var err error
		store, closeStore, err = openStore(ctx)
		if err != nil {
			return err
		}
		defer closeStore()
		var stopAlerts func()
		alertNetworks, stopAlerts = startPushAlerts(ctx, store)
		defer stopAlerts()
	}
	var backup *server.BackupService
	var tlsCert, tlsKey string
	if enableBackup {
		tlsCert, tlsKey = os.Getenv("VASE_BACKUP_TLS_CERT_FILE"), os.Getenv("VASE_BACKUP_TLS_KEY_FILE")
		if tlsCert == "" || tlsKey == "" {
			return errors.New("wallet backup TLS certificate and key required")
		}
		if _, err := tls.LoadX509KeyPair(tlsCert, tlsKey); err != nil {
			return errors.New("invalid wallet backup TLS configuration")
		}
		startup, cancel := context.WithTimeout(ctx, 5*time.Second)
		pool, err := initializers.ConnectToBackupDB(startup)
		if err != nil {
			cancel()
			return err
		}
		defer pool.Close()
		backupStore := storage.NewPostgresBackupStore(pool)
		if err := backupStore.Ready(startup); err != nil {
			cancel()
			return err
		}
		cancel()
		profiles, err := server.ParseBackupProfiles(os.Getenv("VASE_BACKUP_PROFILES_JSON"))
		if err != nil {
			return err
		}
		auth, err := server.NewHTTPBackupAuthorizer(os.Getenv("VASE_ACCOUNT_AUTH_INTROSPECT_URL"), os.Getenv("VASE_ACCOUNT_AUTH_SERVICE_TOKEN"), os.Getenv("VASE_ACCOUNT_AUTH_CA_FILE"))
		if err != nil {
			return err
		}
		rotationToken := os.Getenv("VASE_ROTATION_SERVICE_TOKEN")
		if rotationToken == "" {
			return errors.New("wallet backup credential rotation service token required")
		}
		backup, err = server.NewBackupService(server.BackupConfig{Store: backupStore, Auth: auth, Profiles: profiles, Ready: backupStore.Ready, RotationServiceToken: rotationToken})
		if err != nil {
			return err
		}
	}

	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	addr := ":" + port
	if enableBackup {
		host := os.Getenv("VASE_BACKUP_BIND_HOST")
		if host != "" {
			if net.ParseIP(host) == nil {
				return errors.New("invalid wallet backup bind address")
			}
			addr = net.JoinHostPort(host, port)
		}
	}
	httpServer := &http.Server{
		Addr: addr,
		Handler: server.NewRouter(server.Config{
			Store: store, Backup: backup, BackupOnly: backupOnly,
			PushAlerts: store, PushAlertNetworks: alertNetworks,
		}),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       60 * time.Second,
		TLSConfig:         &tls.Config{MinVersion: tls.VersionTLS12},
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
	var err error
	if enableBackup {
		err = httpServer.ListenAndServeTLS(tlsCert, tlsKey)
	} else {
		err = httpServer.ListenAndServe()
	}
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
