// `browser-connect/1` RPC handler for headless cross-chain atomic swaps.
//
// Exposes the exact `@givelotus/browser-connect` cross-chain RPC methods over
// Vase's live `browser-connect/1` sessions while keeping Vase's UI 100%
// Lotus-first:
//   - `lotus_getMultiChainAccounts`
//   - `lotus_htlcPrepareSecret`
//   - `lotus_htlcCreateLock`
//   - `lotus_htlcClaim`
//   - `lotus_htlcRefund`
//   - `lotus_htlcGetStatus`
//   - `lotus_adaptorPreparePoint` (requires active adaptor signer)
//   - `lotus_adaptorPreSign` (requires active adaptor signer)
//   - `lotus_adaptorComplete` (requires active adaptor signer)
//
// Security invariants enforced unconditionally (Claims 12, 20, 38, 40):
// 1. Page-supplied `endpoint`, `adapter`, and `network` are ALWAYS ignored;
//    only the wallet's own active network profile and endpoints are used.
// 2. The wallet chooses every fresh `swapId` and refuses any reused `swapId`.
//    The 32-byte preimage NEVER leaves the wallet.
// 3. Before locking (responder) or claiming (initiator or responder), the
//    wallet recomputes the counterparty lock address (via SDK
//    `buildBitcoinFamilyHtlcScript`) or Lotus HTLC root from the swap terms,
//    verifies on its OWN connection that an unspent output of that exact value
//    exists and meets the SDK confirmation depth table (`meetsHtlcConfirmationDepth`),
//    and checks the timelock margin and step deadline (`computeSwapDeadlines`,
//    `isSwapStepOpen`) against the chain's own lock clock (Median Time Past).
// 4. Returns `CROSS_CHAIN_UNSUPPORTED` (-32601) for EVM/Solana legs so callers
//    know Vase only signs UTXO chains.

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { ChronikClient } from '@givelotus/chronik-client';
import {
  BROWSER_CONNECT_PROTOCOL,
  CROSS_CHAIN_RPC_METHODS as SDK_CROSS_CHAIN_RPC_METHODS,
  HTLC_HASH_ALGORITHM,
  LOTUS_MAINNET_CAIP2,
  LOTUS_REGTEST_CAIP2,
  LOTUS_TESTNET_CAIP2,
  MIN_CLTV_TIMESTAMP_UNIX,
  WalletConnectError,
  computeSwapDeadlines,
  declinedError,
  errorResponse,
  isSwapStepOpen,
  meetsHtlcConfirmationDepth,
  normalizeOrigin,
  successResponse,
  verifyHtlcPreimage,
} from '@givelotus/browser-connect/wallet';
import {
  LOTUS_ADDRESS_PREFIXES,
  LOTUS_REGTEST,
  LOTUS_TESTNET,
  decodeLotusAddress,
  lotusBranchLeaf,
  lotusKeyhash,
  lotusKeyhashAddressOfSecret,
  lotusKeyhashProgram,
} from '@givelotus/nakamoto/lotus';
import {
  SWAP_CHAINS,
  SWAP_ID_RE,
  allocateSwapId,
  assertSwapId,
  deriveForeignSwapKey,
  deriveSwapSecret,
  getSwapRecord,
  hasSwapRecord,
  knownSwapId,
  listAllSwaps,
  savePendingSwap,
  updateSwapState,
} from './cross-chain-swap.js';
import { hasOwnLock, isClaimOver, isOwnLockOpen, isSameLock, swapClaims, withLocksOf } from './swap-locks.js';
import { swapPair } from './open-swaps.js';
import { foreignEndpoint, resolveConfiguredForeignEndpoints } from './foreign-endpoints.js';
import {
  FOREIGN_UTXO_CHAINS,
  buildAndSignHtlcClaimTx,
  buildAndSignHtlcLockTx,
  buildAndSignHtlcRefundTx,
  buildAndSignLockInputReturnTx,
  buildAndSignLotusHtlcSpendTx,
  compileLotusHtlcContract,
  computeForeignHtlcFee,
  createForeignChainClient,
  deriveHtlcContract,
  extractPreimageFromLotusWire,
  extractPreimageFromTx,
  fetchLotusOutputRecord,
  foreignMoveCost,
  htlcOfScript,
  inspectLotusHtlcLock,
  lotusCoinSafeUntil,
  lotusMoveCost,
  paysLotusLock,
  isLotusCoinOf,
  readWaitingLotusInputs,
  readWaitingParents,
  paysMorePerByte,
  planHtlcLock,
  planLockInputReturn,
  readLotusTipInfo,
  readLotusTxDepth,
  watchLotusCoinSpend,
  watchLotusHtlcSpend,
} from './cross-chain-utxo.js';

export { resolveConfiguredForeignEndpoints };

export const CROSS_CHAIN_UNSUPPORTED_CODE = -32601;
export const CROSS_CHAIN_UNSUPPORTED_ERROR = 'CROSS_CHAIN_UNSUPPORTED';

/** Exact `browser-connect/1` cross-chain RPC method names from the SDK. */
export const CROSS_CHAIN_RPC_METHODS = Object.freeze(
  Object.values(SDK_CROSS_CHAIN_RPC_METHODS),
);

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
const HEX_32_RE = /^[0-9a-fA-F]{64}$/;
const DECIMAL_INT_RE = /^[0-9]+$/;
const LOCK_ID_RE = /^([0-9a-fA-F]{64}):(\d+)$/;

const FOREIGN_CAIP2_MAP = Object.freeze({
  bitcoin: Object.freeze({
    mainnet: 'bip122:000000000019d6689c085ae165831e93',
    testnet: 'bip122:000000000933ea01ad0ee984209779ba',
    regtest: 'bip122:0f9188f13cb7b2c71f2a335e3a4fc328',
  }),
  bitcoincash: Object.freeze({
    mainnet: 'bip122:000000000000000000651ef99cb9fcbe',
    testnet: 'bip122:000000000933ea01ad0ee984209779ba',
    regtest: 'bip122:0f9188f13cb7b2c71f2a335e3a4fc328',
  }),
  ecash: Object.freeze({
    mainnet: 'bip122:000000000000000000651ef99cb9fcbe',
    testnet: 'bip122:000000000933ea01ad0ee984209779ba',
    regtest: 'bip122:0f9188f13cb7b2c71f2a335e3a4fc328',
  }),
  dogecoin: Object.freeze({
    mainnet: 'bip122:1a91e3dace36e2be3bf030a65679fe82',
    testnet: 'bip122:bb0a78264637406b6360aad926284d54',
    regtest: 'bip122:bb0a78264637406b6360aad926284d54',
  }),
});

const LOTUS_MAINNET_DESC = Object.freeze({
  ...LOTUS_TESTNET,
  network: 'mainnet',
  address: Object.freeze({
    ...LOTUS_TESTNET.address,
    hrp: 'xpi',
    checksumConstant: LOTUS_ADDRESS_PREFIXES.xpi.checksumConstant,
  }),
});

const CHAIN_ASSET_META = Object.freeze({
  lotus: Object.freeze({ symbol: 'XPI', decimals: 6, unit: 'atoms' }),
  bitcoin: Object.freeze({ symbol: 'BTC', decimals: 8, unit: 'sats' }),
  bitcoincash: Object.freeze({ symbol: 'BCH', decimals: 8, unit: 'sats' }),
  ecash: Object.freeze({ symbol: 'XEC', decimals: 2, unit: 'sats' }),
  dogecoin: Object.freeze({ symbol: 'DOGE', decimals: 8, unit: 'koinu' }),
});

function formatChainAtoms(chain, atoms) {
  const meta = CHAIN_ASSET_META[chain] ?? { symbol: String(chain || '').toUpperCase(), decimals: 8, unit: 'atoms' };
  const val = typeof atoms === 'bigint' ? atoms : BigInt(atoms);
  const sign = val < 0n ? '-' : '';
  const abs = val < 0n ? -val : val;
  const scale = 10n ** BigInt(meta.decimals);
  const whole = abs / scale;
  const frac = (abs % scale).toString().padStart(meta.decimals, '0').replace(/0+$/, '');
  return `${sign}${whole.toString()}${frac ? `.${frac}` : ''} ${meta.symbol}`;
}

function assetSymbolForChain(chain) {
  return CHAIN_ASSET_META[chain]?.symbol ?? String(chain || '').toUpperCase();
}

const LOTUS_CHAIN_DESCRIPTORS = Object.freeze({
  mainnet: LOTUS_MAINNET_DESC,
  testnet: LOTUS_TESTNET,
  regtest: LOTUS_REGTEST,
});

export function isCrossChainRpcMethod(method) {
  return typeof method === 'string' && CROSS_CHAIN_METHOD_SET.has(method);
}

export function isUnsupportedNonUtxoChain(chain) {
  if (typeof chain !== 'string') return false;
  const normalized = chain.trim().toLowerCase();
  return (
    UNSUPPORTED_NON_UTXO_CHAINS.has(normalized) ||
    normalized.startsWith('eip155:') ||
    normalized.startsWith('solana:')
  );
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

function normalizeWalletNetwork(raw) {
  if (typeof raw !== 'string') return null;
  const n = raw.trim().toLowerCase();
  if (n === 'main' || n === 'mainnet') return 'mainnet';
  if (n === 'test' || n === 'testnet') return 'testnet';
  if (n === 'regtest') return 'regtest';
  return null;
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
      fallbackStandard: isSolana ? 'solana-wallet-standard' : 'eip-1193',
      message: `Vase does not sign ${normalized} transactions; use an external wallet for ${normalized} legs.`,
      ...passthrough,
    },
  };
}

function caip2ForChain(chain, walletNetwork, wallet = null) {
  if (chain === 'lotus') {
    if (typeof wallet?.chain?.caip2 === 'string' && wallet.chain.caip2) {
      return wallet.chain.caip2;
    }
    if (walletNetwork === 'regtest') return LOTUS_REGTEST_CAIP2;
    if (walletNetwork === 'testnet') return LOTUS_TESTNET_CAIP2;
    return LOTUS_MAINNET_CAIP2;
  }
  return FOREIGN_CAIP2_MAP[chain]?.[walletNetwork] ?? '';
}

function parseLockId(lockId) {
  if (typeof lockId !== 'string') return { txid: null, vout: null };
  const m = LOCK_ID_RE.exec(lockId.trim());
  if (!m) return { txid: null, vout: null };
  return { txid: m[1].toLowerCase(), vout: Number(m[2]) };
}

function parsePositiveAtoms(value, label) {
  if (typeof value === 'bigint') {
    if (value <= 0n) throw new WalletConnectError('invalid_request', `${label} must be positive.`);
    return value;
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    return BigInt(value);
  }
  if (typeof value === 'string' && DECIMAL_INT_RE.test(value.trim())) {
    const parsed = BigInt(value.trim());
    if (parsed <= 0n) throw new WalletConnectError('invalid_request', `${label} must be positive.`);
    return parsed;
  }
  throw new WalletConnectError('invalid_request', `${label} must be a positive integer amount.`);
}

function normalizeHashHex(value, label = 'hashLockHex') {
  if (typeof value !== 'string') {
    throw new WalletConnectError('invalid_request', `${label} must be a 32-byte hex SHA-256 hash.`);
  }
  const clean = value.trim().replace(/^0x/i, '').toLowerCase();
  if (!HEX_32_RE.test(clean)) {
    throw new WalletConnectError('invalid_request', `${label} must be a 32-byte hex SHA-256 hash.`);
  }
  return clean;
}

function normalizeRefundTime(value, label = 'refundTimeUnix') {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < MIN_CLTV_TIMESTAMP_UNIX ||
    value > 0xffffffff
  ) {
    throw new WalletConnectError(
      'invalid_request',
      `${label} must be a Unix timestamp in [${MIN_CLTV_TIMESTAMP_UNIX}, 4294967295].`,
    );
  }
  return value;
}

function pubkeyMatches(chain, expectedHex, key) {
  if (typeof expectedHex !== 'string' || !expectedHex.trim()) return false;
  const clean = expectedHex.trim().toLowerCase();
  if (clean === key.publicKeyHex) return true;
  if (chain === 'lotus' && clean === key.xOnlyPubkeyHex) return true;
  return false;
}

/**
 * Resolve which wallet-owned deterministic key matches `expectedPubkeyHex` on
 * `chain` (checks both the swap-specific key and `'default-account'`). When
 * `expectedPubkeyHex` is supplied and matches neither, refuses to sign for a
 * key the wallet does not control.
 */
function resolveWalletSigningKey(seed, chain, swapId, walletNetwork, expectedPubkeyHex) {
  const swapKey = deriveForeignSwapKey(seed, chain, swapId, walletNetwork);
  const defaultKey = deriveForeignSwapKey(seed, chain, 'default-account', walletNetwork);
  if (expectedPubkeyHex === undefined || expectedPubkeyHex === null || expectedPubkeyHex === '') {
    return defaultKey;
  }
  if (pubkeyMatches(chain, expectedPubkeyHex, swapKey)) return swapKey;
  if (pubkeyMatches(chain, expectedPubkeyHex, defaultKey)) return defaultKey;
  throw new WalletConnectError(
    'invalid_request',
    `Public key on ${chain} does not belong to this wallet.`,
  );
}

/**
 * An open swap that this page cannot finish, because its keys are in another wallet of the user or
 * its coins are on another network. Says what the user has to open, or returns null.
 */
function swapNeedsAnother(swap, seed, walletNetwork) {
  const lockChain = swap.lockChain ?? swap.foreignChain;
  let code = null;
  let where;
  if (swap.network && swap.network !== walletNetwork) {
    code = 'other_network';
    where = `on the ${swap.network} network`;
  } else {
    // Of a swap whose own lock Vase does not know, the key of the user in the lock of the other side tells.
    const [chain, key] = swap.senderPubkeyHex ? [lockChain, swap.senderPubkeyHex] : [swap.counterparty?.chain, swap.counterparty?.recipientPubkeyHex];
    const isOurs = !key || !Object.hasOwn(SWAP_CHAINS, chain) || [swap.swapId, 'default-account'].some((id) =>
      pubkeyMatches(chain, key, deriveForeignSwapKey(seed, chain, id, walletNetwork)),
    );
    if (!isOurs) {
      code = 'other_wallet';
      where = swap.walletName ? `in your wallet "${swap.walletName}"` : 'in another wallet of yours';
    }
  }
  if (!code) return null;
  const until =
    swap.role === 'responder' && Number.isSafeInteger(swap.initiatorRefundUnix)
      ? ` before ${new Date(swap.initiatorRefundUnix * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC. After that the other side can take back their coins`
      : '';
  return {
    code,
    message: `You have an open swap ${where}. Vase cannot finish it from here. Open that ${code === 'other_network' ? 'network' : 'wallet'} and keep it open${until}.`,
  };
}

function lotusChainDescriptorFor(walletNetwork, wallet) {
  if (wallet?.chain?.address?.hrp) return wallet.chain;
  return LOTUS_CHAIN_DESCRIPTORS[walletNetwork] ?? LOTUS_MAINNET_DESC;
}

function resolveLotusChronik({ wallet, lotusChronik, fetchImpl, timeoutMs }) {
  if (lotusChronik) return lotusChronik;
  const api = wallet?.indexer?.paymentCodeApi;
  if (api?.base) {
    return new ChronikClient({
      baseUrl: api.base,
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
      ...(timeoutMs ? { timeoutMs } : {}),
    });
  }
  return null;
}

/** Stands for the Lotus server while the Lotus wallet does not open: every question fails with that reason. */
function failingLotusChronik(reason) {
  const fail = async () => { throw reason; };
  return { status: fail, block: fail, output: fail, branchUtxos: fail, branchOutputs: fail, rawTx: fail, broadcastTx: fail };
}

/**
 * Derive a Lotus payout/refund destination EXCLUSIVELY from this wallet's own
 * keys (NEVER from page-supplied `recipientAddress` or `refundAddress`).
 */
function resolveWalletLotusDestination(wallet, walletNetwork, fallbackKey) {
  const chainDesc = lotusChainDescriptorFor(walletNetwork, wallet);
  const walletAddr = wallet?.localReceiveAddress?.()?.raw || null;
  if (walletAddr) {
    const decoded = decodeLotusAddress(chainDesc, walletAddr);
    if (decoded.ok && decoded.value.root) {
      return {
        destinationRoot: bytesToHex(decoded.value.root),
        destinationAddress: walletAddr,
      };
    }
  }
  const xOnly = hexToBytes(fallbackKey.xOnlyPubkeyHex);
  return {
    destinationRoot: bytesToHex(lotusBranchLeaf(chainDesc, lotusKeyhashProgram(lotusKeyhash(xOnly)))),
    destinationAddress: lotusKeyhashAddressOfSecret(chainDesc, fallbackKey.secretKey),
  };
}

function normalizeCounterpartyTerms(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new WalletConnectError('invalid_request', 'Counterparty lock terms are required.');
  }
  const chain = normalizeChainName(raw.chain);
  if (!Object.hasOwn(SWAP_CHAINS, chain)) {
    throw new WalletConnectError('invalid_request', `Unsupported counterparty chain: ${String(raw.chain)}`);
  }
  const hashLockHex = normalizeHashHex(raw.hashLockHex, 'counterparty.hashLockHex');
  const amountAtoms = parsePositiveAtoms(
    raw.amountAtoms ?? raw.amountSats ?? raw.valueAtoms,
    'counterparty.amountAtoms',
  );
  const refundTimeUnix = normalizeRefundTime(
    raw.refundTimeUnix ?? raw.locktime,
    'counterparty.refundTimeUnix',
  );
  const senderPubkeyHex = typeof raw.senderPubkeyHex === 'string' ? raw.senderPubkeyHex.trim().toLowerCase() : '';
  const recipientPubkeyHex = typeof raw.recipientPubkeyHex === 'string' ? raw.recipientPubkeyHex.trim().toLowerCase() : '';
  if (!senderPubkeyHex || !recipientPubkeyHex) {
    throw new WalletConnectError(
      'invalid_request',
      'Counterparty terms must include senderPubkeyHex and recipientPubkeyHex.',
    );
  }
  const parsedLock = parseLockId(raw.lockId);
  const vout = Number.isInteger(raw.vout) && raw.vout >= 0 ? raw.vout : parsedLock.vout;
  const txid = typeof raw.txid === 'string' && HEX_32_RE.test(raw.txid) ? raw.txid.toLowerCase() : parsedLock.txid;
  return {
    chain,
    hashLockHex,
    amountAtoms,
    refundTimeUnix,
    senderPubkeyHex,
    recipientPubkeyHex,
    // One transaction can have many outputs, and pay the lock with more than one. A txid without the output names none
    // of them, and an output without the txid neither: then the lock is looked up by its terms.
    ...(txid && vout !== null ? { txid, vout } : {}),
  };
}

/** Nobody can claim a lock whose coins come straight out of a mined block, before many blocks later. */
function assertSpendableNow(chain, blocksLeft) {
  if (!blocksLeft) return;
  throw new WalletConnectError(
    'invalid_request',
    `The ${assetSymbolForChain(chain)} of the other side comes straight out of a mined block. Nobody can spend it for another ${blocksLeft} blocks, and you could be too late then. Vase did not sign anything. Try again after that.`,
  );
}

/** For `isGood`: whether `check` accepts a coin. One that cannot be read must not stop the look at the others. */
const passes = (check, isWanted = () => true) => async (...args) => {
  try {
    await check(...args);
    return isWanted(...args);
  } catch {
    return false;
  }
};

/** A coin that `client` can spend now. */
const isSpendableNow = (client, chain) =>
  passes(async (utxo) => assertSpendableNow(chain, await client.blocksUntilSpendable(utxo.txid, utxo.confirmations)));

/**
 * Recompute the counterparty's HTLC lock destination (Bitcoin-family address
 * via SDK `buildBitcoinFamilyHtlcScript`, or Lotus MAST root via compiler) and
 * verify on the wallet's OWN connection that an unspent output of the exact
 * expected value exists and meets the SDK confirmation depth table.
 *
 * Also, that the user can really claim it until the other side can refund it: its coins can be spent
 * now, and do not expire before. `mayBeOut`: too late to ask that, our claim may be out. `isSecretOut`: too late to ask
 * for more blocks too, the claim must go out anyway.
 * Anyone can put more coins of that value there: one that passes is enough (see `isGood`).
 * `isClaim`: a lock with the script of Vase until 2.8 counts too. It never does before we answer it.
 */
async function verifyCounterpartyLockOnOwnConnection({
  counterparty,
  expectedHashLockHex,
  seed,
  swapId,
  walletNetwork,
  makeForeignClient,
  lotusChronik,
  lotusHtlcHandler,
  isSecretOut = false,
  mayBeOut = isSecretOut,
  isClaim = false,
  isFree = () => true,
}) {
  if (counterparty.hashLockHex !== expectedHashLockHex) {
    throw new WalletConnectError(
      'invalid_request',
      'Counterparty lock hashLockHex does not match swap terms.',
    );
  }
  // Verify the counterparty lock pays a key owned by THIS wallet.
  resolveWalletSigningKey(
    seed,
    counterparty.chain,
    swapId,
    walletNetwork,
    counterparty.recipientPubkeyHex,
  );

  if (counterparty.chain === 'lotus') {
    const compiled = compileLotusHtlcContract({
      recipientPubkeyHex: counterparty.recipientPubkeyHex,
      senderPubkeyHex: counterparty.senderPubkeyHex,
      hashLockHex: expectedHashLockHex,
      refundTimeUnix: counterparty.refundTimeUnix,
    });
    const checkDepth = ({ confirmations, finalized }) => {
      if (meetsHtlcConfirmationDepth('lotus', confirmations, { finalized: Boolean(finalized) })) return;
      throw new WalletConnectError(
        'invalid_request',
        `Counterparty Lotus HTLC lock has ${confirmations} confirmations (below required depth).`,
      );
    };
    const checkClaimable = ({ blocksUntilSpendable, expiryHeight }, tip) => {
      assertSpendableNow('lotus', blocksUntilSpendable);
      const safeUntil = mayBeOut || expiryHeight === undefined ? null : lotusCoinSafeUntil(tip, expiryHeight);
      if (safeUntil !== null && safeUntil < counterparty.refundTimeUnix) {
        throw new WalletConnectError(
          'invalid_request',
          'The XPI of the other side is in an old coin that expires too soon. After that anyone can take it, before the time of this swap is over. Vase did not sign anything. Ask the other side for a new lock.',
        );
      }
    };
    const lock = {
      root: compiled.root,
      expectedAmountAtoms: counterparty.amountAtoms,
      txid: counterparty.txid,
      vout: counterparty.vout,
      isGood: passes((utxo, tip) => {
        checkDepth(utxo);
        checkClaimable(utxo, tip);
      }, isFree),
    };
    const inspected =
      typeof lotusHtlcHandler?.inspectLock === 'function'
        ? await lotusHtlcHandler.inspectLock(lock)
        : lotusChronik
          ? await inspectLotusHtlcLock({ chronik: lotusChronik, ...lock })
          : null;
    if (!inspected) {
      throw new WalletConnectError(
        'invalid_request',
        'No Lotus Chronik connection is available to verify the counterparty lock.',
      );
    }
    if (!inspected.found || !inspected.utxo) {
      throw new WalletConnectError(
        'invalid_request',
        `Counterparty Lotus HTLC lock at root ${compiled.root} with value ${counterparty.amountAtoms.toString()} was not found unspent.`,
      );
    }
    if (!isSecretOut) checkDepth(inspected.utxo);
    if (!mayBeOut) checkClaimable(inspected.utxo, inspected);
    return {
      chain: 'lotus',
      compiled,
      utxo: inspected.utxo,
      tipHeight: inspected.tipHeight,
      medianTimePast: inspected.medianTimePast,
      status: inspected.status,
    };
  }

  // Foreign Bitcoin-family chain: recompute script via SDK `buildBitcoinFamilyHtlcScript`.
  const client = makeForeignClient(counterparty.chain);
  const checkDepth = ({ confirmations }) => {
    if (meetsHtlcConfirmationDepth(counterparty.chain, Number(confirmations ?? 0))) return;
    throw new WalletConnectError(
      'invalid_request',
      `Counterparty ${counterparty.chain} HTLC lock has ${confirmations ?? 0} confirmations (below required depth).`,
    );
  };
  const checkSpendable = async ({ txid, confirmations }) =>
    assertSpendableNow(counterparty.chain, await client.blocksUntilSpendable(txid, Number(confirmations ?? 0)));
  const { htlc, isEarlierScript, lockCheck } = await findLock(
    client,
    (isClaim ? [false, true] : [false]).map((isEarlier) => ({
      htlc: deriveHtlcContract({ ...counterparty, network: walletNetwork, hashLockHex: expectedHashLockHex, isEarlierScript: isEarlier }),
      isEarlierScript: isEarlier,
    })),
    counterparty.amountAtoms,
    counterparty,
    passes(async (utxo) => {
      checkDepth(utxo);
      await checkSpendable(utxo);
    }, isFree),
  );
  if (!lockCheck.funded || !lockCheck.utxo) {
    throw new WalletConnectError(
      'invalid_request',
      `Counterparty ${counterparty.chain} HTLC lock at ${htlc.address} with value ${counterparty.amountAtoms.toString()} sats was not found unspent.`,
    );
  }
  if (!isSecretOut) checkDepth(lockCheck.utxo);
  if (!mayBeOut) await checkSpendable(lockCheck.utxo);
  return {
    chain: counterparty.chain,
    htlc,
    isEarlierScript,
    utxo: lockCheck.utxo,
    tipHeight: lockCheck.tipHeight,
    medianTimePast: lockCheck.medianTimePast,
  };
}

