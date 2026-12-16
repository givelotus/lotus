package main

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	maxBackupRequestSize      int64 = 512 * 1024
	defaultBackupGlobalRate         = 100.0
	defaultBackupGlobalBurst        = 200.0
	defaultBackupAccountRate        = 5.0
	defaultBackupAccountBurst       = 20.0
	backupFixtureUUID               = "12345678-1234-4123-8123-123456789abc"
	backupBucketIdleTTL             = 10 * time.Minute
	backupCleanupInterval           = 2 * time.Minute
	maxBackupTrackedBuckets         = 65536
)

type backupTokenBucket struct {
	tokens   float64
	lastSeen time.Time
}

type backupRateLimiter struct {
	rate  float64
	burst float64
	now   func() time.Time

	mu          sync.Mutex
	buckets     map[string]*backupTokenBucket
	lastCleanup time.Time
}

func newBackupRateLimiter(rate, burst float64, now func() time.Time) *backupRateLimiter {
	if now == nil {
		now = time.Now
	}
	if rate <= 0 {
		rate = 10
	}
	if burst < 1 {
		burst = 1
	}
	return &backupRateLimiter{
		rate:        rate,
		burst:       burst,
		now:         now,
		buckets:     make(map[string]*backupTokenBucket),
		lastCleanup: now(),
	}
}

func (rl *backupRateLimiter) Allow(key string) (bool, time.Duration) {
	now := rl.now()
	rl.mu.Lock()
	defer rl.mu.Unlock()

	if now.Sub(rl.lastCleanup) >= backupCleanupInterval {
		rl.evictStaleLocked(now)
	}

	b, ok := rl.buckets[key]
	if !ok {
		if len(rl.buckets) >= maxBackupTrackedBuckets {
			rl.evictStaleLocked(now)
			if len(rl.buckets) >= maxBackupTrackedBuckets {
				for k := range rl.buckets {
					delete(rl.buckets, k)
					break
				}
			}
		}
		b = &backupTokenBucket{tokens: rl.burst, lastSeen: now}
		rl.buckets[key] = b
	} else {
		elapsed := now.Sub(b.lastSeen).Seconds()
		if elapsed > 0 {
			b.tokens = math.Min(rl.burst, b.tokens+elapsed*rl.rate)
		}
		b.lastSeen = now
	}

	if b.tokens >= 1.0 {
		b.tokens -= 1.0
		return true, 0
	}
	needed := 1.0 - b.tokens
	retrySeconds := needed / rl.rate
	retryAfter := time.Duration(math.Ceil(retrySeconds * float64(time.Second)))
	if retryAfter < time.Second {
		retryAfter = time.Second
	}
	return false, retryAfter
}

func (rl *backupRateLimiter) evictStaleLocked(now time.Time) {
	for key, b := range rl.buckets {
		if now.Sub(b.lastSeen) > backupBucketIdleTTL {
			delete(rl.buckets, key)
		}
	}
	rl.lastCleanup = now
}

// backupProfile binds a route selector to the scope its backups are stored
// under. A backup holds an encrypted wallet seed and its unlock wrappers,
// which are valid on any chain of a network, so a profile is normally bound
// to the network: its ProfileID and ChainID (the network's signing domain),
// with Genesis and Checkpoint all zeros. A reset of that network then needs
// no change here. Profiles that name one chain instance in Genesis and
// Checkpoint remain supported so that backups stored under them stay
// readable; they are not how new backups are made.
type backupProfile struct {
	ProfileID  string
	ChainID    string
	Genesis    string
	Checkpoint string
}

type backupServiceConfig struct {
	Store                     backupStore
	Auth                      backupAuthorizer
	Profiles                  []backupProfile
	Now                       func() time.Time
	Ready                     func(context.Context) error
	RotationServiceToken      string
	GlobalRate, GlobalBurst   float64
	AccountRate, AccountBurst float64
}

type backupService struct {
	cfg            backupServiceConfig
	profiles       map[string]backupProfile
	globalLimiter  *backupRateLimiter
	accountLimiter *backupRateLimiter
}

