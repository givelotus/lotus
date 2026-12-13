package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/givelotus/lotus/sdk/go/browserconnect"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed migrations/017_vase_auth.sql
var vaseAuthMigration string

const (
	vaseAuthProtocol       = browserconnect.Protocol
	vaseAuthTag            = browserconnect.AuthScheme
	vaseAuthMethod         = browserconnect.AuthMethod
	vaseAuthChallengeTTL   = browserconnect.DefaultChallengeTTL
	vaseAuthChallengeBytes = 16 // 128-bit challengeId (32 lowercase hex)
	vasePasswordlessMarker = "!vase-passwordless"
	vasePollCookieName     = "__Host-lotus.vase_poll"
	vaseShortAuthOrigin    = "https://xpi.cash"
)

var vaseChallengeIDRe = regexp.MustCompile(`^[0-9a-f]{32}$`)

func isLoopbackOriginURL(u *url.URL) bool {
	if u == nil || u.Scheme != "http" {
		return false
	}
	host := u.Hostname()
	return host == "localhost" || host == "127.0.0.1" || host == "::1"
}

type vaseAuthChallengeRecord struct {
	Nonce           string
	ChallengeID     string
	Origin          string
	Action          string
	IssuedAt        time.Time
	ExpiresAt       time.Time
	PollTokenDigest []byte
	ApprovedAt      *time.Time
	ApprovedAccount uuid.UUID
	ApprovedPubkey  string
	ApprovedAddress string
	ApprovedCreated bool
	ClaimedAt       *time.Time
}

type vaseIdentityResult struct {
	AccountID     uuid.UUID
	Created       bool
	StoredAddress string
}

type vaseAuthStore interface {
	CreateChallenge(ctx context.Context, rec vaseAuthChallengeRecord) error
	ConsumeChallenge(ctx context.Context, nonce, origin string, now time.Time) (vaseAuthChallengeRecord, error)
	UpsertIdentityAndCreateSession(ctx context.Context, pubkeyHex, origin, lotusAddress string, tokenDigest [32]byte, previousDigest [32]byte, hasPrevious bool, now time.Time) (vaseIdentityResult, error)
	UpsertIdentityAndApproveChallenge(ctx context.Context, nonce, challengeID, pubkeyHex, origin, lotusAddress string, now time.Time) (vaseIdentityResult, error)
	GetChallengeByID(ctx context.Context, challengeID string) (vaseAuthChallengeRecord, error)
	ClaimApprovedChallenge(ctx context.Context, challengeID string, tokenDigest [32]byte, previousDigest [32]byte, hasPrevious bool, now time.Time) (vaseAuthChallengeRecord, error)
}

type pgVaseAuthStore struct {
	pool *pgxpool.Pool
}

func (p pgVaseAuthStore) CreateChallenge(ctx context.Context, rec vaseAuthChallengeRecord) error {
	_, err := p.pool.Exec(ctx, `
		INSERT INTO citizens.vase_auth_challenges
			(nonce, origin, action, issued_at, expires_at, challenge_id, poll_token_digest)
		VALUES ($1, $2, $3, $4, $5, $6, $7)`,
		rec.Nonce, rec.Origin, rec.Action, rec.IssuedAt, rec.ExpiresAt, rec.ChallengeID, rec.PollTokenDigest)
	return err
}

func (p pgVaseAuthStore) ConsumeChallenge(ctx context.Context, nonce, origin string, _ time.Time) (vaseAuthChallengeRecord, error) {
	var rec vaseAuthChallengeRecord
	var cid pgtype.Text
	err := p.pool.QueryRow(ctx, `
		UPDATE citizens.vase_auth_challenges
		SET consumed_at = clock_timestamp()
		WHERE nonce = $1
		  AND origin = $2
		  AND consumed_at IS NULL
		  AND expires_at > clock_timestamp()
		RETURNING nonce, origin, action, issued_at, expires_at, challenge_id`,
		nonce, origin).Scan(&rec.Nonce, &rec.Origin, &rec.Action, &rec.IssuedAt, &rec.ExpiresAt, &cid)
	if err != nil {
		return vaseAuthChallengeRecord{}, err
	}
	if cid.Valid {
		rec.ChallengeID = cid.String
	}
	return rec, nil
}

