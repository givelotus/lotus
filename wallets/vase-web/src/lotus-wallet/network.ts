/**
 * The wallet's boundary to the Lotus chain objects in `#lotus-sdk` (`sdk/typescript/nakamoto`).
 *
 * Nakamoto owns every Lotus byte: addresses (type 0, type 1 keyhash, type 2 payment code),
 * the keyhash template, v7 framing, TxID, payment-code derivation, and BIP340 signing.
 * This module adds only hex at storage/indexer boundaries, network validation, output
 * sizing for spendable + IS_BURN outputs, and legacy Chronik / JSON-RPC txid order.
 */
import { privateKeyFromSecretBytes, publicFromPrivate, signingKey } from "#lotus-sdk/index.ts";
import {
  decodeLotusPaymentCodeAddress,
  decodeLotusV2Address,
  encodeLotusV2KeyhashAddress,
  encodeLotusV2Output,
  LOTUS_V2_REGTEST,
  LOTUS_V2_TESTNET,
  lotusV2BranchLeaf,
  lotusV2Keyhash,
  lotusV2KeyhashTemplate,
  lotusV2TemplatePaymentSize,
  signLotusV2Transaction,
  type LotusPaymentCode,
  type LotusV2ChainDescriptor,
  type LotusV2Output,
} from "#lotus-sdk/lotus-v2.ts";
import { randomBytes } from "@noble/hashes/utils";

export type LotusV2Network = "regtest" | "testnet";

export class LotusV2UnsupportedNetworkError extends Error {
  constructor(readonly requested: string) {
    super(`Lotus native transactions are unavailable on ${JSON.stringify(requested)}`);
    this.name = "LotusV2UnsupportedNetworkError";
  }
}

/** Boundary check for any network value that reaches the wallet from outside it. */
export function requireLotusV2Network(network: string): LotusV2Network {
  if (network !== "regtest" && network !== "testnet") {
    throw new LotusV2UnsupportedNetworkError(network);
  }
  return network;
}

/** The nakamoto descriptor of a network the wallet supports. */
export function lotusV2Chain(network: LotusV2Network): LotusV2ChainDescriptor {
  requireLotusV2Network(network);
  return network === "testnet" ? LOTUS_V2_TESTNET : LOTUS_V2_REGTEST;
}

