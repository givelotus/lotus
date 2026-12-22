// Headless foreign-chain UTXO HTLC script builder, transaction signer, and
// injectable HTTP lookup/broadcast/watcher adapters for BTC, BCH, XEC, and DOGE.
//
// Matches the canonical single-SHA256 HTLC script:
//   OP_IF
//     OP_SHA256 <H> OP_EQUALVERIFY <recipient_pk> OP_CHECKSIG
//   OP_ELSE
//     <T> OP_CHECKLOCKTIMEVERIFY OP_DROP <sender_pk> OP_CHECKSIG
//   OP_ENDIF
//
// Bitcoin uses P2WSH (bech32); Bitcoin Cash and eCash use P2SH (cashaddr);
// Dogecoin uses P2SH (base58check). Every HTTP call flows through an injectable
// `fetchImpl` so the module is 100% unit-testable offline.

import { ripemd160 } from '@noble/hashes/ripemd160';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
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
  encodeScriptNum,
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

// Bitcoin Script opcodes
const OP_0 = 0x00;
const OP_PUSHDATA1 = 0x4c;
const OP_PUSHDATA2 = 0x4d;
const OP_1 = 0x51;
const OP_IF = 0x63;
const OP_ELSE = 0x67;
const OP_ENDIF = 0x68;
const OP_DROP = 0x75;
const OP_EQUALVERIFY = 0x88;
const OP_SHA256 = 0xa8;
const OP_CHECKSIG = 0xac;
const OP_CHECKLOCKTIMEVERIFY = 0xb1;

const HEX_32_RE = /^[0-9a-fA-F]{64}$/;
const HEX_33_PUBKEY_RE = /^0[23][0-9a-fA-F]{64}$/;

export const FOREIGN_UTXO_CHAINS = Object.freeze([
  'bitcoin',
  'bitcoincash',
  'ecash',
  'dogecoin',
]);

export const DEFAULT_FOREIGN_ENDPOINTS = Object.freeze({
  bitcoin: Object.freeze({
    mainnet: 'https://mempool.space/api',
    testnet: 'https://mempool.space/testnet/api',
    regtest: 'http://127.0.0.1:3002',
  }),
  bitcoincash: Object.freeze({
    mainnet: 'https://chronik.bch.lotus.net',
    testnet: 'https://chronik-testnet.bch.lotus.net',
    regtest: 'http://127.0.0.1:3003',
  }),
  ecash: Object.freeze({
    mainnet: 'https://chronik.be.cash/xec',
    testnet: 'https://chronik-testnet.be.cash/xec',
    regtest: 'http://127.0.0.1:3004',
  }),
  dogecoin: Object.freeze({
    mainnet: 'https://doge1.trezor.io',
    testnet: 'https://doge-testnet.blockbook.lotus.net',
    regtest: 'http://127.0.0.1:3005',
  }),
});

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
  }),
});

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

function reverseBytes(bytes) {
  const out = new Uint8Array(bytes.byteLength);
  for (let i = 0; i < bytes.byteLength; i += 1) {
    out[i] = bytes[bytes.byteLength - 1 - i];
  }
  return out;
}

function displayTxidToInternal(txidHex) {
  if (typeof txidHex !== 'string' || !HEX_32_RE.test(txidHex)) {
    throw new TypeError(`Invalid txid hex: ${String(txidHex)}`);
  }
  const internal = internalHashFromBytes(reverseBytes(hexToBytes(txidHex.toLowerCase())));
  if (!internal.ok) {
    throw new Error('Failed to parse txid bytes.');
  }
  return internal.value;
}