/** The first of these locks with a coin that `isGood` accepts, or else that is on the chain, or else the first one. */
async function findLock(client, locks, amountAtoms, { txid = null, vout = null }, isGood) {
  const checks = [];
  for (const lock of locks) {
    try {
      const lockCheck = await client.watchHtlcLock({ address: lock.htlc.address, expectedAmountSats: amountAtoms, txid, vout, includeTipInfo: true, isGood });
      checks.push({ ...lock, lockCheck });
      if (lockCheck.isGood) break;
    } catch (err) {
      if (!checks.some(({ lockCheck }) => lockCheck.funded)) throw err;
    }
  }
  return checks.find(({ lockCheck }) => lockCheck.isGood) ?? checks.find(({ lockCheck }) => lockCheck.funded) ?? checks[0];
}

/** What the refund time of a lock counts: blocks, in some locks of Vase until 2.8, or the time of the chain. */
const refundClock = (refundTime, tip) => (refundTime < MIN_CLTV_TIMESTAMP_UNIX ? (tip.tipHeight ?? tip.height) : tip.medianTimePast);

async function readChainLockClock({
  chain,
  makeForeignClient,
  lotusChronik,
  lotusHtlcHandler,
}) {
  if (chain === 'lotus') {
    if (typeof lotusHtlcHandler?.getTipInfo === 'function') {
      return lotusHtlcHandler.getTipInfo();
    }
    if (!lotusChronik) {
      throw new WalletConnectError(
        'invalid_request',
        'No Lotus Chronik connection is available to read the chain lock clock.',
      );
    }
    return readLotusTipInfo(lotusChronik);
  }
  const client = makeForeignClient(chain);
  return client.getTipInfo();
}

function assertStepOpenWithSdk(step, lockClockUnix, label) {
  if (!Number.isSafeInteger(lockClockUnix) || lockClockUnix <= 0) {
    throw new WalletConnectError(
      'invalid_request',
      `Unable to read valid lock clock (median time past) for ${step.chain}.`,
    );
  }
  if (!isSwapStepOpen(step, lockClockUnix)) {
    throw new WalletConnectError(
      'invalid_request',
      `${label} window is not open on ${step.chain} at lock clock ${lockClockUnix}` +
        `${step.opensAt !== undefined ? ` (opensAt ${step.opensAt})` : ''}` +
        `${step.closesAt !== undefined ? ` (closesAt ${step.closesAt})` : ''}.`,
    );
  }
}

/**
 * Until when the user who started the swap may claim. Only the lock of the other side decides that. Without our
 * lock, which this Vase can have forgotten, its chain and its time are any that go with the other ones.
 */
function initiatorClaimWindow({ initiatorChain, initiatorRefundTimeUnix, responderChain, responderRefundTimeUnix }) {
  return computeSwapDeadlines({
    initiatorChain: initiatorRefundTimeUnix ? initiatorChain : responderChain === 'lotus' ? 'bitcoin' : 'lotus',
    initiatorRefundTimeUnix: initiatorRefundTimeUnix ?? 0xffffffff,
    responderChain,
    responderRefundTimeUnix,
  }).initiatorClaim;
}

/** What the claim or refund of a lock pays for too: a lock can wait with a fee that is too low by now, also after a reorg. */
const waitingWith = async (client, utxo) => (utxo.confirmed ? 0 : client.waitingVbytes(utxo.txid));

/**
 * Prepare a verified HTLC refund on the wallet's own chain connection.
 * Enforces wallet-derived refund address ONLY and wallet-computed fee.
 * `takenFrom`: see `raiseWaitingFee`.
 * `spentLock`: our lock on a foreign chain, when what spends it is in no block and we put our refund in its place.
 */
async function prepareHtlcRefund({
  swapId,
  chain,
  params = {},
  existing,
  seed,
  wallet,
  walletNetwork,
  makeForeignClient,
  lotusChronik,
  lotusHtlcHandler,
  spentLock,
  takenFrom = Infinity,
}) {
  const rawTerms = params.terms ?? existing;
  const hashLockHex = normalizeHashHex(
    existing?.hashLockHex ?? rawTerms?.hashLockHex ?? params.hashLockHex,
    'hashLockHex',
  );
  const savedRefundTime =
    existing?.responderRefundUnix && existing.role === 'responder'
      ? existing.responderRefundUnix
      : existing?.initiatorRefundUnix && existing.role === 'initiator'
        ? existing.initiatorRefundUnix
        : existing?.locktime;
  const refundTimeUnix = savedRefundTime > 0 && savedRefundTime < MIN_CLTV_TIMESTAMP_UNIX && existing.redeemScriptHex
    ? savedRefundTime // see `refundClock`
    : normalizeRefundTime(savedRefundTime ?? params.refundTimeUnix ?? rawTerms?.refundTimeUnix ?? rawTerms?.locktime, 'refundTimeUnix');
  const senderPubkeyHex =
    typeof (existing?.senderPubkeyHex ?? params.senderPubkeyHex ?? rawTerms?.senderPubkeyHex) === 'string'
      ? String(existing?.senderPubkeyHex ?? params.senderPubkeyHex ?? rawTerms?.senderPubkeyHex).trim().toLowerCase()
      : '';
  const recipientPubkeyHex =
    typeof (existing?.recipientPubkeyHex ?? params.recipientPubkeyHex ?? rawTerms?.recipientPubkeyHex) === 'string'
      ? String(existing?.recipientPubkeyHex ?? params.recipientPubkeyHex ?? rawTerms?.recipientPubkeyHex).trim().toLowerCase()
      : '';
  if (!recipientPubkeyHex) {
    throw new WalletConnectError('invalid_request', 'recipientPubkeyHex is required to recompute the HTLC for refund.');
  }

  const localKey = resolveWalletSigningKey(
    seed,
    chain,
    swapId,
    walletNetwork,
    senderPubkeyHex || undefined,
  );
  const effectiveSenderPubkey = senderPubkeyHex || localKey.publicKeyHex;
  const expectedAmountAtoms =
    (existing?.amountAtoms ?? rawTerms?.amountAtoms) !== undefined
      ? parsePositiveAtoms(existing?.amountAtoms ?? rawTerms?.amountAtoms, 'amountAtoms')
      : undefined;
  const parsedLock = parseLockId(params.lockId ?? existing?.lockId);
  const hintTxid = parsedLock.txid ?? existing?.lockTxid ?? null;
  const hintVout = parsedLock.vout ?? existing?.lockVout ?? null;

  // Compute refund step window via SDK when both timeouts are known.
  let refundWindow = { chain, opensAt: refundTimeUnix };
  if (
    existing?.initiatorChain &&
    existing?.responderChain &&
    Number.isSafeInteger(existing?.initiatorRefundUnix) &&
    Number.isSafeInteger(existing?.responderRefundUnix)
  ) {
    const deadlines = computeSwapDeadlines({
      initiatorChain: existing.initiatorChain,
      responderChain: existing.responderChain,
      initiatorRefundTimeUnix: existing.initiatorRefundUnix,
      responderRefundTimeUnix: existing.responderRefundUnix,
    });
    refundWindow = existing.role === 'responder' ? deadlines.responderRefund : deadlines.initiatorRefund;
  }

  const findWaitingRefund = (locks) => findOwnWaitingSpend(locks, {
    isClaim: false, chain, lockTxid: hintTxid, lockVout: hintVout ?? 0, expectedAmountAtoms, expectedHashLockHex: hashLockHex,
    lotusChronik, makeForeignClient, lotusHtlcHandler,
  });

  if (chain === 'lotus') {
    const compiled = compileLotusHtlcContract({
      recipientPubkeyHex,
      senderPubkeyHex: effectiveSenderPubkey,
      hashLockHex,
      refundTimeUnix,
    });
    let inspected =
      typeof lotusHtlcHandler?.inspectLock === 'function'
        ? await lotusHtlcHandler.inspectLock({
            root: compiled.root,
            expectedAmountAtoms,
            txid: hintTxid,
            vout: hintVout,
          })
        : lotusChronik
          ? await inspectLotusHtlcLock({
              chronik: lotusChronik,
              root: compiled.root,
              expectedAmountAtoms,
              txid: hintTxid,
              vout: hintVout,
            })
          : null;
    const isGone = !inspected?.found || !inspected.utxo;
    const waiting = isGone && inspected ? await findWaitingRefund([{ compiled }]) : null;
    if (waiting) inspected = { ...inspected, utxo: { txid: waiting.txid, vout: waiting.vout, valueAtoms: expectedAmountAtoms } };
    else if (isGone) throw new WalletConnectError('invalid_request', 'Unclaimed Lotus HTLC output not found on chain.');
    assertStepOpenWithSdk(refundWindow, inspected.medianTimePast, 'Refund');
    const { destinationRoot, destinationAddress } = resolveWalletLotusDestination(
      wallet,
      walletNetwork,
      localKey,
    );
    const amountAtoms = BigInt(inspected.utxo.valueAtoms ?? expectedAmountAtoms ?? 0n);
    return {
      chain: 'lotus',
      swapId,
      hashLockHex,
      refundTimeUnix,
      refundedAtUnix: inspected.medianTimePast,
      lockId: `${inspected.utxo.txid}:${inspected.utxo.vout}`,
      lockDestination: compiled.root,
      localKey,
      destinationRoot,
      destinationAddress,
      amountAtoms,
      feeAtoms: null,
      compiled,
      inspected,
      waitingTxid: waiting?.spendTxid,
      recipientPubkeyHex,
      effectiveSenderPubkey,
    };
  }

  const client = makeForeignClient(chain);
  // The saved script is the one that has the coins. Without it the terms say which: that of today, or of Vase until 2.8.
  const locks = existing?.redeemScriptHex
    ? [{ htlc: htlcOfScript({ chain, network: walletNetwork, redeemScript: hexToBytes(existing.redeemScriptHex) }) }]
    : [false, true].map((isEarlierScript) => ({
        htlc: deriveHtlcContract({ chain, network: walletNetwork, hashLockHex, recipientPubkeyHex, senderPubkeyHex: effectiveSenderPubkey, refundTimeUnix, isEarlierScript }),
      }));
  const spentIn = async (lock, { txid, vout }) => ({
    ...lock, lockCheck: { funded: true, utxo: { txid, vout, valueSats: expectedAmountAtoms }, ...(await client.getTipInfo()) },
  });
  let found = spentLock
    ? await spentIn(locks.find((lock) => lock.htlc.address === existing.htlcAddress) ?? locks[0], spentLock)
    : await findLock(client, locks, expectedAmountAtoms, { txid: hintTxid, vout: hintVout }, isSpendableNow(client, chain));
  const waiting = found.lockCheck.funded ? null : await findWaitingRefund(locks);
  if (waiting) found = await spentIn(waiting, waiting);
  const { htlc, lockCheck } = found;
  if (!lockCheck.funded || !lockCheck.utxo) {
    throw new WalletConnectError('invalid_request', `Unclaimed ${chain} HTLC output not found at ${htlc.address}.`);
  }
  assertStepOpenWithSdk(refundWindow, refundClock(refundTimeUnix, lockCheck), 'Refund');
  const waitingVbytes = await waitingWith(client, lockCheck.utxo);
  const feeAt = (feeRateSatPerVbyte, most) => computeForeignHtlcFee({
    chain,
    network: walletNetwork,
    txKind: 'refund',
    waitingVbytes,
    feeRateSatPerVbyte,
    spentValueSats: lockCheck.utxo.valueSats,
    most,
  });
  const fee = await feeNow({ client, feeAt, takenFrom });
  const amountAtoms = BigInt(lockCheck.utxo.valueSats);
  // Wallet-derived refund address ONLY (NEVER page-supplied `params.refundAddress`).
  const destinationAddress = localKey.address;
  const utxo = await client.withToken(lockCheck.utxo);
  return {
    chain,
    swapId,
    hashLockHex,
    refundTimeUnix,
    refundedAtUnix: lockCheck.medianTimePast,
    lockId: `${lockCheck.utxo.txid}:${lockCheck.utxo.vout}`,
    lockDestination: htlc.address,
    localKey,
    destinationAddress,
    amountAtoms,
    feeAtoms: fee.feeSats,
    fee,
    feeAt,
    sign: ({ feeSats }) => buildAndSignHtlcRefundTx({
      chain,
      network: walletNetwork,
      utxo,
      htlcScript: htlc.redeemScript,
      refundTimeUnix,
      senderSecretKey: localKey.secretKey,
      destinationAddress,
      feeSats,
    }),
    htlc,
    client,
    lockCheck,
    spentLock,
    waitingTxid: waiting?.spendTxid,
    recipientPubkeyHex,
    effectiveSenderPubkey,
  };
}

/**
 * Inspect whether an HTLC lock output is currently spent or unspent on the
 * wallet's own chain connection. Used to confirm spends before marking a swap
 * `claimed`/`refunded` and to detect reorgs that make a previously spent lock
 * unspent (refundable) again.
 */
async function inspectHtlcLockAndSpendOnChain({
  chain,
  lockTxid,
  lockVout = 0,
  lotusHtlcRoot,
  htlcAddress,
  expectedAmountAtoms,
  expectedHashLockHex = null,
  theirRefundTimeUnix, // only for a lock of the other side
  lotusChronik,
  makeForeignClient,
  lotusHtlcHandler,
}) {
  if (chain === 'lotus') {
    let watchError = null;
    if (typeof lotusHtlcHandler?.watchSpend === 'function' && lotusHtlcRoot) {
      const spend = await lotusHtlcHandler.watchSpend({
        root: lotusHtlcRoot,
        txid: lockTxid,
        vout: lockVout,
        expectedHashLockHex,
        expectedAmountAtoms,
        theirRefundTimeUnix,
      }).catch((err) => {
        watchError = err instanceof Error ? err.message : String(err);
        return null;
      });
      if (spend?.spent) {
        return {
          unspent: false,
          spent: true,
          confirmed: Boolean(spend.confirmed),
          spendTxid: spend.spendTxid ?? null,
          preimageHex: spend.preimageHex ?? null,
          spendTxRead: typeof spend.spendTxRead === 'boolean' ? spend.spendTxRead : Boolean(spend.preimageHex),
          ...(spend.spendTxError ? { spendTxError: spend.spendTxError } : {}),
        };
      }
    }
    if (typeof lotusHtlcHandler?.inspectLock === 'function' && lotusHtlcRoot) {
      const inspected = await lotusHtlcHandler.inspectLock({
        root: lotusHtlcRoot,
        expectedAmountAtoms,
        txid: lockTxid,
        vout: lockVout,
      });
      if (inspected?.found && inspected.utxo) {
        return { unspent: true, spent: false, confirmed: false, spendTxid: null, preimageHex: null, spendTxRead: false };
      }
      return { unspent: false, spent: true, confirmed: false, spendTxid: null, preimageHex: null, spendTxRead: false };
    }
    if (lotusChronik && lotusHtlcRoot) {
      const spend = await watchLotusHtlcSpend({
        chronik: lotusChronik,
        root: lotusHtlcRoot,
        txid: lockTxid,
        vout: lockVout,
        expectedHashLockHex,
        expectedAmountAtoms,
        theirRefundTimeUnix,
      }).catch((err) => {
        watchError = err instanceof Error ? err.message : String(err);
        return null;
      });
      if (spend?.spent) {
        return {
          unspent: false,
          spent: true,
          confirmed: Boolean(spend.confirmed),
          spendTxid: spend.spendTxid ?? null,
          preimageHex: spend.preimageHex ?? null,
          spendTxRead: spend.spendTxRead === true,
          lockTxid: spend.lockTxid,
          lockVout: spend.lockVout ?? lockVout,
          ...(spend.spendTxError ? { spendTxError: spend.spendTxError } : {}),
        };
      }
      const inspected = await inspectLotusHtlcLock({
        chronik: lotusChronik,
        root: lotusHtlcRoot,
        expectedAmountAtoms,
        txid: lockTxid,
        vout: lockVout,
      }).catch((err) => {
        watchError ??= err instanceof Error ? err.message : String(err);
        return null;
      });
      if (inspected?.found && inspected.utxo) {
        return { unspent: true, spent: false, confirmed: false, spendTxid: null, preimageHex: null, spendTxRead: false, lockTxid: inspected.utxo.txid, lockMined: inspected.utxo.height > 0 };
      }
    }
    return {
      unspent: false,
      spent: false,
      confirmed: false,
      spendTxid: null,
      preimageHex: null,
      spendTxRead: false,
      ...(watchError ? { error: watchError } : {}),
    };
  }

  const client = makeForeignClient(chain);
  let watchError = null;
  if ((lockTxid || htlcAddress) && typeof client.watchHtlcSpend === 'function') {
    const spend = await client.watchHtlcSpend({
      txid: lockTxid,
      vout: lockVout,
      address: htlcAddress ?? null,
      expectedAmountSats: expectedAmountAtoms,
      expectedHashLockHex,
      theirRefundTimeUnix,
    }).catch((err) => {
      watchError = err instanceof Error ? err.message : String(err);
      return null;
    });
    if (spend?.spent) {
      return {
        unspent: false,
        spent: true,
        confirmed: Boolean(spend.confirmed),
        spendTxid: spend.spendTxid ?? null,
        preimageHex: spend.preimageHex ?? null,
        spendTxRead: spend.spendTxRead === true,
        lockTxid: spend.lockTxid,
        lockVout: spend.lockVout,
        ...(spend.spendTxError ? { spendTxError: spend.spendTxError } : {}),
      };
    }
  }
  if (htlcAddress && typeof client.watchHtlcLock === 'function') {
    const lockCheck = await client.watchHtlcLock({
      address: htlcAddress,
      expectedAmountSats: expectedAmountAtoms,
      txid: lockTxid,
      vout: lockTxid ? lockVout : null,
      includeTipInfo: false,
    }).catch((err) => {
      watchError ??= err instanceof Error ? err.message : String(err);
      return null;
    });
    if (lockCheck?.funded && lockCheck.utxo) {
      // Anyone can send a coin of the same amount to the lock address. It can be refunded, but it
      // does not show that our lock is untouched when the look for a spend failed.
      const isSavedLock = lockCheck.utxo.txid === lockTxid?.toLowerCase();
      return {
        unspent: true,
        spent: false,
        confirmed: false,
        spendTxid: null,
        preimageHex: null,
        spendTxRead: false,
        lockTxid: lockCheck.utxo.txid,
        lockMined: lockCheck.utxo.confirmed,
        ...(watchError && !isSavedLock ? { error: watchError } : {}),
      };
    }
  }
  return {
    unspent: false,
    spent: false,
    confirmed: false,
    spendTxid: null,
    preimageHex: null,
    spendTxRead: false,
    ...(watchError ? { error: watchError } : {}),
  };
}

/**
 * The claim (`isClaim`) or else the refund of the user that spends one of `locks` and is in no block yet, or null: the
 * lock and the `spendTxid`. Vase can have forgotten that it sent it, or another device did. Then no coin of the lock
 * is there any more, but the user is not done: the fee can be too low by now. Only the user can sign either of them.
 */
async function findOwnWaitingSpend(locks, { isClaim, ...where }) {
  for (const lock of locks) {
    const seen = await inspectHtlcLockAndSpendOnChain({
      ...where,
      lotusHtlcRoot: lock.compiled?.root,
      htlcAddress: lock.htlc?.address,
    });
    if (seen.spent && !seen.confirmed && seen.spendTxRead && seen.lockTxid && Boolean(seen.preimageHex) === isClaim) {
      return { ...lock, spendTxid: seen.spendTxid, txid: seen.lockTxid, vout: seen.lockVout ?? 0 };
    }
  }
  return null;
}

/**
 * Save a swap state around a claim or refund. A full or blocked browser storage must never stop
 * the money: the chain, and not the record, decides the next step. Returns null when not saved.
 */
function trySaveSwapState(swapId, state, patch, options) {
  return trySaveClaim({ swapId }, state, patch, options);
}

/** The same for one claim of `swapClaims`: a swap can have more than one lock of the other side. */
function trySaveClaim(claim, state, patch, { storage, onSaveError }) {
  try {
    const record = claim.moreLock ? getSwapRecord(claim.swapId, { storage }) : null;
    if (!record) return updateSwapState(claim.swapId, state, patch, { storage });
    const moreLocks = { ...record.moreLocks, [claim.moreLock]: { ...record.moreLocks[claim.moreLock], ...patch } };
    const isAllPaid = swapClaims({ ...record, moreLocks }).every((one) => one.claimTxid && !one.pendingClaimTxid);
    // `responder_locked`: our own lock is still there, and that decides when the swap is over (see `isOwnLockLeft`).
    const isOver = isAllPaid && record.state !== 'refunded' && record.state !== 'responder_locked';
    return updateSwapState(claim.swapId, isOver ? 'claimed' : record.state, { moreLocks }, { storage });
  } catch (err) {
    console.error(`[vase] could not save swap ${claim.swapId} as ${state}:`, err);
    onSaveError?.(claim.swapId, err);
    return null;
  }
}

/**
 * Save a lock of the other side before the user claims it, and in `patch` the secret when the site gave it: the claim
 * can get lost, and the server that shows the secret can be down. Returns its claim, as `swapClaims` does.
 * With a full browser storage the ledger keeps the lock for as long as Vase is open.
 */
function saveTheirLock(swapId, counterparty, patch, { storage }) {
  const existing = getSwapRecord(swapId, { storage });
  const find = (record) => swapClaims(record).find((claim) => isSameLock(claim.counterparty, counterparty));
  const known = find(existing);
  const isSaved = Boolean(known?.counterparty.txid);
  if (isSaved && (existing.publicPreimageHex || !patch.publicPreimageHex)) return known;
  const { moreLocks } = withLocksOf(existing, { counterparty });
  const locks = isSaved ? {} : known || !existing.counterparty ? { counterparty } : { moreLocks };
  trySaveSwapState(swapId, existing.state, { ...patch, ...locks }, { storage });
  return find(getSwapRecord(swapId, { storage }));
}

/**
 * Send a claim. The secret in the claim of the user who started the swap may be public from here
 * on (`claimMayBeOut`), unless the server says no: an answer that got lost proves nothing.
 */
async function broadcastClaim(send, swapId, { storage, onSaveError }) {
  const swap = getSwapRecord(swapId, { storage });
  const firstTry = swap?.role === 'initiator' && !swap.claimMayBeOut;
  const save = (claimMayBeOut) =>
    firstTry && trySaveSwapState(swapId, swap.state, { claimMayBeOut }, { storage, onSaveError });
  save(true);
  try {
    await send();
  } catch (err) {
    if (err?.status >= 400 && err.status < 500 && err.status !== 408) save(false);
    throw err;
  }
}

/** The node takes no transaction with so low a fee. The fee page of a server can be down, or behind the node. */
const isBelowFeeFloor = (err) => /min (?:relay )?fee not met|insufficient priority/i.test(String(err?.message));
/** The same, or another transaction that spends the coin waits, and pays more. */
const isOutbid = (err) => isBelowFeeFloor(err) || /insufficient fee/i.test(String(err?.message));
/** A node sends no transaction with a fee so high that it looks like a mistake. */
const isAboveNodeLimit = (err) => /max-?(?:tx)?fee|fee exceeds maximum|absurdly-high-fee/i.test(String(err?.message));

/**
 * Runs `send` with `fee`, and with twice the rate for as long as the node says that it is too low, up to `most`
 * (see `computeForeignHtlcFee`). A claim or refund that no node takes loses the coins.
 */
async function sendWithEnoughFee({ feeAt, fee, send, isTooLow = isBelowFeeFloor, most = 'all' }) {
  let low = null;
  let high = null;
  for (;;) {
    try {
      return await send(fee);
    } catch (err) {
      if (isTooLow(err)) low = fee;
      else if (low && isAboveNodeLimit(err)) high = fee;
      else throw err;
      const rate = high ? (low.feeRateSatPerVbyte + high.feeRateSatPerVbyte) / 2n : low.feeRateSatPerVbyte * 2n;
      fee = feeAt(rate, most);
      if (rate === low.feeRateSatPerVbyte || !paysMorePerByte(fee, low)) throw err;
    }
  }
}

/** The fee page says what gets a transaction into one of the next three blocks. */
const FEE_BLOCKS = 3;
/** Above every fee rate: a plan with it shows the most that coins can pay. */
const HIGHEST_FEE_RATE = 10n ** 12n;
/** So long before the other side can take a coin, a fee of half of it is no longer the most that Vase pays. */
const LAST_DAY_SECONDS = 86_400;
/** So long before that there is no time to go up in steps, see `feeNow`. The clock of a chain is an hour behind. */
const LAST_HOURS_SECONDS = 3 * 3_600;

/**
 * The fee that the fee page asks for. A wrong page must cost little, so it is at most the highest usual one of the
 * chain, and a claim or refund that waits goes up from there in steps of three blocks. In the last hours before the
 * other side can take the coin (`takenFrom`) those steps come too late: then Vase believes the page, up to half of
 * the coin.
 */
async function feeNow({ client, feeAt, takenFrom }) {
  let isUrgent = false;
  try {
    isUrgent = takenFrom < Infinity && (await client.getTipInfo()).medianTimePast >= takenFrom - LAST_HOURS_SECONDS;
  } catch {
    // Without a clock it is the usual fee: a claim or refund goes out anyway.
  }
  return feeAt(await client.getFeeRate({ isUrgent }).catch(() => undefined), isUrgent ? 'half' : undefined);
}

