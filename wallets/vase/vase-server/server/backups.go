package server

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"vase.givelotus.org/server/storage"
)

const maxBackupRequestSize int64 = 16384
const (
	defaultBackupGlobalRate   = 100.0
	defaultBackupGlobalBurst  = 200.0
	defaultBackupAccountRate  = 5.0
	defaultBackupAccountBurst = 20.0
)

// BackupProfile binds a route selector to an operator-validated immutable
// chain identity. The server must not derive this from request data.
type BackupProfile struct {
	ProfileID  string
	ChainID    string
	Genesis    string
	Checkpoint string
}

type BackupConfig struct {
	Store                     storage.BackupStore
	Auth                      BackupAuthorizer
	Profiles                  []BackupProfile
	Now                       func() time.Time
	Ready                     func(context.Context) error
	RotationServiceToken      string
	GlobalRate, GlobalBurst   float64
	AccountRate, AccountBurst float64
}

type BackupService struct {
	cfg            BackupConfig
	profiles       map[string]BackupProfile
	globalLimiter  *RateLimiter
	accountLimiter *RateLimiter
}

const fixtureUUID = "12345678-1234-4123-8123-123456789abc"

func ParseBackupProfiles(raw string) ([]BackupProfile, error) {
	var profiles []BackupProfile
	if len(raw) > 65536 || decodeStrictJSON([]byte(raw), &profiles) != nil {
		return nil, errors.New("invalid backup profiles configuration")
	}
	return profiles, nil
}

