# `@lotus/codex32`

Zero-dependency, browser-safe TypeScript implementation of **BIP-93 Codex32** encoding, decoding, and Shamir secret sharing over $\text{GF}(32)$, together with generalized $\text{GF}(32)$ + long-BCH recovery-share primitives.

## Features

- **Zero runtime dependencies** — pure ESM TypeScript targeting ES2022 (`Uint8Array`, `BigInt`, no Node built-ins required at runtime).
- **BIP-93 Codex32 codec (`bip93-codex32`)** — supports pinned secret sizes of 16, 20, 24, 28, and 32 bytes (13-character BCH checksum) plus 64-byte long-checksum strings (15-character BCH checksum).
- **Shamir secret sharing over $\text{GF}(32)$** — split seeds into $k$-of-$n$ threshold shares ($2 \le k \le 9$, up to 31 shares) with caller-supplied CSPRNG and exact Lagrange interpolation recovery.
- **Generalized $\text{GF}(32)$ recovery-share core (`gf32-recovery-shares`)** — low-level $\text{GF}(32)$ polynomial splitting/interpolation ($1 \le k \le 9$), 15-character long-BCH checksum framing for custom human-readable prefixes, and validated 64-byte master-payload helpers.
- **Strict input hardening** — snapshots object inputs and buffers once before validation, rejects mixed-case strings, invalid checksums, unsupported lengths, duplicate shares, inconsistent headers, and non-threshold share counts.

## Usage

### Encoding & Decoding a Single Secret

```ts
import { encodeCodex32, decodeCodex32 } from '@lotus/codex32'

const secret = crypto.getRandomValues(new Uint8Array(32))

const encoded = encodeCodex32({
  threshold: 0,
  identifier: 'cash',
  index: 's',
  secret,
})

if (encoded.ok) {
  const decoded = decodeCodex32(encoded.value)
  if (decoded.ok) {
    // decoded.value.seed contains the 32-byte secret
    // decoded.value.payload contains the GF(32) payload symbols
  }
}
```

### Shamir Secret Sharing (Split & Recover)

```ts
import { splitCodex32, recoverCodex32Exact } from '@lotus/codex32'

const secret = crypto.getRandomValues(new Uint8Array(32))

const split = splitCodex32({
  threshold: 2,
  identifier: 'cash',
  indices: ['a', 'c', 'd'],
  secret,
  randomBytes: length => crypto.getRandomValues(new Uint8Array(length)),
})

if (split.ok) {
  // Recover from any 2 of the 3 shares:
  const recovered = recoverCodex32Exact([split.value[0]!, split.value[2]!])
  if (recovered.ok) {
    // recovered.value.secret matches `secret`
    // recovered.value.payloadSymbols has all interpolated GF(32) symbols
  }
}
```

### Low-Level $\text{GF}(32)$ Recovery-Share Primitives

```ts
import {
  bytesToGf32Symbols,
  gf32SymbolsToBytes,
  splitRecoveryShares,
  combineRecoveryShares,
  createLongBchChecksum,
  verifyLongBchChecksum,
} from '@lotus/codex32'
```

## API Overview

| Export | Description |
| --- | --- |
| `encodeCodex32(input)` | Encode a pinned BIP-93 secret (16, 20, 24, 28, 32, or 64 bytes) at index `'s'` into canonical lowercase `ms1...`. |
| `decodeCodex32(text)` | Strictly decode a uniformly cased BIP-93 Codex32 string (`seed` is populated only for index `'s'`). |
| `validateCodex32Checksum(text)` | Verify regular (13-char) or long (15-char) BIP-93 BCH checksum framing. |
| `splitCodex32(input)` | Split a secret into $k$-of-$n$ BIP-93 Codex32 shares ($2 \le k \le 9$) using a caller-supplied `randomBytes` CSPRNG. |
| `recoverCodex32Exact(shares)` | Recover `{ secret, payloadSymbols }` from exactly $k$ consistent non-`'s'` shares. |
| `recoverCodex32(shares)` | Recover only the `Uint8Array` secret (prefer `recoverCodex32Exact` when checking residual bits). |
| `codex32SecretPayloadSymbols(secret)` | Compute canonical $\text{GF}(32)$ payload symbols without serializing an `'s'`-index string. |
| `interpolateCodex32Symbols(shares, targetIndex)` | Interpolate $\text{GF}(32)$ payload symbols at any target index from decoded shares. |
| `codex32SymbolsToBytes(symbols)` | Convert interpolated `'s'`-index payload symbols to secret bytes. |
| `GF32_ALPHABET` | Canonical 32-character Bech32/Codex32 alphabet (`qpzry9x8gf2tvdw0s3jn54khce6mua7l`). |
| `splitGf32Symbols` / `splitRecoveryShares` | Split arbitrary $\text{GF}(32)$ symbol payloads ($1 \le k \le 9$). |
| `interpolateGf32Symbols` / `combineRecoveryShares` | Lagrange interpolation over $\text{GF}(32)$ reduced by $x^5 + x^3 + 1$. |
| `bytesToGf32Symbols` / `gf32SymbolsToBytes` | Padded 8-bit ↔ 5-bit $\text{GF}(32)$ symbol conversion. |
| `createLongBchChecksum` / `verifyLongBchChecksum` | 15-character long BCH checksum framing for application-owned prefixes. |
| `createMasterPayload` / `validateMasterPayload` | Construct and verify 64-byte `R \|\| SHA-256(...)` master payloads. |

## Security Notes

- **Explicit CSPRNG**: Splitting requires the caller to pass a cryptographically secure `randomBytes(length)` function.
- **Error detection, not authentication**: BCH checksums detect transcription errors; they do not authenticate shares against an active adversary.
- **Exact threshold enforcement**: `recoverCodex32Exact` rejects share counts other than the encoded threshold `k`, duplicate indices, inconsistent headers, and `'s'`-index strings.

## Development

```bash
npm test
npm run typecheck
npm run build
```
