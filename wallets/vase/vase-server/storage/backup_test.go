package storage

import (
	"bytes"
	"context"
	"errors"
	"math"
	"reflect"
	"strings"
	"sync"
	"testing"
)

func backupScopeFixture() BackupScope {
	return BackupScope{
		AccountID:  "12345678-1234-4123-8123-123456789abc",
		WalletID:   "12345678-1234-4123-8123-123456789abd",
		ProfileID:  "test-profile",
		ChainID:    strings.Repeat("aa", 32),
		Genesis:    strings.Repeat("bb", 32),
		Checkpoint: strings.Repeat("cc", 32),
	}
}

func backupEnvelopeFixture(marker byte) BackupEnvelope {
	return BackupEnvelope{
		Version:        BackupFormatVersion,
		SeedNonce:      bytes.Repeat([]byte{marker}, 12),
		SeedCiphertext: bytes.Repeat([]byte{marker}, 48),
		Wraps: []BackupWrap{
			{Kind: BackupWrapOpaque, CredentialID: "12345678-1234-4123-8123-123456789abe", KeyEpoch: 1,
				Salt: bytes.Repeat([]byte{1}, 32), Nonce: bytes.Repeat([]byte{2}, 12), Ciphertext: bytes.Repeat([]byte{3}, 48)},
			{Kind: BackupWrapPRF, CredentialID: "12345678-1234-4123-8123-123456789abf", KeyEpoch: 1,
				Salt: bytes.Repeat([]byte{4}, 32), Nonce: bytes.Repeat([]byte{5}, 12), Ciphertext: bytes.Repeat([]byte{6}, 48)},
		},
	}
}

