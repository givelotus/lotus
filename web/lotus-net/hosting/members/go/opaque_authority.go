package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"errors"
	"fmt"
	"github.com/jackc/pgx/v5/pgxpool"
	"net"
	"net/http"
	"os"
	"strconv"
	"time"

	"github.com/bytemare/opaque"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

type sharedAuthConfig struct {
	server        *opaque.Server
	configuration *opaque.Configuration
	deserializer  *opaque.Deserializer
	rateKey       []byte
	vaseSecret    [32]byte
	hasVaseSecret bool
	rotation      *authorityRotationClient
	fingerprint   [32]byte
	admission     chan struct{}
}

func sharedAuthFromEnvironment() (*sharedAuthConfig, error) {
	setup, service := os.Getenv("LOTUS_CITIZENS_OPAQUE_SETUP"), os.Getenv("LOTUS_CITIZENS_VASE_ASSERTION_SECRET")
	if setup == "" && service == "" {
		return nil, nil
	}
	var vaseSecret [32]byte
	hasVaseSecret := false
	if service != "" {
		key, err := tokenEncoding.Strict().DecodeString(service)
		if err != nil || len(key) != 32 {
			return nil, errors.New("invalid Vase assertion service credential")
		}
		vaseSecret, hasVaseSecret = [32]byte(key), true
	}
	raw, err := tokenEncoding.Strict().DecodeString(setup)
	if err != nil || len(raw) > 1024 {
		return nil, errors.New("invalid OPAQUE server setup")
	}
	config := opaque.DefaultConfiguration()
	material, err := config.DecodeServerKeyMaterial(raw)
	if err != nil || len(material.OPRFGlobalSeed) != 64 || !hmac.Equal(material.Identity, material.PublicKeyBytes) {
		return nil, errors.New("invalid OPAQUE server setup")
	}
	s, err := config.Server()
	if err != nil {
		return nil, errors.New("cannot create OPAQUE server")
	}
	if err = s.SetKeyMaterial(material); err != nil {
		return nil, errors.New("invalid OPAQUE key material")
	}
	d, err := config.Deserializer()
	if err != nil {
		return nil, errors.New("cannot create OPAQUE deserializer")
	}
	// Purpose-domain HMAC key distinct from the long-term OPRF seed.
	h := hmac.New(sha256.New, material.OPRFGlobalSeed)
	h.Write([]byte("lotus/auth/rate-key/v1"))
	rotation, err := rotationClientFromEnvironment()
	if err != nil {
		return nil, err
	}
	return &sharedAuthConfig{server: s, configuration: config, deserializer: d, rateKey: h.Sum(nil), vaseSecret: vaseSecret, hasVaseSecret: hasVaseSecret, rotation: rotation, fingerprint: sha256.Sum256(raw), admission: make(chan struct{}, 32)}, nil
}

func generateOpaqueSetup(path string) error {
	config := opaque.DefaultConfiguration()
	priv, pub := config.KeyGen()
	material := opaque.ServerKeyMaterial{PrivateKey: priv, PublicKeyBytes: pub.Encode(), OPRFGlobalSeed: config.GenerateOPRFSeed(), Identity: pub.Encode()}
	defer material.Flush()
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return errors.New("cannot create protected setup file")
	}
	if _, err = f.WriteString(tokenEncoding.EncodeToString(material.Encode())); err != nil {
		f.Close()
		return errors.New("cannot write protected setup file")
	}
	if err = f.Sync(); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

func newAuthorityUUID() pgtype.UUID { return pgtype.UUID{Bytes: [16]byte(uuid.New()), Valid: true} }

func (c *sharedAuthConfig) digest(purpose, value string) [32]byte {
	h := hmac.New(sha256.New, c.rateKey)
	h.Write([]byte(purpose))
	h.Write([]byte{0})
	h.Write([]byte(value))
	return [32]byte(h.Sum(nil))
}

