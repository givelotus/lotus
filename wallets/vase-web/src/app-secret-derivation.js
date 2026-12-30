import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import {
  LOTUS_APP_SECRET_SCHEME,
  LOTUS_DATA_SIG_SCHEME,
  WalletConnectError,
  deriveSlip13Identity,
  declinedError,
  errorResponse,
  isOriginAttestation,
  normalizeOrigin,
  successResponse,
  validateDeriveAppSecretRequest,
  validateSignDataSigRequest,
} from '@givelotus/browser-connect/wallet';

export { LOTUS_APP_SECRET_SCHEME, LOTUS_DATA_SIG_SCHEME };

/**
 * Domain-separated SLIP-0013 derivation index for `wallet_deriveAppSecret` so
 * opaque app secrets NEVER share a private key with the origin's `index = 0`
 * login / contract-spend key.
 *
 * Note: `wallet_signDataSig` (`OP_CHECKDATASIG`) intentionally remains on
 * `index = 0` for attested origins so existing on-chain contracts that verify
 * `OP_CHECKDATASIG` against the player's SLIP-13 seat pubkey continue to work,
 * while unverified-relayed sessions are isolated to a session-scoped key and
 * non-session-authorized callers always require interactive approval.
 */
export const APP_SECRET_SLIP13_INDEX = 0x41505000; // 'APP\0'

const SECP256K1_N = secp256k1.CURVE.n;

function hostLabelFromOrigin(origin) {
  try {
    return new URL(origin).host || origin;
  } catch {
    return origin;
  }
}

function bytesToBigInt(bytes) {
  let value = 0n;
  for (let i = 0; i < bytes.length; i += 1) {
    value = (value << 8n) | BigInt(bytes[i]);
  }
  return value;
}

