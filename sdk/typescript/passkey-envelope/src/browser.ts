/**
 * Browser WebAuthn PRF adapter for `@givelotus/passkey-envelope`.
 *
 * Keeps the root `@givelotus/passkey-envelope` export 100% transport-free while
 * providing a single battle-tested browser WebAuthn PRF implementation shared
 * across Lotus web applications (handling standard `ArrayBuffer`, cross-realm
 * `[object ArrayBuffer]`, typed array views, and plain numeric byte arrays
 * returned by third-party credential managers).
 */

import { DEFAULT_PRF_DOMAIN_TAG, walletPrfInput } from './index.js';

export type PasskeyPrfErrorCode = 'cancelled' | 'unsupported' | 'prf' | 'failed';

/** Typed error for browser WebAuthn PRF operations. */
export class PasskeyPrfError extends Error {
  readonly code: PasskeyPrfErrorCode;

  constructor(code: PasskeyPrfErrorCode, message?: string) {
    super(message ?? `Passkey PRF error: ${code}`);
    this.name = 'PasskeyPrfError';
    this.code = code;
  }
}

export interface PasskeyPrfCredentialResult {
  readonly credentialId: Uint8Array;
  readonly prfEnabled?: boolean;
  readonly prfOutput?: Uint8Array;
}

export interface PasskeyPrfAssertionResult {
  readonly credentialId: Uint8Array;
  readonly prfOutput?: Uint8Array;
}

export interface CreatePasskeyPrfCredentialOptions {
  readonly rp: { readonly id: string; readonly name: string };
  readonly user: {
    readonly id: Uint8Array;
    readonly name: string;
    readonly displayName: string;
  };
  /** Optional WebAuthn challenge bytes; defaults to 32 random bytes. */
  readonly challenge?: Uint8Array;
  /** Explicit PRF `eval.first` salt bytes. Overrides `domainTag` when provided. */
  readonly prfSalt?: Uint8Array;
  /** Versioned PRF domain tag hashed via `walletPrfInput()` when `prfSalt` is omitted. */
  readonly domainTag?: string;
  /** Resident key requirement (defaults to `'required'`). */
  readonly residentKey?: ResidentKeyRequirement;
  /** User verification requirement (defaults to `'required'`). */
  readonly userVerification?: UserVerificationRequirement;
  /** Optional credential IDs to exclude from registration. */
  readonly excludeCredentialIds?: readonly Uint8Array[];
  /** Optional timeout in milliseconds. */
  readonly timeout?: number;
  /** Optional `navigator.credentials` override (for testing/DI). */
  readonly credentials?: Pick<CredentialsContainer, 'create'>;
  /** Optional Web Crypto override (for testing/DI). */
  readonly crypto?: Pick<Crypto, 'getRandomValues' | 'subtle'>;
}

export interface GetPasskeyPrfAssertionOptions {
  readonly rpId: string;
  /** Optional WebAuthn challenge bytes; defaults to 32 random bytes. */
  readonly challenge?: Uint8Array;
  /** Explicit PRF `eval.first` salt bytes. Overrides `domainTag` when provided. */
  readonly prfSalt?: Uint8Array;
  /** Versioned PRF domain tag hashed via `walletPrfInput()` when `prfSalt` is omitted. */
  readonly domainTag?: string;
  /** Optional per-credential PRF `evalByCredential` map (base64url credential ID -> salt bytes). */
  readonly prfEvalByCredential?: Readonly<Record<string, Uint8Array>>;
  /** Optional allowed credential IDs. Omitted when `omitAllowCredentials` is `true`. */
  readonly allowCredentialIds?: readonly Uint8Array[];
  /**
   * When `true`, omits `allowCredentials` even if `allowCredentialIds` is passed
   * so browsers and credential managers list all discoverable passkeys for `rpId`.
   */
  readonly omitAllowCredentials?: boolean;
  /** User verification requirement (defaults to `'required'`). */
  readonly userVerification?: UserVerificationRequirement;
  /** Optional timeout in milliseconds. */
  readonly timeout?: number;
  /**
   * When `true`, throws `PasskeyPrfError('prf')` if the assertion does not
   * include a valid 32-byte PRF output. Defaults to `false`.
   */
  readonly requirePrfOutput?: boolean;
  /** Optional `navigator.credentials` override (for testing/DI). */
  readonly credentials?: Pick<CredentialsContainer, 'get'>;
  /** Optional Web Crypto override (for testing/DI). */
  readonly crypto?: Pick<Crypto, 'getRandomValues' | 'subtle'>;
}

