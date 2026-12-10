package browserconnect

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"net/url"
	"strings"
	"sync"
	"time"
)

// QrSessionStatus is the polling state of a cross-device QR login session.
type QrSessionStatus string

const (
	QrStatusPending  QrSessionStatus = "pending"
	QrStatusApproved QrSessionStatus = "approved"
	QrStatusExpired  QrSessionStatus = "expired"
)

// CreateQrSessionOptions configures a cross-device QR authentication session.
type CreateQrSessionOptions struct {
	CreateChallengeOptions
	// CallbackURL is the same-origin HTTPS (or loopback HTTP if AllowLoopbackHTTP)
	// URL that the mobile wallet POSTs the signed AuthResult to.
	CallbackURL string
}

// QrSessionCreated is returned to the initiating desktop browser.
// PollToken is a desktop-private secret that MUST NEVER be encoded into AuthURI
// or shown in the QR code; bind it to the desktop browser via an HttpOnly cookie
// or private memory/header for GET poll and completion-token redemption.
type QrSessionCreated struct {
	SessionID string    `json:"sessionId"`
	PollToken string    `json:"pollToken"`
	AuthURI   string    `json:"authUri"`
	Challenge Challenge `json:"challenge"`
}

// QrPollResult is returned by QrSessionStore.Poll.
type QrPollResult struct {
	Status          QrSessionStatus `json:"status"`
	CompletionToken string          `json:"completionToken,omitempty"`
}

// QrSessionStore manages cross-device QR callback + desktop poll sessions.
//
// Security invariant (C4 / C20):
//   - PollToken is a separate server-generated initiating-browser secret NEVER
//     encoded into lotus-auth://auth/v1?... URIs.
//   - CompleteCallback (POST callback from mobile wallet) authenticates SOLELY
//     via nonce + BIP-340 proof (no desktop cookie or pollToken required).
//   - Poll and Redeem REQUIRE the desktop-private PollToken (verified in
//     constant time against its SHA-256 digest), preventing QR shoulder-surfing
//     session hijack.
type QrSessionStore interface {
	CreateSession(ctx context.Context, opts CreateQrSessionOptions) (QrSessionCreated, error)
	CompleteCallback(ctx context.Context, rawJSON []byte, opts VerifyAuthOptions) (VerifiedAuth, error)
	Poll(ctx context.Context, sessionID, pollToken string, now time.Time) (QrPollResult, error)
	Redeem(ctx context.Context, sessionID, pollToken, completionToken string, now time.Time) (VerifiedAuth, error)
}

// ValidateCallbackURL validates that callbackURL is an HTTPS URL (or loopback
// HTTP when allowLoopbackHTTP is true) on the exact same origin as expectedOrigin,
// with no userinfo or fragment.
func ValidateCallbackURL(callbackURL, expectedOrigin string, allowLoopbackHTTP bool) (string, error) {
	canonicalOrigin, err := NormalizeOrigin(expectedOrigin, allowLoopbackHTTP)
	if err != nil {
		return "", err
	}
	if len(callbackURL) == 0 || len(callbackURL) > 2048 || strings.TrimSpace(callbackURL) != callbackURL {
		return "", newAuthError(ErrInvalidChallenge, "Invalid callback URL.")
	}
	u, err := url.Parse(callbackURL)
	if err != nil || u.Scheme == "" || u.Host == "" || u.User != nil || u.Fragment != "" {
		return "", newAuthError(ErrInvalidChallenge, "Invalid callback URL.")
	}
	host := u.Hostname()
	isHTTPS := u.Scheme == "https"
	isLoopback := allowLoopbackHTTP && u.Scheme == "http" && isLoopbackHost(host)
	if !isHTTPS && !isLoopback {
		return "", newAuthError(ErrInvalidChallenge, "Callback URL must use HTTPS.")
	}
	hostPart := host
	if strings.Contains(host, ":") {
		hostPart = "[" + host + "]"
	}
	port := u.Port()
	cbOrigin := u.Scheme + "://" + hostPart
	if port != "" && !((u.Scheme == "https" && port == "443") || (u.Scheme == "http" && port == "80")) {
		cbOrigin += ":" + port
	}
	if cbOrigin != canonicalOrigin {
		return "", newAuthError(ErrOriginMismatch, "Callback URL origin does not match challenge origin.")
	}
	return callbackURL, nil
}

// BuildLotusAuthURI encodes a Challenge and validated same-origin callback URL
// into a lotus-auth://auth/v1?... deep-link / QR URI. It NEVER encodes any
// desktop-private pollToken or session secret.
func BuildLotusAuthURI(challenge Challenge, callbackURL string, allowLoopbackHTTP bool) (string, error) {
	if _, err := ValidateCallbackURL(callbackURL, challenge.Origin, allowLoopbackHTTP); err != nil {
		return "", err
	}
	q := url.Values{}
	q.Set("origin", challenge.Origin)
	q.Set("nonce", challenge.Nonce)
	q.Set("issuedAt", challenge.IssuedAt)
	q.Set("expiresAt", challenge.ExpiresAt)
	q.Set("action", challenge.Action)
	q.Set("callback", callbackURL)
	if challenge.Statement != "" {
		q.Set("statement", challenge.Statement)
	}
	if len(challenge.RequestedChains) > 0 {
		q.Set("requestedChains", strings.Join(challenge.RequestedChains, ","))
	}
	if len(challenge.RequestedFields) > 0 {
		q.Set("requestedFields", strings.Join(challenge.RequestedFields, ","))
	}
	if len(challenge.RequiredFields) > 0 {
		q.Set("requiredFields", strings.Join(challenge.RequiredFields, ","))
	}
	return "lotus-auth://auth/v1?" + q.Encode(), nil
}