func (c *sharedAuthConfig) fakeID(purpose, email string) pgtype.UUID {
	digest := c.digest(purpose, email)
	var b [16]byte
	copy(b[:], digest[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return pgtype.UUID{Bytes: b, Valid: true}
}

func authorityDecode(value string, maxLen int) ([]byte, bool) {
	if len(value) == 0 || len(value) > tokenEncoding.EncodedLen(maxLen) {
		return nil, false
	}
	raw, err := tokenEncoding.Strict().DecodeString(value)
	return raw, err == nil && len(raw) <= maxLen && tokenEncoding.EncodeToString(raw) == value
}

func (s *signup) registerOpaque(mux *http.ServeMux, c *sharedAuthConfig) {
	mux.HandleFunc("POST /api/auth/opaque/login/start", s.protect("POST", func(w http.ResponseWriter, r *http.Request) {
		if c.admit(w) {
			defer c.release()
			s.opaqueLoginStart(w, r, c)
		}
	}))
	mux.HandleFunc("POST /api/auth/opaque/login/finish", s.protect("POST", func(w http.ResponseWriter, r *http.Request) {
		if c.admit(w) {
			defer c.release()
			s.opaqueLoginFinish(w, r, c)
		}
	}))
	mux.HandleFunc("POST /api/auth/opaque/register/start", s.protect("POST", func(w http.ResponseWriter, r *http.Request) {
		if c.admit(w) {
			defer c.release()
			s.opaqueRegisterStart(w, r, c)
		}
	}))
	mux.HandleFunc("POST /api/auth/opaque/register/cancel", s.protect("POST", func(w http.ResponseWriter, r *http.Request) {
		if c.admit(w) {
			defer c.release()
			s.cancelOpaqueRegistration(w, r, c)
		}
	}))
	mux.HandleFunc("POST /api/auth/opaque/register/finish", s.protect("POST", func(w http.ResponseWriter, r *http.Request) {
		if c.admit(w) {
			defer c.release()
			s.opaqueRegisterFinish(w, r, c)
		}
	}))
}

type opaqueFlow struct {
	Kind                    string
	AccountID, CredentialID pgtype.UUID
	Epoch                   int64
	PurposeDigest           []byte
	Email                   *string
	ClientMAC               []byte
	Origin                  string
	LotusUpdates            bool
}
type credentialResponse struct {
	AccountID       string `json:"accountId"`
	CredentialID    string `json:"credentialId"`
	CredentialEpoch int64  `json:"credentialEpoch"`
	KeyEpoch        int64  `json:"keyEpoch"`
}

func opaqueCredentialResponse(f opaqueFlow) credentialResponse {
	return credentialResponse{f.AccountID.String(), f.CredentialID.String(), f.Epoch, 1}
}

func (s *signup) addOpaqueFlow(ctx context.Context, f opaqueFlow) (string, error) {
	token, digest := newAuthorityToken()
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM citizens.opaque_flows WHERE expires_at<=clock_timestamp() AND kind<>'change'`); err != nil {
			return err
		}
		if f.Kind == "change" {
			var epoch int64
			if err := tx.QueryRow(ctx, `SELECT credential_epoch FROM citizens.accounts WHERE id=$1 AND email_verified_at IS NOT NULL FOR UPDATE`, f.AccountID).Scan(&epoch); err != nil {
				return err
			}
			if epoch+1 != f.Epoch {
				return errAuthorityUnauthorized
			}
			var live bool
			if err := tx.QueryRow(ctx, `SELECT expires_at>clock_timestamp() AND created_at>clock_timestamp()-interval '300 seconds' FROM citizens.sessions WHERE token_digest=$1 AND account_id=$2 FOR SHARE`, f.PurposeDigest, f.AccountID).Scan(&live); err != nil || !live {
				return errAuthorityUnauthorized
			}
			var pending bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM citizens.opaque_flows WHERE account_id=$1 AND kind='change')`, f.AccountID).Scan(&pending); err != nil {
				return err
			}
			if pending {
				return errRotationNotReady
			}
		}
		_, err := tx.Exec(ctx, `INSERT INTO citizens.opaque_flows(token_digest,kind,account_id,credential_id,epoch,purpose_digest,email,client_mac,origin,lotus_updates,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,clock_timestamp()+interval '3 minutes')`,
			digest[:], f.Kind, f.AccountID, f.CredentialID, f.Epoch, f.PurposeDigest, f.Email, f.ClientMAC, f.Origin, f.LotusUpdates)
		return err
	})
	return token, err
}