function internalToDisplayTxid(internalHash) {
  return bytesToHex(reverseBytes(internalHash));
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

/**
 * Minimal Bitcoin Script data push encoding.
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
  };
}

// ---------------------------------------------------------------------------
// Canonical Single-SHA256 HTLC Script & Address Derivation
// ---------------------------------------------------------------------------

/**
 * Build the canonical cross-chain HTLC redeem/witness script:
 *   OP_IF
 *     OP_SHA256 <32-byte H> OP_EQUALVERIFY <33-byte recipient_pk> OP_CHECKSIG
 *   OP_ELSE
 *     <locktime> OP_CHECKLOCKTIMEVERIFY OP_DROP <33-byte sender_pk> OP_CHECKSIG
 *   OP_ENDIF
 */
export function buildHtlcRedeemScript({
  hashLockHex,
  recipientPubkeyHex,
  senderPubkeyHex,
  locktime,
}) {
  if (typeof hashLockHex !== 'string' || !HEX_32_RE.test(hashLockHex)) {
    throw new TypeError('hashLockHex must be a 64-character hex SHA-256 digest.');
  }
  if (typeof recipientPubkeyHex !== 'string' || !HEX_33_PUBKEY_RE.test(recipientPubkeyHex)) {
    throw new TypeError('recipientPubkeyHex must be a 33-byte compressed secp256k1 pubkey.');
  }
  if (typeof senderPubkeyHex !== 'string' || !HEX_33_PUBKEY_RE.test(senderPubkeyHex)) {
    throw new TypeError('senderPubkeyHex must be a 33-byte compressed secp256k1 pubkey.');
  }
  if (!Number.isSafeInteger(locktime) || locktime <= 0 || locktime > 0xffffffff) {
    throw new RangeError('locktime must be a positive 32-bit integer (block height or unix timestamp).');
  }

  const hashBytes = hexToBytes(hashLockHex.toLowerCase());
  const recipientBytes = hexToBytes(recipientPubkeyHex.toLowerCase());
  const senderBytes = hexToBytes(senderPubkeyHex.toLowerCase());
  const locktimeBytes = encodeScriptNum(BigInt(locktime));

  return concatBytes(
    Uint8Array.of(OP_IF, OP_SHA256),
    pushScriptData(hashBytes),
    Uint8Array.of(OP_EQUALVERIFY),
    pushScriptData(recipientBytes),
    Uint8Array.of(OP_CHECKSIG, OP_ELSE),
    pushScriptData(locktimeBytes),
    Uint8Array.of(OP_CHECKLOCKTIMEVERIFY, OP_DROP),
    pushScriptData(senderBytes),
    Uint8Array.of(OP_CHECKSIG, OP_ENDIF),
  );
}

/**
 * Compute the HTLC redeem script, P2WSH (BTC) or P2SH (BCH/XEC/DOGE) locking
 * script, script hash, and deposit address.
 */
export function deriveHtlcContract({
  chain,
  network = 'mainnet',
  hashLockHex,
  recipientPubkeyHex,
  senderPubkeyHex,
  locktime,
}) {
  const info = resolveForeignChain(chain, network);
  const redeemScript = buildHtlcRedeemScript({
    hashLockHex,
    recipientPubkeyHex,
    senderPubkeyHex,
    locktime,
  });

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
    hashLockHex: hashLockHex.toLowerCase(),
    recipientPubkeyHex: recipientPubkeyHex.toLowerCase(),
    senderPubkeyHex: senderPubkeyHex.toLowerCase(),
    locktime,
  };
}

// ---------------------------------------------------------------------------
// Headless HTLC Transaction Builders & Signers (@givelotus/nakamoto)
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
 * preimage S + recipient signature).
 */
