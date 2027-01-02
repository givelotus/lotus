package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCitizensHostedEdge(t *testing.T) {
	const (
		origin   = "https://lotus.example.test"
		upstream = "account-upstream.example.test"
	)
	secret := tokenEncoding.EncodeToString([]byte(strings.Repeat("s", 32)))
	edge, err := newHostedEdge(origin, upstream, secret)
	if err != nil {
		t.Fatal("valid hosted config rejected:", err)
	}
	for _, test := range []struct {
		name     string
		method   string
		mutation func(*http.Request)
		allowed  bool
	}{
		{"valid post", "POST", nil, true},
		{"valid same-origin read", "GET", func(r *http.Request) { r.Header.Del("Origin") }, true},
		{"untrusted upstream host", "POST", func(r *http.Request) { r.Host = "outside.example.test" }, false},
		{"direct request", "POST", func(r *http.Request) { r.Header.Del(hostedEdgeHeader) }, false},
		{"duplicate edge key", "POST", func(r *http.Request) { r.Header.Add(hostedEdgeHeader, secret) }, false},
		{"wrong edge key", "POST", func(r *http.Request) {
			r.Header.Set(hostedEdgeHeader, tokenEncoding.EncodeToString([]byte(strings.Repeat("x", 32))))
		}, false},
		{"different origin", "PUT", func(r *http.Request) { r.Header.Set("Origin", "https://outside.example.test") }, false},
		{"write without origin", "PUT", func(r *http.Request) { r.Header.Del("Origin") }, false},
		{"duplicate visitor", "GET", func(r *http.Request) { r.Header.Add(hostedVisitorHeader, "192.0.2.44") }, false},
		{"invalid visitor", "POST", func(r *http.Request) { r.Header.Set(hostedVisitorHeader, "outside.example.test") }, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			req := httptest.NewRequest(test.method, "https://"+upstream+"/api/member", nil)
			req.Header.Set(hostedEdgeHeader, secret)
			req.Header.Set(hostedVisitorHeader, "::ffff:192.0.2.7")
			req.Header.Set("Origin", origin)
			if test.mutation != nil {
				test.mutation(req)
			}
			visitor, allowed := edge.authorize(req)
			if allowed != test.allowed || (allowed && visitor.String() != "192.0.2.7") {
				t.Fatalf("authority result allowed=%v visitor=%v", allowed, visitor)
			}
		})
	}

	for _, invalid := range []struct{ origin, host, key string }{
		{"http://lotus.example.test", upstream, secret},
		{origin + "/", upstream, secret},
		{origin, "bad,host.example.test", secret},
		{origin, "lotus.example.test", secret},
		{origin, upstream, "short"},
		{origin, "", secret},
		{origin, "   ", secret},
		{origin, upstream + ",", secret},
		{origin, "," + upstream, secret},
		{origin, upstream + ",,wallet.example.test", secret},
		{origin, upstream + ",lotus.example.test", secret},
	} {
		if _, err := newHostedEdge(invalid.origin, invalid.host, invalid.key); err == nil {
			t.Fatalf("invalid hosted authority config accepted: %+v", invalid)
		}
	}
}

