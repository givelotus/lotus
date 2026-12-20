package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func testEd25519PublicKeyB64() string {
	pub, _, _ := ed25519.GenerateKey(nil)
	return base64.RawURLEncoding.EncodeToString(pub)
}

func publicLookupStub(_ context.Context, _ string) ([]net.IPAddr, error) {
	return []net.IPAddr{{IP: net.ParseIP("93.184.216.34")}}, nil
}

func TestWellKnownConnectValidFetchAndSanitization(t *testing.T) {
	pubKey := testEd25519PublicKeyB64()
	var seenURL string
	var seenAccept string

	h := &wellKnownConnectHandler{
		lookupIPAddr: func(_ context.Context, host string) ([]net.IPAddr, error) {
			if host != "xpi.win" {
				t.Fatalf("unexpected lookup host: %s", host)
			}
			return []net.IPAddr{{IP: net.ParseIP("104.21.44.10")}}, nil
		},
		httpClient: &http.Client{
			Timeout: 5 * time.Second,
			Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				seenURL = r.URL.String()
				seenAccept = r.Header.Get("Accept")
				payload, _ := json.Marshal(map[string]any{
					"version":    1,
					"extraField": "should-not-leak",
					"keys": []map[string]any{
						{
							"kid":           "k1",
							"alg":           "Ed25519",
							"publicKey":     pubKey,
							"extraKeyField": 42,
						},
					},
				})
				resp := &http.Response{
					StatusCode: http.StatusOK,
					Header:     make(http.Header),
					Body:       io.NopCloser(bytes.NewReader(payload)),
				}
				resp.Header.Set("Content-Type", "application/json; charset=utf-8")
				resp.Header.Set("Set-Cookie", "session=secret; HttpOnly")
				resp.Header.Set("X-Upstream-Secret", "leak-me")
				return resp, nil
			}),
		},
	}

	mux := http.NewServeMux()
	h.register(mux)

	req := httptest.NewRequest(http.MethodGet, "/api/v1/well-known-connect?origin="+url.QueryEscape("https://xpi.win"), nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d (%s)", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("expected Cache-Control: no-store, got %q", got)
	}
	if got := rec.Header().Get("Content-Type"); got != "application/json" {
		t.Fatalf("expected Content-Type: application/json, got %q", got)
	}
	if got := rec.Header().Get("Set-Cookie"); got != "" {
		t.Fatalf("expected Set-Cookie to be stripped, got %q", got)
	}
	if got := rec.Header().Get("X-Upstream-Secret"); got != "" {
		t.Fatalf("expected X-Upstream-Secret to be stripped, got %q", got)
	}
	if seenURL != "https://xpi.win/.well-known/lotus-connect.json" {
		t.Fatalf("unexpected upstream URL: %s", seenURL)
	}
	if seenAccept != "application/json" {
		t.Fatalf("unexpected Accept header: %q", seenAccept)
	}

	var decoded map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &decoded); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	if _, exists := decoded["extraField"]; exists {
		t.Fatalf("extraField leaked into response: %v", decoded)
	}
	keys, ok := decoded["keys"].([]any)
	if !ok || len(keys) != 1 {
		t.Fatalf("unexpected keys: %v", decoded["keys"])
	}
	keyObj := keys[0].(map[string]any)
	if _, exists := keyObj["extraKeyField"]; exists {
		t.Fatalf("extraKeyField leaked into response: %v", keyObj)
	}
	if keyObj["kid"] != "k1" || keyObj["alg"] != "Ed25519" || keyObj["publicKey"] != pubKey {
		t.Fatalf("unexpected key entry: %v", keyObj)
	}
}

