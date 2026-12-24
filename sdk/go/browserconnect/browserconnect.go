// Package browserconnect implements server-side browser-connect/1
// (browser-connect-auth/1) challenge issuance, strict JSON validation,
// BIP-340 Schnorr signature verification, single-use challenge consumption,
// and optional desktop-private QR callback+poll session management.
package browserconnect

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	// Protocol is the canonical browser-connect wire protocol identifier.
	Protocol = "browser-connect/1"
	// AuthScheme is the canonical BIP-340 tagged hash domain and scheme string.
	AuthScheme = "browser-connect-auth/1"
	// AuthMethod is the RPC method name for wallet authentication.
	AuthMethod = "wallet_authenticate"
	// Placeholder used before Lotus mainnet had a genesis; LotusMainnetCAIP2 replaces it.
	retiredLotusMainnetCAIP2 = "bip122:000000000abc0cde58ee7e919d3d4de1"

	// ActionLogin, ActionSignup, and ActionLink are the allowed authentication actions.
	ActionLogin  = "login"
	ActionSignup = "signup"
	ActionLink   = "link"

	// DefaultChallengeTTL is the recommended 5-minute challenge lifetime.
	DefaultChallengeTTL = 5 * time.Minute
	// MaxChallengeLifetime is the normative 10-minute maximum challenge lifetime.
	MaxChallengeLifetime = 10 * time.Minute
	// DefaultFutureSkew is the maximum allowed future clock skew for issuedAt.
	DefaultFutureSkew = 60 * time.Second
	// MaxJSONBytes is the strict upper bound for auth JSON payloads.
	MaxJSONBytes = 4096
	// NonceBytes is the CSPRNG byte length for generated nonces (256 bits).
	NonceBytes = 32
	// MinNonceLength and MaxNonceLength bound valid nonce strings.
	MinNonceLength = 32
	MaxNonceLength = 128
	// MaxStatementLength bounds optional human-readable statements.
	MaxStatementLength = 280
)

// ErrorCode categorizes verification and validation failures.
type ErrorCode string

const (
	ErrInvalidJSON            ErrorCode = "INVALID_JSON"
	ErrInvalidScheme          ErrorCode = "INVALID_SCHEME"
	ErrInvalidPubkey          ErrorCode = "INVALID_PUBKEY"
	ErrInvalidSignatureFormat ErrorCode = "INVALID_SIGNATURE_FORMAT"
	ErrOriginMismatch         ErrorCode = "ORIGIN_MISMATCH"
	ErrNonceMismatch          ErrorCode = "NONCE_MISMATCH"
	ErrActionMismatch         ErrorCode = "ACTION_MISMATCH"
	ErrTimestampMismatch      ErrorCode = "TIMESTAMP_MISMATCH"
	ErrInvalidChallenge       ErrorCode = "INVALID_CHALLENGE"
	ErrExpired                ErrorCode = "EXPIRED"
	ErrSignatureInvalid       ErrorCode = "SIGNATURE_INVALID"
	ErrChallengeNotFound      ErrorCode = "CHALLENGE_NOT_FOUND"
	ErrUnauthorized           ErrorCode = "UNAUTHORIZED"
)

// AuthError is a structured error returned by browserconnect operations.
type AuthError struct {
	Code    ErrorCode
	Message string
}

func (e *AuthError) Error() string {
	return fmt.Sprintf("%s: %s", e.Code, e.Message)
}

func newAuthError(code ErrorCode, msg string) *AuthError {
	return &AuthError{Code: code, Message: msg}
}

// ErrorCodeOf extracts the ErrorCode from err if it is an *AuthError.
func ErrorCodeOf(err error) (ErrorCode, bool) {
	var ae *AuthError
	if errors.As(err, &ae) {
		return ae.Code, true
	}
	return "", false
}

var (
	nonceRe         = regexp.MustCompile(`^[A-Za-z0-9_-]{32,128}$`)
	hex64Re         = regexp.MustCompile(`^[0-9a-f]{64}$`)
	hex128Re        = regexp.MustCompile(`^[0-9a-f]{128}$`)
	rfc3339UTCRe    = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$`)
	caip2Re         = regexp.MustCompile(`^[a-z0-9-]{3,8}:[-a-zA-Z0-9]{1,32}$`)
	asciiOriginRe   = regexp.MustCompile(`^[\x21-\x7e]+$`)
	customKeyRe     = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_-]{0,31}$`)
	forbiddenStmtRe = regexp.MustCompile(`[\x00-\x1f\x7f-\x9f\x{2028}\x{2029}\x{202a}-\x{202e}\x{2066}-\x{2069}]`)
)

// CustomerInfoFields is the canonical allowlist of standard customerInfo field names.
var CustomerInfoFields = map[string]struct{}{
	"name":            {},
	"email":           {},
	"phone":           {},
	"shippingAddress": {},
}

