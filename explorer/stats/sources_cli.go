package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"time"

	"github.com/jackc/pgx/v5"
)

func (s store) ensureSourceIdentity(ctx context.Context) error {
	return pgx.BeginTxFunc(ctx, s.db, readOnly, func(tx pgx.Tx) error { _, err := s.load(ctx, tx, false); return err })
}

func eiaClient() *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	return &http.Client{Transport: transport, Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

func pollSourcesOnce(ctx context.Context, s store, client *http.Client, clock func() time.Time) error {
	attempt, err := s.claimSourcePoll(ctx, clock())
	if err != nil {
		return err
	}
	fetchCtx, cancel := context.WithTimeout(ctx, 35*time.Second)
	records, err := retrieveEIA(fetchCtx, client, clock)
	cancel()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	finishCtx, finishCancel := context.WithTimeout(ctx, 15*time.Second)
	defer finishCancel()
	if err == nil {
		published := s.finishSourcePoll(finishCtx, attempt, records, clock(), false)
		if published == nil || errors.Is(published, errOtherWriter) {
			return published
		}
		err = published
	}
	// Validation or transactional publication failed. Persist health only;
	// the prior verified source revision remains untouched.
	return errors.Join(err, s.finishSourcePoll(finishCtx, attempt, nil, clock(), true))
}

func runSourcePollLoop(ctx context.Context, s store, one bool) error {
	if err := s.ensureSourceIdentity(ctx); err != nil {
		return err
	}
	client := eiaClient()
	defer client.CloseIdleConnections()
	clock := func() time.Time { return time.Now().UTC() }
	for {
		err := pollSourcesOnce(ctx, s, client, clock)
		if one {
			if errors.Is(err, errSourcePollDue) {
				log.Print("reference source poll not due")
				return nil
			}
			return err
		}
		if err == nil {
			log.Print("reference source observation verified")
		} else if !errors.Is(err, errSourcePollDue) && !errors.Is(err, errOtherWriter) && ctx.Err() == nil {
			log.Printf("reference source poll failed; retaining verified revision: %v", err)
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(time.Minute):
		}
	}
}

func readBoundedFile(path string, max int64) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return boundedRead(f, max)
}

func runHardwareImport(ctx context.Context, s store, manifestPath, evidencePath string) error {
	if err := s.ensureSourceIdentity(ctx); err != nil {
		return err
	}
	manifest, err := readBoundedFile(manifestPath, 16<<10)
	if err != nil {
		return err
	}
	evidence, err := readBoundedFile(evidencePath, 1<<20)
	if err != nil {
		return err
	}
	at := time.Now().UTC()
	r, err := parseHardwareManifest(manifest, evidence, at)
	if err != nil {
		return err
	}
	return s.importHardware(ctx, r, at)
}
