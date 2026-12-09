// The wire representation matches the Vase backup service's typed Go envelope.
// This module is deliberately transport-free: passwords, OPAQUE export keys,
// WebAuthn PRF results, seed and DEK stay on the caller's device.
const VERSION = 1;
const MAX_WRAPS = 16;
export const MAX_STATE_CIPHERTEXT_BYTES = 256 * 1024;
export const MAX_STATE_PLAINTEXT_BYTES = MAX_STATE_CIPHERTEXT_BYTES - 16;
const encoder = new TextEncoder();
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digestPattern = /^[0-9a-f]{64}$/;
const profilePattern = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const scopeKeys = ['AccountID', 'WalletID', 'ProfileID', 'ChainID', 'Genesis', 'Checkpoint'];
const requiredEnvelopeKeys = ['Version', 'SeedNonce', 'SeedCiphertext', 'Wraps'];
const optionalEnvelopeKeys = ['StateNonce', 'StateCiphertext'];
const wrapKeys = ['Kind', 'CredentialID', 'KeyEpoch', 'Salt', 'Nonce', 'Ciphertext'];
const opaque = 'opaque-export';
const prf = 'webauthn-prf';
const seedContext = 'lotus/vase/seed-envelope/v1';
const stateContext = 'lotus/vase/state-envelope/v1';
const wrapContext = 'lotus/vase/dek-wrap/v1';
const derivationContext = 'lotus/vase/dek-wrap-key/v1';

const sameKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const validEnvelopeKeys = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (!requiredEnvelopeKeys.every(key => Object.hasOwn(value, key))) return false;
  const hasStateNonce = Object.hasOwn(value, 'StateNonce') && value.StateNonce !== undefined;
  const hasStateCiphertext = Object.hasOwn(value, 'StateCiphertext') && value.StateCiphertext !== undefined;
  if (hasStateNonce !== hasStateCiphertext) return false;
  const allowed = new Set([...requiredEnvelopeKeys, ...(hasStateNonce ? optionalEnvelopeKeys : [])]);
  return keys.every(key => allowed.has(key));
};
const validUUID = value => typeof value === 'string' && uuidPattern.test(value)
  && value !== '00000000-0000-0000-0000-000000000000';
const validDigest = value => typeof value === 'string' && digestPattern.test(value);
const validEpoch = n => Number.isSafeInteger(n) && n > 0;
const validKind = kind => kind === opaque || kind === prf;
const invalid = () => new Error('Invalid or unsupported Vase wallet envelope.');
const unlockFailure = () => new Error('Could not unlock this Vase wallet with the selected credential.');

function requireBytes(value, length) {
  if (!(value instanceof Uint8Array) || value.byteLength !== length) throw invalid();
  return value;
}

function toB64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function fromB64(text, length) {
  if (typeof text !== 'string' || text.length !== Math.ceil(length / 3) * 4) throw invalid();
  let value;
  try { value = Uint8Array.from(atob(text), c => c.charCodeAt(0)); } catch { throw invalid(); }
  // Reject noncanonical encodings, ignored whitespace, or truncated values.
  if (value.byteLength !== length || toB64(value) !== text) throw invalid();
  return value;
}

function fromB64Bounded(text, minLength, maxLength) {
  const maxEncodedLen = Math.ceil(maxLength / 3) * 4;
  if (typeof text !== 'string' || !text.length || text.length > maxEncodedLen || text.length % 4 !== 0) {
    throw invalid();
  }
  let value;
  try {
    const binary = atob(text);
    if (binary.length < minLength || binary.length > maxLength) throw invalid();
    value = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) value[i] = binary.charCodeAt(i);
  } catch {
    throw invalid();
  }
  if (toB64(value) !== text) throw invalid();
  return value;
}

/** Strict RFC 4648 unpadded URL-safe OPAQUE export from the client library. */
export function decodeOpaqueExportKey(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(text)) throw invalid();
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '==';
  return fromB64(padded, 64);
}

/** Use this versioned input for PRF enrollment and subsequent authentications. */
export async function walletPrfInput() {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode('lotus.wallet.webauthn.prf:v1')));
}

function scopeValues(scope) {
  return scopeKeys.map(key => scope[key]);
}

export function validateWalletScope(scope) {
  if (!sameKeys(scope, scopeKeys) || !validUUID(scope.AccountID) || !validUUID(scope.WalletID)
      || typeof scope.ProfileID !== 'string' || !profilePattern.test(scope.ProfileID)
      || ![scope.ChainID, scope.Genesis, scope.Checkpoint].every(validDigest)) throw invalid();
  return Object.fromEntries(scopeKeys.map(key => [key, scope[key]]));
}

