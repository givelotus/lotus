package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func createTestVaseDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	mustWrite := func(rel, content string) {
		t.Helper()
		full := filepath.Join(dir, rel)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", rel, err)
		}
		if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
			t.Fatalf("write %s: %v", rel, err)
		}
	}
	mustWrite("index.html", "<!doctype html><title>Vase</title>")
	mustWrite("sw.js", "self.addEventListener('fetch', () => {});")
	mustWrite("wallet.webmanifest", `{"name":"Vase"}`)
	mustWrite("assets/app-abc123.js", "console.log('vase');")
	mustWrite("downloads/vase-extension-0.1.0.zip", "PK\x03\x04dummy-zip")
	mustWrite(".well-known/apple-app-site-association", `{"applinks":{"details":[{"appIDs":["86TJ5856DD.org.cryptonumismatics.cashew"]}]}}`)
	mustWrite(".well-known/assetlinks.json", `[{"relation":["delegate_permission/common.handle_all_urls"]}]`)
	mustWrite(".well-known/other.json", `{"secret":true}`)
	mustWrite(".env", "SECRET=nope")
	return dir
}

func TestVaseStaticHandlerServesShellAssetsDownloadsAndBlocksTraversal(t *testing.T) {
	dir := createTestVaseDir(t)
	handler, err := newVaseStaticHandler(dir)
	if err != nil {
		t.Fatalf("newVaseStaticHandler: %v", err)
	}

	// Root / and /live.html alias serve index.html with no-cache
	for _, p := range []string{"/", "/live.html"} {
		req := httptest.NewRequest(http.MethodGet, p, nil)
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		if res.Code != http.StatusOK {
			t.Fatalf("GET %s: expected 200, got %d", p, res.Code)
		}
		if !strings.Contains(res.Body.String(), "<title>Vase</title>") {
			t.Fatalf("GET %s: unexpected body %q", p, res.Body.String())
		}
		if got := res.Header().Get("Cache-Control"); got != "no-cache" {
			t.Fatalf("GET %s: expected Cache-Control no-cache, got %q", p, got)
		}
		if got := res.Header().Get("X-Content-Type-Options"); got != "nosniff" {
			t.Fatalf("GET %s: expected nosniff, got %q", p, got)
		}
	}

	// sw.js and wallet.webmanifest
	swRes := httptest.NewRecorder()
	handler.ServeHTTP(swRes, httptest.NewRequest(http.MethodGet, "/sw.js", nil))
	if swRes.Code != http.StatusOK || !strings.HasPrefix(swRes.Header().Get("Content-Type"), "application/javascript") || swRes.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("unexpected sw.js response: code=%d ct=%q cc=%q", swRes.Code, swRes.Header().Get("Content-Type"), swRes.Header().Get("Cache-Control"))
	}

	manifestRes := httptest.NewRecorder()
	handler.ServeHTTP(manifestRes, httptest.NewRequest(http.MethodGet, "/wallet.webmanifest", nil))
	if manifestRes.Code != http.StatusOK || !strings.HasPrefix(manifestRes.Header().Get("Content-Type"), "application/manifest+json") || manifestRes.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("unexpected wallet.webmanifest response: code=%d ct=%q cc=%q", manifestRes.Code, manifestRes.Header().Get("Content-Type"), manifestRes.Header().Get("Cache-Control"))
	}

	// Immutable hashed assets
	assetRes := httptest.NewRecorder()
	handler.ServeHTTP(assetRes, httptest.NewRequest(http.MethodGet, "/assets/app-abc123.js", nil))
	if assetRes.Code != http.StatusOK || !strings.Contains(assetRes.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("unexpected asset response: code=%d cc=%q", assetRes.Code, assetRes.Header().Get("Cache-Control"))
	}

	// Downloads zip archive
	zipRes := httptest.NewRecorder()
	handler.ServeHTTP(zipRes, httptest.NewRequest(http.MethodGet, "/downloads/vase-extension-0.1.0.zip", nil))
	if zipRes.Code != http.StatusOK || zipRes.Header().Get("Content-Type") != "application/zip" || !strings.Contains(zipRes.Header().Get("Content-Disposition"), `filename="vase-extension-0.1.0.zip"`) {
		t.Fatalf("unexpected zip response: code=%d ct=%q cd=%q", zipRes.Code, zipRes.Header().Get("Content-Type"), zipRes.Header().Get("Content-Disposition"))
	}

	// Blocked paths: dotfiles, non-allowlisted .well-known, traversal, /api/*, invalid /claim/* paths
	for _, blocked := range []string{"/.env", "/.well-known/other.json", "/../etc/passwd", "/api/unknown", "/claim/a/b", "/claim/bad!"} {
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, httptest.NewRequest(http.MethodGet, blocked, nil))
		if res.Code != http.StatusNotFound {
			t.Fatalf("expected 404 for %s, got %d", blocked, res.Code)
		}
	}

	// Well-known AASA and assetlinks.json served directly with 200 OK and application/json (zero redirect)
	for _, wk := range []string{"/.well-known/apple-app-site-association", "/.well-known/assetlinks.json"} {
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, httptest.NewRequest(http.MethodGet, wk, nil))
		if res.Code != http.StatusOK {
			t.Fatalf("GET %s: expected 200, got %d", wk, res.Code)
		}
		if got := res.Header().Get("Content-Type"); got != "application/json; charset=utf-8" {
			t.Fatalf("GET %s: expected application/json; charset=utf-8, got %q", wk, got)
		}
		if got := res.Header().Get("Location"); got != "" {
			t.Fatalf("GET %s: expected no redirect, got Location %q", wk, got)
		}
	}

	// SPA Universal Link entry routes serve index.html with no-store + noindex
	for _, entry := range []string{"/send?to=xpi1test&amount=10", "/auth?v=1&action=login", "/pair?v=1&s=deadbeef", "/claim", "/claim/abcDEF0123_-"} {
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, httptest.NewRequest(http.MethodGet, entry, nil))
		if res.Code != http.StatusOK {
			t.Fatalf("GET %s: expected 200, got %d", entry, res.Code)
		}
		if !strings.Contains(res.Body.String(), "<title>Vase</title>") {
			t.Fatalf("GET %s: expected index.html body, got %q", entry, res.Body.String())
		}
		if got := res.Header().Get("Cache-Control"); got != "no-store" {
			t.Fatalf("GET %s: expected Cache-Control no-store, got %q", entry, got)
		}
		if got := res.Header().Get("X-Robots-Tag"); got != "noindex" {
			t.Fatalf("GET %s: expected X-Robots-Tag noindex, got %q", entry, got)
		}
	}

	// Short xpi.cash Universal Link fallbacks redirect 302 to wallet.lotus.net preserving query params
	for _, tc := range []struct {
		req  string
		want string
	}{
		{"/s?to=xpi1test&amount=12.5", "https://wallet.lotus.net/send?to=xpi1test&amount=12.5"},
		{"/s/?to=xpi1test", "https://wallet.lotus.net/send?to=xpi1test"},
		{"/s/sub?x=1", "https://wallet.lotus.net/send/sub?x=1"},
		{"/a?v=1&action=login&state=abc", "https://wallet.lotus.net/auth?v=1&action=login&state=abc"},
		{"/a/v1?state=abc", "https://wallet.lotus.net/auth/v1?state=abc"},
		{"/p?v=1&s=0123456789abcdef", "https://wallet.lotus.net/pair?v=1&s=0123456789abcdef"},
		{"/p/", "https://wallet.lotus.net/pair"},
		{"/c", "https://wallet.lotus.net/claim"},
		{"/c/", "https://wallet.lotus.net/claim"},
		{"/c/sub", "https://wallet.lotus.net/claim/sub"},
	} {
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, httptest.NewRequest(http.MethodGet, tc.req, nil))
		if res.Code != http.StatusFound {
			t.Fatalf("GET %s: expected 302, got %d", tc.req, res.Code)
		}
		if got := res.Header().Get("Location"); got != tc.want {
			t.Fatalf("GET %s: expected Location %q, got %q", tc.req, tc.want, got)
		}
		if got := res.Header().Get("Cache-Control"); got != "no-store" {
			t.Fatalf("GET %s: expected Cache-Control no-store, got %q", tc.req, got)
		}
	}

	// Non-GET/HEAD returns 405
	postRes := httptest.NewRecorder()
	handler.ServeHTTP(postRes, httptest.NewRequest(http.MethodPost, "/", nil))
	if postRes.Code != http.StatusMethodNotAllowed {
		t.Fatalf("expected 405 on POST /, got %d", postRes.Code)
	}
}

