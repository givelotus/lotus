package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestXpiCashWellKnownManifestsZeroDisk(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	mux, err := buildPublicRoutes(ctx, false, "")
	if err != nil {
		t.Fatalf("buildPublicRoutes without static dir: %v", err)
	}

	// Verify AASA matches repo public/.well-known/apple-app-site-association
	req := httptest.NewRequest(http.MethodGet, "https://xpi.cash/.well-known/apple-app-site-association", nil)
	res := httptest.NewRecorder()
	mux.ServeHTTP(res, req)
	if res.Code != http.StatusOK {
		t.Fatalf("GET AASA: got %d, want 200", res.Code)
	}
	if got := res.Header().Get("Content-Type"); !strings.HasPrefix(got, "application/json") {
		t.Fatalf("GET AASA: unexpected Content-Type %q", got)
	}
	if got := res.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("GET AASA: unexpected X-Content-Type-Options %q", got)
	}
	if got := res.Header().Get("Referrer-Policy"); got != "no-referrer" {
		t.Fatalf("GET AASA: unexpected Referrer-Policy %q", got)
	}
	if got := res.Header().Get("Location"); got != "" {
		t.Fatalf("GET AASA: unexpected Location %q", got)
	}

	var aasa struct {
		Applinks struct {
			Details []struct {
				AppIDs     []string            `json:"appIDs"`
				Components []map[string]string `json:"components"`
			} `json:"details"`
		} `json:"applinks"`
		Webcredentials struct {
			Apps []string `json:"apps"`
		} `json:"webcredentials"`
	}
	if err := json.Unmarshal(res.Body.Bytes(), &aasa); err != nil {
		t.Fatalf("decode AASA JSON: %v", err)
	}
	if len(aasa.Applinks.Details) != 1 || len(aasa.Applinks.Details[0].AppIDs) != 1 || aasa.Applinks.Details[0].AppIDs[0] != "86TJ5856DD.org.cryptonumismatics.cashew" {
		t.Fatalf("unexpected AASA appIDs: %+v", aasa.Applinks.Details)
	}
	if len(aasa.Webcredentials.Apps) != 1 || aasa.Webcredentials.Apps[0] != "86TJ5856DD.org.cryptonumismatics.cashew" {
		t.Fatalf("unexpected AASA webcredentials: %+v", aasa.Webcredentials.Apps)
	}
	paths := make(map[string]bool)
	for _, comp := range aasa.Applinks.Details[0].Components {
		paths[comp["/"]] = true
	}
	for _, wantPath := range []string{"/s", "/s/*", "/a", "/a/*", "/p", "/p/*", "/c", "/c/*", "/w", "/w/*", "/send", "/send/*", "/auth", "/auth/*", "/pair", "/pair/*", "/claim", "/claim/*"} {
		if !paths[wantPath] {
			t.Fatalf("AASA missing component path %q", wantPath)
		}
	}

	// Cross-check embedded manifests against web/lotus-net/public/.well-known/* if present.
	if rawRepoAASA, err := os.ReadFile(filepath.Join("..", "..", "..", "public", ".well-known", "apple-app-site-association")); err == nil {
		var gotDoc, wantDoc any
		if err := json.Unmarshal(res.Body.Bytes(), &gotDoc); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(rawRepoAASA, &wantDoc); err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(gotDoc, wantDoc) {
			t.Fatalf("embedded AASA drifted from web/lotus-net/public/.well-known/apple-app-site-association")
		}
	}

	// HEAD AASA returns 200 with empty body.
	headRes := httptest.NewRecorder()
	mux.ServeHTTP(headRes, httptest.NewRequest(http.MethodHead, "https://xpi.cash/.well-known/apple-app-site-association", nil))
	if headRes.Code != http.StatusOK || headRes.Body.Len() != 0 {
		t.Fatalf("HEAD AASA: code=%d bodyLen=%d", headRes.Code, headRes.Body.Len())
	}

	// GET & HEAD assetlinks.json
	alRes := httptest.NewRecorder()
	mux.ServeHTTP(alRes, httptest.NewRequest(http.MethodGet, "https://xpi.cash/.well-known/assetlinks.json", nil))
	if alRes.Code != http.StatusOK || !strings.HasPrefix(alRes.Header().Get("Content-Type"), "application/json") {
		t.Fatalf("GET assetlinks.json: code=%d ct=%q", alRes.Code, alRes.Header().Get("Content-Type"))
	}
	if rawRepoAL, err := os.ReadFile(filepath.Join("..", "..", "..", "public", ".well-known", "assetlinks.json")); err == nil {
		var gotDoc, wantDoc any
		if err := json.Unmarshal(alRes.Body.Bytes(), &gotDoc); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(rawRepoAL, &wantDoc); err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(gotDoc, wantDoc) {
			t.Fatalf("embedded assetlinks.json drifted from web/lotus-net/public/.well-known/assetlinks.json")
		}
	}
	alHead := httptest.NewRecorder()
	mux.ServeHTTP(alHead, httptest.NewRequest(http.MethodHead, "https://xpi.cash/.well-known/assetlinks.json", nil))
	if alHead.Code != http.StatusOK || alHead.Body.Len() != 0 {
		t.Fatalf("HEAD assetlinks.json: code=%d bodyLen=%d", alHead.Code, alHead.Body.Len())
	}

	// Non-GET/HEAD returns 405
	postRes := httptest.NewRecorder()
	mux.ServeHTTP(postRes, httptest.NewRequest(http.MethodPost, "https://xpi.cash/.well-known/apple-app-site-association", nil))
	if postRes.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST AASA: expected 405, got %d", postRes.Code)
	}
}

