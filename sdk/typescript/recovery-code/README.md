# `@givelotus/recovery-code`

Strict, browser-safe TypeScript implementation of **GF(32) + long-BCH threshold recovery shares**, **BIP-93 Codex32 / Lotus Recovery Code (`LRC-1`)**, **bounded multi-candidate share search**, and the **Vase `ms10vases...` recovery profile**.

- Ships **dual ESM + CJS** (`dist/` + `dist/cjs/` with `{"type":"commonjs"}` marker and full `.d.ts` declarations) for seamless consumption in Vite, Node ESM, Service Workers, and CommonJS / `ts-jest`.
- Depends solely on pinned `@noble/hashes@1.8.0` (zero application or wallet framework coupling).
- Supports pinned BIP-93 payload sizes (`16`, `20`, `24`, `28`, `32`, and `64` bytes), single Recovery Codes (`k = 0`), and threshold Recovery Shares (`k = 2..9`), plus generalized GF(32) (`k = 1..9`) and 15-symbol long BCH checksum framing for application-owned prefixes.
- Preserves frozen `'frank/master-validation/v1'` 64-byte master validation payloads (`createMasterPayload`, `validateMasterPayload`) while keeping Frank domain-root registries (`frank-domain-roots-v1`), `fr1...` share envelopes, and `frankdesc` descriptors outside this package.

## Subpath Exports

- `@givelotus/recovery-code` (root entry): Re-exports all symbols and types from every subpath below.
- `@givelotus/recovery-code/gf32-recovery-shares`: Core $\text{GF}(32)$ polynomial interpolation and splitting, 15-character long BCH checksum framing, byte/symbol codecs, and frozen v1 master-payload validation (`GF32_ALPHABET`, `createMasterPayload`, `validateMasterPayload`, `createLongBchChecksum`, `verifyLongBchChecksum`, `splitGf32Symbols`, `splitRecoveryShares`, `interpolateGf32Symbols`, `combineRecoveryShares`, `bytesToGf32Symbols`, `gf32SymbolsToBytes`).
- `@givelotus/recovery-code/bip93-codex32`: Standard BIP-93 `ms1...` Codex32 codec (`encodeCodex32`, `decodeCodex32`, `validateCodex32Checksum`, `codex32SecretPayloadSymbols`, `interpolateCodex32Symbols`, `codex32SymbolsToBytes`, `splitCodex32`, `recoverCodex32Exact`, `recoverCodex32`).
- `@givelotus/recovery-code/recovery-code`: Lotus Recovery Code (`LRC-1`) aliases, random 4-character Bech32 generation identifiers, and fail-closed multi-generation pool recovery (`encodeRecoveryCode`, `decodeRecoveryCode`, `validateRecoveryCodeChecksum`, `splitRecoveryCode`, `recoverRecoveryCodeExact`, `recoverRecoveryCode`, `generateRecoveryIdentifier`, `recoverRecoveryCodeFromPool`).
- `@givelotus/recovery-code/share-search`: Bounded multi-candidate subset search (`MAX_SHARE_SEARCH_SUBSETS = 5_000`, `maxSharesForThreshold`, `searchRecoveryShares`) with per-share verdicts and crossing-polynomial / insider-forgery candidate preservation.
- `@givelotus/recovery-code/vase`: Network-checkpoint-bound 64-byte Vase `ms10vases...` single-code and threshold-share profile, including cross-wallet checkpoint-less decoding and live incremental input inspection (`encodeVaseRecoveryCode`, `encodeVaseRecoveryShares`, `decodeVaseRecoveryInput`, `inspectVaseRecoveryInput`, `verifyVaseRecoveryMatchesSeed`, `isVaseRecoveryCode`, `createVaseRecoveryPayload`, `parseVaseRecoveryPayload`, `VASE_RECOVERY_SHARE_PRESETS`).

## Development

```bash
npm run typecheck
npm run build
npm test
```
