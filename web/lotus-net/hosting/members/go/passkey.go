package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/net/publicsuffix"
)

//go:embed migrations/014_passkeys.sql
var passkeyMigration string

const passkeySchemaProbe = `
 SELECT id, account_id, rp_id, public_credential_id, credential, label, created_at, last_used_at FROM citizens.passkeys LIMIT 0;
 SELECT token_digest, browser_digest, rp_id, origin, kind, account_id, epoch, session_digest, label, ceremony, expires_at
   FROM citizens.passkey_ceremonies LIMIT 0;
 SELECT rp_id, rate_key, window_start, attempts FROM citizens.passkey_rate LIMIT 0`

const (
	passkeyPrefix   = "/api/auth/passkey/"
	passkeyLifetime = 5 * time.Minute
	passkeyMaxBytes = 64 << 10
	passkeyLimit    = 16
	passkeyKeyEpoch = 1 // The immutable credential UUID identifies one PRF key for its lifetime.
)

var (
	errPasskeyInvalid  = errors.New("invalid passkey ceremony")
	errPasskeyAuth     = errors.New("fresh account authentication required")
	errPasskeyRate     = errors.New("too many passkey attempts")
	errPasskeyLimit    = errors.New("too many enrolled passkeys")
	errPasskeyLast     = errors.New("cannot remove the last account credential")
	errPasskeyRotation = errors.New("pending account credential rotation")
)

type passkeyConfig struct {
	RPID    string
	Origins []string
}

type passkeyPrincipal struct {
	AccountID pgtype.UUID
	Epoch     int64
	Digest    [32]byte
}

// Hooks belong to the one shared account authority. They derive identity from
// an existing verified account session, issue that authority's login cookie,
// and authenticate the trusted edge before applying the visitor rate budget.
// Never forward OPAQUE export keys, PRF outputs, or wallet material through
// these interfaces. login is called while the account row is transactionally
// locked, and must enforce the verified account/credential epoch invariant.
type passkeyHooks struct {
	current        func(context.Context, *http.Request, bool) (passkeyPrincipal, error)
	login          func(context.Context, pgx.Tx, pgtype.UUID, int64, *[32]byte) (string, error)
	setCookie      func(http.ResponseWriter, string)
	clearCookie    func(http.ResponseWriter)
	previousDigest func(*http.Request) ([32]byte, bool)
	authorize      func(*http.Request, string) ([32]byte, bool)
}

type passkeyService struct {
	pool    *pgxpool.Pool
	rp      *webauthn.WebAuthn
	origins map[string]bool // never derived from a request's Host
	hooks   passkeyHooks
	work    chan struct{}
}