func TestWellKnownConnectRejectsSSRFAndInvalidInputs(t *testing.T) {
	privateDNSCases := [][]net.IPAddr{
		{{IP: net.ParseIP("127.0.0.1")}},
		{{IP: net.ParseIP("169.254.169.254")}},
		{{IP: net.ParseIP("10.0.0.5")}},
		{{IP: net.ParseIP("172.16.0.1")}},
		{{IP: net.ParseIP("192.168.1.1")}},
		{{IP: net.ParseIP("100.64.1.2")}},
		{{IP: net.ParseIP("::1")}},
		{{IP: net.ParseIP("fc00::1")}},
		{{IP: net.ParseIP("fe80::1")}},
		{{IP: net.ParseIP("::ffff:127.0.0.1")}},
		{{IP: net.ParseIP("ff02::1")}},
		{{IP: net.ParseIP("93.184.216.34")}, {IP: net.ParseIP("10.0.0.1")}},
	}

	for _, addrs := range privateDNSCases {
		fetched := false
		h := &wellKnownConnectHandler{
			lookupIPAddr: func(context.Context, string) ([]net.IPAddr, error) {
				return addrs, nil
			},
			httpClient: &http.Client{
				Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
					fetched = true
					return nil, http.ErrServerClosed
				}),
			},
		}
		req := httptest.NewRequest(http.MethodGet, "/api/v1/well-known-connect?origin="+url.QueryEscape("https://evil.example"), nil)
		rec := httptest.NewRecorder()
		h.handle(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for %v, got %d (%s)", addrs, rec.Code, rec.Body.String())
		}
		if fetched {
			t.Fatalf("upstream fetch must not be called for blocked IP %v", addrs)
		}
	}

	badOriginCases := []struct {
		rawOrigin  string
		wantStatus int
	}{
		{"http://xpi.win", http.StatusBadRequest},
		{"https://xpi.win/", http.StatusBadRequest},
		{"https://xpi.win/path", http.StatusBadRequest},
		{"https://xpi.win?a=1", http.StatusBadRequest},
		{"https://xpi.win#frag", http.StatusBadRequest},
		{"https://user:pass@xpi.win", http.StatusBadRequest},
		{"https://localhost", http.StatusForbidden},
		{"https://sub.localhost", http.StatusForbidden},
		{"https://127.0.0.1", http.StatusForbidden},
		{"https://169.254.169.254", http.StatusForbidden},
		{"https://93.184.216.34", http.StatusBadRequest},
	}
	for _, tc := range badOriginCases {
		h := &wellKnownConnectHandler{lookupIPAddr: publicLookupStub}
		req := httptest.NewRequest(http.MethodGet, "/api/v1/well-known-connect?origin="+url.QueryEscape(tc.rawOrigin), nil)
		rec := httptest.NewRecorder()
		h.handle(rec, req)
		if rec.Code != tc.wantStatus {
			t.Fatalf("origin %q: expected %d, got %d (%s)", tc.rawOrigin, tc.wantStatus, rec.Code, rec.Body.String())
		}
	}

	// Missing or duplicate origin param -> 400
	for _, target := range []string{
		"/api/v1/well-known-connect",
		"/api/v1/well-known-connect?origin=https://xpi.win&origin=https://lotus.net",
	} {
		h := &wellKnownConnectHandler{lookupIPAddr: publicLookupStub}
		req := httptest.NewRequest(http.MethodGet, target, nil)
		rec := httptest.NewRecorder()
		h.handle(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("%s: expected 400, got %d", target, rec.Code)
		}
	}

	// Non-GET method -> 405 with Allow: GET
	{
		h := &wellKnownConnectHandler{lookupIPAddr: publicLookupStub}
		req := httptest.NewRequest(http.MethodPost, "/api/v1/well-known-connect?origin=https://xpi.win", nil)
		rec := httptest.NewRecorder()
		h.handle(rec, req)
		if rec.Code != http.StatusMethodNotAllowed {
			t.Fatalf("expected 405, got %d", rec.Code)
		}
		if got := rec.Header().Get("Allow"); got != "GET" {
			t.Fatalf("expected Allow: GET, got %q", got)
		}
	}
}

