# `@givelotus/browser-connect`

Brand- and chain-neutral TypeScript SDK for the [`browser-connect/1`](../../../docs/lotus/browser-connect.md) wallet protocol — supporting SLIP-0013 / BIP-340 Schnorr authentication (`browser-connect-auth/1`), stealth `MessageChannel` sessions, hosted `/connect` web popups, mobile `lotus-auth://` QR / Universal Links, wallet-side approval engines, and turnkey relying-party server verification.

Ships dual ESM + CommonJS builds (`dist/` + `dist/cjs/`) pinned to `@noble/curves@1.9.1` and `@noble/hashes@1.8.0`.

## Installation

```bash
npm install @givelotus/browser-connect
```

## Entry Points

- `@givelotus/browser-connect` — Protocol primitives, strict JSON validation (`parseStrictJson`), SLIP-0013 / BIP-340 identity (`deriveSlip13Identity`, `signAuthChallenge`, `verifyAuthSignature`), browser auth & session clients (`requestWalletAuth`, `disconnectWallet`, `connectWallet`, `authenticate`, `pay`, `fulfillIntent`), and Universal Link helpers.
- `@givelotus/browser-connect/client` — Relying-party browser entry point (`requestWalletAuth`, `disconnectWallet`, `WalletConnectClientError`, `createWalletConnectMessages`, `createLotusAuthUri`, `connectWallet`, `pay`, `fulfillIntent`, Universal Links).
- `@givelotus/browser-connect/wallet` — Wallet-side async custody engine (`handleAuthRequest`, `serveAuthPort`, `acceptOpenerHandshake`, `handshakeAck`, `handshakeOffer`, `storageGrantStore`, `memoryGrantStore`, `declinedError` (names what the person declined), SLIP-0013 derivation/signing).
- `@givelotus/browser-connect/server` — Turnkey RP server verifier (`createAuthChallenge`, `verifyAuth`, `verifyAuthWithStore`, `MemoryChallengeStore`, `MemoryQrSessionStore`, `AuthVerificationError`, `parseStrictJson`).
- `@givelotus/browser-connect/verify` — Stateless BIP-340 challenge verification (`verifyAuthResponse`, `hashAuthChallenge`, `hashAuthChallengeHex`, `taggedHash`).
- `@givelotus/browser-connect/vectors/htlc.json` — Test vectors of the cross-chain HTLC rule (32-byte SHA-256 preimage, margin, depth table, step deadlines, Bitcoin-family script). Other HTLC implementations test against these; the rule itself is in `src/cross-chain.ts` ([spec](../../../docs/lotus/browser-connect.md#cross-chain-htlc-methods)).

## Quick Start

### 1. Relying Party Server (`@givelotus/browser-connect/server`)

```ts
import {
  MemoryChallengeStore,
  createAuthChallenge,
  verifyAuthWithStore,
} from '@givelotus/browser-connect/server'

const store = new MemoryChallengeStore()

// POST /api/auth/challenge
const challenge = createAuthChallenge({ origin: 'https://app.example', action: 'login' })
store.put(challenge.nonce, challenge)

// POST /api/auth/verify (accepts raw UTF-8 JSON string/Uint8Array or parsed object)
const verified = await verifyAuthWithStore({
  result: rawRequestBody,
  origin: 'https://app.example',
  store,
  key: nonce => nonce,
})
// verified.subject => { origin: 'https://app.example', pubkey: '<64-hex BIP-340 x-only>' }
```

> **Security note on optional metadata:** `chainAddresses` and `customerInfo` on
> `WalletAuthenticateResult` and `VerifiedAuth` are **unauthenticated, wallet-supplied
> metadata** outside the 5-field BIP-340 challenge signature. Do not treat them as
> cryptographically attested facts.

### 2. Relying Party Browser (`@givelotus/browser-connect/client`)

```ts
import { requestWalletAuth } from '@givelotus/browser-connect/client'

button.addEventListener('click', async () => {
  const proof = await requestWalletAuth({
    // Async challenge factory runs after the synchronous click-gated probe / window.open
    challenge: async () => {
      const res = await fetch('/api/auth/challenge', { method: 'POST' })
      return res.json()
    },
    walletUrl: 'https://wallet.example',
  })
  await fetch('/api/auth/verify', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(proof),
  })
})
```

Pass `requestedChains` (CAIP-2 ids, in order of preference) to ask for an
address on those chains. For the web popup they are also written into the
popup address after the origin hint (`#origin=...&chains=...`), so a wallet
that serves one network per page can load on the right one before the request
arrives. A wallet that does not know `chains` ignores it.

### 3. Cross-Device QR Callback + Poll (`MemoryQrSessionStore`)

```ts
import { MemoryQrSessionStore } from '@givelotus/browser-connect/server'

const qrSessions = new MemoryQrSessionStore()

// Desktop browser starts QR sign-in:
// Store `pollToken` in a desktop-only HttpOnly pending-session cookie (NEVER in `uri`).
const { sessionId, pollToken, uri } = qrSessions.createSession({
  origin: 'https://app.example',
  callback: 'https://app.example/api/auth/qr/callback',
})

// Mobile wallet POSTs signed proof to /api/auth/qr/callback (no desktop cookie required):
await qrSessions.completeFromCallback({ result: rawBody, origin: 'https://app.example' })

// Initiating desktop browser polls with sessionId + pollToken:
const status = qrSessions.poll({ sessionId, pollToken })
if (status.status === 'completed') {
  const verified = qrSessions.redeem({
    sessionId,
    pollToken,
    completionToken: status.completionToken,
  })
}
```

## Tests

- `npm test` builds, runs the compile-time API checks in `test/*.types.ts` and the unit tests in `test/*.test.mjs`.
- `scripts/regtest-bitcoind.sh` starts a regtest bitcoind in Docker, runs `npm run test:regtest` (`test/regtest/`) against it and removes the node. It claims the Bitcoin-family HTLC of `vectors/htlc.json` with a 32-byte preimage (accepted) and a 33-byte one (rejected). `npm run test:regtest` alone needs `BITCOIND_RPC_URL`.
