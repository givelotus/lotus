package main

import (
	"context"
	_ "embed"
	"errors"
	"os"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed migrations/011_newsletter_worker.sql
var newsletterWorkerMigration string

type newsletterWork struct {
	email, contact, imported string
	revision                 int64
	desired, unsettled       bool
}

func loadNewsletterWork(ctx context.Context, tx pgx.Tx, email any) (newsletterWork, error) {
	var work newsletterWork
	err := tx.QueryRow(ctx, "SELECT * FROM citizens.newsletter_work($1)", email).
		Scan(&work.email, &work.revision, &work.contact, &work.imported, &work.desired, &work.unsettled)
	return work, err
}

func runNewsletterWorker(ctx context.Context) error {
	config, err := databaseConfigFromEnvironment()
	if err != nil {
		return err
	}
	if config.MaxConns < 2 {
		return errors.New("newsletter reconciliation requires two PostgreSQL connections")
	}
	provider, err := newResendSegmentTransport(os.Getenv("LOTUS_CITIZENS_RESEND_NEWSLETTER_KEY"),
		os.Getenv("LOTUS_CITIZENS_RESEND_NEWSLETTER_SEGMENT"))
	if err != nil {
		return err
	}
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return errors.New("could not initialize newsletter reconciliation")
	}
	defer pool.Close()
	for range 16 {
		attempt, cancel := context.WithTimeout(ctx, 24*time.Second)
		handled, err := reconcileNewsletter(attempt, pool, provider)
		cancel()
		if err != nil {
			return errors.New("Citizens newsletter reconciliation failed")
		}
		if !handled {
			break
		}
	}
	return nil
}

// The transaction holds a worker-only lock. It does not lock consent or
// projection rows during provider calls, so an opt-out can commit immediately.
func reconcileNewsletter(ctx context.Context, pool *pgxpool.Pool, provider *resendSegmentTransport) (bool, error) {
	var handled bool
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		var active bool
		err := tx.QueryRow(ctx, "SELECT pg_try_advisory_xact_lock(1082598740, 2)").Scan(&active)
		if err != nil || !active {
			return err
		}
		work, err := loadNewsletterWork(ctx, tx, nil)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		handled = true
		current := func() bool {
			latest, err := loadNewsletterWork(ctx, tx, work.email)
			return err == nil && latest.revision == work.revision && latest.desired == work.desired
		}

		var armed bool
		beforeAdd := func() bool {
			// Use a separate committed query so a timeout, crash or superseding
			// choice cannot erase the possibility of a delayed provider add.
			err := pool.QueryRow(ctx, "SELECT citizens.arm_newsletter_admission($1, $2)", work.email, work.revision).Scan(&armed)
			return err == nil && armed
		}
		projection, providerErr := provider.Project(ctx, work.email, work.contact, work.desired, current, beforeAdd)
		var contact, imported string
		var finished bool
		retrySeconds := 60
		switch {
		case providerErr != nil:
			// Every retry starts with provider readback, including ambiguous writes.
		case projection.State == resendSegmentSuperseded:
			return nil
		case projection.State == resendSegmentSuppressed:
			_, err := tx.Exec(ctx, "SELECT citizens.block_newsletter_work($1, $2)", work.email, work.revision)
			return err
		case projection.State == resendSegmentUnbound && work.desired:
			contact, retrySeconds = projection.ContactID, 0
		case projection.State == resendSegmentMissing && work.imported == "":
			// An ambiguous import may be polled after deferral. A duplicate
			// import cannot replace an existing contact (on_conflict=skip).
			imported, _ = provider.SeedContact(ctx, work.email, current)
			retrySeconds = 300
		case projection.State == resendSegmentMissing:
			retrySeconds = 300
		case !work.desired && work.unsettled:
			// Absence is provisional after an older add with unknown completion.
			// Keep cleaning up this address even after a successful readback.
			retrySeconds = 300
		case projection.State == resendSegmentSubscribed, projection.State == resendSegmentOff,
			projection.State == resendSegmentUnbound && !work.desired:
			finished, retrySeconds = true, 0
		}
		var saved bool
		err = tx.QueryRow(ctx, `
			SELECT citizens.record_newsletter_work($1, $2, $3, NULLIF($4, '')::uuid,
				NULLIF($5, '')::uuid, $6, $7, $8)
		`, work.email, work.revision, work.desired, contact, imported, finished, retrySeconds,
			finished && work.desired && armed && !work.unsettled).Scan(&saved)
		if err != nil {
			return err
		}
		return nil
	})
	return handled, err
}