interface PrfExtensionResults {
  readonly prf?: {
    readonly enabled?: boolean;
    readonly results?: {
      readonly first?: unknown;
    };
  };
}

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const encoder = new TextEncoder();

/** Copies a `Uint8Array` into a standalone `ArrayBuffer` suitable for WebAuthn `BufferSource` inputs. */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/** Encodes bytes to unpadded RFC 4648 base64url. */
export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Decodes canonical unpadded RFC 4648 base64url text into bytes. */
export function base64UrlToBytes(text: string): Uint8Array {
  if (typeof text !== 'string' || !BASE64URL_RE.test(text) || text.length % 4 === 1) {
    throw new PasskeyPrfError('failed', 'Invalid base64url credential data.');
  }
  const padded =
    text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw new PasskeyPrfError('failed', 'Invalid base64url credential data.');
  }
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  if (bytesToBase64Url(out) !== text) {
    throw new PasskeyPrfError('failed', 'Non-canonical base64url credential data.');
  }
  return out;
}

/** Returns `true` when the current browser context supports WebAuthn + Web Crypto PRF operations. */
export function supportsPasskeyPrf(): boolean {
  return (
    globalThis.isSecureContext === true &&
    typeof globalThis.PublicKeyCredential !== 'undefined' &&
    typeof globalThis.navigator?.credentials?.create === 'function' &&
    typeof globalThis.navigator?.credentials?.get === 'function' &&
    typeof globalThis.crypto?.subtle?.digest === 'function' &&
    typeof globalThis.crypto?.subtle?.importKey === 'function' &&
    typeof globalThis.crypto?.subtle?.deriveKey === 'function' &&
    typeof globalThis.crypto?.subtle?.encrypt === 'function' &&
    typeof globalThis.crypto?.subtle?.decrypt === 'function' &&
    typeof globalThis.crypto?.getRandomValues === 'function'
  );
}

function copyPlainByteArray(
  raw: readonly unknown[],
  expectedLength?: number,
): Uint8Array | undefined {
  if (expectedLength !== undefined ? raw.length !== expectedLength : raw.length === 0) {
    return undefined;
  }
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(raw, i)) {
      bytes.fill(0);
      return undefined;
    }
    const byte: unknown = raw[i];
    if (typeof byte !== 'number' || !Number.isInteger(byte) || byte < 0 || byte > 255) {
      bytes.fill(0);
      return undefined;
    }
    bytes[i] = byte;
  }
  return bytes;
}

/**
 * Extracts a validated 32-byte WebAuthn PRF output from `ext.prf?.results?.first`.
 *
 * Accepts:
 * - `ArrayBuffer` (including cross-realm `[object ArrayBuffer]`)
 * - `ArrayBufferView` (`Uint8Array`, `DataView`, etc.)
 * - Plain 32-element numeric `Array` (returned by some third-party credential managers)
 *
 * Returns a fresh 32-byte `Uint8Array` copy, or `undefined` if missing or malformed.
 */
export function extractPrfBytes(raw: unknown): Uint8Array | undefined {
  if (!raw) return undefined;
  if (Array.isArray(raw)) {
    return copyPlainByteArray(raw, 32);
  }
  if (
    raw instanceof ArrayBuffer ||
    Object.prototype.toString.call(raw) === '[object ArrayBuffer]'
  ) {
    const buffer = raw as ArrayBuffer;
    return buffer.byteLength === 32 ? new Uint8Array(buffer).slice() : undefined;
  }
  if (ArrayBuffer.isView(raw)) {
    return raw.byteLength === 32
      ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength).slice()
      : undefined;
  }
  return undefined;
}

/**
 * Extracts the raw credential ID bytes from a WebAuthn `PublicKeyCredential`.
 *
 * Accepts `rawId` as `ArrayBuffer`, cross-realm `[object ArrayBuffer]`,
 * `ArrayBufferView`, or plain numeric `Array`, falling back to canonical
 * base64url decoding of `credential.id`.
 */