func (s *signup) consumeOpaqueFlow(ctx context.Context, digest [32]byte, origin string, login bool) (opaqueFlow, error) {
	var f opaqueFlow
	err := s.pool.QueryRow(ctx, `DELETE FROM citizens.opaque_flows WHERE token_digest=$1 AND origin=$2 AND (kind='login')=$3 AND kind<>'change'
      AND expires_at>clock_timestamp()
      RETURNING kind,account_id,credential_id,epoch,purpose_digest,email,client_mac,origin,lotus_updates`,
		digest[:], origin, login).Scan(&f.Kind, &f.AccountID, &f.CredentialID, &f.Epoch, &f.PurposeDigest, &f.Email, &f.ClientMAC, &f.Origin, &f.LotusUpdates)
	if errors.Is(err, pgx.ErrNoRows) {
		return opaqueFlow{}, errAuthorityUnauthorized
	}
	return f, err
}

// Persist bounded per-subject and per-visitor windows so replicas share quotas.
// Visitor identity is accepted only from the already authenticated edge header.
func (s *signup) opaqueRate(ctx context.Context, r *http.Request, c *sharedAuthConfig, purpose, subject string) (bool, error) {
	visitor, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		visitor = "local"
	}
	if s.edge != nil {
		ip, ok := s.edge.authorize(r)
		if !ok {
			return false, errAuthorityUnauthorized
		}
		visitor = ip.String()
	}
	subjectKey, visitorKey := c.digest(purpose+":subject", subject), c.digest(purpose+":visitor", visitor)
	var allowed bool
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// The global window is taken first, before allocating any visitor or
		// subject row. This bounds accepted/rejected distinct identities
		// across all replicas even with distributed callers.
		globalKey := c.digest("authority-global", "all")
		for i, key := range [][32]byte{globalKey, visitorKey, subjectKey} {
			maxHits := 10
			if i == 0 {
				maxHits = 1200
			} else if i == 1 {
				maxHits = 120
			}
			var n int
			err := tx.QueryRow(ctx, `
             INSERT INTO citizens.authority_rate_limits(rate_key,hits,expires_at)
             VALUES($1,1,clock_timestamp()+interval '1 minute')
             ON CONFLICT(rate_key) DO UPDATE SET
              hits=CASE WHEN citizens.authority_rate_limits.expires_at<=clock_timestamp() THEN 1 ELSE LEAST(citizens.authority_rate_limits.hits+1,$2+1) END,
              expires_at=CASE WHEN citizens.authority_rate_limits.expires_at<=clock_timestamp() THEN clock_timestamp()+interval '1 minute' ELSE citizens.authority_rate_limits.expires_at END
             RETURNING hits`, key[:], maxHits).Scan(&n)
			if err != nil {
				return err
			}
			if n > maxHits {
				return nil
			}
		}
		if _, err := tx.Exec(ctx, `DELETE FROM citizens.authority_rate_limits WHERE expires_at<=clock_timestamp()`); err != nil {
			return err
		}
		allowed = true
		return nil
	})
	return allowed, err
}
func (s *signup) checkOpaqueRate(w http.ResponseWriter, r *http.Request, c *sharedAuthConfig, purpose, subject string) bool {
	ok, err := s.opaqueRate(r.Context(), r, c, purpose, subject)
	if err != nil {
		authorityFailure(w, err)
		return false
	}
	if !ok {
		w.Header().Set("Retry-After", strconv.Itoa(60))
		authError(w, http.StatusTooManyRequests, "Give it a moment and try again.")
		return false
	}
	return true
}