var allowedAuthResultKeys = map[string]struct{}{
	"scheme":         {},
	"pubkey":         {},
	"signature":      {},
	"origin":         {},
	"nonce":          {},
	"issuedAt":       {},
	"expiresAt":      {},
	"action":         {},
	"chainAddresses": {},
	"customerInfo":   {},
}

var allowedCustomerInfoKeys = map[string]struct{}{
	"name":            {},
	"email":           {},
	"phone":           {},
	"shippingAddress": {},
	"custom":          {},
}

var allowedShippingAddressKeys = map[string]struct{}{
	"line1":      {},
	"line2":      {},
	"city":       {},
	"region":     {},
	"postalCode": {},
	"country":    {},
}

// CustomerShippingAddress holds unauthenticated, wallet-supplied shipping address fields.
type CustomerShippingAddress struct {
	Line1      string `json:"line1"`
	Line2      string `json:"line2,omitempty"`
	City       string `json:"city"`
	Region     string `json:"region,omitempty"`
	PostalCode string `json:"postalCode"`
	Country    string `json:"country"`
}

// CustomerInfo holds unauthenticated, wallet-supplied off-chain profile metadata.
// These fields are NOT covered by the 5-field BIP-340 challenge signature.
type CustomerInfo struct {
	Name            string                   `json:"name,omitempty"`
	Email           string                   `json:"email,omitempty"`
	Phone           string                   `json:"phone,omitempty"`
	ShippingAddress *CustomerShippingAddress `json:"shippingAddress,omitempty"`
	Custom          map[string]any           `json:"custom,omitempty"`
}

// Challenge represents a server-issued browser-connect/1 authentication challenge.
type Challenge struct {
	Protocol        string   `json:"protocol"`
	Method          string   `json:"method"`
	Origin          string   `json:"origin"`
	Nonce           string   `json:"nonce"`
	IssuedAt        string   `json:"issuedAt"`
	ExpiresAt       string   `json:"expiresAt"`
	Action          string   `json:"action"`
	Statement       string   `json:"statement,omitempty"`
	RequestedChains []string `json:"requestedChains,omitempty"`
	RequestedFields []string `json:"requestedFields,omitempty"`
	RequiredFields  []string `json:"requiredFields,omitempty"`
}

// CreateChallengeOptions configures challenge generation.
type CreateChallengeOptions struct {
	Origin            string
	Action            string
	TTL               time.Duration
	Statement         string
	RequestedChains   []string
	RequestedFields   []string
	RequiredFields    []string
	Now               time.Time
	AllowLoopbackHTTP bool
}

// AuthResult is the parsed WalletAuthenticateResult wire payload.
// ChainAddresses, when present, is canonically included in the BIP-340
// challenge signature as a claim by the sign-in key (not proof of address
// ownership). CustomerInfo is unauthenticated, wallet-supplied metadata
// outside the BIP-340 challenge signature.
type AuthResult struct {
	Scheme    string `json:"scheme"`
	Pubkey    string `json:"pubkey"`
	Signature string `json:"signature"`
	Origin    string `json:"origin"`
	Nonce     string `json:"nonce"`
	IssuedAt  string `json:"issuedAt"`
	ExpiresAt string `json:"expiresAt"`
	Action    string `json:"action"`

	// ChainAddresses is optional wallet-supplied metadata (CAIP-2 chain ID ->
	// address string) canonically signed in the BIP-340 challenge when present.
	// It is a claim by the sign-in key, not proof that the signer owns the address.
	ChainAddresses map[string]string `json:"chainAddresses,omitempty"`
	// CustomerInfo is optional, unauthenticated wallet-supplied profile metadata
	// outside the BIP-340 signature.
	CustomerInfo *CustomerInfo `json:"customerInfo,omitempty"`
}

// VerifyAuthOptions configures signature and challenge verification.
type VerifyAuthOptions struct {
	ExpectedOrigin    string
	ExpectedNonce     string
	ExpectedAction    string
	ExpectedIssuedAt  string
	ExpectedExpiresAt string
	AllowLoopbackHTTP bool
	Now               time.Time
	MaxJSONBytes      int
}

// VerifiedAuth is the result of a successful BIP-340 authentication verification.
type VerifiedAuth struct {
	Pubkey    string `json:"pubkey"`
	Origin    string `json:"origin"`
	Nonce     string `json:"nonce"`
	IssuedAt  string `json:"issuedAt"`
	ExpiresAt string `json:"expiresAt"`
	Action    string `json:"action"`
	DigestHex string `json:"digestHex"`

	// ChainAddresses is optional wallet-supplied metadata canonically covered
	// by the BIP-340 challenge signature when present. It is a claim by the
	// sign-in key, not proof that the signer owns the address.
	ChainAddresses map[string]string `json:"chainAddresses,omitempty"`
	// CustomerInfo is optional, unauthenticated wallet-supplied metadata
	// outside the BIP-340 challenge signature.
	CustomerInfo *CustomerInfo `json:"customerInfo,omitempty"`
}

