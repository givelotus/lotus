// Automatic encrypted StateCiphertext sync for Lotus Account wallets.
//
// Keeps contacts, transaction notes, pending payment links (recipientLabel,
// note, status), shipping profile, blocked senders, and preferences synchronized
// inside the wallet envelope's AEAD-encrypted StateCiphertext across devices.

import { BackupServiceError, createBackupClient } from './account-backup-client.js';
import { unlockWalletEnvelope, updateWalletEnvelopeState, walletEnvelopeDigest } from './account-wallet-envelope.js';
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

function equalSeed(a, b) {
  return a instanceof Uint8Array && b instanceof Uint8Array && a.length === b.length
    && a.every((byte, index) => byte === b[index]);
}

/**
 * Checks if the cloud backup has a newer revision than the local cached record;
 * if so, fetches it, verifies the decrypted seed matches the local wallet's seed
 * (never overwriting a different local wallet), merges `StateCiphertext`, and
 * advances the local record revision.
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
  if (!record || record.deleted) {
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
    if (!equalSeed(unlocked.seed, seed)) {
      return { skipped: true, reason: 'seed-mismatch' };
    }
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

/**
 * Automatically uploads an initial encrypted backup (CAS expectedRevision = 0)
 * for an existing Lotus-account wallet that has not been synced yet (revision 0
 * and not explicitly deleted). On a 409 conflict (server already has a backup
 * for this exact WalletID), never overwrites the server — safely pulls and
 * merges instead if the remote seed matches.
 */
export async function ensureInitialAccountBackup({
  auth,
  authority,
  chain,
  checkpoint,
  seed,
  dek,
  credential,
  storage,
}) {
  if (!auth || !authority || !chain || !checkpoint || !(seed instanceof Uint8Array) || !(dek instanceof Uint8Array)) {
    return { skipped: true, reason: 'missing-session' };
  }
  const record = inspectAccountWallet(checkpoint);
  if (!record || record.deleted || record.revision >= 1) {
    return { skipped: true, reason: record?.deleted ? 'deleted' : 'already-synced' };
  }

  let envelope = record.envelope;
  const localState = collectLocalWalletState(checkpoint, storage);
  const hasStatePayload = Boolean(localState.walletName)
    || localState.contactRecords.length > 0 || localState.txNotes.length > 0
    || localState.pendingGifts.length > 0 || localState.pendingSwaps.length > 0
    || localState.blockedSenders.length > 0 || Boolean(localState.passwordRecipesVault);
  if (hasStatePayload) {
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
    envelope = await updateWalletEnvelopeState(record.scope, envelope, { seed, dek }, stateBytes);
  }

  const api = createBackupClient(authority, auth, chain);
  try {
    await api.qualify();
    const saved = await api.put(record.scope, 0, envelope);
    const readback = await api.get(record.scope);
    if (readback.revision !== saved.revision || await walletEnvelopeDigest(readback.envelope) !== await walletEnvelopeDigest(envelope)) {
      return { skipped: true, reason: 'verification-mismatch' };
    }
    await saveAccountWalletStateRevision(record.scope, readback.envelope, {
      slot: checkpoint,
      expected: record,
      revision: readback.revision,
    });
    return { synced: true, revision: readback.revision };
  } catch (error) {
    if (error instanceof BackupServiceError && error.status === 409) {
      if (credential) {
        return pullAccountStateFromCloud({ auth, authority, chain, checkpoint, seed, credential, storage });
      }
      return { skipped: true, reason: 'conflict' };
    }
    throw error;
  } finally {
    api.close();
  }
}

/**
 * Automatically links the wallet's receiving address to the signed-in Lotus
 * (Citizens) account for the active network (`mainnet` or `testnet`) via the
 * same-origin `/api/member/wallet-address` proxy.
 *
 * When `force` is false (default automatic sync), an already-linked address on
 * Citizens is never overwritten so a user's manual choice is respected. When
 * `force` is true (e.g. user explicitly chose a new Default receive wallet in
 * Vase), Citizens' linked address is updated to match.
 */
export async function autoLinkAccountWalletAddress({
  network,
  address,
  force = false,
  fetchImpl = globalThis.fetch,
}) {
  const cleanNet = network === 'mainnet' || network === 'testnet' ? network : '';
  const cleanAddr = typeof address === 'string' ? address.trim() : '';
  if (!cleanNet || !cleanAddr || typeof fetchImpl !== 'function') {
    return { skipped: true, reason: 'invalid-args' };
  }
  const expectedPrefix = cleanNet === 'mainnet' ? 'xpi1' : 'txpi1';
  if (!cleanAddr.toLowerCase().startsWith(expectedPrefix)) {
    return { skipped: true, reason: 'network-mismatch' };
  }
  const url = `/api/member/wallet-address?network=${cleanNet}`;
  const getRes = await fetchImpl(url, {
    method: 'GET',
    credentials: 'same-origin',
    headers: { accept: 'application/json' },
  });
  if (!getRes.ok) {
    return { skipped: true, reason: `http-${getRes.status}` };
  }
  const current = await getRes.json().catch(() => null);
  if (!current || typeof current.scope !== 'string' || !current.scope) {
    return { skipped: true, reason: 'missing-scope' };
  }
  const existingAddr = typeof current.address === 'string' ? current.address.trim() : '';
  if (existingAddr && existingAddr.toLowerCase() === cleanAddr.toLowerCase()) {
    return { alreadyLinked: true, address: existingAddr };
  }
  if (existingAddr && !force) {
    return { skipped: true, reason: 'already-set', address: existingAddr };
  }
  const putRes = await fetchImpl(url, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      address: cleanAddr,
      scope: current.scope,
    }),
  });
  if (!putRes.ok) {
    return { skipped: true, reason: `put-http-${putRes.status}` };
  }
  const updated = await putRes.json().catch(() => null);
  return { linked: true, address: updated?.address || cleanAddr };
}
