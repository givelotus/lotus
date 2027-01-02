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
	"strings"
	"syscall"
	"time"

	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/claims"
	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/oracle"
	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/payreq"
	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/push"
	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/relay"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type serverMode string

const (
	serverModeAll     serverMode = "all"
	serverModePublic  serverMode = "public"
	serverModeAccount serverMode = "account"
	serverModeBackup  serverMode = "backup"
)

func parseServerMode(raw string) (serverMode, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "":
		if os.Getenv("VASE_BACKUP_ONLY") == "true" {
			return serverModeBackup, nil
		}
		return serverModeAll, nil
	case string(serverModeAll):
		return serverModeAll, nil
	case string(serverModePublic):
		return serverModePublic, nil
	case string(serverModeAccount):
		return serverModeAccount, nil
	case string(serverModeBackup):
		return serverModeBackup, nil
	default:
		return "", errors.New("server mode must be one of: all, public, account, backup")
	}
}

func parseRunModeArgs(args []string) (serverMode, bool, error) {
	switch {
	case len(args) == 0:
		mode, err := parseServerMode(os.Getenv("LOTUS_SERVER_MODE"))
		return mode, true, err
	case len(args) == 1 && strings.HasPrefix(args[0], "--mode="):
		mode, err := parseServerMode(strings.TrimPrefix(args[0], "--mode="))
		return mode, true, err
	case len(args) == 2 && args[0] == "--mode":
		mode, err := parseServerMode(args[1])
		return mode, true, err
	default:
		return "", false, nil
	}
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	var err error
	if mode, isRun, parseErr := parseRunModeArgs(os.Args[1:]); isRun {
		if parseErr != nil {
			err = parseErr
		} else {
			err = runWithMode(ctx, mode)
		}
	} else {
		switch {
		case len(os.Args) == 3 && os.Args[1] == "opaque-public-key":
			err = opaquePublicKey(os.Args[2])
		case len(os.Args) == 3 && os.Args[1] == "generate-opaque-setup":
			err = generateOpaqueSetup(os.Args[2])
		case len(os.Args) == 2 && os.Args[1] == "migrate":
			err = runMigrations(ctx)
		case len(os.Args) == 2 && os.Args[1] == "migrate-test-funds":
			err = runTestFundsMigration(ctx)
		case len(os.Args) == 2 && os.Args[1] == "migrate-patreon":
			err = runPatreonMigration(ctx)
		case len(os.Args) == 2 && os.Args[1] == "migrate-profile":
			err = runProfileMigration(ctx)
		case len(os.Args) == 2 && os.Args[1] == "migrate-card-orders":
			err = runCardOrdersMigration(ctx)
		case len(os.Args) == 2 && os.Args[1] == "migrate-backups":
			err = runBackupMigration(ctx)
		case len(os.Args) >= 2 && os.Args[1] == "genesis-open":
			err = runGenesisOpen(ctx, os.Args[2:])
		default:
			err = errors.New("usage: citizens [--mode=all|public|account|backup|migrate|migrate-test-funds|migrate-patreon|migrate-profile|migrate-card-orders|migrate-backups|genesis-open|generate-opaque-setup <new-file>]")
		}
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

func runBackupMigration(ctx context.Context) error {
	config, _, err := backupDatabaseConfigFromEnvironment()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return errors.New("could not initialize the backup migration pool")
	}
	defer pool.Close()
	role := os.Getenv("VASE_BACKUP_RUNTIME_ROLE")
	if role == "" {
		role = os.Getenv("LOTUS_CITIZENS_AUTH_RUNTIME_ROLE")
	}
	if err := migrateBackupStorageWithRuntimeRole(ctx, pool, role); err != nil {
		return errors.New("Vase backup schema migration failed")
	}
	return nil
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
	if err := migrateSignupWithRole(ctx, pool, os.Getenv("LOTUS_CITIZENS_AUTH_RUNTIME_ROLE")); err != nil {
		return errors.New("Citizens schema migration failed")
	}
	if err := migrateBackupStorageWithRuntimeRole(ctx, pool, os.Getenv("LOTUS_CITIZENS_AUTH_RUNTIME_ROLE")); err != nil {
		return errors.New("Citizens Vase backup schema migration failed")
	}
	for _, step := range []struct {
		name string
		sql  string
	}{
		{"wallet link networks", walletLinkNetworksMigration},
		{"Patreon", patreonLinkMigration},
		{"profile", citizenProfileMigration},
		{"card orders", cardOrdersMigration},
		{"profile v2", citizenProfileV2Migration},
		{"vase auth", vaseAuthMigration},
		{"genesis grind", genesisGrindMigration},
		{"genesis stateless shares", genesisStatelessMigration},
		{"handle binding", handleBindingMigration},
		{"login days", loginDaysMigration},
		{"login days trigger", loginDaysTriggerMigration},
		{"login days backfill", loginDaysBackfillMigration},
		{"newsletter default on", newsletterDefaultOnMigration},
		{"update posts", updatePostsMigration},
		{"campaigns", campaignsMigration},
		{"update blocks", updateBlocksMigration},
		{"account roles", accountRolesMigration},
		{"push subscriptions", push.SchemaSQL},
		{"payreq inbox", payreq.SchemaSQL},
		{"oracle samples", oracle.SchemaSQL},
		{"claim envelopes", claims.SchemaSQL},
		{"wallet relay", relay.RelayMessagesSchemaSQL},
	} {
		if _, err := pool.Exec(ctx, step.sql); err != nil {
			return errors.New("Citizens " + step.name + " schema migration failed")
		}
	}
	if runtimeRole := strings.TrimSpace(os.Getenv("LOTUS_CITIZENS_AUTH_RUNTIME_ROLE")); runtimeRole != "" {
		if !authorityRolePattern.MatchString(runtimeRole) {
			return errors.New("Citizens runtime role name is invalid")
		}
		roleIdent := pgx.Identifier{runtimeRole}.Sanitize()
		for _, tbl := range []pgx.Identifier{
			{"citizens", "profiles"},
			{"citizens", "card_orders"},
			{"citizens", "patreon_links"},
			{"citizens", "patreon_oauth_states"},
			{"citizens", "vase_auth_challenges"},
			{"citizens", "vase_identities"},
			{"citizens", "genesis_jobs"},
			{"citizens", "genesis_assignments"},
			{"citizens", "genesis_shares"},
			{"citizens", "genesis_account_hashes"},
			{"citizens", "handle_challenges"},
			{"citizens", "handle_bindings"},
			{"citizens", "login_days"},
			{"citizens", "team_accounts"},
			{"citizens", "update_posts"},
			{"citizens", "campaigns"},
			{"citizens", "campaign_deliveries"},
			{"citizens", "unsubscribe_links"},
			{"public", "push_subscriptions"},
			{"public", "push_device_locations"},
			{"public", "payreq_inbox"},
			{"public", "oracle_samples"},
			{"public", "claim_envelopes"},
			{"public", "relay_messages"},
		} {
			var exists bool
			regName := tbl[0] + "." + tbl[1]
			if err := pool.QueryRow(ctx, `SELECT to_regclass($1) IS NOT NULL`, regName).Scan(&exists); err != nil {
				return errors.New("Citizens runtime role table check failed")
			}
			if !exists {
				continue
			}
			if _, err := pool.Exec(ctx, "GRANT SELECT, INSERT, UPDATE, DELETE ON "+tbl.Sanitize()+" TO "+roleIdent); err != nil {
				return errors.New("Citizens runtime role grant failed")
			}
		}
		for _, seq := range []pgx.Identifier{
			{"citizens", "genesis_jobs_id_seq"},
			{"citizens", "genesis_assignments_id_seq"},
			{"citizens", "genesis_shares_id_seq"},
			{"public", "relay_messages_seq_seq"},
		} {
			var exists bool
			regName := seq[0] + "." + seq[1]
			if err := pool.QueryRow(ctx, `SELECT to_regclass($1) IS NOT NULL`, regName).Scan(&exists); err != nil {
				return errors.New("Citizens runtime role sequence check failed")
			}
			if !exists {
				continue
			}
			if _, err := pool.Exec(ctx, "GRANT USAGE, SELECT, UPDATE ON SEQUENCE "+seq.Sanitize()+" TO "+roleIdent); err != nil {
				return errors.New("Citizens runtime role sequence grant failed")
			}
		}
		// The server reads who has which role and can never give one.
		for _, view := range []pgx.Identifier{
			{"citizens", "genesis_best"},
			{"citizens", "account_roles"},
			{"citizens", "admins"},
		} {
			var exists bool
			regName := view[0] + "." + view[1]
			if err := pool.QueryRow(ctx, `SELECT to_regclass($1) IS NOT NULL`, regName).Scan(&exists); err != nil {
				return errors.New("Citizens runtime role view check failed")
			}
			if !exists {
				continue
			}
			if _, err := pool.Exec(ctx, "GRANT SELECT ON "+view.Sanitize()+" TO "+roleIdent); err != nil {
				return errors.New("Citizens runtime role view grant failed")
			}
		}
		if _, err := pool.Exec(ctx, "GRANT EXECUTE ON FUNCTION citizens.newsletter_blocked_reason(uuid, text), citizens.block_updates(text, text, text, timestamptz) TO "+roleIdent); err != nil {
			return errors.New("Citizens runtime role function grant failed")
		}
	}
	return nil
}

func run(ctx context.Context) error {
	mode, err := parseServerMode(os.Getenv("LOTUS_SERVER_MODE"))
	if err != nil {
		return err
	}
	return runWithMode(ctx, mode)
}

func buildPublicRoutes(ctx context.Context, trustEdgeHeader bool, vaseStaticDir string) (*http.ServeMux, error) {
	routes := http.NewServeMux()
	bouncer := pairBouncerFromEnvironment(trustEdgeHeader)
	bouncer.register(routes)
	bouncer.startCleanup(ctx)

	pushHandler, payreqHandler, err := pushAndPayreqHandlersFromEnvironment(ctx, nil, trustEdgeHeader)
	if err != nil {
		return nil, err
	}
	pushHandler.Register(routes)
	pushHandler.StartPruner(ctx)
	payreqHandler.Register(routes)
	payreqHandler.StartPruner(ctx)

	oracleHandler := oracleHandlerFromEnvironment(ctx, nil)
	oracleHandler.Register(routes)

	claimsHandler := claimsHandlerFromEnvironment(nil, trustEdgeHeader)
	claimsHandler.Register(routes)
	claimsHandler.StartPruner(ctx)

	newWellKnownConnectHandler().register(routes)

	relayServer, closeRelay, err := walletRelayServerFromEnvironment(ctx, "")
	if err != nil {
		return nil, err
	}
	relayServer.Register(routes)
	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = relayServer.Shutdown(shutdownCtx)
		closeRelay()
	}()

	var staticHandler http.Handler
	if strings.TrimSpace(vaseStaticDir) != "" {
		var err error
		staticHandler, err = newVaseStaticHandler(vaseStaticDir)
		if err != nil {
			return nil, err
		}
		routes.Handle("/", staticHandler)
	}
	registerXpiCashRoutes(routes, staticHandler, relayServer.ServeWS)

	routes.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusNoContent)
	})
	routes.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusNoContent)
	})
	routes.HandleFunc("GET /gateway-readyz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
	})
	return routes, nil
}