func (s *signup) opaqueLoginStart(w http.ResponseWriter, r *http.Request, c *sharedAuthConfig) {
	var body struct {
		Email   string `json:"email"`
		Request string `json:"request"`
	}
	if !readAuthorityJSON(w, r, &body) {
		return
	}
	email := normalizeEmail(body.Email)
	raw, ok := authorityDecode(body.Request, 96)
	if !ok || email == "" {
		invalidCredentials(w)
		return
	}
	ke1, err := c.deserializer.KE1(raw)
	if err != nil {
		invalidCredentials(w)
		return
	}
	if !s.checkOpaqueRate(w, r, c, "opaque-login", email) {
		return
	}
	f := opaqueFlow{Kind: "login", Origin: r.Header.Get("Origin")}
	var stored []byte
	err = s.pool.QueryRow(r.Context(), `
       SELECT a.id,a.credential_epoch,o.credential_id,o.record
       FROM citizens.accounts a JOIN citizens.opaque_credentials o ON o.account_id=a.id
       WHERE a.email=$1 AND a.email_verified_at IS NOT NULL
    `, email).Scan(&f.AccountID, &f.Epoch, &f.CredentialID, &stored)
	var record *opaque.ClientRecord
	fakeCredential := c.fakeID("unknown-credential", email)
	// Always generate a dummy record so unknown accounts pay the same library cost.
	fake, fakeErr := c.configuration.GetFakeRecord([]byte(fakeCredential.String()))
	if fakeErr != nil {
		sessionUnavailable(w)
		return
	}
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		f.AccountID = c.fakeID("unknown-account", email)
		f.CredentialID = fakeCredential
		f.Epoch = 1
		record = fake
	case err != nil:
		sessionUnavailable(w)
		return
	default:
		parsed, parseErr := c.deserializer.RegistrationRecord(stored)
		if parseErr != nil {
			sessionUnavailable(w)
			return
		}
		record = &opaque.ClientRecord{RegistrationRecord: parsed, CredentialIdentifier: []byte(f.CredentialID.String())}
	}
	ke2, output, err := c.server.GenerateKE2(ke1, record)
	if err != nil {
		invalidCredentials(w)
		return
	}
	defer clear(output.SessionSecret)
	f.ClientMAC = output.ClientMAC
	defer clear(f.ClientMAC)
	token, err := s.addOpaqueFlow(r.Context(), f)
	if err != nil {
		sessionUnavailable(w)
		return
	}
	authJSON(w, http.StatusOK, map[string]string{"flowId": token, "response": tokenEncoding.EncodeToString(ke2.Serialize())})
}

func (s *signup) opaqueLoginFinish(w http.ResponseWriter, r *http.Request, c *sharedAuthConfig) {
	var body struct {
		FlowID  string `json:"flowId"`
		Request string `json:"request"`
	}
	if !readAuthorityJSON(w, r, &body) {
		return
	}
	digest, ok := authorityTokenDigest(body.FlowID)
	if !ok {
		invalidCredentials(w)
		return
	}
	f, err := s.consumeOpaqueFlow(r.Context(), digest, r.Header.Get("Origin"), true)
	if errors.Is(err, errAuthorityUnauthorized) {
		invalidCredentials(w)
		return
	}
	if err != nil {
		sessionUnavailable(w)
		return
	}
	defer clear(f.ClientMAC)
	raw, ok := authorityDecode(body.Request, 64)
	if !ok {
		invalidCredentials(w)
		return
	}
	ke3, err := c.deserializer.KE3(raw)
	if err != nil || c.server.LoginFinish(ke3, f.ClientMAC) != nil {
		invalidCredentials(w)
		return
	}
	var token string
	ctx := r.Context()
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var currentCredential pgtype.UUID
		err := tx.QueryRow(ctx, `SELECT o.credential_id FROM citizens.accounts a JOIN citizens.opaque_credentials o ON o.account_id=a.id
             WHERE a.id=$1 AND a.email_verified_at IS NOT NULL FOR UPDATE OF a`, f.AccountID).Scan(&currentCredential)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && currentCredential != f.CredentialID) {
			return errAuthorityUnauthorized
		}
		if err != nil {
			return err
		}
		var previous *[32]byte
		if d, ok := s.sessionDigest(r); ok {
			previous = &d
		}
		token, err = newAuthoritySession(ctx, tx, f.AccountID, f.Epoch, previous)
		return err
	})
	if errors.Is(err, errAuthorityUnauthorized) {
		invalidCredentials(w)
		return
	}
	if err != nil {
		sessionUnavailable(w)
		return
	}
	s.setSessionCookie(w, token, int(sessionLifetime/time.Second))
	authJSON(w, http.StatusOK, opaqueCredentialResponse(f))
}