func newPasskeyService(pool *pgxpool.Pool, config passkeyConfig, hooks passkeyHooks) (*passkeyService, error) {
	if pool == nil || hooks.current == nil || hooks.login == nil || hooks.setCookie == nil || hooks.clearCookie == nil ||
		hooks.previousDigest == nil || hooks.authorize == nil {
		return nil, errors.New("passkey service requires shared account authority and a trusted edge")
	}
	if config.RPID != "localhost" {
		if !hostname(config.RPID) {
			return nil, errors.New("passkey RP ID must be an explicit domain")
		}
		suffix, _ := publicsuffix.PublicSuffix(config.RPID)
		if suffix == config.RPID {
			return nil, errors.New("passkey RP ID cannot be a public suffix")
		}
	}
	if len(config.Origins) < 1 || len(config.Origins) > 4 {
		return nil, errors.New("passkey service requires explicit trusted origins")
	}
	allowed := make(map[string]bool, len(config.Origins))
	for _, raw := range config.Origins {
		u, err := url.Parse(raw)
		if err != nil || u.User != nil || u.Opaque != "" || raw != u.Scheme+"://"+u.Host ||
			u.Host != strings.ToLower(u.Host) || allowed[raw] {
			return nil, errors.New("invalid passkey browser origin")
		}
		if config.RPID == "localhost" {
			if u.Hostname() != "localhost" || (u.Scheme != "https" && u.Scheme != "http") ||
				(u.Port() != "" && !validPort(u.Port())) {
				return nil, errors.New("localhost passkey RP requires a local origin")
			}
		} else if u.Scheme != "https" || !hostname(u.Host) ||
			(u.Host != config.RPID && !strings.HasSuffix(u.Host, "."+config.RPID)) {
			return nil, errors.New("passkey origin must be an exact HTTPS RP domain or subdomain")
		}
		allowed[raw] = true
	}
	timeout := webauthn.TimeoutConfig{Enforce: true, Timeout: passkeyLifetime, TimeoutUVD: passkeyLifetime}
	rp, err := webauthn.New(&webauthn.Config{
		RPID: config.RPID, RPDisplayName: "Lotus", RPOrigins: append([]string(nil), config.Origins...),
		AuthenticatorSelection: protocol.AuthenticatorSelection{
			RequireResidentKey: protocol.ResidentKeyRequired(), ResidentKey: protocol.ResidentKeyRequirementRequired,
			UserVerification: protocol.VerificationRequired,
		},
		AttestationPreference: protocol.PreferNoAttestation,
		Timeouts:              webauthn.TimeoutsConfig{Login: timeout, Registration: timeout},
		// Default strict cross-origin and unsolicited extension verification.
	})
	if err != nil {
		return nil, errors.New("invalid passkey relying party configuration")
	}
	return &passkeyService{pool: pool, rp: rp, origins: allowed, hooks: hooks, work: make(chan struct{}, 8)}, nil
}

func (p *passkeyService) register(mux *http.ServeMux) {
	mux.HandleFunc("POST "+passkeyPrefix+"register/begin", p.protect(http.MethodPost, p.beginRegistration))
	mux.HandleFunc("POST "+passkeyPrefix+"register/finish", p.protect(http.MethodPost, p.finishRegistration))
	mux.HandleFunc("POST "+passkeyPrefix+"login/begin", p.protect(http.MethodPost, p.beginLogin))
	mux.HandleFunc("POST "+passkeyPrefix+"login/finish", p.protect(http.MethodPost, p.finishLogin))
	mux.HandleFunc("GET "+passkeyPrefix+"list", p.protect(http.MethodGet, p.list))
	mux.HandleFunc("POST "+passkeyPrefix+"remove", p.protect(http.MethodPost, p.remove))
}

type passkeyHandler func(http.ResponseWriter, *http.Request, string, [32]byte)

func (p *passkeyService) protect(method string, handler passkeyHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		origins := r.Header.Values("Origin")
		var origin string
		if len(origins) == 1 && p.origins[origins[0]] {
			origin = origins[0]
		} else if len(origins) != 0 || method != http.MethodGet {
			authError(w, http.StatusForbidden, "Untrusted account origin.")
			return
		}
		mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if r.Method != method || (method != http.MethodGet && (err != nil || mediaType != "application/json")) {
			authError(w, http.StatusForbidden, "Unsupported account request.")
			return
		}
		rateKey, ok := p.hooks.authorize(r, origin)
		if !ok {
			authError(w, http.StatusForbidden, "Untrusted account request.")
			return
		}
		select {
		case p.work <- struct{}{}:
			defer func() { <-p.work }()
		default:
			passkeyRespondError(w, errPasskeyRate)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
		defer cancel()
		handler(w, r.WithContext(ctx), origin, rateKey)
	}
}

func passkeyRespondError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errPasskeyAuth):
		authError(w, http.StatusUnauthorized, "Sign in again before changing passkeys.")
	case errors.Is(err, errPasskeyInvalid), errors.Is(err, pgx.ErrNoRows):
		authError(w, http.StatusBadRequest, "Passkey operation could not be verified. Start again.")
	case errors.Is(err, errPasskeyRate):
		authError(w, http.StatusTooManyRequests, "Give it a moment and try again.")
	case errors.Is(err, errPasskeyLimit):
		authError(w, http.StatusConflict, "Remove an existing passkey before adding another.")
	case errors.Is(err, errPasskeyLast):
		authError(w, http.StatusConflict, "Set up another sign-in method before removing this passkey.")
	case errors.Is(err, errPasskeyRotation):
		authError(w, http.StatusConflict, "Complete or cancel the pending password change before removing a passkey.")
	default:
		sessionUnavailable(w)
	}
}