func upsertVaseIdentityTx(ctx context.Context, tx pgx.Tx, pubkeyHex, expectedOrigin, lotusAddress string, now time.Time) (vaseIdentityResult, error) {
	var existingID pgtype.UUID
	var existingAddr pgtype.Text
	err := tx.QueryRow(ctx, `
		SELECT account_id, lotus_address
		FROM citizens.vase_identities
		WHERE slip13_pubkey = $1
		FOR UPDATE`, pubkeyHex).Scan(&existingID, &existingAddr)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return vaseIdentityResult{}, err
	}

	var res vaseIdentityResult
	if errors.Is(err, pgx.ErrNoRows) {
		res.AccountID = uuid.New()
		res.Created = true
		syntheticEmail := fmt.Sprintf("vase-%s@identity.lotus.invalid", pubkeyHex[:24])
		if _, err := tx.Exec(ctx, `
			INSERT INTO citizens.accounts (id, email, name, password_hash, created_at, email_verified_at)
			VALUES ($1, $2, $3, $4, $5, $5)`,
			res.AccountID, syntheticEmail, "Vase Citizen", vasePasswordlessMarker, now); err != nil {
			return vaseIdentityResult{}, err
		}
		var addrArg any
		if lotusAddress != "" {
			addrArg = lotusAddress
			res.StoredAddress = lotusAddress
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO citizens.vase_identities (slip13_pubkey, account_id, origin, lotus_address, created_at, last_used_at)
			VALUES ($1, $2, $3, $4, $5, $5)`,
			pubkeyHex, res.AccountID, expectedOrigin, addrArg, now); err != nil {
			return vaseIdentityResult{}, err
		}
		return res, nil
	}

	res.AccountID = existingID.Bytes
	res.StoredAddress = existingAddr.String
	if lotusAddress != "" {
		res.StoredAddress = lotusAddress
		if _, err := tx.Exec(ctx, `
			UPDATE citizens.vase_identities
			SET last_used_at = $1, lotus_address = $2
			WHERE slip13_pubkey = $3`, now, lotusAddress, pubkeyHex); err != nil {
			return vaseIdentityResult{}, err
		}
	} else {
		if _, err := tx.Exec(ctx, `
			UPDATE citizens.vase_identities
			SET last_used_at = $1
			WHERE slip13_pubkey = $2`, now, pubkeyHex); err != nil {
			return vaseIdentityResult{}, err
		}
	}
	return res, nil
}

func (p pgVaseAuthStore) UpsertIdentityAndCreateSession(ctx context.Context, pubkeyHex, origin, lotusAddress string, tokenDigest [32]byte, previousDigest [32]byte, hasPrevious bool, now time.Time) (vaseIdentityResult, error) {
	var res vaseIdentityResult
	err := pgx.BeginFunc(ctx, p.pool, func(tx pgx.Tx) error {
		var err error
		res, err = upsertVaseIdentityTx(ctx, tx, pubkeyHex, origin, lotusAddress, now)
		if err != nil {
			return err
		}
		if hasPrevious {
			if _, err := tx.Exec(ctx, `DELETE FROM citizens.sessions WHERE token_digest = $1`, previousDigest[:]); err != nil {
				return err
			}
		}
		_, err = tx.Exec(ctx, `
			INSERT INTO citizens.sessions (token_digest, account_id, created_at, expires_at, auth_method)
			VALUES ($1, $2, $3, $4, 'strong')`,
			tokenDigest[:], res.AccountID, now, now.Add(sessionLifetime))
		return err
	})
	return res, err
}

func (p pgVaseAuthStore) UpsertIdentityAndApproveChallenge(ctx context.Context, nonce, challengeID, pubkeyHex, origin, lotusAddress string, now time.Time) (vaseIdentityResult, error) {
	var res vaseIdentityResult
	err := pgx.BeginFunc(ctx, p.pool, func(tx pgx.Tx) error {
		var err error
		res, err = upsertVaseIdentityTx(ctx, tx, pubkeyHex, origin, lotusAddress, now)
		if err != nil {
			return err
		}
		var addrArg any
		if res.StoredAddress != "" {
			addrArg = res.StoredAddress
		}
		tag, err := tx.Exec(ctx, `
			UPDATE citizens.vase_auth_challenges
			SET approved_at = $1,
			    approved_account_id = $2,
			    approved_pubkey = $3,
			    approved_address = $4,
			    approved_created = $5
			WHERE nonce = $6
			  AND challenge_id = $7
			  AND approved_at IS NULL
			  AND claimed_at IS NULL`,
			now, res.AccountID, pubkeyHex, addrArg, res.Created, nonce, challengeID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return pgx.ErrNoRows
		}
		return nil
	})
	return res, err
}

func (p pgVaseAuthStore) GetChallengeByID(ctx context.Context, challengeID string) (vaseAuthChallengeRecord, error) {
	var rec vaseAuthChallengeRecord
	var approvedAt, claimedAt pgtype.Timestamptz
	var approvedAccount pgtype.UUID
	var approvedPubkey, approvedAddress pgtype.Text
	err := p.pool.QueryRow(ctx, `
		SELECT nonce, challenge_id, origin, action, issued_at, expires_at,
		       poll_token_digest, approved_at, approved_account_id, approved_pubkey,
		       approved_address, approved_created, claimed_at
		FROM citizens.vase_auth_challenges
		WHERE challenge_id = $1`, challengeID).Scan(
		&rec.Nonce, &rec.ChallengeID, &rec.Origin, &rec.Action, &rec.IssuedAt, &rec.ExpiresAt,
		&rec.PollTokenDigest, &approvedAt, &approvedAccount, &approvedPubkey,
		&approvedAddress, &rec.ApprovedCreated, &claimedAt,
	)
	if err != nil {
		return vaseAuthChallengeRecord{}, err
	}
	if approvedAt.Valid {
		t := approvedAt.Time
		rec.ApprovedAt = &t
	}
	if approvedAccount.Valid {
		rec.ApprovedAccount = approvedAccount.Bytes
	}
	if approvedPubkey.Valid {
		rec.ApprovedPubkey = approvedPubkey.String
	}
	if approvedAddress.Valid {
		rec.ApprovedAddress = approvedAddress.String
	}
	if claimedAt.Valid {
		t := claimedAt.Time
		rec.ClaimedAt = &t
	}
	return rec, nil
}

func (p pgVaseAuthStore) ClaimApprovedChallenge(ctx context.Context, challengeID string, tokenDigest [32]byte, previousDigest [32]byte, hasPrevious bool, now time.Time) (vaseAuthChallengeRecord, error) {
	var rec vaseAuthChallengeRecord
	err := pgx.BeginFunc(ctx, p.pool, func(tx pgx.Tx) error {
		var approvedAccount pgtype.UUID
		var approvedPubkey, approvedAddress pgtype.Text
		err := tx.QueryRow(ctx, `
			UPDATE citizens.vase_auth_challenges
			SET claimed_at = $1
			WHERE challenge_id = $2
			  AND approved_at IS NOT NULL
			  AND claimed_at IS NULL
			  AND expires_at > $1
			RETURNING challenge_id, approved_account_id, approved_pubkey, approved_address, approved_created`,
			now, challengeID).Scan(&rec.ChallengeID, &approvedAccount, &approvedPubkey, &approvedAddress, &rec.ApprovedCreated)
		if err != nil {
			return err
		}
		if !approvedAccount.Valid {
			return pgx.ErrNoRows
		}
		rec.ApprovedAccount = approvedAccount.Bytes
		rec.ApprovedPubkey = approvedPubkey.String
		rec.ApprovedAddress = approvedAddress.String

		if hasPrevious {
			if _, err := tx.Exec(ctx, `DELETE FROM citizens.sessions WHERE token_digest = $1`, previousDigest[:]); err != nil {
				return err
			}
		}
		_, err = tx.Exec(ctx, `
			INSERT INTO citizens.sessions (token_digest, account_id, created_at, expires_at, auth_method)
			VALUES ($1, $2, $3, $4, 'strong')`,
			tokenDigest[:], rec.ApprovedAccount, now, now.Add(sessionLifetime))
		return err
	})
	return rec, err
}

func (s *signup) getVaseAuthStore() vaseAuthStore {
	if s.vaseStore != nil {
		return s.vaseStore
	}
	return pgVaseAuthStore{pool: s.pool}
}

func (s *signup) setVasePollCookie(w http.ResponseWriter, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name:     vasePollCookieName,
		Value:    value,
		Path:     "/",
		MaxAge:   maxAge,
		HttpOnly: true,
		Secure:   true,
		SameSite: http.SameSiteLaxMode,
	})
}

// protectVaseVerify mirrors s.protect("POST", ...) while allowing absent Origin
// headers for direct cross-device HTTP POST callbacks from mobile wallets.
func (s *signup) protectVaseVerify(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", http.MethodPost)
			authError(w, http.StatusMethodNotAllowed, "Unsupported request method.")
			return
		}
		origins := r.Header.Values("Origin")
		originAllowed := len(origins) == 0
		if len(origins) == 1 {
			expected := s.origin.String()
			if s.edge != nil {
				expected = s.edge.browserOrigin.String()
			}
			originAllowed = origins[0] == expected
		}
		contentType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		hostAllowed := r.Host == s.origin.Host || r.Host == s.listen || (s.walletOrigin != nil && r.Host == s.walletOrigin.Host)
		if s.edge != nil {
			_, hostAllowed = s.edge.authorize(r)
		}
		if !hostAllowed || !originAllowed || contentType != "application/json" {
			authError(w, http.StatusForbidden, "Use the member site to make this change.")
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		next(w, r.WithContext(ctx))
	}
}

func buildVaseAuthQRURL(origin, nonce, issuedAt, expiresAt, action, challengeID string) string {
	q := url.Values{}
	q.Set("v", "1")
	q.Set("action", action)
	q.Set("origin", origin)
	q.Set("nonce", nonce)
	q.Set("issuedAt", issuedAt)
	q.Set("expiresAt", expiresAt)
	q.Set("state", challengeID)
	q.Set("responseMode", "post")
	q.Set("callback", origin+"/api/member/vase-auth/verify")
	return vaseShortAuthOrigin + "/a?" + q.Encode()
}

func buildVaseAuthWebURL(origin, nonce, issuedAt, expiresAt, action, challengeID string) string {
	q := url.Values{}
	q.Set("v", "1")
	q.Set("action", action)
	q.Set("origin", origin)
	q.Set("nonce", nonce)
	q.Set("issuedAt", issuedAt)
	q.Set("expiresAt", expiresAt)
	q.Set("state", challengeID)
	q.Set("responseMode", "fragment")
	q.Set("callback", origin+"/citizens/")
	return vaseShortAuthOrigin + "/a?" + q.Encode()
}

func (s *signup) registerVaseAuth(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/member/vase-auth/challenge", s.protect("POST", s.vaseAuthChallenge))
	mux.HandleFunc("POST /api/member/vase-auth/verify", s.protectVaseVerify(s.vaseAuthVerify))
	mux.HandleFunc("GET /api/member/vase-auth/status", s.protect("GET", s.vaseAuthStatus))
}

func (s *signup) vaseAuthChallenge(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Action string `json:"action"`
	}
	// Allow empty body or JSON body with optional action.
	if r.ContentLength != 0 {
		if !readSignupJSON(w, r, &body) {
			return
		}
	}
	action := strings.TrimSpace(body.Action)
	if action == "" {
		action = browserconnect.ActionLogin
	}
	if err := browserconnect.ValidateAction(action); err != nil {
		authError(w, http.StatusBadRequest, "Invalid authentication action.")
		return
	}

	origin := s.origin.String()
	now := time.Now().UTC().Truncate(time.Second)
	challenge, err := browserconnect.CreateChallenge(browserconnect.CreateChallengeOptions{
		Origin:            origin,
		Action:            action,
		TTL:               vaseAuthChallengeTTL,
		Now:               now,
		AllowLoopbackHTTP: isLoopbackOriginURL(s.origin),
	})
	if err != nil {
		authError(w, http.StatusBadRequest, "Invalid authentication challenge parameters.")
		return
	}

	var challengeRaw [vaseAuthChallengeBytes]byte
	var pollRaw [32]byte
	if _, err := rand.Read(challengeRaw[:]); err != nil {
		sessionUnavailable(w)
		return
	}
	if _, err := rand.Read(pollRaw[:]); err != nil {
		sessionUnavailable(w)
		return
	}
	challengeID := hex.EncodeToString(challengeRaw[:])
	pollToken := tokenEncoding.EncodeToString(pollRaw[:])
	pollDigest := sha256.Sum256([]byte(pollToken))

	issuedTime, _ := browserconnect.ParseTimestamp(challenge.IssuedAt)
	expiresTime, _ := browserconnect.ParseTimestamp(challenge.ExpiresAt)

	if err := s.getVaseAuthStore().CreateChallenge(r.Context(), vaseAuthChallengeRecord{
		Nonce:           challenge.Nonce,
		ChallengeID:     challengeID,
		Origin:          challenge.Origin,
		Action:          challenge.Action,
		IssuedAt:        issuedTime,
		ExpiresAt:       expiresTime,
		PollTokenDigest: pollDigest[:],
	}); err != nil {
		sessionUnavailable(w)
		return
	}

	s.setVasePollCookie(w, pollToken, int(vaseAuthChallengeTTL.Seconds()))
	authJSON(w, http.StatusOK, map[string]any{
		"protocol":    challenge.Protocol,
		"method":      challenge.Method,
		"origin":      challenge.Origin,
		"nonce":       challenge.Nonce,
		"issuedAt":    challenge.IssuedAt,
		"expiresAt":   challenge.ExpiresAt,
		"action":      challenge.Action,
		"challengeId": challengeID,
		"pollToken":   pollToken,
		"qrUrl":       buildVaseAuthQRURL(challenge.Origin, challenge.Nonce, challenge.IssuedAt, challenge.ExpiresAt, challenge.Action, challengeID),
		"webVaseUrl":  buildVaseAuthWebURL(challenge.Origin, challenge.Nonce, challenge.IssuedAt, challenge.ExpiresAt, challenge.Action, challengeID),
	})
}

// vaseChallengeStoreAdapter bridges vaseAuthStore into browserconnect.ChallengeStore
// so browserconnect.VerifyAuthWithStore atomically consumes the challenge via
// ConsumeChallenge BEFORE evaluating the BIP-340 Schnorr signature.
type vaseChallengeStoreAdapter struct {
	store          vaseAuthStore
	expectedOrigin string
	now            time.Time
	consumed       *vaseAuthChallengeRecord
}

func (a *vaseChallengeStoreAdapter) Put(_ context.Context, _ browserconnect.Challenge) error {
	return errors.New("not supported")
}

func (a *vaseChallengeStoreAdapter) Take(ctx context.Context, nonce string) (browserconnect.Challenge, bool, error) {
	rec, err := a.store.ConsumeChallenge(ctx, nonce, a.expectedOrigin, a.now)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return browserconnect.Challenge{}, false, nil
		}
		return browserconnect.Challenge{}, false, err
	}
	cp := rec
	a.consumed = &cp
	return browserconnect.Challenge{
		Protocol:  vaseAuthProtocol,
		Method:    vaseAuthMethod,
		Origin:    rec.Origin,
		Nonce:     rec.Nonce,
		IssuedAt:  browserconnect.FormatTimestamp(rec.IssuedAt),
		ExpiresAt: browserconnect.FormatTimestamp(rec.ExpiresAt),
		Action:    rec.Action,
	}, true, nil
}

// unwrapVerifyPayload accepts either a direct WalletAuthenticateResult JSON object
// OR a normative responseMode=post callback envelope:
//   {"protocol":"browser-connect/1","state":"<challengeId>","status":"ok","result":{...}}
// It rejects oversized, non-UTF-8, duplicate-key, or unknown-key envelopes strictly.
func unwrapVerifyPayload(raw []byte) (resultJSON []byte, state string, isCallbackEnvelope bool, err error) {
	if len(raw) == 0 || len(raw) > browserconnect.MaxJSONBytes || !utf8.Valid(raw) {
		return nil, "", false, errors.New("invalid JSON payload size or UTF-8 encoding")
	}
	// Fast check: try parsing top-level keys without allowing duplicates.
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	tok, err := dec.Token()
	if err != nil {
		return nil, "", false, errors.New("malformed JSON payload")
	}
	if delim, ok := tok.(json.Delim); !ok || delim != '{' {
		return nil, "", false, errors.New("JSON payload must be an object")
	}
	seen := make(map[string]bool)
	hasResultKey := false
	for dec.More() {
		kTok, err := dec.Token()
		if err != nil {
			return nil, "", false, errors.New("malformed JSON key")
		}
		key, ok := kTok.(string)
		if !ok || key == "__proto__" || key == "constructor" || key == "prototype" || seen[key] {
			return nil, "", false, errors.New("invalid or duplicate JSON key")
		}
		seen[key] = true
		var skip json.RawMessage
		if err := dec.Decode(&skip); err != nil {
			return nil, "", false, errors.New("malformed JSON value")
		}
		if key == "result" {
			hasResultKey = true
		}
	}
	if _, err := dec.Token(); err != nil {
		return nil, "", false, errors.New("unterminated JSON object")
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil, "", false, errors.New("trailing JSON content")
	}

	if !hasResultKey {
		// Direct WalletAuthenticateResult JSON — pass raw bytes straight to browserconnect.
		return raw, "", false, nil
	}

	// Normative responseMode=post callback envelope.
	for k := range seen {
		switch k {
		case "protocol", "state", "status", "result":
		default:
			return nil, "", false, fmt.Errorf("unknown callback envelope field %q", k)
		}
	}
	var env struct {
		Protocol string          `json:"protocol"`
		State    string          `json:"state"`
		Status   string          `json:"status"`
		Result   json.RawMessage `json:"result"`
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		return nil, "", false, errors.New("malformed callback envelope")
	}
	if env.Protocol != vaseAuthProtocol || env.Status != "ok" || len(env.Result) == 0 {
		return nil, "", false, errors.New("invalid callback envelope")
	}
	if env.State != "" && !vaseChallengeIDRe.MatchString(env.State) {
		return nil, "", false, errors.New("invalid callback state")
	}
	return env.Result, env.State, true, nil
}

func (s *signup) vaseAuthVerify(w http.ResponseWriter, r *http.Request) {
	rawBody, err := io.ReadAll(io.LimitReader(r.Body, browserconnect.MaxJSONBytes+1))
	if err != nil || len(rawBody) == 0 || len(rawBody) > browserconnect.MaxJSONBytes {
		authError(w, http.StatusBadRequest, "Invalid authentication payload.")
		return
	}

	resultJSON, callbackState, isCallbackEnvelope, err := unwrapVerifyPayload(rawBody)
	if err != nil {
		authError(w, http.StatusBadRequest, "Invalid authentication payload.")
		return
	}

	ctx := r.Context()
	now := time.Now().UTC()
	expectedOrigin := s.origin.String()
	store := s.getVaseAuthStore()
	adapter := &vaseChallengeStoreAdapter{
		store:          store,
		expectedOrigin: expectedOrigin,
		now:            now,
	}

	verified, err := browserconnect.VerifyAuthWithStore(ctx, adapter, resultJSON, browserconnect.VerifyAuthOptions{
		ExpectedOrigin:    expectedOrigin,
		AllowLoopbackHTTP: isLoopbackOriginURL(s.origin),
		Now:               now,
		MaxJSONBytes:      browserconnect.MaxJSONBytes,
	})
	if err != nil {
		code, ok := browserconnect.ErrorCodeOf(err)
		if !ok {
			sessionUnavailable(w)
			return
		}
		switch code {
		case browserconnect.ErrOriginMismatch:
			authError(w, http.StatusForbidden, "Authentication origin mismatch.")
		case browserconnect.ErrChallengeNotFound, browserconnect.ErrExpired, browserconnect.ErrSignatureInvalid, browserconnect.ErrNonceMismatch, browserconnect.ErrActionMismatch, browserconnect.ErrTimestampMismatch:
			authError(w, http.StatusUnauthorized, "Authentication proof is invalid or expired.")
		default:
			authError(w, http.StatusBadRequest, "Invalid authentication payload.")
		}
		return
	}

	// Read Lotus address from the configured CAIP-2 chain id (LOTUS_CITIZENS_CAIP2),
	// or from a validated bip122:* entry carrying a Lotus Bech32m address
	// (unauthenticated wallet-supplied metadata outside the BIP-340 signature).
	lotusAddress := ""
	if addr, ok := selectLotusChainAddress(verified.ChainAddresses, strings.TrimSpace(os.Getenv("LOTUS_CITIZENS_CAIP2"))); ok {
		if len(addr) < 14 || len(addr) > 128 {
			authError(w, http.StatusBadRequest, "Invalid Lotus address.")
			return
		}
		lotusAddress = addr
	}

	// Cross-device QR callback (mobile wallet HTTP POST without browser Origin or
	// normative responseMode=post callback envelope): approve the challenge for the polling desktop.
	isCrossDevice := isCallbackEnvelope || len(r.Header.Values("Origin")) == 0
	if isCrossDevice {
		challengeID := callbackState
		if challengeID == "" && adapter.consumed != nil {
			challengeID = adapter.consumed.ChallengeID
		}
		if challengeID == "" || adapter.consumed == nil || challengeID != adapter.consumed.ChallengeID {
			authError(w, http.StatusUnauthorized, "Authentication challenge state mismatch.")
			return
		}
		res, err := store.UpsertIdentityAndApproveChallenge(ctx, verified.Nonce, challengeID, verified.Pubkey, expectedOrigin, lotusAddress, now)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				authError(w, http.StatusUnauthorized, "Authentication challenge is invalid or expired.")
				return
			}
			sessionUnavailable(w)
			return
		}
		resp := map[string]any{
			"authenticated": true,
			"crossDevice":   true,
			"challengeId":   challengeID,
			"pubkey":        verified.Pubkey,
			"created":       res.Created,
		}
		if res.StoredAddress != "" {
			resp["lotusAddress"] = res.StoredAddress
		}
		authJSON(w, http.StatusOK, resp)
		return
	}

	var randomToken [32]byte
	if _, err := rand.Read(randomToken[:]); err != nil {
		sessionUnavailable(w)
		return
	}
	tokenDigest := sha256.Sum256(randomToken[:])
	previous, hasPrevious := s.sessionDigest(r)

	res, err := store.UpsertIdentityAndCreateSession(ctx, verified.Pubkey, expectedOrigin, lotusAddress, tokenDigest, previous, hasPrevious, now)
	if err != nil {
		sessionUnavailable(w)
		return
	}

	s.setSessionCookie(w, tokenEncoding.EncodeToString(randomToken[:]), int(sessionLifetime.Seconds()))
	resp := map[string]any{
		"authenticated": true,
		"accountId":     res.AccountID.String(),
		"pubkey":        verified.Pubkey,
		"created":       res.Created,
	}
	if res.StoredAddress != "" {
		resp["lotusAddress"] = res.StoredAddress
	}
	authJSON(w, http.StatusOK, resp)
}

func (s *signup) vaseAuthStatus(w http.ResponseWriter, r *http.Request) {
	challengeID := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("challengeId")))
	if !vaseChallengeIDRe.MatchString(challengeID) {
		authError(w, http.StatusBadRequest, "Invalid challengeId.")
		return
	}

	pollToken := strings.TrimSpace(r.Header.Get("X-Lotus-Vase-Poll"))
	if pollToken == "" {
		if cookie, err := r.Cookie(vasePollCookieName); err == nil {
			pollToken = strings.TrimSpace(cookie.Value)
		}
	}
	if pollToken == "" {
		authError(w, http.StatusUnauthorized, "Missing Vase poll token.")
		return
	}

	ctx := r.Context()
	now := time.Now().UTC()
	store := s.getVaseAuthStore()
	rec, err := store.GetChallengeByID(ctx, challengeID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			authJSON(w, http.StatusOK, map[string]any{"status": "expired"})
			return
		}
		sessionUnavailable(w)
		return
	}

	gotDigest := sha256.Sum256([]byte(pollToken))
	if len(rec.PollTokenDigest) != len(gotDigest) || subtle.ConstantTimeCompare(rec.PollTokenDigest, gotDigest[:]) != 1 {
		authError(w, http.StatusUnauthorized, "Invalid Vase poll token.")
		return
	}

	if rec.ClaimedAt != nil || !rec.ExpiresAt.After(now) {
		s.setVasePollCookie(w, "", -1)
		authJSON(w, http.StatusOK, map[string]any{"status": "expired"})
		return
	}

	if rec.ApprovedAt == nil {
		authJSON(w, http.StatusOK, map[string]any{"status": "pending"})
		return
	}

	var randomToken [32]byte
	if _, err := rand.Read(randomToken[:]); err != nil {
		sessionUnavailable(w)
		return
	}
	tokenDigest := sha256.Sum256(randomToken[:])
	previous, hasPrevious := s.sessionDigest(r)

	claimed, err := store.ClaimApprovedChallenge(ctx, challengeID, tokenDigest, previous, hasPrevious, now)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			s.setVasePollCookie(w, "", -1)
			authJSON(w, http.StatusOK, map[string]any{"status": "expired"})
			return
		}
		sessionUnavailable(w)
		return
	}

	s.setVasePollCookie(w, "", -1)
	s.setSessionCookie(w, tokenEncoding.EncodeToString(randomToken[:]), int(sessionLifetime.Seconds()))
	resp := map[string]any{
		"status":        "approved",
		"authenticated": true,
		"accountId":     claimed.ApprovedAccount.String(),
		"pubkey":        claimed.ApprovedPubkey,
		"created":       claimed.ApprovedCreated,
	}
	if claimed.ApprovedAddress != "" {
		resp["lotusAddress"] = claimed.ApprovedAddress
	}
	authJSON(w, http.StatusOK, resp)
}

func selectLotusChainAddress(chainAddresses map[string]string, configuredCAIP2 string) (string, bool) {
	if configuredCAIP2 != "" {
		addr, ok := chainAddresses[configuredCAIP2]
		return addr, ok
	}
	keys := make([]string, 0, len(chainAddresses))
	for k := range chainAddresses {
		if strings.HasPrefix(k, "bip122:") {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	for _, k := range keys {
		addr := chainAddresses[k]
		lower := strings.ToLower(addr)
		if strings.HasPrefix(lower, "xpi1") || strings.HasPrefix(lower, "txpi1") || strings.HasPrefix(lower, "rxpi1") {
			return addr, true
		}
	}
	return "", false
}