func runWithMode(ctx context.Context, mode serverMode) error {
	listen := os.Getenv("LOTUS_CITIZENS_LISTEN")
	if listen == "" {
		listen = "127.0.0.1:8080"
	}

	if mode == serverModePublic {
		routes, err := buildPublicRoutes(ctx, false, os.Getenv("LOTUS_VASE_STATIC_DIR"))
		if err != nil {
			return err
		}
		server := &http.Server{
			Addr: listen, Handler: routes,
			ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second,
			WriteTimeout: 10 * time.Second, IdleTimeout: 620 * time.Second, MaxHeaderBytes: 16 << 10,
		}
		result := make(chan error, 1)
		go func() { result <- server.ListenAndServe() }()
		defer server.Close()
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

	if mode == serverModeBackup {
		return runBackupOnly(ctx, listen)
	}

	databaseConfig, err := databaseConfigFromEnvironment()
	if err != nil {
		return err
	}
	hosted, err := hostedCitizensFromEnvironment()
	if err != nil {
		return err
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

	shared, err := sharedAuthFromEnvironment()
	if err != nil {
		return err
	}
	backupsEnabled := strings.ToLower(strings.TrimSpace(os.Getenv("VASE_ENABLE_BACKUPS"))) != "false"
	if shared != nil && hosted != nil && shared.rotation == nil && !backupsEnabled {
		return errors.New("shared authority requires Vase rotation service")
	}
	if shared != nil && hosted == nil && privateSignup == nil {
		return errors.New("shared authority requires an account service")
	}
	tlsCert, tlsKey := os.Getenv("LOTUS_CITIZENS_INTERNAL_TLS_CERT"), os.Getenv("LOTUS_CITIZENS_INTERNAL_TLS_KEY")
	if (tlsCert == "") != (tlsKey == "") || (shared != nil && hosted != nil && tlsCert == "") {
		return errors.New("shared authority requires qualified internal TLS")
	}
	if shared == nil && (tlsCert != "" || os.Getenv("LOTUS_CITIZENS_WALLET_ORIGIN") != "") {
		return errors.New("wallet authority setup is required")
	}
	var authority *signup
	routes := http.NewServeMux()
	if privateSignup != nil {
		privateSignup.pool = pool
		migration, cancel := context.WithTimeout(ctx, 10*time.Second)
		err = migrateSignup(migration, pool)
		if err == nil {
			err = migrateBackupStorageWithRuntimeRole(migration, pool, "")
		}
		cancel()
		if err != nil {
			return errors.New("Citizens signup schema could not be prepared")
		}
		privateSignup.register(routes)
		privateSignup.registerSessions(routes)
		privateSignup.registerGenesisGrind(routes)
		privateSignup.registerRecovery(routes, func(_ context.Context, entry outboxEntry) error {
			return writeOutbox(privateSignup.outbox, entry)
		})
		if shared != nil {
			privateSignup.authorityConfig = shared
			if err := privateSignup.configureLocalWalletOrigin(os.Getenv("LOTUS_CITIZENS_WALLET_ORIGIN")); err != nil {
				return err
			}
			privateSignup.registerHostedEnrollment(routes, func(_ context.Context, _ pgx.Tx, entry outboxEntry) (bool, error) {
				err := writeOutbox(privateSignup.outbox, entry)
				return err == nil, err
			})
			privateSignup.registerSharedAuthority(routes, shared.vaseSecret)
			if err := shared.bindSetup(ctx, pool); err != nil {
				return err
			}
			privateSignup.registerOpaque(routes, shared)
			privateSignup.registerAuthorityEmail(routes, shared, func(_ context.Context, _ pgx.Tx, e outboxEntry) (bool, error) {
				err := writeOutbox(privateSignup.outbox, e)
				return err == nil, err
			})
			authority = privateSignup
		}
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
		if shared != nil {
			walletOrigin := os.Getenv("LOTUS_CITIZENS_WALLET_ORIGIN")
			if err := hosted.edge.configureWalletOrigin(walletOrigin); err != nil {
				return err
			}
			if err := hosted.mail.configureWalletOrigin(walletOrigin); err != nil {
				return err
			}
			if err := shared.bindSetup(ctx, pool); err != nil {
				return err
			}
			hosted.sharedAuth = shared
		}
		authority = hosted.register(routes, pool)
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
	if metricsListen := os.Getenv("LOTUS_CITIZENS_METRICS_LISTEN"); metricsListen != "" && hosted != nil {
		go serveAccountMetrics(ctx, metricsListen, pool)
	}
	if passkeyRPID := os.Getenv("LOTUS_CITIZENS_PASSKEY_RP_ID"); passkeyRPID != "" {
		if shared == nil || authority == nil {
			return errors.New("passkey relying party configuration requires shared account authority")
		}
		if err := authority.registerPasskeys(routes, shared, passkeyRPID); err != nil {
			return err
		}
	}
	var backupSvc *backupService
	if mode == serverModeAll || mode == serverModeAccount {
		var closeBackup func()
		backupSvc, closeBackup, err = backupServiceFromEnvironment(ctx, pool, authority)
		if err != nil {
			return err
		}
		defer closeBackup()
		if backupSvc != nil {
			backupSvc.register(routes)
			if shared != nil && shared.rotation == nil {
				shared.rotation = &authorityRotationClient{local: backupSvc.cfg.Store}
			}
		}
	}
	pushHandler, payreqHandler, err := pushAndPayreqHandlersFromEnvironment(ctx, pool, hosted != nil)
	if err != nil {
		return err
	}
	pushHandler.Register(routes)
	pushHandler.StartPruner(ctx)
	payreqHandler.Register(routes)
	payreqHandler.StartPruner(ctx)
	oracleHandler := oracleHandlerFromEnvironment(ctx, pool)
	oracleHandler.Register(routes)
	claimsHandler := claimsHandlerFromEnvironment(pool, hosted != nil)
	claimsHandler.Register(routes)
	claimsHandler.StartPruner(ctx)
	newWellKnownConnectHandler().register(routes)

	relayServer, closeRelay, err := walletRelayServerFromEnvironment(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		return err
	}
	defer closeRelay()
	relayServer.Register(routes)

	var staticHandler http.Handler
	if mode == serverModeAll {
		bouncer := pairBouncerFromEnvironment(hosted != nil)
		bouncer.register(routes)
		bouncer.startCleanup(ctx)
		if staticDir := strings.TrimSpace(os.Getenv("LOTUS_VASE_STATIC_DIR")); staticDir != "" {
			var err error
			staticHandler, err = newVaseStaticHandler(staticDir)
			if err != nil {
				return err
			}
			routes.Handle("/", staticHandler)
		}
	}
	registerXpiCashRoutes(routes, staticHandler, relayServer.ServeWS)
	var backupReady func(context.Context) error
	if backupSvc != nil {
		backupReady = backupSvc.cfg.Ready
	}
	routes.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusNoContent)
	})
	routes.HandleFunc("GET /readyz", readinessWithChecks(pool, privateSignup != nil || hosted != nil, backupReady, http.StatusNoContent))
	routes.HandleFunc("GET /gateway-readyz", readinessWithChecks(pool, privateSignup != nil || hosted != nil, backupReady, http.StatusOK))
	var handler http.Handler = routes
	if hosted != nil && hosted.edge != nil {
		handler = hosted.edge.corsMiddleware(routes)
	}
	server := &http.Server{
		Addr: listen, Handler: handler,
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second,
		WriteTimeout: 10 * time.Second, IdleTimeout: time.Minute, MaxHeaderBytes: 16 << 10,
	}

	result := make(chan error, 2)
	var internal *http.Server
	if shared != nil && authority != nil {
		ctx, stop := context.WithCancel(ctx)
		defer stop()
		go authority.reconcileRotations(ctx, shared)
		if tlsCert != "" {
			pair, err := tls.LoadX509KeyPair(tlsCert, tlsKey)
			if err != nil {
				return errors.New("internal authority TLS configuration unavailable")
			}
			internalListen := os.Getenv("LOTUS_CITIZENS_INTERNAL_TLS_LISTEN")
			if internalListen == "" {
				internalListen = "0.0.0.0:8443"
				if privateSignup != nil {
					internalListen = "127.0.0.1:8443"
				}
			}
			if privateSignup != nil {
				host, port, err := net.SplitHostPort(internalListen)
				if err != nil || host != "127.0.0.1" || !validPort(port) {
					return errors.New("private internal TLS listener must bind loopback")
				}
			}
			internalRoutes := http.NewServeMux()
			if shared.hasVaseSecret {
				authority.registerInternalAuthority(internalRoutes, shared.vaseSecret)
			}
			if backupSvc != nil {
				backupSvc.register(internalRoutes)
			}
			if hosted != nil && hosted.edge.localQualification {
				internalRoutes.HandleFunc("GET /api/member", func(w http.ResponseWriter, r *http.Request) {
					if origins := r.Header.Values("Origin"); len(origins) != 1 || origins[0] != hosted.edge.browserOrigin.String() {
						memberUnauthorized(w)
						return
					}
					routes.ServeHTTP(w, r)
				})
			}
			internalRoutes.Handle("/api/auth/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if strings.HasPrefix(r.URL.Path, "/api/auth/") {
					routes.ServeHTTP(w, r)
					return
				}
				http.NotFound(w, r)
			}))
			internal = &http.Server{Addr: internalListen, Handler: internalRoutes, TLSConfig: &tls.Config{MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{pair}},
				ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 10 * time.Second, IdleTimeout: 620 * time.Second, MaxHeaderBytes: 16 << 10}
			go func() { result <- internal.ListenAndServeTLS("", "") }()
			defer internal.Close()
		} else if privateSignup != nil {
			// Explicit loopback+Unix-socket fixture only; production introspection is TLS-only.
			if shared.hasVaseSecret {
				authority.registerInternalAuthority(routes, shared.vaseSecret)
			}
		}
	}
	go func() { result <- server.ListenAndServe() }()
	defer server.Close()
	select {
	case err := <-result:
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = relayServer.Shutdown(shutdown)
		if internal != nil {
			if err := internal.Shutdown(shutdown); err != nil {
				return err
			}
		}
		if err := server.Shutdown(shutdown); err != nil {
			_ = server.Close()
			return err
		}
		return nil
	}
}

