import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import {
  LOTUS_MESSAGE_SIGNING_SCHEME,
  WalletConnectError,
  declinedError,
  errorResponse,
  isOriginAttestation,
  normalizeOrigin,
  originDomain,
  successResponse,
  validateSignMessageRequest,
} from '@givelotus/browser-connect/wallet';
import {
  getNetworkBadge,
  inferNetworkFromAddress,
} from './network-routing.js';

export { LOTUS_MESSAGE_SIGNING_SCHEME };

const MESSAGE_PREFIX = new TextEncoder().encode('Lotus Signed Message:\n');
const MESSAGE_VERSION = 0x01;
const RFC6979_RECOVERY_ALGO16 = new TextEncoder().encode('ECDSA+Recovery  ');

export const LOTUS_MESSAGE_CHAIN_IDS = Object.freeze({
  mainnet: '36df495b8bf7cd48ed5a3edc73f94ecfc83ac88aa3132d25e2728695ba424aab',
  testnet: '351f977dc036298ecd5e3fd985695a29ecf5e0f8ddf8a8b41007f4b51367f806',
  regtest: '244898178ea06f0573852df89bc01ad80a65953abe6450d9bdf860ec5b2a5d7a',
});

const SECP256K1_HALF_ORDER = secp256k1.CURVE.n >> 1n;

export function compactSizeBytes(n) {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) {
    throw new RangeError(`Invalid CompactSize length: ${n}`);
  }
  if (n < 253) return Uint8Array.of(n);
  if (n <= 0xffff) {
    return Uint8Array.of(253, n & 0xff, (n >>> 8) & 0xff);
  }
  return Uint8Array.of(
    254,
    n & 0xff,
    (n >>> 8) & 0xff,
    (n >>> 16) & 0xff,
    (n >>> 24) & 0xff,
  );
}

function normalizeChainIdBytes(chainId) {
  if (chainId instanceof Uint8Array) {
    if (chainId.length !== 32) {
      throw new Error('ChainID must be exactly 32 bytes.');
    }
    return chainId;
  }
  if (typeof chainId === 'string' && /^[0-9a-fA-F]{64}$/.test(chainId)) {
    return hexToBytes(chainId.toLowerCase());
  }
  throw new Error('ChainID must be a 32-byte Uint8Array or 64-char hex string.');
}

function bytesToBase64(bytes) {
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  if (typeof b64 !== 'string' || b64.length !== 88 || !/^[A-Za-z0-9+/]{87}=$/.test(b64)) {
    throw new Error('Invalid canonical Base64 compact signature.');
  }
  let out;
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    out = Uint8Array.from(Buffer.from(b64, 'base64'));
  } else {
    const binary = atob(b64);
    out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
  }
  if (out.length !== 65 || bytesToBase64(out) !== b64) {
    throw new Error('Non-canonical Base64 compact signature.');
  }
  return out;
}

/**
 * Compute `SHA256(SHA256(CompactSize(22) || "Lotus Signed Message:\n" || 0x01 ||
 * ChainID[32] || CompactSize(len(msg)) || msg))` per `docs/lotus/message-signing.md`.
 * Preserves exact UTF-8 bytes of `message` with zero trimming or normalization.
 */
export function lotusMessageDigest(chainId, message) {
  const chainIdBytes = normalizeChainIdBytes(chainId);
  const messageBytes =
    message instanceof Uint8Array
      ? message
      : new TextEncoder().encode(String(message));
  const prefixLen = compactSizeBytes(MESSAGE_PREFIX.length);
  const msgLen = compactSizeBytes(messageBytes.length);
  const preimage = new Uint8Array(
    prefixLen.length + MESSAGE_PREFIX.length + 1 + 32 + msgLen.length + messageBytes.length,
  );
  let offset = 0;
  preimage.set(prefixLen, offset);
  offset += prefixLen.length;
  preimage.set(MESSAGE_PREFIX, offset);
  offset += MESSAGE_PREFIX.length;
  preimage[offset++] = MESSAGE_VERSION;
  preimage.set(chainIdBytes, offset);
  offset += 32;
  preimage.set(msgLen, offset);
  offset += msgLen.length;
  preimage.set(messageBytes, offset);
  return sha256(sha256(preimage));
}

/**
 * Sign `message` on `chainId` using `lotus-chain-bound-compact-ecdsa-v1`:
 * low-S compact recoverable ECDSA with RFC 6979 `ECDSA+Recovery  ` personalization.
 */
