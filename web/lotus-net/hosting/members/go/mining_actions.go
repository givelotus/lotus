package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const miningActionsPath = "/api/member/mining/pool"
const miningScopeHeader = "X-Lotus-Mining-Session"

type miningActionWorker struct {
	// profile is set by on, for one request.
	profile walletLinkProfile
	chain   *walletChain
	url     string
	secret  string
	client  *http.Client
}

// on returns the worker bound to the chain a request is served on.
func (worker *miningActionWorker) on(profile walletLinkProfile) *miningActionWorker {
	if worker == nil {
		return nil
	}
	bound := *worker
	bound.profile = profile
	return &bound
}

func miningWorkerFromEnvironment(chain *walletChain) (*miningActionWorker, error) {
	origin := os.Getenv("LOTUS_CITIZENS_MINING_WORKER_ORIGIN")
	secret := os.Getenv("LOTUS_CITIZENS_MINING_WORKER_SECRET")
	if origin == "" && secret == "" {
		return nil, nil
	}
	address, err := url.Parse(origin)
	if err != nil || chain == nil || address.Hostname() == "" || origin != address.Scheme+"://"+address.Host ||
		(address.Scheme != "https" && !(address.Scheme == "http" && net.ParseIP(address.Hostname()).IsLoopback())) {
		return nil, errors.New("Citizens mining requires LOTUS_CITIZENS_NETWORK, a Chronik origin and a private worker origin")
	}
	decoded, err := tokenEncoding.Strict().DecodeString(secret)
	if err != nil || len(decoded) != 32 || len(secret) != 43 {
		return nil, errors.New("Citizens mining requires a 32-byte base64url worker secret")
	}
	transport, err := miningTransport(address)
	if err != nil {
		return nil, err
	}
	return &miningActionWorker{
		chain: chain, url: origin + "/internal/mining/v1", secret: secret,
		client: &http.Client{
			Transport:     transport,
			Timeout:       4 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}, nil
}

var miningActionFields = map[string][]string{
	"review":            {"action"},
	"start":             {"action", "address", "checkpoint", "terms"},
	"activate":          {"action", "sessionId"},
	"stop":              {"action", "sessionId"},
	"getpoolinfo":       {"action", "sessionId"},
	"getpoolworker":     {"action", "sessionId"},
	"getminingjob":      {"action", "sessionId"},
	"submitminingshare": {"action", "sessionId", "jobId", "nonce"},
}

func miningAction(input map[string]json.RawMessage) string {
	var action string
	if json.Unmarshal(input["action"], &action) != nil {
		return ""
	}
	fields, known := miningActionFields[action]
	if !known || len(input) != len(fields) {
		return ""
	}
	for _, field := range fields {
		if input[field] == nil {
			return ""
		}
	}
	return action
}

// Account writes acquire their exclusive account lock before the session
// row. Share locks use the same order, allowing simultaneous control calls
// (including Stop) while keeping account/link changes out of dispatch.
func (worker *miningActionWorker) lockMiningLink(ctx context.Context, tx pgx.Tx, digest [32]byte) (miningPayoutLink, error) {
	var link miningPayoutLink
	err := tx.QueryRow(ctx, `
		SELECT a.id::text, a.wallet_link_generation::text
		FROM citizens.accounts a
		WHERE a.email_verified_at IS NOT NULL AND a.id = (
			SELECT account_id FROM citizens.sessions WHERE token_digest = $1
		)
		FOR SHARE OF a
	`, digest[:]).Scan(&link.account, &link.generation)
	if err != nil {
		return link, err
	}
	var active bool
	err = tx.QueryRow(ctx, `
		WITH locked AS MATERIALIZED (
			SELECT expires_at FROM citizens.sessions
			WHERE token_digest = $1 AND account_id = $2::text::uuid FOR SHARE
		)
		SELECT expires_at > clock_timestamp() FROM locked
	`, digest[:], link.account).Scan(&active)
	if err != nil {
		return link, err
	}
	if !active {
		return link, pgx.ErrNoRows
	}
	err = tx.QueryRow(ctx, `
		SELECT COALESCE(l.address, ''), COALESCE(l.revision, 0)
		FROM citizens.accounts a
		LEFT JOIN citizens.wallet_links l ON l.account_id = a.id AND l.profile_id = $2 AND l.checkpoint = $3
		WHERE a.id = $1::text::uuid
	`, link.account, worker.profile.ID, worker.profile.Checkpoint).Scan(&link.address, &link.revision)
	return link, err
}

type miningWorkerResponse struct {
	status int
	body   json.RawMessage
}

// A wallet epoch identifies an address revision across every login for the
// account. Browser scopes also bind a digest for one particular login.
func (worker *miningActionWorker) walletEpoch(link miningPayoutLink) string {
	hash := sha256.New()
	fmt.Fprintf(hash, "lotus-mining-wallet-epoch/v1\x00%s\x00%s\x00%s\x00%s\x00%d",
		link.account, worker.profile.ID, worker.profile.Checkpoint, link.generation, link.revision)
	return tokenEncoding.EncodeToString(hash.Sum(nil))
}

func (worker *miningActionWorker) revokeWallet(ctx context.Context, link miningPayoutLink, scope string) {
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 500*time.Millisecond)
	defer cancel()
	reply, err := worker.call(cleanup, link, scope, map[string]json.RawMessage{"action": json.RawMessage(`"revoke-wallet"`)})
	if err != nil || reply.status != http.StatusOK {
		log.Print("could not release the previous Citizens mining wallet reservation")
	}
}

