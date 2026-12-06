package storage

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"io"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed backup_schema.sql
var backupSchemaSQL string

// MigrateBackupStorage installs the candidate schema explicitly. The existing
// handle-only startup and migration command do not call it. Production role
// grants, retention and authorization must be reviewed before integration.
func MigrateBackupStorage(ctx context.Context, pool *pgxpool.Pool) error {
	return MigrateBackupStorageWithRuntimeRole(ctx, pool, "")
}

// MigrateBackupStorageWithRuntimeRole installs tables and grants only the
// reviewed API role's data privileges in the same owner transaction.
func MigrateBackupStorageWithRuntimeRole(ctx context.Context, pool *pgxpool.Pool, runtimeRole string) error {
	if runtimeRole != "" && runtimeRole != "vase_backup_stage_api" && runtimeRole != "vase_backup_prod_api" {
		return errors.New("invalid backup runtime role")
	}
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, backupSchemaSQL); err != nil {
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

type PostgresBackupStore struct {
	pool *pgxpool.Pool
}

func NewPostgresBackupStore(pool *pgxpool.Pool) *PostgresBackupStore {
	return &PostgresBackupStore{pool: pool}
}

// Ready checks the migrated schema through the same least-privilege role used
// for requests. It never applies migrations or returns connection details.
func (s *PostgresBackupStore) Ready(ctx context.Context) error {
	rows, err := s.pool.Query(ctx, `SELECT account_id,wallet_id,profile_id,chain_id,genesis,checkpoint,revision,auth_epoch,envelope FROM wallet_backups LIMIT 0`)
	if err != nil {
		return errors.New("backup schema unavailable")
	}
	rows.Close()
	if rows.Err() != nil {
		return errors.New("backup schema unavailable")
	}
	rows, err = s.pool.Query(ctx, `SELECT account_id,auth_epoch FROM wallet_backup_epochs LIMIT 0`)
	if err != nil {
		return errors.New("backup schema unavailable")
	}
	rows.Close()
	if rows.Err() != nil {
		return errors.New("backup schema unavailable")
	}
	rows, err = s.pool.Query(ctx, `SELECT account_id,credential_id,key_epoch,current_credential_epoch FROM wallet_backup_rotations LIMIT 0`)
	if err != nil {
		return errors.New("backup schema unavailable")
	}
	rows.Close()
	if rows.Err() != nil {
		return errors.New("backup schema unavailable")
	}
	rows, err = s.pool.Query(ctx, `SELECT account_id,credential_id,key_epoch,current_credential_epoch FROM wallet_backup_rotation_cancellations LIMIT 0`)
	if err != nil {
		return errors.New("backup schema unavailable")
	}
	rows.Close()
	if rows.Err() != nil {
		return errors.New("backup schema unavailable")
	}

	return nil
}

func backupScopeArgs(scope BackupScope) []any {
	return []any{scope.AccountID, scope.WalletID, scope.ProfileID, scope.ChainID, scope.Genesis, scope.Checkpoint}
}

// decodeBackupRecord rejects corrupt/unknown storage representations rather
// than silently accepting them as an empty/uninitialized wallet.
func decodeBackupRecord(row pgx.Row) (BackupRecord, error) {
	var record BackupRecord
	var encoded []byte
	if err := row.Scan(&record.Revision, &record.AuthEpoch, &encoded); err != nil {
		return BackupRecord{}, err
	}
	if record.Revision <= 0 || record.Revision > MaxBackupInteger || record.AuthEpoch <= 0 || record.AuthEpoch > MaxBackupInteger {
		return BackupRecord{}, ErrInvalidBackup
	}
	if encoded == nil {
		record.Deleted = true
		return record, nil
	}
	decoder := json.NewDecoder(bytes.NewReader(encoded))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&record.Envelope); err != nil {
		return BackupRecord{}, ErrInvalidBackup
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return BackupRecord{}, ErrInvalidBackup
	}
	if record.Envelope.validate() != nil {
		return BackupRecord{}, ErrInvalidBackup
	}
	return record, nil
}

func (s *PostgresBackupStore) GetBackup(ctx context.Context, scope BackupScope) (BackupRecord, error) {
	if err := scope.validate(); err != nil {
		return BackupRecord{}, err
	}
	record, err := decodeBackupRecord(s.pool.QueryRow(ctx, `
		SELECT revision, auth_epoch, envelope FROM wallet_backups
		WHERE account_id=$1 AND wallet_id=$2 AND profile_id=$3 AND chain_id=$4 AND genesis=$5 AND checkpoint=$6`,
		backupScopeArgs(scope)...))
	if errors.Is(err, pgx.ErrNoRows) {
		return BackupRecord{}, ErrBackupNotFound
	}
	return record, err
}