export function extractCredentialIdBytes(credential: unknown): Uint8Array {
  if (credential && typeof credential === 'object') {
    const rawId: unknown = (credential as { rawId?: unknown }).rawId;
    let bytes: Uint8Array | undefined;
    if (Array.isArray(rawId)) {
      bytes = copyPlainByteArray(rawId);
    } else if (
      rawId instanceof ArrayBuffer ||
      Object.prototype.toString.call(rawId) === '[object ArrayBuffer]'
    ) {
      bytes = new Uint8Array(rawId as ArrayBuffer).slice();
    } else if (ArrayBuffer.isView(rawId)) {
      bytes = new Uint8Array(rawId.buffer, rawId.byteOffset, rawId.byteLength).slice();
    }
    if (bytes && bytes.byteLength > 0) {
      return bytes;
    }

    const id: unknown = (credential as { id?: unknown }).id;
    if (typeof id === 'string' && id.length > 0) {
      try {
        const decoded = base64UrlToBytes(id);
        if (decoded.byteLength > 0) {
          return decoded;
        }
      } catch {
        // Fall through to PasskeyPrfError('failed')
      }
    }
  }
  throw new PasskeyPrfError('failed', 'Credential did not include a valid credential ID.');
}

/** Maps a WebAuthn DOMException or runtime error into a typed `PasskeyPrfError`. */
export function mapWebAuthnError(error: unknown): PasskeyPrfError {
  if (error instanceof PasskeyPrfError) return error;
  const failure = error as {
    name?: string;
    cause?: { name?: string };
  };
  const name = failure?.name ?? '';
  const causeName = failure?.cause?.name ?? '';
  if (
    name === 'NotAllowedError' ||
    name === 'AbortError' ||
    causeName === 'NotAllowedError' ||
    causeName === 'AbortError'
  ) {
    return new PasskeyPrfError('cancelled');
  }
  if (
    name === 'SecurityError' ||
    name === 'NotSupportedError' ||
    causeName === 'SecurityError' ||
    causeName === 'NotSupportedError'
  ) {
    return new PasskeyPrfError('unsupported');
  }
  return new PasskeyPrfError('failed');
}

async function resolvePrfSalt(
  prfSalt: Uint8Array | undefined,
  domainTag: string | undefined,
  cryptoApi: Pick<Crypto, 'subtle'>,
): Promise<{ salt: Uint8Array; owned: boolean }> {
  if (prfSalt !== undefined) {
    if (!(prfSalt instanceof Uint8Array) || prfSalt.byteLength === 0) {
      throw new PasskeyPrfError('failed', 'PRF salt must be a non-empty Uint8Array.');
    }
    return { salt: prfSalt, owned: false };
  }
  const tag = domainTag ?? DEFAULT_PRF_DOMAIN_TAG;
  if (typeof tag !== 'string' || tag.length === 0 || tag.length > 256) {
    throw new PasskeyPrfError('failed', 'PRF domain tag must be a non-empty string.');
  }
  if (cryptoApi === globalThis.crypto) {
    return { salt: await walletPrfInput(tag), owned: true };
  }
  if (typeof cryptoApi?.subtle?.digest !== 'function') {
    throw new PasskeyPrfError('unsupported');
  }
  const digest = await cryptoApi.subtle.digest('SHA-256', encoder.encode(tag));
  return { salt: new Uint8Array(digest), owned: true };
}

/**
 * Registers a WebAuthn passkey with the PRF extension enabled.
 *
 * Caller owns any returned `prfOutput` and should zero it (`prfOutput.fill(0)`)
 * after use.
 */
