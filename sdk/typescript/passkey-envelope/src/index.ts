/**
 * Transport-free 2-layer DEK+KEK WebAuthn PRF & OPAQUE wallet envelope primitive.
 *
 * - Passwords, OPAQUE export keys, WebAuthn PRF outputs, seed, and DEK stay on
 *   the caller's device.
 * - Supports both Vase's 6-field `WalletScope` (100% wire-compatible with Vase's
 *   Go backup service) and generic `aad`-bound or scope-less local passkey vaults
 *   via configurable `requireOpaqueWrap`.
 */

export const ENVELOPE_VERSION = 1;
export const MAX_ENVELOPE_WRAPS = 16;
export const MAX_STATE_CIPHERTEXT_BYTES = 256 * 1024;
export const MAX_STATE_PLAINTEXT_BYTES = MAX_STATE_CIPHERTEXT_BYTES - 16;
export const DEFAULT_PRF_DOMAIN_TAG = 'lotus.wallet.webauthn.prf:v1';

export type WalletWrapKind = 'opaque-export' | 'webauthn-prf';

export interface WalletScope {
  readonly AccountID: string;
  readonly WalletID: string;
  readonly ProfileID: string;
  readonly ChainID: string;
  readonly Genesis: string;
  readonly Checkpoint: string;
}

export type NetworkWalletScope = Omit<WalletScope, 'WalletID'>;

export interface WalletEnvelopeWrap {
  readonly Kind: WalletWrapKind;
  readonly CredentialID: string;
  readonly KeyEpoch: number;
  readonly Salt: string;
  readonly Nonce: string;
  readonly Ciphertext: string;
}

export interface WalletEnvelope {
  readonly Version: 1;
  readonly SeedNonce: string;
  readonly SeedCiphertext: string;
  readonly Wraps: WalletEnvelopeWrap[];
  readonly StateNonce?: string;
  readonly StateCiphertext?: string;
}

export interface WalletWrapCredential {
  readonly kind: WalletWrapKind;
  readonly credentialId: string;
  readonly keyEpoch: number;
  readonly secret: Uint8Array;
}

export interface UnlockedWalletEnvelope {
  readonly seed: Uint8Array;
  readonly dek: Uint8Array;
  readonly stateBundle?: Uint8Array;
}

export interface EnvelopePolicyOptions {
  /**
   * Optional additional authenticated data bound into seed, state, and wrap AAD
   * when `scope` is omitted (`null` / `undefined`). Ignored when `scope` is supplied.
   */
  readonly aad?: Uint8Array | string;
  /**
   * When `true` (default when `scope` is provided), enforces that at least one
   * `opaque-export` wrap is present on creation, validation, and wrap removal.
   * Set to `false` for pure `webauthn-prf` passkey-only envelopes.
   */
  readonly requireOpaqueWrap?: boolean;
}

export interface CreateWalletEnvelopeOptions extends EnvelopePolicyOptions {
  /** Optional encrypted state blob (up to `MAX_STATE_PLAINTEXT_BYTES`). */
  readonly stateBundle?: Uint8Array | null;
}

const encoder = new TextEncoder();
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digestPattern = /^[0-9a-f]{64}$/;
const profilePattern = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const scopeKeys = ['AccountID', 'WalletID', 'ProfileID', 'ChainID', 'Genesis', 'Checkpoint'] as const;
const requiredEnvelopeKeys = ['Version', 'SeedNonce', 'SeedCiphertext', 'Wraps'] as const;
const optionalEnvelopeKeys = ['StateNonce', 'StateCiphertext'] as const;
const wrapKeys = ['Kind', 'CredentialID', 'KeyEpoch', 'Salt', 'Nonce', 'Ciphertext'] as const;
const OPAQUE_KIND: WalletWrapKind = 'opaque-export';
const PRF_KIND: WalletWrapKind = 'webauthn-prf';
const SEED_CONTEXT = 'lotus/vase/seed-envelope/v1';
const STATE_CONTEXT = 'lotus/vase/state-envelope/v1';
const WRAP_CONTEXT = 'lotus/vase/dek-wrap/v1';
const DERIVATION_CONTEXT = 'lotus/vase/dek-wrap-key/v1';

function sameKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value as Record<string, unknown>).length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

function validEnvelopeKeys(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (!requiredEnvelopeKeys.every((key) => Object.prototype.hasOwnProperty.call(obj, key))) {
    return false;
  }
  const hasStateNonce =
    Object.prototype.hasOwnProperty.call(obj, 'StateNonce') && obj.StateNonce !== undefined;
  const hasStateCiphertext =
    Object.prototype.hasOwnProperty.call(obj, 'StateCiphertext') &&
    obj.StateCiphertext !== undefined;
  if (hasStateNonce !== hasStateCiphertext) return false;
  const allowed = new Set<string>([
    ...requiredEnvelopeKeys,
    ...(hasStateNonce ? optionalEnvelopeKeys : []),
  ]);
  return keys.every((key) => allowed.has(key));
}

function validUUID(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    uuidPattern.test(value) &&
    value !== '00000000-0000-0000-0000-000000000000'
  );
}

function validDigest(value: unknown): value is string {
  return typeof value === 'string' && digestPattern.test(value);
}

function validEpoch(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
}

function validKind(kind: unknown): kind is WalletWrapKind {
  return kind === OPAQUE_KIND || kind === PRF_KIND;
}

function invalid(message = 'Invalid or unsupported wallet envelope.'): Error {
  return new Error(message);
}

function unlockFailure(): Error {
  return new Error('Could not unlock this wallet envelope with the selected credential.');
}

function requireBytes(value: unknown, length: number): Uint8Array {
  if (!(value instanceof Uint8Array) || value.byteLength !== length) throw invalid();
  return value;
}

function toB64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function fromB64(text: unknown, length: number): Uint8Array {
  if (typeof text !== 'string' || text.length !== Math.ceil(length / 3) * 4) throw invalid();
  let value: Uint8Array;
  try {
    value = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  } catch {
    throw invalid();
  }
  if (value.byteLength !== length || toB64(value) !== text) throw invalid();
  return value;
}

function fromB64Bounded(text: unknown, minLength: number, maxLength: number): Uint8Array {
  const maxEncodedLen = Math.ceil(maxLength / 3) * 4;
  if (
    typeof text !== 'string' ||
    !text.length ||
    text.length > maxEncodedLen ||
    text.length % 4 !== 0
  ) {
    throw invalid();
  }
  let value: Uint8Array;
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

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

function toArrayBufferView(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

/** Strict RFC 4648 unpadded URL-safe 64-byte OPAQUE export key decoder. */
export function decodeOpaqueExportKey(text: string): Uint8Array {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(text)) throw invalid();
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '==';
  return fromB64(padded, 64);
}

/**
 * Computes the deterministic 32-byte WebAuthn PRF `eval.first` input for a
 * versioned domain tag (`SHA-256(UTF8(domainTag))`).
 * Defaults to `'lotus.wallet.webauthn.prf:v1'`.
 */
export async function walletPrfInput(
  domainTag: string = DEFAULT_PRF_DOMAIN_TAG,
): Promise<Uint8Array> {
  if (typeof domainTag !== 'string' || domainTag.length === 0 || domainTag.length > 256) {
    throw invalid('PRF domain tag must be a non-empty string.');
  }
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(domainTag)));
}

export function validateWalletScope(scope: unknown): WalletScope {
  if (!sameKeys(scope, scopeKeys)) throw invalid();
  const s = scope as Record<string, unknown>;
  if (
    !validUUID(s.AccountID) ||
    !validUUID(s.WalletID) ||
    typeof s.ProfileID !== 'string' ||
    !profilePattern.test(s.ProfileID) ||
    ![s.ChainID, s.Genesis, s.Checkpoint].every(validDigest)
  ) {
    throw invalid();
  }
  return {
    AccountID: s.AccountID as string,
    WalletID: s.WalletID as string,
    ProfileID: s.ProfileID as string,
    ChainID: s.ChainID as string,
    Genesis: s.Genesis as string,
    Checkpoint: s.Checkpoint as string,
  };
}

