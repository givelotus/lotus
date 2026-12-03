package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
)

type transport func(*http.Request) (*http.Response, error)

func (fn transport) RoundTrip(r *http.Request) (*http.Response, error) { return fn(r) }

func TestScopedAccountMail(t *testing.T) {
	const key = "citizens/enrollment/"
	const sender = `"Lotus" <accounts@lotus.net>`
	body, _ := json.Marshal(message{From: sender, To: []string{"test@lotus.net"},
		Subject: "Finish setting up your Lotus account",
		Text:    "Finish creating your account using this link:\n\nhttps://lotus.net/citizens/#enroll=test\n\nThe link expires in 15 minutes. If you didn’t request it, you can ignore this email.",
	})
	calls := 0
	server := relay{
		token: "internal", key: "provider", sender: sender, origin: "https://lotus.net",
		client: &http.Client{Transport: transport(func(req *http.Request) (*http.Response, error) {
			calls++
			if req.URL.String() != resendEndpoint || req.Method != http.MethodPost ||
				req.Header.Get("Authorization") != "Bearer provider" ||
				req.Header.Get("Idempotency-Key") != key+strings.Repeat("a", 64) {
				t.Error("Unexpected request to provider", req.Method, req.URL)
			}
			got, err := io.ReadAll(req.Body)
			if err != nil || !bytes.Equal(got, body) {
				t.Error("Unexpected body")
			}
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(`{"id":"confirmed"}`))}, nil
		})},
	}
	for _, tc := range []struct {
		name, method, path, auth string
		raw                      []byte
		want                     int
	}{
		{"account mail", "POST", "/emails", "Bearer internal", body, 200},
		{"without proof", "POST", "/emails", "Bearer wrong", body, 401},
		{"other route", "POST", "/newsletter", "Bearer internal", body, 404},
		{"encoded path", "POST", "/%65mails", "Bearer internal", body, 404},
		{"tunnel", "CONNECT", "/emails", "Bearer internal", body, 404},
		{"foreign URL", "POST", "/emails", "Bearer internal", bytes.ReplaceAll(body, []byte("https://lotus.net/"), []byte("https://evil.invalid/")), 400},
		{"arbitrary content", "POST", "/emails", "Bearer internal", bytes.ReplaceAll(body, []byte("The link expires"), []byte("A special deal")), 400},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, tc.path, bytes.NewReader(tc.raw))
			req.Header.Set("Authorization", tc.auth)
			req.Header.Set("Idempotency-Key", key+strings.Repeat("a", 64))
			req.Header.Set("Content-Type", "application/json")
			resp := httptest.NewRecorder()
			server.ServeHTTP(resp, req)
			if resp.Code != tc.want {
				t.Fatalf("status %d, expected %d", resp.Code, tc.want)
			}
		})
	}
	if calls != 1 {
		t.Fatalf("forwarded %d requests, expected 1", calls)
	}
}

func TestPublicResendAddresses(t *testing.T) {
	for _, text := range []string{"0.1.2.3", "127.0.0.1", "169.254.169.254", "10.70.0.9", "100.64.1.2", "224.0.0.1", "2001:4860::8888"} {
		if publicIPv4(netip.MustParseAddr(text)) {
			t.Error("accepted special address", text)
		}
	}
	if !publicIPv4(netip.MustParseAddr("104.18.38.190")) {
		t.Error("rejected public IPv4 address")
	}
}
