package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	_ "embed"
	"encoding/hex"
	"errors"
	"fmt"
	"math/big"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed migrations/017_vase_auth.sql
var vaseAuthMigration string

const (
	vaseAuthProtocol       = "browser-connect/1"
	vaseAuthTag            = "browser-connect-auth/1"
	vaseAuthMethod         = "wallet_authenticate"
	vaseAuthChallengeTTL   = 5 * time.Minute
	vaseAuthNonceBytes     = 32 // 256 bits (>= 128 bits required)
	vaseAuthChallengeBytes = 16 // 128-bit challengeId (32 lowercase hex)
	vasePasswordlessMarker = "!vase-passwordless"
	vasePollCookieName     = "__Host-lotus.vase_poll"
	vaseShortAuthOrigin    = "https://xpi.cash"
)

var vaseChallengeIDRe = regexp.MustCompile(`^[0-9a-f]{32}$`)

// secp256k1 curve parameters for BIP-340 Schnorr verification.
var (
	secpP, _  = new(big.Int).SetString("FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F", 16)
	secpN, _  = new(big.Int).SetString("FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141", 16)
	secpGx, _ = new(big.Int).SetString("79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798", 16)
	secpGy, _ = new(big.Int).SetString("483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8", 16)
	secpExp   = new(big.Int).Rsh(new(big.Int).Add(secpP, big.NewInt(1)), 2) // (p + 1) / 4
	bigZero   = big.NewInt(0)
	bigOne    = big.NewInt(1)
	bigTwo    = big.NewInt(2)
	bigThree  = big.NewInt(3)
	bigSeven  = big.NewInt(7)
)

type secpPoint struct {
	x, y *big.Int
	inf  bool
}

func secpAdd(p1, p2 secpPoint) secpPoint {
	if p1.inf {
		return p2
	}
	if p2.inf {
		return p1
	}
	if p1.x.Cmp(p2.x) == 0 {
		if p1.y.Cmp(p2.y) != 0 || p1.y.Sign() == 0 {
			return secpPoint{inf: true}
		}
		// Point doubling: lambda = (3 * x1^2) / (2 * y1) mod p
		num := new(big.Int).Mul(p1.x, p1.x)
		num.Mod(num, secpP)
		num.Mul(num, bigThree)
		num.Mod(num, secpP)
		den := new(big.Int).Mul(p1.y, bigTwo)
		den.Mod(den, secpP)
		denInv := new(big.Int).ModInverse(den, secpP)
		if denInv == nil {
			return secpPoint{inf: true}
		}
		lam := new(big.Int).Mul(num, denInv)
		lam.Mod(lam, secpP)
		rx := new(big.Int).Mul(lam, lam)
		rx.Sub(rx, new(big.Int).Mul(bigTwo, p1.x))
		rx.Mod(rx, secpP)
		ry := new(big.Int).Sub(p1.x, rx)
		ry.Mul(lam, ry)
		ry.Sub(ry, p1.y)
		ry.Mod(ry, secpP)
		return secpPoint{x: rx, y: ry}
	}
	// Point addition: lambda = (y2 - y1) / (x2 - x1) mod p
	num := new(big.Int).Sub(p2.y, p1.y)
	num.Mod(num, secpP)
	den := new(big.Int).Sub(p2.x, p1.x)
	den.Mod(den, secpP)
	denInv := new(big.Int).ModInverse(den, secpP)
	if denInv == nil {
		return secpPoint{inf: true}
	}
	lam := new(big.Int).Mul(num, denInv)
	lam.Mod(lam, secpP)
	rx := new(big.Int).Mul(lam, lam)
	rx.Sub(rx, p1.x)
	rx.Sub(rx, p2.x)
	rx.Mod(rx, secpP)
	ry := new(big.Int).Sub(p1.x, rx)
	ry.Mul(lam, ry)
	ry.Sub(ry, p1.y)
	ry.Mod(ry, secpP)
	return secpPoint{x: rx, y: ry}
}

func secpScalarMul(p secpPoint, k *big.Int) secpPoint {
	res := secpPoint{inf: true}
	addend := p
	for i := 0; i < k.BitLen(); i++ {
		if k.Bit(i) == 1 {
			res = secpAdd(res, addend)
		}
		addend = secpAdd(addend, addend)
	}
	return res
}

func liftX(x *big.Int) (secpPoint, bool) {
	if x.Sign() < 0 || x.Cmp(secpP) >= 0 {
		return secpPoint{inf: true}, false
	}
	// c = x^3 + 7 mod p
	c := new(big.Int).Exp(x, bigThree, secpP)
	c.Add(c, bigSeven)
	c.Mod(c, secpP)
	// y = c^((p+1)/4) mod p
	y := new(big.Int).Exp(c, secpExp, secpP)
	// Verify y^2 == c mod p
	check := new(big.Int).Mul(y, y)
	check.Mod(check, secpP)
	if check.Cmp(c) != 0 {
		return secpPoint{inf: true}, false
	}
	if y.Bit(0) != 0 {
		y.Sub(secpP, y)
	}
	return secpPoint{x: new(big.Int).Set(x), y: y}, true
}