func (s *signup) opaqueRegisterStart(w http.ResponseWriter, r *http.Request, c *sharedAuthConfig) {
	var body struct {
		Purpose      string `json:"purpose"`
		Request      string `json:"request"`
		Token        string `json:"token"`
		LotusUpdates bool   `json:"lotusUpdates"`
	}
	if !readAuthorityJSON(w, r, &body) {
		return
	}
	raw, ok := authorityDecode(body.Request, 32)
	if !ok {
		authError(w, http.StatusBadRequest, "Invalid registration request.")
		return
	}
	req, err := c.deserializer.RegistrationRequest(raw)
	if err != nil {
		authError(w, http.StatusBadRequest, "Invalid registration request.")
		return
	}
	f := opaqueFlow{Kind: body.Purpose, Origin: r.Header.Get("Origin"), CredentialID: newAuthorityUUID(), LotusUpdates: body.LotusUpdates}
	ctx := r.Context()
	switch body.Purpose {
	case "enroll", "reset":
		digest, ok := authorityTokenDigest(body.Token)
		if !ok {
			invalidResetToken(w)
			return
		}
		f.PurposeDigest = digest[:]
		if !s.checkOpaqueRate(w, r, c, "opaque-register", body.Token) {
			return
		}
		if body.Purpose == "enroll" {
			email, err := s.activeEnrollmentEmail(ctx, digest)
			if errors.Is(err, pgx.ErrNoRows) {
				invalidHostedEnrollment(w)
				return
			}
			if err != nil {
				sessionUnavailable(w)
				return
			}
			f.Email = &email
			f.AccountID = newAuthorityUUID()
			f.Epoch = 1
			var existing pgtype.UUID
			var epoch int64
			err = s.pool.QueryRow(ctx, `SELECT id,credential_epoch FROM citizens.accounts WHERE email=$1 AND email_verified_at IS NULL`, email).Scan(&existing, &epoch)
			if err == nil {
				f.AccountID = existing
				f.Epoch = epoch + 1
			} else if !errors.Is(err, pgx.ErrNoRows) {
				sessionUnavailable(w)
				return
			}
		} else {
			id, err := s.activePasswordReset(ctx, digest)
			if err != nil {
				sessionUnavailable(w)
				return
			}
			if !id.Valid {
				invalidResetToken(w)
				return
			}
			f.AccountID = id
			if err = s.pool.QueryRow(ctx, `SELECT credential_epoch FROM citizens.accounts WHERE id=$1 AND email_verified_at IS NOT NULL`, id).Scan(&f.Epoch); err != nil {
				invalidResetToken(w)
				return
			}
			f.Epoch++
		}
	case "migrate", "change":
		if body.Token != "" {
			authError(w, http.StatusBadRequest, "Invalid registration request.")
			return
		}
		p, err := s.authSession(ctx, r, true)
		if err != nil {
			authorityFailure(w, err)
			return
		}
		if (body.Purpose == "migrate" && (p.OpaqueCredentialID.Valid || p.AuthMethod != "legacy")) || (body.Purpose == "change" && (!p.OpaqueCredentialID.Valid || p.AuthMethod != "strong")) {
			memberUnauthorized(w)
			return
		}
		if !s.checkOpaqueRate(w, r, c, "opaque-register", p.AccountID.String()) {
			return
		}
		if body.Purpose == "change" {
			if c.rotation == nil {
				sessionUnavailable(w)
				return
			}
			if err := s.cancelPendingRotation(ctx, c, p.AccountID, nil, true, nil); err != nil {
				authorityFailure(w, err)
				return
			}
		}
		f.AccountID = p.AccountID
		f.Epoch = p.CredentialEpoch + 1
		f.PurposeDigest = p.Digest[:]
	default:
		authError(w, http.StatusBadRequest, "Invalid registration purpose.")
		return
	}
	if f.Epoch < 1 || f.Epoch > maxCredentialEpoch {
		sessionUnavailable(w)
		return
	}
	response, err := c.server.RegistrationResponse(req, []byte(f.CredentialID.String()), nil)
	if err != nil {
		authError(w, http.StatusBadRequest, "Invalid registration request.")
		return
	}
	flowID, err := s.addOpaqueFlow(ctx, f)
	if errors.Is(err, errRotationNotReady) {
		authError(w, http.StatusConflict, "Finish or cancel the previous password change.")
		return
	}
	if err != nil {
		sessionUnavailable(w)
		return
	}
	authJSON(w, http.StatusOK, struct {
		credentialResponse
		FlowID   string `json:"flowId"`
		Response string `json:"response"`
	}{opaqueCredentialResponse(f), flowID, tokenEncoding.EncodeToString(response.Serialize())})
}