/**
 * Deterministically derives a client-side RFC 9562 UUIDv8 wallet identity
 * commitment from the network scope and 32-byte wallet seed.
 */
export async function deriveAccountWalletId(
  networkScope: NetworkWalletScope,
  seed: Uint8Array,
): Promise<string> {
  requireBytes(seed, 32);
  const scope = validateWalletScope({
    ...networkScope,
    WalletID: '00000000-0000-8000-8000-000000000000',
  });
  const ctx = encoder.encode(
    JSON.stringify([
      'lotus/vase/wallet-id/v1',
      scope.AccountID,
      scope.ProfileID,
      scope.ChainID,
      scope.Genesis,
      scope.Checkpoint,
    ]),
  );
  const input = toArrayBufferView(seed);
  let digest: Uint8Array | undefined;
  let bytes: Uint8Array | undefined;
  try {
    const key = await crypto.subtle.importKey(
      'raw',
      input,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, ctx));
    bytes = digest.slice(0, 16);
    bytes[6] = (bytes[6]! & 0x0f) | 0x80; // RFC 9562 UUIDv8
    bytes[8] = (bytes[8]! & 0x3f) | 0x80; // RFC 4122 variant
    const hex = bytesToHex(bytes);
    return [
      hex.slice(0, 8),
      hex.slice(8, 12),
      hex.slice(12, 16),
      hex.slice(16, 20),
      hex.slice(20),
    ].join('-');
  } finally {
    input.fill(0);
    digest?.fill(0);
    bytes?.fill(0);
  }
}

function resolveRequireOpaqueWrap(
  scope: WalletScope | null | undefined,
  options?: EnvelopePolicyOptions,
): boolean {
  if (options?.requireOpaqueWrap !== undefined) {
    return options.requireOpaqueWrap;
  }
  return scope !== null && scope !== undefined;
}

export function validateWalletEnvelope(
  envelope: unknown,
  options?: { readonly requireOpaqueWrap?: boolean },
): WalletEnvelope {
  const requireOpaque = options?.requireOpaqueWrap ?? true;
  if (!validEnvelopeKeys(envelope)) throw invalid();
  const raw = envelope as Record<string, unknown>;
  if (
    raw.Version !== ENVELOPE_VERSION ||
    !Array.isArray(raw.Wraps) ||
    !raw.Wraps.length ||
    raw.Wraps.length > MAX_ENVELOPE_WRAPS
  ) {
    throw invalid();
  }
  fromB64(raw.SeedNonce, 12);
  fromB64(raw.SeedCiphertext, 48);
  const hasState =
    Object.prototype.hasOwnProperty.call(raw, 'StateNonce') && raw.StateNonce !== undefined;
  if (hasState) {
    fromB64(raw.StateNonce, 12);
    fromB64Bounded(raw.StateCiphertext, 16, MAX_STATE_CIPHERTEXT_BYTES);
  }
  const seen = new Set<string>();
  const wraps: WalletEnvelopeWrap[] = raw.Wraps.map((wrap) => {
    if (!sameKeys(wrap, wrapKeys)) throw invalid();
    const w = wrap as Record<string, unknown>;
    if (
      !validKind(w.Kind) ||
      !validUUID(w.CredentialID) ||
      !validEpoch(w.KeyEpoch) ||
      seen.has(w.CredentialID)
    ) {
      throw invalid();
    }
    seen.add(w.CredentialID);
    fromB64(w.Salt, 32);
    fromB64(w.Nonce, 12);
    fromB64(w.Ciphertext, 48);
    return {
      Kind: w.Kind,
      CredentialID: w.CredentialID,
      KeyEpoch: w.KeyEpoch,
      Salt: w.Salt as string,
      Nonce: w.Nonce as string,
      Ciphertext: w.Ciphertext as string,
    };
  });
  if (requireOpaque && !wraps.some((w) => w.Kind === OPAQUE_KIND)) throw invalid();
  return {
    Version: ENVELOPE_VERSION,
    SeedNonce: raw.SeedNonce as string,
    SeedCiphertext: raw.SeedCiphertext as string,
    Wraps: wraps,
    ...(hasState
      ? {
          StateNonce: raw.StateNonce as string,
          StateCiphertext: raw.StateCiphertext as string,
        }
      : {}),
  };
}

