# `@givelotus/recovery-code`

Zero-dependency, browser-safe TypeScript implementation of **Lotus Recovery Code (`LRC-1` / `lotus/recovery-code/1`)** and GF(32) threshold recovery shares.

- Works in modern browsers, Service Workers, and Node.js (`>= 22.18`) with zero runtime dependencies.
- Pure ESM with full TypeScript declarations (`.d.ts`).
- Supports single Recovery Codes (`k = 0`) and threshold Recovery Shares (`k = 2..9`) with 15-symbol long BCH error-detecting checksums over GF(32).
- Preserves existing wallet compatibility (including the frozen `'frank/master-validation/v1'` 64-byte master validation payload).

## Exports

- `@givelotus/recovery-code` (root entry): all `RecoveryCode*` and `RecoveryShare*` codecs, validators, and GF(32) primitives.
- `@givelotus/recovery-code/recovery-code`: single Recovery Code and threshold Recovery Share encode/decode/split/recover functions (`encodeRecoveryCode`, `decodeRecoveryCode`, `validateRecoveryCodeChecksum`, `splitRecoveryCode`, `recoverRecoveryCodeExact`, `recoverRecoveryCode`).
- `@givelotus/recovery-code/gf32-recovery-shares`: GF(32) interpolation, long BCH checksums, master payload validation, and share splitting (`GF32_ALPHABET`, `createMasterPayload`, `validateMasterPayload`, `createLongBchChecksum`, `verifyLongBchChecksum`, `splitRecoveryShares`, `combineRecoveryShares`, `interpolateGf32Symbols`, `bytesToGf32Symbols`, `gf32SymbolsToBytes`).

## Development

```bash
npm run typecheck
npm run build
npm test
```