func bip340TaggedHash(tag string, parts ...[]byte) [32]byte {
	tagHash := sha256.Sum256([]byte(tag))
	h := sha256.New()
	h.Write(tagHash[:])
	h.Write(tagHash[:])
	for _, part := range parts {
		h.Write(part)
	}
	var out [32]byte
	copy(out[:], h.Sum(nil))
	return out
}

// verifyBIP340 verifies a 64-byte BIP-340 Schnorr signature against a 32-byte
// x-only secp256k1 public key and a 32-byte message digest.
func verifyBIP340(pubkey [32]byte, msg32 [32]byte, sig [64]byte) bool {
	px := new(big.Int).SetBytes(pubkey[:])
	P, ok := liftX(px)
	if !ok {
		return false
	}
	r := new(big.Int).SetBytes(sig[:32])
	s := new(big.Int).SetBytes(sig[32:])
	if r.Cmp(secpP) >= 0 || s.Cmp(secpN) >= 0 {
		return false
	}
	eHash := bip340TaggedHash("BIP0340/challenge", sig[:32], pubkey[:], msg32[:])
	e := new(big.Int).SetBytes(eHash[:])
	e.Mod(e, secpN)

	// R = s*G - e*P = s*G + (n - e)*P
	G := secpPoint{x: secpGx, y: secpGy}
	sG := secpScalarMul(G, s)
	negE := new(big.Int).Sub(secpN, e)
	negE.Mod(negE, secpN)
	negEP := secpScalarMul(P, negE)
	R := secpAdd(sG, negEP)
	if R.inf || R.y.Bit(0) != 0 || R.x.Cmp(r) != 0 {
		return false
	}
	return true
}

// canonicalVaseAuthChallenge builds the domain-separated canonical challenge
// string for browser-connect-auth/1.
func canonicalVaseAuthChallenge(origin, nonce, issuedAt, expiresAt, action string) string {
	if action == "" {
		action = "login"
	}
	return fmt.Sprintf("%s\norigin:%s\nnonce:%s\nissuedAt:%s\nexpiresAt:%s\naction:%s",
		vaseAuthTag, origin, nonce, issuedAt, expiresAt, action)
}

func vaseAuthChallengeDigest(origin, nonce, issuedAt, expiresAt, action string) [32]byte {
	canonical := canonicalVaseAuthChallenge(origin, nonce, issuedAt, expiresAt, action)
	return bip340TaggedHash(vaseAuthTag, []byte(canonical))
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
// headers for direct cross-device HTTP POST callbacks from native Dart Vase.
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
		action = "login"
	}
	switch action {
	case "login", "signup", "link":
	default:
		authError(w, http.StatusBadRequest, "Invalid authentication action.")
		return
	}

	var nonceRaw [vaseAuthNonceBytes]byte
	var challengeRaw [vaseAuthChallengeBytes]byte
	var pollRaw [32]byte
	if _, err := rand.Read(nonceRaw[:]); err != nil {
		sessionUnavailable(w)
		return
	}
	if _, err := rand.Read(challengeRaw[:]); err != nil {
		sessionUnavailable(w)
		return
	}
	if _, err := rand.Read(pollRaw[:]); err != nil {
		sessionUnavailable(w)
		return
	}
	nonce := hex.EncodeToString(nonceRaw[:])
	challengeID := hex.EncodeToString(challengeRaw[:])
	pollToken := tokenEncoding.EncodeToString(pollRaw[:])
	pollDigest := sha256.Sum256([]byte(pollToken))

	now := time.Now().UTC().Truncate(time.Second)
	expires := now.Add(vaseAuthChallengeTTL)
	origin := s.origin.String()
	issuedStr := now.Format(time.RFC3339)
	expiresStr := expires.Format(time.RFC3339)

	if err := s.getVaseAuthStore().CreateChallenge(r.Context(), vaseAuthChallengeRecord{
		Nonce:           nonce,
		ChallengeID:     challengeID,
		Origin:          origin,
		Action:          action,
		IssuedAt:        now,
		ExpiresAt:       expires,
		PollTokenDigest: pollDigest[:],
	}); err != nil {
		sessionUnavailable(w)
		return
	}

	s.setVasePollCookie(w, pollToken, int(vaseAuthChallengeTTL.Seconds()))
	authJSON(w, http.StatusOK, map[string]any{
		"protocol":    vaseAuthProtocol,
		"method":      vaseAuthMethod,
		"origin":      origin,
		"nonce":       nonce,
		"issuedAt":    issuedStr,
		"expiresAt":   expiresStr,
		"action":      action,
		"challengeId": challengeID,
		"pollToken":   pollToken,
		"qrUrl":       buildVaseAuthQRURL(origin, nonce, issuedStr, expiresStr, action, challengeID),
		"webVaseUrl":  buildVaseAuthWebURL(origin, nonce, issuedStr, expiresStr, action, challengeID),
	})
}

