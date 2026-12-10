/**
 * Thin discriminated-union multi-family `ChainWalletAdapter` contract.
 *
 * Separates chain `family` (`'bitcoin' | 'evm' | 'solana' | 'cardano' | (string & {})`)
 * from protocol discriminant `kind` (`'lotus-v2' | 'bitcoin-utxo' | 'cardano-eutxo' | 'evm' | 'solana' | (string & {})`),
 * exposing common operations (`balance`, `receiveAddress`, `estimate`, `send`,
 * `history`, optional `subscribe?`) alongside strongly-typed family extensions.
 */

export type WalletFamily = 'bitcoin' | 'evm' | 'solana' | 'cardano' | (string & {});

export type WalletKind =
  | 'lotus-v2'
  | 'bitcoin-utxo'
  | 'cardano-eutxo'
  | 'evm'
  | 'solana'
  | (string & {});

export type WalletCoreErrorCode =
  | 'INSUFFICIENT_FUNDS'
  | 'INVALID_ADDRESS'
  | 'INVALID_AMOUNT'
  | 'UNSUPPORTED_OPERATION'
  | 'NETWORK_ERROR'
  | 'WALLET_LOCKED'
  | 'BROADCAST_FAILED'
  | 'UNKNOWN';

export class WalletCoreError extends Error {
  readonly code: WalletCoreErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: WalletCoreErrorCode,
    message: string,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = 'WalletCoreError';
    this.code = code;
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface ChainWalletMetadata {
  /** Canonical network identifier (e.g. `lotus-mainnet`, `monad-mainnet`). */
  readonly chainIdentifier: string;
  readonly family: WalletFamily;
  readonly kind: WalletKind;
  readonly symbol: string;
  readonly decimals: number;
  readonly displayName?: string;
  readonly caip2?: string;
}

export interface BalanceQueryOptions {
  readonly asset?: string;
  readonly refresh?: boolean;
}

export interface WalletBalance {
  readonly confirmed: bigint;
  readonly unconfirmed: bigint;
  readonly spendable: bigint;
  readonly total: bigint;
  /** Native base unit label (e.g. `'atoms'`, `'sat'`, `'wei'`, `'lamport'`, `'lovelace'`). */
  readonly unit: string;
  /** Optional non-native asset balances keyed by asset/token identifier. */
  readonly assets?: Readonly<Record<string, bigint>>;
}

export interface ReceiveAddressOptions {
  readonly fresh?: boolean;
  readonly purpose?: 'receive' | 'change' | (string & {});
  readonly index?: number;
}

export interface ReceiveAddressResult {
  readonly address: string;
  readonly derivationIndex?: number;
  readonly scriptHex?: string;
}

export interface SendRequestBase {
  readonly to: string;
  readonly amount: bigint;
  readonly asset?: string;
  readonly memo?: string;
  readonly feeRate?: bigint;
}

export interface FeeEstimate {
  readonly fee: bigint;
  readonly feeUnit: string;
  readonly totalCost: bigint;
  readonly estimatedSize?: number;
}

export interface SendResultBase {
  readonly txid: string;
  readonly rawTxHex?: string;
  readonly fee?: bigint;
  readonly broadcast: boolean;
}

export type WalletHistoryDirection = 'in' | 'out' | 'self';
export type WalletHistoryStatus = 'pending' | 'confirmed' | 'failed';

export interface WalletHistoryItem {
  readonly txid: string;
  readonly direction: WalletHistoryDirection;
  readonly amount: bigint;
  readonly fee?: bigint;
  readonly confirmations: number;
  readonly blockHeight?: number;
  readonly timestamp?: number;
  readonly status: WalletHistoryStatus;
  readonly asset?: string;
  readonly memo?: string;
}

export interface HistoryQueryOptions {
  readonly limit?: number;
  readonly cursor?: string;
  readonly asset?: string;
}

export interface HistoryPage<TItem = WalletHistoryItem> {
  readonly items: readonly TItem[];
  readonly nextCursor?: string;
}

export type WalletEvent =
  | { readonly type: 'balance-changed'; readonly balance: WalletBalance }
  | { readonly type: 'tx-seen'; readonly txid: string }
  | { readonly type: 'tx-confirmed'; readonly txid: string; readonly blockHeight: number }
  | { readonly type: 'block-height'; readonly height: number; readonly blockHash?: string }
  | { readonly type: 'sync-state'; readonly syncing: boolean }
  | { readonly type: 'error'; readonly error: Error };

export interface WalletSubscription {
  unsubscribe(): void;
}

export interface BaseChainWalletAdapter<
  TFamily extends WalletFamily = WalletFamily,
  TKind extends WalletKind = WalletKind,
  TSendRequest extends SendRequestBase = SendRequestBase,
  TSendResult extends SendResultBase = SendResultBase,
  TEstimate extends FeeEstimate = FeeEstimate,
  TBalance extends WalletBalance = WalletBalance,
  THistoryItem extends WalletHistoryItem = WalletHistoryItem,
> {
  readonly chainIdentifier: string;
  readonly family: TFamily;
  readonly kind: TKind;
  readonly metadata: ChainWalletMetadata;

  balance(options?: BalanceQueryOptions): Promise<TBalance>;
  receiveAddress(options?: ReceiveAddressOptions): Promise<ReceiveAddressResult>;
  estimate(request: TSendRequest): Promise<TEstimate>;
  send(request: TSendRequest): Promise<TSendResult>;
  history(options?: HistoryQueryOptions): Promise<HistoryPage<THistoryItem>>;
  subscribe?(listener: (event: WalletEvent) => void): WalletSubscription;
  dispose?(): void | Promise<void>;
}

// ---------------------------------------------------------------------------
// Family / Kind Extensions
// ---------------------------------------------------------------------------

export interface UtxoEntry {
  readonly txid: string;
  readonly vout: number;
  readonly value: bigint;
  readonly scriptHex?: string;
  readonly address?: string;
  readonly height?: number;
  readonly confirmed: boolean;
}

export type LotusV2BroadcastMode = 'direct' | 'external';

export interface LotusV2OutputSpec {
  readonly address?: string;
  readonly scriptHex?: string;
  readonly value: bigint;
  readonly tokenId?: string;
  readonly tokenAmount?: bigint;
  readonly stateRootHex?: string;
}

export interface LotusV2SendRequest extends SendRequestBase {
  readonly broadcastMode?: LotusV2BroadcastMode;
  readonly deferBroadcast?: boolean;
}

export interface LotusV2SendOutputsRequest {
  readonly outputs: readonly LotusV2OutputSpec[];
  readonly broadcastMode?: LotusV2BroadcastMode;
  readonly deferBroadcast?: boolean;
  readonly feeRate?: bigint;
  readonly memo?: string;
}

export interface LotusV2SendResult extends SendResultBase {
  readonly txhash?: string;
  readonly rawTx?: Uint8Array;
}

export interface LotusV2WalletAdapter
  extends BaseChainWalletAdapter<
    'bitcoin',
    'lotus-v2',
    LotusV2SendRequest,
    LotusV2SendResult
  > {
  sendOutputs?(request: LotusV2SendOutputsRequest): Promise<LotusV2SendResult>;
  markExternallySubmitted?(txid: string): void | Promise<void>;
  releaseIfUnknown?(txid: string): void | Promise<void>;
  listUtxos?(): Promise<readonly UtxoEntry[]>;
}

export interface BitcoinUtxoWalletAdapter
  extends BaseChainWalletAdapter<'bitcoin', 'bitcoin-utxo'> {
  listUtxos?(): Promise<readonly UtxoEntry[]>;
  signPsbt?(psbtHex: string): Promise<string>;
}

export interface CardanoEutxoWalletAdapter
  extends BaseChainWalletAdapter<'cardano', 'cardano-eutxo'> {
  listUtxos?(): Promise<readonly UtxoEntry[]>;
  stakingAddress?(): Promise<string | undefined>;
}

export interface EvmSendRequest extends SendRequestBase {
  readonly data?: string;
  readonly gasLimit?: bigint;
  readonly maxFeePerGas?: bigint;
  readonly maxPriorityFeePerGas?: bigint;
  readonly nonce?: number;
}

export interface EvmFeeEstimate extends FeeEstimate {
  readonly gasLimit: bigint;
  readonly maxFeePerGas: bigint;
  readonly maxPriorityFeePerGas?: bigint;
}

export interface EvmCallRequest {
  readonly to: string;
  readonly data: string;
  readonly value?: bigint;
  readonly from?: string;
}

export interface EvmWalletAdapter
  extends BaseChainWalletAdapter<'evm', 'evm', EvmSendRequest, SendResultBase, EvmFeeEstimate> {
  getNonce?(address?: string): Promise<number>;
  call?(request: EvmCallRequest): Promise<string>;
}

export interface SolanaWalletAdapter extends BaseChainWalletAdapter<'solana', 'solana'> {
  recentBlockhash?(): Promise<string>;
  signTransaction?(txBytes: Uint8Array): Promise<Uint8Array>;
}

/**
 * Discriminated union of built-in multi-family wallet adapters, narrowed by
 * `family` and `kind`.
 */
export type ChainWalletAdapter =
  | LotusV2WalletAdapter
  | BitcoinUtxoWalletAdapter
  | CardanoEutxoWalletAdapter
  | EvmWalletAdapter
  | SolanaWalletAdapter;

// ---------------------------------------------------------------------------
// Type Guards & Contract Validation
// ---------------------------------------------------------------------------

export function isLotusV2WalletAdapter(
  adapter: ChainWalletAdapter,
): adapter is LotusV2WalletAdapter {
  return adapter.family === 'bitcoin' && adapter.kind === 'lotus-v2';
}

export function isBitcoinUtxoWalletAdapter(
  adapter: ChainWalletAdapter,
): adapter is BitcoinUtxoWalletAdapter {
  return adapter.family === 'bitcoin' && adapter.kind === 'bitcoin-utxo';
}

export function isBitcoinFamilyAdapter(
  adapter: ChainWalletAdapter,
): adapter is LotusV2WalletAdapter | BitcoinUtxoWalletAdapter {
  return adapter.family === 'bitcoin';
}

export function isCardanoEutxoWalletAdapter(
  adapter: ChainWalletAdapter,
): adapter is CardanoEutxoWalletAdapter {
  return adapter.family === 'cardano' && adapter.kind === 'cardano-eutxo';
}

export function isEvmWalletAdapter(adapter: ChainWalletAdapter): adapter is EvmWalletAdapter {
  return adapter.family === 'evm' && adapter.kind === 'evm';
}

export function isSolanaWalletAdapter(
  adapter: ChainWalletAdapter,
): adapter is SolanaWalletAdapter {
  return adapter.family === 'solana' && adapter.kind === 'solana';
}

/**
 * Runtime contract guard verifying that an object implements the required
 * `ChainWalletAdapter` surface (`chainIdentifier`, `family`, `kind`, `metadata`,
 * `balance`, `receiveAddress`, `estimate`, `send`, `history`).
 */
export function assertValidWalletAdapter(
  adapter: unknown,
): asserts adapter is ChainWalletAdapter {
  if (!adapter || typeof adapter !== 'object') {
    throw new WalletCoreError('UNSUPPORTED_OPERATION', 'Wallet adapter must be an object.');
  }
  const a = adapter as Record<string, unknown>;
  if (typeof a.chainIdentifier !== 'string' || a.chainIdentifier.length === 0) {
    throw new WalletCoreError('UNSUPPORTED_OPERATION', 'Wallet adapter requires chainIdentifier.');
  }
  if (typeof a.family !== 'string' || a.family.length === 0) {
    throw new WalletCoreError('UNSUPPORTED_OPERATION', 'Wallet adapter requires family.');
  }
  if (typeof a.kind !== 'string' || a.kind.length === 0) {
    throw new WalletCoreError('UNSUPPORTED_OPERATION', 'Wallet adapter requires kind.');
  }
  if (!a.metadata || typeof a.metadata !== 'object') {
    throw new WalletCoreError('UNSUPPORTED_OPERATION', 'Wallet adapter requires metadata.');
  }
  for (const fn of ['balance', 'receiveAddress', 'estimate', 'send', 'history']) {
    if (typeof a[fn] !== 'function') {
      throw new WalletCoreError(
        'UNSUPPORTED_OPERATION',
        `Wallet adapter is missing required method "${fn}".`,
      );
    }
  }
  if (a.subscribe !== undefined && typeof a.subscribe !== 'function') {
    throw new WalletCoreError('UNSUPPORTED_OPERATION', 'Wallet adapter subscribe must be a function.');
  }
}