function validateCredential(credential: WalletWrapCredential): WalletWrapCredential {
  if (
    !credential ||
    !validKind(credential.kind) ||
    !validUUID(credential.credentialId) ||
    !validEpoch(credential.keyEpoch)
  ) {
    throw invalid();
  }
  requireBytes(credential.secret, credential.kind === OPAQUE_KIND ? 64 : 32);
  return credential;
}

function encodeAadBinding(
  scope: WalletScope | null | undefined,
  aad?: Uint8Array | string,
): string[] {
  if (scope) {
    return scopeKeys.map((key) => scope[key]);
  }
  if (aad === undefined) {
    return [''];
  }
  if (typeof aad === 'string') {
    return [aad];
  }
  if (aad instanceof Uint8Array) {
    return [bytesToHex(aad)];
  }
  throw invalid('AAD must be a string or Uint8Array.');
}

function buildContext(
  tag: string,
  scope: WalletScope | null | undefined,
  aad: Uint8Array | string | undefined,
  ...fields: unknown[]
): Uint8Array<ArrayBuffer> {
  const binding = encodeAadBinding(scope, aad);
  return toArrayBufferView(
    encoder.encode(JSON.stringify([tag, ENVELOPE_VERSION, ...binding, ...fields])),
  );
}

const seedAAD = (
  scope: WalletScope | null | undefined,
  aad: Uint8Array | string | undefined,
  seedNonce: string,
) => buildContext(SEED_CONTEXT, scope, aad, seedNonce);

const stateAAD = (
  scope: WalletScope | null | undefined,
  aad: Uint8Array | string | undefined,
  stateNonce: string,
) => buildContext(STATE_CONTEXT, scope, aad, stateNonce);

const wrapAAD = (
  scope: WalletScope | null | undefined,
  aad: Uint8Array | string | undefined,
  envelope: Pick<WalletEnvelope, 'SeedNonce' | 'SeedCiphertext'>,
  kind: WalletWrapKind,
  id: string,
  epoch: number,
) =>
  buildContext(
    WRAP_CONTEXT,
    scope,
    aad,
    envelope.SeedNonce,
    envelope.SeedCiphertext,
    kind,
    id,
    epoch,
  );

const keyInfo = (
  scope: WalletScope | null | undefined,
  aad: Uint8Array | string | undefined,
  kind: WalletWrapKind,
  id: string,
  epoch: number,
) => buildContext(DERIVATION_CONTEXT, scope, aad, kind, id, epoch);

const randomBytes = (size: number): Uint8Array<ArrayBuffer> =>
  crypto.getRandomValues(new Uint8Array(size));

const gcmParams = (
  nonce: Uint8Array<ArrayBuffer>,
  aad: Uint8Array<ArrayBuffer>,
): AesGcmParams => ({
  name: 'AES-GCM',
  iv: nonce,
  additionalData: aad,
  tagLength: 128,
});

async function importSeedKey(dek: Uint8Array, usages: KeyUsage[]): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    toArrayBufferView(requireBytes(dek, 32)),
    'AES-GCM',
    false,
    usages,
  );
}