func buildBackupOnlyHandler(backupSvc *backupService) http.Handler {
	routes := http.NewServeMux()
	backupSvc.register(routes)
	routes.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusNoContent)
	})
	routes.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if backupSvc.cfg.Ready != nil {
			probe, cancel := context.WithTimeout(r.Context(), time.Second)
			defer cancel()
			if err := backupSvc.cfg.Ready(probe); err != nil {
				http.Error(w, "Backup storage is unavailable", http.StatusServiceUnavailable)
				return
			}
		}
		w.WriteHeader(http.StatusNoContent)
	})
	return routes
}

func runBackupOnly(ctx context.Context, listen string) error {
	if os.Getenv("VASE_ENABLE_BACKUPS") != "true" {
		return errors.New("backup-only service requires explicit enablement")
	}
	tlsCert, tlsKey := os.Getenv("VASE_BACKUP_TLS_CERT_FILE"), os.Getenv("VASE_BACKUP_TLS_KEY_FILE")
	if tlsCert == "" || tlsKey == "" {
		return errors.New("wallet backup TLS certificate and key required")
	}
	pair, err := tls.LoadX509KeyPair(tlsCert, tlsKey)
	if err != nil {
		return errors.New("invalid wallet backup TLS configuration")
	}
	backupSvc, closeBackup, err := backupServiceFromEnvironment(ctx, nil, nil)
	if err != nil {
		return err
	}
	defer closeBackup()
	if backupSvc == nil {
		return errors.New("backup-only service requires explicit enablement")
	}
	if os.Getenv("LOTUS_CITIZENS_LISTEN") == "" {
		port := os.Getenv("PORT")
		if port == "" {
			port = "8080"
		}
		host := os.Getenv("VASE_BACKUP_BIND_HOST")
		if host != "" {
			if net.ParseIP(host) == nil {
				return errors.New("invalid wallet backup bind address")
			}
			listen = net.JoinHostPort(host, port)
		} else {
			listen = ":" + port
		}
	}
	server := &http.Server{
		Addr:              listen,
		Handler:           buildBackupOnlyHandler(backupSvc),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       620 * time.Second,
		MaxHeaderBytes:    16 << 10,
		TLSConfig:         &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{pair}},
	}
	result := make(chan error, 1)
	go func() { result <- server.ListenAndServeTLS("", "") }()
	defer server.Close()
	select {
	case err := <-result:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdown); err != nil {
			_ = server.Close()
			return err
		}
		return nil
	}
}

