package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"errors"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed migrations/001_signup.sql
var signupMigration string

//go:embed migrations/002_sessions.sql
var sessionMigration string

const signupSchemaProbe = `
	SELECT version FROM citizens.schema_migrations LIMIT 0;
	SELECT id, email, name, password_hash, created_at, email_verified_at FROM citizens.accounts LIMIT 0;
	SELECT token_digest, account_id, expires_at, consumed_at FROM citizens.email_verifications LIMIT 0;
	SELECT token_digest, account_id, created_at, expires_at FROM citizens.sessions LIMIT 0
`

const citizensSchemaProbe = signupSchemaProbe + ";\n" + recoverySchemaProbe + ";\n" + newsletterPreferenceSchemaProbe +
	";\n" + accountMailQueueSchemaProbe + ";\n" + recoveryCooldownSchemaProbe + ";\n" + hostedEnrollmentSchemaProbe +
	";\n" + existingAccountNoticeSchemaProbe +
	";\n" + newsletterProjectionSchemaProbe + ";\n" +
	"SELECT citizens.newsletter_blocked_reason(NULL::uuid, NULL::text);\n" + walletLinkSchemaProbe + ";\n" + sharedAuthoritySchemaProbe + ";\n" + passkeySchemaProbe

var citizensMigrations = []string{
	signupMigration, sessionMigration, recoveryMigration, newsletterPreferenceMigration,
	accountMailQueueMigration, recoveryCooldownMigration, hostedEnrollmentMigration, accountMailEnrollmentMigration,
	newsletterProjectionMigration, newsletterResendEventsMigration, newsletterWorkerMigration, walletLinkMigration, sharedAuthorityMigration, passkeyMigration, existingAccountMailMigration,
}

func preparedCitizensSchema(ctx context.Context, pool *pgxpool.Pool) error {
	// A migration can change a constraint without changing any probed column.
	// Require the complete ordered history as well as the expected shapes.
	var versions []int32
	if err := pool.QueryRow(ctx, `SELECT ARRAY(SELECT version FROM citizens.schema_migrations ORDER BY version)`).Scan(&versions); err != nil {
		return err
	}
	if len(versions) != len(citizensMigrations) {
		return errors.New("Citizens schema migration sequence is incomplete")
	}
	for index, version := range versions {
		if version != int32(index+1) {
			return errors.New("Citizens schema migration sequence is invalid")
		}
	}
	_, err := pool.Exec(ctx, citizensSchemaProbe)
	return err
}

func migrateSignup(ctx context.Context, pool *pgxpool.Pool) error {
	return migrateSignupWithRole(ctx, pool, "")
}

var authorityRolePattern = regexp.MustCompile(`^[a-z][a-z0-9_]{0,62}$`)