// ChallengeStore provides atomic single-use challenge persistence.
type ChallengeStore interface {
	Put(ctx context.Context, challenge Challenge) error
	// Take atomically retrieves and deletes the challenge for nonce.
	// Returns (Challenge{}, false, nil) if the nonce does not exist or was already consumed.
	Take(ctx context.Context, nonce string) (Challenge, bool, error)
}

// FormatTimestamp formats t as canonical integer-second RFC 3339 UTC ("Z").
func FormatTimestamp(t time.Time) string {
	return t.UTC().Truncate(time.Second).Format(time.RFC3339)
}

// ParseTimestamp strictly parses an RFC 3339 UTC timestamp with 0..6 fractional digits.
func ParseTimestamp(value string) (time.Time, error) {
	if !rfc3339UTCRe.MatchString(value) {
		return time.Time{}, newAuthError(ErrInvalidChallenge, "Timestamp must be RFC 3339 UTC with 0..6 fractional digits.")
	}
	t, err := time.Parse(time.RFC3339Nano, value)
	if err != nil {
		return time.Time{}, newAuthError(ErrInvalidChallenge, "Invalid RFC 3339 timestamp.")
	}
	return t.UTC(), nil
}

// ValidateNonce strictly validates a nonce against ^[A-Za-z0-9_-]{32,128}$ (no trimming).
func ValidateNonce(nonce string) error {
	if !nonceRe.MatchString(nonce) {
		return newAuthError(ErrInvalidChallenge, "Nonce must match ^[A-Za-z0-9_-]{32,128}$.")
	}
	return nil
}

// ValidateAction checks that action is one of "login", "signup", or "link".
func ValidateAction(action string) error {
	switch action {
	case ActionLogin, ActionSignup, ActionLink:
		return nil
	default:
		return newAuthError(ErrInvalidChallenge, fmt.Sprintf("Unsupported action %q.", action))
	}
}

// ValidateCAIP2 validates a CAIP-2 chain identifier.
func ValidateCAIP2(chainID string) error {
	if chainID == "bip122:lotus" || strings.EqualFold(chainID, retiredLotusMainnetCAIP2) {
		return newAuthError(ErrInvalidChallenge, "This Lotus mainnet chain identifier is retired.")
	}
	if !caip2Re.MatchString(chainID) {
		return newAuthError(ErrInvalidChallenge, fmt.Sprintf("Invalid CAIP-2 chain identifier %q.", chainID))
	}
	return nil
}

func isLoopbackHost(host string) bool {
	return host == "localhost" || host == "127.0.0.1" || host == "::1"
}

// NormalizeOrigin strictly validates an already-canonical ASCII origin (no trimming).
// Accepts https:// everywhere, and http:// only on loopback hosts when allowLoopbackHTTP is true.
func NormalizeOrigin(origin string, allowLoopbackHTTP bool) (string, error) {
	if len(origin) == 0 || len(origin) > 255 || !asciiOriginRe.MatchString(origin) {
		return "", newAuthError(ErrOriginMismatch, "Invalid authentication origin.")
	}
	u, err := url.Parse(origin)
	if err != nil || u.Scheme == "" || u.Host == "" || u.User != nil || u.Path != "" || u.RawPath != "" || u.RawQuery != "" || u.Fragment != "" {
		return "", newAuthError(ErrOriginMismatch, "Invalid authentication origin.")
	}
	host := u.Hostname()
	if host == "" {
		return "", newAuthError(ErrOriginMismatch, "Invalid authentication origin.")
	}
	isHTTPS := u.Scheme == "https"
	isLoopback := allowLoopbackHTTP && u.Scheme == "http" && isLoopbackHost(host)
	if !isHTTPS && !isLoopback {
		return "", newAuthError(ErrOriginMismatch, "Authentication origin must use HTTPS.")
	}
	port := u.Port()
	if port != "" {
		if (u.Scheme == "https" && port == "443") || (u.Scheme == "http" && port == "80") {
			return "", newAuthError(ErrOriginMismatch, "Authentication origin must not include default port.")
		}
	}
	hostPart := host
	if strings.Contains(host, ":") {
		hostPart = "[" + host + "]"
	}
	canonical := u.Scheme + "://" + hostPart
	if port != "" {
		canonical += ":" + port
	}
	if canonical != origin {
		return "", newAuthError(ErrOriginMismatch, "Authentication origin must be canonical.")
	}
	return canonical, nil
}

