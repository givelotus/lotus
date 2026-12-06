package storage

import (
	"context"
	"errors"
	"reflect"
	"regexp"
	"sort"
	"sync"
)

const (
	// BackupFormatVersion identifies the candidate storage representation, not a
	// public protocol or proof that the client encrypted its seed correctly.
	BackupFormatVersion = 1
	maxBackupWraps      = 16
	// MaxBackupInteger keeps versions and epochs exactly representable by browser clients.
	MaxBackupInteger int64 = 1<<53 - 1
	// MaxBackupsPerAccount bounds metadata and ciphertext storage, including tombstones.
	MaxBackupsPerAccount = 128
)

var (
	ErrInvalidBackup  = errors.New("invalid wallet backup")
	ErrBackupNotFound = errors.New("wallet backup not found")
	ErrBackupConflict = errors.New("wallet backup revision changed")
	ErrBackupEpoch    = errors.New("wallet backup credential epoch is stale")
	ErrBackupQuota    = errors.New("wallet backup limit reached")
	ErrBackupRotation = errors.New("wallet backup credential rotation fenced")

	uuidPattern    = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	digestPattern  = regexp.MustCompile(`^[0-9a-f]{64}$`)
	profilePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,127}$`)
)

// BackupScope is an immutable account and wallet identity scoped to a chain.
// An eventual service must derive AccountID from a verified, audience-scoped
// account assertion and resolve the profile binding against its trusted
// registry, never take these authority fields directly from a request body.
// Storage does not authenticate accounts or qualify profiles on its own.
type BackupScope struct {
	AccountID  string
	WalletID   string
	ProfileID  string
	ChainID    string
	Genesis    string
	Checkpoint string
}

func validUUID(id string) bool {
	return uuidPattern.MatchString(id) && id != "00000000-0000-0000-0000-000000000000"
}

func (s BackupScope) Validate() error { return s.validate() }

func (s BackupScope) validate() error {
	if !validUUID(s.AccountID) || !validUUID(s.WalletID) ||
		!profilePattern.MatchString(s.ProfileID) || !digestPattern.MatchString(s.ChainID) ||
		!digestPattern.MatchString(s.Genesis) || !digestPattern.MatchString(s.Checkpoint) {
		return ErrInvalidBackup
	}
	return nil
}

type BackupWrapKind string

const (
	BackupWrapOpaque BackupWrapKind = "opaque-export"
	BackupWrapPRF    BackupWrapKind = "webauthn-prf"
)

// BackupWrap contains an independently encrypted 32-byte data encryption key,
// never an OPAQUE export key, authenticator secret, raw DEK, or private key.
// CredentialID is an opaque account-service identifier, not an email or raw
// WebAuthn credential. The nonce and ciphertext lengths are those of
// AES-256-GCM over a 32-byte plaintext with a 128-bit tag.
type BackupWrap struct {
	Kind         BackupWrapKind
	CredentialID string
	KeyEpoch     int64
	Salt         []byte
	Nonce        []byte
	Ciphertext   []byte
}

// BackupEnvelope is the minimum typed ciphertext representation of one seed
// and its independent unlock wrappers. It deliberately provides no plaintext,
// arbitrary metadata or key fields. Size/shape checks cannot prove encryption;
// client cryptography and authenticated binding must be reviewed separately.
type BackupEnvelope struct {
	Version        int
	SeedNonce      []byte
	SeedCiphertext []byte
	Wraps          []BackupWrap
}

func (e BackupEnvelope) Validate() error { return e.validate() }

func (e BackupEnvelope) validate() error {
	if e.Version != BackupFormatVersion || len(e.SeedNonce) != 12 ||
		len(e.SeedCiphertext) != 48 || len(e.Wraps) < 1 || len(e.Wraps) > maxBackupWraps {
		return ErrInvalidBackup
	}
	seen := make(map[string]bool, len(e.Wraps))
	hasOpaque := false
	for _, w := range e.Wraps {
		if (w.Kind != BackupWrapOpaque && w.Kind != BackupWrapPRF) ||
			!validUUID(w.CredentialID) || w.KeyEpoch <= 0 || w.KeyEpoch > MaxBackupInteger ||
			len(w.Salt) != 32 || len(w.Nonce) != 12 || len(w.Ciphertext) != 48 ||
			seen[w.CredentialID] {
			return ErrInvalidBackup
		}
		seen[w.CredentialID] = true
		hasOpaque = hasOpaque || w.Kind == BackupWrapOpaque
	}
	// Initially only OPAQUE-enrolled backup is supported; a passkey-only
	// account may authenticate but must not silently discard recovery.
	if !hasOpaque {
		return ErrInvalidBackup
	}
	return nil
}

func cloneBackupEnvelope(e BackupEnvelope) BackupEnvelope {
	e.SeedNonce = append([]byte(nil), e.SeedNonce...)
	e.SeedCiphertext = append([]byte(nil), e.SeedCiphertext...)
	e.Wraps = append([]BackupWrap(nil), e.Wraps...)
	for i := range e.Wraps {
		w := &e.Wraps[i]
		w.Salt = append([]byte(nil), w.Salt...)
		w.Nonce = append([]byte(nil), w.Nonce...)
		w.Ciphertext = append([]byte(nil), w.Ciphertext...)
	}
	return e
}

// BackupRecord is a snapshot. Revision is assigned by storage and starts at 1.
// AuthEpoch records the authority-verified epoch at the last accepted write.
// A lower epoch can never overwrite a newer accepted record. The eventual
// authenticated service must additionally check the *current* account epoch
// and authorization at its own boundary; this is not a revocation oracle.
type BackupRecord struct {
	Revision  int64
	AuthEpoch int64
	Envelope  BackupEnvelope
	Deleted   bool
}

// BackupStore is internal persistence, not authentication. The HTTP service must
// obtain the account and epoch from the current account authority.
type BackupSummary struct {
	Scope     BackupScope
	Revision  int64
	AuthEpoch int64
	Deleted   bool
}

type BackupStore interface {
	GetBackup(context.Context, BackupScope) (BackupRecord, error)
	CompareAndSwapBackup(ctx context.Context, scope BackupScope, expectedRevision, authenticatedEpoch int64, envelope BackupEnvelope) (BackupRecord, error)
	DeleteBackup(ctx context.Context, scope BackupScope, expectedRevision, authenticatedEpoch int64) (BackupRecord, error)
	ListBackups(ctx context.Context, accountID string) ([]BackupSummary, error)
	CheckRotation(ctx context.Context, rotation BackupRotation) (bool, error)
	CancelRotation(ctx context.Context, rotation BackupRotation) error
}

func validateBackupWrite(scope BackupScope, expectedRevision, epoch int64, envelope BackupEnvelope) error {
	if err := scope.validate(); err != nil {
		return err
	}
	if expectedRevision < 0 || expectedRevision >= MaxBackupInteger || epoch <= 0 || epoch > MaxBackupInteger {
		return ErrInvalidBackup
	}
	return envelope.validate()
}

type MemoryBackupStore struct {
	mu            sync.RWMutex
	records       map[BackupScope]BackupRecord
	epochs        map[string]int64
	rotations     map[string]BackupRotation
	cancellations map[BackupRotation]struct{}
}

func NewMemoryBackupStore() *MemoryBackupStore {
	return &MemoryBackupStore{records: make(map[BackupScope]BackupRecord), epochs: make(map[string]int64), rotations: make(map[string]BackupRotation), cancellations: make(map[BackupRotation]struct{})}
}

func (s *MemoryBackupStore) GetBackup(ctx context.Context, scope BackupScope) (BackupRecord, error) {
	if err := ctx.Err(); err != nil {
		return BackupRecord{}, err
	}
	if err := scope.validate(); err != nil {
		return BackupRecord{}, err
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	if err := ctx.Err(); err != nil {
		return BackupRecord{}, err
	}
	record, ok := s.records[scope]
	if !ok {
		return BackupRecord{}, ErrBackupNotFound
	}
	record.Envelope = cloneBackupEnvelope(record.Envelope)
	return record, nil
}

func (s *MemoryBackupStore) CompareAndSwapBackup(ctx context.Context, scope BackupScope, expectedRevision, authenticatedEpoch int64, envelope BackupEnvelope) (BackupRecord, error) {
	return s.mutateBackup(ctx, scope, expectedRevision, authenticatedEpoch, envelope, false)
}

func (s *MemoryBackupStore) DeleteBackup(ctx context.Context, scope BackupScope, expectedRevision, authenticatedEpoch int64) (BackupRecord, error) {
	return s.mutateBackup(ctx, scope, expectedRevision, authenticatedEpoch, BackupEnvelope{}, true)
}

func validateBackupMutation(scope BackupScope, expectedRevision, epoch int64, envelope BackupEnvelope, deleted bool) error {
	if !deleted {
		return validateBackupWrite(scope, expectedRevision, epoch, envelope)
	}
	if scope.validate() != nil || expectedRevision <= 0 || expectedRevision >= MaxBackupInteger || epoch <= 0 || epoch > MaxBackupInteger {
		return ErrInvalidBackup
	}
	return nil
}

// A retransmission of the same immediately previous operation can return
// the committed result. It never advances the revision or restores old bytes.
func backupRetry(prior BackupRecord, expectedRevision, epoch int64, envelope BackupEnvelope, deleted bool) bool {
	return prior.Revision == expectedRevision+1 && prior.AuthEpoch == epoch && prior.Deleted == deleted &&
		(deleted || reflect.DeepEqual(prior.Envelope, envelope))
}

func backupSuccessor(prior BackupRecord, expectedRevision, epoch int64, envelope BackupEnvelope, deleted bool) (BackupRecord, error) {
	if prior.AuthEpoch > epoch {
		return BackupRecord{}, ErrBackupEpoch
	}
	if backupRetry(prior, expectedRevision, epoch, envelope, deleted) {
		return prior, nil
	}
	if prior.Revision != expectedRevision || (deleted && prior.Deleted) {
		return BackupRecord{}, ErrBackupConflict
	}
	return BackupRecord{Revision: expectedRevision + 1, AuthEpoch: epoch, Envelope: cloneBackupEnvelope(envelope), Deleted: deleted}, nil
}

func (s *MemoryBackupStore) mutateBackup(ctx context.Context, scope BackupScope, expectedRevision, authenticatedEpoch int64, envelope BackupEnvelope, deleted bool) (BackupRecord, error) {
	if err := ctx.Err(); err != nil {
		return BackupRecord{}, err
	}
	if err := validateBackupMutation(scope, expectedRevision, authenticatedEpoch, envelope, deleted); err != nil {
		return BackupRecord{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return BackupRecord{}, err
	}
	if s.epochs[scope.AccountID] > authenticatedEpoch {
		return BackupRecord{}, ErrBackupEpoch
	}
	if fence, ok := s.rotations[scope.AccountID]; ok && authenticatedEpoch <= fence.CurrentCredentialEpoch {
		return BackupRecord{}, ErrBackupRotation
	}
	prior := s.records[scope]
	record, err := backupSuccessor(prior, expectedRevision, authenticatedEpoch, envelope, deleted)
	if err != nil {
		return BackupRecord{}, err
	}
	if prior.Revision == 0 {
		count := 0
		for key := range s.records {
			if key.AccountID == scope.AccountID {
				count++
			}
		}
		if count >= MaxBackupsPerAccount {
			return BackupRecord{}, ErrBackupQuota
		}
	}
	s.records[scope] = record
	s.advanceEpoch(scope.AccountID, authenticatedEpoch)
	delete(s.rotations, scope.AccountID)
	record.Envelope = cloneBackupEnvelope(record.Envelope)
	return record, nil
}

func (s *MemoryBackupStore) ListBackups(ctx context.Context, accountID string) ([]BackupSummary, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if !validUUID(accountID) {
		return nil, ErrInvalidBackup
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	summaries := []BackupSummary{}
	for scope, record := range s.records {
		if scope.AccountID == accountID {
			summaries = append(summaries, BackupSummary{scope, record.Revision, record.AuthEpoch, record.Deleted})
		}
	}
	sort.Slice(summaries, func(i, j int) bool {
		a, b := summaries[i].Scope, summaries[j].Scope
		if a.ProfileID != b.ProfileID {
			return a.ProfileID < b.ProfileID
		}
		if a.WalletID != b.WalletID {
			return a.WalletID < b.WalletID
		}
		if a.ChainID != b.ChainID {
			return a.ChainID < b.ChainID
		}
		if a.Genesis != b.Genesis {
			return a.Genesis < b.Genesis
		}
		return a.Checkpoint < b.Checkpoint
	})
	return summaries, nil
}

// BackupRotation is the private authority-to-service request. The authority
// serializes activation/cancellation under its account lock and must never
// cancel a potentially committed activation. The backup transaction serializes
// against every write for this account.
type BackupRotation struct {
	AccountID              string `json:"accountId"`
	CredentialID           string `json:"credentialId"`
	KeyEpoch               int64  `json:"keyEpoch"`
	CurrentCredentialEpoch int64  `json:"currentCredentialEpoch"`
}

func (r BackupRotation) Validate() error {
	if !validUUID(r.AccountID) || !validUUID(r.CredentialID) || r.KeyEpoch <= 0 || r.KeyEpoch > MaxBackupInteger || r.CurrentCredentialEpoch <= 0 || r.CurrentCredentialEpoch >= MaxBackupInteger {
		return ErrInvalidBackup
	}
	return nil
}
func carriesRotationWrap(envelope BackupEnvelope, r BackupRotation) bool {
	for _, w := range envelope.Wraps {
		if w.Kind == BackupWrapOpaque && w.CredentialID == r.CredentialID && w.KeyEpoch == r.KeyEpoch {
			return true
		}
	}
	return false
}
func (s *MemoryBackupStore) CheckRotation(ctx context.Context, r BackupRotation) (bool, error) {
	if r.Validate() != nil {
		return false, ErrInvalidBackup
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return false, err
	}
	if s.epochs[r.AccountID] > r.CurrentCredentialEpoch {
		return false, ErrBackupEpoch
	}
	s.advanceEpoch(r.AccountID, r.CurrentCredentialEpoch)
	if _, cancelled := s.cancellations[r]; cancelled {
		return false, nil
	}
	if existing, ok := s.rotations[r.AccountID]; ok {
		if existing == r {
			return true, nil
		}
		if existing.CurrentCredentialEpoch >= r.CurrentCredentialEpoch {
			return false, nil
		}
		// Current authority epoch is newer than the stale fence. It has already
		// superseded the previous credential change.
		delete(s.rotations, r.AccountID)
	}
	for scope, record := range s.records {
		if scope.AccountID != r.AccountID || record.Deleted {
			continue
		}
		if !carriesRotationWrap(record.Envelope, r) {
			return false, nil
		}
	}
	s.rotations[r.AccountID] = r
	return true, nil
}
func (s *MemoryBackupStore) CancelRotation(ctx context.Context, r BackupRotation) error {
	if r.Validate() != nil {
		return ErrInvalidBackup
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	if s.epochs[r.AccountID] > r.CurrentCredentialEpoch {
		return ErrBackupEpoch
	}
	if _, cancelled := s.cancellations[r]; cancelled {
		return nil
	}
	if existing, ok := s.rotations[r.AccountID]; ok {
		if existing != r {
			return ErrBackupRotation
		}
		delete(s.rotations, r.AccountID)
	}
	s.advanceEpoch(r.AccountID, r.CurrentCredentialEpoch)
	s.cancellations[r] = struct{}{}
	return nil
}

// advanceEpoch discards only cancellation markers that are permanently
// superseded by an observed higher epoch. Calls hold the account store lock.
func (s *MemoryBackupStore) advanceEpoch(accountID string, epoch int64) {
	if epoch > s.epochs[accountID] {
		for rotation := range s.cancellations {
			if rotation.AccountID == accountID && rotation.CurrentCredentialEpoch < epoch {
				delete(s.cancellations, rotation)
			}
		}
	}
	s.epochs[accountID] = epoch
}