function bigIntToBytes32(value) {
  const out = new Uint8Array(32);
  let remaining = value;
  for (let i = 31; i >= 0; i -= 1) {
    out[i] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  return out;
}

/**
 * Derive a session-isolated secp256k1 keypair for an unverified relayed session
 * so an unattested session claiming an origin can NEVER derive the real attested
 * origin's keypair, pubkey, app secret, or signature.
 */
function deriveUnverifiedSessionKey(baseSecret, sessionId, domainTag) {
  const parentScalar = bytesToBigInt(baseSecret);
  for (let counter = 0; counter < 256; counter += 1) {
    const tweakBytes = hmac(
      sha256,
      baseSecret,
      textEncoder.encode(`${domainTag}\0${sessionId}\0${counter}`),
    );
    try {
      const tweak = bytesToBigInt(tweakBytes);
      if (tweak === 0n || tweak >= SECP256K1_N) continue;
      const childScalar = (parentScalar + tweak) % SECP256K1_N;
      if (childScalar === 0n) continue;
      const secret = bigIntToBytes32(childScalar);
      const pubkey = bytesToHex(schnorr.getPublicKey(secret));
      return {
        secret,
        pubkey,
        dispose() {
          secret.fill(0);
        },
      };
    } finally {
      tweakBytes.fill(0);
    }
  }
  throw new WalletConnectError('invalid_request', 'Could not derive isolated session key.');
}

/**
 * Format an interactive `MessageSignApproval` payload for `wallet_deriveAppSecret`
 * or `wallet_signDataSig`, showing the human-readable site identity and a clear
 * plain-English warning when the site origin is unverified.
 */
export function buildAppSecretApprovalPrompt(approval, { network = 'testnet' } = {}) {
  const origin = String(approval?.origin || '').trim();
  const hostLabel = hostLabelFromOrigin(origin);
  const domain = String(approval?.domain || '').trim();
  const isUnverified = Boolean(approval?.unverifiedOrigin);
  const isDataSig = approval?.method === 'wallet_signDataSig';
  const digestHex = String(approval?.digestHex || '').trim().toLowerCase();
  const shortCode = digestHex.length >= 16
    ? `${digestHex.slice(0, 8)}…${digestHex.slice(-8)}`
    : digestHex;
  const context = String(approval?.context || '').trim();

  const lines = isUnverified
    ? [
        `WARNING: Unverified site — Vase could not verify that this request really comes from ${origin}. It may be pretending to be ${hostLabel}.`,
        `Claimed site: ${origin}`,
        `Requested action: ${isDataSig ? 'Sign raw site data' : 'Create app secret'}${domain ? ` (${domain})` : ''}`,
        isDataSig
          ? `Verification code: ${shortCode || 'not provided'}`
          : `Context: ${context || 'not provided'}`,
        isDataSig
          ? `If you approve, Vase will sign this code using a separate temporary key for this session only. It cannot access ${hostLabel}'s real account or spend coins from your main wallet, but it could authorize actions tied to this temporary session key.`
          : `If you approve, Vase will create an app secret using a separate temporary key for this session only. It cannot access ${hostLabel}'s real account, move funds, or spend your coins.`,
      ]
    : [
        `Verified site: ${origin}`,
        `Requested action: ${isDataSig ? 'Sign raw site data' : 'Create app secret'}${domain ? ` (${domain})` : ''}`,
        isDataSig
          ? `Verification code: ${shortCode || 'not provided'}`
          : `Context: ${context || 'not provided'}`,
        isDataSig
          ? `This uses your ${hostLabel} account key to sign raw data. It can authorize on-chain game rules, settlements, or moving coins locked to your ${hostLabel} account. Only approve if you expect this action on ${hostLabel}.`
          : `This creates a site-specific secret for ${hostLabel} using a separate app key. It cannot move funds or spend your coins.`,
      ];

  return {
    origin,
    unverifiedOrigin: isUnverified,
    title: isDataSig ? 'Approve site data signature' : 'Approve app secret request',
    subjectLabel: isUnverified ? 'Claimed site & purpose' : 'Verified site & purpose',
    address: domain ? `${origin} — ${domain}` : origin,
    network: String(network || 'testnet'),
    message: lines.join('\n'),
    notice: isUnverified
      ? (isDataSig
          ? `Only approve if you opened ${hostLabel} yourself. This signs with a temporary session key — it cannot access your real ${hostLabel} account or main wallet, but could authorize actions tied to that temporary key.`
          : `Only approve if you opened ${hostLabel} yourself. This uses a separate temporary session key to create an app secret and cannot move funds or spend your coins.`)
      : (isDataSig
          ? `Approving signs raw data with your ${hostLabel} account key. It can authorize settlements or move coins locked to your ${hostLabel} account, though it cannot spend coins from your main wallet.`
          : `Approving creates a site-specific secret for ${hostLabel} on a separate key. It cannot move funds or spend your coins.`),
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
 * domain-separated SLIP-13 app-secret key (`APP_SECRET_SLIP13_INDEX`) without
 * exposing any private key material or reusing the `index = 0` spend/login key.
 *
 * When `unverifiedSessionId` is provided (unattested relay session), the secret
 * and returned pubkey are cryptographically isolated to that session so an
 * unverified site can NEVER derive the real attested origin's secret.
 */
export function deriveOriginAppSecret({ seed, origin, domain, context, unverifiedSessionId = null }) {
  if (!(seed instanceof Uint8Array) || seed.length === 0) {
    throw new WalletConnectError('wallet_locked');
  }
  const normalizedOrigin = normalizeOrigin(origin);
  const cleanSessionId = typeof unverifiedSessionId === 'string' && unverifiedSessionId.trim()
    ? unverifiedSessionId.trim()
    : null;
  const identity = deriveSlip13Identity(seed, normalizedOrigin, APP_SECRET_SLIP13_INDEX);
  try {
    const keyMaterial = cleanSessionId
      ? deriveUnverifiedSessionKey(
          identity.secret,
          cleanSessionId,
          `${LOTUS_APP_SECRET_SCHEME}\0unverified-relayed\0${normalizedOrigin}`,
        )
      : null;
    try {
      const secretKey = keyMaterial ? keyMaterial.secret : identity.secret;
      const pubkey = keyMaterial ? keyMaterial.pubkey : pubkeyToHex(identity.pubkey);
      const scopeTag = cleanSessionId
        ? `${LOTUS_APP_SECRET_SCHEME}\0unverified-relayed\0${cleanSessionId}\0${normalizedOrigin}`
        : `${LOTUS_APP_SECRET_SCHEME}\0attested\0${normalizedOrigin}`;
      const ikm = hmac(sha256, secretKey, textEncoder.encode(scopeTag));
      try {
        const payload = encodeLengthPrefixedParts([domain, context]);
        const secret = hmac(sha256, ikm, payload);
        return {
          secretHex: bytesToHex(secret),
          pubkey,
          origin: normalizedOrigin,
          domain,
          scheme: LOTUS_APP_SECRET_SCHEME,
        };
      } finally {
        ikm.fill(0);
      }
    } finally {
      keyMaterial?.dispose();
    }
  } finally {
    identity.dispose();
  }
}

/**
 * Deterministically produce a 64-byte BIP-340 Schnorr signature (`OP_CHECKDATASIG`, alg 0)
 * over a 32-byte digest using the wallet's origin-scoped SLIP-13 identity key (`index = 0`)
 * for attested origins (preserving on-chain `OP_CHECKDATASIG` compatibility with
 * contracts keyed by the player's SLIP-13 pubkey).
 *
 * When `unverifiedSessionId` is provided (unattested relay session), the signing
 * key is cryptographically isolated to that session so an unverified site can NEVER
 * forge signatures for the real attested origin or spend its coins.
 */
export function signOriginDataSig({ seed, origin, digestHex, domain, unverifiedSessionId = null }) {
  if (!(seed instanceof Uint8Array) || seed.length === 0) {
    throw new WalletConnectError('wallet_locked');
  }
  const normalizedOrigin = normalizeOrigin(origin);
  const cleanDigest = String(digestHex).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleanDigest)) {
    throw new WalletConnectError('invalid_request', 'digestHex must be a 64-character hex string.');
  }
  const cleanSessionId = typeof unverifiedSessionId === 'string' && unverifiedSessionId.trim()
    ? unverifiedSessionId.trim()
    : null;
  const digestBytes = hexToBytes(cleanDigest);
  const identity = deriveSlip13Identity(seed, normalizedOrigin, 0);
  try {
    const keyMaterial = cleanSessionId
      ? deriveUnverifiedSessionKey(
          identity.secret,
          cleanSessionId,
          `${LOTUS_DATA_SIG_SCHEME}\0unverified-relayed\0${normalizedOrigin}`,
        )
      : null;
    try {
      const signingSecret = keyMaterial ? keyMaterial.secret : identity.secret;
      const pubkey = keyMaterial ? keyMaterial.pubkey : pubkeyToHex(identity.pubkey);
      const auxRand = sha256(
        textEncoder.encode(
          cleanSessionId
            ? `${LOTUS_DATA_SIG_SCHEME}\0unverified-relayed\0${cleanSessionId}\0${normalizedOrigin}\0${domain ?? ''}`
            : `${LOTUS_DATA_SIG_SCHEME}\0attested\0${normalizedOrigin}\0${domain ?? ''}`,
        ),
      );
      const sigBytes = schnorr.sign(digestBytes, signingSecret, auxRand);
      return {
        signature: bytesToHex(sigBytes),
        pubkey,
        digestHex: cleanDigest,
        origin: normalizedOrigin,
        scheme: LOTUS_DATA_SIG_SCHEME,
      };
    } finally {
      keyMaterial?.dispose();
    }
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
  requireApproval = false,
  sessionAuthorized = false,
}) {
  if (originAttestation !== undefined && originAttestation !== null && !isOriginAttestation(originAttestation)) {
    throw new WalletConnectError('origin_mismatch', silentErrorMessage);
  }
  const validAttestation = isOriginAttestation(originAttestation) ? originAttestation : null;
  if (validAttestation?.kind === 'unverified-relayed') {
    const claimedOrigin = validAttestation.claimedOrigin;
    const sessionId = validAttestation.sessionId;
    if (!claimedOrigin || !sessionId || typeof approve !== 'function') {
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
    return { origin, unverifiedSessionId: sessionId };
  }
  if (
    validAttestation?.kind === 'domain-attested' ||
    validAttestation?.kind === 'browser-attested'
  ) {
    const attestedOrigin = normalizeOrigin(validAttestation.origin);
    if (verifiedOrigin && normalizeOrigin(verifiedOrigin) !== attestedOrigin) {
      throw new WalletConnectError(
        'origin_mismatch',
        'Verified origin does not match the origin attestation.',
      );
    }
    if (requireApproval) {
      const isSessionAuthorizedDomain =
        Boolean(sessionAuthorized) && validAttestation.kind === 'domain-attested';
      if (!isSessionAuthorizedDomain) {
        if (typeof approve !== 'function') {
          throw new WalletConnectError('origin_mismatch', silentErrorMessage);
        }
        const decision = await approve(
          {
            ...approvalPayload,
            origin: attestedOrigin,
            originAttestation: validAttestation,
            unverifiedOrigin: false,
          },
          signal,
        );
        if (signal?.aborted || !decision?.approved) {
          throw new WalletConnectError('user_rejected', rejectedMessage.replace('{walletName}', walletName));
        }
      }
    }
    return { origin: attestedOrigin, unverifiedSessionId: null };
  }
  if (!verifiedOrigin) {
    throw new WalletConnectError('origin_mismatch');
  }
  const normalized = normalizeOrigin(verifiedOrigin);
  if (requireApproval) {
    if (typeof approve !== 'function') {
      throw new WalletConnectError('origin_mismatch', silentErrorMessage);
    }
    const decision = await approve(
      {
        ...approvalPayload,
        origin: normalized,
        unverifiedOrigin: false,
      },
      signal,
    );
    if (signal?.aborted || !decision?.approved) {
      throw new WalletConnectError('user_rejected', rejectedMessage.replace('{walletName}', walletName));
    }
  }
  return { origin: normalized, unverifiedSessionId: null };
}

/**
 * Handle a `browser-connect/1` `wallet_deriveAppSecret` request.
 * Unattested relay sessions NEVER silently derive secrets under a claimed origin:
 * they require explicit interactive user approval AND are cryptographically
 * isolated to their relay session so they can never derive an attested origin's secret.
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
      return errorResponse(id, declinedError(request, walletName), walletName);
    }
    const validated = validateDeriveAppSecretRequest(request);
    const { origin, unverifiedSessionId } = await resolveOriginForAppSecret({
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
      requireApproval: false,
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
      unverifiedSessionId,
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
 * Always requires explicit user approval (no silent signing oracle on verified
 * origins), except when an already domain-attested relay session has explicitly
 * authorized `wallet_signDataSig` during pairing without an interactive prompt
 * handler. Unattested relay sessions always prompt and use a session-isolated key.
 */
export async function handleSignDataSigRequest(
  request,
  { verifiedOrigin, originAttestation, signal } = {},
  {
    walletName = 'Vase',
    getSeed,
    approve,
    assertLive,
    sessionAuthorized = false,
  } = {},
) {
  const id = extractRequestId(request);
  try {
    if (signal?.aborted) {
      return errorResponse(id, declinedError(request, walletName), walletName);
    }
    const validated = validateSignDataSigRequest(request);
    const { origin, unverifiedSessionId } = await resolveOriginForAppSecret({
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
      requireApproval: true,
      sessionAuthorized,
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
      unverifiedSessionId,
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
