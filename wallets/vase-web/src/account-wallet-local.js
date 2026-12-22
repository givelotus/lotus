// Device-local encrypted storage. Callers hold the same exclusive Vase wallet
// Web Lock used by the legacy vault while inspecting or mutating active state.
import {
  validateWalletScope, validateWalletEnvelope, unlockWalletEnvelope, createWalletEnvelope, walletEnvelopeDigest, deriveAccountWalletId,
} from './account-wallet-envelope.js';
import { anyChain, networkBound } from './account-backup-network.js';

const recordFormat = 1;
const recordKeys = ['version', 'scope', 'envelope', 'revision', 'remoteDigest', 'deleted', 'passkeyCredentials'];
const digestPattern = /^[0-9a-f]{64}$/;
const digest = value => typeof value === 'string' && digestPattern.test(value);
const revisionOK = value => Number.isSafeInteger(value) && value >= 0;
const recordKey = checkpoint => 'vase-account-vault:1:' + checkpoint;
const previousKey = checkpoint => 'vase-account-vault-previous:1:' + checkpoint;
const legacyKey = checkpoint => 'vase-regtest-disposable-seed:' + checkpoint;
const previousVaultKey = checkpoint => 'vase-vault:1:' + checkpoint;
const MAX_RECORD_LENGTH = 65536;
const invalid = () => new Error('Account wallet storage is invalid or unsupported. Restore or recover explicitly.');
const changed = () => new Error('Wallet storage changed. Reload before continuing.');
const conflict = () => new Error('The remote backup conflicts with this device. Do not overwrite either copy automatically.');

// Local records are kept per chain instance: the slot is the block-1 hash of
// the chain this browser is on. A record whose scope names one chain must sit
// in that chain's slot; a network-bound record may sit in any slot of its
// network, so the caller passes the slot explicitly.
function checkCheckpoint(checkpoint) {
  if (!digest(checkpoint) || checkpoint === anyChain) throw invalid();
}
function sameKeys(record, expected) {
  return record && typeof record === 'object' && !Array.isArray(record)
    && Object.keys(record).length === expected.length && expected.every(k => Object.hasOwn(record, k));
}
function sameScope(left, right) {
  return JSON.stringify(validateWalletScope(left)) === JSON.stringify(validateWalletScope(right));
}
function canonicalCredentialId(value) {
  if (typeof value !== 'string' || value.length < 2 || value.length > 1366 || !/^[A-Za-z0-9_-]+$/.test(value)) return false;
  try {
    const decoded = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4));
    return decoded.length > 0 && decoded.length <= 1024
      && btoa(decoded).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') === value;
  } catch { return false; }
}
function normalizePasskeys(values, envelope) {
  if (!Array.isArray(values) || values.length > 16) throw invalid();
  const wrappers = new Set(envelope.Wraps.filter(w => w.Kind === 'webauthn-prf').map(w => w.CredentialID));
  const seen = new Set();
  const publicIds = new Set();
  return values.map(item => {
    if (!sameKeys(item, ['credentialId', 'publicCredentialId']) || !wrappers.has(item.credentialId)
        || seen.has(item.credentialId) || !canonicalCredentialId(item.publicCredentialId)
        || publicIds.has(item.publicCredentialId)) throw invalid();
    seen.add(item.credentialId);
    publicIds.add(item.publicCredentialId);
    return { credentialId: item.credentialId, publicCredentialId: item.publicCredentialId };
  });
}
function normalizeRecord(record, checkpoint) {
  checkCheckpoint(checkpoint);
  const normalized = normalizeFields(record);
  if (normalized.scope.Checkpoint !== checkpoint && !networkBound(normalized.scope)) throw invalid();
  return normalized;
}
function normalizeFields(record) {
  if (!sameKeys(record, recordKeys) || record.version !== recordFormat || !revisionOK(record.revision)
      || typeof record.deleted !== 'boolean' || (record.revision === 0 && (record.deleted || record.remoteDigest !== null))
      || (record.revision > 0 && (record.deleted ? record.remoteDigest !== null : !digest(record.remoteDigest)))) throw invalid();
  const scope = validateWalletScope(record.scope);
  const envelope = validateWalletEnvelope(record.envelope);
  return { version: recordFormat, scope, envelope, revision: record.revision,
    remoteDigest: record.remoteDigest, deleted: record.deleted,
    passkeyCredentials: normalizePasskeys(record.passkeyCredentials, envelope) };
}