/**
 * Our claim, refund or return `txid` waits in the mempool. Until a block has it the other side can put theirs in its
 * place, so it goes out again when the fee rate is higher by now, and with twice the fee when three blocks came
 * without it. Returns its new txid, or null: a fee that stays as it is stops nothing.
 * `takenFrom`: when the other side can take the coin, now if nobody says. Until a day before that the fee stops at half
 * of the coin, because the fees can still go down. From then on it goes up to all but the dust, half of the way each
 * time: a coin that they take is worth nothing to the user.
 */
async function raiseWaitingFee({ client, swapId, txid, feeAt, sign, takenFrom = 0 }, { storage, onSaveError }) {
  try {
    const waiting = await client.readWaitingTx(txid);
    if (!waiting) return null;
    const paid = await client.feeOf(waiting);
    const hasOtherCoins = ({ coins = [] }) => coins.some((coin) => !waiting.inputs.includes(`${coin.txid}:${coin.vout}`));

    let fee = await feeNow({ client, feeAt, takenFrom });
    let most = 'half';
    if (fee.feeSats * 4n < paid * 5n) {
      const { height, medianTimePast } = await client.getTipInfo();
      const { state, waitingSince } = getSwapRecord(swapId, { storage });
      const since = waitingSince?.[txid];
      if (since === undefined) trySaveSwapState(swapId, state, { waitingSince: { ...waitingSince, [txid]: height } }, { storage, onSaveError });
      if (!(height - since >= FEE_BLOCKS)) return null;
      const vbytes = BigInt(fee.estimatedVbytes);
      fee = feeAt((paid * 2n + vbytes - 1n) / vbytes, most);
      if (fee.feeSats <= paid && !hasOtherCoins(fee) && medianTimePast >= takenFrom - LAST_DAY_SECONDS) {
        most = 'all';
        const highest = feeAt(HIGHEST_FEE_RATE, most).feeSats;
        fee = feeAt(((paid + highest) / 2n + vbytes) / vbytes, most);
      }
      if (fee.feeSats <= paid && !hasOtherCoins(fee)) return null;
    }
    return await sendWithEnoughFee({
      feeAt,
      fee,
      send: async (plan) => {
        const signed = sign(plan);
        await client.broadcastTx(signed.rawTxHex, { mayBurnToken: true });
        return signed.txid;
      },
      isTooLow: isOutbid,
      most,
    });
  } catch {
    return null; // the next check of the swaps tries again
  }
}

/** `savePendingSwap` while a claim or refund goes out: a full browser storage must not stop it. */
function trySavePendingSwap(record, { storage, onSaveError }) {
  try {
    savePendingSwap(record, { storage, keepUnsaved: true });
  } catch (err) {
    console.error(`[vase] could not save swap ${record.swapId}:`, err);
    onSaveError?.(record.swapId, err);
  }
  return getSwapRecord(record.swapId, { storage });
}

/**
 * Save the lock of a refund that the site asks for and that this Vase did not know, before the refund goes out:
 * then the automatic sync sends it until it is in a block. Null when the id belongs to another swap by now.
 */
function saveForgottenLock(prepared, { seed, storage, walletNetwork, passthrough, onSaveError }) {
  const { swapId, chain, hashLockHex, lockId, lockDestination } = prepared;
  const known = getSwapRecord(swapId, { storage });
  if (known && known.hashLockHex !== hashLockHex) return null;
  if (known && hasOwnLock(known)) return known;
  const role = known?.role ?? (deriveSwapSecret(seed, swapId).hashLockHex === hashLockHex ? 'initiator' : 'responder');
  const { txid: lockTxid, vout: lockVout } = parseLockId(lockId);
  return trySavePendingSwap(
    {
      ...passthrough,
      ...known,
      swapId,
      role,
      foreignChain: chain === 'lotus' ? (known?.foreignChain ?? 'bitcoin') : chain,
      lockChain: chain,
      network: walletNetwork,
      protocol: 'htlc',
      hashLockHex,
      amountAtoms: prepared.amountAtoms.toString(),
      senderPubkeyHex: prepared.effectiveSenderPubkey,
      recipientPubkeyHex: prepared.recipientPubkeyHex,
      ...(chain === 'lotus' ? { lotusHtlcRoot: lockDestination } : { htlcAddress: lockDestination, redeemScriptHex: bytesToHex(prepared.htlc.redeemScript) }),
      locktime: prepared.refundTimeUnix,
      lockTxid,
      lockVout,
      lockId,
      state: role === 'initiator' ? 'initiator_locked' : 'responder_locked',
    },
    { storage, onSaveError },
  );
}

/**
 * Sign, optionally broadcast, and record a prepared HTLC refund. `mayRaiseFee`: nobody approved a fixed fee.
 */
async function executeHtlcRefund(
  prepared,
  {
    shouldBroadcast,
    seed,
    storage,
    wallet,
    walletNetwork,
    existing,
    passthrough = {},
    lotusChronik,
    lotusHtlcHandler,
    makeForeignClient,
    onSaveError,
    mayRaiseFee = false,
  },
) {
  if ((shouldBroadcast || prepared.waitingTxid) && (!existing || !hasOwnLock(existing))) {
    existing = saveForgottenLock(prepared, { seed, storage, walletNetwork, passthrough, onSaveError });
  }
  let txid;
  let broadcasted = false;
  if (prepared.waitingTxid) {
    // It is out already. From here on the automatic sync sees it into a block.
    txid = prepared.waitingTxid;
    broadcasted = true;
  } else if (prepared.chain === 'lotus') {
    if (typeof lotusHtlcHandler?.refund === 'function') {
      const res = await lotusHtlcHandler.refund(
        {
          swapId: prepared.swapId,
          lockId: prepared.lockId,
          utxo: prepared.inspected.utxo,
          compiled: prepared.compiled,
          refundTimeUnix: prepared.refundTimeUnix,
          secretKey: prepared.localKey.secretKey,
          destinationRoot: prepared.destinationRoot,
          destinationAddress: prepared.destinationAddress,
          broadcast: shouldBroadcast,
        },
        { seed, storage, wallet, chronik: lotusChronik },
      );
      txid = res.txid;
      broadcasted = Boolean(res.broadcasted);
    } else {
      if (!lotusChronik) {
        throw new WalletConnectError('invalid_request', 'No Lotus Chronik connection is available to refund.');
      }
      const status = prepared.inspected.status ?? (await lotusChronik.status());
      const signed = buildAndSignLotusHtlcSpendTx({
        artifact: prepared.compiled.artifact,
        coin: prepared.inspected.utxo.coin,
        prevTxid: prepared.inspected.utxo.txid,
        prevIndex: prepared.inspected.utxo.vout,
        methodName: 'refund',
        refundTimeUnix: prepared.refundTimeUnix,
        secretKey: prepared.localKey.secretKey,
        destinationRoot: prepared.destinationRoot,
        chainId: status.binding.chainId,
        feeParameters: {
          relayAtomsPerKcu: status.feeRate.atomsPerKcu,
          floorAtomsPerKcu: status.feeRate.floorAtomsPerKcu,
          dustLimitAtoms: status.dustLimitAtoms,
        },
      });
      txid = signed.txid;
      if (shouldBroadcast) {
        await lotusChronik.broadcastTx(signed.wire);
        broadcasted = true;
      }
    }
  } else {
    const send = async (fee) => {
      const signed = prepared.sign(fee);
      txid = signed.txid;
      if (shouldBroadcast) {
        await prepared.client.broadcastTx(signed.rawTxHex, { mayBurnToken: true });
        broadcasted = true;
      }
    };
    // Their claim in the mempool can pay more than our refund: then pay more than it does.
    const isTooLow = (err) => mayRaiseFee && (prepared.spentLock ? isOutbid(err) : isBelowFeeFloor(err));
    await sendWithEnoughFee({ feeAt: prepared.feeAt, fee: prepared.fee, send, isTooLow });
  }

  // A saved swap is `refunded` ONLY when the refund is in a block. Until then the
  // other side can still take the coins, so the swap stays open.
  let refundMined = false;
  let observedSpendTxid = txid;
  if (broadcasted) {
    const parsedLock = parseLockId(prepared.lockId);
    const onChain = await inspectHtlcLockAndSpendOnChain({
      chain: prepared.chain,
      lockTxid: parsedLock.txid ?? existing?.lockTxid ?? null,
      lockVout: parsedLock.vout ?? existing?.lockVout ?? 0,
      lotusHtlcRoot: prepared.chain === 'lotus' ? (prepared.lockDestination ?? existing?.lotusHtlcRoot) : null,
      htlcAddress: prepared.chain === 'lotus' ? null : (prepared.lockDestination ?? existing?.htlcAddress),
      expectedAmountAtoms: prepared.amountAtoms ?? existing?.amountAtoms,
      expectedHashLockHex: prepared.hashLockHex,
      lotusChronik,
      makeForeignClient: makeForeignClient ?? (() => prepared.client),
      lotusHtlcHandler,
    });
    if (
      onChain.spent &&
      !onChain.preimageHex &&
      (onChain.spendTxid === txid || onChain.spendTxRead === true)
    ) {
      refundMined = onChain.confirmed;
      observedSpendTxid = onChain.spendTxid ?? txid;
    }
  }

  if (existing && refundMined) {
    trySaveSwapState(prepared.swapId, 'refunded', { refundTxid: observedSpendTxid }, { storage, onSaveError });
  } else if (existing && broadcasted) {
    trySaveSwapState(prepared.swapId, existing.state, { pendingRefundTxid: txid }, { storage, onSaveError });
  }

  return {
    swapId: prepared.swapId,
    chain: prepared.chain,
    caip2: caip2ForChain(prepared.chain, walletNetwork, wallet),
    txid,
    lockId: prepared.lockId,
    refundedAtUnix: prepared.refundedAtUnix,
    broadcasted,
  };
}

/**
 * Build, sign, and broadcast our claim of the saved counterparty lock once the
 * 32-byte preimage is public. Keeps the swap open (`counterparty_claimed` for a
 * responder, `initiator_locked` for an initiator, with `pendingClaimTxid`)
 * until our own claim transaction is actually mined (confirmed on chain).
 */
async function autoClaimCounterpartyLock({
  swap,
  preimageHex,
  broadcast,
  seed,
  storage,
  wallet,
  walletNetwork,
  makeForeignClient,
  lotusChronik,
  lotusHtlcHandler,
  onSaveError,
}) {
  if (!swap.counterparty || typeof swap.counterparty !== 'object') {
    throw new WalletConnectError(
      'missing_counterparty_terms',
      `Counterparty claimed swap ${swap.swapId} and revealed the secret, but saved counterparty lock terms are missing.`,
    );
  }
  const cpTerms = normalizeCounterpartyTerms(swap.counterparty);
  // Until our own claim is mined.
  const openState = swap.role === 'initiator' ? 'initiator_locked' : 'counterparty_claimed';
  if (cpTerms.hashLockHex !== swap.hashLockHex) {
    throw new WalletConnectError(
      'invalid_request',
      'Saved counterparty hashLockHex does not match swap hashLockHex.',
    );
  }
  const preimageValid = await verifyHtlcPreimage(preimageHex, swap.hashLockHex);
  if (!preimageValid) {
    throw new WalletConnectError(
      'invalid_request',
      'Revealed preimage does not match swap hashLockHex.',
    );
  }

  const localKey = resolveWalletSigningKey(
    seed,
    cpTerms.chain,
    swap.swapId,
    walletNetwork,
    cpTerms.recipientPubkeyHex,
  );

  let cpRoot = null;
  let cpCompiled = null;
  let cpHtlc = null;
  let cpAddress = null;
  if (cpTerms.chain === 'lotus') {
    cpCompiled = compileLotusHtlcContract({
      recipientPubkeyHex: cpTerms.recipientPubkeyHex,
      senderPubkeyHex: cpTerms.senderPubkeyHex,
      hashLockHex: swap.hashLockHex,
      refundTimeUnix: cpTerms.refundTimeUnix,
    });
    cpRoot = cpCompiled.root;
  } else {
    cpHtlc = deriveHtlcContract({
      isEarlierScript: swap.counterparty.isEarlierScript,
      chain: cpTerms.chain,
      network: walletNetwork,
      hashLockHex: swap.hashLockHex,
      recipientPubkeyHex: cpTerms.recipientPubkeyHex,
      senderPubkeyHex: cpTerms.senderPubkeyHex,
      refundTimeUnix: cpTerms.refundTimeUnix,
    });
    cpAddress = cpHtlc.address;
  }

  /** The fee and the signature of our claim of a lock on a foreign chain. */
  const foreignClaim = async (client, coin) => {
    const utxo = await client.withToken(coin);
    const waitingVbytes = await waitingWith(client, utxo);
    return {
      feeAt: (feeRateSatPerVbyte, most) => computeForeignHtlcFee({
        chain: cpTerms.chain,
        network: walletNetwork,
        txKind: 'claim',
        waitingVbytes,
        feeRateSatPerVbyte,
        spentValueSats: utxo.valueSats,
        most,
      }),
      sign: ({ feeSats }) => buildAndSignHtlcClaimTx({
        chain: cpTerms.chain,
        network: walletNetwork,
        utxo,
        htlcScript: cpHtlc.redeemScript,
        preimageHex,
        recipientSecretKey: localKey.secretKey,
        destinationAddress: localKey.address,
        feeSats,
      }),
    };
  };

  // 1. Check whether the counterparty lock has already been spent.
  const cpOnChain = await inspectHtlcLockAndSpendOnChain({
    chain: cpTerms.chain,
    lockTxid: cpTerms.txid ?? null,
    lockVout: cpTerms.vout ?? 0,
    lotusHtlcRoot: cpRoot,
    htlcAddress: cpAddress,
    expectedAmountAtoms: cpTerms.amountAtoms,
    expectedHashLockHex: swap.hashLockHex,
    theirRefundTimeUnix: cpTerms.refundTimeUnix,
    lotusChronik,
    makeForeignClient,
    lotusHtlcHandler,
  });
  const spentUtxo = { txid: cpOnChain.lockTxid, vout: cpOnChain.lockVout, valueSats: cpTerms.amountAtoms };

  if (cpOnChain.spent) {
    const spendIsClaim =
      Boolean(cpOnChain.preimageHex) &&
      (await verifyHtlcPreimage(cpOnChain.preimageHex, swap.hashLockHex));
    if (spendIsClaim) {
      if (cpOnChain.confirmed) {
        trySaveClaim(
          swap,
          'claimed',
          {
            claimTxid: cpOnChain.spendTxid ?? swap.pendingClaimTxid ?? swap.claimTxid ?? null,
            pendingClaimTxid: null,
            counterpartyRefundTxid: null,
          },
          { storage, onSaveError },
        );
      } else {
        const save = (pendingClaimTxid) =>
          trySaveClaim(swap, openState, { pendingClaimTxid, counterpartyRefundTxid: null }, { storage, onSaveError });
        save(cpOnChain.spendTxid ?? swap.pendingClaimTxid ?? null);
        if (broadcast && cpTerms.chain !== 'lotus' && cpOnChain.lockTxid) {
          const client = makeForeignClient(cpTerms.chain);
          const claim = { client, swapId: swap.swapId, txid: cpOnChain.spendTxid, takenFrom: cpTerms.refundTimeUnix, ...(await foreignClaim(client, spentUtxo)) };
          const raised = await raiseWaitingFee(claim, { storage, onSaveError });
          if (raised) save(raised);
        }
      }
      return null;
    }
    if (cpOnChain.spendTxRead !== true) {
      throw new WalletConnectError(
        'preimage_unavailable',
        `Unable to read spending transaction for counterparty ${cpTerms.chain} lock (${cpOnChain.spendTxid ?? 'unknown tx'}); retrying on next sync.`,
      );
    }
    if (cpOnChain.confirmed) {
      trySaveClaim(
        swap,
        openState,
        { claimTxid: null, counterpartyRefundTxid: cpOnChain.spendTxid ?? null },
        { storage, onSaveError },
      );
      throw new WalletConnectError(
        'counterparty_already_refunded',
        `Counterparty refunded their ${cpTerms.chain} lock (${cpOnChain.spendTxid ?? 'unknown tx'}) before this wallet could claim it.`,
      );
    }
  }

  // 2. No spend of the counterparty lock is in a block: sign & broadcast our claim immediately
  //    to our own wallet-derived address with wallet-computed fees. Their refund can wait in
  //    the mempool: a Bitcoin node puts our claim in its place when we pay more.
  let txid;
  let broadcasted = false;
  let lockId;
  const caip2 = caip2ForChain(cpTerms.chain, walletNetwork, wallet);

  if (cpTerms.chain === 'lotus') {
    const inspected =
      typeof lotusHtlcHandler?.inspectLock === 'function'
        ? await lotusHtlcHandler.inspectLock({
            root: cpCompiled.root,
            expectedAmountAtoms: cpTerms.amountAtoms,
            txid: cpTerms.txid,
            vout: cpTerms.vout,
            includeTipInfo: false,
          })
        : lotusChronik
          ? await inspectLotusHtlcLock({
              chronik: lotusChronik,
              root: cpCompiled.root,
              expectedAmountAtoms: cpTerms.amountAtoms,
              txid: cpTerms.txid,
              vout: cpTerms.vout,
              includeTipInfo: false,
            })
          : null;
    if (!inspected?.found || !inspected.utxo) {
      throw new WalletConnectError(
        'invalid_request',
        `Counterparty Lotus HTLC lock at root ${cpCompiled.root} with value ${cpTerms.amountAtoms.toString()} was not found unspent for auto-claim.`,
      );
    }
    lockId = `${inspected.utxo.txid}:${inspected.utxo.vout}`;
    const { destinationRoot, destinationAddress } = resolveWalletLotusDestination(
      wallet,
      walletNetwork,
      localKey,
    );
    if (typeof lotusHtlcHandler?.claim === 'function') {
      const res = await lotusHtlcHandler.claim(
        {
          swapId: swap.swapId,
          lockId,
          utxo: inspected.utxo,
          compiled: cpCompiled,
          preimageHex,
          secretKey: localKey.secretKey,
          destinationRoot,
          destinationAddress,
          broadcast,
        },
        { seed, storage, wallet, chronik: lotusChronik },
      );
      txid = res.txid;
      broadcasted = Boolean(res.broadcasted);
    } else {
      if (!lotusChronik) {
        throw new WalletConnectError('invalid_request', 'No Lotus Chronik connection is available to auto-claim.');
      }
      const status = inspected.status ?? (await lotusChronik.status());
      const signed = buildAndSignLotusHtlcSpendTx({
        artifact: cpCompiled.artifact,
        coin: inspected.utxo.coin,
        prevTxid: inspected.utxo.txid,
        prevIndex: inspected.utxo.vout,
        methodName: 'claim',
        preimageHex,
        secretKey: localKey.secretKey,
        destinationRoot,
        chainId: status.binding.chainId,
        feeParameters: {
          relayAtomsPerKcu: status.feeRate.atomsPerKcu,
          floorAtomsPerKcu: status.feeRate.floorAtomsPerKcu,
          dustLimitAtoms: status.dustLimitAtoms,
        },
      });
      txid = signed.txid;
      if (broadcast) {
        try {
          await broadcastClaim(() => lotusChronik.broadcastTx(signed.wire), swap.swapId, { storage, onSaveError });
          broadcasted = true;
        } catch (bcastErr) {
          const prevClaimTxid = swap.pendingClaimTxid ?? swap.claimTxid ?? null;
          const isMempoolConflict = /txn-mempool-conflict|already in (?:mempool|block chain)|tx-already-known/i.test(
            String(bcastErr?.message ?? ''),
          );
          if (isMempoolConflict && prevClaimTxid && HEX_32_RE.test(prevClaimTxid)) {
            const lower = prevClaimTxid.toLowerCase();
            const rev = lower.match(/../g).reverse().join('');
            const cands = [
              typeof lotusChronik.coreHashFromDigest === 'function'
                ? lotusChronik.coreHashFromDigest(lower)
                : lower,
              lower,
              rev,
            ];
            let verifiedOwnClaim = false;
            for (const lookupId of new Set(cands)) {
              try {
                const raw = await lotusChronik.rawTx(lookupId);
                if (
                  typeof raw?.rawTx === 'string' &&
                  extractPreimageFromLotusWire(hexToBytes(raw.rawTx), swap.hashLockHex) === preimageHex
                ) {
                  verifiedOwnClaim = true;
                  break;
                }
              } catch {
                // try next byte order
              }
            }
            if (verifiedOwnClaim) {
              trySaveClaim(
                swap,
                openState,
                { pendingClaimTxid: lower },
                { storage, onSaveError },
              );
              return null;
            }
          }
          throw bcastErr;
        }
      }
    }
  } else {
    const client = makeForeignClient(cpTerms.chain);
    const lockCheck = cpOnChain.spent && cpOnChain.lockTxid
      ? { funded: true, utxo: spentUtxo }
      : await client.watchHtlcLock({
          address: cpHtlc.address,
          expectedAmountSats: cpTerms.amountAtoms,
          txid: cpTerms.txid ?? null,
          vout: cpTerms.vout ?? null,
          includeTipInfo: false, // a claim needs no clock and no depth
          isGood: isSpendableNow(client, cpTerms.chain),
        });
    if (!lockCheck.funded || !lockCheck.utxo) {
      throw new WalletConnectError(
        'invalid_request',
        `Counterparty ${cpTerms.chain} HTLC lock at ${cpHtlc.address} with value ${cpTerms.amountAtoms.toString()} sats was not found unspent for auto-claim.`,
      );
    }
    lockId = `${lockCheck.utxo.txid}:${lockCheck.utxo.vout}`;
    const { feeAt, sign } = await foreignClaim(client, lockCheck.utxo);
    const send = async (fee) => {
      const signed = sign(fee);
      txid = signed.txid;
      if (!broadcast) return;
      await broadcastClaim(() => client.broadcastTx(signed.rawTxHex, { mayBurnToken: true }), swap.swapId, { storage, onSaveError });
      broadcasted = true;
    };
    // Their refund in the mempool can pay more than our claim: then pay more than it does.
    const isTooLow = cpOnChain.spent ? isOutbid : isBelowFeeFloor;
    try {
      await sendWithEnoughFee({ feeAt, fee: await feeNow({ client, feeAt, takenFrom: cpTerms.refundTimeUnix }), send, isTooLow });
    } catch (bcastErr) {
      const prevClaimTxid = swap.pendingClaimTxid ?? swap.claimTxid ?? null;
      const isMempoolConflict = /txn-mempool-conflict|already in (?:mempool|block chain)|already known/i.test(
        String(bcastErr?.message ?? ''),
      );
      if (isMempoolConflict && prevClaimTxid && HEX_32_RE.test(prevClaimTxid)) {
        let verifiedOwnClaim = false;
        try {
          const rawHex = await client.getRawTxHex(prevClaimTxid);
          if (
            rawHex &&
            extractPreimageFromTx({
              chain: cpTerms.chain,
              network: walletNetwork,
              rawTxHex: rawHex,
              expectedHashLockHex: swap.hashLockHex,
            }) === preimageHex
          ) {
            verifiedOwnClaim = true;
          }
        } catch {
          verifiedOwnClaim = false;
        }
        if (verifiedOwnClaim) {
          trySaveClaim(
            swap,
            openState,
            { pendingClaimTxid: prevClaimTxid.toLowerCase() },
            { storage, onSaveError },
          );
          return null;
        }
      }
      throw bcastErr;
    }
  }

  // Stay in `counterparty_claimed` until our own claim transaction is MINED on chain.
  if (broadcasted) {
    trySaveClaim(
      swap,
      openState,
      {
        pendingClaimTxid: txid,
        counterpartyRefundTxid: null,
        // The page did not say which lock it is. Now Vase knows.
        ...(cpTerms.txid ? {} : { counterparty: { ...swap.counterparty, ...parseLockId(lockId) } }),
      },
      { storage, onSaveError },
    );
  }

  return {
    swapId: swap.swapId,
    chain: cpTerms.chain,
    caip2,
    txid,
    lockId,
    hashLockHex: swap.hashLockHex,
    broadcasted,
  };
}

/**
 * Inspect the saved counterparty lock on chain for a responder swap to check
 * whether our own claim is mined, in mempool, or unspent after a reorg.
 */
async function inspectResponderCounterpartyLock({
  swap,
  walletNetwork,
  makeForeignClient,
  lotusChronik,
  lotusHtlcHandler,
}) {
  if (!swap?.counterparty || typeof swap.counterparty !== 'object') return null;
  const cpTerms = normalizeCounterpartyTerms(swap.counterparty);
  let cpRoot = null;
  let cpAddress = null;
  if (cpTerms.chain === 'lotus') {
    cpRoot = compileLotusHtlcContract({
      recipientPubkeyHex: cpTerms.recipientPubkeyHex,
      senderPubkeyHex: cpTerms.senderPubkeyHex,
      hashLockHex: cpTerms.hashLockHex,
      refundTimeUnix: cpTerms.refundTimeUnix,
    }).root;
  } else {
    cpAddress = deriveHtlcContract({
      isEarlierScript: swap.counterparty.isEarlierScript,
      chain: cpTerms.chain,
      network: walletNetwork,
      hashLockHex: cpTerms.hashLockHex,
      recipientPubkeyHex: cpTerms.recipientPubkeyHex,
      senderPubkeyHex: cpTerms.senderPubkeyHex,
      refundTimeUnix: cpTerms.refundTimeUnix,
    }).address;
  }
  const onChain = await inspectHtlcLockAndSpendOnChain({
    chain: cpTerms.chain,
    lockTxid: cpTerms.txid ?? null,
    lockVout: cpTerms.vout ?? 0,
    lotusHtlcRoot: cpRoot,
    htlcAddress: cpAddress,
    expectedAmountAtoms: cpTerms.amountAtoms,
    expectedHashLockHex: swap.hashLockHex ?? cpTerms.hashLockHex,
    theirRefundTimeUnix: cpTerms.refundTimeUnix,
    lotusChronik,
    makeForeignClient,
    lotusHtlcHandler,
  });
  return { cpTerms, onChain };
}

