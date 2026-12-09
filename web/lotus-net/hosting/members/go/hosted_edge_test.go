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