func TestWellKnownConnectRejectsRedirectsOversizeAndBadPayloads(t *testing.T) {
	// 1. Redirect -> 502 (using real httptest.NewTLSServer + CheckRedirect)
	redirectServer := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "https://127.0.0.1/secret", http.StatusFound)
	}))
	defer redirectServer.Close()

	redirectClient := redirectServer.Client()
	redirectTransport := redirectClient.Transport.(*http.Transport).Clone()
	redirectTransport.DialContext = func(ctx context.Context, network, _ string) (net.Conn, error) {
		var d net.Dialer
		return d.DialContext(ctx, network, redirectServer.Listener.Addr().String())
	}
	redirectClient.Transport = redirectTransport
	redirectClient.CheckRedirect = func(*http.Request, []*http.Request) error {
		return io.EOF
	}
	hRedirect := &wellKnownConnectHandler{
		lookupIPAddr: publicLookupStub,
		httpClient:   redirectClient,
	}
	{
		req := httptest.NewRequest(http.MethodGet, "/api/v1/well-known-connect?origin="+url.QueryEscape("https://redirect.example"), nil)
		rec := httptest.NewRecorder()
		hRedirect.handle(rec, req)
		if rec.Code != http.StatusBadGateway {
			t.Fatalf("redirect: expected 502, got %d (%s)", rec.Code, rec.Body.String())
		}
	}

	// 2. Upstream 404 -> 404
	{
		h := &wellKnownConnectHandler{
			lookupIPAddr: publicLookupStub,
			httpClient: &http.Client{
				Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
					return &http.Response{
						StatusCode: http.StatusNotFound,
						Header:     make(http.Header),
						Body:       io.NopCloser(strings.NewReader("not found")),
					}, nil
				}),
			},
		}
		req := httptest.NewRequest(http.MethodGet, "/api/v1/well-known-connect?origin="+url.QueryEscape("https://missing.example"), nil)
		rec := httptest.NewRecorder()
		h.handle(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("404: expected 404, got %d", rec.Code)
		}
	}

	// 3. >8KB body -> 502
	{
		oversized := bytes.Repeat([]byte("a"), wellKnownConnectMaxBytes+1)
		h := &wellKnownConnectHandler{
			lookupIPAddr: publicLookupStub,
			httpClient: &http.Client{
				Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
					resp := &http.Response{
						StatusCode:    http.StatusOK,
						ContentLength: -1,
						Header:        make(http.Header),
						Body:          io.NopCloser(bytes.NewReader(oversized)),
					}
					resp.Header.Set("Content-Type", "application/json")
					return resp, nil
				}),
			},
		}
		req := httptest.NewRequest(http.MethodGet, "/api/v1/well-known-connect?origin="+url.QueryEscape("https://huge.example"), nil)
		rec := httptest.NewRecorder()
		h.handle(rec, req)
		if rec.Code != http.StatusBadGateway {
			t.Fatalf("oversized: expected 502, got %d", rec.Code)
		}
	}

	// 4. Non-JSON Content-Type -> 502
	{
		h := &wellKnownConnectHandler{
			lookupIPAddr: publicLookupStub,
			httpClient: &http.Client{
				Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
					resp := &http.Response{
						StatusCode: http.StatusOK,
						Header:     make(http.Header),
						Body:       io.NopCloser(strings.NewReader(`{"version":1,"keys":[]}`)),
					}
					resp.Header.Set("Content-Type", "text/html")
					return resp, nil
				}),
			},
		}
		req := httptest.NewRequest(http.MethodGet, "/api/v1/well-known-connect?origin="+url.QueryEscape("https://html.example"), nil)
		rec := httptest.NewRecorder()
		h.handle(rec, req)
		if rec.Code != http.StatusBadGateway {
			t.Fatalf("non-json: expected 502, got %d", rec.Code)
		}
	}

	// 5. Invalid JSON & schema -> 502
	pubKey := testEd25519PublicKeyB64()
	invalidPayloads := []string{
		`{not-json`,
		`{"version":2,"keys":[{"kid":"k1","alg":"Ed25519","publicKey":"` + pubKey + `"}]}`,
		`{"version":1,"keys":[]}`,
		`{"version":1,"keys":[{"kid":"k1","alg":"RS256","publicKey":"` + pubKey + `"}]}`,
		`{"version":1,"keys":[{"kid":"","alg":"Ed25519","publicKey":"` + pubKey + `"}]}`,
		`{"version":1,"keys":[{"kid":"k1","alg":"Ed25519","publicKey":"not-32-bytes"}]}`,
	}
	for _, payload := range invalidPayloads {
		h := &wellKnownConnectHandler{
			lookupIPAddr: publicLookupStub,
			httpClient: &http.Client{
				Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
					resp := &http.Response{
						StatusCode: http.StatusOK,
						Header:     make(http.Header),
						Body:       io.NopCloser(strings.NewReader(payload)),
					}
					resp.Header.Set("Content-Type", "application/json")
					return resp, nil
				}),
			},
		}
		req := httptest.NewRequest(http.MethodGet, "/api/v1/well-known-connect?origin="+url.QueryEscape("https://bad.example"), nil)
		rec := httptest.NewRecorder()
		h.handle(rec, req)
		if rec.Code != http.StatusBadGateway {
			t.Fatalf("payload %s: expected 502, got %d", payload, rec.Code)
		}
	}
}