type qrSessionEntry struct {
	sessionID        string
	challenge        Challenge
	expiresAt        time.Time
	pollTokenDigest  [32]byte
	approved         bool
	claimed          bool
	completionToken  string
	completionDigest [32]byte
	verified         *VerifiedAuth
}

// MemoryQrSessionStore is a thread-safe in-memory QrSessionStore.
type MemoryQrSessionStore struct {
	mu           sync.Mutex
	bySessionID  map[string]*qrSessionEntry
	byNonce      map[string]*qrSessionEntry
	nowFn        func() time.Time
}

// NewMemoryQrSessionStore creates a new in-memory QrSessionStore.
func NewMemoryQrSessionStore() *MemoryQrSessionStore {
	return &MemoryQrSessionStore{
		bySessionID: make(map[string]*qrSessionEntry),
		byNonce:     make(map[string]*qrSessionEntry),
		nowFn:       func() time.Time { return time.Now().UTC() },
	}
}

func (s *MemoryQrSessionStore) resolveNow(now time.Time) time.Time {
	if !now.IsZero() {
		return now.UTC()
	}
	if s.nowFn != nil {
		return s.nowFn().UTC()
	}
	return time.Now().UTC()
}

func (s *MemoryQrSessionStore) pruneLocked(now time.Time) {
	for id, entry := range s.bySessionID {
		if now.After(entry.expiresAt) || entry.claimed {
			delete(s.bySessionID, id)
			delete(s.byNonce, entry.challenge.Nonce)
		}
	}
}