func (s *PostgresBackupStore) CompareAndSwapBackup(ctx context.Context, scope BackupScope, expectedRevision, authenticatedEpoch int64, envelope BackupEnvelope) (BackupRecord, error) {
	return s.mutateBackup(ctx, scope, expectedRevision, authenticatedEpoch, envelope, false)
}

func (s *PostgresBackupStore) DeleteBackup(ctx context.Context, scope BackupScope, expectedRevision, authenticatedEpoch int64) (BackupRecord, error) {
	return s.mutateBackup(ctx, scope, expectedRevision, authenticatedEpoch, BackupEnvelope{}, true)
}

func (s *PostgresBackupStore) mutateBackup(ctx context.Context, scope BackupScope, expectedRevision, authenticatedEpoch int64, envelope BackupEnvelope, deleted bool) (BackupRecord, error) {
	if err := validateBackupMutation(scope, expectedRevision, authenticatedEpoch, envelope, deleted); err != nil {
		return BackupRecord{}, err
	}
	var encoded []byte
	if !deleted {
		var err error
		encoded, err = json.Marshal(envelope)
		if err != nil {
			return BackupRecord{}, ErrInvalidBackup
		}
	}
	var committed BackupRecord
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// Serialize account mutations, including new scopes, to make quota and
		// observed credential epoch fencing atomic across wallet IDs.
		if err := lockBackupEpoch(ctx, tx, scope.AccountID, authenticatedEpoch); err != nil {
			return err
		}
		fence, err := loadBackupRotation(ctx, tx, scope.AccountID)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if err == nil {
			if authenticatedEpoch <= fence.CurrentCredentialEpoch {
				return ErrBackupRotation
			}
			if _, err = tx.Exec(ctx, `DELETE FROM wallet_backup_rotations WHERE account_id=$1`, scope.AccountID); err != nil {
				return err
			}
		}
		args := backupScopeArgs(scope)
		var prior BackupRecord
		if deleted {
			// Explicit owner-confirmed deletion may remove a corrupt envelope.
			// Its authoritative revision/epoch must still match CAS.
			err = tx.QueryRow(ctx, `
    SELECT revision,auth_epoch,envelope IS NULL FROM wallet_backups
    WHERE account_id=$1 AND wallet_id=$2 AND profile_id=$3 AND chain_id=$4 AND genesis=$5 AND checkpoint=$6 FOR UPDATE`, args...).Scan(&prior.Revision, &prior.AuthEpoch, &prior.Deleted)
			if err == nil && (prior.Revision <= 0 || prior.Revision > MaxBackupInteger || prior.AuthEpoch <= 0 || prior.AuthEpoch > MaxBackupInteger) {
				return ErrInvalidBackup
			}
		} else {
			prior, err = decodeBackupRecord(tx.QueryRow(ctx, `
    SELECT revision,auth_epoch,envelope FROM wallet_backups
    WHERE account_id=$1 AND wallet_id=$2 AND profile_id=$3 AND chain_id=$4 AND genesis=$5 AND checkpoint=$6 FOR UPDATE`, args...))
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
			if count >= MaxBackupsPerAccount {
				return ErrBackupQuota
			}
			committed, err = decodeBackupRecord(tx.QueryRow(ctx, `
    INSERT INTO wallet_backups(account_id,wallet_id,profile_id,chain_id,genesis,checkpoint,revision,auth_epoch,envelope)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING revision,auth_epoch,envelope`, append(args, next.Revision, authenticatedEpoch, encoded)...))
		} else {
			committed, err = decodeBackupRecord(tx.QueryRow(ctx, `
    UPDATE wallet_backups SET revision=$7,auth_epoch=$8,envelope=$9
    WHERE account_id=$1 AND wallet_id=$2 AND profile_id=$3 AND chain_id=$4 AND genesis=$5 AND checkpoint=$6
    RETURNING revision,auth_epoch,envelope`, append(args, next.Revision, authenticatedEpoch, encoded)...))
		}
		return err
	})
	if err != nil {
		return BackupRecord{}, err
	}
	return committed, nil
}

