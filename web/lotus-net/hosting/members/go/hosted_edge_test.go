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
	} {
		if _, err := newHostedEdge(invalid.origin, invalid.host, invalid.key); err == nil {
			t.Fatal("invalid hosted authority config accepted")
		}
	}
}
