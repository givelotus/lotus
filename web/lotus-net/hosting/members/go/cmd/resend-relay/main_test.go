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
		token: "internal", key: "provider", sender: sender, origin: "https://lotus.net", walletOrigin: "https://wallet.lotus.net",
		client: &http.Client{Transport: transport(func(req *http.Request) (*http.Response, error) {
			calls++
			if req.URL.String() != resendEndpoint || req.Method != http.MethodPost ||
				req.Header.Get("Authorization") != "Bearer provider" ||
				req.Header.Get("Idempotency-Key") != key+strings.Repeat("a", 64) {
				t.Error("Unexpected request to provider", req.Method, req.URL)
			}
			got, err := io.ReadAll(req.Body)
			if err != nil || (!bytes.Equal(got, body) && !bytes.Equal(got, bytes.ReplaceAll(body, []byte("https://lotus.net/citizens/"), []byte("https://wallet.lotus.net/")))) {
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
		{"wallet enrollment mail", "POST", "/emails", "Bearer internal", bytes.ReplaceAll(body, []byte("https://lotus.net/citizens/"), []byte("https://wallet.lotus.net/")), 200},
		{"wallet wrong path", "POST", "/emails", "Bearer internal", bytes.ReplaceAll(body, []byte("https://lotus.net/citizens/"), []byte("https://wallet.lotus.net/citizens/")), 400},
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
	if calls != 2 {
		t.Fatalf("forwarded %d requests, expected 2", calls)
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

func TestScopedEmailChangeRelay(t *testing.T) {
	const sender = "Lotus <accounts@lotus.net>"
	token := strings.Repeat("A", 43) // canonical all-zero synthetic token
	key := "citizens/email-change/" + strings.Repeat("b", 64)
	entry := message{From: sender, To: []string{"fixture@example.test"}, Subject: "Confirm your new Lotus email",
		Text: "Confirm your email change using this link:\n\nhttps://lotus.net/citizens/#email-change=" + token + "\n\nThe link expires in 15 minutes. If you didn’t request it, you can ignore this email."}
	calls := 0
	server := relay{token: "fixture-internal", key: "fixture-provider", sender: sender, origin: "https://lotus.net", client: &http.Client{Transport: transport(func(req *http.Request) (*http.Response, error) {
		calls++
		if req.URL.String() != resendEndpoint || req.Header.Get("Idempotency-Key") != key {
			t.Fatal("unexpected relay request")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"id":"fixture"}`))}, nil
	})}}
	for _, tc := range []struct {
		name, replaceFrom, replaceTo string
		status                       int
	}{
		{"valid", "", "", 200},
		{"bad origin", "https://lotus.net", "https://untrusted.invalid", 400},
		{"wrong fragment", "email-change=", "enroll=", 400},
		{"wrong token", token, "short", 400},
		{"extra query", "/citizens/#", "/citizens/?x=1#", 400},
		{"subject", "Confirm your new Lotus email", "Other mail", 400},
	} {
		t.Run(tc.name, func(t *testing.T) {
			payload := entry
			if tc.replaceFrom != "" {
				payload.Text = strings.ReplaceAll(payload.Text, tc.replaceFrom, tc.replaceTo)
				payload.Subject = strings.ReplaceAll(payload.Subject, tc.replaceFrom, tc.replaceTo)
			}
			raw, _ := json.Marshal(payload)
			req := httptest.NewRequest("POST", "/emails", bytes.NewReader(raw))
			req.Header.Set("Authorization", "Bearer fixture-internal")
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Idempotency-Key", key)
			res := httptest.NewRecorder()
			server.ServeHTTP(res, req)
			if res.Code != tc.status {
				t.Fatalf("got %d want %d", res.Code, tc.status)
			}
		})
	}
	if calls != 1 {
		t.Fatal("relay forwarded an unqualified request")
	}
}

func TestUpdateMailNeedsOurUnsubscribeLink(t *testing.T) {
	const sender = `"Lotus" <updates@lotus.net>`
	const link = "https://citizens.lotus.net/api/v1/updates/unsubscribe/e169aa45-1ecf-4183-9955-b1499d5701d3"
	calls := 0
	server := relay{token: "internal", key: "provider", sender: `"Lotus" <accounts@lotus.net>`, updatesSender: sender, origin: "https://lotus.net",
		client: &http.Client{Transport: transport(func(*http.Request) (*http.Response, error) {
			calls++
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"id":"ok"}`))}, nil
		})}}
	for _, tc := range []struct {
		name   string
		change func(*message)
		want   int
	}{
		{"an update larger than account mail", func(m *message) { m.HTML += strings.Repeat("x", 100<<10) }, 200},
		{"link on the site's own origin", func(m *message) {
			own := strings.Replace(link, "citizens.", "", 1)
			m.HTML, m.Text, m.Headers.Unsubscribe = own, own, "<"+own+">"
		}, 200},
		{"no headers", func(m *message) { m.Headers = nil }, 400},
		{"no one-click", func(m *message) { m.Headers.UnsubscribePost = "" }, 400},
		{"no link in the text", func(m *message) { m.Text = "x" }, 400},
		{"no link in the HTML", func(m *message) { m.HTML = "x" }, 400},
		{"someone else's link", func(m *message) {
			other := strings.Replace(link, "lotus.net", "lotus.net.example", 1)
			m.HTML, m.Text, m.Headers.Unsubscribe = other, other, "<"+other+">"
		}, 400},
		{"two recipients", func(m *message) { m.To = append(m.To, "b@lotus.net") }, 400},
		{"another sender", func(m *message) { m.From = `"Lotus" <accounts@lotus.net>` }, 400},
		{"no subject", func(m *message) { m.Subject = " " }, 400},
	} {
		mail := message{From: sender, To: []string{"a@lotus.net"}, Subject: "News", HTML: link, Text: link,
			Headers: &headers{Unsubscribe: "<" + link + ">", UnsubscribePost: "List-Unsubscribe=One-Click"}}
		tc.change(&mail)
		raw, _ := json.Marshal(mail)
		req := httptest.NewRequest("POST", "/emails", bytes.NewReader(raw))
		req.Header.Set("Authorization", "Bearer internal")
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotency-Key", "citizens/updates/"+strings.Repeat("a", 64))
		resp := httptest.NewRecorder()
		server.ServeHTTP(resp, req)
		if resp.Code != tc.want {
			t.Errorf("%s: status %d, want %d", tc.name, resp.Code, tc.want)
		}
	}
	if calls != 2 {
		t.Errorf("%d requests reached the provider, want 2", calls)
	}
}
