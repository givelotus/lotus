package main

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"io"
	"reflect"
	"regexp"
	"sort"
	"sync"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed backup_schema.sql
var vaseBackupSchemaSQL string

const (
	backupFormatVersion           = 1
	maxBackupWraps                = 16
	maxBackupStateCiphertextBytes = 256 * 1024
	// maxBackupInteger keeps versions and epochs exactly representable by browser clients.
	maxBackupInteger int64 = 1<<53 - 1
	// maxBackupsPerAccount bounds metadata and ciphertext storage, including tombstones.
	maxBackupsPerAccount = 128
)

var (
	errInvalidBackup  = errors.New("invalid wallet backup")
	errBackupNotFound = errors.New("wallet backup not found")
	errBackupConflict = errors.New("wallet backup revision changed")
	errBackupEpoch    = errors.New("wallet backup credential epoch is stale")
	errBackupQuota    = errors.New("wallet backup limit reached")
	errBackupRotation = errors.New("wallet backup credential rotation fenced")

	backupUUIDPattern    = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	backupDigestPattern  = regexp.MustCompile(`^[0-9a-f]{64}$`)
	backupProfilePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,127}$`)
)

// backupScope is an immutable account and wallet identity scoped to a chain.
type backupScope struct {
	AccountID  string
	WalletID   string
	ProfileID  string
	ChainID    string
	Genesis    string
	Checkpoint string
}

func validBackupUUID(id string) bool {
	return backupUUIDPattern.MatchString(id) && id != "00000000-0000-0000-0000-000000000000"
}

func (s backupScope) validate() error {
	if !validBackupUUID(s.AccountID) || !validBackupUUID(s.WalletID) ||
		!backupProfilePattern.MatchString(s.ProfileID) || !backupDigestPattern.MatchString(s.ChainID) ||
		!backupDigestPattern.MatchString(s.Genesis) || !backupDigestPattern.MatchString(s.Checkpoint) {
		return errInvalidBackup
	}
	return nil
}

type backupWrapKind string

const (
	backupWrapOpaque backupWrapKind = "opaque-export"
	backupWrapPRF    backupWrapKind = "webauthn-prf"
)

// backupWrap contains an independently encrypted 32-byte data encryption key.
type backupWrap struct {
	Kind         backupWrapKind
	CredentialID string
	KeyEpoch     int64
	Salt         []byte
	Nonce        []byte
	Ciphertext   []byte
}

// backupEnvelope is the typed ciphertext representation of one seed, its
// optional encrypted WalletStateBundle, and its independent unlock wrappers.
type backupEnvelope struct {
	Version         int
	SeedNonce       []byte
	SeedCiphertext  []byte
	Wraps           []backupWrap
	StateNonce      []byte `json:",omitempty"`
	StateCiphertext []byte `json:",omitempty"`
}

func (e backupEnvelope) validate() error {
	if e.Version != backupFormatVersion || len(e.SeedNonce) != 12 ||
		len(e.SeedCiphertext) != 48 || len(e.Wraps) < 1 || len(e.Wraps) > maxBackupWraps {
		return errInvalidBackup
	}
	hasStateNonce := len(e.StateNonce) > 0
	hasStateCiphertext := len(e.StateCiphertext) > 0
	if hasStateNonce != hasStateCiphertext {
		return errInvalidBackup
	}
	if hasStateNonce {
		if len(e.StateNonce) != 12 || len(e.StateCiphertext) < 16 || len(e.StateCiphertext) > maxBackupStateCiphertextBytes {
			return errInvalidBackup
		}
	}
	seen := make(map[string]bool, len(e.Wraps))
	hasOpaque := false
	for _, w := range e.Wraps {
		if (w.Kind != backupWrapOpaque && w.Kind != backupWrapPRF) ||
			!validBackupUUID(w.CredentialID) || w.KeyEpoch <= 0 || w.KeyEpoch > maxBackupInteger ||
			len(w.Salt) != 32 || len(w.Nonce) != 12 || len(w.Ciphertext) != 48 ||
			seen[w.CredentialID] {
			return errInvalidBackup
		}
		seen[w.CredentialID] = true
		hasOpaque = hasOpaque || w.Kind == backupWrapOpaque
	}
	if !hasOpaque {
		return errInvalidBackup
	}
	return nil
}

func cloneBackupEnvelope(e backupEnvelope) backupEnvelope {
	e.SeedNonce = append([]byte(nil), e.SeedNonce...)
	e.SeedCiphertext = append([]byte(nil), e.SeedCiphertext...)
	if len(e.StateNonce) > 0 {
		e.StateNonce = append([]byte(nil), e.StateNonce...)
	} else {
		e.StateNonce = nil
	}
	if len(e.StateCiphertext) > 0 {
		e.StateCiphertext = append([]byte(nil), e.StateCiphertext...)
	} else {
		e.StateCiphertext = nil
	}
	e.Wraps = append([]backupWrap(nil), e.Wraps...)
	for i := range e.Wraps {
		w := &e.Wraps[i]
		w.Salt = append([]byte(nil), w.Salt...)
		w.Nonce = append([]byte(nil), w.Nonce...)
		w.Ciphertext = append([]byte(nil), w.Ciphertext...)
	}
	return e
}

type backupRecord struct {
	Revision  int64
	AuthEpoch int64
	Envelope  backupEnvelope
	Deleted   bool
}

type backupSummary struct {
	Scope     backupScope
	Revision  int64
	AuthEpoch int64
	Deleted   bool
}

type backupRotation struct {
	AccountID              string `json:"accountId"`
	CredentialID           string `json:"credentialId"`
	KeyEpoch               int64  `json:"keyEpoch"`
	CurrentCredentialEpoch int64  `json:"currentCredentialEpoch"`
}

func (r backupRotation) validate() error {
	if !validBackupUUID(r.AccountID) || !validBackupUUID(r.CredentialID) ||
		r.KeyEpoch <= 0 || r.KeyEpoch > maxBackupInteger ||
		r.CurrentCredentialEpoch <= 0 || r.CurrentCredentialEpoch >= maxBackupInteger {
		return errInvalidBackup
	}
	return nil
}

func carriesRotationWrap(envelope backupEnvelope, r backupRotation) bool {
	for _, w := range envelope.Wraps {
		if w.Kind == backupWrapOpaque && w.CredentialID == r.CredentialID && w.KeyEpoch == r.KeyEpoch {
			return true
		}
	}
	return false
}

type backupStore interface {
	GetBackup(context.Context, backupScope) (backupRecord, error)
	CompareAndSwapBackup(ctx context.Context, scope backupScope, expectedRevision, authenticatedEpoch int64, envelope backupEnvelope) (backupRecord, error)
	DeleteBackup(ctx context.Context, scope backupScope, expectedRevision, authenticatedEpoch int64) (backupRecord, error)
	ListBackups(ctx context.Context, accountID string) ([]backupSummary, error)
	CheckRotation(ctx context.Context, rotation backupRotation) (bool, error)
	CancelRotation(ctx context.Context, rotation backupRotation) error
}

func validateBackupWrite(scope backupScope, expectedRevision, epoch int64, envelope backupEnvelope) error {
	if err := scope.validate(); err != nil {
		return err
	}
	if expectedRevision < 0 || expectedRevision >= maxBackupInteger || epoch <= 0 || epoch > maxBackupInteger {
		return errInvalidBackup
	}
	return envelope.validate()
}

func validateBackupMutation(scope backupScope, expectedRevision, epoch int64, envelope backupEnvelope, deleted bool) error {
	if !deleted {
		return validateBackupWrite(scope, expectedRevision, epoch, envelope)
	}
	if scope.validate() != nil || expectedRevision <= 0 || expectedRevision >= maxBackupInteger || epoch <= 0 || epoch > maxBackupInteger {
		return errInvalidBackup
	}
	return nil
}

func backupRetry(prior backupRecord, expectedRevision, epoch int64, envelope backupEnvelope, deleted bool) bool {
	return prior.Revision == expectedRevision+1 && prior.AuthEpoch == epoch && prior.Deleted == deleted &&
		(deleted || reflect.DeepEqual(prior.Envelope, envelope))
}

func backupSuccessor(prior backupRecord, expectedRevision, epoch int64, envelope backupEnvelope, deleted bool) (backupRecord, error) {
	if prior.AuthEpoch > epoch {
		return backupRecord{}, errBackupEpoch
	}
	if backupRetry(prior, expectedRevision, epoch, envelope, deleted) {
		return prior, nil
	}
	if prior.Revision != expectedRevision || (deleted && prior.Deleted) {
		return backupRecord{}, errBackupConflict
	}
	return backupRecord{
		Revision:  expectedRevision + 1,
		AuthEpoch: epoch,
		Envelope:  cloneBackupEnvelope(envelope),
		Deleted:   deleted,
	}, nil
}

// memoryBackupStore is a concurrency-safe in-memory BackupStore for unit tests.
type memoryBackupStore struct {
	mu            sync.RWMutex
	records       map[backupScope]backupRecord
	epochs        map[string]int64
	rotations     map[string]backupRotation
	cancellations map[backupRotation]struct{}
}

func newMemoryBackupStore() *memoryBackupStore {
	return &memoryBackupStore{
		records:       make(map[backupScope]backupRecord),
		epochs:        make(map[string]int64),
		rotations:     make(map[string]backupRotation),
		cancellations: make(map[backupRotation]struct{}),
	}
}

func (s *memoryBackupStore) GetBackup(ctx context.Context, scope backupScope) (backupRecord, error) {
	if err := ctx.Err(); err != nil {
		return backupRecord{}, err
	}
	if err := scope.validate(); err != nil {
		return backupRecord{}, err
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	if err := ctx.Err(); err != nil {
		return backupRecord{}, err
	}
	record, ok := s.records[scope]
	if !ok {
		return backupRecord{}, errBackupNotFound
	}
	record.Envelope = cloneBackupEnvelope(record.Envelope)
	return record, nil
}

func (s *memoryBackupStore) CompareAndSwapBackup(ctx context.Context, scope backupScope, expectedRevision, authenticatedEpoch int64, envelope backupEnvelope) (backupRecord, error) {
	return s.mutateBackup(ctx, scope, expectedRevision, authenticatedEpoch, envelope, false)
}

func (s *memoryBackupStore) DeleteBackup(ctx context.Context, scope backupScope, expectedRevision, authenticatedEpoch int64) (backupRecord, error) {
	return s.mutateBackup(ctx, scope, expectedRevision, authenticatedEpoch, backupEnvelope{}, true)
}

func (s *memoryBackupStore) mutateBackup(ctx context.Context, scope backupScope, expectedRevision, authenticatedEpoch int64, envelope backupEnvelope, deleted bool) (backupRecord, error) {
	if err := ctx.Err(); err != nil {
		return backupRecord{}, err
	}
	if err := validateBackupMutation(scope, expectedRevision, authenticatedEpoch, envelope, deleted); err != nil {
		return backupRecord{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return backupRecord{}, err
	}
	if s.epochs[scope.AccountID] > authenticatedEpoch {
		return backupRecord{}, errBackupEpoch
	}
	if fence, ok := s.rotations[scope.AccountID]; ok && authenticatedEpoch <= fence.CurrentCredentialEpoch {
		return backupRecord{}, errBackupRotation
	}
	prior := s.records[scope]
	record, err := backupSuccessor(prior, expectedRevision, authenticatedEpoch, envelope, deleted)
	if err != nil {
		return backupRecord{}, err
	}
	if prior.Revision == 0 {
		count := 0
		for key := range s.records {
			if key.AccountID == scope.AccountID {
				count++
			}
		}
		if count >= maxBackupsPerAccount {
			return backupRecord{}, errBackupQuota
		}
	}
	s.records[scope] = record
	s.advanceEpoch(scope.AccountID, authenticatedEpoch)
	delete(s.rotations, scope.AccountID)
	record.Envelope = cloneBackupEnvelope(record.Envelope)
	return record, nil
}

func (s *memoryBackupStore) ListBackups(ctx context.Context, accountID string) ([]backupSummary, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if !validBackupUUID(accountID) {
		return nil, errInvalidBackup
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	summaries := []backupSummary{}
	for scope, record := range s.records {
		if scope.AccountID == accountID {
			summaries = append(summaries, backupSummary{scope, record.Revision, record.AuthEpoch, record.Deleted})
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

func (s *memoryBackupStore) CheckRotation(ctx context.Context, r backupRotation) (bool, error) {
	if r.validate() != nil {
		return false, errInvalidBackup
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return false, err
	}
	if s.epochs[r.AccountID] > r.CurrentCredentialEpoch {
		return false, errBackupEpoch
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

func (s *memoryBackupStore) CancelRotation(ctx context.Context, r backupRotation) error {
	if r.validate() != nil {
		return errInvalidBackup
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	if s.epochs[r.AccountID] > r.CurrentCredentialEpoch {
		return errBackupEpoch
	}
	if _, cancelled := s.cancellations[r]; cancelled {
		return nil
	}
	if existing, ok := s.rotations[r.AccountID]; ok {
		if existing != r {
			return errBackupRotation
		}
		delete(s.rotations, r.AccountID)
	}
	s.advanceEpoch(r.AccountID, r.CurrentCredentialEpoch)
	s.cancellations[r] = struct{}{}
	return nil
}

func (s *memoryBackupStore) advanceEpoch(accountID string, epoch int64) {
	if epoch > s.epochs[accountID] {
		for rotation := range s.cancellations {
			if rotation.AccountID == accountID && rotation.CurrentCredentialEpoch < epoch {
				delete(s.cancellations, rotation)
			}
		}
	}
	s.epochs[accountID] = epoch
}

// migrateBackupStorageWithRuntimeRole installs the Vase encrypted backup schema
// and optionally grants least-privilege data permissions to a reviewed runtime role.
func migrateBackupStorageWithRuntimeRole(ctx context.Context, pool *pgxpool.Pool, runtimeRole string) error {
	if runtimeRole != "" &&
		runtimeRole != "vase_backup_stage_api" &&
		runtimeRole != "vase_backup_prod_api" &&
		runtimeRole != "citizens_stage_api" &&
		runtimeRole != "citizens_prod_api" &&
		runtimeRole != "lotus_citizens_stage_api" &&
		runtimeRole != "lotus_citizens_prod_api" {
		return errors.New("invalid backup runtime role")
	}
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, vaseBackupSchemaSQL); err != nil {
			return err
		}
		if runtimeRole == "" {
			return nil
		}
		role := pgx.Identifier{runtimeRole}.Sanitize()
		for _, stmt := range []string{
			"REVOKE ALL ON public.wallet_backups,public.wallet_backup_epochs,public.wallet_backup_rotations,public.wallet_backup_rotation_cancellations FROM PUBLIC",
			"GRANT USAGE ON SCHEMA public TO " + role,
			"GRANT SELECT,INSERT,UPDATE ON public.wallet_backups,public.wallet_backup_epochs TO " + role,
			"GRANT SELECT,INSERT,DELETE ON public.wallet_backup_rotations,public.wallet_backup_rotation_cancellations TO " + role,
		} {
			if _, err := tx.Exec(ctx, stmt); err != nil {
				return err
			}
		}
		return nil
	})
}

type postgresBackupStore struct {
	pool *pgxpool.Pool
}

func newPostgresBackupStore(pool *pgxpool.Pool) *postgresBackupStore {
	return &postgresBackupStore{pool: pool}
}

func (s *postgresBackupStore) Ready(ctx context.Context) error {
	for _, query := range []string{
		`SELECT account_id,wallet_id,profile_id,chain_id,genesis,checkpoint,revision,auth_epoch,envelope FROM wallet_backups LIMIT 0`,
		`SELECT account_id,auth_epoch FROM wallet_backup_epochs LIMIT 0`,
		`SELECT account_id,credential_id,key_epoch,current_credential_epoch FROM wallet_backup_rotations LIMIT 0`,
		`SELECT account_id,credential_id,key_epoch,current_credential_epoch FROM wallet_backup_rotation_cancellations LIMIT 0`,
	} {
		rows, err := s.pool.Query(ctx, query)
		if err != nil {
			return errors.New("backup schema unavailable")
		}
		rows.Close()
		if rows.Err() != nil {
			return errors.New("backup schema unavailable")
		}
	}
	return nil
}

func backupScopeArgs(scope backupScope) []any {
	return []any{scope.AccountID, scope.WalletID, scope.ProfileID, scope.ChainID, scope.Genesis, scope.Checkpoint}
}

func decodeBackupRecord(row pgx.Row) (backupRecord, error) {
	var record backupRecord
	var encoded []byte
	if err := row.Scan(&record.Revision, &record.AuthEpoch, &encoded); err != nil {
		return backupRecord{}, err
	}
	if record.Revision <= 0 || record.Revision > maxBackupInteger || record.AuthEpoch <= 0 || record.AuthEpoch > maxBackupInteger {
		return backupRecord{}, errInvalidBackup
	}
	if encoded == nil {
		record.Deleted = true
		return record, nil
	}
	decoder := json.NewDecoder(bytes.NewReader(encoded))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&record.Envelope); err != nil {
		return backupRecord{}, errInvalidBackup
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return backupRecord{}, errInvalidBackup
	}
	if record.Envelope.validate() != nil {
		return backupRecord{}, errInvalidBackup
	}
	return record, nil
}

func (s *postgresBackupStore) GetBackup(ctx context.Context, scope backupScope) (backupRecord, error) {
	if err := scope.validate(); err != nil {
		return backupRecord{}, err
	}
	record, err := decodeBackupRecord(s.pool.QueryRow(ctx, `
		SELECT revision, auth_epoch, envelope FROM wallet_backups
		WHERE account_id=$1 AND wallet_id=$2 AND profile_id=$3 AND chain_id=$4 AND genesis=$5 AND checkpoint=$6`,
		backupScopeArgs(scope)...))
	if errors.Is(err, pgx.ErrNoRows) {
		return backupRecord{}, errBackupNotFound
	}
	return record, err
}

func (s *postgresBackupStore) CompareAndSwapBackup(ctx context.Context, scope backupScope, expectedRevision, authenticatedEpoch int64, envelope backupEnvelope) (backupRecord, error) {
	return s.mutateBackup(ctx, scope, expectedRevision, authenticatedEpoch, envelope, false)
}

func (s *postgresBackupStore) DeleteBackup(ctx context.Context, scope backupScope, expectedRevision, authenticatedEpoch int64) (backupRecord, error) {
	return s.mutateBackup(ctx, scope, expectedRevision, authenticatedEpoch, backupEnvelope{}, true)
}

func (s *postgresBackupStore) mutateBackup(ctx context.Context, scope backupScope, expectedRevision, authenticatedEpoch int64, envelope backupEnvelope, deleted bool) (backupRecord, error) {
	if err := validateBackupMutation(scope, expectedRevision, authenticatedEpoch, envelope, deleted); err != nil {
		return backupRecord{}, err
	}
	var encoded []byte
	if !deleted {
		var err error
		encoded, err = json.Marshal(envelope)
		if err != nil {
			return backupRecord{}, errInvalidBackup
		}
	}
	var committed backupRecord
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lockBackupEpoch(ctx, tx, scope.AccountID, authenticatedEpoch); err != nil {
			return err
		}
		fence, err := loadBackupRotation(ctx, tx, scope.AccountID)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if err == nil {
			if authenticatedEpoch <= fence.CurrentCredentialEpoch {
				return errBackupRotation
			}
			if _, err = tx.Exec(ctx, `DELETE FROM wallet_backup_rotations WHERE account_id=$1`, scope.AccountID); err != nil {
				return err
			}
		}
		args := backupScopeArgs(scope)
		var prior backupRecord
		if deleted {
			err = tx.QueryRow(ctx, `
				SELECT revision,auth_epoch,envelope IS NULL FROM wallet_backups
				WHERE account_id=$1 AND wallet_id=$2 AND profile_id=$3 AND chain_id=$4 AND genesis=$5 AND checkpoint=$6 FOR UPDATE`,
				args...).Scan(&prior.Revision, &prior.AuthEpoch, &prior.Deleted)
			if err == nil && (prior.Revision <= 0 || prior.Revision > maxBackupInteger || prior.AuthEpoch <= 0 || prior.AuthEpoch > maxBackupInteger) {
				return errInvalidBackup
			}
		} else {
			prior, err = decodeBackupRecord(tx.QueryRow(ctx, `
				SELECT revision,auth_epoch,envelope FROM wallet_backups
				WHERE account_id=$1 AND wallet_id=$2 AND profile_id=$3 AND chain_id=$4 AND genesis=$5 AND checkpoint=$6 FOR UPDATE`,
				args...))
		}
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		next, err := backupSuccessor(prior, expectedRevision, authenticatedEpoch, envelope, deleted)
		if err != nil {
			return err
		}
		if next.Revision == prior.Revision {
			committed = prior
			return nil
		}
		if prior.Revision == 0 {
			var count int
			if err := tx.QueryRow(ctx, `SELECT count(*) FROM wallet_backups WHERE account_id=$1`, scope.AccountID).Scan(&count); err != nil {
				return err
			}
			if count >= maxBackupsPerAccount {
				return errBackupQuota
			}
			committed, err = decodeBackupRecord(tx.QueryRow(ctx, `
				INSERT INTO wallet_backups(account_id,wallet_id,profile_id,chain_id,genesis,checkpoint,revision,auth_epoch,envelope)
				VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING revision,auth_epoch,envelope`,
				append(args, next.Revision, authenticatedEpoch, encoded)...))
		} else {
			committed, err = decodeBackupRecord(tx.QueryRow(ctx, `
				UPDATE wallet_backups SET revision=$7,auth_epoch=$8,envelope=$9
				WHERE account_id=$1 AND wallet_id=$2 AND profile_id=$3 AND chain_id=$4 AND genesis=$5 AND checkpoint=$6
				RETURNING revision,auth_epoch,envelope`,
				append(args, next.Revision, authenticatedEpoch, encoded)...))
		}
		return err
	})
	if err != nil {
		return backupRecord{}, err
	}
	return committed, nil
}

func (s *postgresBackupStore) ListBackups(ctx context.Context, accountID string) ([]backupSummary, error) {
	if !validBackupUUID(accountID) {
		return nil, errInvalidBackup
	}
	rows, err := s.pool.Query(ctx, `
		SELECT wallet_id::text,profile_id,chain_id,genesis,checkpoint,revision,auth_epoch,envelope IS NULL
		FROM wallet_backups WHERE account_id=$1
		ORDER BY profile_id,wallet_id,chain_id,genesis,checkpoint LIMIT $2`, accountID, maxBackupsPerAccount+1)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	summaries := []backupSummary{}
	for rows.Next() {
		item := backupSummary{Scope: backupScope{AccountID: accountID}}
		k := &item.Scope
		if err := rows.Scan(&k.WalletID, &k.ProfileID, &k.ChainID, &k.Genesis, &k.Checkpoint, &item.Revision, &item.AuthEpoch, &item.Deleted); err != nil {
			return nil, err
		}
		if k.validate() != nil || item.Revision <= 0 || item.Revision > maxBackupInteger || item.AuthEpoch <= 0 || item.AuthEpoch > maxBackupInteger {
			return nil, errInvalidBackup
		}
		summaries = append(summaries, item)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(summaries) > maxBackupsPerAccount {
		return nil, errBackupQuota
	}
	return summaries, nil
}

func lockBackupEpoch(ctx context.Context, tx pgx.Tx, accountID string, epoch int64) error {
	var observed int64
	err := tx.QueryRow(ctx, `
		INSERT INTO wallet_backup_epochs(account_id,auth_epoch) VALUES ($1,$2)
		ON CONFLICT(account_id) DO UPDATE SET auth_epoch=EXCLUDED.auth_epoch
		WHERE wallet_backup_epochs.auth_epoch<=EXCLUDED.auth_epoch
		RETURNING auth_epoch`, accountID, epoch).Scan(&observed)
	if errors.Is(err, pgx.ErrNoRows) {
		return errBackupEpoch
	}
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `DELETE FROM wallet_backup_rotation_cancellations WHERE account_id=$1 AND current_credential_epoch<$2`, accountID, epoch)
	return err
}

func loadBackupRotation(ctx context.Context, tx pgx.Tx, accountID string) (backupRotation, error) {
	item := backupRotation{AccountID: accountID}
	err := tx.QueryRow(ctx, `SELECT credential_id::text,key_epoch,current_credential_epoch FROM wallet_backup_rotations WHERE account_id=$1`, accountID).
		Scan(&item.CredentialID, &item.KeyEpoch, &item.CurrentCredentialEpoch)
	if err == nil && item.validate() != nil {
		return backupRotation{}, errInvalidBackup
	}
	return item, err
}

func rotationCancelled(ctx context.Context, tx pgx.Tx, r backupRotation) (bool, error) {
	var cancelled bool
	err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM wallet_backup_rotation_cancellations WHERE account_id=$1 AND credential_id=$2 AND key_epoch=$3 AND current_credential_epoch=$4)`,
		r.AccountID, r.CredentialID, r.KeyEpoch, r.CurrentCredentialEpoch).Scan(&cancelled)
	return cancelled, err
}

