package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/mail"
	"net/url"
	"strings"
	"time"
)

const resendSendEndpoint = "https://api.resend.com/emails"

type resendAccountMail struct {
	endpoint     string
	apiKey       string
	sender       string
	origin       string
	walletOrigin string
	client       *http.Client
}

func (m *resendAccountMail) configureWalletOrigin(raw string) error {
	if raw == "" {
		m.walletOrigin = ""
		return nil
	}
	origin, err := url.Parse(raw)
	if err != nil || origin.Scheme != "https" || origin.Hostname() == "" ||
		origin.User != nil || raw != "https://"+origin.Host || raw == m.origin {
		return errors.New("configure a canonical HTTPS Citizens wallet mail origin")
	}
	m.walletOrigin = raw
	return nil
}

// resendMailError contains only information safe to record in application logs.
type resendMailError struct {
	status    int
	retryable bool
}

func (e *resendMailError) Error() string {
	if e.status == 0 {
		return "Resend account email could not be submitted"
	}
	return fmt.Sprintf("Resend account email was not confirmed (HTTP %d)", e.status)
}

func (e *resendMailError) Retryable() bool { return e.retryable }

func newResendAccountMail(apiKey, sender, canonicalOrigin string) (*resendAccountMail, error) {
	origin, err := url.Parse(canonicalOrigin)
	if err != nil || origin.Scheme != "https" || origin.Hostname() == "" ||
		origin.User != nil || canonicalOrigin != "https://"+origin.Host {
		return nil, errors.New("configure a canonical HTTPS Citizens mail origin")
	}
	if apiKey == "" || strings.ContainsFunc(apiKey, func(r rune) bool { return r < '!' || r > '~' }) {
		return nil, errors.New("configure a Citizens Resend key")
	}
	if !bareMailAddress(sender) {
		return nil, errors.New("configure a verified Citizens sender mailbox")
	}
	return &resendAccountMail{
		endpoint: resendSendEndpoint,
		apiKey:   apiKey,
		sender:   (&mail.Address{Name: "Lotus", Address: sender}).String(),
		origin:   canonicalOrigin,
		client: &http.Client{
			Timeout:       5 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}, nil
}

// from is the same mail service with another sender. An empty one changes nothing.
func (m *resendAccountMail) from(sender string) (*resendAccountMail, error) {
	updates := *m
	if sender != "" {
		if !bareMailAddress(sender) {
			return nil, errors.New("configure a verified sender mailbox for Lotus Updates")
		}
		updates.sender = (&mail.Address{Name: "Lotus", Address: sender}).String()
	}
	return &updates, nil
}

func bareMailAddress(value string) bool {
	address, err := mail.ParseAddress(value)
	return err == nil && address.Name == "" && address.Address == value
}

func enrollmentAccountMailToken(link *url.URL) ([]byte, bool) {
	if (link.EscapedPath() != "/citizens/" && link.EscapedPath() != "/") || link.RawQuery != "" || link.ForceQuery {
		return nil, false
	}
	token, ok := strings.CutPrefix(link.Fragment, "enroll=")
	if !ok {
		return nil, false
	}
	raw, err := tokenEncoding.DecodeString(token)
	if err != nil || len(raw) != 32 || link.EscapedFragment() != "enroll="+tokenEncoding.EncodeToString(raw) {
		return nil, false
	}
	return raw, true
}

func existingAccountMailToken(link *url.URL) ([]byte, bool) {
	if link == nil || link.RawQuery != "" || link.ForceQuery {
		return nil, false
	}
	if link.EscapedPath() != "/citizens/" && link.EscapedPath() != "/" {
		return nil, false
	}
	token, ok := strings.CutPrefix(link.Fragment, "signin=")
	if !ok {
		return nil, false
	}
	raw, err := tokenEncoding.DecodeString(token)
	if err != nil || len(raw) != 32 || link.EscapedFragment() != "signin="+tokenEncoding.EncodeToString(raw) {
		return nil, false
	}
	return raw, true
}

// Send submits one account link. Retry with the same entry before the link
// expires to reuse its idempotency key. A newly issued link is a separate send.
func (m *resendAccountMail) Send(ctx context.Context, entry outboxEntry) error {
	var subject, action, path string
	switch entry.Kind {
	case "verification":
		subject, action, path = "Verify your Lotus account", "Verify your email", verifyPath
	case "password-reset":
		subject, action, path = "Reset your Lotus password", "Reset your password", resetPagePath
	case "email-change":
		subject, action, path = "Confirm your new Lotus email", "Confirm your email change", "/citizens/"
	case enrollmentMailKind:
		subject, action, path = "Finish setting up your Lotus account", "Finish creating your account", "/citizens/"
	case existingAccountMailKind:
		subject, action, path = "You already have a Lotus account", "You already have a Lotus account. Sign in", "/citizens/"
	default:
		return errors.New("invalid Citizens account email kind")
	}

	link, err := url.Parse(entry.URL)
	if err != nil || link.User != nil || strings.ContainsAny(entry.URL, "\r\n") || !bareMailAddress(entry.To) {
		return errors.New("invalid Citizens account email")
	}
	linkOrigin := link.Scheme + "://" + link.Host
	validOriginAndPath := linkOrigin == m.origin && link.EscapedPath() == path
	if !validOriginAndPath && (entry.Kind == enrollmentMailKind || entry.Kind == existingAccountMailKind) && m.walletOrigin != "" {
		validOriginAndPath = linkOrigin == m.walletOrigin && link.EscapedPath() == "/"
	}
	if !validOriginAndPath {
		return errors.New("invalid Citizens account email")
	}
	if entry.Kind == enrollmentMailKind {
		if _, valid := enrollmentAccountMailToken(link); !valid {
			return errors.New("invalid Citizens enrollment email")
		}
	}
	if entry.Kind == existingAccountMailKind {
		if _, valid := existingAccountMailToken(link); !valid {
			return errors.New("invalid Citizens existing-account email")
		}
	}

	bodyText := action + " using this link:\n\n" + link.String() +
		"\n\nThe link expires in 15 minutes. If you didn’t request it, you can ignore this email."
	if entry.Kind == existingAccountMailKind {
		bodyText = action + " using this link:\n\n" + link.String() +
			"\n\nIf you forgot your password, use Forgot password on the sign-in screen (note: resetting a forgotten password cannot unlock an existing cloud wallet backup without your Recovery Code). If you didn’t request this, you can ignore this email."
	}

	// Keep the link token and recipient out of provider-facing key metadata.
	key := sha256.Sum256([]byte(entry.To + "\x00" + entry.URL))
	return m.post(ctx, resendMessage{To: []string{entry.To}, Subject: subject, Text: bodyText}, fmt.Sprintf("citizens/%s/%x", entry.Kind, key))
}

type resendMessage struct {
	From    string            `json:"from"`
	To      []string          `json:"to"`
	Subject string            `json:"subject"`
	HTML    string            `json:"html,omitempty"`
	Text    string            `json:"text"`
	Headers map[string]string `json:"headers,omitempty"`
}

// post submits one message. The provider sends it once per key, for 24 hours.
func (m *resendAccountMail) post(ctx context.Context, message resendMessage, key string) error {
	message.From = m.sender
	payload, err := json.Marshal(message)
	if err != nil {
		return errors.New("could not encode Citizens email")
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, m.endpoint, bytes.NewReader(payload))
	if err != nil {
		return errors.New("could not create Citizens email request")
	}
	req.Header.Set("Authorization", "Bearer "+m.apiKey)
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", key)

	resp, err := m.client.Do(req)
	if err != nil {
		return &resendMailError{retryable: true}
	}
	defer resp.Body.Close()
	result := struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}{}
	decodeErr := json.NewDecoder(io.LimitReader(resp.Body, 8<<10)).Decode(&result)
	if resp.StatusCode >= 200 && resp.StatusCode < 300 && decodeErr == nil && strings.TrimSpace(result.ID) != "" {
		return nil
	}
	retryable := resp.StatusCode >= 500 ||
		resp.StatusCode == http.StatusRequestTimeout ||
		resp.StatusCode == http.StatusTooManyRequests ||
		(resp.StatusCode == http.StatusConflict && result.Name == "concurrent_idempotent_requests") ||
		(resp.StatusCode >= 200 && resp.StatusCode < 300)
	return &resendMailError{status: resp.StatusCode, retryable: retryable}
}