func validateCustomerInfoFieldList(requested, required []string) error {
	reqSet := make(map[string]struct{}, len(requested))
	for _, f := range requested {
		if _, ok := CustomerInfoFields[f]; !ok {
			return newAuthError(ErrInvalidChallenge, fmt.Sprintf("Unknown requested field %q.", f))
		}
		reqSet[f] = struct{}{}
	}
	for _, f := range required {
		if _, ok := CustomerInfoFields[f]; !ok {
			return newAuthError(ErrInvalidChallenge, fmt.Sprintf("Unknown required field %q.", f))
		}
		if _, ok := reqSet[f]; !ok {
			return newAuthError(ErrInvalidChallenge, fmt.Sprintf("Required field %q must be included in requestedFields.", f))
		}
	}
	return nil
}

// CreateChallenge generates a new single-use browser-connect/1 challenge with a
// 256-bit CSPRNG nonce and canonical integer-second RFC 3339 Z timestamps.
func CreateChallenge(opts CreateChallengeOptions) (Challenge, error) {
	origin, err := NormalizeOrigin(opts.Origin, opts.AllowLoopbackHTTP)
	if err != nil {
		return Challenge{}, err
	}
	action := opts.Action
	if action == "" {
		action = ActionLogin
	}
	if err := ValidateAction(action); err != nil {
		return Challenge{}, err
	}
	ttl := opts.TTL
	if ttl == 0 {
		ttl = DefaultChallengeTTL
	}
	if ttl <= 0 || ttl > MaxChallengeLifetime {
		return Challenge{}, newAuthError(ErrInvalidChallenge, "Challenge TTL must be > 0 and <= 10 minutes.")
	}
	if opts.Statement != "" {
		if len(opts.Statement) > MaxStatementLength || strings.TrimSpace(opts.Statement) != opts.Statement || forbiddenStmtRe.MatchString(opts.Statement) {
			return Challenge{}, newAuthError(ErrInvalidChallenge, "Invalid statement.")
		}
	}
	for _, c := range opts.RequestedChains {
		if err := ValidateCAIP2(c); err != nil {
			return Challenge{}, err
		}
	}
	if err := validateCustomerInfoFieldList(opts.RequestedFields, opts.RequiredFields); err != nil {
		return Challenge{}, err
	}

	var nonceRaw [NonceBytes]byte
	if _, err := rand.Read(nonceRaw[:]); err != nil {
		return Challenge{}, fmt.Errorf("generate nonce: %w", err)
	}
	nonce := base64.RawURLEncoding.EncodeToString(nonceRaw[:])

	now := opts.Now
	if now.IsZero() {
		now = time.Now().UTC()
	} else {
		now = now.UTC()
	}
	issued := now.Truncate(time.Second)
	expires := issued.Add(ttl).Truncate(time.Second)
	if !expires.After(issued) || expires.Sub(issued) > MaxChallengeLifetime {
		return Challenge{}, newAuthError(ErrInvalidChallenge, "Challenge lifetime must be > 0 and <= 10 minutes.")
	}

	return Challenge{
		Protocol:        Protocol,
		Method:          AuthMethod,
		Origin:          origin,
		Nonce:           nonce,
		IssuedAt:        FormatTimestamp(issued),
		ExpiresAt:       FormatTimestamp(expires),
		Action:          action,
		Statement:       opts.Statement,
		RequestedChains: append([]string(nil), opts.RequestedChains...),
		RequestedFields: append([]string(nil), opts.RequestedFields...),
		RequiredFields:  append([]string(nil), opts.RequiredFields...),
	}, nil
}

func validateChainAddresses(chainAddresses map[string]string) error {
	if len(chainAddresses) == 0 || len(chainAddresses) > 16 {
		return newAuthError(ErrInvalidChallenge, "chainAddresses must contain between 1 and 16 entries.")
	}
	for chainID, addr := range chainAddresses {
		if err := ValidateCAIP2(chainID); err != nil {
			return err
		}
		if len(addr) == 0 || len(addr) > 256 || strings.TrimSpace(addr) != addr || forbiddenStmtRe.MatchString(addr) {
			return newAuthError(ErrInvalidChallenge, fmt.Sprintf("Invalid address for chain %q.", chainID))
		}
	}
	return nil
}

// BuildCanonicalChallenge builds the exact 6-line UTF-8 canonical challenge string
// for browser-connect-auth/1 without chainAddresses.
func BuildCanonicalChallenge(origin, nonce, issuedAt, expiresAt, action string, allowLoopbackHTTP bool) (string, error) {
	return BuildCanonicalChallengeWithAddresses(origin, nonce, issuedAt, expiresAt, action, nil, allowLoopbackHTTP)
}