// CreateSession issues a new QR authentication challenge, a desktop-private
// pollToken (stored only as its SHA-256 digest and never placed in AuthURI),
// and a lotus-auth://auth/v1?... URI.
func (s *MemoryQrSessionStore) CreateSession(_ context.Context, opts CreateQrSessionOptions) (QrSessionCreated, error) {
	challenge, err := CreateChallenge(opts.CreateChallengeOptions)
	if err != nil {
		return QrSessionCreated{}, err
	}
	authURI, err := BuildLotusAuthURI(challenge, opts.CallbackURL, opts.AllowLoopbackHTTP)
	if err != nil {
		return QrSessionCreated{}, err
	}
	expires, err := ParseTimestamp(challenge.ExpiresAt)
	if err != nil {
		return QrSessionCreated{}, err
	}

	var sidRaw [16]byte
	var pollRaw [32]byte
	if _, err := rand.Read(sidRaw[:]); err != nil {
		return QrSessionCreated{}, fmt.Errorf("generate sessionId: %w", err)
	}
	if _, err := rand.Read(pollRaw[:]); err != nil {
		return QrSessionCreated{}, fmt.Errorf("generate pollToken: %w", err)
	}
	sessionID := hex.EncodeToString(sidRaw[:])
	pollToken := base64.RawURLEncoding.EncodeToString(pollRaw[:])
	pollDigest := sha256.Sum256([]byte(pollToken))

	entry := &qrSessionEntry{
		sessionID:       sessionID,
		challenge:       challenge,
		expiresAt:       expires,
		pollTokenDigest: pollDigest,
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruneLocked(s.resolveNow(opts.Now))
	s.bySessionID[sessionID] = entry
	s.byNonce[challenge.Nonce] = entry

	return QrSessionCreated{
		SessionID: sessionID,
		PollToken: pollToken,
		AuthURI:   authURI,
		Challenge: challenge,
	}, nil
}

// CompleteCallback verifies an unauthenticated mobile wallet POST callback
// strictly via nonce + BIP-340 proof (no desktop cookie or pollToken required),
// atomically consumes the nonce, and marks the QR session approved with a
// single-use completion token.
func (s *MemoryQrSessionStore) CompleteCallback(_ context.Context, rawJSON []byte, opts VerifyAuthOptions) (VerifiedAuth, error) {
	result, err := ParseAuthResult(rawJSON, opts.MaxJSONBytes)
	if err != nil {
		return VerifiedAuth{}, err
	}
	if err := ValidateNonce(result.Nonce); err != nil {
		return VerifiedAuth{}, err
	}

	now := s.resolveNow(opts.Now)

	// Atomically remove nonce from byNonce so a failed or replayed callback
	// cannot reuse the challenge.
	s.mu.Lock()
	entry, ok := s.byNonce[result.Nonce]
	if ok {
		delete(s.byNonce, result.Nonce)
	}
	s.mu.Unlock()

	if !ok || now.After(entry.expiresAt) {
		return VerifiedAuth{}, newAuthError(ErrChallengeNotFound, "QR authentication challenge is invalid, expired, or already consumed.")
	}

	expectedOrigin := opts.ExpectedOrigin
	if expectedOrigin == "" {
		expectedOrigin = entry.challenge.Origin
	} else if expectedOrigin != entry.challenge.Origin {
		return VerifiedAuth{}, newAuthError(ErrOriginMismatch, "Stored challenge origin does not match expected origin.")
	}

	verifyOpts := opts
	verifyOpts.ExpectedOrigin = expectedOrigin
	verifyOpts.ExpectedNonce = entry.challenge.Nonce
	verifyOpts.ExpectedAction = entry.challenge.Action
	verifyOpts.ExpectedIssuedAt = entry.challenge.IssuedAt
	verifyOpts.ExpectedExpiresAt = entry.challenge.ExpiresAt
	verifyOpts.Now = now

	verified, err := VerifyAuthResult(result, verifyOpts)
	if err != nil {
		return VerifiedAuth{}, err
	}

	var compRaw [32]byte
	if _, err := rand.Read(compRaw[:]); err != nil {
		return VerifiedAuth{}, fmt.Errorf("generate completionToken: %w", err)
	}
	completionToken := base64.RawURLEncoding.EncodeToString(compRaw[:])
	completionDigest := sha256.Sum256([]byte(completionToken))

	s.mu.Lock()
	defer s.mu.Unlock()
	if entry.claimed || entry.approved || now.After(entry.expiresAt) {
		return VerifiedAuth{}, newAuthError(ErrChallengeNotFound, "QR authentication session is no longer active.")
	}
	verifiedCopy := verified
	entry.approved = true
	entry.completionToken = completionToken
	entry.completionDigest = completionDigest
	entry.verified = &verifiedCopy

	return verified, nil
}

// Poll checks the status of a QR session. Requires the desktop-private pollToken.
func (s *MemoryQrSessionStore) Poll(_ context.Context, sessionID, pollToken string, now time.Time) (QrPollResult, error) {
	if sessionID == "" || pollToken == "" {
		return QrPollResult{}, newAuthError(ErrUnauthorized, "sessionId and pollToken are required.")
	}
	current := s.resolveNow(now)
	gotDigest := sha256.Sum256([]byte(pollToken))

	s.mu.Lock()
	defer s.mu.Unlock()
	entry, ok := s.bySessionID[sessionID]
	if !ok {
		return QrPollResult{Status: QrStatusExpired}, nil
	}
	if subtle.ConstantTimeCompare(entry.pollTokenDigest[:], gotDigest[:]) != 1 {
		return QrPollResult{}, newAuthError(ErrUnauthorized, "Invalid pollToken.")
	}
	if entry.claimed || current.After(entry.expiresAt) {
		delete(s.bySessionID, sessionID)
		delete(s.byNonce, entry.challenge.Nonce)
		return QrPollResult{Status: QrStatusExpired}, nil
	}
	if !entry.approved {
		return QrPollResult{Status: QrStatusPending}, nil
	}
	return QrPollResult{
		Status:          QrStatusApproved,
		CompletionToken: entry.completionToken,
	}, nil
}

// Redeem atomically exchanges the desktop-private pollToken and single-use
// completionToken for the VerifiedAuth identity so the desktop RP tab can mint
// its session cookie.
func (s *MemoryQrSessionStore) Redeem(_ context.Context, sessionID, pollToken, completionToken string, now time.Time) (VerifiedAuth, error) {
	if sessionID == "" || pollToken == "" || completionToken == "" {
		return VerifiedAuth{}, newAuthError(ErrUnauthorized, "sessionId, pollToken, and completionToken are required.")
	}
	current := s.resolveNow(now)
	gotPoll := sha256.Sum256([]byte(pollToken))
	gotComp := sha256.Sum256([]byte(completionToken))

	s.mu.Lock()
	defer s.mu.Unlock()
	entry, ok := s.bySessionID[sessionID]
	if !ok || entry.claimed || current.After(entry.expiresAt) {
		if ok {
			delete(s.bySessionID, sessionID)
			delete(s.byNonce, entry.challenge.Nonce)
		}
		return VerifiedAuth{}, newAuthError(ErrChallengeNotFound, "QR session is expired or already redeemed.")
	}
	if subtle.ConstantTimeCompare(entry.pollTokenDigest[:], gotPoll[:]) != 1 {
		return VerifiedAuth{}, newAuthError(ErrUnauthorized, "Invalid pollToken.")
	}
	if !entry.approved || entry.verified == nil {
		return VerifiedAuth{}, newAuthError(ErrChallengeNotFound, "QR session has not been approved yet.")
	}
	if subtle.ConstantTimeCompare(entry.completionDigest[:], gotComp[:]) != 1 {
		return VerifiedAuth{}, newAuthError(ErrUnauthorized, "Invalid completionToken.")
	}

	entry.claimed = true
	verified := *entry.verified
	delete(s.bySessionID, sessionID)
	delete(s.byNonce, entry.challenge.Nonce)
	return verified, nil
}