function parseStoredRecord(raw, checkpoint) {
  if (typeof raw !== 'string' || raw.length > MAX_RECORD_LENGTH) throw invalid();
  try { return normalizeRecord(JSON.parse(raw), checkpoint); } catch { throw invalid(); }
}

export function inspectAccountWallet(checkpoint) {
  checkCheckpoint(checkpoint);
  const raw = localStorage.getItem(recordKey(checkpoint));
  if (raw === null) {
    // A missing active slot with an interrupted write witness isn't a fresh
    // wallet; preserve it for explicit recovery.
    if (localStorage.getItem(previousKey(checkpoint)) !== null) throw invalid();
    return null;
  }
  return parseStoredRecord(raw, checkpoint);
}

// A missing or malformed active slot may have a recoverable write witness.
// Unlike inspectAccountWallet, this accessor doesn't parse the active slot.
export function inspectPreviousAccountWallet(checkpoint) {
  checkCheckpoint(checkpoint);
  const raw = localStorage.getItem(previousKey(checkpoint));
  return raw === null ? null : parseStoredRecord(raw, checkpoint);
}

// Export only ciphertext and local metadata; this is not a portable password
// file for the original PBKDF2 vault. Import requires scope and credential
// verification, never direct localStorage insertion.
export function accountWalletBackup(checkpoint) {
  const record = inspectAccountWallet(checkpoint);
  if (!record) throw new Error('The encrypted account wallet is unavailable.');
  return JSON.stringify(record);
}

function assertExpected(checkpoint, expected) {
  const actual = inspectAccountWallet(checkpoint);
  if (expected === null ? actual !== null
    : actual === null || JSON.stringify(actual) !== JSON.stringify(normalizeRecord(expected, checkpoint))) throw changed();
  return actual;
}
function hasLegacyWallet(checkpoint) {
  return localStorage.getItem(legacyKey(checkpoint)) !== null || localStorage.getItem(previousVaultKey(checkpoint)) !== null;
}

/**
 * Complete cleanup of an interrupted account migration after the caller has
 * verified the active account envelope and supplied its decrypted seed.
 * An old encrypted password vault is not deleted here: without its password
 * we can't prove that it is the same wallet. Only an exact matching legacy
 * plaintext seed is eligible for removal.
 */
export async function finalizeInterruptedMigration(checkpoint, unlockedSeed, expectedRecord) {
  const record = assertExpected(checkpoint, expectedRecord);
  if (!record || !(unlockedSeed instanceof Uint8Array) || unlockedSeed.length !== 32) throw changed();
  const legacy = localStorage.getItem(legacyKey(checkpoint));
  if (legacy === null) return;
  // The scope commitment provides an independent check on the caller's
  // decrypted seed. Don't accept an arbitrary seed supplied by the UI.
  if (await deriveAccountWalletId(record.scope, unlockedSeed) !== record.scope.WalletID) throw changed();
  let matches = typeof legacy === 'string' && /^[0-9a-f]{64}$/.test(legacy);
  if (matches) {
    let difference = 0;
    for (let i = 0; i < 32; i++) difference |= Number.parseInt(legacy.slice(i * 2, i * 2 + 2), 16) ^ unlockedSeed[i];
    matches = difference === 0;
  }
  if (!matches) throw new Error('An old plaintext wallet key differs from this verified account wallet. It was preserved; recover the old wallet explicitly.');
  assertExpected(checkpoint, record);
  if (localStorage.getItem(legacyKey(checkpoint)) !== legacy) throw changed();
  try {
    localStorage.removeItem(legacyKey(checkpoint));
    if (localStorage.getItem(legacyKey(checkpoint)) !== null) throw changed();
  } catch {
    // Leave the verified encrypted account wallet and old key recoverable.
    throw new Error('Could not finish removing the old plaintext wallet key. Retry unlock when browser storage is available.');
  }
}

