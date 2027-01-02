package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1:]); err != nil {
		log.Fatal(err)
	}
}

func run(ctx context.Context, args []string) error {
	if len(args) > 0 && args[0] == "web" {
		return runWeb(ctx, args[1:])
	}
	if len(args) == 0 || (args[0] == "sources-import-hardware" && len(args) != 3) || (args[0] != "sources-import-hardware" && (len(args) != 1 || (args[0] != "init" && args[0] != "ingest" && args[0] != "serve" && args[0] != "sources-poll" && args[0] != "sources-poll-once"))) {
		return errors.New("usage: stats {web [flags]|init|ingest|serve|sources-poll|sources-poll-once|sources-import-hardware manifest.json evidence}")
	}
	id, err := statsIdentityFromEnv(os.Getenv, embeddedWebUI())
	if err != nil {
		return err
	}
	if id.Binding.IndexProfile == "" && id.checkpointHeight() == 0 && hashPattern.MatchString(id.Binding.Genesis) {
		base, err := parseSource(os.Getenv("STATS_CHRONIK_ORIGIN"))
		if err != nil {
			return err
		}
		if id.Binding.IndexProfile, err = awaitNodeIndexProfile(ctx, sourceClient(), base.JoinPath("status"), id.Binding); err != nil {
			return err
		}
	}
	if !id.valid() {
		return errors.New("set STATS_PROFILE, STATS_SIGNING_CHAIN, STATS_GENESIS, STATS_INDEX_PROFILE and STATS_BLOCK_ONE (mainnet: STATS_BLOCK_ONE unset, STATS_INDEX_PROFILE optional)")
	}
	hashOrder, err := resolveStatsHashOrder(id.Profile, os.Getenv, embeddedWebUI())
	if err != nil {
		return err
	}
	dsn := os.Getenv("STATS_DATABASE_URL")
	if dsn == "" {
		return errors.New("set STATS_DATABASE_URL")
	}
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return errors.New("invalid STATS_DATABASE_URL")
	}
	suffix := os.Getenv("STATS_MANAGED_ROLE_SUFFIX")
	target, err := managedDatabaseTarget(suffix, args[0])
	if err != nil {
		return err
	}
	if err := managedChain(suffix, id); err != nil {
		return err
	}
	if err := target.validate(config.ConnConfig.Database, config.ConnConfig.User); err != nil {
		return err
	}
	if suffix != "" {
		config.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error { return target.verify(ctx, conn) }
	}
	config.MaxConns = 4
	config.ConnConfig.ConnectTimeout = 3 * time.Second
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		if suffix != "" {
			return errors.New("could not configure managed statistics database connection")
		}
		return err
	}
	defer pool.Close()
	if suffix != "" {
		verifyCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		err := pool.Ping(verifyCtx) // Opens a new connection and runs the identity fence.
		cancel()
		if err != nil {
			return errors.New("managed statistics database identity verification failed")
		}
	}
	db := store{db: pool, id: id, hashOrder: hashOrder}
	switch args[0] {
	case "init":
		// Emptying a database after a chain reset can outlast a plain migration.
		ctx, cancel := context.WithTimeout(ctx, time.Minute)
		defer cancel()
		return db.initProving(ctx, suffix, func(ctx context.Context) error {
			base, err := parseSource(os.Getenv("STATS_CHRONIK_ORIGIN"))
			if err != nil {
				return err
			}
			_, err = source{base: base, http: sourceClient(), id: id, hashOrder: hashOrder}.open(ctx)
			return err
		})
	case "sources-poll", "sources-poll-once":
		return runSourcePollLoop(ctx, db, args[0] == "sources-poll-once")
	case "sources-import-hardware":
		ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
		return runHardwareImport(ctx, db, args[1], args[2])
	case "ingest":
		base, err := parseSource(os.Getenv("STATS_CHRONIK_ORIGIN"))
		if err != nil {
			return err
		}
		upstream := source{base: base, http: sourceClient(), id: id, hashOrder: hashOrder}
		if listen := os.Getenv("STATS_METRICS_LISTEN"); listen != "" {
			if err := serveAddressMetrics(ctx, listen, db); err != nil {
				return err
			}
		}
		// On its own, so that reading a large block never delays the statistics.
		count := newAddressCount(db, upstream)
		go func() {
			poll := time.NewTicker(10 * time.Second)
			defer poll.Stop()
			for {
				if err := count.follow(ctx); err != nil && ctx.Err() == nil {
					log.Printf("addresses: %v", err)
				}
				select {
				case <-ctx.Done():
					return
				case <-poll.C:
				}
			}
		}()
		poll := time.NewTicker(10 * time.Second)
		defer poll.Stop()
		for {
			batch, cancel := context.WithTimeout(ctx, 20*time.Second)
			err := reconcile(batch, db, upstream)
			cancel()
			if err != nil && !errors.Is(err, errOtherWriter) {
				log.Printf("reconcile: %v", err)
			}
			if err == nil {
				batch, cancel := context.WithTimeout(ctx, 8*time.Second)
				err := backfillSupply(batch, db, upstream)
				cancel()
				if err != nil {
					log.Printf("supply: %v", err)
				}
			}
			select {
			case <-ctx.Done():
				return nil
			case <-poll.C:
			}
		}
	default:
		return serve(ctx, db)
	}
}

func parseSource(value string) (*url.URL, error) {
	u, err := url.Parse(value)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" ||
		(u.Path != "" && u.Path != "/") || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return nil, errors.New("set STATS_CHRONIK_ORIGIN to the HTTP(S) origin of one native Chronik instance")
	}
	return u, nil
}

func sourceClient() *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	return &http.Client{
		Transport: transport,
		Timeout:   5 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

func serve(ctx context.Context, db store) error {
	addr := os.Getenv("STATS_HTTP_ADDR")
	if addr == "" {
		addr = "127.0.0.1:8091"
	}
	host, port, err := net.SplitHostPort(addr)
	n, portErr := strconv.ParseUint(port, 10, 16)
	if err != nil || !net.ParseIP(host).IsLoopback() || portErr != nil {
		return errors.New("STATS_HTTP_ADDR must be a loopback IP address and numeric port")
	}
	listener, err := net.Listen("tcp", net.JoinHostPort(host, strconv.FormatUint(n, 10)))
	if err != nil {
		return err
	}
	server := &http.Server{Handler: db.handler(), ReadHeaderTimeout: 3 * time.Second,
		ReadTimeout: 5 * time.Second, WriteTimeout: 8 * time.Second, IdleTimeout: 620 * time.Second, MaxHeaderBytes: 8 << 10}
	serverErr := make(chan error, 1)
	go func() { serverErr <- server.Serve(listener) }()
	log.Printf("statistics API listening at %s", listener.Addr())
	select {
	case err := <-serverErr:
		return fmt.Errorf("HTTP service: %w", err)
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return server.Shutdown(shutdown)
	}
}