func NewBackupService(cfg BackupConfig) (*BackupService, error) {
	if cfg.Store == nil || cfg.Auth == nil || len(cfg.Profiles) == 0 || len(cfg.Profiles) > 64 {
		return nil, errors.New("invalid backup service configuration")
	}
	if cfg.RotationServiceToken != "" && (!validBearer(cfg.RotationServiceToken) || len(cfg.RotationServiceToken) < 32) {
		return nil, errors.New("invalid backup rotation service token")
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	cfg.Profiles = append([]BackupProfile{}, cfg.Profiles...)
	profiles := make(map[string]BackupProfile, len(cfg.Profiles))
	for _, p := range cfg.Profiles {
		if _, ok := profiles[p.ProfileID]; ok {
			return nil, errors.New("duplicate backup profile")
		}
		if scopeFor(p, fixtureUUID, fixtureUUID).Validate() != nil {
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
	return &BackupService{cfg: cfg, profiles: profiles, globalLimiter: NewRateLimiter(cfg.GlobalRate, cfg.GlobalBurst, cfg.Now), accountLimiter: NewRateLimiter(cfg.AccountRate, cfg.AccountBurst, cfg.Now)}, nil
}

func scopeFor(p BackupProfile, accountID, walletID string) storage.BackupScope {
	return storage.BackupScope{AccountID: accountID, WalletID: walletID, ProfileID: p.ProfileID, ChainID: p.ChainID, Genesis: p.Genesis, Checkpoint: p.Checkpoint}
}

func backupError(w http.ResponseWriter, status int, code string) {
	if status == http.StatusUnauthorized {
		w.Header().Set("WWW-Authenticate", "Bearer")
	}
	writeJSON(w, status, map[string]string{"error": code})
}

func (h *BackupService) authorize(w http.ResponseWriter, r *http.Request, scope string, mutating bool) (BackupClaims, bool) {
	token, ok := requestBearer(r)
	if !ok {
		backupError(w, http.StatusUnauthorized, "unauthorized")
		return BackupClaims{}, false
	}
	claims, err := h.cfg.Auth.Introspect(r.Context(), token)
	if errors.Is(err, ErrBackupUnauthorized) {
		backupError(w, http.StatusUnauthorized, "unauthorized")
		return BackupClaims{}, false
	}
	if err != nil {
		backupError(w, http.StatusServiceUnavailable, "account_authority_unavailable")
		return BackupClaims{}, false
	}
	now := h.cfg.Now()
	// Validate claims in addition to relying on the fresh online authority.
	// Scope-based identity never comes from the route/body.
	p := h.cfg.Profiles[0]
	if claims.Issuer != backupIssuer || claims.Audience != backupAudience || claims.CredentialEpoch <= 0 || claims.CredentialEpoch > storage.MaxBackupInteger ||
		!claims.ExpiresAt.After(now) || claims.ExpiresAt.After(now.Add(backupFreshness)) ||
		claims.AuthenticatedAt.IsZero() || claims.AuthenticatedAt.After(now) ||
		scopeFor(p, claims.Subject, fixtureUUID).Validate() != nil || claims.Credentials == nil || len(claims.Credentials) > 64 {
		backupError(w, http.StatusUnauthorized, "unauthorized")
		return BackupClaims{}, false
	}
	seenCredentials := map[string]bool{}
	for _, credential := range claims.Credentials {
		validKind := credential.Kind == string(storage.BackupWrapOpaque) || credential.Kind == string(storage.BackupWrapPRF)
		if !validKind || credential.Pending == nil || credential.KeyEpoch <= 0 || credential.KeyEpoch > storage.MaxBackupInteger || seenCredentials[credential.CredentialID] ||
			scopeFor(p, claims.Subject, credential.CredentialID).Validate() != nil || (*credential.Pending && credential.Kind != string(storage.BackupWrapOpaque)) {
			backupError(w, http.StatusUnauthorized, "unauthorized")
			return BackupClaims{}, false
		}
		seenCredentials[credential.CredentialID] = true
	}
	// Identity is derived exclusively from the verified assertion, never
	// forwarded headers. This is the post-introspection per-account budget;
	// the preauth process-wide gate separately bounds assertion requests.
	if allowed, retry := h.accountLimiter.Allow(claims.Subject); !allowed {
		writeBackupRateDenied(w, retry)
		return BackupClaims{}, false
	}
	found := false
	for _, s := range claims.Scopes {
		if s == scope {
			found = true
		}
	}
	if !found {
		backupError(w, http.StatusForbidden, "scope_required")
		return BackupClaims{}, false
	}
	if mutating && now.Sub(claims.AuthenticatedAt) > backupFreshness {
		backupError(w, http.StatusForbidden, "reauthentication_required")
		return BackupClaims{}, false
	}
	return claims, true
}

func (h *BackupService) resolveScope(w http.ResponseWriter, r *http.Request, claims BackupClaims) (storage.BackupScope, bool) {
	p, ok := h.profiles[r.PathValue("profile")]
	if !ok {
		backupError(w, http.StatusBadRequest, "unknown_backup_profile")
		return storage.BackupScope{}, false
	}
	scope := scopeFor(p, claims.Subject, r.PathValue("wallet"))
	if scope.Validate() != nil {
		backupError(w, http.StatusBadRequest, "invalid_wallet")
		return storage.BackupScope{}, false
	}
	return scope, true
}

type backupSummaryResponse struct {
	Scope           storage.BackupScope `json:"scope"`
	Revision        int64               `json:"revision"`
	CredentialEpoch int64               `json:"credentialEpoch"`
	Deleted         bool                `json:"deleted"`
}
type backupResponse struct {
	Scope           storage.BackupScope    `json:"scope"`
	Revision        int64                  `json:"revision"`
	CredentialEpoch int64                  `json:"credentialEpoch"`
	Envelope        storage.BackupEnvelope `json:"envelope"`
}

func (h *BackupService) list(w http.ResponseWriter, r *http.Request) {
	claims, ok := h.authorize(w, r, BackupReadScope, false)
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
		// Historical qualified profiles may not silently disappear. If config
		// no longer reconciles the immutable scope, fail closed pending review.
		p, ok := h.profiles[row.Scope.ProfileID]
		if !ok || scopeFor(p, claims.Subject, row.Scope.WalletID) != row.Scope {
			backupError(w, http.StatusServiceUnavailable, "backup_profile_unavailable")
			return
		}
		result = append(result, backupSummaryResponse{row.Scope, row.Revision, row.AuthEpoch, row.Deleted})
	}
	writeJSON(w, http.StatusOK, map[string]any{"backups": result})
}

func (h *BackupService) listProfiles(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.authorize(w, r, BackupReadScope, false); !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"profiles": h.cfg.Profiles})
}

