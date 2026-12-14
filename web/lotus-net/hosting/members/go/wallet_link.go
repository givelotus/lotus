package main

import (
	"crypto/hmac"
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

//go:embed migrations/012_wallet_link.sql
var walletLinkMigration string

const walletLinkSchemaProbe = `
	SELECT wallet_link_generation FROM citizens.accounts LIMIT 0;
	SELECT account_id, profile_id, checkpoint, address, revision FROM citizens.wallet_links LIMIT 0
`
const walletLinkPath = "/api/member/wallet-address"

type walletLinkFields struct {
	Email         string            `json:"email"`
	Profile       walletLinkProfile `json:"profile"`
	Address       *string           `json:"address"`
	Scope         string            `json:"scope"`
	MiningPayouts bool              `json:"miningPayouts,omitempty"`
	TestFunds     bool              `json:"testFunds,omitempty"`
	MiningWorker  bool              `json:"miningWorker,omitempty"`
}

var errWalletLinkChanged = errors.New("Citizens wallet link changed")

func walletLinkScope(profile walletLinkProfile, account, generation string, revision int64, digest [32]byte) string {
	mac := hmac.New(sha256.New, digest[:])
	fmt.Fprintf(mac, "lotus-wallet-link/v1\x00%s\x00%s\x00%s\x00%s\x00%d",
		account, profile.ID, profile.Checkpoint, generation, revision)
	return tokenEncoding.EncodeToString(mac.Sum(nil))
}

func (s *signup) registerWalletLink(mux *http.ServeMux, chain *walletChain, miningPayouts bool, miningWorker *miningActionWorker) {
	for _, method := range []string{http.MethodGet, http.MethodPut} {
		mux.HandleFunc(method+" "+walletLinkPath, s.protect(method, func(w http.ResponseWriter, r *http.Request) {
			profile, ok := chain.forRequest(w, r)
			if !ok {
				return
			}
			s.walletLink(w, r, profile, miningPayouts, miningWorker.on(profile))
		}))
	}
}

func (s *signup) walletLink(w http.ResponseWriter, r *http.Request, profile walletLinkProfile, miningPayouts bool, miningWorker *miningActionWorker) {
	digest, ok := s.sessionDigest(r)
	if !ok {
		memberUnauthorized(w)
		return
	}
	ctx := r.Context()
	var account, email string
	err := s.pool.QueryRow(ctx, `
		SELECT a.id::text, a.email
		FROM citizens.sessions s JOIN citizens.accounts a ON a.id = s.account_id
		WHERE s.token_digest = $1 AND s.expires_at > statement_timestamp() AND a.email_verified_at IS NOT NULL
	`, digest[:]).Scan(&account, &email)
	if errors.Is(err, pgx.ErrNoRows) {
		memberUnauthorized(w)
		return
	}
	if err != nil {
		sessionUnavailable(w)
		return
	}

	update := r.Method == http.MethodPut
	var requested, suppliedScope string
	if update {
		var input map[string]json.RawMessage
		if !readSignupJSON(w, r, &input) {
			return
		}
		address := input["address"]
		switch {
		case len(input) != 2 || len(address) == 0 ||
			json.Unmarshal(input["scope"], &suppliedScope) != nil || suppliedScope == "":
			authError(w, http.StatusBadRequest, "Provide a receiving address choice and the current account scope.")
			return
		case string(address) != "null":
			if err := json.Unmarshal(address, &requested); err != nil {
				authError(w, http.StatusBadRequest, "Enter a native Vase testnet receiving address.")
				return
			}
			canonical, valid := canonicalWalletLinkAddress(requested, profile)
			if !valid {
				authError(w, http.StatusBadRequest, "Enter a native Vase testnet receiving address.")
				return
			}
			requested = canonical
		}
	}

	fields := walletLinkFields{Email: email, Profile: profile, MiningPayouts: miningPayouts, MiningWorker: miningWorker != nil, TestFunds: s.testFundsEnabled}
	var retired miningPayoutLink
	var retiredScope string
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lockVerifiedMemberSession(ctx, tx, account, email, digest); err != nil {
			return err
		}
		var current pgtype.Text
		var revision int64
		var generation string
		err := tx.QueryRow(ctx, `
			SELECT a.wallet_link_generation::text, l.address, COALESCE(l.revision, 0)
			FROM citizens.accounts a
			LEFT JOIN citizens.wallet_links l
			  ON l.account_id = a.id AND l.profile_id = $2 AND l.checkpoint = $3
			WHERE a.id = $1::text::uuid
		`, account, profile.ID, profile.Checkpoint).Scan(&generation, &current, &revision)
		if err != nil {
			return err
		}
		fields.Scope = walletLinkScope(profile, account, generation, revision, digest)
		if update && !hmac.Equal([]byte(suppliedScope), []byte(fields.Scope)) {
			return errWalletLinkChanged
		}
		if update && requested != current.String {
			if _, err := tx.Exec(ctx, `
				INSERT INTO citizens.wallet_links (account_id, profile_id, checkpoint, address, revision)
				VALUES ($1::text::uuid, $2, $3, NULLIF($4, ''), $5)
				ON CONFLICT (account_id, profile_id, checkpoint) DO UPDATE
				SET address = EXCLUDED.address, revision = EXCLUDED.revision
			`, account, profile.ID, profile.Checkpoint, requested, revision+1); err != nil {
				return err
			}
			if miningWorker != nil && current.Valid {
				retired = miningPayoutLink{account: account, generation: generation, revision: revision}
				retiredScope = fields.Scope
			}
			current = pgtype.Text{String: requested, Valid: requested != ""}
			fields.Scope = walletLinkScope(profile, account, generation, revision+1, digest)
		}
		if current.Valid {
			fields.Address = &current.String
		}
		return nil
	})
	switch {
	case errors.Is(err, errNewsletterScopeChanged):
		memberUnauthorized(w)
	case errors.Is(err, errWalletLinkChanged):
		authError(w, http.StatusConflict, "The account, testnet, or receiving address changed. Reload before saving.")
	case err != nil:
		sessionUnavailable(w)
	default:
		if retiredScope != "" {
			// The committed revision already fences the old scope. Cleanup
			// can only release a reservation for that prior revision.
			miningWorker.revokeWallet(ctx, retired, retiredScope)
		}
		authJSON(w, http.StatusOK, fields)
	}
}
