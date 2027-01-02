package main

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

const testResendWebhookSecret = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"
const testResendContactID = "e169aa45-1ecf-4183-9955-b1499d5701d3"

func signedResendEvent(t *testing.T, body, message string, at time.Time) *http.Request {
	t.Helper()
	verifier, err := newResendNewsletterVerifier(testResendWebhookSecret)
	if err != nil {
		t.Fatal(err)
	}
	signature, err := verifier.Sign(message, at, []byte(body))
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodPost, "/api/member/webhooks/resend", strings.NewReader(body))
	r.Header.Set("Svix-Id", message)
	r.Header.Set("Svix-Timestamp", strconv.FormatInt(at.Unix(), 10))
	r.Header.Set("Svix-Signature", signature)
	return r
}

func resendTestContactEvent(email, eventType, unsubscribed string) string {
	return `{"type":"` + eventType + `","created_at":"2026-11-17T19:32:22.980Z","data":{"id":"` +
		testResendContactID + `","email":"` + email + `","unsubscribed":` + unsubscribed + `}}`
}

func TestResendNewsletterWebhook(t *testing.T) {
	body := resendTestContactEvent("TEST@example.test", "contact.updated", "true")
	verifier, err := newResendNewsletterVerifier(testResendWebhookSecret)
	if err != nil {
		t.Fatal(err)
	}
	var calls int
	handler := serveResendNewsletterWebhook(verifier, func(_ context.Context, message string, block resendNewsletterBlock) error {
		calls++
		if message != "msg_fixture" || block.address != "test@example.test" ||
			block.reason != "unsubscribed" || block.happenedAt.IsZero() {
			t.Fatal("event identity or consent direction was lost")
		}
		if calls > 1 {
			return errors.New("hidden test DB error")
		}
		return nil
	})
	now := time.Now()
	check := func(r *http.Request, want int) {
		t.Helper()
		reply := httptest.NewRecorder()
		handler.ServeHTTP(reply, r)
		if reply.Code != want || reply.Header().Get("Cache-Control") != "no-store" ||
			strings.Contains(reply.Body.String(), "hidden") {
			t.Fatalf("callback returned %d, expected %d", reply.Code, want)
		}
	}

	check(httptest.NewRequest(http.MethodPost, "/api/member/webhooks/resend", nil), 400)
	check(signedResendEvent(t, body, "msg_fixture", now.Add(-10*time.Minute)), 400)
	changed := signedResendEvent(t, body, "msg_fixture", now)
	changed.Body = httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body+" ")).Body
	check(changed, 400)
	duplicated := signedResendEvent(t, body, "msg_fixture", now)
	duplicated.Header.Add("Svix-Id", "msg_other")
	check(duplicated, 400)
	check(signedResendEvent(t, strings.Repeat(" ", 16<<10)+body, "msg_fixture", now), 400)
	check(signedResendEvent(t, "{", "msg_fixture", now), 400)
	check(signedResendEvent(t, resendTestContactEvent("TEST@example.test", "contact.updated", "false"), "msg_fixture", now), 200)
	check(signedResendEvent(t, resendTestContactEvent("TEST@example.test", "suppression.removed", "true"), "msg_fixture", now), 200)
	mailEvent := func(kind, to, bounce string) string {
		return `{"type":"` + kind + `","created_at":"2026-11-17T19:32:22.980Z","data":{"to":[` + to + `],"bounce":{"type":"` + bounce + `"}}}`
	}
	check(signedResendEvent(t, mailEvent("email.bounced", `"test@example.test"`, "Temporary"), "msg_fixture", now), 200)
	check(signedResendEvent(t, mailEvent("email.bounced", `"test@example.test","b@example.test"`, "Permanent"), "msg_fixture", now), 200)
	check(signedResendEvent(t, mailEvent("email.delivered", `"test@example.test"`, ""), "msg_fixture", now), 200)
	for body, want := range map[string]string{
		mailEvent("email.bounced", `"Test@example.test"`, "Permanent"): "suppressed",
		mailEvent("email.suppressed", `"test@example.test"`, ""):       "suppressed",
		mailEvent("email.complained", `"test@example.test"`, ""):       "unsubscribed",
	} {
		if block, err := parseResendNewsletterBlock([]byte(body)); err != nil || block.reason != want || block.address != "test@example.test" {
			t.Errorf("%s: %+v, %v", body, block, err)
		}
	}
	if calls != 0 {
		t.Fatal("non-negative or invalid callback wrote provider state")
	}
	check(signedResendEvent(t, body, "msg_fixture", now), 200)
	check(signedResendEvent(t, body, "msg_fixture", now), 503)
}