/** A request of the automatic sync that has no answer after this is given up and sent again at the next sync. */
const SYNC_REQUEST_TIMEOUT_MS = 60_000;
const FINISHED_SWAP_CHECK_MS = 120_000;

/** What still runs of earlier checks, by ledger. */
const runningWork = new WeakMap();

/**
 * Whether `work` ends within `ms`. Work that a server holds up goes on, and is not started again while
 * it runs. The rest of the swap does not wait for it: every chain has a server of its own.
 */
async function endsInTime(ledger, key, ms, work) {
  const running = runningWork.get(ledger) ?? new Set();
  runningWork.set(ledger, running);
  if (running.has(key)) return false;
  running.add(key);
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(resolve, ms, false); });
  const done = work().then(() => true).finally(() => running.delete(key));
  done.catch(() => {}); // it can fail when nobody waits for it any more
  return Promise.race([done, late]).finally(() => clearTimeout(timer));
}

/**
 * Check all pending locked swaps (`initiator_locked`, `responder_locked`, and
 * `counterparty_claimed`) in the wallet's swap ledger:
 *   1. For responder swaps whose own lock has been spent by the counterparty
 *      revealing the preimage, automatically claim the saved counterparty lock
 *      back to this wallet's own derived address, holding `counterparty_claimed`
 *      until our own claim is mined on chain.
 *   2. For any swap whose refund timeout has passed while our lock is still
 *      unclaimed, automatically broadcast a refund back to our own address.
 *
 * `onlyPair` checks the swaps of one pair of chains (`swapPair`), so that a server that never comes
 * to an end holds up only its own swaps.
 *
 * Returns `{ refunded, claimed, errors }` and invokes `onError` for every
 * failed attempt instead of silently swallowing errors.
 *
 * Called automatically from Vase's live periodic sync lifecycle (`LiveWallet.vue`).
 */
