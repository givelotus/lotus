// `browser-connect/1` RPC handler for headless cross-chain atomic swaps.
//
// Exposes `lotus_getMultiChainAccounts`, `lotus_htlc*`, and `lotus_adaptor*`
// over Vase's existing `browser-connect/1` channel while keeping Vase's UI
// 100% Lotus-first. Returns `CROSS_CHAIN_UNSUPPORTED` (-32601) for EVM/Solana
// legs so dApps cleanly fall back to MetaMask/Phantom while still passing
// through `0 ETH` recipient addresses for gasless ERC-20 delivery.

import { secp256k1 } from '@noble/curves/secp256k1';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import {
  BROWSER_CONNECT_PROTOCOL,
  WalletConnectError,
  declinedError,
  errorResponse,
  normalizeOrigin,
  successResponse,
} from '@givelotus/browser-connect/wallet';
import {
  SWAP_CHAINS,
  assertSafeSwapTimelocks,
  deriveForeignSwapKey,
  deriveSwapSecret,
  listAllSwaps,
  savePendingSwap,
  updateSwapState,
} from './cross-chain-swap.js';
import {
  FOREIGN_UTXO_CHAINS,
  buildAndSignHtlcClaimTx,
  buildAndSignHtlcLockTx,
  buildAndSignHtlcRefundTx,
  createForeignChainClient,
  deriveHtlcContract,
} from './cross-chain-utxo.js';

export const CROSS_CHAIN_UNSUPPORTED_CODE = -32601;
export const CROSS_CHAIN_UNSUPPORTED_ERROR = 'CROSS_CHAIN_UNSUPPORTED';

export const CROSS_CHAIN_RPC_METHODS = Object.freeze([
  'lotus_getMultiChainAccounts',
  'lotus_htlcPrepareSecret',
  'lotus_htlcCreateLock',
  'lotus_htlcClaim',
  'lotus_htlcRefund',
  'lotus_htlcGetStatus',
  'lotus_adaptorPrepare',
  'lotus_adaptorCreateLock',
  'lotus_adaptorSign',
  'lotus_adaptorComplete',
  'lotus_adaptorRefund',
  'lotus_adaptorGetStatus',
]);

const CROSS_CHAIN_METHOD_SET = new Set(CROSS_CHAIN_RPC_METHODS);
const UNSUPPORTED_NON_UTXO_CHAINS = new Set([
  'evm',
  'ethereum',
  'eth',
  'base',
  'arbitrum',
  'optimism',
  'polygon',
  'usdc',
  'usdt',
  'solana',
  'sol',
]);
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const SOLANA_ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const CURVE_N = secp256k1.CURVE.n;
const enc = new TextEncoder();

export function isCrossChainRpcMethod(method) {
  return (
    typeof method === 'string' &&
    (CROSS_CHAIN_METHOD_SET.has(method) || method.startsWith('lotus_adaptor'))
  );
}

export function isUnsupportedNonUtxoChain(chain) {
  if (typeof chain !== 'string') return false;
  const normalized = chain.trim().toLowerCase();
  return UNSUPPORTED_NON_UTXO_CHAINS.has(normalized) || normalized.startsWith('eip155:') || normalized.startsWith('solana:');
}

function normalizeChainName(chain) {
  if (typeof chain !== 'string') return '';
  const c = chain.trim().toLowerCase();
  if (c === 'xpi') return 'lotus';
  if (c === 'btc') return 'bitcoin';
  if (c === 'bch') return 'bitcoincash';
  if (c === 'xec') return 'ecash';
  if (c === 'doge') return 'dogecoin';
  return c;
}

function extractRequestId(request) {
  return typeof request?.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(request.id)
    ? request.id
    : '';
}

function extractParams(request) {
  if (request?.params && typeof request.params === 'object' && !Array.isArray(request.params)) {
    return request.params;
  }
  if (Array.isArray(request?.params) && request.params[0] && typeof request.params[0] === 'object') {
    return request.params[0];
  }
  return {};
}

function sanitizePassthroughRecipients(params) {
  const out = {};
  if (typeof params.evmRecipientAddress === 'string' && EVM_ADDRESS_RE.test(params.evmRecipientAddress.trim())) {
    out.evmRecipientAddress = params.evmRecipientAddress.trim();
  }
  if (typeof params.solanaRecipientAddress === 'string' && SOLANA_ADDRESS_RE.test(params.solanaRecipientAddress.trim())) {
    out.solanaRecipientAddress = params.solanaRecipientAddress.trim();
  }
  return out;
}

