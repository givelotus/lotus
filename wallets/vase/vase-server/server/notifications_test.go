package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/givelotus/lotus/sdk/go/address"

	"vase.lotus.net/server/storage"
)

func pushAlertRequest(router http.Handler, method, addr, topic string) int {
	resp := httptest.NewRecorder()
	router.ServeHTTP(resp, httptest.NewRequest(method, "/api/v1/notifications/"+addr+"/"+topic, nil))
	return resp.Code
}

func TestPushAlertRegistration(t *testing.T) {
	store := storage.NewMemoryStore()
	router := NewRouter(Config{Store: store, PushAlerts: store, PushAlertNetworks: []address.Network{address.Mainnet}, RateLimit: 1000, RateBurst: 1000})
	mainnet, _ := address.EncodeKeyHash(address.Mainnet, [32]byte{1})
	testnet, _ := address.EncodeKeyHash(address.Testnet, [32]byte{1})
	topic := strings.Repeat("ab", 32)

	for name, tc := range map[string]struct {
		addr, topic string
	}{
		"network this server does not watch": {testnet, topic},
		"not an address":                     {"xpi1nonsense", topic},
		"short topic":                        {mainnet, "abcd"},
		"uppercase topic":                    {mainnet, strings.ToUpper(topic)},
	} {
		for _, method := range []string{http.MethodPut, http.MethodDelete} {
			if code := pushAlertRequest(router, method, tc.addr, tc.topic); code != http.StatusBadRequest {
				t.Errorf("%s %s: status %d, want 400", method, name, code)
			}
		}
	}
	registered := func() []storage.PushAlert {
		t.Helper()
		alerts, err := store.PushAlerts(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		return alerts
	}
	if len(registered()) != 0 {
		t.Fatalf("rejected requests stored %+v", registered())
	}

	// An uppercase address is the same address; it is stored in canonical form.
	for _, addr := range []string{mainnet, strings.ToUpper(mainnet)} {
		if code := pushAlertRequest(router, http.MethodPut, addr, topic); code != http.StatusNoContent {
			t.Fatalf("PUT status %d, want 204", code)
		}
	}
	if got := registered(); len(got) != 1 || got[0] != (storage.PushAlert{Address: mainnet, Topic: topic}) {
		t.Fatalf("registered = %+v", got)
	}
	// The hosted web wallet calls from another origin.
	preflight := httptest.NewRecorder()
	router.ServeHTTP(preflight, httptest.NewRequest(http.MethodOptions, "/api/v1/notifications/"+mainnet+"/"+topic, nil))
	if preflight.Code != http.StatusNoContent || preflight.Header().Get("Access-Control-Allow-Origin") != "*" || preflight.Header().Get("Access-Control-Allow-Methods") != "PUT, DELETE" {
		t.Fatalf("preflight = %d %v", preflight.Code, preflight.Header())
	}
	put := httptest.NewRecorder()
	router.ServeHTTP(put, httptest.NewRequest(http.MethodPut, "/api/v1/notifications/"+mainnet+"/"+topic, nil))
	if put.Header().Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("PUT lacks the cross-origin header: %v", put.Header())
	}

	// Turning alerts off removes the pair, and doing it twice is fine.
	for range 2 {
		if code := pushAlertRequest(router, http.MethodDelete, mainnet, topic); code != http.StatusNoContent {
			t.Fatalf("DELETE status %d, want 204", code)
		}
	}
	if len(registered()) != 0 {
		t.Fatalf("after DELETE: %+v", registered())
	}
}

func TestPushAlertRoutesOffWithoutNetworksOrInBackupMode(t *testing.T) {
	store := storage.NewMemoryStore()
	mainnet, _ := address.EncodeKeyHash(address.Mainnet, [32]byte{1})
	for name, cfg := range map[string]Config{
		"no watched network": {Store: store, PushAlerts: store},
		"backup only":        {Store: store, PushAlerts: store, PushAlertNetworks: []address.Network{address.Mainnet}, BackupOnly: true},
	} {
		if code := pushAlertRequest(NewRouter(cfg), http.MethodPut, mainnet, strings.Repeat("ab", 32)); code != http.StatusNotFound {
			t.Errorf("%s: status %d, want 404", name, code)
		}
	}
}

type fullPushAlerts struct{ storage.PushAlertStore }

func (fullPushAlerts) AddPushAlert(context.Context, storage.PushAlert) error {
	return storage.ErrPushAlertsFull
}

func TestPushAlertRegistrationFull(t *testing.T) {
	router := NewRouter(Config{PushAlerts: fullPushAlerts{}, PushAlertNetworks: []address.Network{address.Mainnet}})
	mainnet, _ := address.EncodeKeyHash(address.Mainnet, [32]byte{1})
	if code := pushAlertRequest(router, http.MethodPut, mainnet, strings.Repeat("ab", 32)); code != http.StatusServiceUnavailable {
		t.Fatalf("status %d, want 503", code)
	}
}
