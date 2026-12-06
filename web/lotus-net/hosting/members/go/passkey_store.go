package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

const (
	passkeyVisitorStarts = 30
	passkeyGlobalStarts  = 300
	passkeyPendingLimit  = 1500
)

// The caller's transaction holds the account row lock before reading credentials.
// All security mutations against this account use the same lock.
func lockPasskeyAccount(ctx context.Context, tx pgx.Tx, id pgtype.UUID) (string, int64, error) {
	var email string
	var epoch int64
	err := tx.QueryRow(ctx, `
		SELECT email, credential_epoch FROM citizens.accounts
		WHERE id = $1 AND email_verified_at IS NOT NULL FOR UPDATE`, id).Scan(&email, &epoch)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", 0, errPasskeyInvalid
	}
	if err != nil {
		return "", 0, err
	}
	if epoch <= 0 {
		return "", 0, errPasskeyInvalid
	}
	return email, epoch, nil
}

func lockPasskeyPrincipal(ctx context.Context, tx pgx.Tx, principal passkeyPrincipal, fresh bool) (string, error) {
	email, epoch, err := lockPasskeyAccount(ctx, tx, principal.AccountID)
	if errors.Is(err, errPasskeyInvalid) || err == nil && epoch != principal.Epoch {
		return "", errPasskeyAuth
	}
	if err != nil {
		return "", err
	}
	var active bool
	err = tx.QueryRow(ctx, `
		SELECT expires_at > clock_timestamp() AND (NOT $3 OR created_at > clock_timestamp() - interval '300 seconds')
		FROM citizens.sessions WHERE token_digest = $1 AND account_id = $2 FOR SHARE`,
		principal.Digest[:], principal.AccountID, fresh).Scan(&active)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", errPasskeyAuth
	}
	if err != nil {
		return "", err
	}
	if !active {
		return "", errPasskeyAuth
	}
	return email, nil
}

type passkeyRecord struct {
	ID         pgtype.UUID
	Credential webauthn.Credential
	Label      string
	CreatedAt  time.Time
	LastUsedAt pgtype.Timestamptz
}

func readPasskeyRecord(row pgx.Row) (passkeyRecord, error) {
	var record passkeyRecord
	var publicID, encoded []byte
	err := row.Scan(&record.ID, &publicID, &encoded, &record.Label, &record.CreatedAt, &record.LastUsedAt)
	if err != nil {
		return passkeyRecord{}, err
	}
	if len(publicID) < 1 || len(publicID) > 1024 || len(encoded) > passkeyMaxBytes ||
		json.Unmarshal(encoded, &record.Credential) != nil ||
		!bytes.Equal(publicID, record.Credential.ID) || len(record.Credential.PublicKey) == 0 {
		return passkeyRecord{}, errors.New("invalid stored passkey")
	}
	return record, nil
}

const passkeyRecordProjection = "id, public_credential_id, credential, label, created_at, last_used_at"

