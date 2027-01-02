import {
  base64UrlToBytes,
  bytesToBase64Url,
  createPasskeyPrfCredential,
  getPasskeyPrfAssertion,
  supportsPasskeyPrf,
} from '@givelotus/passkey-envelope/browser';
import {
  desktopKeyringSlot,
  getDesktopKek,
  getOrCreateDesktopKek,
  hasTauriIpc,
  isDesktopKeyringAvailable,
  isTauriOrigin,
  isValidDesktopKeyringSlot,
} from './desktop-keyring.js';

const EXTENSION_ORIGIN_RE = /^(chrome-extension|moz-extension|safari-web-extension):$/i;

export function isExtensionOriginProtocol(protocol = globalThis.location?.protocol) {
  return typeof protocol === 'string' && EXTENSION_ORIGIN_RE.test(protocol);
}

export function supportsPasskey() {
  if (isExtensionOriginProtocol()) return false;
  if (isTauriOrigin()) return hasTauriIpc();
  return supportsPasskeyPrf();
}

const MAX_LOCAL_PASSKEYS = 16;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const KEY_INFO_TAG = 'lotus/vase/local-passkey-wrap-key/v1';
const SEED_AAD_TAG = 'lotus/vase/local-passkey-seed/v1';
const encoder = new TextEncoder();

export const localPasskeyStorageKey = checkpoint => `vase-local-passkeys:1:${checkpoint}`;

function toBase64url(value) {
  const bytes = value instanceof Uint8Array
    ? value
    : ArrayBuffer.isView(value)
      ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
      : new Uint8Array(value);
  return bytesToBase64Url(bytes);
}

function fromBase64url(value, expectedLength) {
  let bytes;
  try {
    bytes = base64UrlToBytes(value);
  } catch {
    throw new TypeError('Invalid base64url data.');
  }
  if (expectedLength !== undefined && bytes.byteLength !== expectedLength) {
    throw new TypeError('Unexpected decoded byte length.');
  }
  return bytes;
}

function randomBytes(cryptoApi, length) {
  return cryptoApi.getRandomValues(new Uint8Array(length));
}

function isValidRecord(item) {
  if (!item || typeof item !== 'object') return false;
  if (typeof item.credentialId !== 'string' || !BASE64URL.test(item.credentialId)) return false;
  if (typeof item.label !== 'string' || typeof item.createdAt !== 'string') return false;
  try {
    fromBase64url(item.salt, 32);
    fromBase64url(item.iv, 12);
    fromBase64url(item.ciphertext, 48);
    return true;
  } catch {
    return false;
  }
}

function readRecords(checkpoint, storage = globalThis.localStorage) {
  if (typeof checkpoint !== 'string' || !checkpoint || !storage) return [];
  const raw = storage.getItem(localPasskeyStorageKey(checkpoint));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidRecord);
  } catch {
    return [];
  }
}

function writeRecords(checkpoint, records, storage = globalThis.localStorage) {
  const key = localPasskeyStorageKey(checkpoint);
  if (!records.length) {
    storage.removeItem(key);
    return;
  }
  const serialized = JSON.stringify(records);
  storage.setItem(key, serialized);
  if (storage.getItem(key) !== serialized) {
    throw new Error('Could not save the local passkey wrapper.');
  }
}

async function deriveWrappingKey(cryptoApi, prfBytes, salt, checkpoint, credentialId, usages) {
  const ikm = await cryptoApi.subtle.importKey('raw', prfBytes, 'HKDF', false, ['deriveKey']);
  const info = encoder.encode(JSON.stringify([KEY_INFO_TAG, checkpoint, credentialId]));
  return cryptoApi.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info },
    ikm,
    { name: 'AES-GCM', length: 256 },
    false,
    usages,
  );
}

function seedAad(checkpoint, credentialId) {
  return encoder.encode(JSON.stringify([SEED_AAD_TAG, checkpoint, credentialId]));
}

export function listLocalPasskeys(checkpoint, { storage = globalThis.localStorage } = {}) {
  return readRecords(checkpoint, storage).map(({ credentialId, label, createdAt }) => ({
    credentialId,
    label,
    createdAt,
  }));
}

export function hasLocalPasskeys(checkpoint, { storage = globalThis.localStorage } = {}) {
  return readRecords(checkpoint, storage).length > 0;
}

