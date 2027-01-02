package main

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/mail"
	"net/netip"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"
)

const resendEndpoint = "https://api.resend.com/emails"
const mailLimit = 8 << 10

// An update carries a whole post twice, as HTML and as text.
const updateLimit = 4 << 20

var apiKeyPattern = regexp.MustCompile(`^re_[A-Za-z0-9_-]{16,128}$`)
var relayKeyPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)
var providerID = regexp.MustCompile("^[a-zA-Z0-9_-]{1,128}$")
var idempotencyKey = regexp.MustCompile(`^citizens/(verification|password-reset|enrollment|email-change|existing-account|updates)/[a-f0-9]{64}$`)

var accountMessage = map[string]struct{ subject, action, path string }{
	"verification":     {"Verify your Lotus account", "Verify your email", "/api/auth/verify-email"},
	"password-reset":   {"Reset your Lotus password", "Reset your password", "/review/reset-password/"},
	"enrollment":       {"Finish setting up your Lotus account", "Finish creating your account", "/citizens/"},
	"email-change":     {"Confirm your new Lotus email", "Confirm your email change", "/citizens/"},
	"existing-account": {"You already have a Lotus account", "You already have a Lotus account. Sign in", "/citizens/"},
}

var excludedIPv4 = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("240.0.0.0/4"),
}

type relay struct {
	token, key, sender, updatesSender, origin, walletOrigin string
	client                                                  *http.Client
}

type message struct {
	From    string   `json:"from"`
	To      []string `json:"to"`
	Subject string   `json:"subject"`
	HTML    string   `json:"html,omitempty"`
	Text    string   `json:"text"`
	Headers *headers `json:"headers,omitempty"`
}

type headers struct {
	Unsubscribe     string `json:"List-Unsubscribe"`
	UnsubscribePost string `json:"List-Unsubscribe-Post"`
}

