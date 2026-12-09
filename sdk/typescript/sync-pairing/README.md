# `@lotus/sync-pairing`

Browser-safe TypeScript SDK for cross-device encrypted account and wallet bundle pairing in **Lotus** (`XPI`) and **Vase**.

Combines **CPace balanced PAKE** (`CPACE-RISTR255-SHA512`, `draft-irtf-cfrg-cpace-21`), a uniform **6-digit PIN**, and **AES-256-GCM** (or **XChaCha20-Poly1305**) authenticated encryption with a QR URI codec and relay rendezvous polling client.

## Features

- **Zero framework or store dependencies** — pure ESM TypeScript targeting ES2022 (`Uint8Array`, `fetch`, Web Crypto `crypto.getRandomValues`), usable in browsers, extensions, mobile WebViews, and Node.js.
- **Offline brute-force resistant (`cpace`)** — derives an ephemeral Ristretto255 generator from the 6-digit PIN and fresh session ID; passive observers learn nothing to test PINs offline, and active attackers get at most one online guess per PIN.
- **Key-confirmed bundle encryption (`sync-pairing`)** — encrypts the JSON bundle with AES-256-GCM (default) or XChaCha20-Poly1305 only after the receiver proves knowledge of the shared key. A wrong PIN receives no ciphertext, rotates the sender PIN, and terminates the session after 3 failures.
- **QR URI & manual code codec + relay transport (`cross-device-pairing`)** — encodes/parses `vase-pair:v1` (or any custom scheme) QR URIs and `<sessionId>-<pin>` manual codes, and drives sender/receiver state machines over an HTTP relay rendezvous.
- **Portable sync bundle sanitization (`sync-bundle`)** — validates account sync bundles and strips unknown fields or wallet spend inventories (`utxos`, `nonceCache`) before applying preferences.

## Usage

### Local / Direct Sender & Receiver State Machines

```ts
import {
  createSyncSender,
  receiveSyncBundle,
  syncSenderConfirm,
  syncSenderHello,
} from '@lotus/sync-pairing'

const bundle = {
  version: 1,
  exportedAtMs: Date.now(),
  accountAddress: 'xpi1qexampleaddress',
  displayName: 'Alice',
  backupShares: ['ms12shareone', 'ms12sharetwo'],
}

let sender = createSyncSender(bundle)

const result = await receiveSyncBundle(sender.pin, async (type, payload) => {
  if (!sender) return { ok: false, reason: 'no-sender' }
  if (type === 'pair-hello') {
    const next = syncSenderHello(sender)
    sender = next.state
    return next.reply
  }
  const next = syncSenderConfirm(sender, payload)
  sender = next.state
  return next.reply
})
```

### Cross-Device QR + Relay Pairing

```ts
import {
  RelayPairingClient,
  receiveAccountOverRelay,
  sendAccountOverRelay,
  startCrossDevicePairingSession,
} from '@lotus/sync-pairing'

const client = new RelayPairingClient('https://relay.lotus.net')
const session = await startCrossDevicePairingSession({
  client,
  host: 'r', // receiver displays session.qrUri (`vase-pair:v1?...`)
})

// On the receiver device:
const received = receiveAccountOverRelay({
  client,
  sessionId: session.sessionId,
  pin: session.pin,
})

// On the sender device (after scanning QR or entering session.manualCode):
const sent = sendAccountOverRelay({
  client,
  sessionId: session.sessionId,
  pin: session.pin,
  bundle,
})

await Promise.all([sent, received])
```

## Development

```bash
npm test
npm run typecheck
npm run build
```