func (worker *miningActionWorker) call(ctx context.Context, link miningPayoutLink, scope string, input map[string]json.RawMessage) (miningWorkerResponse, error) {
	var address *string
	if link.address != "" {
		address = &link.address
	}
	body, err := json.Marshal(struct {
		Account    string                     `json:"account"`
		Scope      string                     `json:"scope"`
		Profile    string                     `json:"profile"`
		Checkpoint string                     `json:"checkpoint"`
		Address    *string                    `json:"address"`
		Epoch      string                     `json:"epoch"`
		Input      map[string]json.RawMessage `json:"input"`
	}{link.account, scope, worker.profile.ID, worker.profile.Checkpoint, address, worker.walletEpoch(link), input})
	if err != nil {
		return miningWorkerResponse{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, worker.url, bytes.NewReader(body))
	if err != nil {
		return miningWorkerResponse{}, err
	}
	req.Header.Set("Authorization", "Bearer "+worker.secret)
	req.Header.Set("Content-Type", "application/json")
	resp, err := worker.client.Do(req)
	if err != nil {
		return miningWorkerResponse{}, err
	}
	defer resp.Body.Close()
	const maxReply = 64 << 10
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxReply+1))
	if err != nil || len(raw) > maxReply || !json.Valid(raw) {
		return miningWorkerResponse{}, errors.New("invalid mining worker response")
	}
	switch resp.StatusCode {
	case 200, 400, 409, 413, 503:
		return miningWorkerResponse{resp.StatusCode, raw}, nil
	default:
		return miningWorkerResponse{}, errors.New("unexpected mining worker status")
	}
}

var errMiningScope = errors.New("Citizens mining scope changed")
var errMiningAddress = errors.New("Citizens mining has no linked address")

func (configured *miningActionWorker) register(mux *http.ServeMux, service *signup, control *pgxpool.Pool) {
	mux.HandleFunc("POST "+miningActionsPath, service.protect(http.MethodPost, func(w http.ResponseWriter, r *http.Request) {
		profile, known := configured.chain.forRequest(w, r)
		if !known {
			return
		}
		worker := configured.on(profile)
		digest, ok := service.sessionDigest(r)
		scopes := r.Header.Values(miningScopeHeader)
		if !ok || len(scopes) != 1 || len(scopes[0]) != 43 {
			memberUnauthorized(w)
			return
		}
		var input map[string]json.RawMessage
		if !readSignupJSON(w, r, &input) {
			return
		}
		action := miningAction(input)
		if r.URL.ForceQuery || r.URL.RawQuery != "" || action == "" {
			authError(w, http.StatusBadRequest, "Enter a valid mining action.")
			return
		}
		var response miningWorkerResponse
		dispatch := func(link miningPayoutLink, err error) error {
			if err != nil {
				return err
			}
			scope := walletLinkScope(worker.profile, link.account, link.generation, link.revision, digest)
			if !hmac.Equal([]byte(scope), []byte(scopes[0])) {
				return errMiningScope
			}
			if address, valid := canonicalWalletLinkAddress(link.address, worker.profile); !valid || address != link.address {
				return errMiningAddress
			}
			response, err = worker.call(r.Context(), link, scope, input)
			return err
		}
		var err error
		if action == "stop" {
			// A snapshot is sufficient for Stop. Even after a concurrent
			// wallet change the old scope and reservation ID can cancel
			// only that reservation. Release the DB connection before I/O.
			err = dispatch(currentMiningLink(r.Context(), control, worker.profile, digest))
		} else {
			err = pgx.BeginFunc(r.Context(), service.pool, func(tx pgx.Tx) error {
				return dispatch(worker.lockMiningLink(r.Context(), tx, digest))
			})
		}
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			memberUnauthorized(w)
		case errors.Is(err, errMiningScope):
			authJSON(w, http.StatusConflict, map[string]string{"code": "mining-scope-changed", "error": "The account or saved Vase address changed. Reopen mining."})
		case errors.Is(err, errMiningAddress):
			authError(w, http.StatusConflict, "Save a Vase receiving address before mining.")
		case err != nil:
			authError(w, http.StatusServiceUnavailable, "The mining worker is temporarily unavailable.")
		default:
			authJSON(w, response.status, response.body)
		}
	}))
}