async function deriveWrappingKey(
  scope: WalletScope | null | undefined,
  aad: Uint8Array | string | undefined,
  credential: WalletWrapCredential,
  salt: Uint8Array<ArrayBuffer>,
  usages: KeyUsage[],
): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    'raw',
    toArrayBufferView(credential.secret),
    'HKDF',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt,
      info: keyInfo(scope, aad, credential.kind, credential.credentialId, credential.keyEpoch),
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    usages,
  );
}

async function makeWrap(
  scope: WalletScope | null | undefined,
  aad: Uint8Array | string | undefined,
  envelope: Pick<WalletEnvelope, 'SeedNonce' | 'SeedCiphertext'>,
  dek: Uint8Array,
  credential: WalletWrapCredential,
): Promise<WalletEnvelopeWrap> {
  const { kind, credentialId, keyEpoch } = validateCredential(credential);
  const salt = randomBytes(32);
  const nonce = randomBytes(12);
  const key = await deriveWrappingKey(scope, aad, credential, salt, ['encrypt']);
  const ciphertext = await crypto.subtle.encrypt(
    gcmParams(nonce, wrapAAD(scope, aad, envelope, kind, credentialId, keyEpoch)),
    key,
    toArrayBufferView(dek),
  );
  return {
    Kind: kind,
    CredentialID: credentialId,
    KeyEpoch: keyEpoch,
    Salt: toB64(salt),
    Nonce: toB64(nonce),
    Ciphertext: toB64(new Uint8Array(ciphertext)),
  };
}

async function decryptSeed(
  scope: WalletScope | null | undefined,
  aad: Uint8Array | string | undefined,
  envelope: WalletEnvelope,
  dek: Uint8Array,
): Promise<Uint8Array> {
  const key = await importSeedKey(dek, ['decrypt']);
  return new Uint8Array(
    await crypto.subtle.decrypt(
      gcmParams(
        toArrayBufferView(fromB64(envelope.SeedNonce, 12)),
        seedAAD(scope, aad, envelope.SeedNonce),
      ),
      key,
      toArrayBufferView(fromB64(envelope.SeedCiphertext, 48)),
    ),
  );
}

async function encryptState(
  scope: WalletScope | null | undefined,
  aad: Uint8Array | string | undefined,
  dek: Uint8Array,
  stateBytes: Uint8Array,
): Promise<{ StateNonce: string; StateCiphertext: string }> {
  if (!(stateBytes instanceof Uint8Array) || stateBytes.byteLength > MAX_STATE_PLAINTEXT_BYTES) {
    throw invalid();
  }
  const nonce = randomBytes(12);
  const encodedNonce = toB64(nonce);
  const key = await importSeedKey(dek, ['encrypt']);
  const ciphertext = await crypto.subtle.encrypt(
    gcmParams(nonce, stateAAD(scope, aad, encodedNonce)),
    key,
    toArrayBufferView(stateBytes),
  );
  return {
    StateNonce: encodedNonce,
    StateCiphertext: toB64(new Uint8Array(ciphertext)),
  };
}

async function decryptState(
  scope: WalletScope | null | undefined,
  aad: Uint8Array | string | undefined,
  envelope: WalletEnvelope,
  dek: Uint8Array,
): Promise<Uint8Array | undefined> {
  if (envelope.StateNonce === undefined || envelope.StateCiphertext === undefined) {
    return undefined;
  }
  const key = await importSeedKey(dek, ['decrypt']);
  return new Uint8Array(
    await crypto.subtle.decrypt(
      gcmParams(
        toArrayBufferView(fromB64(envelope.StateNonce, 12)),
        stateAAD(scope, aad, envelope.StateNonce),
      ),
      key,
      toArrayBufferView(fromB64Bounded(envelope.StateCiphertext, 16, MAX_STATE_CIPHERTEXT_BYTES)),
    ),
  );
}

async function assertWalletIdentity(
  scope: WalletScope | null | undefined,
  seed: Uint8Array,
): Promise<void> {
  if (!scope) return;
  if (scope.WalletID !== (await deriveAccountWalletId(scope, seed))) {
    throw invalid();
  }
}

