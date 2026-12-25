package main

import (
	"context"
	"crypto/hmac"
	_ "embed"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed migrations/test_funds_001.sql
var testFundsMigration string

//go:embed migrations/test_funds_payout_001.sql
var testFundsPayoutMigration string

const testFundsPath = "/api/member/test-funds"

func preparedTestFundsSchema(ctx context.Context, pool *pgxpool.Pool) error {
	var allowed bool
	err := pool.QueryRow(ctx, `
		SELECT has_function_privilege(current_user,
			'citizens.reserve_test_funds(bytea,text,text,uuid,bigint)', 'EXECUTE')
		AND has_function_privilege(current_user, 'citizens.read_test_funds(bytea,text,text)', 'EXECUTE')
	`).Scan(&allowed)
	if err != nil || !allowed {
		return errors.New("Citizens test funds requires the prepared functions and runtime grants")
	}
	return nil
}

func runTestFundsMigration(ctx context.Context) error {
	config, err := databaseConfigFromEnvironment()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return errors.New("could not initialize the test funds migration pool")
	}
	defer pool.Close()
	if err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, testFundsMigration, pgx.QueryExecModeSimpleProtocol); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, testFundsPayoutMigration, pgx.QueryExecModeSimpleProtocol)
		return err
	}); err != nil {
		return errors.New("Citizens test funds migration failed")
	}
	return nil
}

func (s *signup) registerTestFunds(mux *http.ServeMux, chain *walletChains) {
	mux.HandleFunc("GET "+testFundsPath, s.protect(http.MethodGet, func(w http.ResponseWriter, r *http.Request) {
		if profile, ok := chain.forRequest(w, r); ok {
			s.readTestFunds(w, r, profile)
		}
	}))
	mux.HandleFunc("POST "+testFundsPath, s.protect(http.MethodPost, func(w http.ResponseWriter, r *http.Request) {
		if profile, ok := chain.forRequest(w, r); ok {
			s.requestTestFunds(w, r, profile)
		}
	}))
}

func (s *signup) readTestFunds(w http.ResponseWriter, r *http.Request, profile walletLinkProfile) {
	digest, ok := s.sessionDigest(r)
	if !ok {
		memberUnauthorized(w)
		return
	}

	var eligible bool
	var requestID, address, status, txid *string
	var amount, height *int64
	err := s.pool.QueryRow(r.Context(), `
		SELECT eligible, request_id::text, recipient, amount_atoms, outcome, txid, block_height
		FROM citizens.read_test_funds($1, $2, $3)
	`, digest[:], profile.ID, profile.Checkpoint).Scan(
		&eligible, &requestID, &address, &amount, &status, &txid, &height)
	if errors.Is(err, pgx.ErrNoRows) {
		memberUnauthorized(w)
		return
	}
	if err != nil {
		sessionUnavailable(w)
		return
	}

	if requestID != nil && address != nil && amount != nil && status != nil {
		authJSON(w, http.StatusOK, map[string]any{
			"status": *status, "requestId": *requestID, "address": *address,
			"amountAtoms": strconv.FormatInt(*amount, 10), "txid": txid, "height": height,
		})
		return
	}
	if eligible && amount != nil {
		authJSON(w, http.StatusOK, map[string]any{
			"status": "available", "amountAtoms": strconv.FormatInt(*amount, 10),
		})
		return
	}
	authJSON(w, http.StatusOK, map[string]any{"status": "unavailable"})
}

func (s *signup) requestTestFunds(w http.ResponseWriter, r *http.Request, profile walletLinkProfile) {
	digest, ok := s.sessionDigest(r)
	if !ok {
		memberUnauthorized(w)
		return
	}
	var input map[string]json.RawMessage
	if !readSignupJSON(w, r, &input) {
		return
	}
	var suppliedScope string
	if len(input) != 1 || json.Unmarshal(input["scope"], &suppliedScope) != nil || len(suppliedScope) != 43 {
		authError(w, http.StatusBadRequest, "Provide the current receiving-address scope.")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	var accountID, generation string
	var revision int64
	err := s.pool.QueryRow(ctx, `
		SELECT a.id::text, a.wallet_link_generation::text, COALESCE(l.revision, 0)
		FROM citizens.sessions s
		JOIN citizens.accounts a ON a.id = s.account_id
		LEFT JOIN citizens.wallet_links l
		  ON l.account_id = a.id AND l.profile_id = $2 AND l.checkpoint = $3
		WHERE s.token_digest = $1 AND s.expires_at > clock_timestamp() AND a.email_verified_at IS NOT NULL
	`, digest[:], profile.ID, profile.Checkpoint).Scan(&accountID, &generation, &revision)
	if errors.Is(err, pgx.ErrNoRows) {
		memberUnauthorized(w)
		return
	}
	if err != nil {
		sessionUnavailable(w)
		return
	}
	scope := walletLinkScope(profile, accountID, generation, revision, digest)
	if !hmac.Equal([]byte(scope), []byte(suppliedScope)) {
		authError(w, http.StatusConflict, "Reload your receiving address before requesting test XPI.")
		return
	}

	var outcome string
	var requestID *string
	var amount *int64
	err = s.pool.QueryRow(ctx, `
		SELECT outcome, request_id::text, reserved_amount
		FROM citizens.reserve_test_funds($1, $2, $3, $4::text::uuid, $5)
	`, digest[:], profile.ID, profile.Checkpoint, generation, revision).Scan(&outcome, &requestID, &amount)
	switch {
	case err != nil:
		sessionUnavailable(w)
	case outcome == "unauthorized":
		memberUnauthorized(w)
	case outcome == "wallet_changed":
		authError(w, http.StatusConflict, "Save your current Vase receiving address before requesting test XPI.")
	case outcome == "claimed_to_previous_address":
		authError(w, http.StatusConflict, "You already requested starter test XPI for your previous receiving address.")
	case outcome == "unavailable":
		authError(w, http.StatusConflict, "Starter test XPI is unavailable for this account and address.")
	case outcome == "reserved" && requestID != nil && amount != nil:
		authJSON(w, http.StatusAccepted, map[string]any{
			"requestId": *requestID, "amountAtoms": strconv.FormatInt(*amount, 10), "status": "reserved",
		})
	default:
		sessionUnavailable(w)
	}
}
