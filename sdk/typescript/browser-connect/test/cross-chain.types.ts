// Compile-time proofs for the cross-chain API, checked by `npm run typecheck`
// (tsconfig.types.json). Each `true` below fails to compile if the API regresses.
import {
  htlcClaim,
  htlcPrepareSecret,
  type HtlcClaimParams,
  type HtlcClaimReceipt,
  type HtlcPrepareSecretParams,
  type HtlcSecretPreparation,
} from '../src/index.js'

type Has<T, K extends PropertyKey> = K extends keyof T ? true : false
type Accepts<T, V> = V extends T ? true : false
type Equal<A, B> = (<X>() => X extends A ? 1 : 2) extends <X>() => X extends B ? 1 : 2 ? true : false

// exportPreimage is gone, and the page cannot name the swap id.
export const prepareHasNoExportPreimage: Has<HtlcPrepareSecretParams, 'exportPreimage'> = false
export const prepareHasNoSwapId: Has<HtlcPrepareSecretParams, 'swapId'> = false
export const prepareParamsAreOptional: Accepts<Parameters<typeof htlcPrepareSecret>[1], undefined> = true
export const prepareParamsAreExactly: Equal<keyof HtlcPrepareSecretParams, 'chain'> = true

// The prepare result and the claim receipt hold no preimage; the wallet chose the swap id.
export const prepareResultHasNoPreimage: Has<HtlcSecretPreparation, 'preimageHex'> = false
export const prepareResultHasSwapId: Equal<HtlcSecretPreparation['swapId'], string> = true
export const claimReceiptHasNoPreimage: Has<HtlcClaimReceipt, 'preimageHex'> = false

// A claim's preimage is optional: the initiator omits it.
export const claimPreimageOptional: Accepts<HtlcClaimParams, Omit<HtlcClaimParams, 'preimageHex'>> = true
export const claimReturnsReceipt: Equal<Awaited<ReturnType<typeof htlcClaim>>, HtlcClaimReceipt> = true
