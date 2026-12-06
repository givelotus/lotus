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
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, backupSchemaSQL)
		return err
	})
}

type PostgresBackupStore struct {
	pool *pgxpool.Pool
}

func NewPostgresBackupStore(pool *pgxpool.Pool) *PostgresBackupStore {
	return &PostgresBackupStore{pool: pool}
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
	decoder := json.NewDecoder(bytes.NewReader(encoded))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&record.Envelope); err != nil {
		return BackupRecord{}, ErrInvalidBackup
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return BackupRecord{}, ErrInvalidBackup
	}
	if record.Revision <= 0 || record.AuthEpoch <= 0 || record.Envelope.validate() != nil {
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
	if err := validateBackupWrite(scope, expectedRevision, authenticatedEpoch, envelope); err != nil {
		return BackupRecord{}, err
	}
	encoded, err := json.Marshal(envelope)
	if err != nil {
		return BackupRecord{}, ErrInvalidBackup
	}

	// An exact CAS comparison is made under the row lock. Concurrent creation
	// uses INSERT ... ON CONFLICT DO NOTHING, so only one expected-0 write wins.
	var committed BackupRecord
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		args := backupScopeArgs(scope)
		if expectedRevision == 0 {
			var err error
			committed, err = decodeBackupRecord(tx.QueryRow(ctx, `
				INSERT INTO wallet_backups(account_id,wallet_id,profile_id,chain_id,genesis,checkpoint,revision,auth_epoch,envelope)
				VALUES ($1,$2,$3,$4,$5,$6,1,$7,$8)
				ON CONFLICT DO NOTHING RETURNING revision,auth_epoch,envelope`,
				append(args, authenticatedEpoch, encoded)...))
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrBackupConflict
			}
			return err
		}

		// Do not overwrite corrupt/unknown ciphertext; preserve for explicit recovery.
		prior, err := decodeBackupRecord(tx.QueryRow(ctx, `
			SELECT revision,auth_epoch,envelope FROM wallet_backups
			WHERE account_id=$1 AND wallet_id=$2 AND profile_id=$3 AND chain_id=$4 AND genesis=$5 AND checkpoint=$6
			FOR UPDATE`, args...))
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && prior.Revision != expectedRevision) {
			return ErrBackupConflict
		}
		if err != nil {
			return err
		}
		if prior.AuthEpoch > authenticatedEpoch {
			return ErrBackupEpoch
		}
		committed, err = decodeBackupRecord(tx.QueryRow(ctx, `
			UPDATE wallet_backups SET revision=$7,auth_epoch=$8,envelope=$9
			WHERE account_id=$1 AND wallet_id=$2 AND profile_id=$3 AND chain_id=$4 AND genesis=$5 AND checkpoint=$6
			RETURNING revision,auth_epoch,envelope`,
			append(args, expectedRevision+1, authenticatedEpoch, encoded)...))
		return err
	})
	if err != nil {
		return BackupRecord{}, err
	}
	return committed, nil
}