function unsupportedChainResponse(id, chain, passthrough = {}) {
  const normalized = String(chain || '').trim().toLowerCase();
  const isSolana = normalized === 'solana' || normalized === 'sol' || normalized.startsWith('solana:');
  return {
    protocol: BROWSER_CONNECT_PROTOCOL,
    id,
    error: {
      code: CROSS_CHAIN_UNSUPPORTED_ERROR,
      rpcCode: CROSS_CHAIN_UNSUPPORTED_CODE,
      chain: normalized,
      fallbackWallet: isSolana ? 'phantom' : 'metamask',
      message: `Vase does not sign ${normalized} transactions; use ${isSolana ? 'Phantom' : 'MetaMask'} for ${normalized} legs.`,
      ...passthrough,
    },
  };
}

function deriveAdaptorPoint(seed, swapId) {
  let scalarBytes = null;
  for (let counter = 0; counter < 256; counter += 1) {
    const candidate = hmac(
      sha256,
      seed,
      enc.encode(`lotus/vase/cross-chain-adaptor/v1/secret/${swapId}/${counter}`),
    );
    let scalar = 0n;
    for (const b of candidate) scalar = (scalar << 8n) | BigInt(b);
    if (scalar > 0n && scalar < CURVE_N) {
      scalarBytes = candidate;
      break;
    }
  }
  if (!scalarBytes) {
    throw new Error('Adaptor secret derivation failed.');
  }
  const point = secp256k1.getPublicKey(scalarBytes, true);
  return {
    adaptorPointHex: bytesToHex(point),
  };
}

function findSwapRecord(swapId, storage) {
  return listAllSwaps({ storage }).find((s) => s.swapId === swapId) ?? null;
}

/**
 * Handle `browser-connect/1` cross-chain swap RPC requests.
 */
