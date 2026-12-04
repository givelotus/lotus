package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"vase.givelotus.org/server/server"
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