func TestXpiCashRedirectsAndStrictValidation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	mux, err := buildPublicRoutes(ctx, false, "")
	if err != nil {
		t.Fatalf("buildPublicRoutes: %v", err)
	}

	validRedirects := []struct {
		method string
		url    string
		want   string
	}{
		{http.MethodGet, "https://xpi.cash/s", "https://wallet.lotus.net/send"},
		{http.MethodHead, "https://xpi.cash/s?to=xpi1test&amount=10", "https://wallet.lotus.net/send?to=xpi1test&amount=10"},
		{http.MethodGet, "https://xpi.cash/s/?to=xpi1test", "https://wallet.lotus.net/send?to=xpi1test"},
		{http.MethodGet, "https://xpi.cash/a?v=1&action=login&state=xyz", "https://wallet.lotus.net/auth?v=1&action=login&state=xyz"},
		{http.MethodHead, "https://xpi.cash/p?v=1&s=0123456789abcdef", "https://wallet.lotus.net/pair?v=1&s=0123456789abcdef"},
		{http.MethodGet, "https://xpi.cash/c", "https://wallet.lotus.net/claim"},
		{http.MethodGet, "https://xpi.cash/c/", "https://wallet.lotus.net/claim"},
		{http.MethodGet, "https://xpi.cash/c/abc123", "https://wallet.lotus.net/claim/abc123"},
		{http.MethodHead, "https://xpi.cash/c/abcDEF_012-345?t=1", "https://wallet.lotus.net/claim/abcDEF_012-345?t=1"},
		{http.MethodGet, "https://xpi.cash/c/12345678901234567890123456789012", "https://wallet.lotus.net/claim/12345678901234567890123456789012"},
		{http.MethodGet, "https://xpi.cash/w", "https://wallet.lotus.net/connect"},
		{http.MethodHead, "https://xpi.cash/w", "https://wallet.lotus.net/connect"},
		{http.MethodGet, "https://xpi.cash/w/", "https://wallet.lotus.net/connect"},
		{http.MethodGet, "https://xpi.cash/w/session", "https://wallet.lotus.net/connect"},
		{http.MethodGet, "https://xpi.cash/w?r=relay.lotus.net", "https://wallet.lotus.net/connect?r=relay.lotus.net"},
		{http.MethodGet, "https://xpi.cash/", "https://wallet.lotus.net/"},
		{http.MethodHead, "https://XPI.CASH/", "https://wallet.lotus.net/"},
		{http.MethodGet, "https://xpi.cash:443/", "https://wallet.lotus.net/"},
	}
	for _, tc := range validRedirects {
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, httptest.NewRequest(tc.method, tc.url, nil))
		if res.Code != http.StatusFound {
			t.Fatalf("%s %s: expected 302, got %d", tc.method, tc.url, res.Code)
		}
		if got := res.Header().Get("Location"); got != tc.want {
			t.Fatalf("%s %s: Location=%q, want %q", tc.method, tc.url, got, tc.want)
		}
		if got := res.Header().Get("Cache-Control"); got != "no-store" {
			t.Fatalf("%s %s: Cache-Control=%q, want no-store", tc.method, tc.url, got)
		}
		if got := res.Header().Get("Referrer-Policy"); got != "no-referrer" {
			t.Fatalf("%s %s: Referrer-Policy=%q, want no-referrer", tc.method, tc.url, got)
		}
		if got := res.Header().Get("X-Content-Type-Options"); got != "nosniff" {
			t.Fatalf("%s %s: X-Content-Type-Options=%q, want nosniff", tc.method, tc.url, got)
		}
		if res.Body.Len() != 0 {
			t.Fatalf("%s %s: expected empty redirect body, got %q", tc.method, tc.url, res.Body.String())
		}
	}

	invalidPaths := []string{
		"https://xpi.cash/c/short",
		"https://xpi.cash/c/12345",
		"https://xpi.cash/c/123456789012345678901234567890123",
		"https://xpi.cash/c/abc123/",
		"https://xpi.cash/c/a/b",
		"https://xpi.cash/c/bad!",
		"https://xpi.cash/c/abc123%00",
		"https://xpi.cash/c/abc123%5c",
		"https://xpi.cash/s/sub",
		"https://xpi.cash/a/sub",
		"https://xpi.cash/p/sub",
		"https://xpi.cash/s@evil.com",
		"https://xpi.cash.evil.com/",
		"https://citizens-origin.lotus.net/",
	}
	for _, rawURL := range invalidPaths {
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, httptest.NewRequest(http.MethodGet, rawURL, nil))
		if res.Code != http.StatusNotFound {
			t.Fatalf("GET %s: expected 404, got %d (location=%q)", rawURL, res.Code, res.Header().Get("Location"))
		}
	}

	// ServeMux cleans .. and // with a relative 307 redirect, never an open redirect;
	// direct handler invocation also rejects .., //, \x00, and \ with 404.
	for _, rawPath := range []string{"/c/../send", "//evil.com", "//s"} {
		muxRes := httptest.NewRecorder()
		mux.ServeHTTP(muxRes, httptest.NewRequest(http.MethodGet, "https://xpi.cash"+rawPath, nil))
		if loc := muxRes.Header().Get("Location"); strings.Contains(loc, "://") || strings.HasPrefix(loc, "//") {
			t.Fatalf("GET %q produced unsafe redirect Location=%q", rawPath, loc)
		}
	}
	for _, rawPath := range []string{"/c/../send", "//evil.com", "//s", "/c/abc123\x00", `/c/abc123\`} {
		directRes := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "https://xpi.cash/", nil)
		req.URL.Path = rawPath
		handleXpiCashShortLink(directRes, req)
		if directRes.Code != http.StatusNotFound {
			t.Fatalf("direct handleXpiCashShortLink(%q): expected 404, got %d", rawPath, directRes.Code)
		}
	}

	// Method not allowed on short link / root
	for _, rawURL := range []string{"https://xpi.cash/", "https://xpi.cash/s", "https://xpi.cash/c/abc123", "https://xpi.cash/w"} {
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, httptest.NewRequest(http.MethodPost, rawURL, nil))
		if res.Code != http.StatusMethodNotAllowed {
			t.Fatalf("POST %s: expected 405, got %d", rawURL, res.Code)
		}
	}
}

func TestXpiCashWithVaseStaticFallbackPreservesNonXpiCashRoot(t *testing.T) {
	dir := createTestVaseDir(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	mux, err := buildPublicRoutes(ctx, false, dir)
	if err != nil {
		t.Fatalf("buildPublicRoutes: %v", err)
	}

	// Host: xpi.cash / redirects to wallet.lotus.net
	xpiRes := httptest.NewRecorder()
	mux.ServeHTTP(xpiRes, httptest.NewRequest(http.MethodGet, "https://xpi.cash/", nil))
	if xpiRes.Code != http.StatusFound || xpiRes.Header().Get("Location") != "https://wallet.lotus.net/" {
		t.Fatalf("xpi.cash /: code=%d loc=%q", xpiRes.Code, xpiRes.Header().Get("Location"))
	}

	// Host: wallet.lotus.net / serves index.html via static fallback
	walletRes := httptest.NewRecorder()
	mux.ServeHTTP(walletRes, httptest.NewRequest(http.MethodGet, "https://wallet.lotus.net/", nil))
	if walletRes.Code != http.StatusOK || !strings.Contains(walletRes.Body.String(), "<title>Vase</title>") {
		t.Fatalf("wallet.lotus.net /: code=%d body=%q", walletRes.Code, walletRes.Body.String())
	}
}

func TestXpiCashAssetLinksEnvFingerprints(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	mux, err := buildPublicRoutes(ctx, false, "")
	if err != nil {
		t.Fatalf("buildPublicRoutes: %v", err)
	}

	const fp1Lower = "00:11:22:33:44:55:66:77:88:99:aa:bb:cc:dd:ee:ff:01:23:45:67:89:ab:cd:ef:fe:dc:ba:98:76:54:32:10"
	const fp1Upper = "00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:01:23:45:67:89:AB:CD:EF:FE:DC:BA:98:76:54:32:10"
	const fp2Upper = "AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99"

	// Valid comma-separated fingerprints (including lowercase, whitespace, duplicate, and invalid entry ignored).
	t.Setenv(androidReleaseSHA256Env, " "+fp1Lower+" , invalid-fp , "+fp1Upper+" , "+fp2Upper+" ")

	res := httptest.NewRecorder()
	mux.ServeHTTP(res, httptest.NewRequest(http.MethodGet, "https://xpi.cash/.well-known/assetlinks.json", nil))
	if res.Code != http.StatusOK {
		t.Fatalf("GET assetlinks.json with env: code=%d", res.Code)
	}
	var statements []androidAssetLinkStatement
	if err := json.Unmarshal(res.Body.Bytes(), &statements); err != nil {
		t.Fatalf("decode assetlinks.json: %v", err)
	}
	if len(statements) != 1 {
		t.Fatalf("expected 1 statement, got %d", len(statements))
	}
	wantFPs := []string{fp1Upper, fp2Upper}
	if !reflect.DeepEqual(statements[0].Target.SHA256CertFingerprints, wantFPs) {
		t.Fatalf("fingerprints = %v, want %v", statements[0].Target.SHA256CertFingerprints, wantFPs)
	}

	// Only invalid fingerprint falls back safely to default manifest.
	t.Setenv(androidReleaseSHA256Env, "not-a-valid-sha256")
	fallbackRes := httptest.NewRecorder()
	mux.ServeHTTP(fallbackRes, httptest.NewRequest(http.MethodGet, "https://xpi.cash/.well-known/assetlinks.json", nil))
	if fallbackRes.Code != http.StatusOK {
		t.Fatalf("GET assetlinks.json invalid env fallback: code=%d", fallbackRes.Code)
	}
	if string(fallbackRes.Body.Bytes()) != string(androidAssetLinksJSON) {
		t.Fatalf("expected fallback to default androidAssetLinksJSON, got %s", fallbackRes.Body.String())
	}
}