/**
 * Creates a new 2-layer DEK+KEK encrypted wallet envelope around a 32-byte seed
 * (plus optional `stateBundle`).
 */
export async function createWalletEnvelope(
  scope: WalletScope | null | undefined,
  seed: Uint8Array,
  credential: WalletWrapCredential,
  options: CreateWalletEnvelopeOptions = {},
): Promise<WalletEnvelope> {
  const normalizedScope = scope ? validateWalletScope(scope) : null;
  const requireOpaqueWrap = resolveRequireOpaqueWrap(normalizedScope, options);
  requireBytes(seed, 32);
  validateCredential(credential);
  if (requireOpaqueWrap && credential.kind !== OPAQUE_KIND) throw invalid();

  const hasStateBundle = options.stateBundle !== undefined && options.stateBundle !== null;
  if (
    hasStateBundle &&
    (!(options.stateBundle instanceof Uint8Array) ||
      options.stateBundle.byteLength > MAX_STATE_PLAINTEXT_BYTES)
  ) {
    throw invalid();
  }

  const secretSeed = toArrayBufferView(seed);
  const dek = randomBytes(32);
  try {
    await assertWalletIdentity(normalizedScope, secretSeed);
    const nonce = randomBytes(12);
    const encodedNonce = toB64(nonce);
    const key = await importSeedKey(dek, ['encrypt']);
    const ciphertext = await crypto.subtle.encrypt(
      gcmParams(nonce, seedAAD(normalizedScope, options.aad, encodedNonce)),
      key,
      secretSeed,
    );
    const draft: {
      Version: 1;
      SeedNonce: string;
      SeedCiphertext: string;
      Wraps: WalletEnvelopeWrap[];
      StateNonce?: string;
      StateCiphertext?: string;
    } = {
      Version: ENVELOPE_VERSION,
      SeedNonce: encodedNonce,
      SeedCiphertext: toB64(new Uint8Array(ciphertext)),
      Wraps: [],
    };
    if (hasStateBundle && options.stateBundle) {
      const sealedState = await encryptState(normalizedScope, options.aad, dek, options.stateBundle);
      draft.StateNonce = sealedState.StateNonce;
      draft.StateCiphertext = sealedState.StateCiphertext;
    }
    draft.Wraps.push(await makeWrap(normalizedScope, options.aad, draft, dek, credential));
    return verifyNewWrap(normalizedScope, draft, credential, {
      aad: options.aad,
      requireOpaqueWrap,
    });
  } finally {
    dek.fill(0);
    secretSeed.fill(0);
  }
}

/**
 * Unlocks a 2-layer DEK+KEK wallet envelope with a matching credential.
 * Caller owns the returned `seed` and `dek` buffers and must zero them on lock.
 */
export async function unlockWalletEnvelope(
  scope: WalletScope | null | undefined,
  envelope: WalletEnvelope,
  credential: WalletWrapCredential,
  options: EnvelopePolicyOptions = {},
): Promise<UnlockedWalletEnvelope> {
  const normalizedScope = scope ? validateWalletScope(scope) : null;
  const requireOpaqueWrap = resolveRequireOpaqueWrap(normalizedScope, options);
  const normalizedEnv = validateWalletEnvelope(envelope, { requireOpaqueWrap });
  validateCredential(credential);

  const wrap = normalizedEnv.Wraps.find(
    (w) =>
      w.Kind === credential.kind &&
      w.CredentialID === credential.credentialId &&
      w.KeyEpoch === credential.keyEpoch,
  );
  if (!wrap) throw unlockFailure();

  let dek: Uint8Array | undefined;
  let seed: Uint8Array | undefined;
  try {
    const key = await deriveWrappingKey(
      normalizedScope,
      options.aad,
      credential,
      toArrayBufferView(fromB64(wrap.Salt, 32)),
      ['decrypt'],
    );
    dek = new Uint8Array(
      await crypto.subtle.decrypt(
        gcmParams(
          toArrayBufferView(fromB64(wrap.Nonce, 12)),
          wrapAAD(
            normalizedScope,
            options.aad,
            normalizedEnv,
            wrap.Kind,
            wrap.CredentialID,
            wrap.KeyEpoch,
          ),
        ),
        key,
        toArrayBufferView(fromB64(wrap.Ciphertext, 48)),
      ),
    );
    seed = await decryptSeed(normalizedScope, options.aad, normalizedEnv, dek);
    await assertWalletIdentity(normalizedScope, seed);
    const stateBundle = await decryptState(normalizedScope, options.aad, normalizedEnv, dek);
    return stateBundle !== undefined ? { seed, dek, stateBundle } : { seed, dek };
  } catch {
    seed?.fill(0);
    dek?.fill(0);
    throw unlockFailure();
  }
}

