package main

import (
	"context"
	"crypto/rand"
	_ "embed"
	"encoding/hex"
	"errors"
	"log"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Cryptographic @handle <-> wallet binding and public lookup.
//
//	Authenticated (member session, same-origin):
//	  GET    /api/v1/citizens/handles/me
//	  POST   /api/v1/citizens/handles/me/challenge   {"address"}
//	  POST   /api/v1/citizens/handles/me/bind        {"challenge_id","signature"}
//	  DELETE /api/v1/citizens/handles/me/bind
//	Public (CORS `*`, read-only):
//	  GET    /api/v1/citizens/handles/{handle}
//	  GET    /api/v1/citizens/handles?owner_pkh=<64 hex>   or   ?address=<xpi1...>
//
// "me" is two characters, so it can never collide with a valid handle.

//go:embed migrations/020_handle_binding.sql
var handleBindingMigration string

const (
	handlesPath             = "/api/v1/citizens/handles"
	handleChallengeTTL      = 10 * time.Minute
	handleMaxOpenChallenges = 5
	handlePublicMaxAge      = 30
)

var handleChallengeIDPattern = regexp.MustCompile(`^[0-9a-f]{32}$`)
var handleOwnerPKHPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

var (
	errHandleNotFound     = errors.New("handle binding not found")
	errChallengeGone      = errors.New("challenge missing, used or expired")
	errTooManyChallenges  = errors.New("too many open challenges")
	errHandleChanged      = errors.New("account handle changed")
	errWalletAlreadyBound = errors.New("wallet already bound")
)

type handleChallengeRecord struct {
	ChallengeID string
	AccountID   string
	Handle      string
	Network     string
	Address     string
	OwnerPKH    string
	Message     string
	CreatedAt   time.Time
	ExpiresAt   time.Time
}

type handleBindingRecord struct {
	AccountID  string
	Handle     string
	Network    string
	Address    string
	OwnerPKH   string
	Pubkey     string
	Signature  string
	Message    string
	VerifiedAt time.Time
}

type handlePublicRecord struct {
	Handle        string
	DisplayName   string
	PublicEnabled bool
	Address       string
	OwnerPKH      string
	Pubkey        string
	Network       string
	VerifiedAt    time.Time
}

type handleStore interface {
	ProfileHandle(ctx context.Context, accountID string) (string, error)
	CreateChallenge(ctx context.Context, rec handleChallengeRecord, now time.Time) error
	ConsumeChallenge(ctx context.Context, challengeID, accountID string, now time.Time) (handleChallengeRecord, error)
	SaveBinding(ctx context.Context, rec handleBindingRecord) error
	DeleteBinding(ctx context.Context, accountID string) error
	Binding(ctx context.Context, accountID, network string) (*handleBindingRecord, error)
	LookupByHandle(ctx context.Context, network, handle string) (*handlePublicRecord, error)
	LookupByOwner(ctx context.Context, network, ownerPKH string) (*handlePublicRecord, error)
}

type handleAPI struct {
	store handleStore
	// network is where a new binding goes when the wallet names no other.
	// others are the further networks this server reads bindings on: an
	// address picks its network by its prefix.
	network     lotusNetwork
	others      []lotusNetwork
	siteOrigin  string
	accountID   func(*http.Request) (string, bool, error)
	hostAllowed func(*http.Request) bool
	now         func() time.Time
}

type handleBindingView struct {
	Network    string `json:"network"`
	Address    string `json:"address"`
	OwnerPKH   string `json:"owner_pkh"`
	Pubkey     string `json:"pubkey"`
	VerifiedAt string `json:"verified_at"`
}

// handleNetworkView is one network a wallet can be bound on.
type handleNetworkView struct {
	Network    string `json:"network"`
	AddressHRP string `json:"address_hrp"`
}

type handleMeResponse struct {
	Handle        string              `json:"handle"`
	Network       string              `json:"network"`
	AddressHRP    string              `json:"address_hrp"`
	Networks      []handleNetworkView `json:"networks"`
	SigningScheme string              `json:"signing_scheme"`
	Binding       *handleBindingView  `json:"binding"`
}

type handleChallengeResponse struct {
	ChallengeID string `json:"challenge_id"`
	Message     string `json:"message"`
	Address     string `json:"address"`
	Handle      string `json:"handle"`
	Network     string `json:"network"`
	ExpiresAt   string `json:"expires_at"`
}

type handlePublicResponse struct {
	Handle      string `json:"handle"`
	DisplayName string `json:"display_name"`
	Address     string `json:"address"`
	OwnerPKH    string `json:"owner_pkh"`
	Pubkey      string `json:"pubkey"`
	Verified    bool   `json:"verified"`
	VerifiedAt  string `json:"verified_at"`
	ProfileURL  string `json:"profile_url,omitempty"`
	Network     string `json:"network"`
}

func handleNetworkFromEnvironment() (lotusNetwork, error) {
	name := strings.TrimSpace(os.Getenv("LOTUS_CITIZENS_NETWORK"))
	network, ok := lotusNetworks[name]
	if !ok {
		return lotusNetwork{}, errors.New("LOTUS_CITIZENS_NETWORK must be mainnet, testnet or regtest")
	}
	return network, nil
}

// served lists the default network first.
func (a *handleAPI) served() []lotusNetwork {
	return append([]lotusNetwork{a.network}, a.others...)
}

// addressNetwork finds the served network an address belongs to.
func (a *handleAPI) addressNetwork(input string) (lotusNetwork, string, [32]byte, error) {
	for _, network := range a.served() {
		if address, keyhash, err := decodeLotusKeyhashAddress(input, network); err == nil {
			return network, address, keyhash, nil
		}
	}
	return lotusNetwork{}, "", [32]byte{}, errLotusAddress
}

// lookup tries the default network first, then the others. An account has one
// handle and one binding, so a handle resolves on at most one of them.
func (a *handleAPI) lookup(find func(network string) (*handlePublicRecord, error)) (*handlePublicRecord, error) {
	var rec *handlePublicRecord
	err := errHandleNotFound
	for _, network := range a.served() {
		rec, err = find(network.Name)
		if !errors.Is(err, errHandleNotFound) && !(err == nil && rec == nil) {
			break
		}
	}
	return rec, err
}

// registerHandleBinding takes the default network from the wallet chains this
// server serves. Where it serves none, fallback is empty and
// LOTUS_CITIZENS_NETWORK names the network.
func (s *signup) registerHandleBinding(mux *http.ServeMux, fallback string) {
	// Handle binding is off until the network is named explicitly: a wrong
	// default would bind wallets to the wrong chain.
	network, known := lotusNetworks[fallback]
	if !known {
		var err error
		if network, err = handleNetworkFromEnvironment(); err != nil {
			log.Printf("handle binding disabled: %v", err)
			return
		}
	}
	// Mainnet and testnet are served together, whichever is the default, so a
	// binding made on one stays readable when the default moves to the other.
	var others []lotusNetwork
	for _, name := range []string{"mainnet", "testnet"} {
		if network.Name != "regtest" && name != network.Name {
			others = append(others, lotusNetworks[name])
		}
	}
	api := &handleAPI{
		store:      pgHandleStore{pool: s.pool},
		network:    network,
		others:     others,
		siteOrigin: strings.TrimRight(s.origin.String(), "/"),
		accountID:  s.verifiedAccountID,
		hostAllowed: func(r *http.Request) bool {
			if s.edge != nil {
				_, ok := s.edge.authorize(r)
				return ok
			}
			return r.Host == s.origin.Host || r.Host == s.listen || (s.walletOrigin != nil && r.Host == s.walletOrigin.Host)
		},
		now: time.Now,
	}
	api.register(mux, s.protect)
}

func (a *handleAPI) register(mux *http.ServeMux, protect func(string, http.HandlerFunc) http.HandlerFunc) {
	mux.HandleFunc("GET "+handlesPath+"/me", protect("GET", a.getMe))
	mux.HandleFunc("POST "+handlesPath+"/me/challenge", protect("POST", a.postChallenge))
	mux.HandleFunc("POST "+handlesPath+"/me/bind", protect("POST", a.postBind))
	mux.HandleFunc("DELETE "+handlesPath+"/me/bind", protect("DELETE", a.deleteBind))
	mux.HandleFunc("GET "+handlesPath, a.publicRead(a.lookupReverse))
	mux.HandleFunc("GET "+handlesPath+"/{handle}", a.publicRead(a.lookupForward))
	mux.HandleFunc("OPTIONS "+handlesPath, a.publicRead(nil))
	mux.HandleFunc("OPTIONS "+handlesPath+"/{handle}", a.publicRead(nil))
}

// publicRead serves read-only lookups to any browser origin. It sets no
// credentials and reads no cookies, so `Access-Control-Allow-Origin: *` is safe.
func (a *handleAPI) publicRead(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Access-Control-Allow-Origin", "*")
		h.Set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
		h.Set("Access-Control-Max-Age", "600")
		h.Set("Cross-Origin-Resource-Policy", "cross-origin")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("X-Content-Type-Options", "nosniff")
		if !a.hostAllowed(r) {
			h.Set("Cache-Control", "no-store")
			authError(w, http.StatusForbidden, "Use lotus.net to look up handles.")
			return
		}
		if r.Method == http.MethodOptions || next == nil {
			h.Set("Cache-Control", "public, max-age=600")
			w.WriteHeader(http.StatusNoContent)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		next(w, r.WithContext(ctx))
	}
}

func (a *handleAPI) publicJSON(w http.ResponseWriter, status int, maxAge int, body any) {
	w.Header().Set("Cache-Control", "public, max-age="+strconv.Itoa(maxAge))
	authJSON(w, status, body)
}

func (a *handleAPI) publicView(rec *handlePublicRecord) handlePublicResponse {
	resp := handlePublicResponse{
		Handle:     rec.Handle,
		Address:    rec.Address,
		OwnerPKH:   rec.OwnerPKH,
		Pubkey:     rec.Pubkey,
		Verified:   true,
		VerifiedAt: rec.VerifiedAt.UTC().Format(time.RFC3339),
		Network:    rec.Network,
	}
	// The binding itself is the holder's consent to publish handle <-> wallet.
	// Name and profile page follow the separate public-profile switch.
	if rec.PublicEnabled {
		resp.DisplayName = rec.DisplayName
		resp.ProfileURL = a.siteOrigin + "/citizens/@" + rec.Handle
	}
	return resp
}

func (a *handleAPI) lookupForward(w http.ResponseWriter, r *http.Request) {
	handle, err := normalizeCitizenHandle(r.PathValue("handle"))
	if err != nil || handle == "" {
		a.publicJSON(w, http.StatusNotFound, 10, map[string]string{"error": "Handle not found."})
		return
	}
	rec, err := a.lookup(func(network string) (*handlePublicRecord, error) {
		return a.store.LookupByHandle(r.Context(), network, handle)
	})
	a.writeLookup(w, rec, err)
}

func (a *handleAPI) lookupReverse(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	for key, values := range query {
		if (key != "owner_pkh" && key != "address") || len(values) != 1 {
			authError(w, http.StatusBadRequest, "Use exactly one of owner_pkh or address.")
			return
		}
	}
	rawPKH, rawAddress := query.Get("owner_pkh"), query.Get("address")
	if (rawPKH == "") == (rawAddress == "") {
		authError(w, http.StatusBadRequest, "Use exactly one of owner_pkh or address.")
		return
	}
	pkh := strings.ToLower(rawPKH)
	if rawAddress != "" {
		// The address names its own network.
		network, _, keyhash, err := a.addressNetwork(rawAddress)
		if err != nil {
			authError(w, http.StatusBadRequest, err.Error())
			return
		}
		rec, err := a.store.LookupByOwner(r.Context(), network.Name, hex.EncodeToString(keyhash[:]))
		a.writeLookup(w, rec, err)
		return
	}
	if !handleOwnerPKHPattern.MatchString(pkh) {
		authError(w, http.StatusBadRequest, "owner_pkh must be 64 hex characters.")
		return
	}
	rec, err := a.lookup(func(network string) (*handlePublicRecord, error) {
		return a.store.LookupByOwner(r.Context(), network, pkh)
	})
	a.writeLookup(w, rec, err)
}

func (a *handleAPI) writeLookup(w http.ResponseWriter, rec *handlePublicRecord, err error) {
	if errors.Is(err, errHandleNotFound) || (err == nil && rec == nil) {
		a.publicJSON(w, http.StatusNotFound, 10, map[string]string{"error": "Handle not found."})
		return
	}
	if err != nil {
		w.Header().Set("Cache-Control", "no-store")
		authError(w, http.StatusInternalServerError, "Could not look up that handle.")
		return
	}
	a.publicJSON(w, http.StatusOK, handlePublicMaxAge, a.publicView(rec))
}

func (a *handleAPI) member(w http.ResponseWriter, r *http.Request) (string, bool) {
	accountID, ok, err := a.accountID(r)
	if err != nil {
		authError(w, http.StatusInternalServerError, "Could not load account session.")
		return "", false
	}
	if !ok {
		authError(w, http.StatusUnauthorized, "Sign in to bind a wallet to your handle.")
		return "", false
	}
	return accountID, true
}

func (a *handleAPI) meView(ctx context.Context, accountID string) (handleMeResponse, error) {
	resp := handleMeResponse{Network: a.network.Name, AddressHRP: a.network.HRP, SigningScheme: lotusMessageSigningScheme}
	for _, network := range a.served() {
		resp.Networks = append(resp.Networks, handleNetworkView{Network: network.Name, AddressHRP: network.HRP})
	}
	handle, err := a.store.ProfileHandle(ctx, accountID)
	if err != nil {
		return resp, err
	}
	resp.Handle = handle
	// An account has one binding, on whichever network its address is.
	var binding *handleBindingRecord
	for _, network := range a.served() {
		binding, err = a.store.Binding(ctx, accountID, network.Name)
		if err != nil && !errors.Is(err, errHandleNotFound) {
			return resp, err
		}
		if binding != nil {
			break
		}
	}
	if binding != nil && binding.Handle == handle && handle != "" {
		resp.Binding = &handleBindingView{
			Network:    binding.Network,
			Address:    binding.Address,
			OwnerPKH:   binding.OwnerPKH,
			Pubkey:     binding.Pubkey,
			VerifiedAt: binding.VerifiedAt.UTC().Format(time.RFC3339),
		}
	}
	return resp, nil
}

func (a *handleAPI) getMe(w http.ResponseWriter, r *http.Request) {
	accountID, ok := a.member(w, r)
	if !ok {
		return
	}
	resp, err := a.meView(r.Context(), accountID)
	if err != nil {
		authError(w, http.StatusInternalServerError, "Could not load your handle binding.")
		return
	}
	authJSON(w, http.StatusOK, resp)
}

func (a *handleAPI) bindingMessage(network lotusNetwork, handle, address, challengeID string, issued, expires time.Time) string {
	host := strings.TrimPrefix(strings.TrimPrefix(a.siteOrigin, "https://"), "http://")
	return strings.Join([]string{
		"Lotus handle binding",
		"Bind @" + handle + " on " + host + " to this Lotus address.",
		"Address: " + address,
		"Network: " + network.Name,
		"Challenge: " + challengeID,
		"Issued: " + issued.UTC().Format(time.RFC3339),
		"Expires: " + expires.UTC().Format(time.RFC3339),
	}, "\n")
}

func (a *handleAPI) postChallenge(w http.ResponseWriter, r *http.Request) {
	accountID, ok := a.member(w, r)
	if !ok {
		return
	}
	var body struct {
		Address string `json:"address"`
	}
	if !readSignupJSON(w, r, &body) {
		return
	}
	network, address, keyhash, err := a.addressNetwork(body.Address)
	if err != nil {
		authError(w, http.StatusBadRequest, "Enter a valid "+a.network.HRP+"1… Lotus address for this network.")
		return
	}
	handle, err := a.store.ProfileHandle(r.Context(), accountID)
	if err != nil {
		authError(w, http.StatusInternalServerError, "Could not load your Citizen profile.")
		return
	}
	if handle == "" {
		authError(w, http.StatusConflict, "Choose and save a handle before binding a wallet.")
		return
	}
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		authError(w, http.StatusInternalServerError, "Could not create a challenge.")
		return
	}
	now := a.now().UTC().Truncate(time.Second)
	rec := handleChallengeRecord{
		ChallengeID: hex.EncodeToString(raw[:]),
		AccountID:   accountID,
		Handle:      handle,
		Network:     network.Name,
		Address:     address,
		OwnerPKH:    hex.EncodeToString(keyhash[:]),
		CreatedAt:   now,
		ExpiresAt:   now.Add(handleChallengeTTL),
	}
	rec.Message = a.bindingMessage(network, handle, address, rec.ChallengeID, rec.CreatedAt, rec.ExpiresAt)
	if err := a.store.CreateChallenge(r.Context(), rec, now); err != nil {
		if errors.Is(err, errTooManyChallenges) {
			authError(w, http.StatusTooManyRequests, "Too many open challenges. Wait a few minutes and try again.")
			return
		}
		authError(w, http.StatusInternalServerError, "Could not create a challenge.")
		return
	}
	authJSON(w, http.StatusOK, handleChallengeResponse{
		ChallengeID: rec.ChallengeID,
		Message:     rec.Message,
		Address:     rec.Address,
		Handle:      rec.Handle,
		Network:     rec.Network,
		ExpiresAt:   rec.ExpiresAt.Format(time.RFC3339),
	})
}

