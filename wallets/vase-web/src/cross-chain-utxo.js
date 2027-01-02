// Headless foreign-chain UTXO HTLC derivation, transaction signing, injectable
// HTTP lookup/broadcast/watcher adapters (BTC, BCH, XEC, DOGE), and canonical
// Lotus HTLC compilation/verification/spending helpers.
//
// Bitcoin-family HTLC scripts are built exclusively by `@givelotus/browser-connect`
// (`buildBitcoinFamilyHtlcScript`, enforcing `OP_SIZE 32 OP_EQUALVERIFY` and Unix
// CLTV timestamps). No local HTLC script builder exists in Vase.
//
// Bitcoin uses P2WSH (bech32); Bitcoin Cash and eCash use P2SH (cashaddr);
// Dogecoin uses P2SH (base58check). Every HTTP call flows through an injectable
// `fetchImpl` so the module is 100% unit-testable offline.

import { schnorr } from '@noble/curves/secp256k1';
import { ripemd160 } from '@noble/hashes/ripemd160';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes, randomBytes } from '@noble/hashes/utils';
import {
  MIN_CLTV_TIMESTAMP_UNIX,
  buildBitcoinFamilyHtlcScript,
  rpcTxidToWireHex,
  wireTxidToRpcHex,
} from '@givelotus/browser-connect/wallet';
import { compileContract, hex as compilerHex, unhex as compilerUnhex } from '@givelotus/compiler/browser';
import { HTLC_CONTRACT_SOURCE } from '@givelotus/compiler/std-sources';
import {
  finalizeTransactionCall,
  prepareTransactionCall,
} from '@givelotus/compiler/transaction-runtime';
import { anySignal } from './any-signal.js';
import { readAgain } from './read-again.js';
import {
  BCH_MAINNET,
  BCH_REGTEST,
  BCH_TESTNET,
  BTC_MAINNET,
  BTC_REGTEST,
  BTC_TESTNET,
  DOGE_MAINNET,
  DOGE_TESTNET,
  SIGHASH_ALL,
  SIGHASH_FORKID,
  XEC_MAINNET,
  XEC_REGTEST,
  XEC_TESTNET,
  decodeAddress,
  encodeAddress,
  internalHashFromBytes,
  lockingScript,
  parseTransaction,
  privateKeyFromSecretBytes,
  publicFromPrivate,
  serializeTransaction,
  sighash,
  signEcdsa,
  transactionId,
} from '@givelotus/nakamoto';
import { LOTUS_SEQUENCE_FINAL } from '@givelotus/nakamoto/lotus';
import { COIN_RENEWAL_POLICY, blocksToSeconds, coinExpiry, coinLifespanFromStatus } from '@givelotus/lotus-wallet';
import { CoreProto } from '@givelotus/chronik-client';
import { DEFAULT_FOREIGN_ENDPOINTS, foreignEndpoints } from './foreign-endpoints.js';
import { isTooManyRequests, sharedServerPace } from './server-pace.js';
import { BLOCKS_PER_DAY } from './swap-policy.js';
import { hadTransaction, isTransientOrQuorumError, sendTx } from './swap-sender.js';

// Minimal push-encoding opcodes for P2SH scriptSig / P2PKH funding scriptSig only.
const OP_0 = 0x00;
/** What an output of Bitcoin Cash with a CashToken starts with, before the token and then the script. */
const CASH_TOKEN_PREFIX = 0xef;
/** The script of every lock there. */
const P2SH_SCRIPT_BYTES = 23;
const OP_PUSHDATA1 = 0x4c;
const OP_PUSHDATA2 = 0x4d;
const OP_1 = 0x51;

const HEX_32_RE = /^[0-9a-fA-F]{64}$/;
const HEX_33_PUBKEY_RE = /^0[23][0-9a-fA-F]{64}$/;
const ZERO_TOKEN_ID = '00'.repeat(32);

/** Of a transaction that can need a higher fee before a block has it: any node lets us send it again with one. */
const REPLACEABLE_SEQUENCE = 0xfffffffd;

export const FOREIGN_UTXO_CHAINS = Object.freeze([
  'bitcoin',
  'bitcoincash',
  'ecash',
  'dogecoin',
]);

export { DEFAULT_FOREIGN_ENDPOINTS };

const CHAIN_DESCRIPTORS = Object.freeze({
  bitcoin: Object.freeze({
    mainnet: BTC_MAINNET,
    testnet: BTC_TESTNET,
    regtest: BTC_REGTEST,
    htlcKind: 'p2wsh',
    htlcEncoding: 'bech32',
    p2pkhEncoding: 'base58check',
    defaultAdapter: 'esplora',
    dustSats: 546n,
    defaultFeeSats: 1500n,
    defaultFeeRateSatPerVbyte: 10n,
    minFeeRateSatPerVbyte: 1n,
    maxFeeRateSatPerVbyte: 200n,
    maxFeeSats: 50_000n,
  }),
  bitcoincash: Object.freeze({
    mainnet: BCH_MAINNET,
    testnet: BCH_TESTNET,
    regtest: BCH_REGTEST,
    htlcKind: 'p2sh',
    htlcEncoding: 'cashaddr',
    p2pkhEncoding: 'cashaddr',
    defaultAdapter: 'chronik',
    dustSats: 546n,
    defaultFeeSats: 1000n,
    defaultFeeRateSatPerVbyte: 2n,
    minFeeRateSatPerVbyte: 1n,
    maxFeeRateSatPerVbyte: 50n,
    maxFeeSats: 20_000n,
  }),
  ecash: Object.freeze({
    mainnet: XEC_MAINNET,
    testnet: XEC_TESTNET,
    regtest: XEC_REGTEST,
    htlcKind: 'p2sh',
    htlcEncoding: 'cashaddr',
    p2pkhEncoding: 'cashaddr',
    defaultAdapter: 'chronik',
    dustSats: 546n,
    defaultFeeSats: 1000n,
    defaultFeeRateSatPerVbyte: 2n,
    minFeeRateSatPerVbyte: 1n,
    maxFeeRateSatPerVbyte: 50n,
    maxFeeSats: 20_000n,
  }),
  dogecoin: Object.freeze({
    mainnet: DOGE_MAINNET,
    testnet: DOGE_TESTNET,
    regtest: Object.freeze({ ...DOGE_TESTNET, network: 'regtest', pubkeyHashVersion: 111, scriptHashVersion: 196, wifVersion: 239 }),
    htlcKind: 'p2sh',
    htlcEncoding: 'base58check',
    p2pkhEncoding: 'base58check',
    defaultAdapter: 'blockbook',
    dustSats: 1_000_000n,
    defaultFeeSats: 10_000_000n,
    defaultFeeRateSatPerVbyte: 20_000n,
    minFeeRateSatPerVbyte: 10_000n,
    maxFeeRateSatPerVbyte: 500_000n,
    maxFeeSats: 100_000_000n,
  }),
});

/** A coin straight out of a mined block can be spent only after this many confirmations. */
export const COINBASE_MATURITY = Object.freeze({ lotus: 100, bitcoin: 100, bitcoincash: 100, ecash: 100, dogecoin: 240 });