/** Unlock the actual current local slot and finish any interrupted plaintext migration. */
export async function unlockAccountWallet(checkpoint, credential, expectedRecord) {
  const record = assertExpected(checkpoint, expectedRecord);
  if (!record) throw changed();
  const unlocked = await unlockWalletEnvelope(record.scope, record.envelope, credential);
  try {
    assertExpected(checkpoint, record);
    await finalizeInterruptedMigration(checkpoint, unlocked.seed, record);
    assertExpected(checkpoint, record);
    return unlocked;
  } catch (failure) {
    unlocked.seed.fill(0);
    unlocked.dek.fill(0);
    throw failure;
  }
}

/**
 * Explicit repair of a missing/malformed active slot from the last encrypted
 * write witness. Never silently roll back a structurally valid active wallet.
 * Requires the user to choose recovery and to successfully decrypt that
 * witness first. The witness survives until the replacement readback succeeds.
 */
export async function recoverPreviousAccountWallet(checkpoint, expectedPrevious, credential) {
  checkCheckpoint(checkpoint);
  const previousRaw = localStorage.getItem(previousKey(checkpoint));
  if (previousRaw === null) throw changed();
  const previous = parseStoredRecord(previousRaw, checkpoint);
  if (!expectedPrevious || JSON.stringify(previous) !== JSON.stringify(normalizeRecord(expectedPrevious, checkpoint))) throw changed();
  const activeRaw = localStorage.getItem(recordKey(checkpoint));
  let activeValid = false;
  if (activeRaw !== null) {
    try { parseStoredRecord(activeRaw, checkpoint); activeValid = true; } catch { /* explicit repair path */ }
  }
  if (activeValid) throw new Error('A structurally valid account wallet exists. Unlock or explicitly archive it instead.');
  const unlocked = await unlockWalletEnvelope(previous.scope, previous.envelope, credential);
  let readback;
  try {
    if (localStorage.getItem(previousKey(checkpoint)) !== previousRaw
        || localStorage.getItem(recordKey(checkpoint)) !== activeRaw) throw changed();
    // The user is explicitly replacing a missing or unusable record, not
    // downloading/archiving arbitrary unvalidated bytes as an encrypted vault.
    const encoded = JSON.stringify(previous);
    localStorage.setItem(recordKey(checkpoint), encoded);
    const stored = inspectAccountWallet(checkpoint);
    if (JSON.stringify(stored) !== encoded) throw changed();
    readback = await unlockAccountWallet(checkpoint, credential, stored);
    if (localStorage.getItem(previousKey(checkpoint)) !== previousRaw) throw changed();
    localStorage.removeItem(previousKey(checkpoint));
    if (localStorage.getItem(previousKey(checkpoint)) !== null) throw changed();
    return readback;
  } catch (failure) {
    readback?.seed.fill(0);
    readback?.dek.fill(0);
    throw failure;
  } finally {
    unlocked.seed.fill(0);
    unlocked.dek.fill(0);
  }
}

// Verify what can be known on this device about the trusted service revision.
// AEAD verifies ciphertext integrity, not freshness; a clean device without a
// prior revision cannot detect a malicious valid rollback by the service.
export async function assertRemoteWalletRevision(local, scope, envelope, revision, { deleted = false } = {}) {
  scope = validateWalletScope(scope);
  if (!revisionOK(revision) || revision === 0 || typeof deleted !== 'boolean') throw invalid();
  const remoteDigest = deleted ? null : await walletEnvelopeDigest(envelope);
  if (local === null) return remoteDigest;
  local = normalizeFields(local);
  if (!sameScope(local.scope, scope) || revision < local.revision) throw conflict();
  if (revision === local.revision && (local.deleted !== deleted || local.remoteDigest !== remoteDigest)) throw conflict();
  return remoteDigest;
}

function archiveCopy(checkpoint, record) {
  const copy = JSON.stringify(record);
  const key = 'vase-account-vault-archived:1:' + checkpoint + ':' + crypto.randomUUID();
  if (localStorage.getItem(key) !== null) throw changed();
  localStorage.setItem(key, copy);
  if (localStorage.getItem(key) !== copy) throw new Error('Could not archive the encrypted account wallet.');
  return key;
}