func readPasskeyJSON(w http.ResponseWriter, r *http.Request, body any) bool {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, passkeyMaxBytes))
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		authError(w, http.StatusRequestEntityTooLarge, "The request is too large.")
		return false
	}
	if err != nil || !utf8.Valid(raw) || !strings.HasPrefix(strings.TrimSpace(string(raw)), "{") {
		passkeyRespondError(w, errPasskeyInvalid)
		return false
	}
	decoder := json.NewDecoder(strings.NewReader(string(raw)))
	decoder.DisallowUnknownFields()
	if decoder.Decode(body) != nil || decoder.Decode(new(any)) != io.EOF {
		passkeyRespondError(w, errPasskeyInvalid)
		return false
	}
	return true
}

func passkeyLabel(raw string) (string, bool) {
	label := strings.TrimSpace(raw)
	if len(label) == 0 || len(label) > 256 || utf8.RuneCountInString(label) > 64 {
		return "", false
	}
	for _, ch := range label {
		if !unicode.IsPrint(ch) {
			return "", false
		}
	}
	return label, true
}

func newPasskeyHandle() (string, [32]byte, error) {
	var random [32]byte
	if _, err := rand.Read(random[:]); err != nil {
		return "", [32]byte{}, err
	}
	return tokenEncoding.EncodeToString(random[:]), sha256.Sum256(random[:]), nil
}

func passkeyDigest(value string) ([32]byte, bool) {
	if len(value) != tokenEncoding.EncodedLen(32) {
		return [32]byte{}, false
	}
	raw, err := tokenEncoding.DecodeString(value)
	if err != nil || len(raw) != 32 {
		return [32]byte{}, false
	}
	return sha256.Sum256(raw), true
}

func passkeyBrowserCookie(origin string) string {
	if strings.HasPrefix(origin, "https://") {
		return "__Host-lotus.passkey_ceremony"
	}
	return "lotus.passkey_ceremony" // explicitly configured localhost development only
}

func (p *passkeyService) browserDigest(r *http.Request, origin string) ([32]byte, bool) {
	cookies := r.CookiesNamed(passkeyBrowserCookie(origin))
	if len(cookies) != 1 {
		return [32]byte{}, false
	}
	return passkeyDigest(cookies[0].Value)
}

// Each begin creates an opaque five-minute browser-binding capability. A
// response from another browser cannot be forced into the current session.
// Reuse a valid capability to allow simultaneous ceremonies in the same browser.
func (p *passkeyService) startBrowser(w http.ResponseWriter, r *http.Request, origin string) ([32]byte, error) {
	cookies := r.CookiesNamed(passkeyBrowserCookie(origin))
	if len(cookies) == 1 {
		if digest, ok := p.browserDigest(r, origin); ok {
			p.setBrowser(w, origin, cookies[0].Value)
			return digest, nil
		}
	}
	if len(cookies) != 0 {
		return [32]byte{}, errPasskeyInvalid
	}
	handle, digest, err := newPasskeyHandle()
	if err != nil {
		return [32]byte{}, err
	}
	p.setBrowser(w, origin, handle)
	return digest, nil
}

func (p *passkeyService) setBrowser(w http.ResponseWriter, origin, handle string) {
	http.SetCookie(w, &http.Cookie{Name: passkeyBrowserCookie(origin), Value: handle, Path: "/", HttpOnly: true,
		Secure: strings.HasPrefix(origin, "https://"), SameSite: http.SameSiteStrictMode,
		MaxAge: int(passkeyLifetime / time.Second)})
}

func passkeyPRFInput() protocol.PRFValues {
	input := sha256.Sum256([]byte("lotus.wallet.webauthn.prf:v1"))
	return protocol.PRFValues{First: input[:]}
}