func (s *signup) vaseAuthVerify(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Pubkey         string            `json:"pubkey"`
		Signature      string            `json:"signature"`
		Origin         string            `json:"origin"`
		Nonce          string            `json:"nonce"`
		State          string            `json:"state"`
		ChallengeID    string            `json:"challengeId"`
		CrossDevice    bool              `json:"crossDevice"`
		LotusAddress   string            `json:"lotusAddress"`
		ChainAddresses map[string]string `json:"chainAddresses"`
	}
	if !readSignupJSON(w, r, &body) {
		return
	}

	pubkeyHex := strings.ToLower(strings.TrimSpace(body.Pubkey))
	sigHex := strings.ToLower(strings.TrimSpace(body.Signature))
	nonce := strings.TrimSpace(body.Nonce)
	origin := strings.TrimSpace(body.Origin)
	challengeID := strings.ToLower(strings.TrimSpace(body.ChallengeID))
	if challengeID == "" {
		challengeID = strings.ToLower(strings.TrimSpace(body.State))
	}
	lotusAddress := strings.TrimSpace(body.LotusAddress)
	if lotusAddress == "" && len(body.ChainAddresses) > 0 {
		for k, v := range body.ChainAddresses {
			if strings.HasPrefix(k, "bip122:lotus") && strings.TrimSpace(v) != "" {
				lotusAddress = strings.TrimSpace(v)
				break
			}
		}
	}

	if len(pubkeyHex) != 64 || len(sigHex) != 128 || len(nonce) < 32 || len(nonce) > 128 {
		authError(w, http.StatusBadRequest, "Invalid Vase authentication payload.")
		return
	}
	expectedOrigin := s.origin.String()
	if origin != expectedOrigin {
		authError(w, http.StatusForbidden, "Authentication origin mismatch.")
		return
	}
	if lotusAddress != "" && (len(lotusAddress) < 14 || len(lotusAddress) > 128) {
		authError(w, http.StatusBadRequest, "Invalid Lotus address.")
		return
	}

	pubBytes, err := hex.DecodeString(pubkeyHex)
	if err != nil || len(pubBytes) != 32 {
		authError(w, http.StatusBadRequest, "Invalid Vase public key.")
		return
	}
	sigBytes, err := hex.DecodeString(sigHex)
	if err != nil || len(sigBytes) != 64 {
		authError(w, http.StatusBadRequest, "Invalid Vase signature encoding.")
		return
	}
	var pubkey [32]byte
	var sig [64]byte
	copy(pubkey[:], pubBytes)
	copy(sig[:], sigBytes)

	ctx := r.Context()
	now := time.Now().UTC()
	store := s.getVaseAuthStore()
	// Atomically consume the single-use challenge before verifying the signature
	// so replayed or failed attempts cannot reuse the nonce.
	rec, err := store.ConsumeChallenge(ctx, nonce, expectedOrigin, now)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			authError(w, http.StatusUnauthorized, "Authentication challenge is invalid or expired.")
			return
		}
		sessionUnavailable(w)
		return
	}

	digest := vaseAuthChallengeDigest(
		expectedOrigin,
		nonce,
		rec.IssuedAt.UTC().Format(time.RFC3339),
		rec.ExpiresAt.UTC().Format(time.RFC3339),
		rec.Action,
	)
	if !verifyBIP340(pubkey, digest, sig) {
		authError(w, http.StatusUnauthorized, "Invalid Vase signature.")
		return
	}

	// Cross-device QR callback (native Dart Vase HTTP POST without browser Origin
	// or explicit crossDevice flag): approve the challenge for the polling desktop.
	isCrossDevice := body.CrossDevice || len(r.Header.Values("Origin")) == 0
	if isCrossDevice {
		if challengeID == "" {
			challengeID = rec.ChallengeID
		}
		if challengeID == "" || challengeID != rec.ChallengeID {
			authError(w, http.StatusUnauthorized, "Authentication challenge state mismatch.")
			return
		}
		res, err := store.UpsertIdentityAndApproveChallenge(ctx, nonce, challengeID, pubkeyHex, expectedOrigin, lotusAddress, now)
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
			"pubkey":        pubkeyHex,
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

	res, err := store.UpsertIdentityAndCreateSession(ctx, pubkeyHex, expectedOrigin, lotusAddress, tokenDigest, previous, hasPrevious, now)
	if err != nil {
		sessionUnavailable(w)
		return
	}

	s.setSessionCookie(w, tokenEncoding.EncodeToString(randomToken[:]), int(sessionLifetime.Seconds()))
	resp := map[string]any{
		"authenticated": true,
		"accountId":     res.AccountID.String(),
		"pubkey":        pubkeyHex,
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