func (h *BackupService) get(w http.ResponseWriter, r *http.Request) {
	claims, ok := h.authorize(w, r, BackupReadScope, false)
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
		writeJSON(w, http.StatusGone, backupSummaryResponse{scope, record.Revision, record.AuthEpoch, true})
		return
	}
	writeJSON(w, http.StatusOK, backupResponse{scope, record.Revision, record.AuthEpoch, record.Envelope})
}

type putBackupRequest struct {
	ExpectedRevision *int64                 `json:"expectedRevision"`
	Envelope         storage.BackupEnvelope `json:"envelope"`
	Consent          bool                   `json:"consent"`
}
type deleteBackupRequest struct {
	ExpectedRevision *int64 `json:"expectedRevision"`
	Confirm          bool   `json:"confirm"`
}

func (h *BackupService) put(w http.ResponseWriter, r *http.Request) {
	var input putBackupRequest
	if !decodeBackupBody(w, r, &input) {
		return
	}
	if input.ExpectedRevision == nil || !input.Consent || *input.ExpectedRevision < 0 || *input.ExpectedRevision >= storage.MaxBackupInteger {
		backupError(w, http.StatusBadRequest, "backup_consent_and_revision_required")
		return
	}
	if input.Envelope.Validate() != nil {
		backupError(w, http.StatusBadRequest, "invalid_backup_envelope")
		return
	}
	claims, ok := h.authorize(w, r, BackupWriteScope, true)
	if !ok {
		return
	}
	scope, ok := h.resolveScope(w, r, claims)
	if !ok {
		return
	}
	// Wrapper ownership and key epoch come from the live authority, not
	// from the caller. A proposed password-rotation credential may be eligible
	// before its registration becomes active, but must be explicitly listed
	// by the authority. Shape alone never qualifies a credential.
	hasActiveOpaque := false
	for _, wrap := range input.Envelope.Wraps {
		allowed := false
		for _, credential := range claims.Credentials {
			if string(wrap.Kind) == credential.Kind && wrap.CredentialID == credential.CredentialID && wrap.KeyEpoch == credential.KeyEpoch {
				allowed = true
				if wrap.Kind == storage.BackupWrapOpaque && !*credential.Pending {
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
	writeJSON(w, http.StatusOK, backupResponse{scope, record.Revision, record.AuthEpoch, record.Envelope})
}

func (h *BackupService) delete(w http.ResponseWriter, r *http.Request) {
	var input deleteBackupRequest
	if !decodeBackupBody(w, r, &input) {
		return
	}
	if input.ExpectedRevision == nil || !input.Confirm || *input.ExpectedRevision <= 0 || *input.ExpectedRevision >= storage.MaxBackupInteger {
		backupError(w, http.StatusBadRequest, "backup_delete_confirmation_and_revision_required")
		return
	}
	claims, ok := h.authorize(w, r, BackupDeleteScope, true)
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
	writeJSON(w, http.StatusOK, backupSummaryResponse{scope, record.Revision, record.AuthEpoch, true})
}

func writeBackupStorageError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, storage.ErrBackupNotFound):
		backupError(w, http.StatusNotFound, "backup_not_found")
	case errors.Is(err, storage.ErrBackupConflict):
		backupError(w, http.StatusConflict, "backup_revision_conflict")
	case errors.Is(err, storage.ErrBackupEpoch):
		backupError(w, http.StatusConflict, "backup_epoch_conflict")
	case errors.Is(err, storage.ErrBackupRotation):
		backupError(w, http.StatusConflict, "backup_rotation_pending")
	case errors.Is(err, storage.ErrBackupQuota):
		backupError(w, http.StatusConflict, "backup_quota_exceeded")
	default:
		backupError(w, http.StatusServiceUnavailable, "backup_unavailable")
	}
}

// Invalid write envelopes are distinguished from malformed persisted records.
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
	if decodeStrictJSON(body, target) != nil {
		backupError(w, http.StatusBadRequest, "invalid_backup_request")
		return false
	}
	return true
}

