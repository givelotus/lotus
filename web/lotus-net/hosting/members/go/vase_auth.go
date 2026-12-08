package main

import (
	"crypto/rand"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

//go:embed migrations/017_vase_auth.sql
var vaseAuthMigration string

const (
	vaseAuthProtocol       = "browser-connect/1"
	vaseAuthTag            = "browser-connect-auth/1"
	vaseAuthMethod         = "wallet_authenticate"
	vaseAuthChallengeTTL   = 5 * time.Minute
	vaseAuthNonceBytes     = 32 // 256 bits (>= 128 bits required)
	vasePasswordlessMarker = "!vase-passwordless"
)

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

func (s *signup) registerVaseAuth(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/member/vase-auth/challenge", s.protect("POST", s.vaseAuthChallenge))
	mux.HandleFunc("POST /api/member/vase-auth/verify", s.protect("POST", s.vaseAuthVerify))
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
	if _, err := rand.Read(nonceRaw[:]); err != nil {
		sessionUnavailable(w)
		return
	}
	nonce := hex.EncodeToString(nonceRaw[:])
	now := time.Now().UTC().Truncate(time.Second)
	expires := now.Add(vaseAuthChallengeTTL)
	origin := s.origin.String()

	if _, err := s.pool.Exec(r.Context(), `
		INSERT INTO citizens.vase_auth_challenges (nonce, origin, action, issued_at, expires_at)
		VALUES ($1, $2, $3, $4, $5)`,
		nonce, origin, action, now, expires); err != nil {
		sessionUnavailable(w)
		return
	}

	authJSON(w, http.StatusOK, map[string]any{
		"protocol":  vaseAuthProtocol,
		"method":    vaseAuthMethod,
		"origin":    origin,
		"nonce":     nonce,
		"issuedAt":  now.Format(time.RFC3339),
		"expiresAt": expires.Format(time.RFC3339),
		"action":    action,
	})
}

func (s *signup) vaseAuthVerify(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Pubkey         string            `json:"pubkey"`
		Signature      string            `json:"signature"`
		Origin         string            `json:"origin"`
		Nonce          string            `json:"nonce"`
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
	// Atomically consume the single-use challenge before verifying the signature
	// so replayed or failed attempts cannot reuse the nonce.
	var action string
	var issuedAt, expiresAt time.Time
	err = s.pool.QueryRow(ctx, `
		UPDATE citizens.vase_auth_challenges
		SET consumed_at = clock_timestamp()
		WHERE nonce = $1
		  AND origin = $2
		  AND consumed_at IS NULL
		  AND expires_at > clock_timestamp()
		RETURNING action, issued_at, expires_at`,
		nonce, expectedOrigin).Scan(&action, &issuedAt, &expiresAt)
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
		issuedAt.UTC().Format(time.RFC3339),
		expiresAt.UTC().Format(time.RFC3339),
		action,
	)
	if !verifyBIP340(pubkey, digest, sig) {
		authError(w, http.StatusUnauthorized, "Invalid Vase signature.")
		return
	}

	var randomToken [32]byte
	if _, err := rand.Read(randomToken[:]); err != nil {
		sessionUnavailable(w)
		return
	}
	tokenDigest := sha256.Sum256(randomToken[:])
	previous, hasPrevious := s.sessionDigest(r)

	var accountID uuid.UUID
	var created bool
	var storedAddress string

	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var existingID pgtype.UUID
		var existingAddr pgtype.Text
		err := tx.QueryRow(ctx, `
			SELECT account_id, lotus_address
			FROM citizens.vase_identities
			WHERE slip13_pubkey = $1
			FOR UPDATE`, pubkeyHex).Scan(&existingID, &existingAddr)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}

		now := time.Now().UTC()
		if errors.Is(err, pgx.ErrNoRows) {
			accountID = uuid.New()
			created = true
			syntheticEmail := fmt.Sprintf("vase-%s@identity.lotus.invalid", pubkeyHex[:24])
			if _, err := tx.Exec(ctx, `
				INSERT INTO citizens.accounts (id, email, name, password_hash, created_at, email_verified_at)
				VALUES ($1, $2, $3, $4, $5, $5)`,
				accountID, syntheticEmail, "Vase Citizen", vasePasswordlessMarker, now); err != nil {
				return err
			}
			var addrArg any
			if lotusAddress != "" {
				addrArg = lotusAddress
				storedAddress = lotusAddress
			}
			if _, err := tx.Exec(ctx, `
				INSERT INTO citizens.vase_identities (slip13_pubkey, account_id, origin, lotus_address, created_at, last_used_at)
				VALUES ($1, $2, $3, $4, $5, $5)`,
				pubkeyHex, accountID, expectedOrigin, addrArg, now); err != nil {
				return err
			}
		} else {
			accountID = existingID.Bytes
			storedAddress = existingAddr.String
			if lotusAddress != "" {
				storedAddress = lotusAddress
				if _, err := tx.Exec(ctx, `
					UPDATE citizens.vase_identities
					SET last_used_at = $1, lotus_address = $2
					WHERE slip13_pubkey = $3`, now, lotusAddress, pubkeyHex); err != nil {
					return err
				}
			} else {
				if _, err := tx.Exec(ctx, `
					UPDATE citizens.vase_identities
					SET last_used_at = $1
					WHERE slip13_pubkey = $2`, now, pubkeyHex); err != nil {
					return err
				}
			}
		}

		if hasPrevious {
			if _, err := tx.Exec(ctx, `DELETE FROM citizens.sessions WHERE token_digest = $1`, previous[:]); err != nil {
				return err
			}
		}
		_, err = tx.Exec(ctx, `
			INSERT INTO citizens.sessions (token_digest, account_id, created_at, expires_at, auth_method)
			VALUES ($1, $2, $3, $4, 'strong')`,
			tokenDigest[:], accountID, now, now.Add(sessionLifetime))
		return err
	})
	if err != nil {
		sessionUnavailable(w)
		return
	}

	s.setSessionCookie(w, tokenEncoding.EncodeToString(randomToken[:]), int(sessionLifetime.Seconds()))
	resp := map[string]any{
		"authenticated": true,
		"accountId":     accountID.String(),
		"pubkey":        pubkeyHex,
		"created":       created,
	}
	if storedAddress != "" {
		resp["lotusAddress"] = storedAddress
	}
	authJSON(w, http.StatusOK, resp)
}