// Non-destructive switch/reset: preserve encrypted copy before removing active
// record. The UI must make this an explicit, confirmed action.
export function archiveAccountWallet(checkpoint, expected) {
  const actual = assertExpected(checkpoint, expected);
  if (!actual) return null;
  const witnessRaw = localStorage.getItem(previousKey(checkpoint));
  const witness = witnessRaw === null ? null : parseStoredRecord(witnessRaw, checkpoint);
  const archived = archiveCopy(checkpoint, actual);
  if (witness && JSON.stringify(witness) !== JSON.stringify(actual)) archiveCopy(checkpoint, witness);
  assertExpected(checkpoint, actual);
  if (localStorage.getItem(previousKey(checkpoint)) !== witnessRaw) throw changed();
  localStorage.removeItem(previousKey(checkpoint));
  if (localStorage.getItem(previousKey(checkpoint)) !== null) throw changed();
  localStorage.removeItem(recordKey(checkpoint));
  if (localStorage.getItem(recordKey(checkpoint)) !== null) throw changed();
  return archived;
}

async function saveInternal(scope, envelope, credential, {
  expected = null, revision = 0, synced = revision > 0, passkeyCredentials,
  deleted = false, allowLegacy = false, remoteAnchor = null, slot,
} = {}) {
  scope = validateWalletScope(scope);
  envelope = validateWalletEnvelope(envelope);
  if (!revisionOK(revision) || typeof synced !== 'boolean' || typeof deleted !== 'boolean') throw invalid();
  const checkpoint = slot ?? scope.Checkpoint;
  const prior = assertExpected(checkpoint, expected);
  if (!prior && !allowLegacy && hasLegacyWallet(checkpoint)) throw changed();
  if (prior && !sameScope(prior.scope, scope)) throw conflict();
  let remoteDigest;
  if (synced) {
    if (!revision) throw invalid();
    remoteDigest = await assertRemoteWalletRevision(prior, scope, envelope, revision, { deleted });
  } else {
    // Local-only wrapper updates keep the last server witness. The caller may
    // not counterfeit an unobserved future revision.
    const anchor = remoteAnchor ?? prior;
    if (revision !== (anchor?.revision ?? 0) || deleted !== (anchor?.deleted ?? false)) throw conflict();
    remoteDigest = anchor?.remoteDigest ?? null;
  }
  const mappings = passkeyCredentials ?? (prior?.passkeyCredentials ?? []).filter(item =>
    envelope.Wraps.some(w => w.Kind === 'webauthn-prf' && w.CredentialID === item.credentialId));
  const record = normalizeRecord({ version: recordFormat, scope, envelope, revision, remoteDigest,
    deleted, passkeyCredentials: mappings }, checkpoint);
  // Verify actual access before touching active storage, including the seed's
  // scoped identity commitment. Return bytes only after readback verification.
  const unlocked = await unlockWalletEnvelope(scope, envelope, credential);
  let readback;
  try {
    assertExpected(checkpoint, prior);
    if (!prior && !allowLegacy && hasLegacyWallet(checkpoint)) throw changed();
    const encoded = JSON.stringify(record);
    if (encoded.length > MAX_RECORD_LENGTH) throw invalid();
    let witnessRaw = null;
    if (prior) {
      // Retain one previous encrypted record before replacing active storage.
      // If a prior write already left a witness, don't overwrite it with
      // potentially damaged active ciphertext on a second failed write.
      witnessRaw = localStorage.getItem(previousKey(checkpoint));
      if (witnessRaw === null) {
        witnessRaw = JSON.stringify(prior);
        localStorage.setItem(previousKey(checkpoint), witnessRaw);
        if (localStorage.getItem(previousKey(checkpoint)) !== witnessRaw) throw changed();
      } else {
        const witness = parseStoredRecord(witnessRaw, checkpoint);
        if (!sameScope(witness.scope, scope) || witness.revision > prior.revision) throw conflict();
      }
    }
    localStorage.setItem(recordKey(checkpoint), encoded);
    const stored = inspectAccountWallet(checkpoint);
    if (JSON.stringify(stored) !== encoded) throw changed();
    readback = await unlockWalletEnvelope(stored.scope, stored.envelope, credential);
    assertExpected(checkpoint, stored);
    if (!allowLegacy) await finalizeInterruptedMigration(checkpoint, readback.seed, stored);
    assertExpected(checkpoint, stored);
    if (prior) {
      // The previous encrypted copy survives interruption, but don't retain
      // obsolete wraps indefinitely after verified replacement.
      if (localStorage.getItem(previousKey(checkpoint)) !== witnessRaw) throw changed();
      localStorage.removeItem(previousKey(checkpoint));
      if (localStorage.getItem(previousKey(checkpoint)) !== null) throw changed();
    }
    return readback;
  } catch (failure) {
    readback?.seed.fill(0);
    readback?.dek.fill(0);
    // The caller should report a persistence error and re-inspect storage.
    // Do not turn any error into uninitialized state or erase prior wallets.
    throw failure;
  } finally {
    unlocked.seed.fill(0);
    unlocked.dek.fill(0);
  }
}