func (a *handleAPI) postBind(w http.ResponseWriter, r *http.Request) {
	accountID, ok := a.member(w, r)
	if !ok {
		return
	}
	var body struct {
		ChallengeID string `json:"challenge_id"`
		Signature   string `json:"signature"`
	}
	if !readSignupJSON(w, r, &body) {
		return
	}
	if !handleChallengeIDPattern.MatchString(body.ChallengeID) {
		authError(w, http.StatusBadRequest, "Invalid challenge.")
		return
	}
	// Pasted signatures often carry stray whitespace; the proof itself is still
	// verified as strict canonical Base64.
	signature := strings.TrimSpace(body.Signature)
	now := a.now().UTC()
	// The challenge is consumed before the signature is checked, so each
	// challenge gets exactly one verification attempt and a captured proof can
	// never be replayed.
	rec, err := a.store.ConsumeChallenge(r.Context(), body.ChallengeID, accountID, now)
	if errors.Is(err, errChallengeGone) {
		authError(w, http.StatusUnauthorized, "That challenge expired or was already used. Request a new one.")
		return
	}
	if err != nil {
		authError(w, http.StatusInternalServerError, "Could not verify the signature.")
		return
	}
	network, known := lotusNetworks[rec.Network]
	if !known || !slices.ContainsFunc(a.served(), func(served lotusNetwork) bool { return served.Name == network.Name }) {
		authError(w, http.StatusConflict, "This challenge belongs to another network. Request a new one.")
		return
	}
	address, keyhash, err := decodeLotusKeyhashAddress(rec.Address, network)
	if err != nil || hex.EncodeToString(keyhash[:]) != rec.OwnerPKH || address != rec.Address {
		authError(w, http.StatusInternalServerError, "Could not verify the signature.")
		return
	}
	pubkey, err := verifyLotusMessageProof(network, keyhash, rec.Message, signature)
	if err != nil {
		authError(w, http.StatusUnauthorized, "That signature does not prove control of the address. Sign the exact message with that address and try again.")
		return
	}
	err = a.store.SaveBinding(r.Context(), handleBindingRecord{
		AccountID:  accountID,
		Handle:     rec.Handle,
		Network:    rec.Network,
		Address:    rec.Address,
		OwnerPKH:   rec.OwnerPKH,
		Pubkey:     pubkey,
		Signature:  signature,
		Message:    rec.Message,
		VerifiedAt: now,
	})
	switch {
	case errors.Is(err, errHandleChanged):
		authError(w, http.StatusConflict, "Your handle changed after the challenge was issued. Request a new one.")
		return
	case errors.Is(err, errWalletAlreadyBound):
		authError(w, http.StatusConflict, "That wallet is already bound to another handle. Remove that binding first.")
		return
	case err != nil:
		authError(w, http.StatusInternalServerError, "Could not save the binding.")
		return
	}
	resp, err := a.meView(r.Context(), accountID)
	if err != nil {
		authError(w, http.StatusInternalServerError, "Saved, but could not reload the binding.")
		return
	}
	authJSON(w, http.StatusOK, resp)
}

