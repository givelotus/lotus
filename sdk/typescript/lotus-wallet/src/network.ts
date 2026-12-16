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
import { sha512 } from '@noble/hashes/sha512';
import { bytesToHex, concatBytes, hexToBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils';
import {
  decodeLotusAddress,
  encodeLotusKeyhashAddress,
  LOTUS_ADDRESS_PREFIXES,
  LOTUS_REGTEST as NAKAMOTO_REGTEST,
  LOTUS_RESET_COMMITMENTS,
  LOTUS_SIGNING_PROFILES,
  LOTUS_TESTNET as NAKAMOTO_TESTNET,
  lotusBranchLeaf,
  lotusKeyhash,
  lotusKeyhashTemplate,
  lotusTransactionLimits,
  signLotusTransaction,
  type LotusChainDescriptor as NakamotoLotusChain,
  type LotusOutput,
  type LotusRpcGenesisByteOrder,
} from '@givelotus/nakamoto/lotus';

import {
  burnOutputBytes,
  keyhashPaymentShape,
  spendableOutputBytes,
  type KeyhashFeeOutput,
} from './fees.js';

export type LotusNetwork = 'mainnet' | 'testnet' | 'regtest';

export interface LotusChainDescriptor {
  readonly network: LotusNetwork;
  readonly chainIdentifier: string;
  readonly caip2: string;
  readonly hrp: 'xpi' | 'txpi' | 'rxpi';
  readonly chainId: string;
  /** Genesis block hash in the digest order returned by Chronik's confirmed index. */
  readonly genesisHash: string;
  /** Standalone hash text byte order used by JSON-RPC and Chronik URLs/JSON on this network. */
  readonly rpcGenesisByteOrder?: LotusRpcGenesisByteOrder;
  /** Native commitment capability of a caller-qualified chain. Omit for existing profiles. */
  readonly hash?: NakamotoLotusChain['hash'];
  readonly transactionProfile?: NakamotoLotusChain['transactionProfile'];
  readonly symbol: string;
  readonly decimals: number;
}

export const LOTUS_MAINNET = Object.freeze({
  network: 'mainnet',
  chainIdentifier: 'lotus-mainnet',
  hrp: 'xpi',
  chainId: LOTUS_SIGNING_PROFILES.mainnet.chainId,
  rpcGenesisByteOrder: LOTUS_SIGNING_PROFILES.mainnet.rpcGenesisByteOrder,
  symbol: 'XPI',
  decimals: 6,
} satisfies Omit<LotusChainDescriptor, 'genesisHash' | 'caip2'>);

export const LOTUS_TESTNET: LotusChainDescriptor = Object.freeze({
  network: 'testnet',
  chainIdentifier: NAKAMOTO_TESTNET.protocolId,
  caip2: LOTUS_SIGNING_PROFILES.testnet.caip2,
  hrp: 'txpi',
  chainId: LOTUS_SIGNING_PROFILES.testnet.chainId,
  genesisHash: LOTUS_SIGNING_PROFILES.testnet.genesisHash,
  rpcGenesisByteOrder: LOTUS_SIGNING_PROFILES.testnet.rpcGenesisByteOrder,
  hash: NAKAMOTO_TESTNET.hash,
  symbol: 'tXPI',
  decimals: 6,
});

export const LOTUS_REGTEST: LotusChainDescriptor = Object.freeze({
  network: 'regtest',
  chainIdentifier: 'lotus-regtest',
  caip2: LOTUS_SIGNING_PROFILES.regtest.caip2,
  hrp: 'rxpi',
  chainId: LOTUS_SIGNING_PROFILES.regtest.chainId,
  genesisHash: LOTUS_SIGNING_PROFILES.regtest.genesisHash,
  rpcGenesisByteOrder: LOTUS_SIGNING_PROFILES.regtest.rpcGenesisByteOrder,
  symbol: 'rXPI',
  decimals: 6,
});

export class LotusUnsupportedNetworkError extends Error {
  constructor(readonly requested: string) {
    super(requested === 'mainnet'
      ? 'Lotus mainnet is unavailable until its genesis is published'
      : `Lotus native transactions are unavailable on ${JSON.stringify(requested)}`);
    this.name = 'LotusUnsupportedNetworkError';
  }
}

export function lotusDescriptorForNetwork(network: LotusNetwork): LotusChainDescriptor {
  switch (network) {
    case 'mainnet':
      throw new LotusUnsupportedNetworkError(network);
    case 'testnet':
      return LOTUS_TESTNET;
    case 'regtest':
      return LOTUS_REGTEST;
    default:
      throw new LotusUnsupportedNetworkError(String(network));
  }
}

export function validateChainDescriptor(descriptor: LotusChainDescriptor): LotusChainDescriptor {
  if (!descriptor || typeof descriptor !== 'object') {
    throw new LotusUnsupportedNetworkError('undefined');
  }
  if (descriptor.network === 'mainnet') {
    throw new LotusUnsupportedNetworkError(descriptor.network);
  }
  if (
    descriptor.network !== 'testnet' &&
    descriptor.network !== 'regtest'
  ) {
    throw new LotusUnsupportedNetworkError(String((descriptor as { network?: unknown }).network));
  }
  if (!descriptor.chainIdentifier || descriptor.chainIdentifier.trim().length === 0) {
    throw new Error('LotusChainDescriptor.chainIdentifier must be non-empty');
  }
  if (descriptor.transactionProfile !== undefined && descriptor.transactionProfile !== 'reset') {
    throw new Error('Unsupported Lotus transaction profile');
  }
  return descriptor.hash === undefined && descriptor.transactionProfile === undefined
    ? descriptor
    : Object.freeze({ ...descriptor, hash: commitmentHash(descriptor.hash) });
}

function commitmentHash(hash: LotusChainDescriptor['hash']): NakamotoLotusChain['hash'] {
  if (hash === undefined) return LOTUS_RESET_COMMITMENTS;
  if (hash.kind === 'blake3-tagged' && hash.tagPrefix === LOTUS_RESET_COMMITMENTS.tagPrefix) {
    return LOTUS_RESET_COMMITMENTS;
  }
  throw new Error('Unsupported Lotus commitment domain');
}

function nativeChain(descriptor: LotusChainDescriptor): NakamotoLotusChain {
  if (descriptor.network === 'mainnet') {
    throw new LotusUnsupportedNetworkError(descriptor.network);
  }
  return {
    ...NAKAMOTO_REGTEST,
    network: descriptor.network,
    protocolId: descriptor.chainIdentifier,
    chainId: descriptor.chainId,
    genesisHash: descriptor.genesisHash,
    hash: commitmentHash(descriptor.hash),
    transactionProfile: descriptor.transactionProfile ?? NAKAMOTO_REGTEST.transactionProfile,
    address: {
      ...NAKAMOTO_REGTEST.address,
      hrp: descriptor.hrp,
      checksumConstant: LOTUS_ADDRESS_PREFIXES[descriptor.hrp].checksumConstant,
    },
  };
}

export function lotusRecipientRoot(descriptor: LotusChainDescriptor, address: string): string {
  const chain = nativeChain(descriptor);
  const input = address.trim();
  if (/^[0-9a-f]{64}$/i.test(input)) return input.toLowerCase();
  const decoded = decodeLotusAddress(chain, input);
  if (!decoded.ok || decoded.value.type === 2) {
    throw new Error(`Invalid Lotus recipient address for ${descriptor.chainIdentifier}`);
  }
  return bytesToHex(decoded.value.root);
}

/** A native spendable output: one 32-byte branch root (lowercase hex), path `[[0]]`. */
export interface NativeOutput {
  readonly kind?: 'spendable';
  readonly value: bigint;
  readonly root: string;
}

/** A native `IS_BURN` commitment output with zero paths and 32-byte branch commitments. */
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
 * The branch root commits to the keyhash spending script under the descriptor's hash domain.
 * The default type-1 address encodes the keyhash. Callers may supply a custom address encoder.
 */
export function deriveLotusKey(
  descriptor: LotusChainDescriptor,
  masterSeed: Uint8Array,
  branch: 0 | 1,
  index: number,
  encodeAddress?: (xOnlyPubkey: Uint8Array, rootHex: string) => string,
): DerivedLotusKey {
  const chain = nativeChain(validateChainDescriptor(descriptor));
  const master = deriveMasterNode(masterSeed);
  const n44 = deriveChildNode(master, 44, true);
  const nCoin = deriveChildNode(n44, 10605, true);
  const nAcct = deriveChildNode(nCoin, 0, true);
  const nBranch = deriveChildNode(nAcct, branch, false);
  const leaf = deriveChildNode(nBranch, index, false);

  const xOnlyPubkey = schnorr.getPublicKey(leaf.privkey);
  const root = bytesToHex(lotusBranchLeaf(chain, lotusKeyhashTemplate(xOnlyPubkey).script));
  const address = encodeAddress ? encodeAddress(xOnlyPubkey, root) : encodeLotusKeyhashAddress(chain, lotusKeyhash(xOnlyPubkey));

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

/**
 * The outputs of a planned payment as the fee model reads them: serialized length, whether the
 * output is a burn, and whether it carries a token (a `tokenId` on the spec).
 */
export function keyhashFeeOutputs(
  outputs: readonly (LotusOutputSpec & { readonly tokenId?: string })[],
  descriptor: LotusChainDescriptor = LOTUS_REGTEST,
): KeyhashFeeOutput[] {
  const { maxOutputBranches, maxOutputBytes } = lotusTransactionLimits(nativeChain(descriptor));
  return outputs.map((spec) => {
    const token = spec.tokenId !== undefined;
    const burn = spec.kind === 'burn';
    if (burn && (spec.branches.length === 0 || spec.branches.length > maxOutputBranches)) {
      throw new Error(`A burn output requires 1..${maxOutputBranches} branch commitments`);
    }
    // Wallet outputs have zero paths for burns and one path for keyhash payments.
    const bytes = burn ? burnOutputBytes(spec.branches.length, { token }) : spendableOutputBytes({ token });
    if (bytes > maxOutputBytes) {
      throw new Error(`A transaction output exceeds ${maxOutputBytes} bytes`);
    }
    return { bytes, ...(burn ? { burn } : {}), token };
  });
}

/** Signed byte size of a Lotus v7 transaction spending `inputCount` keyhash coins into `outputs`. */
export function keyhashTransactionSize(
  inputCount: number,
  outputs: readonly LotusOutputSpec[],
  descriptor?: LotusChainDescriptor,
): number {
  return keyhashPaymentShape(inputCount, keyhashFeeOutputs(outputs, descriptor)).wireBytes;
}

function nativeSpendableOutput(value: bigint, root: Uint8Array): LotusOutput {
  return { value, branches: [root], paths: [[0]] };
}

/** Sign native wallet outputs with Nakamoto's wire and signature rules. */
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

  const chain = nativeChain(descriptor);
  const nativeOutputs = outputs.map(output => output.kind === 'burn'
    ? { value: output.value, burn: true, branches: output.branches.map(hexToBytes), paths: [] }
    : nativeSpendableOutput(output.value, hexToBytes(output.root)));
  const aux = randomBytes(32);
  try {
    const spends = inputs.map(input => {
      const publicKey = schnorr.getPublicKey(input.secret);
      const template = lotusKeyhashTemplate(publicKey);
      return {
        prevTxid: hexToBytes(input.txid),
        prevIndex: input.outIdx,
        coin: nativeSpendableOutput(input.value, lotusBranchLeaf(chain, template.script)),
        template,
        signer: { publicKey, sign: (digest: Uint8Array) => schnorr.sign(digest, input.secret, aux) },
      };
    });
    const signed = signLotusTransaction({ chain, inputs: spends, outputs: nativeOutputs });
    const expectedSize = keyhashTransactionSize(inputs.length, outputs, descriptor);
    if (signed.raw.length !== expectedSize) {
      throw new Error(`Unexpected native transaction size (${signed.raw.length} instead of ${expectedSize})`);
    }
    return {
      txid: bytesToHex(signed.txid),
      txhash: bytesToHex(signed.txhash),
      raw: bytesToHex(signed.raw),
      rawBytes: signed.raw,
      size: signed.raw.length,
    };
  } finally {
    aux.fill(0);
  }
};