export function saveAccountWallet(scope, envelope, credential, options = {}) {
  // Only the explicit legacy migration/recovery adapters can use these
  // privileged options; ordinary restore never overwrites a legacy vault.
  const { expected, revision, synced, passkeyCredentials, deleted, slot } = options;
  return saveInternal(scope, envelope, credential, { expected, revision, synced, passkeyCredentials, deleted, slot });
}

export async function saveAccountWalletStateRevision(scope, envelope, { slot, expected, revision } = {}) {
  scope = validateWalletScope(scope);
  envelope = validateWalletEnvelope(envelope);
  const checkpoint = slot ?? scope.Checkpoint;
  checkCheckpoint(checkpoint);
  const prior = inspectAccountWallet(checkpoint);
  if (!prior || !expected || JSON.stringify(prior) !== JSON.stringify(expected) || !sameScope(prior.scope, scope)) {
    throw changed();
  }
  if (!revisionOK(revision) || revision < prior.revision) throw conflict();
  const remoteDigest = revision > 0 ? await walletEnvelopeDigest(envelope) : null;
  const record = normalizeRecord({
    version: recordFormat,
    scope,
    envelope,
    revision,
    remoteDigest,
    deleted: prior.deleted,
    passkeyCredentials: prior.passkeyCredentials,
  }, checkpoint);
  const encoded = JSON.stringify(record);
  if (encoded.length > MAX_RECORD_LENGTH) throw invalid();
  localStorage.setItem(recordKey(checkpoint), encoded);
  return record;
}

/** Existing PBKDF2 wallet or legacy active key: preserve entropy and archive. */
export async function migrateAccountWallet(checkpoint, password, scope, credential, expectedSeed) {
  checkCheckpoint(checkpoint);
  scope = validateWalletScope(scope);
  if ((scope.Checkpoint !== checkpoint && !networkBound(scope)) || inspectAccountWallet(checkpoint) !== null) throw changed();
  const { readVaultForAccountMigration, finalizeVaultAccountMigration } = await import('./vault.js');
  const source = await readVaultForAccountMigration(checkpoint, password);
  let unlocked;
  try {
    if (expectedSeed !== undefined) {
      if (!(expectedSeed instanceof Uint8Array) || expectedSeed.length !== 32) throw invalid();
      let difference = 0;
      for (let i = 0; i < 32; i++) difference |= expectedSeed[i] ^ source.seed[i];
      if (difference) throw changed();
    }
    const envelope = await createWalletEnvelope(scope, source.seed, credential);
    // Old stored record is still present; only this adapter may make a
    // verified account slot while it exists.
    unlocked = await saveInternal(scope, envelope, credential, { expected: null, allowLegacy: true, slot: checkpoint });
    finalizeVaultAccountMigration(checkpoint, source);
    return unlocked;
  } catch (failure) {
    unlocked?.seed.fill(0);
    unlocked?.dek.fill(0);
    throw failure;
  } finally { source.seed.fill(0); }
}

