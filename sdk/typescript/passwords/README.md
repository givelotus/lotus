# `@givelotus/passwords`

Zero-dependency hybrid deterministic password derivation and seed-encrypted recipe vault SDK for browsers and Node 20+, powered by Web Crypto (`crypto.subtle`).

## Features

- **Zero runtime dependencies**: Pure ESM TypeScript targeting ES2022 using standard Web Crypto (`HKDF-SHA256`, `HMAC-SHA256`, `AES-256-GCM`).
- **Domain-separated deterministic derivation**: `deriveSitePassword(masterSeed, recipe)` derives site entropy via HKDF-SHA256 (`lotus-deterministic-password/v1`) over `(origin, username, counter)` and uses unbiased rejection sampling to satisfy site password constraints (`minLength`, `maxLength`, `required` classes, `allowed` / `disallowed` characters, `maxConsecutive`, and `passphrase` mode).
- **Apple `password-rules.json` compatibility**: `parseApplePasswordRules(ruleString)` parses standard Apple `passwordrules` strings, and `getDefaultSiteRules(domain)` resolves curated quirky-site rules with a strong 20-character default (`upper`, `lower`, `digit`, `special`).
- **Zero-password encrypted recipe vault**: `encryptRecipeVault(masterSeed, recipes)` and `decryptRecipeVault(masterSeed, blob)` encrypt only recipe metadata (`{ origin, username, counter, rules, notes, updatedAt }`) using a seed-derived AES-256-GCM key (`lotus-password-recipes/v1`) and actively reject any raw `password` field.
- **Instant counter rotation**: `rotateRecipeCounter(recipe)` increments `counter` cleanly for password rotations.

## Usage

```ts
import {
  deriveSitePassword,
  encryptRecipeVault,
  decryptRecipeVault,
  getDefaultSiteRules,
  rotateRecipeCounter,
} from '@givelotus/passwords'

const masterSeed = crypto.getRandomValues(new Uint8Array(32))

const recipe = {
  origin: 'github.com',
  username: 'alice@example.com',
  counter: 1,
  rules: getDefaultSiteRules('github.com'),
  updatedAt: new Date().toISOString(),
}

// Derive deterministic password on demand (never stored)
const password = await deriveSitePassword(masterSeed, recipe)

// Rotate when needed
const rotated = rotateRecipeCounter(recipe)
const nextPassword = await deriveSitePassword(masterSeed, rotated)

// Encrypt & decrypt recipes (zero passwords stored)
const vault = await encryptRecipeVault(masterSeed, [rotated])
const restored = await decryptRecipeVault(masterSeed, vault)
```

## Development

```bash
npm test
npm run typecheck
npm run build
```