// A wallet UUID is an opaque client-side identity commitment. High-entropy
// wallet seed input is required; the account and precise network context prevent
// the same seed from producing a common identifier across accounts/networks.
// The truncated digest is for recovery identity verification, not encryption.
export async function deriveAccountWalletId(networkScope, seed) {
  requireBytes(seed, 32);
  const scope = validateWalletScope({ ...networkScope, WalletID: '00000000-0000-8000-8000-000000000000' });
  const context = encoder.encode(JSON.stringify(['lotus/vase/wallet-id/v1', scope.AccountID,
    scope.ProfileID, scope.ChainID, scope.Genesis, scope.Checkpoint]));
  const input = new Uint8Array(seed);
  let digest;
  let bytes;
  try {
    const key = await crypto.subtle.importKey('raw', input, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, context));
    bytes = digest.slice(0, 16);
    bytes[6] = (bytes[6] & 0x0f) | 0x80; // RFC 9562 UUIDv8
    bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
  } finally {
    input.fill(0);
    digest?.fill(0);
    bytes?.fill(0);
  }
}

export function validateWalletEnvelope(envelope) {
  if (!validEnvelopeKeys(envelope) || envelope.Version !== VERSION
      || !Array.isArray(envelope.Wraps) || !envelope.Wraps.length || envelope.Wraps.length > MAX_WRAPS) throw invalid();
  fromB64(envelope.SeedNonce, 12);
  fromB64(envelope.SeedCiphertext, 48);
  const hasState = Object.hasOwn(envelope, 'StateNonce') && envelope.StateNonce !== undefined;
  if (hasState) {
    fromB64(envelope.StateNonce, 12);
    fromB64Bounded(envelope.StateCiphertext, 16, MAX_STATE_CIPHERTEXT_BYTES);
  }
  const seen = new Set();
  const wraps = envelope.Wraps.map(wrap => {
    if (!sameKeys(wrap, wrapKeys) || !validKind(wrap.Kind) || !validUUID(wrap.CredentialID)
        || !validEpoch(wrap.KeyEpoch) || seen.has(wrap.CredentialID)) throw invalid();
    seen.add(wrap.CredentialID);
    fromB64(wrap.Salt, 32);
    fromB64(wrap.Nonce, 12);
    fromB64(wrap.Ciphertext, 48);
    return Object.fromEntries(wrapKeys.map(key => [key, wrap[key]]));
  });
  if (!wraps.some(wrap => wrap.Kind === opaque)) throw invalid();
  return {
    Version: VERSION,
    SeedNonce: envelope.SeedNonce,
    SeedCiphertext: envelope.SeedCiphertext,
    Wraps: wraps,
    ...(hasState ? { StateNonce: envelope.StateNonce, StateCiphertext: envelope.StateCiphertext } : {}),
  };
}

function validateCredential(credential) {
  if (!credential || !validKind(credential.kind) || !validUUID(credential.credentialId)
      || !validEpoch(credential.keyEpoch)) throw invalid();
  requireBytes(credential.secret, credential.kind === opaque ? 64 : 32);
  return credential;
}

function context(tag, scope, ...fields) {
  return encoder.encode(JSON.stringify([tag, VERSION, ...scopeValues(scope), ...fields]));
}

const seedAAD = (scope, seedNonce) => context(seedContext, scope, seedNonce);
const stateAAD = (scope, stateNonce) => context(stateContext, scope, stateNonce);
const wrapAAD = (scope, envelope, kind, id, epoch) => context(wrapContext, scope,
  envelope.SeedNonce, envelope.SeedCiphertext, kind, id, epoch);
const keyInfo = (scope, kind, id, epoch) => context(derivationContext, scope, kind, id, epoch);
const random = size => crypto.getRandomValues(new Uint8Array(size));
const gcm = (nonce, aad) => ({ name: 'AES-GCM', iv: nonce, additionalData: aad, tagLength: 128 });

async function seedKey(dek, usages) {
  return crypto.subtle.importKey('raw', requireBytes(dek, 32), 'AES-GCM', false, usages);
}