// BuildCanonicalChallengeWithAddresses builds the exact UTF-8 canonical challenge
// string for browser-connect-auth/1, appending sorted chainAddress:<caip2>=<address>
// lines (ascending ASCII byte order) when chainAddresses is non-nil.
func BuildCanonicalChallengeWithAddresses(origin, nonce, issuedAt, expiresAt, action string, chainAddresses map[string]string, allowLoopbackHTTP bool) (string, error) {
	canonicalOrigin, err := NormalizeOrigin(origin, allowLoopbackHTTP)
	if err != nil {
		return "", err
	}
	if err := ValidateNonce(nonce); err != nil {
		return "", err
	}
	if err := ValidateAction(action); err != nil {
		return "", err
	}
	issued, err := ParseTimestamp(issuedAt)
	if err != nil {
		return "", err
	}
	expires, err := ParseTimestamp(expiresAt)
	if err != nil {
		return "", err
	}
	if !expires.After(issued) {
		return "", newAuthError(ErrInvalidChallenge, "expiresAt must be after issuedAt.")
	}
	if expires.Sub(issued) > MaxChallengeLifetime {
		return "", newAuthError(ErrInvalidChallenge, "Challenge lifetime exceeds 10 minutes.")
	}
	var b strings.Builder
	fmt.Fprintf(&b, "%s\norigin:%s\nnonce:%s\nissuedAt:%s\nexpiresAt:%s\naction:%s",
		AuthScheme, canonicalOrigin, nonce, issuedAt, expiresAt, action)
	if chainAddresses != nil {
		if err := validateChainAddresses(chainAddresses); err != nil {
			return "", err
		}
		keys := make([]string, 0, len(chainAddresses))
		for k := range chainAddresses {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			b.WriteString("\nchainAddress:")
			b.WriteString(k)
			b.WriteByte('=')
			b.WriteString(chainAddresses[k])
		}
	}
	return b.String(), nil
}

// ChallengeDigest computes the 32-byte BIP-340 tagged hash digest for
// browser-connect-auth/1 without chainAddresses.
func ChallengeDigest(origin, nonce, issuedAt, expiresAt, action string, allowLoopbackHTTP bool) ([32]byte, error) {
	return ChallengeDigestWithAddresses(origin, nonce, issuedAt, expiresAt, action, nil, allowLoopbackHTTP)
}

// ChallengeDigestWithAddresses computes the 32-byte BIP-340 tagged hash digest
// for browser-connect-auth/1, including canonical chainAddresses lines when
// chainAddresses is non-nil.
func ChallengeDigestWithAddresses(origin, nonce, issuedAt, expiresAt, action string, chainAddresses map[string]string, allowLoopbackHTTP bool) ([32]byte, error) {
	canonical, err := BuildCanonicalChallengeWithAddresses(origin, nonce, issuedAt, expiresAt, action, chainAddresses, allowLoopbackHTTP)
	if err != nil {
		return [32]byte{}, err
	}
	return TaggedHash(AuthScheme, []byte(canonical)), nil
}

// ParseAuthResult strictly parses raw JSON bytes into an AuthResult, enforcing
// the maxBytes limit (default 4096), valid UTF-8, no duplicate keys, no prototype
// keys, no unknown fields, and strict typing of optional chainAddresses and customerInfo.
func ParseAuthResult(raw []byte, maxBytes int) (AuthResult, error) {
	obj, err := parseStrictJSONObject(raw, maxBytes)
	if err != nil {
		return AuthResult{}, err
	}
	for k := range obj {
		if _, ok := allowedAuthResultKeys[k]; !ok {
			return AuthResult{}, newAuthError(ErrInvalidJSON, fmt.Sprintf("Unknown field %q in auth result.", k))
		}
	}

	reqStr := func(field string) (string, error) {
		v, ok := obj[field]
		if !ok {
			return "", newAuthError(ErrInvalidChallenge, fmt.Sprintf("Missing required field %q.", field))
		}
		s, ok := v.(string)
		if !ok {
			return "", newAuthError(ErrInvalidChallenge, fmt.Sprintf("Field %q must be a string.", field))
		}
		return s, nil
	}

	scheme, err := reqStr("scheme")
	if err != nil {
		return AuthResult{}, err
	}
	pubkey, err := reqStr("pubkey")
	if err != nil {
		return AuthResult{}, err
	}
	sig, err := reqStr("signature")
	if err != nil {
		return AuthResult{}, err
	}
	origin, err := reqStr("origin")
	if err != nil {
		return AuthResult{}, err
	}
	nonce, err := reqStr("nonce")
	if err != nil {
		return AuthResult{}, err
	}
	issuedAt, err := reqStr("issuedAt")
	if err != nil {
		return AuthResult{}, err
	}
	expiresAt, err := reqStr("expiresAt")
	if err != nil {
		return AuthResult{}, err
	}
	action, err := reqStr("action")
	if err != nil {
		return AuthResult{}, err
	}

	res := AuthResult{
		Scheme:    scheme,
		Pubkey:    pubkey,
		Signature: sig,
		Origin:    origin,
		Nonce:     nonce,
		IssuedAt:  issuedAt,
		ExpiresAt: expiresAt,
		Action:    action,
	}

	if rawChains, exists := obj["chainAddresses"]; exists {
		chainsMap, ok := rawChains.(map[string]any)
		if !ok {
			return AuthResult{}, newAuthError(ErrInvalidChallenge, "chainAddresses must be an object.")
		}
		parsedChains := make(map[string]string, len(chainsMap))
		for k, v := range chainsMap {
			addr, ok := v.(string)
			if !ok {
				return AuthResult{}, newAuthError(ErrInvalidChallenge, fmt.Sprintf("Invalid address for chain %q.", k))
			}
			parsedChains[k] = addr
		}
		if err := validateChainAddresses(parsedChains); err != nil {
			return AuthResult{}, err
		}
		res.ChainAddresses = parsedChains
	}

	if rawInfo, exists := obj["customerInfo"]; exists {
		infoMap, ok := rawInfo.(map[string]any)
		if !ok {
			return AuthResult{}, newAuthError(ErrInvalidChallenge, "customerInfo must be an object.")
		}
		ci, err := parseCustomerInfo(infoMap)
		if err != nil {
			return AuthResult{}, err
		}
		res.CustomerInfo = ci
	}

	return res, nil
}