func TestServerModeParsing(t *testing.T) {
	t.Setenv("LOTUS_SERVER_MODE", "")
	mode, isRun, err := parseRunModeArgs(nil)
	if err != nil || !isRun || mode != serverModeAll {
		t.Fatalf("default mode mismatch: mode=%q isRun=%v err=%v", mode, isRun, err)
	}

	t.Setenv("LOTUS_SERVER_MODE", "public")
	mode, isRun, err = parseRunModeArgs(nil)
	if err != nil || !isRun || mode != serverModePublic {
		t.Fatalf("env mode mismatch: mode=%q isRun=%v err=%v", mode, isRun, err)
	}

	for _, tc := range []struct {
		args []string
		want serverMode
	}{
		{[]string{"--mode=all"}, serverModeAll},
		{[]string{"--mode=public"}, serverModePublic},
		{[]string{"--mode=account"}, serverModeAccount},
		{[]string{"--mode", "public"}, serverModePublic},
	} {
		got, ok, err := parseRunModeArgs(tc.args)
		if err != nil || !ok || got != tc.want {
			t.Fatalf("args %v: got (%q, %v, %v), want %q", tc.args, got, ok, err, tc.want)
		}
	}

	if _, ok, err := parseRunModeArgs([]string{"--mode=bogus"}); !ok || err == nil {
		t.Fatalf("expected error for invalid mode")
	}

	if _, ok, err := parseRunModeArgs([]string{"migrate"}); ok || err != nil {
		t.Fatalf("expected subcommand not to be treated as run mode: ok=%v err=%v", ok, err)
	}
}