const backupAnyChain = "0000000000000000000000000000000000000000000000000000000000000000"

// defaultBackupProfiles returns the built-in network-bound backup profiles for
// Lotus testnet and mainnet (matching docs/lotus/network-profiles/v1.json) so
// encrypted wallet backups work out of the box without an external env override.
func defaultBackupProfiles() []backupProfile {
	return []backupProfile{
		{
			ProfileID:  "lotus-testnet",
			ChainID:    "351f977dc036298ecd5e3fd985695a29ecf5e0f8ddf8a8b41007f4b51367f806",
			Genesis:    backupAnyChain,
			Checkpoint: backupAnyChain,
		},
		{
			ProfileID:  "lotus-mainnet",
			ChainID:    "36df495b8bf7cd48ed5a3edc73f94ecfc83ac88aa3132d25e2728695ba424aab",
			Genesis:    backupAnyChain,
			Checkpoint: backupAnyChain,
		},
		{
			ProfileID:  "lotus-public-testnet-2",
			ChainID:    "5f5e904cc5dfab62a8b62ee22551bca02e47a6d92d0de1f73c150e906bc3851b",
			Genesis:    "73385671f9a3af0b0f7d2d31b8756ab5359f533f6ce1204840577b8400000000",
			Checkpoint: "a84e97d8699152d7f6e785b81a3b52df5fe7178cdc50ce62002e782bca060000",
		},
	}
}

func parseBackupProfiles(raw string) ([]backupProfile, error) {
	if strings.TrimSpace(raw) == "" {
		return defaultBackupProfiles(), nil
	}
	var profiles []backupProfile
	if len(raw) > 65536 || decodeStrictBackupJSON([]byte(raw), &profiles) != nil {
		return nil, errors.New("invalid backup profiles configuration")
	}
	return profiles, nil
}