func parseCustomerInfo(m map[string]any) (*CustomerInfo, error) {
	for k := range m {
		if _, ok := allowedCustomerInfoKeys[k]; !ok {
			return nil, newAuthError(ErrInvalidJSON, fmt.Sprintf("Unknown field %q in customerInfo.", k))
		}
	}
	ci := &CustomerInfo{}
	optStr := func(field string) (string, error) {
		v, ok := m[field]
		if !ok {
			return "", nil
		}
		s, ok := v.(string)
		if !ok {
			return "", newAuthError(ErrInvalidChallenge, fmt.Sprintf("customerInfo.%s must be a string.", field))
		}
		return s, nil
	}
	var err error
	if ci.Name, err = optStr("name"); err != nil {
		return nil, err
	}
	if ci.Email, err = optStr("email"); err != nil {
		return nil, err
	}
	if ci.Phone, err = optStr("phone"); err != nil {
		return nil, err
	}
	if rawAddr, ok := m["shippingAddress"]; ok {
		addrMap, ok := rawAddr.(map[string]any)
		if !ok {
			return nil, newAuthError(ErrInvalidChallenge, "customerInfo.shippingAddress must be an object.")
		}
		for k := range addrMap {
			if _, ok := allowedShippingAddressKeys[k]; !ok {
				return nil, newAuthError(ErrInvalidJSON, fmt.Sprintf("Unknown field %q in shippingAddress.", k))
			}
		}
		reqAddrStr := func(field string) (string, error) {
			v, ok := addrMap[field]
			if !ok {
				return "", newAuthError(ErrInvalidChallenge, fmt.Sprintf("Missing shippingAddress.%s.", field))
			}
			s, ok := v.(string)
			if !ok || s == "" {
				return "", newAuthError(ErrInvalidChallenge, fmt.Sprintf("shippingAddress.%s must be a non-empty string.", field))
			}
			return s, nil
		}
		optAddrStr := func(field string) (string, error) {
			v, ok := addrMap[field]
			if !ok {
				return "", nil
			}
			s, ok := v.(string)
			if !ok {
				return "", newAuthError(ErrInvalidChallenge, fmt.Sprintf("shippingAddress.%s must be a string.", field))
			}
			return s, nil
		}
		addr := &CustomerShippingAddress{}
		if addr.Line1, err = reqAddrStr("line1"); err != nil {
			return nil, err
		}
		if addr.Line2, err = optAddrStr("line2"); err != nil {
			return nil, err
		}
		if addr.City, err = reqAddrStr("city"); err != nil {
			return nil, err
		}
		if addr.Region, err = optAddrStr("region"); err != nil {
			return nil, err
		}
		if addr.PostalCode, err = reqAddrStr("postalCode"); err != nil {
			return nil, err
		}
		if addr.Country, err = reqAddrStr("country"); err != nil {
			return nil, err
		}
		ci.ShippingAddress = addr
	}
	if rawCustom, ok := m["custom"]; ok {
		customMap, ok := rawCustom.(map[string]any)
		if !ok {
			return nil, newAuthError(ErrInvalidChallenge, "customerInfo.custom must be an object.")
		}
		parsedCustom := make(map[string]any, len(customMap))
		for k, v := range customMap {
			if !customKeyRe.MatchString(k) {
				return nil, newAuthError(ErrInvalidChallenge, fmt.Sprintf("Invalid customerInfo.custom key %q.", k))
			}
			switch v.(type) {
			case string, bool:
				parsedCustom[k] = v
			default:
				return nil, newAuthError(ErrInvalidChallenge, fmt.Sprintf("customerInfo.custom.%s must be string or boolean.", k))
			}
		}
		ci.Custom = parsedCustom
	}
	return ci, nil
}

