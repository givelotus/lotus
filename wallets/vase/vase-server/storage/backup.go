package storage

import (
	"context"
	"errors"
	"math"
	"regexp"
	"sync"
)

const (
	// BackupFormatVersion identifies the candidate storage representation, not a
	// public protocol or proof that the client encrypted its seed correctly.
	BackupFormatVersion = 1
	maxBackupWraps      = 16
)

var (
	ErrInvalidBackup  = errors.New("invalid wallet backup")
	ErrBackupNotFound = errors.New("wallet backup not found")
	ErrBackupConflict = errors.New("wallet backup revision changed")
	ErrBackupEpoch    = errors.New("wallet backup credential epoch is stale")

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

func (e BackupEnvelope) validate() error {
	if e.Version != BackupFormatVersion || len(e.SeedNonce) != 12 ||
		len(e.SeedCiphertext) != 48 || len(e.Wraps) < 1 || len(e.Wraps) > maxBackupWraps {
		return ErrInvalidBackup
	}
	seen := make(map[string]bool, len(e.Wraps))
	hasOpaque := false
	for _, w := range e.Wraps {
		if (w.Kind != BackupWrapOpaque && w.Kind != BackupWrapPRF) ||
			!validUUID(w.CredentialID) || w.KeyEpoch <= 0 ||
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
}

// BackupStore is an internal persistence boundary only. There are deliberately
// no HTTP endpoints until the shared account authority, actual clients,
// opt-in/reauthentication and wallet-envelope protocol are qualified.
type BackupStore interface {
	GetBackup(context.Context, BackupScope) (BackupRecord, error)
	CompareAndSwapBackup(ctx context.Context, scope BackupScope, expectedRevision, authenticatedEpoch int64, envelope BackupEnvelope) (BackupRecord, error)
}

func validateBackupWrite(scope BackupScope, expectedRevision, epoch int64, envelope BackupEnvelope) error {
	if err := scope.validate(); err != nil {
		return err
	}
	if expectedRevision < 0 || expectedRevision == math.MaxInt64 || epoch <= 0 {
		return ErrInvalidBackup
	}
	return envelope.validate()
}

type MemoryBackupStore struct {
	mu      sync.RWMutex
	records map[BackupScope]BackupRecord
}

func NewMemoryBackupStore() *MemoryBackupStore {
	return &MemoryBackupStore{records: make(map[BackupScope]BackupRecord)}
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
	if err := ctx.Err(); err != nil {
		return BackupRecord{}, err
	}
	if err := validateBackupWrite(scope, expectedRevision, authenticatedEpoch, envelope); err != nil {
		return BackupRecord{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return BackupRecord{}, err
	}
	prior := s.records[scope]
	if prior.Revision != expectedRevision {
		return BackupRecord{}, ErrBackupConflict
	}
	if prior.AuthEpoch > authenticatedEpoch {
		return BackupRecord{}, ErrBackupEpoch
	}
	record := BackupRecord{
		Revision: expectedRevision + 1, AuthEpoch: authenticatedEpoch,
		Envelope: cloneBackupEnvelope(envelope),
	}
	s.records[scope] = record
	record.Envelope = cloneBackupEnvelope(record.Envelope)
	return record, nil
}
