// Automatic encrypted StateCiphertext sync for Lotus Account wallets.
//
// Keeps contacts, transaction notes, pending payment links (recipientLabel,
// note, status), shipping profile, blocked senders, and preferences synchronized
// inside the wallet envelope's AEAD-encrypted StateCiphertext across devices.

import { BackupServiceError, createBackupClient } from './account-backup-client.js';
import { unlockWalletEnvelope, updateWalletEnvelopeState } from './account-wallet-envelope.js';
import { inspectAccountWallet, saveAccountWalletStateRevision } from './account-wallet-local.js';
import {
  applyVasePairingBundleData,
  buildVaseStateBundleBytes,
  collectLocalWalletState,
  parseVaseStateBundleBytes,
} from './device-pairing.js';
import { notifyWalletStateSynced, runWithRemoteStateApply } from './state-sync-bus.js';

/**
 * Decodes and merges a decrypted `StateCiphertext` protobuf bundle into local
 * storage without overwriting newer local entries, then notifies mounted views.
 */
export function extractWalletNameFromStateBundle(stateBytes) {
  if (!(stateBytes instanceof Uint8Array) || stateBytes.byteLength === 0) return '';
  try {
    return parseVaseStateBundleBytes(stateBytes).walletName || '';
  } catch {
    return '';
  }
}

export async function applyEncryptedStateBundle(checkpoint, seed, stateBytes, { storage, replaceWallet = false } = {}) {
  if (!checkpoint || !(seed instanceof Uint8Array) || !(stateBytes instanceof Uint8Array) || stateBytes.byteLength === 0) {
    return null;
  }
  const parsed = parseVaseStateBundleBytes(stateBytes, checkpoint);
  const applied = await runWithRemoteStateApply(() =>
    applyVasePairingBundleData(checkpoint, seed, {
      ...parsed,
      replaceWallet,
    }, storage),
  );
  notifyWalletStateSynced();
  return applied;
}

/**
 * Encrypts the current local wallet state (contacts, notes, pending gifts, etc.)
 * into `StateCiphertext` and pushes a CAS-protected revision to the backup API.
 */
export async function syncAccountStateToCloud({
  auth,
  authority,
  chain,
  checkpoint,
  seed,
  dek,
  storage,
}) {
  if (!auth || !authority || !chain || !checkpoint || !(seed instanceof Uint8Array) || !(dek instanceof Uint8Array)) {
    return { skipped: true, reason: 'missing-session' };
  }
  const record = inspectAccountWallet(checkpoint);
  if (!record || record.deleted || record.revision < 1) {
    return { skipped: true, reason: 'no-synced-backup' };
  }

  const localState = collectLocalWalletState(checkpoint, storage);
  const stateBytes = buildVaseStateBundleBytes({
    checkpoint,
    walletName: localState.walletName,
    contactRecords: localState.contactRecords,
    txNotes: localState.txNotes,
    shippingProfile: localState.shippingProfile,
    pendingGifts: localState.pendingGifts,
    pendingSwaps: localState.pendingSwaps,
    blockedSenders: localState.blockedSenders,
    preferences: localState.preferences,
    passwordRecipesVault: localState.passwordRecipesVault,
  });

  const updatedEnvelope = await updateWalletEnvelopeState(
    record.scope,
    record.envelope,
    { seed, dek },
    stateBytes,
  );

  const api = createBackupClient(authority, auth, chain);
  try {
    const saved = await api.put(record.scope, record.revision, updatedEnvelope);
    await saveAccountWalletStateRevision(record.scope, updatedEnvelope, {
      slot: checkpoint,
      expected: record,
      revision: saved.revision,
    });
    return { synced: true, revision: saved.revision };
  } catch (error) {
    if (error instanceof BackupServiceError && error.status === 409) {
      // Another device advanced the backup revision; never clobber it.
      return { skipped: true, reason: 'conflict' };
    }
    throw error;
  } finally {
    api.close();
  }
}

/**
 * Checks if the cloud backup has a newer revision than the local cached record;
 * if so, fetches it, decrypts `StateCiphertext`, merges it into local storage,
 * and advances the local record revision.
 */
export async function pullAccountStateFromCloud({
  auth,
  authority,
  chain,
  checkpoint,
  seed,
  credential,
  storage,
}) {
  if (!auth || !authority || !chain || !checkpoint || !(seed instanceof Uint8Array) || !credential) {
    return { skipped: true };
  }
  const record = inspectAccountWallet(checkpoint);
  if (!record || record.deleted || record.revision < 1) {
    return { skipped: true };
  }

  const api = createBackupClient(authority, auth, chain);
  let unlocked = null;
  try {
    const remote = await api.get(record.scope);
    if (!remote || remote.deleted || remote.revision <= record.revision) {
      return { upToDate: true, revision: record.revision };
    }
    unlocked = await unlockWalletEnvelope(remote.scope, remote.envelope, credential);
    let applied = null;
    if (unlocked.stateBundle instanceof Uint8Array && unlocked.stateBundle.byteLength > 0) {
      applied = await applyEncryptedStateBundle(checkpoint, seed, unlocked.stateBundle, { storage });
    }
    await saveAccountWalletStateRevision(remote.scope, remote.envelope, {
      slot: checkpoint,
      expected: record,
      revision: remote.revision,
    });
    return { pulled: true, revision: remote.revision, applied };
  } finally {
    unlocked?.seed?.fill?.(0);
    unlocked?.dek?.fill?.(0);
    api.close();
  }
}
