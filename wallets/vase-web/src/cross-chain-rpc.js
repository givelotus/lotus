// `browser-connect/1` RPC handler for cross-chain atomic swaps (L2 redesign).
//
// Owner decisions & design invariants:
// 1. A Vase user ONLY EVER locks first (initiator). Answering / locking second
//    (responder) is removed; any site asking Vase to lock second gets a plain
//    English refusal. Pre-update records from released Vase (2.8.11 and older)
//    are left stored untouched, show one plain notice, and are never finished,
//    claimed, refunded, converted, or synced.
// 2. One hash H is one swap with one lock of the user. Secrets come from this
//    device's sealed unused list (`swap-parcel.js`), are removed and read back
//    before signing LOCK, and are good once.
// 3. At lock time, Vase signs LOCK and all fixed-fee REFUND steps at once,
//    saves the parcel, reads it back to verify persistence, and only then
//    broadcasts LOCK. The user's own lock is found via `lockInputs[0]`.
// 4. While Vase is open, `syncOpenSwaps` runs the portable key-free sender
//    (`swap-sender.js`) and the live reveal gate (`evaluateInitiatorRevealGate`).
//    When the gate says yes, Vase signs fixed-fee CLAIM steps, saves them with
//    read-back before showing the secret, and broadcasts automatically without
//    a second approval. Once the secret is public, a claim is never held back,
//    and every counterparty lock joined across devices is watched and claimed.
// 5. All four foreign chains (Bitcoin, Bitcoin Cash, eCash, Dogecoin) query at
//    least two independent public servers (`createQuorumForeignChainClient`).
//    When servers disagree or one is silent, Vase waits, tells the user, and
//    retries automatically — refusing nobody for good.

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { ChronikClient } from '@givelotus/chronik-client';
import {
  BROWSER_CONNECT_PROTOCOL,
  CROSS_CHAIN_RPC_METHODS as SDK_CROSS_CHAIN_RPC_METHODS,
  HTLC_CHAIN_DEPTHS,
  HTLC_HASH_ALGORITHM,
  LOTUS_MAINNET_CAIP2,
  LOTUS_REGTEST_CAIP2,
  LOTUS_TESTNET_CAIP2,
  MIN_CLTV_TIMESTAMP_UNIX,
  WalletConnectError,
  declinedError,
  errorResponse,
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
  lotusKeyhashAddressOfSecret,
} from '@givelotus/nakamoto/lotus';
import {
  SWAP_CHAINS,
  SWAP_ID_RE,
  assertSafeSwapTimelocks,
  assertSwapId,
  deriveForeignSwapKey,
  isSwapOpen,
  listAllSwaps,
} from './cross-chain-swap.js';
import { claimsUntil, formatUtc, swapPair } from './open-swaps.js';
import { foreignEndpoints, resolveConfiguredForeignEndpoints } from './foreign-endpoints.js';
import {
  FOREIGN_UTXO_CHAINS,
  buildAndSignHtlcLockTx,
  compileLotusHtlcContract,
  createForeignChainClient,
  createQuorumForeignChainClient,
  deriveHtlcContract,
  findClaimableCoins,
  findLotusCoinSpend,
  inspectLotusHtlcLock,
  lotusLockClient,
  lotusCoinSafeUntil,
  planHtlcLock,
  readLotusTipInfo,
  watchLotusHtlcSpend,
  COINBASE_MATURITY,
} from './cross-chain-utxo.js';
import {
  CONTESTED_STEP_BLOCKS,
  REPLACING_CHAINS,
  UNCONFIRMED_SWAP_POLICY,
  computeFixedForeignFeeSteps,
  refundStepBlocks,
} from './swap-policy.js';
import {
  claimStepKey,
  computeLotusFixedSteps,
  consumeUnusedSecret,
  feeSteps,
  findParcel,
  findPreUpdateSwap,
  isSameLock,
  isSameLockTerms,
  listParcels,
  loadActiveSecret,
  lockCoinKey,
  noteParcel,
  parcelTheirLocks,
  peekUnusedSecret,
  prepareUnusedSecret,
  saveActiveSecret,
  saveParcel,
  signClaimLadder,
  signRefundLadder,
  takeBackLostLock,
  withParcelLock,
} from './swap-parcel.js';
import { TOO_LATE, assertInTime, createSwapSender, hadTransaction, isTransientOrQuorumError, sendTx, sendingKey, showUntilMs } from './swap-sender.js';

export { resolveConfiguredForeignEndpoints };
export { listAllSwaps };

const PRE_UPDATE_SWAP_REFUSAL =
  'This swap was started in an older version of Vase, and Vase does not finish it anymore. Its details are still saved in this browser; recover any coins in it by hand with your Recovery Code in Vase 2.8.11 or earlier.';

export const CROSS_CHAIN_UNSUPPORTED_CODE = -32601;
export const CROSS_CHAIN_UNSUPPORTED_ERROR = 'CROSS_CHAIN_UNSUPPORTED';

export const CROSS_CHAIN_RPC_METHODS = Object.freeze(
  Object.values(SDK_CROSS_CHAIN_RPC_METHODS),
);

const CROSS_CHAIN_METHOD_SET = new Set(CROSS_CHAIN_RPC_METHODS);
const UNSUPPORTED_NON_UTXO_CHAINS = new Set([
  'evm', 'ethereum', 'eth', 'base', 'arbitrum', 'optimism', 'polygon', 'usdc', 'usdt', 'solana', 'sol',
]);
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const SOLANA_ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const HEX_32_RE = /^[0-9a-fA-F]{64}$/;
/** A key as the lock of a swap needs it: compressed, or for Lotus also its x alone. */
const isLockPubkey = (chain, hex) => (chain === 'lotus' ? /^(0[23])?[0-9a-f]{64}$/ : /^0[23][0-9a-f]{64}$/).test(hex);
const DECIMAL_INT_RE = /^[0-9]+$/;
const LOCK_ID_RE = /^([0-9a-fA-F]{64}):(\d+)$/;

/** In-flight guard so two concurrent lock requests for the same hash cannot race. */
const inFlightHashes = new Set();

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

const LOTUS_CHAIN_DESCRIPTORS = Object.freeze({
  mainnet: LOTUS_MAINNET_DESC,
  testnet: LOTUS_TESTNET,
  regtest: LOTUS_REGTEST,
});

const CHAIN_ASSET_META = Object.freeze({
  lotus: Object.freeze({ symbol: 'XPI', decimals: 6, unit: 'atoms' }),
  bitcoin: Object.freeze({ symbol: 'BTC', decimals: 8, unit: 'sats' }),
  bitcoincash: Object.freeze({ symbol: 'BCH', decimals: 8, unit: 'sats' }),
  ecash: Object.freeze({ symbol: 'XEC', decimals: 2, unit: 'sats' }),
  dogecoin: Object.freeze({ symbol: 'DOGE', decimals: 8, unit: 'koinu' }),
});

function formatChainAtoms(chain, atoms) {
  const meta = CHAIN_ASSET_META[chain] ?? { symbol: String(chain || '').toUpperCase(), decimals: 8 };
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
  return typeof request?.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(request.id) ? request.id : '';
}

function extractParams(request) {
  if (request?.params && typeof request.params === 'object' && !Array.isArray(request.params)) return request.params;
  if (Array.isArray(request?.params) && request.params[0] && typeof request.params[0] === 'object') return request.params[0];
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
    if (typeof wallet?.chain?.caip2 === 'string' && wallet.chain.caip2) return wallet.chain.caip2;
    if (walletNetwork === 'regtest') return LOTUS_REGTEST_CAIP2;
    if (walletNetwork === 'testnet') return LOTUS_TESTNET_CAIP2;
    return LOTUS_MAINNET_CAIP2;
  }
  return FOREIGN_CAIP2_MAP[chain]?.[walletNetwork] ?? '';
}

function parseLockId(lockId) {
  if (typeof lockId !== 'string') return { txid: null, vout: null };
  const m = LOCK_ID_RE.exec(lockId.trim());
  return m ? { txid: m[1].toLowerCase(), vout: Number(m[2]) } : { txid: null, vout: null };
}

function parsePositiveAtoms(value, label) {
  if (typeof value === 'bigint') {
    if (value <= 0n) throw new WalletConnectError('invalid_request', `${label} must be positive.`);
    return value;
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return BigInt(value);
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
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < MIN_CLTV_TIMESTAMP_UNIX || value > 0xffffffff) {
    throw new WalletConnectError(
      'invalid_request',
      `${label} must be a Unix timestamp in [${MIN_CLTV_TIMESTAMP_UNIX}, 4294967295].`,
    );
  }
  return value;
}

function normalizeLockInputs(raw) {
  if (Array.isArray(raw)) {
    return raw
      .filter((item) => item && typeof item.txid === 'string' && HEX_32_RE.test(item.txid))
      .map((item) => ({
        txid: item.txid.toLowerCase(),
        vout: Number.isInteger(item.vout) ? item.vout : 0,
        ...(item.valueAtoms !== undefined ? { valueAtoms: String(item.valueAtoms) } : {}),
      }));
  }
  if (raw && typeof raw === 'object') {
    const out = [];
    for (const [key, value] of Object.entries(raw)) {
      const m = LOCK_ID_RE.exec(key);
      if (!m) continue;
      out.push({ txid: m[1].toLowerCase(), vout: Number(m[2]), valueAtoms: String(value) });
    }
    return out;
  }
  return [];
}

function pubkeyMatches(chain, expectedHex, key) {
  if (typeof expectedHex !== 'string' || !expectedHex.trim()) return false;
  const clean = expectedHex.trim().toLowerCase();
  if (clean === key.publicKeyHex) return true;
  if (chain === 'lotus' && clean === key.xOnlyPubkeyHex) return true;
  return false;
}