export function signLotusMessageWithKey({ secretKey, chainId, message }) {
  if (!(secretKey instanceof Uint8Array) || secretKey.length !== 32) {
    throw new Error('Secret key must be 32 bytes.');
  }
  const digest = lotusMessageDigest(chainId, message);
  const sig = secp256k1.sign(digest, secretKey, {
    lowS: true,
    prehash: false,
    extraEntropy: RFC6979_RECOVERY_ALGO16,
  });
  if (typeof sig.recovery !== 'number' || sig.recovery < 0 || sig.recovery > 3) {
    throw new Error('Failed to compute compact ECDSA recovery id.');
  }
  const compact = new Uint8Array(65);
  compact[0] = 27 + 4 + sig.recovery;
  compact.set(sig.toCompactRawBytes(), 1);

  const compressedPub = secp256k1.getPublicKey(secretKey, true);
  const pubkey = bytesToHex(compressedPub.subarray(1));

  return {
    signature: bytesToBase64(compact),
    pubkey,
    digestHex: bytesToHex(digest),
    scheme: LOTUS_MESSAGE_SIGNING_SCHEME,
  };
}

/**
 * Verify a canonical 88-char Base64 `lotus-chain-bound-compact-ecdsa-v1` signature
 * and recover the 32-byte x-only public key (lowercase hex).
 */
export function verifyLotusMessageSignature({ chainId, message, signature, expectedPubkeyHex }) {
  const proof = base64ToBytes(signature);
  const header = proof[0];
  if (header < 31 || header > 34) {
    throw new Error('Invalid compact signature header.');
  }
  const recovery = header - 31;
  const sigObj = secp256k1.Signature.fromCompact(proof.subarray(1)).addRecoveryBit(recovery);
  if (sigObj.r === 0n || sigObj.s === 0n || sigObj.s > SECP256K1_HALF_ORDER) {
    throw new Error('Compact signature must have non-zero low-S scalar.');
  }
  const digest = lotusMessageDigest(chainId, message);
  const point = sigObj.recoverPublicKey(digest);
  const xonly = bytesToHex(point.toRawBytes(true).subarray(1));
  if (expectedPubkeyHex && xonly !== expectedPubkeyHex.toLowerCase()) {
    throw new Error('Recovered public key does not match expected key.');
  }
  return { pubkey: xonly, digestHex: bytesToHex(digest) };
}

function inferWalletNetwork(wallet) {
  const id = String(wallet?.chainIdentifier ?? '').toLowerCase();
  if (id.includes('mainnet')) return 'mainnet';
  if (id.includes('testnet')) return 'testnet';
  if (id.includes('regtest')) return 'regtest';
  const addr = wallet?.localReceiveAddress?.()?.raw ?? '';
  if (addr.startsWith('xpi1')) return 'mainnet';
  if (addr.startsWith('txpi1')) return 'testnet';
  if (addr.startsWith('rxpi1')) return 'regtest';
  return null;
}

function extractRequestId(request) {
  return typeof request?.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(request.id)
    ? request.id
    : '';
}

/**
 * Handle a `browser-connect/1` `wallet_signMessage` request.
 * NEVER signs silently: always requires explicit user approval via `approve(...)`
 * showing the verified origin, signing address, network, and full message text.
 */
