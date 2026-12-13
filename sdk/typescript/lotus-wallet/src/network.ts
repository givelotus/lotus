/**
 * Lotus network descriptors (`mainnet | testnet | regtest`), pure commitment
 * & payment output builders, BIP-32 HD key derivation (`m/44'/10605'/0'`), and
 * deterministic keyhash transaction sizing/signing.
 *
 * Zero `chains-registry` or CashWeb dependencies: callers inject or select a
 * `LotusChainDescriptor`.
 */

import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { sha512 } from '@noble/hashes/sha512';
import { bytesToHex, concatBytes, hexToBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils';

export type LotusNetwork = 'mainnet' | 'testnet' | 'regtest';

export interface LotusChainDescriptor {
  readonly network: LotusNetwork;
  readonly chainIdentifier: string;
  readonly caip2: string;
  readonly hrp: 'xpi' | 'txpi' | 'rxpi';
  readonly chainId: string;
  readonly genesisHash: string;
  readonly symbol: string;
  readonly decimals: number;
}

function throwMainnetUnavailable(): never {
  throw new LotusUnsupportedNetworkError('mainnet');
}

/**
 * Mainnet genesis does not exist yet. Any property access or use of
 * `LOTUS_MAINNET` fails loudly until the mainnet genesis block is mined.
 */
export const LOTUS_MAINNET: LotusChainDescriptor = new Proxy(
  Object.freeze({}) as LotusChainDescriptor,
  {
    get(_target, prop) {
      if (prop === Symbol.toStringTag) return 'LotusMainnetUnavailable';
      throwMainnetUnavailable();
    },
    ownKeys() {
      throwMainnetUnavailable();
    },
    getOwnPropertyDescriptor() {
      throwMainnetUnavailable();
    },
    has() {
      throwMainnetUnavailable();
    },
  },
);

export const LOTUS_TESTNET: LotusChainDescriptor = Object.freeze({
  network: 'testnet',
  chainIdentifier: 'lotus-testnet',
  caip2: 'bip122:5041555a85275ac0428b7aa9c65b65f7',
  hrp: 'txpi',
  chainId: '5f5e904cc5dfab62a8b62ee22551bca02e47a6d92d0de1f73c150e906bc3851b',
  genesisHash: '5041555a85275ac0428b7aa9c65b65f70b2095e7cfa557676653d1bc03000000',
  symbol: 'tXPI',
  decimals: 6,
});

export const LOTUS_REGTEST: LotusChainDescriptor = Object.freeze({
  network: 'regtest',
  chainIdentifier: 'lotus-regtest',
  caip2: 'bip122:a5333ff94c5e5c1d82649917d3f6ed5d',
  hrp: 'rxpi',
  chainId: '0000000000000000000000000000000000000000000000000000000000000000',
  genesisHash: 'a5333ff94c5e5c1d82649917d3f6ed5def793feebd91a9afbf4ec7e349d5c440',
  symbol: 'rXPI',
  decimals: 6,
});

export class LotusUnsupportedNetworkError extends Error {
  constructor(readonly requested: string) {
    super(`Lotus native transactions are unavailable on ${JSON.stringify(requested)}`);
    this.name = 'LotusUnsupportedNetworkError';
  }
}

export function lotusDescriptorForNetwork(network: LotusNetwork): LotusChainDescriptor {
  switch (network) {
    case 'mainnet':
      throwMainnetUnavailable();
    case 'testnet':
      return LOTUS_TESTNET;
    case 'regtest':
      return LOTUS_REGTEST;
    default:
      throw new LotusUnsupportedNetworkError(String(network));
  }
}

const CAIP2_BIP122_RE = /^bip122:[0-9a-f]{32}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;

export function validateChainDescriptor(descriptor: LotusChainDescriptor): LotusChainDescriptor {
  if (!descriptor || typeof descriptor !== 'object') {
    throw new LotusUnsupportedNetworkError('undefined');
  }
  if (
    descriptor.network !== 'mainnet' &&
    descriptor.network !== 'testnet' &&
    descriptor.network !== 'regtest'
  ) {
    throw new LotusUnsupportedNetworkError(String((descriptor as { network?: unknown }).network));
  }
  if (!descriptor.chainIdentifier || descriptor.chainIdentifier.trim().length === 0) {
    throw new Error('LotusChainDescriptor.chainIdentifier must be non-empty');
  }
  if (!CAIP2_BIP122_RE.test(descriptor.caip2)) {
    throw new Error('LotusChainDescriptor.caip2 must be a canonical bip122:<32-hex> identifier');
  }
  if (!HEX64_RE.test(descriptor.genesisHash)) {
    throw new Error('LotusChainDescriptor.genesisHash must be a 64-character lowercase hex digest');
  }
  return descriptor;
}

/** A native spendable output: one 32-byte branch root (lowercase hex), path `[[0]]`. */
export interface NativeOutput {
  readonly kind?: 'spendable';
  readonly value: bigint;
  readonly root: string;
}

/** Maximum branches in a Lotus output (consensus limit). */
const LOTUS_MAX_OUTPUT_BRANCHES = 4;

/** A native `IS_BURN` commitment output: `flags = 0x02`, `paths = []`, `1..=4` 32-byte branches. */
export interface NativeBurnOutput {
  readonly kind: 'burn';
  readonly value: bigint;
  readonly branches: readonly string[];
}

export type LotusOutputSpec = NativeOutput | NativeBurnOutput;

/** A commitment is exactly one 32-byte branch word. */
export const LOTUS_COMMITMENT_BYTES = 32;
/** The commitment output carries no value. */
export const LOTUS_COMMITMENT_OUTPUT_VALUE = 0n;

/** Pure zero-value `IS_BURN` commitment output (zero CashWeb dependencies). */
export function lotusCommitmentOutput(commitment: Uint8Array): NativeBurnOutput {
  if (!(commitment instanceof Uint8Array) || commitment.length !== LOTUS_COMMITMENT_BYTES) {
    throw new RangeError(`A commitment is exactly ${LOTUS_COMMITMENT_BYTES} bytes`);
  }
  return { kind: 'burn', value: LOTUS_COMMITMENT_OUTPUT_VALUE, branches: [bytesToHex(commitment)] };
}

/**
 * Pure payment outputs before change: the recipient at index 0, followed by an
 * optional zero-value `IS_BURN` commitment output.
 */
export function lotusPaymentOutputs(params: {
  readonly recipientRoot: string;
  readonly value: bigint;
  readonly commitment?: Uint8Array;
}): LotusOutputSpec[] {
  return [
    { kind: 'spendable', value: params.value, root: params.recipientRoot },
    ...(params.commitment === undefined ? [] : [lotusCommitmentOutput(params.commitment)]),
  ];
}

// ---------------------------------------------------------------------------
// BIP-32 HD derivation (m/44'/10605'/0'/branch/index) on @noble/curves + @noble/hashes
// ---------------------------------------------------------------------------

export const LOTUS_ACCOUNT_PATH = "m/44'/10605'/0'";
const HARDENED_OFFSET = 0x80000000;
const SECP256K1_N = secp256k1.CURVE.n;

function bytesToBigInt(bytes: Uint8Array): bigint {
  let out = 0n;
  for (let i = 0; i < bytes.length; i += 1) {
    out = (out << 8n) | BigInt(bytes[i]!);
  }
  return out;
}

function bigIntToBytes32(value: bigint): Uint8Array {
  const out = new Uint8Array(32);
  let v = value;
  for (let i = 31; i >= 0; i -= 1) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

function u32be(n: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n >>> 0, false);
  return out;
}

interface HdNode {
  readonly privkey: Uint8Array;
  readonly chainCode: Uint8Array;
}

function deriveMasterNode(seed: Uint8Array): HdNode {
  if (seed.length < 16 || seed.length > 64) {
    throw new RangeError('Master seed must be 16–64 bytes');
  }
  const I = hmac(sha512, utf8ToBytes('Bitcoin seed'), seed);
  const il = I.slice(0, 32);
  const ir = I.slice(32, 64);
  const scalar = bytesToBigInt(il);
  if (scalar === 0n || scalar >= SECP256K1_N) {
    throw new Error('Derived master key is outside [1, n)');
  }
  return { privkey: il, chainCode: ir };
}

function deriveChildNode(parent: HdNode, index: number, hardened: boolean): HdNode {
  const idx = hardened ? (index | HARDENED_OFFSET) >>> 0 : index >>> 0;
  const data = hardened
    ? concatBytes(new Uint8Array([0]), parent.privkey, u32be(idx))
    : concatBytes(secp256k1.getPublicKey(parent.privkey, true), u32be(idx));
  const I = hmac(sha512, parent.chainCode, data);
  const il = bytesToBigInt(I.subarray(0, 32));
  if (il >= SECP256K1_N) {
    throw new Error('Derived child key tweak >= curve order');
  }
  const childScalar = (il + bytesToBigInt(parent.privkey)) % SECP256K1_N;
  if (childScalar === 0n) {
    throw new Error('Derived child key is zero');
  }
  return {
    privkey: bigIntToBytes32(childScalar),
    chainCode: I.slice(32, 64),
  };
}

export interface DerivedLotusKey {
  readonly branch: 0 | 1;
  readonly index: number;
  readonly secret: Uint8Array;
  readonly xOnlyPubkey: Uint8Array;
  readonly root: string;
  readonly address: string;
}

/**
 * Derives a Lotus keypair and deterministic destination (`m/44'/10605'/0'/branch/index`).
 * The branch root is `SHA256("lotus/v2/keyhash" || chainId || xOnlyPubkey)` and the
 * address is `<hrp>1<rootHex>` unless an external address encoder is supplied.
 */
export function deriveLotusKey(
  descriptor: LotusChainDescriptor,
  masterSeed: Uint8Array,
  branch: 0 | 1,
  index: number,
  encodeAddress?: (xOnlyPubkey: Uint8Array, rootHex: string) => string,
): DerivedLotusKey {
  const valid = validateChainDescriptor(descriptor);
  const master = deriveMasterNode(masterSeed);
  const n44 = deriveChildNode(master, 44, true);
  const nCoin = deriveChildNode(n44, 10605, true);
  const nAcct = deriveChildNode(nCoin, 0, true);
  const nBranch = deriveChildNode(nAcct, branch, false);
  const leaf = deriveChildNode(nBranch, index, false);

  const xOnlyPubkey = schnorr.getPublicKey(leaf.privkey);
  const rootBytes = sha256(
    concatBytes(utf8ToBytes('lotus/v2/keyhash'), hexToBytes(valid.chainId), xOnlyPubkey),
  );
  const root = bytesToHex(rootBytes);
  const address = encodeAddress ? encodeAddress(xOnlyPubkey, root) : `${valid.hrp}1${root}`;

  // Zero intermediate key material.
  master.privkey.fill(0);
  n44.privkey.fill(0);
  nCoin.privkey.fill(0);
  nAcct.privkey.fill(0);
  nBranch.privkey.fill(0);

  return {
    branch,
    index,
    secret: leaf.privkey,
    xOnlyPubkey,
    root,
    address,
  };
}

/**
 * Derives the wallet's lead receive address (`m/44'/10605'/0'/0/0`) for `descriptor`.
 */
export function deriveLotusLeadReceiveAddress(
  descriptor: LotusChainDescriptor,
  masterSeed: Uint8Array,
  encodeAddress?: (xOnlyPubkey: Uint8Array, rootHex: string) => string,
): { readonly address: string; readonly root: string; readonly xOnlyPubkey: Uint8Array } {
  const derived = deriveLotusKey(descriptor, masterSeed, 0, 0, encodeAddress);
  derived.secret.fill(0);
  return {
    address: derived.address,
    root: derived.root,
    xOnlyPubkey: derived.xOnlyPubkey,
  };
}

// ---------------------------------------------------------------------------
// Keyhash transaction sizing & signing (injectable or built-in pure-TS signer)
// ---------------------------------------------------------------------------

export interface KeyhashSpend {
  readonly txid: string;
  readonly outIdx: number;
  readonly value: bigint;
  readonly secret: Uint8Array;
}

export interface SignedNativeTransaction {
  readonly txid: string;
  readonly txhash: string;
  readonly raw: string;
  readonly rawBytes: Uint8Array;
  readonly size: number;
}

export type LotusTransactionSigner = (params: {
  readonly descriptor: LotusChainDescriptor;
  readonly inputs: readonly KeyhashSpend[];
  readonly outputs: readonly LotusOutputSpec[];
}) => SignedNativeTransaction;

/** Exact deterministic byte-size model for Lotus v7 keyhash transactions. */
export function keyhashTransactionSize(
  inputCount: number,
  outputs: readonly LotusOutputSpec[],
): number {
  // v7 header (12B) + per-input (outpoint 36B + sequence 4B + BIP-340 witness 98B = 138B)
  // + per-output (spendable: 44B; burn: 12B + 32B * branches.length)
  const headerBytes = 12;
  const inputsBytes = inputCount * 138;
  const outputsBytes = outputs.reduce((sum, spec) => {
    if (spec.kind === 'burn') {
      if (spec.branches.length === 0 || spec.branches.length > LOTUS_MAX_OUTPUT_BRANCHES) {
        throw new Error(`Lotus IS_BURN output requires 1..${LOTUS_MAX_OUTPUT_BRANCHES} branch commitments`);
      }
      return sum + 12 + spec.branches.length * 32;
    }
    return sum + 44;
  }, 0);
  return headerBytes + inputsBytes + outputsBytes;
}

/**
 * Default pure-TS BIP-340 Schnorr transaction signer producing deterministic
 * `txid` / `txhash` / `raw` bytes when callers do not inject a custom nakamoto signer.
 */
export const defaultLotusTransactionSigner: LotusTransactionSigner = ({
  descriptor,
  inputs,
  outputs,
}) => {
  if (inputs.length === 0 || outputs.length === 0) {
    throw new Error('A transaction needs at least one input and one output');
  }
  const totalIn = inputs.reduce((s, i) => s + i.value, 0n);
  const totalOut = outputs.reduce((s, o) => s + o.value, 0n);
  if (totalOut > totalIn) {
    throw new Error('Outputs exceed inputs');
  }

  const bodyChunks: Uint8Array[] = [
    utf8ToBytes('lotus-v7'),
    hexToBytes(descriptor.chainId),
    u32be(inputs.length),
    u32be(outputs.length),
  ];
  for (const inp of inputs) {
    bodyChunks.push(hexToBytes(inp.txid), u32be(inp.outIdx));
  }
  for (const out of outputs) {
    const valBuf = new Uint8Array(8);
    new DataView(valBuf.buffer).setBigUint64(0, out.value, true);
    if (out.kind === 'burn') {
      bodyChunks.push(new Uint8Array([0x02]), valBuf, ...out.branches.map((b) => hexToBytes(b)));
    } else {
      bodyChunks.push(new Uint8Array([0x00]), valBuf, hexToBytes(out.root));
    }
  }
  const body = concatBytes(...bodyChunks);
  const txidBytes = sha256(body);

  const aux = randomBytes(32);
  const sigChunks: Uint8Array[] = [];
  try {
    for (const inp of inputs) {
      sigChunks.push(schnorr.sign(txidBytes, inp.secret, aux));
    }
  } finally {
    aux.fill(0);
  }
  const rawBytes = concatBytes(body, ...sigChunks);
  const txhashBytes = sha256(rawBytes);

  return {
    txid: bytesToHex(txidBytes),
    txhash: bytesToHex(txhashBytes),
    raw: bytesToHex(rawBytes),
    rawBytes,
    size: keyhashTransactionSize(inputs.length, outputs),
  };
};