func (a *handleAPI) deleteBind(w http.ResponseWriter, r *http.Request) {
	accountID, ok := a.member(w, r)
	if !ok {
		return
	}
	if err := a.store.DeleteBinding(r.Context(), accountID); err != nil {
		authError(w, http.StatusInternalServerError, "Could not remove the binding.")
		return
	}
	resp, err := a.meView(r.Context(), accountID)
	if err != nil {
		authError(w, http.StatusInternalServerError, "Removed, but could not reload the binding.")
		return
	}
	authJSON(w, http.StatusOK, resp)
}

// --- PostgreSQL store ---

type pgHandleStore struct {
	pool *pgxpool.Pool
}

func (p pgHandleStore) ProfileHandle(ctx context.Context, accountID string) (string, error) {
	var handle *string
	err := p.pool.QueryRow(ctx, `SELECT handle FROM citizens.profiles WHERE account_id = $1::uuid`, accountID).Scan(&handle)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && handle == nil) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return *handle, nil
}

func (p pgHandleStore) CreateChallenge(ctx context.Context, rec handleChallengeRecord, now time.Time) error {
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	// Serialize per account so the open-challenge cap cannot be raced.
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, "handle-challenge:"+rec.AccountID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM citizens.handle_challenges WHERE account_id = $1::uuid AND (expires_at <= $2 OR consumed_at IS NOT NULL)`, rec.AccountID, now); err != nil {
		return err
	}
	var open int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM citizens.handle_challenges WHERE account_id = $1::uuid`, rec.AccountID).Scan(&open); err != nil {
		return err
	}
	if open >= handleMaxOpenChallenges {
		return errTooManyChallenges
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO citizens.handle_challenges
			(challenge_id, account_id, handle, network, address, owner_pkh, message, created_at, expires_at)
		VALUES ($1, $2::uuid, $3, $4, $5, $6, $7, $8, $9)`,
		rec.ChallengeID, rec.AccountID, rec.Handle, rec.Network, rec.Address, rec.OwnerPKH, rec.Message, rec.CreatedAt, rec.ExpiresAt); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (p pgHandleStore) ConsumeChallenge(ctx context.Context, challengeID, accountID string, now time.Time) (handleChallengeRecord, error) {
	var rec handleChallengeRecord
	err := p.pool.QueryRow(ctx, `
		UPDATE citizens.handle_challenges
		SET consumed_at = $3
		WHERE challenge_id = $1 AND account_id = $2::uuid AND consumed_at IS NULL AND expires_at > $3
		RETURNING challenge_id, account_id::text, handle, network, address, owner_pkh, message, created_at, expires_at`,
		challengeID, accountID, now).Scan(&rec.ChallengeID, &rec.AccountID, &rec.Handle, &rec.Network, &rec.Address, &rec.OwnerPKH, &rec.Message, &rec.CreatedAt, &rec.ExpiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return handleChallengeRecord{}, errChallengeGone
	}
	return rec, err
}

func (p pgHandleStore) SaveBinding(ctx context.Context, rec handleBindingRecord) error {
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var current *string
	if err := tx.QueryRow(ctx, `SELECT handle FROM citizens.profiles WHERE account_id = $1::uuid FOR SHARE`, rec.AccountID).Scan(&current); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return errHandleChanged
		}
		return err
	}
	if current == nil || *current != rec.Handle {
		return errHandleChanged
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO citizens.handle_bindings
			(account_id, handle, network, address, owner_pkh, pubkey, signature, message, verified_at)
		VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9)
		ON CONFLICT (account_id) DO UPDATE SET
			handle = EXCLUDED.handle, network = EXCLUDED.network, address = EXCLUDED.address,
			owner_pkh = EXCLUDED.owner_pkh, pubkey = EXCLUDED.pubkey, signature = EXCLUDED.signature,
			message = EXCLUDED.message, verified_at = EXCLUDED.verified_at`,
		rec.AccountID, rec.Handle, rec.Network, rec.Address, rec.OwnerPKH, rec.Pubkey, rec.Signature, rec.Message, rec.VerifiedAt)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return errWalletAlreadyBound
		}
		return err
	}
	return tx.Commit(ctx)
}

