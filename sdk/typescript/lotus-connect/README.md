# `@givelotus/lotus-connect`

TypeScript SDK for **`browser-connect/1` `wallet_authenticate` (`browser-connect-auth/1`)** — chain-agnostic, identity-only Sign in with Vase using SLIP-0013 hardened per-origin derivation (`m/13'/a'/b'/c'/d'`) and BIP-340 Schnorr signatures (`docs/lotus/browser-connect.md`).

- **Zero balance/address disclosure**: returns only a per-origin BIP-340 x-only `pubkey` and Schnorr `signature`.
- **Atomic replay protection**: `verifyAuthWithStore` consumes the single-use nonce before evaluating the BIP-340 signature.
- **Transports**: browser extension `MessagePort`, hosted Web Vase `/connect` popup, and `lotus-auth://auth/v1?...` mobile QR / deep-link URI.

## Minimal Nuxt / Vue example

### 1. Server challenge route (`server/api/auth/vase/challenge.post.ts`)

```ts
import { createAuthChallenge, MemoryChallengeStore } from '@givelotus/lotus-connect/server'

export const challenges = new MemoryChallengeStore()

export default defineEventHandler((event) => {
  const sessionId = getOrCreateBrowserSessionCookie(event)
  const challenge = createAuthChallenge({
    origin: useRuntimeConfig().appOrigin,
    action: 'login',
    statement: 'Sign in to My Lotus App',
  })
  challenges.put(`${sessionId}:${challenge.nonce}`, challenge)
  return challenge
})
```

### 2. Server verify route (`server/api/auth/vase/verify.post.ts`)

```ts
import { verifyAuthWithStore } from '@givelotus/lotus-connect/server'
import { challenges } from './challenge.post'

export default defineEventHandler(async (event) => {
  const sessionId = requireBrowserSessionCookie(event)
  const body = await readBody(event)
  const verified = await verifyAuthWithStore({
    result: body,
    origin: useRuntimeConfig().appOrigin,
    store: challenges,
    key: (nonce) => `${sessionId}:${nonce}`,
  })
  // Canonical RP subject is `(verified.origin, verified.pubkey)`.
  return { ok: true, pubkey: verified.pubkey }
})
```

### 3. Browser client (inside a click handler)

```ts
import { requestVaseAuth } from '@givelotus/lotus-connect/client'

async function signInWithVase() {
  const challenge = await $fetch('/api/auth/vase/challenge', { method: 'POST' })
  const result = await requestVaseAuth({
    challenge,
    transport: 'auto', // extension first, then Web Vase /connect popup
  })
  await $fetch('/api/auth/vase/verify', { method: 'POST', body: result })
}
```
