package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

const (
	resendTestKey    = "re_fixture_do_not_use"
	resendTestOrigin = "https://citizens.example.test"
	resendTestToken  = "fixture-token-not-for-logs"
)

type resendTestTransport func(*http.Request) (*http.Response, error)

func (f resendTestTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func fixtureResendAccountMail(t *testing.T, handler http.Handler) *resendAccountMail {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	endpoint, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	mailer, err := newResendAccountMail(resendTestKey, "news@example.test", resendTestOrigin)
	if err != nil {
		t.Fatal(err)
	}
	mailer.client.Transport = resendTestTransport(func(req *http.Request) (*http.Response, error) {
		if req.URL.String() != resendSendEndpoint {
			t.Errorf("unexpected Resend destination %s", req.URL)
			return nil, errors.New("unexpected destination")
		}
		request := req.Clone(req.Context())
		request.URL.Scheme = endpoint.Scheme
		request.URL.Host = endpoint.Host
		request.Host = endpoint.Host
		return server.Client().Transport.RoundTrip(request)
	})
	return mailer
}

func TestResendAccountMailPostsOneRecipientAndStableKey(t *testing.T) {
	type received struct {
		key     string
		payload struct {
			From, Subject, Text string
			To                  []string
		}
	}
	requests := make(chan received, 3)
	mailer := fixtureResendAccountMail(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/emails" ||
			r.Header.Get("Authorization") != "Bearer "+resendTestKey ||
			r.Header.Get("Accept") != "application/json" ||
			r.Header.Get("Content-Type") != "application/json" {
			t.Error("incorrect Resend request method, path or headers")
		}
		var actual received
		actual.key = r.Header.Get("Idempotency-Key")
		if err := json.NewDecoder(r.Body).Decode(&actual.payload); err != nil {
			t.Error("could not decode email request")
		}
		requests <- actual
		w.WriteHeader(http.StatusOK)
		fmt.Fprint(w, `{"id":"fixture-accepted"}`)
	}))

	verify := outboxEntry{To: "tester@example.test", Kind: "verification",
		URL: resendTestOrigin + "/api/auth/verify-email?token=" + resendTestToken}
	reset := outboxEntry{To: verify.To, Kind: "password-reset",
		URL: resendTestOrigin + "/review/reset-password/#reset=other-fixture-token"}
	for _, entry := range []outboxEntry{verify, verify, reset} {
		if err := mailer.Send(t.Context(), entry); err != nil {
			t.Fatal(err)
		}
	}
	first, second, third := <-requests, <-requests, <-requests
	for _, got := range []received{first, second, third} {
		if got.payload.From != `"Lotus" <news@example.test>` ||
			len(got.payload.To) != 1 || got.payload.To[0] != verify.To ||
			strings.Contains(got.key, resendTestToken) || strings.Contains(got.key, verify.To) {
			t.Error("email sender, single recipient, or idempotency key did not match the contract")
		}
	}
	if first.payload.Subject != "Verify your Lotus account" || !strings.Contains(first.payload.Text, verify.URL) ||
		third.payload.Subject != "Reset your Lotus password" || !strings.Contains(third.payload.Text, reset.URL) {
		t.Fatal("message did not contain its intended verification or reset link")
	}
	if !strings.HasPrefix(first.key, "citizens/verification/") || first.key != second.key || first.key == third.key {
		t.Fatal("same entry should reuse the key, and a different entry should use a distinct key")
	}
}

func TestResendAccountMailRejectsMismatchedLinksAndRedirect(t *testing.T) {
	mailer := fixtureResendAccountMail(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "https://another.example.test/collect", http.StatusTemporaryRedirect)
	}))
	for _, entry := range []outboxEntry{
		{To: "tester@example.test", Kind: "verification", URL: "http://citizens.example.test/api/auth/verify-email"},
		{To: "tester@example.test", Kind: "verification", URL: resendTestOrigin + ".another.example.test/api/auth/verify-email"},
		{To: "tester@example.test", Kind: "verification", URL: "https://user@" + strings.TrimPrefix(resendTestOrigin, "https://") + verifyPath},
		{To: "tester@example.test", Kind: "verification", URL: resendTestOrigin + "/review/reset-password/"},
		{To: "tester@example.test", Kind: "verification", URL: resendTestOrigin + "/api/auth/%76erify-email"},
		{To: "tester@example.test", Kind: "blast", URL: resendTestOrigin + verifyPath},
		{To: "a@example.test, b@example.test", Kind: "verification", URL: resendTestOrigin + verifyPath},
	} {
		var providerError *resendMailError
		if err := mailer.Send(t.Context(), entry); err == nil || errors.As(err, &providerError) {
			t.Fatalf("expected local rejection for malformed %s email", entry.Kind)
		}
	}

	err := mailer.Send(t.Context(), outboxEntry{To: "tester@example.test", Kind: "verification", URL: resendTestOrigin + verifyPath})
	var providerError *resendMailError
	if !errors.As(err, &providerError) || providerError.status != http.StatusTemporaryRedirect || providerError.Retryable() {
		t.Fatal("redirect must fail without contacting its target")
	}
}

