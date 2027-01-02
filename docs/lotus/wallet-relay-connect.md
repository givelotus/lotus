# Relayed Wallet Connect (`lotus-relay/v1`)

`lotus-relay/v1` is a chain-agnostic, end-to-end encrypted WebSocket relay transport for [`browser-connect/1`](browser-connect.md). It connects a web application (dapp) to a Lotus wallet across devices or browser tabs (for example, desktop Safari to mobile Vase, or desktop Safari to a `wallet.lotus.net` tab) without browser extensions, WebRTC/ICE IP leakage, or server-visible secrets.

This document specifies the pairing URI, pure-WSS relay wire framing, PSK-bound X25519 + HKDF-SHA256 + AES-256-GCM key schedule, replay/reflection/fingerprinting defenses, `OriginAttestation` trust model, and deterministic cross-language test vectors. It is an application transport specification, not a consensus rule.

Machine-readable test vectors live alongside this document in [`wallet-relay-connect-vectors.json`](wallet-relay-connect-vectors.json).

---

## 1. Standards Alignment & Operating Modes

### 1.1 Chain-Agnostic CAIP Alignment

`lotus-relay/v1` aligns with the Chain Agnostic Improvement Proposals (CAIP) and transports `browser-connect/1` JSON-RPC 2.0 payloads:

- **CAIP-2 (Chain IDs):** `bip122:<genesis-id-prefix>` (see [Browser Connect — CAIP-2 chain identification](browser-connect.md#caip-2-chain-identification); e.g. Lotus testnet `bip122:00000003bcd153666757a5cfe795200b`, Lotus regtest `bip122:40c4d549e3c74ebfafa991bdee3f79ef`, or aliases `lotus:mainnet`, `lotus:testnet`, `lotus:regtest` where supported by the wallet), `eip155:<chainId>`, `solana:<genesisPrefix>`.
- **CAIP-10 (Account IDs):** `<caip2>:<address>` (e.g. `bip122:00000003bcd153666757a5cfe795200b:txpi1...`).
- **CAIP-25 / CAIP-27 (Session Handshake & Scoped RPC):** Session negotiation (`session_propose` / `session_settle`) establishes requested chains, methods (such as `wallet_fulfillIntent` and `wallet_authenticate`), and optional bounded session allowances. Subsequent JSON-RPC requests flow over the encrypted session channel.

### 1.2 Pure-WSS Transport (No WebRTC DataChannel)

`lotus-relay/v1` uses **pure WebSocket over TLS (`wss://`)** exclusively:

- Default canonical endpoint: `wss://relay.lotus.net/api/v1/relay/ws`
- Health check endpoint (strictly local process health, never probing upstream nodes): `GET /healthz`
- Heartbeat: 25-second ping/pong cadence; infrastructure Gateway/backend WebSocket timeout set to `3600s`.
- Client reconnect: Instant reconnect with exponential backoff on `visibilitychange`, `online`, and mobile `AppLifecycleState.resumed`.
- WebRTC DataChannel is explicitly excluded to avoid native binary bloat, iOS/Android background UDP ICE termination, and LAN/public IP leakage via ICE candidates.

### 1.3 Two Honest Operating Modes

1. **Cross-Device & Desktop Multi-Tab Mode** *(Desktop/Tablet browser ↔ Phone Vase Mobile, or Desktop browser ↔ Desktop `wallet.lotus.net` tab)*:
   - Relayed WSS + wallet-side scoped session allowances enable silent, zero-popup signing **while the signing wallet stays awake**.
   - Mobile wallets SHOULD provide an optional keep-awake toggle while a session is active and MUST show a persistent active-session banner with a 1-tap **Revoke** button.
2. **Same-Device Mobile Rapid Gameplay Mode** *(Mobile Safari ↔ Mobile Vase on the same phone)*:
   - Mobile OSes suspend background native apps and freeze background browser tabs within 5–30 seconds; silent push notifications are throttled and cannot drive real-time interactive moves.
   - Universal Links / App Links handle infrequent explicit actions (sign-in, deposit/buy-in, cashout, checkout). For rapid same-device mobile gameplay, applications SHOULD use a dapp-local non-extractable WebCrypto ephemeral session key funded/authorized once by the wallet, sweeping change back to the wallet on cashout.

---

## 2. Fragment Pairing URI & Universal Link Routing

### 2.1 URI Format

To prevent relay secrets from ever appearing in HTTP request paths, query strings, CDN logs, or `Referer` headers, the pairing secret `symKey` is carried exclusively in the **URI fragment (`#`)**:

```text
https://xpi.cash/w#v=1&k=<base64url-32B-symKey>&r=<relayHost>
```

| Parameter | Required | Format & Rules |
| --- | --- | --- |
| Path | Yes | `/w` (reserved on `xpi.cash`, non-colliding with `/c` Lotus Gift/Claim, `/s` send, `/a` auth, `/p` device pair) |
| `v` | Yes | Protocol version; MUST be `1` |
| `k` | Yes | 32-byte pre-shared symmetric key (`symKey`), encoded as **unpadded base64url** (RFC 4648 §5, exactly 43 characters matching `^[A-Za-z0-9_-]{43}$`) |
| `r` | No | Relay host (default: `relay.lotus.net`). Hostname (or `localhost:<port>` in local dev). |

### 2.2 Gesture & Secret Hygiene Rules

1. **Pre-gesture key generation:** The dapp MUST generate `symKey` synchronously (`crypto.getRandomValues(new Uint8Array(32))`) **before** the user's click/tap gesture so opening the Universal Link or `wallet.lotus.net/connect` tab is never blocked by Safari's async-gesture popup blocker.
2. **Universal Link & fallback redirect:**
   - Native iOS/Android wallets intercept `https://xpi.cash/w#...` via `/.well-known/apple-app-site-association` (`/w`, `/w/*`) and `/.well-known/assetlinks.json`, preserving the `#` fragment locally.
   - If no native wallet is installed, `https://xpi.cash/w` responds with `302 Found` to `https://wallet.lotus.net/connect` (`Cache-Control: no-store`, `Referrer-Policy: no-referrer`). Browsers preserve the `#` fragment client-side across the redirect without transmitting it to `xpi.cash`.
3. **Immediate fragment stripping:** Upon reading `window.location.hash`, `wallet.lotus.net/connect` MUST immediately strip the fragment via `history.replaceState(null, "", "/connect")` before any async I/O so `symKey` does not linger in browser history.

### 2.3 Relay Allowlist & SSRF Defenses

Both dapp and wallet clients MUST enforce relay URL validation before opening a WebSocket:

- Default pinned relay: `wss://relay.lotus.net` (`r = relay.lotus.net`).
- MUST require `wss://` scheme (except `ws://localhost:<port>` or `ws://127.0.0.1:<port>` or `ws://[::1]:<port>` when explicitly enabled for local development).
- MUST reject raw IPv4/IPv6 literals (outside explicit dev loopback) and RFC 1918, RFC 4193 (ULA), link-local (`169.254.0.0/16`, `fe80::/10`), and carrier-grade NAT (`100.64.0.0/10`) targets.
- Wallets MUST display an explicit confirmation prompt before connecting to any non-default custom relay host.

---

## 3. Blind Relay WebSocket Protocol (`/api/v1/relay/ws`)

The relay server is a **blind, zero-knowledge message broker**. It routes opaque encrypted envelopes by 32-byte `topic` (64 lowercase hex characters) and never inspects, decrypts, or logs plaintext payloads.

### 3.1 JSON Frame Envelope

All WebSocket text frames are UTF-8 JSON objects with a `type` discriminator.

#### Client → Relay

- **Subscribe to a topic** (and optionally fetch buffered messages after `afterSeq`):
  ```json
  { "type": "subscribe", "id": "sub-1", "topic": "<64-hex>", "afterSeq": 0 }
  ```
- **Unsubscribe from a topic**:
  ```json
  { "type": "unsubscribe", "id": "unsub-1", "topic": "<64-hex>" }
  ```
- **Publish an encrypted envelope to a topic**:
  ```json
  {
    "type": "publish",
    "id": "pub-1",
    "topic": "<64-hex>",
    "payload": "<base64url-wire-envelope>",
    "ttlSec": 300
  }
  ```
- **Acknowledge delivery of a relay sequence number** (connection-scoped; prevents another unauthenticated client from deleting messages):
  ```json
  {
    "type": "ack",
    "topic": "<64-hex>",
    "relaySeq": 42,
    "auth": "<base64url-hmac-sha256>"
  }
  ```
  Where `auth = base64url(HMAC-SHA256(key = k_relay_auth, msg = utf8("lotus-relay/v1/ack") || topicBytes || uint64_be(relaySeq)))` (or `k_pair_relay_auth` on `pairTopic`). The relay binds `ack` deletion/advancement to subscriptions on the active connection and/or verified `auth` tag.
- **Application-level ping** (in addition to WebSocket control ping/pong):
  ```json
  { "type": "ping", "ts": 1765999000000 }
  ```

#### Relay → Client

- **Delivered message**:
  ```json
  {
    "type": "message",
    "topic": "<64-hex>",
    "relaySeq": 42,
    "payload": "<base64url-wire-envelope>",
    "publishedAt": 1765999000000
  }
  ```
- **Command acknowledgement**:
  ```json
  { "type": "ok", "id": "pub-1", "relaySeq": 42 }
  ```
- **Pong**:
  ```json
  { "type": "pong", "ts": 1765999000000 }
  ```
- **Error**:
  ```json
  { "type": "error", "id": "pub-1", "code": "QUOTA_EXCEEDED", "message": "topic buffer limit reached" }
  ```

### 3.2 Hard Relay Quotas & Limits

| Parameter | Limit |
| --- | --- |
| Max WebSocket frame size | `65,536` bytes (64 KiB) |
| Max buffered messages per topic | `32` messages |
| Max buffered bytes per topic | `262,144` bytes (256 KiB) |
| Max concurrent topic subscriptions per WS | `16` topics |
| Max message TTL (`ttlSec`) | `300` seconds (5 minutes) |
| Ping/pong heartbeat interval | `25` seconds |

An `ack` does not free the topic buffer: the relay keeps every message until its TTL ends. So a sender:

- MUST publish a session message again when the relay refuses it with `QUOTA_EXCEEDED` or `RATE_LIMITED`. A refused answer to `wallet_fulfillIntent` is otherwise lost after the payment was broadcast, and the site reports a failure.
- MUST split a message that does not fit in one frame into `lotus_relay_chunk_v1` parts (`type`, `chunkId`, `index`, `total`, and `data`: base64url of at most 24,576 bytes of the JSON).
- SHOULD keep answers small, for example `rawTx` as hex, because SDK 0.3.0 does not join parts by itself.

---

## 4. Cryptographic Protocol (`lotus-relay/v1`)

All primitives are supported natively by WebCrypto (Safari 17+, Chrome, Firefox, Node 20+) and Dart `package:cryptography`:
- **Key Agreement:** X25519 (RFC 7748)
- **Hash / KDF:** SHA-256 (FIPS 180-4) and HKDF-SHA256 (RFC 5869)
- **AEAD:** AES-256-GCM (NIST SP 800-38D, 12-byte nonce, 16-byte authentication tag)

### 4.1 Notation & Byte Encoding

- `||` denotes byte-array concatenation.
- `utf8(s)` denotes the UTF-8 byte encoding of string `s` (no NUL terminator).
- `uint16_be(n)`, `uint24_be(n)`, `uint32_be(n)`, `uint64_be(n)` denote unsigned big-endian integers of 2, 3, 4, and 8 bytes respectively.
- `lenPrefixed(s) = uint16_be(len(utf8(s))) || utf8(s)`.
- `lowerHex(b)` denotes lowercase hexadecimal encoding.
- `HKDF-SHA256(ikm, salt, info, L)` denotes RFC 5869 `HKDF-Expand(HKDF-Extract(salt, ikm), info, L)`.
- `zeroSalt32` denotes 32 zero bytes (`0x00 * 32`), which per RFC 5869 §2.2 is identical to an empty salt.

### 4.2 Pairing Topic & Pairing-Phase Keys

Given the 32-byte `symKey` from the `#k=...` URI fragment:

```text
pairTopicBytes  = SHA-256(utf8("lotus-relay/v1/pair-topic") || symKey)          // 32 bytes
pairTopic       = lowerHex(pairTopicBytes)                                      // 64 hex chars

k_pair_d2w      = HKDF-SHA256(ikm = symKey, salt = zeroSalt32, info = utf8("lotus-relay/v1/pair-d2w"),        L = 32)
k_pair_w2d      = HKDF-SHA256(ikm = symKey, salt = zeroSalt32, info = utf8("lotus-relay/v1/pair-w2d"),        L = 32)
k_pair_relay_auth = HKDF-SHA256(ikm = symKey, salt = zeroSalt32, info = utf8("lotus-relay/v1/pair-relay-auth"), L = 32)
```

### 4.3 Handshake Flow (`session_propose` & `session_settle`)

1. **Dapp (`session_propose` on `pairTopic`)**:
   - Generates ephemeral X25519 keypair `(dappPriv, dappPub)` (32 bytes each).
   - Subscribes to `pairTopic`.
   - Encrypts the `session_propose` JSON payload under `k_pair_d2w` with `topicBytes = pairTopicBytes`, `direction = 0x01`, `epoch = 0`, `seq = 0`, and publishes to `pairTopic`.
   - `session_propose` contains:
     - `type: "session_propose"`
     - `version: 1`
     - `dappPub`: 64-char hex of 32-byte `dappPub`
     - `claimedOrigin`: dapp origin string (e.g. `"https://samples.lotus.net"`)
     - `requestedChains`: array of CAIP-2 identifiers
     - `requestedMethods`: array of `browser-connect/1` method names
     - `domainAttestation` (optional): `{ origin, keyId, signature, challenge }` for `/.well-known/lotus-connect.json` verification (Section 6)
     - `metadata` (optional): `{ name, icon, url }`
2. **Wallet (`session_settle` on `pairTopic`)**:
   - Parses `#v=1&k=...&r=...`, derives `pairTopic`, `k_pair_d2w`, `k_pair_w2d`, subscribes to `pairTopic`, and decrypts `session_propose`.
   - Generates ephemeral X25519 keypair `(walletPriv, walletPub)` (32 bytes each).
   - Computes `ss = X25519(walletPriv, dappPub)` (32 bytes).
   - **Mandatory All-Zero Check:** If `ss == 0x00 * 32` (constant-time comparison), abort immediately and reject the pairing.
   - Derives the session key schedule (Section 4.4), including the 6-digit SAS code.
   - Evaluates `OriginAttestation` (Section 6) and displays the approval sheet with the origin badge/warning and 6-digit SAS.
   - Upon user approval, subscribes to `sessionTopic`, then encrypts `session_settle` under `k_pair_w2d` with `topicBytes = pairTopicBytes`, `direction = 0x02`, `epoch = 0`, `seq = 0`, and publishes to `pairTopic`.
   - `session_settle` contains:
     - `type: "session_settle"`
     - `version: 1`
     - `walletPub`: 64-char hex of 32-byte `walletPub`
     - `approvedChains`: array of CAIP-2 identifiers
     - `approvedMethods`: array of method names
     - `accounts`: optional CAIP-10 account list
     - `allowance`: optional bounded session allowance summary
3. **Mandatory Topic Rotation & Zeroization**:
   - Upon sending `session_settle` (wallet) and receiving/verifying `session_settle` (dapp):
     1. Dapp computes `ss = X25519(dappPriv, walletPub)`, aborts if `ss == 0x00 * 32`, and derives the identical session keys (Section 4.4).
     2. **Both sides immediately unsubscribe from `pairTopic`.**
     3. **Both sides zeroize `symKey`, `k_pair_d2w`, `k_pair_w2d`, `k_pair_relay_auth`, `dappPriv`, `walletPriv`, and `ss` in memory.**
     4. All subsequent JSON-RPC traffic flows exclusively on `sessionTopic` using `k_d2w` and `k_w2d`.

### 4.4 PSK-Bound Session Key Schedule

First compute the domain-separated, length-delimited `transcriptHash`:

```text
transcriptInput = utf8("lotus-relay/v1/transcript")
               || pairTopicBytes                 // 32 bytes
               || dappPub                        // 32 bytes
               || walletPub                      // 32 bytes
               || lenPrefixed(relayOrigin)       // uint16_be(len) || utf8(relayOrigin), e.g. "wss://relay.lotus.net"
               || lenPrefixed(claimedOrigin)     // uint16_be(len) || utf8(claimedOrigin), e.g. "https://samples.lotus.net" or ""

transcriptHash  = SHA-256(transcriptInput)       // 32 bytes
```

Then derive the session PRK and subkeys with `salt = symKey` and `ikm = ss`:

```text
prk               = HKDF-Extract(salt = symKey, ikm = ss)   // HMAC-SHA256(key = symKey, msg = ss)

sessionTopicBytes = HKDF-SHA256(ikm = ss, salt = symKey, info = utf8("lotus-relay/v1/session-topic") || transcriptHash, L = 32)
sessionTopic      = lowerHex(sessionTopicBytes)             // 64 hex chars

k_d2w             = HKDF-SHA256(ikm = ss, salt = symKey, info = utf8("lotus-relay/v1/k-d2w")         || transcriptHash, L = 32)
k_w2d             = HKDF-SHA256(ikm = ss, salt = symKey, info = utf8("lotus-relay/v1/k-w2d")         || transcriptHash, L = 32)
k_sas             = HKDF-SHA256(ikm = ss, salt = symKey, info = utf8("lotus-relay/v1/k-sas")         || transcriptHash, L = 8)
k_relay_auth      = HKDF-SHA256(ikm = ss, salt = symKey, info = utf8("lotus-relay/v1/relay-auth")    || transcriptHash, L = 32)
```

#### 6-Digit Short Authentication String (SAS)

Interpret `k_sas` (8 bytes) as an unsigned 64-bit big-endian integer and reduce modulo `1,000,000`, zero-padded to 6 decimal digits:

```text
sasInt  = uint64_be(k_sas) mod 1_000_000
sasCode = zeroPad6(sasInt)    // e.g. "905592", displayed as "905 592"
```

Equivalent 53-bit-safe formula (for runtimes without 64-bit unsigned ints):
`(((uint32_be(k_sas[0..4]) % 1_000_000) * 967296) + uint32_be(k_sas[4..8])) % 1_000_000`.

### 4.5 Symmetric Key Ratchet

To provide forward secrecy across long-lived sessions, each direction ratchets its symmetric key independently:

- **Triggers:** After `100` messages sent in the current epoch OR `300,000 ms` (5 minutes) elapsed since the epoch began, whichever comes first.
- **Derivation:** Increment `epoch` (`0 <= epoch <= 0xFFFFFF`, 24-bit unsigned), reset `seq = 0`, and derive:
  ```text
  k_next = HKDF-SHA256(
    ikm  = k_current,
    salt = sessionTopicBytes,
    info = utf8("lotus-relay/v1/ratchet") || direction (1B) || uint24_be(nextEpoch),
    L    = 32
  )
  ```
- **Epoch overflow:** If `epoch` would exceed `0xFFFFFF`, terminate the session and require re-pairing.
- **Zeroization:** Zeroize `k_current` once in-flight messages for `epoch` are acknowledged or after a 30-second out-of-order grace window.

### 4.6 AEAD Framing, Nonce, AAD, and 256-Byte Bucket Padding

#### Direction Byte

| Value | Direction | Key |
| --- | --- | --- |
| `0x01` | Dapp → Wallet (`d2w`) | `k_pair_d2w` (pairing) / `k_d2w` (session) |
| `0x02` | Wallet → Dapp (`w2d`) | `k_pair_w2d` (pairing) / `k_w2d` (session) |

#### 256-Byte Fixed Bucket Plaintext Padding

To resist message-length fingerprinting of JSON-RPC methods and amounts:

1. Encode JSON payload as UTF-8 bytes `P` of length `N` (`0 <= N <= 65,531`).
2. Compute `paddedLen = ceil((4 + N) / 256) * 256` (minimum `256` bytes).
3. Construct `padded = uint32_be(N) || P || (0x00 * (paddedLen - 4 - N))`.
4. **Decryption validation:** Receiver MUST verify `len(padded) >= 256`, `len(padded) % 256 == 0`, `4 + N <= len(padded)`, and that **every** trailing padding byte is `0x00`. Reject otherwise.

#### Nonce, AAD, and Wire Envelope

```text
nonce        = direction (1B) || uint24_be(epoch) || uint64_be(seq)      // 12 bytes
AAD          = topicBytes (32B) || nonce (12B)                           // 44 bytes
ctAndTag     = AES-256-GCM-Encrypt(key, nonce, AAD, padded)              // paddedLen + 16 bytes
wireEnvelope = 0x01 (1B version) || nonce (12B) || ctAndTag              // 13 + paddedLen + 16 bytes
```

When transmitted over the JSON relay frame, `payload = base64url(wireEnvelope)` (unpadded).

---

## 5. Replay, Reflection & Key-Cloning Defenses

1. **Directional Key & Nonce Separation (Zero Reflection):** `d2w` (`0x01`) and `w2d` (`0x02`) use distinct keys and distinct direction bytes in both `nonce` and `AAD`. A peer MUST reject any incoming message whose `direction` matches its own outbound direction.
2. **64-Bit Sliding Replay Window:** For each incoming `(direction, epoch)`, maintain `highestSeq` (initialized to `-1`) and a 64-bit bitmask `windowMask` (`bit 0` = `highestSeq`, `bit k` = `highestSeq - k`).
   - Messages with `seq <= highestSeq - 64` MUST be rejected.
   - Advance `highestSeq` and shift `windowMask` only **after** AES-256-GCM authentication and padding validation succeed.
3. **Duplicate-`seq` Kill Switch (Key-Cloning Detection):**
   - For each accepted `(epoch, seq)` in the active window, store a digest (e.g. SHA-256) of `wireEnvelope`.
   - If `(epoch, seq)` arrives again with the **identical** `wireEnvelope` digest (benign relay redelivery on reconnect before `ack`), silently deduplicate and ignore.
   - If `(epoch, seq)` arrives with a **different** `wireEnvelope` digest (or fails authentication after already being accepted), treat it as a **key-cloning / nonce-reuse attack**: **immediately terminate the session**, zeroize all session keys, unsubscribe from `sessionTopic`, and alert the user.
4. **JSON-RPC `request.id` Deduplication:** Wallets MUST track seen `request.id` values per session and reject duplicate request IDs even when delivered under a fresh `seq`.

---

## 6. `OriginAttestation` Model & Hard Security Invariants

Because a blind relay cannot attest to a remote web page's origin the way a browser extension `sender.origin` or `MessageEvent.origin` does, wallets MUST replace raw `verifiedOrigin: string` parameters with a discriminated union:

```ts
export type OriginAttestation =
  | { kind: 'browser-attested'; origin: string }
  | { kind: 'domain-attested'; origin: string; keyId: string }
  | { kind: 'unverified-relayed'; claimedOrigin?: string; sessionId: string };
```

### 6.1 Domain Attestation (`/.well-known/lotus-connect.json`)

A dapp MAY upgrade a relayed connection from `unverified-relayed` to `domain-attested` by:

1. Publishing `https://<origin>/.well-known/lotus-connect.json` over HTTPS (`200 OK`, no cross-origin redirect, `Content-Type: application/json`):
   ```json
   {
     "version": 1,
     "keys": [
       {
         "kid": "k1",
         "alg": "Ed25519",
         "publicKey": "<base64url-32B-ed25519-pubkey>"
       }
     ]
   }
   ```
2. Signing the domain attestation payload `utf8("lotus-relay/v1/domain-attest") || pairTopicBytes || dappPub || lenPrefixed(origin)` with the private key corresponding to `kid` and including `{ origin, keyId, signature }` in `session_propose`.
3. The wallet fetches `https://<origin>/.well-known/lotus-connect.json` directly (never via the relay), verifies the Ed25519 signature, and displays both the verified domain badge and the 6-digit SAS.

### 6.2 Hard Invariants for `unverified-relayed`

When `originAttestation.kind === 'unverified-relayed'`, wallets MUST enforce ALL of the following invariants:

1. **Zero origin-grant reuse:** NEVER consult `grants.get(claimedOrigin)` for auto-approval and NEVER share browser-attested per-origin session allowances.
2. **Session-key binding:** Bind any relayed session allowance strictly to `(sessionId, dappPub)` and destroy it immediately upon session disconnect, revocation, or wallet lock.
3. **No silent payment or burn allowances:** Forbid silent/auto-approved `payment` or `burn` allowances on `unverified-relayed` origins; require explicit user confirmation per transaction (scoped contract-call allowances with tight atom caps MAY be opted into explicitly by the user after viewing the warning + SAS).
4. **Single-writer async spend mutex & velocity caps:** Serialize all allowance checks and balance/limit decrements behind a single-writer async mutex (preventing TOCTOU burst overspends when queued relay messages arrive simultaneously upon mobile wake) and enforce per-minute velocity caps.
5. **Mandatory UI warning:** Display an amber `"Unverified remote site"` warning alongside the 6-digit SAS code in both the approval sheet and the active-session banner.
6. **Non-extractable key storage:** Keep active dapp relay keys in JS closure memory or wrap them with a non-extractable WebCrypto `CryptoKey` in IndexedDB; NEVER store raw relay keys or `symKey` in `sessionStorage` or `localStorage`.

---

## 7. Deterministic Test Vectors

The following test vectors were generated and cross-verified identically using WebCrypto (`SubtleCrypto`) and Node.js `node:crypto` (RFC 7748 §6.1 X25519 test scalars). TypeScript (`@givelotus/browser-connect`), Dart (`sdk/dart`), and Go implementations MUST assert exact byte-for-byte parity against [`wallet-relay-connect-vectors.json`](wallet-relay-connect-vectors.json).

```json
{
  "version": 1,
  "protocol": "lotus-relay/v1",
  "pairing": {
    "symKeyHex": "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
    "symKeyBase64Url": "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
    "relayHost": "relay.lotus.net",
    "relayOrigin": "wss://relay.lotus.net",
    "claimedOrigin": "https://samples.lotus.net",
    "pairingUri": "https://xpi.cash/w#v=1&k=AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8&r=relay.lotus.net",
    "pairTopic": "36c252b070e18547b12f9deef716e698dde35b5d7208147b5ec3d818d257210b",
    "kPairD2WHex": "99168ceb0086e0ba705a952ed21c8dbd967009bb7b0e90c98e6b85cd212aabfc",
    "kPairW2DHex": "42c5181f5ce0b848884a5f99530cd939ca88efcf389c1d2fddd10242e4709f54",
    "kPairRelayAuthHex": "151b30d58cb89448a950f1be3a1067b49b3bac669b580c3984a35d0ecbab4736"
  },
  "handshake": {
    "dappPrivHex": "77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a",
    "dappPubHex": "8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a",
    "walletPrivHex": "5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb",
    "walletPubHex": "de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f",
    "sharedSecretHex": "4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742",
    "transcriptInputHex": "6c6f7475732d72656c61792f76312f7472616e73637269707436c252b070e18547b12f9deef716e698dde35b5d7208147b5ec3d818d257210b8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6ade9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f00157773733a2f2f72656c61792e6c6f7475732e6e6574001968747470733a2f2f73616d706c65732e6c6f7475732e6e6574",
    "transcriptHashHex": "0de6a1bacaca2406285209a73973c88cd25828d7f3815174dc976be65418e559",
    "prkHex": "b0ef915c48b15e3292a474783a59ffbd7a8f06b05e1a6efe90e23b46ffeaef91",
    "sessionTopic": "cae4034c30777958d0f1f2523f8a243dbd4be50e7ba175ed688357c1eebfbcf4",
    "kD2WHex": "715378bc6697094aa88b49a3192faec97d0f333cfb0fedb871d2d62eced66df9",
    "kW2DHex": "4161915ee666ceea4af48685908e696a43aa493b37fac23e19b016a3134dd49e",
    "kSasHex": "0b7be894f58a5578",
    "sasCode": "905592",
    "kRelayAuthHex": "2fe12f9e5cf0655ee2a8098ca2b9705cf5db480781029f5d9cdd22963b766b61"
  },
  "ratchet": {
    "direction": 1,
    "fromEpoch": 0,
    "toEpoch": 1,
    "kD2WEpoch1Hex": "85b66a0f4f40a521e96c736062ab1b9a2fcec33171c2847673bc6fd62f3f5590"
  },
  "encryption": {
    "direction": 1,
    "epoch": 0,
    "seq": 1,
    "plaintextJson": "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"wallet_fulfillIntent\",\"params\":{\"caip2\":\"bip122:00000003bcd153666757a5cfe795200b\",\"intent\":{\"kind\":\"ping\"}}}",
    "plaintextUtf8Hex": "7b226a736f6e727063223a22322e30222c226964223a312c226d6574686f64223a2277616c6c65745f66756c66696c6c496e74656e74222c22706172616d73223a7b226361697032223a226269703132323a3030303030303033626364313533363636373537613563666537393532303062222c22696e74656e74223a7b226b696e64223a2270696e67227d7d7d",
    "paddedPlaintextLen": 256,
    "paddedPlaintextHex": "0000008e7b226a736f6e727063223a22322e30222c226964223a312c226d6574686f64223a2277616c6c65745f66756c66696c6c496e74656e74222c22706172616d73223a7b226361697032223a226269703132323a3030303030303033626364313533363636373537613563666537393532303062222c22696e74656e74223a7b226b696e64223a2270696e67227d7d7d0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000",
    "nonceHex": "010000000000000000000001",
    "aadHex": "cae4034c30777958d0f1f2523f8a243dbd4be50e7ba175ed688357c1eebfbcf4010000000000000000000001",
    "ciphertextAndTagHex": "0b9d7b30ee6861d0be59109b24b21d7d8fdceff5945d66630c51ac4c4324f7a856eee4fba82d992a4a7430bb73f31735af8dfee231af52220e0a2fb3a8d0197435f503db83d5f8e5c6ee4685c8039e872bacaa52c0226b35a1efc544a6e740e398447bda8b40851188202c4577562554eb5a9f3e077901eaafa5d9a92365fb1491df469d1355ab52c9e628622feefee5eba7a22da57e1278e7bab414572e0a9cebe51961d1c3c3ca173f30acd45a92dbbaac2010ca2b0202a84fbac62371a518487d4edffb59dcfa2206a6bde19dbe38e6c0895e7ce951f3df1429c2a489b6e755973ca1b796912d6f9f400057a8c0696bf9806a71709ebbdf310f849a4c1c45b12e58d57ba3614a79c8baf6a0a02614",
    "wireEnvelopeHex": "010100000000000000000000010b9d7b30ee6861d0be59109b24b21d7d8fdceff5945d66630c51ac4c4324f7a856eee4fba82d992a4a7430bb73f31735af8dfee231af52220e0a2fb3a8d0197435f503db83d5f8e5c6ee4685c8039e872bacaa52c0226b35a1efc544a6e740e398447bda8b40851188202c4577562554eb5a9f3e077901eaafa5d9a92365fb1491df469d1355ab52c9e628622feefee5eba7a22da57e1278e7bab414572e0a9cebe51961d1c3c3ca173f30acd45a92dbbaac2010ca2b0202a84fbac62371a518487d4edffb59dcfa2206a6bde19dbe38e6c0895e7ce951f3df1429c2a489b6e755973ca1b796912d6f9f400057a8c0696bf9806a71709ebbdf310f849a4c1c45b12e58d57ba3614a79c8baf6a0a02614",
    "wireEnvelopeBase64Url": "AQEAAAAAAAAAAAAAAQudezDuaGHQvlkQmySyHX2P3O_1lF1mYwxRrExDJPeoVu7k-6gtmSpKdDC7c_MXNa-N_uIxr1IiDgovs6jQGXQ19QPbg9X45cbuRoXIA56HK6yqUsAiazWh78VEpudA45hEe9qLQIURiCAsRXdWJVTrWp8-B3kB6q-l2akjZfsUkd9GnRNVq1LJ5ihiL-7-5eunoi2lfhJ457q0FFcuCpzr5Rlh0cPDyhc_MKzUWpLbuqwgEMorAgKoT7rGI3GlGEh9Tt_7Wdz6IgamveGdvjjmwIlefOlR898UKcKkibbnVZc8obeWkS1vn0AAV6jAaWv5gGpxcJ673zEPhJpMHEWxLljVe6NhSnnIuvagoCYU"
  }
}
```