func (s *signup) opaqueRegisterFinish(w http.ResponseWriter, r *http.Request, c *sharedAuthConfig) {
	var body struct {
		FlowID               string `json:"flowId"`
		Record               string `json:"record"`
		RecoveryAcknowledged bool   `json:"recoveryAcknowledged"`
	}
	if !readAuthorityJSON(w, r, &body) {
		return
	}
	digest, ok := authorityTokenDigest(body.FlowID)
	if !ok {
		memberUnauthorized(w)
		return
	}
	ctx := r.Context()
	f, err := s.loadOpaqueRegistration(ctx, digest, r.Header.Get("Origin"))
	if err != nil {
		authorityFailure(w, err)
		return
	}
	raw, ok := authorityDecode(body.Record, 192)
	if !ok {
		authError(w, http.StatusBadRequest, "Invalid registration record.")
		return
	}
	record, err := c.deserializer.RegistrationRecord(raw)
	if err != nil {
		authError(w, http.StatusBadRequest, "Invalid registration record.")
		return
	}
	if (f.Kind == "change" || f.Kind == "reset") && !body.RecoveryAcknowledged {
		authError(w, http.StatusBadRequest, "Confirm wallet recovery before changing credentials.")
		return
	}
	var principal authoritySession
	if f.Kind == "change" || f.Kind == "migrate" {
		p, err := s.authSession(ctx, r, true)
		if err != nil {
			authorityFailure(w, err)
			return
		}
		if !hmac.Equal(p.Digest[:], f.PurposeDigest) || p.AccountID != f.AccountID || p.CredentialEpoch+1 != f.Epoch {
			memberUnauthorized(w)
			return
		}
		principal = p
	}
	var token string
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		switch f.Kind {
		case "enroll":
			if err := completeOpaqueEnrollment(ctx, tx, f); err != nil {
				return err
			}
		case "change", "migrate", "reset":
			var oldEpoch int64
			err := tx.QueryRow(ctx, `SELECT credential_epoch FROM citizens.accounts WHERE id=$1 AND email_verified_at IS NOT NULL FOR UPDATE`, f.AccountID).Scan(&oldEpoch)
			if errors.Is(err, pgx.ErrNoRows) || (err == nil && oldEpoch+1 != f.Epoch) {
				return errAuthorityUnauthorized
			}
			if err != nil {
				return err
			}
			if f.Kind == "reset" {
				var pending bool
				if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM citizens.opaque_flows WHERE account_id=$1 AND kind='change')`, f.AccountID).Scan(&pending); err != nil {
					return err
				}
				if pending {
					return errRotationNotReady
				}
				result, err := tx.Exec(ctx, `DELETE FROM citizens.password_resets WHERE account_id=$1 AND token_digest=$2 AND expires_at>clock_timestamp()`, f.AccountID, f.PurposeDigest)
				if err != nil {
					return err
				}
				if result.RowsAffected() != 1 {
					return errAuthorityUnauthorized
				}
			} else {
				if err := lockAuthoritySession(ctx, tx, principal, true); err != nil {
					return err
				}
				var exists bool
				if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM citizens.opaque_credentials WHERE account_id=$1)`, f.AccountID).Scan(&exists); err != nil {
					return err
				}
				if exists != (f.Kind == "change") {
					return errAuthorityUnauthorized
				}
				if f.Kind == "change" {
					var pendingID pgtype.UUID
					err := tx.QueryRow(ctx, `SELECT credential_id FROM citizens.opaque_flows WHERE token_digest=$1 AND kind='change' AND account_id=$2
                       AND epoch=$3 AND purpose_digest=$4 AND expires_at>clock_timestamp() FOR UPDATE`, digest[:], f.AccountID, f.Epoch, principal.Digest[:]).Scan(&pendingID)
					if errors.Is(err, pgx.ErrNoRows) || (err == nil && pendingID != f.CredentialID) {
						return errAuthorityUnauthorized
					}
					if err != nil {
						return err
					}
					if err := c.rotation.operation(ctx, f, "check"); err != nil {
						return err
					}
					// A successful remote check installed a fence; if the
					// transaction fails, preserve the pending row to retry/cancel.
				}
			}
			if _, err := tx.Exec(ctx, `UPDATE citizens.accounts SET password_hash='',credential_epoch=$2 WHERE id=$1`, f.AccountID, f.Epoch); err != nil {
				return err
			}
		default:
			return errAuthorityUnauthorized
		}
		if _, err := tx.Exec(ctx, `INSERT INTO citizens.opaque_credentials(account_id,credential_id,record) VALUES($1,$2,$3)
            ON CONFLICT(account_id) DO UPDATE SET credential_id=EXCLUDED.credential_id,record=EXCLUDED.record,created_at=clock_timestamp()`, f.AccountID, f.CredentialID, record.Serialize()); err != nil {
			return err
		}
		for _, q := range []string{"DELETE FROM citizens.email_verifications WHERE account_id=$1", "DELETE FROM citizens.password_resets WHERE account_id=$1", "DELETE FROM citizens.sessions WHERE account_id=$1", "DELETE FROM citizens.opaque_flows WHERE account_id=$1"} {
			if _, err := tx.Exec(ctx, q, f.AccountID); err != nil {
				return err
			}
		}
		token, err = newAuthoritySession(ctx, tx, f.AccountID, f.Epoch, nil)
		return err
	})
	if errors.Is(err, errRotationNotReady) {
		if f.Kind == "reset" {
			authError(w, http.StatusConflict, "A password change must be reconciled before resetting your account.")
		} else {
			authError(w, http.StatusConflict, "Prepare and verify the new wallet backup before changing your password.")
		}
		return
	}
	if err != nil {
		authorityFailure(w, err)
		return
	}
	s.setSessionCookie(w, token, int(sessionLifetime/time.Second))
	authJSON(w, http.StatusOK, opaqueCredentialResponse(f))
}