export async function refundExpiredSwaps({
  seed,
  getWallet,
  storage,
  network,
  getNetwork,
  endpoints = {},
  fetchImpl,
  createClient = createForeignChainClient,
  lotusChronik,
  lotusHtlcHandler,
  broadcast = true,
  requestTimeoutMs = SYNC_REQUEST_TIMEOUT_MS,
  onError,
  onlyPair,
} = {}) {
  if (!(seed instanceof Uint8Array) || seed.byteLength !== 32) {
    throw new WalletConnectError('wallet_locked');
  }
  const candidates = listAllSwaps({ storage }).filter((swap) => {
    if (onlyPair !== undefined && swapPair(swap) !== onlyPair) return false;
    if (
      swap.state === 'initiator_locked' ||
      swap.state === 'responder_locked' ||
      swap.state === 'counterparty_claimed'
    ) {
      return true;
    }
    if (
      (swap.state === 'refunded' || swap.state === 'claimed') &&
      Boolean(swap.lockTxid || swap.lotusHtlcRoot || swap.htlcAddress || swap.counterparty)
    ) {
      return true;
    }
    return false;
  });
  if (candidates.length === 0) return { refunded: [], claimed: [], errors: [] };

  // A Lotus server that is down holds up only what is on Lotus. The refund of our lock on the other
  // chain does not need it, and it has a deadline.
  let wallet = null;
  let walletError = null;
  try {
    wallet = typeof getWallet === 'function' ? await getWallet() : null;
  } catch (err) {
    walletError = err;
  }
  const knownNetwork =
    normalizeWalletNetwork(network) ??
    normalizeWalletNetwork(typeof getNetwork === 'function' ? await getNetwork() : null) ??
    normalizeWalletNetwork(wallet?.network);
  if (!knownNetwork && walletError) throw walletError;
  const walletNetwork = knownNetwork ?? 'mainnet';
  const chronik = walletError && !lotusChronik
    ? failingLotusChronik(walletError)
    : resolveLotusChronik({ wallet, lotusChronik, timeoutMs: requestTimeoutMs });
  const makeForeignClient = (chain) =>
    createClient({
      chain,
      network: walletNetwork,
      endpoint: foreignEndpoint(endpoints, chain, walletNetwork),
      fetchImpl: (url, init = {}) =>
        (fetchImpl ?? globalThis.fetch)(url, { ...init, signal: AbortSignal.timeout(requestTimeoutMs) }),
    });

  const refunded = [];
  const claimed = [];
  const errors = [];
  const saveFailed = new Set();
  const onSaveError = (swapId, err) => {
    if (saveFailed.has(swapId)) return;
    saveFailed.add(swapId);
    const entry = {
      swapId,
      chain: '',
      role: '',
      action: 'save',
      code: 'storage_unavailable',
      message: `This browser could not save the progress of swap ${swapId} (${err instanceof Error ? err.message : String(err)}). The swap itself goes on.`,
    };
    errors.push(entry);
    if (typeof onError === 'function') onError(entry);
  };
  const isFinished = (swap) => (swap.state === 'claimed' && !isOwnLockOpen(swap)) || swap.state === 'refunded';
  const settleSwap = async (rawSwap) => {
    let swap = rawSwap;
    const elsewhere = swapNeedsAnother(swap, seed, walletNetwork);
    if (elsewhere) {
      if (swap.state === 'refunded' || swap.state === 'claimed') return;
      const entry = { swapId: swap.swapId, chain: swap.lockChain ?? swap.foreignChain, role: swap.role ?? '', action: 'open', ...elsewhere };
      errors.push(entry);
      if (typeof onError === 'function') onError(entry);
      return;
    }
    const isResponder =
      swap.state === 'responder_locked' ||
      swap.state === 'counterparty_claimed' ||
      swap.role === 'responder';
    const role = isResponder ? 'responder' : 'initiator';
    const refundableState = isResponder ? 'responder_locked' : 'initiator_locked';
    const lockChain = swap.lockChain ?? swap.foreignChain;
    const refundTimeUnix = isResponder
      ? (swap.responderRefundUnix ?? swap.locktime)
      : (swap.initiatorRefundUnix ?? swap.locktime);
    // After lost browser data Vase can know only the lock of the other side. Then there is only that to claim.
    const knowsOwnLock = hasOwnLock(swap) || swapClaims(swap).length === 0;
    if (knowsOwnLock && (!Object.hasOwn(SWAP_CHAINS, lockChain) || !Number.isSafeInteger(refundTimeUnix))) {
      if (swap.state === 'refunded' || swap.state === 'claimed') return;
      const entry = {
        swapId: swap.swapId,
        chain: String(lockChain ?? ''),
        role,
        code: 'invalid_swap_record',
        message: `Pending ${role} swap ${swap.swapId} is missing a valid lock chain or refund timelock.`,
      };
      errors.push(entry);
      if (typeof onError === 'function') onError(entry);
      return;
    }

    const parsedLock = parseLockId(swap.lockId);
    const lockTxid = parsedLock.txid ?? swap.lockTxid ?? null;
    const lockVout = parsedLock.vout ?? swap.lockVout ?? 0;
    const lockRoot =
      lockChain === 'lotus'
        ? (swap.lotusHtlcRoot ??
            (swap.recipientPubkeyHex && swap.senderPubkeyHex && swap.hashLockHex
              ? compileLotusHtlcContract({
                  recipientPubkeyHex: swap.recipientPubkeyHex,
                  senderPubkeyHex: swap.senderPubkeyHex,
                  hashLockHex: swap.hashLockHex,
                  refundTimeUnix,
                }).root
              : null))
        : null;
    const lockAddr = lockChain === 'lotus' ? null : (swap.htlcAddress ?? null);
    /** The other side took back every lock of theirs that Vase knows: there is nothing left to buy. */
    const areTheirCoinsBack = () => {
      const claims = swapClaims(swap);
      return claims.length > 0 && claims.every((claim) => claim.counterpartyRefundTxid);
    };
    /** The time of each step. Null for a record of an earlier Vase, which does not have both chains and both dates. */
    const deadlines = (() => {
      try {
        return computeSwapDeadlines({
          initiatorChain: swap.initiatorChain,
          responderChain: swap.responderChain,
          initiatorRefundTimeUnix: swap.initiatorRefundUnix,
          responderRefundTimeUnix: swap.responderRefundUnix,
        });
      } catch {
        return null;
      }
    })();
    const readClock = (chain) => readChainLockClock({ chain, makeForeignClient, lotusChronik: chronik, lotusHtlcHandler });
    const theirChain = swap.counterparty?.chain ?? (isResponder ? swap.initiatorChain : swap.responderChain) ?? swap.foreignChain;
    /**
     * When a lock that is in no block comes too late for a user who answered: soon after that the other side can have
     * their own coins back. Our claim needs its blocks before that, and so does the return of the coins of our lock.
     * It counts by the clock of the other chain. The clock of our lock can be days behind it.
     */
    const ourLockCloses = !isResponder ? Infinity
      : deadlines ? deadlines.responderClaim.closesAt - deadlines.claimWindowSeconds : (swap.initiatorRefundUnix ?? Infinity);
    let isTooLate = false;
    const readIsTooLate = async () => {
      if (ourLockCloses < Infinity) isTooLate = (await readClock(theirChain).catch(() => null))?.medianTimePast >= ourLockCloses;
      return isTooLate;
    };
    /**
     * Whether a lock that no node has may still go out. Once it is there the other side can take it until our refund
     * time, and both chains must get to that before their own coins can go back. Not when a server does not tell.
     */
    const mayStillLock = async () => {
      const theirTimes = isResponder ? [] : [swap.responderRefundUnix, ...swapClaims(swap).map((claim) => claim.counterparty.refundTimeUnix)].filter(Boolean);
      const end = isResponder ? ourLockCloses : Math.min(...theirTimes);
      const [ours, theirs] = await Promise.all([lockChain, ...(end < Infinity ? [theirChain] : [])].map((chain) => readClock(chain).then((tip) => tip.medianTimePast, () => NaN)));
      if (!(ours < refundTimeUnix)) return false;
      if (end === Infinity) return true;
      return isResponder ? theirs + (refundTimeUnix - ours) <= end : theirs < end;
    };
    /**
     * From when on a claim of our lock by the other side costs us coins: when they have their own coins back too. In the
     * time of the chain of our lock, which can be behind: `isTooLate` counts at once.
     * Nobody has the secret of a user who started the swap before that user claims.
     */
    const ourCoinsTakenFrom = () => {
      if (isTooLate || areTheirCoinsBack()) return 0;
      return isResponder ? (swap.initiatorRefundUnix ?? 0) : isSecretOut(swap) ? 0 : Infinity;
    };
    const inspectOwnLock = async () => {
      const seen = await inspectHtlcLockAndSpendOnChain({
        chain: lockChain,
        lockTxid,
        lockVout,
        lotusHtlcRoot: lockRoot,
        htlcAddress: lockAddr,
        expectedAmountAtoms: swap.amountAtoms,
        expectedHashLockHex: swap.hashLockHex ?? null,
        lotusChronik: chronik,
        makeForeignClient,
        lotusHtlcHandler,
      });
      // Our lock never got to the node: the Lotus wallet sends what it signed again, and a later check finds it.
      // Not when the other side could have their own coins back and take ours too.
      if (lockChain === 'lotus' && lockTxid && wallet?.resendSwapLock && !seen.unspent && !seen.spent && !seen.error && !areTheirCoinsBack() && (await mayStillLock())) {
        await wallet.resendSwapLock(lockTxid).catch(() => {});
      }
      // Until a block has what spends it, our lock can come back. A server that does not tell changes nothing.
      const isLeft = seen.unspent ? !swap.ourLockTaken : seen.spent && !seen.confirmed;
      const isKnown = isLeft || (seen.spent ? seen.spendTxRead : !seen.error);
      if (swap.state === 'claimed' && isKnown && isLeft !== isOwnLockOpen(swap)) {
        swap = trySaveSwapState(swap.swapId, 'claimed', { ownLockLeft: isLeft }, { storage, onSaveError }) ?? { ...swap, ownLockLeft: isLeft };
      }
      // The server that showed the secret once can be down when our claim has to go out.
      const isUnclear = !seen.unspent && !(seen.spent && seen.spendTxRead);
      return isUnclear && swap.publicPreimageHex && swap.state !== 'refunded'
        ? { ...seen, spent: true, preimageHex: swap.publicPreimageHex, spendTxid: swap.counterpartyClaimTxid ?? null }
        : seen;
    };

    // The secret of the user who started the swap is public once one of their claims may be out.
    const isSecretOut = (record) =>
      Boolean(record.publicPreimageHex) ||
      [record, ...swapClaims(record)].some((one) => one.pendingClaimTxid || one.claimTxid || one.counterpartyRefundTxid);
    /** Claims one lock of the other side. Without `publicPreimageHex`: for the user who started the swap (see 1b). */
    const claimTheirLock = async (claim, isPublic, publicPreimageHex) => {
      try {
        let mayClaim = isPublic;
        if (!mayClaim) {
          // Their lock, spent with our secret, shows that it is public too.
          const theirs = await inspectResponderCounterpartyLock({
            swap: claim,
            walletNetwork,
            makeForeignClient,
            lotusChronik: chronik,
            lotusHtlcHandler,
          });
          mayClaim = Boolean(theirs.onChain.preimageHex);
        }
        if (!mayClaim) {
          const initiatorClaim = initiatorClaimWindow({
            initiatorChain: lockChain,
            responderChain: claim.counterparty.chain,
            initiatorRefundTimeUnix: refundTimeUnix,
            responderRefundTimeUnix: claim.counterparty.refundTimeUnix,
          });
          const clock = await readChainLockClock({
            chain: claim.counterparty.chain,
            makeForeignClient,
            lotusChronik: chronik,
            lotusHtlcHandler,
          });
          mayClaim = claim.claimMayBeOut
            ? clock.medianTimePast < claim.counterparty.refundTimeUnix
            : isSwapStepOpen(initiatorClaim, clock.medianTimePast);
          if (mayClaim) {
            await verifyCounterpartyLockOnOwnConnection({
              counterparty: normalizeCounterpartyTerms(claim.counterparty),
              expectedHashLockHex: claim.hashLockHex,
              seed,
              swapId: claim.swapId,
              walletNetwork,
              makeForeignClient,
              lotusChronik: chronik,
              lotusHtlcHandler,
              mayBeOut: Boolean(claim.claimMayBeOut),
              isClaim: true,
            });
          }
        }
        if (mayClaim) {
          const receipt = await autoClaimCounterpartyLock({
            swap: claim,
            preimageHex: publicPreimageHex ?? deriveSwapSecret(seed, claim.swapId).preimageHex,
            broadcast,
            seed,
            storage,
            wallet,
            walletNetwork,
            makeForeignClient,
            lotusChronik: chronik,
            lotusHtlcHandler,
            onSaveError,
          });
          if (receipt) claimed.push(receipt);
        }
      } catch (claimErr) {
        const entry = {
          swapId: claim.swapId,
          chain: claim.counterparty.chain,
          role,
          action: 'claim',
          code: claimErr?.code ?? 'claim_failed',
          message: claimErr instanceof Error ? claimErr.message : String(claimErr),
        };
        if (entry.code === 'counterparty_already_refunded' && !isResponder && !knowsOwnLock) {
          entry.message += ' This Vase does not know your own lock: take your coins back on the site where you started the swap.';
        }
        errors.push(entry);
        if (typeof onError === 'function') onError(entry);
      }
    };
    let isLate = false;
    const inTime = async (key, work) => {
      const isDone = await endsInTime(storage ?? globalThis, `${swap.swapId} ${key}`, requestTimeoutMs, work);
      isLate ||= !isDone;
      return isDone;
    };
    /**
     * The refund time is over, or the other side has their own coins back or can soon have them, and our lock is not
     * there under its txid: the server lost it, or its fee is too low. The other side can keep a copy, and mine it with
     * their claim. So coins of the lock go back to us, and then no block takes the lock any more. What its coins do
     * decides, and not the address of the lock: anyone can send a coin of the same amount there, or so many that
     * the server lists none. False when the lock is there.
     */
    const takeBackLockThatNeverCame = async ({ unspent, lockTxid: foundTxid, lockMined }) => {
      const isLotus = lockChain === 'lotus';
      const lockInputs = swap.lockInputs ?? (isLotus && lockTxid ? wallet?.swapLockInputs?.(lockTxid) : null);
      if (!lockInputs || !lockTxid || foundTxid === lockTxid || swap.state === 'claimed') return false;
      const client = isLotus ? null : makeForeignClient(lockChain);
      const swaps = listAllSwaps({ storage });
      const lockOf = (txid) => swaps.find((other) => other.lockTxid === txid);
      const localKey = isLotus ? null : resolveWalletSigningKey(seed, lockChain, swap.swapId, walletNetwork, swap.senderPubkeyHex);
      const ownRoots = wallet?.chronikWatchTargets?.().branchRoots ?? [];
      const known = [];
      const seen = new Set();
      const neverCame = new Set();
      const find = async (inputs) => {
        for (const [id, saved] of Object.entries(inputs)) {
          if (seen.has(id)) continue;
          seen.add(id);
          const { txid, vout } = parseLockId(id);
          const record = isLotus ? await fetchLotusOutputRecord(chronik, txid, vout) : null;
          const at = isLotus ? record && 'mined' : await client.txState(txid);
          if (!at) {
            // It comes from a transaction that never came either: another swap lock, or a payment. Then our lock
            // needs the coins of that one.
            neverCame.add(txid);
            const parent = swap.lockParents?.[txid]?.split(' ').map((coin) => [coin, undefined]) ?? [];
            await find(lockOf(txid)?.lockInputs ?? Object.fromEntries(parent));
            continue;
          }
          const readValue = async () => {
            if (isLotus) return isLotusCoinOf(record, ownRoots) ? String(record.value) : undefined;
            return (await client.lookupOutpoint({ address: localKey.address, txid, vout, exactSats: null, minSats: 0n, tipHeight: 0 })).utxo?.valueSats;
          };
          // Without a value it is a coin of somebody else, or it is spent.
          known.push({ txid, vout, at, valueSats: saved ?? (await readValue()) });
        }
      };
      await find(lockInputs);
      if (known.length === 0) return false; // no block can take our lock
      // The other side can have sent the user a coin that waits for ever, and mine it later, with the lock. What
      // spends it waits as long, so it only counts when the lock has no coin that is in a block.
      const own = known.filter((coin) => coin.valueSats !== undefined);
      const mined = own.filter((coin) => coin.at === 'mined');
      const groups = mined.length > 0 ? [mined, own.filter((coin) => coin.at !== 'mined')] : [own];
      groups[0] = [...known.filter((coin) => coin.valueSats === undefined), ...groups[0]];
      const saveReturn = (pendingRefundTxid) => {
        swap = trySaveSwapState(swap.swapId, refundableState, { refundTxid: null, pendingRefundTxid }, { storage, onSaveError }) ?? { ...swap, pendingRefundTxid };
      };
      const saveNewReturn = (txid) => {
        if (broadcast) saveReturn(txid);
        refunded.push({
          swapId: swap.swapId, chain: lockChain, caip2: caip2ForChain(lockChain, walletNetwork, wallet), txid, lockId: swap.lockId, broadcasted: broadcast,
        });
      };
      /**
       * Brings coins of the lock back to the user, see `followOwnCoin` for `ways`. First those that no other swap
       * needs. When they cannot pay the fee, those that the lock of another swap spends: only one of the two locks
       * can be saved then, and the other swap does not happen. False when none of them can pay what it takes by now.
       */
      const bringBack = async (ways) => {
        const most = Math.max(0, ...ways.map((way) => way.length));
        const choices = Array.from({ length: most }, (_, back) => {
          const coins = ways.map((way) => way[Math.max(0, way.length - 1 - back)]).filter(Boolean);
          return [...new Map(coins.map((coin) => [`${coin.txid}:${coin.vout}`, coin])).values()];
        }).filter((coins) => coins.length > 0);
        if (choices.length === 0) return false;
        for (const coin of new Set(choices.flat())) if (coin.at !== 'mined') coin.waitingVbytes = await client.waitingVbytes(coin.txid);
        const feeAt = (feeRateSatPerVbyte, highest) => {
          let best = null;
          let worthless = null;
          for (const coins of choices) {
            try {
              const plan = planLockInputReturn({ chain: lockChain, network: walletNetwork, coins, lockSats: swap.amountAtoms, feeRateSatPerVbyte, most: highest });
              if (plan.isEnough) return plan;
              if (!best || paysMorePerByte(plan, best)) best = plan;
            } catch (err) {
              worthless = err;
            }
          }
          if (!best) throw worthless;
          return best;
        };
        const sign = ({ coins, feeSats }) => buildAndSignLockInputReturnTx({
          chain: lockChain, network: walletNetwork, coins, senderSecretKey: localKey.secretKey, destinationAddress: localKey.address, feeSats,
        });
        const takenFrom = ourCoinsTakenFrom();
        const fee = await feeNow({ client, feeAt, takenFrom });
        const returns = ways.flat().filter((coin) => coin?.isReturn);
        const inTheWay = returns.length > 0 ? returns : fee.coins.filter((coin) => coin.spentBy);
        if (inTheWay.length === 0) {
          const { txid } = await sendWithEnoughFee({ feeAt, fee, send: async (plan) => {
            const signed = sign(plan);
            if (broadcast) await client.broadcastTx(signed.rawTxHex);
            return signed;
          } });
          saveNewReturn(txid);
          return fee.isEnough;
        }
        // One of them in a block is enough: the one that is the nearest to it pays more.
        let nearest = null;
        for (const txid of new Set(inTheWay.map((coin) => coin.spentBy))) {
          const now = { txid, feeSats: 0n, estimatedVbytes: await client.waitingVbytes(txid) };
          // A server that does not tell what one of them pays must not hold up the others.
          await client.readWaitingTx(txid).then(async (tx) => { if (tx) now.feeSats = await client.feeOf(tx); }).catch(() => {});
          if (!nearest || paysMorePerByte(now, nearest)) nearest = now;
        }
        const raised = broadcast ? await raiseWaitingFee({ client, swapId: swap.swapId, txid: nearest.txid, feeAt, sign, takenFrom }, { storage, onSaveError }) : null;
        if (raised || (returns.length > 0 && !swap.pendingRefundTxid)) saveReturn(raised ?? nearest.txid);
        const highest = feeAt(HIGHEST_FEE_RATE, 'all');
        return fee.isEnough && (Boolean(raised) || highest.isEnough || nearest.feeSats < highest.feeSats);
      };
      for (const coins of groups) {
        const ways = [];
        const free = [];
        let isWaiting = false;
        for (const coin of coins) {
          const input = isLotus ? await watchLotusCoinSpend(chronik, coin) : await client.watchOutpointSpend({ txid: coin.txid, vout: coin.vout });
          if (!input.spent) {
            if (coin.valueSats === undefined) continue;
            free.push(coin);
            ways.push([coin]);
            continue;
          }
          if (!input.spendTxid || input.spendTxid === lockTxid) return false;
          // What our lock comes after can still be mined, and our lock with it.
          if (neverCame.has(input.spendTxid)) continue;
          // Our lock can be mined under another txid. Otherwise it is our own transaction: this one, or a payment.
          const isLock = isLotus
            ? await paysLotusLock(chronik, { txid: input.spendTxid, vout: lockVout, root: lockRoot, amountAtoms: swap.amountAtoms })
            : await client.paysLock(input.spendTxid, lockAddr, swap.amountAtoms);
          if (isLock) return false;
          if (input.confirmed) {
            await wallet?.forgetSwapLock?.(lockTxid);
            // The lock can never come. A coin of somebody else at its address is refunded like any lock.
            if (unspent && lockMined) return false;
            if (swap.state !== 'refunded') {
              trySaveSwapState(swap.swapId, 'refunded', { refundTxid: input.spendTxid }, { storage, onSaveError });
            }
            return true;
          }
          if (coin.valueSats === undefined) continue; // somebody else can let theirs wait for ever
          if (!isLotus) ways.push(await client.followOwnCoin({ coin, txid: input.spendTxid, address: localKey.address }));
          else if (!lockOf(input.spendTxid)) isWaiting = true; // another lock can be as lost as this one
        }
        if (swap.state === 'refunded') {
          swap = trySaveSwapState(swap.swapId, refundableState, { refundTxid: null }, { storage, onSaveError }) ?? { ...swap, state: refundableState };
        }
        if (!isLotus) {
          if (await bringBack(ways)) break;
        } else if (!isWaiting && free.length > 0) {
          if (!wallet?.takeBackSwapLock) throw new WalletConnectError('invalid_request', 'No Lotus wallet is available to take back the coins of the lock.');
          saveNewReturn(broadcast ? await wallet.takeBackSwapLock(lockTxid, free, BigInt(swap.amountAtoms)) : null);
        }
      }
      return true;
    };
    /** Whether the time of our refund has come, by the clock of the chain of our lock. */
    const isRefundOpen = async () => {
      const tip = await readClock(lockChain);
      const refundWindow = (isResponder ? deadlines?.responderRefund : deadlines?.initiatorRefund) ?? { chain: lockChain, opensAt: refundTimeUnix };
      return isSwapStepOpen(refundWindow, refundClock(refundTimeUnix, tip));
    };
    const prepareRefund = (spentLock) => prepareHtlcRefund({
      swapId: swap.swapId,
      chain: lockChain,
      params: {
        lockId: swap.lockTxid ? `${swap.lockTxid}:${swap.lockVout ?? 0}` : swap.lockId ?? '',
      },
      existing: swap,
      seed,
      wallet,
      walletNetwork,
      makeForeignClient,
      lotusChronik: chronik,
      lotusHtlcHandler,
      spentLock,
      takenFrom: ourCoinsTakenFrom(),
    });
    /** Our lock on a foreign chain that `seen` shows spent, while the spend is in no block and can still be replaced. */
    const stillOurs = ({ spent, confirmed, lockTxid: txid, lockVout: vout }) =>
      lockChain !== 'lotus' && spent && !confirmed && txid ? { txid, vout } : undefined;
    /** They have their own coins back, and their claim of ours waits: our refund can still take its place. */
    const isTheirClaimLate = (seen) => Boolean(seen?.preimageHex && stillOurs(seen) && areTheirCoinsBack());
    /** Our refund waits: see `raiseWaitingFee`. */
    const raiseRefund = async (seen) => {
      const lock = stillOurs(seen);
      if (!lock || !broadcast || !seen.spendTxRead || seen.preimageHex) return;
      const prepared = await prepareRefund(lock).catch(() => null);
      const pendingRefundTxid = prepared
        && await raiseWaitingFee({ ...prepared, txid: seen.spendTxid, takenFrom: ourCoinsTakenFrom() }, { storage, onSaveError });
      if (pendingRefundTxid) {
        trySaveSwapState(swap.swapId, getSwapRecord(swap.swapId, { storage }).state, { pendingRefundTxid }, { storage, onSaveError });
      }
    };
    /** Claims the lock with the key `id` in `moreLocks`, or `counterparty` without one. */
    const claimLock = (id) => inTime(`claim ${id ?? ''}`, async () => {
      const now = getSwapRecord(swap.swapId, { storage }) ?? swap;
      const claim = swapClaims(now).find((one) => one.moreLock === id);
      if (!claim || now.state === 'refunded') return;
      // Vase until 2.8 did not save who started the swap: then the public secret can be the one of the other side.
      if (!isResponder) await claimTheirLock(claim, isSecretOut(now), now.publicPreimageHex);
      else if (now.publicPreimageHex) await claimTheirLock(claim, true, now.publicPreimageHex);
    });

    const settleFirstLock = async () => {
      try {
        // -------------------------------------------------------------------
        // 1. Responder automatic claim check (runs immediately on every sync,
        //    BEFORE waiting for T_B, whenever the secret may be revealed).
        // -------------------------------------------------------------------
        let ownOnChainChecked = null;
        /**
         * We have the coins of the other side. That says nothing about our lock: the site can have given the secret, or
         * their claim got lost. While nobody took it, or our refund waits, the swap is open, and Vase takes the coins
         * back at the refund time like any others. A server that shows the lock unspent after a block had their claim
         * (`ourLockTaken`) is behind, or a reorg undid the claim: that only counts from the refund time on.
         */
        const isOwnLockLeft = async () => {
          ownOnChainChecked = await inspectOwnLock();
          const { unspent, spent, confirmed, spendTxRead, preimageHex } = ownOnChainChecked;
          if (!unspent && !(spent && !confirmed && spendTxRead && !preimageHex)) {
            if (preimageHex && confirmed && !swap.ourLockTaken) trySaveSwapState(swap.swapId, swap.state, { ourLockTaken: true }, { storage, onSaveError });
            return false;
          }
          if (unspent && swap.ourLockTaken && !(await isRefundOpen().catch(() => false))) return false;
          if (swap.state !== 'responder_locked') {
            const patch = { counterpartyClaimTxid: null };
            swap = trySaveSwapState(swap.swapId, 'responder_locked', patch, { storage, onSaveError }) ?? { ...swap, ...patch, state: 'responder_locked' };
          }
          return true;
        };
        if (isResponder) {
          if ((swap.state === 'claimed' || (swap.state === 'responder_locked' && swap.claimTxid)) && swap.counterparty) {
            const cpStatus = await inspectResponderCounterpartyLock({
              swap,
              walletNetwork,
              makeForeignClient,
              lotusChronik: chronik,
              lotusHtlcHandler,
            }).catch(() => null);
            // A reorg undid our claim: their lock is unspent, or their refund waits in the mempool.
            const { unspent, spent, confirmed, spendTxRead, preimageHex } = cpStatus?.onChain ?? {};
            if (unspent || (spent && !confirmed && spendTxRead && !preimageHex)) {
              const ownNow = await inspectOwnLock();
              if (ownNow.spent && ownNow.preimageHex) {
                // Reorg dropped our claim while our lock is still spent by counterparty!
                const priorClaimTxid = swap.claimTxid ?? swap.pendingClaimTxid ?? null;
                swap =
                  trySaveSwapState(
                    swap.swapId,
                    'counterparty_claimed',
                    {
                      claimTxid: null,
                      pendingClaimTxid: priorClaimTxid,
                      counterpartyClaimTxid: ownNow.spendTxid ?? swap.counterpartyClaimTxid ?? null,
                      publicPreimageHex: ownNow.preimageHex,
                    },
                    { storage, onSaveError },
                  ) ?? { ...swap, state: 'counterparty_claimed', pendingClaimTxid: priorClaimTxid };
                try {
                  const receipt = await autoClaimCounterpartyLock({
                    swap,
                    preimageHex: ownNow.preimageHex,
                    broadcast,
                    seed,
                    storage,
                    wallet,
                    walletNetwork,
                    makeForeignClient,
                    lotusChronik: chronik,
                    lotusHtlcHandler,
                    onSaveError,
                  });
                  if (receipt) claimed.push(receipt);
                } catch (claimErr) {
                  const entry = {
                    swapId: swap.swapId,
                    chain: swap.counterparty?.chain ?? lockChain,
                    role: 'responder',
                    action: 'claim',
                    code: claimErr?.code ?? 'claim_failed',
                    message: claimErr instanceof Error ? claimErr.message : String(claimErr),
                  };
                  errors.push(entry);
                  if (typeof onError === 'function') onError(entry);
                }
                return;
              }
              if (ownNow.spent && !ownNow.preimageHex && ownNow.spendTxRead !== true) {
                const priorClaimTxid = swap.claimTxid ?? swap.pendingClaimTxid ?? null;
                trySaveSwapState(
                  swap.swapId,
                  'counterparty_claimed',
                  { claimTxid: null, pendingClaimTxid: priorClaimTxid },
                  { storage, onSaveError },
                );
                const entry = {
                  swapId: swap.swapId,
                  chain: swap.counterparty?.chain ?? lockChain,
                  role: 'responder',
                  action: 'claim',
                  code: 'preimage_unavailable',
                  message: `Unable to read revealed secret from ${lockChain} lock for swap ${swap.swapId}; retrying auto-claim on next sync.`,
                };
                errors.push(entry);
                if (typeof onError === 'function') onError(entry);
                return;
              }
              if (ownNow.unspent) {
                swap =
                  trySaveSwapState(
                    swap.swapId,
                    'responder_locked',
                    { claimTxid: null, counterpartyClaimTxid: null, pendingClaimTxid: null },
                    { storage, onSaveError },
                  ) ?? { ...swap, state: 'responder_locked' };
                ownOnChainChecked = ownNow;
              } else if (ownNow.spent) {
                // Our refund has our own lock, or waits for a block. The claim goes out again below.
                const patch = { claimTxid: null, pendingClaimTxid: null };
                swap = trySaveSwapState(swap.swapId, 'responder_locked', patch, { storage, onSaveError }) ?? { ...swap, ...patch, state: 'responder_locked' };
                ownOnChainChecked = ownNow;
              } else {
                return;
              }
            } else if (cpStatus?.onChain?.spent) {
              const spendIsClaim =
                Boolean(cpStatus.onChain.preimageHex) &&
                (await verifyHtlcPreimage(cpStatus.onChain.preimageHex, swap.hashLockHex));
              if (spendIsClaim && !cpStatus.onChain.confirmed) {
                // Reorg moved our claim back to mempool: drop back to `counterparty_claimed` until re-mined.
                trySaveSwapState(
                  swap.swapId,
                  'counterparty_claimed',
                  {
                    claimTxid: null,
                    pendingClaimTxid: cpStatus.onChain.spendTxid ?? swap.claimTxid ?? null,
                  },
                  { storage, onSaveError },
                );
                return;
              }
              if (!spendIsClaim && cpStatus.onChain.spendTxRead === true && cpStatus.onChain.confirmed) {
                // Reorg replaced our claim with the counterparty's refund!
                trySaveSwapState(
                  swap.swapId,
                  'counterparty_claimed',
                  {
                    claimTxid: null,
                    pendingClaimTxid: null,
                    counterpartyRefundTxid: cpStatus.onChain.spendTxid ?? null,
                  },
                  { storage, onSaveError },
                );
                const entry = {
                  swapId: swap.swapId,
                  chain: cpStatus.cpTerms.chain,
                  role: 'responder',
                  action: 'claim',
                  code: 'counterparty_already_refunded',
                  message: `Counterparty refunded their ${cpStatus.cpTerms.chain} lock (${cpStatus.onChain.spendTxid ?? 'unknown tx'}) after a chain reorganization.`,
                };
                errors.push(entry);
                if (typeof onError === 'function') onError(entry);
                return;
              }
            }
            if (!ownOnChainChecked && !(await isOwnLockLeft()) && swap.state === 'claimed') return;
          }

          // Even if a responder record was previously saved as `refunded` (e.g.
          // from a stale backup or a reorg that replaced our refund with the
          // counterparty's claim), verify our own lock on chain so a revealed
          // preimage ALWAYS triggers automatic claim of the counterparty lock.
          if (swap.state === 'refunded') {
            ownOnChainChecked = await inspectOwnLock();
            if (
              ownOnChainChecked.spent &&
              ownOnChainChecked.preimageHex &&
              (await verifyHtlcPreimage(ownOnChainChecked.preimageHex, swap.hashLockHex))
            ) {
              swap =
                trySaveSwapState(
                  swap.swapId,
                  'counterparty_claimed',
                  {
                    refundTxid: null,
                    counterpartyClaimTxid:
                      ownOnChainChecked.spendTxid ?? swap.counterpartyClaimTxid ?? null,
                    publicPreimageHex: ownOnChainChecked.preimageHex,
                  },
                  { storage, onSaveError },
                ) ?? { ...swap, state: 'counterparty_claimed', refundTxid: null };
              try {
                const receipt = await autoClaimCounterpartyLock({
                  swap,
                  preimageHex: ownOnChainChecked.preimageHex,
                  broadcast,
                  seed,
                  storage,
                  wallet,
                  walletNetwork,
                  makeForeignClient,
                  lotusChronik: chronik,
                  lotusHtlcHandler,
                  onSaveError,
                });
                if (receipt) claimed.push(receipt);
              } catch (claimErr) {
                const entry = {
                  swapId: swap.swapId,
                  chain: swap.counterparty?.chain ?? lockChain,
                  role: 'responder',
                  action: 'claim',
                  code: claimErr?.code ?? 'claim_failed',
                  message: claimErr instanceof Error ? claimErr.message : String(claimErr),
                };
                errors.push(entry);
                if (typeof onError === 'function') onError(entry);
              }
              return;
            }
            if (ownOnChainChecked.unspent) {
              swap =
                trySaveSwapState(
                  swap.swapId,
                  'responder_locked',
                  { refundTxid: null, claimTxid: null },
                  { storage, onSaveError },
                ) ?? { ...swap, state: 'responder_locked', refundTxid: null };
            } else if (ownOnChainChecked.spent && !ownOnChainChecked.preimageHex && ownOnChainChecked.spendTxRead !== true) {
              const sameRefund = Boolean(
                ownOnChainChecked.spendTxid &&
                swap.refundTxid &&
                ownOnChainChecked.spendTxid.toLowerCase() === String(swap.refundTxid).toLowerCase(),
              );
              const lockClock = sameRefund
                ? await readChainLockClock({
                    chain: lockChain,
                    makeForeignClient,
                    lotusChronik: chronik,
                    lotusHtlcHandler,
                  }).catch(() => null)
                : null;
              if (!sameRefund || (lockClock && lockClock.medianTimePast < refundTimeUnix)) {
                trySaveSwapState(
                  swap.swapId,
                  'responder_locked',
                  { refundTxid: null },
                  { storage, onSaveError },
                );
                const entry = {
                  swapId: swap.swapId,
                  chain: swap.counterparty?.chain ?? lockChain,
                  role: 'responder',
                  action: 'claim',
                  code: 'preimage_unavailable',
                  message: `Unable to read spending transaction (${ownOnChainChecked.spendTxid ?? 'unknown tx'}) for ${lockChain} lock on swap ${swap.swapId}; retrying on next sync.`,
                };
                errors.push(entry);
                if (typeof onError === 'function') onError(entry);
              } else if (!ownOnChainChecked.confirmed && ownOnChainChecked.lockTxid === lockTxid) {
                await raiseRefund(ownOnChainChecked);
              }
              return;
            } else if (ownOnChainChecked.spent && ownOnChainChecked.lockTxid === lockTxid) {
              await raiseRefund(ownOnChainChecked);
              return;
            }
          }

          if (swap.state === 'responder_locked' || swap.state === 'counterparty_claimed') {
            // If we already broadcast a claim, check whether it has now been mined.
            if (swap.state === 'counterparty_claimed' && swap.counterparty) {
              const cpStatus = await inspectResponderCounterpartyLock({
                swap,
                walletNetwork,
                makeForeignClient,
                lotusChronik: chronik,
                lotusHtlcHandler,
              }).catch(() => null);
              if (
                cpStatus?.onChain?.spent &&
                cpStatus.onChain.confirmed &&
                cpStatus.onChain.preimageHex &&
                (await verifyHtlcPreimage(cpStatus.onChain.preimageHex, swap.hashLockHex))
              ) {
                const patch = {
                  claimTxid: cpStatus.onChain.spendTxid ?? swap.pendingClaimTxid ?? swap.claimTxid ?? null,
                  pendingClaimTxid: null,
                };
                swap = trySaveSwapState(swap.swapId, 'claimed', patch, { storage, onSaveError }) ?? { ...swap, ...patch, state: 'claimed' };
                if (!(await isOwnLockLeft())) return;
              }
            }

            ownOnChainChecked =
              ownOnChainChecked ??
              (await inspectOwnLock());

            if (ownOnChainChecked.spent) {
              const validPreimage =
                Boolean(ownOnChainChecked.preimageHex) &&
                (await verifyHtlcPreimage(ownOnChainChecked.preimageHex, swap.hashLockHex));
              if (validPreimage) {
                // Counterparty spent OUR lock and revealed the secret!
                // Record `counterparty_claimed` (NEVER `claimed`!) and auto-claim their lock!
                swap =
                  trySaveSwapState(
                    swap.swapId,
                    'counterparty_claimed',
                    {
                      counterpartyClaimTxid:
                        ownOnChainChecked.spendTxid ?? swap.counterpartyClaimTxid ?? null,
                      publicPreimageHex: ownOnChainChecked.preimageHex,
                      ...(ownOnChainChecked.confirmed ? { ourLockTaken: true } : {}),
                    },
                    { storage, onSaveError },
                  ) ?? { ...swap, state: 'counterparty_claimed' };
                try {
                  const receipt = await autoClaimCounterpartyLock({
                    swap,
                    preimageHex: ownOnChainChecked.preimageHex,
                    broadcast,
                    seed,
                    storage,
                    wallet,
                    walletNetwork,
                    makeForeignClient,
                    lotusChronik: chronik,
                    lotusHtlcHandler,
                    onSaveError,
                  });
                  if (receipt) claimed.push(receipt);
                } catch (claimErr) {
                  const entry = {
                    swapId: swap.swapId,
                    chain: swap.counterparty?.chain ?? lockChain,
                    role: 'responder',
                    action: 'claim',
                    code: claimErr?.code ?? 'claim_failed',
                    message: claimErr instanceof Error ? claimErr.message : String(claimErr),
                  };
                  errors.push(entry);
                  if (typeof onError === 'function') onError(entry);
                }
              } else if (ownOnChainChecked.spendTxRead !== true) {
                // Never mark a responder swap `refunded` when we could not read
                // the spending transaction (e.g. HTTP 503 on rawTx). Keep active
                // and retry auto-claim on the next sync.
                const entry = {
                  swapId: swap.swapId,
                  chain: swap.counterparty?.chain ?? lockChain,
                  role: 'responder',
                  action: 'claim',
                  code: 'preimage_unavailable',
                  message: `Unable to read spending transaction for ${lockChain} lock (${ownOnChainChecked.spendTxid ?? 'unknown tx'}) on swap ${swap.swapId}; retrying auto-claim on next sync.`,
                };
                errors.push(entry);
                if (typeof onError === 'function') onError(entry);
              } else {
                // We read the spend tx and found no matching preimage. Only mark
                // `refunded` if the spend is confirmed AND the lock clock has
                // reached `refundTimeUnix` (a refund is impossible before T_B).
                const lockClock = await readChainLockClock({
                  chain: lockChain,
                  makeForeignClient,
                  lotusChronik: chronik,
                  lotusHtlcHandler,
                });
                if (lockClock.medianTimePast < refundTimeUnix) {
                  const entry = {
                    swapId: swap.swapId,
                    chain: swap.counterparty?.chain ?? lockChain,
                    role: 'responder',
                    action: 'claim',
                    code: 'preimage_unavailable',
                    message: `${lockChain} lock for swap ${swap.swapId} was spent before refund timelock ${refundTimeUnix} without a readable secret; retrying on next sync.`,
                  };
                  errors.push(entry);
                  if (typeof onError === 'function') onError(entry);
                } else if (ownOnChainChecked.confirmed === true) {
                  trySaveSwapState(
                    swap.swapId,
                    'refunded',
                    {
                      refundTxid:
                        ownOnChainChecked.spendTxid ?? swap.refundTxid ?? swap.pendingRefundTxid ?? null,
                    },
                    { storage, onSaveError },
                  );
                } else {
                  await raiseRefund(ownOnChainChecked);
                }
              }
              swap = getSwapRecord(swap.swapId, { storage }) ?? swap;
              if (!isTheirClaimLate(ownOnChainChecked)) return;
            } else if (ownOnChainChecked.unspent && swap.state === 'counterparty_claimed') {
              // A reorg or mempool eviction undid the counterparty's spend of our lock.
              swap =
                trySaveSwapState(
                  swap.swapId,
                  'responder_locked',
                  { counterpartyClaimTxid: null },
                  { storage, onSaveError },
                ) ?? { ...swap, state: 'responder_locked' };
            } else if (swap.state === 'counterparty_claimed') {
              // Could not observe the preimage from our lock (e.g. lock chain temporarily unreachable).
              const entry = {
                swapId: swap.swapId,
                chain: swap.counterparty?.chain ?? lockChain,
                role: 'responder',
                action: 'claim',
                code: 'preimage_unavailable',
                message: `Unable to read revealed secret from ${lockChain} lock for swap ${swap.swapId}; retrying auto-claim on next sync.`,
              };
              errors.push(entry);
              if (typeof onError === 'function') onError(entry);
              return;
            }
            if (ownOnChainChecked.error) {
              // The other side can send so many coins to the address of a lost lock that the server lists none.
              const isBack = !ownOnChainChecked.unspent
                && ((await isRefundOpen().catch(() => false)) || (await readIsTooLate()))
                && (await takeBackLockThatNeverCame(ownOnChainChecked).catch(() => false));
              if (isBack) return;
              const entry = {
                swapId: swap.swapId,
                chain: swap.counterparty?.chain ?? lockChain,
                role: 'responder',
                action: 'claim',
                code: 'preimage_unavailable',
                message: `Unable to inspect ${lockChain} lock for swap ${swap.swapId}: ${ownOnChainChecked.error}`,
              };
              errors.push(entry);
              if (typeof onError === 'function') onError(entry);
              if (!ownOnChainChecked.unspent) return;
            }
          }
        }

        // -------------------------------------------------------------------
        // 1b. The user started this swap and has sent their claim, so the secret
        //     is public: until the claim is mined the other side can take both
        //     coins. Send it again whenever it is gone from the chain. A claim
        //     that never went out carries a secret nobody knows: it is sent only
        //     for a lock as deep as at the approval, while its window is open. If
        //     the server's answer got lost, it may be out: then until the other
        //     side can refund.
        //
        //     When the user claimed with another device, this one can have a copy
        //     from before that. That the other side took our lock does not show
        //     that we were paid, and Vase does not know their lock: the user has
        //     to claim on the site (`openSwapNotice`).
        // -------------------------------------------------------------------
        const readOwnLock = async () => {
          ownOnChainChecked = await inspectOwnLock();
          const { preimageHex, spendTxid, unspent, spent, spendTxRead } = ownOnChainChecked;
          // `refunded`: a reorg put the claim of the other side in the place of our refund. An earlier
          // Vase saved a swap that only paid the other side as `claimed`, with their txid.
          const isWrong = swap.state === 'refunded' || (swap.state === 'claimed' && !swap.counterparty && swap.claimTxid === spendTxid);
          const isNews = swap.state === refundableState && (swap.counterpartyClaimTxid !== spendTxid || !swap.publicPreimageHex);
          const sameRefund = Boolean(
            spendTxid &&
            swap.refundTxid &&
            spendTxid.toLowerCase() === String(swap.refundTxid).toLowerCase(),
          );
          const unreadOtherSpend =
            swap.state === 'refunded' && spent && !preimageHex && spendTxRead !== true && !sameRefund;
          let patch = null;
          if (preimageHex && (isWrong || isNews)) {
            patch = { counterpartyClaimTxid: spendTxid, publicPreimageHex: preimageHex, refundTxid: null, ...(swap.counterparty ? {} : { claimTxid: null }) };
          } else if (unreadOtherSpend) {
            patch = { refundTxid: null };
          } else if (unspent && swap.counterpartyClaimTxid) {
            patch = { counterpartyClaimTxid: null };
          }
          if (!patch) return;
          const state = preimageHex || unreadOtherSpend ? refundableState : swap.state;
          swap = trySaveSwapState(swap.swapId, state, patch, { storage, onSaveError }) ?? { ...swap, ...patch, state };
        };
        // Our claim goes first: it does not wait for the server of our own lock when that is not needed.
        if (!isResponder && (swap.state === 'refunded' || !swap.counterparty || !isSecretOut(swap))) await readOwnLock();
        if (!isResponder && swap.counterparty && swap.state !== 'refunded') {
          await claimLock(); // our refund below does not wait for its server
          swap = getSwapRecord(swap.swapId, { storage }) ?? swap;
          // They took their coins back: whether they have ours too decides if there is anything left to do.
          if (swap.counterpartyRefundTxid && !ownOnChainChecked) await readOwnLock();
        }
        if (!isResponder && isOwnLockOpen(swap)) ownOnChainChecked ??= await inspectOwnLock();
        if (!isResponder && ownOnChainChecked?.preimageHex && !isTheirClaimLate(ownOnChainChecked)) return; // the other side has our coins: no refund

        // -------------------------------------------------------------------
        // 2. Refund check after timeout (both initiator and responder).
        // -------------------------------------------------------------------
        const isOpen = await isRefundOpen();
        const isLockThere = ownOnChainChecked?.spent || (ownOnChainChecked?.unspent && ownOnChainChecked.lockTxid === lockTxid);
        if (!isOpen && !areTheirCoinsBack() && (isLockThere || !(await readIsTooLate()))) return;

        ownOnChainChecked ??= await inspectOwnLock();
        if (await takeBackLockThatNeverCame(ownOnChainChecked) || !isOpen) return;

        // Reconcile on-chain spend status:
        // - If previously marked `refunded` or `claimed` but a reorg made the lock
        //   UTXO unspent again, revert to the refundable locked state and refund.
        // - If still marked locked but the lock is already spent on chain, update
        //   storage to `claimed` or `refunded` and skip.
        const theirLateClaim = isTheirClaimLate(ownOnChainChecked) ? stillOurs(ownOnChainChecked) : undefined;
        if (swap.state === 'refunded' || swap.state === 'claimed') {
          const onChain = ownOnChainChecked;
          if (!onChain.unspent) {
            if (swap.state === 'refunded') await raiseRefund(onChain);
            return;
          }
          // Reorg removed the spend: revert back to refundable locked state!
          swap =
            trySaveSwapState(
              swap.swapId,
              refundableState,
              // The claim of an initiator is on the other chain; a reorg here does not undo it.
              { refundTxid: null, ...(isResponder ? { claimTxid: null } : {}) },
              { storage, onSaveError },
            ) ?? { ...swap, state: refundableState };
        } else if (!theirLateClaim) {
          const onChain = ownOnChainChecked;
          if (onChain.spent) {
            if (onChain.preimageHex) return; // The other side took our lock. Whether we were paid is decided in 1b.
            if (onChain.spendTxRead === true && onChain.confirmed === true) {
              trySaveSwapState(
                swap.swapId,
                'refunded',
                { refundTxid: onChain.spendTxid ?? swap.refundTxid ?? swap.pendingRefundTxid ?? null },
                { storage, onSaveError },
              );
            } else if (onChain.spendTxRead !== true) {
              const entry = {
                swapId: swap.swapId,
                chain: lockChain,
                role,
                code: 'preimage_unavailable',
                message: `Unable to read spending transaction for ${lockChain} lock on swap ${swap.swapId}; retrying on next sync.`,
              };
              errors.push(entry);
              if (typeof onError === 'function') onError(entry);
            } else {
              await raiseRefund(onChain);
            }
            return;
          }
        }

        const prepared = await prepareRefund(theirLateClaim);
        const result = await executeHtlcRefund(prepared, {
          shouldBroadcast: broadcast,
          seed,
          storage,
          wallet,
          walletNetwork,
          existing: swap,
          lotusChronik: chronik,
          lotusHtlcHandler,
          makeForeignClient,
          onSaveError,
          mayRaiseFee: true,
        });
        refunded.push(result);
      } catch (err) {
        if (swap.state === 'refunded' || swap.state === 'claimed') return;
        const entry = {
          swapId: swap.swapId,
          chain: lockChain,
          role,
          code: err?.code ?? 'refund_failed',
          message: err instanceof Error ? err.message : String(err),
        };
        errors.push(entry);
        if (typeof onError === 'function') onError(entry);
      }
    };

    const isSettled = knowsOwnLock && (await inTime('swap', settleFirstLock));
    const settled = getSwapRecord(swap.swapId, { storage }) ?? swap;
    // We have their coins. When a reorg undid our lock, the wallet does not keep its coins reserved for ever.
    if (settled.state === 'claimed' && lockChain === 'lotus' && lockTxid && wallet?.resendSwapLock) {
      await inTime('resend', () => wallet.resendSwapLock(lockTxid).catch(() => {}));
    }
    // The server of our own lock shows it unspent, but Vase knows the secret already: that server can be
    // behind, and the other side can still have our coins. The claim does not wait for it.
    const isBehind = settled.state === 'responder_locked' && Boolean(settled.publicPreimageHex);
    const locks = swapClaims(settled).filter((claim) => claim.moreLock || !isSettled || (isBehind && !isClaimOver(claim)));
    // One after the other on each chain, and no chain waits for another one.
    await Promise.all([...new Set(locks.map((claim) => claim.counterparty.chain))].map(async (chain) => {
      for (const claim of locks) if (claim.counterparty.chain === chain) await claimLock(claim.moreLock);
    }));
    if (isLate && !isFinished(getSwapRecord(swap.swapId, { storage }) ?? swap)) {
      const entry = {
        swapId: swap.swapId,
        chain: lockChain,
        role,
        action: 'check',
        code: 'server_slow',
        message: 'A server needs very long to answer about a swap. Vase goes on asking it, and meanwhile does what it can without it.',
      };
      errors.push(entry);
      if (typeof onError === 'function') onError(entry);
    }
  };

  // One queue per pair of chains, so a server that is down delays only the swaps that need it. In a
  // queue the open swaps go first. Finished ones are only read again in case of a reorg: newest
  // first, for as long as FINISHED_SWAP_CHECK_MS allows.
  const startedAt = Date.now();
  const queues = new Map();
  for (const swap of candidates) {
    const pair = swapPair(swap);
    queues.set(pair, [...(queues.get(pair) ?? []), swap]);
  }
  await Promise.all(
    [...queues.values()].map(async (queue) => {
      const finished = queue.filter(isFinished).sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0));
      for (const swap of [...queue.filter((s) => !isFinished(s)), ...finished]) {
        if (isFinished(swap) && Date.now() - startedAt > FINISHED_SWAP_CHECK_MS) break;
        try {
          await settleSwap(swap);
        } catch (err) {
          const entry = {
            swapId: swap.swapId,
            chain: String(swap.lockChain ?? swap.foreignChain ?? ''),
            role: swap.role ?? '',
            code: err?.code ?? 'invalid_swap_record',
            message: err instanceof Error ? err.message : String(err),
          };
          errors.push(entry);
          if (typeof onError === 'function') onError(entry);
        }
      }
    }),
  );
  return { refunded, claimed, errors };
}

