import * as lrc from './recovery-code.ts'
import * as gf32 from './gf32-recovery-shares.ts'

export type {
  RecoveryCodeError,
  RecoveryCodeErrorCode,
  RecoveryCodeResult,
  RecoveryShareError,
  RecoveryShareErrorCode,
  RecoveryShareMetadata,
  RecoveryShareResult,
  SplitGf32SymbolsInput,
  SplitRecoverySharesInput,
} from './gf32-recovery-shares.ts'

export type {
  EncodeRecoveryCodeInput,
  PoolShareStatus,
  PoolShareVerdict,
  RecoveredRecoveryCode,
  RecoveredRecoveryCodePool,
  RecoverRecoveryCodePoolOptions,
  RecoveryCodeShare,
  SplitRecoveryCodeInput,
} from './recovery-code.ts'

export const GF32_ALPHABET = gf32.GF32_ALPHABET
export const interpolateGf32Symbols = gf32.interpolateGf32Symbols
export const createMasterPayload = gf32.createMasterPayload
export const validateMasterPayload = gf32.validateMasterPayload
export const createLongBchChecksum = gf32.createLongBchChecksum
export const verifyLongBchChecksum = gf32.verifyLongBchChecksum
export const splitGf32Symbols = gf32.splitGf32Symbols
export const splitRecoveryShares = gf32.splitRecoveryShares
export const combineRecoveryShares = gf32.combineRecoveryShares
export const bytesToGf32Symbols = gf32.bytesToGf32Symbols
export const gf32SymbolsToBytes = gf32.gf32SymbolsToBytes

export const encodeRecoveryCode = lrc.encodeRecoveryCode
export const decodeRecoveryCode = lrc.decodeRecoveryCode
export const validateRecoveryCodeChecksum = lrc.validateRecoveryCodeChecksum
export const recoveryCodeSecretPayloadSymbols = lrc.recoveryCodeSecretPayloadSymbols
export const interpolateRecoveryCodeSymbols = lrc.interpolateRecoveryCodeSymbols
export const recoveryCodeSymbolsToBytes = lrc.recoveryCodeSymbolsToBytes
export const splitRecoveryCode = lrc.splitRecoveryCode
export const recoverRecoveryCodeExact = lrc.recoverRecoveryCodeExact
export const recoverRecoveryCode = lrc.recoverRecoveryCode
export const generateRecoveryIdentifier = lrc.generateRecoveryIdentifier
export const recoverRecoveryCodeFromPool = lrc.recoverRecoveryCodeFromPool