async function verifyUnlocked(
  scope: WalletScope | null | undefined,
  aad: Uint8Array | string | undefined,
  envelope: WalletEnvelope,
  unlocked: UnlockedWalletEnvelope,
): Promise<void> {
  requireBytes(unlocked?.seed, 32);
  requireBytes(unlocked?.dek, 32);
  let plaintext: Uint8Array | undefined;
  try {
    plaintext = await decryptSeed(scope, aad, envelope, unlocked.dek);
    await assertWalletIdentity(scope, plaintext);
    let difference = 0;
    for (let i = 0; i < 32; i += 1) difference |= plaintext[i]! ^ unlocked.seed[i]!;
    if (difference !== 0) throw unlockFailure();
  } catch {
    throw unlockFailure();
  } finally {
    plaintext?.fill(0);
  }
}

/**
 * Attaches, updates, or clears (`null`) the optional encrypted state blob on an
 * unlocked envelope without rotating the seed or credential wraps.
 */
export async function updateWalletEnvelopeState(
  scope: WalletScope | null | undefined,
  envelope: WalletEnvelope,
  unlocked: UnlockedWalletEnvelope,
  stateBytes: Uint8Array | null,
  options: EnvelopePolicyOptions = {},
): Promise<WalletEnvelope> {
  const normalizedScope = scope ? validateWalletScope(scope) : null;
  const requireOpaqueWrap = resolveRequireOpaqueWrap(normalizedScope, options);
  const normalizedEnv = validateWalletEnvelope(envelope, { requireOpaqueWrap });
  await verifyUnlocked(normalizedScope, options.aad, normalizedEnv, unlocked);

  if (stateBytes === null) {
    const next: WalletEnvelope = {
      Version: normalizedEnv.Version,
      SeedNonce: normalizedEnv.SeedNonce,
      SeedCiphertext: normalizedEnv.SeedCiphertext,
      Wraps: normalizedEnv.Wraps,
    };
    return validateWalletEnvelope(next, { requireOpaqueWrap });
  }
  const sealedState = await encryptState(normalizedScope, options.aad, unlocked.dek, stateBytes);
  return validateWalletEnvelope(
    {
      ...normalizedEnv,
      StateNonce: sealedState.StateNonce,
      StateCiphertext: sealedState.StateCiphertext,
    },
    { requireOpaqueWrap },
  );
}

/** Enrolls an additional independent credential wrap without mutating the input envelope. */
export async function enrollWalletWrap(
  scope: WalletScope | null | undefined,
  envelope: WalletEnvelope,
  unlocked: UnlockedWalletEnvelope,
  credential: WalletWrapCredential,
  options: EnvelopePolicyOptions = {},
): Promise<WalletEnvelope> {
  const normalizedScope = scope ? validateWalletScope(scope) : null;
  const requireOpaqueWrap = resolveRequireOpaqueWrap(normalizedScope, options);
  const normalizedEnv = validateWalletEnvelope(envelope, { requireOpaqueWrap });
  validateCredential(credential);
  if (
    normalizedEnv.Wraps.length >= MAX_ENVELOPE_WRAPS ||
    normalizedEnv.Wraps.some((w) => w.CredentialID === credential.credentialId)
  ) {
    throw invalid();
  }
  await verifyUnlocked(normalizedScope, options.aad, normalizedEnv, unlocked);
  const newWrap = await makeWrap(
    normalizedScope,
    options.aad,
    normalizedEnv,
    unlocked.dek,
    credential,
  );
  const updated: WalletEnvelope = {
    ...normalizedEnv,
    Wraps: [...normalizedEnv.Wraps, newWrap],
  };
  return verifyNewWrap(normalizedScope, updated, credential, {
    aad: options.aad,
    requireOpaqueWrap,
  });
}