export function buildAndSignHtlcClaimTx({
  chain,
  network = 'mainnet',
  utxo,
  htlcScript,
  preimageHex,
  recipientSecretKey,
  destinationAddress,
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
  const fee = feeSats !== undefined ? toBigIntSats(feeSats, 'feeSats') : info.defaultFeeSats;
  const outputValue = valueSats - fee;
  if (outputValue < info.dustSats) {
    throw new RangeError(`HTLC claim output (${outputValue} sats) is below dust (${info.dustSats} sats).`);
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
        sequence: 0xfffffffe,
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
 * after `locktime` using the sender's key).
 */
export function buildAndSignHtlcRefundTx({
  chain,
  network = 'mainnet',
  utxo,
  htlcScript,
  locktime,
  senderSecretKey,
  destinationAddress,
  feeSats,
}) {
  const info = resolveForeignChain(chain, network);
  if (!utxo || typeof utxo !== 'object') throw new TypeError('utxo is required.');
  if (!Number.isSafeInteger(locktime) || locktime <= 0 || locktime > 0xffffffff) {
    throw new RangeError('locktime must be a positive 32-bit integer.');
  }

  const scriptBytes = normalizeHtlcScript(htlcScript);
  const privKey = normalizeSecretKey(senderSecretKey);
  const valueSats = toBigIntSats(utxo.valueSats ?? utxo.value, 'utxo.valueSats');
  const fee = feeSats !== undefined ? toBigIntSats(feeSats, 'feeSats') : info.defaultFeeSats;
  const outputValue = valueSats - fee;
  if (outputValue < info.dustSats) {
    throw new RangeError(`HTLC refund output (${outputValue} sats) is below dust (${info.dustSats} sats).`);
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
        sequence: 0xfffffffe, // required to enable nLockTime / CLTV
      },
    ],
    outputs: [
      {
        value: outputValue,
        scriptPubKey: destScript,
      },
    ],
    locktime,
  };

  const spec = sighashSpecForChain(info, 'htlc');
  const digestRes = sighash(tx, 0, info.descriptor, spec.hashType, {
    algorithm: spec.algorithm,
    scriptCode: scriptBytes,
    amount: valueSats,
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
    locktime,
    destinationAddress,
  };
}

/**
 * Build and sign an HTLC funding transaction from P2PKH / P2WPKH UTXOs
 * controlled by `senderSecretKey`, paying `amountSats` to `htlcContract`.
 */
export function buildAndSignHtlcLockTx({
  chain,
  network = 'mainnet',
  utxos,
  htlcContract,
  amountSats,
  senderSecretKey,
  changeAddress,
  feeSats,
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
  const fee = feeSats !== undefined ? toBigIntSats(feeSats, 'feeSats') : info.defaultFeeSats;
  if (lockAmount < info.dustSats) {
    throw new RangeError(`HTLC lock amount (${lockAmount} sats) is below dust (${info.dustSats} sats).`);
  }

  const selected = [];
  let totalIn = 0n;
  for (const u of utxos) {
    const val = toBigIntSats(u.valueSats ?? u.value, 'utxo.valueSats');
    selected.push({
      txid: u.txid,
      vout: Number(u.vout),
      valueSats: val,
      witness: Boolean(u.witness ?? (info.chain === 'bitcoin' && u.scriptType === 'p2wpkh')),
    });
    totalIn += val;
    if (totalIn >= lockAmount + fee) break;
  }
  if (totalIn < lockAmount + fee) {
    throw new RangeError(`Insufficient UTXO funds: have ${totalIn} sats, need ${lockAmount + fee} sats.`);
  }

  const outputs = [
    {
      value: lockAmount,
      scriptPubKey: htlcContract.lockingScript,
    },
  ];
  const changeSats = totalIn - lockAmount - fee;
  if (changeSats >= info.dustSats && changeAddress) {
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
      sequence: 0xfffffffe,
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
    changeSats: changeSats >= info.dustSats && changeAddress ? changeSats.toString() : '0',
    feeSats: fee.toString(),
    htlcAddress: htlcContract.address,
    lockingScriptHex: htlcContract.lockingScriptHex,
  };
}

/**
 * Scan script pushes / witness items in a raw transaction to extract the 32-byte
 * preimage matching `expectedHashLockHex`.
 */
export function extractPreimageFromTx({
  chain,
  network = 'mainnet',
  rawTxHex,
  expectedHashLockHex,
}) {
  const info = resolveForeignChain(chain, network);
  if (typeof expectedHashLockHex !== 'string' || !HEX_32_RE.test(expectedHashLockHex)) {
    throw new TypeError('expectedHashLockHex must be a 64-char SHA-256 hex string.');
  }
  const targetHash = expectedHashLockHex.toLowerCase();
  const parsed = parseTransaction(hexToBytes(rawTxHex), info.descriptor);
  if (!parsed.ok) {
    return null;
  }

  for (const input of parsed.value.inputs) {
    if (Array.isArray(input.witness)) {
      for (const item of input.witness) {
        if (item.byteLength === 32 && bytesToHex(sha256(item)) === targetHash) {
          return bytesToHex(item);
        }
      }
    }
    if (input.scriptSig instanceof Uint8Array && input.scriptSig.byteLength >= 33) {
      const pushes = parseScriptPushes(input.scriptSig);
      for (const item of pushes) {
        if (item.byteLength === 32 && bytesToHex(sha256(item)) === targetHash) {
          return bytesToHex(item);
        }
      }
    }
  }
  return null;
}

function parseScriptPushes(script) {
  const items = [];
  let i = 0;
  while (i < script.byteLength) {
    const op = script[i++];
    if (op >= 1 && op <= 75) {
      if (i + op > script.byteLength) break;
      items.push(script.subarray(i, i + op));
      i += op;
    } else if (op === OP_PUSHDATA1) {
      if (i >= script.byteLength) break;
      const len = script[i++];
      if (i + len > script.byteLength) break;
      items.push(script.subarray(i, i + len));
      i += len;
    } else if (op === OP_PUSHDATA2) {
      if (i + 2 > script.byteLength) break;
      const len = script[i] | (script[i + 1] << 8);
      i += 2;
      if (i + len > script.byteLength) break;
      items.push(script.subarray(i, i + len));
      i += len;
    }
  }
  return items;
}

// ---------------------------------------------------------------------------
// Injectable HTTP UTXO Lookup, Broadcast & Watcher Client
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
      const confirmed = Boolean(
        u.confirmed ??
        u.status?.confirmed ??
        (typeof u.confirmations === 'number' ? u.confirmations > 0 : u.blockHeight > 0),
      );
      const blockHeight = Number(u.blockHeight ?? u.status?.block_height ?? u.height ?? 0);
      return {
        txid,
        vout,
        valueSats: valueSats.toString(),
        confirmed,
        blockHeight: Number.isFinite(blockHeight) ? blockHeight : 0,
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
      throw new Error(
        `Foreign chain RPC failed (${info.chain} ${init.method || 'GET'} ${path}): ${res?.status ?? 'ERR'}${detail ? ` ${detail}` : ''}`,
      );
    }
    return res;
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

  async function broadcastTx(rawTxHex) {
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
        body: JSON.stringify({ rawTx: rawTxHex }),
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

  async function getTx(txid) {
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
      const res = await request(`/api/v2/tx/${cleanTxid}`, {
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
    const tx = await getTx(cleanTxid);
    if (typeof tx?.hex === 'string') return tx.hex.trim().toLowerCase();
    if (typeof tx?.rawTx === 'string') return tx.rawTx.trim().toLowerCase();
    return null;
  }

  /**
   * Look up UTXOs locked at an HTLC deposit address matching at least `minAmountSats`.
   */
  async function watchHtlcLock({ address, minAmountSats = 0n }) {
    const minSats = toBigIntSats(minAmountSats, 'minAmountSats');
    const utxos = await getUtxos(address);
    const matching = utxos.filter((u) => BigInt(u.valueSats) >= minSats);
    return {
      funded: matching.length > 0,
      utxo: matching[0] ?? null,
      utxos: matching,
    };
  }

  /**
   * Check whether a funded HTLC outpoint has been spent; if spent and
   * `expectedHashLockHex` is provided, attempt to extract the revealed preimage.
   */
  async function watchHtlcSpend({ txid, vout = 0, expectedHashLockHex = null }) {
    const cleanTxid = txid.toLowerCase();
    let spent = false;
    let spendTxid = null;

    if (mode === 'esplora') {
      const res = await request(`/tx/${cleanTxid}/outspend/${Number(vout)}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const data = await readResponseJson(res);
      spent = Boolean(data?.spent);
      spendTxid = typeof data?.txid === 'string' ? data.txid.toLowerCase() : null;
    } else {
      const tx = await getTx(cleanTxid);
      const out = tx?.outputs?.[Number(vout)] ?? tx?.vout?.[Number(vout)];
      if (out?.spentBy?.txid) {
        spent = true;
        spendTxid = String(out.spentBy.txid).toLowerCase();
      } else if (out?.spentTxId) {
        spent = true;
        spendTxid = String(out.spentTxId).toLowerCase();
      } else if (out?.spent === true) {
        spent = true;
      }
    }

    let preimageHex = null;
    if (spent && spendTxid && expectedHashLockHex) {
      try {
        const rawHex = await getRawTxHex(spendTxid);
        if (rawHex) {
          preimageHex = extractPreimageFromTx({
            chain: info.chain,
            network: info.network,
            rawTxHex: rawHex,
            expectedHashLockHex,
          });
        }
      } catch {
        preimageHex = null;
      }
    }

    return { spent, spendTxid, preimageHex };
  }

  return {
    chain: info.chain,
    network: info.network,
    adapter: mode,
    baseUrl,
    getUtxos,
    broadcastTx,
    getTx,
    getRawTxHex,
    watchHtlcLock,
    watchHtlcSpend,
  };
}