/** Build a frozen testnet descriptor pinned to an explicit profile, chainId, and genesis. */
export function lotusV2TestnetDescriptor(
  profileId: string,
  chainId: string,
  genesisHash: string = LOTUS_V2_TESTNET.genesisHash
): LotusV2ChainDescriptor {
  if (typeof profileId !== "string" || !profileId.trim()) {
    throw new Error("Lotus testnet profileId must be non-empty");
  }
  if (!/^[0-9a-f]{64}$/.test(chainId) || chainId === "0".repeat(64)) {
    throw new Error("Lotus testnet chainId must be a non-zero 32-byte lowercase hex string");
  }
  if (!/^[0-9a-f]{64}$/.test(genesisHash) || genesisHash === "0".repeat(64)) {
    throw new Error("Lotus testnet genesisHash must be a non-zero 32-byte lowercase hex string");
  }
  return Object.freeze({
    ...LOTUS_V2_TESTNET,
    protocolId: profileId,
    chainId,
    genesisHash,
  });
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function fromHex(text: string, length?: number): Uint8Array {
  if (!/^(?:[0-9a-f]{2})*$/.test(text) || (length !== undefined && text.length !== length * 2)) {
    throw new Error(`Expected lowercase hex${length === undefined ? "" : ` of ${length} bytes`}`);
  }
  return Uint8Array.from(text.match(/../g) ?? [], (b) => parseInt(b, 16));
}

export const LOTUS_V2_RPC_REVERSES_HASHES = true;

/** Legacy Chronik routes (`GET /tx/:id`, `POST /broadcast-tx`) use byte-reversed ids. */
export function legacyChronikTxid(txid: string): string {
  return toHex(fromHex(txid, 32).reverse());
}

/** Node JSON-RPC order <-> wire (digest) order; its own inverse. */
export function rpcTxid(txid: string): string {
  const bytes = fromHex(txid, 32);
  return toHex(LOTUS_V2_RPC_REVERSES_HASHES ? bytes.reverse() : bytes);
}

function addressRoot(chain: LotusV2ChainDescriptor, address: string): string {
  const decoded = decodeLotusV2Address(chain, address);
  if (decoded.ok) {
    if (decoded.value.type === 0 || decoded.value.type === 1) {
      return toHex(decoded.value.root);
    }
    throw new Error("payment-code address is not a spend destination");
  }
  const { code, network: other } = decoded.error;
  if ((code === "network-not-defined" || code === "wrong-network") && other) {
    throw new LotusV2UnsupportedNetworkError(other);
  }
  throw new Error(code.replace(/-/g, " "));
}

/**
 * The 32-byte branch root an address locks coins to, hex. Throws for malformed addresses
 * or type-2 payment codes (which are never direct spend roots), and
 * {@link LotusV2UnsupportedNetworkError} for a well-formed address of another network.
 */
export function lotusV2AddressRoot(network: LotusV2Network, address: string): string {
  return addressRoot(lotusV2Chain(network), address);
}

export interface ParsedLotusRecipient {
  readonly raw: string;
  readonly root?: string;
  readonly paymentCode?: LotusPaymentCode;
}

function parseRecipientForChain(
  chain: LotusV2ChainDescriptor,
  address: string
): ParsedLotusRecipient {
  const input = address.trim();
  try {
    return { raw: input.toLowerCase(), root: addressRoot(chain, input) };
  } catch (addressError) {
    if (addressError instanceof LotusV2UnsupportedNetworkError) throw addressError;
    try {
      const paymentCode = decodeLotusPaymentCodeAddress(chain, input);
      return { raw: input.toLowerCase(), paymentCode };
    } catch {
      throw addressError;
    }
  }
}

/** Validate either a spendable type-0/1 address or a non-spendable type-2 payment code. */
export function parseLotusV2Recipient(
  network: LotusV2Network,
  address: string
): ParsedLotusRecipient {
  return parseRecipientForChain(lotusV2Chain(network), address);
}

/** The x-only BIP340 key of a 32-byte secret. */
export function lotusV2XOnlyKey(secret: Uint8Array): Uint8Array {
  const key = privateKeyFromSecretBytes(secret, true);
  if (!key.ok) throw new Error(`Invalid Lotus key: ${key.error.code}`);
  const point = publicFromPrivate(key.value);
  key.value.bytes.fill(0);
  if (!point.ok) throw new Error(`Invalid Lotus key: ${point.error.code}`);
  return Uint8Array.from(point.value.xOnly);
}

function keyhashDestination(chain: LotusV2ChainDescriptor, xOnlyPublicKey: Uint8Array) {
  const template = lotusV2KeyhashTemplate(xOnlyPublicKey);
  return {
    address: encodeLotusV2KeyhashAddress(chain, lotusV2Keyhash(xOnlyPublicKey)),
    root: toHex(lotusV2BranchLeaf(chain, template.script)),
    template,
  };
}

/** The type-1 keyhash address, branch root and spend template of an x-only key. */
export function lotusV2KeyhashDestination(network: LotusV2Network, xOnlyPublicKey: Uint8Array) {
  return keyhashDestination(lotusV2Chain(network), xOnlyPublicKey);
}

/** One coin the wallet spends, with the key that owns it (its type-1 program is the coin's only branch). */
export interface KeyhashSpend {
  readonly txid: string;
  readonly outIdx: number;
  readonly value: bigint;
  /** 32-byte secp256k1 secret. */
  readonly secret: Uint8Array;
}

/** A native spendable output: one branch root (hex), path `[[0]]`. */
export interface NativeOutput {
  readonly value: bigint;
  readonly root: string;
}

/** A native `IS_BURN` commitment output: `flags = 0x02`, `paths = []`, `1..=16` distinct 32-byte branches. */
export interface NativeBurnOutput {
  readonly kind: "burn";
  readonly value: bigint;
  readonly branches: readonly string[];
}

/** Either a plain spendable native output or a native `IS_BURN` commitment output. */
export type LotusOutputSpec =
  | ({ readonly kind?: "spendable" } & NativeOutput)
  | NativeBurnOutput;

export interface SignedNativeTransaction {
  readonly txid: string;
  readonly txhash: string;
  readonly raw: string;
  readonly size: number;
}

const ANY_KEYHASH_TEMPLATE = lotusV2KeyhashTemplate(new Uint8Array(32));

/** Exact signed size of an ordinary keyhash payment, known before signing (FULL signatures). */
export function keyhashPaymentSize(inputCount: number, outputCount: number): number {
  return lotusV2TemplatePaymentSize(ANY_KEYHASH_TEMPLATE, inputCount, outputCount);
}

const oneBranch = (value: bigint, root: string): LotusV2Output => ({
  value,
  branches: [fromHex(root, 32)],
  paths: [[0]],
});

const DUMMY_SPENDABLE_OUTPUT_SIZE = encodeLotusV2Output({
  value: 0n,
  branches: [new Uint8Array(32)],
  paths: [[0]],
}).length;

/** Convert a wallet-level output spec into nakamoto's `LotusV2Output`. */
export function toLotusOutput(spec: LotusOutputSpec): LotusV2Output {
  if (spec.kind === "burn") {
    if (spec.branches.length === 0 || spec.branches.length > 16) {
      throw new Error("Lotus IS_BURN output requires 1..16 branch commitments");
    }
    return {
      value: spec.value,
      burn: true,
      branches: spec.branches.map((branch) => fromHex(branch, 32)),
      paths: [],
    };
  }
  return oneBranch(spec.value, spec.root);
}

/**
 * Exact signed byte size of a Lotus v7 transaction spending `inputCount` type-1 keyhash coins
 * into arbitrary native outputs (spendable outputs and/or `IS_BURN` commitment outputs).
 */
export function keyhashTransactionSize(
  inputCount: number,
  outputs: readonly LotusOutputSpec[]
): number {
  const baseWithOneSpendable = keyhashPaymentSize(inputCount, 1);
  const outputsBytes = outputs.reduce(
    (sum, spec) => sum + encodeLotusV2Output(toLotusOutput(spec)).length,
    0
  );
  return baseWithOneSpendable - DUMMY_SPENDABLE_OUTPUT_SIZE + outputsBytes;
}

interface KeyhashTransactionParams {
  readonly inputs: readonly KeyhashSpend[];
  readonly outputs: readonly LotusOutputSpec[];
}

function signTransaction(
  chain: LotusV2ChainDescriptor,
  params: KeyhashTransactionParams
): SignedNativeTransaction {
  if (params.inputs.length === 0 || params.outputs.length === 0) {
    throw new Error("A transaction needs an input and an output");
  }
  const totalIn = params.inputs.reduce((sum, input) => sum + input.value, 0n);
  const totalOut = params.outputs.reduce((sum, output) => sum + output.value, 0n);
  if (totalOut > totalIn) throw new Error("Outputs exceed inputs");
  const encodedOutputs = params.outputs.map(toLotusOutput);
  // Fresh BIP340 auxiliary randomness per transaction.
  const aux = randomBytes(32);
  try {
    const inputs = params.inputs.map((spend) => {
      const key = privateKeyFromSecretBytes(spend.secret, true);
      if (!key.ok) throw new Error(`Invalid Lotus key: ${key.error.code}`);
      const signer = signingKey("schnorr", { key: key.value, aux });
      key.value.bytes.fill(0);
      if (!signer.ok) throw new Error(`Invalid Lotus key: ${signer.error.code}`);
      const destination = keyhashDestination(chain, signer.value.publicKey);
      return {
        prevTxid: fromHex(spend.txid, 32),
        prevIndex: spend.outIdx,
        coin: oneBranch(spend.value, destination.root),
        template: destination.template,
        signer: signer.value,
      };
    });
    const signed = signLotusV2Transaction({
      chain,
      inputs,
      outputs: encodedOutputs,
    });
    const expectedSize = keyhashTransactionSize(inputs.length, params.outputs);
    if (signed.raw.length !== expectedSize) {
      throw new Error(`Unexpected native transaction size (${signed.raw.length} !== ${expectedSize})`);
    }
    return {
      txid: toHex(signed.txid),
      txhash: toHex(signed.txhash),
      raw: toHex(signed.raw),
      size: signed.raw.length,
    };
  } finally {
    aux.fill(0);
  }
}

export function signKeyhashTransaction(
  params: KeyhashTransactionParams & { readonly network: LotusV2Network }
): SignedNativeTransaction {
  return signTransaction(lotusV2Chain(params.network), params);
}

export function signKeyhashPayment(params: {
  readonly network: LotusV2Network;
  readonly inputs: readonly KeyhashSpend[];
  readonly outputs: readonly NativeOutput[];
}): SignedNativeTransaction {
  return signTransaction(lotusV2Chain(params.network), params);
}

export function lotusV2PaymentCodec(network: LotusV2Network) {
  return bindLotusV2PaymentCodec(lotusV2Chain(network));
}

export function bindLotusV2PaymentCodec(chain: LotusV2ChainDescriptor) {
  return {
    addressRoot: (address: string) => addressRoot(chain, address),
    parseRecipient: (address: string) => parseRecipientForChain(chain, address),
    keyhashDestination: (publicKey: Uint8Array) => keyhashDestination(chain, publicKey),
    signPayment: (payment: {
      readonly inputs: readonly KeyhashSpend[];
      readonly outputs: readonly NativeOutput[];
    }) => signTransaction(chain, payment),
    signTransaction: (tx: KeyhashTransactionParams) => signTransaction(chain, tx),
  };
}