export async function handleCrossChainRpcRequest(
  request,
  { verifiedOrigin, signal } = {},
  {
    walletName = 'Vase',
    getSeed,
    getWallet,
    assertLive,
    storage,
    fetchImpl,
    endpoints = {},
    createClient = createForeignChainClient,
    adaptorHandler,
    lotusHtlcHandler,
  } = {},
) {
  const id = extractRequestId(request);
  try {
    if (signal?.aborted) {
      return errorResponse(id, declinedError(request, walletName), walletName);
    }

    const method = request?.method;
    if (!isCrossChainRpcMethod(method)) {
      return errorResponse(id, new WalletConnectError('unsupported_method'), walletName);
    }

    // Verify origin is a valid connected browser-connect/1 origin.
    normalizeOrigin(verifiedOrigin);
    await assertLive?.();

    const seed = await getSeed?.();
    if (!(seed instanceof Uint8Array) || seed.byteLength !== 32) {
      return errorResponse(id, new WalletConnectError('wallet_locked'), walletName);
    }

    const params = extractParams(request);
    const passthrough = sanitizePassthroughRecipients(params);

    const makeClient = (chain, network = 'mainnet') =>
      createClient({
        chain,
        network,
        endpoint: params.endpoint ?? endpoints?.[chain]?.[network] ?? endpoints?.[chain],
        adapter: params.adapter,
        fetchImpl,
      });

    // -----------------------------------------------------------------------
    // 1. lotus_getMultiChainAccounts
    // -----------------------------------------------------------------------
    if (method === 'lotus_getMultiChainAccounts') {
      const requested = Array.isArray(params.chains) && params.chains.length > 0
        ? params.chains.map(normalizeChainName).filter(Boolean)
        : ['lotus', ...FOREIGN_UTXO_CHAINS];
      const swapId = typeof params.swapId === 'string' && params.swapId ? params.swapId : 'default-account';

      const unsupported = requested.filter(isUnsupportedNonUtxoChain);
      const supported = requested.filter((c) => Object.hasOwn(SWAP_CHAINS, c));

      if (supported.length === 0 && unsupported.length > 0) {
        return unsupportedChainResponse(id, unsupported[0], passthrough);
      }

      let lotusAddress = null;
      if (supported.includes('lotus') && typeof getWallet === 'function') {
        try {
          const wallet = await getWallet();
          lotusAddress = wallet?.localReceiveAddress?.()?.raw ?? null;
        } catch {
          lotusAddress = null;
        }
      }

      const accounts = {};
      for (const chain of supported) {
        const key = deriveForeignSwapKey(seed, chain, swapId);
        accounts[chain] = {
          chain,
          publicKeyHex: key.publicKeyHex,
          pubkeyHashHex: key.pubkeyHashHex,
          address: chain === 'lotus' ? lotusAddress : key.address,
        };
      }

      return successResponse(id, {
        swapId,
        accounts,
        ...(unsupported.length > 0
          ? {
              unsupportedChains: unsupported.map((chain) => ({
                chain,
                code: CROSS_CHAIN_UNSUPPORTED_ERROR,
                rpcCode: CROSS_CHAIN_UNSUPPORTED_CODE,
              })),
            }
          : {}),
        ...passthrough,
      });
    }

    // -----------------------------------------------------------------------
    // 2. lotus_htlcPrepareSecret
    // -----------------------------------------------------------------------
    if (method === 'lotus_htlcPrepareSecret') {
      const swapId = params.swapId;
      const foreignChain = normalizeChainName(params.foreignChain ?? params.chain);
      if (isUnsupportedNonUtxoChain(foreignChain)) {
        return unsupportedChainResponse(id, foreignChain, passthrough);
      }
      if (!Object.hasOwn(SWAP_CHAINS, foreignChain)) {
        return errorResponse(
          id,
          new WalletConnectError('invalid_request', `Unsupported swap chain: ${String(params.foreignChain ?? params.chain)}`),
          walletName,
        );
      }
      if (
        Number.isSafeInteger(params.initiatorRefundUnix) &&
        Number.isSafeInteger(params.responderRefundUnix)
      ) {
        assertSafeSwapTimelocks(params.initiatorRefundUnix, params.responderRefundUnix);
      }

      const network = typeof params.network === 'string' ? params.network : 'mainnet';
      const secret = deriveSwapSecret(seed, swapId);
      const localKey = deriveForeignSwapKey(seed, foreignChain, swapId);

      let htlc = null;
      if (
        foreignChain !== 'lotus' &&
        typeof params.counterpartyPubkeyHex === 'string' &&
        Number.isSafeInteger(params.locktime)
      ) {
        const isInitiator = params.role !== 'responder';
        htlc = deriveHtlcContract({
          chain: foreignChain,
          network,
          hashLockHex: secret.hashLockHex,
          recipientPubkeyHex: isInitiator ? params.counterpartyPubkeyHex : localKey.publicKeyHex,
          senderPubkeyHex: isInitiator ? localKey.publicKeyHex : params.counterpartyPubkeyHex,
          locktime: params.locktime,
        });
      }

      const saved = savePendingSwap(
        {
          swapId,
          foreignChain,
          network,
          protocol: 'htlc',
          hashLockHex: secret.hashLockHex,
          localPubkeyHex: localKey.publicKeyHex,
          localAddress: localKey.address,
          ...(htlc
            ? {
                htlcAddress: htlc.address,
                redeemScriptHex: htlc.redeemScriptHex,
                locktime: htlc.locktime,
              }
            : {}),
          ...(Number.isSafeInteger(params.initiatorRefundUnix)
            ? { initiatorRefundUnix: params.initiatorRefundUnix }
            : {}),
          ...(Number.isSafeInteger(params.responderRefundUnix)
            ? { responderRefundUnix: params.responderRefundUnix }
            : {}),
          ...(typeof params.secondHopChain === 'string' ? { secondHopChain: params.secondHopChain } : {}),
          ...passthrough,
          state: 'created',
        },
        { storage },
      );

      return successResponse(id, {
        swapId,
        foreignChain,
        network,
        hashLockHex: secret.hashLockHex,
        localPubkeyHex: localKey.publicKeyHex,
        localAddress: localKey.address,
        ...(htlc
          ? {
              htlc: {
                kind: htlc.kind,
                address: htlc.address,
                redeemScriptHex: htlc.redeemScriptHex,
                lockingScriptHex: htlc.lockingScriptHex,
                locktime: htlc.locktime,
              },
            }
          : {}),
        ...passthrough,
        state: saved.state,
      });
    }

    // -----------------------------------------------------------------------
    // 3. lotus_htlcCreateLock
    // -----------------------------------------------------------------------
    if (method === 'lotus_htlcCreateLock') {
      const swapId = params.swapId;
      const chain = normalizeChainName(params.chain ?? params.foreignChain);
      if (isUnsupportedNonUtxoChain(chain)) {
        return unsupportedChainResponse(id, chain, passthrough);
      }
      if (!Object.hasOwn(SWAP_CHAINS, chain)) {
        return errorResponse(
          id,
          new WalletConnectError('invalid_request', `Unsupported swap chain: ${String(params.chain)}`),
          walletName,
        );
      }
      if (chain === 'lotus') {
        if (typeof lotusHtlcHandler?.createLock === 'function') {
          const result = await lotusHtlcHandler.createLock(params, { seed, storage });
          return successResponse(id, result);
        }
        const secret = deriveSwapSecret(seed, swapId);
        const hashLockHex = typeof params.hashLockHex === 'string' ? params.hashLockHex.toLowerCase() : secret.hashLockHex;
        const localKey = deriveForeignSwapKey(seed, 'lotus', swapId);
        return successResponse(id, {
          swapId,
          chain: 'lotus',
          hashLockHex,
          localPubkeyHex: localKey.publicKeyHex,
          ...passthrough,
          broadcasted: false,
        });
      }

      const network = typeof params.network === 'string' ? params.network : 'mainnet';
      const localKey = deriveForeignSwapKey(seed, chain, swapId);
      const hashLockHex =
        typeof params.hashLockHex === 'string'
          ? params.hashLockHex.toLowerCase()
          : deriveSwapSecret(seed, swapId).hashLockHex;
      const htlc = deriveHtlcContract({
        chain,
        network,
        hashLockHex,
        recipientPubkeyHex: params.recipientPubkeyHex,
        senderPubkeyHex: params.senderPubkeyHex ?? localKey.publicKeyHex,
        locktime: params.locktime,
      });

      let utxos = Array.isArray(params.utxos) ? params.utxos : null;
      const shouldBroadcast = params.broadcast !== false;
      const client = !utxos || shouldBroadcast ? makeClient(chain, network) : null;
      if (!utxos && params.amountSats !== undefined && client) {
        utxos = await client.getUtxos(localKey.address);
      }

      let signed = null;
      let broadcasted = false;
      let txid = null;
      if (Array.isArray(utxos) && utxos.length > 0 && params.amountSats !== undefined) {
        signed = buildAndSignHtlcLockTx({
          chain,
          network,
          utxos,
          htlcContract: htlc,
          amountSats: params.amountSats,
          senderSecretKey: localKey.secretKey,
          changeAddress: params.changeAddress ?? localKey.address,
          feeSats: params.feeSats,
        });
        txid = signed.txid;
        if (shouldBroadcast && client) {
          const res = await client.broadcastTx(signed.rawTxHex);
          txid = res.txid || signed.txid;
          broadcasted = true;
        }
      }

      savePendingSwap(
        {
          swapId,
          foreignChain: chain,
          network,
          protocol: 'htlc',
          hashLockHex,
          htlcAddress: htlc.address,
          redeemScriptHex: htlc.redeemScriptHex,
          locktime: htlc.locktime,
          ...(txid ? { lockTxid: txid, lockVout: 0 } : {}),
          ...passthrough,
          state: txid ? 'initiator_locked' : 'created',
        },
        { storage },
      );

      return successResponse(id, {
        swapId,
        chain,
        network,
        kind: htlc.kind,
        htlcAddress: htlc.address,
        redeemScriptHex: htlc.redeemScriptHex,
        lockingScriptHex: htlc.lockingScriptHex,
        hashLockHex,
        locktime: htlc.locktime,
        ...(signed ? { txid, vout: 0, rawTxHex: signed.rawTxHex, feeSats: signed.feeSats } : {}),
        ...passthrough,
        broadcasted,
      });
    }

    // -----------------------------------------------------------------------
    // 4. lotus_htlcClaim
    // -----------------------------------------------------------------------
    if (method === 'lotus_htlcClaim') {
      const swapId = params.swapId;
      const chain = normalizeChainName(params.chain ?? params.foreignChain);
      if (isUnsupportedNonUtxoChain(chain)) {
        return unsupportedChainResponse(id, chain, passthrough);
      }
      if (chain === 'lotus' && typeof lotusHtlcHandler?.claim === 'function') {
        const result = await lotusHtlcHandler.claim(params, { seed, storage });
        return successResponse(id, result);
      }
      if (!FOREIGN_UTXO_CHAINS.includes(chain)) {
        return errorResponse(
          id,
          new WalletConnectError('invalid_request', `Unsupported claim chain: ${String(params.chain)}`),
          walletName,
        );
      }

      const network = typeof params.network === 'string' ? params.network : 'mainnet';
      const localKey = deriveForeignSwapKey(seed, chain, swapId);
      const existing = findSwapRecord(swapId, storage);
      const preimageHex =
        typeof params.preimageHex === 'string'
          ? params.preimageHex.toLowerCase()
          : deriveSwapSecret(seed, swapId).preimageHex;
      const htlcScript = params.htlcScript ?? params.htlcScriptHex ?? existing?.redeemScriptHex;
      const destinationAddress = params.destinationAddress ?? localKey.address;

      const signed = buildAndSignHtlcClaimTx({
        chain,
        network,
        utxo: params.utxo,
        htlcScript,
        preimageHex,
        recipientSecretKey: localKey.secretKey,
        destinationAddress,
        feeSats: params.feeSats,
      });

      let txid = signed.txid;
      let broadcasted = false;
      if (params.broadcast !== false) {
        const client = makeClient(chain, network);
        const res = await client.broadcastTx(signed.rawTxHex);
        txid = res.txid || signed.txid;
        broadcasted = true;
      }

      if (existing) {
        updateSwapState(swapId, 'claimed', { claimTxid: txid }, { storage });
      } else {
        savePendingSwap(
          {
            swapId,
            foreignChain: chain,
            network,
            protocol: 'htlc',
            claimTxid: txid,
            ...passthrough,
            state: 'claimed',
          },
          { storage },
        );
      }

      return successResponse(id, {
        swapId,
        chain,
        network,
        txid,
        rawTxHex: signed.rawTxHex,
        outputValueSats: signed.outputValueSats,
        feeSats: signed.feeSats,
        destinationAddress,
        broadcasted,
      });
    }

    // -----------------------------------------------------------------------
    // 5. lotus_htlcRefund
    // -----------------------------------------------------------------------
    if (method === 'lotus_htlcRefund') {
      const swapId = params.swapId;
      const chain = normalizeChainName(params.chain ?? params.foreignChain);
      if (isUnsupportedNonUtxoChain(chain)) {
        return unsupportedChainResponse(id, chain, passthrough);
      }
      if (chain === 'lotus' && typeof lotusHtlcHandler?.refund === 'function') {
        const result = await lotusHtlcHandler.refund(params, { seed, storage });
        return successResponse(id, result);
      }
      if (!FOREIGN_UTXO_CHAINS.includes(chain)) {
        return errorResponse(
          id,
          new WalletConnectError('invalid_request', `Unsupported refund chain: ${String(params.chain)}`),
          walletName,
        );
      }

      const network = typeof params.network === 'string' ? params.network : 'mainnet';
      const localKey = deriveForeignSwapKey(seed, chain, swapId);
      const existing = findSwapRecord(swapId, storage);
      const htlcScript = params.htlcScript ?? params.htlcScriptHex ?? existing?.redeemScriptHex;
      const locktime = params.locktime ?? existing?.locktime;
      const destinationAddress = params.destinationAddress ?? localKey.address;

      const signed = buildAndSignHtlcRefundTx({
        chain,
        network,
        utxo: params.utxo,
        htlcScript,
        locktime,
        senderSecretKey: localKey.secretKey,
        destinationAddress,
        feeSats: params.feeSats,
      });

      let txid = signed.txid;
      let broadcasted = false;
      if (params.broadcast !== false) {
        const client = makeClient(chain, network);
        const res = await client.broadcastTx(signed.rawTxHex);
        txid = res.txid || signed.txid;
        broadcasted = true;
      }

      if (existing) {
        updateSwapState(swapId, 'refunded', { refundTxid: txid }, { storage });
      } else {
        savePendingSwap(
          {
            swapId,
            foreignChain: chain,
            network,
            protocol: 'htlc',
            locktime,
            refundTxid: txid,
            ...passthrough,
            state: 'refunded',
          },
          { storage },
        );
      }

      return successResponse(id, {
        swapId,
        chain,
        network,
        txid,
        rawTxHex: signed.rawTxHex,
        outputValueSats: signed.outputValueSats,
        feeSats: signed.feeSats,
        locktime,
        destinationAddress,
        broadcasted,
      });
    }

    // -----------------------------------------------------------------------
    // 6. lotus_htlcGetStatus
    // -----------------------------------------------------------------------
    if (method === 'lotus_htlcGetStatus') {
      const requestedChain = params.chain ? normalizeChainName(params.chain) : '';
      if (requestedChain && isUnsupportedNonUtxoChain(requestedChain)) {
        return unsupportedChainResponse(id, requestedChain, passthrough);
      }

      const swapId = typeof params.swapId === 'string' ? params.swapId : '';
      const swap = swapId ? findSwapRecord(swapId, storage) : null;
      const chain = requestedChain || swap?.foreignChain || '';
      const network = typeof params.network === 'string' ? params.network : swap?.network || 'mainnet';
      const address = params.address ?? swap?.htlcAddress ?? null;
      const lockTxid = params.txid ?? swap?.lockTxid ?? null;
      const lockVout = params.vout ?? swap?.lockVout ?? 0;
      const expectedHashLockHex = params.expectedHashLockHex ?? swap?.hashLockHex ?? null;

      let onChain = null;
      if (params.watchOnChain !== false && FOREIGN_UTXO_CHAINS.includes(chain) && (address || lockTxid)) {
        const client = makeClient(chain, network);
        const lockStatus = address
          ? await client.watchHtlcLock({
              address,
              minAmountSats: params.minAmountSats ?? 0n,
            })
          : null;
        const spendStatus = lockTxid
          ? await client.watchHtlcSpend({
              txid: lockTxid,
              vout: lockVout,
              expectedHashLockHex,
            })
          : null;
        onChain = { lock: lockStatus, spend: spendStatus };
      }

      return successResponse(id, {
        swapId: swapId || null,
        swap,
        pendingSwaps: swapId ? undefined : listAllSwaps({ storage }),
        onChain,
        ...passthrough,
      });
    }

    // -----------------------------------------------------------------------
    // 7. lotus_adaptor* (1-hop UTXO <-> UTXO scriptless adaptor swaps)
    // -----------------------------------------------------------------------
    if (method.startsWith('lotus_adaptor')) {
      const chain = normalizeChainName(params.chain ?? params.foreignChain ?? 'bitcoin');
      if (isUnsupportedNonUtxoChain(chain)) {
        return unsupportedChainResponse(id, chain, passthrough);
      }
      if (!Object.hasOwn(SWAP_CHAINS, chain)) {
        return errorResponse(
          id,
          new WalletConnectError('invalid_request', `Unsupported adaptor chain: ${String(params.chain ?? params.foreignChain)}`),
          walletName,
        );
      }

      if (typeof adaptorHandler === 'function') {
        const result = await adaptorHandler(method, params, { seed, storage });
        return successResponse(id, result);
      }

      const swapId = params.swapId;
      if (method === 'lotus_adaptorPrepare') {
        const localKey = deriveForeignSwapKey(seed, chain, swapId);
        const { adaptorPointHex } = deriveAdaptorPoint(seed, swapId);
        const saved = savePendingSwap(
          {
            swapId,
            foreignChain: chain,
            network: typeof params.network === 'string' ? params.network : 'mainnet',
            protocol: 'adaptor',
            adaptorPointHex,
            localPubkeyHex: localKey.publicKeyHex,
            localAddress: localKey.address,
            state: 'created',
          },
          { storage },
        );
        return successResponse(id, {
          swapId,
          chain,
          adaptorPointHex,
          localPubkeyHex: localKey.publicKeyHex,
          localAddress: localKey.address,
          state: saved.state,
        });
      }

      if (method === 'lotus_adaptorGetStatus') {
        const swap = swapId ? findSwapRecord(swapId, storage) : null;
        return successResponse(id, { swapId: swapId || null, swap });
      }

      return errorResponse(
        id,
        new WalletConnectError('unsupported_method', `Adaptor method "${method}" requires an active adaptor signer.`),
        walletName,
      );
    }

    return errorResponse(id, new WalletConnectError('unsupported_method'), walletName);
  } catch (error) {
    if (error instanceof WalletConnectError) {
      return errorResponse(id, error, walletName);
    }
    const msg =
      error instanceof Error && error.message.trim()
        ? error.message.trim()
        : 'Cross-chain swap request failed.';
    return errorResponse(id, new WalletConnectError('invalid_request', msg), walletName);
  }
}
