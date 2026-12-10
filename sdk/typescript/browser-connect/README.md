# `@givelotus/browser-connect`

Zero-dependency TypeScript client for the [`browser-connect/1`](../../../docs/lotus/browser-connect.md) stealth `MessageChannel` wallet protocol — supporting **Sign in with Vase** (`wallet_authenticate` / `browser-connect-auth/1`) and **Buy with Vase** (`wallet_fulfillIntent` payments) across Lotus (`XPI`) and multi-chain CAIP-2 networks.

## Install

```bash
npm install @givelotus/browser-connect
```

For server-side or browser-side BIP-340 Schnorr verification (`@givelotus/browser-connect/verify`), also install the optional peer dependencies:

```bash
npm install @noble/curves @noble/hashes
```

## Quickstart: Sign in with Vase (`wallet_authenticate`)

```ts
import { authenticate } from '@givelotus/browser-connect';

const auth = await authenticate({
  nonce: serverChallenge.nonce,       // >= 128-bit single-use server nonce
  issuedAt: serverChallenge.issuedAt, // RFC 3339 UTC timestamp
  expiresAt: serverChallenge.expiresAt,
});
```

Verify the response on your server with `@givelotus/browser-connect/verify`:

```ts
import { verifyAuthResponse } from '@givelotus/browser-connect/verify';

const check = verifyAuthResponse(auth, {
  origin: 'https://lotus.net',
  nonce: serverChallenge.nonce,
});
if (!check.ok) throw new Error(check.error);
// Canonical user identity: (check.origin, check.pubkey)
```

## Quickstart: Buy with Vase (`wallet_fulfillIntent`)

```ts
import { CAIP2_CHAINS, pay } from '@givelotus/browser-connect';

const receipt = await pay({
  caip2: CAIP2_CHAINS.LOTUS_MAINNET,
  to: 'xpi1...',
  amount: 1_000_000n, // 1.00 XPI (1 XPI = 10^6 atoms)
  memo: 'Order #1001',
});
```

## Persistent Sessions (`connectWallet`)

When you need to send multiple requests over a single `MessageChannel` (`MessagePort`) session, use `connectWallet()`:

```ts
import { CAIP2_CHAINS, connectWallet } from '@givelotus/browser-connect';

const session = await connectWallet({
  requestedChains: [CAIP2_CHAINS.LOTUS_MAINNET],
  timeoutMs: 3_000,
});

session.onClose(() => console.log('Wallet session closed'));
const receipt = await session.pay({
  caip2: CAIP2_CHAINS.LOTUS_MAINNET,
  to: 'xpi1...',
  amount: 1_000_000n,
  broadcast: false, // merchant-broadcast mode returns rawTx + optional customerInfo
  requestedCustomerInfo: { fields: ['name', 'email'], required: ['email'] },
});
session.close();
```

## Exports

- `@givelotus/browser-connect` (zero runtime dependencies):
  - `connectWallet(options?)` — performs the `browser-connect/1` `handshake-init` / `handshake-ack` `MessageChannel` handshake and returns a `BrowserConnectSession` (`request`, `authenticate`, `pay`, `fulfillIntent`, `close`, `onClose`).
  - `authenticate(options)` — one-shot `wallet_authenticate` helper.
  - `pay(options)` — one-shot chain-agnostic payment intent helper (`wallet_fulfillIntent`, `kind: "payment"`).
  - `fulfillIntent(options)` — one-shot generic `wallet_fulfillIntent` helper.
  - `buildAuthChallenge(params)`, `normalizeAuthOrigin(origin)`, `validateAuthNonce(nonce)`.
  - `CAIP2_CHAINS`, `BROWSER_CONNECT_PROTOCOL`, `BROWSER_CONNECT_AUTH_TAG`, `BrowserConnectError`.
- `@givelotus/browser-connect/verify` (uses `@noble/curves` + `@noble/hashes`):
  - `buildAuthChallenge(params)`, `hashAuthChallenge(params)`, `hashAuthChallengeHex(params)`, `taggedHash(tag, message)`, `verifyAuthResponse(response, expected)`.
