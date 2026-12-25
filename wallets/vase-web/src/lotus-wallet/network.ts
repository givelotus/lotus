/**
 * The wallet's boundary to the Lotus chain objects in `@givelotus/nakamoto` and `@givelotus/lotus-wallet`.
 *
 * Nakamoto owns every Lotus byte: addresses (type 0, type 1 keyhash, type 2 payment code),
 * the keyhash template, v7 framing, TxID, payment-code derivation, and BIP340 signing.
 * This module adds only hex at storage/indexer boundaries, network validation, output
 * sizing for spendable + IS_BURN outputs, and legacy Chronik / JSON-RPC txid order.
 */
import { reverseTxidHex } from "@givelotus/browser-connect/wallet";
import {
  keyhashPaymentFee,
  type FeeParameters,
  LotusUnsupportedNetworkError,
  type KeyhashFeeOutput,
  type NativeBurnOutput as BaseNativeBurnOutput,
  type NativeOutput as BaseNativeOutput,
} from "@givelotus/lotus-wallet";
import { privateKeyFromSecretBytes, publicFromPrivate, signingKey } from "@givelotus/nakamoto";
import {
  decodeLotusPaymentCodeAddress,
  decodeLotusAddress,
  encodeLotusKeyhashAddress,
  encodeLotusOutput,
  encodeLotusOutputForChain,
  LOTUS_MAX_OUTPUT_BRANCHES,
  LOTUS_REGTEST,
  LOTUS_TESTNET,
  lotusBranchLeaf,
  lotusKeyhash,
  lotusKeyhashTemplate,
  lotusTemplatePaymentSize,
  lotusTestnetDescriptor,
  signLotusTransaction,
  type LotusPaymentCode,
  type LotusChainDescriptor,
  type LotusOutput,
} from "@givelotus/nakamoto/lotus";
import { randomBytes } from "@noble/hashes/utils";
import {
  HOLDER_WALLET_WITNESS_DELTA_BYTES,
  lotusHolderWalletTemplate,
} from "./transfer-rules.js";

export interface NativeOutput extends BaseNativeOutput {
  /** Optional 32-byte lowercase hex native tokenId (flags = 0x01). */
  readonly tokenId?: string;
}

export interface NativeBurnOutput extends BaseNativeBurnOutput {
  /** Optional 32-byte lowercase hex native tokenId (flags = 0x03). */
  readonly tokenId?: string;
}

export type LotusOutputSpec = NativeOutput | NativeBurnOutput;

export {
  LotusUnsupportedNetworkError,
  lotusTestnetDescriptor,
};

export type LotusNetwork = "regtest" | "testnet";

/** Boundary check for any network value that reaches the wallet from outside it. */
export function requireLotusNetwork(network: string): LotusNetwork {
  if (network !== "regtest" && network !== "testnet") {
    throw new LotusUnsupportedNetworkError(network);
  }
  return network;
}