func (p *passkeyService) credentials(ctx context.Context, tx pgx.Tx, id pgtype.UUID) ([]passkeyRecord, error) {
	rows, err := tx.Query(ctx, `
		SELECT `+passkeyRecordProjection+` FROM citizens.passkeys
		WHERE account_id = $1 AND rp_id = $2 ORDER BY created_at, id LIMIT $3`,
		id, p.rp.Config.RPID, passkeyLimit+1)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var records []passkeyRecord
	for rows.Next() {
		record, err := readPasskeyRecord(rows)
		if err != nil {
			return nil, err
		}
		records = append(records, record)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(records) > passkeyLimit {
		return nil, errors.New("invalid stored passkey count")
	}
	return records, nil
}

func (p *passkeyService) credentialForLogin(ctx context.Context, tx pgx.Tx, id pgtype.UUID, rawID []byte) (passkeyRecord, error) {
	if len(rawID) < 1 || len(rawID) > 1024 {
		return passkeyRecord{}, errPasskeyInvalid
	}
	record, err := readPasskeyRecord(tx.QueryRow(ctx, `
		SELECT `+passkeyRecordProjection+` FROM citizens.passkeys
		WHERE account_id = $1 AND rp_id = $2 AND public_credential_id = $3 FOR UPDATE`,
		id, p.rp.Config.RPID, rawID))
	if errors.Is(err, pgx.ErrNoRows) {
		return passkeyRecord{}, errPasskeyInvalid
	}
	return record, err
}

func newPasskeyID() (pgtype.UUID, error) {
	var id pgtype.UUID
	if _, err := rand.Read(id.Bytes[:]); err != nil {
		return pgtype.UUID{}, err
	}
	id.Bytes[6] = id.Bytes[6]&0x0f | 0x40
	id.Bytes[8] = id.Bytes[8]&0x3f | 0x80
	id.Valid = true
	return id, nil
}

func (p *passkeyService) insertCredential(ctx context.Context, tx pgx.Tx, accountID pgtype.UUID, label string,
	credential webauthn.Credential) (passkeyRecord, error) {
	if len(credential.ID) < 1 || len(credential.ID) > 1024 || len(credential.PublicKey) == 0 {
		return passkeyRecord{}, errPasskeyInvalid
	}
	id, err := newPasskeyID()
	if err != nil {
		return passkeyRecord{}, err
	}
	encoded, err := json.Marshal(credential)
	if err != nil || len(encoded) > passkeyMaxBytes {
		return passkeyRecord{}, errPasskeyInvalid
	}
	record, err := readPasskeyRecord(tx.QueryRow(ctx, `
		INSERT INTO citizens.passkeys(id, account_id, rp_id, public_credential_id, credential, label)
		VALUES ($1, $2, $3, $4, $5, $6)
		ON CONFLICT (rp_id, public_credential_id) DO NOTHING RETURNING `+passkeyRecordProjection,
		id, accountID, p.rp.Config.RPID, credential.ID, encoded, label))
	if errors.Is(err, pgx.ErrNoRows) {
		return passkeyRecord{}, errPasskeyInvalid
	}
	return record, err
}

func (p *passkeyService) updateCredential(ctx context.Context, tx pgx.Tx, id pgtype.UUID, credential webauthn.Credential) error {
	encoded, err := json.Marshal(credential)
	if err != nil || len(encoded) > passkeyMaxBytes {
		return errPasskeyInvalid
	}
	result, err := tx.Exec(ctx, `
		UPDATE citizens.passkeys SET credential = $2, last_used_at = statement_timestamp()
		WHERE id = $1 AND rp_id = $3 AND public_credential_id = $4`, id, encoded, p.rp.Config.RPID, credential.ID)
	if err == nil && result.RowsAffected() != 1 {
		return errPasskeyInvalid
	}
	return err
}

func (p *passkeyService) removeCredential(ctx context.Context, tx pgx.Tx, principal passkeyPrincipal, id pgtype.UUID) error {
	var exists, fallback, pendingRotation bool
	err := tx.QueryRow(ctx, `
		SELECT EXISTS(SELECT 1 FROM citizens.passkeys WHERE id = $1 AND account_id = $2 AND rp_id = $3),
		       EXISTS(SELECT 1 FROM citizens.accounts WHERE id = $2 AND password_hash <> '')
		         OR EXISTS(SELECT 1 FROM citizens.opaque_credentials WHERE account_id = $2)
		         OR EXISTS(SELECT 1 FROM citizens.passkeys WHERE account_id = $2 AND rp_id = $3 AND id <> $1),
		       EXISTS(SELECT 1 FROM citizens.opaque_flows WHERE account_id = $2 AND kind = 'change')`,
		id, principal.AccountID, p.rp.Config.RPID).Scan(&exists, &fallback, &pendingRotation)
	if err != nil {
		return err
	}
	if !exists {
		return errPasskeyInvalid
	}
	if !fallback {
		return errPasskeyLast
	}
	// A pending OPAQUE password change may have frozen the remote wallet
	// backup at the current epoch. Even an expired row still owns that fence
	// until the account authority successfully reconciles it. Do not advance
	// the epoch, delete the row, or clear its originating session here.
	// The caller already holds the same account row lock as all rotation
	// begin/check/cancel operations, making this guard atomic.
	if pendingRotation {
		return errPasskeyRotation
	}
	result, err := tx.Exec(ctx, `
		DELETE FROM citizens.passkeys WHERE id = $1 AND account_id = $2 AND rp_id = $3`,
		id, principal.AccountID, p.rp.Config.RPID)
	if err != nil {
		return err
	}
	if result.RowsAffected() != 1 {
		return errPasskeyInvalid
	}
	// Invalidate all existing account sessions/assertions atomically with the
	// removed credential; the shared account authority owns epoch semantics.
	result, err = tx.Exec(ctx, `
		UPDATE citizens.accounts SET credential_epoch = credential_epoch + 1
		WHERE id = $1 AND credential_epoch = $2 AND credential_epoch < 9007199254740991`, principal.AccountID, principal.Epoch)
	if err != nil {
		return err
	}
	if result.RowsAffected() != 1 {
		return errPasskeyAuth
	}
	if _, err := tx.Exec(ctx, `DELETE FROM citizens.passkey_ceremonies WHERE account_id = $1`, principal.AccountID); err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `DELETE FROM citizens.sessions WHERE account_id = $1`, principal.AccountID)
	return err
}

