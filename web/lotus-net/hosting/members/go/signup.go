package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/argon2"
)

const (
	accountCallback = "/review/account/?verified=1"
	verifyPath      = "/api/auth/verify-email"
)

var (
	emailAddress  = regexp.MustCompile(`^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$`)
	meetupReturn  = regexp.MustCompile(`^meetup=listing-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)
	tokenEncoding = base64.RawURLEncoding.Strict()
)

type signup struct {
	pool              *pgxpool.Pool
	origin            *url.URL
	walletOrigin      *url.URL
	passkeyRPID       string
	listen            string
	outbox            *os.Root
	edge              *hostedEdge
	hashes            chan struct{}
	canLinkWallet     bool
	testFundsEnabled  bool
	sharedAuthEnabled bool
	authorityConfig   *sharedAuthConfig
	vaseStore         vaseAuthStore
}

func openSignup(databaseConfig *pgxpool.Config, listen, browserOrigin, outboxPath string) (*signup, error) {
	bindHost, bindPort, err := net.SplitHostPort(listen)
	if err != nil || bindHost != "127.0.0.1" || !validPort(bindPort) {
		return nil, errors.New("Citizens signup requires an explicit 127.0.0.1 HTTP listener")
	}
	origin, err := url.Parse(browserOrigin)
	if err != nil || !validLocalBrowserOrigin(origin, browserOrigin) {
		return nil, errors.New("Citizens signup requires a qualified local browser origin with an explicit port")
	}
	origin.Host = canonicalHTTPHost(origin)
	connection := databaseConfig.ConnConfig
	if !filepath.IsAbs(connection.Host) {
		return nil, errors.New("Citizens signup requires a local PostgreSQL Unix socket")
	}
	for _, fallback := range connection.Fallbacks {
		if !filepath.IsAbs(fallback.Host) {
			return nil, errors.New("Citizens signup requires PostgreSQL fallbacks to use local Unix sockets")
		}
	}
	if !filepath.IsAbs(outboxPath) {
		return nil, errors.New("Citizens signup requires an absolute private outbox directory")
	}
	outbox, err := os.OpenRoot(outboxPath)
	if err != nil {
		return nil, errors.New("open the private Citizens outbox")
	}
	info, err := outbox.Stat(".")
	if err != nil || info.Mode().Perm() != 0o700 {
		outbox.Close()
		return nil, errors.New("Citizens signup requires a private outbox directory with mode 0700")
	}
	return &signup{origin: origin, listen: listen, outbox: outbox, hashes: make(chan struct{}, 2)}, nil
}

func canonicalHTTPHost(u *url.URL) string {
	if u.Scheme == "http" && u.Port() == "80" {
		return u.Hostname()
	}
	return u.Host
}

func validPort(port string) bool {
	number, err := strconv.Atoi(port)
	return err == nil && number > 0 && number <= 65535 && strconv.Itoa(number) == port
}

func (s *signup) register(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/auth/sign-up/email", s.protect("POST", s.signUp))
	mux.HandleFunc("POST /api/auth/send-verification-email", s.protect("POST", s.resend))
	mux.HandleFunc("GET "+verifyPath, s.protect("GET", s.verify))
}

func (s *signup) protect(method string, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		if r.Method != method {
			w.Header().Set("Allow", method)
			authError(w, http.StatusMethodNotAllowed, "Unsupported request method.")
			return
		}
		origins := r.Header.Values("Origin")
		walletOriginAllowed := strings.HasPrefix(r.URL.Path, "/api/auth/") || r.URL.Path == walletLinkPath
		originMatches := len(origins) == 1 && (origins[0] == s.origin.String() || (s.walletOrigin != nil && origins[0] == s.walletOrigin.String()))
		if len(origins) == 1 && origins[0] != s.origin.String() && !walletOriginAllowed {
			originMatches = false
		}
		if s.edge != nil && len(origins) == 1 {
			originMatches = origins[0] == s.edge.browserOrigin.String() || (s.edge.walletOrigin != nil && origins[0] == s.edge.walletOrigin.String() && walletOriginAllowed)
		}
		contentType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		hostAllowed := r.Host == s.origin.Host || r.Host == s.listen || (s.walletOrigin != nil && r.Host == s.walletOrigin.Host)
		if s.edge != nil {
			_, hostAllowed = s.edge.authorize(r)
		}
		if !hostAllowed ||
			(len(origins) != 0 && !originMatches) ||
			(method != "GET" && (!originMatches || contentType != "application/json")) {
			authError(w, http.StatusForbidden, "Use the member site to make this change.")
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		next(w, r.WithContext(ctx))
	}
}

func (s *signup) callback(raw string) (*url.URL, bool) {
	if raw == "" {
		raw = accountCallback
	}
	callback, err := url.Parse(raw)
	if err != nil || callback.User != nil || callback.Opaque != "" ||
		callback.RawPath != "" || callback.Path != "/review/account/" || callback.RawQuery != "verified=1" ||
		callback.RawFragment != "" {
		return nil, false
	}
	if (callback.Host != "" || callback.Scheme != "") &&
		(canonicalHTTPHost(callback) != s.origin.Host || callback.Scheme != s.origin.Scheme) {
		return nil, false
	}
	switch callback.Fragment {
	case "", "email-preferences", "newsletter-heading", "meetup-email", "support-title", "distribution-heading":
	default:
		if !meetupReturn.MatchString(callback.Fragment) {
			return nil, false
		}
	}
	callback.Host = ""
	callback.Scheme = ""
	return callback, true
}

type signupBody struct {
	Email       string `json:"email"`
	CallbackURL string `json:"callbackURL"`
}

func readSignupJSON(w http.ResponseWriter, r *http.Request, body any) bool {
	return readLimitedJSON(w, r, body, 8<<10, "Enter valid account details.")
}

func readLimitedJSON(w http.ResponseWriter, r *http.Request, body any, limit int64, invalid string) bool {
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	raw, err := io.ReadAll(r.Body)
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		authError(w, http.StatusRequestEntityTooLarge, "The request is too large.")
		return false
	}
	if err != nil || !utf8.Valid(raw) || json.Unmarshal(raw, body) != nil {
		authError(w, http.StatusBadRequest, invalid)
		return false
	}
	return true
}

func normalizeEmail(raw string) string {
	email := strings.TrimSpace(raw)
	if len(email) > 254 || strings.IndexByte(email, '@') > 64 || !emailAddress.MatchString(email) {
		return ""
	}
	return strings.ToLower(email)
}

func passwordHash(password string) string {
	// At most two 19 MiB Argon2id computations can run at once.
	var salt [passwordSaltSize]byte
	rand.Read(salt[:])
	key := argon2.IDKey([]byte(password), salt[:], passwordPasses, passwordMemory, passwordLanes, passwordKeyBytes)
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s", argon2.Version, passwordMemory, passwordPasses, passwordLanes,
		base64.RawStdEncoding.EncodeToString(salt[:]), base64.RawStdEncoding.EncodeToString(key))
}

func (s *signup) signUp(w http.ResponseWriter, r *http.Request) {
	var body struct {
		signupBody
		Name     string `json:"name"`
		Password string `json:"password"`
	}
	if !readSignupJSON(w, r, &body) {
		return
	}
	email, name := normalizeEmail(body.Email), strings.TrimSpace(body.Name)
	callback, validCallback := s.callback(body.CallbackURL)
	passwordLength := len(utf16.Encode([]rune(body.Password)))
	if email == "" || name == "" || utf8.RuneCountInString(name) > 100 ||
		strings.ContainsFunc(name, unicode.IsControl) || passwordLength < 12 || passwordLength > 128 || !validCallback {
		authError(w, http.StatusBadRequest, "Enter valid account details.")
		return
	}

	select {
	case s.hashes <- struct{}{}:
	default:
		authError(w, http.StatusTooManyRequests, "Give it a moment and try again.")
		return
	}
	hash := passwordHash(body.Password)
	<-s.hashes

	user, token, err := s.createAccount(r.Context(), email, name, hash)
	if err != nil {
		signupUnavailable(w)
		return
	}
	s.deliverVerification(email, token, callback)
	authJSON(w, http.StatusOK, struct {
		Token *string    `json:"token"`
		User  signupUser `json:"user"`
	}{User: user})
}

func (s *signup) resend(w http.ResponseWriter, r *http.Request) {
	var body signupBody
	if !readSignupJSON(w, r, &body) {
		return
	}
	email := normalizeEmail(body.Email)
	callback, validCallback := s.callback(body.CallbackURL)
	if email == "" || !validCallback {
		authError(w, http.StatusBadRequest, "Enter valid account details.")
		return
	}
	token, err := s.resendVerification(r.Context(), email)
	if err != nil {
		signupUnavailable(w)
		return
	}
	s.deliverVerification(email, token, callback)
	authJSON(w, http.StatusOK, map[string]bool{"status": true})
}

func (s *signup) verify(w http.ResponseWriter, r *http.Request) {
	query, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil || len(query["token"]) > 1 || len(query["callbackURL"]) > 1 {
		authError(w, http.StatusBadRequest, "Invalid verification link.")
		return
	}
	callback, validCallback := s.callback(query.Get("callbackURL"))
	if !validCallback {
		authError(w, http.StatusBadRequest, "Invalid verification return address.")
		return
	}
	status := "INVALID_TOKEN"
	if encoded := query.Get("token"); len(encoded) == tokenEncoding.EncodedLen(32) {
		raw, err := tokenEncoding.DecodeString(encoded)
		if err == nil && len(raw) == 32 {
			status, err = s.confirmVerification(r.Context(), sha256.Sum256(raw))
			if err != nil {
				signupUnavailable(w)
				return
			}
		}
	}
	if status != "" {
		callback.RawQuery += "&error=" + status
	}
	w.Header().Set("Location", callback.String())
	w.WriteHeader(http.StatusFound)
}

type outboxEntry struct {
	To   string `json:"to"`
	URL  string `json:"url"`
	Kind string `json:"kind"`
}

func (s *signup) deliverVerification(email, token string, callback *url.URL) {
	if token == "" {
		return
	}
	link := *s.origin
	link.Path = verifyPath
	link.RawQuery = url.Values{"token": {token}, "callbackURL": {callback.String()}}.Encode()
	if err := writeOutbox(s.outbox, outboxEntry{To: email, URL: link.String(), Kind: "verification"}); err != nil {
		// Keep delivery errors generic. The pending account can request a new link.
		log.Print("Citizens verification outbox write failed")
	}
}

func writeOutbox(outbox *os.Root, entry outboxEntry) error {
	name := rand.Text()
	pending := "." + name + ".tmp"
	file, err := outbox.OpenFile(pending, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	defer outbox.Remove(pending)
	writeErr := json.NewEncoder(file).Encode(entry)
	closeErr := file.Close()
	if err := errors.Join(writeErr, closeErr); err != nil {
		return err
	}
	return outbox.Rename(pending, name+".json")
}

func signupUnavailable(w http.ResponseWriter) {
	log.Print("Citizens signup database operation failed")
	authError(w, http.StatusServiceUnavailable, "The member service is unavailable.")
}

func authError(w http.ResponseWriter, status int, message string) {
	authJSON(w, status, map[string]string{"error": message})
}

func authJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func validLocalBrowserOrigin(origin *url.URL, raw string) bool {
	return origin != nil && validPort(origin.Port()) && raw == origin.Scheme+"://"+origin.Host &&
		((origin.Scheme == "http" && origin.Hostname() == "127.0.0.1") || (origin.Scheme == "https" && origin.Hostname() == "localhost"))
}
func (s *signup) configureLocalWalletOrigin(raw string) error {
	if raw == "" {
		return nil
	}
	u, err := url.Parse(raw)
	if err != nil || !validLocalBrowserOrigin(u, raw) || u.Scheme != "https" || u.Host == s.origin.Host {
		return errors.New("qualified local wallet origin required")
	}
	s.walletOrigin = u
	return nil
}
