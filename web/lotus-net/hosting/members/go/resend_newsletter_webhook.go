package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	svix "github.com/svix/svix-webhooks/go"
)

//go:embed migrations/010_newsletter_resend_events.sql
var newsletterResendEventsMigration string

//go:embed migrations/030_update_blocks.sql
var updateBlocksMigration string

const resendNewsletterWebhookPath = "POST /api/member/webhooks/resend"

type resendNewsletterBlock struct {
	address, reason string
	happenedAt      time.Time
}

var errResendNewsletterEvent = errors.New("invalid Resend event")

// parseResendNewsletterBlock reads the events after which an address must get
// no more updates. Every other event, or a temporary bounce, is an empty block.
func parseResendNewsletterBlock(body []byte) (resendNewsletterBlock, error) {
	var event struct {
		Type      string    `json:"type"`
		CreatedAt time.Time `json:"created_at"`
		Data      struct {
			Email        string   `json:"email"`
			To           []string `json:"to"`
			Unsubscribed *bool    `json:"unsubscribed"`
			Bounce       struct {
				Type string `json:"type"`
			} `json:"bounce"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &event); err != nil || event.Type == "" {
		return resendNewsletterBlock{}, errResendNewsletterEvent
	}
	block := resendNewsletterBlock{happenedAt: event.CreatedAt}
	address := event.Data.Email
	switch event.Type {
	case "contact.updated":
		if event.Data.Unsubscribed == nil {
			return resendNewsletterBlock{}, errResendNewsletterEvent
		}
		if !*event.Data.Unsubscribed {
			return resendNewsletterBlock{}, nil
		}
		block.reason = "unsubscribed"
	case "contact.deleted":
		block.reason = "contact_deleted"
	case "suppression.added":
		block.reason = "suppressed"
	case "email.bounced", "email.suppressed", "email.complained":
		if event.Type == "email.bounced" && event.Data.Bounce.Type != "Permanent" {
			return resendNewsletterBlock{}, nil
		}
		block.reason = "suppressed"
		if event.Type == "email.complained" {
			block.reason = "unsubscribed"
		}
		// Every message of ours has one plain recipient. Any other event is about
		// mail that somebody else sent through the same provider account.
		if len(event.Data.To) != 1 || normalizeEmail(event.Data.To[0]) == "" {
			return resendNewsletterBlock{}, nil
		}
		address = event.Data.To[0]
	default:
		return resendNewsletterBlock{}, nil
	}
	block.address = normalizeEmail(address)
	if block.address == "" || block.happenedAt.IsZero() {
		return resendNewsletterBlock{}, errResendNewsletterEvent
	}
	return block, nil
}

func newResendNewsletterVerifier(secret string) (*svix.Webhook, error) {
	if !strings.HasPrefix(secret, "whsec_") {
		return nil, errors.New("invalid Citizens Resend webhook secret")
	}
	verifier, err := svix.NewWebhook(secret)
	if err != nil {
		return nil, errors.New("invalid Citizens Resend webhook secret")
	}
	return verifier, nil
}

func serveResendNewsletterWebhook(verifier *svix.Webhook, apply func(context.Context, string, resendNewsletterBlock) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		for _, name := range []string{"Svix-Id", "Svix-Timestamp", "Svix-Signature"} {
			if values := r.Header.Values(name); len(values) != 1 || values[0] == "" {
				http.Error(w, "Invalid webhook", http.StatusBadRequest)
				return
			}
		}
		message := r.Header.Get("Svix-Id")
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 16<<10))
		if err != nil || len(message) > 128 || verifier.Verify(body, r.Header) != nil {
			http.Error(w, "Invalid webhook", http.StatusBadRequest)
			return
		}
		block, err := parseResendNewsletterBlock(body)
		if err != nil {
			http.Error(w, "Invalid webhook", http.StatusBadRequest)
			return
		}
		if block.reason != "" {
			ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
			defer cancel()
			if err := apply(ctx, message, block); err != nil {
				http.Error(w, "Try again", http.StatusServiceUnavailable)
				return
			}
		}
		w.WriteHeader(http.StatusOK)
	}
}
