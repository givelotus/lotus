import { schnorr } from '@noble/curves/secp256k1';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import {
  LOTUS_APP_SECRET_SCHEME,
  LOTUS_DATA_SIG_SCHEME,
  WalletConnectError,
  deriveSlip13Identity,
  errorResponse,
  isOriginAttestation,
  normalizeOrigin,
  successResponse,
  validateDeriveAppSecretRequest,
  validateSignDataSigRequest,
} from '@givelotus/browser-connect/wallet';

export { LOTUS_APP_SECRET_SCHEME, LOTUS_DATA_SIG_SCHEME };

/**
 * Format an interactive `MessageSignApproval` payload when an unattested
 * relay session requests `wallet_deriveAppSecret` or `wallet_signDataSig`.
 */
export function buildAppSecretApprovalPrompt(approval, { network = 'testnet' } = {}) {
  const origin = String(approval?.origin || '').trim();
  const domain = String(approval?.domain || '').trim();
  const isDataSig = approval?.method === 'wallet_signDataSig';
  const lines = isDataSig
    ? [
        `Approve data signature for unverified site ${origin}`,
        `Purpose: ${domain || 'Site data signature'}`,
        `Request ID: ${String(approval?.digestHex || '').trim()}`,
      ]
    : [
        `Approve site secret request for unverified site ${origin}`,
        `Purpose: ${domain || 'Site secret'}`,
        `Context: ${String(approval?.context || '').trim()}`,
      ];
  return {
    origin,
    unverifiedOrigin: Boolean(approval?.unverifiedOrigin),
    address: domain || origin,
    network: String(network || 'testnet'),
    message: lines.join('\n'),
  };
}

const textEncoder = new TextEncoder();

function extractRequestId(request) {
  return typeof request?.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(request.id)
    ? request.id
    : '';
}

function encodeLengthPrefixedParts(parts) {
  const encoded = parts.map((part) => textEncoder.encode(part));
  let total = 0;
  for (const bytes of encoded) {
    total += 4 + bytes.length;
  }
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let offset = 0;
  for (const bytes of encoded) {
    view.setUint32(offset, bytes.length, false);
    offset += 4;
    out.set(bytes, offset);
    offset += bytes.length;
  }
  return out;
}

function pubkeyToHex(pubkey) {
  if (typeof pubkey === 'string') return pubkey.trim().toLowerCase();
  return bytesToHex(pubkey);
}

/**
 * Deterministically derive a 32-byte application secret from the wallet's
 * origin-scoped SLIP-13 identity key without exposing any private key material.
 */
export function deriveOriginAppSecret({ seed, origin, domain, context }) {
  if (!(seed instanceof Uint8Array) || seed.length === 0) {
    throw new WalletConnectError('wallet_locked');
  }
  const normalizedOrigin = normalizeOrigin(origin);
  const identity = deriveSlip13Identity(seed, normalizedOrigin);
  try {
    const ikm = hmac(
      sha256,
      identity.secret,
      textEncoder.encode(`${LOTUS_APP_SECRET_SCHEME}\0${normalizedOrigin}`),
    );
    try {
      const payload = encodeLengthPrefixedParts([domain, context]);
      const secret = hmac(sha256, ikm, payload);
      return {
        secretHex: bytesToHex(secret),
        pubkey: pubkeyToHex(identity.pubkey),
        origin: normalizedOrigin,
        domain,
        scheme: LOTUS_APP_SECRET_SCHEME,
      };
    } finally {
      ikm.fill(0);
    }
  } finally {
    identity.dispose();
  }
}

/**
 * Deterministically produce a 64-byte BIP-340 Schnorr signature (`OP_CHECKDATASIG`, alg 0)
 * over a 32-byte digest using the wallet's origin-scoped SLIP-13 identity key.
 */
export function signOriginDataSig({ seed, origin, digestHex, domain }) {
  if (!(seed instanceof Uint8Array) || seed.length === 0) {
    throw new WalletConnectError('wallet_locked');
  }
  const normalizedOrigin = normalizeOrigin(origin);
  const cleanDigest = String(digestHex).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleanDigest)) {
    throw new WalletConnectError('invalid_request', 'digestHex must be a 64-character hex string.');
  }
  const digestBytes = hexToBytes(cleanDigest);
  const identity = deriveSlip13Identity(seed, normalizedOrigin);
  try {
    const auxRand = sha256(
      textEncoder.encode(`${LOTUS_DATA_SIG_SCHEME}\0${normalizedOrigin}\0${domain ?? ''}`),
    );
    const sigBytes = schnorr.sign(digestBytes, identity.secret, auxRand);
    return {
      signature: bytesToHex(sigBytes),
      pubkey: pubkeyToHex(identity.pubkey),
      digestHex: cleanDigest,
      origin: normalizedOrigin,
      scheme: LOTUS_DATA_SIG_SCHEME,
    };
  } finally {
    identity.dispose();
  }
}