function resolveWalletSigningKey(seed, chain, swapId, walletNetwork, expectedPubkeyHex) {
  const defaultKey = deriveForeignSwapKey(seed, chain, 'default-account', walletNetwork);
  if (expectedPubkeyHex === undefined || expectedPubkeyHex === null || expectedPubkeyHex === '') {
    return defaultKey;
  }
  if (pubkeyMatches(chain, expectedPubkeyHex, defaultKey)) return defaultKey;
  if (typeof swapId === 'string' && swapId.trim()) {
    const swapKey = deriveForeignSwapKey(seed, chain, swapId, walletNetwork);
    if (pubkeyMatches(chain, expectedPubkeyHex, swapKey)) return swapKey;
  }
  throw new WalletConnectError('invalid_request', `Public key on ${chain} does not belong to this wallet.`);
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

/** Where the XPI of the user go: always an address of the wallet, never the key of a swap, which no screen shows. */
function resolveWalletLotusDestination(wallet, walletNetwork) {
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
  throw new Error('Vase could not open the Lotus wallet, so it does not know where your XPI go. Vase tries again.');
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
  const amountAtoms = parsePositiveAtoms(raw.amountAtoms ?? raw.amountSats ?? raw.valueAtoms, 'counterparty.amountAtoms');
  const refundTimeUnix = normalizeRefundTime(raw.refundTimeUnix ?? raw.locktime, 'counterparty.refundTimeUnix');
  const senderPubkeyHex = typeof raw.senderPubkeyHex === 'string' ? raw.senderPubkeyHex.trim().toLowerCase() : '';
  const recipientPubkeyHex = typeof raw.recipientPubkeyHex === 'string' ? raw.recipientPubkeyHex.trim().toLowerCase() : '';
  if (!senderPubkeyHex || !recipientPubkeyHex) {
    throw new WalletConnectError('invalid_request', 'Counterparty terms must include senderPubkeyHex and recipientPubkeyHex.');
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
    ...(txid && vout !== null ? { txid, vout } : {}),
  };
}

/** Until when whoever has the keys of this swap has to open Vase, and what happens after that. '' when no time counts. */
function openBefore(swap, nowUnix) {
  if (swap.claimDeepAtMs) return '';
  const isOut = Boolean(swap.secretShownAtMs);
  const openRefunds = parcelTheirLocks(swap)
    .filter((lock) => !lock.spentDeepAtMs && Number.isSafeInteger(lock.refundTimeUnix))
    .map((lock) => lock.refundTimeUnix);
  const end = isOut
    ? (openRefunds.length > 0 ? Math.min(...openRefunds) : swap.theirRefundUnix)
    : claimsUntil(swap);
  if (!Number.isSafeInteger(end) || end <= nowUnix) return '';
  return ` before ${formatUtc(end)}. After that ${isOut ? 'the other side can take back its coins' : 'you get your own coins back instead of the swap'}`;
}

/** What the user has to open for a swap that this page cannot finish: its keys are in another wallet, or its coins on another network. */
function swapNeedsAnother(swap, seed, walletNetwork, nowUnix) {
  const until = openBefore(swap, nowUnix);
  if (swap.network && swap.network !== walletNetwork) {
    return {
      code: 'other_network',
      message: `You have an open swap on the ${swap.network} network. Vase cannot finish it from here. Open that network and keep it open${until}.`,
    };
  }
  const chain = swap.ownChain;
  const key = swap.ownSenderPubkeyHex;
  const isOurs =
    !key ||
    !Object.hasOwn(SWAP_CHAINS, chain) ||
    ['default-account', swap.swapId].filter(Boolean).some((id) =>
      pubkeyMatches(chain, key, deriveForeignSwapKey(seed, chain, id, walletNetwork)),
    );
  if (!isOurs) {
    const where = swap.walletName ? `in your wallet "${swap.walletName}"` : 'in another wallet of yours';
    return {
      code: 'other_wallet',
      message: `You have an open swap ${where}. Vase cannot finish it from here. Open that wallet and keep it open${until}.`,
    };
  }
  return null;
}

/** Build a foreign-chain client that uses >= 2 independent servers whenever configured. */
function buildForeignClient({ chain, walletNetwork, endpoints, fetchImpl, createClient = createForeignChainClient, pace, isFresh = false }) {
  const urls = foreignEndpoints(endpoints, chain, walletNetwork);
  if (urls.length >= 2) {
    return createQuorumForeignChainClient({
      chain,
      network: walletNetwork,
      endpoints: urls,
      fetchImpl,
      createSingleClient: createClient,
      pace,
      isFresh,
    });
  }
  return createClient({
    chain,
    network: walletNetwork,
    endpoint: urls[0],
    fetchImpl,
    pace,
    isFresh,
  });
}

/** How long a chain needs to take a lock and to bury it deep enough. */
const secondsUntilDeep = (chain) => (HTLC_CHAIN_DEPTHS[chain].confirmations + 1) * HTLC_CHAIN_DEPTHS[chain].blockIntervalSeconds;

/** With a public secret one server that answers is enough to know the height, by which the fee of the claim goes up. */
const withAnyServer = (client) => client.anyServer ?? client;

/** Create the chain adapter interface expected by `swap-sender.js` for Lotus or any foreign UTXO chain. */
function createChainAdapter({ chain, getLotusChronik, makeForeignClient, lotusHtlcHandler }) {
  if (chain === 'lotus') {
    return {
      async getTipInfo() {
        if (typeof lotusHtlcHandler?.getTipInfo === 'function') return lotusHtlcHandler.getTipInfo();
        const chronik = await getLotusChronik();
        if (!chronik) throw new Error('No Lotus Chronik server is available.');
        return readLotusTipInfo(chronik);
      },
      async findCoinSpend({ txid, vout, root, expectedLockRoot, expectedAmountAtoms }) {
        const chronik = await getLotusChronik();
        if (!chronik) throw new Error('No Lotus Chronik server is available.');
        return findLotusCoinSpend(chronik, { txid, vout, root, expectedLockRoot, expectedAmountAtoms });
      },
      async watchOutpointSpend({ txid, vout, root, expectedAmountAtoms, expectedHashLockHex }) {
        const chronik = await getLotusChronik();
        if (!chronik) throw new Error('No Lotus Chronik server is available.');
        return watchLotusHtlcSpend({
          chronik,
          root,
          txid,
          vout,
          expectedHashLockHex,
          expectedAmountAtoms,
        });
      },
      async inspectLock({ root, expectedAmountAtoms, txid, vout }) {
        const chronik = await getLotusChronik();
        if (!chronik) throw new Error('No Lotus Chronik server is available.');
        if (typeof lotusHtlcHandler?.inspectLock === 'function') {
          return lotusHtlcHandler.inspectLock({ root, expectedAmountAtoms, txid, vout });
        }
        return inspectLotusHtlcLock({ chronik, root, expectedAmountAtoms, txid, vout });
      },
      async broadcastTx(rawTxHex, { beforeSend } = {}) {
        const chronik = await getLotusChronik();
        if (!chronik) throw Object.assign(new Error('No Lotus Chronik server is available.'), { hadTransaction: false });
        beforeSend?.();
        const res = await sendTx(() => chronik.broadcastTx(hexToBytes(rawTxHex)));
        return { txid: res?.txid ?? '' };
      },
    };
  }

  const client = makeForeignClient(chain);
  return {
    getTipInfo: ({ anyServer = false } = {}) => (anyServer ? withAnyServer(client) : client).getTipInfo(),
    findCoinSpend: (args) => client.findCoinSpend(args),
    listUnspent: client.listUnspent,
    watchOutpointSpend: ({ txid, vout, address, expectedAmountAtoms, expectedHashLockHex }) =>
      client.watchOutpointSpend({
        txid,
        vout,
        address,
        expectedAmountSats: expectedAmountAtoms,
        expectedHashLockHex,
      }),
    inspectLock: async ({ address, expectedAmountAtoms, txid, vout }) => {
      const check = await client.watchHtlcLock({
        address,
        expectedAmountSats: expectedAmountAtoms,
        txid,
        vout,
        includeTipInfo: true,
      });
      return { found: check.funded, utxo: check.utxo, tipHeight: check.tipHeight, medianTimePast: check.medianTimePast };
    },
    broadcastTx: (rawTxHex, opts) => client.broadcastTx(rawTxHex, opts),
  };
}

/**
 * The claim of their lock, found by the address of the lock, for a device that does not know which coin it is: another
 * device of the user claimed it. That coin is in no list of unspent coins any more, and its claim shows the secret and
 * has to go up in fee. Null when no server shows a claim.
 */
async function findTheirLockClaim({ theirTerms, walletNetwork, getLotusChronik, makeForeignClient }) {
  const { chain, amountAtoms, hashLockHex } = theirTerms;
  if (chain === 'lotus') {
    const chronik = await getLotusChronik();
    const spend = await watchLotusHtlcSpend({ chronik, root: compileLotusHtlcContract(theirTerms).root, expectedHashLockHex: hashLockHex, expectedAmountAtoms: amountAtoms }).catch(() => null);
    return spend?.preimageHex ? spend : null;
  }
  const { address } = deriveHtlcContract({ ...theirTerms, network: walletNetwork });
  const client = makeForeignClient(chain);
  const lock = { address, expectedAmountSats: amountAtoms, expectedHashLockHex: hashLockHex };
  const [spend] = await (client.findClaims ? client.findClaims(lock) : client.watchHtlcSpend(lock).then((one) => [one])).catch(() => []);
  return spend?.preimageHex ? spend : null;
}

/**
 * The ONE reveal gate for an initiator (Design part 5).
 * Decides strictly from the live chain AT THIS MOMENT — never from saved facts:
 *   1. Exact recomputed script/root and exact amount (at any output index, among
 *      any number of dust outputs sent by strangers — item A3a).
 *   2. Unspent and spendable now (not immature coinbase).
 *   3. Confirmed deeply enough (`meetsHtlcConfirmationDepth`).
 *   4. Enough time before `effectiveTB = min(TB, lotusCoinSafeUntil)` measured
 *      by the WORSE clock for the user: `max(chainB_MTP, nowUnix)`.
 *      `cutoffSeconds` is that time: another one only for swaps of before the update, which had their own.
 * The answer is good until `sendUntilMs` of this computer's clock: whoever sends the claim looks at it again, because the
 * computer can sleep in between. `mayBeOut`: nobody knows whether a server has the secret. Then only the refund time of
 * the other side counts.
 * With a public secret nothing of this counts: `unsureCoins` are all coins that can be their lock, see
 * `findClaimableCoins`, or null when it is sure which one it is.
 */
export async function evaluateInitiatorRevealGate({
  parcel,
  theirTerms,
  seed,
  walletNetwork = 'mainnet',
  getLotusChronik,
  makeForeignClient,
  lotusHtlcHandler = null,
  hintOutpoint = null,
  ignoreGateBecauseSecretPublic = false,
  mayBeOut = false,
  cutoffSeconds: cutoff = UNCONFIRMED_SWAP_POLICY.secretRevealCutoffSeconds,
  now = Date.now,
}) {
  const hashLockHex = parcel.hashLockHex.toLowerCase();
  if (theirTerms.hashLockHex.toLowerCase() !== hashLockHex) {
    return { ok: false, reason: 'Counterparty hash does not match this swap.' };
  }
  const claimKey = resolveWalletSigningKey(
    seed,
    theirTerms.chain,
    parcel.swapId,
    walletNetwork,
    theirTerms.recipientPubkeyHex,
  );
  const amountAtoms = parsePositiveAtoms(theirTerms.amountAtoms, 'counterparty.amountAtoms');
  const refundTimeUnix = normalizeRefundTime(theirTerms.refundTimeUnix, 'counterparty.refundTimeUnix');
  const primaryNamed = !parcel.theirTerms || isSameLockTerms(theirTerms, parcel.theirTerms) ? parcel.theirLockOutpoint : null;
  const findCoins = (client, address) => findClaimableCoins(client, {
    address, expectedAmountSats: amountAtoms, expectedHashLockHex: hashLockHex, named: [hintOutpoint, primaryNamed],
  });
  const askedAtMs = now();
  const nowUnix = Math.floor(askedAtMs / 1000);

  const isGoodLotus = (utxo, tip) => {
    if (Number(utxo.blocksUntilSpendable ?? 0) > 0) return false;
    if (!meetsHtlcConfirmationDepth('lotus', Number(utxo.confirmations ?? 0), { finalized: Boolean(utxo.finalized) })) {
      return false;
    }
    const coinSafe = utxo.expiryHeight !== undefined ? lotusCoinSafeUntil(tip, utxo.expiryHeight) : null;
    if (coinSafe !== null && coinSafe < refundTimeUnix) return false;
    const effectiveTB = coinSafe !== null ? Math.min(refundTimeUnix, coinSafe) : refundTimeUnix;
    const worseClock = Math.max(Number(tip?.medianTimePast ?? 0), nowUnix);
    return effectiveTB - worseClock >= cutoff;
  };

  if (theirTerms.chain === 'lotus') {
    const compiled = compileLotusHtlcContract({
      recipientPubkeyHex: theirTerms.recipientPubkeyHex,
      senderPubkeyHex: theirTerms.senderPubkeyHex,
      hashLockHex,
      refundTimeUnix,
    });
    const chronik = await getLotusChronik();
    if (!chronik && typeof lotusHtlcHandler?.inspectLock !== 'function') {
      return { ok: false, reason: 'Lotus server is unavailable; waiting to check their lock.' };
    }
    const query = {
      root: compiled.root,
      expectedAmountAtoms: amountAtoms,
      txid: hintOutpoint?.txid ?? null,
      vout: hintOutpoint?.txid ? (hintOutpoint.vout ?? 0) : null,
      isGood: isGoodLotus,
    };
    const inspectLock = lotusHtlcHandler?.inspectLock?.bind(lotusHtlcHandler) ?? ((args) => inspectLotusHtlcLock({ chronik, ...args }));
    const isOut = ignoreGateBecauseSecretPublic || mayBeOut;
    const inspected = await inspectLock(isOut ? { ...query, isGood: () => true } : query);
    const found = isOut ? await findCoins(lotusLockClient({ chronik, root: compiled.root, inspectLock })) : { coins: [inspected?.utxo], isSure: true };
    const [utxo] = found.coins;
    if (!utxo) {
      return { ok: false, reason: `Counterparty Lotus lock of ${formatChainAtoms('lotus', amountAtoms)} was not found unspent.` };
    }
    let sendUntilMs = ignoreGateBecauseSecretPublic ? Infinity : showUntilMs({ refundUnix: refundTimeUnix, medianTimePast: inspected.medianTimePast, askedAtMs });
    if (!isOut) {
      if (Number(utxo.blocksUntilSpendable ?? 0) > 0) {
        return { ok: false, reason: `Counterparty Lotus coin is immature (${utxo.blocksUntilSpendable} blocks left).` };
      }
      if (!meetsHtlcConfirmationDepth('lotus', Number(utxo.confirmations ?? 0), { finalized: Boolean(utxo.finalized) })) {
        return { ok: false, reason: `Counterparty Lotus lock has ${utxo.confirmations ?? 0} confirmations (waiting for required depth).` };
      }
      const coinSafe = utxo.expiryHeight !== undefined ? lotusCoinSafeUntil(inspected, utxo.expiryHeight) : null;
      if (coinSafe !== null && coinSafe < refundTimeUnix) {
        return { ok: false, reason: 'Counterparty Lotus coin expires before the swap refund deadline.' };
      }
      const effectiveTB = coinSafe !== null ? Math.min(refundTimeUnix, coinSafe) : refundTimeUnix;
      sendUntilMs = showUntilMs({ refundUnix: effectiveTB, cutoffSeconds: cutoff, medianTimePast: inspected.medianTimePast, askedAtMs });
    }
    if (now() > sendUntilMs) return { ok: false, reason: TOO_LATE };
    return {
      ok: true,
      sendUntilMs,
      chain: 'lotus',
      claimKey,
      compiled,
      utxo,
      unsureCoins: found.isSure ? null : found.coins,
      status: inspected.status,
      tipHeight: inspected.tipHeight,
      medianTimePast: inspected.medianTimePast,
    };
  }

  // Foreign UTXO chain (BTC / BCH / XEC / DOGE)
  const client = makeForeignClient(theirTerms.chain);
  const htlc = deriveHtlcContract({
    chain: theirTerms.chain,
    network: walletNetwork,
    hashLockHex,
    recipientPubkeyHex: theirTerms.recipientPubkeyHex,
    senderPubkeyHex: theirTerms.senderPubkeyHex,
    refundTimeUnix,
  });

  if (ignoreGateBecauseSecretPublic || mayBeOut) {
    try {
      const { coins, isSure } = await findCoins(client, htlc.address);
      if (coins.length > 0) {
        const tip = await withAnyServer(client).getTipInfo().catch(() => null); // without the height the fee waits, and the claim does not
        const withTokens = await Promise.all(coins.map((coin) => client.withToken(coin)));
        const sendUntilMs = ignoreGateBecauseSecretPublic
          ? Infinity
          : showUntilMs({ refundUnix: refundTimeUnix, medianTimePast: tip?.minMedianTimePast ?? tip?.medianTimePast, askedAtMs });
        if (now() > sendUntilMs) return { ok: false, reason: TOO_LATE };
        return {
          ok: true, sendUntilMs, chain: theirTerms.chain, claimKey, htlc, utxo: withTokens[0], unsureCoins: isSure ? null : withTokens,
          tipHeight: tip?.height ?? null, agreedHeight: tip?.agreedHeight, medianTimePast: tip?.medianTimePast ?? 0,
        };
      }
    } catch (err) {
      return { ok: false, reason: err?.message ?? String(err), isQuorumWait: isTransientOrQuorumError(err), error: err };
    }
    return { ok: false, reason: `Counterparty ${theirTerms.chain} lock of ${formatChainAtoms(theirTerms.chain, amountAtoms)} was not found.` };
  }

  const isGoodForeign = async (utxo) => {
    if (!meetsHtlcConfirmationDepth(theirTerms.chain, Number(utxo.confirmations ?? 0))) return false;
    try {
      const blocksLeft = await client.blocksUntilSpendable(utxo.txid, Number(utxo.confirmations ?? 0));
      if (blocksLeft > 0) return false;
    } catch {
      return false;
    }
    return true;
  };

  let lockCheck;
  try {
    lockCheck = await client.watchHtlcLock({
      address: htlc.address,
      expectedAmountSats: amountAtoms,
      txid: hintOutpoint?.txid ?? null,
      vout: hintOutpoint?.txid ? (hintOutpoint.vout ?? 0) : null,
      includeTipInfo: true,
      isGood: isGoodForeign,
    });
  } catch (err) {
    return {
      ok: false,
      reason: err?.message ?? String(err),
      isQuorumWait: isTransientOrQuorumError(err),
      error: err,
    };
  }

  if (!lockCheck.utxo) {
    return {
      ok: false,
      reason: `Counterparty ${theirTerms.chain} lock of ${formatChainAtoms(theirTerms.chain, amountAtoms)} was not found unspent.`,
    };
  }

  const utxo = await client.withToken(lockCheck.utxo);
  const blocksLeft = await client.blocksUntilSpendable(utxo.txid, Number(utxo.confirmations ?? 0));
  if (blocksLeft > 0) {
    return { ok: false, reason: `Counterparty ${theirTerms.chain} coin is immature (${blocksLeft} blocks left).` };
  }
  if (!meetsHtlcConfirmationDepth(theirTerms.chain, Number(utxo.confirmations ?? 0))) {
    return { ok: false, reason: `Counterparty ${theirTerms.chain} lock has ${utxo.confirmations ?? 0} confirmations (waiting for required depth).` };
  }
  const sendUntilMs = showUntilMs({ refundUnix: refundTimeUnix, cutoffSeconds: cutoff, medianTimePast: lockCheck.medianTimePast, askedAtMs });
  if (now() > sendUntilMs) return { ok: false, reason: TOO_LATE };

  return {
    ok: true,
    sendUntilMs,
    chain: theirTerms.chain,
    claimKey,
    htlc,
    utxo,
    tipHeight: lockCheck.tipHeight,
    medianTimePast: lockCheck.medianTimePast,
  };
}

/**
 * Sign the fixed-fee CLAIM ladder for a v2 parcel, save it to the parcel with
 * read-back verification BEFORE broadcasting (so the secret is never shown
 * without a saved claim), and immediately offer it via `sender.offerLadder`.
 * With a public secret, and while nobody is sure which coin their lock is, the claims of all of them are offered and
 * none is saved: a saved one would end the search for the right coin.
 */
async function signSaveAndOfferV2Claim({
  parcel,
  theirTerms,
  gate,
  preimageHex,
  wallet,
  walletNetwork,
  storage,
  sender,
  broadcast = true,
  now = Date.now,
}) {
  const { claimKey } = gate;
  let destinationAddress = claimKey.address;
  let destinationRoot = null;
  if (theirTerms.chain === 'lotus') {
    const dest = resolveWalletLotusDestination(wallet, walletNetwork);
    destinationAddress = dest.destinationAddress;
    destinationRoot = dest.destinationRoot;
  }

  const sign = (utxo) => signClaimLadder({
    chain: theirTerms.chain,
    network: walletNetwork,
    utxo,
    htlcScript: gate.htlc?.redeemScript,
    compiled: gate.compiled,
    status: gate.status,
    preimageHex,
    secretKey: claimKey.secretKey,
    destinationAddress,
    destinationRoot,
    savedLotusFees: parcel.lotusClaimFees ?? null,
  });
  if (gate.unsureCoins && preimageHex) {
    const termLock = {
      chain: theirTerms.chain,
      hashLockHex: theirTerms.hashLockHex,
      amountAtoms: String(theirTerms.amountAtoms),
      refundTimeUnix: theirTerms.refundTimeUnix,
      senderPubkeyHex: theirTerms.senderPubkeyHex,
      recipientPubkeyHex: theirTerms.recipientPubkeyHex,
      address: gate.htlc?.address ?? null,
      root: gate.compiled?.root ?? null,
    };
    noteParcel(parcel.hashLockHex, withParcelLock(parcel, termLock), { storage });
    const ladders = gate.unsureCoins.map((coin) => ({ coin, txs: sign(coin).txs }));
    const offered = !broadcast ? null : await sender.offerEveryClaim({
      key: `${parcel.hashLockHex}:claim`, chain: theirTerms.chain, ladders, tipHeight: gate.tipHeight, agreedHeight: gate.agreedHeight, sendUntilMs: gate.sendUntilMs,
    });
    if (offered?.acceptedTxid) noteParcel(parcel.hashLockHex, { secretShownAtMs: now() }, { storage });
    return { parcel: findParcel({ hashLockHex: parcel.hashLockHex }, { storage }) ?? parcel, offered, txid: offered?.acceptedTxid ?? ladders[0].txs[0]?.txid };
  }

  // Claims for this very coin that are saved already stay the only ones, except when the coin has a token: they can be
  // from a moment in which no server showed it, and a claim that does not sign the token too is never taken.
  const mayLackToken = Boolean(preimageHex && gate.utxo.tokenPrefix);
  const utxoVout = Number(gate.utxo.vout ?? 0);
  const savedTxs = mayLackToken
    ? []
    : (parcel.claimTxs ?? []).filter(
        (tx) => tx.lockTxid === gate.utxo.txid && (tx.lockVout === undefined || Number(tx.lockVout) === utxoVout),
      );
  const { txs: claimTxs, lotusFees } = savedTxs.length > 0 ? { txs: savedTxs, lotusFees: parcel.lotusClaimFees } : sign(gate.utxo);
  if (claimTxs.length === 0) {
    throw new WalletConnectError('invalid_request', 'Counterparty lock value is too small to cover the minimum network fee.');
  }

  const normalizedTerms = {
    chain: theirTerms.chain,
    hashLockHex: theirTerms.hashLockHex,
    amountAtoms: String(theirTerms.amountAtoms),
    refundTimeUnix: theirTerms.refundTimeUnix,
    senderPubkeyHex: theirTerms.senderPubkeyHex,
    recipientPubkeyHex: theirTerms.recipientPubkeyHex,
  };
  const lockEntry = {
    ...normalizedTerms,
    txid: gate.utxo.txid,
    vout: utxoVout,
    isSure: !gate.unsureCoins,
    address: gate.htlc?.address ?? null,
    root: gate.compiled?.root ?? null,
    claimPayoutAddress: destinationAddress,
    lotusClaimFees: lotusFees,
  };
  const withAddedLock = withParcelLock(parcel, lockEntry);

  const isPrimaryTerms = !parcel.theirTerms || isSameLockTerms(normalizedTerms, parcel.theirTerms);

  // A secret that is public cannot wait for storage that is full: keep it in memory while Vase is open.
  const save = gate.sendUntilMs === Infinity
    ? (facts) => noteParcel(parcel.hashLockHex, facts, { storage }) ?? facts
    : (facts) => saveParcel(facts, { storage, verifyReadBack: true });
  const saved = save({
    ...withAddedLock,
    theirTerms: parcel.theirTerms ?? normalizedTerms,
    theirChain: parcel.theirChain ?? theirTerms.chain,
    theirAmountAtoms: parcel.theirAmountAtoms ?? String(theirTerms.amountAtoms),
    theirRefundUnix: parcel.theirRefundUnix ?? theirTerms.refundTimeUnix,
    ...(isPrimaryTerms
      ? {
          theirLockOutpoint: { txid: gate.utxo.txid, vout: utxoVout },
          isTheirLockSure: !gate.unsureCoins,
          theirLockAddress: parcel.theirLockAddress ?? (gate.htlc?.address ?? null),
          theirLockRoot: parcel.theirLockRoot ?? (gate.compiled?.root ?? null),
          claimPayoutAddress: parcel.claimPayoutAddress ?? destinationAddress,
          lotusClaimFees: parcel.lotusClaimFees ?? lotusFees,
        }
      : {}),
    claimDeepAtMs: null,
    claimTxs,
  });

  let offered = null;
  if (broadcast) {
    const noteLeft = (left) => {
      if (hadTransaction(left) && !saved.secretLeftAtMs) noteParcel(parcel.hashLockHex, { secretLeftAtMs: now() }, { storage });
    };
    // Before it is sent: the tab can close while a server has the secret and no answer came yet.
    const steps = feeSteps({ storage });
    assertInTime(gate.sendUntilMs, now); // or it is noted that the secret may be out, and nothing was sent
    steps.set(sendingKey(parcel.hashLockHex), { sentAtMs: now() });
    offered = await sender.offerLadder({
      key: claimStepKey(parcel.hashLockHex, gate.utxo),
      chain: theirTerms.chain,
      txs: claimTxs,
      tipHeight: gate.tipHeight,
      agreedHeight: gate.agreedHeight ?? null,
      stepUpBlocks: CONTESTED_STEP_BLOCKS,
      mayBurnToken: true,
      sendUntilMs: gate.sendUntilMs,
    }).catch((err) => {
      noteLeft(err);
      steps.delete(sendingKey(parcel.hashLockHex));
      throw err;
    });
    if (!offered.acceptedTxid) noteLeft(offered);
    if (offered.acceptedTxid) noteParcel(parcel.hashLockHex, { secretShownAtMs: now() }, { storage });
    steps.delete(sendingKey(parcel.hashLockHex));
  }
  return { parcel: findParcel({ hashLockHex: parcel.hashLockHex }, { storage }) ?? saved, offered, txid: offered?.acceptedTxid ?? claimTxs[0].txid };
}

/**
 * Automatic background swap sync while Vase is open and unlocked (item A3b).
 * Runs `swap-sender.js` + `evaluateInitiatorRevealGate` on all open v2 parcels.
 * Pre-update records from older Vase versions are never modified, claimed, or refunded.
 */
export async function syncOpenSwaps({
  seed,
  storage,
  network = 'mainnet',
  getWallet,
  lotusChronik: configuredLotusChronik = null,
  endpoints = resolveConfiguredForeignEndpoints(),
  fetchImpl,
  createClient = createForeignChainClient,
  lotusHtlcHandler = null,
  onlyPair = null,
  pace,
  now = Date.now,
} = {}) {
  const walletNetwork = normalizeWalletNetwork(network) ?? 'mainnet';
  const refunded = [];
  const claimed = [];
  const errors = [];

  if (!(seed instanceof Uint8Array) || seed.byteLength !== 32) {
    return { refunded, claimed, errors };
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
  const getLotusChronik = async () => {
    if (configuredLotusChronik) return configuredLotusChronik;
    const w = await loadWallet().catch(() => null);
    return resolveLotusChronik({ wallet: w, lotusChronik: null, fetchImpl });
  };
  const clientCache = new Map();
  const makeForeignClient = (chain) => {
    if (!clientCache.has(chain)) {
      clientCache.set(chain, buildForeignClient({ chain, walletNetwork, endpoints, fetchImpl, createClient, pace }));
    }
    return clientCache.get(chain);
  };
  const adapterCache = new Map();
  const getAdapter = (chain) => {
    if (!adapterCache.has(chain)) {
      adapterCache.set(chain, createChainAdapter({ chain, getLotusChronik, makeForeignClient, lotusHtlcHandler }));
    }
    return adapterCache.get(chain);
  };

  const sender = createSwapSender({
    getAdapter,
    now,
    steps: feeSteps({ storage }),
    async onLockTxidChanged(parcel, newTxid, newVout) {
      // Own lock txid changed (e.g. Dogecoin legacy txid malleability): re-sign
      // the fixed-fee REFUND ladder spending the real mined outpoint!
      if (parcel.actualLockTxid === newTxid && (parcel.actualLockVout ?? 0) === newVout) return parcel;
      const ownKey = resolveWalletSigningKey(seed, parcel.ownChain, parcel.swapId, walletNetwork, parcel.ownSenderPubkeyHex);
      let newRefunds;
      if (parcel.ownChain === 'lotus') {
        const chronik = await getLotusChronik();
        const tip = await readLotusTipInfo(chronik);
        const wallet = await loadWallet().catch(() => null);
        const dest = resolveWalletLotusDestination(wallet, walletNetwork);
        const compiled = compileLotusHtlcContract({
          recipientPubkeyHex: parcel.ownRecipientPubkeyHex,
          senderPubkeyHex: parcel.ownSenderPubkeyHex,
          hashLockHex: parcel.hashLockHex,
          refundTimeUnix: parcel.ownRefundUnix,
        });
        newRefunds = signRefundLadder({
          chain: 'lotus',
          network: walletNetwork,
          lockTxid: newTxid,
          lockVout: newVout,
          amountAtoms: parcel.ownAmountAtoms,
          refundTimeUnix: parcel.ownRefundUnix,
          compiled,
          status: tip.status,
          secretKey: ownKey.secretKey,
          destinationRoot: dest.destinationRoot,
          savedLotusFees: parcel.lotusRefundFees ?? null,
        });
      } else {
        const htlc = deriveHtlcContract({
          chain: parcel.ownChain,
          network: walletNetwork,
          hashLockHex: parcel.hashLockHex,
          recipientPubkeyHex: parcel.ownRecipientPubkeyHex,
          senderPubkeyHex: parcel.ownSenderPubkeyHex,
          refundTimeUnix: parcel.ownRefundUnix,
        });
        const client = makeForeignClient(parcel.ownChain);
        const utxoWithToken = await client.withToken({ txid: newTxid, vout: newVout, valueSats: String(parcel.ownAmountAtoms) });
        newRefunds = signRefundLadder({
          chain: parcel.ownChain,
          network: walletNetwork,
          lockTxid: newTxid,
          lockVout: newVout,
          amountAtoms: parcel.ownAmountAtoms,
          refundTimeUnix: parcel.ownRefundUnix,
          htlcScript: htlc.redeemScript,
          secretKey: ownKey.secretKey,
          destinationAddress: ownKey.address,
          tokenPrefix: utxoWithToken.tokenPrefix,
        });
      }
      // Full storage holds no refund back either: the next look finds the new id again.
      return noteParcel(parcel.hashLockHex, { actualLockTxid: newTxid, actualLockVout: newVout, refundTxs: newRefunds.txs }, { storage });
    },
    takeBackLock(parcel, { coins, waitingTxid, tipHeight }) {
      const { ownChain: chain } = parcel;
      const { secretKey, address } = resolveWalletSigningKey(seed, chain, parcel.swapId, walletNetwork, parcel.ownSenderPubkeyHex);
      return takeBackLostLock({
        key: `${parcel.hashLockHex}:takeBack`, chain, network: walletNetwork, lockTxid: parcel.lockTxid, coins, amountAtoms: parcel.ownAmountAtoms,
        waitingTxid, secretKey, address, getWallet: loadWallet, sender, tipHeight, stepUpBlocks: refundStepBlocks(chain, false),
      });
    },
    async onParcelSettled(parcel) {
      noteParcel(parcel.hashLockHex, { settledAtMs: now() }, { storage });
    },
    async onSecretShown(parcel) {
      noteParcel(parcel.hashLockHex, { secretShownAtMs: now() }, { storage });
    },
    async onOwnLockSeen(parcel) {
      noteParcel(parcel.hashLockHex, { ownLockSeenAtMs: now() }, { storage });
    },
    async onClaimDeep(parcel) {
      noteParcel(parcel.hashLockHex, { claimDeepAtMs: now() }, { storage });
    },
    async onTheirLockSettled(parcel, lock, { spentDeepAtMs, claimedDeep }) {
      const latest = findParcel({ hashLockHex: parcel.hashLockHex }, { storage }) ?? parcel;
      noteParcel(parcel.hashLockHex, withParcelLock(latest, { ...lock, spentDeepAtMs, claimedDeep }), { storage });
    },
    async onLockCoinGone(parcel, isGone) {
      noteParcel(parcel.hashLockHex, { lockCoinGone: { isGone, atMs: now() } }, { storage });
    },
  });

  /** The transaction that shows the secret can be replaced before a block has it, and the user has to claim all the same. */
  const keepPublicSecret = (parcel, preimageHex) => {
    if (!parcel.secretShownAtMs) noteParcel(parcel.hashLockHex, { secretShownAtMs: now() }, { storage });
    try {
      if (!loadActiveSecret({ seed, storage, hashLockHex: parcel.hashLockHex })) saveActiveSecret({ seed, storage, hashLockHex: parcel.hashLockHex, preimageHex });
    } catch (err) {
      console.error('[vase] could not save a secret that is public:', err); // full storage holds no claim back
    }
  };

  const parcels = listParcels({ storage }).filter((p) => {
    if (!isSwapOpen(p)) return false;
    if (onlyPair && swapPair(p) !== onlyPair) return false;
    return true;
  });

  const needsAnother = (swap) => swapNeedsAnother(swap, seed, walletNetwork, Math.floor(now() / 1000));
  for (const rawParcel of parcels) {
    const other = needsAnother(rawParcel);
    if (other) {
      errors.push({ swapId: rawParcel.swapId, hashLockHex: rawParcel.hashLockHex, chain: rawParcel.ownChain, action: 'open', message: other.message });
      continue;
    }

    let parcel = rawParcel;
    try {
      const tick = await sender.tickParcel(parcel);
      parcel = findParcel({ hashLockHex: parcel.hashLockHex }, { storage }) ?? parcel;

      if (tick.refundOffered?.acceptedTxid) {
        refunded.push({ swapId: parcel.swapId, hashLockHex: parcel.hashLockHex, chain: parcel.ownChain, txid: tick.refundOffered.acceptedTxid });
      }
      if (tick.takenBackTxid) {
        refunded.push({ swapId: parcel.swapId, hashLockHex: parcel.hashLockHex, chain: parcel.ownChain, txid: tick.takenBackTxid });
      }
      for (const c of tick.claimsOffered) {
        claimed.push({ swapId: parcel.swapId, hashLockHex: parcel.hashLockHex, chain: c.chain, txid: c.txid });
      }
      for (const e of tick.errors) {
        errors.push({
          swapId: parcel.swapId,
          chain: e.chain,
          action: e.action,
          isQuorumWait: Boolean(e.error?.isQuorumWait),
          message: e.message,
        });
      }

      // Automatic initiator claim (item A3b): check every counterparty lock that is not already on its way or confirmed spent.
      if (!tick.settled && tick.theirLockResults.length > 0) {
        let secretToUse = tick.observedPreimageHex || loadActiveSecret({ seed, storage, hashLockHex: parcel.hashLockHex });
        let isSecretOut = tick.secretIsOut;
        const findClaimFor = async (lockTerms) => {
          if (!lockTerms?.senderPubkeyHex || !lockTerms?.recipientPubkeyHex || !lockTerms?.amountAtoms || !lockTerms?.refundTimeUnix) return false;
          const claim = await findTheirLockClaim({ theirTerms: lockTerms, walletNetwork, getLotusChronik, makeForeignClient });
          if (claim) {
            secretToUse = claim.preimageHex;
            isSecretOut = true;
          }
          return Boolean(claim);
        };

        for (const ls of tick.theirLockResults) {
          const lock = ls.lock;
          const isOnItsWay = Boolean(ls.offered?.acceptedTxid && (lock.isSure || ls.offered.confirmed));
          if (isOnItsWay || ls.isGone || ls.notOnChain) continue;
          if (!lock.senderPubkeyHex || !lock.recipientPubkeyHex || !lock.amountAtoms || !lock.refundTimeUnix) continue;

          parcel = findParcel({ hashLockHex: parcel.hashLockHex }, { storage }) ?? parcel;
          const hasAnySignedForLock = Boolean(lock.txid && parcel.claimTxs?.some((tx) => tx.lockTxid === lock.txid));
          if (!secretToUse && (isSecretOut || !hasAnySignedForLock)) await findClaimFor(lock);
          if (!secretToUse && !hasAnySignedForLock) continue;

          const askGate = () => evaluateInitiatorRevealGate({
            parcel,
            theirTerms: lock,
            seed,
            walletNetwork,
            getLotusChronik,
            makeForeignClient,
            lotusHtlcHandler,
            hintOutpoint: lock.txid ? { txid: lock.txid, vout: lock.vout ?? 0 } : null,
            ignoreGateBecauseSecretPublic: isSecretOut,
            mayBeOut: !isSecretOut && Boolean(parcel.secretLeftAtMs),
            now,
          });
          let gate = await askGate();
          // No lock to claim can mean that a claim of the user has it already, from a browser profile that this one is an
          // older copy of. Then the secret is public, and only this Vase is left to raise the fee.
          if (!gate.ok && !isSecretOut && await findClaimFor(lock)) gate = await askGate();
          if (isSecretOut && secretToUse) keepPublicSecret(parcel, secretToUse);
          const isSigned = parcel.claimTxs?.some(
            (tx) => tx.lockTxid === gate.utxo?.txid && (tx.lockVout === undefined || Number(tx.lockVout) === Number(gate.utxo?.vout ?? 0)),
          );
          if (gate.ok && (secretToUse || isSigned)) {
            const wallet = lock.chain === 'lotus' ? await loadWallet().catch(() => null) : null;
            const res = await signSaveAndOfferV2Claim({
              parcel,
              theirTerms: lock,
              gate,
              preimageHex: secretToUse,
              wallet,
              walletNetwork,
              storage,
              sender,
              now,
            });
            parcel = res.parcel ?? parcel;
            if (res.offered?.acceptedTxid) {
              claimed.push({ swapId: parcel.swapId, hashLockHex: parcel.hashLockHex, chain: lock.chain, txid: res.offered.acceptedTxid });
            }
          } else if (gate.isQuorumWait) {
            errors.push({
              swapId: parcel.swapId,
              chain: lock.chain,
              action: 'quorum',
              isQuorumWait: true,
              message: gate.reason,
            });
          }
        }
      }
    } catch (err) {
      errors.push({
        swapId: parcel.swapId,
        chain: parcel.ownChain,
        action: 'check',
        isQuorumWait: Boolean(err?.isQuorumWait),
        message: err?.message ?? String(err),
      });
    }
  }

  return { refunded, claimed, errors };
}

/** Backwards-compatible aliases used by OpenSwaps.vue and existing tests. */
export const refundExpiredSwaps = syncOpenSwaps;
export async function refundExpiredResponderSwaps(options = {}) {
  const { refunded, claimed, errors } = await syncOpenSwaps(options);
  return { refunded, claimed, errors };
}

/**
 * Main `browser-connect/1` cross-chain RPC dispatcher.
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
    lotusChronik: configuredLotusChronik = null,
    adaptorHandler = null,
    lotusHtlcHandler = null,
    getWalletName = null,
    pace,
    now = Date.now,
  } = {},
) {
  const id = extractRequestId(request);
  try {
    if (signal?.aborted) return errorResponse(id, declinedError(request, walletName), walletName);

    const method = request?.method;
    if (!isCrossChainRpcMethod(method)) {
      return errorResponse(id, new WalletConnectError('unsupported_method'), walletName);
    }

    const origin = normalizeOrigin(verifiedOrigin);
    await assertLive?.();

    const seed = await getSeed?.();
    if (!(seed instanceof Uint8Array) || seed.byteLength !== 32) {
      return errorResponse(id, new WalletConnectError('wallet_locked'), walletName);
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

    const clientCache = new Map();
    const makeForeignClient = (chain) => {
      if (!clientCache.has(chain)) {
        // A lock is paid with the coins that are there now, not with those of some minutes ago.
        const isFresh = method === SDK_CROSS_CHAIN_RPC_METHODS.HTLC_CREATE_LOCK;
        clientCache.set(chain, buildForeignClient({ chain, walletNetwork, endpoints, fetchImpl, createClient, pace, isFresh }));
      }
      return clientCache.get(chain);
    };
    const getLotusChronik = async () => {
      if (configuredLotusChronik) return configuredLotusChronik;
      const w = await loadWallet().catch(() => null);
      return resolveLotusChronik({ wallet: w, lotusChronik: null, fetchImpl });
    };
    const getAdapter = (chain) =>
      createChainAdapter({ chain, getLotusChronik, makeForeignClient, lotusHtlcHandler });

    /**
     * The lock of a saved swap, for the site. The open Vase sends a saved lock again until a block has it, also when the
     * servers refused it, were busy or did not answer: a site that hears "failed" then makes the user lock twice.
     */
    async function answerSavedLock(parcel, { shouldBroadcast, isSent = Boolean(parcel.ownLockSeenAtMs) }) {
      const { ownChain: chain, hashLockHex, ownRecipientPubkeyHex: recipientPubkeyHex, ownSenderPubkeyHex: senderPubkeyHex, ownRefundUnix: refundTimeUnix } = parcel;
      const txid = parcel.actualLockTxid || parcel.lockTxid;
      const vout = parcel.actualLockVout ?? parcel.lockVout;
      const broadcasted = isSent || (shouldBroadcast && await getAdapter(chain)
        .inspectLock({ address: parcel.ownLockAddress, root: parcel.ownLockRoot, expectedAmountAtoms: parcel.ownAmountAtoms, txid, vout })
        .then(({ found }) => Boolean(found), () => false));
      if (broadcasted && !parcel.ownLockSeenAtMs) noteParcel(hashLockHex, { ownLockSeenAtMs: now() }, { storage });
      if (shouldBroadcast && !broadcasted) {
        throw new WalletConnectError(
          'disconnected',
          'Vase saved this swap, but the network did not confirm the lock yet. It may already be sent, or may still be sent: Vase sends it again by itself while it is open. Do not start another swap for the same coins. Look at your open swaps in Vase first.',
        );
      }
      return successResponse(id, {
        swapId: parcel.swapId,
        chain,
        caip2: caip2ForChain(chain, walletNetwork, chain === 'lotus' ? await loadWallet().catch(() => null) : null),
        txid,
        lockId: `${txid}:${vout}`,
        hashLockHex,
        refundTimeUnix,
        amountAtoms: parcel.ownAmountAtoms,
        broadcasted,
        ...(parcel.theirRefundUnix ? { claimBeforeUnix: parcel.theirRefundUnix - UNCONFIRMED_SWAP_POLICY.secretRevealCutoffSeconds } : {}),
        ...(chain === 'lotus' ? {} : { scriptHex: deriveHtlcContract({ chain, network: walletNetwork, hashLockHex, recipientPubkeyHex, senderPubkeyHex, refundTimeUnix }).redeemScriptHex }),
      });
    }

    async function requireCrossChainApproval(details) {
      if (typeof approve !== 'function') {
        throw new WalletConnectError(
          'user_rejected',
          'Explicit user approval is required before signing or broadcasting cross-chain swap transactions.',
        );
      }
      const decision = await approve({ ...details, origin, network: walletNetwork }, signal);
      if (!decision || decision.approved !== true || signal?.aborted) {
        throw declinedError(request, walletName);
      }
      await assertLive?.();
    }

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
        const address =
          chain === 'lotus'
            ? (wallet?.localReceiveAddress?.()?.raw ?? lotusKeyhashAddressOfSecret(lotusDesc, key.secretKey))
            : (key.address ?? '');
        accounts.push({
          chain,
          caip2: caip2ForChain(chain, walletNetwork, wallet),
          address,
          publicKeyHex: key.publicKeyHex,
          walletName,
        });
      }
      return successResponse(id, {
        accounts,
        ...(unsupported.length > 0
          ? { unsupportedChains: unsupported.map((c) => ({ chain: c, code: CROSS_CHAIN_UNSUPPORTED_ERROR, rpcCode: CROSS_CHAIN_UNSUPPORTED_CODE })) }
          : {}),
        ...passthrough,
      });
    }

    // -----------------------------------------------------------------------
    // 2. lotus_htlcPrepareSecret (device-local unused secret list)
    // -----------------------------------------------------------------------
    if (method === SDK_CROSS_CHAIN_RPC_METHODS.HTLC_PREPARE_SECRET) {
      if (params.swapId !== undefined) {
        return errorResponse(
          id,
          new WalletConnectError('invalid_request', 'swapId is chosen by the wallet and must not be supplied by the page.'),
          walletName,
        );
      }
      const rawChain = params.chain ?? params.foreignChain;
      const normalizedChain = rawChain !== undefined ? normalizeChainName(rawChain) : '';
      if (normalizedChain && isUnsupportedNonUtxoChain(normalizedChain)) {
        return unsupportedChainResponse(id, normalizedChain, passthrough);
      }
      if (normalizedChain && !Object.hasOwn(SWAP_CHAINS, normalizedChain)) {
        return errorResponse(id, new WalletConnectError('invalid_request', `Unsupported swap chain: ${String(rawChain)}`), walletName);
      }
      const prepared = prepareUnusedSecret({
        seed,
        storage,
        chain: normalizedChain && normalizedChain !== 'lotus' ? normalizedChain : 'bitcoin',
        now,
      });
      return successResponse(id, {
        swapId: prepared.swapId,
        hashLockHex: prepared.hashLockHex,
        algorithm: HTLC_HASH_ALGORITHM,
      });
    }

    // -----------------------------------------------------------------------
    // 3. lotus_htlcCreateLock (user ONLY EVER locks FIRST)
    // -----------------------------------------------------------------------
    if (method === SDK_CROSS_CHAIN_RPC_METHODS.HTLC_CREATE_LOCK) {
      const terms =
        params.terms && typeof params.terms === 'object' && !Array.isArray(params.terms) ? params.terms : params;

      // Owner Decision 1: Refuse any request asking Vase to lock second (responder).
      const explicitResponder =
        String(params.role ?? terms.role ?? '').trim().toLowerCase() === 'responder';
      const rawResponderCounterparty =
        params.counterparty ?? params.counterpartyTerms ?? params.counterpartyLock ??
        terms.counterparty ?? terms.counterpartyTerms ?? terms.counterpartyLock ?? null;

      if (explicitResponder) {
        return errorResponse(
          id,
          new WalletConnectError('unsupported_method', 'Vase only starts swaps by locking first. Locking second is not supported.'),
          walletName,
        );
      }

      const chain = normalizeChainName(terms.chain ?? terms.foreignChain);
      if (isUnsupportedNonUtxoChain(chain)) return unsupportedChainResponse(id, chain, passthrough);
      if (!Object.hasOwn(SWAP_CHAINS, chain)) {
        return errorResponse(id, new WalletConnectError('invalid_request', `Unsupported swap chain: ${String(terms.chain ?? terms.foreignChain)}`), walletName);
      }

      const hashLockHex = normalizeHashHex(terms.hashLockHex, 'terms.hashLockHex');

      // Check unused secret list: if caller sent a counterparty lock (with lockId
      // or a hash Vase never prepared), this is a responder lock-second request!
      const unusedEntry = peekUnusedSecret({ seed, storage, hashLockHex });
      if (rawResponderCounterparty && (!unusedEntry || rawResponderCounterparty.lockId || rawResponderCounterparty.txid)) {
        return errorResponse(
          id,
          new WalletConnectError('unsupported_method', 'Vase only starts swaps by locking first. Locking second is not supported.'),
          walletName,
        );
      }

      if (inFlightHashes.has(hashLockHex)) {
        return errorResponse(
          id,
          new WalletConnectError('invalid_request', 'A lock for this swap hash is already in progress.'),
          walletName,
        );
      }
      // One hash = one swap = one lock of the user. Who asks again for the same lock gets that lock.
      const saved = findParcel({ hashLockHex }, { storage });
      if (
        saved && isSwapOpen(saved) && saved.network === walletNetwork && saved.ownChain === chain &&
        (terms.swapId === undefined || String(terms.swapId).trim() === saved.swapId) &&
        saved.ownAmountAtoms === String(terms.amountAtoms ?? terms.amountSats).trim() &&
        saved.ownRefundUnix === (terms.refundTimeUnix ?? terms.locktime) &&
        saved.ownRecipientPubkeyHex === String(terms.recipientPubkeyHex).trim().toLowerCase()
      ) {
        return await answerSavedLock(saved, { shouldBroadcast: params.broadcast !== false });
      }
      if (saved) {
        return errorResponse(
          id,
          new WalletConnectError('invalid_request', isSwapOpen(saved)
            ? 'This swap hash has already been used for a lock. Look at your open swaps in Vase before you start another one.'
            : 'This swap hash has already been used for a lock. Ask the site for a fresh swap.'),
          walletName,
        );
      }
      if (!unusedEntry) {
        return errorResponse(
          id,
          new WalletConnectError('invalid_request', 'This swap secret is not in this device\'s unused list. Ask the site to prepare a new swap secret.'),
          walletName,
        );
      }

      inFlightHashes.add(hashLockHex);
      try {
        const swapId =
          typeof terms.swapId === 'string' && SWAP_ID_RE.test(terms.swapId.trim())
            ? terms.swapId.trim()
            : unusedEntry.swapId;
        const amountAtoms = parsePositiveAtoms(terms.amountAtoms ?? terms.amountSats, 'terms.amountAtoms');
        const refundTimeUnix = normalizeRefundTime(terms.refundTimeUnix ?? terms.locktime, 'terms.refundTimeUnix');
        const shouldBroadcast = params.broadcast !== false;

        const recipientPubkeyHex = typeof terms.recipientPubkeyHex === 'string' ? terms.recipientPubkeyHex.trim().toLowerCase() : '';
        if (!recipientPubkeyHex) {
          throw new WalletConnectError('invalid_request', 'terms.recipientPubkeyHex is required.');
        }

        const localKey = resolveWalletSigningKey(seed, chain, swapId, walletNetwork, terms.senderPubkeyHex);
        const senderPubkeyHex = chain === 'lotus' ? localKey.xOnlyPubkeyHex : localKey.publicKeyHex;

        // Resolve optional expected counterparty terms (full for new pages; partial for old pages).
        const rawExpected = params.expectedCounterparty ?? terms.expectedCounterparty ?? null;
        const rawTheirChain =
          rawExpected?.chain ?? params.responderChain ?? terms.responderChain ?? params.counterpartyChain ?? terms.counterpartyChain;
        let theirChain = rawTheirChain ? normalizeChainName(rawTheirChain) : (chain === 'lotus' ? 'bitcoin' : 'lotus');
        if (isUnsupportedNonUtxoChain(theirChain)) return unsupportedChainResponse(id, theirChain, passthrough);
        if (!Object.hasOwn(SWAP_CHAINS, theirChain)) {
          throw new WalletConnectError('invalid_request', `Unsupported counterparty chain: ${String(rawTheirChain)}`);
        }
        if (theirChain === chain) {
          throw new WalletConnectError('invalid_request', 'Counterparty swap chain must differ from lock chain.');
        }

        const rawTheirRefund =
          rawExpected?.refundTimeUnix ?? params.responderRefundTimeUnix ?? terms.responderRefundTimeUnix ?? null;
        const theirRefundUnix =
          rawTheirRefund !== null && rawTheirRefund !== undefined
            ? normalizeRefundTime(Number(rawTheirRefund), 'responderRefundTimeUnix')
            : null;
        if (theirRefundUnix !== null) {
          assertSafeSwapTimelocks(refundTimeUnix, theirRefundUnix);
        }

        const rawTheirAmount =
          rawExpected?.amountAtoms ?? params.counterpartyAmountAtoms ?? terms.counterpartyAmountAtoms ?? null;
        const theirAmountAtoms =
          rawTheirAmount !== null && rawTheirAmount !== undefined
            ? parsePositiveAtoms(rawTheirAmount, 'counterpartyAmountAtoms')
            : null;

        const theirSenderPubkeyHex = String(
          rawExpected?.senderPubkeyHex ?? params.counterpartySenderPubkeyHex ?? terms.counterpartySenderPubkeyHex ?? '',
        ).trim().toLowerCase();
        const theirKey = resolveWalletSigningKey(
          seed,
          theirChain,
          swapId,
          walletNetwork,
          rawExpected?.recipientPubkeyHex ?? params.counterpartyRecipientPubkeyHex ?? terms.counterpartyRecipientPubkeyHex,
        );
        const theirRecipientPubkeyHex = theirChain === 'lotus' ? theirKey.xOnlyPubkeyHex : theirKey.publicKeyHex;

        const fullTheirTerms =
          isLockPubkey(theirChain, theirSenderPubkeyHex) && theirAmountAtoms !== null && theirRefundUnix !== null
            ? {
                chain: theirChain,
                hashLockHex,
                amountAtoms: theirAmountAtoms.toString(),
                refundTimeUnix: theirRefundUnix,
                senderPubkeyHex: theirSenderPubkeyHex,
                recipientPubkeyHex: theirRecipientPubkeyHex,
              }
            : null;

        const wallet = (chain === 'lotus' || theirChain === 'lotus') ? await loadWallet().catch(() => null) : null;
        const lotusChronik = (chain === 'lotus' || theirChain === 'lotus') ? await getLotusChronik() : null;

        // Wallet-owned payout addresses for display and signing.
        const ownDest = chain === 'lotus'
          ? resolveWalletLotusDestination(wallet, walletNetwork)
          : { destinationAddress: localKey.address, destinationRoot: null };
        const theirDest = theirChain === 'lotus'
          ? (wallet ? resolveWalletLotusDestination(wallet, walletNetwork) : { destinationAddress: '', destinationRoot: null })
          : { destinationAddress: theirKey.address, destinationRoot: null };

        // Fixed fee previews for approval screen (no fee server for claim/refund!).
        let ownLotusTip = null;
        let ownCompiled = null;
        let refundFeeInfo;
        let coinSafeUntilUnix = null;

        if (chain === 'lotus') {
          ownCompiled = compileLotusHtlcContract({ recipientPubkeyHex, senderPubkeyHex, hashLockHex, refundTimeUnix });
          if (typeof lotusHtlcHandler?.createLock !== 'function' && (!wallet || typeof wallet.sendOutputs !== 'function')) {
            throw new WalletConnectError('invalid_request', 'No Lotus wallet is available to fund the HTLC lock.');
          }
          ownLotusTip = lotusChronik ? await readLotusTipInfo(lotusChronik) : null;
          if (!ownLotusTip) throw new WalletConnectError('invalid_request', 'No Lotus Chronik server is available to prepare the refund transaction.');
          const safeUntil = lotusCoinSafeUntil(ownLotusTip);
          if (safeUntil !== null && safeUntil < refundTimeUnix) coinSafeUntilUnix = safeUntil;
          refundFeeInfo = computeLotusFixedSteps({
            status: ownLotusTip.status,
            compiled: ownCompiled,
            methodName: 'refund',
            refundTimeUnix,
            amountAtoms,
          });
        } else {
          refundFeeInfo = computeFixedForeignFeeSteps({ chain, txKind: 'refund', coinValueSats: amountAtoms });
        }

        let claimFeeInfo = null;
        if (theirAmountAtoms !== null) {
          if (theirChain === 'lotus') {
            if (lotusChronik) {
              const tip = ownLotusTip ?? (await readLotusTipInfo(lotusChronik));
              const dummyCompiled = compileLotusHtlcContract({
                recipientPubkeyHex: theirRecipientPubkeyHex,
                senderPubkeyHex: theirSenderPubkeyHex || theirRecipientPubkeyHex,
                hashLockHex,
                refundTimeUnix: theirRefundUnix ?? refundTimeUnix,
              });
              claimFeeInfo = computeLotusFixedSteps({
                status: tip.status,
                compiled: dummyCompiled,
                methodName: 'claim',
                refundTimeUnix: 0,
                amountAtoms: theirAmountAtoms,
              });
            }
          } else {
            claimFeeInfo = computeFixedForeignFeeSteps({ chain: theirChain, txKind: 'claim', coinValueSats: theirAmountAtoms });
          }
        }

        const openVaseBeforeUnix =
          theirRefundUnix !== null ? theirRefundUnix - UNCONFIRMED_SWAP_POLICY.secretRevealCutoffSeconds : null;

        let foreignHtlc = null;
        let foreignClient = null;
        let foreignFeeRate;
        let chooseLockCoins = null;

        if (chain !== 'lotus') {
          foreignHtlc = deriveHtlcContract({
            chain,
            network: walletNetwork,
            hashLockHex,
            recipientPubkeyHex,
            senderPubkeyHex,
            refundTimeUnix,
          });
          foreignClient = makeForeignClient(chain);
          foreignFeeRate = await foreignClient.getFeeRate().catch(() => undefined);
          /**
           * Which coins pay the lock: none that another open swap already spends, and none that Vase itself may still
           * throw out, as long as the others are enough. `isJustTaken`: one of them pays a lock that was sent a moment
           * ago, and the servers do not show that yet.
           */
          chooseLockCoins = ({ coins, replaceable }) => {
            const idsOf = (locks) => new Set(locks.flatMap((p) => (p.lockInputs ?? []).map((i) => `${i.txid}:${i.vout}`)));
            const locks = listParcels({ storage }).filter((p) => isSwapOpen(p) && p.ownChain === chain);
            const taken = idsOf(locks);
            const justTaken = idsOf(locks.filter((p) => inFlightHashes.has(p.hashLockHex) || now() - (p.ownLockSeenAtMs ?? 0) < 60_000));
            const isReplaceable = (u) => u.confirmed === false && replaceable.has(u.txid);
            const free = coins.filter((u) => !taken.has(`${u.txid}:${u.vout}`));
            for (const utxos of [free.filter((u) => !isReplaceable(u)), free, coins]) {
              try {
                const { feeSats, selected } = planHtlcLock({ chain, network: walletNetwork, utxos, amountSats: amountAtoms, feeRateSatPerVbyte: foreignFeeRate });
                const chosen = new Set(selected.map((u) => `${u.txid}:${u.vout}`));
                return { utxos, chosen, feeSats, isPaidByWaitingSwap: utxos.some((u) => chosen.has(`${u.txid}:${u.vout}`) && isReplaceable(u)), isJustTaken: [...chosen].some((coin) => justTaken.has(coin)) };
              } catch (err) {
                if (utxos === coins) throw err;
              }
            }
            return null;
          };
        }

        /** What Vase may still throw out: each transaction that it replaces with a higher fee, and each lock that one of them pays. */
        const readReplaceable = async () => {
          if (!REPLACING_CHAINS.includes(chain)) return new Set();
          const open = listParcels({ storage }).filter(isSwapOpen);
          const txids = new Set([...feeSteps({ storage }).waitingTxids(), ...open.flatMap((p) => [...(p.claimTxs ?? []), ...(p.refundTxs ?? [])].map(({ txid }) => txid))]);
          const isWaiting = (txid) => foreignClient.getTxConfirmations(txid).then(({ confirmed }) => !confirmed, () => true);
          for (const { lockTxid, actualLockTxid, lockInputs } of open.filter((p) => p.ownChain === chain).sort((a, b) => a.createdAtMs - b.createdAtMs)) {
            const payers = new Set((lockInputs ?? []).map(({ txid }) => txid).filter((txid) => txids.has(txid)));
            if ((await Promise.all([...payers].map(isWaiting))).some(Boolean)) [lockTxid, actualLockTxid].forEach((txid) => txids.add(txid));
          }
          return txids;
        };

        /**
         * The coins that cannot pay a lock, each with its blocks to wait: a young mining reward, and one with a token (0),
         * which would be lost. Where the list of coins does not tell it, the transaction that paid a coin does. But the
         * servers answer some 100 questions an hour: so the age comes from the list, and after 20 young coins that are no
         * reward the others count as none either. If one is, the open Vase sends the lock again until a block takes it.
         */
        const usable = new Set();
        const readUnusable = async (coins) => {
          const idOf = (u) => `${u.txid}:${u.vout}`;
          const unknown = coins.filter((u) => !usable.has(idOf(u))).sort((a, b) => Number(BigInt(b.valueSats) - BigInt(a.valueSats)));
          const unusable = new Map();
          if (unknown.length === 0) return unusable;
          const tip = unknown.some((u) => u.confirmed !== false && !u.confirmations) ? await foreignClient.getTipInfo().catch(() => null) : null;
          const depthOf = (u) => u.confirmations || (tip ? tip.height - u.blockHeight + 1 : Infinity);
          const isYoung = (u) => u.confirmed !== false && depthOf(u) < COINBASE_MATURITY[chain];
          let plainCount = 0;
          const look = async (u) => {
            if (u.hasToken !== false && (await foreignClient.withToken(u)).hasToken) return unusable.set(u, 0);
            const blocksLeft = isYoung(u) && plainCount < 20 ? await foreignClient.blocksUntilSpendable(u.txid, depthOf(u)).catch(() => 0) : 0;
            if (blocksLeft > 0) return unusable.set(u, blocksLeft);
            plainCount += Number(isYoung(u));
            return usable.add(idOf(u));
          };
          for (let i = 0; i < unknown.length; i += 10) await Promise.all(unknown.slice(i, i + 10).map(look));
          return unusable;
        };

        // Both locks have to be deep before the secret may be shown, and that is open until `openVaseBeforeUnix`.
        const isTooShort = () =>
          openVaseBeforeUnix !== null && openVaseBeforeUnix < Math.floor(now() / 1000) + secondsUntilDeep(chain) + secondsUntilDeep(theirChain);

        /** What can change while the approval is open. */
        const readLockTerms = async () => {
          if (chain === 'lotus') return { isTooShort: isTooShort(), isPaidByWaitingSwap: false, feeSats: null };
          let coins = await foreignClient.getFundingUtxos(localKey.address, amountAtoms);
          if (!Array.isArray(coins) || coins.length === 0) {
            throw new WalletConnectError('invalid_request', `No spendable ${chain} funding coins available at ${localKey.address}.`);
          }
          const replaceable = await readReplaceable();
          for (let blocksLeft = 0; ; ) {
            let choice;
            try {
              choice = chooseLockCoins({ coins, replaceable });
            } catch (err) {
              if (blocksLeft === 0) throw err;
              throw new WalletConnectError('invalid_request', `The mining reward in Vase can pay a lock only after ${blocksLeft} more blocks, and the other ${chain} coins are not enough.`);
            }
            const { feeSats, isPaidByWaitingSwap, chosen } = choice;
            const unusable = await readUnusable(coins.filter((u) => chosen.has(`${u.txid}:${u.vout}`)));
            if (unusable.size === 0) return { isTooShort: isTooShort(), isPaidByWaitingSwap, feeSats, coins, replaceable };
            blocksLeft = Math.max(blocksLeft, ...unusable.values());
            coins = coins.filter((u) => !unusable.has(u));
          }
        };

        // ONE approval screen showing normal gets, least gets, open-before deadline, and close-too-long warning.
        const askForLock = ({ isTooShort, isPaidByWaitingSwap, feeSats: lockFeeSats }) => requireCrossChainApproval({
          kind: 'lock',
          method,
          role: 'initiator',
          swapId,
          chain,
          asset: assetSymbolForChain(chain),
          amountAtoms: amountAtoms.toString(),
          amountFormatted: formatChainAtoms(chain, amountAtoms),
          feeAtoms: lockFeeSats !== null ? lockFeeSats.toString() : null,
          feeFormatted: lockFeeSats !== null ? formatChainAtoms(chain, lockFeeSats) : 'Network fee (wallet-computed)',
          hashLockHex,
          refundTimeUnix,
          openVaseBeforeUnix,
          isTooShort,
          isPaidByWaitingSwap,
          claimsByItself: fullTheirTerms !== null,
          normallyGetsFormatted: claimFeeInfo ? formatChainAtoms(theirChain, claimFeeInfo.normalPayoutAtoms) : '',
          leastGetsFormatted: claimFeeInfo ? formatChainAtoms(theirChain, claimFeeInfo.minPayoutAtoms) : '',
          refundNormallyGetsFormatted: formatChainAtoms(chain, refundFeeInfo.normalPayoutAtoms),
          refundLeastGetsFormatted: formatChainAtoms(chain, refundFeeInfo.minPayoutAtoms),
          coinSafeUntilUnix,
          refundCost: {
            never: refundFeeInfo.never,
            belowMinRelay: refundFeeInfo.belowMinRelay,
            normalFeeFormatted: formatChainAtoms(chain, refundFeeInfo.normalFeeAtoms),
            maxFeeFormatted: formatChainAtoms(chain, refundFeeInfo.maxFeeAtoms),
          },
          initiatorRefundTimeUnix: refundTimeUnix,
          responderRefundTimeUnix: theirRefundUnix,
          destinationAddress: theirDest.destinationAddress,
          ownPayoutAddress: ownDest.destinationAddress,
          lockDestination: chain === 'lotus' ? ownCompiled.root : foreignHtlc.address,
          recipientPubkeyHex,
          counterparty:
            theirAmountAtoms !== null
              ? {
                  chain: theirChain,
                  asset: assetSymbolForChain(theirChain),
                  amountAtoms: theirAmountAtoms.toString(),
                  amountFormatted: formatChainAtoms(theirChain, theirAmountAtoms),
                  hashLockHex,
                  refundTimeUnix: theirRefundUnix,
                  claimCost: claimFeeInfo
                    ? {
                        never: claimFeeInfo.never,
                        belowMinRelay: claimFeeInfo.belowMinRelay,
                      }
                    : null,
                }
              : null,
          broadcast: shouldBroadcast,
        });

        const currentWalletName = typeof getWalletName === 'function' ? (await getWalletName()) : '';
        // The user can leave the approval open for hours. When what it said is worse now, it is asked again and not kept.
        // And another swap can have taken the coins in the meantime, which the servers show a moment later.
        let lockTerms = await readLockTerms();
        for (let shown = null, looksLeft = 30; ; lockTerms = await readLockTerms()) {
          if (!shown || (lockTerms.isTooShort && !shown.isTooShort) || (lockTerms.isPaidByWaitingSwap && !shown.isPaidByWaitingSwap) || lockTerms.feeSats > shown.feeSats) {
            shown = lockTerms;
            await askForLock(shown);
          } else if (looksLeft > 0 && chooseLockCoins?.(lockTerms).isJustTaken) {
            looksLeft -= 1;
            await new Promise((done) => setTimeout(done, 2000));
          } else {
            break; // nothing waits between this look and the saved lock
          }
        }

        // Re-check uniqueness & atomically remove secret from unused list + read back BEFORE signing LOCK!
        if (findParcel({ hashLockHex }, { storage })) {
          throw new WalletConnectError('invalid_request', 'This swap hash has already been used for a lock.');
        }
        const consumedSecret = consumeUnusedSecret({ seed, storage, hashLockHex });
        if (!consumedSecret) {
          throw new WalletConnectError('invalid_request', 'This swap secret is no longer on this device\'s unused list.');
        }

        let isSent = false;

        if (chain === 'lotus') {
          let savedBeforeBroadcast = false;
          const onSigned = async (signed) => {
            const sTxid = signed.txid;
            const sVout = signed.vout ?? 0;
            const sRawHex = signed.rawTransactions?.[0] ?? null;
            const sInputs = normalizeLockInputs(signed.lockInputs ?? wallet?.swapLockInputs?.(sTxid));
            const { txs: refundTxs, lotusFees } = signRefundLadder({
              chain: 'lotus',
              network: walletNetwork,
              lockTxid: sTxid,
              lockVout: sVout,
              amountAtoms,
              refundTimeUnix,
              compiled: ownCompiled,
              status: ownLotusTip.status,
              secretKey: localKey.secretKey,
              destinationRoot: ownDest.destinationRoot,
            });
            saveActiveSecret({ seed, storage, hashLockHex, preimageHex: consumedSecret.preimageHex });
            saveParcel(
              {
                v: 2,
                role: 'initiator',
                swapId,
                hashLockHex,
                network: walletNetwork,
                walletName: currentWalletName || undefined,
                createdAtMs: now(),
                ownChain: 'lotus',
                ownAmountAtoms: amountAtoms.toString(),
                ownRefundUnix: refundTimeUnix,
                ownSenderPubkeyHex: senderPubkeyHex,
                ownRecipientPubkeyHex: recipientPubkeyHex,
                ownLockRoot: ownCompiled.root,
                ownLockAddress: null,
                ownPayoutAddress: ownDest.destinationAddress,
                theirChain,
                theirAmountAtoms: theirAmountAtoms ? theirAmountAtoms.toString() : null,
                theirRefundUnix,
                theirTerms: fullTheirTerms,
                theirLocks: fullTheirTerms ? [fullTheirTerms] : [],
                lockTxid: sTxid,
                lockVout: sVout,
                lockTxHex: sRawHex,
                lockInputs: sInputs,
                lotusRefundFees: lotusFees,
                refundTxs,
                claimTxs: [],
                ...passthrough,
              },
              { storage, verifyReadBack: true },
            );
            savedBeforeBroadcast = true;
          };

          try {
            if (typeof lotusHtlcHandler?.createLock === 'function') {
              const res = await lotusHtlcHandler.createLock(
                { swapId, terms: { ...terms, hashLockHex, amountAtoms: amountAtoms.toString(), refundTimeUnix }, compiled: ownCompiled, broadcast: shouldBroadcast, onSigned },
                { seed, storage, wallet, chronik: lotusChronik },
              );
              isSent = Boolean(res.broadcasted);
              if (!savedBeforeBroadcast) await onSigned({ txid: res.txid, vout: res.vout ?? 0, rawTransactions: res.rawTxHex ? [res.rawTxHex] : [], lockInputs: res.lockInputs });
            } else {
              const sent = await wallet.sendOutputs({
                outputs: [{ kind: 'spendable', value: amountAtoms, root: ownCompiled.root }],
                broadcast: shouldBroadcast,
                memoLabel: `htlc:${swapId}`,
                onSigned,
              });
              isSent = Boolean(sent.broadcast);
              if (!savedBeforeBroadcast) await onSigned(sent);
            }
          } catch (err) {
            if (!savedBeforeBroadcast) throw err;
            console.error('[vase] could not send a saved lock:', err);
          }
        } else {
          // Foreign chain: sign LOCK + REFUND ladder at once, save & read back BEFORE broadcasting LOCK!
          const signed = buildAndSignHtlcLockTx({
            chain,
            network: walletNetwork,
            utxos: chooseLockCoins(lockTerms).utxos,
            htlcContract: foreignHtlc,
            amountSats: amountAtoms,
            senderSecretKey: localKey.secretKey,
            changeAddress: localKey.address,
            feeRateSatPerVbyte: foreignFeeRate,
          });
          const { txid, vout = 0 } = signed;

          const { txs: refundTxs } = signRefundLadder({
            chain,
            network: walletNetwork,
            lockTxid: txid,
            lockVout: vout,
            amountAtoms,
            refundTimeUnix,
            htlcScript: foreignHtlc.redeemScript,
            secretKey: localKey.secretKey,
            destinationAddress: localKey.address,
          });

          saveActiveSecret({ seed, storage, hashLockHex, preimageHex: consumedSecret.preimageHex });
          saveParcel(
            {
              v: 2,
              role: 'initiator',
              swapId,
              hashLockHex,
              network: walletNetwork,
              walletName: currentWalletName || undefined,
              createdAtMs: now(),
              ownChain: chain,
              ownAmountAtoms: amountAtoms.toString(),
              ownRefundUnix: refundTimeUnix,
              ownSenderPubkeyHex: senderPubkeyHex,
              ownRecipientPubkeyHex: recipientPubkeyHex,
              ownLockRoot: null,
              ownLockAddress: foreignHtlc.address,
              ownPayoutAddress: localKey.address,
              theirChain,
              theirAmountAtoms: theirAmountAtoms ? theirAmountAtoms.toString() : null,
              theirRefundUnix,
              theirTerms: fullTheirTerms,
              theirLocks: fullTheirTerms ? [fullTheirTerms] : [],
              lockTxid: txid,
              lockVout: vout,
              lockTxHex: signed.rawTxHex,
              lockInputs: normalizeLockInputs(signed.lockInputs),
              refundTxs,
              claimTxs: [],
              ...passthrough,
            },
            { storage, verifyReadBack: true },
          );

          if (shouldBroadcast) {
            isSent = await foreignClient.broadcastTx(signed.rawTxHex).then(() => true, (err) => {
              console.error('[vase] could not send a saved lock:', err);
              return false;
            });
          }
        }
        return await answerSavedLock(findParcel({ hashLockHex }, { storage }), { shouldBroadcast, isSent });
      } finally {
        inFlightHashes.delete(hashLockHex);
      }
    }

    // -----------------------------------------------------------------------
    // 4. lotus_htlcClaim
    //    - New page (parcel already has theirTerms): "look now", NO 2nd approval!
    //    - Old page (parcel lacks theirTerms): verify matches saved terms, run
    //      gate before & after ONE approval, sign, save, broadcast.
    //    - Second lock for the same swap hash once the secret is already out:
    //      claim & add to `theirLocks` without forgetting existing locks.
    //    - Pre-update record from released Vase: refused cleanly, left stored.
    //    - Lost browser storage (no stored record): claim with explicit preimage & approval.
    // -----------------------------------------------------------------------
    if (method === SDK_CROSS_CHAIN_RPC_METHODS.HTLC_CLAIM) {
      const askedId = typeof params.swapId === 'string' ? params.swapId.trim() : '';
      if (askedId && !findPreUpdateSwap({ swapId: askedId }, { storage })) assertSwapId(askedId);
      const chain = normalizeChainName(params.chain ?? params.foreignChain ?? params.counterparty?.chain);
      if (isUnsupportedNonUtxoChain(chain)) return unsupportedChainResponse(id, chain, passthrough);
      if (!Object.hasOwn(SWAP_CHAINS, chain)) {
        return errorResponse(id, new WalletConnectError('invalid_request', `Unsupported claim chain: ${String(params.chain)}`), walletName);
      }

      const hashLockHex = normalizeHashHex(params.hashLockHex ?? params.counterparty?.hashLockHex, 'hashLockHex');
      const shouldBroadcast = params.broadcast !== false;
      /** By the chain that is claimed and not by the one that the page names: without the wallet the XPI go to a key that it never shows. */
      const openChain = async (claimChain) => {
        const wallet = claimChain === 'lotus' ? await loadWallet().catch(() => null) : null;
        return { wallet, caip2: caip2ForChain(claimChain, walletNetwork, wallet) };
      };
      const sender = createSwapSender({ getAdapter, now, steps: feeSteps({ storage }) });

      const parcel = findParcel({ hashLockHex, swapId: askedId }, { storage });
      if (parcel) {
        // Check if our secret is already public on own lock spend (never hold back!).
        let observedSecret = null;
        const ownLockTxid = parcel.actualLockTxid || parcel.lockTxid;
        if (ownLockTxid) {
          try {
            const ownSpend = await getAdapter(parcel.ownChain).watchOutpointSpend({
              txid: ownLockTxid,
              vout: parcel.actualLockVout ?? parcel.lockVout ?? 0,
              address: parcel.ownLockAddress,
              root: parcel.ownLockRoot,
              expectedAmountAtoms: parcel.ownAmountAtoms,
              expectedHashLockHex: hashLockHex,
            });
            if (ownSpend?.preimageHex) observedSecret = ownSpend.preimageHex;
          } catch {
            // Best-effort check; local active secret still available on originating device.
          }
        }

        const isSecretAlreadyOut = Boolean(observedSecret || parcel.secretShownAtMs);
        const isMayBeOut = !isSecretAlreadyOut && Boolean(parcel.secretLeftAtMs);

        // Determine if caller named a specific coin or counterparty lock that is NOT already claimed in this parcel.
        const rawCp = params.counterparty ?? params.terms ?? null;
        const parsedHint = parseLockId(params.lockId ?? rawCp?.lockId);
        let hintOutpoint = parsedHint.txid ? { txid: parsedHint.txid, vout: parsedHint.vout ?? 0 } : null;
        if (!hintOutpoint && typeof rawCp?.txid === 'string' && HEX_32_RE.test(rawCp.txid)) {
          hintOutpoint = { txid: rawCp.txid.toLowerCase(), vout: Number.isInteger(rawCp.vout) && rawCp.vout >= 0 ? rawCp.vout : 0 };
        }
        const askedNewCoin = Boolean(
          hintOutpoint &&
            !parcel.claimTxs?.some(
              (tx) => tx.lockTxid === hintOutpoint.txid && (tx.lockVout === undefined || Number(tx.lockVout) === hintOutpoint.vout),
            ),
        );
        const existingLocks = parcelTheirLocks(parcel);
        let askedCp = null;
        if (rawCp) {
          askedCp = normalizeCounterpartyTerms({ ...rawCp, chain: rawCp.chain ?? chain, hashLockHex: rawCp.hashLockHex ?? hashLockHex });
          if (askedCp.txid && askedCp.vout !== undefined) hintOutpoint = { txid: askedCp.txid, vout: askedCp.vout };
        }
        const askedNewLockTerms = Boolean(
          askedCp &&
            !existingLocks.some((known) =>
              isSameLock(known, { ...askedCp, amountAtoms: askedCp.amountAtoms.toString() }),
            ),
        );

        // A claim that is already on its way is raised when that is due, and never held back (unless caller named a new lock to add!).
        if (parcel.claimTxs?.length > 0 && (parcel.secretShownAtMs || parcel.secretLeftAtMs) && !askedNewCoin && !askedNewLockTerms) {
          const { caip2 } = await openChain(parcel.theirTerms?.chain ?? parcel.theirChain);
          const tick = await sender.tickParcel(parcel);
          const offered = tick.claimOffered?.acceptedTxid;
          return successResponse(id, {
            swapId: parcel.swapId,
            chain: parcel.theirChain,
            caip2,
            txid: offered ?? parcel.claimTxs[0].txid,
            lockId: parcel.theirLockOutpoint ? `${parcel.theirLockOutpoint.txid}:${parcel.theirLockOutpoint.vout}` : '',
            hashLockHex,
            broadcasted: Boolean(offered),
          });
        }

        const preimageHex =
          (typeof params.preimageHex === 'string' && verifyHtlcPreimage(params.preimageHex.trim().toLowerCase(), hashLockHex)
            ? params.preimageHex.trim().toLowerCase()
            : null) ||
          observedSecret ||
          loadActiveSecret({ seed, storage, hashLockHex });
        if (!preimageHex && !parcel.claimTxs?.length) {
          throw new WalletConnectError(
            'invalid_request',
            'This device does not hold the secret for this swap yet. Wait until the secret appears on chain or open the device that started the swap.',
          );
        }

        let theirTerms = parcel.theirTerms;
        let needsApproval = false;

        if (!theirTerms) {
          const cp = askedCp ?? normalizeCounterpartyTerms({ chain, hashLockHex });
          if (!isSecretAlreadyOut) {
            if (cp.chain !== parcel.theirChain && parcel.theirChain) {
              throw new WalletConnectError('invalid_request', `Counterparty chain ${cp.chain} does not match saved swap chain ${parcel.theirChain}.`);
            }
            if (parcel.theirAmountAtoms && cp.amountAtoms !== BigInt(parcel.theirAmountAtoms)) {
              throw new WalletConnectError('invalid_request', 'Counterparty lock amount does not match saved swap terms.');
            }
            if (parcel.theirRefundUnix && cp.refundTimeUnix !== parcel.theirRefundUnix) {
              throw new WalletConnectError('invalid_request', 'Counterparty refund time does not match saved swap terms.');
            }
          }
          theirTerms = {
            chain: cp.chain,
            hashLockHex: cp.hashLockHex,
            amountAtoms: cp.amountAtoms.toString(),
            refundTimeUnix: cp.refundTimeUnix,
            senderPubkeyHex: cp.senderPubkeyHex,
            recipientPubkeyHex: cp.recipientPubkeyHex,
          };
          needsApproval = true;
        } else if (askedCp) {
          const matchesPrimary =
            askedCp.chain === theirTerms.chain &&
            askedCp.amountAtoms === BigInt(theirTerms.amountAtoms) &&
            askedCp.refundTimeUnix === theirTerms.refundTimeUnix &&
            askedCp.senderPubkeyHex === theirTerms.senderPubkeyHex;
          if (!matchesPrimary) {
            if (!isSecretAlreadyOut) {
              throw new WalletConnectError('invalid_request', 'Counterparty terms do not match the approved swap.');
            }
            theirTerms = {
              chain: askedCp.chain,
              hashLockHex: askedCp.hashLockHex,
              amountAtoms: askedCp.amountAtoms.toString(),
              refundTimeUnix: askedCp.refundTimeUnix,
              senderPubkeyHex: askedCp.senderPubkeyHex,
              recipientPubkeyHex: askedCp.recipientPubkeyHex,
            };
            needsApproval = true;
          }
        }

        const { wallet, caip2 } = await openChain(theirTerms.chain);

        const gateBefore = await evaluateInitiatorRevealGate({
          parcel,
          theirTerms,
          seed,
          walletNetwork,
          getLotusChronik,
          makeForeignClient,
          lotusHtlcHandler,
          hintOutpoint,
          ignoreGateBecauseSecretPublic: isSecretAlreadyOut,
          mayBeOut: isMayBeOut,
          now,
        });
        if (!gateBefore.ok) {
          throw new WalletConnectError('invalid_request', gateBefore.reason);
        }

        let gate = gateBefore;
        if (needsApproval) {
          const feeInfo =
            theirTerms.chain === 'lotus'
              ? computeLotusFixedSteps({ status: gateBefore.status, compiled: gateBefore.compiled, methodName: 'claim', refundTimeUnix: 0, amountAtoms: BigInt(theirTerms.amountAtoms) })
              : computeFixedForeignFeeSteps({ chain: theirTerms.chain, txKind: 'claim', coinValueSats: BigInt(theirTerms.amountAtoms) });
          const destAddr =
            theirTerms.chain === 'lotus'
              ? resolveWalletLotusDestination(wallet, walletNetwork).destinationAddress
              : gateBefore.claimKey.address;
          await requireCrossChainApproval({
            kind: 'claim',
            method,
            role: 'initiator',
            swapId: parcel.swapId,
            chain: theirTerms.chain,
            asset: assetSymbolForChain(theirTerms.chain),
            amountAtoms: String(theirTerms.amountAtoms),
            amountFormatted: formatChainAtoms(theirTerms.chain, theirTerms.amountAtoms),
            normallyGetsFormatted: formatChainAtoms(theirTerms.chain, feeInfo.normalPayoutAtoms),
            leastGetsFormatted: formatChainAtoms(theirTerms.chain, feeInfo.minPayoutAtoms),
            hashLockHex,
            refundTimeUnix: theirTerms.refundTimeUnix,
            initiatorRefundTimeUnix: parcel.ownRefundUnix,
            responderRefundTimeUnix: theirTerms.refundTimeUnix,
            destinationAddress: destAddr,
            broadcast: shouldBroadcast,
          });
          // Design part 12: run the gate AGAIN after approval!
          gate = await evaluateInitiatorRevealGate({
            parcel,
            theirTerms,
            seed,
            walletNetwork,
            getLotusChronik,
            makeForeignClient,
            lotusHtlcHandler,
            hintOutpoint: { txid: gateBefore.utxo.txid, vout: gateBefore.utxo.vout },
            ignoreGateBecauseSecretPublic: isSecretAlreadyOut,
            mayBeOut: isMayBeOut,
            now,
          });
          if (!gate.ok) throw new WalletConnectError('invalid_request', gate.reason);
        }

        const res = await signSaveAndOfferV2Claim({
          parcel,
          theirTerms,
          gate,
          preimageHex,
          wallet,
          walletNetwork,
          storage,
          sender,
          broadcast: shouldBroadcast,
          now,
        });
        return successResponse(id, {
          swapId: parcel.swapId,
          chain: theirTerms.chain,
          caip2,
          txid: res.txid,
          lockId: `${gate.utxo.txid}:${gate.utxo.vout}`,
          hashLockHex,
          broadcasted: Boolean(shouldBroadcast && res.offered?.acceptedTxid),
        });
      }

      // Pre-update swaps from older Vase versions are not finished or claimed; leave record stored untouched.
      if (findPreUpdateSwap({ swapId: askedId, hashLockHex }, { storage })) {
        throw new WalletConnectError('unsupported_method', PRE_UPDATE_SWAP_REFUSAL);
      }

      // Lost browser storage recovery for a new swap (requires explicit preimage & user approval).
      const cpRaw = params.counterparty;
      const cp = normalizeCounterpartyTerms({ ...cpRaw, chain: cpRaw?.chain ?? chain, hashLockHex: cpRaw?.hashLockHex ?? hashLockHex });
      const preimageHex = typeof params.preimageHex === 'string' ? params.preimageHex.trim().toLowerCase() : '';
      if (!preimageHex || !verifyHtlcPreimage(preimageHex, hashLockHex)) {
        throw new WalletConnectError('invalid_request', 'Valid 32-byte preimage matching hashLockHex is required.');
      }

      const { wallet, caip2 } = await openChain(cp.chain);
      const claimKey = resolveWalletSigningKey(seed, cp.chain, askedId || 'default-account', walletNetwork, cp.recipientPubkeyHex);
      const parsedHint = parseLockId(params.lockId ?? cpRaw?.lockId);
      const hintTxid = cp.txid ?? parsedHint.txid;
      const hintVout = cp.txid ? cp.vout : parsedHint.vout;

      const readGate = async () => {
        const gate = await evaluateInitiatorRevealGate({
          parcel: { hashLockHex, swapId: askedId },
          theirTerms: { ...cp, hashLockHex },
          seed,
          walletNetwork,
          getLotusChronik,
          makeForeignClient,
          lotusHtlcHandler,
          hintOutpoint: hintTxid ? { txid: hintTxid, vout: hintVout ?? 0 } : null,
          ignoreGateBecauseSecretPublic: true,
          now,
        });
        if (!gate.ok) throw new WalletConnectError('invalid_request', gate.reason);
        return gate;
      };
      await readGate();

      const dest = cp.chain === 'lotus' ? resolveWalletLotusDestination(wallet, walletNetwork) : { destinationAddress: claimKey.address, destinationRoot: null };
      await requireCrossChainApproval({
        kind: 'claim',
        method,
        role: 'initiator',
        swapId: askedId,
        chain: cp.chain,
        asset: assetSymbolForChain(cp.chain),
        amountAtoms: cp.amountAtoms.toString(),
        amountFormatted: formatChainAtoms(cp.chain, cp.amountAtoms),
        hashLockHex,
        refundTimeUnix: cp.refundTimeUnix,
        destinationAddress: dest.destinationAddress,
        broadcast: shouldBroadcast,
      });

      const { utxo, unsureCoins, htlc, compiled, status, tipHeight, sendUntilMs } = await readGate();
      const ladders = (unsureCoins ?? [utxo]).map((coin) => ({ coin, txs: signClaimLadder({
        chain: cp.chain,
        network: walletNetwork,
        utxo: coin,
        htlcScript: htlc?.redeemScript,
        compiled,
        status,
        preimageHex,
        secretKey: claimKey.secretKey,
        destinationAddress: dest.destinationAddress,
        destinationRoot: dest.destinationRoot,
      }).txs }));
      let txid = ladders[0].txs[0].txid;
      let broadcasted = false;
      if (shouldBroadcast) {
        const offered = await sender.offerEveryClaim({
          key: `${hashLockHex}:claim`,
          chain: cp.chain,
          ladders,
          isSure: !unsureCoins,
          tipHeight,
          agreedHeight: null,
          sendUntilMs,
        });
        txid = offered.acceptedTxid ?? txid;
        broadcasted = Boolean(offered.acceptedTxid);
      }
      return successResponse(id, { swapId: askedId, chain: cp.chain, caip2, txid, lockId: `${utxo.txid}:${utxo.vout}`, hashLockHex, broadcasted });
    }

    // -----------------------------------------------------------------------
    // 5. lotus_htlcRefund
    //    - v2 parcel: "look now" (offers pre-signed refund steps approved at lock).
    //    - Pre-update record from released Vase: refused cleanly, left stored.
    //    - Lost browser storage: inspect live lock, ask approval, sign & offer.
    // -----------------------------------------------------------------------
    if (method === SDK_CROSS_CHAIN_RPC_METHODS.HTLC_REFUND) {
      const askedId = typeof params.swapId === 'string' ? params.swapId.trim() : '';
      if (askedId && !findPreUpdateSwap({ swapId: askedId }, { storage })) assertSwapId(askedId);
      const chain = normalizeChainName(params.chain ?? params.foreignChain ?? params.terms?.chain);
      if (isUnsupportedNonUtxoChain(chain)) return unsupportedChainResponse(id, chain, passthrough);
      if (!Object.hasOwn(SWAP_CHAINS, chain)) {
        return errorResponse(id, new WalletConnectError('invalid_request', `Unsupported refund chain: ${String(params.chain)}`), walletName);
      }

      const shouldBroadcast = params.broadcast !== false;
      const wallet = chain === 'lotus' ? await loadWallet().catch(() => null) : null;
      const caip2 = caip2ForChain(chain, walletNetwork, wallet);
      const sender = createSwapSender({ getAdapter, now, steps: feeSteps({ storage }) });

      const parsedLock = parseLockId(params.lockId);
      const hashHint = typeof (params.hashLockHex ?? params.terms?.hashLockHex) === 'string'
        ? (params.hashLockHex ?? params.terms.hashLockHex).trim().toLowerCase()
        : '';
      const parcel = findParcel({ hashLockHex: hashHint, swapId: askedId, lockTxid: parsedLock.txid }, { storage });

      if (parcel && parcel.ownChain === chain) {
        const adapter = getAdapter(chain);
        const tip = await adapter.getTipInfo();
        if (Number(tip.medianTimePast ?? 0) < parcel.ownRefundUnix) {
          throw new WalletConnectError(
            'invalid_request',
            `Refund window is not open yet on ${chain} (chain clock ${tip.medianTimePast} < refund time ${parcel.ownRefundUnix}).`,
          );
        }
        const activeLockTxid = parcel.actualLockTxid || parcel.lockTxid;
        const activeLockVout = parcel.actualLockVout ?? parcel.lockVout ?? 0;
        const activeTxs = (parcel.refundTxs ?? []).filter((t) => !t.lockTxid || t.lockTxid === activeLockTxid);
        const ladder = activeTxs.length > 0 ? activeTxs : (parcel.refundTxs ?? []);
        if (ladder.length === 0) {
          throw new WalletConnectError('invalid_request', 'No pre-signed refund transactions are stored for this swap.');
        }
        let txid = ladder[0].txid;
        let broadcasted = false;
        if (shouldBroadcast) {
          const offered = await sender.offerLadder({
            key: `${parcel.hashLockHex}:refund`,
            chain,
            txs: ladder,
            tipHeight: tip.height,
            stepUpBlocks: refundStepBlocks(chain, Boolean(parcel.secretShownAtMs)),
            mayBurnToken: true,
          });
          txid = offered.acceptedTxid ?? txid;
          broadcasted = Boolean(offered.acceptedTxid);
        }
        return successResponse(id, {
          swapId: parcel.swapId,
          chain,
          caip2,
          txid,
          lockId: `${activeLockTxid}:${activeLockVout}`,
          hashLockHex: parcel.hashLockHex,
          broadcasted,
        });
      }

      if (findPreUpdateSwap({ swapId: askedId, hashLockHex: hashHint }, { storage })) {
        throw new WalletConnectError('unsupported_method', PRE_UPDATE_SWAP_REFUSAL);
      }

      // Lost browser storage recovery for a new swap: reconstruct from page-supplied terms.
      const rawTerms = params.terms;
      if (!rawTerms || typeof rawTerms !== 'object') {
        throw new WalletConnectError('invalid_request', 'Swap terms are required to refund a swap not found in local storage.');
      }
      const hashLockHex = normalizeHashHex(rawTerms.hashLockHex ?? params.hashLockHex, 'hashLockHex');
      const refundTimeUnix = normalizeRefundTime(Number(rawTerms.refundTimeUnix ?? rawTerms.locktime), 'refundTimeUnix');
      const recipientPubkeyHex = String(rawTerms.recipientPubkeyHex ?? '').trim().toLowerCase();
      const senderPubkeyHexRaw = String(rawTerms.senderPubkeyHex ?? '').trim().toLowerCase();
      if (!recipientPubkeyHex) throw new WalletConnectError('invalid_request', 'recipientPubkeyHex is required for refund.');
      const ownKey = resolveWalletSigningKey(seed, chain, askedId || 'default-account', walletNetwork, senderPubkeyHexRaw || undefined);
      const senderPubkeyHex = chain === 'lotus' ? ownKey.xOnlyPubkeyHex : ownKey.publicKeyHex;
      const expectedAmountAtoms = rawTerms.amountAtoms ? parsePositiveAtoms(rawTerms.amountAtoms, 'amountAtoms') : undefined;
      const lockTxidHint = parsedLock.txid ?? null;
      const lockVoutHint = parsedLock.txid ? parsedLock.vout : 0;

      let utxo;
      let compiled = null;
      let htlc = null;
      let status = null;
      let tipHeight = 0;
      let medianTimePast = 0;

      if (chain === 'lotus') {
        const chronik = await getLotusChronik();
        compiled = compileLotusHtlcContract({ recipientPubkeyHex, senderPubkeyHex, hashLockHex, refundTimeUnix });
        const inspected = await inspectLotusHtlcLock({ chronik, root: compiled.root, expectedAmountAtoms, txid: lockTxidHint, vout: lockTxidHint ? lockVoutHint : null });
        if (!inspected.found || !inspected.utxo) throw new WalletConnectError('invalid_request', 'Lotus swap lock was not found unspent.');
        utxo = inspected.utxo;
        status = inspected.status;
        tipHeight = inspected.tipHeight;
        medianTimePast = inspected.medianTimePast;
      } else {
        const client = makeForeignClient(chain);
        htlc = deriveHtlcContract({ chain, network: walletNetwork, hashLockHex, recipientPubkeyHex, senderPubkeyHex, refundTimeUnix });
        const check = await client.watchHtlcLock({ address: htlc.address, expectedAmountSats: expectedAmountAtoms, txid: lockTxidHint, vout: lockTxidHint ? lockVoutHint : null, includeTipInfo: true });
        if (!check.funded || !check.utxo) throw new WalletConnectError('invalid_request', `${chain} swap lock was not found unspent.`);
        utxo = await client.withToken(check.utxo);
        tipHeight = check.tipHeight;
        medianTimePast = check.medianTimePast;
      }

      if (medianTimePast < refundTimeUnix) {
        throw new WalletConnectError('invalid_request', `Refund window is not open yet on ${chain}.`);
      }

      const amountAtoms = BigInt(utxo.valueAtoms ?? utxo.valueSats);
      const dest = chain === 'lotus' ? resolveWalletLotusDestination(wallet, walletNetwork) : { destinationAddress: ownKey.address, destinationRoot: null };

      await requireCrossChainApproval({
        kind: 'refund',
        method,
        role: 'initiator',
        swapId: askedId,
        chain,
        asset: assetSymbolForChain(chain),
        amountAtoms: amountAtoms.toString(),
        amountFormatted: formatChainAtoms(chain, amountAtoms),
        hashLockHex,
        refundTimeUnix,
        destinationAddress: dest.destinationAddress,
        ownPayoutAddress: dest.destinationAddress,
        lockDestination: chain === 'lotus' ? compiled.root : htlc.address,
        broadcast: shouldBroadcast,
      });

      const { txs } = signRefundLadder({
        chain,
        network: walletNetwork,
        lockTxid: utxo.txid,
        lockVout: utxo.vout,
        amountAtoms,
        refundTimeUnix,
        htlcScript: htlc?.redeemScript,
        compiled,
        status,
        secretKey: ownKey.secretKey,
        destinationAddress: dest.destinationAddress,
        destinationRoot: dest.destinationRoot,
        tokenPrefix: utxo.tokenPrefix,
      });
      let txid = txs[0].txid;
      let broadcasted = false;
      if (shouldBroadcast) {
        const offered = await sender.offerLadder({ key: `${hashLockHex}:refund`, chain, txs, tipHeight, stepUpBlocks: refundStepBlocks(chain, false), mayBurnToken: true });
        txid = offered.acceptedTxid ?? txid;
        broadcasted = Boolean(offered.acceptedTxid);
      }
      return successResponse(id, { swapId: askedId, chain, caip2, txid, lockId: `${utxo.txid}:${utxo.vout}`, hashLockHex, broadcasted });
    }

    // -----------------------------------------------------------------------
    // 6. lotus_htlcGetStatus (read-only live chain status; never mutates storage)
    // -----------------------------------------------------------------------
    if (method === SDK_CROSS_CHAIN_RPC_METHODS.HTLC_GET_STATUS) {
      const askedId = typeof params.swapId === 'string' ? params.swapId.trim() : '';
      const parsedLock = parseLockId(params.lockId);
      const hashHint = typeof params.hashLockHex === 'string' ? params.hashLockHex.trim().toLowerCase() : '';
      const parcel = findParcel({ hashLockHex: hashHint, swapId: askedId, lockTxid: parsedLock.txid }, { storage });
      if (!parcel && findPreUpdateSwap({ swapId: askedId, hashLockHex: hashHint }, { storage })) {
        throw new WalletConnectError('unsupported_method', PRE_UPDATE_SWAP_REFUSAL);
      }
      const rawChain = params.chain ?? parcel?.ownChain ?? '';
      const chain = normalizeChainName(rawChain);
      if (chain && isUnsupportedNonUtxoChain(chain)) return unsupportedChainResponse(id, chain, passthrough);
      if (!Object.hasOwn(SWAP_CHAINS, chain)) {
        return errorResponse(id, new WalletConnectError('invalid_request', `Unsupported status chain: ${String(rawChain)}`), walletName);
      }

      const wallet = chain === 'lotus' ? await loadWallet().catch(() => null) : null;
      const caip2 = caip2ForChain(chain, walletNetwork, wallet);
      const sender = createSwapSender({ getAdapter, now, steps: feeSteps({ storage }) });

      let address = params.address ?? null;
      let root = params.lotusHtlcRoot ?? null;
      let expectedAmountAtoms;
      let lockTxid = parsedLock.txid;
      let lockVout = parsedLock.vout ?? 0;

      if (parcel) {
        const isOwn = chain === parcel.ownChain && (!parsedLock.txid || parsedLock.txid === (parcel.actualLockTxid || parcel.lockTxid));
        if (isOwn) {
          address = parcel.ownLockAddress;
          root = parcel.ownLockRoot;
          expectedAmountAtoms = parcel.ownAmountAtoms;
          lockTxid ??= parcel.actualLockTxid || parcel.lockTxid;
          if (!parsedLock.txid) lockVout = parcel.actualLockVout ?? parcel.lockVout ?? 0;
        } else {
          const matchingLocks = parcelTheirLocks(parcel).filter((lock) => lock.chain === chain);
          const askedKey = parsedLock.txid ? lockCoinKey({ chain, txid: parsedLock.txid, vout: parsedLock.vout ?? 0 }) : null;
          const targetLock = (askedKey && matchingLocks.find((lock) => lockCoinKey(lock) === askedKey)) || matchingLocks[0] || null;
          if (targetLock) {
            address = targetLock.address ?? address;
            root = targetLock.root ?? root;
            expectedAmountAtoms = targetLock.amountAtoms ?? parcel.theirAmountAtoms;
            if (!address && !root && targetLock.senderPubkeyHex && targetLock.recipientPubkeyHex && targetLock.refundTimeUnix) {
              if (chain === 'lotus') {
                root = compileLotusHtlcContract(targetLock).root;
              } else {
                address = deriveHtlcContract({ ...targetLock, chain, network: walletNetwork }).address;
              }
            }
            lockTxid ??= targetLock.txid ?? null;
            if (!parsedLock.txid) lockVout = targetLock.vout ?? 0;
          } else if (chain === parcel.theirChain) {
            address = parcel.theirLockAddress ?? address;
            root = parcel.theirLockRoot ?? root;
            expectedAmountAtoms = parcel.theirTerms?.amountAtoms ?? parcel.theirAmountAtoms;
            lockTxid ??= parcel.theirLockOutpoint?.txid ?? null;
            if (!parsedLock.txid) lockVout = parcel.theirLockOutpoint?.vout ?? 0;
          }
        }
      }

      const status = await sender.deriveChainStatus({
        parcel,
        hashLockHex: parcel?.hashLockHex ?? (hashHint || null),
        chain,
        lockTxid,
        lockVout,
        address,
        root,
        expectedAmountAtoms,
      });

      return successResponse(id, {
        swapId: parcel?.swapId ?? askedId,
        chain,
        caip2,
        lockId: params.lockId ?? (status.txid ? `${status.txid}:${lockVout}` : ''),
        ...(Number.isSafeInteger(parcel?.theirRefundUnix)
          ? { claimBeforeUnix: parcel.theirRefundUnix - UNCONFIRMED_SWAP_POLICY.secretRevealCutoffSeconds }
          : {}),
        ...status,
      });
    }

    // -----------------------------------------------------------------------
    // 7. lotus_adaptor*
    // -----------------------------------------------------------------------
    if (
      method === SDK_CROSS_CHAIN_RPC_METHODS.ADAPTOR_PREPARE_POINT ||
      method === SDK_CROSS_CHAIN_RPC_METHODS.ADAPTOR_PRE_SIGN ||
      method === SDK_CROSS_CHAIN_RPC_METHODS.ADAPTOR_COMPLETE
    ) {
      const chain = normalizeChainName(params.chain ?? 'bitcoin');
      if (isUnsupportedNonUtxoChain(chain)) return unsupportedChainResponse(id, chain, passthrough);
      if (!Object.hasOwn(SWAP_CHAINS, chain)) {
        return errorResponse(id, new WalletConnectError('invalid_request', `Unsupported adaptor chain: ${String(params.chain)}`), walletName);
      }
      if (typeof adaptorHandler === 'function') {
        if (method === SDK_CROSS_CHAIN_RPC_METHODS.ADAPTOR_PRE_SIGN || method === SDK_CROSS_CHAIN_RPC_METHODS.ADAPTOR_COMPLETE) {
          await requireCrossChainApproval({
            kind: 'adaptor',
            method,
            role: 'initiator',
            swapId: typeof params.swapId === 'string' ? params.swapId : '',
            chain,
            asset: assetSymbolForChain(chain),
            amountAtoms: params.amountAtoms !== undefined ? String(params.amountAtoms) : '0',
            amountFormatted: params.amountAtoms !== undefined ? formatChainAtoms(chain, parsePositiveAtoms(params.amountAtoms, 'amountAtoms')) : assetSymbolForChain(chain),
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
        new WalletConnectError('unsupported_method', `Adaptor method "${method}" is unavailable; use the HTLC swap methods.`),
        walletName,
      );
    }

    return errorResponse(id, new WalletConnectError('unsupported_method'), walletName);
  } catch (error) {
    if (error instanceof WalletConnectError) return errorResponse(id, error, walletName);
    const msg = error instanceof Error && error.message.trim() ? error.message.trim() : 'Cross-chain swap request failed.';
    return errorResponse(id, new WalletConnectError('invalid_request', msg), walletName);
  }
}