/**
 * Recover after losing the old credential, from independently recovered seed
 * bytes and the exact scoped identity. Caller must know the user selected this
 * wallet, not choose based merely on account email. New wrapping keys do not
 * decrypt old ciphertext. Retain the prior encrypted copy before replacement.
 *
 * A prior local record is required; a remote-only caller may first verify a
 * trusted service record via assertRemoteWalletRevision and call the separate
 * remote recovery adapter below.
 */
export async function recoverAccountWallet(scope, priorRecord, seed, credential, { slot } = {}) {
  scope = validateWalletScope(scope);
  const checkpoint = slot ?? scope.Checkpoint;
  const prior = assertExpected(checkpoint, priorRecord);
  if (!prior || !sameScope(scope, prior.scope)) throw conflict();
  const envelope = await createWalletEnvelope(scope, seed, credential);
  archiveCopy(checkpoint, prior);
  return saveInternal(scope, envelope, credential, { expected: prior, revision: prior.revision,
    synced: false, deleted: prior.deleted, passkeyCredentials: [], slot: checkpoint });
}

/**
 * Explicit post-reset recovery anchored to a trusted current remote record.
 *
 * The caller must confirm the user selected this exact account wallet and
 * that the remote envelope or tombstone and revision belong to this scope.
 * A stale local copy is not a usable CAS witness for a subsequent upload.
 * Verify the remote revision against known local history, prove recovered
 * seed identity, preserve all distinct validated ciphertext, then save a
 * new *local-only* envelope anchored to the observed remote revision.
 * No HTTP request, remote overwrite, or remote deletion is performed here.
 */
export async function recoverAccountWalletFromRemote(scope, priorRecord, remoteEnvelope, remoteRevision, seed, credential,
  { deleted = false, slot } = {}) {
  scope = validateWalletScope(scope);
  const checkpoint = slot ?? scope.Checkpoint;
  const prior = assertExpected(checkpoint, priorRecord);
  if (prior && !sameScope(scope, prior.scope)) throw conflict();
  if (!prior && hasLegacyWallet(checkpoint)) throw changed();
  if (typeof deleted !== 'boolean' || (deleted && remoteEnvelope !== null)) throw invalid();
  // A tombstone intentionally has no ciphertext. Malformed non-tombstone
  // envelopes cannot be retained as validated ciphertext or accepted as
  // evidence; the caller must separately resolve corruption with the server.
  const oldEnvelope = deleted ? null : validateWalletEnvelope(remoteEnvelope);
  const remoteDigest = await assertRemoteWalletRevision(prior, scope, oldEnvelope, remoteRevision, { deleted });
  const anchor = { revision: remoteRevision, remoteDigest, deleted };
  const remoteRecord = oldEnvelope === null ? null : normalizeRecord({ version: recordFormat, scope,
    envelope: oldEnvelope, ...anchor, passkeyCredentials: [] }, checkpoint);
  const envelope = await createWalletEnvelope(scope, seed, credential);
  // Creation proves the recovered seed's account/chain-scoped wallet identity.
  // No copies or state are changed if proof fails or local storage changed.
  assertExpected(checkpoint, prior);
  if (!prior && hasLegacyWallet(checkpoint)) throw changed();
  const witness = inspectPreviousAccountWallet(checkpoint);
  if (witness && (!prior || !sameScope(witness.scope, scope) || witness.revision > prior.revision)) throw conflict();
  // Retain distinct validated copies of previous-write witness, current local
  // active record and remote record before replacing the active slot. This
  // recovery explicitly preserves old ciphertext even across credential reset.
  const retained = new Set();
  for (const record of [witness, prior, remoteRecord]) {
    if (!record) continue;
    const encoded = JSON.stringify(record);
    if (retained.has(encoded)) continue;
    archiveCopy(checkpoint, record);
    retained.add(encoded);
  }
  return saveInternal(scope, envelope, credential, {
    expected: prior, revision: remoteRevision, synced: false, deleted,
    remoteAnchor: anchor, passkeyCredentials: [], slot: checkpoint,
  });
}

/** Trusted service recovery into an otherwise empty browser/device. */
export function recoverRemoteAccountWallet(scope, priorEnvelope, revision, seed, credential, { slot } = {}) {
  return recoverAccountWalletFromRemote(scope, null, priorEnvelope, revision, seed, credential, { slot });
}