// Only explicit migration mode can grant the new authority tables to a
// configured application role. The runtime role never acquires schema DDL.
func migrateSignupWithRole(ctx context.Context, pool *pgxpool.Pool, runtimeRole string) error {
	if runtimeRole != "" && (!authorityRolePattern.MatchString(runtimeRole) || strings.HasPrefix(runtimeRole, "pg_") || runtimeRole == "postgres" || runtimeRole == "public") {
		return errors.New("invalid Citizens authority runtime role")
	}
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(1082598740, 1)"); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			CREATE SCHEMA IF NOT EXISTS citizens;
			CREATE TABLE IF NOT EXISTS citizens.schema_migrations (version integer PRIMARY KEY)
		`); err != nil {
			return err
		}
		var versions []int32
		if err := tx.QueryRow(ctx, `SELECT ARRAY(SELECT version FROM citizens.schema_migrations ORDER BY version)`).Scan(&versions); err != nil {
			return err
		}
		if len(versions) > len(citizensMigrations) {
			return errors.New("unsupported Citizens schema version")
		}
		for index, version := range versions {
			if version != int32(index+1) {
				return errors.New("unsupported Citizens schema version")
			}
		}
		for index := len(versions); index < len(citizensMigrations); index++ {
			if _, err := tx.Exec(ctx, citizensMigrations[index]); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, "INSERT INTO citizens.schema_migrations VALUES ($1)", index+1); err != nil {
				return err
			}
		}
		// An incomplete restore can preserve the version records without the tables.
		if _, err := tx.Exec(ctx, citizensSchemaProbe); err != nil {
			return err
		}
		if runtimeRole != "" {
			identifier := pgx.Identifier{runtimeRole}.Sanitize()
			for _, table := range []string{"opaque_credentials", "opaque_flows", "authority_rate_limits", "vase_assertions", "email_changes", "passkeys", "passkey_ceremonies", "passkey_rate", "existing_account_notices"} {
				var exists bool
				if err := tx.QueryRow(ctx, `SELECT to_regclass($1) IS NOT NULL`, "citizens."+table).Scan(&exists); err != nil {
					return err
				}
				if !exists {
					continue
				} // passkey migration in separate reviewed lane
				if _, err := tx.Exec(ctx, "GRANT SELECT, INSERT, UPDATE, DELETE ON "+pgx.Identifier{"citizens", table}.Sanitize()+" TO "+identifier); err != nil {
					return err
				}
			}
			if _, err := tx.Exec(ctx, "GRANT SELECT, INSERT ON citizens.authority_setup TO "+identifier); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, "GRANT SELECT(credential_epoch), INSERT(credential_epoch), UPDATE(credential_epoch) ON citizens.accounts TO "+identifier); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, "GRANT SELECT(auth_method,session_id), INSERT(auth_method,session_id) ON citizens.sessions TO "+identifier); err != nil {
				return err
			}
		}
		return nil
	})
}

type signupUser struct {
	ID            string  `json:"id"`
	Email         string  `json:"email"`
	Name          string  `json:"name"`
	Image         *string `json:"image"`
	EmailVerified bool    `json:"emailVerified"`
	CreatedAt     string  `json:"createdAt"`
	UpdatedAt     string  `json:"updatedAt"`
}

func (s *signup) createAccount(ctx context.Context, email, name, hash string) (signupUser, string, error) {
	var id pgtype.UUID
	rand.Read(id.Bytes[:])
	id.Bytes[6] = id.Bytes[6]&0x0f | 0x40
	id.Bytes[8] = id.Bytes[8]&0x3f | 0x80
	id.Valid = true
	now := time.Now().UTC().Truncate(time.Millisecond)
	timestamp := now.Format("2006-01-02T15:04:05.000Z")
	user := signupUser{ID: id.String(), Email: email, Name: name, CreatedAt: timestamp, UpdatedAt: timestamp}

	var token string
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		result, err := tx.Exec(ctx, `
			INSERT INTO citizens.accounts (id, email, name, password_hash, created_at)
			VALUES ($1, $2, $3, $4, $5)
			ON CONFLICT (email) DO NOTHING
		`, id, email, name, hash, now)
		if err != nil || result.RowsAffected() == 0 {
			return err
		}
		token, err = issueVerification(ctx, tx, id)
		return err
	})
	return user, token, err
}

func (s *signup) resendVerification(ctx context.Context, email string) (string, error) {
	var token string
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var id pgtype.UUID
		var verified bool
		err := tx.QueryRow(ctx, `
			SELECT id, email_verified_at IS NOT NULL FROM citizens.accounts
			WHERE email = $1 FOR UPDATE
		`, email).Scan(&id, &verified)
		if errors.Is(err, pgx.ErrNoRows) || verified {
			return nil
		}
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			DELETE FROM citizens.email_verifications
			WHERE account_id = $1 AND expires_at <= statement_timestamp()
		`, id); err != nil {
			return err
		}
		var live int
		if err := tx.QueryRow(ctx, `
			SELECT count(*) FROM citizens.email_verifications WHERE account_id = $1
		`, id).Scan(&live); err != nil {
			return err
		}
		if live >= 32 {
			return nil
		}
		token, err = issueVerification(ctx, tx, id)
		return err
	})
	return token, err
}

func issueVerification(ctx context.Context, tx pgx.Tx, accountID pgtype.UUID) (string, error) {
	var raw [32]byte
	rand.Read(raw[:])
	digest := sha256.Sum256(raw[:])
	_, err := tx.Exec(ctx, `
		INSERT INTO citizens.email_verifications (token_digest, account_id, expires_at)
		VALUES ($1, $2, statement_timestamp() + interval '15 minutes')
	`, digest[:], accountID)
	return base64.RawURLEncoding.EncodeToString(raw[:]), err
}

func (s *signup) confirmVerification(ctx context.Context, digest [32]byte) (string, error) {
	status := "INVALID_TOKEN"
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// Resends and link presentations serialize on the same account row.
		var id pgtype.UUID
		err := tx.QueryRow(ctx, `
			SELECT a.id FROM citizens.accounts a
			JOIN citizens.email_verifications v ON v.account_id = a.id
			WHERE v.token_digest = $1
			FOR UPDATE OF a
		`, digest[:]).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}

		var expired bool
		err = tx.QueryRow(ctx, `
			SELECT expires_at <= statement_timestamp()
			FROM citizens.email_verifications WHERE token_digest = $1
		`, digest[:]).Scan(&expired)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if expired {
			status = "TOKEN_EXPIRED"
			return nil
		}

		if _, err := tx.Exec(ctx, `
			UPDATE citizens.email_verifications SET consumed_at = statement_timestamp()
			WHERE token_digest = $1 AND consumed_at IS NULL
		`, digest[:]); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `
			UPDATE citizens.accounts SET email_verified_at = statement_timestamp()
			WHERE id = $1 AND email_verified_at IS NULL
		`, id)
		status = ""
		return err
	})
	return status, err
}