export function removeLocalPasskey(checkpoint, credentialId, { storage = globalThis.localStorage } = {}) {
  if (typeof checkpoint !== 'string' || !checkpoint || !storage) return false;
  const existing = readRecords(checkpoint, storage);
  const next = existing.filter(item => item.credentialId !== credentialId);
  if (next.length === existing.length) return false;
  writeRecords(checkpoint, next, storage);
  return true;
}

export function clearLocalPasskeys(checkpoint, { storage = globalThis.localStorage } = {}) {
  if (typeof checkpoint !== 'string' || !checkpoint || !storage) return;
  storage.removeItem(localPasskeyStorageKey(checkpoint));
}

export async function enrollLocalPasskey(
  checkpoint,
  seed,
  {
    label = '',
    walletName = 'Vase local wallet',
    rpId = globalThis.location?.hostname,
    credentials = globalThis.navigator?.credentials,
    cryptoImpl = globalThis.crypto,
    storage = globalThis.localStorage,
    tauriInvoke,
  } = {},
) {
  if (typeof checkpoint !== 'string' || !checkpoint) {
    throw new Error('Wallet network checkpoint is unavailable.');
  }
  if (!(seed instanceof Uint8Array) || seed.byteLength !== 32) {
    throw new Error('Wallet seed is unavailable.');
  }
  if (isExtensionOriginProtocol()) {
    throw new Error('Passkeys are not supported in browser extensions.');
  }

  if (isTauriOrigin() || typeof tauriInvoke === 'function') {
    if (!cryptoImpl?.subtle || !cryptoImpl?.getRandomValues) {
      throw new Error('OS keychain unlock is unavailable in this environment. Your wallet password still works.');
    }
    const available = await isDesktopKeyringAvailable({ tauriInvoke });
    if (!available) {
      throw new Error('OS keychain unlock is unavailable on this system. Your wallet password still works.');
    }
    const existing = readRecords(checkpoint, storage);
    if (existing.length >= MAX_LOCAL_PASSKEYS) {
      throw new Error('Maximum number of local passkeys reached. Remove one before adding another.');
    }
    const cleanLabel = typeof label === 'string' ? label.trim().slice(0, 60) : '';
    const displayLabel = cleanLabel || 'Device keychain';
    const slot = await desktopKeyringSlot(checkpoint, cryptoImpl);
    const credentialId = `desktop-keyring-${slot.slice('device-kek:'.length, 'device-kek:'.length + 16)}`;
    let kekBytes;
    try {
      kekBytes = await getOrCreateDesktopKek(slot, { tauriInvoke });
    } catch {
      throw new Error('Could not access the OS keychain. Your wallet password still works.');
    }
    try {
      const salt = randomBytes(cryptoImpl, 32);
      const iv = randomBytes(cryptoImpl, 12);
      const key = await deriveWrappingKey(cryptoImpl, kekBytes, salt, checkpoint, credentialId, ['encrypt']);
      const ciphertext = new Uint8Array(
        await cryptoImpl.subtle.encrypt(
          { name: 'AES-GCM', iv, additionalData: seedAad(checkpoint, credentialId), tagLength: 128 },
          key,
          seed,
        ),
      );
      const record = {
        credentialId,
        kind: 'desktop-keyring',
        slot,
        salt: toBase64url(salt),
        iv: toBase64url(iv),
        ciphertext: toBase64url(ciphertext),
        label: displayLabel,
        createdAt: new Date().toISOString(),
      };
      const next = [...existing.filter(item => item.credentialId !== credentialId), record];
      writeRecords(checkpoint, next, storage);
      return {
        credentialId: record.credentialId,
        label: record.label,
        createdAt: record.createdAt,
      };
    } finally {
      kekBytes.fill(0);
    }
  }

  if (!credentials?.create || !cryptoImpl?.subtle || !cryptoImpl?.getRandomValues || !rpId) {
    throw new Error('Passkeys are not supported in this browser.');
  }

  const existing = readRecords(checkpoint, storage);
  if (existing.length >= MAX_LOCAL_PASSKEYS) {
    throw new Error('Maximum number of local passkeys reached. Remove one before adding another.');
  }

  const cleanLabel = typeof label === 'string' ? label.trim().slice(0, 60) : '';
  const displayLabel = cleanLabel || `Passkey ${existing.length + 1}`;
  const challenge = randomBytes(cryptoImpl, 32);
  const userId = randomBytes(cryptoImpl, 32);
  const salt = randomBytes(cryptoImpl, 32);

  const excludeCredentialIds = existing.map(item => fromBase64url(item.credentialId));

  let created;
  try {
    created = await createPasskeyPrfCredential({
      rp: { id: rpId, name: 'Vase' },
      user: {
        id: userId,
        name: walletName || 'Vase local wallet',
        displayName: displayLabel,
      },
      challenge,
      prfSalt: salt,
      residentKey: 'preferred',
      userVerification: 'required',
      ...(excludeCredentialIds.length ? { excludeCredentialIds } : {}),
      timeout: 60_000,
      credentials,
      crypto: cryptoImpl,
    });
  } catch {
    throw new Error('Passkey setup was cancelled or could not be completed.');
  }

  const credentialId = bytesToBase64Url(created.credentialId);
  if (!credentialId) {
    throw new Error('The browser did not return a valid passkey credential.');
  }

  let prfBytes = created.prfOutput;
  // Some authenticators report prf.enabled=true on create() and require a get()
  // assertion to evaluate the PRF output.
  if (!prfBytes && created.prfEnabled === true && credentials.get) {
    let assertion;
    try {
      assertion = await getPasskeyPrfAssertion({
        rpId,
        prfSalt: salt,
        allowCredentialIds: [created.credentialId],
        userVerification: 'required',
        timeout: 60_000,
        credentials,
        crypto: cryptoImpl,
      });
    } catch {
      throw new Error('Passkey verification was cancelled. Try setting up the passkey again.');
    }
    prfBytes = assertion.prfOutput;
  }

  if (!prfBytes) {
    throw new Error(
      'This authenticator or browser does not support WebAuthn PRF encryption. Your wallet password still works.',
    );
  }

  try {
    const key = await deriveWrappingKey(cryptoImpl, prfBytes, salt, checkpoint, credentialId, ['encrypt']);
    const iv = randomBytes(cryptoImpl, 12);
    const ciphertext = new Uint8Array(
      await cryptoImpl.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: seedAad(checkpoint, credentialId), tagLength: 128 },
        key,
        seed,
      ),
    );
    const record = {
      credentialId,
      salt: toBase64url(salt),
      iv: toBase64url(iv),
      ciphertext: toBase64url(ciphertext),
      label: displayLabel,
      createdAt: new Date().toISOString(),
    };
    const next = [...existing.filter(item => item.credentialId !== credentialId), record];
    writeRecords(checkpoint, next, storage);
    return {
      credentialId: record.credentialId,
      label: record.label,
      createdAt: record.createdAt,
    };
  } finally {
    prfBytes.fill(0);
  }
}