func TestCitizensHostedEdgeTransitionAllowlistAndUnifiedWalletOrigin(t *testing.T) {
	const (
		browserOrigin = "https://lotus.net"
		walletOrigin  = "https://wallet.lotus.net"
		oldUpstream   = "citizens-origin.lotus.net"
		newUpstream   = "wallet.lotus.net"
	)
	secret := tokenEncoding.EncodeToString([]byte(strings.Repeat("s", 32)))

	edge, err := newHostedEdge(browserOrigin, oldUpstream+", "+newUpstream, secret)
	if err != nil {
		t.Fatalf("transition allowlist rejected: %v", err)
	}
	if err := edge.configureWalletOrigin(browserOrigin); err == nil {
		t.Fatal("walletOrigin equal to browserOrigin must be rejected")
	}
	if err := edge.configureWalletOrigin(walletOrigin); err != nil {
		t.Fatalf("walletOrigin equal to upstreamHost must be allowed: %v", err)
	}

	for _, tc := range []struct {
		name    string
		host    string
		path    string
		origin  string
		secret  string
		ip      string
		allowed bool
	}{
		{"old upstream member", oldUpstream, "/api/member", browserOrigin, secret, "192.0.2.10", true},
		{"new upstream member", newUpstream, "/api/member", browserOrigin, secret, "192.0.2.10", true},
		{"new upstream auth from wallet origin", newUpstream, "/api/auth/session", walletOrigin, secret, "192.0.2.10", true},
		{"new upstream wallet-address from wallet origin", newUpstream, walletLinkPath, walletOrigin, secret, "192.0.2.10", true},
		{"new upstream member from wallet origin rejected", newUpstream, "/api/member", walletOrigin, secret, "192.0.2.10", false},
		{"direct call to wallet upstream without edge secret", newUpstream, "/api/member", browserOrigin, "", "192.0.2.10", false},
		{"direct call to wallet upstream with wrong edge secret", newUpstream, "/api/member", browserOrigin, tokenEncoding.EncodeToString([]byte(strings.Repeat("x", 32))), "192.0.2.10", false},
		{"missing client ip", newUpstream, "/api/member", browserOrigin, secret, "", false},
		{"unlisted host", "other.lotus.net", "/api/member", browserOrigin, secret, "192.0.2.10", false},
		{"browser host as upstream host", "lotus.net", "/api/member", browserOrigin, secret, "192.0.2.10", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "https://"+tc.host+tc.path, nil)
			if tc.secret != "" {
				req.Header.Set(hostedEdgeHeader, tc.secret)
			}
			if tc.ip != "" {
				req.Header.Set(hostedVisitorHeader, tc.ip)
			}
			if tc.origin != "" {
				req.Header.Set("Origin", tc.origin)
			}
			visitor, allowed := edge.authorize(req)
			if allowed != tc.allowed {
				t.Fatalf("authorize(%s) = %v, want %v", tc.name, allowed, tc.allowed)
			}
			if allowed && visitor.String() != tc.ip {
				t.Fatalf("unexpected visitor IP: got %s want %s", visitor.String(), tc.ip)
			}
		})
	}
}

