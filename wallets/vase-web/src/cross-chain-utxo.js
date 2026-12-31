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
import { LOTUS_SEQUENCE_FINAL, decodeLotusTransaction } from '@givelotus/nakamoto/lotus';
import { COIN_RENEWAL_POLICY, blocksToSeconds, coinExpiry, coinLifespanFromStatus } from '@givelotus/lotus-wallet';
import { DEFAULT_FOREIGN_ENDPOINTS } from './foreign-endpoints.js';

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
    regtest: DOGE_TESTNET,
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
const COINBASE_MATURITY = Object.freeze({ lotus: 100, bitcoin: 100, bitcoincash: 100, ecash: 100, dogecoin: 240 });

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
 * Compute a wallet-owned fee for a foreign-chain HTLC lock, claim, or refund
 * transaction from the wallet's own fee rate (NEVER from page input).
 * `waitingVbytes`: the transactions that it comes after and that are in no block yet. A miner takes them only
 * together, so it pays for them too.
 * `most`: the highest fee. Without it that of the chain, so that a wrong fee page costs little. When the chain
 * itself shows that this is too low, the coin is at stake: `half` of it, or `all` but the dust (see `raiseWaitingFee`).
 * The size here is a little more than the real one. For a coin that cannot pay that much, the real one is enough.
 */