type passkeyBeginResponse struct {
	ChallengeID string          `json:"challengeId"`
	PublicKey   json.RawMessage `json:"publicKey"`
}

type passkeyFinishRequest struct {
	ChallengeID string          `json:"challengeId"`
	Credential  json.RawMessage `json:"credential"`
}

type passkeyFinishResponse struct {
	AccountID          string `json:"accountId"`
	CredentialEpoch    int64  `json:"credentialEpoch"`
	CredentialID       string `json:"credentialId"`
	KeyEpoch           int64  `json:"keyEpoch"`
	PublicCredentialID string `json:"publicCredentialId"`
}

func passkeyResponse(accountID pgtype.UUID, epoch int64, record passkeyRecord) passkeyFinishResponse {
	return passkeyFinishResponse{
		AccountID: accountID.String(), CredentialEpoch: epoch, CredentialID: record.ID.String(),
		KeyEpoch: passkeyKeyEpoch, PublicCredentialID: tokenEncoding.EncodeToString(record.Credential.ID),
	}
}

// WebAuthn user handle is the immutable account UUID, not a mutable email.
type passkeyUser struct {
	ID          pgtype.UUID
	Email       string
	Credentials []webauthn.Credential
}

func (u *passkeyUser) WebAuthnID() []byte                         { return u.ID.Bytes[:] }
func (u *passkeyUser) WebAuthnName() string                       { return u.Email }
func (u *passkeyUser) WebAuthnDisplayName() string                { return u.Email }
func (u *passkeyUser) WebAuthnCredentials() []webauthn.Credential { return u.Credentials }

func (p *passkeyService) beginRegistration(w http.ResponseWriter, r *http.Request, origin string, rateKey [32]byte) {
	var body struct {
		Label string `json:"label"`
	}
	if !readPasskeyJSON(w, r, &body) {
		return
	}
	label, ok := passkeyLabel(body.Label)
	if !ok {
		passkeyRespondError(w, errPasskeyInvalid)
		return
	}
	principal, err := p.hooks.current(r.Context(), r, true)
	if err != nil {
		passkeyRespondError(w, errPasskeyAuth)
		return
	}
	browser, err := p.startBrowser(w, r, origin)
	if err != nil {
		passkeyRespondError(w, err)
		return
	}
	var response passkeyBeginResponse
	err = pgx.BeginFunc(r.Context(), p.pool, func(tx pgx.Tx) error {
		email, err := lockPasskeyPrincipal(r.Context(), tx, principal, true)
		if err != nil {
			return err
		}
		records, err := p.credentials(r.Context(), tx, principal.AccountID)
		if err != nil {
			return err
		}
		if len(records) >= passkeyLimit {
			return errPasskeyLimit
		}
		user := passkeyUser{ID: principal.AccountID, Email: email}
		var excluded []protocol.CredentialDescriptor
		for _, record := range records {
			user.Credentials = append(user.Credentials, record.Credential)
			excluded = append(excluded, record.Credential.Descriptor())
		}
		creation, session, err := p.rp.BeginRegistration(&user, webauthn.WithRegistrationOrigin(origin),
			webauthn.WithExclusions(excluded), webauthn.WithExtensions(
				webauthn.WithExtensionPRF(passkeyPRFInput()), webauthn.WithExtensionCredProps()))
		if err != nil {
			return err
		}
		response, err = p.storeCeremony(r.Context(), tx, origin, "register", rateKey, browser, &principal, label, creation.Response, session)
		return err
	})
	if err != nil {
		passkeyRespondError(w, err)
		return
	}
	authJSON(w, http.StatusOK, response)
}