func newBackupService(cfg backupServiceConfig) (*backupService, error) {
	if cfg.Store == nil || cfg.Auth == nil || len(cfg.Profiles) == 0 || len(cfg.Profiles) > 64 {
		return nil, errors.New("invalid backup service configuration")
	}
	if cfg.RotationServiceToken != "" && (!validBackupBearer(cfg.RotationServiceToken) || len(cfg.RotationServiceToken) < 32) {
		return nil, errors.New("invalid backup rotation service token")
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	cfg.Profiles = append([]backupProfile{}, cfg.Profiles...)
	profiles := make(map[string]backupProfile, len(cfg.Profiles))
	for _, p := range cfg.Profiles {
		if _, ok := profiles[p.ProfileID]; ok {
			return nil, errors.New("duplicate backup profile")
		}
		if backupScopeFor(p, backupFixtureUUID, backupFixtureUUID).validate() != nil {
			return nil, errors.New("invalid configured backup profile")
		}
		profiles[p.ProfileID] = p
	}
	sort.Slice(cfg.Profiles, func(i, j int) bool { return cfg.Profiles[i].ProfileID < cfg.Profiles[j].ProfileID })
	if cfg.GlobalRate <= 0 {
		cfg.GlobalRate = defaultBackupGlobalRate
	}
	if cfg.GlobalBurst <= 0 {
		cfg.GlobalBurst = defaultBackupGlobalBurst
	}
	if cfg.AccountRate <= 0 {
		cfg.AccountRate = defaultBackupAccountRate
	}
	if cfg.AccountBurst <= 0 {
		cfg.AccountBurst = defaultBackupAccountBurst
	}
	return &backupService{
		cfg:            cfg,
		profiles:       profiles,
		globalLimiter:  newBackupRateLimiter(cfg.GlobalRate, cfg.GlobalBurst, cfg.Now),
		accountLimiter: newBackupRateLimiter(cfg.AccountRate, cfg.AccountBurst, cfg.Now),
	}, nil
}

// backupDatabaseConfigFromEnvironment resolves VASE_BACKUP_DATABASE_URL (or
// legacy VASE_BACKUP_DB_STRING), falling back to DATABASE_URL when unset.
func backupDatabaseConfigFromEnvironment() (*pgxpool.Config, bool, error) {
	if raw := strings.TrimSpace(os.Getenv("VASE_BACKUP_DATABASE_URL")); raw != "" {
		cfg, err := pgxpool.ParseConfig(raw)
		if err != nil {
			return nil, false, errors.New("invalid VASE_BACKUP_DATABASE_URL configuration")
		}
		return cfg, true, nil
	}
	if raw := strings.TrimSpace(os.Getenv("VASE_BACKUP_DB_STRING")); raw != "" {
		cfg, err := pgxpool.ParseConfig(raw)
		if err != nil {
			return nil, false, errors.New("invalid VASE_BACKUP_DB_STRING configuration")
		}
		return cfg, true, nil
	}
	cfg, err := databaseConfigFromEnvironment()
	if err != nil {
		return nil, false, err
	}
	return cfg, false, nil
}

// backupServiceFromEnvironment initializes the encrypted Vase backup service.
// When an in-process Citizens authority is provided, encrypted wallet backups
// are always enabled by default (unless VASE_ENABLE_BACKUPS=false is set
// explicitly). Standalone backup mode still requires VASE_ENABLE_BACKUPS=true.
// When VASE_BACKUP_DATABASE_URL is unset, it shares the main Citizens
// PostgreSQL pool cleanly, and when VASE_BACKUP_PROFILES_JSON is unset, it
// uses the built-in network-bound Lotus testnet/mainnet profiles.
func backupServiceFromEnvironment(ctx context.Context, sharedPool *pgxpool.Pool, authority *signup) (*backupService, func(), error) {
	enableRaw := strings.ToLower(strings.TrimSpace(os.Getenv("VASE_ENABLE_BACKUPS")))
	if enableRaw == "false" || (authority == nil && enableRaw != "true") {
		return nil, func() {}, nil
	}

	pool := sharedPool
	cleanup := func() {}
	if cfg, separate, err := backupDatabaseConfigFromEnvironment(); err != nil {
		return nil, nil, err
	} else if separate || pool == nil {
		startup, cancel := context.WithTimeout(ctx, 5*time.Second)
		dedicated, err := pgxpool.NewWithConfig(startup, cfg)
		cancel()
		if err != nil {
			return nil, nil, errors.New("could not initialize the backup PostgreSQL pool")
		}
		pool = dedicated
		cleanup = dedicated.Close
	}

	store := newPostgresBackupStore(pool)
	probe, cancel := context.WithTimeout(ctx, 5*time.Second)
	err := store.Ready(probe)
	cancel()
	if err != nil {
		cleanup()
		return nil, nil, err
	}

	profiles, err := parseBackupProfiles(os.Getenv("VASE_BACKUP_PROFILES_JSON"))
	if err != nil {
		cleanup()
		return nil, nil, err
	}

	var auth backupAuthorizer
	if introspectURL := strings.TrimSpace(os.Getenv("VASE_ACCOUNT_AUTH_INTROSPECT_URL")); introspectURL != "" {
		auth, err = newHTTPBackupAuthorizer(
			introspectURL,
			os.Getenv("VASE_ACCOUNT_AUTH_SERVICE_TOKEN"),
			os.Getenv("VASE_ACCOUNT_AUTH_CA_FILE"),
		)
		if err != nil {
			cleanup()
			return nil, nil, err
		}
	} else if authority != nil {
		auth = &localBackupAuthorizer{authority: authority}
	} else {
		cleanup()
		return nil, nil, errors.New("backup account authority configuration required")
	}

	rotationToken := os.Getenv("VASE_ROTATION_SERVICE_TOKEN")
	if rotationToken == "" && authority == nil {
		cleanup()
		return nil, nil, errors.New("wallet backup credential rotation service token required")
	}

	svc, err := newBackupService(backupServiceConfig{
		Store:                store,
		Auth:                 auth,
		Profiles:             profiles,
		Ready:                store.Ready,
		RotationServiceToken: rotationToken,
	})
	if err != nil {
		cleanup()
		return nil, nil, err
	}
	return svc, cleanup, nil
}

func backupScopeFor(p backupProfile, accountID, walletID string) backupScope {
	return backupScope{
		AccountID:  accountID,
		WalletID:   walletID,
		ProfileID:  p.ProfileID,
		ChainID:    p.ChainID,
		Genesis:    p.Genesis,
		Checkpoint: p.Checkpoint,
	}
}

func writeBackupJSON(w http.ResponseWriter, status int, value any) {
	body, err := json.Marshal(value)
	if err != nil {
		http.Error(w, "unable to encode response", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

func backupError(w http.ResponseWriter, status int, code string) {
	if status == http.StatusUnauthorized {
		w.Header().Set("WWW-Authenticate", "Bearer")
	}
	writeBackupJSON(w, status, map[string]string{"error": code})
}

func (h *backupService) authorize(w http.ResponseWriter, r *http.Request, scope string, mutating bool) (backupClaims, bool) {
	token, ok := requestBackupBearer(r)
	if !ok {
		backupError(w, http.StatusUnauthorized, "unauthorized")
		return backupClaims{}, false
	}
	claims, err := h.cfg.Auth.Introspect(r.Context(), token)
	if errors.Is(err, errBackupUnauthorized) {
		backupError(w, http.StatusUnauthorized, "unauthorized")
		return backupClaims{}, false
	}
	if err != nil {
		backupError(w, http.StatusServiceUnavailable, "account_authority_unavailable")
		return backupClaims{}, false
	}
	now := h.cfg.Now()
	p := h.cfg.Profiles[0]
	if claims.Issuer != backupIssuer || claims.Audience != backupAudience ||
		claims.CredentialEpoch <= 0 || claims.CredentialEpoch > maxBackupInteger ||
		!claims.ExpiresAt.After(now) || claims.ExpiresAt.After(now.Add(backupFreshness)) ||
		claims.AuthenticatedAt.IsZero() || claims.AuthenticatedAt.After(now) ||
		backupScopeFor(p, claims.Subject, backupFixtureUUID).validate() != nil ||
		claims.Credentials == nil || len(claims.Credentials) > 64 {
		backupError(w, http.StatusUnauthorized, "unauthorized")
		return backupClaims{}, false
	}
	seenCredentials := map[string]bool{}
	for _, credential := range claims.Credentials {
		validKind := credential.Kind == string(backupWrapOpaque) || credential.Kind == string(backupWrapPRF)
		if !validKind || credential.Pending == nil || credential.KeyEpoch <= 0 ||
			credential.KeyEpoch > maxBackupInteger || seenCredentials[credential.CredentialID] ||
			backupScopeFor(p, claims.Subject, credential.CredentialID).validate() != nil ||
			(*credential.Pending && credential.Kind != string(backupWrapOpaque)) {
			backupError(w, http.StatusUnauthorized, "unauthorized")
			return backupClaims{}, false
		}
		seenCredentials[credential.CredentialID] = true
	}
	if allowed, retry := h.accountLimiter.Allow(claims.Subject); !allowed {
		writeBackupRateDenied(w, retry)
		return backupClaims{}, false
	}
	found := false
	for _, s := range claims.Scopes {
		if s == scope {
			found = true
		}
	}
	if !found {
		backupError(w, http.StatusForbidden, "scope_required")
		return backupClaims{}, false
	}
	if mutating && now.Sub(claims.AuthenticatedAt) > backupFreshness {
		backupError(w, http.StatusForbidden, "reauthentication_required")
		return backupClaims{}, false
	}
	return claims, true
}

func (h *backupService) resolveScope(w http.ResponseWriter, r *http.Request, claims backupClaims) (backupScope, bool) {
	p, ok := h.profiles[r.PathValue("profile")]
	if !ok {
		backupError(w, http.StatusBadRequest, "unknown_backup_profile")
		return backupScope{}, false
	}
	scope := backupScopeFor(p, claims.Subject, r.PathValue("wallet"))
	if scope.validate() != nil {
		backupError(w, http.StatusBadRequest, "invalid_wallet")
		return backupScope{}, false
	}
	return scope, true
}

type backupSummaryResponse struct {
	Scope           backupScope `json:"scope"`
	Revision        int64       `json:"revision"`
	CredentialEpoch int64       `json:"credentialEpoch"`
	Deleted         bool        `json:"deleted"`
}

type backupResponse struct {
	Scope           backupScope    `json:"scope"`
	Revision        int64          `json:"revision"`
	CredentialEpoch int64          `json:"credentialEpoch"`
	Envelope        backupEnvelope `json:"envelope"`
}

func (h *backupService) list(w http.ResponseWriter, r *http.Request) {
	claims, ok := h.authorize(w, r, backupReadScope, false)
	if !ok {
		return
	}
	rows, err := h.cfg.Store.ListBackups(r.Context(), claims.Subject)
	if err != nil {
		writeBackupStorageError(w, err)
		return
	}
	result := []backupSummaryResponse{}
	for _, row := range rows {
		p, ok := h.profiles[row.Scope.ProfileID]
		if !ok || backupScopeFor(p, claims.Subject, row.Scope.WalletID) != row.Scope {
			backupError(w, http.StatusServiceUnavailable, "backup_profile_unavailable")
			return
		}
		result = append(result, backupSummaryResponse{row.Scope, row.Revision, row.AuthEpoch, row.Deleted})
	}
	writeBackupJSON(w, http.StatusOK, map[string]any{"backups": result})
}

func (h *backupService) listProfiles(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.authorize(w, r, backupReadScope, false); !ok {
		return
	}
	writeBackupJSON(w, http.StatusOK, map[string]any{"profiles": h.cfg.Profiles})
}

func (h *backupService) get(w http.ResponseWriter, r *http.Request) {
	claims, ok := h.authorize(w, r, backupReadScope, false)
	if !ok {
		return
	}
	scope, ok := h.resolveScope(w, r, claims)
	if !ok {
		return
	}
	record, err := h.cfg.Store.GetBackup(r.Context(), scope)
	if err != nil {
		writeBackupStorageError(w, err)
		return
	}
	if record.Deleted {
		writeBackupJSON(w, http.StatusGone, backupSummaryResponse{scope, record.Revision, record.AuthEpoch, true})
		return
	}
	writeBackupJSON(w, http.StatusOK, backupResponse{scope, record.Revision, record.AuthEpoch, record.Envelope})
}

type putBackupRequest struct {
	ExpectedRevision *int64         `json:"expectedRevision"`
	Envelope         backupEnvelope `json:"envelope"`
	Consent          bool           `json:"consent"`
}

type deleteBackupRequest struct {
	ExpectedRevision *int64 `json:"expectedRevision"`
	Confirm          bool   `json:"confirm"`
}

func (h *backupService) put(w http.ResponseWriter, r *http.Request) {
	var input putBackupRequest
	if !decodeBackupBody(w, r, &input) {
		return
	}
	if input.ExpectedRevision == nil || !input.Consent || *input.ExpectedRevision < 0 || *input.ExpectedRevision >= maxBackupInteger {
		backupError(w, http.StatusBadRequest, "backup_consent_and_revision_required")
		return
	}
	if input.Envelope.validate() != nil {
		backupError(w, http.StatusBadRequest, "invalid_backup_envelope")
		return
	}
	claims, ok := h.authorize(w, r, backupWriteScope, true)
	if !ok {
		return
	}
	scope, ok := h.resolveScope(w, r, claims)
	if !ok {
		return
	}
	hasActiveOpaque := false
	for _, wrap := range input.Envelope.Wraps {
		allowed := false
		for _, credential := range claims.Credentials {
			if string(wrap.Kind) == credential.Kind && wrap.CredentialID == credential.CredentialID && wrap.KeyEpoch == credential.KeyEpoch {
				allowed = true
				if wrap.Kind == backupWrapOpaque && !*credential.Pending {
					hasActiveOpaque = true
				}
				break
			}
		}
		if !allowed {
			backupError(w, http.StatusBadRequest, "invalid_backup_envelope")
			return
		}
	}
	if !hasActiveOpaque {
		backupError(w, http.StatusBadRequest, "active_opaque_wrap_required")
		return
	}
	record, err := h.cfg.Store.CompareAndSwapBackup(r.Context(), scope, *input.ExpectedRevision, claims.CredentialEpoch, input.Envelope)
	if err != nil {
		writeBackupStorageError(w, err)
		return
	}
	writeBackupJSON(w, http.StatusOK, backupResponse{scope, record.Revision, record.AuthEpoch, record.Envelope})
}

func (h *backupService) delete(w http.ResponseWriter, r *http.Request) {
	var input deleteBackupRequest
	if !decodeBackupBody(w, r, &input) {
		return
	}
	if input.ExpectedRevision == nil || !input.Confirm || *input.ExpectedRevision <= 0 || *input.ExpectedRevision >= maxBackupInteger {
		backupError(w, http.StatusBadRequest, "backup_delete_confirmation_and_revision_required")
		return
	}
	claims, ok := h.authorize(w, r, backupDeleteScope, true)
	if !ok {
		return
	}
	scope, ok := h.resolveScope(w, r, claims)
	if !ok {
		return
	}
	record, err := h.cfg.Store.DeleteBackup(r.Context(), scope, *input.ExpectedRevision, claims.CredentialEpoch)
	if err != nil {
		writeBackupStorageError(w, err)
		return
	}
	writeBackupJSON(w, http.StatusOK, backupSummaryResponse{scope, record.Revision, record.AuthEpoch, true})
}

func writeBackupStorageError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errBackupNotFound):
		backupError(w, http.StatusNotFound, "backup_not_found")
	case errors.Is(err, errBackupConflict):
		backupError(w, http.StatusConflict, "backup_revision_conflict")
	case errors.Is(err, errBackupEpoch):
		backupError(w, http.StatusConflict, "backup_epoch_conflict")
	case errors.Is(err, errBackupRotation):
		backupError(w, http.StatusConflict, "backup_rotation_pending")
	case errors.Is(err, errBackupQuota):
		backupError(w, http.StatusConflict, "backup_quota_exceeded")
	default:
		backupError(w, http.StatusServiceUnavailable, "backup_unavailable")
	}
}

func decodeBackupBody(w http.ResponseWriter, r *http.Request, target any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxBackupRequestSize)
	body, err := io.ReadAll(r.Body)
	if err != nil {
		var limit *http.MaxBytesError
		if errors.As(err, &limit) {
			backupError(w, http.StatusRequestEntityTooLarge, "backup_body_too_large")
		} else {
			backupError(w, http.StatusBadRequest, "invalid_backup_request")
		}
		return false
	}
	if decodeStrictBackupJSON(body, target) != nil {
		backupError(w, http.StatusBadRequest, "invalid_backup_request")
		return false
	}
	return true
}