export function computeForeignHtlcFee({
  chain,
  network = 'mainnet',
  txKind = 'lock',
  inputCount = 1,
  hasChange = true,
  hasWitnessInputs = false,
  feeRateSatPerVbyte,
  spentValueSats,
  waitingVbytes = 0,
  most,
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
  if (!most && rate > info.maxFeeRateSatPerVbyte) rate = info.maxFeeRateSatPerVbyte;

  const inputs = Math.max(1, Number.isSafeInteger(inputCount) ? inputCount : 1);
  let estimatedVbytes;
  let realVbytes;
  if (txKind === 'claim') {
    [estimatedVbytes, realVbytes] = info.htlcKind === 'p2wsh' ? [195, 144] : [320, 313];
  } else if (txKind === 'refund') {
    [estimatedVbytes, realVbytes] = info.htlcKind === 'p2wsh' ? [180, 136] : [290, 280];
  } else {
    const perInput = info.chain === 'bitcoin' && hasWitnessInputs ? 68 : 148;
    const lockOutput = info.htlcKind === 'p2wsh' ? 43 : 32;
    const changeOutput = hasChange ? 34 : 0;
    estimatedVbytes = 12 + inputs * perInput + lockOutput + changeOutput;
  }

  const minRelayFee = BigInt(estimatedVbytes) * info.minFeeRateSatPerVbyte;
  const leastFee = BigInt(realVbytes ?? estimatedVbytes) * info.minFeeRateSatPerVbyte;
  estimatedVbytes += waitingVbytes;
  let feeSats = BigInt(estimatedVbytes) * rate;
  if (feeSats < minRelayFee) feeSats = minRelayFee;
  if (!most && feeSats > info.maxFeeSats) feeSats = info.maxFeeSats;
  if (spentValueSats !== undefined) {
    // A claim or refund must go out even when the fee rate asks for more than the coin is worth:
    // until it is mined, the other side can take the coin.
    const value = toBigIntSats(spentValueSats, 'spentValueSats');
    const half = value / 2n;
    const leavesDust = value - info.dustSats;
    const highest = most !== 'all' && half < leavesDust ? half : leavesDust;
    if (feeSats > highest) feeSats = highest > leastFee ? highest : leastFee;
  }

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
const moveCost = ({ amount, fee, leastFee, dust }) => ({ feeAtoms: fee, never: amount - leastFee < dust, isDear: fee * 2n > amount });

/** `moveCost` for the claim or refund (`txKind`) of a lock on a Bitcoin-family chain. */
export function foreignMoveCost({ chain, network, txKind, amountSats, feeRateSatPerVbyte }) {
  const amount = BigInt(amountSats);
  const { feeSats: leastFee } = computeForeignHtlcFee({ chain, network, txKind, feeRateSatPerVbyte: 1, spentValueSats: 0 });
  const { feeSats: fee } = computeForeignHtlcFee({ chain, network, txKind, feeRateSatPerVbyte, most: 'all' });
  return moveCost({ amount, fee, leastFee, dust: resolveForeignChain(chain, network).dustSats });
}

function resolveForeignFee(info, { txKind, inputCount = 1, hasChange = true, hasWitnessInputs = false, feeRateSatPerVbyte, feeSats, spentValueSats }) {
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
    spentValueSats,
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

/**
 * The lock script of Vase until 2.8: the one of the SDK without `OP_SIZE <32> OP_EQUALVERIFY` after its first
 * byte. Only for a claim or refund. Never answer such a lock: the other side can take ours with a secret of
 * another size, and then we cannot claim theirs.
 */
const withoutSecretSize = (script) => Uint8Array.of(script[0], ...script.slice(5));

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
  const script = buildBitcoinFamilyHtlcScript({
    hashLockHex,
    recipientPubkeyHex,
    senderPubkeyHex,
    refundTimeUnix: effectiveRefundTime,
  });
  return {
    ...htlcOfScript({ chain, network, redeemScript: isEarlierScript ? withoutSecretSize(script) : script }),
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
    // Every coin of the lock, `txid:vout` and its value: see `planLockInputReturn`.
    lockInputs: Object.fromEntries(selected.map((u) => [`${u.txid}:${u.vout}`, u.valueSats.toString()])),
  };
}

/**
 * Which `coins` of a lock that never got into a block go back to the user, and for what fee. Once one of them is
 * spent in a block the lock can never be mined, and the other ones are free: so the fewest that pay the fee rate.
 * When all of them cannot pay it, those that come nearest to it. What the user can lose here is the lock, of
 * `lockSats`: the fee never costs more than that, however much more the coins are worth, and all of a small coin
 * but the dust can go to it. `isEnough`: whether they can pay it.
 */
export function planLockInputReturn({ chain, network = 'mainnet', coins, lockSats, feeRateSatPerVbyte, most }) {
  const { dustSats } = resolveForeignChain(chain, network);
  const ordered = coins
    .map((coin) => ({ ...coin, valueSats: toBigIntSats(coin.valueSats, 'coin.valueSats') }))
    .sort((a, b) => Number(b.valueSats - a.valueSats));
  let best = null;
  let worth = -dustSats;
  let waitingVbytes = 0;
  ordered.forEach((coin, i) => {
    worth += coin.valueSats;
    waitingVbytes += coin.waitingVbytes ?? 0;
    const plan = computeForeignHtlcFee({ chain, network, txKind: 'lock', inputCount: i + 1, hasChange: false, feeRateSatPerVbyte, spentValueSats: lockSats, waitingVbytes, most });
    plan.isEnough = plan.feeSats <= worth;
    if (!plan.isEnough) plan.feeSats = worth;
    if (plan.feeSats > 0n && (!best || paysMorePerByte(plan, best))) best = { ...plan, coins: ordered.slice(0, i + 1) };
  });
  if (!best) throw new RangeError(`The ${chain} coins of the lock are worth less than their fee.`);
  return best;
}

/** Whether a miner gets more for a byte with fee `a` than with fee `b`. */
export function paysMorePerByte(a, b) {
  return a.feeSats * BigInt(b.estimatedVbytes) > b.feeSats * BigInt(a.estimatedVbytes);
}

/** Send the `coins` of `planLockInputReturn` back to the user in one transaction. */
export function buildAndSignLockInputReturnTx({ chain, network = 'mainnet', coins, senderSecretKey, destinationAddress, feeSats }) {
  const lockingScript = decodeDestinationScript(destinationAddress, resolveForeignChain(chain, network).descriptor);
  return buildAndSignHtlcLockTx({
    chain,
    network,
    utxos: coins,
    htlcContract: { lockingScript, address: destinationAddress },
    amountSats: coins.reduce((sum, coin) => sum + coin.valueSats, 0n) - feeSats,
    senderSecretKey,
    feeSats,
    sequence: REPLACEABLE_SEQUENCE,
  });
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

/**
 * Whether a spend of the lock of the other side is their refund, whatever else is in it. Once the
 * secret is public they can put it in any transaction, so it does not show who got the coins. Their
 * refund needs a lock time from their refund time on, and a claim, which only we can sign, has none.
 * Never ask this about our own lock: there the other side makes the claim, and picks its lock time.
 */
function isTheirRefund(spendLockTime, theirRefundTimeUnix) {
  return Number.isSafeInteger(theirRefundTimeUnix) && spendLockTime >= theirRefundTimeUnix;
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

  for (let attempt = 0; attempt < 5; attempt += 1) {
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
        if (snapshotToken && isStaleSnapshotChronikError(err) && attempt < 4) {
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
  throw new Error(`Lotus Chronik snapshot changed repeatedly while paging ${kind} for branch ${root}.`);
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

/** Extract the preimage of `expectedHashLockHex` from raw Lotus transaction bytes. */
export function extractPreimageFromLotusWire(wireBytes, expectedHashLockHex) {
  return wireBytes instanceof Uint8Array ? findPreimage(wireBytes, expectedHashLockHex) : null;
}

/**
 * Watch a Lotus HTLC output for spends and extract any revealed 32-byte preimage.
 * Uses direct `txid:vout` lookup when known (verifying exclusive ownership at
 * `root` and optional `expectedAmountAtoms`) and paginates all `branchOutputs`
 * pages so dust outputs at `root` can never hide the spend or preimage.
 *
 * Returns `spendTxRead: true` only when raw spending transaction bytes were
 * actually fetched and inspected (or when no preimage lookup was requested),
 * so transient server errors (e.g. HTTP 503 on `rawTx`) are never mistaken for
 * a non-claim refund. `theirRefundTimeUnix`: for a lock of the other side, see `isTheirRefund`.
 */
export async function watchLotusHtlcSpend({
  chronik,
  root,
  txid,
  vout = 0,
  expectedHashLockHex = null,
  expectedAmountAtoms = undefined,
  theirRefundTimeUnix,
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
    const lower = spendTxid.toLowerCase();
    const reversedId = lower.match(/../g).reverse().join('');
    const candidates = [
      typeof chronik.coreHashFromDigest === 'function' ? chronik.coreHashFromDigest(lower) : lower,
      lower,
      reversedId,
    ];
    let spendTxRead = false;
    let lastError = null;
    for (const lookupId of new Set(candidates)) {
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
          // The lock follows the 4-byte version: its kind (2 is a time), then its value in 7 bytes.
          const lockTime = wire[4] === 2 ? Number(`0x${bytesToHex(wire.slice(5, 12).reverse())}`) : 0;
          if (isTheirRefund(lockTime, theirRefundTimeUnix)) return { preimageHex: null, spendTxRead: true, error: null };
          const found = extractPreimageFromLotusWire(wire, expectedHashLockHex);
          if (found) return { preimageHex: found, spendTxRead: true, error: null };
        }
      } catch (err) {
        lastError = err;
      }
    }
    return { preimageHex: null, spendTxRead, error: spendTxRead ? null : lastError };
  };

  // 1. Direct outpoint lookup when txid:vout is known (O(1) regardless of dust count).
  //    MUST verify the output belongs exclusively to `expectedRoot` (and matches
  //    `expectedAmountAtoms` when given) so a spoofed unrelated outpoint can never
  //    be mistaken for a spend of the HTLC lock.
  if (targetTxid !== null) {
    const direct = await fetchLotusOutputRecord(chronik, targetTxid, targetVout);
    if (direct) {
      if (!matchesLockRecord(direct)) {
        return { spent: false, confirmed: false, spendTxid: null, preimageHex: null, spendTxRead: false };
      }
      const confirmedId = confirmedSpendTxidOf(direct)?.toLowerCase() ?? null;
      const spendTxid = spendTxidOf(direct)?.toLowerCase() ?? null;
      if (spendTxid) {
        const { preimageHex, spendTxRead, error } = await extractPreimageForSpend(spendTxid);
        return {
          spent: true,
          confirmed: Boolean(confirmedId),
          spendTxid,
          preimageHex,
          spendTxRead,
          lockTxid: targetTxid,
          ...(error ? { spendTxError: error instanceof Error ? error.message : String(error) } : {}),
        };
      }
      // `GET /outputs/:txid/:vout` is confirmed-index only and may omit mempool
      // `unconfirmedSpend`; fall through to paginated `branchOutputs` below.
    }
  }

  // 2. Full paginated branchOutputs scan across every page.
  const isTheirs = theirRefundTimeUnix !== undefined;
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
    const { preimageHex, spendTxRead, error } = await extractPreimageForSpend(spendTxid);
    return {
      spent: true,
      confirmed: Boolean(confirmedId),
      spendTxid,
      preimageHex,
      spendTxRead,
      lockTxid: targetTxid,
      ...(error ? { spendTxError: error instanceof Error ? error.message : String(error) } : {}),
    };
  }

  // No txid hint, or one that is not on the chain (any more): scan spent records preferring one that reveals the expected preimage
  // (confirmed over unconfirmed) so a spent dust output cannot hide the real claim spend.
  const spentRecords = records.filter((rec) => Boolean(spendTxidOf(rec)));
  if (spentRecords.length === 0) {
    return { spent: false, confirmed: false, spendTxid: null, preimageHex: null, spendTxRead: false };
  }
  // The other side can have several locks of one amount. The claim of one says nothing about the next one:
  // every coin that is still there is for the user.
  if (isTheirs && records.length > spentRecords.length) {
    return { spent: false, confirmed: false, spendTxid: null, preimageHex: null, spendTxRead: false };
  }
  if (wantsPreimage) {
    let confirmedClaim = null;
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
          spendTxid,
          preimageHex,
          spendTxRead: true,
          lockTxid: String(rec.txid).toLowerCase(),
          lockVout: Number(rec.outIdx),
        };
        if (confirmedId && !isTheirs) return res;
        if (confirmedId) confirmedClaim ??= res;
        else unconfirmedClaim ??= res;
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
    if (confirmedClaim) return confirmedClaim;
    if (savedTxidIsGone && records.length > spentRecords.length) {
      return { spent: false, confirmed: false, spendTxid: null, preimageHex: null, spendTxRead: false };
    }
    const first = spentRecords[0];
    const confirmedId = confirmedSpendTxidOf(first)?.toLowerCase() ?? null;
    const spendTxid = spendTxidOf(first).toLowerCase();
    return {
      spent: true,
      confirmed: Boolean(confirmedId),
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

/** Who spent a confirmed coin of this wallet, also when that still waits in the mempool. */
export async function watchLotusCoinSpend(chronik, { txid, vout }) {
  const root = (await fetchLotusOutputRecord(chronik, txid, vout))?.branches?.[0];
  if (!root) throw new Error(`Lotus coin ${txid}:${vout} is not on the chain.`);
  return watchLotusHtlcSpend({ chronik, root, txid, vout });
}

/** What a Lotus transaction that no block has yet spends: `txid:vout` of every coin. Null when it is mined. */
export async function readWaitingLotusInputs(chronik, chain, { txid, vout }) {
  if (await fetchLotusOutputRecord(chronik, txid, vout)) return null;
  const { rawTx } = await chronik.rawTx(typeof chronik.coreHashFromDigest === 'function' ? chronik.coreHashFromDigest(txid) : txid);
  return decodeLotusTransaction(chain, hexToBytes(rawTx)).inputs
    .filter((input) => input.kind === 'spend' || input.kind === 'expired_spend')
    .map((input) => `${bytesToHex(input.prevTxid)}:${input.prevIndex}`);
}

/** Whether a mined Lotus coin holds only XPI, and the key of one of `roots` spends it. */
export function isLotusCoinOf(record, roots) {
  const root = String(record?.branches?.[0]).toLowerCase();
  return isExclusiveLotusNativeOutput(record, root) && roots.includes(root);
}

/** The most coins that are saved for one transaction. One that is spent in another way is enough to stop the lock. */
const MOST_PARENT_COINS = 20;

/**
 * The transactions that the coins `ids` (`txid:vout`) of a lock come from, as far as no block has them, and all that
 * those come after: the txid of each one, and the coins that it spends. `readInputs` gives those coins, and nothing
 * for a mined transaction. What a server does not tell is left out: it cannot stop the lock.
 */
export async function readWaitingParents(ids, readInputs) {
  const parents = {};
  const coins = new Set(ids);
  for (const id of coins) {
    const [txid, vout] = id.split(':');
    if (parents[txid]) continue;
    const inputs = (await Promise.resolve(readInputs({ txid, vout: Number(vout) })).catch(() => null))?.slice(0, MOST_PARENT_COINS);
    if (!inputs) continue;
    parents[txid] = inputs.join(' ');
    for (const input of inputs) coins.add(input);
  }
  return parents;
}

/** Whether a mined Lotus transaction pays the lock at `root`. */
export async function paysLotusLock(chronik, { txid, vout, root, amountAtoms }) {
  const record = await fetchLotusOutputRecord(chronik, txid, vout);
  return isExclusiveLotusNativeOutput(record, root) && BigInt(record.value) === BigInt(amountAtoms);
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

  return prepareTransactionCall({
    profile: artifact.target,
    chainId,
    fee: { parameters: feeParameters },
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

/**
 * Create a lightweight, offline-testable HTTP UTXO client for a foreign chain:
 *   - `bitcoin`: mempool.space / Esplora REST API
 *   - `bitcoincash` / `ecash`: Chronik / Fulcrum-compatible REST API
 *   - `dogecoin`: Blockbook / Esplora-compatible REST API
 */
export function createForeignChainClient({
  chain,
  network = 'mainnet',
  endpoint,
  adapter,
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  const info = resolveForeignChain(chain, network);
  const baseUrl = normalizeBaseUrl(
    endpoint ?? DEFAULT_FOREIGN_ENDPOINTS[info.chain]?.[info.network] ?? '',
  );
  if (!baseUrl) {
    throw new Error(`No endpoint configured for ${info.chain}/${info.network}.`);
  }
  const mode = adapter ?? info.defaultAdapter;

  async function request(path, init = {}) {
    const url = `${baseUrl}${path}`;
    const res = await fetchImpl(url, init);
    if (!res || !res.ok) {
      const detail = res ? (await readResponseText(res).catch(() => '')).trim() : 'no response';
      throw Object.assign(
        new Error(
          `Foreign chain RPC failed (${info.chain} ${init.method || 'GET'} ${path}): ${res?.status ?? 'ERR'}${detail ? ` ${detail}` : ''}`,
        ),
        { status: res?.status },
      );
    }
    return res;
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
      // Fallback: compute BIP-113 median of the last 11 block timestamps.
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
      const infoRes = await request('/blockchain-info', {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const chainInfo = await readResponseJson(infoRes);
      const height = Number(chainInfo?.tipHeight ?? 0);
      const start = Math.max(0, height - 10);
      const timestamps = [];
      for (let h = height; h >= start; h -= 1) {
        const blkRes = await request(`/block/${h}`, {
          method: 'GET',
          headers: { Accept: 'application/json' },
        });
        const blk = await readResponseJson(blkRes);
        const mtp = Number(blk?.blockInfo?.medianTime ?? blk?.medianTime ?? 0);
        if (h === height && Number.isSafeInteger(mtp) && mtp > 0) {
          return { height, medianTimePast: mtp };
        }
        const ts = Number(blk?.blockInfo?.timestamp ?? blk?.timestamp ?? 0);
        if (Number.isFinite(ts) && ts > 0) timestamps.push(ts);
      }
      return { height, medianTimePast: medianOf(timestamps) };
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
      const data = await readResponseJson(res);
      return normalizeUtxoList(data);
    }

    if (mode === 'chronik') {
      const decoded = decodeAddress(address, info.descriptor);
      if (!decoded.ok) {
        throw new Error(`Invalid ${info.chain} address: ${address}`);
      }
      const scriptType = decoded.value.destination.kind;
      const hashHex = bytesToHex(decoded.value.destination.hash);
      const res = await request(
        `/script/${encodeURIComponent(scriptType)}/${encodeURIComponent(hashHex)}/utxos`,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
        },
      );
      const data = await readResponseJson(res);
      const list = Array.isArray(data) ? data : Array.isArray(data?.utxos) ? data.utxos : [];
      return normalizeUtxoList(list);
    }

    if (mode === 'blockbook') {
      const res = await request(`/api/v2/utxo/${encodeURIComponent(address)}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const data = await readResponseJson(res);
      return normalizeUtxoList(data);
    }

    throw new Error(`Unsupported foreign chain adapter: ${mode}`);
  }

  /**
   * `mayBurnToken`: for a claim or refund of a lock. Whoever sends coins to a lock can put a token in the same output,
   * and Chronik sends no transaction that burns a token, unless it is told to. A lock of the user keeps that check.
   */
  async function broadcastTx(rawTxHex, { mayBurnToken = false } = {}) {
    if (typeof rawTxHex !== 'string' || !/^[0-9a-fA-F]+$/.test(rawTxHex) || rawTxHex.length % 2 !== 0) {
      throw new TypeError('rawTxHex must be an even-length hex string.');
    }

    if (mode === 'esplora') {
      const res = await request('/tx', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: rawTxHex,
      });
      const txid = (await readResponseText(res)).trim().toLowerCase();
      return { txid, chain: info.chain, network: info.network };
    }

    if (mode === 'chronik') {
      const res = await request('/broadcast-tx', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ rawTx: rawTxHex, ...(mayBurnToken ? { skipTokenChecks: true } : {}) }),
      });
      const data = await readResponseJson(res);
      const txid = String(data?.txid ?? '').trim().toLowerCase();
      return { txid, chain: info.chain, network: info.network };
    }

    if (mode === 'blockbook') {
      const res = await request('/api/v2/sendtx/', {
        method: 'POST',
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
      const res = await request(`/tx/${cleanTxid}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      return readResponseJson(res);
    }

    if (mode === 'blockbook') {
      // Without its optional extended index, Blockbook names the spender of an output only on request.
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
      // Chronik's own answer for a transaction has no raw bytes in it, and no secret that is in them.
      const res = await request(`/raw-tx/${cleanTxid}`, { method: 'GET', headers: { Accept: 'application/json' } });
      const raw = await readResponseJson(res);
      return typeof raw?.rawTx === 'string' ? raw.rawTx.trim().toLowerCase() : null;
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
    const height = Number(status?.block_height ?? block?.height ?? blockHeight ?? 0);
    return height > 0 ? (await getTipInfo()).height - height + 1 : Number(confirmations ?? 0);
  }

  async function readTx(txid) {
    const raw = hexToBytes((await getRawTxHex(txid)) ?? '');
    const { ok, value: tx } = parseTransaction(raw, info.descriptor);
    if (!ok) throw new Error(`Failed to read ${info.chain} transaction ${txid}.`);
    return { raw, tx };
  }

  /**
   * This coin with the CashToken that is in the same output, when it has one (`tokenPrefix`). On Bitcoin Cash the
   * signature of whoever spends the coin covers it too. Without an answer of the server it is the coin alone: nearly
   * no coin has a token, and a claim or refund cannot wait.
   */
  async function withToken(utxo) {
    if (info.chain !== 'bitcoincash') return utxo;
    const script = await readTx(utxo.txid).then(({ tx }) => tx.outputs[utxo.vout]?.scriptPubKey, () => null);
    if (script?.[0] !== CASH_TOKEN_PREFIX) return utxo;
    return { ...utxo, hasToken: true, tokenPrefix: script.slice(0, -P2SH_SCRIPT_BYTES) };
  }

  /** This transaction while no block has it, and the coins `txid:vout` that it spends. Null when it is mined or unknown. */
  async function readWaitingTx(txid) {
    if ((await txState(txid)) !== 'waiting') return null;
    const { raw, tx } = await readTx(txid);
    return { raw, tx, inputs: tx.inputs.map(({ prevout }) => `${internalToDisplayTxid(prevout.txid)}:${prevout.vout}`) };
  }

  /** The fee of a transaction from `readWaitingTx`. */
  async function feeOf({ tx, inputs }) {
    let fee = 0n;
    for (const id of inputs) {
      const [txid, vout] = id.split(':');
      fee += (await readTx(txid)).tx.outputs[vout].value;
    }
    return tx.outputs.reduce((left, out) => left - out.value, fee);
  }

  /** Whether an output pays `address`. */
  const paysTo = (address) => {
    const script = bytesToHex(decodeDestinationScript(address, info.descriptor));
    return (out) => bytesToHex(out.scriptPubKey) === script;
  };

  /**
   * `txid` waits and spends `coin` of the user at `address`, so the user made it: here or on another device, and the
   * answer of the server can have got lost. What it does shows what it is. When it pays only the user it is a return.
   * Otherwise it is a lock, and its change can pay for it too, or be spent again. The result is every coin on this
   * way with what spends it (`spentBy`, none when it is free). The last one is null after a lock without change.
   */
  async function followOwnCoin({ coin, txid, address }) {
    const way = [{ ...coin, spentBy: txid }];
    for (;;) {
      const last = way.at(-1);
      const outputs = (await readWaitingTx(last.spentBy))?.tx.outputs ?? [];
      const vout = outputs.findIndex(paysTo(address));
      if (vout < 0) return [...way, null];
      last.isReturn = outputs.every(paysTo(address));
      if (last.isReturn) return way;
      const change = { txid: last.spentBy, vout, at: 'waiting', valueSats: outputs[vout].value.toString() };
      way.push(change);
      const next = await watchOutpointSpend(change);
      if (!next.spent) return way;
      if (!next.spendTxid) throw new Error(`The ${info.chain} server does not say what spends ${change.txid}:${vout}.`);
      change.spentBy = next.spendTxid;
    }
  }

  /**
   * The size of this transaction and of all that it comes after, as far as no block has them: 0 when it is mined.
   * What the server does not tell is left out, because the refund or claim that asks this cannot wait. So is what
   * comes after the highest fee is reached.
   */
  async function waitingVbytes(firstTxid) {
    const most = Number(info.maxFeeSats / info.minFeeRateSatPerVbyte);
    const txids = new Set([firstTxid]);
    let vbytes = 0;
    try {
      for (const txid of txids) {
        if (vbytes >= most) break;
        const waiting = await readWaitingTx(txid);
        if (!waiting) continue;
        const { raw, tx, inputs } = waiting;
        const bare = serializeTransaction({ ...tx, inputs: tx.inputs.map((input) => ({ ...input, witness: undefined })) }, info.descriptor);
        vbytes += Math.ceil((3 * bare.value.length + raw.length) / 4);
        for (const id of inputs) txids.add(id.split(':')[0]);
      }
    } catch {
      // see above
    }
    return vbytes;
  }

  /** Whether a transaction pays exactly `amountSats` to the lock at `address`. */
  async function paysLock(txid, address, amountSats) {
    return (await readTx(txid)).tx.outputs.some((out) => out.value === BigInt(amountSats) && paysTo(address)(out));
  }

  /** The blocks until an output of this transaction can be spent: 0, except straight out of a mined block. */
  async function blocksUntilSpendable(txid, confirmations) {
    const blocksLeft = COINBASE_MATURITY[info.chain] - confirmations;
    if (blocksLeft <= 0) return 0;
    const rawHex = await getRawTxHex(txid);
    if (!/^[0-9a-f]{20,}$/.test(rawHex ?? '')) throw new Error(`Failed to read ${info.chain} transaction ${txid}.`);
    // After the version (and the segwit marker): one input, and the coin that it spends has no txid.
    return /^.{8}(0001)?010{64}/.test(rawHex) ? blocksLeft : 0;
  }

  /**
   * Every output that ever paid `address`, from the whole address history, and whether something spends it. A server
   * refuses to list the coins of an address that has more than 500, or lists only some. The history has every page.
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
        for (const input of tx.vin ?? tx.inputs ?? []) spent.add(`${input.txid ?? input.prevOut?.txid}:${input.vout ?? input.prevOut?.outIdx ?? 0}`);
        const blockHeight = Number(tx.status?.block_height ?? tx.block?.height ?? tx.blockHeight ?? 0);
        (tx.vout ?? tx.outputs ?? []).forEach((out, vout) => {
          const outScript = String(out.scriptpubkey ?? out.outputScript ?? out.hex ?? '').toLowerCase();
          if (outScript ? outScript !== script : !out.addresses?.includes(address)) return;
          const [coin] = normalizeUtxoList([{
            txid: tx.txid, vout, value: out.value ?? out.sats, token: out.token, blockHeight, confirmed: Boolean(tx.status?.confirmed) || blockHeight > 0,
          }]);
          if (coin) found.set(`${coin.txid}:${vout}`, coin);
        });
      }
    };
    const path = encodeURIComponent(address);
    if (mode === 'esplora') {
      // mempool.space lists 50 transactions first, those that wait before all others. Anyone can let 50 small payments
      // wait there, and then none is confirmed. So the confirmed ones come from their own list.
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
    } else {
      for (let page = 0, pages = 1; page < pages; page += 1) {
        const data = await get(
          mode === 'chronik'
            ? `/script/${encodeURIComponent(kind)}/${bytesToHex(hash)}/history?page=${page}&page_size=200`
            : `/api/v2/address/${path}?details=txs&pageSize=1000&page=${page + 1}`,
        );
        add(data?.txs ?? data?.transactions ?? []);
        pages = Number(data?.numPages ?? data?.totalPages ?? 1);
      }
    }
    return [...found].map(([id, coin]) => ({ ...coin, spent: spent.has(id) }));
  }

  /**
   * The coins at `address` to pay `amountSats` from. When the list of the server is too short, the history has the rest.
   * A coin with a token is not one of them: the lock would burn the token of the user, or no server would send it.
   */
  async function getFundingUtxos(address, amountSats) {
    const need = BigInt(amountSats) + info.maxFeeSats;
    const sumOf = (coins) => coins.reduce((sum, u) => sum + BigInt(u.valueSats), 0n);
    let listError = null;
    const withoutToken = async (coins) => (await Promise.all(coins.map(withToken))).filter((u) => !u.hasToken);
    const utxos = await getUtxos(address).then(withoutToken).catch((err) => {
      listError = err;
      return [];
    });
    if (sumOf(utxos) >= need) return utxos;
    const all = await readAddressOutputs(address).catch((err) => {
      if (listError) throw listError;
      console.error(`[vase] could not read the history of ${address}:`, err);
      return [];
    });
    const ids = new Set(utxos.map((u) => `${u.txid}:${u.vout}`));
    const more = all
      .filter((u) => !u.spent && !ids.has(`${u.txid}:${u.vout}`))
      .sort((a, b) => Number(b.confirmed) - Number(a.confirmed) || Number(BigInt(b.valueSats) - BigInt(a.valueSats)));
    for (const coin of more) {
      if (sumOf(utxos) >= need) break;
      // The history shows only some of what waits in the mempool, so also only some of what spends a coin.
      if (!(await watchOutpointSpend(coin)).spent) utxos.push(...(await withoutToken([coin])));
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

    if (mode === 'chronik') {
      if (!Array.isArray(tx.outputs)) return { handled: false, utxo: null };
      const indices = vout !== null ? [vout] : tx.outputs.map((_, idx) => idx);
      for (const idx of indices) {
        const out = tx.outputs[idx];
        if (!out || typeof out !== 'object') continue;
        const outScript = typeof out.outputScript === 'string' ? out.outputScript.trim().toLowerCase() : '';
        if (outScript !== expectedScriptHex) continue;
        if (out.spentBy) continue;
        const val = toBigIntSats(out.sats ?? out.value ?? 0, 'output.value');
        if (exactSats !== null ? val !== exactSats : val < minSats) continue;
        const blockHeight = Number(tx.block?.height ?? 0);
        const confirmed = blockHeight > 0;
        const confirmations =
          confirmed && tipHeight >= blockHeight ? tipHeight - blockHeight + 1 : 0;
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

  /**
   * Look up UTXOs locked at an HTLC deposit address matching `expectedAmountSats`
   * (exact match) or at least `minAmountSats`, annotated with confirmation depth
   * and tip lock clock (MTP). Uses direct `txid:vout` lookup first when known
   * so dust-flooded or capped address UTXO endpoints cannot hide the lock.
   * Anyone can send coins of the same amount to the address, and each of them is locked on the same terms: the
   * lock is the first one that `isGood` accepts, also when only the address history has it. `isGood` in the
   * result says whether there is one.
   */
  async function watchHtlcLock({
    address,
    expectedAmountSats,
    minAmountSats = 0n,
    txid = null,
    vout = null,
    includeTipInfo = true,
    isGood = () => true,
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
          isGood: Boolean(direct.utxo), // the caller named this one
          tipHeight,
          medianTimePast,
        };
      }
      if (direct.gone && exactSats !== null) {
        // The saved txid is not on the chain, but the lock can be: see `watchHtlcSpend`.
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
    if (!good && exactSats !== null && targetTxid === null) {
      const listed = new Set(matching.map((u) => `${u.txid}:${u.vout}`));
      const others = [];
      for (const { txid: id, vout: idx, valueSats } of await readAddressOutputs(address).catch(() => [])) {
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
      tipHeight,
      medianTimePast,
    };
  }

  function isNotFoundForeignError(err) {
    return /\b404\b|not found/i.test(String(err?.message ?? ''));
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

    // Fallback: fetch consensus raw transaction hex (supported by Esplora servers
    // that expose `/tx/:id/hex` even without JSON `/tx/:id`).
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

  /**
   * Check whether a funded HTLC outpoint has been spent; if spent and
   * `expectedHashLockHex` is provided, attempt to extract the revealed 32-byte preimage.
   * When `address` and/or `expectedAmountSats` are supplied, verifies that `txid:vout`
   * actually locks to that HTLC script and value before reporting a spend.
   *
   * Returns `spendTxRead: true` only when raw spending transaction bytes were
   * fetched and parsed cleanly (or when no preimage lookup was requested).
   * `theirRefundTimeUnix`: for a lock of the other side, see `isTheirRefund`.
   */
  async function watchOutpointSpend({
    txid,
    vout = 0,
    address = null,
    expectedAmountSats = undefined,
    expectedHashLockHex = null,
    theirRefundTimeUnix,
  }) {
    if (typeof txid !== 'string' || !HEX_32_RE.test(txid)) {
      return { spent: false, confirmed: false, spendTxid: null, preimageHex: null, spendTxRead: false };
    }
    const cleanTxid = txid.toLowerCase();
    const voutNum = Number(vout);
    if (!Number.isInteger(voutNum) || voutNum < 0) {
      return { spent: false, confirmed: false, spendTxid: null, preimageHex: null, spendTxRead: false };
    }

    let expectedScriptHex = null;
    if (typeof address === 'string' && address.trim()) {
      try {
        expectedScriptHex = bytesToHex(decodeDestinationScript(address.trim(), info.descriptor)).toLowerCase();
      } catch {
        return { spent: false, confirmed: false, spendTxid: null, preimageHex: null, spendTxRead: false };
      }
    }
    const exactSats =
      expectedAmountSats !== undefined && expectedAmountSats !== null
        ? toBigIntSats(expectedAmountSats, 'expectedAmountSats')
        : null;

    let spent = false;
    let confirmed = false;
    let spendTxid = null;

    if (mode === 'esplora') {
      const res = await request(`/tx/${cleanTxid}/outspend/${voutNum}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const data = await readResponseJson(res);
      spent = Boolean(data?.spent);
      if (!spent) {
        return { spent: false, confirmed: false, spendTxid: null, preimageHex: null, spendTxRead: false };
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
          return { spent: false, confirmed: false, spendTxid: null, preimageHex: null, spendTxRead: false };
        }
      }
      spendTxid = typeof data?.txid === 'string' ? data.txid.toLowerCase() : null;
      if (typeof data?.status?.confirmed === 'boolean') {
        confirmed = data.status.confirmed;
      } else if (spent && spendTxid) {
        try {
          const stx = await getTx(spendTxid);
          if (typeof stx?.status?.confirmed === 'boolean') {
            confirmed = stx.status.confirmed;
          }
        } catch {
          confirmed = false;
        }
      }
    } else {
      const tx = await getTx(cleanTxid, { withSpenders: true });
      const out = tx?.outputs?.[voutNum] ?? tx?.vout?.[voutNum];
      if (!out || typeof out !== 'object') {
        return { spent: false, confirmed: false, spendTxid: null, preimageHex: null, spendTxRead: false };
      }
      if (expectedScriptHex !== null) {
        if (mode === 'chronik') {
          const outScript = typeof out.outputScript === 'string' ? out.outputScript.trim().toLowerCase() : '';
          if (outScript !== expectedScriptHex) {
            return { spent: false, confirmed: false, spendTxid: null, preimageHex: null, spendTxRead: false };
          }
        } else {
          const outScript = typeof out.hex === 'string' ? out.hex.trim().toLowerCase() : '';
          const addrs = Array.isArray(out.addresses) ? out.addresses : [];
          if (outScript ? outScript !== expectedScriptHex : !addrs.includes(address.trim())) {
            return { spent: false, confirmed: false, spendTxid: null, preimageHex: null, spendTxRead: false };
          }
        }
      }
      if (exactSats !== null) {
        const val = toBigIntSats(out.sats ?? out.value ?? 0, 'output.value');
        if (val !== exactSats) {
          return { spent: false, confirmed: false, spendTxid: null, preimageHex: null, spendTxRead: false };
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
          confirmed = (await txState(spendTxid)) === 'mined';
        } catch {
          confirmed = false;
        }
      }
    }

    const wantsPreimage = Boolean(expectedHashLockHex && HEX_32_RE.test(expectedHashLockHex));
    let preimageHex = null;
    let spendTxRead = !wantsPreimage;
    let spendTxError = null;
    if (spent && spendTxid && wantsPreimage) {
      try {
        const rawHex = await getRawTxHex(spendTxid);
        if (
          typeof rawHex === 'string' &&
          rawHex.length >= 20 &&
          rawHex.length % 2 === 0 &&
          /^[0-9a-fA-F]+$/.test(rawHex)
        ) {
          // The lock time is in the last 4 bytes.
          const lockTime = Number(`0x${bytesToHex(hexToBytes(rawHex.slice(-8)).reverse())}`);
          preimageHex = isTheirRefund(lockTime, theirRefundTimeUnix)
            ? null
            : extractPreimageFromTx({
                chain: info.chain,
                network: info.network,
                rawTxHex: rawHex,
                expectedHashLockHex,
              });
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
      spendTxid,
      preimageHex,
      spendTxRead,
      lockTxid: cleanTxid,
      lockVout: voutNum,
      ...(spendTxError ? { spendTxError } : {}),
    };
  }

  /**
   * `watchOutpointSpend` for our lock, wherever it is. The saved txid may not exist on the chain:
   * whoever mines a transaction can give it another txid (the other valid form of a signature),
   * and after a reorg the same lock can come back in another transaction. Then every coin of this
   * amount at the lock address is looked at. For our own lock, a spend that shows the secret comes
   * first. The other side (`theirRefundTimeUnix`) can have several locks of one amount, and each
   * coin that is still there is for the user: there an unspent one comes first.
   */
  async function watchHtlcSpend(lock) {
    const { txid, address, expectedAmountSats } = lock;
    const canSearch = Boolean(address) && expectedAmountSats !== undefined && expectedAmountSats !== null;
    if (!canSearch) return watchOutpointSpend(lock);
    if (typeof txid === 'string' && HEX_32_RE.test(txid)) {
      try {
        const named = await watchOutpointSpend(lock);
        // An Esplora server says "not spent" for a transaction that it does not know.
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
    for (const outpoint of (await readAddressOutputs(address)).filter((out) => BigInt(out.valueSats) === exactSats)) {
      const spend = await watchOutpointSpend({ ...lock, ...outpoint });
      if (isTheirs ? !spend.spent : spend.preimageHex) return spend;
      if (!spend.spent) unspent = spend;
      else if (spend.preimageHex) claimed = claimed?.confirmed === false ? claimed : spend;
      else if (spend.spendTxRead) refunded = spend;
      else unread = spend;
    }
    return (
      unread ?? unspent ?? claimed ?? refunded ?? { spent: false, confirmed: false, spendTxid: null, preimageHex: null, spendTxRead: false }
    );
  }

  /**
   * Read the wallet's own fee rate estimate (sat/vB) from the foreign-chain
   * endpoint, clamped to `[minFeeRateSatPerVbyte, maxFeeRateSatPerVbyte]`.
   * Falls back to `info.defaultFeeRateSatPerVbyte` if the endpoint does not
   * expose fee estimates. `isUrgent`: what the endpoint says, also above that (see `feeNow`).
   */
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
    getFundingUtxos,
    withToken,
    readWaitingTx,
    feeOf,
    followOwnCoin,
    lookupOutpoint,
    broadcastTx,
    getTx,
    getRawTxHex,
    blocksUntilSpendable,
    txState,
    confirmationsOf,
    waitingVbytes,
    paysLock,
    watchHtlcLock,
    watchOutpointSpend,
    watchHtlcSpend,
  };
}