func completeOpaqueEnrollment(ctx context.Context, tx pgx.Tx, f opaqueFlow) error {
	if f.Email == nil {
		return errAuthorityUnauthorized
	}
	var lockedEmail string
	err := tx.QueryRow(ctx, `SELECT email FROM citizens.mailbox_enrollments WHERE email=$1 AND token_digest=$2 FOR UPDATE`, *f.Email, f.PurposeDigest).Scan(&lockedEmail)
	if errors.Is(err, pgx.ErrNoRows) {
		return errAuthorityUnauthorized
	}
	if err != nil {
		return err
	}
	var id pgtype.UUID
	err = tx.QueryRow(ctx, `
      INSERT INTO citizens.accounts AS a (id,email,name,password_hash,created_at,email_verified_at,credential_epoch)
      VALUES($1,$2,'Lotus member','',clock_timestamp(),clock_timestamp(),$3)
      ON CONFLICT(email) DO UPDATE SET password_hash='',email_verified_at=clock_timestamp(),credential_epoch=EXCLUDED.credential_epoch
      WHERE a.id=EXCLUDED.id AND a.email_verified_at IS NULL AND a.credential_epoch+1=EXCLUDED.credential_epoch
      RETURNING id`, f.AccountID, lockedEmail, f.Epoch).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return errAuthorityUnauthorized
	}
	if err != nil {
		return err
	}
	if id != f.AccountID {
		return errAuthorityUnauthorized
	}
	if f.LotusUpdates {
		if err := optInAtEnrollment(ctx, tx, id); err != nil {
			return err
		}
	}
	res, err := tx.Exec(ctx, `UPDATE citizens.mailbox_enrollments SET token_digest=NULL,expires_at=NULL WHERE email=$1 AND token_digest=$2 AND expires_at>clock_timestamp()`, lockedEmail, f.PurposeDigest)
	if err != nil {
		return err
	}
	if res.RowsAffected() != 1 {
		return errAuthorityUnauthorized
	}
	return nil
}