// decodeStrictBackupJSON rejects duplicate keys (including case-folded duplicates)
// and unknown fields so the backup wire contract remains unambiguous.
func decodeStrictBackupJSON(body []byte, target any) error {
	d := json.NewDecoder(bytes.NewReader(body))
	if err := checkBackupJSONValue(d, 0); err != nil {
		return err
	}
	if _, err := d.Token(); err != io.EOF {
		return errors.New("trailing JSON")
	}
	d = json.NewDecoder(bytes.NewReader(body))
	d.DisallowUnknownFields()
	return d.Decode(target)
}

func checkBackupJSONValue(d *json.Decoder, depth int) error {
	if depth > 8 {
		return errors.New("JSON nesting limit")
	}
	token, err := d.Token()
	if err != nil {
		return err
	}
	if delimiter, ok := token.(json.Delim); ok {
		switch delimiter {
		case '{':
			keys := map[string]bool{}
			for d.More() {
				key, err := d.Token()
				if err != nil {
					return err
				}
				str, ok := key.(string)
				if !ok {
					return errors.New("bad JSON key")
				}
				str = strings.ToLower(str)
				if keys[str] {
					return errors.New("duplicate JSON key")
				}
				keys[str] = true
				if err := checkBackupJSONValue(d, depth+1); err != nil {
					return err
				}
			}
		case '[':
			for d.More() {
				if err := checkBackupJSONValue(d, depth+1); err != nil {
					return err
				}
			}
		default:
			return errors.New("unexpected JSON delimiter")
		}
		_, err = d.Token()
	}
	return err
}