func TestCitizensHostedEdgeDirectAPIAndCORS(t *testing.T) {
	const (
		browserOrigin = "https://lotus.net"
		walletOrigin  = "https://wallet.lotus.net"
		upstreamHost  = "citizens-origin.lotus.net"
		directHost    = "citizens.lotus.net"
	)
	secret := tokenEncoding.EncodeToString([]byte(strings.Repeat("s", 32)))
	edge, err := newHostedEdge(browserOrigin, upstreamHost, secret)
	if err != nil {
		t.Fatal(err)
	}
	if err := edge.configureWalletOrigin(walletOrigin); err != nil {
		t.Fatal(err)
	}
	if err := edge.configureDirectHosts("lotus.net"); err == nil {
		t.Fatal("direct host equal to browserOrigin host must be rejected")
	}
	for range 20 {
		if err := edge.configureDirectHosts("b.example.test,a.example.test,c.example.test"); err != nil {
			t.Fatal(err)
		}
		if got := edge.apiOrigin(); got != "https://a.example.test" {
			t.Fatal("several direct hosts must always give the same one, got", got)
		}
	}
	if err := edge.configureDirectHosts(directHost); err != nil {
		t.Fatalf("configureDirectHosts rejected valid host: %v", err)
	}

	for _, tc := range []struct {
		name    string
		method  string
		path    string
		origin  string
		cfIP    string
		allowed bool
		wantIP  string
	}{
		{"direct GET with Origin and CF IP", http.MethodGet, "/api/member", browserOrigin, "198.51.100.42", true, "198.51.100.42"},
		{"direct GET without Origin", http.MethodGet, "/api/v1/citizens/genesis/job", "", "198.51.100.42", true, "198.51.100.42"},
		{"direct POST with browser Origin", http.MethodPost, "/api/v1/citizens/genesis/shares", browserOrigin, "::ffff:198.51.100.9", true, "198.51.100.9"},
		{"direct POST without Origin rejected", http.MethodPost, "/api/v1/citizens/genesis/shares", "", "198.51.100.9", false, ""},
		{"direct POST with evil Origin rejected", http.MethodPost, "/api/v1/citizens/genesis/shares", "https://evil.example", "198.51.100.9", false, ""},
		{"direct POST auth from wallet Origin allowed", http.MethodPost, "/api/auth/opaque/login/start", walletOrigin, "198.51.100.9", true, "198.51.100.9"},
		{"direct PUT wallet-address from wallet Origin allowed", http.MethodPut, walletLinkPath, walletOrigin, "198.51.100.9", true, "198.51.100.9"},
		{"direct POST member from wallet Origin rejected", http.MethodPost, "/api/member", walletOrigin, "198.51.100.9", false, ""},
		{"direct invalid CF IP rejected", http.MethodGet, "/api/member", browserOrigin, "not-an-ip", false, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, "https://"+directHost+tc.path, nil)
			if tc.origin != "" {
				req.Header.Set("Origin", tc.origin)
			}
			if tc.cfIP != "" {
				req.Header.Set(cloudflareVisitorHeader, tc.cfIP)
			}
			visitor, allowed := edge.authorize(req)
			if allowed != tc.allowed {
				t.Fatalf("authorize(%s) = %v, want %v", tc.name, allowed, tc.allowed)
			}
			if allowed && visitor.String() != tc.wantIP {
				t.Fatalf("visitor = %s, want %s", visitor.String(), tc.wantIP)
			}
		})
	}

	// Requests routed directly from Cloudflare -> GKE Gateway to citizens:80 with Host: wallet.lotus.net
	// (no X-Lotus-Citizens-Edge header, CF-Connecting-IP present) must be authorized for /api/auth/*
	// and /api/member/wallet-address, and rejected for other /api/member paths.
	walletReq := httptest.NewRequest(http.MethodPut, walletOrigin+walletLinkPath, nil)
	walletReq.Header.Set("Origin", walletOrigin)
	walletReq.Header.Set(cloudflareVisitorHeader, "198.51.100.77")
	if ip, ok := edge.authorize(walletReq); !ok || ip.String() != "198.51.100.77" {
		t.Fatalf("direct wallet host PUT %s should be authorized, got ok=%v ip=%s", walletLinkPath, ok, ip)
	}
	walletMemberReq := httptest.NewRequest(http.MethodGet, walletOrigin+"/api/member", nil)
	walletMemberReq.Header.Set("Origin", walletOrigin)
	walletMemberReq.Header.Set(cloudflareVisitorHeader, "198.51.100.77")
	if _, ok := edge.authorize(walletMemberReq); ok {
		t.Fatal("direct wallet host GET /api/member must be rejected")
	}

	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	handler := edge.corsMiddleware(next)

	// Allowed OPTIONS preflight
	req := httptest.NewRequest(http.MethodOptions, "https://"+directHost+"/api/v1/citizens/genesis/shares", nil)
	req.Header.Set("Origin", browserOrigin)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("preflight status = %d, want 204", rec.Code)
	}
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != browserOrigin {
		t.Fatalf("ACAO = %q, want %q", got, browserOrigin)
	}
	if got := rec.Header().Get("Access-Control-Allow-Credentials"); got != "true" {
		t.Fatalf("ACAC = %q, want true", got)
	}
	if got := rec.Header().Get("Vary"); !strings.Contains(got, "Origin") {
		t.Fatalf("Vary = %q, want Origin", got)
	}
	// The sign-in page sends this header while it waits for a scanned QR code.
	if got := rec.Header().Get("Access-Control-Allow-Headers"); !strings.Contains(got, "X-Lotus-Vase-Poll") {
		t.Fatalf("Access-Control-Allow-Headers = %q, want X-Lotus-Vase-Poll", got)
	}

	// Disallowed OPTIONS preflight
	req = httptest.NewRequest(http.MethodOptions, "https://"+directHost+"/api/v1/citizens/genesis/shares", nil)
	req.Header.Set("Origin", "https://evil.example")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("disallowed preflight status = %d, want 403", rec.Code)
	}
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "" {
		t.Fatalf("disallowed preflight leaked ACAO = %q", got)
	}

	// Non-direct upstream host should not get CORS headers
	req = httptest.NewRequest(http.MethodGet, "https://"+upstreamHost+"/api/member", nil)
	req.Header.Set("Origin", browserOrigin)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("upstream status = %d, want 200", rec.Code)
	}
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "" {
		t.Fatalf("upstream host unexpectedly got ACAO = %q", got)
	}
}