function concatBytes(...chunks) {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function displayTxidToInternal(txidHex) {
  if (typeof txidHex !== 'string' || !HEX_32_RE.test(txidHex)) {
    throw new TypeError(`Invalid txid hex: ${String(txidHex)}`);
  }
  const internal = internalHashFromBytes(hexToBytes(rpcTxidToWireHex(txidHex)));
  if (!internal.ok) {
    throw new Error('Failed to parse txid bytes.');
  }
  return internal.value;
}

function internalToDisplayTxid(internalHash) {
  return wireTxidToRpcHex(bytesToHex(internalHash));
}

function toBigIntSats(value, label = 'amountSats') {
  if (typeof value === 'bigint') {
    if (value < 0n) throw new RangeError(`${label} must be non-negative.`);
    return value;
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return BigInt(value);
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    return BigInt(value.trim());
  }
  throw new TypeError(`${label} must be a non-negative integer or bigint.`);
}

function medianOf(values) {
  if (!Array.isArray(values) || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * Minimal Bitcoin Script data push encoding (for P2SH/P2PKH scriptSigs).
 */
export function pushScriptData(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError('Script push data must be a Uint8Array.');
  }
  const len = bytes.byteLength;
  if (len === 0) return Uint8Array.of(OP_0);
  if (len === 1 && bytes[0] >= 1 && bytes[0] <= 16) {
    return Uint8Array.of(0x50 + bytes[0]);
  }
  if (len <= 75) {
    return concatBytes(Uint8Array.of(len), bytes);
  }
  if (len <= 0xff) {
    return concatBytes(Uint8Array.of(OP_PUSHDATA1, len), bytes);
  }
  if (len <= 0xffff) {
    return concatBytes(Uint8Array.of(OP_PUSHDATA2, len & 0xff, (len >>> 8) & 0xff), bytes);
  }
  throw new RangeError(`Script push too large: ${len} bytes`);
}

/**
 * Resolve a foreign UTXO chain descriptor and encoding rules.
 */
export function resolveForeignChain(chain, network = 'mainnet') {
  const key = typeof chain === 'string' ? chain.trim().toLowerCase() : '';
  const entry = Object.hasOwn(CHAIN_DESCRIPTORS, key) ? CHAIN_DESCRIPTORS[key] : null;
  if (!entry) {
    throw new TypeError(`Unsupported foreign UTXO chain: ${String(chain)}`);
  }
  const net = typeof network === 'string' ? network.trim().toLowerCase() : 'mainnet';
  const descriptor = entry[net];
  if (!descriptor) {
    throw new TypeError(`Unsupported network "${network}" for chain "${key}".`);
  }
  return {
    chain: key,
    network: net,
    descriptor,
    htlcKind: entry.htlcKind,
    htlcEncoding: entry.htlcEncoding,
    p2pkhEncoding: entry.p2pkhEncoding,
    defaultAdapter: entry.defaultAdapter,
    dustSats: entry.dustSats,
    defaultFeeSats: entry.defaultFeeSats,
    defaultFeeRateSatPerVbyte: entry.defaultFeeRateSatPerVbyte,
    minFeeRateSatPerVbyte: entry.minFeeRateSatPerVbyte,
    maxFeeRateSatPerVbyte: entry.maxFeeRateSatPerVbyte,
    maxFeeSats: entry.maxFeeSats,
  };
}

/**
 * Compute a wallet-owned fee for a foreign-chain HTLC lock transaction from
 * the wallet's own fee rate (NEVER from page input). Fixed claim/refund fee
 * ladders live in `swap-policy.js`.
 */
export function computeForeignHtlcFee({
  chain,
  network = 'mainnet',
  txKind = 'lock',
  inputCount = 1,
  hasChange = true,
  hasWitnessInputs = false,
  feeRateSatPerVbyte,
}) {
  const info = resolveForeignChain(chain, network);
  let rate = info.defaultFeeRateSatPerVbyte;
  if (feeRateSatPerVbyte !== undefined && feeRateSatPerVbyte !== null) {
    const parsed =
      typeof feeRateSatPerVbyte === 'bigint'
        ? feeRateSatPerVbyte
        : typeof feeRateSatPerVbyte === 'number' && Number.isFinite(feeRateSatPerVbyte) && feeRateSatPerVbyte > 0
          ? BigInt(Math.ceil(feeRateSatPerVbyte))
          : null;
    if (parsed !== null && parsed > 0n) {
      rate = parsed;
    }
  }
  if (rate < info.minFeeRateSatPerVbyte) rate = info.minFeeRateSatPerVbyte;
  if (rate > info.maxFeeRateSatPerVbyte) rate = info.maxFeeRateSatPerVbyte;

  const inputs = Math.max(1, Number.isSafeInteger(inputCount) ? inputCount : 1);
  let estimatedVbytes;
  if (txKind === 'claim') {
    estimatedVbytes = info.htlcKind === 'p2wsh' ? 144 : 313;
  } else if (txKind === 'refund') {
    estimatedVbytes = info.htlcKind === 'p2wsh' ? 136 : 280;
  } else {
    const perInput = info.chain === 'bitcoin' && hasWitnessInputs ? 68 : 148;
    const lockOutput = info.htlcKind === 'p2wsh' ? 43 : 32;
    const changeOutput = hasChange ? 34 : 0;
    estimatedVbytes = 12 + inputs * perInput + lockOutput + changeOutput;
  }

  const minRelayFee = BigInt(estimatedVbytes) * info.minFeeRateSatPerVbyte;
  let feeSats = BigInt(estimatedVbytes) * rate;
  if (feeSats < minRelayFee) feeSats = minRelayFee;
  if (feeSats > info.maxFeeSats) feeSats = info.maxFeeSats;

  return {
    feeSats,
    feeRateSatPerVbyte: rate,
    estimatedVbytes,
    maxFeeSats: info.maxFeeSats,
  };
}

/**
 * What it costs now to move the coins of a swap lock, and whether the user gets them at all: `never` when not even
 * the lowest fee leaves a payment that a node takes, `isDear` when the fee is more than half of the coins.
 */
const moveCost = ({ amount, fee, leastFee, dust }) => ({
  feeAtoms: fee,
  leastFeeAtoms: leastFee,
  never: amount - leastFee < dust,
  isDear: fee * 2n > amount,
});

function resolveForeignFee(info, { txKind, inputCount = 1, hasChange = true, hasWitnessInputs = false, feeRateSatPerVbyte, feeSats }) {
  if (feeSats !== undefined) {
    const explicit = toBigIntSats(feeSats, 'feeSats');
    if (explicit <= 0n) {
      throw new RangeError('feeSats must be positive.');
    }
    return explicit;
  }
  return computeForeignHtlcFee({
    chain: info.chain,
    network: info.network,
    txKind,
    inputCount,
    hasChange,
    hasWitnessInputs,
    feeRateSatPerVbyte,
  }).feeSats;
}

// ---------------------------------------------------------------------------
// Canonical Bitcoin-family HTLC Address Derivation (SDK-owned script builder)
// ---------------------------------------------------------------------------

/** The P2WSH (BTC) or P2SH (BCH/XEC/DOGE) lock of a redeem script: its locking script, script hash and deposit address. */
export function htlcOfScript({ chain, network = 'mainnet', redeemScript }) {
  const info = resolveForeignChain(chain, network);
  const scriptHash =
    info.htlcKind === 'p2wsh'
      ? sha256(redeemScript)
      : ripemd160(sha256(redeemScript));

  const destination = { kind: info.htlcKind, hash: scriptHash };
  const encoded = encodeAddress(destination, info.descriptor, info.htlcEncoding);
  if (!encoded.ok) {
    throw new Error(`Failed to encode ${info.htlcKind} address for ${info.chain}: ${encoded.error.code}`);
  }
  const scriptPubKey = lockingScript(destination);

  return {
    chain: info.chain,
    network: info.network,
    kind: info.htlcKind,
    redeemScript,
    redeemScriptHex: bytesToHex(redeemScript),
    scriptHash,
    scriptHashHex: bytesToHex(scriptHash),
    lockingScript: scriptPubKey,
    lockingScriptHex: bytesToHex(scriptPubKey),
    address: encoded.value,
  };
}

function encodeScriptNumMinimal(n) {
  if (!Number.isSafeInteger(n) || n < 0 || n > 0xffffffff) throw new RangeError(`Invalid CLTV locktime: ${n}`);
  if (n === 0) return Uint8Array.of(0x00);
  if (n >= 1 && n <= 16) return Uint8Array.of(0x50 + n);
  const bytes = [];
  let v = n;
  while (v > 0) {
    bytes.push(v & 0xff);
    v = Math.floor(v / 256);
  }
  if (bytes[bytes.length - 1] & 0x80) bytes.push(0x00);
  return Uint8Array.of(bytes.length, ...bytes);
}

/**
 * The lock script of Vase until 2.8: the one of the SDK without `OP_SIZE <32> OP_EQUALVERIFY` after its first
 * byte, and optionally a block-height CLTV (< 500_000_000). Only for a claim or refund of pre-update records.
 */
const withoutSecretSize = (script) => Uint8Array.of(script[0], ...script.slice(5));

function buildEarlierHtlcScript({ hashLockHex, recipientPubkeyHex, senderPubkeyHex, locktime }) {
  const hash = hexToBytes(hashLockHex.toLowerCase());
  const rec = hexToBytes(recipientPubkeyHex.toLowerCase());
  const snd = hexToBytes(senderPubkeyHex.toLowerCase());
  if (hash.byteLength !== 32 || rec.byteLength !== 33 || snd.byteLength !== 33) {
    throw new TypeError('Invalid HTLC hash or compressed pubkeys.');
  }
  const ltPush = encodeScriptNumMinimal(locktime);
  return concatBytes(
    Uint8Array.of(0x63, 0xa8, 0x20), hash,
    Uint8Array.of(0x88, 0x21), rec,
    Uint8Array.of(0xac, 0x67), ltPush,
    Uint8Array.of(0xb1, 0x75, 0x21), snd,
    Uint8Array.of(0xac, 0x68),
  );
}

/** The lock of these terms, with the script of `@givelotus/browser-connect`. `isEarlierScript`: see `withoutSecretSize`. */
export function deriveHtlcContract({
  chain,
  network = 'mainnet',
  hashLockHex,
  recipientPubkeyHex,
  senderPubkeyHex,
  refundTimeUnix,
  locktime,
  isEarlierScript = false,
}) {
  const effectiveRefundTime = refundTimeUnix ?? locktime;
  const redeemScript =
    isEarlierScript && Number.isSafeInteger(effectiveRefundTime) && effectiveRefundTime > 0 && effectiveRefundTime < 500_000_000
      ? buildEarlierHtlcScript({ hashLockHex, recipientPubkeyHex, senderPubkeyHex, locktime: effectiveRefundTime })
      : (() => {
          const script = buildBitcoinFamilyHtlcScript({
            hashLockHex,
            recipientPubkeyHex,
            senderPubkeyHex,
            refundTimeUnix: effectiveRefundTime,
          });
          return isEarlierScript ? withoutSecretSize(script) : script;
        })();
  return {
    ...htlcOfScript({ chain, network, redeemScript }),
    hashLockHex: hashLockHex.toLowerCase(),
    recipientPubkeyHex: recipientPubkeyHex.toLowerCase(),
    senderPubkeyHex: senderPubkeyHex.toLowerCase(),
    refundTimeUnix: effectiveRefundTime,
    locktime: effectiveRefundTime,
  };
}

// ---------------------------------------------------------------------------
// Headless Foreign-Chain HTLC Transaction Builders & Signers (@givelotus/nakamoto)
// ---------------------------------------------------------------------------

function normalizeHtlcScript(htlcScript) {
  if (htlcScript instanceof Uint8Array && htlcScript.byteLength > 0) {
    return htlcScript;
  }
  if (typeof htlcScript === 'string' && /^[0-9a-fA-F]+$/.test(htlcScript) && htlcScript.length % 2 === 0) {
    return hexToBytes(htlcScript);
  }
  throw new TypeError('htlcScript must be a non-empty Uint8Array or hex string.');
}

function normalizeSecretKey(secretKey) {
  const bytes =
    secretKey instanceof Uint8Array
      ? secretKey
      : typeof secretKey === 'string' && HEX_32_RE.test(secretKey)
        ? hexToBytes(secretKey)
        : null;
  if (!bytes || bytes.byteLength !== 32) {
    throw new TypeError('secretKey must be a 32-byte Uint8Array or 64-char hex string.');
  }
  const key = privateKeyFromSecretBytes(bytes, true);
  if (!key.ok) {
    throw new Error('Invalid secp256k1 private key.');
  }
  return key.value;
}

function decodeDestinationScript(address, descriptor) {
  const decoded = decodeAddress(address, descriptor);
  if (!decoded.ok) {
    throw new Error(`Invalid destination address "${address}" for ${descriptor.family}/${descriptor.network}.`);
  }
  return lockingScript(decoded.value.destination);
}

/** An address of the user in the shape of a lock contract, for `buildAndSignHtlcLockTx`. */
export function p2pkhContractOf({ chain, network = 'mainnet', address }) {
  const script = decodeDestinationScript(address, resolveForeignChain(chain, network).descriptor);
  return { address, lockingScript: script, lockingScriptHex: bytesToHex(script) };
}

function sighashSpecForChain(info, inputKind = 'htlc') {
  if (info.chain === 'bitcoin') {
    return {
      algorithm: inputKind === 'p2pkh' ? 'legacy' : 'bip143',
      hashType: SIGHASH_ALL,
    };
  }
  if (info.chain === 'bitcoincash' || info.chain === 'ecash') {
    return {
      algorithm: 'forkid',
      hashType: SIGHASH_ALL | SIGHASH_FORKID,
    };
  }
  return {
    algorithm: 'legacy',
    hashType: SIGHASH_ALL,
  };
}

function signDigestForChain(privateKey, digest, hashType) {
  const sig = signEcdsa(privateKey, digest);
  if (!sig.ok) {
    throw new Error(`ECDSA signing failed: ${sig.error.code}`);
  }
  return concatBytes(sig.value, Uint8Array.of(hashType & 0xff));
}

/**
 * Build and sign an HTLC claim transaction (spending the OP_IF branch with
 * 32-byte preimage S + recipient signature).
 */
export function buildAndSignHtlcClaimTx({
  chain,
  network = 'mainnet',
  utxo,
  htlcScript,
  preimageHex,
  recipientSecretKey,
  destinationAddress,
  feeRateSatPerVbyte,
  feeSats,
}) {
  const info = resolveForeignChain(chain, network);
  if (!utxo || typeof utxo !== 'object') throw new TypeError('utxo is required.');
  if (typeof preimageHex !== 'string' || !HEX_32_RE.test(preimageHex)) {
    throw new TypeError('preimageHex must be a 64-character hex 32-byte preimage.');
  }

  const scriptBytes = normalizeHtlcScript(htlcScript);
  const preimageBytes = hexToBytes(preimageHex.toLowerCase());
  const privKey = normalizeSecretKey(recipientSecretKey);
  const valueSats = toBigIntSats(utxo.valueSats ?? utxo.value, 'utxo.valueSats');
  const fee = resolveForeignFee(info, { txKind: 'claim', feeRateSatPerVbyte, feeSats, spentValueSats: valueSats });
  const outputValue = valueSats - fee;
  if (outputValue < info.dustSats) {
    throw new RangeError(`${valueSats} sats are too few to move: after a network fee of ${fee} sats the rest is below dust (${info.dustSats} sats).`);
  }

  const destScript = decodeDestinationScript(destinationAddress, info.descriptor);
  const tx = {
    version: 2,
    inputs: [
      {
        prevout: {
          txid: displayTxidToInternal(utxo.txid),
          vout: Number(utxo.vout),
        },
        scriptSig: new Uint8Array(0),
        sequence: REPLACEABLE_SEQUENCE,
      },
    ],
    outputs: [
      {
        value: outputValue,
        scriptPubKey: destScript,
      },
    ],
    locktime: 0,
  };

  const spec = sighashSpecForChain(info, 'htlc');
  const digestRes = sighash(tx, 0, info.descriptor, spec.hashType, {
    algorithm: spec.algorithm,
    scriptCode: scriptBytes,
    amount: valueSats,
    tokenPrefix: utxo.tokenPrefix, // see `withToken`
  });
  if (!digestRes.ok) {
    throw new Error(`Failed to compute HTLC claim sighash: ${digestRes.error.code}`);
  }
  const sigWithHashType = signDigestForChain(privKey, digestRes.value, spec.hashType);

  let signedTx;
  if (info.htlcKind === 'p2wsh') {
    signedTx = {
      ...tx,
      inputs: [
        {
          ...tx.inputs[0],
          scriptSig: new Uint8Array(0),
          witness: [sigWithHashType, preimageBytes, Uint8Array.of(0x01), scriptBytes],
        },
      ],
    };
  } else {
    const scriptSig = concatBytes(
      pushScriptData(sigWithHashType),
      pushScriptData(preimageBytes),
      Uint8Array.of(OP_1),
      pushScriptData(scriptBytes),
    );
    signedTx = {
      ...tx,
      inputs: [{ ...tx.inputs[0], scriptSig }],
    };
  }

  const rawRes = serializeTransaction(signedTx, info.descriptor);
  if (!rawRes.ok) {
    throw new Error(`Failed to serialize HTLC claim tx: ${rawRes.error.code}`);
  }
  const txidRes = transactionId(signedTx, info.descriptor);
  if (!txidRes.ok) {
    throw new Error(`Failed to compute HTLC claim txid: ${txidRes.error.code}`);
  }

  return {
    chain: info.chain,
    network: info.network,
    txid: internalToDisplayTxid(txidRes.value),
    rawTxHex: bytesToHex(rawRes.value),
    outputValueSats: outputValue.toString(),
    feeSats: fee.toString(),
    destinationAddress,
  };
}

/**
 * Build and sign an HTLC refund transaction (spending the OP_ELSE CLTV branch
 * after Unix timestamp `locktime` using the sender's key).
 */
export function buildAndSignHtlcRefundTx({
  chain,
  network = 'mainnet',
  utxo,
  htlcScript,
  locktime,
  refundTimeUnix,
  senderSecretKey,
  destinationAddress,
  feeRateSatPerVbyte,
  feeSats,
}) {
  const info = resolveForeignChain(chain, network);
  const effectiveLocktime = refundTimeUnix ?? locktime;
  if (!utxo || typeof utxo !== 'object') throw new TypeError('utxo is required.');
  // A lock of Vase until 2.8 can end at a block height. Those are below `MIN_CLTV_TIMESTAMP_UNIX`.
  if (!Number.isSafeInteger(effectiveLocktime) || effectiveLocktime <= 0 || effectiveLocktime > 0xffffffff) {
    throw new RangeError('locktime must be a block height or a Unix timestamp up to 4294967295.');
  }

  const scriptBytes = normalizeHtlcScript(htlcScript);
  const privKey = normalizeSecretKey(senderSecretKey);
  const valueSats = toBigIntSats(utxo.valueSats ?? utxo.value, 'utxo.valueSats');
  const fee = resolveForeignFee(info, { txKind: 'refund', feeRateSatPerVbyte, feeSats, spentValueSats: valueSats });
  const outputValue = valueSats - fee;
  if (outputValue < info.dustSats) {
    throw new RangeError(`${valueSats} sats are too few to move: after a network fee of ${fee} sats the rest is below dust (${info.dustSats} sats).`);
  }

  const destScript = decodeDestinationScript(destinationAddress, info.descriptor);
  const tx = {
    version: 2,
    inputs: [
      {
        prevout: {
          txid: displayTxidToInternal(utxo.txid),
          vout: Number(utxo.vout),
        },
        scriptSig: new Uint8Array(0),
        sequence: REPLACEABLE_SEQUENCE, // also enables nLockTime / CLTV
      },
    ],
    outputs: [
      {
        value: outputValue,
        scriptPubKey: destScript,
      },
    ],
    locktime: effectiveLocktime,
  };

  const spec = sighashSpecForChain(info, 'htlc');
  const digestRes = sighash(tx, 0, info.descriptor, spec.hashType, {
    algorithm: spec.algorithm,
    scriptCode: scriptBytes,
    amount: valueSats,
    tokenPrefix: utxo.tokenPrefix, // see `withToken`
  });
  if (!digestRes.ok) {
    throw new Error(`Failed to compute HTLC refund sighash: ${digestRes.error.code}`);
  }
  const sigWithHashType = signDigestForChain(privKey, digestRes.value, spec.hashType);

  let signedTx;
  if (info.htlcKind === 'p2wsh') {
    signedTx = {
      ...tx,
      inputs: [
        {
          ...tx.inputs[0],
          scriptSig: new Uint8Array(0),
          witness: [sigWithHashType, new Uint8Array(0), scriptBytes],
        },
      ],
    };
  } else {
    const scriptSig = concatBytes(
      pushScriptData(sigWithHashType),
      Uint8Array.of(OP_0),
      pushScriptData(scriptBytes),
    );
    signedTx = {
      ...tx,
      inputs: [{ ...tx.inputs[0], scriptSig }],
    };
  }

  const rawRes = serializeTransaction(signedTx, info.descriptor);
  if (!rawRes.ok) {
    throw new Error(`Failed to serialize HTLC refund tx: ${rawRes.error.code}`);
  }
  const txidRes = transactionId(signedTx, info.descriptor);
  if (!txidRes.ok) {
    throw new Error(`Failed to compute HTLC refund txid: ${txidRes.error.code}`);
  }

  return {
    chain: info.chain,
    network: info.network,
    txid: internalToDisplayTxid(txidRes.value),
    rawTxHex: bytesToHex(rawRes.value),
    outputValueSats: outputValue.toString(),
    feeSats: fee.toString(),
    locktime: effectiveLocktime,
    destinationAddress,
  };
}

/**
 * Build and sign an HTLC funding transaction from P2PKH / P2WPKH UTXOs
 * controlled by `senderSecretKey`, paying `amountSats` to `htlcContract`.
 */
/**
 * The coins that a lock of `amountSats` spends, and the fee that the user pays with them: also what is too small to
 * come back as change. The approval shows this fee, and `buildAndSignHtlcLockTx` pays it.
 */
export function planHtlcLock({ chain, network = 'mainnet', utxos, amountSats, hasChange = true, feeRateSatPerVbyte, feeSats }) {
  const info = resolveForeignChain(chain, network);
  const lockAmount = toBigIntSats(amountSats, 'amountSats');
  const valueOf = (u) => toBigIntSats(u?.valueSats ?? u?.value ?? 0, 'utxo.valueSats');
  const orderedUtxos = [...utxos].sort(
    (a, b) => Number(a?.confirmed === false) - Number(b?.confirmed === false) || Number(valueOf(b) - valueOf(a)),
  );
  const selected = [];
  let totalIn = 0n;
  let fee = 0n;
  for (const u of orderedUtxos) {
    const valueSats = valueOf(u);
    selected.push({
      txid: u.txid,
      vout: Number(u.vout),
      valueSats,
      witness: Boolean(u.witness ?? (info.chain === 'bitcoin' && u.scriptType === 'p2wpkh')),
    });
    totalIn += valueSats;
    fee = resolveForeignFee(info, {
      txKind: 'lock',
      inputCount: selected.length,
      hasChange,
      hasWitnessInputs: selected.every((s) => s.witness),
      feeRateSatPerVbyte,
      feeSats,
    });
    if (totalIn >= lockAmount + fee) break;
  }
  if (totalIn < lockAmount + fee) {
    throw new RangeError(`Insufficient UTXO funds: have ${totalIn} sats, need ${lockAmount + fee} sats.`);
  }
  const rest = totalIn - lockAmount - fee;
  const changeSats = hasChange && rest >= info.dustSats ? rest : 0n;
  return { selected, changeSats, feeSats: totalIn - lockAmount - changeSats };
}

export function buildAndSignHtlcLockTx({
  chain,
  network = 'mainnet',
  utxos,
  htlcContract,
  amountSats,
  senderSecretKey,
  changeAddress,
  feeRateSatPerVbyte,
  feeSats,
  sequence = 0xfffffffe,
}) {
  const info = resolveForeignChain(chain, network);
  if (!Array.isArray(utxos) || utxos.length === 0) {
    throw new TypeError('At least one funding UTXO is required.');
  }
  if (!htlcContract?.lockingScript) {
    throw new TypeError('htlcContract with lockingScript is required.');
  }

  const privKey = normalizeSecretKey(senderSecretKey);
  const pubRes = publicFromPrivate(privKey);
  if (!pubRes.ok) throw new Error('Failed to derive public key from senderSecretKey.');
  const compressedPub = new Uint8Array(pubRes.value.compressed);
  const pubkeyHash = ripemd160(sha256(compressedPub));
  const p2pkhScript = lockingScript({ kind: 'p2pkh', hash: pubkeyHash });

  const lockAmount = toBigIntSats(amountSats, 'amountSats');
  if (lockAmount < info.dustSats) {
    throw new RangeError(`HTLC lock amount (${lockAmount} sats) is below dust (${info.dustSats} sats).`);
  }

  const { selected, changeSats, feeSats: fee } = planHtlcLock({
    chain, network, utxos, amountSats: lockAmount, hasChange: Boolean(changeAddress), feeRateSatPerVbyte, feeSats,
  });

  const outputs = [
    {
      value: lockAmount,
      scriptPubKey: htlcContract.lockingScript,
    },
  ];
  if (changeSats > 0n) {
    outputs.push({
      value: changeSats,
      scriptPubKey: decodeDestinationScript(changeAddress, info.descriptor),
    });
  }

  const unsignedTx = {
    version: 2,
    inputs: selected.map((u) => ({
      prevout: { txid: displayTxidToInternal(u.txid), vout: u.vout },
      scriptSig: new Uint8Array(0),
      sequence,
    })),
    outputs,
    locktime: 0,
  };

  const signedInputs = selected.map((u, idx) => {
    const isSegwit = info.chain === 'bitcoin' && u.witness;
    const spec = sighashSpecForChain(info, isSegwit ? 'p2wpkh' : 'p2pkh');
    const digestRes = sighash(unsignedTx, idx, info.descriptor, spec.hashType, {
      algorithm: spec.algorithm,
      scriptCode: p2pkhScript,
      amount: u.valueSats,
    });
    if (!digestRes.ok) {
      throw new Error(`Failed to compute funding input ${idx} sighash: ${digestRes.error.code}`);
    }
    const sigWithHashType = signDigestForChain(privKey, digestRes.value, spec.hashType);
    if (isSegwit) {
      return {
        ...unsignedTx.inputs[idx],
        scriptSig: new Uint8Array(0),
        witness: [sigWithHashType, compressedPub],
      };
    }
    return {
      ...unsignedTx.inputs[idx],
      scriptSig: concatBytes(pushScriptData(sigWithHashType), pushScriptData(compressedPub)),
    };
  });

  const signedTx = { ...unsignedTx, inputs: signedInputs };
  const rawRes = serializeTransaction(signedTx, info.descriptor);
  if (!rawRes.ok) {
    throw new Error(`Failed to serialize HTLC lock tx: ${rawRes.error.code}`);
  }
  const txidRes = transactionId(signedTx, info.descriptor);
  if (!txidRes.ok) {
    throw new Error(`Failed to compute HTLC lock txid: ${txidRes.error.code}`);
  }

  return {
    chain: info.chain,
    network: info.network,
    txid: internalToDisplayTxid(txidRes.value),
    vout: 0,
    rawTxHex: bytesToHex(rawRes.value),
    amountSats: lockAmount.toString(),
    changeSats: changeSats.toString(),
    feeSats: fee.toString(),
    htlcAddress: htlcContract.address,
    lockingScriptHex: htlcContract.lockingScriptHex,
    // Every coin of the lock, `txid:vout` and its value, so the sender finds the lock even if its txid changes.
    lockInputs: Object.fromEntries(selected.map((u) => [`${u.txid}:${u.vout}`, u.valueSats.toString()])),
  };
}

/**
 * Find the 32-byte secret of `expectedHashLockHex` anywhere in raw transaction bytes. Every
 * position is tried: whoever claims our lock chooses how the secret is pushed, and must not be
 * able to hide it from us.
 */
function findPreimage(bytes, expectedHashLockHex) {
  if (typeof expectedHashLockHex !== 'string' || !HEX_32_RE.test(expectedHashLockHex)) {
    throw new TypeError('expectedHashLockHex must be a 64-char SHA-256 hex string.');
  }
  const target = hexToBytes(expectedHashLockHex);
  for (let i = 0; i + 32 <= bytes.byteLength; i += 1) {
    const candidate = bytes.subarray(i, i + 32);
    const hash = sha256(candidate);
    if (hash.every((byte, at) => byte === target[at])) return bytesToHex(candidate);
  }
  return null;
}

/** Extract the preimage of `expectedHashLockHex` from a raw Bitcoin-family transaction. */
export function extractPreimageFromTx({ chain, network = 'mainnet', rawTxHex, expectedHashLockHex }) {
  resolveForeignChain(chain, network);
  return findPreimage(hexToBytes(rawTxHex), expectedHashLockHex);
}

// ---------------------------------------------------------------------------
// Canonical Lotus HTLC Helpers (@givelotus/compiler + Chronik)
// ---------------------------------------------------------------------------

/** Normalize a 32-byte x-only or 33-byte compressed secp256k1 pubkey to 64-char x-only hex. */
export function toLotusXOnlyPubkeyHex(pubkeyHex) {
  if (typeof pubkeyHex !== 'string') {
    throw new TypeError('Lotus pubkey must be a 32-byte x-only or 33-byte compressed hex string.');
  }
  const clean = pubkeyHex.trim().toLowerCase();
  if (HEX_32_RE.test(clean)) return clean;
  if (HEX_33_PUBKEY_RE.test(clean)) return clean.slice(2);
  throw new TypeError('Lotus pubkey must be a 32-byte x-only or 33-byte compressed hex string.');
}

/**
 * Compile the canonical Lotus HTLC contract via `@givelotus/compiler` to derive
 * its deterministic MAST branch root (`artifact.policy.root`).
 */
export function compileLotusHtlcContract({
  recipientPubkeyHex,
  senderPubkeyHex,
  hashLockHex,
  refundTimeUnix,
}) {
  if (typeof hashLockHex !== 'string' || !HEX_32_RE.test(hashLockHex)) {
    throw new TypeError('hashLockHex must be a 32-byte (64-char hex) SHA-256 hash.');
  }
  if (
    typeof refundTimeUnix !== 'number' ||
    !Number.isSafeInteger(refundTimeUnix) ||
    refundTimeUnix < MIN_CLTV_TIMESTAMP_UNIX ||
    refundTimeUnix > 0xffffffff
  ) {
    throw new RangeError(`refundTimeUnix must be a Unix timestamp in [${MIN_CLTV_TIMESTAMP_UNIX}, 4294967295].`);
  }
  const recipientXOnlyHex = toLotusXOnlyPubkeyHex(recipientPubkeyHex);
  const senderXOnlyHex = toLotusXOnlyPubkeyHex(senderPubkeyHex);
  const secretHash = hashLockHex.toLowerCase();
  const artifact = compileContract(HTLC_CONTRACT_SOURCE, {
    contract: 'HTLC',
    bindings: {
      HTLC: {
        recipient: recipientXOnlyHex,
        refund_key: senderXOnlyHex,
        secret_hash: secretHash,
        refund_time: BigInt(refundTimeUnix),
      },
    },
  });
  return {
    artifact,
    root: artifact.policy.root,
    recipientXOnlyHex,
    senderXOnlyHex,
    hashLockHex: secretHash,
    refundTimeUnix,
  };
}

/**
 * Read tip height and Median Time Past (MTP) from Lotus Chronik.
 */
export async function readLotusTipInfo(chronik) {
  const status = await chronik.status();
  const tipHeight = Number(status?.indexedAnchor?.height ?? status?.authoritativeAnchor?.height ?? 0);
  if (!Number.isSafeInteger(tipHeight) || tipHeight < 0) {
    throw new Error('Lotus Chronik did not report a valid tip height.');
  }
  const startHeight = Math.max(0, tipHeight - 10);
  // One by one: the relay in front of the public nodes serves /block/<height> and not /blocks/<from>/<to>.
  const heights = Array.from({ length: tipHeight - startHeight + 1 }, (_, i) => startHeight + i);
  const timestamps = (await Promise.all(heights.map((height) => chronik.block(height))))
    .map((b) => Number(b?.blockInfo?.timestamp ?? 0))
    .filter((t) => Number.isFinite(t) && t > 0);
  const medianTimePast = medianOf(timestamps);
  return { height: tipHeight, medianTimePast, status };
}

/**
 * Until when (unix time) nobody but its owner can take a Lotus coin. From its expiry height on anyone
 * can, without a signature. Blocks can come faster than planned, so this is as long before the expiry
 * as `COIN_RENEWAL_POLICY` calls urgent. `expiryHeight`: without one, that of a coin made now with the
 * lowest fee. Null when the server does not publish how long coins live.
 */
export function lotusCoinSafeUntil({ status, medianTimePast }, expiryHeight) {
  const lifespan = coinLifespanFromStatus(status?.coinLifespan, status?.rentAtomsPerBlockQ32);
  if (!lifespan) return null;
  const { renewFromHeight } = coinExpiry(Number(expiryHeight ?? lifespan.height + 1 + lifespan.minBlocks), lifespan, {
    ...COIN_RENEWAL_POLICY,
    renewWithinMinLifespanDivisor: COIN_RENEWAL_POLICY.urgentWithinMinLifespanDivisor,
  });
  return medianTimePast + blocksToSeconds(renewFromHeight - lifespan.height, lifespan);
}

function isNotFoundChronikError(err) {
  if (!err || typeof err !== 'object') return false;
  if (err.status === 404 || err.code === 'not_found') return true;
  return /\b404\b|not found/i.test(String(err.message ?? ''));
}

function isStaleSnapshotChronikError(err) {
  if (!err || typeof err !== 'object') return false;
  if (err.code === 'snapshot_changed' || err.code === 'stale_snapshot' || err.status === 409) {
    return true;
  }
  return /snapshot|stale/i.test(String(err.message ?? ''));
}

/** The output of a Lotus transaction in a block, or null when it is not there. */
export async function fetchLotusOutputRecord(chronik, txid, vout) {
  if (typeof chronik?.output !== 'function') return null;
  try {
    const resp = await chronik.output(txid, vout);
    return resp?.output ?? null;
  } catch (err) {
    if (isNotFoundChronikError(err)) return null;
    throw err;
  }
}

/** How deep in the chain a Lotus transaction is: 1 in the last block, 0 while no block has it. */
export async function readLotusTxDepth(chronik, txid) {
  const height = (await fetchLotusOutputRecord(chronik, txid, 0))?.creation?.height;
  if (height === undefined) return 0;
  return Number((await chronik.status()).indexedAnchor.height) - Number(height) + 1;
}

async function collectAllLotusBranchRecords(chronik, kind, root, { pageSize = 100, stopWhen } = {}) {
  const queryFn =
    kind === 'utxos'
      ? chronik?.branchUtxos?.bind(chronik)
      : chronik?.branchOutputs?.bind(chronik);
  if (typeof queryFn !== 'function') {
    return { confirmed: [], unconfirmed: [] };
  }
  const unwrap = (entry) => (entry && typeof entry === 'object' && 'record' in entry ? entry.record : entry);

  const mayReadAgain = readAgain(5);
  for (;;) {
    const confirmed = [];
    const unconfirmed = [];
    const seenUnconfirmed = new Set();
    const seenCursors = new Set();
    let cursor;
    let snapshotToken;
    let stale = false;
    let foundEarly = false;

    for (;;) {
      const query = {
        anyBranch: [root],
        pageSize,
        ...(cursor ? { cursor } : {}),
      };
      const opts = snapshotToken ? { snapshotToken } : undefined;
      let resp;
      try {
        resp = opts ? await queryFn(query, opts) : await queryFn(query);
      } catch (err) {
        if (snapshotToken && isStaleSnapshotChronikError(err) && mayReadAgain(snapshotToken)) {
          stale = true;
          break;
        }
        throw err;
      }
      if (!snapshotToken && typeof resp?.snapshotToken === 'string' && resp.snapshotToken) {
        snapshotToken = resp.snapshotToken;
      }
      for (const entry of resp?.items ?? []) {
        const rec = unwrap(entry);
        if (!rec) continue;
        confirmed.push(rec);
        if (typeof stopWhen === 'function' && stopWhen(rec)) {
          foundEarly = true;
        }
      }
      for (const entry of resp?.unconfirmedItems ?? []) {
        const rec = unwrap(entry);
        if (!rec) continue;
        const key = `${String(rec.txid ?? '').toLowerCase()}:${Number(rec.outIdx ?? -1)}`;
        if (!seenUnconfirmed.has(key)) {
          seenUnconfirmed.add(key);
          unconfirmed.push(rec);
        }
      }
      if (foundEarly) break;
      const nextCursor = typeof resp?.nextCursor === 'string' ? resp.nextCursor : '';
      if (resp?.exhausted === true || !nextCursor || seenCursors.has(nextCursor)) {
        break;
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }

    if (!stale) {
      return { confirmed, unconfirmed };
    }
  }
}

function isExclusiveLotusNativeOutput(rec, expectedRoot) {
  return Boolean(
    rec &&
      rec.flags === 0 &&
      rec.hasToken === false &&
      rec.tokenId === ZERO_TOKEN_ID &&
      rec.hasState === false &&
      rec.isBurn === false &&
      Array.isArray(rec.branches) &&
      rec.branches.length === 1 &&
      String(rec.branches[0]).toLowerCase() === expectedRoot &&
      Array.isArray(rec.paths) &&
      rec.paths.length === 1 &&
      Array.isArray(rec.paths[0]) &&
      rec.paths[0].length === 1 &&
      rec.paths[0][0] === 0,
  );
}

/**
 * Inspect the Lotus chain via the wallet's own Chronik connection for an
 * unspent exclusive-branch output at `root` matching `expectedAmountAtoms`.
 * Uses direct `txid:vout` lookup when known and paginates all Chronik pages
 * so pre-mined dust outputs at `root` can never hide the lock.
 * A claim needs no clock and no depth: it passes `includeTipInfo: false`.
 * Anyone can send coins of the same amount to `root`, and each of them is locked on the same terms. The lock is
 * the first one that `isGood(utxo, tip)` accepts, or else the oldest. Without `isGood`: one that can be spent now.
 */
export async function inspectLotusHtlcLock({
  chronik,
  root,
  expectedAmountAtoms,
  txid,
  vout,
  includeTipInfo = true,
  isGood = (utxo) => !utxo.blocksUntilSpendable,
}) {
  const expectedValue = expectedAmountAtoms !== undefined && expectedAmountAtoms !== null
    ? toBigIntSats(expectedAmountAtoms, 'expectedAmountAtoms')
    : null;
  const targetTxid = typeof txid === 'string' && HEX_32_RE.test(txid) ? txid.toLowerCase() : null;
  const targetVout = Number.isInteger(vout) && vout >= 0 ? vout : null;
  const expectedRoot = String(root ?? '').toLowerCase();

  const readStatus = async () => {
    const status = await chronik.status();
    return { height: Number(status?.indexedAnchor?.height ?? 0), medianTimePast: 0, status };
  };
  const tip = await (includeTipInfo ? readLotusTipInfo(chronik) : readStatus());
  const { height: tipHeight, medianTimePast, status } = tip;

  const isUnspentLock = (rec) => {
    if (!isExclusiveLotusNativeOutput(rec, expectedRoot)) return false;
    if (rec.spend !== undefined || rec.unconfirmedSpend !== undefined) return false;
    return expectedValue === null || BigInt(rec.value) === expectedValue;
  };
  const matchesFilter = (rec) => {
    if (!isUnspentLock(rec)) return false;
    if (targetTxid !== null && String(rec.txid).toLowerCase() !== targetTxid) return false;
    if (targetVout !== null && Number(rec.outIdx) !== targetVout) return false;
    return true;
  };

  const buildConfirmedResult = async (rec) => {
    const creationHeight = Number(rec.creation?.height ?? 0);
    const confirmations = creationHeight >= 0 && tipHeight >= creationHeight ? tipHeight - creationHeight + 1 : 0;
    let finalized;
    try {
      const blk = await chronik.block(creationHeight);
      finalized = Boolean(blk?.blockInfo?.isFinal);
    } catch {
      finalized = false;
    }
    return {
      found: true,
      tipHeight,
      medianTimePast,
      status,
      utxo: {
        txid: rec.txid.toLowerCase(),
        vout: Number(rec.outIdx),
        valueAtoms: BigInt(rec.value),
        height: creationHeight,
        confirmations,
        finalized,
        blocksUntilSpendable: rec.creation?.txIndex === 0 ? Math.max(0, COINBASE_MATURITY.lotus - confirmations) : 0,
        expiryHeight: rec.expiryHeight,
        coin: {
          flags: 0,
          value: BigInt(rec.value),
          branches: [expectedRoot],
          paths: [[0]],
        },
      },
    };
  };

  const buildUnconfirmedResult = (rec) => ({
    found: true,
    tipHeight,
    medianTimePast,
    status,
    utxo: {
      txid: rec.txid.toLowerCase(),
      vout: Number(rec.outIdx),
      valueAtoms: BigInt(rec.value),
      height: 0,
      confirmations: 0,
      finalized: false,
      blocksUntilSpendable: 0,
      coin: {
        flags: 0,
        value: BigInt(rec.value),
        branches: [expectedRoot],
        paths: [[0]],
      },
    },
  });

  // 1. Direct outpoint lookup when txid:vout is known (O(1) regardless of dust count).
  if (targetTxid !== null && targetVout !== null) {
    const direct = await fetchLotusOutputRecord(chronik, targetTxid, targetVout);
    if (direct) {
      if (!matchesFilter(direct)) {
        return {
          found: false,
          tipHeight,
          medianTimePast,
          status,
          utxo: null,
        };
      }
      if (direct.creation && direct.creation.height !== undefined) {
        return buildConfirmedResult(direct);
      }
      return buildUnconfirmedResult(direct);
    }
  }

  // 2. Full paginated branchUtxos scan across every page.
  const { confirmed, unconfirmed } = await collectAllLotusBranchRecords(
    chronik,
    'utxos',
    expectedRoot,
    targetTxid !== null ? { stopWhen: matchesFilter } : {},
  );

  const largestThenOldest = (a, b) => {
    const more = BigInt(b.value) - BigInt(a.value);
    return more === 0n ? Number(a.creation?.height ?? 0) - Number(b.creation?.height ?? 0) : more > 0n ? 1 : -1;
  };

  // After a reorg the lock can be on the chain under another txid than the saved one.
  const isLock =
    targetTxid !== null &&
    expectedValue !== null &&
    ![...confirmed, ...unconfirmed].some((rec) => String(rec.txid).toLowerCase() === targetTxid)
      ? isUnspentLock
      : matchesFilter;

  let oldest = null;
  for (const [records, build] of [[confirmed, buildConfirmedResult], [unconfirmed, buildUnconfirmedResult]]) {
    for (const rec of records.filter(isLock).sort(largestThenOldest)) {
      const result = await build(rec);
      if (await isGood(result.utxo, tip)) return result;
      oldest ??= result;
    }
  }
  if (oldest) return oldest;

  return {
    found: false,
    tipHeight,
    medianTimePast,
    status,
    utxo: null,
  };
}

/** The names under which a Lotus Chronik can know a transaction. */
function lotusLookupIds(chronik, txid) {
  const lower = txid.toLowerCase();
  const reversedId = lower.match(/../g).reverse().join('');
  return new Set([typeof chronik.coreHashFromDigest === 'function' ? chronik.coreHashFromDigest(lower) : lower, lower, reversedId]);
}

/** Whether a Lotus Chronik has this transaction in a block or in its mempool. */
async function isLotusTxKnown(chronik, txid) {
  for (const lookupId of lotusLookupIds(chronik, txid)) {
    try {
      await chronik.rawTx(lookupId);
      return true;
    } catch (err) {
      if (!isNotFoundChronikError(err)) throw err;
    }
  }
  return false;
}

/** Extract the preimage of `expectedHashLockHex` from raw Lotus transaction bytes. */
export function extractPreimageFromLotusWire(wireBytes, expectedHashLockHex) {
  return wireBytes instanceof Uint8Array ? findPreimage(wireBytes, expectedHashLockHex) : null;
}

/**
 * Watch a Lotus HTLC output for spends and extract any revealed 32-byte preimage.
 * Uses direct `txid:vout` lookup when known (verifying exclusive ownership at
 * `root` and optional `expectedAmountAtoms`) and paginates all `branchOutputs`
 * pages so dust outputs at `root` can never hide the spend or preimage.
 */
export async function watchLotusHtlcSpend({
  chronik,
  root,
  txid,
  vout = 0,
  expectedHashLockHex = null,
  expectedAmountAtoms = undefined,
}) {
  const targetTxid = typeof txid === 'string' && HEX_32_RE.test(txid) ? txid.toLowerCase() : null;
  const targetVout = Number.isInteger(Number(vout)) && Number(vout) >= 0 ? Number(vout) : 0;
  const expectedRoot = typeof root === 'string' ? root.trim().toLowerCase() : '';
  const expectedValue =
    expectedAmountAtoms !== undefined && expectedAmountAtoms !== null
      ? toBigIntSats(expectedAmountAtoms, 'expectedAmountAtoms')
      : null;
  if (!HEX_32_RE.test(expectedRoot)) {
    return { spent: false, confirmed: false, spendTxid: null, preimageHex: null, spendTxRead: false };
  }

  const matchesLockRecord = (rec) => {
    if (!isExclusiveLotusNativeOutput(rec, expectedRoot)) return false;
    if (expectedValue !== null && BigInt(rec.value) !== expectedValue) return false;
    return true;
  };
  const confirmedSpendTxidOf = (rec) =>
    rec?.spend?.transaction?.txid ?? rec?.spend?.txid ?? null;
  const spendTxidOf = (rec) =>
    confirmedSpendTxidOf(rec) ?? rec?.unconfirmedSpend?.txid ?? null;
  const wantsPreimage = Boolean(expectedHashLockHex && HEX_32_RE.test(expectedHashLockHex));

  const extractPreimageForSpend = async (spendTxid) => {
    if (!spendTxid || !wantsPreimage) {
      return { preimageHex: null, spendTxRead: !wantsPreimage, error: null };
    }
    let spendTxRead = false;
    let spendLocktime;
    let lastError = null;
    for (const lookupId of lotusLookupIds(chronik, spendTxid)) {
      try {
        const raw = await chronik.rawTx(lookupId);
        if (
          typeof raw?.rawTx === 'string' &&
          raw.rawTx.length >= 66 &&
          raw.rawTx.length % 2 === 0 &&
          /^[0-9a-fA-F]+$/.test(raw.rawTx)
        ) {
          spendTxRead = true;
          const wire = hexToBytes(raw.rawTx);
          spendLocktime = Number(new DataView(wire.buffer, wire.byteOffset).getBigUint64(4, true) >> 8n); // version:u32 || lock:u64
          const found = extractPreimageFromLotusWire(wire, expectedHashLockHex);
          if (found) return { preimageHex: found, spendTxRead: true, spendLocktime, error: null };
        }
      } catch (err) {
        lastError = err;
      }
    }
    return { preimageHex: null, spendTxRead, spendLocktime, error: spendTxRead ? null : lastError };
  };

  const readSpendDepth = async (spendTxid, isConfirmed) => {
    if (!spendTxid || !isConfirmed) return { confirmations: 0, finalized: false };
    try {
      const out0 = await fetchLotusOutputRecord(chronik, spendTxid, 0);
      const creationHeight = Number(out0?.creation?.height ?? -1);
      if (creationHeight < 0) return { confirmations: 1, finalized: false };
      const st = await chronik.status();
      const tipHeight = Number(st?.indexedAnchor?.height ?? 0);
      const confirmations = tipHeight >= creationHeight ? tipHeight - creationHeight + 1 : 1;
      let finalized = false;
      try {
        const blk = await chronik.block(creationHeight);
        finalized = Boolean(blk?.blockInfo?.isFinal);
      } catch {
        finalized = false;
      }
      return { confirmations, finalized };
    } catch {
      return { confirmations: 1, finalized: false };
    }
  };

  // 1. Direct outpoint lookup when txid:vout is known (O(1) regardless of dust count).
  //    MUST verify the output belongs exclusively to `expectedRoot` (and matches
  //    `expectedAmountAtoms` when given) so a spoofed unrelated outpoint can never
  //    be mistaken for a spend of the HTLC lock.
  if (targetTxid !== null) {
    const direct = await fetchLotusOutputRecord(chronik, targetTxid, targetVout);
    if (direct) {
      if (!matchesLockRecord(direct)) {
        return { spent: false, confirmed: false, confirmations: 0, finalized: false, spendTxid: null, preimageHex: null, spendTxRead: false };
      }
      const confirmedId = confirmedSpendTxidOf(direct)?.toLowerCase() ?? null;
      const spendTxid = spendTxidOf(direct)?.toLowerCase() ?? null;
      if (spendTxid) {
        const { preimageHex, spendTxRead, spendLocktime, error } = await extractPreimageForSpend(spendTxid);
        const depth = await readSpendDepth(spendTxid, Boolean(confirmedId));
        return {
          spent: true,
          confirmed: Boolean(confirmedId),
          confirmations: depth.confirmations,
          finalized: depth.finalized,
          spendTxid,
          preimageHex,
          spendTxRead,
          spendLocktime,
          lockTxid: targetTxid,
          ...(error ? { spendTxError: error instanceof Error ? error.message : String(error) } : {}),
        };
      }
      // `GET /outputs/:txid/:vout` is confirmed-index only and may omit mempool
      // `unconfirmedSpend`; fall through to paginated `branchOutputs` below.
    }
  }

  // 2. Full paginated branchOutputs scan across every page.
  const { confirmed, unconfirmed } = await collectAllLotusBranchRecords(
    chronik,
    'outputs',
    expectedRoot,
    {
      stopWhen:
        targetTxid !== null
          ? (rec) =>
              matchesLockRecord(rec) &&
              String(rec?.txid ?? '').toLowerCase() === targetTxid &&
              Number(rec?.outIdx) === targetVout
          : undefined,
    },
  );
  const records = [...confirmed, ...unconfirmed].filter((rec) => matchesLockRecord(rec));

  const savedTxidIsGone =
    targetTxid !== null &&
    expectedValue !== null &&
    !records.some((rec) => String(rec.txid ?? '').toLowerCase() === targetTxid);
  if (targetTxid !== null && !savedTxidIsGone) {
    const match = records.find(
      (rec) =>
        String(rec.txid ?? '').toLowerCase() === targetTxid &&
        Number(rec.outIdx) === targetVout &&
        Boolean(spendTxidOf(rec)),
    );
    if (!match) {
      return { spent: false, confirmed: false, spendTxid: null, preimageHex: null, spendTxRead: false };
    }
    const confirmedId = confirmedSpendTxidOf(match)?.toLowerCase() ?? null;
    const spendTxid = spendTxidOf(match).toLowerCase();
    const { preimageHex, spendTxRead, spendLocktime, error } = await extractPreimageForSpend(spendTxid);
    const depth = await readSpendDepth(spendTxid, Boolean(confirmedId));
    return {
      spent: true,
      confirmed: Boolean(confirmedId),
      confirmations: depth.confirmations,
      finalized: depth.finalized,
      spendTxid,
      preimageHex,
      spendTxRead,
      spendLocktime,
      lockTxid: targetTxid,
      ...(error ? { spendTxError: error instanceof Error ? error.message : String(error) } : {}),
    };
  }

  // No txid hint, or one that is not on the chain (any more): scan spent records preferring one that reveals the expected preimage
  // (confirmed over unconfirmed) so a spent dust output cannot hide the real claim spend.
  const spentRecords = records.filter((rec) => Boolean(spendTxidOf(rec)));
  // Without a txid nobody knows which of several coins is the lock: it is over only when all of them are spent.
  const depthOf = (spendTxid, isConfirmed) =>
    (spentRecords.length === records.length ? readSpendDepth(spendTxid, isConfirmed) : { confirmations: 0, finalized: false });
  if (spentRecords.length === 0) {
    return { spent: false, confirmed: false, spendTxid: null, preimageHex: null, spendTxRead: false };
  }
  if (wantsPreimage) {
    let unconfirmedClaim = null;
    let allReadable = true;
    let firstUnreadable = null;
    for (const rec of spentRecords) {
      const confirmedId = confirmedSpendTxidOf(rec)?.toLowerCase() ?? null;
      const spendTxid = spendTxidOf(rec).toLowerCase();
      const { preimageHex, spendTxRead, error } = await extractPreimageForSpend(spendTxid);
      if (preimageHex) {
        const res = {
          spent: true,
          confirmed: Boolean(confirmedId),
          ...(await depthOf(spendTxid, Boolean(confirmedId))),
          spendTxid,
          preimageHex,
          spendTxRead: true,
          lockTxid: String(rec.txid).toLowerCase(),
          lockVout: Number(rec.outIdx),
        };
        if (confirmedId) return res;
        unconfirmedClaim ??= res;
      } else if (!spendTxRead) {
        allReadable = false;
        firstUnreadable ??= {
          spent: true,
          confirmed: Boolean(confirmedId),
          spendTxid,
          preimageHex: null,
          spendTxRead: false,
          lockTxid: String(rec.txid).toLowerCase(),
          ...(error ? { spendTxError: error instanceof Error ? error.message : String(error) } : {}),
        };
      }
    }
    if (unconfirmedClaim) return unconfirmedClaim;
    if (firstUnreadable) return firstUnreadable;
    if (savedTxidIsGone && records.length > spentRecords.length) {
      return { spent: false, confirmed: false, spendTxid: null, preimageHex: null, spendTxRead: false };
    }
    const first = spentRecords[0];
    const confirmedId = confirmedSpendTxidOf(first)?.toLowerCase() ?? null;
    const spendTxid = spendTxidOf(first).toLowerCase();
    return {
      spent: true,
      confirmed: Boolean(confirmedId),
      ...(await depthOf(spendTxid, Boolean(confirmedId))),
      spendTxid,
      preimageHex: null,
      spendTxRead: allReadable,
      lockTxid: String(first.txid).toLowerCase(),
    };
  }
  const first = spentRecords[0];
  const confirmedId = confirmedSpendTxidOf(first)?.toLowerCase() ?? null;
  const spendTxid = spendTxidOf(first).toLowerCase();
  return { spent: true, confirmed: Boolean(confirmedId), spendTxid, preimageHex: null, spendTxRead: true, lockTxid: String(first.txid).toLowerCase() };
}

/**
 * Find the transaction that spent a Lotus funding coin (`txid:vout`), whatever
 * its txid is, and locate the output index paying `expectedLockRoot`. `isGone`: the server does not know the coin.
 */
export async function findLotusCoinSpend(chronik, { txid, vout = 0, root = null, expectedLockRoot = null, expectedAmountAtoms = null }) {
  const outRec = await fetchLotusOutputRecord(chronik, txid, vout);
  const coinRoot = root ?? outRec?.branches?.[0] ?? null;
  if (!coinRoot) {
    const isGone = !outRec && !(await isLotusTxKnown(chronik, txid));
    return { spent: false, confirmed: false, confirmations: 0, finalized: false, spendTxid: null, lockVout: 0, isGone };
  }
  const spend = await watchLotusHtlcSpend({ chronik, root: coinRoot, txid, vout });
  if (!spend.spent || !spend.spendTxid) {
    return { spent: false, confirmed: false, confirmations: 0, finalized: false, spendTxid: null, lockVout: 0 };
  }
  let lockVout = expectedLockRoot ? null : 0; // null: the coin went into something else, and this lock can never come
  if (expectedLockRoot) {
    const expectedRoot = expectedLockRoot.toLowerCase();
    const expectedVal = expectedAmountAtoms !== null && expectedAmountAtoms !== undefined ? BigInt(expectedAmountAtoms) : null;
    for (let idx = 0; idx < 16; idx += 1) {
      const candidate = await fetchLotusOutputRecord(chronik, spend.spendTxid, idx);
      if (!candidate) break;
      if (isExclusiveLotusNativeOutput(candidate, expectedRoot) && (expectedVal === null || BigInt(candidate.value) === expectedVal)) {
        lockVout = idx;
        break;
      }
    }
  }
  return {
    spent: true,
    confirmed: Boolean(spend.confirmed),
    confirmations: Number(spend.confirmations ?? 0),
    finalized: Boolean(spend.finalized),
    spendTxid: spend.spendTxid,
    lockVout,
  };
}

/**
 * Build and BIP-340-sign a Lotus HTLC claim or refund transaction using
 * `@givelotus/compiler/transaction-runtime`.
 */
export function buildAndSignLotusHtlcSpendTx({ secretKey, ...spend }) {
  const secretBytes =
    secretKey instanceof Uint8Array
      ? secretKey
      : typeof secretKey === 'string' && HEX_32_RE.test(secretKey)
        ? hexToBytes(secretKey)
        : null;
  if (!secretBytes || secretBytes.byteLength !== 32) {
    throw new TypeError('secretKey must be a 32-byte Uint8Array or 64-char hex string.');
  }

  const plan = planLotusHtlcSpend(spend);
  const signatures = Object.fromEntries(
    plan.requests.map((req) => [
      req.key,
      schnorr.sign(compilerUnhex(req.digest), secretBytes, randomBytes(32)),
    ]),
  );
  const finalized = finalizeTransactionCall(plan, signatures);
  return {
    txid: finalized.txid,
    wire: finalized.wire,
    rawTxHex: compilerHex(finalized.wire),
    feeAtoms: plan.feeAtoms,
  };
}

/** `moveCost` for the claim or refund (`methodName`) of a Lotus lock. */
export function lotusMoveCost({ status, compiled, methodName, refundTimeUnix, amountAtoms }) {
  const dust = BigInt(status.dustLimitAtoms);
  const rate = BigInt(status.feeRate.atomsPerKcu);
  // What a node asks when blocks are not full: the same index moves this rate and the dust limit, from 14,800 and
  // 10,000 atoms at the launch (docs/lotus/costs-and-fees.md, "The rates").
  const quietRate = (dust * 148n) / 100n;
  const feeAt = (relayAtomsPerKcu) => planLotusHtlcSpend({
    artifact: compiled.artifact,
    // Enough coins for every fee: only the size of the transaction counts.
    coin: { flags: 0, value: 10n ** 15n, branches: [compiled.root], paths: [[0]] },
    prevTxid: '11'.repeat(32), prevIndex: 0, methodName, preimageHex: '00'.repeat(32), refundTimeUnix,
    destinationRoot: compiled.root, chainId: status.binding.chainId,
    feeParameters: { relayAtomsPerKcu, floorAtomsPerKcu: 1n, dustLimitAtoms: dust },
  }).feeAtoms;
  return moveCost({ amount: BigInt(amountAtoms), fee: feeAt(rate), leastFee: feeAt(rate < quietRate ? rate : quietRate), dust });
}

function planLotusHtlcSpend({
  artifact,
  coin,
  prevTxid,
  prevIndex,
  methodName,
  preimageHex,
  refundTimeUnix,
  destinationRoot,
  chainId,
  feeParameters,
  exactFeeAtoms = null,
}) {
  if (methodName !== 'claim' && methodName !== 'refund') {
    throw new TypeError(`Unsupported Lotus HTLC method: ${String(methodName)}`);
  }
  if (methodName === 'claim' && (typeof preimageHex !== 'string' || !HEX_32_RE.test(preimageHex))) {
    throw new TypeError('preimageHex must be a 32-byte (64-char hex) preimage.');
  }
  if (
    methodName === 'refund' &&
    (!Number.isSafeInteger(refundTimeUnix) || refundTimeUnix < MIN_CLTV_TIMESTAMP_UNIX)
  ) {
    throw new RangeError(`refundTimeUnix must be a Unix timestamp >= ${MIN_CLTV_TIMESTAMP_UNIX}.`);
  }
  const args =
    methodName === 'claim'
      ? { sig: null, preimage: compilerUnhex(preimageHex.toLowerCase()) }
      : { sig: null };

  const baseIntent = {
    profile: artifact.target,
    chainId,
    ...(methodName === 'refund' ? { lock: (BigInt(refundTimeUnix) << 8n) | 2n } : {}),
    inputs: [
      {
        kind: 'spend',
        prevTxid: prevTxid.toLowerCase(),
        prevIndex: Number(prevIndex),
        sequence: LOTUS_SEQUENCE_FINAL,
        coin,
        pathIndex: 0,
        witnesses: [{ artifact, methodName, args }],
      },
    ],
  };

  if (exactFeeAtoms !== null && exactFeeAtoms !== undefined) {
    const feeAtoms = typeof exactFeeAtoms === 'bigint' ? exactFeeAtoms : BigInt(exactFeeAtoms);
    const outValue = BigInt(coin.value) - feeAtoms;
    const dust = BigInt(feeParameters?.dustLimitAtoms ?? 0n);
    if (outValue < dust) {
      throw new RangeError(`Output ${outValue} atoms is below Lotus dust (${dust} atoms).`);
    }
    return prepareTransactionCall({
      ...baseIntent,
      fee: {
        parameters: {
          relayAtomsPerKcu: 1n,
          floorAtomsPerKcu: 1n,
          dustLimitAtoms: dust > 0n ? dust : 1n,
        },
        maxFeeAtoms: feeAtoms,
      },
      outputs: [
        {
          flags: 0,
          value: outValue,
          branches: [destinationRoot.toLowerCase()],
          paths: [[0]],
        },
      ],
    });
  }

  return prepareTransactionCall({
    ...baseIntent,
    fee: { parameters: feeParameters },
    outputs: [],
    change: {
      output: {
        flags: 0,
        value: 0n,
        branches: [destinationRoot.toLowerCase()],
        paths: [[0]],
      },
    },
  });
}

// ---------------------------------------------------------------------------
// Injectable HTTP Foreign-Chain UTXO Lookup, Broadcast & Watcher Client
// ---------------------------------------------------------------------------

function normalizeBaseUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

async function readResponseText(res) {
  if (typeof res.text === 'function') return res.text();
  if (typeof res.json === 'function') return JSON.stringify(await res.json());
  return '';
}

async function readResponseJson(res) {
  if (typeof res.json === 'function') return res.json();
  const txt = await readResponseText(res);
  return txt ? JSON.parse(txt) : null;
}

function normalizeUtxoList(rawList) {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .map((u) => {
      const txid = String(u.txid ?? u.outpoint?.txid ?? '').toLowerCase();
      const vout = Number(u.vout ?? u.outpoint?.outIdx ?? u.outIdx ?? 0);
      const valueSats = toBigIntSats(u.valueSats ?? u.value ?? u.sats ?? u.satoshis ?? 0, 'utxo.value');
      const blockHeight = Number(u.blockHeight ?? u.status?.block_height ?? u.height ?? 0);
      const explicitConfirmations =
        typeof u.confirmations === 'number' && Number.isSafeInteger(u.confirmations) && u.confirmations >= 0
          ? u.confirmations
          : null;
      const confirmed = Boolean(
        u.confirmed ??
        u.status?.confirmed ??
        (explicitConfirmations !== null ? explicitConfirmations > 0 : blockHeight > 0),
      );
      return {
        txid,
        vout,
        valueSats: valueSats.toString(),
        confirmed,
        blockHeight: Number.isFinite(blockHeight) ? blockHeight : 0,
        ...(u.token ? { hasToken: true } : {}),
        ...(explicitConfirmations !== null ? { confirmations: explicitConfirmations } : {}),
      };
    })
    .filter((u) => HEX_32_RE.test(u.txid) && Number.isInteger(u.vout) && u.vout >= 0);
}

function revBytesToHex(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) return '';
  const rev = new Uint8Array(bytes.byteLength);
  for (let i = 0; i < bytes.byteLength; i += 1) rev[i] = bytes[bytes.byteLength - 1 - i];
  return bytesToHex(rev);
}

function normalizeChronikProtoTx(tx) {
  const txid = revBytesToHex(tx.txid);
  const blockHeight = tx.block ? Number(tx.block.height ?? 0) : 0;
  return {
    txid,
    block: tx.block ? { height: blockHeight, timestamp: Number(tx.block.timestamp ?? 0) } : null,
    inputs: (tx.inputs ?? []).map((inp) => ({
      prevOut: inp.prevOut
        ? { txid: revBytesToHex(inp.prevOut.txid), outIdx: Number(inp.prevOut.outIdx ?? 0) }
        : null,
      inputScript: inp.inputScript ? bytesToHex(inp.inputScript) : '',
      outputScript: inp.outputScript ? bytesToHex(inp.outputScript) : '',
      sats: inp.sats !== undefined ? inp.sats.toString() : '0',
    })),
    outputs: (tx.outputs ?? []).map((out) => ({
      sats: out.sats !== undefined ? out.sats.toString() : '0',
      outputScript: out.outputScript ? bytesToHex(out.outputScript) : '',
      spentBy: out.spentBy
        ? { txid: revBytesToHex(out.spentBy.txid), inputIdx: Number(out.spentBy.inputIdx ?? 0) }
        : null,
      token: out.token ?? null,
    })),
    lockTime: Number(tx.lockTime ?? 0),
    isCoinbase: Boolean(tx.isCoinbase),
  };
}

function parseUtcDateToUnix(str) {
  if (typeof str !== 'string' || !str.trim()) return 0;
  const iso = str.includes('T') ? (str.endsWith('Z') ? str : `${str}Z`) : `${str.replace(' ', 'T')}Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

function detectAdapterForUrl(url, defaultAdapter) {
  const lower = String(url || '').toLowerCase();
  if (lower.includes('api.haskoin.com')) return 'haskoin';
  if (lower.includes('api.blockchair.com')) return 'blockchair';
  if (lower.includes('api.blockcypher.com')) return 'blockcypher';
  return defaultAdapter;
}

async function readResponseBytes(res) {
  if (typeof res.arrayBuffer === 'function') {
    return new Uint8Array(await res.arrayBuffer());
  }
  if (typeof res.bytes === 'function') {
    return new Uint8Array(await res.bytes());
  }
  const text = await readResponseText(res);
  return new TextEncoder().encode(text);
}

/**
 * Thrown when independent public servers for a chain disagree or fewer than
 * the required two servers answered. Never a permanent refusal: Vase displays
 * the message and tries again automatically.
 */
export class ServerQuorumError extends Error {
  constructor(chain, reason) {
    super(`Waiting for independent ${chain} servers to agree (${reason}). Vase will try again automatically.`);
    this.name = 'ServerQuorumError';
    this.code = 'server_quorum_wait';
    this.isQuorumWait = true;
    this.chain = chain;
    this.reason = reason;
  }
}

/** A server that takes the question and never answers counts as silent after this, or it would hold up every swap. */
const SERVER_ANSWER_MS = 30_000;
/** One function for the whole page, so that all clients share one pace per server. */
const pageFetch = (url, init = {}) =>
  globalThis.fetch(url, { ...init, signal: anySignal([AbortSignal.timeout(SERVER_ANSWER_MS), init.signal].filter(Boolean)) });

/**
 * Create a lightweight, offline-testable HTTP UTXO client for a foreign chain:
 *   - `esplora`: Bitcoin (mempool.space, blockstream.info)
 *   - `chronik`: eCash & Chronik-backed BCH (binary protobuf via `@givelotus/chronik-client`)
 *   - `haskoin`: Bitcoin Cash public REST (api.haskoin.com/bch)
 *   - `blockchair`: Bitcoin Cash & Dogecoin public REST (api.blockchair.com)
 *   - `blockcypher`: Dogecoin public REST (api.blockcypher.com/v1/doge/main)
 *   - `blockbook`: Dogecoin Blockbook REST (regtest / custom)
 */
export function createForeignChainClient({
  chain,
  network = 'mainnet',
  endpoint,
  adapter,
  fetchImpl = pageFetch,
  pace = network === 'mainnet' ? sharedServerPace : null,
  isFresh = false,
} = {}) {
  const info = resolveForeignChain(chain, network);
  const baseUrl = normalizeBaseUrl(
    endpoint ?? DEFAULT_FOREIGN_ENDPOINTS[info.chain]?.[info.network] ?? '',
  );
  if (!baseUrl) {
    throw new Error(`No endpoint configured for ${info.chain}/${info.network}.`);
  }
  const mode = adapter ?? detectAdapterForUrl(baseUrl, info.defaultAdapter);

  async function request(path, { beforeSend, ...init } = {}) {
    const url = `${baseUrl}${path}`;
    if (!pace) beforeSend?.();
    const res = await (pace ? pace(mode, url, init, fetchImpl, { isFresh, beforeSend }) : fetchImpl(url, init));
    if (!res || !res.ok) {
      let detail = 'no response';
      if (res) {
        if (mode === 'chronik') {
          const bytes = await readResponseBytes(res).catch(() => new Uint8Array(0));
          try {
            const decoded = CoreProto.Error.decode(bytes);
            detail = decoded.msg || new TextDecoder().decode(bytes).trim();
          } catch {
            detail = new TextDecoder().decode(bytes).trim();
          }
        } else {
          detail = (await readResponseText(res).catch(() => '')).trim();
        }
      }
      throw Object.assign(
        new Error(
          `Foreign chain RPC failed (${info.chain} ${init.method || 'GET'} ${path}): ${res?.status ?? 'ERR'}${detail ? ` ${detail}` : ''}`,
        ),
        { status: res?.status },
      );
    }
    return res;
  }

  async function requestProto(path, decodeFn, init = {}) {
    const res = await request(path, {
      ...init,
      headers: { Accept: 'application/x-protobuf', ...(init.headers ?? {}) },
    });
    const bytes = await readResponseBytes(res);
    return decodeFn(bytes);
  }

  /**
   * Read the tip height and Median Time Past (MTP) lock clock from the wallet's
   * own foreign-chain endpoint.
   */
  async function getTipInfo() {
    if (mode === 'esplora') {
      const tipHashRes = await request('/blocks/tip/hash', { method: 'GET' });
      const tipHash = (await readResponseText(tipHashRes)).trim();
      const tipBlockRes = await request(`/block/${encodeURIComponent(tipHash)}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const tipBlock = await readResponseJson(tipBlockRes);
      const height = Number(tipBlock?.height ?? 0);
      if (Number.isSafeInteger(tipBlock?.mediantime) && tipBlock.mediantime > 0) {
        return { height, medianTimePast: tipBlock.mediantime };
      }
      const timestamps = [];
      let cursor = tipBlock;
      for (let i = 0; i < 11 && cursor; i += 1) {
        if (Number.isFinite(Number(cursor.timestamp))) {
          timestamps.push(Number(cursor.timestamp));
        }
        if (!cursor.previousblockhash || Number(cursor.height) <= 0 || timestamps.length >= 11) break;
        const prevRes = await request(`/block/${encodeURIComponent(cursor.previousblockhash)}`, {
          method: 'GET',
          headers: { Accept: 'application/json' },
        });
        cursor = await readResponseJson(prevRes);
      }
      return { height, medianTimePast: medianOf(timestamps) };
    }

    if (mode === 'chronik') {
      const chainInfo = await requestProto('/blockchain-info', (b) => CoreProto.BlockchainInfo.decode(b));
      const height = Number(chainInfo?.tipHeight ?? 0);
      const start = Math.max(0, height - 10);
      const heights = Array.from({ length: height - start + 1 }, (_, i) => height - i);
      const blocks = await Promise.all(
        heights.map((h) => requestProto(`/block/${h}`, (b) => CoreProto.Block.decode(b))),
      );
      const timestamps = blocks
        .map((blk) => Number(blk?.blockInfo?.timestamp ?? 0))
        .filter((ts) => Number.isFinite(ts) && ts > 0);
      return { height, medianTimePast: medianOf(timestamps) };
    }

    if (mode === 'haskoin') {
      const best = await readResponseJson(
        await request('/block/best?notx=true', { method: 'GET', headers: { Accept: 'application/json' } }),
      );
      const height = Number(best?.height ?? 0);
      const start = Math.max(0, height - 10);
      const list = Array.from({ length: height - start + 1 }, (_, i) => height - i).join(',');
      const blks = await readResponseJson(
        await request(`/block/heights?heights=${list}&notx=true`, { method: 'GET', headers: { Accept: 'application/json' } }),
      );
      const timestamps = (Array.isArray(blks) ? blks : [best])
        .map((b) => Number(b?.time ?? 0))
        .filter((ts) => Number.isFinite(ts) && ts > 0);
      return { height, medianTimePast: medianOf(timestamps) };
    }

    if (mode === 'blockchair') {
      const stats = await readResponseJson(
        await request('/stats', { method: 'GET', headers: { Accept: 'application/json' } }),
      );
      const height = Number(stats?.data?.best_block_height ?? 0);
      let mtp = parseUtcDateToUnix(stats?.data?.best_block_time);
      try {
        const blkData = await readResponseJson(
          await request(`/dashboards/block/${height}`, { method: 'GET', headers: { Accept: 'application/json' } }),
        );
        const blk = blkData?.data?.[String(height)]?.block;
        const exactMtp = parseUtcDateToUnix(blk?.median_time) || parseUtcDateToUnix(blk?.time);
        if (exactMtp > 0) mtp = exactMtp;
      } catch (err) {
        if (!mtp || (err?.status !== 429 && err?.status !== 430)) throw err;
      }
      return { height, medianTimePast: mtp };
    }

    if (mode === 'blockcypher') {
      // BlockCypher limits unauthenticated callers to ~3 req/s; fetch only tip
      // and the median-position block (height - 5) in 2 requests instead of 11.
      const tip = await readResponseJson(
        await request('', { method: 'GET', headers: { Accept: 'application/json' } }),
      );
      const height = Number(tip?.height ?? 0);
      const tipTime = parseUtcDateToUnix(tip?.time);
      let medianTimePast = tipTime;
      if (height >= 5) {
        try {
          const blk = await readResponseJson(
            await request(`/blocks/${height - 5}?txstart=1&limit=1`, { method: 'GET', headers: { Accept: 'application/json' } }),
          );
          const ts = parseUtcDateToUnix(blk?.time);
          if (ts > 0) medianTimePast = ts;
        } catch {
          // Fall back to tipTime when mid-block lookup is rate-limited.
        }
      }
      return { height, medianTimePast };
    }

    if (mode === 'blockbook') {
      const statusRes = await request('/api/v2/', {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const status = await readResponseJson(statusRes);
      const height = Number(status?.blockbook?.bestHeight ?? status?.backend?.blocks ?? 0);
      const start = Math.max(0, height - 10);
      const timestamps = [];
      for (let h = height; h >= start; h -= 1) {
        const blkRes = await request(`/api/v2/block/${h}`, {
          method: 'GET',
          headers: { Accept: 'application/json' },
        });
        const blk = await readResponseJson(blkRes);
        const mtp = Number(blk?.mediantime ?? 0);
        if (h === height && Number.isSafeInteger(mtp) && mtp > 0) {
          return { height, medianTimePast: mtp };
        }
        const ts = Number(blk?.time ?? 0);
        if (Number.isFinite(ts) && ts > 0) timestamps.push(ts);
      }
      return { height, medianTimePast: medianOf(timestamps) };
    }

    throw new Error(`Unsupported foreign chain adapter: ${mode}`);
  }

  async function getUtxos(address) {
    if (mode === 'esplora') {
      const res = await request(`/address/${encodeURIComponent(address)}/utxo`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      return normalizeUtxoList(await readResponseJson(res));
    }

    if (mode === 'chronik') {
      const decoded = decodeAddress(address, info.descriptor);
      if (!decoded.ok) {
        throw new Error(`Invalid ${info.chain} address: ${address}`);
      }
      const scriptType = decoded.value.destination.kind;
      const hashHex = bytesToHex(decoded.value.destination.hash);
      const su = await requestProto(
        `/script/${encodeURIComponent(scriptType)}/${encodeURIComponent(hashHex)}/utxos`,
        (b) => CoreProto.ScriptUtxos.decode(b),
      );
      return (su.utxos ?? [])
        .map((u) => {
          const bh = Number(u.blockHeight ?? -1);
          const confirmed = bh >= 0;
          return {
            txid: u.outpoint?.txid ? revBytesToHex(u.outpoint.txid) : '',
            vout: Number(u.outpoint?.outIdx ?? 0),
            valueSats: (u.sats ?? 0n).toString(),
            confirmed,
            blockHeight: confirmed ? bh : 0,
            ...(u.token ? { hasToken: true } : {}),
            ...(u.isCoinbase ? { isCoinbase: true } : {}),
          };
        })
        .filter((u) => HEX_32_RE.test(u.txid) && Number.isInteger(u.vout) && u.vout >= 0);
    }

    if (mode === 'haskoin') {
      const all = [];
      for (let offset = 0; ; offset += 200) {
        const res = await request(`/address/${encodeURIComponent(address)}/unspent?limit=200&offset=${offset}`, {
          method: 'GET',
          headers: { Accept: 'application/json' },
        });
        const page = await readResponseJson(res);
        if (!Array.isArray(page) || page.length === 0) break;
        for (const u of page) {
          const bh = Number(u?.block?.height ?? 0);
          all.push({
            txid: String(u.txid ?? '').toLowerCase(),
            vout: Number(u.index ?? 0),
            valueSats: toBigIntSats(u.value ?? 0, 'utxo.value').toString(),
            confirmed: bh > 0,
            blockHeight: bh > 0 ? bh : 0,
            ...(u.pkscript || u.token ? { hasToken: Boolean(u.token) || u.pkscript.startsWith('ef') } : {}), // it shows the script with the token
          });
        }
        if (page.length < 200) break;
      }
      return all.filter((u) => HEX_32_RE.test(u.txid) && Number.isInteger(u.vout) && u.vout >= 0);
    }

    if (mode === 'blockchair') {
      const utxos = [];
      for (;;) { // the newest 1,000 coins at a time
        const res = await request(`/dashboards/address/${encodeURIComponent(address)}?limit=1,1000&offset=0,${utxos.length}`, {
          method: 'GET',
          headers: { Accept: 'application/json' },
        });
        const data = await readResponseJson(res);
        const entry = data?.data?.[address] ?? Object.values(data?.data ?? {})[0];
        const page = Array.isArray(entry?.utxo) ? entry.utxo : [];
        utxos.push(...page);
        if (page.length === 0 || utxos.length >= Number(entry?.address?.unspent_output_count ?? 0)) break;
      }
      return utxos
        .map((u) => {
          const bh = Number(u.block_id ?? -1);
          const confirmed = bh > 0;
          return {
            txid: String(u.transaction_hash ?? '').toLowerCase(),
            vout: Number(u.index ?? 0),
            valueSats: toBigIntSats(u.value ?? 0, 'utxo.value').toString(),
            confirmed,
            blockHeight: confirmed ? bh : 0,
          };
        })
        .filter((u) => HEX_32_RE.test(u.txid) && Number.isInteger(u.vout) && u.vout >= 0);
    }

    if (mode === 'blockcypher') {
      const { refs } = await readBlockcypherRefs(address, 'unspentOnly=true&');
      return refs
        .filter((r) => Number(r.tx_output_n) >= 0 && r.spent !== true)
        .map(blockcypherCoin)
        .filter((u) => HEX_32_RE.test(u.txid) && Number.isInteger(u.vout) && u.vout >= 0);
    }

    if (mode === 'blockbook') {
      const res = await request(`/api/v2/utxo/${encodeURIComponent(address)}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      return normalizeUtxoList(await readResponseJson(res));
    }

    throw new Error(`Unsupported foreign chain adapter: ${mode}`);
  }

  /**
   * `mayBurnToken`: for a claim or refund of a lock. Whoever sends coins to a lock can put a token in the same output,
   * and Chronik sends no transaction that burns a token, unless it is told to. A lock of the user keeps that check.
   * `beforeSend` runs at the moment in which the transaction leaves, and can stop it.
   */
  async function broadcastTx(rawTxHex, { mayBurnToken = false, beforeSend } = {}) {
    if (typeof rawTxHex !== 'string' || !/^[0-9a-fA-F]+$/.test(rawTxHex) || rawTxHex.length % 2 !== 0) {
      throw new TypeError('rawTxHex must be an even-length hex string.');
    }

    if (mode === 'esplora') {
      const res = await request('/tx', {
        method: 'POST',
        beforeSend,
        headers: { 'Content-Type': 'text/plain' },
        body: rawTxHex,
      });
      const txid = (await readResponseText(res)).trim().toLowerCase();
      return { txid, chain: info.chain, network: info.network };
    }

    if (mode === 'chronik') {
      const body = CoreProto.BroadcastTxRequest.encode({
        rawTx: hexToBytes(rawTxHex),
        skipTokenChecks: Boolean(mayBurnToken),
        finalizationTimeoutSecs: 0n,
      }).finish();
      const resp = await requestProto('/broadcast-tx', (b) => CoreProto.BroadcastTxResponse.decode(b), {
        method: 'POST',
        beforeSend,
        headers: { 'Content-Type': 'application/x-protobuf' },
        body,
      });
      const txid = revBytesToHex(resp.txid);
      return { txid, chain: info.chain, network: info.network };
    }

    if (mode === 'haskoin') {
      const res = await request('/transactions', {
        method: 'POST',
        beforeSend,
        headers: { 'Content-Type': 'text/plain', Accept: 'application/json' },
        body: rawTxHex,
      });
      const data = await readResponseJson(res);
      const txid = String(data?.txid ?? data?.result ?? '').trim().toLowerCase();
      return { txid, chain: info.chain, network: info.network };
    }

    if (mode === 'blockchair') {
      const res = await request('/push/transaction', {
        method: 'POST',
        beforeSend,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ data: rawTxHex }),
      });
      const data = await readResponseJson(res);
      const txid = String(data?.data?.transaction_hash ?? '').trim().toLowerCase();
      return { txid, chain: info.chain, network: info.network };
    }

    if (mode === 'blockcypher') {
      const res = await request('/txs/push', {
        method: 'POST',
        beforeSend,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ tx: rawTxHex }),
      });
      const data = await readResponseJson(res);
      const txid = String(data?.tx?.hash ?? '').trim().toLowerCase();
      return { txid, chain: info.chain, network: info.network };
    }

    if (mode === 'blockbook') {
      const res = await request('/api/v2/sendtx/', {
        method: 'POST',
        beforeSend,
        headers: { 'Content-Type': 'text/plain', Accept: 'application/json' },
        body: rawTxHex,
      });
      const data = await readResponseJson(res);
      const txid = String(data?.result ?? data?.txid ?? '').trim().toLowerCase();
      return { txid, chain: info.chain, network: info.network };
    }

    throw new Error(`Unsupported foreign chain adapter: ${mode}`);
  }

  async function getTx(txid, { withSpenders = false } = {}) {
    if (typeof txid !== 'string' || !HEX_32_RE.test(txid)) {
      throw new TypeError(`Invalid txid: ${String(txid)}`);
    }
    const cleanTxid = txid.toLowerCase();

    if (mode === 'esplora') {
      const res = await request(`/tx/${cleanTxid}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      return readResponseJson(res);
    }

    if (mode === 'chronik') {
      const tx = await requestProto(`/tx/${cleanTxid}`, (b) => CoreProto.Tx.decode(b));
      return normalizeChronikProtoTx(tx);
    }

    if (mode === 'haskoin') {
      const res = await request(`/transaction/${cleanTxid}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const tx = await readResponseJson(res);
      const bh = Number(tx?.block?.height ?? 0);
      return {
        txid: String(tx?.txid ?? cleanTxid).toLowerCase(),
        block: bh > 0 ? { height: bh } : null,
        outputs: (tx?.outputs ?? []).map((o) => ({
          sats: toBigIntSats(o.value ?? 0, 'output.value').toString(),
          outputScript: String(o.pkscript ?? '').toLowerCase(),
          spentBy: o.spent && o.spender?.txid ? { txid: String(o.spender.txid).toLowerCase() } : null,
          spent: Boolean(o.spent),
          token: o.token ?? null,
        })),
      };
    }

    if (mode === 'blockchair') {
      const res = await request(`/dashboards/transaction/${cleanTxid}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const data = await readResponseJson(res);
      const entry = data?.data?.[cleanTxid];
      if (!entry) {
        throw Object.assign(new Error(`Transaction not found: ${cleanTxid}`), { status: 404 });
      }
      const bh = Number(entry.transaction?.block_id ?? -1);
      return {
        txid: cleanTxid,
        block: bh > 0 ? { height: bh } : null,
        outputs: (entry.outputs ?? []).map((o) => ({
          sats: toBigIntSats(o.value ?? 0, 'output.value').toString(),
          outputScript: String(o.script_hex ?? '').toLowerCase(),
          spentBy: o.is_spent && o.spending_transaction_hash
            ? { txid: String(o.spending_transaction_hash).toLowerCase() }
            : null,
          spent: Boolean(o.is_spent),
        })),
      };
    }

    if (mode === 'blockcypher') {
      // BlockCypher gives 20 outputs of a transaction when it is not asked for more, and the rest in pages.
      const readPage = async (from) => readResponseJson(await request(
        `/txs/${cleanTxid}?includeHex=true&limit=2000${from ? `&outstart=${from}` : ''}`,
        { method: 'GET', headers: { Accept: 'application/json' } },
      ));
      const tx = await readPage(0);
      for (let size = -1; tx?.outputs && tx.outputs.length > size && tx.outputs.length < Number(tx.vout_sz ?? 0); ) {
        size = tx.outputs.length;
        tx.outputs.push(...((await readPage(size))?.outputs ?? []));
      }
      const bh = Number(tx?.block_height ?? -1);
      const confirmations = Math.max(0, Number(tx?.confirmations ?? 0));
      return {
        txid: String(tx?.hash ?? cleanTxid).toLowerCase(),
        block: bh > 0 ? { height: bh } : null,
        confirmations,
        hex: typeof tx?.hex === 'string' ? tx.hex.toLowerCase() : null,
        outputs: (tx?.outputs ?? []).map((o) => ({
          sats: toBigIntSats(o.value ?? 0, 'output.value').toString(),
          outputScript: String(o.script ?? '').toLowerCase(),
          spentBy: o.spent_by ? { txid: String(o.spent_by).toLowerCase() } : null,
          spent: Boolean(o.spent_by),
        })),
      };
    }

    if (mode === 'blockbook') {
      const res = await request(`/api/v2/tx/${cleanTxid}${withSpenders ? '?spending=true' : ''}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      return readResponseJson(res);
    }

    throw new Error(`Unsupported foreign chain adapter: ${mode}`);
  }

  async function getRawTxHex(txid) {
    const cleanTxid = txid.toLowerCase();
    if (mode === 'esplora') {
      const res = await request(`/tx/${cleanTxid}/hex`, { method: 'GET' });
      return (await readResponseText(res)).trim().toLowerCase();
    }
    if (mode === 'chronik') {
      const raw = await requestProto(`/raw-tx/${cleanTxid}`, (b) => CoreProto.RawTx.decode(b));
      return raw?.rawTx instanceof Uint8Array && raw.rawTx.byteLength > 0 ? bytesToHex(raw.rawTx) : null;
    }
    if (mode === 'haskoin') {
      const res = await request(`/transaction/${cleanTxid}/raw`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const data = await readResponseJson(res);
      return typeof data?.result === 'string' ? data.result.trim().toLowerCase() : null;
    }
    if (mode === 'blockchair') {
      const res = await request(`/raw/transaction/${cleanTxid}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const data = await readResponseJson(res);
      const rawHex = data?.data?.[cleanTxid]?.raw_transaction;
      return typeof rawHex === 'string' ? rawHex.trim().toLowerCase() : null;
    }
    const tx = await getTx(cleanTxid);
    return typeof tx?.hex === 'string' ? tx.hex.trim().toLowerCase() : null;
  }

  /** Where the server has this transaction: `mined`, `waiting` in its mempool, or null when it does not know it. */
  async function txState(txid) {
    try {
      const { status, block, confirmations, blockHeight } = await getTx(txid);
      return status?.confirmed || [block?.height, confirmations, blockHeight].some((n) => Number(n ?? 0) > 0) ? 'mined' : 'waiting';
    } catch (err) {
      if (isNotFoundForeignError(err)) return null;
      throw err;
    }
  }

  /** How deep in the chain this transaction is: 1 in the last block, 0 while no block has it. */
  async function confirmationsOf(txid) {
    const { status, block, blockHeight, confirmations } = await getTx(txid);
    if (typeof confirmations === 'number' && Number.isSafeInteger(confirmations) && confirmations > 0) {
      return confirmations;
    }
    const height = Number(status?.block_height ?? block?.height ?? blockHeight ?? 0);
    return height > 0 ? Math.max(1, (await getTipInfo()).height - height + 1) : 0;
  }

  /** Whether this transaction is known (mempool or mined) and how deep it is. */
  async function getTxConfirmations(txid) {
    try {
      const tx = await getTx(txid);
      const explicit = Number(tx?.confirmations ?? 0);
      const height = Number(tx?.status?.block_height ?? tx?.block?.height ?? tx?.blockHeight ?? 0);
      const confirmed = Boolean(tx?.status?.confirmed) || height > 0 || explicit > 0;
      if (!confirmed) return { known: true, confirmed: false, confirmations: 0 };
      const confirmations = explicit > 0 ? explicit : Math.max(1, (await getTipInfo()).height - height + 1);
      return { known: true, confirmed: true, confirmations };
    } catch (err) {
      if (isNotFoundForeignError(err)) return { known: false, confirmed: false, confirmations: 0 };
      throw err;
    }
  }

  async function readTx(txid) {
    const raw = hexToBytes((await getRawTxHex(txid)) ?? '');
    const { ok, value: tx } = parseTransaction(raw, info.descriptor);
    const hash = ok && transactionId(tx, info.descriptor);
    if (!hash?.ok || internalToDisplayTxid(hash.value) !== txid.toLowerCase()) throw new Error(`Failed to read ${info.chain} transaction ${txid}.`);
    return { raw, tx };
  }

  const { withToken, blocksUntilSpendable } = coinFacts(info.chain, readTx);

  /** Anyone who mines can pay a reward to the address of a lock, and nobody can spend it yet. Not knowing it holds nothing back. */
  const canBeSpent = ({ txid, confirmations }) => blocksUntilSpendable(txid, Number(confirmations ?? 0)).then((left) => left === 0, () => true);

  /**
   * Every output that ever paid `address`, from the whole paginated address history,
   * and whether something spends it. Used when a server caps its UTXO list.
   */
  async function readAddressOutputs(address) {
    const { kind, hash } = decodeAddress(address, info.descriptor).value.destination;
    const script = bytesToHex(decodeDestinationScript(address, info.descriptor)).toLowerCase();
    const found = new Map();
    const spent = new Set();
    const get = async (path) =>
      readResponseJson(await request(path, { method: 'GET', headers: { Accept: 'application/json' } }));
    const add = (txs) => {
      for (const tx of txs) {
        for (const input of tx.vin ?? tx.inputs ?? []) {
          const prevTxid = input.txid ?? input.prevOut?.txid ?? input.prev_hash;
          const prevVout = input.vout ?? input.output ?? input.prevOut?.outIdx ?? input.output_index ?? 0;
          if (prevTxid) spent.add(`${String(prevTxid).toLowerCase()}:${prevVout}`);
        }
        const blockHeight = Number(tx.status?.block_height ?? tx.block?.height ?? tx.blockHeight ?? tx.block_height ?? 0);
        const outs = tx.vout ?? tx.outputs ?? [];
        outs.forEach((out, vout) => {
          const outScript = String(out.scriptpubkey ?? out.outputScript ?? out.pkscript ?? out.script ?? out.hex ?? '').toLowerCase();
          if (outScript ? outScript !== script : !out.addresses?.includes(address)) return;
          const [coin] = normalizeUtxoList([{
            txid: tx.txid ?? tx.hash,
            vout,
            value: out.value ?? out.sats,
            token: out.token,
            blockHeight,
            confirmed: Boolean(tx.status?.confirmed) || blockHeight > 0,
          }]);
          if (coin) found.set(`${coin.txid}:${vout}`, coin);
        });
      }
    };
    const path = encodeURIComponent(address);
    let isComplete = true;
    if (mode === 'esplora') {
      const lastOf = (txs) => txs.filter((tx) => tx.status?.confirmed).at(-1)?.txid;
      const first = await get(`/address/${path}/txs`);
      add(first);
      const seen = new Set();
      for (let last = lastOf(first) ?? ''; last !== undefined && !seen.has(last); ) {
        seen.add(last);
        const txs = await get(`/address/${path}/txs/chain${last && `/${last}`}`);
        add(txs);
        last = lastOf(txs);
      }
    } else if (mode === 'chronik') {
      for (let page = 0, pages = 1; page < pages; page += 1) {
        const hist = await requestProto(
          `/script/${encodeURIComponent(kind)}/${bytesToHex(hash)}/history?page=${page}&page_size=200`,
          (b) => CoreProto.TxHistoryPage.decode(b),
        );
        add((hist.txs ?? []).map(normalizeChronikProtoTx));
        pages = Number(hist.numPages ?? 1);
      }
    } else if (mode === 'haskoin') {
      for (let offset = 0; ; offset += 50) {
        const page = await get(`/address/${path}/transactions/full?limit=50&offset=${offset}`);
        if (!Array.isArray(page) || page.length === 0) break;
        add(page);
        if (page.length < 50) break;
      }
    } else if (mode === 'blockchair') {
      for (let offset = 0; ; offset += 100) {
        const data = await get(`/dashboards/address/${path}?limit=100&offset=${offset}`);
        const entry = data?.data?.[address] ?? Object.values(data?.data ?? {})[0];
        const txHashes = Array.isArray(entry?.transactions) ? entry.transactions : [];
        if (txHashes.length === 0) break;
        for (const txid of txHashes) {
          const tx = await getTx(txid).catch(() => null);
          if (tx) add([tx]);
        }
        if (txHashes.length < 100) break;
      }
    } else if (mode === 'blockcypher') {
      // By coin and not by transaction: `/full` gives 50 at a time and can never show the rest of a block with more.
      const { refs, isComplete: hasAll } = await readBlockcypherRefs(address);
      isComplete = hasAll;
      for (const ref of refs.filter((r) => Number(r.tx_output_n) >= 0)) {
        const coin = blockcypherCoin(ref);
        const id = `${coin.txid}:${coin.vout}`;
        found.set(id, coin);
        if (ref.spent === true || ref.spent_by) spent.add(id);
      }
    } else {
      for (let page = 0, pages = 1; page < pages; page += 1) {
        const data = await get(`/api/v2/address/${path}?details=txs&pageSize=1000&page=${page + 1}`);
        add(data?.txs ?? data?.transactions ?? []);
        pages = Number(data?.numPages ?? data?.totalPages ?? 1);
      }
    }
    return { coins: [...found].map(([id, coin]) => ({ ...coin, spent: spent.has(id) })), isComplete };
  }

  /**
   * Every entry of an address at BlockCypher, the newest 2,000 at a time. `before` takes only blocks below it, and a
   * page can end in the middle of a block. `isComplete` is false when one block alone has more than a page.
   */
  async function readBlockcypherRefs(address, filter = '') {
    const refs = new Map();
    for (let before = ''; ; ) {
      const res = await request(`/addrs/${encodeURIComponent(address)}?${filter}limit=2000${before && `&before=${before}`}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const data = await readResponseJson(res);
      const page = [...(data?.txrefs ?? []), ...(data?.unconfirmed_txrefs ?? [])];
      const known = refs.size;
      for (const ref of page) refs.set(`${ref.tx_hash}:${ref.tx_output_n}:${ref.tx_input_n}`, ref);
      if (!data?.hasMore) return { refs: [...refs.values()], isComplete: true };
      const oldest = Math.min(...page.map((ref) => Number(ref.block_height ?? -1)).filter((height) => height > 0));
      if (refs.size === known || !Number.isFinite(oldest)) return { refs: [...refs.values()], isComplete: false };
      before = String(oldest + 1);
    }
  }

  function blockcypherCoin(ref) {
    const height = Number(ref.block_height ?? -1);
    const confirmations = Math.max(0, Number(ref.confirmations ?? 0));
    return {
      txid: String(ref.tx_hash ?? '').toLowerCase(),
      vout: Number(ref.tx_output_n),
      valueSats: toBigIntSats(ref.value ?? 0, 'utxo.value').toString(),
      confirmed: height > 0 || confirmations > 0,
      blockHeight: height > 0 ? height : 0,
      confirmations,
    };
  }

  /** These servers give every coin of an address, page by page: the history has no other one, and it costs a question for each transaction. */
  const listsEveryCoin = mode === 'blockchair' || mode === 'blockcypher';

  async function getFundingUtxos(address, amountSats) {
    const need = BigInt(amountSats) + info.maxFeeSats;
    const sumOf = (coins) => coins.reduce((sum, u) => sum + BigInt(u.valueSats), 0n);
    let listError = null;
    const withoutToken = (coins) => coins.filter((u) => !u.hasToken);
    const utxos = await getUtxos(address).then(withoutToken).catch((err) => {
      listError = err;
      return [];
    });
    if (sumOf(utxos) >= need || (listsEveryCoin && !listError)) return utxos;
    const { coins: all } = await readAddressOutputs(address).catch((err) => {
      if (listError) throw listError;
      console.error(`[vase] could not read the history of ${address}:`, err);
      return { coins: [] };
    });
    const ids = new Set(utxos.map((u) => `${u.txid}:${u.vout}`));
    const more = all
      .filter((u) => !u.spent && !ids.has(`${u.txid}:${u.vout}`))
      .sort((a, b) => Number(b.confirmed) - Number(a.confirmed) || Number(BigInt(b.valueSats) - BigInt(a.valueSats)));
    for (const coin of more) {
      if (sumOf(utxos) >= need) break;
      if (!(await watchOutpointSpend(coin)).spent) utxos.push(...withoutToken([coin]));
    }
    return utxos;
  }

  async function lookupOutpoint({ address, txid, vout, exactSats, minSats, tipHeight }) {
    let expectedScriptHex;
    try {
      expectedScriptHex = bytesToHex(decodeDestinationScript(address, info.descriptor)).toLowerCase();
    } catch {
      return { handled: false, utxo: null };
    }

    let tx;
    try {
      tx = await getTx(txid);
    } catch (err) {
      return { handled: false, utxo: null, gone: isNotFoundForeignError(err) };
    }
    if (!tx || typeof tx !== 'object') {
      return { handled: false, utxo: null };
    }

    if (mode === 'esplora') {
      if (!Array.isArray(tx.vout)) return { handled: false, utxo: null };
      const indices = vout !== null ? [vout] : tx.vout.map((_, idx) => idx);
      for (const idx of indices) {
        const out = tx.vout[idx];
        if (!out || typeof out !== 'object') continue;
        const outScript = typeof out.scriptpubkey === 'string' ? out.scriptpubkey.trim().toLowerCase() : '';
        const outAddr = typeof out.scriptpubkey_address === 'string' ? out.scriptpubkey_address.trim() : '';
        if (outScript ? outScript !== expectedScriptHex : outAddr !== address) continue;
        const val = toBigIntSats(out.value ?? 0, 'vout.value');
        if (exactSats !== null ? val !== exactSats : val < minSats) continue;
        let outspend;
        try {
          const outspendRes = await request(`/tx/${txid}/outspend/${idx}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
          });
          outspend = await readResponseJson(outspendRes);
        } catch {
          return { handled: false, utxo: null };
        }
        if (outspend?.spent) continue;
        const confirmed = Boolean(tx.status?.confirmed);
        const blockHeight = Number(tx.status?.block_height ?? 0);
        const confirmations =
          confirmed && blockHeight > 0 && tipHeight >= blockHeight
            ? tipHeight - blockHeight + 1
            : 0;
        return {
          handled: true,
          utxo: {
            txid,
            vout: idx,
            valueSats: val.toString(),
            confirmed,
            blockHeight: Number.isFinite(blockHeight) ? blockHeight : 0,
            confirmations,
          },
        };
      }
      return { handled: true, utxo: null };
    }

    if (mode === 'chronik' || mode === 'haskoin' || mode === 'blockchair' || mode === 'blockcypher') {
      if (!Array.isArray(tx.outputs)) return { handled: false, utxo: null };
      const indices = vout !== null ? [vout] : tx.outputs.map((_, idx) => idx);
      for (const idx of indices) {
        const out = tx.outputs[idx];
        if (!out || typeof out !== 'object') continue;
        const outScript = typeof out.outputScript === 'string' ? out.outputScript.trim().toLowerCase() : '';
        if (outScript !== expectedScriptHex) continue;
        if (out.spentBy || out.spent === true) continue;
        const val = toBigIntSats(out.sats ?? out.value ?? 0, 'output.value');
        if (exactSats !== null ? val !== exactSats : val < minSats) continue;
        const blockHeight = Number(tx.block?.height ?? 0);
        const explicitConf = Number(tx.confirmations ?? 0);
        const confirmed = blockHeight > 0 || explicitConf > 0;
        const confirmations =
          explicitConf > 0
            ? explicitConf
            : confirmed && blockHeight > 0 && tipHeight >= blockHeight
              ? tipHeight - blockHeight + 1
              : 0;
        return {
          handled: true,
          utxo: {
            txid,
            vout: idx,
            valueSats: val.toString(),
            confirmed,
            blockHeight: Number.isFinite(blockHeight) ? blockHeight : 0,
            confirmations,
          },
        };
      }
      return { handled: true, utxo: null };
    }

    if (mode === 'blockbook') {
      if (!Array.isArray(tx.vout)) return { handled: false, utxo: null };
      const indices = vout !== null ? [vout] : tx.vout.map((_, idx) => idx);
      for (const idx of indices) {
        const out = tx.vout[idx];
        if (!out || typeof out !== 'object') continue;
        const outScript = typeof out.hex === 'string' ? out.hex.trim().toLowerCase() : '';
        const addrs = Array.isArray(out.addresses) ? out.addresses : [];
        if (outScript ? outScript !== expectedScriptHex : !addrs.includes(address)) continue;
        if (out.spent === true || out.spentTxId) continue;
        const val = toBigIntSats(out.value ?? 0, 'vout.value');
        if (exactSats !== null ? val !== exactSats : val < minSats) continue;
        const confirmations = Number(tx.confirmations ?? 0);
        const blockHeight = Number(tx.blockHeight ?? 0);
        const confirmed = confirmations > 0 || blockHeight > 0;
        return {
          handled: true,
          utxo: {
            txid,
            vout: idx,
            valueSats: val.toString(),
            confirmed,
            blockHeight: Number.isFinite(blockHeight) ? blockHeight : 0,
            confirmations:
              Number.isFinite(confirmations) && confirmations >= 0
                ? confirmations
                : confirmed && blockHeight > 0 && tipHeight >= blockHeight
                  ? tipHeight - blockHeight + 1
                  : 0,
          },
        };
      }
      return { handled: true, utxo: null };
    }

    return { handled: false, utxo: null };
  }

  async function watchHtlcLock({
    address,
    expectedAmountSats,
    minAmountSats = 0n,
    txid = null,
    vout = null,
    includeTipInfo = true,
    isGood = canBeSpent,
    listOnly = false,
  }) {
    const exactSats = expectedAmountSats !== undefined ? toBigIntSats(expectedAmountSats, 'expectedAmountSats') : null;
    const minSats = toBigIntSats(minAmountSats, 'minAmountSats');
    let tipHeight = 0;
    let medianTimePast = 0;
    if (includeTipInfo) {
      const tip = await getTipInfo();
      tipHeight = tip.height;
      medianTimePast = tip.medianTimePast;
    }

    let targetTxid = typeof txid === 'string' && HEX_32_RE.test(txid) ? txid.toLowerCase() : null;
    let targetVout = Number.isInteger(vout) && vout >= 0 ? vout : null;

    if (targetTxid !== null) {
      const direct = await lookupOutpoint({
        address,
        txid: targetTxid,
        vout: targetVout,
        exactSats,
        minSats,
        tipHeight,
      });
      if (direct.handled) {
        return {
          funded: Boolean(direct.utxo),
          utxo: direct.utxo,
          utxos: direct.utxo ? [direct.utxo] : [],
          isGood: Boolean(direct.utxo),
          tipHeight,
          medianTimePast,
        };
      }
      if (direct.gone && exactSats !== null) {
        targetTxid = null;
        targetVout = null;
      }
    }

    let listError = null;
    const utxos = await getUtxos(address).catch((err) => {
      listError = err;
      return [];
    });
    const matchesOf = (coins) => coins
      .filter((u) => {
        const val = BigInt(u.valueSats);
        if (exactSats !== null ? val !== exactSats : val < minSats) return false;
        if (targetTxid !== null && u.txid !== targetTxid) return false;
        if (targetVout !== null && u.vout !== targetVout) return false;
        return true;
      })
      .map((u) => {
        let confirmations = 0;
        if (typeof u.confirmations === 'number' && Number.isSafeInteger(u.confirmations) && u.confirmations >= 0) {
          confirmations = u.confirmed ? u.confirmations : 0;
        } else if (u.confirmed && u.blockHeight > 0 && tipHeight >= u.blockHeight) {
          confirmations = tipHeight - u.blockHeight + 1;
        }
        return { ...u, confirmations };
      })
      .sort((a, b) => Number(b.confirmed) - Number(a.confirmed) || b.confirmations - a.confirmations);
    const firstGood = async (coins) => {
      for (const coin of coins) if (await isGood(coin)) return coin;
      return null;
    };

    let matching = matchesOf(utxos);
    let good = await firstGood(matching);
    if (!good && exactSats !== null && targetTxid === null && !listOnly && (listError || !listsEveryCoin)) {
      const listed = new Set(matching.map((u) => `${u.txid}:${u.vout}`));
      const others = [];
      for (const { txid: id, vout: idx, valueSats } of (await readAddressOutputs(address).catch(() => ({ coins: [] }))).coins) {
        if (BigInt(valueSats) !== exactSats || listed.has(`${id}:${idx}`)) continue;
        const { utxo } = await lookupOutpoint({ address, txid: id, vout: idx, exactSats, minSats, tipHeight });
        if (utxo) others.push(utxo);
      }
      good = await firstGood(matchesOf(others));
      matching = matchesOf([...matching, ...others]);
    }
    if (listError && matching.length === 0) throw listError;

    return {
      funded: matching.length > 0,
      utxo: good ?? matching[0] ?? null,
      utxos: matching,
      isGood: good !== null,
      mayHideCoins: !listsEveryCoin,
      tipHeight,
      medianTimePast,
    };
  }

  function isNotFoundForeignError(err) {
    return err?.status === 404 || /\b404\b|not found/i.test(String(err?.message ?? ''));
  }

  async function verifyEsploraOutpointMatchesLock({
    txid: cleanTxid,
    vout: voutNum,
    address,
    expectedScriptHex,
    exactSats,
  }) {
    let firstErr = null;
    try {
      const tx = await getTx(cleanTxid);
      if (Array.isArray(tx?.vout)) {
        const out = tx.vout[voutNum];
        if (!out || typeof out !== 'object') return false;
        if (expectedScriptHex !== null) {
          const outScript = typeof out.scriptpubkey === 'string' ? out.scriptpubkey.trim().toLowerCase() : '';
          const outAddr = typeof out.scriptpubkey_address === 'string' ? out.scriptpubkey_address.trim() : '';
          if (outScript ? outScript !== expectedScriptHex : outAddr !== address) return false;
        }
        if (exactSats !== null) {
          const val = toBigIntSats(out.value ?? 0, 'vout.value');
          if (val !== exactSats) return false;
        }
        return true;
      }
    } catch (err) {
      firstErr = err;
    }

    try {
      const rawHex = await getRawTxHex(cleanTxid);
      if (typeof rawHex === 'string' && rawHex.length >= 20 && rawHex.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(rawHex)) {
        const parsed = parseTransaction(hexToBytes(rawHex), info.descriptor);
        if (parsed.ok) {
          const out = parsed.value.outputs[voutNum];
          if (!out) return false;
          if (expectedScriptHex !== null) {
            const outScript = bytesToHex(out.scriptPubKey).toLowerCase();
            if (outScript !== expectedScriptHex) return false;
          }
          if (exactSats !== null && out.value !== exactSats) return false;
          return true;
        }
      }
    } catch (rawErr) {
      if (isNotFoundForeignError(rawErr) && (!firstErr || isNotFoundForeignError(firstErr))) {
        return false;
      }
      throw rawErr;
    }
    if (firstErr && !isNotFoundForeignError(firstErr)) {
      throw firstErr;
    }
    return false;
  }

  async function watchOutpointSpend({
    txid,
    vout = 0,
    address = null,
    expectedAmountSats = undefined,
    expectedHashLockHex = null,
  }) {
    if (typeof txid !== 'string' || !HEX_32_RE.test(txid)) {
      return { spent: false, confirmed: false, confirmations: 0, spendTxid: null, preimageHex: null, spendTxRead: false };
    }
    const cleanTxid = txid.toLowerCase();
    const voutNum = Number(vout);
    if (!Number.isInteger(voutNum) || voutNum < 0) {
      return { spent: false, confirmed: false, confirmations: 0, spendTxid: null, preimageHex: null, spendTxRead: false };
    }

    let expectedScriptHex = null;
    if (typeof address === 'string' && address.trim()) {
      try {
        expectedScriptHex = bytesToHex(decodeDestinationScript(address.trim(), info.descriptor)).toLowerCase();
      } catch {
        return { spent: false, confirmed: false, confirmations: 0, spendTxid: null, preimageHex: null, spendTxRead: false };
      }
    }
    const exactSats =
      expectedAmountSats !== undefined && expectedAmountSats !== null
        ? toBigIntSats(expectedAmountSats, 'expectedAmountSats')
        : null;

    let spent = false;
    let confirmed = false;
    let confirmations = 0;
    let spendTxid = null;

    if (mode === 'esplora') {
      const res = await request(`/tx/${cleanTxid}/outspend/${voutNum}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const data = await readResponseJson(res);
      spent = Boolean(data?.spent);
      if (!spent) {
        return { spent: false, confirmed: false, confirmations: 0, spendTxid: null, preimageHex: null, spendTxRead: false };
      }
      if (expectedScriptHex !== null || exactSats !== null) {
        const matched = await verifyEsploraOutpointMatchesLock({
          txid: cleanTxid,
          vout: voutNum,
          address: typeof address === 'string' ? address.trim() : null,
          expectedScriptHex,
          exactSats,
        });
        if (!matched) {
          return { spent: false, confirmed: false, confirmations: 0, spendTxid: null, preimageHex: null, spendTxRead: false };
        }
      }
      spendTxid = typeof data?.txid === 'string' ? data.txid.toLowerCase() : null;
      if (typeof data?.status?.confirmed === 'boolean') {
        confirmed = data.status.confirmed;
        if (confirmed && Number(data?.status?.block_height) > 0) {
          try {
            const tip = await getTipInfo();
            confirmations = Math.max(1, tip.height - Number(data.status.block_height) + 1);
          } catch {
            confirmations = 1;
          }
        }
      } else if (spent && spendTxid) {
        try {
          const conf = await getTxConfirmations(spendTxid);
          confirmed = conf.confirmed;
          confirmations = conf.confirmations;
        } catch {
          confirmed = false;
        }
      }
    } else {
      const tx = await getTx(cleanTxid, { withSpenders: true });
      const out = tx?.outputs?.[voutNum] ?? tx?.vout?.[voutNum];
      if (!out || typeof out !== 'object') {
        return { spent: false, confirmed: false, confirmations: 0, spendTxid: null, preimageHex: null, spendTxRead: false };
      }
      if (expectedScriptHex !== null) {
        if (mode === 'blockbook') {
          const outScript = typeof out.hex === 'string' ? out.hex.trim().toLowerCase() : '';
          const addrs = Array.isArray(out.addresses) ? out.addresses : [];
          if (outScript ? outScript !== expectedScriptHex : !addrs.includes(address.trim())) {
            return { spent: false, confirmed: false, confirmations: 0, spendTxid: null, preimageHex: null, spendTxRead: false };
          }
        } else {
          const outScript = typeof out.outputScript === 'string' ? out.outputScript.trim().toLowerCase() : '';
          if (outScript !== expectedScriptHex) {
            return { spent: false, confirmed: false, confirmations: 0, spendTxid: null, preimageHex: null, spendTxRead: false };
          }
        }
      }
      if (exactSats !== null) {
        const val = toBigIntSats(out.sats ?? out.value ?? 0, 'output.value');
        if (val !== exactSats) {
          return { spent: false, confirmed: false, confirmations: 0, spendTxid: null, preimageHex: null, spendTxRead: false };
        }
      }
      if (out?.spentBy?.txid) {
        spent = true;
        spendTxid = String(out.spentBy.txid).toLowerCase();
      } else if (out?.spentTxId) {
        spent = true;
        spendTxid = String(out.spentTxId).toLowerCase();
      } else if (out?.spent === true) {
        spent = true;
      }
      if (spent && spendTxid) {
        try {
          const conf = await getTxConfirmations(spendTxid);
          confirmed = conf.confirmed;
          confirmations = conf.confirmations;
        } catch {
          confirmed = false;
        }
      }
    }

    const wantsPreimage = Boolean(expectedHashLockHex && HEX_32_RE.test(expectedHashLockHex));
    let preimageHex = null;
    let spendTxRead = !wantsPreimage;
    let spendTxError = null;
    let spendLocktime;
    if (spent && spendTxid && wantsPreimage) {
      try {
        const rawHex = await getRawTxHex(spendTxid);
        if (
          typeof rawHex === 'string' &&
          rawHex.length >= 20 &&
          rawHex.length % 2 === 0 &&
          /^[0-9a-fA-F]+$/.test(rawHex)
        ) {
          preimageHex = extractPreimageFromTx({
            chain: info.chain,
            network: info.network,
            rawTxHex: rawHex,
            expectedHashLockHex,
          });
          spendLocktime = new DataView(hexToBytes(rawHex.slice(-8)).buffer).getUint32(0, true);
          spendTxRead =
            preimageHex !== null || parseTransaction(hexToBytes(rawHex), info.descriptor).ok;
          if (!spendTxRead) {
            spendTxError = `Failed to parse ${info.chain} spend transaction ${spendTxid}.`;
          }
        } else {
          spendTxError = `Empty raw transaction response for ${info.chain} spend ${spendTxid}.`;
        }
      } catch (err) {
        preimageHex = null;
        spendTxRead = false;
        spendTxError = err instanceof Error ? err.message : String(err);
      }
    }

    return {
      spent,
      confirmed,
      confirmations,
      spendTxid,
      preimageHex,
      spendTxRead,
      spendLocktime,
      lockTxid: cleanTxid,
      lockVout: voutNum,
      ...(spendTxError ? { spendTxError } : {}),
    };
  }

  /**
   * Find the transaction that spent funding coin `txid:vout` (whatever its txid
   * is — survives Dogecoin / legacy txid malleability) and locate the output
   * paying `expectedLockAddress` (`lockVout: null` when it has none). `isGone`: the server does not know the coin, as
   * when the sender of a payment without a block replaced it.
   */
  async function findCoinSpend({ txid, vout = 0, expectedLockAddress = null, expectedAmountAtoms = null }) {
    const unspent = { spent: false, confirmed: false, confirmations: 0, spendTxid: null, lockVout: 0 };
    let spend;
    try {
      spend = await watchOutpointSpend({ txid, vout });
      if (!spend.spent && mode === 'esplora') await getTx(txid); // it calls a coin that it does not know unspent
    } catch (err) {
      if (isNotFoundForeignError(err)) return { ...unspent, isGone: true };
      throw err;
    }
    if (!spend.spent || !spend.spendTxid) return unspent;
    let lockVout = 0;
    if (expectedLockAddress) {
      const expectedScript = bytesToHex(decodeDestinationScript(expectedLockAddress, info.descriptor)).toLowerCase();
      const expectedVal = expectedAmountAtoms !== null && expectedAmountAtoms !== undefined ? BigInt(expectedAmountAtoms) : null;
      const { tx } = await readTx(spend.spendTxid);
      const idx = tx.outputs.findIndex(
        (o) => bytesToHex(o.scriptPubKey).toLowerCase() === expectedScript && (expectedVal === null || o.value === expectedVal),
      );
      lockVout = idx >= 0 ? idx : null; // null: the coin went into something else, and this lock can never come
    }
    return {
      spent: true,
      confirmed: Boolean(spend.confirmed),
      confirmations: Number(spend.confirmations ?? 0),
      spendTxid: spend.spendTxid,
      lockVout,
    };
  }

  async function watchHtlcSpend(lock) {
    const { txid, address, expectedAmountSats } = lock;
    const canSearch = Boolean(address) && expectedAmountSats !== undefined && expectedAmountSats !== null;
    if (!canSearch) return watchOutpointSpend(lock);
    if (typeof txid === 'string' && HEX_32_RE.test(txid)) {
      try {
        const named = await watchOutpointSpend(lock);
        if (!named.spent && mode === 'esplora') await getTx(txid);
        return named;
      } catch (err) {
        if (!isNotFoundForeignError(err)) throw err;
      }
    }
    const isTheirs = lock.theirRefundTimeUnix !== undefined;
    let claimed = null;
    let unspent = null;
    let unread = null;
    let refunded = null;
    const exactSats = toBigIntSats(expectedAmountSats, 'expectedAmountSats');
    const { coins, isComplete } = await readAddressOutputs(address);
    // Those in a block first: anyone can send a coin of this amount and replace it before a block takes it.
    const sameAmount = coins.filter((out) => BigInt(out.valueSats) === exactSats).sort((a, b) => Number(b.confirmed) - Number(a.confirmed));
    for (const outpoint of sameAmount) {
      const spend = await watchOutpointSpend({ ...lock, ...outpoint });
      if (isTheirs ? !spend.spent : spend.preimageHex) return spend;
      if (!spend.spent) unspent = spend;
      else if (spend.preimageHex) claimed = claimed?.confirmed === false ? claimed : spend;
      else if (spend.spendTxRead) refunded = spend;
      else unread = spend;
    }
    if (!isComplete && !claimed) throw new Error(`This ${info.chain} server does not list every payment to ${address}.`);
    return (
      unread ?? unspent ?? claimed ?? refunded ?? { spent: false, confirmed: false, confirmations: 0, spendTxid: null, preimageHex: null, spendTxRead: false }
    );
  }

  async function getFeeRate({ isUrgent = false } = {}) {
    if (mode === 'esplora') {
      try {
        const res = await request('/fee-estimates', {
          method: 'GET',
          headers: { Accept: 'application/json' },
        });
        const estimates = await readResponseJson(res);
        const rawRate = Number(estimates?.['3'] ?? estimates?.['6'] ?? estimates?.['1'] ?? NaN);
        if (Number.isFinite(rawRate) && rawRate > 0) {
          let rate = BigInt(Math.ceil(rawRate));
          if (rate < info.minFeeRateSatPerVbyte) rate = info.minFeeRateSatPerVbyte;
          if (!isUrgent && rate > info.maxFeeRateSatPerVbyte) rate = info.maxFeeRateSatPerVbyte;
          return rate;
        }
      } catch {
        // Fallback to wallet default fee rate when endpoint does not serve /fee-estimates (e.g. regtest).
      }
    }
    return info.defaultFeeRateSatPerVbyte;
  }

  return {
    chain: info.chain,
    network: info.network,
    adapter: mode,
    baseUrl,
    getTipInfo,
    getFeeRate,
    getUtxos,
    listUnspent: async (address) => new Set((await getUtxos(address)).map((u) => `${u.txid}:${u.vout}`)),
    getFundingUtxos,
    withToken,
    lookupOutpoint,
    broadcastTx: (rawTxHex, opts) => sendTx(() => broadcastTx(rawTxHex, opts)),
    getTx,
    getRawTxHex,
    readTx,
    getTxConfirmations,
    blocksUntilSpendable,
    txState,
    confirmationsOf,
    watchHtlcLock,
    watchOutpointSpend,
    watchHtlcSpend,
    findCoinSpend,
  };
}

/**
 * What only the transaction that paid a coin tells about it. `readTx` checks the hash, so one server that answers is
 * enough, and a transaction never changes, so each is asked once.
 */
function coinFacts(chain, readTx) {
  const known = new Map();
  const readOnce = (txid) => {
    if (!known.has(txid)) known.set(txid, readTx(txid).catch((err) => { known.delete(txid); throw err; }));
    return known.get(txid);
  };
  return {
    /**
     * This coin with the CashToken that is in the same output, when it has one (`tokenPrefix`). On Bitcoin Cash the
     * signature of whoever spends the coin covers it too. Without an answer of the server it is the coin alone: nearly
     * no coin has a token, and a claim or refund cannot wait.
     */
    async withToken(utxo) {
      if (chain !== 'bitcoincash') return utxo;
      const script = await readOnce(utxo.txid).then(({ tx }) => tx.outputs[utxo.vout]?.scriptPubKey, () => null);
      if (script?.[0] !== CASH_TOKEN_PREFIX) return utxo;
      return { ...utxo, hasToken: true, tokenPrefix: script.slice(0, -P2SH_SCRIPT_BYTES) };
    },
    async blocksUntilSpendable(txid, confirmations) {
      const blocksLeft = COINBASE_MATURITY[chain] - confirmations;
      if (blocksLeft <= 0) return 0;
      const { raw } = await readOnce(txid);
      return /^.{8}(0001)?010{64}/.test(bytesToHex(raw.slice(0, 40))) ? blocksLeft : 0;
    },
  };
}

/**
 * Multi-server foreign-chain client (owner decision 3):
 * When at least two independent public servers are configured for a chain,
 * queries at least two unrelated servers and requires them to agree before
 * acting on any read (lock inspection, spend check, tip clock).
 *
 * When servers disagree or fewer than two answer, throws `ServerQuorumError`
 * (`code: 'server_quorum_wait'`) so Vase waits, tells the user clearly, and
 * retries automatically — refusing nobody for good.
 *
 * Broadcasts fan out to every configured server and succeed as soon as any
 * server accepts the transaction.
 */
export function createQuorumForeignChainClient({
  chain,
  network = 'mainnet',
  endpoints,
  fetchImpl = pageFetch,
  createSingleClient = createForeignChainClient,
  pace,
  isFresh = false,
} = {}) {
  const urls = Array.isArray(endpoints)
    ? endpoints.filter((u) => typeof u === 'string' && u.trim())
    : typeof endpoints === 'string' && endpoints.trim()
      ? [endpoints.trim()]
      : foreignEndpoints(endpoints, chain, network);

  if (urls.length === 0) {
    throw new Error(`No endpoints configured for ${chain}/${network}.`);
  }
  if (urls.length === 1) {
    return createSingleClient({ chain, network, endpoint: urls[0], fetchImpl, pace, isFresh });
  }

  const clients = urls.map((url) => createSingleClient({ chain, network, endpoint: url, fetchImpl, pace, isFresh }));
  /** Two servers that tell the time of a chain may be this many blocks apart: an hour. */
  const maxSpread = Math.max(2, Math.ceil((BLOCKS_PER_DAY[chain] ?? 144) / 24));
  /** The highest number that two servers reach: a third one that stands still or lies changes nothing. */
  const ofTwo = (values) => [...values].map(Number).sort((a, b) => b - a)[Math.min(values.length, 2) - 1] ?? 0;
  /** The time of the chain, the later one of two servers: that is worse for showing a secret. Of three, one alone cannot stop a swap. */
  const clockOf = (answers) => {
    const times = answers.map((r) => Number(r.value?.medianTimePast ?? 0)).filter((t) => t > 0);
    return times.length > 2 ? ofTwo(times) : Math.max(0, ...times);
  };

  async function askAll(fn) {
    const settled = await Promise.allSettled(clients.map((client) => fn(client)));
    const ok = [];
    const failed = [];
    settled.forEach((s, idx) => {
      if (s.status === 'fulfilled') ok.push({ url: urls[idx], value: s.value });
      else failed.push({ url: urls[idx], reason: s.reason?.message ?? String(s.reason) });
    });
    return { ok, failed };
  }

  function assertEnough({ ok, failed }, required) {
    if (ok.length >= required) return ok;
    const detail = failed.map((f) => `${new URL(f.url).hostname}: ${f.reason}`).join('; ');
    throw new ServerQuorumError(chain, `only ${ok.length} of ${required} required servers answered (${detail || 'server silent'})`);
  }

  /**
   * `required`: 2 servers that agree. 1 only for the height of the chain once the secret is public (`anyServer`): then the
   * other side can take the user's coins, and a claim that waits for a second server can come too late. Which coin is
   * claimed then, see `findClaimableCoins`. What ends the watch of a swap (a spend that is deep) always needs 2.
   */
  const readsOf = (required) => {
    const queryAll = async (fn) => assertEnough(await askAll(fn), required);

    async function getTipInfo() {
      const all = await queryAll((c) => c.getTipInfo());
      const heightOf = (r) => Number(r.value?.height ?? 0);
      // Those that agree, the highest ones first. With a public secret the newest height counts: a server that stands
      // still must not stop the fee from going up.
      const ok = required === 1 ? all : all
        .map((top) => all.filter((r) => heightOf(r) <= heightOf(top) && heightOf(top) - heightOf(r) <= maxSpread))
        .filter((group) => group.length >= required)
        .sort((a, b) => Math.max(...b.map(heightOf)) - Math.max(...a.map(heightOf)))[0];
      if (!ok) throw new ServerQuorumError(chain, `servers disagree on tip height (${all.map(heightOf).join(' vs ')})`);
      const heights = ok.map(heightOf);
      const mtps = ok.map((r) => Number(r.value?.medianTimePast ?? 0)).filter((t) => t > 0);
      return {
        height: required > 1 ? ofTwo(heights) : Math.max(...heights),
        ...(required > 1 ? {} : { agreedHeight: heights.sort((a, b) => b - a)[1] ?? null }), // what two servers confirm
        medianTimePast: clockOf(ok),
        minMedianTimePast: mtps.length > 0 ? Math.min(...mtps) : 0,
      };
    }

    /**
     * Anyone can send thousands of coins to the address of a lock, and a server lists them in pages or not at all. A
     * server that does not list a coin that another one found is asked for that very coin, which is one question. The
     * history is read only when no server lists one.
     */
    async function findLocks(args) {
      if (args.txid) return queryAll((c) => c.watchHtlcLock(args));
      const ask = (c, more) => c.watchHtlcLock({ ...args, ...more }).then((value) => ({ value }), (reason) => ({ reason }));
      let answers = await Promise.all(clients.map((c) => ask(c, { listOnly: true })));
      if (!answers.some(({ value }) => value?.isGood)) {
        answers = await Promise.all(answers.map((answer, i) => (answer.value && !answer.value.mayHideCoins ? answer : ask(clients[i]))));
      }
      const idOf = ({ txid, vout }) => `${txid}:${vout}`;
      const coins = new Map(answers.flatMap(({ value }) => value?.utxos ?? []).map((coin) => [idOf(coin), coin]));
      await Promise.all(clients.map(async (c, i) => {
        const own = new Set((answers[i].value?.utxos ?? []).map(idOf));
        const missing = [...coins.values()].filter((coin) => !own.has(idOf(coin)));
        if (missing.length === 0 || !c.lookupOutpoint) return;
        const tip = answers[i].value ?? (await c.getTipInfo().then(({ height, medianTimePast }) => ({ tipHeight: height, medianTimePast }), () => null));
        if (!tip) return;
        const exactSats = [undefined, null].includes(args.expectedAmountSats) ? null : BigInt(args.expectedAmountSats);
        const utxos = [...(tip.utxos ?? [])];
        for (const { txid, vout } of missing) {
          const { utxo } = await c.lookupOutpoint({ address: args.address, txid, vout, exactSats, minSats: 0n, tipHeight: tip.tipHeight });
          if (utxo) utxos.push({ ...utxo, isNamed: true });
        }
        if (utxos.length > 0) answers[i] = { value: { ...tip, funded: true, utxo: tip.utxo ?? utxos[0], utxos } };
      }));
      return assertEnough({
        ok: answers.flatMap(({ value }, i) => (value ? [{ url: urls[i], value }] : [])),
        failed: answers.flatMap(({ value, reason }, i) => (value ? [] : [{ url: urls[i], reason: reason?.message ?? String(reason) }])),
      }, required);
    }

    async function watchHtlcLock(args) {
      const ok = await findLocks(args);
      const fundedFlags = ok.map((r) => Boolean(r.value?.funded));
      const fundedTrue = ok.filter((r) => r.value?.funded && r.value?.utxo);
      const fundedFalse = ok.filter((r) => !r.value?.funded);

      if (fundedFalse.length >= required) {
        const heights = fundedFalse.map((r) => Number(r.value?.tipHeight ?? 0));
        return {
          funded: false,
          utxo: null,
          utxos: [],
          isGood: false,
          tipHeight: ofTwo(heights),
          medianTimePast: clockOf(ok),
        };
      }

      // Group agreeing funded servers by outpoint `txid:vout:valueSats` across all matching UTXOs
      // so differing sort orders across servers never cause a false disagreement.
      const byOutpoint = new Map();
      for (const r of fundedTrue) {
        const list = Array.isArray(r.value.utxos) && r.value.utxos.length > 0 ? r.value.utxos : [r.value.utxo];
        const seenInServer = new Set();
        for (const u of list) {
          if (!u) continue;
          const key = `${u.txid}:${u.vout}:${u.valueSats}`;
          if (seenInServer.has(key)) continue;
          seenInServer.add(key);
          const group = byOutpoint.get(key) ?? [];
          group.push({ utxo: u, tipHeight: r.value.tipHeight, isGood: u.isNamed || (Boolean(r.value.isGood) && u.txid === r.value.utxo?.txid && u.vout === r.value.utxo?.vout) });
          byOutpoint.set(key, group);
        }
      }
      const agreedGroups = [...byOutpoint.values()]
        .filter((group) => group.length >= required)
        .sort((x, y) => y.length - x.length);
      const isGoodGroup = (group) => Boolean(ofTwo(group.map((e) => Boolean(e.isGood))));
      const agreed = agreedGroups.find(isGoodGroup) ?? agreedGroups[0];
      if (!agreed) {
        throw new ServerQuorumError(
          chain,
          fundedFlags.some(Boolean) && fundedFlags.some((f) => !f)
            ? 'servers disagree on whether the lock exists'
            : 'servers disagree on lock outpoint or amount',
        );
      }
      const coinOf = (group) => ({
        ...group[0].utxo,
        confirmed: Boolean(ofTwo(group.map((e) => Boolean(e.utxo?.confirmed)))),
        confirmations: ofTwo(group.map((e) => e.utxo?.confirmations ?? 0)),
      });
      return {
        funded: true,
        utxo: coinOf(agreed),
        utxos: agreedGroups.map(coinOf),
        isGood: isGoodGroup(agreed),
        tipHeight: ofTwo(agreed.map((g) => g.tipHeight ?? 0)),
        medianTimePast: clockOf(ok),
      };
    }

    async function quorumSpendCheck(fn) {
      const answers = await askAll(fn);
      const { ok } = answers;
      // If ANY server sees a valid preimage matching expectedHashLockHex, that preimage
      // is self-verifying (SHA-256(S) == H)! Never let a lagging server hide a public secret.
      const withSecret = ok.find((r) => r.value?.preimageHex);
      if (withSecret) {
        const confirming = ok.filter((r) => r.value?.spent && r.value?.spendTxid === withSecret.value.spendTxid);
        return {
          ...withSecret.value,
          confirmed: confirming.length >= 2 && Boolean(ofTwo(confirming.map((r) => Boolean(r.value.confirmed)))),
          confirmations: confirming.length >= 2 ? ofTwo(confirming.map((r) => r.value.confirmations ?? 0)) : 0,
        };
      }

      assertEnough(answers, required);
      const unspent = ok.filter((r) => !r.value?.spent);
      if (unspent.length >= required) return unspent[0].value;

      const bySpend = new Map();
      for (const r of ok.filter((x) => x.value?.spent)) {
        const key = String(r.value.spendTxid ?? 'spent');
        const group = bySpend.get(key) ?? [];
        group.push(r.value);
        bySpend.set(key, group);
      }
      const agreed = [...bySpend.values()].find((g) => g.length >= required);
      if (!agreed) {
        throw new ServerQuorumError(chain, 'servers disagree on whether the output is spent');
      }
      return {
        ...(agreed.find((g) => g.spendTxRead) ?? agreed[0]),
        confirmed: Boolean(ofTwo(agreed.map((g) => Boolean(g.confirmed)))),
        confirmations: ofTwo(agreed.map((g) => g.confirmations ?? 0)),
        spendTxRead: Boolean(ofTwo(agreed.map((g) => Boolean(g.spendTxRead)))),
      };
    }

    async function watchOutpointSpend(args) {
      return quorumSpendCheck((c) => c.watchOutpointSpend(args));
    }

    async function watchHtlcSpend(lock) {
      return quorumSpendCheck((c) => c.watchHtlcSpend(lock));
    }

    async function findCoinSpend(args) {
      const ok = await queryAll((c) => c.findCoinSpend(args));
      const unspent = ok.filter((r) => !r.value?.spent);
      if (unspent.length >= required) return { ...unspent[0].value, isGone: unspent.filter((r) => r.value.isGone).length >= required };
      const bySpend = new Map();
      for (const r of ok.filter((x) => x.value?.spent)) {
        const key = `${r.value.spendTxid}:${r.value.lockVout}`;
        const group = bySpend.get(key) ?? [];
        group.push(r.value);
        bySpend.set(key, group);
      }
      const agreed = [...bySpend.values()].find((g) => g.length >= required);
      if (!agreed) {
        throw new ServerQuorumError(chain, 'servers disagree on the spend of the lock funding coin');
      }
      return {
        ...agreed[0],
        confirmed: Boolean(ofTwo(agreed.map((g) => Boolean(g.confirmed)))),
        confirmations: ofTwo(agreed.map((g) => g.confirmations ?? 0)),
      };
    }

    return { queryAll, getTipInfo, watchHtlcLock, watchOutpointSpend, watchHtlcSpend, findCoinSpend };
  };

  const required = 2;
  const { queryAll, ...reads } = readsOf(required);

  async function broadcastTx(rawTxHex, opts) {
    const settled = await Promise.allSettled(clients.map((c) => c.broadcastTx(rawTxHex, opts)));
    const firstOk = settled.find((s) => s.status === 'fulfilled');
    if (firstOk) return firstOk.value;
    const reasons = settled.map((s) => s.reason);
    const isHad = reasons.some(hadTransaction);
    const isPartial = reasons.some(isTransientOrQuorumError); // who was silent can still take it
    const refuse = (err) => Object.assign(err, { hadTransaction: isHad, isPartial });
    const alreadyKnown = reasons.find((r) => /already in block|already in mempool|already-in-mempool|already-known|already known/i.test(String(r?.message ?? r)));
    if (alreadyKnown) throw refuse(alreadyKnown);
    const nodeRefusal = reasons.find((r) => Number(r?.status ?? 0) >= 400 && Number(r?.status ?? 0) < 500 && Number(r?.status) !== 408 && !isTooManyRequests(r?.status));
    if (nodeRefusal) throw refuse(nodeRefusal);
    throw refuse(new ServerQuorumError(chain, reasons.map((r) => r?.message ?? String(r)).join('; ')));
  }

  async function getFundingUtxos(address, amountSats) {
    const ok = await queryAll((c) => c.getFundingUtxos(address, amountSats));
    // Intersect UTXOs confirmed by >= 2 independent servers so a lying server cannot inject fake funding coins.
    const counts = new Map();
    const byKey = new Map();
    for (const r of ok) {
      for (const u of r.value ?? []) {
        const key = `${u.txid}:${u.vout}:${u.valueSats}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
        if (!byKey.has(key)) byKey.set(key, u);
      }
    }
    const agreed = [...counts.entries()].filter(([, n]) => n >= required).map(([k]) => byKey.get(k));
    if (agreed.length === 0 && ok.some((r) => (r.value?.length ?? 0) > 0)) {
      throw new ServerQuorumError(chain, 'servers disagree on spendable funding coins');
    }
    return agreed;
  }

  /** The unspent coins of an address that two servers show. */
  async function listUnspent(address) {
    const lists = (await queryAll((c) => c.listUnspent(address))).map((r) => r.value);
    return new Set(lists.flatMap((list) => [...list]).filter((id) => lists.filter((list) => list.has(id)).length >= required));
  }

  /**
   * The claims of a lock that only its address names, by what each server shows: a secret proves itself. Blockchair wants
   * a question for each transaction of an address, which anyone can fill with dust, so it is asked only when it is alone
   * or when another one could not tell.
   */
  async function findClaims(lock) {
    const isSlow = (c) => c.adapter === 'blockchair';
    const ask = async (servers) => Promise.allSettled(servers.map((c) => c.watchHtlcSpend(lock)));
    const claimsOf = (answers) => answers.map(({ value }) => value).filter((spend) => spend?.preimageHex);
    const cheap = await ask(clients.filter((c) => !isSlow(c)));
    const claims = claimsOf(cheap);
    if (claims.length > 0 || (cheap.length > 0 && cheap.every(({ status }) => status === 'fulfilled'))) return claims;
    return claimsOf(await ask(clients.filter(isSlow)));
  }

  /** From the first server that has it. One that does not answer is asked last from then on. */
  const readers = [...clients];
  async function readTx(txid) {
    let failure;
    for (const c of [...readers]) {
      try {
        return await c.readTx(txid);
      } catch (err) {
        failure = err;
        readers.push(...readers.splice(readers.indexOf(c), 1));
      }
    }
    throw failure;
  }

  const client = {
    ...clients[0],
    findClaims,
    servers: clients,
    endpoints: urls,
    isQuorum: true,
    ...reads,
    broadcastTx,
    getFundingUtxos,
    listUnspent,
    ...coinFacts(chain, readTx),
  };
  return Object.assign(client, { anyServer: { getTipInfo: readsOf(1).getTipInfo } });
}

/** The questions of `findClaimableCoins` for the user's own Lotus server. */
export function lotusLockClient({ chronik, root, inspectLock = (query) => inspectLotusHtlcLock({ chronik, ...query }) }) {
  const watch = ({ txid, vout, expectedAmountSats, expectedHashLockHex }) =>
    watchLotusHtlcSpend({ chronik, root, txid, vout, expectedHashLockHex, expectedAmountAtoms: expectedAmountSats });
  return {
    watchHtlcLock: ({ txid, vout, expectedAmountSats }) => inspectLock({ root, txid, vout, expectedAmountAtoms: expectedAmountSats }),
    watchOutpointSpend: watch,
    watchHtlcSpend: watch,
    txState: async (txid) => ((await readLotusTxDepth(chronik, txid)) > 0 ? 'mined' : 'waiting'),
  };
}

/**
 * With a public secret: every coin that can be their lock, `{ coins, isSure }`. A list of coins proves nothing then. One
 * server can lie or refuse a long list, a claim that waits takes its coin out of every list, and anyone can send a coin
 * of the same amount and take it back before a block has it. So all of them are claimed: a claim of a coin that is not
 * there costs nothing. `isSure`: two servers show this coin of the lock in a block, and it can be spent. It is the only one
 * then, and no other may be written down. A mining reward that nobody can spend yet is never that one: the search for the
 * lock goes on behind it. `named`: the coins that the record or the site names.
 */
export async function findClaimableCoins(client, { address, expectedAmountSats, expectedHashLockHex, named = [] }) {
  const servers = client.servers ?? [client];
  const value = BigInt(expectedAmountSats);
  const lock = { address, expectedAmountSats, expectedHashLockHex };
  const idOf = ({ txid, vout }) => `${txid}:${vout}`;
  const coinOf = (txid, vout) => ({ txid, vout: Number(vout ?? 0), valueSats: value, valueAtoms: value });
  const isSure = async (coin) => {
    const shown = await Promise.allSettled(servers.map(async (c) => {
      const { utxo } = await c.watchHtlcLock({ ...lock, txid: coin.txid, vout: coin.vout, listOnly: true, includeTipInfo: false });
      const isThere = utxo && idOf(utxo) === idOf(coin)
        ? (utxo.blocksUntilSpendable ?? (await c.blocksUntilSpendable(utxo.txid, Number(utxo.confirmations ?? 0)))) === 0
        : (await c.watchOutpointSpend({ ...lock, txid: coin.txid, vout: coin.vout })).spent;
      return isThere && (await c.txState(coin.txid)) === 'mined';
    }));
    return shown.filter((answer) => answer.value === true).length >= Math.min(2, servers.length);
  };

  const coins = new Map(named.filter((coin) => coin?.txid).map(({ txid, vout }) => coinOf(txid, vout)).map((coin) => [idOf(coin), coin]));
  for (const coin of coins.values()) if (await isSure(coin)) return { coins: [coin], isSure: true };

  const [lists, claims] = await Promise.all([
    // A server that refuses a long list is asked for the history.
    Promise.allSettled(servers.map((c) => {
      const read = (more) => c.watchHtlcLock({ ...lock, includeTipInfo: false, ...more });
      return read({ listOnly: true }).catch(() => read());
    })),
    (client.findClaims ? client.findClaims(lock) : client.watchHtlcSpend(lock).then((spend) => (spend.preimageHex ? [spend] : []))).catch(() => []),
  ]);
  const found = [
    ...claims.map(({ lockTxid, lockVout }) => coinOf(lockTxid, lockVout)),
    ...lists.flatMap(({ value }) => [value?.utxo, value?.utxos?.[0]]).filter(Boolean), // the deepest one that can be spent, and the deepest one
  ].filter((coin) => !coins.has(idOf(coin)));
  for (const coin of found) {
    if (coins.has(idOf(coin))) continue;
    if (await isSure(coin)) return { coins: [coin], isSure: true };
    coins.set(idOf(coin), coin);
  }
  const silent = lists.find(({ status }) => status === 'rejected');
  if (coins.size === 0 && silent) throw silent.reason;
  return { coins: [...coins.values()], isSure: false };
}
