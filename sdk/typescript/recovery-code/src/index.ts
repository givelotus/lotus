import * as bip93 from './bip93-codex32.js'
import * as gf32 from './gf32-recovery-shares.js'
import * as lrc from './recovery-code.js'
import * as search from './share-search.js'
import * as vase from './vase.js'

export type {
  Codex32Error,
  Codex32ErrorCode,
  Codex32Result,
  RecoveryCodeError,
  RecoveryCodeErrorCode,
  RecoveryCodeResult,
  RecoveryShareError,
  RecoveryShareErrorCode,
  RecoveryShareMetadata,
  RecoveryShareResult,
  SplitGf32SymbolsInput,
  SplitRecoverySharesInput,
} from './gf32-recovery-shares.js'

export type {
  Codex32Share,
  EncodeCodex32Input,
  RecoveredCodex32,
  SplitCodex32Input,
} from './bip93-codex32.js'

export type {
  EncodeRecoveryCodeInput,
  PoolShareStatus,
  PoolShareVerdict,
  RecoveredRecoveryCode,
  RecoveredRecoveryCodePool,
  RecoverRecoveryCodePoolOptions,
  RecoveryCodeShare,
  SplitRecoveryCodeInput,
} from './recovery-code.js'

export type {
  DecodedSearchShare,
  DecodeSearchShareResult,
  FoundShareSecret,
  InsufficientShareSet,
  ShareSearchError,
  ShareSearchErrorCode,
  ShareSearchMatch,
  ShareSearchOptions,
  ShareSearchResult,
  ShareSearchStatus,
  ShareSearchVerdict,
} from './share-search.js'

export type {
  DecodedVaseRecovery,
  DecodeVaseRecoveryOptions,
  EncodeVaseRecoverySharesInput,
  ParsedVaseRecoveryPayload,
  VaseRecoveryError,
  VaseRecoveryErrorCode,
  VaseRecoveryInspection,
  VaseRecoveryResult,
  VaseRecoverySharePreset,
} from './vase.js'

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

export const encodeCodex32 = bip93.encodeCodex32
export const decodeCodex32 = bip93.decodeCodex32
export const validateCodex32Checksum = bip93.validateCodex32Checksum
export const codex32SecretPayloadSymbols = bip93.codex32SecretPayloadSymbols
export const interpolateCodex32Symbols = bip93.interpolateCodex32Symbols
export const codex32SymbolsToBytes = bip93.codex32SymbolsToBytes
export const splitCodex32 = bip93.splitCodex32
export const recoverCodex32Exact = bip93.recoverCodex32Exact
export const recoverCodex32 = bip93.recoverCodex32

export const encodeRecoveryCode = lrc.encodeRecoveryCode
export const decodeRecoveryCode = lrc.decodeRecoveryCode
export const validateRecoveryCodeChecksum = lrc.validateRecoveryCodeChecksum
export const recoveryCodeSecretPayloadSymbols =
  lrc.recoveryCodeSecretPayloadSymbols
export const interpolateRecoveryCodeSymbols = lrc.interpolateRecoveryCodeSymbols
export const recoveryCodeSymbolsToBytes = lrc.recoveryCodeSymbolsToBytes
export const splitRecoveryCode = lrc.splitRecoveryCode
export const recoverRecoveryCodeExact = lrc.recoverRecoveryCodeExact
export const recoverRecoveryCode = lrc.recoverRecoveryCode
export const generateRecoveryIdentifier = lrc.generateRecoveryIdentifier
export const recoverRecoveryCodeFromPool = lrc.recoverRecoveryCodeFromPool

export const MAX_SHARE_SEARCH_SUBSETS = search.MAX_SHARE_SEARCH_SUBSETS
export const maxSharesForThreshold = search.maxSharesForThreshold
export const searchRecoveryShares = search.searchRecoveryShares

export const VASE_RECOVERY_IDENTIFIER = vase.VASE_RECOVERY_IDENTIFIER
export const VASE_MAX_POOL_TOKENS = vase.VASE_MAX_POOL_TOKENS
export const VASE_MAX_TOKEN_LENGTH = vase.VASE_MAX_TOKEN_LENGTH
export const VASE_CHECKPOINT_PATTERN = vase.VASE_CHECKPOINT_PATTERN
export const VASE_RECOVERY_SHARE_PRESETS = vase.VASE_RECOVERY_SHARE_PRESETS
export const RECOVERY_SHARE_PRESETS = vase.RECOVERY_SHARE_PRESETS
export const nextRecoverySharePresetIndex = vase.nextRecoverySharePresetIndex
export const isVaseRecoveryCode = vase.isVaseRecoveryCode
export const createVaseRecoveryPayload = vase.createVaseRecoveryPayload
export const parseVaseRecoveryPayload = vase.parseVaseRecoveryPayload
export const encodeVaseRecoveryCode = vase.encodeVaseRecoveryCode
export const encodeVaseRecoveryShares = vase.encodeVaseRecoveryShares
export const decodeVaseRecoveryInput = vase.decodeVaseRecoveryInput
export const inspectVaseRecoveryInput = vase.inspectVaseRecoveryInput
export const verifyVaseRecoveryMatchesSeed = vase.verifyVaseRecoveryMatchesSeed