async function resolveOriginForAppSecret({
  verifiedOrigin,
  originAttestation,
  signal,
  approve,
  approvalPayload,
  walletName,
  silentErrorMessage,
  rejectedMessage,
}) {
  const validAttestation = isOriginAttestation(originAttestation) ? originAttestation : null;
  if (validAttestation?.kind === 'unverified-relayed') {
    const claimedOrigin = validAttestation.claimedOrigin;
    if (!claimedOrigin || typeof approve !== 'function') {
      throw new WalletConnectError('origin_mismatch', silentErrorMessage);
    }
    const origin = normalizeOrigin(claimedOrigin);
    const decision = await approve(
      {
        ...approvalPayload,
        origin,
        originAttestation: validAttestation,
        unverifiedOrigin: true,
      },
      signal,
    );
    if (signal?.aborted || !decision?.approved) {
      throw new WalletConnectError('user_rejected', rejectedMessage.replace('{walletName}', walletName));
    }
    return origin;
  }
  if (
    validAttestation?.kind === 'domain-attested' ||
    validAttestation?.kind === 'browser-attested'
  ) {
    return normalizeOrigin(validAttestation.origin);
  }
  if (!verifiedOrigin) {
    throw new WalletConnectError('origin_mismatch');
  }
  return normalizeOrigin(verifiedOrigin);
}

/**
 * Handle a `browser-connect/1` `wallet_deriveAppSecret` request.
 * Unattested relay sessions NEVER silently derive secrets under a claimed origin:
 * they fail closed unless explicit interactive user approval is granted.
 */
export async function handleDeriveAppSecretRequest(
  request,
  { verifiedOrigin, originAttestation, signal } = {},
  {
    walletName = 'Vase',
    getSeed,
    approve,
    assertLive,
  } = {},
) {
  const id = extractRequestId(request);
  try {
    if (signal?.aborted) {
      return errorResponse(id, new WalletConnectError('user_rejected'), walletName);
    }
    const validated = validateDeriveAppSecretRequest(request);
    const origin = await resolveOriginForAppSecret({
      verifiedOrigin,
      originAttestation,
      signal,
      approve,
      approvalPayload: {
        method: validated.method,
        domain: validated.params.domain,
        context: validated.params.context,
      },
      walletName,
      silentErrorMessage:
        'Origin attestation or explicit user approval is required to derive an application secret.',
      rejectedMessage: 'Application secret derivation was declined in {walletName}.',
    });
    await assertLive?.();
    const seed = await getSeed?.();
    if (!seed) {
      return errorResponse(validated.id, new WalletConnectError('wallet_locked'), walletName);
    }
    const result = deriveOriginAppSecret({
      seed,
      origin,
      domain: validated.params.domain,
      context: validated.params.context,
    });
    return successResponse(validated.id, result);
  } catch (error) {
    if (error instanceof WalletConnectError) {
      return errorResponse(id, error, walletName);
    }
    const msg =
      error instanceof Error && error.message.trim()
        ? error.message.trim()
        : 'Could not derive application secret.';
    return errorResponse(id, new WalletConnectError('invalid_request', msg), walletName);
  }
}

/**
 * Handle a `browser-connect/1` `wallet_signDataSig` request.
 * Unattested relay sessions NEVER silently sign under a claimed origin:
 * they fail closed unless explicit interactive user approval is granted.
 */
export async function handleSignDataSigRequest(
  request,
  { verifiedOrigin, originAttestation, signal } = {},
  {
    walletName = 'Vase',
    getSeed,
    approve,
    assertLive,
  } = {},
) {
  const id = extractRequestId(request);
  try {
    if (signal?.aborted) {
      return errorResponse(id, new WalletConnectError('user_rejected'), walletName);
    }
    const validated = validateSignDataSigRequest(request);
    const origin = await resolveOriginForAppSecret({
      verifiedOrigin,
      originAttestation,
      signal,
      approve,
      approvalPayload: {
        method: validated.method,
        digestHex: validated.params.digestHex,
        domain: validated.params.domain,
      },
      walletName,
      silentErrorMessage:
        'Origin attestation or explicit user approval is required to sign a data digest.',
      rejectedMessage: 'Data signature request was declined in {walletName}.',
    });
    await assertLive?.();
    const seed = await getSeed?.();
    if (!seed) {
      return errorResponse(validated.id, new WalletConnectError('wallet_locked'), walletName);
    }
    const result = signOriginDataSig({
      seed,
      origin,
      digestHex: validated.params.digestHex,
      domain: validated.params.domain,
    });
    return successResponse(validated.id, result);
  } catch (error) {
    if (error instanceof WalletConnectError) {
      return errorResponse(id, error, walletName);
    }
    const msg =
      error instanceof Error && error.message.trim()
        ? error.message.trim()
        : 'Could not sign data digest.';
    return errorResponse(id, new WalletConnectError('invalid_request', msg), walletName);
  }
}