func (h *backupService) rotationAuthorized(w http.ResponseWriter, r *http.Request) bool {
	token, ok := requestBackupBearer(r)
	if !ok || subtle.ConstantTimeCompare([]byte(token), []byte(h.cfg.RotationServiceToken)) != 1 {
		backupError(w, http.StatusUnauthorized, "unauthorized")
		return false
	}
	return true
}

func (h *backupService) checkRotation(w http.ResponseWriter, r *http.Request) {
	if !h.rotationAuthorized(w, r) {
		return
	}
	var rotation backupRotation
	if !decodeBackupBody(w, r, &rotation) {
		return
	}
	if rotation.validate() != nil {
		backupError(w, http.StatusBadRequest, "invalid_rotation")
		return
	}
	ready, err := h.cfg.Store.CheckRotation(r.Context(), rotation)
	if err != nil {
		writeBackupStorageError(w, err)
		return
	}
	writeBackupJSON(w, http.StatusOK, map[string]bool{"ready": ready})
}

func (h *backupService) cancelRotation(w http.ResponseWriter, r *http.Request) {
	if !h.rotationAuthorized(w, r) {
		return
	}
	var rotation backupRotation
	if !decodeBackupBody(w, r, &rotation) {
		return
	}
	if rotation.validate() != nil {
		backupError(w, http.StatusBadRequest, "invalid_rotation")
		return
	}
	if err := h.cfg.Store.CancelRotation(r.Context(), rotation); err != nil {
		writeBackupStorageError(w, err)
		return
	}
	writeBackupJSON(w, http.StatusOK, map[string]bool{"cancelled": true})
}

