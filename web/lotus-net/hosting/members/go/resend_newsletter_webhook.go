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

const resendNewsletterWebhookPath = "POST /api/member/webhooks/resend"

type resendNewsletterBlock struct {
	address, contact, reason string
	happenedAt               time.Time
}

var errResendNewsletterEvent = errors.New("invalid Resend contact event")

func parseResendNewsletterBlock(body []byte) (resendNewsletterBlock, error) {
	var event struct {
		Type      string    `json:"type"`
		CreatedAt time.Time `json:"created_at"`
		Data      struct {
			ID           string `json:"id"`
			Email        string `json:"email"`
			Unsubscribed *bool  `json:"unsubscribed"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &event); err != nil || event.Type == "" {
		return resendNewsletterBlock{}, errResendNewsletterEvent
	}
	block := resendNewsletterBlock{happenedAt: event.CreatedAt, address: normalizeEmail(event.Data.Email)}
	switch event.Type {
	case "contact.updated":
		if event.Data.Unsubscribed == nil {
			return resendNewsletterBlock{}, errResendNewsletterEvent
		}
		if !*event.Data.Unsubscribed {
			return resendNewsletterBlock{}, nil
		}
		block.contact, block.reason = event.Data.ID, "unsubscribed"
	case "contact.deleted":
		block.contact, block.reason = event.Data.ID, "contact_deleted"
	case "suppression.added":
		block.reason = "suppressed"
	default:
		return resendNewsletterBlock{}, nil
	}
	if block.address == "" || block.happenedAt.IsZero() ||
		(block.reason != "suppressed" && !resendSegmentIDPattern.MatchString(block.contact)) {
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