func (p *passkeyService) beginLogin(w http.ResponseWriter, r *http.Request, origin string, rateKey [32]byte) {
	var body struct{}
	if !readPasskeyJSON(w, r, &body) {
		return
	}
	browser, err := p.startBrowser(w, r, origin)
	if err != nil {
		passkeyRespondError(w, err)
		return
	}
	assertion, session, err := p.rp.BeginDiscoverableLogin(webauthn.WithLoginOrigin(origin),
		webauthn.WithUserVerification(protocol.VerificationRequired),
		webauthn.WithAssertionExtensions(webauthn.WithExtensionPRF(passkeyPRFInput())))
	if err != nil {
		passkeyRespondError(w, err)
		return
	}
	var response passkeyBeginResponse
	err = pgx.BeginFunc(r.Context(), p.pool, func(tx pgx.Tx) error {
		response, err = p.storeCeremony(r.Context(), tx, origin, "login", rateKey, browser, nil, "", assertion.Response, session)
		return err
	})
	if err != nil {
		passkeyRespondError(w, err)
		return
	}
	authJSON(w, http.StatusOK, response)
}

func (p *passkeyService) finishRegistration(w http.ResponseWriter, r *http.Request, origin string, _ [32]byte) {
	var body passkeyFinishRequest
	if !readPasskeyJSON(w, r, &body) {
		return
	}
	principal, err := p.hooks.current(r.Context(), r, true)
	if err != nil {
		passkeyRespondError(w, errPasskeyAuth)
		return
	}
	// The consume commits independently, so an invalid proof or aborted write
	// cannot resurrect a challenge.
	ceremony, err := p.consumeCeremony(r, origin, "register", body.ChallengeID, &principal)
	if err != nil {
		passkeyRespondError(w, err)
		return
	}
	parsed, err := protocol.ParseCredentialCreationResponseBytes(body.Credential)
	if err != nil || parsed.ClientExtensionResults.PRF != nil && parsed.ClientExtensionResults.PRF.Results != nil {
		passkeyRespondError(w, errPasskeyInvalid)
		return
	}
	var response passkeyFinishResponse
	err = pgx.BeginFunc(r.Context(), p.pool, func(tx pgx.Tx) error {
		email, err := lockPasskeyPrincipal(r.Context(), tx, principal, true)
		if err != nil {
			return err
		}
		records, err := p.credentials(r.Context(), tx, principal.AccountID)
		if err != nil {
			return err
		}
		if len(records) >= passkeyLimit {
			return errPasskeyLimit
		}
		user := passkeyUser{ID: principal.AccountID, Email: email}
		for _, record := range records {
			user.Credentials = append(user.Credentials, record.Credential)
		}
		credential, err := p.rp.CreateCredential(&user, ceremony.Session, parsed)
		if err != nil || credential.Extensions.RK != nil && !*credential.Extensions.RK {
			return errPasskeyInvalid
		}
		record, err := p.insertCredential(r.Context(), tx, principal.AccountID, ceremony.Label, *credential)
		if err != nil {
			return err
		}
		response = passkeyResponse(principal.AccountID, principal.Epoch, record)
		return nil
	})
	if err != nil {
		passkeyRespondError(w, err)
		return
	}
	authJSON(w, http.StatusOK, response)
}

