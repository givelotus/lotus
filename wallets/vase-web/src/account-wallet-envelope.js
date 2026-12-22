// Thin Vase adapter over `@givelotus/passkey-envelope`.
// Enforces Vase's mandatory 6-field `WalletScope` and at-least-one `opaque-export`
// wrap invariant across every envelope operation while preserving 100% Go backup
// wire compatibility.
import {
  createWalletEnvelope as createEnvelope,
  DEFAULT_PRF_DOMAIN_TAG,
  decodeOpaqueExportKey,
  deriveAccountWalletId,
  ENVELOPE_VERSION,
  enrollWalletWrap as enrollWrap,
  MAX_ENVELOPE_WRAPS,
  MAX_STATE_CIPHERTEXT_BYTES,
  MAX_STATE_PLAINTEXT_BYTES,
  removeWalletWrap as removeWrap,
  rotateWalletWrap as rotateWrap,
  unlockWalletEnvelope as unlockEnvelope,
  updateWalletEnvelopeState as updateEnvelopeState,
  validateWalletEnvelope as validateEnvelope,
  validateWalletScope,
  walletPrfInput,
} from '@givelotus/passkey-envelope';

export {
  DEFAULT_PRF_DOMAIN_TAG,
  decodeOpaqueExportKey,
  deriveAccountWalletId,
  ENVELOPE_VERSION,
  MAX_ENVELOPE_WRAPS,
  MAX_STATE_CIPHERTEXT_BYTES,
  MAX_STATE_PLAINTEXT_BYTES,
  validateWalletScope,
  walletPrfInput,
};

const encoder = new TextEncoder();

export function validateWalletEnvelope(envelope) {
  return validateEnvelope(envelope, { requireOpaqueWrap: true });
}

export async function createWalletEnvelope(scope, seed, credential, options = {}) {
  const validScope = validateWalletScope(scope);
  return createEnvelope(validScope, seed, credential, {
    stateBundle: options?.stateBundle,
    requireOpaqueWrap: true,
  });
}

export async function unlockWalletEnvelope(scope, envelope, credential) {
  const validScope = validateWalletScope(scope);
  return unlockEnvelope(validScope, envelope, credential, { requireOpaqueWrap: true });
}

export async function updateWalletEnvelopeState(scope, envelope, unlocked, stateBytes) {
  const validScope = validateWalletScope(scope);
  return updateEnvelopeState(validScope, envelope, unlocked, stateBytes, {
    requireOpaqueWrap: true,
  });
}

export async function enrollWalletWrap(scope, envelope, unlocked, credential) {
  const validScope = validateWalletScope(scope);
  return enrollWrap(validScope, envelope, unlocked, credential, { requireOpaqueWrap: true });
}

export async function removeWalletWrap(scope, envelope, unlocked, credentialId) {
  const validScope = validateWalletScope(scope);
  return removeWrap(validScope, envelope, unlocked, credentialId, { requireOpaqueWrap: true });
}

export async function rotateWalletWrap(
  scope,
  envelope,
  unlocked,
  credential,
  replaceCredentialId = credential?.credentialId,
) {
  const validScope = validateWalletScope(scope);
  return rotateWrap(validScope, envelope, unlocked, credential, replaceCredentialId, {
    requireOpaqueWrap: true,
  });
}

export async function walletEnvelopeDigest(envelope) {
  const normalized = validateWalletEnvelope(envelope);
  const hash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(normalized))),
  );
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
}
