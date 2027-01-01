/**
 * The Lotus wallet: a keyring plus a flat coin list, spending with native v7 transactions
 * and supporting end-to-end Lotus type-2 payment codes (receive, send, recovery, and spend).
 *
 * Who owns which fact:
 * - Chronik supplies confirmed and unconfirmed outputs and pending spends on every sync.
 *   The wallet rebuilds its available coins from those observations.
 * - The store owns what the chain cannot say: the next receive and change indices, every send
 *   this wallet signed (exact bytes and the coins it claims) until that send is mined, the
 *   coins known spent by a mined send, what each pending or mined send paid for History, and
 *   public payment-code derivation metadata (never private keys).
 */
import { lotusMainnetDescriptor } from "./mainnet-chain.js";
import {
  UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
  lotusHolderWalletProgram,
  chooseTokenCoins,
  rulesReplacedBy,
} from "./transfer-rules.js";
import {
  deriveSlip13Identity,
  normalizeOrigin,
  sanitizeVerifiedTokenMetadata,
  type VerifiedTokenMetadata,
} from "@givelotus/browser-connect/wallet";
import { schnorr, secp256k1 } from "@noble/curves/secp256k1";
import { p256 } from "@noble/curves/p256";
import { ed25519 } from "@noble/curves/ed25519";
import { blake3 } from "@noble/hashes/blake3";
import {
  LOTUS_ACCOUNT_PATH,
  dustMargin,
  type FeeParameters,
  LotusFeeChangedError,
  LotusFeeRateUnavailableError,
  LotusInsufficientFundsError,
  planCoinRenewal,
  type CoinLifespan,
  type CoinRenewalPlan,
} from "@givelotus/lotus-wallet";
import {
  deriveHdPath,
  deriveHdPrivate,
  hdPrivateFromSeed,
  type HdPrivateNode,
} from "@givelotus/nakamoto";
import {
  createLotusPaymentCodeOutputs,
  deriveLotusPaymentCodeKeys,
  encodeLotusPaymentCodeAddress,
  fetchLotusPaymentCodeRecovery,
  LOTUS_MAX_INPUTS,
  LOTUS_MAX_MONEY,
  LOTUS_RESET_COMMITMENTS,
  LOTUS_SIGNING_PROFILES,
  lotusKeyhash,
  lotusKeyhashProgram,
  lotusMoneyRange,
  normalizeLotusCoinStatus,
  recoverLotusPaymentCodeSpendKey,
  type LotusPaymentCode,
  type LotusChainDescriptor,
} from "@givelotus/nakamoto/lotus";
import type {
  ChainWalletMetadata,
  FeeEstimate,
  HistoryPage,
  HistoryQueryOptions,
  LotusSendRequest,
  LotusSendResult,
  LotusWalletAdapter,
  ReceiveAddressOptions,
  ReceiveAddressResult,
  UtxoEntry,
  WalletBalance,
  WalletHistoryItem,
} from "@givelotus/wallet-core";
import { hexToBytes, randomBytes } from "@noble/hashes/utils";

import {
  type ChainAddress,
  type ChainTransaction,
  NativeFeeExceededError,
  NativeTransactionRefusedError,
  NativeTransactionSubmissionError,
  type NativeTransferRecord,
  type NativeWalletHandle,
  nativeTransactionAttemptKey,
  runNativeTransactionExclusive,
} from "./chain-types";
import { recordWalletFailure } from "./wallet-failure";
import { anySignal } from "../any-signal.js";
import { readAgain } from "../read-again.js";
import {
  chronikLotusIndexer,
  LotusBroadcastRefused,
  LotusSnapshotExpired,
  type LotusBranchCoin,
  type LotusCoinStatus,
  type LotusCoinReader,
  type LotusFeeRate,
  type LotusIndexer,
  type LotusPendingStatus,
} from "./chronik";
import {
  bindLotusPaymentCodec,
  fromHex,
  keyhashTransactionFee,
  lotusChain,
  lotusTestnetDescriptor,
  LotusUnsupportedNetworkError,
  lotusXOnlyKey,
  toHex,
  type LotusOutputSpec,
  type LotusNetwork,
} from "./network";

export {
  LOTUS_ACCOUNT_PATH,
  LotusFeeChangedError,
  LotusFeeRateUnavailableError,
  LotusInsufficientFundsError,
};

/**
 * Contract signature schemes supported natively by `LotusWallet` using existing
 * installed dependencies (`@noble/curves` + `@noble/hashes`).
 * ML-DSA (FIPS 204) and SHRINCS (BIP-363) are intentionally NOT included and
 * fail closed when requested for wallet signing.
 */
export const NATIVE_CONTRACT_SIGNATURE_SCHEMES = Object.freeze([
  "bip340-signature",
  "secp256k1-ecdsa-signature",
  "p256-signature",
  "ed25519-signature",
] as const);

export type LotusContractSignatureScheme =
  (typeof NATIVE_CONTRACT_SIGNATURE_SCHEMES)[number];

export interface LotusReadCoinOutput {
  readonly value: bigint;
  readonly branches: readonly string[];
  readonly paths: readonly (readonly number[])[];
  readonly tokenId?: string;
  readonly stateRoot?: string;
  readonly burn?: boolean;
}

const utf8Encoder = new TextEncoder();

function isNativeContractSignatureScheme(
  scheme: string
): scheme is LotusContractSignatureScheme {
  return (NATIVE_CONTRACT_SIGNATURE_SCHEMES as readonly string[]).includes(scheme);
}

function schemePublicKeyLength(scheme: LotusContractSignatureScheme): number {
  return scheme === "p256-signature" || scheme === "secp256k1-ecdsa-signature" ? 33 : 32;
}

function deriveDomainSecret(
  domain: string,
  baseSecret: Uint8Array,
  isValid?: (candidate: Uint8Array) => boolean
): Uint8Array {
  const tag = utf8Encoder.encode(`Lotus/wallet/scheme-key/v1\0${domain}\0`);
  const input = new Uint8Array(tag.length + baseSecret.length + 1);
  input.set(tag, 0);
  input.set(baseSecret, tag.length);
  try {
    for (let counter = 0; counter < 256; counter++) {
      input[tag.length + baseSecret.length] = counter;
      const candidate = blake3(input);
      if (!isValid || isValid(candidate)) {
        return candidate;
      }
      candidate.fill(0);
    }
    throw new Error(`Failed to derive valid signing key for ${domain}`);
  } finally {
    input.fill(0);
  }
}

function deriveSchemeSecret(
  scheme: LotusContractSignatureScheme,
  baseSecret: Uint8Array
): Uint8Array {
  switch (scheme) {
    case "bip340-signature":
      return Uint8Array.from(baseSecret);
    case "secp256k1-ecdsa-signature":
      return deriveDomainSecret("secp256k1-ecdsa", baseSecret, (k) =>
        secp256k1.utils.isValidPrivateKey(k)
      );
    case "p256-signature":
      return deriveDomainSecret("p256", baseSecret, (k) =>
        p256.utils.isValidPrivateKey(k)
      );
    case "ed25519-signature":
      return deriveDomainSecret("ed25519", baseSecret);
  }
}

function deriveSchemePublicKey(
  scheme: LotusContractSignatureScheme,
  schemeSecret: Uint8Array
): Uint8Array {
  switch (scheme) {
    case "bip340-signature":
      return lotusXOnlyKey(schemeSecret);
    case "secp256k1-ecdsa-signature":
      return secp256k1.getPublicKey(schemeSecret, true);
    case "p256-signature":
      return p256.getPublicKey(schemeSecret, true);
    case "ed25519-signature":
      return ed25519.getPublicKey(schemeSecret);
  }
}

function signDigestWithSchemeSecret(
  scheme: LotusContractSignatureScheme,
  digest: Uint8Array,
  schemeSecret: Uint8Array
): Uint8Array {
  switch (scheme) {
    case "bip340-signature":
      return schnorr.sign(digest, schemeSecret, randomBytes(32));
    case "secp256k1-ecdsa-signature":
      return secp256k1
        .sign(digest, schemeSecret, { lowS: true, prehash: false })
        .toCompactRawBytes();
    case "p256-signature":
      return p256
        .sign(digest, schemeSecret, { lowS: true, prehash: false })
        .toCompactRawBytes();
    case "ed25519-signature":
      return ed25519.sign(digest, schemeSecret);
  }
}
/** A reviewed fee is still paid as reviewed while it is at most this many times what the node asks. */
const REVIEWED_FEE_MAX_MULTIPLE = 10n;
const ADDRESS_GAP = 20;
const DISCOVERY_BATCH_SIZE = 6;
const UTXO_SCAN_CONCURRENCY = 16;
const SNAPSHOT_READ_ATTEMPTS = 4;
const SNAPSHOT_RETRY_DELAYS_MS = [250, 375, 500] as const;
const SNAPSHOT_OPEN_TIMEOUT_MS = 12_000;
const TIMESTAMP_FETCH_CONCURRENCY = 8;
/** A coinbase output may be spent by a block this many above its own (`nSpendHeight - height >= 100`). */
export const LOTUS_COINBASE_MATURITY = 100;

/** Resolve a chain identifier to a supported Lotus network, or refuse explicitly. */
export function lotusNetworkOf(chainIdentifier: string): LotusNetwork {
  if (chainIdentifier === "lotus-v2-regtest" || chainIdentifier === "lotus-regtest") {
    return "regtest";
  }
  if (chainIdentifier === "lotus-v2-testnet" || chainIdentifier === "lotus-testnet") {
    return "testnet";
  }
  throw new LotusUnsupportedNetworkError(chainIdentifier);
}

export interface LotusWalletStore {
  load(): string | undefined;
  /** Must not return before the text is durable. */
  save(serialized: string): void;
  /** The record of another wallet on the same chain in the same storage. */
  peer?(firstAddress: string): LotusWalletStore;
}

export function memoryLotusWalletStore(): LotusWalletStore {
  let value: string | undefined;
  return { load: () => value, save: (text) => void (value = text) };
}

/** The development reset for a Lotus wallet record this code cannot use. */
export const LOTUS_STORE_RESET =
  "reset this development wallet: remove the browser's frank:lotus-v2-wallet:* local storage keys (each regtest run is a new chain; nothing on it outlives the run)";

/** The wallet's record for one chain, one checkpoint block, and one account. */
export function lotusStoreKey(params: {
  chainIdentifier: string;
  checkpointHash: string;
  firstAddress: string;
}): string {
  return `frank:lotus-v2-wallet:v2:${params.chainIdentifier}:${params.checkpointHash}:${params.firstAddress}`;
}

/**
 * Browser storage. Throws where there is none, so a send is never recorded only in memory. A
 * stage 1-2 record of this account (`frank:lotus-v2-wallet:v1:<chain>:<first address>`) is
 * refused with the reset, never silently left behind: it may hold a send not yet mined.
 */
export function browserLotusWalletStore(params: {
  chainIdentifier: string;
  checkpointHash: string;
  firstAddress: string;
}): LotusWalletStore {
  const storage = () => {
    const host = globalThis as {
      localStorage?: { getItem(k: string): string | null; setItem(k: string, v: string): void };
    };
    if (!host.localStorage) throw new Error("Lotus wallet storage is unavailable");
    return host.localStorage;
  };
  const name = lotusStoreKey(params);
  const retired = `frank:lotus-v2-wallet:v1:${params.chainIdentifier}:${params.firstAddress}`;
  return {
    load: () => {
      if (storage().getItem(retired) !== null)
        throw new Error(`Unsupported Lotus wallet record ${retired}; ${LOTUS_STORE_RESET}`);
      return storage().getItem(name) ?? undefined;
    },
    save: (text) => storage().setItem(name, text),
    peer: (firstAddress) => browserLotusWalletStore({ ...params, firstAddress }),
  };
}

interface Outpoint {
  readonly txid: string;
  readonly outIdx: number;
}

interface PendingSend {
  readonly txid: string;
  readonly raw: string;
  readonly inputs: readonly Outpoint[];
  /** Since when a swap lock waits for its swap to be saved. It goes to no node before that. */
  readonly unsavedSince?: number;
  /** First addresses of every wallet that recorded this send, when several wallets paid it. */
  readonly wallets?: readonly string[];
}

/** A send seen mined, kept with its bytes while a reorg can still take it back. */
interface MinedSend extends PendingSend {
  readonly minedAt: number;
  /** Tip of the index that saw it mined. An index below that is behind; it proves no reorg. */
  readonly tip?: number;
}

/** Far longer than any reorg. Later only the inputs stay on record. */
const MINED_SEND_KEPT_MS = 6 * 60 * 60 * 1000;

/** What one send paid, for History. Kept after it is mined; removed if it never went out. */
interface SendRecord {
  readonly txid: string;
  readonly recipient: string;
  /** Atoms, decimal. */
  readonly value: string;
  /** Atoms, decimal. */
  readonly fee: string;
  readonly recordedAt: number;
  /** Present when the wallet spent its own ageing coins back to itself; `value` is what it kept. */
  readonly purpose?: "coin-renewal";
}

/** Public, locally recognized payment-code derivation target; never contains private keys. */
interface StoredPaymentCodeTarget {
  readonly notificationOutpoint: string;
  readonly ephemeralPublicKeyHex: string;
  readonly destinationRoot: string;
  readonly destinationAddress: string;
}

interface StoredState {
  readonly version: 2;
  readonly chainIdentifier: string;
  /** The chain run this record belongs to: its operator checkpoint block. */
  readonly checkpoint: { readonly height: number; readonly hash: string };
  readonly receiveIndex: number;
  readonly changeIndex: number;
  /** Signed sends not yet seen mined. Their inputs are claimed. */
  readonly pending: readonly PendingSend[];
  /** Inputs of mined sends: not selectable until an index lists them as unspent (`recallMined`). */
  readonly consumedInputs: readonly Outpoint[];
  /** The last mined sends. One whose inputs are unspent again returns to `pending`. */
  readonly mined?: readonly MinedSend[];
  /** Every send this wallet signed that is pending or mined, oldest first. */
  readonly sends: readonly SendRecord[];
  /** Public, locally recognized payment-code derivation targets; never contains private keys. */
  readonly paymentCodeTargets?: readonly StoredPaymentCodeTarget[];
  readonly activePaymentCodeNotifications?: readonly string[];
  readonly paymentCodeSnapshot?: string;
  /** Signed-in origins whose SLIP-13 identity key addresses (HolderWallet & keyhash) are watched. */
  readonly watchedOrigins?: readonly string[];
}

const outpointKey = (o: Outpoint) => `${o.txid}:${o.outIdx}`;

const validSend = (send: PendingSend) =>
  /^[0-9a-f]{64}$/.test(send.txid) &&
  typeof send.raw === "string" &&
  Array.isArray(send.inputs) &&
  send.inputs.every(validOutpoint) &&
  (send.wallets === undefined ||
    (Array.isArray(send.wallets) && send.wallets.every((w: unknown) => typeof w === "string")));

function validOutpoint(o: unknown): o is Outpoint {
  const v = o as Outpoint;
  return (
    typeof v === "object" &&
    v !== null &&
    typeof v.txid === "string" &&
    /^[0-9a-f]{64}$/.test(v.txid) &&
    Number.isInteger(v.outIdx) &&
    v.outIdx >= 0
  );
}

function parseState(
  text: string | undefined,
  chainIdentifier: string,
  checkpoint: { readonly height: number; readonly hash: string }
): StoredState {
  if (text === undefined)
    return {
      version: 2,
      chainIdentifier,
      checkpoint: { height: checkpoint.height, hash: checkpoint.hash },
      receiveIndex: 0,
      changeIndex: 0,
      pending: [],
      consumedInputs: [],
      sends: [],
      paymentCodeTargets: [],
      activePaymentCodeNotifications: [],
      watchedOrigins: [],
    };
  const state = JSON.parse(text) as StoredState;
  if (
    state.version !== 2 ||
    typeof state.checkpoint !== "object" ||
    state.checkpoint === null ||
    !Number.isSafeInteger(state.checkpoint.height) ||
    typeof state.checkpoint.hash !== "string" ||
    !Number.isSafeInteger(state.receiveIndex) ||
    state.receiveIndex < 0 ||
    !Number.isSafeInteger(state.changeIndex) ||
    state.changeIndex < 0 ||
    !Array.isArray(state.pending) ||
    !state.pending.every(validSend) ||
    (state.mined !== undefined &&
      (!Array.isArray(state.mined) ||
        !state.mined.every(
          (send) =>
            validSend(send) &&
            Number.isSafeInteger(send.minedAt) &&
            (send.tip === undefined || Number.isSafeInteger(send.tip))
        ))) ||
    !Array.isArray(state.consumedInputs) ||
    !state.consumedInputs.every(validOutpoint) ||
    !Array.isArray(state.sends) ||
    !state.sends.every(
      (send) =>
        /^[0-9a-f]{64}$/.test(send.txid) &&
        typeof send.recipient === "string" &&
        /^[0-9]+$/.test(send.value) &&
        /^[0-9]+$/.test(send.fee) &&
        Number.isSafeInteger(send.recordedAt) &&
        (send.purpose === undefined || send.purpose === "coin-renewal")
    ) ||
    (state.paymentCodeTargets !== undefined &&
      (!Array.isArray(state.paymentCodeTargets) ||
        !state.paymentCodeTargets.every(
          (target) =>
            typeof target.notificationOutpoint === "string" &&
            /^[0-9a-f]{64}:[0-9]+$/.test(target.notificationOutpoint) &&
            typeof target.ephemeralPublicKeyHex === "string" &&
            /^[0-9a-f]{64}$/.test(target.ephemeralPublicKeyHex) &&
            typeof target.destinationRoot === "string" &&
            /^[0-9a-f]{64}$/.test(target.destinationRoot) &&
            typeof target.destinationAddress === "string"
        ))) ||
    (state.activePaymentCodeNotifications !== undefined &&
      (!Array.isArray(state.activePaymentCodeNotifications) ||
        !state.activePaymentCodeNotifications.every(
          (value) => typeof value === "string" && /^[0-9a-f]{64}:[0-9]+$/.test(value)
        ))) ||
    (state.paymentCodeSnapshot !== undefined && typeof state.paymentCodeSnapshot !== "string") ||
    (state.watchedOrigins !== undefined &&
      (!Array.isArray(state.watchedOrigins) ||
        !state.watchedOrigins.every((value) => typeof value === "string" && value.length > 0)))
  )
    throw new Error(`Unsupported Lotus wallet record; ${LOTUS_STORE_RESET}`);
  if (state.chainIdentifier !== chainIdentifier)
    throw new Error("Stored Lotus wallet record belongs to another chain");
  if (state.checkpoint.height !== checkpoint.height || state.checkpoint.hash !== checkpoint.hash)
    throw new Error(
      `Stored Lotus wallet record belongs to another regtest run (checkpoint ${state.checkpoint.height}:${state.checkpoint.hash}); ${LOTUS_STORE_RESET}`
    );
  return {
    ...state,
    paymentCodeTargets: state.paymentCodeTargets ?? [],
    activePaymentCodeNotifications: state.activePaymentCodeNotifications ?? [],
    watchedOrigins: state.watchedOrigins ?? [],
  };
}

/** One spendable coin with either its HD key or public payment-code derivation metadata. */
export interface LotusCoin {
  readonly txid: string;
  readonly outIdx: number;
  readonly value: bigint;
  /** Present (64 lowercase hex) for spendable native LRC-20 token UTXOs. */
  readonly tokenId?: string;
  /** Present (64 lowercase hex) when a token coin follows the token-output rule `[R, owner]` / `[[0, 1]]`. */
  readonly transferRulesRoot?: string;
  /** Present (64 lowercase hex) when an ordinary wallet coin carries a state root (`flags & 4 != 0`). */
  readonly stateRoot?: string;
  /** Omitted for confirmed coins from older readers. */
  readonly txStatus?: LotusCoinStatus;
  /**
   * The height from which anyone may spend this coin, from the node's record of it. Absent
   * only when the node publishes no expiry.
   */
  readonly expiryHeight?: number;
  readonly origin: "receive" | "change" | "payment-code" | "origin-identity";
  /** `pending` while a recorded send of this wallet claims it. */
  readonly state: "unspent" | "pending";
  /** The HD key that spends it (present for `receive`/`change`; omitted for `payment-code` / `origin-identity`). */
  readonly secret?: Uint8Array;
  /** Public metadata used to derive a payment-code spend key just in time for signing. */
  readonly paymentCodeMeta?: {
    readonly ephemeralPublicKeyHex: string;
    readonly destinationRoot: string;
  };
  /** Origin string used to derive the SLIP-13 identity key just in time for signing (`origin-identity`). */
  readonly identityOrigin?: string;
  /** Spend template for `origin-identity` coins (`"holder-wallet"` for `HolderWallet<owner>`, `"keyhash"` for P2KH). */
  readonly spendTemplate?: "keyhash" | "holder-wallet";
}

type ObservedTransfer = NativeTransferRecord & { readonly txStatus?: LotusCoinStatus };

/** The label History gives a renewal in place of a recipient. */
export const COIN_RENEWAL_RECIPIENT = "coin-renewal";
/** The recorded recipient of the lock of a cross-chain swap starts with this. */
const SWAP_LOCK_LABEL = "htlc:";
/** Far longer than it takes to save a swap. After that the browser ended in between. */
const SWAP_SAVE_MS = 60_000;
/** A renewal is planned again this many times when the node refuses it for its fee. */
const RENEWAL_FEE_ATTEMPTS = 3;