/** Removes a wrap only while the wallet envelope is unlocked. */
export async function removeWalletWrap(
  scope: WalletScope | null | undefined,
  envelope: WalletEnvelope,
  unlocked: UnlockedWalletEnvelope,
  credentialId: string,
  options: EnvelopePolicyOptions = {},
): Promise<WalletEnvelope> {
  const normalizedScope = scope ? validateWalletScope(scope) : null;
  const requireOpaqueWrap = resolveRequireOpaqueWrap(normalizedScope, options);
  const normalizedEnv = validateWalletEnvelope(envelope, { requireOpaqueWrap });
  if (!validUUID(credentialId) || !normalizedEnv.Wraps.some((w) => w.CredentialID === credentialId)) {
    throw invalid();
  }
  await verifyUnlocked(normalizedScope, options.aad, normalizedEnv, unlocked);
  const updated: WalletEnvelope = {
    ...normalizedEnv,
    Wraps: normalizedEnv.Wraps.filter((w) => w.CredentialID !== credentialId),
  };
  return validateWalletEnvelope(updated, { requireOpaqueWrap });
}

/** Rotates an existing wrap in place only from an unlocked wallet envelope. */
export async function rotateWalletWrap(
  scope: WalletScope | null | undefined,
  envelope: WalletEnvelope,
  unlocked: UnlockedWalletEnvelope,
  credential: WalletWrapCredential,
  replaceCredentialId: string = credential.credentialId,
  options: EnvelopePolicyOptions = {},
): Promise<WalletEnvelope> {
  const normalizedScope = scope ? validateWalletScope(scope) : null;
  const requireOpaqueWrap = resolveRequireOpaqueWrap(normalizedScope, options);
  const normalizedEnv = validateWalletEnvelope(envelope, { requireOpaqueWrap });
  validateCredential(credential);
  const prior = normalizedEnv.Wraps.find((w) => w.CredentialID === replaceCredentialId);
  if (
    !prior ||
    prior.Kind !== credential.kind ||
    (replaceCredentialId === credential.credentialId && credential.keyEpoch <= prior.KeyEpoch) ||
    normalizedEnv.Wraps.some((w) => w.CredentialID === credential.credentialId && w !== prior)
  ) {
    throw invalid();
  }
  await verifyUnlocked(normalizedScope, options.aad, normalizedEnv, unlocked);
  const nextWrap = await makeWrap(
    normalizedScope,
    options.aad,
    normalizedEnv,
    unlocked.dek,
    credential,
  );
  const updated: WalletEnvelope = {
    ...normalizedEnv,
    Wraps: normalizedEnv.Wraps.map((w) => (w === prior ? nextWrap : w)),
  };
  return verifyNewWrap(normalizedScope, updated, credential, {
    aad: options.aad,
    requireOpaqueWrap,
  });
}

async function verifyNewWrap(
  scope: WalletScope | null,
  envelope: WalletEnvelope,
  credential: WalletWrapCredential,
  options: EnvelopePolicyOptions,
): Promise<WalletEnvelope> {
  const requireOpaqueWrap = resolveRequireOpaqueWrap(scope, options);
  const normalized = validateWalletEnvelope(envelope, { requireOpaqueWrap });
  const opened = await unlockWalletEnvelope(scope, normalized, credential, options);
  opened.seed.fill(0);
  opened.dek.fill(0);
  return normalized;
}