func TestResendAccountMailClassifiesAndRedactsProviderErrors(t *testing.T) {
	for _, tc := range []struct {
		status    int
		name      string
		retryable bool
	}{
		{http.StatusUnauthorized, "validation_error", false},
		{http.StatusConflict, "invalid_idempotent_request", false},
		{http.StatusConflict, "concurrent_idempotent_requests", true},
		{http.StatusTooManyRequests, "rate_limit_exceeded", true},
		{http.StatusBadGateway, "application_error", true},
		{http.StatusOK, "missing confirmation", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			mailer := fixtureResendAccountMail(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.status)
				_ = json.NewEncoder(w).Encode(map[string]string{"name": tc.name, "message": resendTestToken + " " + resendTestKey})
			}))
			err := mailer.Send(t.Context(), outboxEntry{To: "tester@example.test", Kind: "verification",
				URL: resendTestOrigin + verifyPath + "?token=" + resendTestToken})
			var providerError *resendMailError
			if !errors.As(err, &providerError) || providerError.status != tc.status || providerError.Retryable() != tc.retryable {
				t.Fatalf("wrong classification for HTTP %d, %s", tc.status, tc.name)
			}
			if strings.Contains(err.Error(), resendTestKey) || strings.Contains(err.Error(), resendTestToken) ||
				strings.Contains(err.Error(), tc.name) {
				t.Fatal("provider error leaked sensitive details")
			}
		})
	}
}

func TestResendAccountMailTimeoutCanRepeatIdenticalRequest(t *testing.T) {
	mailer, err := newResendAccountMail(resendTestKey, "news@example.test", resendTestOrigin)
	if err != nil {
		t.Fatal(err)
	}
	var keys []string
	mailer.client.Transport = resendTestTransport(func(req *http.Request) (*http.Response, error) {
		keys = append(keys, req.Header.Get("Idempotency-Key"))
		return nil, errors.New("transport error with private details " + resendTestToken)
	})
	entry := outboxEntry{To: "tester@example.test", Kind: "verification", URL: resendTestOrigin + verifyPath + "?token=" + resendTestToken}
	for range 2 {
		err := mailer.Send(t.Context(), entry)
		var providerError *resendMailError
		if !errors.As(err, &providerError) || providerError.status != 0 || !providerError.Retryable() {
			t.Fatal("an unconfirmed transport error should allow retrying")
		}
		if strings.Contains(err.Error(), resendTestToken) {
			t.Fatal("transport error leaked sensitive details")
		}
	}
	newLink := entry
	newLink.URL += "-new"
	_ = mailer.Send(t.Context(), newLink)
	if len(keys) != 3 || keys[0] == "" || keys[1] != keys[0] || keys[2] == keys[0] {
		t.Fatal("a retry must retain its key and a separately issued verification link must use a new one")
	}
}

func TestResendAccountMailRequiresExactEnrollmentLink(t *testing.T) {
	mailer := fixtureResendAccountMail(t, http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("malformed enrollment link reached the provider")
	}))
	token := tokenEncoding.EncodeToString(make([]byte, 32))
	for _, suffix := range []string{
		"/citizens/#enroll=wrong-size",
		"/citizens/?extra=1#enroll=" + token,
		"/citizens/?#enroll=" + token,
		"/citizens/#other=1&enroll=" + token,
		"/citizens/#enroll=" + token + "&extra=1",
		"/citizens/#%65nroll=" + token,
		"/citizens/#enroll=" + token + "=",
		"/citizens#enroll=" + token,
	} {
		entry := outboxEntry{To: "tester@example.test", Kind: enrollmentMailKind, URL: resendTestOrigin + suffix}
		var providerError *resendMailError
		if err := mailer.Send(t.Context(), entry); err == nil || errors.As(err, &providerError) {
			t.Fatal("malformed enrollment link was not rejected locally")
		}
	}
}

func TestResendAccountMailAllowsConfiguredWalletOriginEnrollment(t *testing.T) {
	const walletOrigin = "https://wallet.example.test"
	token := tokenEncoding.EncodeToString(make([]byte, 32))
	var sent string
	mailer := fixtureResendAccountMail(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct{ Text string }
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		sent = body.Text
		w.WriteHeader(http.StatusOK)
		fmt.Fprint(w, `{"id":"wallet-enroll-ok"}`)
	}))
	if err := mailer.configureWalletOrigin(walletOrigin); err != nil {
		t.Fatal(err)
	}
	entry := outboxEntry{To: "tester@example.test", Kind: enrollmentMailKind, URL: walletOrigin + "/#enroll=" + token}
	if _, err := accountMailIssuance(entry); err != nil {
		t.Fatalf("accountMailIssuance rejected wallet enrollment link: %v", err)
	}
	if err := mailer.Send(t.Context(), entry); err != nil {
		t.Fatalf("Send rejected wallet enrollment link: %v", err)
	}
	if !strings.Contains(sent, entry.URL) {
		t.Fatalf("expected wallet enrollment URL in message body, got %q", sent)
	}
	for _, bad := range []outboxEntry{
		{To: "tester@example.test", Kind: enrollmentMailKind, URL: walletOrigin + "/citizens/#enroll=" + token},
		{To: "tester@example.test", Kind: enrollmentMailKind, URL: resendTestOrigin + "/#enroll=" + token},
		{To: "tester@example.test", Kind: "email-change", URL: walletOrigin + "/#email-change=" + token},
	} {
		if err := mailer.Send(t.Context(), bad); err == nil {
			t.Fatalf("expected rejection for %+v", bad)
		}
	}
}
