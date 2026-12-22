/** Shared wallet types and cross-tab transaction locking delegated to `@givelotus/lotus-wallet`. */
import type { ChainAddress, ChainFamily } from "@givelotus/lotus-wallet";

export {
  DEFAULT_NATIVE_LOCK_PREFIX,
  NativeFeeExceededError,
  NativeTransactionRefusedError,
  NativeTransactionSubmissionError,
  nativeTransactionAttemptKey,
  runNativeTransactionExclusive,
  type ChainAddress,
  type ChainFamily,
  type ChainTransaction,
  type NativeTransferRecord,
} from "@givelotus/lotus-wallet";

export interface NativeWalletHandle {
  readonly family: ChainFamily;
  readonly chainIdentifier: string;
  readonly networkId: string;
  readonly identity: {
    readonly address: ChainAddress;
    readonly displayAddress: string;
  };
}