/**
 * Backwards-compatible helper that refunds expired swaps and returns the
 * array of successful refund receipts while logging any errors (never silent).
 */
export async function refundExpiredResponderSwaps(options = {}) {
  const { refunded, errors } = await refundExpiredSwaps(options);
  if (errors.length > 0) {
    for (const entry of errors) {
      console.error(`[vase] cross-chain auto-refund failed for ${entry.swapId} (${entry.chain}, ${entry.role}): ${entry.message}`);
    }
  }
  return refunded;
}

/** Another window saved a swap that changes what the user agreed to. Nothing was sent: Vase looks again. */
const ANSWER_IS_OLD = new Error('What the user agreed to is not true any more.');

/**
 * Handle `browser-connect/1` cross-chain swap RPC requests.
 *
 * Security invariants:
 * - Every signing/broadcasting method (`lotus_htlcCreateLock`, `lotus_htlcClaim`,
 *   `lotus_htlcRefund`, adaptor signing) REQUIRES an explicit `approve` callback
 *   and FAILS CLOSED (`user_rejected`) if `approve` is omitted or rejected.
 * - Payout and refund addresses are derived EXCLUSIVELY from Vase's own wallet
 *   keys (page-supplied `recipientAddress` / `refundAddress` are ignored).
 * - Fees are computed EXCLUSIVELY from Vase's own fee rate
 *   (page-supplied `feeSats` / `feeRate` are ignored).
 */