func (p pgHandleStore) DeleteBinding(ctx context.Context, accountID string) error {
	_, err := p.pool.Exec(ctx, `DELETE FROM citizens.handle_bindings WHERE account_id = $1::uuid`, accountID)
	return err
}

func (p pgHandleStore) Binding(ctx context.Context, accountID, network string) (*handleBindingRecord, error) {
	var rec handleBindingRecord
	err := p.pool.QueryRow(ctx, `
		SELECT account_id::text, handle, network, address, owner_pkh, pubkey, signature, message, verified_at
		FROM citizens.handle_bindings WHERE account_id = $1::uuid AND network = $2`, accountID, network).
		Scan(&rec.AccountID, &rec.Handle, &rec.Network, &rec.Address, &rec.OwnerPKH, &rec.Pubkey, &rec.Signature, &rec.Message, &rec.VerifiedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errHandleNotFound
	}
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

const handleLookupSQL = `
	SELECT b.handle, p.display_name, p.public_enabled, b.address, b.owner_pkh, b.pubkey, b.network, b.verified_at
	FROM citizens.handle_bindings b
	JOIN citizens.profiles p ON p.account_id = b.account_id AND p.handle = b.handle
	JOIN citizens.accounts a ON a.id = b.account_id
	WHERE b.network = $1 AND a.email_verified_at IS NOT NULL AND `

func (p pgHandleStore) lookup(ctx context.Context, column, network, value string) (*handlePublicRecord, error) {
	var rec handlePublicRecord
	err := p.pool.QueryRow(ctx, handleLookupSQL+column+` = $2`, network, value).
		Scan(&rec.Handle, &rec.DisplayName, &rec.PublicEnabled, &rec.Address, &rec.OwnerPKH, &rec.Pubkey, &rec.Network, &rec.VerifiedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errHandleNotFound
	}
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

func (p pgHandleStore) LookupByHandle(ctx context.Context, network, handle string) (*handlePublicRecord, error) {
	return p.lookup(ctx, "b.handle", network, handle)
}

func (p pgHandleStore) LookupByOwner(ctx context.Context, network, ownerPKH string) (*handlePublicRecord, error) {
	return p.lookup(ctx, "b.owner_pkh", network, ownerPKH)
}