export async function unlockWithLocalPasskey(
  checkpoint,
  {
    credentialId,
    rpId = globalThis.location?.hostname,
    credentials = globalThis.navigator?.credentials,
    cryptoImpl = globalThis.crypto,
    storage = globalThis.localStorage,
    tauriInvoke,
  } = {},
) {
  if (typeof checkpoint !== 'string' || !checkpoint) {
    throw new Error('Wallet network checkpoint is unavailable.');
  }
  if (isExtensionOriginProtocol()) {
    throw new Error('Passkeys are not supported in browser extensions.');
  }

  if (isTauriOrigin() || typeof tauriInvoke === 'function') {
    if (!cryptoImpl?.subtle || !cryptoImpl?.getRandomValues) {
      throw new Error('OS keychain unlock is unavailable in this environment. Use your wallet password instead.');
    }
    const available = await isDesktopKeyringAvailable({ tauriInvoke });
    if (!available) {
      throw new Error('OS keychain unlock is unavailable on this system. Use your wallet password instead.');
    }
    const allRecords = readRecords(checkpoint, storage);
    const targets = credentialId
      ? allRecords.filter(item => item.credentialId === credentialId)
      : allRecords;
    const matched = targets.find(item => item.kind === 'desktop-keyring') ?? targets[0];
    if (!matched) {
      throw new Error('No local passkey is enrolled for this wallet.');
    }
    const slot = isValidDesktopKeyringSlot(matched.slot)
      ? matched.slot
      : await desktopKeyringSlot(checkpoint, cryptoImpl);
    let kekBytes;
    try {
      kekBytes = await getDesktopKek(slot, { tauriInvoke });
    } catch {
      throw new Error('Could not read the OS keychain. Use your wallet password instead.');
    }
    if (!kekBytes) {
      throw new Error('No OS keychain key was found for this wallet. Use your wallet password instead.');
    }
    try {
      const salt = fromBase64url(matched.salt, 32);
      const iv = fromBase64url(matched.iv, 12);
      const ciphertext = fromBase64url(matched.ciphertext, 48);
      const key = await deriveWrappingKey(cryptoImpl, kekBytes, salt, checkpoint, matched.credentialId, ['decrypt']);
      let plaintext;
      try {
        plaintext = new Uint8Array(
          await cryptoImpl.subtle.decrypt(
            { name: 'AES-GCM', iv, additionalData: seedAad(checkpoint, matched.credentialId), tagLength: 128 },
            key,
            ciphertext,
          ),
        );
      } catch {
        throw new Error('Could not unlock wallet with the OS keychain. Use your wallet password instead.');
      }
      if (plaintext.byteLength !== 32) {
        plaintext.fill(0);
        throw new Error('Could not unlock wallet with the OS keychain. Use your wallet password instead.');
      }
      return plaintext;
    } finally {
      kekBytes.fill(0);
    }
  }

  if (!credentials?.get || !cryptoImpl?.subtle || !cryptoImpl?.getRandomValues || !rpId) {
    throw new Error('Passkeys are not supported in this browser.');
  }

  const allRecords = readRecords(checkpoint, storage);
  const targets = credentialId
    ? allRecords.filter(item => item.credentialId === credentialId)
    : allRecords;

  if (!targets.length) {
    throw new Error('No local passkey is enrolled for this wallet.');
  }

  const prfEvalByCredential = targets.length > 1
    ? Object.fromEntries(targets.map(item => [item.credentialId, fromBase64url(item.salt, 32)]))
    : undefined;

  let assertion;
  try {
    assertion = await getPasskeyPrfAssertion({
      rpId,
      prfSalt: fromBase64url(targets[0].salt, 32),
      ...(prfEvalByCredential ? { prfEvalByCredential } : {}),
      allowCredentialIds: targets.map(item => fromBase64url(item.credentialId)),
      userVerification: 'required',
      timeout: 60_000,
      credentials,
      crypto: cryptoImpl,
    });
  } catch {
    throw new Error('Passkey unlock was cancelled. Use your wallet password or try again.');
  }

  const returnedId = bytesToBase64Url(assertion.credentialId);
  const matched = targets.find(item => item.credentialId === returnedId);
  if (!matched) {
    throw new Error('This passkey is not enrolled for this wallet. Use your wallet password instead.');
  }

  const prfBytes = assertion.prfOutput;
  if (!prfBytes) {
    throw new Error(
      'This passkey did not return the required PRF encryption key. Use your wallet password instead.',
    );
  }

  try {
    const salt = fromBase64url(matched.salt, 32);
    const iv = fromBase64url(matched.iv, 12);
    const ciphertext = fromBase64url(matched.ciphertext, 48);
    const key = await deriveWrappingKey(cryptoImpl, prfBytes, salt, checkpoint, matched.credentialId, ['decrypt']);
    let plaintext;
    try {
      plaintext = new Uint8Array(
        await cryptoImpl.subtle.decrypt(
          { name: 'AES-GCM', iv, additionalData: seedAad(checkpoint, matched.credentialId), tagLength: 128 },
          key,
          ciphertext,
        ),
      );
    } catch {
      throw new Error('Could not unlock wallet with this passkey. Use your wallet password instead.');
    }
    if (plaintext.byteLength !== 32) {
      plaintext.fill(0);
      throw new Error('Could not unlock wallet with this passkey. Use your wallet password instead.');
    }
    return plaintext;
  } finally {
    prfBytes.fill(0);
  }
}

export function passkeyPromptDismissedKey(checkpoint) {
  return `vase.passkeyPromptDismissed:${checkpoint}`;
}

export function isPasskeyPromptDismissed(checkpoint, storage = globalThis.localStorage) {
  if (!checkpoint || !storage) return false;
  try {
    return storage.getItem(passkeyPromptDismissedKey(checkpoint)) === '1';
  } catch {
    return false;
  }
}

export function dismissPasskeyPrompt(checkpoint, storage = globalThis.localStorage) {
  if (!checkpoint || !storage) return;
  try {
    storage.setItem(passkeyPromptDismissedKey(checkpoint), '1');
  } catch {
    // Ignore storage write errors.
  }
}