/** What {@link LotusWallet.renewCoins} did, and what is left for the user to know. */
export interface CoinRenewalOutcome {
  /** `undefined` when the node publishes no coin lifespan; nothing can be planned then. */
  readonly lifespan: CoinLifespan | undefined;
  /** Renewals accepted by the network in this call. */
  readonly renewed: readonly {
    readonly txid: string;
    /** Atoms kept, in one new coin. */
    readonly value: bigint;
    readonly fee: bigint;
    readonly coins: number;
    /** Blocks the new coin lives from the block that confirms it. */
    readonly lifeBlocks: number;
    readonly lifeSeconds: number;
    /** True when a coin renewed here was close to or past its expiry height. */
    readonly atRisk: boolean;
  }[];
  /** Atoms of coins that need renewing and could not be renewed in this call. */
  readonly failed: bigint;
  /** Coins too small to be worth renewing: their total and when the first can be taken. */
  readonly tooSmall: { readonly value: bigint; readonly coins: number; readonly secondsLeft: number } | undefined;
  /** Token coins that need renewing; the wallet never renews those itself. */
  readonly tokens: { readonly coins: number; readonly secondsLeft: number } | undefined;
  /** Seconds until the next coin that is safe today needs renewing; for a locked-wallet prompt. */
  readonly nextRenewalSeconds: number | undefined;
  /** Seconds until the first coin still held can be taken by someone else. */
  readonly earliestExpirySeconds: number | undefined;
}

export interface LotusSendPlan {
  readonly inputs: readonly LotusCoin[];
  readonly fee: bigint;
  /** Absent when the remainder is below dust; it then goes to the fee. */
  readonly change?: bigint;
  /** Per-token change amounts (lowercase 64-hex tokenId -> positive change atoms). */
  readonly tokenChanges?: Readonly<Record<string, bigint>>;
}

const DUMMY_CHANGE_OUTPUT: LotusOutputSpec = {
  kind: "spendable",
  value: 0n,
  root: "00".repeat(32),
};

export const ZERO_BURN_COMMITMENT = "00".repeat(32);
/** Universal BranchRoot of StandardTransferRules (zero-parameter, zero-freeze, zero-tax). */
export { UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT };
const HEX32_RE = /^[0-9a-fA-F]{64}$/;
const ZERO_TOKEN_HEX = "00".repeat(32);

function normalizeTokenIdHex(tokenId: string): string {
  if (typeof tokenId !== "string" || !HEX32_RE.test(tokenId)) {
    throw new RangeError("Token ID must be a 64-character hex string");
  }
  const normalized = tokenId.toLowerCase();
  if (normalized === ZERO_BURN_COMMITMENT) {
    throw new RangeError("Token ID must be non-zero");
  }
  return normalized;
}

function normalizeCommitmentHex(commitmentHex?: string): string {
  if (commitmentHex === undefined) return ZERO_BURN_COMMITMENT;
  if (typeof commitmentHex !== "string" || !HEX32_RE.test(commitmentHex)) {
    throw new RangeError("Burn commitmentHex must be a 64-character hex string");
  }
  return commitmentHex.toLowerCase();
}

/**
 * The fee a candidate pays. It is the fee the node asks for that exact transaction at `rate`,
 * unless the user reviewed a fee that still covers it: then the reviewed fee is paid, so a rate
 * that eased between review and signing does not send the user back to review.
 */
function candidateFee(required: bigint, reviewedFee?: bigint): bigint {
  return reviewedFee !== undefined &&
    reviewedFee >= required &&
    reviewedFee <= required * REVIEWED_FEE_MAX_MULTIPLE
    ? reviewedFee
    : required;
}

function insufficientFunds(amount: bigint, fee: bigint, available: bigint): Error {
  return recordWalletFailure(new LotusInsufficientFundsError(amount, fee, available), {
    diagnosis: "insufficient-funds",
  });
}

const largestCoinFirst = (a: LotusCoin, b: LotusCoin) => (a.value === b.value ? 0 : a.value > b.value ? -1 : 1);

function coinCandidates(coins: readonly LotusCoin[], tokenId?: string): LotusCoin[] {
  return coins
    .filter(
      (coin) =>
        coin.state === "unspent" &&
        (coin.tokenId || undefined) === tokenId &&
        !coin.transferRulesRoot &&
        lotusMoneyRange(coin.value)
    )
    .sort(largestCoinFirst);
}

/** Both Send and Send Max price the same bounded candidate sets. */
function* paymentInputSets(
  candidates: readonly LotusCoin[],
  inputLimit: number
): Generator<{ readonly inputs: readonly LotusCoin[]; readonly total: bigint }> {
  function* select(order: readonly LotusCoin[]) {
    const inputs: LotusCoin[] = [];
    let total = 0n;
    for (const coin of order) {
      if (inputs.length === inputLimit) break;
      if (total + coin.value > LOTUS_MAX_MONEY) continue;
      inputs.push(coin);
      total += coin.value;
      yield { inputs, total };
    }
  }
  yield* select(candidates);
  // Taking a large coin first can leave too little room for other coins.
  const largestTotal = candidates.slice(0, inputLimit).reduce((sum, coin) => sum + coin.value, 0n);
  if (largestTotal > LOTUS_MAX_MONEY) {
    yield* select([...candidates].sort((a, b) => largestCoinFirst(b, a)));
  }
}

/**
 * Largest coins first until arbitrary outputs (native XPI, native tokens, and/or IS_BURN) and
 * fee are covered. `rate` is the node's published fee rate in atoms per 1,000 cost units; each
 * candidate is priced at the fee the node asks for it, token burn included.
 */
export function planLotusOutputs(
  coins: readonly LotusCoin[],
  outputs: readonly LotusOutputSpec[],
  rate: FeeParameters,
  reviewedFee?: bigint,
  chain?: LotusChainDescriptor
): LotusSendPlan {
  if (outputs.length === 0) throw new RangeError("At least one output is required");
  let nativeTarget = 0n;
  const tokenTargets = new Map<string, bigint>();
  const minimumOutput = rate.dustLimitAtoms + dustMargin(rate.dustLimitAtoms);
  for (const output of outputs) {
    if (output.value < 0n) throw new RangeError("Output value must not be negative");
    if (output.tokenId) {
      const tokenId = normalizeTokenIdHex(output.tokenId);
      if (output.kind !== "burn" && output.value <= 0n) {
        throw new RangeError("Token output value must be greater than zero");
      }
      tokenTargets.set(tokenId, (tokenTargets.get(tokenId) ?? 0n) + output.value);
    } else {
      if (output.kind !== "burn" && output.value < minimumOutput) {
        throw new RangeError(`Amount is below the current minimum payment`);
      }
      nativeTarget += output.value;
    }
  }
  if (nativeTarget > LOTUS_MAX_MONEY || [...tokenTargets.values()].some((total) => total > LOTUS_MAX_MONEY)) {
    throw new RangeError("Amount exceeds the Lotus payment limit.");
  }

  const tokenInputs: LotusCoin[] = [];
  const tokenChanges: Record<string, bigint> = {};
  const dummyTokenChangeOutputs: LotusOutputSpec[] = [];
  for (const [tokenId, needed] of tokenTargets) {
    if (needed === 0n) continue;
    // Leave at least one native input for the network fee.
    const maxTokenInputs = LOTUS_MAX_INPUTS - tokenInputs.length - 1;
    let tokenTotal = 0n;
    for (const { inputs, total } of paymentInputSets(coinCandidates(coins, tokenId), maxTokenInputs)) {
      if (total < needed) continue;
      tokenInputs.push(...inputs);
      tokenTotal = total;
      break;
    }
    if (tokenTotal < needed) {
      throw recordWalletFailure(new Error(`Insufficient token balance for ${tokenId}`), {
        diagnosis: "insufficient-funds",
      });
    }
    if (tokenTotal > needed) {
      tokenChanges[tokenId] = tokenTotal - needed;
      dummyTokenChangeOutputs.push({
        kind: "spendable",
        value: 0n,
        root: "00".repeat(32),
        tokenId,
      });
    }
  }

  const plannedOutputs: LotusOutputSpec[] = [...outputs, ...dummyTokenChangeOutputs];
  const hasTokenChanges = Object.keys(tokenChanges).length > 0;
  const candidates = coinCandidates(coins);
  const outputsWithChange = [...plannedOutputs, DUMMY_CHANGE_OUTPUT];
  let available = 0n;
  // Reported when the coins do not cover the payment: the fee of its smallest form.
  let feeWithout = keyhashTransactionFee(
    [...tokenInputs, ...(candidates.length > 0 ? candidates.slice(0, 1) : [{}])],
    plannedOutputs,
    rate,
    chain
  );
  for (const { inputs: nativeInputs, total } of paymentInputSets(candidates, LOTUS_MAX_INPUTS - tokenInputs.length)) {
    const allInputs = [...tokenInputs, ...nativeInputs];
    const feeWithChange = candidateFee(
      keyhashTransactionFee(allInputs, outputsWithChange, rate, chain),
      reviewedFee
    );
    if (total >= nativeTarget + feeWithChange + minimumOutput) {
      return {
        inputs: allInputs,
        fee: feeWithChange,
        change: total - nativeTarget - feeWithChange,
        ...(hasTokenChanges ? { tokenChanges } : {}),
      };
    }
    const required = keyhashTransactionFee(allInputs, plannedOutputs, rate, chain);
    if (total >= nativeTarget + required) {
      return {
        inputs: allInputs,
        fee: total - nativeTarget,
        ...(hasTokenChanges ? { tokenChanges } : {}),
      };
    }
    if (total >= available) {
      available = total;
      feeWithout = required;
    }
  }
  throw insufficientFunds(nativeTarget, feeWithout, available);
}

/**
 * Largest coins first until value and fee are covered. Only `unspent` native XPI coins are
 * considered. `rate` is the node's published fee rate in atoms per 1,000 cost units.
 */
export function planLotusSend(
  coins: readonly LotusCoin[],
  value: bigint,
  rate: FeeParameters,
  reviewedFee?: bigint
): LotusSendPlan {
  return planLotusOutputs(coins, [{ kind: "spendable", value, root: ZERO_BURN_COMMITMENT }], rate, reviewedFee);
}

/**
 * The most a wallet can send in one payment at `rate`, and the fee of that payment: the best
 * of the candidate sets Send can use, each priced as a payment with no change.
 * A coin worth less than the fee it adds is left out. `undefined` when no payment of
 * at least the network minimum is affordable.
 */
export function planLotusMax(
  coins: readonly LotusCoin[],
  rate: FeeParameters
): { readonly value: bigint; readonly fee: bigint } | undefined {
  const payment: LotusOutputSpec[] = [{ kind: "spendable", value: 0n, root: ZERO_BURN_COMMITMENT }];
  let best: { value: bigint; fee: bigint } | undefined;
  for (const { inputs, total } of paymentInputSets(coinCandidates(coins), LOTUS_MAX_INPUTS)) {
    const fee = keyhashTransactionFee(inputs, payment, rate);
    const value = total - fee;
    if (value >= rate.dustLimitAtoms + dustMargin(rate.dustLimitAtoms) && (best === undefined || value > best.value)) best = { value, fee };
  }
  return best;
}

interface LotusWalletAccess {
  /** The caller retains ownership of its wallet-domain root or BIP39 seed. */
  readonly seed: Uint8Array;
  readonly storeFor: (
    firstAddress: string,
    checkpoint: { readonly height: number; readonly hash: string }
  ) => LotusWalletStore;
}

interface LotusWalletNode {
  readonly indexer: LotusIndexer;
  readonly checkpoint: { readonly height: number; readonly hash: string };
}

export class LotusWallet implements NativeWalletHandle, LotusWalletAdapter {
  readonly family = "bitcoin" as const;
  readonly kind = "lotus" as const;
  readonly chainIdentifier: string;
  readonly networkId: string;
  private coinList: LotusCoin[] = [];
  private pendingPaymentCodeWatchRoots: readonly string[] = [];
  private coinSnapshotIdentity?: string;
  private unresolved: NativeTransactionSubmissionError | undefined;
  /** Sends this process is broadcasting right now; nobody else re-sends them meanwhile. */
  private readonly inFlight = new Set<string>();
  private discovered = false;
  private discoveredSnapshot?: string;
  private discoveryInFlight?: { result: Promise<void>; signal?: AbortSignal };
  private state: StoredState;
  private readonly paymentCodec: ReturnType<typeof bindLotusPaymentCodec>;
  private readonly paymentCode: LotusPaymentCode;
  private readonly paymentCodeScanSecret: Uint8Array;
  private readonly paymentCodeSpendSecret: Uint8Array;
  private readonly seedCopy: Uint8Array;
  private readonly watchedOriginSet = new Set<string>();
  private readonly branchNodeCache = new Map<0 | 1, HdPrivateNode>();
  private readonly destinationCache = new Map<
    string,
    { readonly root: string; readonly address: string }
  >();
  readonly network: LotusNetwork | "mainnet";

  private constructor(
    private readonly chain: LotusChainDescriptor,
    private readonly account: HdPrivateNode,
    private readonly indexer: LotusIndexer,
    private store: LotusWalletStore,
    private readonly checkpoint: { readonly height: number; readonly hash: string },
    paymentCodeKeys: {
      readonly code: LotusPaymentCode;
      readonly scanSecret: Uint8Array;
      readonly spendSecret: Uint8Array;
    },
    seedCopy: Uint8Array
  ) {
    this.chainIdentifier = chain.protocolId;
    this.networkId = chain.protocolId;
    // Never report one network as another: requests are matched against this.
    this.network =
      chain.network === "mainnet" || chain.network === "testnet" ? chain.network : "regtest";
    this.paymentCodec = bindLotusPaymentCodec(chain);
    this.paymentCode = paymentCodeKeys.code;
    this.paymentCodeScanSecret = paymentCodeKeys.scanSecret;
    this.paymentCodeSpendSecret = paymentCodeKeys.spendSecret;
    this.seedCopy = seedCopy;
    this.state = parseState(undefined, chain.protocolId, checkpoint);
  }

  static async create(
    params: LotusWalletAccess &
      LotusWalletNode & {
        readonly chainIdentifier: string;
      }
  ): Promise<LotusWallet> {
    return this.open(lotusChain(lotusNetworkOf(params.chainIdentifier)), params);
  }