// VerifyAuth strictly parses rawJSON and verifies the browser-connect-auth/1
// BIP-340 Schnorr proof against opts.
func VerifyAuth(rawJSON []byte, opts VerifyAuthOptions) (VerifiedAuth, error) {
	result, err := ParseAuthResult(rawJSON, opts.MaxJSONBytes)
	if err != nil {
		return VerifiedAuth{}, err
	}
	return VerifyAuthResult(result, opts)
}

// VerifyAuthResult verifies a pre-parsed AuthResult against opts.
func VerifyAuthResult(result AuthResult, opts VerifyAuthOptions) (VerifiedAuth, error) {
	if result.Scheme != AuthScheme {
		return VerifiedAuth{}, newAuthError(ErrInvalidScheme, fmt.Sprintf("Expected scheme %q, got %q.", AuthScheme, result.Scheme))
	}
	if !hex64Re.MatchString(result.Pubkey) {
		return VerifiedAuth{}, newAuthError(ErrInvalidPubkey, "pubkey must be 64 lowercase hex characters.")
	}
	if !hex128Re.MatchString(result.Signature) {
		return VerifiedAuth{}, newAuthError(ErrInvalidSignatureFormat, "signature must be 128 lowercase hex characters.")
	}

	expectedOrigin, err := NormalizeOrigin(opts.ExpectedOrigin, opts.AllowLoopbackHTTP)
	if err != nil {
		return VerifiedAuth{}, err
	}
	responseOrigin, err := NormalizeOrigin(result.Origin, opts.AllowLoopbackHTTP)
	if err != nil {
		return VerifiedAuth{}, err
	}
	if responseOrigin != expectedOrigin {
		return VerifiedAuth{}, newAuthError(ErrOriginMismatch, fmt.Sprintf("Origin mismatch: expected %q, got %q.", expectedOrigin, responseOrigin))
	}

	if err := ValidateNonce(result.Nonce); err != nil {
		return VerifiedAuth{}, err
	}
	if opts.ExpectedNonce != "" && result.Nonce != opts.ExpectedNonce {
		return VerifiedAuth{}, newAuthError(ErrNonceMismatch, "Nonce does not match expected challenge.")
	}
	if err := ValidateAction(result.Action); err != nil {
		return VerifiedAuth{}, err
	}
	if opts.ExpectedAction != "" && result.Action != opts.ExpectedAction {
		return VerifiedAuth{}, newAuthError(ErrActionMismatch, "Action does not match expected challenge.")
	}
	if opts.ExpectedIssuedAt != "" && result.IssuedAt != opts.ExpectedIssuedAt {
		return VerifiedAuth{}, newAuthError(ErrTimestampMismatch, "issuedAt does not match expected challenge.")
	}
	if opts.ExpectedExpiresAt != "" && result.ExpiresAt != opts.ExpectedExpiresAt {
		return VerifiedAuth{}, newAuthError(ErrTimestampMismatch, "expiresAt does not match expected challenge.")
	}

	issued, err := ParseTimestamp(result.IssuedAt)
	if err != nil {
		return VerifiedAuth{}, err
	}
	expires, err := ParseTimestamp(result.ExpiresAt)
	if err != nil {
		return VerifiedAuth{}, err
	}
	if !expires.After(issued) || expires.Sub(issued) > MaxChallengeLifetime {
		return VerifiedAuth{}, newAuthError(ErrInvalidChallenge, "Challenge lifetime must be > 0 and <= 10 minutes.")
	}

	now := opts.Now
	if now.IsZero() {
		now = time.Now().UTC()
	} else {
		now = now.UTC()
	}
	if issued.After(now.Add(DefaultFutureSkew)) {
		return VerifiedAuth{}, newAuthError(ErrInvalidChallenge, "Challenge issuedAt is too far in the future.")
	}
	if now.After(expires) {
		return VerifiedAuth{}, newAuthError(ErrExpired, "Authentication challenge has expired.")
	}

	digest, err := ChallengeDigestWithAddresses(responseOrigin, result.Nonce, result.IssuedAt, result.ExpiresAt, result.Action, result.ChainAddresses, opts.AllowLoopbackHTTP)
	if err != nil {
		return VerifiedAuth{}, err
	}

	pubSlice, _ := hex.DecodeString(result.Pubkey)
	sigSlice, _ := hex.DecodeString(result.Signature)
	var pubkey [32]byte
	var sig [64]byte
	copy(pubkey[:], pubSlice)
	copy(sig[:], sigSlice)

	if !VerifyBIP340(pubkey, digest, sig) {
		return VerifiedAuth{}, newAuthError(ErrSignatureInvalid, "BIP-340 Schnorr signature verification failed.")
	}

	return VerifiedAuth{
		Pubkey:         result.Pubkey,
		Origin:         responseOrigin,
		Nonce:          result.Nonce,
		IssuedAt:       result.IssuedAt,
		ExpiresAt:      result.ExpiresAt,
		Action:         result.Action,
		DigestHex:      hex.EncodeToString(digest[:]),
		ChainAddresses: result.ChainAddresses,
		CustomerInfo:   result.CustomerInfo,
	}, nil
}