export async function handleCrossChainRpcRequest(
  request,
  { verifiedOrigin, signal } = {},
  {
    walletName = 'Vase',
    getSeed,
    getWallet,
    assertLive,
    approve,
    storage,
    network: configuredNetwork,
    getNetwork,
    fetchImpl,
    endpoints = resolveConfiguredForeignEndpoints(),
    createClient = createForeignChainClient,
    lotusChronik: configuredLotusChronik,
    adaptorHandler,
    lotusHtlcHandler,
    getWalletName,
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
    const origin = normalizeOrigin(verifiedOrigin);
    await assertLive?.();

    const seed = await getSeed?.();
    if (!(seed instanceof Uint8Array) || seed.byteLength !== 32) {
      return errorResponse(id, new WalletConnectError('wallet_locked'), walletName);
    }

    /**
     * Fail-closed user approval gate required before signing or broadcasting
     * ANY cross-chain lock, claim, refund, or adaptor signature.
     */
    async function requireCrossChainApproval(details) {
      if (typeof approve !== 'function') {
        throw new WalletConnectError(
          'user_rejected',
          'Explicit user approval is required before signing or broadcasting cross-chain swap transactions.',
        );
      }
      const decision = await approve(
        {
          ...details,
          origin,
          network: walletNetwork,
        },
        signal,
      );
      if (!decision || decision.approved !== true || signal?.aborted) {
        throw declinedError(request, walletName);
      }
      await assertLive?.();
    }

    let cachedWallet;
    let walletLoaded = false;
    const loadWallet = async () => {
      if (!walletLoaded) {
        walletLoaded = true;
        cachedWallet = typeof getWallet === 'function' ? await getWallet() : null;
      }
      return cachedWallet;
    };

    // Determine active network EXCLUSIVELY from the wallet's own network profile.
    // Page-supplied `params.network`, `params.endpoint`, and `params.adapter` are NEVER read.
    let walletNetwork =
      normalizeWalletNetwork(configuredNetwork) ??
      normalizeWalletNetwork(typeof getNetwork === 'function' ? await getNetwork() : null);
    if (!walletNetwork && typeof getWallet === 'function') {
      try {
        const w = await loadWallet();
        walletNetwork = normalizeWalletNetwork(w?.network ?? w?.chain?.network);
      } catch {
        walletNetwork = null;
      }
    }
    walletNetwork ??= 'mainnet';

    const params = extractParams(request);
    const passthrough = sanitizePassthroughRecipients(params);

    // Wallet-owned foreign client: ALWAYS ignores page-supplied endpoint, adapter, and network.
    const makeForeignClient = (chain) =>
      createClient({
        chain,
        network: walletNetwork,
        endpoint: foreignEndpoint(endpoints, chain, walletNetwork),
        fetchImpl,
      });

    const getLotusChronik = async () => {
      if (configuredLotusChronik) return configuredLotusChronik;
      const w = await loadWallet();
      return resolveLotusChronik({ wallet: w, lotusChronik: null });
    };

    // -----------------------------------------------------------------------
    // 1. lotus_getMultiChainAccounts
    // -----------------------------------------------------------------------
    if (method === SDK_CROSS_CHAIN_RPC_METHODS.GET_MULTI_CHAIN_ACCOUNTS) {
      const requested =
        Array.isArray(params.chains) && params.chains.length > 0
          ? params.chains.map(normalizeChainName).filter(Boolean)
          : ['lotus', ...FOREIGN_UTXO_CHAINS];

      const unsupported = requested.filter(isUnsupportedNonUtxoChain);
      const supported = requested.filter((c) => Object.hasOwn(SWAP_CHAINS, c));

      if (supported.length === 0 && unsupported.length > 0) {
        return unsupportedChainResponse(id, unsupported[0], passthrough);
      }

      const wallet = supported.includes('lotus') ? await loadWallet().catch(() => null) : null;
      const lotusDesc = lotusChainDescriptorFor(walletNetwork, wallet);

      const accounts = [];
      for (const chain of supported) {
        const key = deriveForeignSwapKey(seed, chain, 'default-account', walletNetwork);
        let address = key.address;
        if (chain === 'lotus') {
          address =
            wallet?.localReceiveAddress?.()?.raw ??
            lotusKeyhashAddressOfSecret(lotusDesc, key.secretKey);
        }
        accounts.push({
          chain,
          caip2: caip2ForChain(chain, walletNetwork, wallet),
          address: address ?? '',
          publicKeyHex: key.publicKeyHex,
          walletName,
        });
      }

      return successResponse(id, {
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
    if (method === SDK_CROSS_CHAIN_RPC_METHODS.HTLC_PREPARE_SECRET) {
      // Wallet ALWAYS picks the swapId; refuse any page-supplied swapId.
      if (params.swapId !== undefined) {
        return errorResponse(
          id,
          new WalletConnectError(
            'invalid_request',
            'swapId is chosen by the wallet and must not be supplied by the page.',
          ),
          walletName,
        );
      }

      const rawChain = params.chain ?? params.foreignChain;
      const normalizedChain = rawChain !== undefined ? normalizeChainName(rawChain) : '';
      if (normalizedChain && isUnsupportedNonUtxoChain(normalizedChain)) {
        return unsupportedChainResponse(id, normalizedChain, passthrough);
      }
      if (normalizedChain && !Object.hasOwn(SWAP_CHAINS, normalizedChain)) {
        return errorResponse(
          id,
          new WalletConnectError('invalid_request', `Unsupported swap chain: ${String(rawChain)}`),
          walletName,
        );
      }

      const swapId = allocateSwapId({ storage });
      const { hashLockHex } = deriveSwapSecret(seed, swapId);

      savePendingSwap(
        {
          swapId,
          role: 'initiator',
          foreignChain: normalizedChain && normalizedChain !== 'lotus' ? normalizedChain : 'bitcoin',
          network: walletNetwork,
          protocol: 'htlc',
          hashLockHex,
          ...passthrough,
          state: 'created',
        },
        { storage },
      );

      // Return ONLY the wallet-chosen swapId and hashLockHex; preimage NEVER leaves the wallet.
      return successResponse(id, {
        swapId,
        hashLockHex,
        algorithm: HTLC_HASH_ALGORITHM,
      });
    }

    // -----------------------------------------------------------------------
    // 3. lotus_htlcCreateLock
    // -----------------------------------------------------------------------
    if (method === SDK_CROSS_CHAIN_RPC_METHODS.HTLC_CREATE_LOCK) {
      const terms =
        params.terms && typeof params.terms === 'object' && !Array.isArray(params.terms)
          ? params.terms
          : params;
      const swapId = typeof terms.swapId === 'string' ? terms.swapId.trim() : '';
      if (!SWAP_ID_RE.test(swapId)) {
        return errorResponse(
          id,
          new WalletConnectError('invalid_request', 'terms.swapId must be 1-128 characters of [A-Za-z0-9_-].'),
          walletName,
        );
      }

      const chain = normalizeChainName(terms.chain ?? terms.foreignChain);
      if (isUnsupportedNonUtxoChain(chain)) {
        return unsupportedChainResponse(id, chain, passthrough);
      }
      if (!Object.hasOwn(SWAP_CHAINS, chain)) {
        return errorResponse(
          id,
          new WalletConnectError('invalid_request', `Unsupported swap chain: ${String(terms.chain ?? terms.foreignChain)}`),
          walletName,
        );
      }

      const hashLockHex = normalizeHashHex(terms.hashLockHex, 'terms.hashLockHex');
      const amountAtoms = parsePositiveAtoms(
        terms.amountAtoms ?? terms.amountSats,
        'terms.amountAtoms',
      );
      const refundTimeUnix = normalizeRefundTime(
        terms.refundTimeUnix ?? terms.locktime,
        'terms.refundTimeUnix',
      );

      const existing = getSwapRecord(swapId, { storage });
      const rawCounterparty =
        params.counterparty ??
        params.counterpartyTerms ??
        params.counterpartyLock ??
        terms.counterparty ??
        terms.counterpartyTerms ??
        terms.counterpartyLock ??
        null;

      // Determine initiator vs responder and unconditionally refuse any reused swapId.
      const isInitiator = existing?.role === 'initiator' && !rawCounterparty;
      let validatedResponderChain = null;
      let validatedResponderRefundUnix = null;
      if (isInitiator) {
        if (existing.state !== 'created' || existing.lockTxid) {
          return errorResponse(
            id,
            new WalletConnectError('invalid_request', `Swap ID "${swapId}" has already been used.`),
            walletName,
          );
        }
        if (existing.hashLockHex !== hashLockHex) {
          return errorResponse(
            id,
            new WalletConnectError('invalid_request', 'terms.hashLockHex does not match the prepared secret.'),
            walletName,
          );
        }
        // Validate responder/counterparty chain and timelock margin UNCONDITIONALLY
        // BEFORE requesting approval, signing, or broadcasting anything.
        const rawResponderChain =
          params.responderChain ??
          terms.responderChain ??
          params.counterpartyChain ??
          terms.counterpartyChain;
        if (rawResponderChain !== undefined) {
          const normalizedResponderChain = normalizeChainName(rawResponderChain);
          if (isUnsupportedNonUtxoChain(normalizedResponderChain)) {
            return unsupportedChainResponse(id, normalizedResponderChain, passthrough);
          }
          if (!Object.hasOwn(SWAP_CHAINS, normalizedResponderChain)) {
            return errorResponse(
              id,
              new WalletConnectError(
                'invalid_request',
                `Unsupported responder swap chain: ${String(rawResponderChain)}`,
              ),
              walletName,
            );
          }
          if (normalizedResponderChain === chain) {
            return errorResponse(
              id,
              new WalletConnectError(
                'invalid_request',
                'Responder swap chain must be different from initiator chain.',
              ),
              walletName,
            );
          }
          validatedResponderChain = normalizedResponderChain;
        } else {
          validatedResponderChain = normalizeChainName(
            existing.foreignChain && existing.foreignChain !== chain
              ? existing.foreignChain
              : (chain === 'lotus' ? 'bitcoin' : 'lotus'),
          );
          if (!Object.hasOwn(SWAP_CHAINS, validatedResponderChain)) {
            return errorResponse(
              id,
              new WalletConnectError(
                'invalid_request',
                `Unsupported responder swap chain: ${String(validatedResponderChain)}`,
              ),
              walletName,
            );
          }
        }
        const rawPlannedResponderRefund =
          params.responderRefundTimeUnix ??
          terms.responderRefundTimeUnix ??
          existing.responderRefundUnix;
        if (rawPlannedResponderRefund !== undefined) {
          validatedResponderRefundUnix = normalizeRefundTime(
            rawPlannedResponderRefund,
            'responderRefundTimeUnix',
          );
          computeSwapDeadlines({
            initiatorChain: chain,
            responderChain: validatedResponderChain,
            initiatorRefundTimeUnix: refundTimeUnix,
            responderRefundTimeUnix: validatedResponderRefundUnix,
          });
        }
      } else {
        // Responder lock: swapId MUST NOT have been used before in this wallet.
        if (existing) {
          return errorResponse(
            id,
            new WalletConnectError('invalid_request', `Swap ID "${swapId}" has already been used.`),
            walletName,
          );
        }
        if (!rawCounterparty) {
          return errorResponse(
            id,
            new WalletConnectError(
              'invalid_request',
              'Responder lock requires counterparty lock terms for on-chain verification.',
            ),
            walletName,
          );
        }
      }

      const needsLotus = chain === 'lotus' || normalizeChainName(rawCounterparty?.chain) === 'lotus';
      const wallet = needsLotus ? await loadWallet().catch(() => null) : null;
      const lotusChronik = needsLotus ? await getLotusChronik() : null;

      let verifiedCounterparty = null;
      let checkTheirLock = null;
      let clockLagSeconds;
      let counterpartyTerms = null;
      /** The refunds that are so deep in the chain that no reorg opens their lock again. */
      const finalRefunds = new Set();
      /**
       * The other swaps in which coins of the user are in a lock for this secret. It opens all of them at once. A lock
       * whose refund only the last blocks have counts too: a reorg can put the claim of the other side in its place.
       */
      const sameSecretSwaps = () => listAllSwaps({ storage })
        .filter((swap) => hasOwnLock(swap) && swap.swapId !== swapId && swap.hashLockHex === hashLockHex
          && !(swap.state === 'refunded' && finalRefunds.has(swap.refundTxid)));
      const readFinalRefunds = async () => {
        for (const { state, refundTxid, lockChain } of sameSecretSwaps()) {
          if (state !== 'refunded' || !refundTxid) continue;
          // When a server does not tell in time, the lock counts: the user reads a warning, and can still lock.
          await endsInTime(storage ?? globalThis, `${swapId} refund ${refundTxid}`, 10_000, async () => {
            const depth = lockChain === 'lotus'
              ? await readLotusTxDepth(await getLotusChronik(), refundTxid)
              : await makeForeignClient(lockChain).confirmationsOf(refundTxid);
            if (meetsHtlcConfirmationDepth(lockChain, depth)) finalRefunds.add(refundTxid);
          }).catch(() => {});
        }
      };
      await readFinalRefunds();
      const isPaidBy = (swap, lock) => swapClaims(swap).some((claim) => isSameLock(claim.counterparty, lock));
      if (!isInitiator) {
        counterpartyTerms = normalizeCounterpartyTerms(rawCounterparty);
        if (counterpartyTerms.chain === chain) {
          return errorResponse(
            id,
            new WalletConnectError('invalid_request', 'Counterparty lock must be on a different chain.'),
            walletName,
          );
        }

        // 1. Check timelock margin and compute step deadlines via SDK unconditionally.
        const deadlines = computeSwapDeadlines({
          initiatorChain: counterpartyTerms.chain,
          responderChain: chain,
          initiatorRefundTimeUnix: counterpartyTerms.refundTimeUnix,
          responderRefundTimeUnix: refundTimeUnix,
        });

        checkTheirLock = async () => {
          // 2. Recompute counterparty lock address / Lotus root and verify unspent output + depth on wallet's OWN connection.
          verifiedCounterparty = await verifyCounterpartyLockOnOwnConnection({
            counterparty: counterpartyTerms,
            expectedHashLockHex: hashLockHex,
            seed,
            swapId,
            walletNetwork,
            makeForeignClient,
            lotusChronik,
            lotusHtlcHandler,
            isFree: ({ txid, vout }) => !sameSecretSwaps().some((swap) => isPaidBy(swap, { ...counterpartyTerms, txid, vout })),
          });

          // 3. Check responderLock step deadline against the responder chain's lock clock (MTP).
          const { medianTimePast } = await readChainLockClock({
            chain: deadlines.responderLock.chain,
            makeForeignClient,
            lotusChronik,
            lotusHtlcHandler,
          });
          assertStepOpenWithSdk(deadlines.responderLock, medianTimePast, 'Responder lock');

          // 4. The deadlines take it that the clocks of both chains go together. A chain with slow blocks falls behind:
          // then the other side can have their coins back before our refund time comes, and take ours too.
          const lag = verifiedCounterparty.medianTimePast - medianTimePast;
          clockLagSeconds = refundTimeUnix + lag > deadlines.responderClaim.closesAt ? lag : undefined;
        };
        await checkTheirLock();
      }

      // Resolve wallet's own signing key for `chain`.
      const localKey = resolveWalletSigningKey(
        seed,
        chain,
        swapId,
        walletNetwork,
        terms.senderPubkeyHex,
      );
      const senderPubkeyHex = localKey.publicKeyHex;
      const recipientPubkeyHex =
        typeof terms.recipientPubkeyHex === 'string' ? terms.recipientPubkeyHex.trim().toLowerCase() : '';
      if (!recipientPubkeyHex) {
        return errorResponse(
          id,
          new WalletConnectError('invalid_request', 'terms.recipientPubkeyHex is required.'),
          walletName,
        );
      }

      const shouldBroadcast = params.broadcast !== false;
      const caip2 = caip2ForChain(chain, walletNetwork, wallet);

      let txid;
      let vout = 0;
      let lockId;
      let broadcasted = false;
      let scriptHex;
      let lockAddressOrRoot;

      const initiatorRefundTimeUnix = isInitiator
        ? refundTimeUnix
        : counterpartyTerms.refundTimeUnix;
      const responderRefundTimeUnix = isInitiator
        ? validatedResponderRefundUnix
        : refundTimeUnix;
      const initiatorChain = isInitiator ? chain : counterpartyTerms.chain;
      const responderChain = isInitiator ? validatedResponderChain : chain;
      const foreignChain =
        chain !== 'lotus'
          ? chain
          : counterpartyTerms?.chain && counterpartyTerms.chain !== 'lotus'
            ? counterpartyTerms.chain
            : responderChain && responderChain !== 'lotus'
              ? responderChain
              : existing?.foreignChain && existing.foreignChain !== 'lotus'
                ? existing.foreignChain
                : 'bitcoin';
      if (!Object.hasOwn(SWAP_CHAINS, foreignChain)) {
        return errorResponse(
          id,
          new WalletConnectError('invalid_request', `Unsupported foreign swap chain: ${String(foreignChain)}`),
          walletName,
        );
      }

      const readTheirLock = () => (isInitiator ? null : {
        chain: counterpartyTerms.chain,
        hashLockHex: counterpartyTerms.hashLockHex,
        amountAtoms: counterpartyTerms.amountAtoms.toString(),
        refundTimeUnix: counterpartyTerms.refundTimeUnix,
        senderPubkeyHex: counterpartyTerms.senderPubkeyHex,
        recipientPubkeyHex: counterpartyTerms.recipientPubkeyHex,
        txid: verifiedCounterparty?.utxo?.txid ?? counterpartyTerms.txid,
        vout: verifiedCounterparty?.utxo?.vout ?? counterpartyTerms.vout ?? 0,
      });
      let theirLock = readTheirLock();
      // What the user locked for this secret already, unless Vase knows that another lock of the other side pays for it.
      // It knows none for a swap that the user started, before they claim: the lock of this question can be the only one.
      const readLocked = () => sameSecretSwaps()
        .filter((swap) => !theirLock || swapClaims(swap).length === 0 || isPaidBy(swap, theirLock))
        .map((swap) => formatChainAtoms(swap.lockChain, swap.amountAtoms)).join(' and ');
      let feeSats; // of a lock on a foreign chain
      let agreed = null; // what the user read and said yes to
      const isStillAgreed = () => agreed !== null && readLocked() === agreed.alreadyLocked
        && !(clockLagSeconds && !agreed.clockLagSeconds) && !(feeSats > agreed.feeSats);
      // The user can have answered another question about this swap meanwhile: its secret can be public by now.
      const assertUnused = () => {
        const now = getSwapRecord(swapId, { storage });
        if (now && (!isInitiator || now.state !== 'created' || now.lockTxid)) {
          throw new WalletConnectError('invalid_request', `Swap ID "${swapId}" has already been used.`);
        }
      };
      const assertAgreed = () => {
        assertUnused();
        if (!isStillAgreed()) throw ANSWER_IS_OLD;
      };
      // The question can have been open for hours, and the other side can have their coins back by now.
      const lookAgain = async () => {
        await readFinalRefunds();
        await checkTheirLock?.();
        theirLock = readTheirLock();
        assertUnused();
      };
      /**
       * Asks the user, and makes the lock with `send`. Every question of a site has a window of its own, and windows share
       * only the ledger. So `send` calls `assertAgreed` when it saves the lock, just before the lock goes out. When another
       * answer came first, Vase looks again, and asks again when the user must know more.
       */
      const lockWhenAgreed = async (readDetails, send) => {
        for (;;) {
          while (!isStillAgreed()) {
            agreed = { alreadyLocked: readLocked(), clockLagSeconds, feeSats };
            const { alreadyLocked } = agreed;
            await requireCrossChainApproval({ ...readDetails(), ...(alreadyLocked && { alreadyLocked }), ...(clockLagSeconds && { clockLagSeconds }) });
            await lookAgain();
          }
          try {
            return await send();
          } catch (reason) {
            if (reason !== ANSWER_IS_OLD) throw reason;
          }
          await lookAgain();
        }
      };

      /** Before a lock goes out: what it needs that is in no block yet. See `takeBackLockThatNeverCame`. */
      const saveLockParents = (ids, readInputs) => endsInTime(storage ?? globalThis, `${swapId} parents`, 10_000, async () => {
        const locks = listAllSwaps({ storage });
        const lockParents = await readWaitingParents(ids, async (coin) => {
          const own = locks.find((other) => other.lockTxid === coin.txid)?.lockInputs;
          return own ? Object.keys(own) : readInputs(coin);
        });
        if (Object.keys(lockParents).length > 0) trySaveSwapState(swapId, getSwapRecord(swapId, { storage }).state, { lockParents }, { storage });
      });

      const persistLockRecord = ({
        lockTxid: recordTxid,
        lockVout: recordVout,
        lockId: recordLockId,
        lockAddressOrRoot: recordDest,
        scriptHex: recordScriptHex,
        lockInputs,
      }) => {
        savePendingSwap(
          {
            ...(existing ?? {}),
            swapId,
            role: isInitiator ? 'initiator' : 'responder',
            foreignChain,
            lockChain: chain,
            initiatorChain,
            responderChain,
            network: walletNetwork,
            walletName: getWalletName?.() || undefined,
            protocol: 'htlc',
            hashLockHex,
            amountAtoms: amountAtoms.toString(),
            senderPubkeyHex,
            recipientPubkeyHex,
            htlcAddress: chain === 'lotus' ? undefined : recordDest,
            lotusHtlcRoot: chain === 'lotus' ? recordDest : undefined,
            redeemScriptHex: recordScriptHex,
            locktime: refundTimeUnix,
            lockTxid: recordTxid,
            lockVout: recordVout,
            lockId: recordLockId,
            lockInputs,
            ...(isInitiator
              ? {
                  initiatorRefundUnix: refundTimeUnix,
                  ...(responderRefundTimeUnix !== null
                    ? { responderRefundUnix: responderRefundTimeUnix }
                    : {}),
                }
              : {
                  initiatorRefundUnix: counterpartyTerms.refundTimeUnix,
                  responderRefundUnix: refundTimeUnix,
                  counterparty: theirLock,
                }),
            ...passthrough,
            state: isInitiator ? 'initiator_locked' : 'responder_locked',
          },
          { storage },
        );
      };

      const approvalCounterparty = !isInitiator
        ? {
            verified: true,
            chain: counterpartyTerms.chain,
            asset: assetSymbolForChain(counterpartyTerms.chain),
            amountAtoms: counterpartyTerms.amountAtoms.toString(),
            amountFormatted: formatChainAtoms(counterpartyTerms.chain, counterpartyTerms.amountAtoms),
            hashLockHex: counterpartyTerms.hashLockHex,
            refundTimeUnix: counterpartyTerms.refundTimeUnix,
            confirmations: Number(verifiedCounterparty?.utxo?.confirmations ?? 0),
            lockId: verifiedCounterparty?.utxo
              ? `${verifiedCounterparty.utxo.txid}:${verifiedCounterparty.utxo.vout}`
              : counterpartyTerms.txid
                ? `${counterpartyTerms.txid}:${counterpartyTerms.vout ?? 0}`
                : '',
          }
        : params.counterpartyAmountAtoms !== undefined || terms.counterpartyAmountAtoms !== undefined
          ? {
              verified: false,
              chain: normalizeChainName(
                params.counterpartyChain ??
                  terms.counterpartyChain ??
                  params.responderChain ??
                  terms.responderChain ??
                  existing?.foreignChain ??
                  (chain === 'lotus' ? 'bitcoin' : 'lotus'),
              ),
              asset: assetSymbolForChain(
                normalizeChainName(
                  params.counterpartyChain ??
                    terms.counterpartyChain ??
                    params.responderChain ??
                    terms.responderChain ??
                    existing?.foreignChain ??
                    (chain === 'lotus' ? 'bitcoin' : 'lotus'),
                ),
              ),
              amountAtoms: String(params.counterpartyAmountAtoms ?? terms.counterpartyAmountAtoms),
              amountFormatted: formatChainAtoms(
                normalizeChainName(
                  params.counterpartyChain ??
                    terms.counterpartyChain ??
                    params.responderChain ??
                    terms.responderChain ??
                    existing?.foreignChain ??
                    (chain === 'lotus' ? 'bitcoin' : 'lotus'),
                ),
                parsePositiveAtoms(
                  params.counterpartyAmountAtoms ?? terms.counterpartyAmountAtoms,
                  'counterpartyAmountAtoms',
                ),
              ),
              hashLockHex,
              refundTimeUnix: responderRefundTimeUnix,
            }
          : null;
      /**
       * What the claim or refund (`methodName`) of a lock costs at the fees of now, for the approval: a small lock can
       * be worth less than that, and then its coins never reach the user. Null when a server does not tell in time:
       * that does not stop the lock.
       */
      const costOf = async (methodName, { chain: on, amountAtoms: amount, ...terms }) => {
        let cost = null;
        await endsInTime(storage ?? globalThis, `${swapId} cost ${methodName}`, 10_000, async () => {
          if (on === 'lotus') {
            const compiled = compileLotusHtlcContract({ ...terms, hashLockHex });
            const status = await (await getLotusChronik()).status();
            cost = lotusMoveCost({ status, compiled, methodName, refundTimeUnix: terms.refundTimeUnix, amountAtoms: amount });
          } else {
            const feeRateSatPerVbyte = await makeForeignClient(on).getFeeRate({ isUrgent: true });
            cost = foreignMoveCost({ chain: on, network: walletNetwork, txKind: methodName, amountSats: amount, feeRateSatPerVbyte });
          }
        }).catch(() => {});
        return cost && { ...cost, feeAtoms: cost.feeAtoms.toString(), feeFormatted: formatChainAtoms(on, cost.feeAtoms) };
      };
      const [refundCost, claimCost] = await Promise.all([
        costOf('refund', { chain, amountAtoms, recipientPubkeyHex, senderPubkeyHex, refundTimeUnix }),
        // The keys of a lock that is not there yet are not known: any keys give the same size.
        approvalCounterparty && costOf('claim', {
          recipientPubkeyHex: senderPubkeyHex, senderPubkeyHex: recipientPubkeyHex, refundTimeUnix,
          ...counterpartyTerms, chain: approvalCounterparty.chain, amountAtoms: approvalCounterparty.amountAtoms,
        }),
      ]);
      if (approvalCounterparty) approvalCounterparty.claimCost = claimCost;

      if (chain === 'lotus') {
        const compiled = compileLotusHtlcContract({
          recipientPubkeyHex,
          senderPubkeyHex,
          hashLockHex,
          refundTimeUnix,
        });
        lockAddressOrRoot = compiled.root;

        if (typeof lotusHtlcHandler?.createLock !== 'function' && (!wallet || typeof wallet.sendOutputs !== 'function')) {
          return errorResponse(
            id,
            new WalletConnectError('invalid_request', 'No Lotus wallet is available to fund the HTLC lock.'),
            walletName,
          );
        }

        // Lotus coins expire. The user must know it when the time of the refund comes after that.
        const safeUntil = lotusChronik ? lotusCoinSafeUntil(await readLotusTipInfo(lotusChronik)) : null;

        const readDetails = () => ({
          kind: 'lock',
          method,
          role: isInitiator ? 'initiator' : 'responder',
          swapId,
          chain,
          asset: assetSymbolForChain(chain),
          amountAtoms: amountAtoms.toString(),
          amountFormatted: formatChainAtoms(chain, amountAtoms),
          coinSafeUntilUnix: safeUntil !== null && safeUntil < refundTimeUnix ? safeUntil : null,
          refundCost,
          feeAtoms: null,
          feeFormatted: 'Network fee (wallet-computed)',
          hashLockHex,
          refundTimeUnix,
          initiatorRefundTimeUnix,
          responderRefundTimeUnix,
          lockDestination: compiled.root,
          recipientPubkeyHex,
          counterparty: approvalCounterparty,
          broadcast: shouldBroadcast,
        });

        let persistedBeforeBroadcast = false;
        const onSigned = async (signed) => {
          const signedVout = signed?.vout ?? 0;
          const lockInputs = wallet?.swapLockInputs?.(signed.txid);
          assertAgreed();
          persistLockRecord({
            lockTxid: signed.txid,
            lockVout: signedVout,
            lockId: signed.lockId ?? `${signed.txid}:${signedVout}`,
            lockAddressOrRoot: compiled.root,
            scriptHex: undefined,
            lockInputs,
          });
          persistedBeforeBroadcast = true;
          await saveLockParents(Object.keys(lockInputs ?? {}), async (coin) => {
            const send = wallet.pendingSends?.().find((row) => row.txid === coin.txid);
            if (send) return send.inputs.map((o) => `${o.txid}:${o.outIdx}`);
            return readWaitingLotusInputs(await getLotusChronik(), lotusChainDescriptorFor(walletNetwork, wallet), coin);
          });
        };

        await lockWhenAgreed(readDetails, async () => {
          if (typeof lotusHtlcHandler?.createLock === 'function') {
            const res = await lotusHtlcHandler.createLock(
              {
                swapId,
                terms: { ...terms, hashLockHex, amountAtoms: amountAtoms.toString(), refundTimeUnix },
                compiled,
                broadcast: shouldBroadcast,
                onSigned,
              },
              { seed, storage, wallet, chronik: lotusChronik },
            );
            txid = res.txid;
            vout = res.vout ?? 0;
            lockId = res.lockId ?? `${txid}:${vout}`;
            broadcasted = Boolean(res.broadcasted);
            if (!persistedBeforeBroadcast) {
              persistLockRecord({
                lockTxid: txid,
                lockVout: vout,
                lockId,
                lockAddressOrRoot: compiled.root,
                scriptHex: undefined,
              });
            }
          } else {
            const sent = await wallet.sendOutputs({
              outputs: [{ kind: 'spendable', value: amountAtoms, root: compiled.root }],
              broadcast: shouldBroadcast,
              memoLabel: `htlc:${swapId}`,
              onSigned,
            });
            txid = sent.txid;
            vout = 0;
            lockId = `${txid}:0`;
            broadcasted = Boolean(sent.broadcast);
            if (!persistedBeforeBroadcast) {
              persistLockRecord({
                lockTxid: txid,
                lockVout: vout,
                lockId,
                lockAddressOrRoot: compiled.root,
                scriptHex: undefined,
              });
            }
          }
        });
      } else {
        // Foreign Bitcoin-family chain: script comes strictly from SDK `buildBitcoinFamilyHtlcScript`.
        const htlc = deriveHtlcContract({
          chain,
          network: walletNetwork,
          hashLockHex,
          recipientPubkeyHex,
          senderPubkeyHex,
          refundTimeUnix,
        });
        scriptHex = htlc.redeemScriptHex;
        lockAddressOrRoot = htlc.address;

        // Always fetch funding UTXOs and fee rate from the wallet's OWN connection (ignore page-supplied UTXOs & fees).
        const client = makeForeignClient(chain);
        const readCoins = () => client.getFundingUtxos(localKey.address, amountAtoms);
        // A lock that another window just saved has not reached the server yet: its coins are the last choice.
        const planLock = (coins) => {
          const locked = new Set(listAllSwaps({ storage }).filter((swap) => swap.lockChain === chain).flatMap((swap) => Object.keys(swap.lockInputs ?? {})));
          const free = coins.filter((u) => !locked.has(`${u.txid}:${u.vout}`));
          const plan = (utxos) => ({ utxos, ...planHtlcLock({ chain, network: walletNetwork, utxos, amountSats: amountAtoms, feeRateSatPerVbyte }) });
          try {
            return plan(free);
          } catch {
            return plan(coins);
          }
        };
        const coins = await readCoins();
        if (!Array.isArray(coins) || coins.length === 0) {
          return errorResponse(
            id,
            new WalletConnectError(
              'invalid_request',
              `No spendable ${chain} funding UTXOs available at ${localKey.address}.`,
            ),
            walletName,
          );
        }
        const feeRateSatPerVbyte = await client.getFeeRate().catch(() => undefined);
        ({ feeSats } = planLock(coins));

        const readDetails = () => ({
          kind: 'lock',
          method,
          role: isInitiator ? 'initiator' : 'responder',
          swapId,
          chain,
          asset: assetSymbolForChain(chain),
          amountAtoms: amountAtoms.toString(),
          amountFormatted: formatChainAtoms(chain, amountAtoms),
          feeAtoms: feeSats.toString(),
          feeFormatted: formatChainAtoms(chain, feeSats),
          refundCost,
          hashLockHex,
          refundTimeUnix,
          initiatorRefundTimeUnix,
          responderRefundTimeUnix,
          lockDestination: htlc.address,
          recipientPubkeyHex,
          counterparty: approvalCounterparty,
          broadcast: shouldBroadcast,
        });

        await lockWhenAgreed(readDetails, async () => {
          // The coins of before the question can be spent by now.
          const coinsNow = await readCoins();
          const { utxos, feeSats: feeNow } = planLock(coinsNow);
          feeSats = feeNow;
          const signed = buildAndSignHtlcLockTx({
            chain,
            network: walletNetwork,
            utxos,
            htlcContract: htlc,
            amountSats: amountAtoms,
            senderSecretKey: localKey.secretKey,
            changeAddress: localKey.address,
            feeRateSatPerVbyte,
          });
          txid = signed.txid;
          vout = signed.vout ?? 0;
          lockId = `${txid}:${vout}`;
          // Persist full swap record (with txid and all terms) BEFORE broadcasting!
          assertAgreed();
          persistLockRecord({
            lockTxid: txid,
            lockVout: vout,
            lockId,
            lockAddressOrRoot,
            scriptHex,
            lockInputs: signed.lockInputs,
          });
          const isWaiting = new Set(utxos.filter((u) => !u.confirmed).map((u) => `${u.txid}:${u.vout}`));
          await saveLockParents(
            Object.keys(signed.lockInputs).filter((coin) => isWaiting.has(coin)),
            async ({ txid: parent }) => (await client.readWaitingTx(parent))?.inputs,
          );
          if (shouldBroadcast) {
            // The txid is the one we signed, whatever the server answers.
            await client.broadcastTx(signed.rawTxHex);
            broadcasted = true;
          }
        });
      }

      return successResponse(id, {
        swapId,
        chain,
        caip2,
        txid,
        lockId,
        hashLockHex,
        refundTimeUnix,
        amountAtoms: amountAtoms.toString(),
        broadcasted,
        ...(scriptHex ? { scriptHex } : {}),
      });
    }

    // -----------------------------------------------------------------------
    // 4. lotus_htlcClaim
    // -----------------------------------------------------------------------
    if (method === SDK_CROSS_CHAIN_RPC_METHODS.HTLC_CLAIM) {
      const askedId = typeof params.swapId === 'string' ? params.swapId.trim() : '';
      assertSwapId(askedId);

      const chain = normalizeChainName(params.chain ?? params.foreignChain);
      if (isUnsupportedNonUtxoChain(chain)) {
        return unsupportedChainResponse(id, chain, passthrough);
      }
      if (!Object.hasOwn(SWAP_CHAINS, chain)) {
        return errorResponse(
          id,
          new WalletConnectError('invalid_request', `Unsupported claim chain: ${String(params.chain)}`),
          walletName,
        );
      }

      const hashLockHex = normalizeHashHex(params.hashLockHex, 'hashLockHex');
      const isInitiatorClaim = params.preimageHex === undefined;
      const swapId = knownSwapId(askedId, { hashLockHex, role: isInitiatorClaim ? 'initiator' : 'responder' }, { storage });
      const existing = getSwapRecord(swapId, { storage });

      let preimageHex;
      if (isInitiatorClaim) {
        // Vase until 2.8 saved no role, and lost browser data leave no record. The secret, which comes from the
        // Recovery Code, shows whose swap it is.
        const derived = deriveSwapSecret(seed, swapId);
        if (existing ? (existing.role ?? 'initiator') !== 'initiator' : derived.hashLockHex !== hashLockHex) {
          return errorResponse(
            id,
            new WalletConnectError(
              'invalid_request',
              `Wallet does not hold an initiator secret for swap "${swapId}".`,
            ),
            walletName,
          );
        }
        if (derived.hashLockHex !== hashLockHex || (existing && existing.hashLockHex !== hashLockHex)) {
          return errorResponse(
            id,
            new WalletConnectError('invalid_request', 'hashLockHex does not match wallet secret.'),
            walletName,
          );
        }
        preimageHex = derived.preimageHex;
      } else {
        const valid = await verifyHtlcPreimage(params.preimageHex, hashLockHex);
        if (!valid) {
          return errorResponse(
            id,
            new WalletConnectError(
              'invalid_request',
              'Preimage must be exactly 32 bytes whose SHA-256 matches hashLockHex.',
            ),
            walletName,
          );
        }
        preimageHex = String(params.preimageHex).trim().replace(/^0x/i, '').toLowerCase();
      }

      // Build counterparty lock terms (the lock we are claiming) from stored record + params.
      const parsedLock = parseLockId(params.lockId);
      const rawTargetTerms =
        params.counterparty ??
        params.counterpartyTerms ??
        params.terms ??
        existing?.counterparty ??
        null;
      if (!rawTargetTerms || typeof rawTargetTerms !== 'object') {
        return errorResponse(
          id,
          new WalletConnectError(
            'invalid_request',
            'Counterparty lock terms are required to verify the lock before claiming.',
          ),
          walletName,
        );
      }
      const targetTerms = normalizeCounterpartyTerms({
        ...rawTargetTerms,
        chain,
        ...(parsedLock.txid && !rawTargetTerms.txid ? { txid: parsedLock.txid } : {}),
        ...(parsedLock.vout !== null && rawTargetTerms.vout === undefined ? { vout: parsedLock.vout } : {}),
      });

      // Resolve both legs' chains and timeouts for the SDK margin + deadline checks. Initiator claim ALWAYS uses the
      // stored initiator chain & refund timelock (NEVER page-supplied `params.initiatorRefundTimeUnix`): null without
      // one, and in a swap of Vase until 2.8, which did not check it.
      const initiatorChain = isInitiatorClaim ? normalizeChainName(existing?.initiatorChain ?? existing?.lockChain) : chain;
      const initiatorRefundTimeUnix = isInitiatorClaim
        ? (existing?.role ? (existing.initiatorRefundUnix ?? existing.locktime ?? null) : null)
        : targetTerms.refundTimeUnix;
      const responderRefundTimeUnix = isInitiatorClaim
        ? targetTerms.refundTimeUnix
        : (existing?.responderRefundUnix ?? existing?.locktime ?? null);

      // 1. Check timelock margin & step deadline via SDK, for a claim that shows the secret of the user. A user who
      //    answered has the secret of the other side, who can take our lock with it: a claim that comes late can still
      //    be in time, and none at all loses both coins.
      const step = isInitiatorClaim
        ? initiatorClaimWindow({ initiatorChain, responderChain: chain, initiatorRefundTimeUnix, responderRefundTimeUnix })
        : null;

      const wallet = chain === 'lotus' ? await loadWallet().catch(() => null) : null;
      const lotusChronik = chain === 'lotus' ? await getLotusChronik() : null;
      const savedTerms = { ...targetTerms, amountAtoms: targetTerms.amountAtoms.toString() };

      // The other side has our coins, and this Vase did not know their lock (see 1b). From here on
      // the automatic sync finishes the swap, also when it is late or the lock is spent already.
      const readSecretPublic = (swap) => isInitiatorClaim && Boolean(swap?.counterpartyClaimTxid ?? swap?.publicPreimageHex);
      let isSecretPublic = readSecretPublic(existing);
      if (isSecretPublic && !existing.counterparty) {
        resolveWalletSigningKey(seed, chain, swapId, walletNetwork, targetTerms.recipientPubkeyHex);
        const { onChain } = await inspectResponderCounterpartyLock({
          swap: { hashLockHex, counterparty: savedTerms }, walletNetwork, makeForeignClient, lotusChronik, lotusHtlcHandler,
        });
        if (onChain.spent || onChain.unspent) trySaveSwapState(swapId, existing.state, { counterparty: savedTerms }, { storage });
      }

      // 2. Recompute counterparty lock address / Lotus root and verify unspent output + depth on wallet's OWN connection.
      let waitingTxid = null;
      const verifyTheirLock = () => verifyCounterpartyLockOnOwnConnection({
        counterparty: targetTerms,
        expectedHashLockHex: hashLockHex,
        seed,
        swapId,
        walletNetwork,
        makeForeignClient,
        lotusChronik,
        lotusHtlcHandler,
        isSecretOut: isSecretPublic || !isInitiatorClaim,
        isClaim: true,
      }).catch(async (err) => {
        const terms = { ...targetTerms, network: walletNetwork };
        const locks = chain === 'lotus'
          ? [{ compiled: compileLotusHtlcContract(terms) }]
          : [false, true].map((isEarlierScript) => ({ htlc: deriveHtlcContract({ ...terms, isEarlierScript }), isEarlierScript }));
        const waiting = await findOwnWaitingSpend(locks, {
          isClaim: true, chain, lockTxid: targetTerms.txid ?? null, lockVout: targetTerms.vout ?? 0, expectedAmountAtoms: targetTerms.amountAtoms,
          expectedHashLockHex: hashLockHex, theirRefundTimeUnix: targetTerms.refundTimeUnix, lotusChronik, makeForeignClient, lotusHtlcHandler,
        }).catch(() => null);
        if (!waiting) throw err;
        waitingTxid = waiting.spendTxid;
        return { ...waiting, utxo: { txid: waiting.txid, vout: waiting.vout, valueSats: targetTerms.amountAtoms } };
      });

      let verified = await verifyTheirLock();

      // 3. Check claim step deadline against the claim chain's lock clock (MTP).
      const assertClaimOpen = () => {
        if (!isSecretPublic && !waitingTxid && step) {
          assertStepOpenWithSdk(step, verified.medianTimePast, 'Initiator claim');
        }
      };
      assertClaimOpen();
      const approveClaim = async (details) => {
        await requireCrossChainApproval(details);
        // The question can have been open for hours. A claim shows the secret, and that opens our lock: it goes out only
        // while the other side cannot take their coins back. Once the secret is public, nothing holds a claim up.
        isSecretPublic ||= readSecretPublic(getSwapRecord(swapId, { storage }));
        if (!isInitiatorClaim || isSecretPublic || waitingTxid) return;
        verified = await verifyTheirLock();
        assertClaimOpen();
      };

      // 4. Derive wallet-only payout destination, compute wallet-owned fee,
      //    require explicit user approval, then sign & broadcast claim.
      const localKey = resolveWalletSigningKey(
        seed,
        chain,
        swapId,
        walletNetwork,
        targetTerms.recipientPubkeyHex,
      );
      const shouldBroadcast = params.broadcast !== false;
      const caip2 = caip2ForChain(chain, walletNetwork, wallet);
      const readLockId = () => `${verified.utxo.txid}:${verified.utxo.vout}`;

      // Before a claim goes out, save what the automatic sync needs to finish it. A page can name a second
      // lock with the same secret: Vase keeps every one of them until it is claimed.
      // A lock with another secret is not of this swap, whatever id the page gives it: it is claimed, and the
      // swap stays as it is. Its secret in the place of the real one would stop our claim and our refund.
      let ofSwap = false;
      let claim = null;
      const saveClaimTerms = () => {
        if (!shouldBroadcast && !waitingTxid) return;
        const known = getSwapRecord(swapId, { storage }); // the user can have answered another question meanwhile
        if (known && known.hashLockHex !== hashLockHex) return;
        if (!known || (!hasOwnLock(known) && !known.counterparty)) {
          // Vase lost its data, or has a copy from before the lock. From here on it finishes the claim like any other.
          trySavePendingSwap(
            {
              ...passthrough,
              ...known,
              swapId,
              role: known?.role ?? (isInitiatorClaim ? 'initiator' : 'responder'),
              foreignChain: chain === 'lotus' ? (known?.foreignChain ?? 'bitcoin') : chain,
              network: walletNetwork,
              walletName: getWalletName?.() || undefined,
              protocol: 'htlc',
              hashLockHex,
              ...(isInitiatorClaim ? { responderRefundUnix: responderRefundTimeUnix } : { initiatorRefundUnix: initiatorRefundTimeUnix, publicPreimageHex: preimageHex }),
              claimTxid: null,
              state: isInitiatorClaim ? 'initiator_locked' : 'counterparty_claimed',
            },
            { storage },
          );
        }
        ofSwap = hasSwapRecord(swapId, { storage }); // not in a browser that keeps nothing at all
        if (!ofSwap) return;
        const { txid: cpTxid, vout: cpVout } = verified.utxo;
        const terms = { ...savedTerms, txid: cpTxid.toLowerCase(), vout: cpVout, ...(verified.isEarlierScript ? { isEarlierScript: true } : {}) };
        claim = saveTheirLock(swapId, terms, isInitiatorClaim ? {} : { publicPreimageHex: preimageHex }, { storage });
      };

      let txid;
      let broadcasted = false;
      if (chain === 'lotus') {
        if (typeof lotusHtlcHandler?.claim !== 'function' && !lotusChronik) {
          return errorResponse(
            id,
            new WalletConnectError('invalid_request', 'No Lotus Chronik connection is available to claim.'),
            walletName,
          );
        }
        // Wallet-derived payout destination ONLY (NEVER page-supplied `params.recipientAddress`).
        const { destinationRoot, destinationAddress } = resolveWalletLotusDestination(
          wallet,
          walletNetwork,
          localKey,
        );

        await approveClaim({
          kind: 'claim',
          method,
          role: isInitiatorClaim ? 'initiator' : 'responder',
          swapId,
          chain,
          asset: assetSymbolForChain(chain),
          amountAtoms: targetTerms.amountAtoms.toString(),
          amountFormatted: formatChainAtoms(chain, targetTerms.amountAtoms),
          feeAtoms: null,
          feeFormatted: 'Network fee (wallet-computed)',
          hashLockHex,
          refundTimeUnix: targetTerms.refundTimeUnix,
          initiatorRefundTimeUnix,
          responderRefundTimeUnix,
          destinationAddress,
          counterparty: {
            verified: true,
            chain,
            asset: assetSymbolForChain(chain),
            amountAtoms: targetTerms.amountAtoms.toString(),
            amountFormatted: formatChainAtoms(chain, targetTerms.amountAtoms),
            hashLockHex,
            refundTimeUnix: targetTerms.refundTimeUnix,
            confirmations: Number(verified.utxo.confirmations ?? 0),
            lockId: readLockId(),
          },
          broadcast: shouldBroadcast,
        });

        saveClaimTerms();
        if (waitingTxid) {
          // see below
        } else if (typeof lotusHtlcHandler?.claim === 'function') {
          const res = await lotusHtlcHandler.claim(
            {
              swapId,
              lockId: readLockId(),
              utxo: verified.utxo,
              compiled: verified.compiled,
              preimageHex,
              secretKey: localKey.secretKey,
              destinationRoot,
              destinationAddress,
              broadcast: shouldBroadcast,
            },
            { seed, storage, wallet, chronik: lotusChronik },
          );
          txid = res.txid;
          broadcasted = Boolean(res.broadcasted);
        } else {
          const status = verified.status ?? (await lotusChronik.status());
          const signed = buildAndSignLotusHtlcSpendTx({
            artifact: verified.compiled.artifact,
            coin: verified.utxo.coin,
            prevTxid: verified.utxo.txid,
            prevIndex: verified.utxo.vout,
            methodName: 'claim',
            preimageHex,
            secretKey: localKey.secretKey,
            destinationRoot,
            chainId: status.binding.chainId,
            feeParameters: {
              relayAtomsPerKcu: status.feeRate.atomsPerKcu,
              floorAtomsPerKcu: status.feeRate.floorAtomsPerKcu,
              dustLimitAtoms: status.dustLimitAtoms,
            },
          });
          txid = signed.txid;
          if (shouldBroadcast) {
            await broadcastClaim(() => lotusChronik.broadcastTx(signed.wire), ofSwap ? swapId : null, { storage });
            broadcasted = true;
          }
        }
      } else {
        // Wallet-derived payout address ONLY (NEVER page-supplied `params.recipientAddress`).
        const destinationAddress = localKey.address;
        const client = makeForeignClient(chain);
        const feeEstimate = await feeNow({
          client,
          takenFrom: targetTerms.refundTimeUnix,
          feeAt: (feeRateSatPerVbyte, most) => computeForeignHtlcFee({
            chain,
            network: walletNetwork,
            txKind: 'claim',
            feeRateSatPerVbyte,
            spentValueSats: verified.utxo.valueSats,
            most,
          }),
        });

        await approveClaim({
          kind: 'claim',
          method,
          role: isInitiatorClaim ? 'initiator' : 'responder',
          swapId,
          chain,
          asset: assetSymbolForChain(chain),
          amountAtoms: targetTerms.amountAtoms.toString(),
          amountFormatted: formatChainAtoms(chain, targetTerms.amountAtoms),
          feeAtoms: feeEstimate.feeSats.toString(),
          feeFormatted: formatChainAtoms(chain, feeEstimate.feeSats),
          hashLockHex,
          refundTimeUnix: targetTerms.refundTimeUnix,
          initiatorRefundTimeUnix,
          responderRefundTimeUnix,
          destinationAddress,
          counterparty: {
            verified: true,
            chain,
            asset: assetSymbolForChain(chain),
            amountAtoms: targetTerms.amountAtoms.toString(),
            amountFormatted: formatChainAtoms(chain, targetTerms.amountAtoms),
            hashLockHex,
            refundTimeUnix: targetTerms.refundTimeUnix,
            confirmations: Number(verified.utxo.confirmations ?? 0),
            lockId: readLockId(),
          },
          broadcast: shouldBroadcast,
        });

        saveClaimTerms();
        const signed = buildAndSignHtlcClaimTx({
          chain,
          network: walletNetwork,
          utxo: await client.withToken(verified.utxo),
          htlcScript: verified.htlc.redeemScript,
          preimageHex,
          recipientSecretKey: localKey.secretKey,
          destinationAddress,
          feeSats: feeEstimate.feeSats,
        });
        txid = signed.txid;
        if (shouldBroadcast && !waitingTxid) {
          await broadcastClaim(() => client.broadcastTx(signed.rawTxHex, { mayBurnToken: true }), ofSwap ? swapId : null, { storage });
          broadcasted = true;
        }
      }
      if (waitingTxid) {
        // Our claim is out already. From here on the automatic sync sees it into a block.
        txid = waitingTxid;
        broadcasted = true;
      }

      // Mark `claimed` ONLY when our claim is mined. Until then the swap stays
      // open with `pendingClaimTxid`, and the automatic sync looks after it.
      let claimConfirmedOnChain = false;
      let observedClaimTxid = txid;
      if (broadcasted) {
        const onChain = await inspectHtlcLockAndSpendOnChain({
          chain,
          lockTxid: verified.utxo.txid,
          lockVout: verified.utxo.vout,
          lotusHtlcRoot: chain === 'lotus' ? verified.compiled?.root : null,
          htlcAddress: chain === 'lotus' ? null : verified.htlc?.address,
          expectedAmountAtoms: targetTerms.amountAtoms,
          expectedHashLockHex: hashLockHex,
          theirRefundTimeUnix: targetTerms.refundTimeUnix,
          lotusChronik,
          makeForeignClient,
          lotusHtlcHandler,
        });
        if (onChain.spent && onChain.preimageHex) {
          claimConfirmedOnChain = Boolean(onChain.confirmed);
          observedClaimTxid = onChain.spendTxid ?? txid;
        }
      }

      if (ofSwap) {
        if (claimConfirmedOnChain) {
          trySaveClaim(claim, 'claimed', { claimTxid: observedClaimTxid, pendingClaimTxid: null }, { storage });
        } else if (broadcasted) {
          trySaveClaim(
            claim,
            claim.role === 'initiator' ? 'initiator_locked' : 'counterparty_claimed',
            { pendingClaimTxid: txid },
            { storage },
          );
        }
      }

      return successResponse(id, {
        swapId,
        chain,
        caip2,
        txid,
        lockId: readLockId(),
        hashLockHex,
        broadcasted,
      });
    }

    // -----------------------------------------------------------------------
    // 5. lotus_htlcRefund
    // -----------------------------------------------------------------------
    if (method === SDK_CROSS_CHAIN_RPC_METHODS.HTLC_REFUND) {
      const askedId = typeof params.swapId === 'string' ? params.swapId.trim() : '';
      assertSwapId(askedId);
      const swapId = knownSwapId(askedId, { hashLockHex: String(params.terms?.hashLockHex ?? '').toLowerCase(), lockId: params.lockId }, { storage });

      const chain = normalizeChainName(params.chain ?? params.foreignChain);
      if (isUnsupportedNonUtxoChain(chain)) {
        return unsupportedChainResponse(id, chain, passthrough);
      }
      if (!Object.hasOwn(SWAP_CHAINS, chain)) {
        return errorResponse(
          id,
          new WalletConnectError('invalid_request', `Unsupported refund chain: ${String(params.chain)}`),
          walletName,
        );
      }

      const existing = getSwapRecord(swapId, { storage });
      const wallet = chain === 'lotus' ? await loadWallet().catch(() => null) : null;
      const lotusChronik = chain === 'lotus' ? await getLotusChronik() : null;
      const shouldBroadcast = params.broadcast !== false;

      const prepared = await prepareHtlcRefund({
        swapId,
        chain,
        params,
        existing,
        seed,
        wallet,
        walletNetwork,
        makeForeignClient,
        lotusChronik,
        lotusHtlcHandler,
      });

      await requireCrossChainApproval({
        kind: 'refund',
        method,
        role: existing?.role ?? 'initiator',
        swapId,
        chain,
        asset: assetSymbolForChain(chain),
        amountAtoms: prepared.amountAtoms.toString(),
        amountFormatted: formatChainAtoms(chain, prepared.amountAtoms),
        feeAtoms: prepared.feeAtoms !== null ? prepared.feeAtoms.toString() : null,
        feeFormatted:
          prepared.feeAtoms !== null
            ? formatChainAtoms(chain, prepared.feeAtoms)
            : 'Network fee (wallet-computed)',
        hashLockHex: prepared.hashLockHex,
        refundTimeUnix: prepared.refundTimeUnix,
        initiatorRefundTimeUnix: existing?.initiatorRefundUnix ?? null,
        responderRefundTimeUnix: existing?.responderRefundUnix ?? null,
        destinationAddress: prepared.destinationAddress,
        lockDestination: prepared.lockDestination,
        counterparty: existing?.counterparty
          ? {
              verified: true,
              chain: existing.counterparty.chain,
              asset: assetSymbolForChain(existing.counterparty.chain),
              amountAtoms: String(existing.counterparty.amountAtoms),
              amountFormatted: formatChainAtoms(existing.counterparty.chain, existing.counterparty.amountAtoms),
              hashLockHex: existing.counterparty.hashLockHex,
              refundTimeUnix: existing.counterparty.refundTimeUnix,
            }
          : null,
        broadcast: shouldBroadcast,
      });

      const refundResult = await executeHtlcRefund(prepared, {
        shouldBroadcast,
        seed,
        storage,
        wallet,
        walletNetwork,
        existing,
        passthrough,
        lotusChronik,
        lotusHtlcHandler,
        makeForeignClient,
      });

      return successResponse(id, refundResult);
    }

    // -----------------------------------------------------------------------
    // 6. lotus_htlcGetStatus
    // -----------------------------------------------------------------------
    if (method === SDK_CROSS_CHAIN_RPC_METHODS.HTLC_GET_STATUS) {
      const askedId = typeof params.swapId === 'string' ? params.swapId.trim() : '';
      const swapId = askedId && knownSwapId(askedId, { lockId: params.lockId }, { storage });
      const swap = swapId ? getSwapRecord(swapId, { storage }) : null;
      const rawChain = params.chain ?? swap?.lockChain ?? swap?.foreignChain ?? '';
      const chain = normalizeChainName(rawChain);
      if (chain && isUnsupportedNonUtxoChain(chain)) {
        return unsupportedChainResponse(id, chain, passthrough);
      }
      if (!Object.hasOwn(SWAP_CHAINS, chain)) {
        return errorResponse(
          id,
          new WalletConnectError('invalid_request', `Unsupported status chain: ${String(rawChain)}`),
          walletName,
        );
      }

      const wallet = chain === 'lotus' ? await loadWallet().catch(() => null) : null;
      const lotusChronik = chain === 'lotus' ? await getLotusChronik() : null;
      const caip2 = caip2ForChain(chain, walletNetwork, wallet);
      const paramLock = parseLockId(params.lockId);
      // The page can ask for any lock of the other side by its id.
      const theirs = swapClaims(swap ?? {}).find(
        ({ moreLock, counterparty: { chain: c, txid: t, vout: v } }) => moreLock && c === chain && t === paramLock.txid && (v ?? 0) === (paramLock.vout ?? 0),
      )?.counterparty;
      const counterparty = theirs ?? swap?.counterparty;
      const isOwnLock = Boolean(
        swap && !theirs && hasOwnLock(swap) &&
          (swap.lockChain === chain || (!swap.lockChain && swap.foreignChain === chain)),
      );
      const isCounterpartyLock = Boolean(
        swap && !isOwnLock && counterparty && normalizeChainName(counterparty.chain) === chain,
      );
      const savedLock = isOwnLock
        ? parseLockId(swap.lockId)
        : isCounterpartyLock
          ? parseLockId(counterparty.lockId)
          : { txid: null, vout: null };
      const savedTxid = isOwnLock
        ? (savedLock.txid ?? swap.lockTxid ?? null)
        : isCounterpartyLock
          ? (savedLock.txid ?? counterparty.txid ?? null)
          : null;
      const savedVout = isOwnLock
        ? (savedLock.vout ?? swap.lockVout ?? 0)
        : isCounterpartyLock
          ? (savedLock.vout ?? counterparty.vout ?? 0)
          : 0;
      const paramLockMismatchesSaved = Boolean(
        paramLock.txid &&
          savedTxid &&
          (paramLock.txid !== savedTxid || (paramLock.vout ?? 0) !== savedVout),
      );
      // Never mutate the wallet's saved swap record from a caller-supplied lockId
      // that does not match the swap's recorded lock outpoint, or before a lock exists.
      const canMutateSwap = Boolean(
        swap &&
          !theirs && // the automatic sync looks after the others
          swap.state !== 'created' &&
          !paramLockMismatchesSaved &&
          (isOwnLock ? Boolean(swap.lotusHtlcRoot || swap.htlcAddress) : isCounterpartyLock),
      );
      const lockTxid = paramLock.txid ?? savedTxid;
      const lockVout = paramLock.txid ? (paramLock.vout ?? 0) : savedVout;
      const lockId = params.lockId ?? (lockTxid ? `${lockTxid}:${lockVout}` : '');
      const expectedHashLockHex = swap?.hashLockHex ?? params.hashLockHex ?? null;
      const expectedAmountAtoms = isOwnLock
        ? swap.amountAtoms
        : isCounterpartyLock
          ? counterparty.amountAtoms
          : undefined;
      const theirRefundTimeUnix = isCounterpartyLock ? counterparty.refundTimeUnix : undefined;
      const ownRefundTimeUnix = isOwnLock
        ? (swap.role === 'responder'
            ? (swap.responderRefundUnix ?? swap.locktime)
            : (swap.initiatorRefundUnix ?? swap.locktime))
        : null;

      let state = 'none';
      let confirmations = 0;
      let spendConfirmed = false; // `claimed` and `refunded` can still be undone until the spend is in a block
      let txid = lockTxid ?? undefined;
      let claimTxid = swap?.claimTxid;
      let refundTxid = swap?.refundTxid;
      let revealedPreimageHex;

      if (chain === 'lotus') {
        let root = null;
        if (isOwnLock) {
          root = swap.lotusHtlcRoot ?? null;
        } else if (isCounterpartyLock) {
          try {
            const cpNorm = normalizeCounterpartyTerms(counterparty);
            root = compileLotusHtlcContract({
              recipientPubkeyHex: cpNorm.recipientPubkeyHex,
              senderPubkeyHex: cpNorm.senderPubkeyHex,
              hashLockHex: cpNorm.hashLockHex,
              refundTimeUnix: cpNorm.refundTimeUnix,
            }).root;
          } catch {
            root = params.lotusHtlcRoot ?? null;
          }
        } else {
          root = params.lotusHtlcRoot ?? null;
        }
        if (root && lotusChronik) {
          // Check spends first (including mempool `unconfirmedSpend`) so a
          // claim in the mempool is never masked as "open" by confirmed-only
          // `/outputs` lookup, while strictly verifying root + amount.
          const spend = await watchLotusHtlcSpend({
            chronik: lotusChronik,
            root,
            txid: lockTxid,
            vout: lockVout,
            expectedHashLockHex,
            expectedAmountAtoms,
            theirRefundTimeUnix,
          });
          if (spend.spent) {
            spendConfirmed = spend.confirmed === true;
            if (spend.preimageHex) {
              state = 'claimed';
              claimTxid = spend.spendTxid ?? claimTxid;
              revealedPreimageHex = spend.preimageHex;
              if (canMutateSwap) {
                if (isOwnLock) {
                  // The other side was paid. That says nothing about us.
                  if (swap.state !== 'claimed') {
                    const isResponder = swap.role === 'responder';
                    updateSwapState(
                      swapId,
                      isResponder ? 'counterparty_claimed' : 'initiator_locked',
                      { counterpartyClaimTxid: claimTxid, publicPreimageHex: spend.preimageHex },
                      { storage },
                    );
                  }
                } else if (swap.role === 'responder') {
                  if (spend.confirmed === true) {
                    // With this claim saved, a swap that is not `claimed` waits for our own lock.
                    if (swap.state !== 'claimed' && swap.claimTxid !== claimTxid) updateSwapState(swapId, 'claimed', { claimTxid, pendingClaimTxid: null }, { storage });
                  } else if (swap.state !== 'claimed') {
                    updateSwapState(swapId, 'counterparty_claimed', { pendingClaimTxid: claimTxid }, { storage });
                  }
                } else if (swap.state !== 'claimed' && spend.confirmed === true) {
                  updateSwapState(swapId, 'claimed', { claimTxid }, { storage });
                }
              }
            } else {
              if (spend.spendTxRead !== true) {
                throw new WalletConnectError(
                  'preimage_unavailable',
                  `Unable to read Lotus spending transaction (${spend.spendTxid ?? 'unknown tx'}) for lock status.`,
                );
              }
              const tip = await readLotusTipInfo(lotusChronik);
              if (isOwnLock && Number.isSafeInteger(ownRefundTimeUnix) && tip.medianTimePast < ownRefundTimeUnix) {
                throw new WalletConnectError(
                  'preimage_unavailable',
                  `Lotus lock was spent before refund timelock ${ownRefundTimeUnix} without a readable secret.`,
                );
              }
              state = 'refunded';
              refundTxid = spend.spendTxid ?? refundTxid;
              if (
                canMutateSwap &&
                isOwnLock &&
                spend.confirmed === true &&
                swap.state !== 'refunded' &&
                (!Number.isSafeInteger(ownRefundTimeUnix) || tip.medianTimePast >= ownRefundTimeUnix)
              ) {
                updateSwapState(swapId, 'refunded', { refundTxid }, { storage });
              }
            }
          } else {
            const inspected = await inspectLotusHtlcLock({
              chronik: lotusChronik,
              root,
              expectedAmountAtoms,
              txid: lockTxid,
              vout: lockTxid ? lockVout : null,
            });
            if (inspected.found && inspected.utxo) {
              txid = inspected.utxo.txid;
              confirmations = inspected.utxo.confirmations;
              state =
                Number.isSafeInteger(ownRefundTimeUnix ?? swap?.locktime) &&
                inspected.medianTimePast >= (ownRefundTimeUnix ?? swap?.locktime)
                  ? 'expired'
                  : 'open';
              // If a reorg made a previously claimed/refunded lock unspent again,
              // revert the stored swap state back to refundable.
              if (canMutateSwap && isOwnLock && (swap.state === 'refunded' || swap.state === 'claimed')) {
                const refundableState = swap.role === 'responder' ? 'responder_locked' : 'initiator_locked';
                updateSwapState(swapId, refundableState, { refundTxid: null, ...(swap.role === 'responder' ? { claimTxid: null } : {}) }, { storage });
              }
            }
          }
        } else if (swap) {
          state = swap.state === 'claimed' ? 'claimed' : swap.state === 'refunded' ? 'refunded' : 'open';
          spendConfirmed = state !== 'open';
        }
      } else {
        let address = null;
        if (isOwnLock) {
          address = swap.htlcAddress ?? null;
        } else if (isCounterpartyLock) {
          try {
            const cpNorm = normalizeCounterpartyTerms(counterparty);
            address = deriveHtlcContract({
              isEarlierScript: counterparty.isEarlierScript,
              chain,
              network: walletNetwork,
              hashLockHex: cpNorm.hashLockHex,
              recipientPubkeyHex: cpNorm.recipientPubkeyHex,
              senderPubkeyHex: cpNorm.senderPubkeyHex,
              refundTimeUnix: cpNorm.refundTimeUnix,
            }).address;
          } catch {
            address = params.address ?? null;
          }
        } else {
          address = params.address ?? null;
        }
        const client = makeForeignClient(chain);
        let lockMedianTimePast = 0;
        if (address) {
          const lockCheck = await client.watchHtlcLock({
            address,
            expectedAmountSats: expectedAmountAtoms,
            txid: lockTxid,
            vout: lockTxid ? lockVout : null,
            includeTipInfo: true,
          });
          lockMedianTimePast = Number(lockCheck.medianTimePast ?? 0);
          if (lockCheck.funded && lockCheck.utxo) {
            txid = lockCheck.utxo.txid;
            confirmations = Number(lockCheck.utxo.confirmations ?? 0);
            state =
              Number.isSafeInteger(ownRefundTimeUnix ?? swap?.locktime) &&
              lockCheck.medianTimePast >= (ownRefundTimeUnix ?? swap?.locktime)
                ? 'expired'
                : 'open';
            if (canMutateSwap && isOwnLock && (swap.state === 'refunded' || swap.state === 'claimed')) {
              const refundableState = swap.role === 'responder' ? 'responder_locked' : 'initiator_locked';
              updateSwapState(swapId, refundableState, { refundTxid: null, ...(swap.role === 'responder' ? { claimTxid: null } : {}) }, { storage });
            }
          }
        }
        if (state === 'none' && lockTxid) {
          const spend = await client.watchHtlcSpend({
            txid: lockTxid,
            vout: lockVout,
            address,
            expectedAmountSats: expectedAmountAtoms,
            expectedHashLockHex,
            theirRefundTimeUnix,
          });
          if (spend.spent) {
            spendConfirmed = spend.confirmed === true;
            if (spend.preimageHex) {
              state = 'claimed';
              claimTxid = spend.spendTxid ?? claimTxid;
              revealedPreimageHex = spend.preimageHex;
              if (canMutateSwap) {
                if (isOwnLock) {
                  // The other side was paid. That says nothing about us.
                  if (swap.state !== 'claimed') {
                    const isResponder = swap.role === 'responder';
                    updateSwapState(
                      swapId,
                      isResponder ? 'counterparty_claimed' : 'initiator_locked',
                      { counterpartyClaimTxid: claimTxid, publicPreimageHex: spend.preimageHex },
                      { storage },
                    );
                  }
                } else if (swap.role === 'responder') {
                  if (spend.confirmed === true) {
                    // With this claim saved, a swap that is not `claimed` waits for our own lock.
                    if (swap.state !== 'claimed' && swap.claimTxid !== claimTxid) updateSwapState(swapId, 'claimed', { claimTxid, pendingClaimTxid: null }, { storage });
                  } else if (swap.state !== 'claimed') {
                    updateSwapState(swapId, 'counterparty_claimed', { pendingClaimTxid: claimTxid }, { storage });
                  }
                } else if (swap.state !== 'claimed' && spend.confirmed === true) {
                  updateSwapState(swapId, 'claimed', { claimTxid }, { storage });
                }
              }
            } else {
              if (spend.spendTxRead !== true) {
                throw new WalletConnectError(
                  'preimage_unavailable',
                  `Unable to read ${chain} spending transaction (${spend.spendTxid ?? 'unknown tx'}) for lock status.`,
                );
              }
              const mtp =
                lockMedianTimePast > 0
                  ? lockMedianTimePast
                  : Number((await client.getTipInfo()).medianTimePast ?? 0);
              if (isOwnLock && Number.isSafeInteger(ownRefundTimeUnix) && mtp < ownRefundTimeUnix) {
                throw new WalletConnectError(
                  'preimage_unavailable',
                  `${chain} lock was spent before refund timelock ${ownRefundTimeUnix} without a readable secret.`,
                );
              }
              state = 'refunded';
              refundTxid = spend.spendTxid ?? refundTxid;
              if (
                canMutateSwap &&
                isOwnLock &&
                spend.confirmed === true &&
                swap.state !== 'refunded' &&
                (!Number.isSafeInteger(ownRefundTimeUnix) || mtp >= ownRefundTimeUnix)
              ) {
                updateSwapState(swapId, 'refunded', { refundTxid }, { storage });
              }
            }
          }
        }
      }

      return successResponse(id, {
        swapId,
        chain,
        caip2,
        lockId,
        state,
        confirmations,
        spendConfirmed,
        ...(txid ? { txid } : {}),
        ...(claimTxid ? { claimTxid } : {}),
        ...(refundTxid ? { refundTxid } : {}),
        ...(revealedPreimageHex ? { revealedPreimageHex } : {}),
      });
    }

    // -----------------------------------------------------------------------
    // 7. lotus_adaptor* (SDK method names: lotus_adaptorPreparePoint, PreSign, Complete)
    // -----------------------------------------------------------------------
    if (
      method === SDK_CROSS_CHAIN_RPC_METHODS.ADAPTOR_PREPARE_POINT ||
      method === SDK_CROSS_CHAIN_RPC_METHODS.ADAPTOR_PRE_SIGN ||
      method === SDK_CROSS_CHAIN_RPC_METHODS.ADAPTOR_COMPLETE
    ) {
      const chain = normalizeChainName(params.chain ?? 'bitcoin');
      if (isUnsupportedNonUtxoChain(chain)) {
        return unsupportedChainResponse(id, chain, passthrough);
      }
      if (!Object.hasOwn(SWAP_CHAINS, chain)) {
        return errorResponse(
          id,
          new WalletConnectError('invalid_request', `Unsupported adaptor chain: ${String(params.chain)}`),
          walletName,
        );
      }
      if (typeof adaptorHandler === 'function') {
        if (
          method === SDK_CROSS_CHAIN_RPC_METHODS.ADAPTOR_PRE_SIGN ||
          method === SDK_CROSS_CHAIN_RPC_METHODS.ADAPTOR_COMPLETE
        ) {
          await requireCrossChainApproval({
            kind: 'adaptor',
            method,
            role: 'initiator',
            swapId: typeof params.swapId === 'string' ? params.swapId : '',
            chain,
            asset: assetSymbolForChain(chain),
            amountAtoms: params.amountAtoms !== undefined ? String(params.amountAtoms) : '0',
            amountFormatted:
              params.amountAtoms !== undefined
                ? formatChainAtoms(chain, parsePositiveAtoms(params.amountAtoms, 'amountAtoms'))
                : assetSymbolForChain(chain),
            feeAtoms: null,
            feeFormatted: 'Network fee (wallet-computed)',
            hashLockHex: '',
            refundTimeUnix: null,
            broadcast: params.broadcast !== false,
          });
        }
        const result = await adaptorHandler(method, params, { seed, storage, walletNetwork });
        return successResponse(id, result);
      }
      return errorResponse(
        id,
        new WalletConnectError(
          'unsupported_method',
          `Adaptor method "${method}" is unavailable; use the HTLC swap methods.`,
        ),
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

export { listAllSwaps };
