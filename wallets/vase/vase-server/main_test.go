package main

import (
	"bytes"
	"context"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/givelotus/lotus/sdk/go/address"

	"vase.lotus.net/server/server"
	"vase.lotus.net/server/storage"
)

func TestOpenStoreMemoryBackend(t *testing.T) {
	t.Setenv("STORAGE_BACKEND", "memory")
	store, cleanup, err := openStore(context.Background())
	if err != nil {
		t.Fatalf("openStore(memory) failed: %v", err)
	}
	defer cleanup()

	router := server.NewRouter(server.Config{Store: store})
	resp := httptest.NewRecorder()
	router.ServeHTTP(resp, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if resp.Code != http.StatusOK {
		t.Fatalf("GET /healthz status = %d, want 200", resp.Code)
	}
}

func TestPushAlertsStartFromConfiguration(t *testing.T) {
	// Nothing listens here, so a started watcher only retries until stopped.
	const unreachable = "http://127.0.0.1:1"
	for name, tc := range map[string]struct {
		mainnet, testnet, token string
		networks                []address.Network
		logged                  string
	}{
		"nothing configured":         {logged: "push alerts are off: no Chronik URL is set"},
		"no push credential":         {mainnet: unreachable, networks: []address.Network{address.Mainnet}, logged: "push alerts are not being sent: VASE_PUSH_NOTIFY_TOKEN is not set"},
		"mainnet only":               {mainnet: unreachable, token: "test-credential", networks: []address.Network{address.Mainnet}},
		"mainnet and testnet":        {mainnet: unreachable, testnet: unreachable, token: "test-credential", networks: []address.Network{address.Mainnet, address.Testnet}},
		"testnet without credential": {testnet: unreachable, networks: []address.Network{address.Testnet}, logged: "push alerts are not being sent"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Setenv("VASE_CHRONIK_URL", tc.mainnet)
			t.Setenv("VASE_CHRONIK_TESTNET_URL", tc.testnet)
			t.Setenv("VASE_PUSH_NOTIFY_TOKEN", tc.token)
			var logs bytes.Buffer
			log.SetOutput(&logs)
			networks, stop := startPushAlerts(context.Background(), storage.NewMemoryStore())
			stop() // Joins the watchers, so the log is complete.
			log.SetOutput(os.Stderr)
			if !slices.Equal(networks, tc.networks) {
				t.Fatalf("networks = %v, want %v", networks, tc.networks)
			}
			if tc.logged != "" && strings.Count(logs.String(), tc.logged) != 1 {
				t.Fatalf("log = %q, want %q once", logs.String(), tc.logged)
			}
			if strings.Contains(logs.String(), "test-credential") {
				t.Fatalf("log contains the credential: %q", logs.String())
			}
		})
	}
}