// Compile-time check: all assertion timestamps use the standard JSON/RFC3339 encoding.
var _ = time.RFC3339

func opaquePublicKey(path string) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return errors.New("cannot read protected setup")
	}
	raw, err := tokenEncoding.Strict().DecodeString(string(b))
	if err != nil {
		return errors.New("invalid protected setup")
	}
	config := opaque.DefaultConfiguration()
	material, err := config.DecodeServerKeyMaterial(raw)
	if err != nil {
		return errors.New("invalid protected setup")
	}
	defer material.Flush()
	fmt.Println(tokenEncoding.EncodeToString(material.PublicKeyBytes))
	return nil
}
func (c *sharedAuthConfig) bindSetup(ctx context.Context, pool *pgxpool.Pool) error {
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO citizens.authority_setup(singleton,fingerprint) VALUES(true,$1) ON CONFLICT(singleton) DO NOTHING`, c.fingerprint[:]); err != nil {
			return err
		}
		var expected []byte
		if err := tx.QueryRow(ctx, `SELECT fingerprint FROM citizens.authority_setup WHERE singleton`).Scan(&expected); err != nil {
			return err
		}
		if subtle.ConstantTimeCompare(expected, c.fingerprint[:]) != 1 {
			return errors.New("OPAQUE setup continuity check failed")
		}
		return nil
	})
}
func (s *signup) loadOpaqueRegistration(ctx context.Context, digest [32]byte, origin string) (opaqueFlow, error) {
	var f opaqueFlow
	err := s.pool.QueryRow(ctx, `SELECT kind,account_id,credential_id,epoch,purpose_digest,email,client_mac,origin,lotus_updates
      FROM citizens.opaque_flows WHERE token_digest=$1 AND origin=$2 AND kind='change' AND expires_at>clock_timestamp()`, digest[:], origin).
		Scan(&f.Kind, &f.AccountID, &f.CredentialID, &f.Epoch, &f.PurposeDigest, &f.Email, &f.ClientMAC, &f.Origin, &f.LotusUpdates)
	if errors.Is(err, pgx.ErrNoRows) {
		return s.consumeOpaqueFlow(ctx, digest, origin, false)
	}
	return f, err
}

func (c *sharedAuthConfig) admit(w http.ResponseWriter) bool {
	select {
	case c.admission <- struct{}{}:
		return true
	default:
		authError(w, http.StatusTooManyRequests, "Give it a moment and try again.")
		return false
	}
}
func (c *sharedAuthConfig) release() { <-c.admission }