// Fixed-window start budgets share one PostgreSQL transaction lock to make
// admission, pruning and the pending-capacity limit consistent across pods.
// A rejected operation commits no new challenge or rate-key records.
func (p *passkeyService) admitCeremony(ctx context.Context, tx pgx.Tx, rateKey [32]byte) error {
	if rateKey == ([32]byte{}) {
		return errPasskeyInvalid // zero reserved for the global budget row
	}
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(1082598740, 14)"); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, "DELETE FROM citizens.passkey_ceremonies WHERE expires_at <= statement_timestamp()"); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, "DELETE FROM citizens.passkey_rate WHERE window_start < date_trunc('minute', statement_timestamp())"); err != nil {
		return err
	}
	var pending int
	if err := tx.QueryRow(ctx, "SELECT count(*) FROM citizens.passkey_ceremonies").Scan(&pending); err != nil {
		return err
	}
	if pending >= passkeyPendingLimit {
		return errPasskeyRate
	}
	global := [32]byte{}
	for i, key := range [][32]byte{global, rateKey} {
		limit := passkeyGlobalStarts
		if i == 1 {
			limit = passkeyVisitorStarts
		}
		var attempts int
		err := tx.QueryRow(ctx, `
			INSERT INTO citizens.passkey_rate(rp_id, rate_key, window_start, attempts)
			VALUES ($1, $2, date_trunc('minute', statement_timestamp()), 1)
			ON CONFLICT (rp_id, rate_key, window_start) DO UPDATE
			SET attempts = passkey_rate.attempts + 1 WHERE passkey_rate.attempts < $3
			RETURNING attempts`, p.rp.Config.RPID, key[:], limit).Scan(&attempts)
		if errors.Is(err, pgx.ErrNoRows) {
			return errPasskeyRate
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func (p *passkeyService) storeCeremony(ctx context.Context, tx pgx.Tx, origin, kind string, rateKey, browser [32]byte,
	principal *passkeyPrincipal, label string, options any, session *webauthn.SessionData) (passkeyBeginResponse, error) {
	response := passkeyBeginResponse{}
	if err := p.admitCeremony(ctx, tx, rateKey); err != nil {
		return response, err
	}
	token, digest, err := newPasskeyHandle()
	if err != nil {
		return response, err
	}
	encoded, err := json.Marshal(session)
	if err != nil || len(encoded) > passkeyMaxBytes || session.Expires.IsZero() ||
		session.Origin != origin || session.RelyingPartyID != p.rp.Config.RPID {
		return response, errPasskeyInvalid
	}
	publicKey, err := json.Marshal(options)
	if err != nil {
		return response, err
	}
	var account, epoch, sessionDigest, storedLabel any
	if principal != nil {
		account, epoch, sessionDigest, storedLabel = principal.AccountID, principal.Epoch, principal.Digest[:], label
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO citizens.passkey_ceremonies(token_digest,browser_digest,rp_id,origin,kind,
			account_id,epoch,session_digest,label,ceremony,expires_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
		digest[:], browser[:], p.rp.Config.RPID, origin, kind,
		account, epoch, sessionDigest, storedLabel, encoded, session.Expires)
	if err != nil {
		return response, err
	}
	return passkeyBeginResponse{ChallengeID: token, PublicKey: publicKey}, nil
}

type passkeyCeremony struct {
	Session webauthn.SessionData
	Label   string
}

func (p *passkeyService) consumeCeremony(r *http.Request, origin, kind, token string, principal *passkeyPrincipal) (passkeyCeremony, error) {
	var result passkeyCeremony
	browser, ok := p.browserDigest(r, origin)
	if !ok {
		return result, errPasskeyInvalid
	}
	digest, ok := passkeyDigest(token)
	if !ok {
		return result, errPasskeyInvalid
	}
	var account, epoch, sessionDigest any
	if principal != nil {
		account, epoch, sessionDigest = principal.AccountID, principal.Epoch, principal.Digest[:]
	}
	var encoded []byte
	var label pgtype.Text
	// Standalone DELETE statement commits before verification. Never return
	// a consumed challenge to the pool after a malformed or rejected proof.
	err := p.pool.QueryRow(r.Context(), `
		DELETE FROM citizens.passkey_ceremonies
		WHERE token_digest = $1 AND browser_digest = $2 AND rp_id = $3 AND origin = $4 AND kind = $5
		  AND account_id IS NOT DISTINCT FROM $6::uuid AND epoch IS NOT DISTINCT FROM $7::bigint
		  AND session_digest IS NOT DISTINCT FROM $8::bytea AND expires_at > statement_timestamp()
		RETURNING ceremony, label`, digest[:], browser[:], p.rp.Config.RPID, origin, kind,
		account, epoch, sessionDigest).Scan(&encoded, &label)
	if errors.Is(err, pgx.ErrNoRows) {
		return result, errPasskeyInvalid
	}
	if err != nil {
		return result, err
	}
	if len(encoded) > passkeyMaxBytes || json.Unmarshal(encoded, &result.Session) != nil ||
		result.Session.Origin != origin || result.Session.RelyingPartyID != p.rp.Config.RPID ||
		result.Session.Expires.IsZero() || !result.Session.Expires.After(time.Now()) {
		return result, errPasskeyInvalid
	}
	if principal != nil && !bytes.Equal(result.Session.UserID, principal.AccountID.Bytes[:]) {
		return result, errPasskeyInvalid
	}
	if principal == nil && len(result.Session.UserID) != 0 {
		return result, errPasskeyInvalid
	}
	result.Label = label.String
	return result, nil
}