func backupDeadline(next http.HandlerFunc) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
		defer cancel()
		next(w, r.WithContext(ctx))
	})
}

func writeBackupRateDenied(w http.ResponseWriter, retry time.Duration) {
	seconds := int(math.Ceil(retry.Seconds()))
	if seconds < 1 {
		seconds = 1
	}
	w.Header().Set("Retry-After", strconv.Itoa(seconds))
	backupError(w, http.StatusTooManyRequests, "backup_rate_limited")
}

func (h *backupService) preauthBudget(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if allowed, retry := h.globalLimiter.Allow("backup-global"); !allowed {
			writeBackupRateDenied(w, retry)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// register mounts the Vase encrypted backup API routes on mux.
func (h *backupService) register(mux *http.ServeMux) {
	mux.Handle("GET /api/v1/backups", h.preauthBudget(backupDeadline(h.list)))
	mux.Handle("GET /api/v1/backup-profiles", h.preauthBudget(backupDeadline(h.listProfiles)))
	mux.Handle("GET /api/v1/backups/{profile}/{wallet}", h.preauthBudget(backupDeadline(h.get)))
	mux.Handle("PUT /api/v1/backups/{profile}/{wallet}", h.preauthBudget(backupDeadline(h.put)))
	mux.Handle("DELETE /api/v1/backups/{profile}/{wallet}", h.preauthBudget(backupDeadline(h.delete)))
	h.registerInternalRotation(mux)
}

func (h *backupService) registerInternalRotation(mux *http.ServeMux) {
	if h.cfg.RotationServiceToken != "" {
		mux.Handle("POST /api/internal/credential-rotation/check", backupDeadline(h.checkRotation))
		mux.Handle("POST /api/internal/credential-rotation/cancel", backupDeadline(h.cancelRotation))
	}
}