func TestBuildPublicRoutesWithoutPostgres(t *testing.T) {
	dir := createTestVaseDir(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	mux, err := buildPublicRoutes(ctx, false, dir)
	if err != nil {
		t.Fatalf("buildPublicRoutes: %v", err)
	}

	// Health & readiness probes work with zero Postgres
	for _, tc := range []struct {
		path string
		want int
	}{
		{"/healthz", http.StatusNoContent},
		{"/readyz", http.StatusNoContent},
		{"/gateway-readyz", http.StatusOK},
		{"/", http.StatusOK},
		{"/live.html", http.StatusOK},
	} {
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, httptest.NewRequest(http.MethodGet, tc.path, nil))
		if res.Code != tc.want {
			t.Fatalf("GET %s: expected %d, got %d", tc.path, tc.want, res.Code)
		}
	}

	// Pairing bouncer works alongside Vase static hosting
	pairReq := httptest.NewRequest(http.MethodPost, "/api/v1/pair/"+testPairSessionID, strings.NewReader(`{"role":"receiver","kind":"pair-hello","envelope":{"ct":"abc"}}`))
	pairReq.RemoteAddr = "192.0.2.50:4321"
	pairRes := httptest.NewRecorder()
	mux.ServeHTTP(pairRes, pairReq)
	if pairRes.Code != http.StatusCreated {
		t.Fatalf("POST /api/v1/pair/{id}: expected 201, got %d: %s", pairRes.Code, pairRes.Body.String())
	}
}