/** The nakamoto descriptor of a network the wallet supports. */
export function lotusChain(network: LotusNetwork): LotusChainDescriptor {
  requireLotusNetwork(network);
  return network === "testnet" ? LOTUS_TESTNET : LOTUS_REGTEST;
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

export const LOTUS_RPC_REVERSES_HASHES = true;

/** Legacy Chronik routes (`GET /tx/:id`, `POST /broadcast-tx`) use byte-reversed ids. */
export function legacyChronikTxid(txid: string): string {
  return reverseTxidHex(txid);
}

/** Node JSON-RPC order <-> wire (digest) order; its own inverse. */
export function rpcTxid(txid: string): string {
  return LOTUS_RPC_REVERSES_HASHES ? reverseTxidHex(txid) : toHex(fromHex(txid, 32));
}

function addressRoot(chain: LotusChainDescriptor, address: string): string {
  const decoded = decodeLotusAddress(chain, address);
  if (decoded.ok) {
    if (decoded.value.type === 0 || decoded.value.type === 1) {
      return toHex(decoded.value.root);
    }
    throw new Error("payment-code address is not a spend destination");
  }
  const { code, network: other } = decoded.error;
  if ((code === "network-not-defined" || code === "wrong-network") && other) {
    throw new LotusUnsupportedNetworkError(other);
  }
  throw new Error(code.replace(/-/g, " "));
}

/**
 * The 32-byte branch root an address locks coins to, hex. Throws for malformed addresses
 * or type-2 payment codes (which are never direct spend roots), and
 * {@link LotusUnsupportedNetworkError} for a well-formed address of another network.
 */
export function lotusAddressRoot(network: LotusNetwork, address: string): string {
  return addressRoot(lotusChain(network), address);
}

export interface ParsedLotusRecipient {
  readonly raw: string;
  readonly root?: string;
  readonly paymentCode?: LotusPaymentCode;
}

function parseRecipientForChain(
  chain: LotusChainDescriptor,
  address: string
): ParsedLotusRecipient {
  const input = address.trim();
  try {
    return { raw: input.toLowerCase(), root: addressRoot(chain, input) };
  } catch (addressError) {
    if (addressError instanceof LotusUnsupportedNetworkError) throw addressError;
    try {
      const paymentCode = decodeLotusPaymentCodeAddress(chain, input);
      return { raw: input.toLowerCase(), paymentCode };
    } catch {
      throw addressError;
    }
  }
}

/** Validate either a spendable type-0/1 address or a non-spendable type-2 payment code. */
export function parseLotusRecipient(
  network: LotusNetwork,
  address: string
): ParsedLotusRecipient {
  return parseRecipientForChain(lotusChain(network), address);
}

/** The x-only BIP340 key of a 32-byte secret. */
export function lotusXOnlyKey(secret: Uint8Array): Uint8Array {
  const key = privateKeyFromSecretBytes(secret, true);
  if (!key.ok) throw new Error(`Invalid Lotus key: ${key.error.code}`);
  const point = publicFromPrivate(key.value);
  key.value.bytes.fill(0);
  if (!point.ok) throw new Error(`Invalid Lotus key: ${point.error.code}`);
  return Uint8Array.from(point.value.xOnly);
}

function keyhashDestination(chain: LotusChainDescriptor, xOnlyPublicKey: Uint8Array) {
  const template = lotusKeyhashTemplate(xOnlyPublicKey);
  return {
    address: encodeLotusKeyhashAddress(chain, lotusKeyhash(xOnlyPublicKey)),
    root: toHex(lotusBranchLeaf(chain, template.script)),
    template,
  };
}

function holderWalletDestination(chain: LotusChainDescriptor, xOnlyPublicKey: Uint8Array) {
  const template = lotusHolderWalletTemplate(xOnlyPublicKey);
  return {
    root: toHex(lotusBranchLeaf(chain, template.script)),
    template,
  };
}

/** The type-1 keyhash address, branch root and spend template of an x-only key. */
export function lotusKeyhashDestination(network: LotusNetwork, xOnlyPublicKey: Uint8Array) {
  return keyhashDestination(lotusChain(network), xOnlyPublicKey);
}

/** One coin the wallet spends, with the key that owns it (its type-1 program is the coin's only branch). */
export interface KeyhashSpend {
  readonly txid: string;
  readonly outIdx: number;
  readonly value: bigint;
  /** Optional 32-byte lowercase hex native tokenId when spending a token UTXO. */
  readonly tokenId?: string;
  /** Optional 32-byte lowercase hex state root when spending a state-stamped ordinary UTXO (`flags & 4 != 0`). */
  readonly stateRoot?: string;
  /** Spend template for this coin (`"keyhash"` default, or `"holder-wallet"` for `HolderWallet<owner>`). */
  readonly spendTemplate?: "keyhash" | "holder-wallet";
  /** 32-byte secp256k1 secret. */
  readonly secret: Uint8Array;
}

export interface SignedNativeTransaction {
  readonly txid: string;
  readonly txhash: string;
  readonly raw: string;
  readonly size: number;
}

const ANY_KEYHASH_TEMPLATE = lotusKeyhashTemplate(new Uint8Array(32));

/** Exact signed size of an ordinary keyhash payment, known before signing (FULL signatures). */
export function keyhashPaymentSize(inputCount: number, outputCount: number): number {
  return lotusTemplatePaymentSize(ANY_KEYHASH_TEMPLATE, inputCount, outputCount);
}

const ZERO_TOKEN_HEX = "00".repeat(32);

function parseTokenIdHex(tokenId: string): Uint8Array {
  const bytes = fromHex(tokenId, 32);
  if (tokenId === ZERO_TOKEN_HEX) {
    throw new Error("Lotus tokenId must be non-zero");
  }
  return bytes;
}

const oneBranch = (
  value: bigint,
  root: string,
  tokenId?: string,
  stateRoot?: string
): LotusOutput => ({
  value,
  ...(tokenId ? { tokenId: parseTokenIdHex(tokenId) } : {}),
  ...(stateRoot ? { stateRoot: fromHex(stateRoot, 32) } : {}),
  branches: [fromHex(root, 32)],
  paths: [[0]],
});

const DUMMY_SPENDABLE_OUTPUT_SIZE = encodeLotusOutput({
  value: 0n,
  branches: [new Uint8Array(32)],
  paths: [[0]],
}).length;

/** Convert a wallet-level output spec into nakamoto's `LotusOutput`. */
export function toLotusOutput(spec: LotusOutputSpec): LotusOutput {
  if (spec.kind === "burn") {
    if (spec.branches.length === 0 || spec.branches.length > LOTUS_MAX_OUTPUT_BRANCHES) {
      throw new Error(`Lotus IS_BURN output requires 1..${LOTUS_MAX_OUTPUT_BRANCHES} branch commitments`);
    }
    return {
      value: spec.value,
      ...(spec.tokenId ? { tokenId: parseTokenIdHex(spec.tokenId) } : {}),
      burn: true,
      branches: spec.branches.map((branch) => fromHex(branch, 32)),
      paths: [],
    };
  }
  return oneBranch(spec.value, spec.root, spec.tokenId);
}

/**
 * Exact signed byte size of a Lotus v7 transaction spending `inputCount` type-1 keyhash coins
 * into arbitrary native outputs (spendable outputs and/or `IS_BURN` commitment outputs).
 */
export function keyhashTransactionSize(
  inputCount: number,
  outputs: readonly LotusOutputSpec[],
  chain?: LotusChainDescriptor
): number {
  const baseWithOneSpendable = keyhashPaymentSize(inputCount, 1);
  const outputsBytes = keyhashFeeOutputs(outputs, chain).reduce((sum, output) => sum + output.bytes, 0);
  return baseWithOneSpendable - DUMMY_SPENDABLE_OUTPUT_SIZE + outputsBytes;
}

/** The planned outputs as the fee model reads them: serialized length, burn and token flags. */
export function keyhashFeeOutputs(
  outputs: readonly LotusOutputSpec[],
  chain?: LotusChainDescriptor
): KeyhashFeeOutput[] {
  return outputs.map((spec) => {
    const output = toLotusOutput(spec);
    return {
      bytes: (chain ? encodeLotusOutputForChain(chain, output) : encodeLotusOutput(output)).length,
      ...(spec.kind === "burn" ? { burn: true } : {}),
      ...(spec.tokenId ? { token: true } : {}),
    };
  });
}

/**
 * The fee for spending the chosen keyhash coins into these outputs at the published rates.
 */
export function keyhashTransactionFee(
  coins: readonly { readonly tokenId?: string }[],
  outputs: readonly LotusOutputSpec[],
  rate: FeeParameters,
  chain?: LotusChainDescriptor
): bigint {
  return keyhashPaymentFee(
    coins.length,
    keyhashFeeOutputs(outputs, chain),
    rate
  );
}

interface KeyhashTransactionParams {
  readonly inputs: readonly KeyhashSpend[];
  readonly outputs: readonly LotusOutputSpec[];
}

function signTransaction(
  chain: LotusChainDescriptor,
  params: KeyhashTransactionParams
): SignedNativeTransaction {
  if (params.inputs.length === 0 || params.outputs.length === 0) {
    throw new Error("A transaction needs an input and an output");
  }
  const nativeIn = params.inputs.reduce((sum, input) => sum + (input.tokenId ? 0n : input.value), 0n);
  const nativeOut = params.outputs.reduce((sum, output) => sum + (output.tokenId ? 0n : output.value), 0n);
  if (nativeOut > nativeIn) throw new Error("Outputs exceed inputs");
  const tokenIn = new Map<string, bigint>();
  const tokenOut = new Map<string, bigint>();
  for (const input of params.inputs) {
    if (input.tokenId) {
      tokenIn.set(input.tokenId, (tokenIn.get(input.tokenId) ?? 0n) + input.value);
    }
  }
  for (const output of params.outputs) {
    if (output.tokenId) {
      tokenOut.set(output.tokenId, (tokenOut.get(output.tokenId) ?? 0n) + output.value);
    }
  }
  for (const [tokenId, outVal] of tokenOut) {
    if (outVal > (tokenIn.get(tokenId) ?? 0n)) {
      throw new Error(`Token outputs exceed inputs for ${tokenId}`);
    }
  }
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
      const destination =
        spend.spendTemplate === "holder-wallet"
          ? holderWalletDestination(chain, signer.value.publicKey)
          : keyhashDestination(chain, signer.value.publicKey);
      return {
        prevTxid: fromHex(spend.txid, 32),
        prevIndex: spend.outIdx,
        coin: oneBranch(spend.value, destination.root, spend.tokenId, spend.stateRoot),
        template: destination.template,
        signer: signer.value,
      };
    });
    const signed = signLotusTransaction({
      chain,
      inputs,
      outputs: encodedOutputs,
    });
    const holderWalletCount = params.inputs.filter(
      (spend) => spend.spendTemplate === "holder-wallet"
    ).length;
    const expectedSize =
      keyhashTransactionSize(inputs.length, params.outputs, chain) -
      holderWalletCount * HOLDER_WALLET_WITNESS_DELTA_BYTES;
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
  params: KeyhashTransactionParams & { readonly network: LotusNetwork }
): SignedNativeTransaction {
  return signTransaction(lotusChain(params.network), params);
}

export function signKeyhashPayment(params: {
  readonly network: LotusNetwork;
  readonly inputs: readonly KeyhashSpend[];
  readonly outputs: readonly NativeOutput[];
}): SignedNativeTransaction {
  return signTransaction(lotusChain(params.network), params);
}

export function lotusPaymentCodec(network: LotusNetwork) {
  return bindLotusPaymentCodec(lotusChain(network));
}

export function bindLotusPaymentCodec(chain: LotusChainDescriptor) {
  return {
    addressRoot: (address: string) => addressRoot(chain, address),
    parseRecipient: (address: string) => parseRecipientForChain(chain, address),
    keyhashDestination: (publicKey: Uint8Array) => keyhashDestination(chain, publicKey),
    holderWalletDestination: (publicKey: Uint8Array) => holderWalletDestination(chain, publicKey),
    signPayment: (payment: {
      readonly inputs: readonly KeyhashSpend[];
      readonly outputs: readonly NativeOutput[];
    }) => signTransaction(chain, payment),
    signTransaction: (tx: KeyhashTransactionParams) => signTransaction(chain, tx),
  };
}