func checkBackupStore(t *testing.T, makeStore func() BackupStore) {
	t.Run("scoping_revisions_epochs_and_aliasing", func(t *testing.T) {
		ctx := context.Background()
		store := makeStore()
		scope := backupScopeFixture()
		if _, err := store.GetBackup(ctx, scope); !errors.Is(err, ErrBackupNotFound) {
			t.Fatalf("get absent: %v", err)
		}
		envelope := backupEnvelopeFixture(1)
		if _, err := store.CompareAndSwapBackup(ctx, scope, 1, 1, envelope); !errors.Is(err, ErrBackupConflict) {
			t.Fatalf("update absent: %v", err)
		}
		record, err := store.CompareAndSwapBackup(ctx, scope, 0, 1, envelope)
		if err != nil || record.Revision != 1 || record.AuthEpoch != 1 || !reflect.DeepEqual(record.Envelope, envelope) {
			t.Fatalf("create: revision=%d epoch=%d error=%v", record.Revision, record.AuthEpoch, err)
		}
		// Mutation to inputs or returned records must not affect persistence.
		envelope.SeedNonce[0] ^= 0xff
		record.Envelope.Wraps[1].Ciphertext[0] ^= 0xff
		got, err := store.GetBackup(ctx, scope)
		if err != nil || !reflect.DeepEqual(got.Envelope, backupEnvelopeFixture(1)) {
			t.Fatalf("read after caller mutations: %v", err)
		}
		got.Envelope.SeedCiphertext[0] ^= 0xff
		got.Envelope.Wraps[0].Salt[0] ^= 0xff
		if _, err := store.CompareAndSwapBackup(ctx, scope, 0, 1, backupEnvelopeFixture(2)); !errors.Is(err, ErrBackupConflict) {
			t.Fatalf("create on existing record: %v", err)
		}
		got, err = store.GetBackup(ctx, scope)
		if err != nil || !reflect.DeepEqual(got.Envelope, backupEnvelopeFixture(1)) {
			t.Fatalf("conflict or read alias corrupted record: %v", err)
		}

		// Change only one component of the trusted scope, with the same wallet.
		for _, mutate := range []func(*BackupScope){
			func(s *BackupScope) { s.AccountID = "12345678-1234-4123-8123-123456789abb" },
			func(s *BackupScope) { s.WalletID = "12345678-1234-4123-8123-123456789abb" },
			func(s *BackupScope) { s.ProfileID = "other-profile" },
			func(s *BackupScope) { s.ChainID = strings.Repeat("dd", 32) },
			func(s *BackupScope) { s.Genesis = strings.Repeat("dd", 32) },
			func(s *BackupScope) { s.Checkpoint = strings.Repeat("dd", 32) },
		} {
			other := scope
			mutate(&other)
			if _, err := store.GetBackup(ctx, other); !errors.Is(err, ErrBackupNotFound) {
				t.Fatalf("cross-scope read: %v", err)
			}
			if _, err := store.CompareAndSwapBackup(ctx, other, 1, 1, backupEnvelopeFixture(2)); !errors.Is(err, ErrBackupConflict) {
				t.Fatalf("cross-scope update: %v", err)
			}
		}

		record, err = store.CompareAndSwapBackup(ctx, scope, 1, 2, backupEnvelopeFixture(2))
		if err != nil || record.Revision != 2 || record.AuthEpoch != 2 {
			t.Fatalf("epoch change: revision=%d epoch=%d error=%v", record.Revision, record.AuthEpoch, err)
		}
		if _, err := store.CompareAndSwapBackup(ctx, scope, 1, 2, backupEnvelopeFixture(3)); !errors.Is(err, ErrBackupConflict) {
			t.Fatalf("stale revision: %v", err)
		}
		if _, err := store.CompareAndSwapBackup(ctx, scope, 2, 1, backupEnvelopeFixture(3)); !errors.Is(err, ErrBackupEpoch) {
			t.Fatalf("stale auth epoch: %v", err)
		}
		got, err = store.GetBackup(ctx, scope)
		if err != nil || got.Revision != 2 || !reflect.DeepEqual(got.Envelope, backupEnvelopeFixture(2)) {
			t.Fatalf("failed writes altered record: %v", err)
		}
	})
	t.Run("invalid_envelopes", func(t *testing.T) {
		ctx := context.Background()
		store := makeStore()
		scope := backupScopeFixture()
		for i, mutate := range []func(*BackupEnvelope){
			func(e *BackupEnvelope) { e.Version++ },
			func(e *BackupEnvelope) { e.SeedNonce = nil },
			func(e *BackupEnvelope) { e.SeedCiphertext = make([]byte, 32) },
			func(e *BackupEnvelope) { e.Wraps = nil },
			func(e *BackupEnvelope) { e.Wraps = e.Wraps[1:] },
			func(e *BackupEnvelope) { e.Wraps = append(e.Wraps, e.Wraps[0]) },
			func(e *BackupEnvelope) { e.Wraps[0].Kind = "password" },
			func(e *BackupEnvelope) { e.Wraps[0].CredentialID = "some email" },
			func(e *BackupEnvelope) { e.Wraps[0].KeyEpoch = 0 },
			func(e *BackupEnvelope) { e.Wraps[0].Salt = nil },
			func(e *BackupEnvelope) { e.Wraps[0].Nonce = nil },
			func(e *BackupEnvelope) { e.Wraps[0].Ciphertext = make([]byte, 32) },
			func(e *BackupEnvelope) { e.Wraps = make([]BackupWrap, maxBackupWraps+1) },
		} {
			e := backupEnvelopeFixture(1)
			mutate(&e)
			if _, err := store.CompareAndSwapBackup(ctx, scope, 0, 1, e); !errors.Is(err, ErrInvalidBackup) {
				t.Fatalf("invalid envelope %d: %v", i, err)
			}
		}
		for _, invalid := range []BackupScope{{}, {AccountID: "alice@example.test"}, {AccountID: scope.AccountID, WalletID: "bad"}} {
			if _, err := store.GetBackup(ctx, invalid); !errors.Is(err, ErrInvalidBackup) {
				t.Fatalf("invalid scope: %v", err)
			}
			if _, err := store.CompareAndSwapBackup(ctx, invalid, 0, 1, backupEnvelopeFixture(1)); !errors.Is(err, ErrInvalidBackup) {
				t.Fatalf("invalid scope: %v", err)
			}
		}
		for _, rev := range []int64{-1, math.MaxInt64} {
			if _, err := store.CompareAndSwapBackup(ctx, scope, rev, 1, backupEnvelopeFixture(1)); !errors.Is(err, ErrInvalidBackup) {
				t.Fatalf("invalid rev: %v", err)
			}
		}
		if _, err := store.CompareAndSwapBackup(ctx, scope, 0, 0, backupEnvelopeFixture(1)); !errors.Is(err, ErrInvalidBackup) {
			t.Fatalf("invalid epoch: %v", err)
		}
		cancelled, cancel := context.WithCancel(ctx)
		cancel()
		if _, err := store.CompareAndSwapBackup(cancelled, scope, 0, 1, backupEnvelopeFixture(1)); err == nil {
			t.Fatal("cancelled caller wrote backup")
		}
		if _, err := store.GetBackup(ctx, scope); !errors.Is(err, ErrBackupNotFound) {
			t.Fatalf("invalid writes created record: %v", err)
		}
	})
	t.Run("independent_optional_passkey_wraps", func(t *testing.T) {
		ctx := context.Background()
		store := makeStore()
		scope := backupScopeFixture()
		onlyOpaque := backupEnvelopeFixture(1)
		onlyOpaque.Wraps = onlyOpaque.Wraps[:1]
		record, err := store.CompareAndSwapBackup(ctx, scope, 0, 1, onlyOpaque)
		if err != nil || len(record.Envelope.Wraps) != 1 {
			t.Fatalf("password-only backup: %v", err)
		}
		dual := backupEnvelopeFixture(1)
		// A second independently identified passkey wrap can coexist.
		secondPRF := backupEnvelopeFixture(3).Wraps[1]
		secondPRF.CredentialID = "12345678-1234-4123-8123-123456789aba"
		dual.Wraps = append(dual.Wraps, secondPRF)
		record, err = store.CompareAndSwapBackup(ctx, scope, 1, 1, dual)
		if err != nil || !reflect.DeepEqual(record.Envelope, dual) {
			t.Fatalf("multiple independent wraps: %v", err)
		}
		// Future authorized wrapper removal must preserve a recovery path.
		record, err = store.CompareAndSwapBackup(ctx, scope, 2, 1, onlyOpaque)
		if err != nil || !reflect.DeepEqual(record.Envelope, onlyOpaque) {
			t.Fatalf("remove optional wraps: %v", err)
		}
	})

	t.Run("concurrent_writers", func(t *testing.T) {
		ctx := context.Background()
		store := makeStore()
		scope := backupScopeFixture()
		for expected := int64(0); expected < 2; expected++ {
			var wg sync.WaitGroup
			gate := make(chan struct{})
			results := make(chan error, 8)
			for n := 0; n < cap(results); n++ {
				wg.Add(1)
				go func(marker byte) {
					defer wg.Done()
					<-gate
					_, err := store.CompareAndSwapBackup(ctx, scope, expected, 1, backupEnvelopeFixture(marker))
					results <- err
				}(byte(n + 1))
			}
			close(gate)
			wg.Wait()
			close(results)
			var successes, conflicts int
			for err := range results {
				switch {
				case err == nil:
					successes++
				case errors.Is(err, ErrBackupConflict):
					conflicts++
				default:
					t.Fatalf("unexpected result: %v", err)
				}
			}
			if successes != 1 || conflicts != 7 {
				t.Fatalf("revision %d had %d successes, %d conflicts", expected, successes, conflicts)
			}
			got, err := store.GetBackup(ctx, scope)
			if err != nil || got.Revision != expected+1 {
				t.Fatalf("wrong final revision: %d, %v", got.Revision, err)
			}
		}
	})
}

func TestMemoryBackupStore(t *testing.T) {
	checkBackupStore(t, func() BackupStore { return NewMemoryBackupStore() })
}