async function wrappingKey(scope, credential, salt, usages) {
  const material = await crypto.subtle.importKey('raw', credential.secret, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({
    name: 'HKDF', hash: 'SHA-256', salt,
    info: keyInfo(scope, credential.kind, credential.credentialId, credential.keyEpoch),
  }, material, { name: 'AES-GCM', length: 256 }, false, usages);
}

async function makeWrap(scope, envelope, dek, credential) {
  const { kind, credentialId, keyEpoch } = validateCredential(credential);
  const salt = random(32);
  const nonce = random(12);
  const key = await wrappingKey(scope, credential, salt, ['encrypt']);
  const ciphertext = await crypto.subtle.encrypt(gcm(nonce, wrapAAD(scope, envelope, kind, credentialId, keyEpoch)), key, dek);
  return { Kind: kind, CredentialID: credentialId, KeyEpoch: keyEpoch, Salt: toB64(salt), Nonce: toB64(nonce),
    Ciphertext: toB64(new Uint8Array(ciphertext)) };
}

async function decryptSeed(scope, envelope, dek) {
  const key = await seedKey(dek, ['decrypt']);
  return new Uint8Array(await crypto.subtle.decrypt(
    gcm(fromB64(envelope.SeedNonce, 12), seedAAD(scope, envelope.SeedNonce)), key,
    fromB64(envelope.SeedCiphertext, 48),
  ));
}

async function encryptState(scope, dek, stateBytes) {
  if (!(stateBytes instanceof Uint8Array) || stateBytes.byteLength > MAX_STATE_PLAINTEXT_BYTES) {
    throw invalid();
  }
  const nonce = random(12);
  const encodedNonce = toB64(nonce);
  const key = await seedKey(dek, ['encrypt']);
  const ciphertext = await crypto.subtle.encrypt(
    gcm(nonce, stateAAD(scope, encodedNonce)),
    key,
    stateBytes,
  );
  return {
    StateNonce: encodedNonce,
    StateCiphertext: toB64(new Uint8Array(ciphertext)),
  };
}

async function decryptState(scope, envelope, dek) {
  if (!Object.hasOwn(envelope, 'StateNonce') || envelope.StateNonce === undefined) {
    return undefined;
  }
  const key = await seedKey(dek, ['decrypt']);
  return new Uint8Array(await crypto.subtle.decrypt(
    gcm(fromB64(envelope.StateNonce, 12), stateAAD(scope, envelope.StateNonce)),
    key,
    fromB64Bounded(envelope.StateCiphertext, 16, MAX_STATE_CIPHERTEXT_BYTES),
  ));
}

async function assertWalletIdentity(scope, seed) {
  if (scope.WalletID !== await deriveAccountWalletId(scope, seed)) throw invalid();
}

export async function createWalletEnvelope(scope, seed, credential, options = {}) {
  scope = validateWalletScope(scope);
  requireBytes(seed, 32);
  validateCredential(credential);
  if (credential.kind !== opaque) throw invalid();
  const hasStateBundle = options?.stateBundle !== undefined && options?.stateBundle !== null;
  if (hasStateBundle && (!(options.stateBundle instanceof Uint8Array) || options.stateBundle.byteLength > MAX_STATE_PLAINTEXT_BYTES)) {
    throw invalid();
  }
  // Copy caller-owned bytes before the first async operation; caller owns its
  // original seed lifetime. The temporary copy is cleaned on every exit.
  const secretSeed = new Uint8Array(seed);
  const dek = random(32);
  try {
    await assertWalletIdentity(scope, secretSeed);
    const nonce = random(12);
    const encodedNonce = toB64(nonce);
    const key = await seedKey(dek, ['encrypt']);
    const ciphertext = await crypto.subtle.encrypt(gcm(nonce, seedAAD(scope, encodedNonce)), key, secretSeed);
    const envelope = {
      Version: VERSION,
      SeedNonce: encodedNonce,
      SeedCiphertext: toB64(new Uint8Array(ciphertext)),
      Wraps: [],
    };
    if (hasStateBundle) {
      const sealedState = await encryptState(scope, dek, options.stateBundle);
      envelope.StateNonce = sealedState.StateNonce;
      envelope.StateCiphertext = sealedState.StateCiphertext;
    }
    envelope.Wraps.push(await makeWrap(scope, envelope, dek, credential));
    return verifyNewWrap(scope, envelope, credential);
  } finally {
    dek.fill(0);
    secretSeed.fill(0);
  }
}

/**
 * This returns the local plaintext seed and DEK (plus optional `stateBundle`
 * protobuf bytes when `StateNonce`/`StateCiphertext` are present). Only the
 * calling unlocked wallet may retain them in memory, and it must zero them on
 * lock/pagehide. Do not forward or serialize either value.
 */
export async function unlockWalletEnvelope(scope, envelope, credential) {
  scope = validateWalletScope(scope);
  envelope = validateWalletEnvelope(envelope);
  validateCredential(credential);
  const wrap = envelope.Wraps.find(w => w.Kind === credential.kind
    && w.CredentialID === credential.credentialId && w.KeyEpoch === credential.keyEpoch);
  if (!wrap) throw unlockFailure();
  let dek;
  let seed;
  try {
    const key = await wrappingKey(scope, credential, fromB64(wrap.Salt, 32), ['decrypt']);
    dek = new Uint8Array(await crypto.subtle.decrypt(
      gcm(fromB64(wrap.Nonce, 12), wrapAAD(scope, envelope, wrap.Kind, wrap.CredentialID, wrap.KeyEpoch)),
      key, fromB64(wrap.Ciphertext, 48),
    ));
    seed = await decryptSeed(scope, envelope, dek);
    await assertWalletIdentity(scope, seed);
    const stateBundle = await decryptState(scope, envelope, dek);
    return stateBundle !== undefined ? { seed, dek, stateBundle } : { seed, dek };
  } catch {
    seed?.fill(0);
    dek?.fill(0);
    throw unlockFailure();
  }
}

async function verifyUnlocked(scope, envelope, unlocked) {
  requireBytes(unlocked?.seed, 32);
  requireBytes(unlocked?.dek, 32);
  let plaintext;
  try {
    plaintext = await decryptSeed(scope, envelope, unlocked.dek);
    await assertWalletIdentity(scope, plaintext);
    let difference = 0;
    for (let i = 0; i < 32; i++) difference |= plaintext[i] ^ unlocked.seed[i];
    if (difference !== 0) throw unlockFailure();
  } catch {
    throw unlockFailure();
  } finally { plaintext?.fill(0); }
}

/**
 * Attaches or updates the optional AES-256-GCM encrypted `WalletStateBundle`
 * (`StateNonce` + `StateCiphertext`) on an unlocked envelope without rotating
 * the seed or credential wraps. Pass `null` to clear state ciphertext.
 */
export async function updateWalletEnvelopeState(scope, envelope, unlocked, stateBytes) {
  scope = validateWalletScope(scope);
  envelope = validateWalletEnvelope(envelope);
  await verifyUnlocked(scope, envelope, unlocked);
  if (stateBytes === null) {
    delete envelope.StateNonce;
    delete envelope.StateCiphertext;
    return validateWalletEnvelope(envelope);
  }
  const sealedState = await encryptState(scope, unlocked.dek, stateBytes);
  envelope.StateNonce = sealedState.StateNonce;
  envelope.StateCiphertext = sealedState.StateCiphertext;
  return validateWalletEnvelope(envelope);
}

/** Add an independent wrap without mutating the original envelope. */
export async function enrollWalletWrap(scope, envelope, unlocked, credential) {
  scope = validateWalletScope(scope);
  envelope = validateWalletEnvelope(envelope);
  validateCredential(credential);
  if (envelope.Wraps.length >= MAX_WRAPS || envelope.Wraps.some(w => w.CredentialID === credential.credentialId)) throw invalid();
  await verifyUnlocked(scope, envelope, unlocked);
  envelope.Wraps.push(await makeWrap(scope, envelope, unlocked.dek, credential));
  return verifyNewWrap(scope, envelope, credential);
}

/** Remove a wrapper only while the wallet is actually unlocked. */
export async function removeWalletWrap(scope, envelope, unlocked, credentialId) {
  scope = validateWalletScope(scope);
  envelope = validateWalletEnvelope(envelope);
  if (!validUUID(credentialId) || !envelope.Wraps.some(w => w.CredentialID === credentialId)) throw invalid();
  await verifyUnlocked(scope, envelope, unlocked);
  envelope.Wraps = envelope.Wraps.filter(w => w.CredentialID !== credentialId);
  // This also prevents removal of the last OPAQUE recovery option.
  return validateWalletEnvelope(envelope);
}

/**
 * Rotate a wrapper only from an unlocked wallet. The new credential may use
 * its own opaque ID; the old one is retired after the new wrap is produced.
 * The caller must coordinate account activation and remote CAS separately.
 */
export async function rotateWalletWrap(scope, envelope, unlocked, credential, replaceCredentialId = credential?.credentialId) {
  scope = validateWalletScope(scope);
  envelope = validateWalletEnvelope(envelope);
  validateCredential(credential);
  const prior = envelope.Wraps.find(w => w.CredentialID === replaceCredentialId);
  if (!prior || prior.Kind !== credential.kind
      || (replaceCredentialId === credential.credentialId && credential.keyEpoch <= prior.KeyEpoch)
      || envelope.Wraps.some(w => w.CredentialID === credential.credentialId && w !== prior)) throw invalid();
  await verifyUnlocked(scope, envelope, unlocked);
  const next = await makeWrap(scope, envelope, unlocked.dek, credential);
  envelope.Wraps = envelope.Wraps.map(w => w === prior ? next : w);
  return verifyNewWrap(scope, envelope, credential);
}

async function verifyNewWrap(scope, envelope, credential) {
  const normalized = validateWalletEnvelope(envelope);
  const opened = await unlockWalletEnvelope(scope, normalized, credential);
  opened.seed.fill(0);
  opened.dek.fill(0);
  return normalized;
}

export async function walletEnvelopeDigest(envelope) {
  const normalized = validateWalletEnvelope(envelope);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(normalized))));
  return Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
}
