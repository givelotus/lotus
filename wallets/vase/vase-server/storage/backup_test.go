package storage

import (
	"bytes"
	"context"
	"errors"
	"fmt"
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

	t.Run("deletion_retries_and_account_epoch_fence", func(t *testing.T) {
		ctx := context.Background()
		store := makeStore()
		scope := backupScopeFixture()
		original := backupEnvelopeFixture(7)
		created, err := store.CompareAndSwapBackup(ctx, scope, 0, 1, original)
		if err != nil || created.Revision != 1 {
			t.Fatalf("create: %v", err)
		}
		retried, err := store.CompareAndSwapBackup(ctx, scope, 0, 1, original)
		if err != nil || !reflect.DeepEqual(created, retried) {
			t.Fatalf("retry: %v", err)
		}
		other := scope
		other.WalletID = "12345678-1234-4123-8123-123456789aba"
		if _, err = store.CompareAndSwapBackup(ctx, other, 0, 2, original); err != nil {
			t.Fatalf("second wallet new epoch: %v", err)
		}
		if _, err = store.DeleteBackup(ctx, scope, 1, 1); !errors.Is(err, ErrBackupEpoch) {
			t.Fatalf("stale cross-wallet delete: %v", err)
		}
		if _, err = store.CompareAndSwapBackup(ctx, scope, 1, 1, original); !errors.Is(err, ErrBackupEpoch) {
			t.Fatalf("stale cross-wallet update: %v", err)
		}
		deleted, err := store.DeleteBackup(ctx, scope, 1, 2)
		if err != nil || !deleted.Deleted || deleted.Revision != 2 || !reflect.DeepEqual(deleted.Envelope, BackupEnvelope{}) {
			t.Fatalf("delete: %+v %v", deleted, err)
		}
		retried, err = store.DeleteBackup(ctx, scope, 1, 2)
		if err != nil || !reflect.DeepEqual(deleted, retried) {
			t.Fatalf("delete retry: %v", err)
		}
		got, err := store.GetBackup(ctx, scope)
		if err != nil || !reflect.DeepEqual(got, deleted) {
			t.Fatalf("deleted metadata: %v", err)
		}
		rows, err := store.ListBackups(ctx, scope.AccountID)
		if err != nil || len(rows) != 2 {
			t.Fatalf("account list: %+v %v", rows, err)
		}
		another, err := store.ListBackups(ctx, "12345678-1234-4123-8123-123456789abb")
		if err != nil || len(another) != 0 {
			t.Fatalf("cross-account list: %+v %v", another, err)
		}
		if _, err = store.CompareAndSwapBackup(ctx, scope, 0, 2, original); !errors.Is(err, ErrBackupConflict) {
			t.Fatalf("stale create: %v", err)
		}
		if _, err = store.CompareAndSwapBackup(ctx, scope, 1, 2, original); !errors.Is(err, ErrBackupConflict) {
			t.Fatalf("stale predeletion retry: %v", err)
		}
		reopened, err := store.CompareAndSwapBackup(ctx, scope, 2, 2, original)
		if err != nil || reopened.Deleted || reopened.Revision != 3 {
			t.Fatalf("explicit current-revision reenable: %v", err)
		}
	})
	t.Run("quota_bounds_and_safe_integer", func(t *testing.T) {
		ctx := context.Background()
		store := makeStore()
		scope := backupScopeFixture()
		for i := 0; i < MaxBackupsPerAccount; i++ {
			scope.WalletID = fmt.Sprintf("12345678-1234-4123-8123-%012x", i+1)
			if _, err := store.CompareAndSwapBackup(ctx, scope, 0, 1, backupEnvelopeFixture(1)); err != nil {
				t.Fatalf("quota create %d: %v", i, err)
			}
		}
		scope.WalletID = "12345678-1234-4123-8123-123456789abd"
		if _, err := store.CompareAndSwapBackup(ctx, scope, 0, 1, backupEnvelopeFixture(1)); !errors.Is(err, ErrBackupQuota) {
			t.Fatalf("quota: %v", err)
		}
		envelope := backupEnvelopeFixture(1)
		envelope.Wraps[0].KeyEpoch = MaxBackupInteger + 1
		if _, err := store.CompareAndSwapBackup(ctx, scope, 0, 1, envelope); !errors.Is(err, ErrInvalidBackup) {
			t.Fatalf("unsafe wrap integer: %v", err)
		}
		if _, err := store.CompareAndSwapBackup(ctx, scope, MaxBackupInteger, 1, backupEnvelopeFixture(1)); !errors.Is(err, ErrInvalidBackup) {
			t.Fatalf("unsafe successor: %v", err)
		}
		rows, err := store.ListBackups(ctx, scope.AccountID)
		if err != nil || len(rows) != MaxBackupsPerAccount {
			t.Fatalf("bounded list: %v", err)
		}
	})
	t.Run("rotation_all_backups_and_race_fence", func(t *testing.T) {
		ctx := context.Background()
		store := makeStore()
		scope := backupScopeFixture()
		other := scope
		other.WalletID = "12345678-1234-4123-8123-123456789aba"
		old := backupEnvelopeFixture(1)
		rotated := backupEnvelopeFixture(1)
		pending := rotated.Wraps[0]
		pending.CredentialID = "12345678-1234-4123-8123-123456789999"
		pending.KeyEpoch = 2
		rotated.Wraps = append(rotated.Wraps, pending)
		rotation := BackupRotation{AccountID: scope.AccountID, CredentialID: pending.CredentialID, KeyEpoch: pending.KeyEpoch, CurrentCredentialEpoch: 1}
		for _, k := range []BackupScope{scope, other} {
			if _, err := store.CompareAndSwapBackup(ctx, k, 0, 1, old); err != nil {
				t.Fatal(err)
			}
		}
		if ready, err := store.CheckRotation(ctx, rotation); err != nil || ready {
			t.Fatalf("unready wallets: %t %v", ready, err)
		}
		if _, err := store.CompareAndSwapBackup(ctx, scope, 1, 1, rotated); err != nil {
			t.Fatal(err)
		}
		if ready, err := store.CheckRotation(ctx, rotation); err != nil || ready {
			t.Fatalf("second wallet missing pending wrap: %t %v", ready, err)
		}
		if _, err := store.CompareAndSwapBackup(ctx, other, 1, 1, rotated); err != nil {
			t.Fatal(err)
		}
		// Race an already-authorized old-epoch write stripping pending wrapper
		// against check. If check commits first, write is fenced; if write commits
		// first, the check must return false. Never both commit/readiness true.
		start := make(chan struct{})
		checked := make(chan bool, 1)
		checkErrors := make(chan error, 1)
		written := make(chan error, 1)
		go func() {
			<-start
			ready, err := store.CheckRotation(ctx, rotation)
			checked <- ready
			checkErrors <- err
		}()
		go func() { <-start; _, err := store.CompareAndSwapBackup(ctx, scope, 2, 1, old); written <- err }()
		close(start)
		ready := <-checked
		checkErr := <-checkErrors
		writeErr := <-written
		if checkErr != nil {
			t.Fatal(checkErr)
		}
		if ready && !errors.Is(writeErr, ErrBackupRotation) {
			t.Fatalf("ready raced stale mutation: %v", writeErr)
		}
		if !ready && writeErr != nil {
			t.Fatalf("unready should follow successful mutation: %v", writeErr)
		}
		if !ready {
			if _, err := store.CompareAndSwapBackup(ctx, scope, 3, 1, rotated); err != nil {
				t.Fatal(err)
			}
			if ready, err := store.CheckRotation(ctx, rotation); err != nil || !ready {
				t.Fatalf("prepared rotation: %t %v", ready, err)
			}
		}
		if ready, err := store.CheckRotation(ctx, rotation); err != nil || !ready {
			t.Fatalf("idempotent fence: %t %v", ready, err)
		}
		absent := scope
		absent.WalletID = "12345678-1234-4123-8123-123456789abc"
		if _, err := store.CompareAndSwapBackup(ctx, absent, 0, 1, old); !errors.Is(err, ErrBackupRotation) {
			t.Fatalf("old epoch can create: %v", err)
		}
		if _, err := store.DeleteBackup(ctx, other, 2, 1); !errors.Is(err, ErrBackupRotation) {
			t.Fatalf("old epoch can delete: %v", err)
		}
		mismatch := rotation
		mismatch.CredentialID = "12345678-1234-4123-8123-123456789998"
		if err := store.CancelRotation(ctx, mismatch); !errors.Is(err, ErrBackupRotation) {
			t.Fatalf("wrong pending cancel: %v", err)
		}
		if err := store.CancelRotation(ctx, rotation); err != nil {
			t.Fatal(err)
		}
		if err := store.CancelRotation(ctx, rotation); err != nil {
			t.Fatalf("idempotent cancel: %v", err)
		}
		if ready, err := store.CheckRotation(ctx, rotation); err != nil || ready {
			t.Fatalf("cancelled check must never fence again: %t %v", ready, err)
		}
		// A different pending credential in the same epoch is unaffected.
		nextRotation := rotation
		nextRotation.CredentialID = "12345678-1234-4123-8123-123456789997"
		nextEnvelope := backupEnvelopeFixture(1)
		nextPending := pending
		nextPending.CredentialID = nextRotation.CredentialID
		nextEnvelope.Wraps = append(nextEnvelope.Wraps, nextPending)
		for _, k := range []BackupScope{scope, other} {
			got, err := store.GetBackup(ctx, k)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = store.CompareAndSwapBackup(ctx, k, got.Revision, 1, nextEnvelope); err != nil {
				t.Fatalf("cancelled fence blocks valid preparation: %v", err)
			}
		}
		if ready, err := store.CheckRotation(ctx, nextRotation); err != nil || !ready {
			t.Fatalf("new preparation: %t %v", ready, err)
		}
		if err := store.CancelRotation(ctx, rotation); err != nil {
			t.Fatalf("delayed duplicate old cancel: %v", err)
		}
		if ready, err := store.CheckRotation(ctx, rotation); err != nil || ready {
			t.Fatalf("delayed old check: %t %v", ready, err)
		}
		if _, err := store.CompareAndSwapBackup(ctx, absent, 0, 1, old); !errors.Is(err, ErrBackupRotation) {
			t.Fatalf("duplicate old cancel removed newer fence: %v", err)
		}
		record, err := store.GetBackup(ctx, scope)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := store.CompareAndSwapBackup(ctx, scope, record.Revision, 2, nextEnvelope); err != nil {
			t.Fatalf("new epoch resume: %v", err)
		}
		if err := store.CancelRotation(ctx, rotation); !errors.Is(err, ErrBackupEpoch) {
			t.Fatalf("old cancel newer epoch: %v", err)
		}
		if _, err := store.CompareAndSwapBackup(ctx, absent, 0, 1, old); !errors.Is(err, ErrBackupEpoch) {
			t.Fatalf("old epoch after activation: %v", err)
		}
	})
	t.Run("cancel_before_and_concurrent_check", func(t *testing.T) {
		ctx := context.Background()
		store := makeStore()
		scope := backupScopeFixture()
		envelope := backupEnvelopeFixture(1)
		rotation := BackupRotation{AccountID: scope.AccountID, CredentialID: envelope.Wraps[0].CredentialID, KeyEpoch: 1, CurrentCredentialEpoch: 1}
		// A lost/abandoned check may still arrive after cancel with no fence yet.
		if err := store.CancelRotation(ctx, rotation); err != nil {
			t.Fatal(err)
		}
		if ready, err := store.CheckRotation(ctx, rotation); err != nil || ready {
			t.Fatalf("cancel-before-check resurrected fence: %t %v", ready, err)
		}
		if _, err := store.CompareAndSwapBackup(ctx, scope, 0, 1, envelope); err != nil {
			t.Fatalf("ordinary write blocked: %v", err)
		}
		newRotation := rotation
		newRotation.CredentialID = "12345678-1234-4123-8123-123456789997"
		for i := 0; i < 8; i++ {
			newRotation.CredentialID = fmt.Sprintf("12345678-1234-4123-8123-%012x", 100+i)
			env := backupEnvelopeFixture(1)
			pending := env.Wraps[0]
			pending.CredentialID = newRotation.CredentialID
			env.Wraps = append(env.Wraps, pending)
			got, err := store.GetBackup(ctx, scope)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = store.CompareAndSwapBackup(ctx, scope, got.Revision, 1, env); err != nil {
				t.Fatal(err)
			}
			start := make(chan struct{})
			results := make(chan error, 2)
			go func() { <-start; _, err := store.CheckRotation(ctx, newRotation); results <- err }()
			go func() { <-start; results <- store.CancelRotation(ctx, newRotation) }()
			close(start)
			for j := 0; j < 2; j++ {
				if err := <-results; err != nil {
					t.Fatal(err)
				}
			}
			if ready, err := store.CheckRotation(ctx, newRotation); err != nil || ready {
				t.Fatalf("late duplicate check on terminal cancel: %t %v", ready, err)
			}
			got, err = store.GetBackup(ctx, scope)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = store.CompareAndSwapBackup(ctx, scope, got.Revision, 1, envelope); err != nil {
				t.Fatalf("concurrent cancel did not release fence: %v", err)
			}
		}
	})
	t.Run("unrelated_epoch_race_and_cas", func(t *testing.T) {
		ctx := context.Background()
		store := makeStore()
		scope := backupScopeFixture()
		env := backupEnvelopeFixture(1)
		initial, err := store.CompareAndSwapBackup(ctx, scope, 0, 1, env)
		if err != nil {
			t.Fatal(err)
		}
		newer := backupEnvelopeFixture(2)
		start := make(chan struct{})
		oldResult := make(chan error, 1)
		newResult := make(chan error, 1)
		go func() {
			<-start
			_, err := store.CompareAndSwapBackup(ctx, scope, initial.Revision, 1, env)
			oldResult <- err
		}()
		go func() {
			<-start
			_, err := store.CompareAndSwapBackup(ctx, scope, initial.Revision, 2, newer)
			newResult <- err
		}()
		close(start)
		oldErr, newErr := <-oldResult, <-newResult
		if oldErr == nil {
			if !errors.Is(newErr, ErrBackupConflict) {
				t.Fatalf("new epoch overwrote admitted old write: %v", newErr)
			}
			got, err := store.GetBackup(ctx, scope)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = store.CompareAndSwapBackup(ctx, scope, got.Revision, 2, newer); err != nil {
				t.Fatal(err)
			}
		} else if newErr != nil || !errors.Is(oldErr, ErrBackupEpoch) {
			t.Fatalf("new epoch did not fence admitted older write: old=%v new=%v", oldErr, newErr)
		}
		got, err := store.GetBackup(ctx, scope)
		if err != nil || got.AuthEpoch != 2 {
			t.Fatalf("latest epoch: %+v %v", got, err)
		}
		// An operation admitted earlier cannot mutate another wallet after newer observation.
		other := scope
		other.WalletID = "12345678-1234-4123-8123-123456789aba"
		if _, err = store.CompareAndSwapBackup(ctx, other, 0, 1, env); !errors.Is(err, ErrBackupEpoch) {
			t.Fatalf("old epoch cross-wallet write: %v", err)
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