  /** Open a local regtest wallet using pins and a commitment capability supplied by the caller. */
  static async createForPinnedRegtest(
    params: LotusWalletAccess & {
      readonly chronikUrl: string;
      readonly fetch?: typeof fetch;
      readonly checkpoint: LotusWalletNode["checkpoint"];
      readonly profile: Pick<LotusChainDescriptor, "chainId" | "genesisHash" | "hash"> & {
        readonly indexProfile: string;
        readonly rpcOrder: "native" | "reverse-native";
      };
    }
  ): Promise<LotusWallet> {
    const url = new URL(params.chronikUrl);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      !["127.0.0.1", "[::1]"].includes(url.hostname) ||
      url.username || url.password
    ) {
      throw new Error("The pinned regtest wallet requires a loopback Chronik endpoint");
    }
    const { chainId, genesisHash, indexProfile, rpcOrder, hash } = params.profile;
    const { height, hash: checkpointHash } = params.checkpoint;
    const base = lotusChain("regtest");
    if (
      height !== 1 ||
      typeof chainId !== "string" || !/^[0-9a-f]{64}$/.test(chainId) ||
      ![genesisHash, indexProfile, checkpointHash].every(
        (pin) => typeof pin === "string" && /^[0-9a-f]{64}$/.test(pin) && pin !== "0".repeat(64)
      ) ||
      (rpcOrder !== "native" && rpcOrder !== "reverse-native") ||
      hash?.kind !== base.hash.kind ||
      (hash.tagPrefix !== base.hash.tagPrefix &&
        hash.tagPrefix !== LOTUS_RESET_COMMITMENTS.tagPrefix &&
        hash.tagPrefix !== "Lotus/v2/")
    ) {
      throw new Error("Select a pinned Lotus regtest identity and commitment domain");
    }
    const chain = Object.freeze({
      ...base,
      chainId,
      genesisHash,
      hash: Object.freeze({ kind: hash.kind, tagPrefix: hash.tagPrefix }),
    });
    const doFetch = params.fetch ?? fetch;
    const indexer = chronikLotusIndexer({
      url: params.chronikUrl,
      fetch: (input, init) => doFetch(input, { ...init, redirect: "error" }),
      nativeRead: { chainId, genesis: genesisHash, indexProfile, rpcOrder },
      coreHashOrder: rpcOrder,
    });
    return this.open(chain, {
      seed: params.seed,
      storeFor: params.storeFor,
      indexer,
      checkpoint: { height, hash: checkpointHash },
    });
  }

  /** The host must select these pins from its qualified, approved registry. */
  static async createForTestnet(
    params: LotusWalletAccess & {
      readonly profileId: string;
      readonly chainId: string;
      readonly genesis: string;
      readonly indexProfile: string;
      readonly blockOne: string;
      readonly rpcOrder?: "native" | "reverse-native";
      readonly chronikUrl: string;
      readonly fetch?: typeof fetch;
    }
  ): Promise<LotusWallet> {
    const { genesis, indexProfile, blockOne } = params;
    const rpcOrder = params.rpcOrder ?? LOTUS_SIGNING_PROFILES.testnet.rpcGenesisByteOrder;
    if (
      ![genesis, indexProfile, blockOne].every(
        (h) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h) && h !== "0".repeat(64)
      ) ||
      (rpcOrder !== "native" && rpcOrder !== "reverse-native")
    ) {
      throw new Error(
        "Select the pinned genesis, index profile and block one for Lotus testnet"
      );
    }
    const chain = lotusTestnetDescriptor(params.profileId, params.chainId, genesis);
    const indexer = chronikLotusIndexer({
      url: params.chronikUrl,
      fetch: params.fetch,
      nativeRead: {
        chainId: chain.chainId,
        genesis,
        indexProfile,
        rpcOrder,
      },
      coreHashOrder: rpcOrder,
    });
    return this.open(chain, {
      seed: params.seed,
      storeFor: params.storeFor,
      indexer,
      checkpoint: { height: 1, hash: blockOne },
    });
  }

  /**
   * Opens a hosted Lotus mainnet wallet bound to its verified genesis and index profile. The
   * genesis block is the wallet's checkpoint; `genesisRpc` is its hash in RPC display order.
   */
  static async createForMainnet(
    params: LotusWalletAccess & {
      readonly profileId: string;
      readonly chainId: string;
      readonly genesis: string;
      readonly indexProfile: string;
      readonly genesisRpc: string;
      readonly rpcOrder?: "native" | "reverse-native";
      readonly chronikUrl: string;
      readonly fetch?: typeof fetch;
    }
  ): Promise<LotusWallet> {
    const { genesis, indexProfile, genesisRpc } = params;
    const rpcOrder = params.rpcOrder ?? "reverse-native";
    if (
      ![genesis, indexProfile, genesisRpc].every(
        (h) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h) && h !== "0".repeat(64)
      ) ||
      (rpcOrder !== "native" && rpcOrder !== "reverse-native")
    ) {
      throw new Error(
        "Select the pinned genesis and index profile for Lotus mainnet"
      );
    }
    const chain: LotusChainDescriptor = lotusMainnetDescriptor(params.profileId, params.chainId, genesis);
    const indexer = chronikLotusIndexer({
      url: params.chronikUrl,
      fetch: params.fetch,
      nativeRead: {
        chainId: chain.chainId,
        genesis,
        indexProfile,
        rpcOrder,
      },
      coreHashOrder: rpcOrder,
    });
    return this.open(chain, {
      seed: params.seed,
      storeFor: params.storeFor,
      indexer,
      checkpoint: { height: 0, hash: genesisRpc },
    });
  }

  private static async open(
    chain: LotusChainDescriptor,
    params: LotusWalletAccess & LotusWalletNode
  ): Promise<LotusWallet> {
    const checkpoint = Object.freeze({ ...params.checkpoint });
    const reader = await params.indexer.readSnapshot?.(checkpoint);
    if (!reader) {
      const hash = await params.indexer.blockHash(checkpoint.height);
      if (hash !== checkpoint.hash)
        throw new Error(
          `The Lotus node is not on the checkpoint chain (block ${checkpoint.height} is ${hash})`
        );
    }
    const master = hdPrivateFromSeed(params.seed);
    if (!master.ok) throw new Error("Invalid wallet seed");
    const account = deriveHdPath(master.value, LOTUS_ACCOUNT_PATH);
    if (!account.ok) throw new Error("Invalid account path");
    const paymentCodeKeys = deriveLotusPaymentCodeKeys(params.seed);
    const wallet = new LotusWallet(
      chain,
      account.value,
      params.indexer,
      memoryLotusWalletStore(),
      checkpoint,
      paymentCodeKeys,
      Uint8Array.from(params.seed)
    );
    wallet.store = params.storeFor(wallet.addressAt(0, 0), checkpoint);
    wallet.reload();
    // A restart finishes what it interrupted: the same recorded bytes, never a new payment.
    // An unreachable indexer must not refuse the wallet; the next send tries again first.
    await wallet.ensureDiscovered(reader).catch(() => undefined);
    await wallet.finishPending().catch(() => undefined);
    return wallet;
  }

  get identity(): NativeWalletHandle["identity"] {
    const address = this.addressAt(0, 0);
    return { address: { raw: address }, displayAddress: address };
  }

  get metadata(): ChainWalletMetadata {
    const caip2 =
      this.chain.network === "regtest"
        ? "bip122:lotus-regtest"
        : `bip122:${this.chain.genesisHash.slice(0, 32)}`;
    return {
      chainIdentifier: this.chainIdentifier,
      family: this.family,
      kind: this.kind,
      symbol: { mainnet: "XPI", testnet: "tXPI", regtest: "rXPI" }[this.network],
      decimals: 6,
      caip2,
    };
  }

  async balance(): Promise<WalletBalance> {
    return this.readNativeBalance();
  }

  async receiveAddress(options?: ReceiveAddressOptions): Promise<ReceiveAddressResult> {
    if (options?.index !== undefined) {
      const branch = options.purpose === "change" ? 1 : 0;
      return {
        address: this.addressAt(branch, options.index),
        derivationIndex: options.index,
      };
    }
    const address = await this.getReceiveAddress();
    return {
      address: address.raw,
      derivationIndex: this.state.receiveIndex,
    };
  }

  async estimate(request: LotusSendRequest): Promise<FeeEstimate> {
    const plan = await this.planSend({
      recipient: { raw: request.to },
      value: request.amount,
    });
    return {
      fee: plan.fee,
      feeUnit: "atoms",
      totalCost: request.amount + plan.fee,
    };
  }

  async send(request: LotusSendRequest): Promise<LotusSendResult> {
    const shouldBroadcast =
      request.deferBroadcast !== true && request.broadcastMode !== "external";
    const tx = await this.sendNative({
      recipient: { raw: request.to },
      value: request.amount,
      broadcast: shouldBroadcast,
    });
    return {
      txid: tx.txid ?? tx.txHash,
      rawTxHex: tx.rawTransactions?.[0],
      rawTx: tx.rawTx,
      broadcast: tx.broadcast !== false,
    };
  }

  async history(options?: HistoryQueryOptions): Promise<HistoryPage<WalletHistoryItem & {
    readonly txStatus?: LotusCoinStatus;
  }>> {
    const transfers = await this.getNativeTransfers();
    const mapped = transfers.map((row): WalletHistoryItem & {
      readonly txStatus?: LotusCoinStatus;
    } => ({
      txid: row.txid,
      direction: row.direction === "sent" ? "out" : "in",
      amount: row.value,
      ...(row.fee !== undefined ? { fee: row.fee } : {}),
      confirmations: row.state === "confirmed" ? 1 : 0,
      ...(row.height !== undefined ? { blockHeight: row.height } : {}),
      ...(row.timestamp !== undefined ? { timestamp: row.timestamp } : {}),
      status: row.state,
      txStatus: row.txStatus ?? (row.state === "confirmed" ? "confirmed" : undefined),
    }));
    const limit = options?.limit;
    const items = limit !== undefined && limit > 0 ? mapped.slice(0, limit) : mapped;
    return { items };
  }

  async listUtxos(): Promise<readonly (UtxoEntry & { readonly txStatus: LotusCoinStatus })[]> {
    await this.sync();
    return this.coinList
      .filter((coin) => coin.state === "unspent" && !coin.tokenId)
      .map((coin) => ({
        txid: coin.txid,
        vout: coin.outIdx,
        value: coin.value,
        confirmed: coin.txStatus === undefined || coin.txStatus === "confirmed",
        txStatus: coin.txStatus ?? "confirmed",
      }));
  }

  /** The reusable type-2 receive descriptor derived from the wallet's recovery seed. */
  getPaymentCodeAddress(): ChainAddress {
    return { raw: encodeLotusPaymentCodeAddress(this.chain, this.paymentCode) };
  }

  /** Parse valid Lotus addresses for this wallet's network, including type-2 payment codes. */
  parseRecipient(raw: string): ChainAddress | undefined {
    try {
      return { raw: this.paymentCodec.parseRecipient(raw).raw };
    } catch {
      return undefined;
    }
  }

  /** The coin list as last synced, with claims applied. */
  coins(): readonly LotusCoin[] {
    return this.coinList;
  }

  /** Recorded sends not yet seen mined (txid and the coins they claim). */
  pendingSends(): readonly PendingSend[] {
    this.reload();
    return this.state.pending;
  }

  /** Public branch roots and transaction IDs currently observed by the wallet. */
  chronikWatchTargets(): { branchRoots: string[]; txids: string[] } {
    const { receiveIndex, changeIndex, pending, paymentCodeTargets } = this.state;
    const identityRoots = this.watchedOriginIdentityEntries().flatMap((entry) => [
      entry.holderRoot,
      entry.keyhashRoot,
    ]);
    return {
      branchRoots: [
        ...Array.from({ length: receiveIndex + 1 }, (_, i) => this.rootAt(0, i)),
        ...Array.from({ length: changeIndex + 1 }, (_, i) => this.rootAt(1, i)),
        ...(paymentCodeTargets ?? []).map(target => target.destinationRoot),
        ...this.pendingPaymentCodeWatchRoots,
        ...identityRoots,
      ],
      txids: pending.map(payment => payment.txid),
    };
  }

  getUnresolvedNativeTransaction(): ChainTransaction | undefined {
    return this.unresolved?.transaction;
  }

  /**
   * History combines the wallet's recorded sends with payments and spends observed by Chronik,
   * one row per transaction.
   */
  async getNativeTransfers({
    recoverConfirmedSends = false,
    signal,
  }: {
    recoverConfirmedSends?: boolean;
    signal?: AbortSignal;
  } = {}): Promise<readonly ObservedTransfer[]> {
    signal?.throwIfAborted();
    await this.finishPending().catch(() => undefined);
    return this.readConfirmed(
      (reader, readSignal) => this.readNativeTransfers(reader, recoverConfirmedSends, readSignal),
      signal
    );
  }

  private async readNativeTransfers(
    reader: LotusCoinReader,
    recoverConfirmedSends: boolean,
    signal?: AbortSignal
  ): Promise<readonly ObservedTransfer[]> {
    const canRecover = recoverConfirmedSends && reader.snapshotIdentity !== undefined;
    await this.ensureDiscovered(reader, canRecover, signal);
    const tip = await reader.tipHeight();
    const paymentCodes = await this.recoverPaymentCodeOutputs(reader, tip);
    const { sends, pending, receiveIndex, changeIndex, paymentCodeTargets } =
      await this.exclusive(async () => this.state);
    const unmined = new Set(pending.map((send) => send.txid));
    const own = new Set(sends.map((send) => send.txid));
    const sentHeight = new Map<string, number>();
    const ownedOutputs = new Map<string, bigint>();
    const spends = new Map<string, { value: bigint; height: number; expired: boolean }>();
    const pendingOutputs = new Map<string, { value: bigint; txStatus: LotusPendingStatus }>();
    const pendingSpends = new Map<string, { value: bigint; txStatus: LotusPendingStatus }>();
    const pendingReceived = new Map<string, { value: bigint; txStatus: LotusPendingStatus }>();
    const addPending = (
      rows: typeof pendingOutputs, txid: string, value: bigint, txStatus: LotusPendingStatus
    ) => {
      const existing = rows.get(txid);
      rows.set(txid, {
        value: (existing?.value ?? 0n) + value,
        txStatus: existing?.txStatus === "frozen" ? "frozen" : txStatus,
      });
    };
    const accumulate = (output: LotusBranchCoin) => {
      const pendingSpend = output.unconfirmedSpend;
      if (pendingSpend) addPending(pendingSpends, pendingSpend.txid, output.value, pendingSpend.txStatus);
      if (!("height" in output)) {
        addPending(pendingOutputs, output.txid, output.value, output.txStatus);
        return;
      }
      if (!canRecover) return;
      ownedOutputs.set(output.txid, (ownedOutputs.get(output.txid) ?? 0n) + output.value);
      const spentBy = output.spentBy;
      if (!spentBy) return;
      if (own.has(spentBy.txid)) {
        sentHeight.set(spentBy.txid, spentBy.height);
        return;
      }
      const previous = spends.get(spentBy.txid);
      if (previous && previous.height !== spentBy.height)
        throw new Error("Inconsistent confirmed spend height");
      spends.set(spentBy.txid, {
        value: (previous?.value ?? 0n) + output.value,
        height: spentBy.height,
        // Someone took the coin after its expiry height, without this wallet's key.
        expired: Boolean(previous?.expired || spentBy.expired),
      });
    };
    // When restoring a wallet, the next change address can hold an unconfirmed send's change.
    const changeEnd = changeIndex + (reader.listObservedOutputs ? 1 : 0);
    const changeRoots = Array.from({ length: changeEnd }, (_, index) => this.rootAt(1, index));
    const receiveRoots = Array.from({ length: receiveIndex + 1 }, (_, index) => this.rootAt(0, index));
    const targetRoots = (paymentCodeTargets ?? []).map((target) => target.destinationRoot);
    const identityRoots = this.watchedOriginIdentityEntries().flatMap((entry) => [
      entry.holderRoot,
      entry.keyhashRoot,
    ]);
    const otherRoots = [...new Set([...targetRoots, ...paymentCodes.pendingRoots, ...identityRoots])];
    const outputsByRoot = await this.readOutputsByRoot(
      reader,
      [...changeRoots, ...receiveRoots, ...otherRoots],
      signal
    );
    const nativeOutputsFor = (root: string) =>
      (outputsByRoot.get(root) ?? []).filter((output) => !output.tokenId);
    const received = new Map<string, { value: bigint; height: number; maturing: boolean }>();
    const recordReceive = (output: LotusBranchCoin) => {
      accumulate(output);
      if (own.has(output.txid)) return;
      if (!("height" in output)) {
        addPending(pendingReceived, output.txid, output.value, output.txStatus);
        return;
      }
      const row = received.get(output.txid);
      const maturing = output.coinbase && tip + 1 - output.height < LOTUS_COINBASE_MATURITY;
      received.set(output.txid, {
        value: (row?.value ?? 0n) + output.value,
        height: output.height,
        maturing: Boolean(row?.maturing || maturing),
      });
    };
    for (const root of changeRoots) {
      for (const output of nativeOutputsFor(root)) {
        // Change of a payment that other wallets of this person paid is money this wallet took
        // in. Change of its own payments is netted against what they spent, below.
        if (canRecover) recordReceive(output);
        else accumulate(output);
        if ("height" in output && own.has(output.txid)) sentHeight.set(output.txid, output.height);
      }
    }
    for (const root of receiveRoots)
      for (const output of nativeOutputsFor(root)) recordReceive(output);
    for (const root of otherRoots)
      for (const output of nativeOutputsFor(root)) recordReceive(output);
    const recovered: ObservedTransfer[] = [];
    for (const [txid, { value, height, expired }] of spends) {
      const debit = value - (ownedOutputs.get(txid) ?? 0n);
      received.delete(txid);
      if (debit > 0n)
        recovered.push({
          direction: "sent",
          txid,
          value: debit,
          height,
          state: "confirmed",
          valueKind: "net-wallet-debit",
          ...(expired ? { purpose: "expired-claim" as const } : {}),
        });
      if (debit < 0n) received.set(txid, { value: -debit, height, maturing: false });
    }
    const observedPending: ObservedTransfer[] = [];
    for (const [txid, { value, txStatus }] of pendingSpends) {
      if (own.has(txid) || spends.has(txid) || received.has(txid)) continue;
      const debit = value - (pendingOutputs.get(txid)?.value ?? 0n);
      pendingReceived.delete(txid);
      if (debit > 0n) observedPending.push({
        direction: "sent", txid, value: debit, state: "pending", txStatus, valueKind: "net-wallet-debit",
      });
      if (debit < 0n) pendingReceived.set(txid, { value: -debit, txStatus });
    }
    for (const [txid, row] of pendingReceived) {
      if (!received.has(txid) && !spends.has(txid)) {
        observedPending.push({ direction: "received", txid, state: "pending", ...row });
      }
    }
    const recordedPendingStatuses = new Map<string, LotusPendingStatus>();
    for (const txid of unmined) {
      const status = pendingSpends.get(txid)?.txStatus ?? pendingOutputs.get(txid)?.txStatus ??
        await reader.transactionStatus?.(txid);
      if (status === "unconfirmed" || status === "frozen") recordedPendingStatuses.set(txid, status);
    }
    const blockTimeByHeight = new Map<number, number>();
    if (typeof reader.blockTimestamp === "function") {
      const heights = new Set<number>();
      for (const height of sentHeight.values()) heights.add(height);
      for (const row of recovered) if (row.height !== undefined) heights.add(row.height);
      for (const row of received.values()) heights.add(row.height);
      const heightList = [...heights].sort((a, b) => b - a);
      for (let i = 0; i < heightList.length; i += TIMESTAMP_FETCH_CONCURRENCY) {
        signal?.throwIfAborted();
        const batch = heightList.slice(i, i + TIMESTAMP_FETCH_CONCURRENCY);
        const results = await Promise.all(
          batch.map(async (height) => [height, await reader.blockTimestamp!(height)] as const)
        );
        for (const [height, ts] of results) {
          if (ts !== undefined) blockTimeByHeight.set(height, ts);
        }
      }
    }
    return [
      ...sends.map((send): ObservedTransfer => {
        const height = sentHeight.get(send.txid);
        const timestamp =
          (height !== undefined ? blockTimeByHeight.get(height) : undefined) ??
          (send.recordedAt >= 1_000_000_000_000
            ? Math.floor(send.recordedAt / 1000)
            : send.recordedAt >= 1_000_000_000
              ? send.recordedAt
              : undefined);
        const txStatus = recordedPendingStatuses.get(send.txid);
        return {
          direction: "sent",
          txid: send.txid,
          value: BigInt(send.value),
          fee: BigInt(send.fee),
          recipient: send.recipient,
          ...(send.purpose ? { purpose: send.purpose } : {}),
          state: unmined.has(send.txid) ? "pending" : "confirmed",
          ...(txStatus && { txStatus }),
          ...(height !== undefined ? { height } : {}),
          recordedAt: send.recordedAt,
          ...(timestamp !== undefined ? { timestamp } : {}),
        };
      }),
      ...recovered.map((row): ObservedTransfer => {
        const timestamp = row.height !== undefined ? blockTimeByHeight.get(row.height) : undefined;
        return timestamp !== undefined ? { ...row, timestamp } : row;
      }),
      ...observedPending,
      ...[...received].map(([txid, row]): ObservedTransfer => {
        const timestamp = blockTimeByHeight.get(row.height);
        return {
          direction: "received",
          txid,
          value: row.value,
          state: "confirmed",
          height: row.height,
          ...(row.maturing ? { maturing: true } : {}),
          ...(timestamp !== undefined ? { timestamp } : {}),
        };
      }),
    ];
  }

  localReceiveAddress(): ChainAddress {
    return { raw: this.addressAt(0, this.state.receiveIndex) };
  }

  /**
   * Resolve a Lotus type-1 signing address belonging to this wallet.
   * When `requestedAddress` is omitted, selects the wallet's active receive address.
   */
  resolveMessageSigningAddress(requestedAddress?: string): {
    address: string;
    branch: 0 | 1;
    index: number;
  } {
    if (requestedAddress === undefined || requestedAddress.trim() === "") {
      return {
        address: this.addressAt(0, this.state.receiveIndex),
        branch: 0,
        index: this.state.receiveIndex,
      };
    }
    const target = requestedAddress.trim().toLowerCase();
    const maxReceive = Math.max(this.state.receiveIndex + 20, 40);
    for (let i = 0; i <= maxReceive; i += 1) {
      if (this.addressAt(0, i) === target) {
        return { address: target, branch: 0, index: i };
      }
    }
    const maxChange = Math.max(this.state.changeIndex + 20, 40);
    for (let i = 0; i <= maxChange; i += 1) {
      if (this.addressAt(1, i) === target) {
        return { address: target, branch: 1, index: i };
      }
    }
    throw new Error("The requested address does not belong to this wallet.");
  }

  /**
   * Execute `fn` with the 32-byte private key for `(branch, index)` and
   * immediately zero the key buffer before returning.
   */
  withAddressSecret<T>(branch: 0 | 1, index: number, fn: (secret: Uint8Array) => T): T {
    const secret = this.secretAt(branch, index);
    try {
      return fn(secret);
    } finally {
      secret.fill(0);
    }
  }

  async getReceiveAddress(): Promise<ChainAddress> {
    await this.sync();
    return { raw: this.addressAt(0, this.state.receiveIndex) };
  }

  /** Mined, unclaimed coins (including recovered payment-code outputs). */
  async getBalance({ signal }: { signal?: AbortSignal } = {}): Promise<bigint> {
    return (await this.readNativeBalance(signal)).confirmed;
  }

  private async readNativeBalance(signal?: AbortSignal): Promise<WalletBalance> {
    signal?.throwIfAborted();
    await this.finishPending().catch(() => undefined);
    const coins = await this.readConfirmed((reader, readSignal) => this.sync(reader, readSignal), signal);
    let confirmed = 0n;
    let unconfirmed = 0n;
    for (const coin of coins) {
      if (coin.state !== "unspent" || coin.tokenId) continue;
      if (coin.txStatus === "unconfirmed" || coin.txStatus === "frozen") unconfirmed += coin.value;
      else confirmed += coin.value;
    }
    const spendable = confirmed + unconfirmed;
    return { confirmed, unconfirmed, spendable, total: spendable, unit: "atoms" };
  }

  /** Available balance for a single native LRC-20 token ID. */
  async getTokenBalance(tokenId: string, { signal }: { signal?: AbortSignal } = {}): Promise<bigint> {
    const normalized = normalizeTokenIdHex(tokenId);
    signal?.throwIfAborted();
    await this.finishPending().catch(() => undefined);
    await this.readConfirmed((reader, readSignal) => this.sync(reader, readSignal), signal);
    return this.coinList.reduce(
      (sum, coin) =>
        coin.state === "unspent" && coin.tokenId === normalized ? sum + coin.value : sum,
      0n
    );
  }

  /** Available balances for the wallet's native LRC-20 tokens. */
  async getTokenBalances({ signal }: { signal?: AbortSignal } = {}): Promise<Map<string, bigint>> {
    signal?.throwIfAborted();
    await this.finishPending().catch(() => undefined);
    await this.readConfirmed((reader, readSignal) => this.sync(reader, readSignal), signal);
    const balances = new Map<string, bigint>();
    for (const coin of this.coinList) {
      if (coin.state !== "unspent" || !coin.tokenId) continue;
      balances.set(coin.tokenId, (balances.get(coin.tokenId) ?? 0n) + coin.value);
    }
    return balances;
  }

  async estimateFee(params: { recipient: ChainAddress; value: bigint }): Promise<bigint> {
    return (await this.planSend(params)).fee;
  }

  /** Read the relay rate, floor rate, and minimum output for one tip. */
  async currentFeeRate(reader?: LotusCoinReader): Promise<LotusFeeRate> {
    const rate = reader?.readFeeRate
      ? await reader.readFeeRate()
      : await this.indexer.feeRate?.();
    if (!rate || rate.relayAtomsPerKcu <= 0n || rate.floorAtomsPerKcu <= 0n || rate.dustLimitAtoms <= 0n) {
      throw new LotusFeeRateUnavailableError();
    }
    return rate;
  }

  /** The plan a send of `value` would use now: its fee and the coins it spends. */
  async planSend(params: { recipient: ChainAddress; value: bigint }): Promise<LotusSendPlan> {
    const parsed = this.parseRecipientOrThrow(params.recipient.raw);
    if (parsed.paymentCode) {
      return this.planOutputs(this.paymentCodeOutputSpecs(parsed.paymentCode, params.value));
    }
    const { coins, rate } = await this.readPaymentView();
    return planLotusSend(coins, params.value, rate);
  }

  /**
   * The largest single payment this wallet can make to a Lotus address from a confirmed view,
   * with the fee quoted at that tip. `undefined` when the balance does not
   * cover a payment and its fee.
   */
  async planMaxSend(): Promise<{ readonly value: bigint; readonly fee: bigint } | undefined> {
    const { coins, rate } = await this.readPaymentView();
    return planLotusMax(coins, rate);
  }

  /** `confirmed`/`pending` from the node; `unknown` while it lacks the transaction. */
  async getNativeTransactionStatus(
    transaction: ChainTransaction
  ): Promise<"confirmed" | "failed" | "pending" | "unknown"> {
    try {
      return await this.transactionState(transaction.txHash);
    } catch {
      return "unknown";
    }
  }

  async readWatchedTransactionStatus(txid: string): Promise<LotusCoinStatus | "unknown"> {
    return this.readConfirmed(async reader => {
      if (reader.transactionStatus) return reader.transactionStatus(txid);
      const state = await this.transactionState(txid);
      return state === "pending" ? "unconfirmed" : state;
    });
  }

  /**
   * One payment, priced at the fee rate the node publishes now. `maxFee` allows a lower fee.
   * `expectedFee` is the fee the user reviewed: the payment pays exactly that fee while it
   * still covers what the node asks, and otherwise fails with {@link LotusFeeChangedError}
   * before anything is signed or recorded. A payment the node refuses for its fee is removed
   * and fails with the same error, carrying the new fee. Type-2 payment-code recipients route
   * to {@link sendPaymentCode}.
   */
  async sendNative(params: {
    recipient: ChainAddress;
    value: bigint;
    maxFee?: bigint;
    expectedFee?: bigint;
    minimumRemainingBalance?: bigint;
    broadcast?: boolean;
    onSigned?: (signed: ChainTransaction) => Promise<void>;
  }): Promise<ChainTransaction> {
    if (params.minimumRemainingBalance !== undefined)
      throw new Error("Minimum native reserve is unsupported by this wallet");
    if (params.value <= 0n) throw new RangeError("Transfer value must be greater than zero");
    const parsed = this.parseRecipientOrThrow(params.recipient.raw);
    if (parsed.paymentCode) {
      return this.sendPaymentCode({
        recipient: { raw: parsed.raw },
        value: params.value,
        maxFee: params.maxFee,
        expectedFee: params.expectedFee,
        broadcast: params.broadcast,
        onSigned: params.onSigned,
      });
    }
    const recipientRoot = parsed.root!;
    await this.finishPending();
    const { rate, snapshotIdentity } = await this.readPaymentView();
    const signed = await this.exclusive(async () => {
      if (snapshotIdentity !== this.coinSnapshotIdentity) throw new LotusSnapshotExpired();
      const plan = planLotusSend(this.coinList, params.value, rate, params.expectedFee);
      if (params.expectedFee !== undefined && plan.fee !== params.expectedFee)
        throw new LotusFeeChangedError(plan.fee);
      if (params.maxFee !== undefined && plan.fee > params.maxFee)
        throw new NativeFeeExceededError(plan.fee);
      const changeIndex = this.state.changeIndex;
      const outputs = [{ value: params.value, root: recipientRoot }];
      if (plan.change !== undefined)
        outputs.push({ value: plan.change, root: this.rootAt(1, changeIndex) });
      const tx = this.withResolvedInputSecrets(plan.inputs, (inputs) =>
        this.paymentCodec.signPayment({ inputs, outputs })
      );
      this.recordSend(tx, plan, { recipient: parsed.raw, value: params.value }, plan.change !== undefined);
      return tx;
    });
    if (params.broadcast === false) {
      return this.finalizeUnbroadcastSigned(signed, params.onSigned);
    }
    return this.broadcastSigned(signed, params.onSigned, (coins, rate) =>
      planLotusSend(coins, params.value, rate).fee
    );
  }

  /** Send atomically to a Lotus payment code: indexed notification burn + one-time keyhash output. */
  async sendPaymentCode(params: {
    readonly recipient: ChainAddress;
    readonly value: bigint;
    readonly maxFee?: bigint;
    readonly expectedFee?: bigint;
    readonly broadcast?: boolean;
    readonly onSigned?: (signed: ChainTransaction) => Promise<void>;
  }): Promise<ChainTransaction> {
    if (params.value <= 0n) throw new RangeError("Transfer value must be greater than zero");
    const parsed = this.parseRecipientOrThrow(params.recipient.raw);
    if (!parsed.paymentCode) throw new Error("Recipient is not a valid Lotus payment code");
    const ephemeral = randomBytes(32);
    let paymentOutputs: readonly LotusOutputSpec[];
    try {
      paymentOutputs = this.paymentCodeOutputSpecs(parsed.paymentCode, params.value, ephemeral);
    } finally {
      ephemeral.fill(0);
    }
    await this.finishPending();
    const { rate, snapshotIdentity } = await this.readPaymentView();
    const signed = await this.exclusive(async () => {
      if (snapshotIdentity !== this.coinSnapshotIdentity) throw new LotusSnapshotExpired();
      const plan = this.planOutputsAtRate(paymentOutputs, rate, params.expectedFee);
      if (params.expectedFee !== undefined && plan.fee !== params.expectedFee)
        throw new LotusFeeChangedError(plan.fee);
      if (params.maxFee !== undefined && plan.fee > params.maxFee)
        throw new NativeFeeExceededError(plan.fee);
      const changeIndex = this.state.changeIndex;
      const outputs: LotusOutputSpec[] = [...paymentOutputs];
      if (plan.change !== undefined) {
        outputs.push({ kind: "spendable", value: plan.change, root: this.rootAt(1, changeIndex) });
      }
      const tx = this.withResolvedInputSecrets(plan.inputs, (inputs) =>
        this.paymentCodec.signTransaction({ inputs, outputs })
      );
      this.recordSend(tx, plan, { recipient: parsed.raw, value: params.value }, plan.change !== undefined);
      return tx;
    });
    if (params.broadcast === false) {
      return this.finalizeUnbroadcastSigned(signed, params.onSigned);
    }
    return this.broadcastSigned(signed, params.onSigned, (coins, rate) =>
      planLotusOutputs(coins, paymentOutputs, rate, undefined, this.chain).fee
    );
  }

  /**
   * Read the coins of several wallets that pay together. A wallet that cannot be read is left
   * out and its failure kept: a payment the others cover still goes ahead.
   */
  private static async readPool(wallets: readonly LotusWallet[]) {
    const unique = [...new Map(wallets.map((wallet) => [wallet.addressAt(0, 0), wallet])).values()];
    if (unique.length === 0) throw new Error("At least one wallet is required");
    const read = await Promise.allSettled(unique.map((wallet) => wallet.readPaymentView()));
    const views: { wallet: LotusWallet; rate: LotusFeeRate; snapshotIdentity?: string }[] = [];
    let failure: unknown;
    read.forEach((result, index) => {
      if (result.status === "fulfilled") views.push({ wallet: unique[index], ...result.value });
      else failure ??= result.reason;
    });
    if (views.length === 0) throw failure;
    return { views, wallets: views.map((view) => view.wallet), rate: views[0].rate, failure };
  }

  /** The coins of several wallets, each with its owner. A coin any of them has claimed is taken. */
  private static poolCoins(wallets: readonly LotusWallet[]) {
    const claimed = new Set(wallets.flatMap((wallet) => [...wallet.claimed()]));
    const owners = new Map<string, LotusWallet>();
    const coins: LotusCoin[] = [];
    for (const wallet of wallets) {
      for (const coin of wallet.coinList) {
        const key = outpointKey(coin);
        if (owners.has(key)) continue;
        owners.set(key, wallet);
        coins.push(claimed.has(key) ? { ...coin, state: "pending" } : coin);
      }
    }
    return { coins, ownerOf: (coin: LotusCoin) => owners.get(outpointKey(coin))! };
  }

  /** Plan over a pool. When a wallet could not be read, that is why the coins fall short. */
  private static planPool<T>(failure: unknown, plan: () => T): T {
    try {
      return plan();
    } catch (error) {
      if (failure !== undefined && error instanceof LotusInsufficientFundsError) throw failure;
      throw error;
    }
  }

  /** Hold every wallet's lock, always taken in the same order. */
  private static exclusiveAll<T>(
    wallets: readonly LotusWallet[],
    operation: () => Promise<T>
  ): Promise<T> {
    const ordered = [...new Map(wallets.map((wallet) => [wallet.addressAt(0, 0), wallet]))]
      .sort(([a], [b]) => (a < b ? -1 : 1));
    return ordered.reduceRight<() => Promise<T>>(
      (inner, [, wallet]) => () => wallet.exclusive(inner),
      operation
    )();
  }

  /**
   * Quote one native XPI payment paid by several unlocked wallets together (merged wallet
   * view), without changing any wallet's state.
   */
  static async quoteMultiSeed(
    wallets: readonly LotusWallet[],
    changeWallet: LotusWallet,
    params: {
      readonly recipient: ChainAddress;
      readonly value: bigint;
    }
  ): Promise<{
    readonly fee: bigint;
    readonly change?: bigint;
    readonly inputCount: number;
    readonly walletCount: number;
  }> {
    if (params.value <= 0n) throw new RangeError("Transfer value must be greater than zero");
    const parsed = changeWallet.parseRecipientOrThrow(params.recipient.raw);
    const pool = await LotusWallet.readPool(wallets);
    const { coins, ownerOf } = LotusWallet.poolCoins(pool.wallets);
    const plan = LotusWallet.planPool(pool.failure, () =>
      parsed.paymentCode
        ? planLotusOutputs(
            coins,
            changeWallet.paymentCodeOutputSpecs(parsed.paymentCode, params.value),
            pool.rate,
            undefined,
            changeWallet.chain
          )
        : planLotusSend(coins, params.value, pool.rate)
    );
    return {
      fee: plan.fee,
      change: plan.change,
      inputCount: plan.inputs.length,
      walletCount: new Set(plan.inputs.map(ownerOf)).size,
    };
  }

  /** {@link planMaxSend} for several wallets that pay together. */
  static async planMaxMultiSeed(
    wallets: readonly LotusWallet[]
  ): Promise<{ readonly value: bigint; readonly fee: bigint } | undefined> {
    const pool = await LotusWallet.readPool(wallets);
    if (pool.failure !== undefined) throw pool.failure;
    return planLotusMax(LotusWallet.poolCoins(pool.wallets).coins, pool.rate);
  }

  /**
   * One native XPI payment with coins of several unlocked wallets. Each input is signed with its
   * owner's key and the change goes to `changeWallet`. Every wallet that gives a coin or takes
   * the change records the whole payment, so none of them spends its coins again and each shows
   * what was paid. Fees behave as in {@link sendNative}.
   */
  static async sendMultiSeed(
    wallets: readonly LotusWallet[],
    changeWallet: LotusWallet,
    params: {
      readonly recipient: ChainAddress;
      readonly value: bigint;
      readonly maxFee?: bigint;
      readonly expectedFee?: bigint;
      readonly broadcast?: boolean;
      readonly onSigned?: (signed: ChainTransaction) => Promise<void>;
    }
  ): Promise<ChainTransaction> {
    if (params.value <= 0n) throw new RangeError("Transfer value must be greater than zero");
    if (wallets.length === 1 && wallets[0] === changeWallet) return changeWallet.sendNative(params);
    const parsed = changeWallet.parseRecipientOrThrow(params.recipient.raw);
    let paymentOutputs: readonly LotusOutputSpec[] = [{ value: params.value, root: parsed.root! }];
    if (parsed.paymentCode) {
      const ephemeral = randomBytes(32);
      try {
        paymentOutputs = changeWallet.paymentCodeOutputSpecs(parsed.paymentCode, params.value, ephemeral);
      } finally {
        ephemeral.fill(0);
      }
    }
    for (const wallet of wallets) await wallet.finishPending();
    const pool = await LotusWallet.readPool(wallets);
    const { tx, participants } = await LotusWallet.exclusiveAll(
      [...pool.wallets, changeWallet],
      async () => {
        if (pool.views.some((view) => view.snapshotIdentity !== view.wallet.coinSnapshotIdentity))
          throw new LotusSnapshotExpired();
        const { coins, ownerOf } = LotusWallet.poolCoins(pool.wallets);
        const plan = LotusWallet.planPool(pool.failure, () =>
          parsed.paymentCode
            ? planLotusOutputs(coins, paymentOutputs, pool.rate, params.expectedFee, changeWallet.chain)
            : planLotusSend(coins, params.value, pool.rate, params.expectedFee)
        );
        if (params.expectedFee !== undefined && plan.fee !== params.expectedFee)
          throw new LotusFeeChangedError(plan.fee);
        if (params.maxFee !== undefined && plan.fee > params.maxFee)
          throw new NativeFeeExceededError(plan.fee);
        const outputs: LotusOutputSpec[] = [...paymentOutputs];
        const participants = new Set(plan.inputs.map(ownerOf));
        if (plan.change !== undefined) {
          outputs.push({
            kind: "spendable",
            value: plan.change,
            root: changeWallet.rootAt(1, changeWallet.state.changeIndex),
          });
          participants.add(changeWallet);
        }
        const tx = LotusWallet.withInputSecrets(plan.inputs, ownerOf, (inputs) =>
          changeWallet.paymentCodec.signTransaction({ inputs, outputs })
        );
        const names = [...participants].map((wallet) => wallet.addressAt(0, 0));
        const recorded: LotusWallet[] = [];
        try {
          for (const wallet of participants) {
            wallet.recordSend(
              tx,
              plan,
              { recipient: parsed.raw, value: params.value },
              plan.change !== undefined && wallet === changeWallet,
              names
            );
            recorded.push(wallet);
          }
        } catch (error) {
          // Nothing was sent. A record left behind would send it later.
          for (const wallet of recorded) {
            wallet.inFlight.delete(tx.txid);
            wallet.dropPending(tx.txid);
          }
          throw error;
        }
        return { tx, participants };
      }
    );
    const [payer] = participants;
    try {
      if (params.broadcast === false) return await payer.finalizeUnbroadcastSigned(tx, params.onSigned);
      return await payer.broadcastSigned(tx, params.onSigned, async () =>
        (await LotusWallet.quoteMultiSeed(wallets, changeWallet, params)).fee
      );
    } finally {
      for (const wallet of participants) wallet.inFlight.delete(tx.txid);
    }
  }

  /** Plan a native LRC-20 token payment (token outputs + XPI fee). */
  async planTokenSend(params: {
    readonly recipient: ChainAddress;
    readonly value: bigint;
    readonly tokenId: string;
  }): Promise<LotusSendPlan> {
    if (params.value <= 0n) throw new RangeError("Token transfer value must be greater than zero");
    const tokenId = normalizeTokenIdHex(params.tokenId);
    const parsed = this.parseRecipientOrThrow(params.recipient.raw);
    if (!parsed.root) {
      throw new Error("Native token payments require a direct Lotus address");
    }
    return this.planOutputs([{ kind: "spendable", value: params.value, root: parsed.root, tokenId }]);
  }

  /**
   * Send native LRC-20 tokens to a Lotus address. Selects matching token UTXOs
   * (with token change returned to this wallet's change address) and native XPI
   * UTXOs to pay the network fee.
   */
  async sendToken(params: {
    readonly recipient: ChainAddress;
    readonly value: bigint;
    readonly tokenId: string;
    readonly maxFee?: bigint;
    readonly expectedFee?: bigint;
    readonly broadcast?: boolean;
    readonly onSigned?: (signed: ChainTransaction) => Promise<void>;
  }): Promise<ChainTransaction> {
    if (params.value <= 0n) throw new RangeError("Token transfer value must be greater than zero");
    const tokenId = normalizeTokenIdHex(params.tokenId);
    const parsed = this.parseRecipientOrThrow(params.recipient.raw);
    if (!parsed.root) {
      throw new Error("Native token payments require a direct Lotus address");
    }
    const tokenOutput: LotusOutputSpec = {
      kind: "spendable",
      value: params.value,
      root: parsed.root,
      tokenId,
    };
    await this.finishPending();
    const { rate, snapshotIdentity } = await this.readPaymentView();
    const signed = await this.exclusive(async () => {
      if (snapshotIdentity !== this.coinSnapshotIdentity) throw new LotusSnapshotExpired();
      const plan = this.planOutputsAtRate([tokenOutput], rate, params.expectedFee);
      if (params.expectedFee !== undefined && plan.fee !== params.expectedFee)
        throw new LotusFeeChangedError(plan.fee);
      if (params.maxFee !== undefined && plan.fee > params.maxFee)
        throw new NativeFeeExceededError(plan.fee);
      const changeIndex = this.state.changeIndex;
      const outputs: LotusOutputSpec[] = [tokenOutput];
      const tokenChange = plan.tokenChanges?.[tokenId];
      let usedChange = false;
      if (tokenChange !== undefined && tokenChange > 0n) {
        outputs.push({
          kind: "spendable",
          value: tokenChange,
          root: this.rootAt(1, changeIndex),
          tokenId,
        });
        usedChange = true;
      }
      if (plan.change !== undefined) {
        outputs.push({
          kind: "spendable",
          value: plan.change,
          root: this.rootAt(1, changeIndex),
        });
        usedChange = true;
      }
      const tx = this.withResolvedInputSecrets(plan.inputs, (inputs) =>
        this.paymentCodec.signTransaction({ inputs, outputs })
      );
      this.persist({
        ...this.state,
        changeIndex: usedChange ? changeIndex + 1 : changeIndex,
        pending: [
          ...this.state.pending,
          {
            txid: tx.txid,
            raw: tx.raw,
            inputs: plan.inputs.map(({ txid, outIdx }) => ({ txid, outIdx })),
          },
        ],
        sends: [
          ...this.state.sends,
          {
            txid: tx.txid,
            recipient: parsed.raw,
            value: params.value.toString(),
            fee: plan.fee.toString(),
            recordedAt: Date.now(),
          },
        ],
      });
      this.inFlight.add(tx.txid);
      this.markClaims();
      return tx;
    });
    if (params.broadcast === false) {
      return this.finalizeUnbroadcastSigned(signed, params.onSigned);
    }
    return this.broadcastSigned(signed, params.onSigned, (coins, rate) =>
      planLotusOutputs(coins, [tokenOutput], rate, undefined, this.chain).fee
    );
  }

  /** Plan a native Lotus `IS_BURN` output (XPI or LRC-20 token, with optional 32-byte commitment). */
  async planBurn(params: {
    readonly amountAtoms: bigint;
    readonly tokenId?: string;
    readonly commitmentHex?: string;
  }): Promise<LotusSendPlan> {
    const tokenId = params.tokenId !== undefined ? normalizeTokenIdHex(params.tokenId) : undefined;
    const branch = normalizeCommitmentHex(params.commitmentHex);
    const allowZero = params.commitmentHex !== undefined && tokenId === undefined;
    if (allowZero ? params.amountAtoms < 0n : params.amountAtoms <= 0n) {
      throw new RangeError(
        allowZero
          ? "Burn amount must not be negative"
          : "Burn amount must be greater than zero"
      );
    }
    const burnOutput: LotusOutputSpec = {
      kind: "burn",
      value: params.amountAtoms,
      branches: [branch],
      ...(tokenId ? { tokenId } : {}),
    };
    return this.planOutputs([burnOutput]);
  }

  /**
   * Construct, sign, and optionally broadcast a native Lotus `IS_BURN` transaction
   * (flags = 0x02 for native XPI burn, flags = 0x03 for native token burn), with
   * optional 32-byte content-hash commitment in `branches[0]`.
   */
  async sendBurn(params: {
    readonly amountAtoms: bigint;
    readonly tokenId?: string;
    readonly commitmentHex?: string;
    readonly maxFee?: bigint;
    readonly expectedFee?: bigint;
    readonly broadcast?: boolean;
    readonly onSigned?: (signed: ChainTransaction) => Promise<void>;
  }): Promise<ChainTransaction> {
    const tokenId = params.tokenId !== undefined ? normalizeTokenIdHex(params.tokenId) : undefined;
    const branch = normalizeCommitmentHex(params.commitmentHex);
    const allowZero = params.commitmentHex !== undefined && tokenId === undefined;
    if (allowZero ? params.amountAtoms < 0n : params.amountAtoms <= 0n) {
      throw new RangeError(
        allowZero
          ? "Burn amount must not be negative"
          : "Burn amount must be greater than zero"
      );
    }
    const burnOutput: LotusOutputSpec = {
      kind: "burn",
      value: params.amountAtoms,
      branches: [branch],
      ...(tokenId ? { tokenId } : {}),
    };
    await this.finishPending();
    const { rate, snapshotIdentity } = await this.readPaymentView();
    const signed = await this.exclusive(async () => {
      if (snapshotIdentity !== this.coinSnapshotIdentity) throw new LotusSnapshotExpired();
      const plan = this.planOutputsAtRate([burnOutput], rate, params.expectedFee);
      if (params.expectedFee !== undefined && plan.fee !== params.expectedFee)
        throw new LotusFeeChangedError(plan.fee);
      if (params.maxFee !== undefined && plan.fee > params.maxFee)
        throw new NativeFeeExceededError(plan.fee);
      const changeIndex = this.state.changeIndex;
      const outputs: LotusOutputSpec[] = [burnOutput];
      let usedChange = false;
      const tokenChange = tokenId ? plan.tokenChanges?.[tokenId] : undefined;
      if (tokenId && tokenChange !== undefined && tokenChange > 0n) {
        outputs.push({
          kind: "spendable",
          value: tokenChange,
          root: this.rootAt(1, changeIndex),
          tokenId,
        });
        usedChange = true;
      }
      if (plan.change !== undefined) {
        outputs.push({
          kind: "spendable",
          value: plan.change,
          root: this.rootAt(1, changeIndex),
        });
        usedChange = true;
      }
      const tx = this.withResolvedInputSecrets(plan.inputs, (inputs) =>
        this.paymentCodec.signTransaction({ inputs, outputs })
      );
      this.persist({
        ...this.state,
        changeIndex: usedChange ? changeIndex + 1 : changeIndex,
        pending: [
          ...this.state.pending,
          {
            txid: tx.txid,
            raw: tx.raw,
            inputs: plan.inputs.map(({ txid, outIdx }) => ({ txid, outIdx })),
          },
        ],
        sends: [
          ...this.state.sends,
          {
            txid: tx.txid,
            recipient: tokenId ? `burn:${tokenId}` : "burn",
            value: params.amountAtoms.toString(),
            fee: plan.fee.toString(),
            recordedAt: Date.now(),
          },
        ],
      });
      this.inFlight.add(tx.txid);
      this.markClaims();
      return tx;
    });
    if (params.broadcast === false) {
      return this.finalizeUnbroadcastSigned(signed, params.onSigned);
    }
    return this.broadcastSigned(signed, params.onSigned, (coins, rate) =>
      planLotusOutputs(coins, [burnOutput], rate, undefined, this.chain).fee
    );
  }

  /** 32-byte lowercase hex chain ID for this wallet's Lotus network. */
  get chainId(): string {
    return this.chain.chainId;
  }

  /** Active Lotus chain descriptor for transaction framing and signing. */
  get chainDescriptor(): LotusChainDescriptor {
    return this.chain;
  }

  /** Contract signature schemes this wallet signs natively. */
  readonly supportedSignatureSchemes: readonly LotusContractSignatureScheme[] =
    NATIVE_CONTRACT_SIGNATURE_SCHEMES;

  /** Check whether this wallet natively supports signing the given artifact signature scheme. */
  supportsSignatureScheme(scheme: string): scheme is LotusContractSignatureScheme {
    return isNativeContractSignatureScheme(scheme);
  }

  /** Primary BIP-340 x-only public key (32-byte lowercase hex) at receive index 0. */
  get primaryPublicKeyHex(): string {
    return toHex(lotusXOnlyKey(this.secretAt(0, 0)));
  }

  /**
   * Deterministically derive the wallet's public key hex for a supported contract
   * signature scheme (`bip340-signature`, `secp256k1-ecdsa-signature`,
   * `p256-signature`, or `ed25519-signature`). Fails closed on unsupported schemes.
   */
  publicKeyForScheme(
    scheme: string,
    index = 0,
    branch: 0 | 1 = 0
  ): string {
    if (!isNativeContractSignatureScheme(scheme)) {
      throw new Error(`Unsupported contract signature scheme "${scheme}".`);
    }
    if (!Number.isSafeInteger(index) || index < 0) {
      throw new RangeError("Derivation index must be a non-negative safe integer.");
    }
    if (branch !== 0 && branch !== 1) {
      throw new RangeError("Derivation branch must be 0 (receive) or 1 (change).");
    }
    const baseSecret = this.secretAt(branch, index);
    const schemeSecret = deriveSchemeSecret(scheme, baseSecret);
    try {
      return toHex(deriveSchemePublicKey(scheme, schemeSecret));
    } finally {
      schemeSecret.fill(0);
      baseSecret.fill(0);
    }
  }

  private normalizeWatchedOrigin(origin: string): string | undefined {
    if (typeof origin !== "string" || !origin.trim()) return undefined;
    try {
      const parsed = new URL(origin.trim());
      return normalizeOrigin(parsed.origin);
    } catch {
      return undefined;
    }
  }

  private discoverSignedInOrigins(): string[] {
    const origins = new Set<string>();
    for (const origin of this.state.watchedOrigins ?? []) {
      const normalized = this.normalizeWatchedOrigin(origin);
      if (normalized) origins.add(normalized);
    }
    for (const origin of this.watchedOriginSet) {
      origins.add(origin);
    }
    try {
      const storage = (globalThis as { localStorage?: Storage }).localStorage;
      if (storage && typeof storage.length === "number" && typeof storage.key === "function") {
        const prefix = `browser-connect:auth-grants:1:${this.checkpoint.hash}:`;
        for (let i = 0; i < storage.length; i++) {
          const key = storage.key(i);
          if (!key || !key.startsWith(prefix)) continue;
          const raw = storage.getItem(key);
          if (!raw) continue;
          let parsed: unknown;
          try {
            parsed = JSON.parse(raw);
          } catch {
            continue;
          }
          if (!Array.isArray(parsed)) continue;
          for (const grant of parsed) {
            if (
              !grant ||
              typeof grant !== "object" ||
              typeof (grant as { origin?: unknown }).origin !== "string" ||
              typeof (grant as { pubkey?: unknown }).pubkey !== "string"
            ) {
              continue;
            }
            const normalized = this.normalizeWatchedOrigin((grant as { origin: string }).origin);
            const grantPubkey = (grant as { pubkey: string }).pubkey.toLowerCase();
            if (!normalized || !HEX32_RE.test(grantPubkey)) continue;
            if (origins.has(normalized)) continue;
            try {
              const identity = deriveSlip13Identity(this.seedCopy, normalized, 0);
              try {
                if (identity.pubkey.toLowerCase() === grantPubkey) {
                  origins.add(normalized);
                }
              } finally {
                identity.dispose();
              }
            } catch {
              continue;
            }
          }
        }
      }
    } catch {
      // Ignore unavailable storage in non-browser or restricted environments.
    }
    return [...origins];
  }

  private deriveOriginIdentityRoots(origin: string): {
    readonly origin: string;
    readonly pubkey: string;
    readonly holderRoot: string;
    readonly keyhashRoot: string;
  } {
    const identity = deriveSlip13Identity(this.seedCopy, origin, 0);
    let pubkey: string;
    try {
      pubkey = identity.pubkey.toLowerCase();
    } finally {
      identity.dispose();
    }
    const pubBytes = fromHex(pubkey, 32);
    return {
      origin,
      pubkey,
      holderRoot: this.paymentCodec.holderWalletDestination(pubBytes).root,
      keyhashRoot: this.paymentCodec.keyhashDestination(pubBytes).root,
    };
  }

  private watchedOriginIdentityEntries(): readonly {
    readonly origin: string;
    readonly pubkey: string;
    readonly holderRoot: string;
    readonly keyhashRoot: string;
  }[] {
    const entries: {
      readonly origin: string;
      readonly pubkey: string;
      readonly holderRoot: string;
      readonly keyhashRoot: string;
    }[] = [];
    for (const origin of this.discoverSignedInOrigins()) {
      try {
        entries.push(this.deriveOriginIdentityRoots(origin));
      } catch {
        // Skip invalid/legacy persisted origins rejected by SLIP-13 derivation.
      }
    }
    return entries;
  }

  /**
   * Register a signed-in origin so Vase watches its SLIP-13 identity key addresses
   * (`HolderWallet<pubkey>` and `keyhash(pubkey)`), includes payouts in balance/history,
   * and can spend those coins without adding any separate key.
   */
  async watchOriginIdentity(origin: string): Promise<void> {
    const normalized = this.normalizeWatchedOrigin(origin);
    if (!normalized) return;
    this.watchedOriginSet.add(normalized);
    await this.exclusive(async () => {
      const existing = this.state.watchedOrigins ?? [];
      if (existing.includes(normalized)) return;
      this.persist({
        ...this.state,
        watchedOrigins: [...existing, normalized],
      });
    });
  }

  /** Check whether a 32-byte branch root belongs to any derived address or watched sign-in identity of this wallet. */
  ownsBranchRoot(rootHex: string): boolean {
    const normalized = rootHex.toLowerCase();
    for (let index = 0; index <= this.state.receiveIndex; index++) {
      if (this.rootAt(0, index) === normalized) return true;
    }
    for (let index = 0; index <= this.state.changeIndex; index++) {
      if (this.rootAt(1, index) === normalized) return true;
    }
    for (const entry of this.watchedOriginIdentityEntries()) {
      if (entry.holderRoot === normalized || entry.keyhashRoot === normalized) return true;
    }
    return false;
  }

  /**
   * Check whether a 32-byte BIP-340 x-only public key is controlled by this wallet's
   * derived HD keys or the `requestingOrigin` SLIP-13 identity key (matching the
   * exact signing scope of `signContractDigestForScheme`).
   */
  ownsSigningPublicKey(publicKeyHex: string, requestingOrigin?: string): boolean {
    if (typeof publicKeyHex !== "string" || !HEX32_RE.test(publicKeyHex)) return false;
    const target = publicKeyHex.toLowerCase();
    const matchesAt = (branch: 0 | 1, index: number): boolean => {
      const baseSecret = this.secretAt(branch, index);
      const schemeSecret = deriveSchemeSecret("bip340-signature", baseSecret);
      try {
        return toHex(deriveSchemePublicKey("bip340-signature", schemeSecret)) === target;
      } finally {
        schemeSecret.fill(0);
        baseSecret.fill(0);
      }
    };
    for (let index = 0; index <= this.state.receiveIndex; index++) {
      if (matchesAt(0, index)) return true;
    }
    for (let index = 0; index <= this.state.changeIndex; index++) {
      if (matchesAt(1, index)) return true;
    }
    const maxReceive = this.state.receiveIndex + ADDRESS_GAP;
    for (let index = this.state.receiveIndex + 1; index <= maxReceive; index++) {
      if (matchesAt(0, index)) return true;
    }
    if (requestingOrigin !== undefined) {
      const normalizedOrigin = this.normalizeWatchedOrigin(requestingOrigin);
      if (normalizedOrigin) {
        const identity = deriveSlip13Identity(this.seedCopy, normalizedOrigin, 0);
        try {
          if (identity.pubkey.toLowerCase() === target) return true;
        } finally {
          identity.dispose();
        }
      }
    }
    return false;
  }

  /** Parse a direct Lotus Bech32m address on this wallet's network and return its 32-byte branch root. */
  resolveRecipientRoot(address: string): string {
    const parsed = this.parseRecipientOrThrow(address);
    if (!parsed.root) {
      throw new Error("Contract outputs require a direct Lotus address");
    }
    return parsed.root;
  }

  /** Whether this wallet's indexer can fetch arbitrary transaction outputs from the node/Chronik. */
  get canResolveChainCoins(): boolean {
    return typeof this.indexer.listTransactionOutputs === "function";
  }

  /**
   * The transfer rules root (e.g. StandardTransferRules) that outputs of `tokenId` carry when this
   * wallet pays `needed` of it. `planCoFundedInputs` picks the coins by the same rule. A copy of the
   * token coin sent by a stranger does not count: see `chooseTokenCoins`. Rules other than the standard
   * ones are only what the coins carry: see `tokenHasTransferRules`.
   */
  async resolveTokenTransferRulesRoot(
    tokenId: string,
    needed = 0n,
    fits?: (rules: string | undefined) => boolean
  ): Promise<string | undefined> {
    const normalized = normalizeTokenIdHex(tokenId);
    // The view that also funds the payment. A cached list can miss the wallet's newest coins and
    // leave only the stranger's.
    const { coins } = await this.readPaymentView();
    const { rules } = chooseTokenCoins(
      coins.filter((coin) => coin.state === "unspent" && coin.tokenId === normalized),
      needed,
      fits
    );
    return rules;
  }

  /**
   * Whether all coins of `tokenId` are under the transfer rules `rulesRoot`. A coin does not prove it:
   * the holder of any coin without rules can move it under a branch of their own next to the user's.
   * The mints prove it, and after them a chain of upgrades that the old rules' own key signed
   * (`rulesReplacedBy`). Rules of the token that merely let the coins go, as a launch lock does, prove
   * nothing about the next ones. The standard rules need nobody's signature, so they are always safe.
   *
   * Without any mint there is no proof either way: then the answer is `unminted`.
   */
  async tokenHasTransferRules(tokenId: string, rulesRoot: string, unminted = false): Promise<boolean> {
    const rules = rulesRoot.toLowerCase();
    if (rules === UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT) return true;
    const normalized = normalizeTokenIdHex(tokenId);
    if (!this.indexer.tokenMintRules) return false;
    const minted = await this.indexer.tokenMintRules(normalized, this.chain);
    if (!minted) return unminted;
    if (minted.length === 0) return false;
    const seen = new Set<string>();
    const prove = async (root: string): Promise<boolean> => {
      if (minted.includes(root)) return true;
      if (seen.has(root) || !this.indexer.transactionsUnderRules) return false;
      seen.add(root);
      for await (const raw of this.indexer.transactionsUnderRules(normalized, root)) {
        const before = rulesReplacedBy(this.chain, raw, normalized, root);
        if (before && (await prove(before))) return true;
      }
      return false;
    };
    return prove(rules);
  }

  /**
   * Resolve an unspent coin output by outpoint (`prevTxid`, `prevIndex`) directly
   * from this wallet's own node/Chronik connection, ignoring any page-supplied coin.
   * Checks confirmed transaction outputs first, then mempool outputs via `hintBranchRoots`.
   * Throws (fail closed) if the outpoint is known spent.
   */
  async resolveInputCoin(
    prevTxid: string,
    prevIndex: number,
    hintBranchRoots?: readonly string[]
  ): Promise<LotusReadCoinOutput | undefined> {
    const normalizedTxid = prevTxid.toLowerCase();
    fromHex(normalizedTxid, 32);
    if (!Number.isSafeInteger(prevIndex) || prevIndex < 0 || prevIndex > 0xffffffff) {
      throw new RangeError("Input prevIndex must be a 32-bit unsigned integer.");
    }
    if (typeof this.indexer.listTransactionOutputs === "function") {
      const outputs = await this.indexer.listTransactionOutputs(normalizedTxid);
      const match = outputs.find((o) => o.outIdx === prevIndex);
      if (match) {
        if (match.spent) {
          throw new Error(`Contract input ${normalizedTxid}:${prevIndex} is already spent.`);
        }
        return {
          value: match.value,
          branches: [...match.branches],
          paths: match.paths.map((p) => [...p]),
          ...(match.tokenId ? { tokenId: match.tokenId } : {}),
          ...(match.stateRoot ? { stateRoot: match.stateRoot } : {}),
          ...(match.burn ? { burn: true } : {}),
        };
      }
    }
    if (typeof this.indexer.findUnconfirmedOutput === "function" && Array.isArray(hintBranchRoots)) {
      const tried = new Set<string>();
      for (const rawRoot of hintBranchRoots) {
        if (typeof rawRoot !== "string" || !HEX32_RE.test(rawRoot)) continue;
        const root = rawRoot.toLowerCase();
        if (tried.has(root)) continue;
        tried.add(root);
        const match = await this.indexer.findUnconfirmedOutput(root, normalizedTxid, prevIndex);
        if (match) {
          if (match.spent) {
            throw new Error(`Contract input ${normalizedTxid}:${prevIndex} is already spent.`);
          }
          return {
            value: match.value,
            branches: [...match.branches],
            paths: match.paths.map((p) => [...p]),
            ...(match.tokenId ? { tokenId: match.tokenId } : {}),
            ...(match.stateRoot ? { stateRoot: match.stateRoot } : {}),
            ...(match.burn ? { burn: true } : {}),
          };
        }
      }
    }
    return undefined;
  }

  /**
   * Resolve verified token metadata (`name`, `symbol`, `decimals`) for a token ID
   * from this wallet's own node/Chronik connection, never from an untrusted page.
   */
  async resolveTokenMetadata(tokenId: string): Promise<VerifiedTokenMetadata | undefined> {
    const normalized = typeof tokenId === "string" ? tokenId.trim().toLowerCase() : "";
    if (!HEX32_RE.test(normalized) || normalized === ZERO_TOKEN_HEX) return undefined;
    if (typeof this.indexer.getAssetMetadata !== "function") return undefined;
    try {
      const raw = await this.indexer.getAssetMetadata(normalized);
      return sanitizeVerifiedTokenMetadata(raw) ?? undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Resolve a confirmed unspent coin output by outpoint (`prevTxid`, `prevIndex`)
   * from Chronik for read-only contract inputs (`TXREADCOUNT` / `READCOIN`).
   * Returns `undefined` when the indexer does not expose transaction outputs or the
   * outpoint is absent; throws (fail closed) if the outpoint is known spent.
   */
  async resolveReadCoin(
    prevTxid: string,
    prevIndex: number
  ): Promise<LotusReadCoinOutput | undefined> {
    const normalizedTxid = prevTxid.toLowerCase();
    fromHex(normalizedTxid, 32);
    if (!Number.isSafeInteger(prevIndex) || prevIndex < 0 || prevIndex > 0xffffffff) {
      throw new RangeError("Read input prevIndex must be a 32-bit unsigned integer.");
    }
    if (typeof this.indexer.listTransactionOutputs !== "function") {
      return undefined;
    }
    const outputs = await this.indexer.listTransactionOutputs(normalizedTxid);
    const match = outputs.find((o) => o.outIdx === prevIndex);
    if (!match) return undefined;
    if (match.spent) {
      throw new Error(`Read-only input ${normalizedTxid}:${prevIndex} is already spent.`);
    }
    return {
      value: match.value,
      branches: [...match.branches],
      paths: match.paths.map((p) => [...p]),
      ...(match.tokenId ? { tokenId: match.tokenId } : {}),
      ...(match.stateRoot ? { stateRoot: match.stateRoot } : {}),
      ...(match.burn ? { burn: true } : {}),
    };
  }

  /**
   * Sign a 32-byte P01 signing digest for a smart-contract call under the requested
   * artifact signature scheme (`bip340-signature`, `secp256k1-ecdsa-signature`,
   * `p256-signature`, or `ed25519-signature`). Returns raw 64-byte scheme signature
   * bytes without any trailing sighash mode byte. Fails closed on unsupported schemes
   * (including `shrincs-signature` and ML-DSA) or uncontrolled `publicKeyHex`.
   */
  signContractDigestForScheme(
    scheme: string,
    digestHex: string,
    publicKeyHex?: string,
    requestingOrigin?: string
  ): Uint8Array {
    if (!isNativeContractSignatureScheme(scheme)) {
      throw new Error(`Unsupported contract signature scheme "${scheme}".`);
    }
    const digest = fromHex(digestHex.toLowerCase(), 32);
    const trySignAt = (branch: 0 | 1, index: number, target?: string): Uint8Array | undefined => {
      const baseSecret = this.secretAt(branch, index);
      const schemeSecret = deriveSchemeSecret(scheme, baseSecret);
      try {
        if (target !== undefined) {
          const pubHex = toHex(deriveSchemePublicKey(scheme, schemeSecret));
          if (pubHex !== target) return undefined;
        }
        return signDigestWithSchemeSecret(scheme, digest, schemeSecret);
      } finally {
        schemeSecret.fill(0);
        baseSecret.fill(0);
      }
    };

    if (publicKeyHex !== undefined) {
      const target = publicKeyHex.toLowerCase();
      fromHex(target, schemePublicKeyLength(scheme));
      const maxReceive = this.state.receiveIndex + ADDRESS_GAP;
      for (let index = 0; index <= this.state.receiveIndex; index++) {
        const sig = trySignAt(0, index, target);
        if (sig) return sig;
      }
      for (let index = 0; index <= this.state.changeIndex; index++) {
        const sig = trySignAt(1, index, target);
        if (sig) return sig;
      }
      for (let index = this.state.receiveIndex + 1; index <= maxReceive; index++) {
        const sig = trySignAt(0, index, target);
        if (sig) return sig;
      }
      if (scheme === "bip340-signature" && requestingOrigin !== undefined) {
        const normalizedOrigin = this.normalizeWatchedOrigin(requestingOrigin);
        if (normalizedOrigin) {
          const identity = deriveSlip13Identity(this.seedCopy, normalizedOrigin, 0);
          try {
            if (identity.pubkey.toLowerCase() === target) {
              return signDigestWithSchemeSecret("bip340-signature", digest, identity.secret);
            }
          } finally {
            identity.dispose();
          }
        }
      }
      throw new Error(`Wallet does not control ${scheme} signing key ${target.slice(0, 12)}…`);
    }
    const sig = trySignAt(0, 0);
    if (!sig) throw new Error(`Failed to sign ${scheme} contract digest.`);
    return sig;
  }

  /**
   * Sign a 32-byte P01 BIP-340 Schnorr digest for a smart-contract call.
   * When `publicKeyHex` is provided, locates the matching derived key (receive or change)
   * or the `requestingOrigin` SLIP-13 identity key, and fails closed if this wallet does
   * not control that key; otherwise signs with receive index 0.
   */
  signContractDigest(
    digestHex: string,
    publicKeyHex?: string,
    requestingOrigin?: string
  ): Uint8Array {
    return this.signContractDigestForScheme(
      "bip340-signature",
      digestHex,
      publicKeyHex,
      requestingOrigin
    );
  }

  /**
   * Which of this wallet's confirmed coins need renewing and by when, at the rate and lifespan
   * reported for their view. `undefined` when the node publishes no coin lifespan. The rule is `planCoinRenewal` of
   * `@givelotus/lotus-wallet`; nothing about it is decided here.
   */
  async coinRenewalPlan(): Promise<
    { readonly plan: CoinRenewalPlan<LotusCoin>; readonly lifespan: CoinLifespan } | undefined
  > {
    const view = await this.readRenewalView();
    if (!view) return undefined;
    const { lifespan, rates } = view;
    const coins = this.unspentCoins(view.coins, new Set());
    return { plan: planCoinRenewal({ coins, lifespan, rates }), lifespan };
  }

  /**
   * Renew every coin that needs it: spend the ageing coins back to a new address of this
   * wallet, as few new coins as the plan allows, and hand each transaction to the network.
   *
   * Safe to call after every sync and from several tabs: a coin a recorded transaction already
   * spends is never planned again, and the signing step runs under the wallet's cross-tab lock
   * against the stored record. A renewal the node refuses for its fee is planned again at the
   * rate it was refused with. One the node refuses for any other reason is dropped: the coin
   * was spent meanwhile, by another device of this wallet or, past its expiry height, by
   * someone else, and the next sync shows which.
   */
  async renewCoins(): Promise<CoinRenewalOutcome> {
    let view = await this.readRenewalView();
    if (!view)
      return {
        lifespan: undefined,
        renewed: [],
        failed: 0n,
        tooSmall: undefined,
        tokens: undefined,
        nextRenewalSeconds: undefined,
        earliestExpirySeconds: undefined,
      };
    await this.finishPending();
    if (this.unresolved) throw this.unresolved;
    const renewed: CoinRenewalOutcome["renewed"][number][] = [];
    const handled = new Set<string>();
    let failed = 0n;
    let plan = planCoinRenewal({ coins: this.unspentCoins(view.coins, handled), lifespan: view.lifespan, rates: view.rates });
    for (let attempt = 0; attempt < RENEWAL_FEE_ATTEMPTS && plan.transactions.length > 0; attempt += 1) {
      const snapshotIdentity = view.snapshotIdentity;
      let refreshNeeded = false;
      for (const renewal of plan.transactions) {
        const signed = await this.exclusive(async () => {
          if (this.coinSnapshotIdentity !== snapshotIdentity) return "stale" as const;
          // Another tab may have spent some of these since the plan was made.
          const claimed = this.claimed();
          if (renewal.inputs.some((coin) => claimed.has(outpointKey(coin)))) return undefined;
          const currentOutpoints = new Set(this.coinList.map(outpointKey));
          if (renewal.inputs.some((coin) => !currentOutpoints.has(outpointKey(coin)))) return "stale" as const;
          return this.signRenewal(renewal.inputs, renewal.outputValue, renewal.fee);
        });
        if (signed === "stale") {
          refreshNeeded = true;
          break;
        }
        if (!signed) continue;
        try {
          await this.broadcastSigned(signed, undefined);
          for (const coin of renewal.inputs) handled.add(outpointKey(coin));
          renewed.push({
            txid: signed.txid,
            value: renewal.outputValue,
            fee: renewal.fee,
            coins: renewal.inputs.length,
            lifeBlocks: renewal.lifeBlocks,
            lifeSeconds: renewal.lifeSeconds,
            atRisk: renewal.state !== "due",
          });
        } catch (reason) {
          if (reason instanceof LotusFeeChangedError) {
            // Stop using the old plan. Earlier successful renewals stay handled.
            refreshNeeded = true;
            break;
          }
          if (reason instanceof NativeTransactionRefusedError) {
            // A coin was spent meanwhile. The next sync says by whom.
            for (const coin of renewal.inputs) handled.add(outpointKey(coin));
            failed += renewal.value;
            continue;
          }
          throw reason;
        }
      }
      if (!refreshNeeded) break;
      const refreshed = await this.readRenewalView().catch((error) => {
        if (error instanceof LotusSnapshotExpired ||
            (error instanceof DOMException && error.name === "TimeoutError")) return undefined;
        throw error;
      });
      if (!refreshed) {
        const remaining = new Set(this.unspentCoins(this.coinList, handled).map(outpointKey));
        for (const { inputs } of plan.transactions) {
          for (const coin of inputs) if (remaining.has(outpointKey(coin))) failed += coin.value;
        }
        break;
      }
      view = refreshed;
      plan = planCoinRenewal({ coins: this.unspentCoins(view.coins, handled), lifespan: view.lifespan, rates: view.rates });
      if (attempt === RENEWAL_FEE_ATTEMPTS - 1)
        failed += plan.transactions.reduce((sum, renewal) => sum + renewal.value, 0n);
    }
    const { lifespan } = view;
    const seconds = (rows: readonly { readonly expiry: { readonly secondsLeft: number } }[]) =>
      Math.min(...rows.map((row) => row.expiry.secondsLeft));
    const held = this.unspentCoins(view.coins, handled).filter(
      (coin) => coin.expiryHeight !== undefined && coin.value > 0n
    );
    return {
      lifespan,
      renewed,
      failed,
      tooSmall:
        plan.tooSmall.length > 0
          ? {
              value: plan.tooSmall.reduce((sum, row) => sum + row.coin.value, 0n),
              coins: plan.tooSmall.length,
              secondsLeft: seconds(plan.tooSmall),
            }
          : undefined,
      tokens:
        plan.tokens.length > 0 ? { coins: plan.tokens.length, secondsLeft: seconds(plan.tokens) } : undefined,
      nextRenewalSeconds:
        plan.nextRenewalHeight !== undefined
          ? Math.max(0, plan.nextRenewalHeight - lifespan.height) * lifespan.targetBlockIntervalSeconds
          : undefined,
      earliestExpirySeconds:
        held.length > 0
          ? (Math.min(...held.map((coin) => coin.expiryHeight!)) - lifespan.height - 1) *
            lifespan.targetBlockIntervalSeconds
          : undefined,
    };
  }

  /** Sign and record the spend of `coins` back to a new address of this wallet. Runs under the wallet's lock. */
  private signRenewal(coins: readonly LotusCoin[], value: bigint, fee: bigint) {
    const changeIndex = this.state.changeIndex;
    const tx = this.withResolvedInputSecrets(coins, (inputs) =>
      this.paymentCodec.signPayment({ inputs, outputs: [{ value, root: this.rootAt(1, changeIndex) }] })
    );
    this.persist({
      ...this.state,
      changeIndex: changeIndex + 1,
      pending: [
        ...this.state.pending,
        { txid: tx.txid, raw: tx.raw, inputs: coins.map(({ txid, outIdx }) => ({ txid, outIdx })) },
      ],
      sends: [
        ...this.state.sends,
        {
          txid: tx.txid,
          recipient: COIN_RENEWAL_RECIPIENT,
          value: value.toString(),
          fee: fee.toString(),
          recordedAt: Date.now(),
          purpose: "coin-renewal",
        },
      ],
    });
    this.inFlight.add(tx.txid);
    this.markClaims();
    return tx;
  }

  /** The coins that the recorded lock of a cross-chain swap spends: `txid:vout` and the value of each one. */
  swapLockInputs(lockTxid: string): Record<string, string> | undefined {
    const send = this.pendingSends().find((row) => row.txid === lockTxid);
    if (!send) return undefined;
    const values = new Map(this.coinList.map((coin) => [outpointKey(coin), coin.value]));
    return Object.fromEntries(send.inputs.map((o) => [`${o.txid}:${o.outIdx}`, (values.get(outpointKey(o)) ?? 0n).toString()]));
  }

  /** Send the lock of a cross-chain swap again when no node has it. Never once its refund time is over. */
  async resendSwapLock(lockTxid: string): Promise<void> {
    await this.finishPending(lockTxid);
  }

  /** The lock of a cross-chain swap can never be mined any more: its other coins are free. */
  async forgetSwapLock(lockTxid: string): Promise<void> {
    await this.exclusive(async () => this.dropPending(lockTxid));
  }

  /**
   * Spend `free`, coins of a swap lock that never got into a block, back to this wallet: the fewest that pay
   * their fee. Then no block can take the lock any more. Returns the transaction that spends one of them:
   * this one, or another payment of the user that already does.
   */
  async takeBackSwapLock(
    lockTxid: string,
    free: readonly { readonly txid: string; readonly vout: number }[],
    lockAtoms: bigint
  ): Promise<string> {
    const keys = new Set(free.map(({ txid, vout }) => outpointKey({ txid, outIdx: vout })));
    await this.finishPending();
    const { rate } = await this.readPaymentView();
    const signed = await this.exclusive(async () => {
      // Another swap lock that spends them is lost too: no node has it.
      const other = this.state.pending.find(
        (send) => !this.isSwapLock(send.txid) && send.inputs.some((o) => keys.has(outpointKey(o)))
      );
      if (other) return other;
      const coins = this.coinList
        .filter((row) => keys.has(outpointKey(row)))
        .map((coin) => ({ ...coin, state: "unspent" as const }))
        .sort(largestCoinFirst);
      if (coins.length === 0) throw new Error(`The coins of swap lock ${lockTxid} are not in this wallet.`);
      for (let count = 1; count <= coins.length; count += 1) {
        const inputs = coins.slice(0, count);
        const plan = planLotusMax(inputs, rate);
        if (!plan) continue;
        // The user can lose no more than the lock, and full blocks do not stay full.
        if (plan.fee >= lockAtoms) throw new Error("The network fee is higher than the lock is worth now. Vase waits until it is lower");
        const tx = this.signRenewal(inputs, plan.value, plan.fee);
        this.dropPending(lockTxid);
        return tx;
      }
      throw new Error(`The coins of swap lock ${lockTxid} are worth less than their fee.`);
    });
    if (this.inFlight.has(signed.txid)) await this.broadcastSigned(signed, undefined);
    return signed.txid;
  }

  private isUnsavedSwapLock(txid: string): boolean {
    return this.state.pending.some((send) => send.txid === txid && send.unsavedSince !== undefined);
  }

  /**
   * The swap of a lock is saved before the lock goes out. When that fails, for example because the storage of
   * the browser is full, the lock is not sent, and its coins are free: no swap would ever give them back.
   */
  private async saveSwapOfLock(
    transaction: ChainTransaction & { readonly txid: string },
    onSigned: ((signed: ChainTransaction) => Promise<void>) | undefined
  ): Promise<void> {
    const { txid } = transaction;
    try {
      await onSigned?.(transaction);
      await this.exclusive(async () =>
        this.persist({
          ...this.state,
          pending: this.state.pending.map((send) =>
            send.txid === txid ? { txid, raw: send.raw, inputs: send.inputs } : send
          ),
        })
      );
    } catch (reason) {
      await this.forgetSwapLock(txid);
      this.inFlight.delete(txid);
      throw reason;
    }
  }

  private isSwapLock(txid: string): boolean {
    return this.state.sends.some((row) => row.txid === txid && row.recipient.startsWith(SWAP_LOCK_LABEL));
  }

  private unspentCoins(coins: readonly LotusCoin[], except: ReadonlySet<string>): LotusCoin[] {
    const claimed = this.claimed();
    return coins.filter((coin) => {
      const key = outpointKey(coin);
      return (coin.txStatus === undefined || coin.txStatus === "confirmed") &&
        !claimed.has(key) && !except.has(key);
    });
  }

  private planOutputsAtRate(outputs: readonly LotusOutputSpec[], rate: FeeParameters, reviewedFee?: bigint): LotusSendPlan {
    return planLotusOutputs(this.coinList, outputs, rate, reviewedFee, this.chain);
  }

  /** Plan funding arbitrary Lotus outputs (e.g. deploying or funding a contract covenant) from wallet UTXOs. */
  async planOutputs(outputs: readonly LotusOutputSpec[]): Promise<LotusSendPlan> {
    if (outputs.length === 0) {
      throw new RangeError("At least one output is required");
    }
    const { coins, rate } = await this.readPaymentView();
    return planLotusOutputs(coins, outputs, rate, undefined, this.chain);
  }

  /** Construct, sign, and optionally broadcast a transaction funding arbitrary Lotus outputs. */
  async sendOutputs(params: {
    readonly outputs: readonly LotusOutputSpec[];
    readonly maxFee?: bigint;
    readonly expectedFee?: bigint;
    readonly broadcast?: boolean;
    readonly memoLabel?: string;
    readonly onSigned?: (signed: ChainTransaction) => Promise<void>;
  }): Promise<ChainTransaction> {
    if (params.outputs.length === 0) {
      throw new RangeError("At least one output is required");
    }
    await this.finishPending();
    const { rate, snapshotIdentity } = await this.readPaymentView();
    const signed = await this.exclusive(async () => {
      if (snapshotIdentity !== this.coinSnapshotIdentity) throw new LotusSnapshotExpired();
      const plan = this.planOutputsAtRate(params.outputs, rate, params.expectedFee);
      if (params.expectedFee !== undefined && plan.fee !== params.expectedFee)
        throw new LotusFeeChangedError(plan.fee);
      if (params.maxFee !== undefined && plan.fee > params.maxFee)
        throw new NativeFeeExceededError(plan.fee);
      const changeIndex = this.state.changeIndex;
      const outputs: LotusOutputSpec[] = [...params.outputs];
      let usedChange = false;
      if (plan.tokenChanges) {
        for (const [tokenId, changeAtoms] of Object.entries(plan.tokenChanges)) {
          if (changeAtoms > 0n) {
            outputs.push({
              kind: "spendable",
              value: changeAtoms,
              root: this.rootAt(1, changeIndex),
              tokenId,
            });
            usedChange = true;
          }
        }
      }
      if (plan.change !== undefined) {
        outputs.push({
          kind: "spendable",
          value: plan.change,
          root: this.rootAt(1, changeIndex),
        });
        usedChange = true;
      }
      const tx = this.withResolvedInputSecrets(plan.inputs, (inputs) =>
        this.paymentCodec.signTransaction({ inputs, outputs })
      );
      const nativeTotal = params.outputs
        .filter((o) => !o.tokenId)
        .reduce((sum, o) => sum + o.value, 0n);
      this.persist({
        ...this.state,
        changeIndex: usedChange ? changeIndex + 1 : changeIndex,
        pending: [
          ...this.state.pending,
          {
            txid: tx.txid,
            raw: tx.raw,
            inputs: plan.inputs.map(({ txid, outIdx }) => ({ txid, outIdx })),
            ...(params.onSigned && params.memoLabel?.startsWith(SWAP_LOCK_LABEL) ? { unsavedSince: Date.now() } : {}),
          },
        ],
        sends: [
          ...this.state.sends,
          {
            txid: tx.txid,
            recipient: params.memoLabel ?? "contract",
            value: nativeTotal.toString(),
            fee: plan.fee.toString(),
            recordedAt: Date.now(),
          },
        ],
      });
      this.inFlight.add(tx.txid);
      this.markClaims();
      return tx;
    });
    if (params.broadcast === false) {
      return this.finalizeUnbroadcastSigned(signed, params.onSigned);
    }
    return this.broadcastSigned(signed, params.onSigned, (coins, rate) =>
      planLotusOutputs(coins, params.outputs, rate, undefined, this.chain).fee
    );
  }

  /** Broadcast (or return unbroadcast) an already-finalized P01 contract transaction. */
  async broadcastRawTransaction(params: {
    readonly txid: string;
    readonly rawHex: string;
    readonly broadcast?: boolean;
  }): Promise<ChainTransaction> {
    const rawTx = hexToBytes(params.rawHex);
    if (params.broadcast === false) {
      return {
        txHash: params.txid,
        txid: params.txid,
        rawTransactions: [params.rawHex],
        rawTx,
        broadcast: false,
      };
    }
    await this.indexer.broadcast(params.rawHex, params.txid);
    return {
      txHash: params.txid,
      txid: params.txid,
      rawTransactions: [params.rawHex],
      rawTx,
      broadcast: true,
    };
  }

  /**
   * Select a spendable native UTXO outpoint suitable as a singleton token genesis
   * input (e.g. `MatchThreadMint`), preferring the largest native coin `>= minAtoms`
   * or falling back to the largest native coin available.
   */
  async selectFundingOutpoint(minAtoms = 0n): Promise<{
    readonly txid: string;
    readonly vout: number;
    readonly valueAtoms: bigint;
  }> {
    const { coins } = await this.readPaymentView();
    const nativeCoins = coins
      .filter((coin) => !coin.tokenId && coin.value > 0n)
      .sort((a, b) => (b.value > a.value ? 1 : b.value < a.value ? -1 : 0));
    if (nativeCoins.length === 0) {
      throw new LotusInsufficientFundsError(
        "Wallet has no spendable native XPI coins available for funding."
      );
    }
    const preferred = nativeCoins.find((coin) => coin.value >= minAtoms) ?? nativeCoins[0];
    return {
      txid: preferred.txid.toLowerCase(),
      vout: preferred.outIdx,
      valueAtoms: preferred.value,
    };
  }

  /**
   * Select wallet token and/or native XPI UTXOs to co-fund a contractCall where
   * requested outputs + relay fee exceed the spent contract inputs.
   */
  async planCoFundedInputs(params: {
    readonly deficitAtoms: bigint;
    readonly nativeSurplusAtoms?: bigint;
    readonly tokenDeficits?: ReadonlyMap<string, bigint> | Readonly<Record<string, bigint>>;
    /** Whether the token outputs of this call can carry these transfer rules. */
    readonly tokenRulesFit?: (tokenId: string, rules: string | undefined) => boolean;
    readonly allowedTransferRulesRoots?: ReadonlySet<string>;
    readonly feeForShape?: (
      walletInputCount: number,
      hasChange: boolean,
      rate: FeeParameters
    ) => bigint;
    readonly feeForFundingShape?: (shape: {
      readonly walletTokenCoins: readonly (LotusCoin & { readonly root: string; readonly script?: Uint8Array })[];
      readonly walletNativeCount: number;
      readonly hasNativeChange: boolean;
      readonly tokenChanges: readonly {
        readonly tokenId: string;
        readonly value: bigint;
        readonly transferRulesRoot?: string;
      }[];
      readonly rate: FeeParameters;
    }) => bigint;
    readonly maxInputs?: number;
    readonly excludedOutpoints?: ReadonlySet<string>;
    readonly requiredOutpoints?: readonly { readonly txid: string; readonly outIdx: number }[];
  }): Promise<{
    readonly selectedCoins: readonly (LotusCoin & { readonly root: string; readonly script?: Uint8Array })[];
    readonly selectedTokenCoins: readonly (LotusCoin & { readonly root: string; readonly script?: Uint8Array })[];
    readonly selectedNativeCoins: readonly (LotusCoin & { readonly root: string; readonly script?: Uint8Array })[];
    readonly walletInTotal: bigint;
    readonly walletTokenInTotals: Readonly<Record<string, bigint>>;
    readonly tokenChanges: readonly {
      readonly tokenId: string;
      readonly value: bigint;
      readonly transferRulesRoot?: string;
    }[];
    readonly changeRoot: string;
    readonly changeAtoms: bigint;
    readonly feeAtoms: bigint;
    readonly rate: FeeParameters;
    readonly chain: LotusChainDescriptor;
  }> {
    if (params.deficitAtoms < 0n) {
      throw new RangeError("Co-funding deficitAtoms must be non-negative");
    }
    const nativeSurplus = params.nativeSurplusAtoms ?? 0n;
    if (nativeSurplus < 0n) {
      throw new RangeError("Co-funding nativeSurplusAtoms must be non-negative");
    }
    if (params.deficitAtoms > 0n && nativeSurplus > 0n) {
      throw new RangeError("Co-funding deficitAtoms and nativeSurplusAtoms cannot both be positive");
    }
    const maxWalletInputs = Math.min(
      params.maxInputs ?? LOTUS_MAX_INPUTS - 1,
      LOTUS_MAX_INPUTS
    );
    if (!Number.isSafeInteger(maxWalletInputs) || maxWalletInputs < 0) {
      throw new Error("Too many inputs: C06 caps total inputs (including read-only inputs) at 256.");
    }
    const { coins, rate } = await this.readPaymentView();
    const changeRoot = this.rootAt(1, this.state.changeIndex);

    const resolveWalletCoinMeta = (
      coin: LotusCoin
    ): (LotusCoin & { readonly root: string; readonly script?: Uint8Array }) | undefined => {
      let root: string | undefined;
      let script: Uint8Array | undefined;
      if (coin.origin === "payment-code") {
        root = coin.paymentCodeMeta?.destinationRoot;
      } else if (coin.origin === "origin-identity" && coin.identityOrigin) {
        const entry = this.deriveOriginIdentityRoots(coin.identityOrigin);
        const pub = fromHex(entry.pubkey, 32);
        if (coin.spendTemplate === "holder-wallet") {
          root = entry.holderRoot;
          script = lotusHolderWalletProgram(pub);
        } else {
          root = entry.keyhashRoot;
          script = lotusKeyhashProgram(lotusKeyhash(pub));
        }
      } else if (coin.secret) {
        const pub = lotusXOnlyKey(coin.secret);
        root = this.paymentCodec.keyhashDestination(pub).root;
        script = lotusKeyhashProgram(lotusKeyhash(pub));
      }
      if (!root) return undefined;
      return { ...coin, root, ...(script ? { script } : {}) };
    };

    const deficitEntries: [string, bigint][] = [];
    if (params.tokenDeficits instanceof Map) {
      for (const [tid, amt] of params.tokenDeficits.entries()) {
        if (amt > 0n) deficitEntries.push([normalizeTokenIdHex(tid), amt]);
      }
    } else if (params.tokenDeficits && typeof params.tokenDeficits === "object") {
      for (const [tid, amt] of Object.entries(params.tokenDeficits)) {
        if (amt > 0n) deficitEntries.push([normalizeTokenIdHex(tid), amt]);
      }
    }

    const selectedTokenCoins: (LotusCoin & { readonly root: string; readonly script?: Uint8Array })[] = [];
    const walletTokenInTotals: Record<string, bigint> = {};
    const tokenChanges: {
      readonly tokenId: string;
      readonly value: bigint;
      readonly transferRulesRoot?: string;
    }[] = [];

    for (const [tokenId, needed] of deficitEntries) {
      const { rules: rulesRoot, coins: tokenCandidates } = chooseTokenCoins(
        coins.filter(
          (coin) =>
            coin.state === "unspent" &&
            coin.tokenId === tokenId &&
            !params.excludedOutpoints?.has(outpointKey(coin)) &&
            (!coin.transferRulesRoot ||
              coin.transferRulesRoot === UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT ||
              Boolean(params.allowedTransferRulesRoots?.has(coin.transferRulesRoot)))
        ),
        needed,
        (rules) => params.tokenRulesFit?.(tokenId, rules) ?? true
      );

      let tokenTotal = 0n;
      for (const coin of tokenCandidates) {
        if (selectedTokenCoins.length >= maxWalletInputs) break;
        const resolved = resolveWalletCoinMeta(coin);
        if (!resolved) continue;
        selectedTokenCoins.push(resolved);
        tokenTotal += resolved.value;
        if (tokenTotal >= needed) break;
      }
      if (tokenTotal < needed) {
        throw recordWalletFailure(
          new Error(`Insufficient token balance for ${tokenId} (needed ${needed}, available ${tokenTotal}).`),
          { diagnosis: "insufficient-funds" }
        );
      }
      walletTokenInTotals[tokenId] = tokenTotal;
      if (tokenTotal > needed) {
        tokenChanges.push({
          tokenId,
          value: tokenTotal - needed,
          ...(rulesRoot ? { transferRulesRoot: rulesRoot } : {}),
        });
      }
    }

    const computeFee = (walletNativeCount: number, hasNativeChange: boolean): bigint => {
      if (params.feeForFundingShape) {
        return params.feeForFundingShape({
          walletTokenCoins: selectedTokenCoins,
          walletNativeCount,
          hasNativeChange,
          tokenChanges,
          rate,
        });
      }
      if (!params.feeForShape) {
        throw new Error("planCoFundedInputs requires feeForShape or feeForFundingShape.");
      }
      return params.feeForShape(selectedTokenCoins.length + walletNativeCount, hasNativeChange, rate);
    };

    const hasRequiredOutpoints =
      Array.isArray(params.requiredOutpoints) && params.requiredOutpoints.length > 0;

    // If contract inputs already provide native XPI surplus covering the full fee
    // (including any token funding inputs and token change outputs), no native wallet coin is needed
    // unless specific wallet outpoints were explicitly required.
    if (!hasRequiredOutpoints && params.deficitAtoms === 0n && nativeSurplus > 0n) {
      const feeNoNative = computeFee(0, false);
      if (nativeSurplus >= feeNoNative) {
        return {
          selectedCoins: selectedTokenCoins,
          selectedTokenCoins,
          selectedNativeCoins: [],
          walletInTotal: 0n,
          walletTokenInTotals,
          tokenChanges,
          changeRoot,
          changeAtoms: 0n,
          feeAtoms: nativeSurplus,
          rate,
          chain: this.chain,
        };
      }
    }

    const remainingNativeSlots = maxWalletInputs - selectedTokenCoins.length;
    if (remainingNativeSlots <= 0) {
      throw new Error("Too many inputs: C06 caps total inputs (including read-only inputs) at 256.");
    }

    const nativeCoins = coins
      .filter(
        (coin) =>
          coin.state === "unspent" &&
          !coin.tokenId &&
          coin.value > 0n &&
          !params.excludedOutpoints?.has(outpointKey(coin))
      )
      .sort((a, b) => (b.value > a.value ? 1 : b.value < a.value ? -1 : 0));

    const selectedNative: (LotusCoin & { readonly root: string; readonly script?: Uint8Array })[] = [];
    let walletInTotal = 0n;

    const requiredKeys = new Set<string>();
    if (params.requiredOutpoints && params.requiredOutpoints.length > 0) {
      const byKey = new Map<string, LotusCoin>();
      for (const coin of nativeCoins) {
        byKey.set(outpointKey(coin), coin);
      }
      for (const req of params.requiredOutpoints) {
        const key = `${req.txid.toLowerCase()}:${req.outIdx}`;
        if (requiredKeys.has(key)) continue;
        if (selectedNative.length >= remainingNativeSlots) {
          throw new Error("Too many required wallet outpoints for C06 input cap.");
        }
        const match = byKey.get(key);
        if (!match) {
          throw new LotusInsufficientFundsError(
            `Required wallet funding outpoint ${key} was not found or is already spent.`
          );
        }
        const resolved = resolveWalletCoinMeta(match);
        if (!resolved) {
          throw new Error(`Required wallet funding outpoint ${key} cannot be signed by this wallet.`);
        }
        requiredKeys.add(key);
        selectedNative.push(resolved);
        walletInTotal += resolved.value;
      }
    }

    const tryFinalize = () => {
      if (selectedNative.length === 0) return null;
      const available = walletInTotal + nativeSurplus;
      const feeWithChange = computeFee(selectedNative.length, true);
      if (available >= params.deficitAtoms + feeWithChange + rate.dustLimitAtoms) {
        const changeAtoms = available - params.deficitAtoms - feeWithChange;
        return {
          selectedCoins: [...selectedTokenCoins, ...selectedNative],
          selectedTokenCoins,
          selectedNativeCoins: selectedNative,
          walletInTotal,
          walletTokenInTotals,
          tokenChanges,
          changeRoot,
          changeAtoms,
          feeAtoms: feeWithChange,
          rate,
          chain: this.chain,
        };
      }

      const feeNoChange = computeFee(selectedNative.length, false);
      if (available >= params.deficitAtoms + feeNoChange) {
        return {
          selectedCoins: [...selectedTokenCoins, ...selectedNative],
          selectedTokenCoins,
          selectedNativeCoins: selectedNative,
          walletInTotal,
          walletTokenInTotals,
          tokenChanges,
          changeRoot,
          changeAtoms: 0n,
          feeAtoms: available - params.deficitAtoms,
          rate,
          chain: this.chain,
        };
      }
      return null;
    };

    const initialPlan = tryFinalize();
    if (initialPlan) return initialPlan;

    for (const coin of nativeCoins) {
      if (requiredKeys.has(outpointKey(coin))) continue;
      if (selectedNative.length >= remainingNativeSlots) break;
      const resolved = resolveWalletCoinMeta(coin);
      if (!resolved) continue;
      selectedNative.push(resolved);
      walletInTotal += resolved.value;

      const plan = tryFinalize();
      if (plan) return plan;
    }

    const requiredFee = computeFee(Math.max(1, selectedNative.length), false);
    throw new LotusInsufficientFundsError(
      params.deficitAtoms,
      requiredFee,
      walletInTotal + nativeSurplus
    );
  }

  /**
   * Sign and optionally broadcast a co-funded multi-input P01 contract transaction,
   * recording spent wallet inputs and change index atomically under the wallet lock.
   */
  async signAndBroadcastCoFundedTransaction(params: {
    readonly selectedCoins: readonly LotusCoin[];
    readonly changeAtoms: bigint;
    readonly usedChange?: boolean;
    readonly nativeOutflowAtoms: bigint;
    readonly feeAtoms: bigint;
    readonly broadcast?: boolean;
    readonly memoLabel?: string;
    readonly buildAndSign: (
      resolvedInputs: readonly {
        readonly txid: string;
        readonly outIdx: number;
        readonly value: bigint;
        readonly tokenId?: string;
        readonly transferRulesRoot?: string;
        readonly spendTemplate?: "keyhash" | "holder-wallet";
        readonly secret: Uint8Array;
      }[],
      chain: LotusChainDescriptor
    ) => {
      readonly txid: string;
      readonly txHash: string;
      readonly rawHex: string;
      readonly rawTx: Uint8Array;
    };
  }): Promise<ChainTransaction> {
    await this.finishPending();
    const signed = await this.exclusive(async () => {
      const result = this.withResolvedInputSecrets(params.selectedCoins, (resolvedInputs) =>
        params.buildAndSign(resolvedInputs, this.chain)
      );
      const usedChange = params.usedChange ?? params.changeAtoms > 0n;
      const changeIndex = this.state.changeIndex;
      if (params.broadcast !== false) {
        this.persist({
          ...this.state,
          changeIndex: usedChange ? changeIndex + 1 : changeIndex,
          pending: [
            ...this.state.pending,
            {
              txid: result.txid,
              raw: result.rawHex,
              inputs: params.selectedCoins.map(({ txid, outIdx }) => ({ txid, outIdx })),
            },
          ],
          sends: [
            ...this.state.sends,
            {
              txid: result.txid,
              recipient: params.memoLabel ?? "contract",
              value: params.nativeOutflowAtoms.toString(),
              fee: params.feeAtoms.toString(),
              recordedAt: Date.now(),
            },
          ],
        });
        this.inFlight.add(result.txid);
        this.markClaims();
      }
      return result;
    });
    // The node refuses a call when somebody else was first. Nothing was sent, so the coins come back.
    const broadcastResult =
      params.broadcast === false
        ? await this.broadcastRawTransaction({ ...signed, broadcast: false })
        : await this.broadcastSigned({ txid: signed.txid, raw: signed.rawHex }, undefined);
    return {
      ...broadcastResult,
      txid: signed.txid,
      txHash: signed.txHash,
      rawTx: signed.rawTx,
    };
  }

  private async finalizeUnbroadcastSigned(
    signed: { readonly txid: string; readonly raw: string },
    onSigned?: (signed: ChainTransaction) => Promise<void>
  ): Promise<ChainTransaction> {
    const transaction = {
      txHash: signed.txid,
      txid: signed.txid,
      rawTransactions: [signed.raw],
      rawTx: hexToBytes(signed.raw),
      broadcast: false,
    };
    try {
      if (this.isUnsavedSwapLock(signed.txid)) await this.saveSwapOfLock(transaction, onSigned);
      else await onSigned?.(transaction);
    } finally {
      this.inFlight.delete(signed.txid);
    }
    return transaction;
  }

  /**
   * Hand a recorded payment to the node. When the node refuses it for its fee, the payment is
   * not in any mempool: its record and claim on the coins are removed. When `requote` is supplied,
   * the payment is repriced from a fresh confirmed view. A {@link LotusFeeChangedError} carries
   * that fee or the amount the node required, whichever is higher.
   */
  private async broadcastSigned(
    signed: { readonly txid: string; readonly raw: string },
    onSigned: ((signed: ChainTransaction) => Promise<void>) | undefined,
    requote?: (coins: readonly LotusCoin[], rate: FeeParameters) => bigint | Promise<bigint>
  ): Promise<ChainTransaction> {
    const transaction = {
      txHash: signed.txid,
      txid: signed.txid,
      rawTransactions: [signed.raw],
      rawTx: hexToBytes(signed.raw),
      broadcast: true,
    };
    const isUnsaved = this.isUnsavedSwapLock(signed.txid);
    if (isUnsaved) await this.saveSwapOfLock(transaction, onSigned);
    try {
      if (!isUnsaved) await onSigned?.(transaction);
      await this.indexer.broadcast(signed.raw, signed.txid);
    } catch (reason) {
      const refused = reason instanceof LotusBroadcastRefused ? reason : undefined;
      if (refused?.feeTooLow) {
        await this.exclusive(async () => this.dropPending(signed.txid));
        let fee = refused.feeTooLow.required;
        if (requote) {
          try {
            const { coins, rate } = await this.readPaymentView();
            const freshFee = await requote(coins, rate);
            if (freshFee > fee) fee = freshFee;
          } catch {
            // The node's required amount is still useful when a fresh quote is unavailable.
          }
        }
        throw recordWalletFailure(new LotusFeeChangedError(fee, true), {
          diagnosis: "admission-conflict",
        });
      }
      let state: "confirmed" | "pending" | "unknown";
      try {
        state = await this.transactionState(signed.txid);
      } catch (lookup) {
        this.unresolved = new NativeTransactionSubmissionError({
          transaction,
          reason: refused ? lookup : reason,
        });
        throw this.unresolved;
      }
      // The answer can be lost after the node took the call. Then it is sent, not failed.
      if (state === "unknown") {
        if (!refused) {
          this.unresolved = new NativeTransactionSubmissionError({ transaction, reason });
          throw this.unresolved;
        }
        await this.exclusive(async () => this.dropPending(signed.txid));
        throw new NativeTransactionRefusedError(refused.reason);
      }
      if (state === "confirmed") {
        await this.dropMined(signed.txid);
      }
    } finally {
      this.inFlight.delete(signed.txid);
    }
    return transaction;
  }

  /**
   * Resolve input secrets on demand for signing (deriving one-time secrets for recovered
   * payment-code coins just in time and wiping those ephemeral buffers immediately after).
   */
  private withResolvedInputSecrets<T>(
    coins: readonly LotusCoin[],
    sign: (
      inputs: readonly {
        readonly txid: string;
        readonly outIdx: number;
        readonly value: bigint;
        readonly tokenId?: string;
        readonly transferRulesRoot?: string;
        readonly stateRoot?: string;
        readonly spendTemplate?: "keyhash" | "holder-wallet";
        readonly secret: Uint8Array;
      }[]
    ) => T
  ): T {
    return LotusWallet.withInputSecrets(coins, () => this, sign);
  }

  private static withInputSecrets<T>(
    coins: readonly LotusCoin[],
    ownerOf: (coin: LotusCoin) => LotusWallet,
    sign: (
      inputs: readonly {
        readonly txid: string;
        readonly outIdx: number;
        readonly value: bigint;
        readonly tokenId?: string;
        readonly transferRulesRoot?: string;
        readonly stateRoot?: string;
        readonly spendTemplate?: "keyhash" | "holder-wallet";
        readonly secret: Uint8Array;
      }[]
    ) => T
  ): T {
    const ephemeralSecrets: Uint8Array[] = [];
    try {
      const resolved = coins.map((coin) => {
        const owner = ownerOf(coin);
        if (coin.origin === "origin-identity") {
          if (!coin.identityOrigin) {
            throw new Error("Origin-identity coin is missing its origin metadata");
          }
          const identity = deriveSlip13Identity(owner.seedCopy, coin.identityOrigin, 0);
          const secret = Uint8Array.from(identity.secret);
          identity.dispose();
          ephemeralSecrets.push(secret);
          return {
            txid: coin.txid,
            outIdx: coin.outIdx,
            value: coin.value,
            ...(coin.tokenId ? { tokenId: coin.tokenId } : {}),
            ...(coin.transferRulesRoot ? { transferRulesRoot: coin.transferRulesRoot } : {}),
            ...(coin.stateRoot ? { stateRoot: coin.stateRoot } : {}),
            spendTemplate: coin.spendTemplate ?? "keyhash",
            secret,
          };
        }
        if (coin.origin === "payment-code") {
          if (!coin.paymentCodeMeta) {
            throw new Error("Payment-code coin is missing public derivation metadata");
          }
          const recovered = recoverLotusPaymentCodeSpendKey(
            owner.chain,
            owner.paymentCodeBinding(),
            owner.paymentCode,
            owner.paymentCodeScanSecret,
            owner.paymentCodeSpendSecret,
            fromHex(coin.paymentCodeMeta.ephemeralPublicKeyHex, 32)
          );
          ephemeralSecrets.push(recovered.bytes);
          const root = owner.paymentCodec.keyhashDestination(
            lotusXOnlyKey(recovered.bytes)
          ).root;
          if (root !== coin.paymentCodeMeta.destinationRoot) {
            throw new Error("Recovered Lotus payment-code key does not match its output root");
          }
          return {
            txid: coin.txid,
            outIdx: coin.outIdx,
            value: coin.value,
            ...(coin.tokenId ? { tokenId: coin.tokenId } : {}),
            ...(coin.transferRulesRoot ? { transferRulesRoot: coin.transferRulesRoot } : {}),
            ...(coin.stateRoot ? { stateRoot: coin.stateRoot } : {}),
            secret: recovered.bytes,
          };
        }
        if (!coin.secret) {
          throw new Error(`Coin ${coin.txid}:${coin.outIdx} is missing its signing secret`);
        }
        return {
          txid: coin.txid,
          outIdx: coin.outIdx,
          value: coin.value,
          ...(coin.tokenId ? { tokenId: coin.tokenId } : {}),
          ...(coin.transferRulesRoot ? { transferRulesRoot: coin.transferRulesRoot } : {}),
          ...(coin.stateRoot ? { stateRoot: coin.stateRoot } : {}),
          secret: coin.secret,
        };
      });
      return sign(resolved);
    } finally {
      for (const secret of ephemeralSecrets) secret.fill(0);
    }
  }

  private paymentCodeOutputSpecs(
    code: LotusPaymentCode,
    value: bigint,
    ephemeralSecret?: Uint8Array
  ): readonly LotusOutputSpec[] {
    if (ephemeralSecret) {
      const outputs = createLotusPaymentCodeOutputs(
        this.chain,
        this.paymentCodeBinding(),
        code,
        ephemeralSecret,
        value
      );
      return [
        {
          kind: "burn",
          value: outputs.notification.value,
          branches: outputs.notification.branches.map(toHex),
        },
        { value: outputs.payment.value, root: toHex(outputs.payment.branches[0]!) },
      ];
    }
    // Planning needs exact output structure and size, not a derived destination.
    return [
      { kind: "burn", value: 0n, branches: ["01".repeat(32), "02".repeat(32), "03".repeat(32)] },
      { value, root: "00".repeat(32) },
    ];
  }

  private paymentCodeBinding() {
    const rpcGenesisByteOrder = this.indexer.paymentCodeApi?.rpcGenesisByteOrder;
    return {
      chainId: this.chain.chainId,
      genesis: this.chain.genesisHash,
      ...(rpcGenesisByteOrder ? { rpcGenesisByteOrder } : {}),
    };
  }

  private async recoverPaymentCodeOutputs(
    reader: LotusCoinReader,
    tip: number
  ): Promise<{ coins: readonly LotusCoin[]; pendingRoots: readonly string[] }> {
    const api = this.indexer.paymentCodeApi;
    if (!api) return { coins: [], pendingRoots: [] };
    const recovered = await fetchLotusPaymentCodeRecovery(
      api.base,
      this.chain,
      this.paymentCodeBinding(),
      this.paymentCode,
      this.paymentCodeScanSecret,
      this.paymentCodeSpendSecret,
      reader.paymentCodeFetch ?? api.fetcher
    );
    const active = new Set(recovered.activeNotificationOutpoints);
    const targets = new Map<string, StoredPaymentCodeTarget>();
    for (const target of this.state.paymentCodeTargets ?? []) {
      if (active.has(target.notificationOutpoint)) {
        targets.set(target.notificationOutpoint, target);
      }
    }
    for (const target of recovered.targets) {
      targets.set(target.notificationOutpoint, {
        notificationOutpoint: target.notificationOutpoint,
        ephemeralPublicKeyHex: toHex(target.ephemeralPublicKey),
        destinationRoot: toHex(target.destinationRoot),
        destinationAddress: target.destinationAddress,
      });
    }
    const targetsByRoot = new Map<string, StoredPaymentCodeTarget>();
    for (const target of targets.values()) targetsByRoot.set(target.destinationRoot, target);
    const pendingRoots: string[] = [];
    for (const target of recovered.pendingTargets) {
      const destinationRoot = toHex(target.destinationRoot);
      pendingRoots.push(destinationRoot);
      targetsByRoot.set(destinationRoot, {
        notificationOutpoint: target.notificationOutpoint,
        ephemeralPublicKeyHex: toHex(target.ephemeralPublicKey),
        destinationRoot,
        destinationAddress: target.destinationAddress,
      });
    }
    const parsedCoins = new Map<string, LotusCoin>();
    for (const item of recovered.spendableOutputs) {
      const record = item.record as
        | {
            txid?: unknown;
            out_idx?: unknown;
            value?: unknown;
            flags?: unknown;
            token_id?: unknown;
            has_token?: unknown;
            has_state?: unknown;
            state_root?: unknown;
            is_burn?: unknown;
            branches?: unknown;
            paths?: unknown;
            spend?: unknown;
            tx_status?: unknown;
            expiry_height?: unknown;
            creation?: { height?: unknown; tx_index?: unknown };
          }
        | undefined;
      const parseNonNegativeInt = (raw: unknown): number => {
        if (typeof raw === "number") {
          return Number.isSafeInteger(raw) && raw >= 0 ? raw : Number.NaN;
        }
        if (typeof raw === "string" && raw.length <= 20 && /^(0|[1-9]\d*)$/.test(raw)) {
          const parsed = Number(raw);
          return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : Number.NaN;
        }
        return Number.NaN;
      };
      const outIdx = parseNonNegativeInt(record?.out_idx);
      const height = parseNonNegativeInt(record?.creation?.height);
      const txIndex = parseNonNegativeInt(record?.creation?.tx_index);
      const txStatus = normalizeLotusCoinStatus(record?.tx_status, "confirmed");
      const confirmed = txStatus === "confirmed";
      const isPlainFlags = record?.flags === 0 || record?.flags === "0";
      const isStatefulNativeFlags = record?.flags === 4 || record?.flags === "4";
      const hasState = isStatefulNativeFlags;
      const stateRoot =
        hasState &&
        typeof record?.state_root === "string" &&
        /^[0-9a-f]{64}$/.test(record.state_root) &&
        record.state_root !== "00".repeat(32)
          ? record.state_root
          : undefined;
      const stateValid = hasState ? record?.has_state === true && stateRoot !== undefined : record?.has_state !== true;
      const isSingleKeyhashPath =
        Array.isArray(record?.paths) &&
        record.paths.length === 1 &&
        Array.isArray(record.paths[0]) &&
        record.paths[0].length === 1 &&
        (record.paths[0][0] === 0 || record.paths[0][0] === "0");
      if (
        !record ||
        typeof record.txid !== "string" ||
        !/^[0-9a-f]{64}$/.test(record.txid) ||
        !Number.isSafeInteger(outIdx) ||
        outIdx < 0 ||
        outIdx > 0xffffffff ||
        typeof record.value !== "string" ||
        record.value.length > 20 ||
        !/^(0|[1-9]\d*)$/.test(record.value) ||
        (!isPlainFlags && !isStatefulNativeFlags) ||
        record.token_id !== "00".repeat(32) ||
        record.has_token === true ||
        !stateValid ||
        record.is_burn === true ||
        record.spend !== null ||
        !Array.isArray(record.branches) ||
        record.branches.length !== 1 ||
        typeof record.branches[0] !== "string" ||
        !isSingleKeyhashPath ||
        (confirmed
          ? !Number.isSafeInteger(height) || height > tip || !Number.isSafeInteger(txIndex)
          : (record.creation !== null && record.creation !== undefined) || (record.expiry_height !== null && record.expiry_height !== undefined))
      )
        continue;
      const value = BigInt(record.value);
      if (value <= 0n || value > LOTUS_MAX_MONEY) continue;
      const target = targetsByRoot.get(record.branches[0]);
      if (!target) continue;
      const coinbase = confirmed && txIndex === 0;
      if (coinbase && tip + 1 - height < LOTUS_COINBASE_MATURITY) continue;
      const expiryHeight = parseNonNegativeInt(record.expiry_height);
      const coin: LotusCoin = {
        txid: record.txid,
        outIdx,
        value,
        ...(stateRoot ? { stateRoot } : {}),
        ...(confirmed && expiryHeight >= height ? { expiryHeight } : {}),
        txStatus,
        origin: "payment-code",
        state: "unspent",
        paymentCodeMeta: {
          ephemeralPublicKeyHex: target.ephemeralPublicKeyHex,
          destinationRoot: target.destinationRoot,
        },
      };
      parsedCoins.set(outpointKey(coin), coin);
    }
    await this.exclusive(async () => {
      if (this.state.paymentCodeSnapshot === recovered.snapshotToken) return;
      this.persist({
        ...this.state,
        paymentCodeTargets: [...targets.values()],
        activePaymentCodeNotifications: [...active].sort(),
        paymentCodeSnapshot: recovered.snapshotToken,
      });
    });
    return { coins: [...parsedCoins.values()], pendingRoots };
  }

  /**
   * Ask the node about every recorded send, and send again what it lacks. The lock of a cross-chain
   * swap is sent again only by name (`swapLock`): once the refund time is over the other side can have
   * their own coins back, and would take ours too. Only the check of the swaps knows that time.
   */
  private async finishPending(swapLock?: string): Promise<void> {
    let unresolved: NativeTransactionSubmissionError | undefined;
    const pending = await this.exclusive(async () => this.state.pending);
    const actionable = pending.filter((send) => !this.inFlight.has(send.txid));
    if (actionable.length === 0) {
      this.unresolved = undefined;
      return;
    }
    let reader: Awaited<ReturnType<NonNullable<LotusIndexer["readSnapshot"]>>> | undefined;
    const ensureReader = async () => {
      if (!reader && this.indexer.readSnapshot) {
        reader = await this.indexer.readSnapshot(this.checkpoint);
      }
      return reader ?? this.indexer;
    };
    const readPendingState = async (txid: string) => {
      const current = await ensureReader();
      try {
        return await current.transactionState(txid);
      } catch (error) {
        if (error instanceof LotusSnapshotExpired && this.indexer.readSnapshot) {
          reader = await this.indexer.readSnapshot(this.checkpoint);
          return reader.transactionState(txid);
        }
        throw error;
      }
    };
    for (const send of actionable) {
      if (this.inFlight.has(send.txid)) continue;
      try {
        const state = await readPendingState(send.txid);
        if (state === "confirmed") {
          await this.dropMined(send.txid);
          continue;
        }
        if (state === "pending") continue;
        if (send.unsavedSince !== undefined) {
          if (Date.now() - send.unsavedSince > SWAP_SAVE_MS) await this.forgetSwapLock(send.txid);
          continue;
        }
        if (this.isSwapLock(send.txid) && send.txid !== swapLock) continue;
        try {
          await this.indexer.broadcast(send.raw, send.txid);
        } catch (reason) {
          if (!(reason instanceof LotusBroadcastRefused)) throw reason;
          // A payment refused for its fee is in no mempool; any other refusal is checked first.
          if (reason.feeTooLow || (await readPendingState(send.txid)) === "unknown")
            await this.exclusive(async () => this.dropPending(send.txid));
        }
      } catch (reason) {
        unresolved = new NativeTransactionSubmissionError({
          transaction: { txHash: send.txid, rawTransactions: [send.raw] },
          reason,
        });
      }
    }
    this.unresolved = unresolved;
  }

  private async transactionState(txid: string) {
    const reader = await this.indexer.readSnapshot?.(this.checkpoint);
    return (reader ?? this.indexer).transactionState(txid);
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    return runNativeTransactionExclusive(
      nativeTransactionAttemptKey({
        family: this.family,
        chainIdentifier: this.chainIdentifier,
        address: this.addressAt(0, 0),
      }),
      "single-realm",
      async () => {
        this.reload();
        this.markClaims();
        return operation();
      }
    );
  }

  private reload(): void {
    this.state = parseState(this.store.load(), this.chainIdentifier, this.checkpoint);
  }

  private persist(next: StoredState): void {
    this.store.save(JSON.stringify(next));
    this.state = next;
  }

  /** Record a signed send before it leaves: its bytes, the coins it claims, and what it pays. */
  private recordSend(
    tx: { readonly txid: string; readonly raw: string },
    plan: LotusSendPlan,
    payment: { readonly recipient: string; readonly value: bigint },
    usedChange: boolean,
    wallets?: readonly string[]
  ): void {
    this.persist({
      ...this.state,
      changeIndex: this.state.changeIndex + (usedChange ? 1 : 0),
      pending: [
        ...this.state.pending,
        {
          txid: tx.txid,
          raw: tx.raw,
          inputs: plan.inputs.map(({ txid, outIdx }) => ({ txid, outIdx })),
          ...(wallets && wallets.length > 1 ? { wallets } : {}),
        },
      ],
      sends: [
        ...this.state.sends,
        {
          txid: tx.txid,
          recipient: payment.recipient,
          value: payment.value.toString(),
          fee: plan.fee.toString(),
          recordedAt: Date.now(),
        },
      ],
    });
    this.inFlight.add(tx.txid);
    this.markClaims();
  }

  private async dropMined(txid: string): Promise<void> {
    const tip = await (await this.coinReader()).tipHeight();
    await this.exclusive(async () => this.dropPending(txid, tip));
  }

  /** `minedTip` is the tip of the index that says the send is mined; without it, it never was. */
  private dropPending(txid: string, minedTip?: number): void {
    const send = this.state.pending.find((row) => row.txid === txid);
    if (!send) return;
    const mined = minedTip !== undefined;
    if (!mined) {
      // A payment that is off must be off for every wallet that recorded it: one of them would
      // otherwise send it again, perhaps after it was paid another way.
      for (const address of send.wallets ?? []) {
        if (address === this.addressAt(0, 0)) continue;
        const store = this.store.peer?.(address);
        const text = store?.load();
        if (!store || text === undefined) continue;
        const state = parseState(text, this.chainIdentifier, this.checkpoint);
        store.save(JSON.stringify({
          ...state,
          pending: state.pending.filter((row) => row.txid !== txid),
          // It may have seen it mined before a reorg took it back.
          ...(state.mined ? { mined: state.mined.filter((row) => row.txid !== txid) } : {}),
          sends: state.sends.filter((row) => row.txid !== txid),
        }));
      }
    }
    const consumed = mined
      ? [
          ...new Map(
            [...this.state.consumedInputs, ...send.inputs].map((o) => [outpointKey(o), o])
          ).values(),
        ]
      : this.state.consumedInputs;
    this.persist({
      ...this.state,
      pending: this.state.pending.filter((row) => row.txid !== txid),
      consumedInputs: consumed,
      ...(mined
        ? {
            mined: [
              ...(this.state.mined ?? []).filter((row) => Date.now() - row.minedAt < MINED_SEND_KEPT_MS),
              { ...send, minedAt: Date.now(), tip: minedTip },
            ],
          }
        : {}),
      sends: mined ? this.state.sends : this.state.sends.filter((row) => row.txid !== txid),
    });
    this.markClaims();
  }

  /**
   * A mined send whose inputs the index lists as unspent was taken back by a reorg. It becomes
   * pending again, and `finishPending` asks the node. An index that is behind recalls nothing.
   * Inputs without the bytes of their send, from older versions of the wallet, are free at once:
   * if the index is wrong, the node refuses to spend them again.
   */
  private recallMined(unspent: ReadonlySet<string>, tip: number): boolean {
    const mined = this.state.mined ?? [];
    const recalled = mined.filter(
      (send) => tip >= (send.tip ?? 0) && send.inputs.some((o) => unspent.has(outpointKey(o)))
    );
    const kept = new Set(
      mined.filter((send) => !recalled.includes(send)).flatMap((send) => send.inputs.map(outpointKey))
    );
    const free = (o: Outpoint) => unspent.has(outpointKey(o)) && !kept.has(outpointKey(o));
    if (recalled.length === 0 && !this.state.consumedInputs.some(free)) return false;
    const inputs = new Set(recalled.flatMap((send) => send.inputs.map(outpointKey)));
    this.persist({
      ...this.state,
      pending: [
        ...this.state.pending,
        ...recalled.map(({ minedAt: _minedAt, tip: _tip, ...send }) => send),
      ],
      mined: mined.filter((send) => !recalled.includes(send)),
      consumedInputs: this.state.consumedInputs.filter(
        (o) => !inputs.has(outpointKey(o)) && !free(o)
      ),
    });
    return recalled.length > 0;
  }

  private claimed(): Set<string> {
    return new Set(
      [...this.state.pending.flatMap((send) => send.inputs), ...this.state.consumedInputs].map(
        outpointKey
      )
    );
  }

  private markClaims(): void {
    const claimed = this.claimed();
    this.coinList = this.coinList.map((coin) => ({
      ...coin,
      state: claimed.has(outpointKey(coin)) ? "pending" : "unspent",
    }));
  }

  private branchNodeAt(chain: 0 | 1): HdPrivateNode {
    const cached = this.branchNodeCache.get(chain);
    if (cached) return cached;
    const branch = deriveHdPrivate(this.account, chain);
    if (!branch.ok) throw new Error("Derivation failed");
    this.branchNodeCache.set(chain, branch.value);
    return branch.value;
  }

  private nodeAt(chain: 0 | 1, index: number): HdPrivateNode {
    const node = deriveHdPrivate(this.branchNodeAt(chain), index);
    if (!node.ok) throw new Error("Derivation failed");
    return node.value;
  }

  private secretAt(chain: 0 | 1, index: number): Uint8Array {
    return Uint8Array.from(this.nodeAt(chain, index).privateKey.bytes);
  }

  private destinationAt(
    chain: 0 | 1,
    index: number
  ): { readonly root: string; readonly address: string } {
    const key = `${chain}:${index}`;
    const cached = this.destinationCache.get(key);
    if (cached) return cached;
    const secret = this.secretAt(chain, index);
    try {
      const dest = this.paymentCodec.keyhashDestination(lotusXOnlyKey(secret));
      const entry = Object.freeze({ root: dest.root, address: dest.address });
      this.destinationCache.set(key, entry);
      return entry;
    } finally {
      secret.fill(0);
    }
  }

  private rootAt(chain: 0 | 1, index: number): string {
    return this.destinationAt(chain, index).root;
  }

  private addressAt(chain: 0 | 1, index: number): string {
    return this.destinationAt(chain, index).address;
  }

  private parseRecipientOrThrow(input: string) {
    try {
      return this.paymentCodec.parseRecipient(input);
    } catch (error) {
      if (error instanceof LotusUnsupportedNetworkError) throw error;
      throw new Error(
        `Invalid Lotus recipient address: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error }
      );
    }
  }

  private async coinReader(signal?: AbortSignal): Promise<LotusCoinReader> {
    return this.indexer.readSnapshot?.(this.checkpoint, signal) ?? this.indexer;
  }

  private readPaymentView() {
    return this.readConfirmed(async (reader, signal) => {
      const rate = await this.currentFeeRate(reader);
      const coins = await this.sync(reader, signal);
      return { coins, rate, snapshotIdentity: reader.snapshotIdentity };
    });
  }

  private readRenewalView() {
    return this.readConfirmed(async (reader, signal) => {
      const status = reader.readCoinRenewalStatus
        ? await reader.readCoinRenewalStatus()
        : await this.indexer.coinRenewalStatus?.();
      if (!status) return undefined;
      const coins = await this.sync(reader, signal);
      return { ...status, coins, snapshotIdentity: reader.snapshotIdentity };
    });
  }

  /** Only repeat read-side work. Pending sends and spending never enter this loop. */
  private async readConfirmed<T>(
    read: (reader: LotusCoinReader, signal?: AbortSignal) => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    const mayReadAgain = readAgain(SNAPSHOT_READ_ATTEMPTS);
    for (let attempt = 1; ; attempt++) {
      let readSignal = signal;
      let timer: ReturnType<typeof setTimeout> | undefined;
      if (attempt > 1) {
        // Only the answer that opens the next view has a deadline. How long the coins take to read is up
        // to the strangers who sent them.
        const opening = new AbortController();
        timer = setTimeout(
          () => opening.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError")),
          SNAPSHOT_OPEN_TIMEOUT_MS
        );
        readSignal = signal ? anySignal([signal, opening.signal]) : opening.signal;
      }
      let pinned = this.indexer.readSnapshot !== undefined;
      let view: string | undefined;
      try {
        readSignal?.throwIfAborted();
        const reader = await this.coinReader(readSignal);
        clearTimeout(timer);
        view = reader.snapshotIdentity;
        pinned = view !== undefined;
        readSignal?.throwIfAborted();
        const result = await read(reader, readSignal);
        readSignal?.throwIfAborted();
        return result;
      } catch (error) {
        clearTimeout(timer);
        readSignal?.throwIfAborted();
        if (!(error instanceof LotusSnapshotExpired) || !pinned || !mayReadAgain(view)) throw error;
        const delayMs =
          SNAPSHOT_RETRY_DELAYS_MS[Math.min(attempt - 1, SNAPSHOT_RETRY_DELAYS_MS.length - 1)];
        await new Promise<void>((resolve, reject) => {
          signal?.throwIfAborted();
          const onAbort = () => {
            clearTimeout(timer);
            reject(signal?.reason);
          };
          const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
          }, delayMs);
          signal?.addEventListener("abort", onAbort, { once: true });
        });
      }
    }
  }

  private async ensureDiscovered(
    reader?: LotusCoinReader,
    refreshSnapshot = false,
    signal?: AbortSignal
  ): Promise<void> {
    while (
      !this.discovered ||
      (refreshSnapshot && reader?.snapshotIdentity !== this.discoveredSnapshot)
    ) {
      signal?.throwIfAborted();
      const current = this.discoveryInFlight;
      if (current) {
        let abort: (() => void) | undefined;
        const wait = signal
          ? Promise.race([
              current.result,
              new Promise<never>((_, reject) => {
                abort = () => reject(signal.reason);
                signal.addEventListener("abort", abort, { once: true });
              }),
            ])
          : current.result;
        try {
          await wait;
        } catch (error) {
          signal?.throwIfAborted();
          if (!current.signal?.aborted) throw error;
        } finally {
          if (abort) signal?.removeEventListener("abort", abort);
        }
        continue;
      }
      const result = this.discover(reader, signal);
      this.discoveryInFlight = { result, signal };
      try {
        await result;
      } finally {
        this.discoveryInFlight = undefined;
      }
      return;
    }
  }

  private async discover(reader?: LotusCoinReader, signal?: AbortSignal): Promise<void> {
    const snapshot = reader ?? (await this.coinReader(signal));
    let receiveIndex: number;
    let changeIndex: number;
    if (snapshot.hasHistoryMany) {
      const hasHistoryMany = snapshot.hasHistoryMany.bind(snapshot);
      const startReceive = this.state.receiveIndex;
      const startChange = this.state.changeIndex;
      const windowSize = ADDRESS_GAP + 1;
      signal?.throwIfAborted();
      const initialReceiveRoots = Array.from({ length: windowSize }, (_, offset) =>
        this.rootAt(0, startReceive + offset)
      );
      const initialChangeRoots = Array.from({ length: windowSize }, (_, offset) =>
        this.rootAt(1, startChange + offset)
      );
      const initialUsed = await hasHistoryMany([...initialReceiveRoots, ...initialChangeRoots]);
      const continueChain = async (
        chain: 0 | 1,
        from: number,
        initialRoots: readonly string[]
      ) => {
        let used = from - 1;
        for (let offset = 0; offset < initialRoots.length; offset++) {
          if (initialUsed.has(initialRoots[offset])) used = from + offset;
        }
        for (let index = from + initialRoots.length; index <= used + ADDRESS_GAP; ) {
          signal?.throwIfAborted();
          const count = Math.min(windowSize, used + ADDRESS_GAP + 1 - index);
          const batchRoots = Array.from({ length: count }, (_, offset) =>
            this.rootAt(chain, index + offset)
          );
          const batchUsed = await hasHistoryMany(batchRoots);
          for (let offset = 0; offset < count; offset++) {
            if (batchUsed.has(batchRoots[offset])) used = index + offset;
          }
          index += count;
        }
        return used + 1;
      };
      [receiveIndex, changeIndex] = await Promise.all([
        continueChain(0, startReceive, initialReceiveRoots),
        continueChain(1, startChange, initialChangeRoots),
      ]);
    } else {
      const width = snapshot.snapshotIdentity === undefined ? 1 : DISCOVERY_BATCH_SIZE;
      const next = async (chain: 0 | 1, from: number) => {
        let used = from - 1;
        for (let index = from; index <= used + ADDRESS_GAP; ) {
          signal?.throwIfAborted();
          const count = Math.min(width, used + ADDRESS_GAP + 1 - index);
          const results = await Promise.allSettled(
            Array.from({ length: count }, async (_, offset) =>
              snapshot.hasHistory(this.rootAt(chain, index + offset))
            )
          );
          for (const [offset, result] of results.entries()) {
            if (result.status === "rejected") throw result.reason;
            if (result.value) used = index + offset;
          }
          index += count;
        }
        return used + 1;
      };
      receiveIndex = await next(0, this.state.receiveIndex);
      changeIndex = await next(1, this.state.changeIndex);
    }
    await this.exclusive(async () => {
      signal?.throwIfAborted();
      if (receiveIndex > this.state.receiveIndex || changeIndex > this.state.changeIndex)
        this.persist({
          ...this.state,
          receiveIndex: Math.max(receiveIndex, this.state.receiveIndex),
          changeIndex: Math.max(changeIndex, this.state.changeIndex),
        });
    });
    this.discovered = true;
    this.discoveredSnapshot = snapshot.snapshotIdentity;
  }

  private async readRootsConcurrent(
    roots: readonly string[],
    readOne: (root: string) => Promise<readonly LotusBranchCoin[]>,
    signal?: AbortSignal
  ): Promise<ReadonlyMap<string, readonly LotusBranchCoin[]>> {
    const uniqueRoots = [...new Set(roots)];
    const results = new Map<string, readonly LotusBranchCoin[]>();
    for (let i = 0; i < uniqueRoots.length; i += UTXO_SCAN_CONCURRENCY) {
      signal?.throwIfAborted();
      const chunk = uniqueRoots.slice(i, i + UTXO_SCAN_CONCURRENCY);
      const entries = await Promise.all(
        chunk.map(async (root) => [root, await readOne(root)] as const)
      );
      for (const [root, found] of entries) results.set(root, found);
    }
    return results;
  }

  private async readCoinsByRoot(
    reader: LotusCoinReader,
    roots: readonly string[],
    signal?: AbortSignal
  ): Promise<ReadonlyMap<string, readonly LotusBranchCoin[]>> {
    signal?.throwIfAborted();
    if (roots.length === 0) return new Map();
    if (reader.listAvailableMany) return reader.listAvailableMany(roots);
    if (!reader.listAvailable && reader.listUnspentMany) return reader.listUnspentMany(roots);
    return this.readRootsConcurrent(
      roots,
      (root) => (reader.listAvailable ? reader.listAvailable(root) : reader.listUnspent(root)),
      signal
    );
  }

  private async readOutputsByRoot(
    reader: LotusCoinReader,
    roots: readonly string[],
    signal?: AbortSignal
  ): Promise<ReadonlyMap<string, readonly LotusBranchCoin[]>> {
    signal?.throwIfAborted();
    if (roots.length === 0) return new Map();
    if (reader.listObservedOutputsMany) return reader.listObservedOutputsMany(roots);
    if (!reader.listObservedOutputs && reader.listOutputsMany) return reader.listOutputsMany(roots);
    return this.readRootsConcurrent(
      roots,
      (root) => (reader.listObservedOutputs ? reader.listObservedOutputs(root) : reader.listOutputs(root)),
      signal
    );
  }

  /** Rebuild the coin list; reads unlocked, applied in one short locked step. */
  private async sync(reader?: LotusCoinReader, signal?: AbortSignal): Promise<readonly LotusCoin[]> {
    if (!reader) return this.readConfirmed((snapshot, readSignal) => this.sync(snapshot, readSignal), signal);
    await this.ensureDiscovered(reader, reader.snapshotIdentity !== undefined, signal);
    const tip = await reader.tipHeight();
    const coins: LotusCoin[] = [];
    let receiveIndex = this.state.receiveIndex;
    const changeIndex = this.state.changeIndex;
    const appendCoins = (chain: 0 | 1, index: number, found: readonly LotusBranchCoin[]) => {
      if (found.length === 0) return false;
      const secret = this.secretAt(chain, index);
      for (const coin of found) {
        if ("height" in coin && coin.coinbase && tip + 1 - coin.height < LOTUS_COINBASE_MATURITY) continue;
        coins.push({
          txid: coin.txid,
          outIdx: coin.outIdx,
          value: coin.value,
          ...("height" in coin && coin.expiryHeight !== undefined ? { expiryHeight: coin.expiryHeight } : {}),
          ...(coin.tokenId ? { tokenId: coin.tokenId } : {}),
          ...(coin.transferRulesRoot ? { transferRulesRoot: coin.transferRulesRoot } : {}),
          ...(coin.stateRoot ? { stateRoot: coin.stateRoot } : {}),
          txStatus: coin.txStatus ?? "confirmed",
          origin: chain === 0 ? "receive" : "change",
          state: "unspent",
          secret,
        });
      }
      return found.some((coin) => "height" in coin);
    };
    const initialReceiveEnd = receiveIndex;
    const changeEnd = changeIndex + (reader.listAvailable ? 1 : 0);
    const receiveRoots = Array.from({ length: initialReceiveEnd + 1 }, (_, index) => this.rootAt(0, index));
    const changeRoots = Array.from({ length: changeEnd }, (_, index) => this.rootAt(1, index));
    const coinsByRoot = await this.readCoinsByRoot(reader, [...receiveRoots, ...changeRoots], signal);
    // The address on show is `receiveIndex`; once it is paid, show the next one.
    let lastReceiveConfirmed = false;
    for (let index = 0; index <= initialReceiveEnd; index++) {
      const hasConfirmed = appendCoins(0, index, coinsByRoot.get(receiveRoots[index]) ?? []);
      if (index === initialReceiveEnd) lastReceiveConfirmed = hasConfirmed;
    }
    while (lastReceiveConfirmed) {
      receiveIndex += 1;
      signal?.throwIfAborted();
      const nextRoot = this.rootAt(0, receiveIndex);
      const nextFound = await (reader.listAvailable?.(nextRoot) ?? reader.listUnspent(nextRoot));
      lastReceiveConfirmed = appendCoins(0, receiveIndex, nextFound);
    }
    for (let index = 0; index < changeEnd; index++) {
      appendCoins(1, index, coinsByRoot.get(changeRoots[index]) ?? []);
    }
    const { coins: recoveredCoins, pendingRoots } = await this.recoverPaymentCodeOutputs(reader, tip);
    const seenOutpoints = new Set(coins.map(outpointKey));
    for (const recoveredCoin of recoveredCoins) {
      const key = outpointKey(recoveredCoin);
      if (seenOutpoints.has(key)) continue;
      seenOutpoints.add(key);
      coins.push(recoveredCoin);
    }
    const watchedEntries = this.watchedOriginIdentityEntries();
    const identityCoinsByRoot = await this.readCoinsByRoot(
      reader,
      watchedEntries.flatMap((entry) => [entry.holderRoot, entry.keyhashRoot]),
      signal
    );
    for (const entry of watchedEntries) {
      for (const [root, spendTemplate] of [
        [entry.holderRoot, "holder-wallet"],
        [entry.keyhashRoot, "keyhash"],
      ] as const) {
        for (const coin of identityCoinsByRoot.get(root) ?? []) {
          if ("height" in coin && coin.coinbase && tip + 1 - coin.height < LOTUS_COINBASE_MATURITY) continue;
          const key = outpointKey(coin);
          if (seenOutpoints.has(key)) continue;
          seenOutpoints.add(key);
          coins.push({
            txid: coin.txid,
            outIdx: coin.outIdx,
            value: coin.value,
            ...("height" in coin && coin.expiryHeight !== undefined ? { expiryHeight: coin.expiryHeight } : {}),
            ...(coin.tokenId ? { tokenId: coin.tokenId } : {}),
            ...(coin.transferRulesRoot ? { transferRulesRoot: coin.transferRulesRoot } : {}),
            ...(coin.stateRoot ? { stateRoot: coin.stateRoot } : {}),
            txStatus: coin.txStatus ?? "confirmed",
            origin: "origin-identity",
            identityOrigin: entry.origin,
            spendTemplate,
            state: "unspent",
          });
        }
      }
    }
    const discoveredOrigins = watchedEntries.map((entry) => entry.origin);
    const recalled = await this.exclusive(async () => {
      signal?.throwIfAborted();
      const prevOrigins = this.state.watchedOrigins ?? [];
      const mergedOrigins = [...new Set([...prevOrigins, ...discoveredOrigins])];
      const originsChanged = mergedOrigins.length !== prevOrigins.length;
      if (receiveIndex > this.state.receiveIndex || originsChanged)
        this.persist({
          ...this.state,
          ...(receiveIndex > this.state.receiveIndex ? { receiveIndex } : {}),
          ...(originsChanged ? { watchedOrigins: mergedOrigins } : {}),
        });
      this.coinList = coins;
      this.pendingPaymentCodeWatchRoots = pendingRoots;
      this.coinSnapshotIdentity = reader.snapshotIdentity;
      const recalled = this.recallMined(new Set(coins.map(outpointKey)), tip);
      this.markClaims();
      return recalled;
    });
    if (recalled) await this.finishPending();
    return this.coinList;
  }
}

