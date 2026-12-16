package main

import (
	"context"
	"fmt"
	"mime"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// TestGenesisDryRunServer runs a local HTTP server combining the real
// genesisGrindService (with an in-memory store seeded from exact
// mainnet_genesis_work output) and the built Nuxt static files for
// browser-genesis-test.mjs. It is skipped unless LOTUS_GENESIS_DRYRUN_SERVER=1.
func TestGenesisDryRunServer(t *testing.T) {
	if os.Getenv("LOTUS_GENESIS_DRYRUN_SERVER") != "1" {
		t.Skip("set LOTUS_GENESIS_DRYRUN_SERVER=1 to run the local genesis browser test server")
	}

	staticDir := strings.TrimSpace(os.Getenv("LOTUS_GENESIS_STATIC_DIR"))
	if staticDir == "" {
		staticDir = filepath.Clean("../../../.output/public")
	}
	if _, err := os.Stat(filepath.Join(staticDir, "citizens", "start-lotus", "index.html")); err != nil {
		t.Fatalf("built /citizens/start-lotus/index.html not found under %s: %v", staticDir, err)
	}

	zeroBits := 10
	if raw := strings.TrimSpace(os.Getenv("LOTUS_GENESIS_ZERO_BITS")); raw != "" {
		parsedBits, err := strconv.Atoi(raw)
		if err != nil || parsedBits < 1 || parsedBits > 32 {
			t.Fatalf("invalid LOTUS_GENESIS_ZERO_BITS %q", raw)
		}
		zeroBits = parsedBits
	}

	opToken := strings.TrimSpace(os.Getenv("LOTUS_GENESIS_OPERATOR_TOKEN"))
	if opToken == "" {
		opToken = "dry-run-operator-token-xyz"
	}

	parsed, err := parseMainnetGenesisWork(exactMainnetGenesisWorkOutput)
	if err != nil {
		t.Fatalf("parseMainnetGenesisWork: %v", err)
	}
	if err := verifyMainnetGenesisWork(parsed); err != nil {
		t.Fatalf("verifyMainnetGenesisWork: %v", err)
	}

	store := newMemGenesisGrindStore()
	store.SetDisplayName("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "Alice")
	store.SetDisplayName("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", "Bob")

	now := time.Now().UTC()
	if _, err := store.CreateJob(context.Background(), genesisCreateJobParams{
		Network:      "staging-dry-run",
		HeaderBytes:  parsed.HeaderBytes,
		BodyHash:     parsed.BodyHash,
		NonceOffset:  parsed.NonceOffset,
		NonceWidth:   parsed.NonceWidth,
		IDFunction:   genesisIDFunctionName,
		ShareTarget:  makeLeadingZeroBitsTarget(zeroBits),
		LotusdCommit: "33cc97a225ee50509a671db54300cb98f66b6aa0",
		LotusdTree:   "staging/testnet-reset",
		OpenedAt:     now,
		ClosesAt:     now.Add(24 * time.Hour),
	}); err != nil {
		t.Fatalf("CreateJob: %v", err)
	}

	svc := newGenesisGrindService(genesisGrindConfig{
		Store: store,
		AuthAccount: func(r *http.Request) (string, bool, error) {
			if c, err := r.Cookie("lotus_test_account"); err == nil && strings.TrimSpace(c.Value) != "" {
				return strings.TrimSpace(c.Value), true, nil
			}
			if hdr := strings.TrimSpace(r.Header.Get("X-Test-Account")); hdr != "" {
				return hdr, true, nil
			}
			return "", false, nil
		},
		TrustClientIPHeader: true,
		OperatorToken:       opToken,
		ChunkSize:           100000,
		LeaseTTL:            10 * time.Minute,
		RateLimiter:         newGenesisRateLimiter(10000, 10000, 10000, 10000),
	})

	_ = mime.AddExtensionType(".wgsl", "text/plain; charset=utf-8")
	_ = mime.AddExtensionType(".mjs", "application/javascript; charset=utf-8")

	mux := http.NewServeMux()
	svc.registerRaw(mux)
	mux.Handle("/", http.FileServer(http.Dir(staticDir)))

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	srv := &http.Server{Handler: mux}

	go func() {
		if err := srv.Serve(ln); err != nil && err != http.ErrServerClosed {
			t.Errorf("server error: %v", err)
		}
	}()

	fmt.Printf("READY http://%s\n", ln.Addr().String())

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	<-sigCh

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = srv.Shutdown(ctx)
}