// VerifyAuthWithStore strictly pre-parses rawJSON once, validates the nonce regex
// BEFORE atomically consuming the challenge via store.Take, and then verifies the
// signature and all challenge bindings against the stored Challenge.
func VerifyAuthWithStore(ctx context.Context, store ChallengeStore, rawJSON []byte, opts VerifyAuthOptions) (VerifiedAuth, error) {
	if store == nil {
		return VerifiedAuth{}, newAuthError(ErrInvalidChallenge, "ChallengeStore is required.")
	}
	result, err := ParseAuthResult(rawJSON, opts.MaxJSONBytes)
	if err != nil {
		return VerifiedAuth{}, err
	}
	if err := ValidateNonce(result.Nonce); err != nil {
		return VerifiedAuth{}, err
	}

	challenge, found, err := store.Take(ctx, result.Nonce)
	if err != nil {
		return VerifiedAuth{}, err
	}
	if !found {
		return VerifiedAuth{}, newAuthError(ErrChallengeNotFound, "Authentication challenge is invalid, expired, or already consumed.")
	}

	expectedOrigin := opts.ExpectedOrigin
	if expectedOrigin == "" {
		expectedOrigin = challenge.Origin
	} else if expectedOrigin != challenge.Origin {
		return VerifiedAuth{}, newAuthError(ErrOriginMismatch, "Stored challenge origin does not match expected origin.")
	}

	verifyOpts := opts
	verifyOpts.ExpectedOrigin = expectedOrigin
	verifyOpts.ExpectedNonce = challenge.Nonce
	verifyOpts.ExpectedAction = challenge.Action
	verifyOpts.ExpectedIssuedAt = challenge.IssuedAt
	verifyOpts.ExpectedExpiresAt = challenge.ExpiresAt

	return VerifyAuthResult(result, verifyOpts)
}

// MemoryChallengeStore is a thread-safe in-memory ChallengeStore suitable for
// single-instance servers and tests.
type MemoryChallengeStore struct {
	mu    sync.Mutex
	items map[string]storedChallenge
	nowFn func() time.Time
}

type storedChallenge struct {
	challenge Challenge
	expiresAt time.Time
}

// NewMemoryChallengeStore creates a new in-memory ChallengeStore.
func NewMemoryChallengeStore() *MemoryChallengeStore {
	return &MemoryChallengeStore{
		items: make(map[string]storedChallenge),
		nowFn: func() time.Time { return time.Now().UTC() },
	}
}

func (s *MemoryChallengeStore) now() time.Time {
	if s.nowFn != nil {
		return s.nowFn().UTC()
	}
	return time.Now().UTC()
}

func (s *MemoryChallengeStore) pruneLocked(now time.Time) {
	for k, v := range s.items {
		if now.After(v.expiresAt) {
			delete(s.items, k)
		}
	}
}

// Put stores a challenge keyed by its nonce.
func (s *MemoryChallengeStore) Put(_ context.Context, challenge Challenge) error {
	if err := ValidateNonce(challenge.Nonce); err != nil {
		return err
	}
	expires, err := ParseTimestamp(challenge.ExpiresAt)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	s.pruneLocked(now)
	if _, exists := s.items[challenge.Nonce]; exists {
		return newAuthError(ErrInvalidChallenge, "Duplicate challenge nonce.")
	}
	s.items[challenge.Nonce] = storedChallenge{
		challenge: challenge,
		expiresAt: expires,
	}
	return nil
}

// Take atomically consumes and returns the challenge for nonce.
func (s *MemoryChallengeStore) Take(_ context.Context, nonce string) (Challenge, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	s.pruneLocked(now)
	item, ok := s.items[nonce]
	if !ok {
		return Challenge{}, false, nil
	}
	delete(s.items, nonce)
	if now.After(item.expiresAt) {
		return Challenge{}, false, nil
	}
	return item.challenge, true, nil
}