func (p *passkeyService) finishLogin(w http.ResponseWriter, r *http.Request, origin string, _ [32]byte) {
	var body passkeyFinishRequest
	if !readPasskeyJSON(w, r, &body) {
		return
	}
	ceremony, err := p.consumeCeremony(r, origin, "login", body.ChallengeID, nil)
	if err != nil {
		passkeyRespondError(w, err)
		return
	}
	parsed, err := protocol.ParseCredentialRequestResponseBytes(body.Credential)
	if err != nil || len(parsed.Response.UserHandle) != 16 ||
		parsed.ClientExtensionResults.PRF != nil && parsed.ClientExtensionResults.PRF.Results != nil {
		passkeyRespondError(w, errPasskeyInvalid)
		return
	}
	id := pgtype.UUID{Bytes: [16]byte(parsed.Response.UserHandle), Valid: true}
	var previous *[32]byte
	if digest, ok := p.hooks.previousDigest(r); ok {
		previous = &digest
	}
	var response passkeyFinishResponse
	var token string
	err = pgx.BeginFunc(r.Context(), p.pool, func(tx pgx.Tx) error {
		// Account row locking serializes with security changes, then the
		// credential row is loaded and validated under that same lock.
		email, epoch, err := lockPasskeyAccount(r.Context(), tx, id)
		if err != nil {
			return err
		}
		record, err := p.credentialForLogin(r.Context(), tx, id, parsed.RawID)
		if err != nil {
			return err
		}
		user := &passkeyUser{ID: id, Email: email, Credentials: []webauthn.Credential{record.Credential}}
		_, verified, err := p.rp.ValidatePasskeyLogin(func(rawID, userHandle []byte) (webauthn.User, error) {
			// The library verifies these values against the loaded credential.
			return user, nil
		}, ceremony.Session, parsed)
		if err != nil || verified.Authenticator.CloneWarning {
			return errPasskeyInvalid
		}
		// Persist updated counter and backup flags before granting a session.
		if err := p.updateCredential(r.Context(), tx, record.ID, *verified); err != nil {
			return err
		}
		token, err = p.hooks.login(r.Context(), tx, id, epoch, previous)
		if err != nil {
			return err
		}
		response = passkeyResponse(id, epoch, record)
		return nil
	})
	if err != nil {
		passkeyRespondError(w, err)
		return
	}
	p.hooks.setCookie(w, token)
	authJSON(w, http.StatusOK, response)
}

type passkeyListItem struct {
	CredentialID       string     `json:"credentialId"`
	PublicCredentialID string     `json:"publicCredentialId"`
	Label              string     `json:"label"`
	KeyEpoch           int64      `json:"keyEpoch"`
	CreatedAt          time.Time  `json:"createdAt"`
	LastUsedAt         *time.Time `json:"lastUsedAt"`
}

func (p *passkeyService) list(w http.ResponseWriter, r *http.Request, _ string, _ [32]byte) {
	principal, err := p.hooks.current(r.Context(), r, false)
	if err != nil {
		passkeyRespondError(w, errPasskeyAuth)
		return
	}
	items := make([]passkeyListItem, 0)
	err = pgx.BeginFunc(r.Context(), p.pool, func(tx pgx.Tx) error {
		if _, err := lockPasskeyPrincipal(r.Context(), tx, principal, false); err != nil {
			return err
		}
		records, err := p.credentials(r.Context(), tx, principal.AccountID)
		if err != nil {
			return err
		}
		for _, record := range records {
			item := passkeyListItem{
				CredentialID: record.ID.String(), PublicCredentialID: tokenEncoding.EncodeToString(record.Credential.ID),
				Label: record.Label, KeyEpoch: passkeyKeyEpoch, CreatedAt: record.CreatedAt,
			}
			if record.LastUsedAt.Valid {
				item.LastUsedAt = &record.LastUsedAt.Time
			}
			items = append(items, item)
		}
		return nil
	})
	if err != nil {
		passkeyRespondError(w, err)
		return
	}
	authJSON(w, http.StatusOK, map[string]any{"credentials": items})
}

func (p *passkeyService) remove(w http.ResponseWriter, r *http.Request, _ string, _ [32]byte) {
	var body struct {
		CredentialID string `json:"credentialId"`
	}
	if !readPasskeyJSON(w, r, &body) {
		return
	}
	var id pgtype.UUID
	if id.Scan(body.CredentialID) != nil || !id.Valid || id.String() != body.CredentialID {
		passkeyRespondError(w, errPasskeyInvalid)
		return
	}
	principal, err := p.hooks.current(r.Context(), r, true)
	if err != nil {
		passkeyRespondError(w, errPasskeyAuth)
		return
	}
	err = pgx.BeginFunc(r.Context(), p.pool, func(tx pgx.Tx) error {
		if _, err := lockPasskeyPrincipal(r.Context(), tx, principal, true); err != nil {
			return err
		}
		return p.removeCredential(r.Context(), tx, principal, id)
	})
	if err != nil {
		passkeyRespondError(w, err)
		return
	}
	p.hooks.clearCookie(w)
	authJSON(w, http.StatusOK, map[string]bool{"success": true})
}