func (s *postgresBackupStore) CheckRotation(ctx context.Context, r backupRotation) (bool, error) {
	if err := r.validate(); err != nil {
		return false, err
	}
	ready := false
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lockBackupEpoch(ctx, tx, r.AccountID, r.CurrentCredentialEpoch); err != nil {
			return err
		}
		cancelled, err := rotationCancelled(ctx, tx, r)
		if err != nil {
			return err
		}
		if cancelled {
			return nil
		}
		existing, err := loadBackupRotation(ctx, tx, r.AccountID)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if err == nil {
			if existing == r {
				ready = true
				return nil
			}
			if existing.CurrentCredentialEpoch >= r.CurrentCredentialEpoch {
				return nil
			}
			if _, err = tx.Exec(ctx, `DELETE FROM wallet_backup_rotations WHERE account_id=$1`, r.AccountID); err != nil {
				return err
			}
		}
		rows, err := tx.Query(ctx, `SELECT revision,auth_epoch,envelope FROM wallet_backups WHERE account_id=$1 AND envelope IS NOT NULL LIMIT $2`, r.AccountID, maxBackupsPerAccount+1)
		if err != nil {
			return err
		}
		var count int
		allReady := true
		for rows.Next() {
			count++
			record, err := decodeBackupRecord(rows)
			if err != nil {
				rows.Close()
				return err
			}
			if !carriesRotationWrap(record.Envelope, r) {
				allReady = false
			}
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		if count > maxBackupsPerAccount {
			return errBackupQuota
		}
		if !allReady {
			return nil
		}
		_, err = tx.Exec(ctx, `INSERT INTO wallet_backup_rotations(account_id,credential_id,key_epoch,current_credential_epoch) VALUES($1,$2,$3,$4)`,
			r.AccountID, r.CredentialID, r.KeyEpoch, r.CurrentCredentialEpoch)
		if err != nil {
			return err
		}
		ready = true
		return nil
	})
	return ready, err
}

func (s *postgresBackupStore) CancelRotation(ctx context.Context, r backupRotation) error {
	if err := r.validate(); err != nil {
		return err
	}
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lockBackupEpoch(ctx, tx, r.AccountID, r.CurrentCredentialEpoch); err != nil {
			return err
		}
		cancelled, err := rotationCancelled(ctx, tx, r)
		if err != nil {
			return err
		}
		if cancelled {
			return nil
		}
		existing, err := loadBackupRotation(ctx, tx, r.AccountID)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if err == nil {
			if existing != r {
				return errBackupRotation
			}
			if _, err = tx.Exec(ctx, `DELETE FROM wallet_backup_rotations WHERE account_id=$1`, r.AccountID); err != nil {
				return err
			}
		}
		_, err = tx.Exec(ctx, `INSERT INTO wallet_backup_rotation_cancellations(account_id,credential_id,key_epoch,current_credential_epoch) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
			r.AccountID, r.CredentialID, r.KeyEpoch, r.CurrentCredentialEpoch)
		return err
	})
}
