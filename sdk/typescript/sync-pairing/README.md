# `@givelotus/sync-pairing`

Browser-safe TypeScript SDK for cross-device encrypted account and wallet bundle pairing in **Lotus** (`XPI`) and **Vase**.

Combines **CPace balanced PAKE** (`CPACE-RISTR255-SHA512`, `draft-irtf-cfrg-cpace-21`), a uniform **6-digit PIN**, mandatory **application domain separation**, and **AES-256-GCM** (or **XChaCha20-Poly1305**) authenticated encryption with a QR URI codec and relay rendezvous polling client.

## Features

- **Zero framework or store dependencies** — pure ESM TypeScript targeting ES2022 (`Uint8Array`, `fetch`, Web Crypto `crypto.getRandomValues`), usable in browsers, extensions, mobile WebViews, and Node.js.
- **Mandatory application domain separation** — callers MUST supply an explicit `appDomain` (e.g. `"vase-pair/v1"`) and QR `scheme` (never defaulting to a shared cross-app domain):
  - QR parsing rejects mismatched schemes immediately with `reason: 'domain-mismatch'`.
  - `appDomain` is cryptographically bound into the CPace generator (`CI`), role confirmation tags (`ADa`/`ADb`), HKDF-SHA512 salt (`${appDomain}|` || sid) & info (`${appDomain}|bundle`), and AEAD associated data (`${appDomain}|` || sid || Ya || Yb), so even manual 6-digit PIN entry across two different apps fails closed.
- **Offline brute-force resistant (`cpace`)** — derives an ephemeral Ristretto255 generator from the 6-digit PIN and fresh session ID; passive observers learn nothing to test PINs offline, and active attackers get at most one online guess per PIN.
- **Key-confirmed bundle encryption (`sync-pairing`)** — encrypts the JSON bundle with AES-256-GCM (default) or XChaCha20-Poly1305 only after the receiver proves knowledge of the shared key. A wrong PIN receives no ciphertext, rotates the sender PIN, and terminates the session after 3 failures.
- **QR URI & manual code codec + relay transport (`cross-device-pairing`)** — encodes/parses `<scheme>?...` QR URIs and `<sessionId>-<pin>` manual codes, and drives sender/receiver state machines over an HTTP relay rendezvous.
- **Portable sync bundle sanitization (`sync-bundle`)** — validates account sync bundles and strips unknown fields or wallet spend inventories (`utxos`, `nonceCache`) before applying preferences.

## Usage

### Local / Direct Sender & Receiver State Machines

```ts
import {
  createSyncSender,
  receiveSyncBundle,
  syncSenderConfirm,
  syncSenderHello,
} from '@givelotus/sync-pairing'

const APP_DOMAIN = 'vase-pair/v1'

const bundle = {
  version: 1,
  exportedAtMs: Date.now(),
  accountAddress: 'xpi1qexampleaddress',
  displayName: 'Alice',
  backupShares: ['ms12shareone', 'ms12sharetwo'],
}

let sender = createSyncSender(bundle, { appDomain: APP_DOMAIN })

const result = await receiveSyncBundle(
  sender.pin,
  async (type, payload) => {
    if (!sender) return { ok: false, reason: 'no-sender' }
    if (type === 'pair-hello') {
      const next = syncSenderHello(sender)
      sender = next.state
      return next.reply
    }
    const next = syncSenderConfirm(sender, payload)
    sender = next.state
    return next.reply
  },
  { appDomain: APP_DOMAIN },
)
```

### Cross-Device QR + Relay Pairing

```ts
import {
  RelayPairingClient,
  receiveAccountOverRelay,
  sendAccountOverRelay,
  startCrossDevicePairingSession,
} from '@givelotus/sync-pairing'

const APP_DOMAIN = 'vase-pair/v1'
const client = new RelayPairingClient('https://relay.lotus.net')
const session = await startCrossDevicePairingSession({
  client,
  host: 'r', // receiver displays session.qrUri (`vase-pair/v1?...`)
  scheme: APP_DOMAIN,
})

// On the receiver device:
const received = receiveAccountOverRelay({
  client,
  sessionId: session.sessionId,
  pin: session.pin,
  appDomain: APP_DOMAIN,
})

// On the sender device (after scanning QR or entering session.manualCode):
const sent = sendAccountOverRelay({
  client,
  sessionId: session.sessionId,
  pin: session.pin,
  bundle,
  appDomain: APP_DOMAIN,
})

await Promise.all([sent, received])
```

## Development

```bash
npm test
npm run typecheck
npm run build
```