// The decoder rejects duplicate keys (including case-folded duplicates) before
// decoding known fields. This keeps the contract unambiguous to other clients.
func decodeStrictJSON(body []byte, target any) error {
	d := json.NewDecoder(bytes.NewReader(body))
	if err := checkJSONValue(d, 0); err != nil {
		return err
	}
	if _, err := d.Token(); err != io.EOF {
		return errors.New("trailing JSON")
	}
	d = json.NewDecoder(bytes.NewReader(body))
	d.DisallowUnknownFields()
	return d.Decode(target)
}

func checkJSONValue(d *json.Decoder, depth int) error {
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
				if err := checkJSONValue(d, depth+1); err != nil {
					return err
				}
			}
		case '[':
			for d.More() {
				if err := checkJSONValue(d, depth+1); err != nil {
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

func (h *BackupService) rotationAuthorized(w http.ResponseWriter, r *http.Request) bool {
	token, ok := requestBearer(r)
	if !ok || subtle.ConstantTimeCompare([]byte(token), []byte(h.cfg.RotationServiceToken)) != 1 {
		backupError(w, http.StatusUnauthorized, "unauthorized")
		return false
	}
	return true
}
func (h *BackupService) checkRotation(w http.ResponseWriter, r *http.Request) {
	if !h.rotationAuthorized(w, r) {
		return
	}
	var rotation storage.BackupRotation
	if !decodeBackupBody(w, r, &rotation) {
		return
	}
	if rotation.Validate() != nil {
		backupError(w, http.StatusBadRequest, "invalid_rotation")
		return
	}
	ready, err := h.cfg.Store.CheckRotation(r.Context(), rotation)
	if err != nil {
		writeBackupStorageError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ready": ready})
}
func (h *BackupService) cancelRotation(w http.ResponseWriter, r *http.Request) {
	if !h.rotationAuthorized(w, r) {
		return
	}
	var rotation storage.BackupRotation
	if !decodeBackupBody(w, r, &rotation) {
		return
	}
	if rotation.Validate() != nil {
		backupError(w, http.StatusBadRequest, "invalid_rotation")
		return
	}
	if err := h.cfg.Store.CancelRotation(r.Context(), rotation); err != nil {
		writeBackupStorageError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"cancelled": true})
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
func (h *BackupService) preauthBudget(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if allowed, retry := h.globalLimiter.Allow("backup-global"); !allowed {
			writeBackupRateDenied(w, retry)
			return
		}
		next.ServeHTTP(w, r)
	})
}
func (h *BackupService) register(mux *http.ServeMux) {
	mux.Handle("GET /api/v1/backups", h.preauthBudget(backupDeadline(h.list)))
	mux.Handle("GET /api/v1/backup-profiles", h.preauthBudget(backupDeadline(h.listProfiles)))
	mux.Handle("GET /api/v1/backups/{profile}/{wallet}", h.preauthBudget(backupDeadline(h.get)))
	mux.Handle("PUT /api/v1/backups/{profile}/{wallet}", h.preauthBudget(backupDeadline(h.put)))
	mux.Handle("DELETE /api/v1/backups/{profile}/{wallet}", h.preauthBudget(backupDeadline(h.delete)))
	if h.cfg.RotationServiceToken != "" {
		mux.Handle("POST /api/internal/credential-rotation/check", backupDeadline(h.checkRotation))
		mux.Handle("POST /api/internal/credential-rotation/cancel", backupDeadline(h.cancelRotation))
	}
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if h.cfg.Ready != nil && h.cfg.Ready(ctx) != nil {
			backupError(w, http.StatusServiceUnavailable, "backup_unavailable")
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
}