var unsubscribePath = regexp.MustCompile(`^/api/v1/updates/unsubscribe/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)

// validateUpdate admits a message to one person who can stop it: our own
// unsubscribe link is in the headers, in the HTML and in the text.
func (s relay) validateUpdate(mail message) bool {
	if mail.From != s.updatesSender || len(mail.To) != 1 || mail.Headers == nil ||
		strings.TrimSpace(mail.Subject) == "" || strings.ContainsAny(mail.Subject, "\r\n") {
		return false
	}
	address, err := netmail(mail.To[0])
	if err != nil || address != mail.To[0] {
		return false
	}
	link, bracketed := strings.CutPrefix(mail.Headers.Unsubscribe, "<")
	link, closed := strings.CutSuffix(link, ">")
	path, ours := strings.CutPrefix(link, s.origin)
	if !ours {
		path, ours = strings.CutPrefix(link, strings.Replace(s.origin, "https://", "https://citizens.", 1))
	}
	return bracketed && closed && ours && unsubscribePath.MatchString(path) &&
		mail.Headers.UnsubscribePost == "List-Unsubscribe=One-Click" &&
		strings.Contains(mail.HTML, link) && strings.Contains(mail.Text, link)
}

func (s relay) validate(mail message, kind string) bool {
	if kind == "updates" {
		return s.validateUpdate(mail)
	}
	expected := accountMessage[kind]
	if mail.HTML != "" || mail.Headers != nil || mail.From != s.sender || len(mail.To) != 1 || mail.Subject != expected.subject {
		return false
	}
	address, err := netmail(mail.To[0])
	if err != nil || address != mail.To[0] {
		return false
	}
	expectedFooter := "The link expires in 15 minutes. If you didn’t request it, you can ignore this email."
	if kind == "existing-account" {
		expectedFooter = "If you forgot your password, use Forgot password on the sign-in screen (note: resetting a forgotten password cannot unlock an existing cloud wallet backup without your Recovery Code). If you didn’t request this, you can ignore this email."
	}
	parts := strings.Split(mail.Text, "\n\n")
	if len(parts) != 3 || parts[0] != expected.action+" using this link:" ||
		parts[2] != expectedFooter || strings.ContainsAny(parts[1], "\r\n") {
		return false
	}
	link, err := url.Parse(parts[1])
	if err != nil || link.User != nil {
		return false
	}
	linkOrigin := link.Scheme + "://" + link.Host
	validOriginAndPath := linkOrigin == s.origin && link.EscapedPath() == expected.path
	if !validOriginAndPath && kind == "enrollment" && s.walletOrigin != "" {
		validOriginAndPath = linkOrigin == s.walletOrigin && link.EscapedPath() == "/" &&
			link.RawQuery == "" && !link.ForceQuery && strings.HasPrefix(link.Fragment, "enroll=")
	}
	if !validOriginAndPath && kind == "existing-account" && s.walletOrigin != "" {
		validOriginAndPath = linkOrigin == s.walletOrigin && link.EscapedPath() == "/" &&
			link.RawQuery == "" && !link.ForceQuery && strings.HasPrefix(link.Fragment, "signin=")
	}
	if !validOriginAndPath {
		return false
	}
	if kind == "existing-account" {
		token, ok := strings.CutPrefix(link.Fragment, "signin=")
		if !ok || link.RawQuery != "" || link.ForceQuery || link.EscapedFragment() != "signin="+token {
			return false
		}
		raw, err := base64.RawURLEncoding.Strict().DecodeString(token)
		return err == nil && len(raw) == 32 && base64.RawURLEncoding.EncodeToString(raw) == token
	}
	if kind == "email-change" {
		token, ok := strings.CutPrefix(link.Fragment, "email-change=")
		if !ok || link.RawQuery != "" || link.ForceQuery || link.EscapedFragment() != "email-change="+token {
			return false
		}
		raw, err := base64.RawURLEncoding.Strict().DecodeString(token)
		return err == nil && len(raw) == 32 && base64.RawURLEncoding.EncodeToString(raw) == token
	}
	return true
}

func netmail(value string) (string, error) {
	address, err := mail.ParseAddress(value)
	if err != nil {
		return "", err
	}
	if address.Name != "" {
		return "", errors.New("unexpected display name")
	}
	return address.Address, nil
}

func (s relay) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method == http.MethodGet && r.RequestURI == "/readyz" {
		w.WriteHeader(http.StatusOK)
		return
	}
	if r.Method != http.MethodPost || r.RequestURI != "/emails" {
		http.NotFound(w, r)
		return
	}
	if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+s.token)) != 1 {
		http.Error(w, "Not authorized", http.StatusUnauthorized)
		return
	}
	match := idempotencyKey.FindStringSubmatch(r.Header.Get("Idempotency-Key"))
	if len(match) != 2 || r.Header.Get("Content-Type") != "application/json" {
		http.Error(w, "Invalid mail request", http.StatusBadRequest)
		return
	}
	limit := int64(mailLimit)
	if match[1] == "updates" {
		limit = updateLimit
	}
	input := http.MaxBytesReader(w, r.Body, limit)
	decoder := json.NewDecoder(input)
	decoder.DisallowUnknownFields()
	var mail message
	if decoder.Decode(&mail) != nil || decoder.Decode(new(any)) != io.EOF || !s.validate(mail, match[1]) {
		http.Error(w, "Invalid email", http.StatusBadRequest)
		return
	}
	wire, err := json.Marshal(mail)
	if err != nil {
		http.Error(w, "Cannot encode mail", http.StatusInternalServerError)
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodPost, resendEndpoint, bytes.NewReader(wire))
	if err != nil {
		http.Error(w, "Cannot submit mail", http.StatusBadGateway)
		return
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Authorization", "Bearer "+s.key)
	req.Header.Set("Idempotency-Key", match[0])
	response, err := s.client.Do(req)
	if err != nil {
		http.Error(w, "Mail service unavailable", http.StatusBadGateway)
		return
	}
	defer response.Body.Close()
	status := response.StatusCode
	if status >= 300 && status < 400 {
		http.Error(w, "Unexpected mail service response", http.StatusBadGateway)
		return
	}
	var result struct {
		ID   string `json:"id,omitempty"`
		Name string `json:"name,omitempty"`
	}
	if json.NewDecoder(io.LimitReader(response.Body, mailLimit)).Decode(&result) != nil {
		result.ID, result.Name = "", ""
	}
	if !providerID.MatchString(result.ID) {
		result.ID = ""
	}
	if result.Name != "concurrent_idempotent_requests" {
		result.Name = ""
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(result)
}

func publicIPv4(addr netip.Addr) bool {
	if !addr.Is4() || !addr.IsGlobalUnicast() || addr.IsPrivate() {
		return false
	}
	for _, denied := range excludedIPv4 {
		if denied.Contains(addr) {
			return false
		}
	}
	return true
}

func dialResend(ctx context.Context, network, authority string) (net.Conn, error) {
	if network != "tcp" || authority != "api.resend.com:443" {
		return nil, errors.New("unexpected mail authority")
	}
	addresses, err := net.DefaultResolver.LookupNetIP(ctx, "ip4", "api.resend.com")
	if err != nil {
		return nil, err
	}
	dialer := &net.Dialer{Timeout: 2 * time.Second, KeepAlive: 30 * time.Second}
	for _, addr := range addresses {
		if publicIPv4(addr) {
			conn, err := dialer.DialContext(ctx, "tcp4", net.JoinHostPort(addr.String(), "443"))
			if err == nil {
				return conn, nil
			}
		}
	}
	return nil, errors.New("mail service has no reachable public address")
}

func main() {
	key := os.Getenv("LOTUS_CITIZENS_RESEND_API_KEY")
	token := os.Getenv("LOTUS_CITIZENS_RESEND_RELAY_TOKEN")
	sender := os.Getenv("LOTUS_CITIZENS_RESEND_SENDER")
	updatesSender := os.Getenv("LOTUS_CITIZENS_UPDATES_SENDER")
	if updatesSender == "" {
		updatesSender = sender
	}
	origin := os.Getenv("LOTUS_CITIZENS_ORIGIN")
	walletOrigin := os.Getenv("LOTUS_CITIZENS_WALLET_ORIGIN")
	addr, err := netmail(sender)
	updatesAddr, updatesErr := netmail(updatesSender)
	page, parseErr := url.Parse(origin)
	if !apiKeyPattern.MatchString(key) || !relayKeyPattern.MatchString(token) ||
		err != nil || addr != sender || updatesErr != nil || updatesAddr != updatesSender || parseErr != nil || page.Scheme != "https" ||
		page.Hostname() == "" || origin != "https://"+page.Host {
		log.Fatal("invalid Citizens mail relay configuration")
	}
	if walletOrigin != "" {
		walletPage, walletErr := url.Parse(walletOrigin)
		if walletErr != nil || walletPage.Scheme != "https" || walletPage.Hostname() == "" ||
			walletPage.User != nil || walletOrigin != "https://"+walletPage.Host || walletOrigin == origin {
			log.Fatal("invalid Citizens mail relay wallet origin")
		}
	} else if host := page.Hostname(); host != "localhost" && net.ParseIP(host) == nil {
		walletOrigin = "https://wallet." + page.Host
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	transport.DialContext = dialResend
	handler := relay{
		token: token, key: key, sender: (&mail.Address{Name: "Lotus", Address: sender}).String(), updatesSender: (&mail.Address{Name: "Lotus", Address: updatesSender}).String(), origin: origin, walletOrigin: walletOrigin,
		client: &http.Client{Transport: transport, Timeout: 4 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
	}
	server := &http.Server{
		Addr: "0.0.0.0:8443", Handler: handler,
		ReadHeaderTimeout: 3 * time.Second, ReadTimeout: 5 * time.Second, WriteTimeout: 8 * time.Second,
		IdleTimeout: 20 * time.Second, MaxHeaderBytes: 8 << 10,
		ErrorLog: log.New(io.Discard, "", 0),
	}
	log.Fatal(server.ListenAndServeTLS("/var/run/tls/cert.pem", "/var/run/tls/key.pem"))
}