export async function handleSignMessageRequest(
  request,
  { verifiedOrigin, originAttestation, signal } = {},
  {
    walletName = 'Vase',
    getWallet,
    approve,
    assertLive,
  } = {},
) {
  const id = extractRequestId(request);
  try {
    if (signal?.aborted) {
      return errorResponse(id, declinedError(request, walletName), walletName);
    }

    const validated = validateSignMessageRequest(request);
    const validAttestation = isOriginAttestation(originAttestation) ? originAttestation : null;
    const isUnverifiedRelayed = validAttestation?.kind === 'unverified-relayed';
    const rawOrigin =
      validAttestation?.kind === 'browser-attested' || validAttestation?.kind === 'domain-attested'
        ? validAttestation.origin
        : isUnverifiedRelayed
          ? validAttestation.claimedOrigin
          : verifiedOrigin;
    const origin = normalizeOrigin(rawOrigin);
    const domain = originDomain(origin);

    const addrNetwork = inferNetworkFromAddress(validated.params.address);
    if (validated.params.network && addrNetwork && validated.params.network !== addrNetwork) {
      return errorResponse(
        validated.id,
        new WalletConnectError(
          'invalid_request',
          `Requested address prefix (${addrNetwork}) does not match requested network "${validated.params.network}".`,
        ),
        walletName,
      );
    }
    const requestedNetwork = validated.params.network ?? addrNetwork ?? undefined;

    await assertLive?.();
    const wallet = await getWallet?.({
      ...(requestedNetwork ? { network: requestedNetwork } : {}),
      ...(validated.params.address ? { address: validated.params.address } : {}),
    });
    if (!wallet) {
      return errorResponse(validated.id, new WalletConnectError('wallet_locked'), walletName);
    }

    const activeNetwork = inferWalletNetwork(wallet);
    if (requestedNetwork && activeNetwork && requestedNetwork !== activeNetwork) {
      return errorResponse(
        validated.id,
        new WalletConnectError(
          'invalid_request',
          `Requested network "${requestedNetwork}" does not match active wallet network "${activeNetwork}".`,
        ),
        walletName,
      );
    }

    const expectedChainId = requestedNetwork ? LOTUS_MESSAGE_CHAIN_IDS[requestedNetwork] : null;
    const walletChainId =
      typeof wallet.chainId === 'string' && /^[0-9a-fA-F]{64}$/.test(wallet.chainId)
        ? wallet.chainId.toLowerCase()
        : null;
    if (expectedChainId && walletChainId && walletChainId !== expectedChainId) {
      return errorResponse(
        validated.id,
        new WalletConnectError(
          'invalid_request',
          `Refusing to cross-sign: wallet chainId does not match ${requestedNetwork}.`,
        ),
        walletName,
      );
    }

    const chainId = walletChainId ?? (activeNetwork ? LOTUS_MESSAGE_CHAIN_IDS[activeNetwork] : null);
    if (!chainId) {
      return errorResponse(
        validated.id,
        new WalletConnectError('invalid_request', 'Active wallet network chain ID is unavailable.'),
        walletName,
      );
    }

    if (typeof wallet.resolveMessageSigningAddress !== 'function' || typeof wallet.withAddressSecret !== 'function') {
      return errorResponse(
        validated.id,
        new WalletConnectError('unsupported_method', 'This wallet does not support Lotus message signing.'),
        walletName,
      );
    }

    let target;
    try {
      target = wallet.resolveMessageSigningAddress(validated.params.address);
    } catch (err) {
      return errorResponse(
        validated.id,
        new WalletConnectError(
          'invalid_request',
          err instanceof Error ? err.message : 'Requested signing address does not belong to this wallet.',
        ),
        walletName,
      );
    }

    if (typeof approve !== 'function') {
      return errorResponse(
        validated.id,
        new WalletConnectError('user_rejected', 'Explicit user approval is required to sign a message.'),
        walletName,
      );
    }

    const effectiveNetwork = activeNetwork || requestedNetwork || 'testnet';
    const decision = await approve(
      {
        origin,
        domain,
        ...(validAttestation ? { originAttestation: validAttestation } : {}),
        ...(isUnverifiedRelayed ? { unverifiedOrigin: true } : {}),
        address: target.address,
        network: effectiveNetwork,
        networkBadge: getNetworkBadge(effectiveNetwork),
        message: validated.params.message,
      },
      signal,
    );

    if (signal?.aborted || !decision?.approved) {
      return errorResponse(
        validated.id,
        new WalletConnectError('user_rejected', `Message signing was declined in ${walletName}.`),
        walletName,
      );
    }

    await assertLive?.();

    const signed = wallet.withAddressSecret(target.branch, target.index, (secretKey) =>
      signLotusMessageWithKey({
        secretKey,
        chainId,
        message: validated.params.message,
      }),
    );

    return successResponse(validated.id, {
      signature: signed.signature,
      address: target.address,
      pubkey: signed.pubkey,
      scheme: LOTUS_MESSAGE_SIGNING_SCHEME,
    });
  } catch (error) {
    if (error instanceof WalletConnectError) {
      return errorResponse(id, error, walletName);
    }
    const msg =
      error instanceof Error && error.message.trim()
        ? error.message.trim()
        : 'Could not sign message.';
    return errorResponse(id, new WalletConnectError('invalid_request', msg), walletName);
  }
}