func (s *PostgresBackupStore) ListBackups(ctx context.Context, accountID string) ([]BackupSummary, error) {
	if !validUUID(accountID) {
		return nil, ErrInvalidBackup
	}
	rows, err := s.pool.Query(ctx, `
  SELECT wallet_id::text,profile_id,chain_id,genesis,checkpoint,revision,auth_epoch,envelope IS NULL
  FROM wallet_backups WHERE account_id=$1
  ORDER BY profile_id,wallet_id,chain_id,genesis,checkpoint LIMIT $2`, accountID, MaxBackupsPerAccount+1)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	summaries := []BackupSummary{}
	for rows.Next() {
		item := BackupSummary{Scope: BackupScope{AccountID: accountID}}
		k := &item.Scope
		if err := rows.Scan(&k.WalletID, &k.ProfileID, &k.ChainID, &k.Genesis, &k.Checkpoint, &item.Revision, &item.AuthEpoch, &item.Deleted); err != nil {
			return nil, err
		}
		if k.validate() != nil || item.Revision <= 0 || item.Revision > MaxBackupInteger || item.AuthEpoch <= 0 || item.AuthEpoch > MaxBackupInteger {
			return nil, ErrInvalidBackup
		}
		summaries = append(summaries, item)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(summaries) > MaxBackupsPerAccount {
		return nil, ErrBackupQuota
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
		return ErrBackupEpoch
	}
	if err != nil {
		return err
	}
	// Old marker may no longer be needed: all requests at lower credential
	// epochs are rejected by the account row itself. Keep same-epoch markers.
	_, err = tx.Exec(ctx, `DELETE FROM wallet_backup_rotation_cancellations WHERE account_id=$1 AND current_credential_epoch<$2`, accountID, epoch)
	return err
}
func loadBackupRotation(ctx context.Context, tx pgx.Tx, accountID string) (BackupRotation, error) {
	item := BackupRotation{AccountID: accountID}
	err := tx.QueryRow(ctx, `SELECT credential_id::text,key_epoch,current_credential_epoch FROM wallet_backup_rotations WHERE account_id=$1`, accountID).Scan(&item.CredentialID, &item.KeyEpoch, &item.CurrentCredentialEpoch)
	if err == nil && item.Validate() != nil {
		return BackupRotation{}, ErrInvalidBackup
	}
	return item, err
}
func rotationCancelled(ctx context.Context, tx pgx.Tx, r BackupRotation) (bool, error) {
	var cancelled bool
	err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM wallet_backup_rotation_cancellations WHERE account_id=$1 AND credential_id=$2 AND key_epoch=$3 AND current_credential_epoch=$4)`, r.AccountID, r.CredentialID, r.KeyEpoch, r.CurrentCredentialEpoch).Scan(&cancelled)
	return cancelled, err
}
func (s *PostgresBackupStore) CheckRotation(ctx context.Context, r BackupRotation) (bool, error) {
	if err := r.Validate(); err != nil {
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
		rows, err := tx.Query(ctx, `SELECT revision,auth_epoch,envelope FROM wallet_backups WHERE account_id=$1 AND envelope IS NOT NULL LIMIT $2`, r.AccountID, MaxBackupsPerAccount+1)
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
		if count > MaxBackupsPerAccount {
			return ErrBackupQuota
		}
		if !allReady {
			return nil
		}
		_, err = tx.Exec(ctx, `INSERT INTO wallet_backup_rotations(account_id,credential_id,key_epoch,current_credential_epoch) VALUES($1,$2,$3,$4)`, r.AccountID, r.CredentialID, r.KeyEpoch, r.CurrentCredentialEpoch)
		if err != nil {
			return err
		}
		ready = true
		return nil
	})
	return ready, err
}
func (s *PostgresBackupStore) CancelRotation(ctx context.Context, r BackupRotation) error {
	if err := r.Validate(); err != nil {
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
				return ErrBackupRotation
			}
			if _, err = tx.Exec(ctx, `DELETE FROM wallet_backup_rotations WHERE account_id=$1`, r.AccountID); err != nil {
				return err
			}
		}
		_, err = tx.Exec(ctx, `INSERT INTO wallet_backup_rotation_cancellations(account_id,credential_id,key_epoch,current_credential_epoch) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`, r.AccountID, r.CredentialID, r.KeyEpoch, r.CurrentCredentialEpoch)
		return err
	})
}