func oracleHandlerFromEnvironment(ctx context.Context, pool *pgxpool.Pool) *oracle.Handler {
	var store oracle.Store
	if pool != nil {
		store = oracle.NewPostgresStore(pool)
	} else {
		mem := oracle.NewMemoryStore()
		_ = oracle.SeedDefaultEfficiency(ctx, mem)
		store = mem
	}
	handler := oracle.NewHandler(store)
	if strings.TrimSpace(os.Getenv("LOTUS_ORACLE_COLLECT")) == "1" {
		coinbaseURL := strings.TrimSpace(os.Getenv("LOTUS_ORACLE_COINBASE_URL"))
		if coinbaseURL == "" {
			coinbaseURL = "https://api.coinbase.com/v2/exchange-rates?currency=USD"
		}
		collector := oracle.NewCollector(store, oracle.CollectorConfig{
			CoinbaseURL:    coinbaseURL,
			LotusEnergyURL: strings.TrimSpace(os.Getenv("LOTUS_ORACLE_XPI_URL")),
		})
		collector.Start(ctx)
	}
	return handler
}

func readiness(pool *pgxpool.Pool, signupEnabled bool) http.HandlerFunc {
	return readinessWithStatus(pool, signupEnabled, http.StatusNoContent)
}

func readinessWithStatus(pool *pgxpool.Pool, signupEnabled bool, status int) http.HandlerFunc {
	return readinessWithChecks(pool, signupEnabled, nil, status)
}

func readinessWithChecks(pool *pgxpool.Pool, signupEnabled bool, extraCheck func(context.Context) error, status int) http.HandlerFunc {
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
		if extraCheck != nil {
			if err := extraCheck(probe); err != nil {
				http.Error(w, "Backup storage is unavailable", http.StatusServiceUnavailable)
				return
			}
		}
		w.WriteHeader(status)
	}
}