export async function createPasskeyPrfCredential(
  options: CreatePasskeyPrfCredentialOptions,
): Promise<PasskeyPrfCredentialResult> {
  const credentials = options.credentials ?? globalThis.navigator?.credentials;
  const cryptoApi = options.crypto ?? globalThis.crypto;
  if (
    typeof credentials?.create !== 'function' ||
    typeof cryptoApi?.getRandomValues !== 'function' ||
    !options.rp?.id
  ) {
    throw new PasskeyPrfError('unsupported');
  }

  const { salt, owned } = await resolvePrfSalt(options.prfSalt, options.domainTag, cryptoApi);
  const challenge = options.challenge ?? cryptoApi.getRandomValues(new Uint8Array(32));
  try {
    const credential = (await credentials.create({
      publicKey: {
        rp: options.rp,
        user: {
          id: toArrayBuffer(options.user.id),
          name: options.user.name,
          displayName: options.user.displayName,
        },
        challenge: toArrayBuffer(challenge),
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: {
          residentKey: options.residentKey ?? 'required',
          userVerification: options.userVerification ?? 'required',
        },
        ...(options.excludeCredentialIds?.length
          ? {
              excludeCredentials: options.excludeCredentialIds.map((id) => ({
                type: 'public-key' as const,
                id: toArrayBuffer(id),
              })),
            }
          : {}),
        ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
        extensions: {
          prf: {
            eval: {
              first: toArrayBuffer(salt),
            },
          },
        } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential | null;

    if (!credential) {
      throw new PasskeyPrfError('cancelled');
    }
    const ext = (credential.getClientExtensionResults?.() ?? {}) as PrfExtensionResults;
    return {
      credentialId: extractCredentialIdBytes(credential),
      ...(typeof ext.prf?.enabled === 'boolean' ? { prfEnabled: ext.prf.enabled } : {}),
      prfOutput: extractPrfBytes(ext.prf?.results?.first),
    };
  } catch (error) {
    throw mapWebAuthnError(error);
  } finally {
    if (owned) salt.fill(0);
  }
}

/**
 * Prompts the browser's passkey picker for a WebAuthn assertion and extracts
 * the 32-byte PRF output.
 *
 * Caller owns any returned `prfOutput` and should zero it (`prfOutput.fill(0)`)
 * after use.
 */
export async function getPasskeyPrfAssertion(
  options: GetPasskeyPrfAssertionOptions,
): Promise<PasskeyPrfAssertionResult> {
  const credentials = options.credentials ?? globalThis.navigator?.credentials;
  const cryptoApi = options.crypto ?? globalThis.crypto;
  if (
    typeof credentials?.get !== 'function' ||
    typeof cryptoApi?.getRandomValues !== 'function' ||
    !options.rpId
  ) {
    throw new PasskeyPrfError('unsupported');
  }

  const { salt, owned } = await resolvePrfSalt(options.prfSalt, options.domainTag, cryptoApi);
  const challenge = options.challenge ?? cryptoApi.getRandomValues(new Uint8Array(32));
  const evalByCredentialEntries = options.prfEvalByCredential
    ? Object.entries(options.prfEvalByCredential)
    : [];
  const prfExtension = {
    eval: {
      first: toArrayBuffer(salt),
    },
    ...(evalByCredentialEntries.length > 0
      ? {
          evalByCredential: Object.fromEntries(
            evalByCredentialEntries.map(([id, entrySalt]) => [
              id,
              { first: toArrayBuffer(entrySalt) },
            ]),
          ),
        }
      : {}),
  };

  const allowedIds = options.omitAllowCredentials ? [] : (options.allowCredentialIds ?? []);

  try {
    const credential = (await credentials.get({
      publicKey: {
        rpId: options.rpId,
        challenge: toArrayBuffer(challenge),
        userVerification: options.userVerification ?? 'required',
        ...(allowedIds.length > 0
          ? {
              allowCredentials: allowedIds.map((id) => ({
                type: 'public-key' as const,
                id: toArrayBuffer(id),
              })),
            }
          : {}),
        ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
        extensions: {
          prf: prfExtension,
        } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential | null;

    if (!credential) {
      throw new PasskeyPrfError('cancelled');
    }
    const ext = (credential.getClientExtensionResults?.() ?? {}) as PrfExtensionResults;
    const credentialId = extractCredentialIdBytes(credential);
    const prfOutput = extractPrfBytes(ext.prf?.results?.first);
    if (options.requirePrfOutput && (!prfOutput || prfOutput.byteLength !== 32)) {
      throw new PasskeyPrfError('prf');
    }
    return {
      credentialId,
      prfOutput,
    };
  } catch (error) {
    throw mapWebAuthnError(error);
  } finally {
    if (owned) salt.fill(0);
  }
}
