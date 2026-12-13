# Multi-Wallet Deep-Link & Interactive Receive-Callback Protocol (`lotus:` URI v1)

Status: **candidate wallet deep-link and callback specification** (`lotus:` URI v1),
provisional through pre-launch testnet. This is a wallet-to-application URI and HTTP
callback protocol, not a consensus change. It complements
[Browser Connect (`lotus-connect/1`)](browser-connect.md) and
[Lotus Application Message Signing (`lotus-chain-bound-compact-ecdsa-v1`)](message-signing.md).

In examples, `bip122:<genesis-id-prefix>` stands for a network's chain id: the first 32 hex characters of its genesis block id as the node prints it (`getblockhash 0`). The mainnet value does not exist until the mainnet genesis is mined.

---

## 1. Scope & Relationship to Browser Connect

[`browser-connect.md`](browser-connect.md) (`lotus-connect/1`) defines how a web
application inside a desktop or mobile browser communicates with an installed browser
extension or companion wallet over a dedicated W3C `MessageChannel`.

However, many real-world wallet interactions occur **outside** a browser-extension context:
- Scanning a QR code on a desktop monitor or point-of-sale terminal with a mobile wallet.
- Tapping a link inside a chat application, email client, or native mobile app (for
  example, a payout bot, exchange withdrawal page, faucet, or merchant refund link).
- Running multiple Lotus wallets side by side on the same device (such as Vase, Rapture,
  or third-party wallets) without hardcoding vendor-specific schemes.

`lotus:` URI v1 specifies:
1. A **backward-compatible URI grammar** preserving all existing static `lotus:<address>`
   payment links and QR codes.
2. **Action dispatch URIs** (`lotus:pay`, `lotus:receive`, `lotus:sign`) that work across
   any compliant Lotus wallet.
3. An **interactive receive-callback protocol** (`lotus:receive`) allowing an external
   application to request a fresh receiving address—and optional origin-bound proof of
   control—via out-of-band HTTPS `POST` or same-device return URL.

---

## 2. URI Syntax & Action Dispatch

### 2.1 Scheme & Authority Normalization

Compliant wallets MUST register the `lotus:` URI scheme and MUST accept both hierarchical
(`lotus://<target>?...`) and opaque (`lotus:<target>?...`) spellings identically,
normalizing `lotus://` by stripping the leading `//` before target classification.

### 2.2 Target Classification (Backward-Compatible)

The target segment immediately following `lotus:` (or `lotus://`) and preceding `?` (or
end-of-string) is classified deterministically:

| Target Form | Dispatch Mode | Example |
| :--- | :--- | :--- |
| Recognized Lotus address (`xpi1...`, `txpi1...`, `rxpi1...`, or legacy `lotus_...`) | **Static Pay** (backward-compatible) | `lotus:xpi1q...?amount=1000000&label=Coffee` |
| `pay` | **Action: Pay** | `lotus:pay?to=xpi1q...&amount=1000000&memo=Order%2042` |
| `receive` | **Action: Receive / Callback** | `lotus:receive?cb=https%3A%2F%2Fbot.example.com%2Fcb&nonce=...` |
| `sign` | **Action: Message Sign** | `lotus:sign?cb=https%3A%2F%2Fapp.example.com%2Fauth&nonce=...` |

Because Bech32m Lotus addresses always include a network HRP prefix (`xpi1`, `txpi1`,
`rxpi1`) and checksum length >= 14 characters, the reserved action keywords `pay`,
`receive`, and `sign` are strictly disjoint from every valid address. Unknown action
keywords MUST be rejected with a clear user-facing error.

### 2.3 Backward-Compatible Static Pay (`lotus:<address>`)

Existing payment QR codes and links (including Vase's `parseSendURI`) continue to work
unchanged:

```text
lotus:<address>[?amount=<atoms>&label=<utf8>&memo=<utf8>&chain=<chain>]
```

- `amount`: Non-negative decimal integer in **base units (atoms)** (matching existing
  Lotus wallet URI conventions; decimal XPI notation MUST NOT be silently guessed if
  ambiguous—wallets displaying amounts MUST format both XPI and exact atoms clearly).
- `label`: Optional short display name for the recipient (untrusted UI hint; max 64 UTF-8
  bytes).
- `memo`: Optional payment description (untrusted UI hint; max 256 UTF-8 bytes).
- `chain`: Optional explicit chain identifier (Section 2.5); when omitted, inferred from
  the address HRP (`xpi1` → mainnet, `txpi1` → testnet, `rxpi1` → regtest).

### 2.4 Action URIs (`lotus:pay` and `lotus:sign`)

- **`lotus:pay`**: Accepts `to` (Lotus address or `open-handle/1` handle), `amount`,
  `token` (optional 64-hex `token_id`), `label`, `memo`, `chain`, and optional `cb` /
  `ret` notification URLs.
- **`lotus:sign`**: Requests an origin-bound `lotus-chain-bound-compact-ecdsa-v1`
  signature over a structured challenge bound to the verified callback `origin`, `chain`,
  and `nonce` (never an arbitrary unprefixed transaction sighash).

### 2.5 Chain Identifiers (`chain`)

Wallets MUST accept canonical [CAIP-2](https://chainagnostic.org/CAIPs/caip-2) identifiers
(defined in [`browser-connect.md`](browser-connect.md)) as well as compact Lotus aliases
designed to keep QR codes small:

| Network | Canonical CAIP-2 (`chain`) | Compact Alias | Address HRP | `ChainID[32]` |
| :--- | :--- | :--- | :--- | :--- |
| **Lotus Mainnet** | `bip122:` and the first 32 hex characters of the genesis block id; the genesis nonce is not chosen yet | `lotus:mainnet` | `xpi` | `36df495b8bf7cd48ed5a3edc73f94ecfc83ac88aa3132d25e2728695ba424aab` |
| **Lotus Testnet** | `bip122:5041555a85275ac0428b7aa9c65b65f7` | `lotus:testnet` | `txpi` | `351f977dc036298ecd5e3fd985695a29ecf5e0f8ddf8a8b41007f4b51367f806` |
| **Lotus Regtest** | `bip122:a5333ff94c5e5c1d82649917d3f6ed5d` | `lotus:regtest` | `rxpi` | `244898178ea06f0573852df89bc01ad80a65953abe6450d9bdf860ec5b2a5d7a` |

When signing a `lotus-receive-callback/1` proof (Section 3.4), the canonical CAIP-2
identifier MUST always be used in the signed statement regardless of whether the URI
passed the compact alias.

---

## 3. Interactive Receive / Callback Protocol (`lotus:receive`)

`lotus:receive` enables an application (chat bot, exchange, faucet, merchant) to request
a fresh receiving address from any user wallet without copy-pasting addresses manually.

### 3.1 Query Parameters & QR Size Budget

```text
lotus:receive?cb=<https-url>&ret=<url>&chain=<chain>&nonce=<token>&exp=<unix-sec>&proof=<0|1>&label=<utf8>
```

| Param | Required | Description |
| :--- | :--- | :--- |
| `cb` | Conditional | Out-of-band HTTPS `POST` callback URL (`https://`, port 443). Required unless `ret` is supplied for stateless same-device handoff. |
| `ret` | Conditional | Same-device return URL to open after completion or cancellation (`https://` or registered app scheme). |
| `chain` | No | Target network CAIP-2 ID or compact alias (defaults to `lotus:mainnet`). |
| `nonce` | Yes | Server-generated single-use opaque correlation token (16–64 URL-safe ASCII chars, `>= 128` bits of entropy). |
| `exp` | Yes | Request expiration timestamp as Unix epoch seconds (integer). Wallets MUST reject expired requests and SHOULD reject `exp` more than 24 hours in the future. |
| `proof` | No | `"1"` requests an origin-bound ownership proof (Section 3.4); `"0"` or omitted requests address delivery only. |
| `label` | No | Untrusted requester display hint (max 64 UTF-8 bytes). MUST be visually subordinated to the verified HTTPS `origin`. |

**QR Size Budget**: Application generators SHOULD keep the complete `lotus:receive?...`
URI **<= 350 bytes** (fitting cleanly inside QR Code Version <= 11 at Medium error
correction) so camera scanners on budget smartphones decode it instantaneously.

### 3.2 Out-of-Band HTTPS `POST` Callback (`cb`)

When `cb` is present, after the user explicitly approves the consent prompt (Section 4),
the wallet derives a fresh unused receiving address and executes:

```http
POST <cb> HTTP/1.1
Content-Type: application/json
Accept: application/json
```

#### Request Body (Wallet → Requester)

```json
{
  "version": 1,
  "chain": "bip122:<genesis-id-prefix>",
  "address": "xpi1q...",
  "nonce": "9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c",
  "issued_at": 1796584800,
  "proof": {
    "scheme": "lotus-chain-bound-compact-ecdsa-v1",
    "statement": "lotus-receive-callback/1\norigin: https://bot.example.com\nchain: bip122:<genesis-id-prefix>\naddress: xpi1q...\nnonce: 9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c\nissued_at: 1796584800\nexp: 1796585100",
    "signature": "<canonical-65-byte-base64>"
  }
}
```

- `proof` is included **if and only if** `proof=1` was requested and approved.
- `issued_at` is the wallet's current Unix epoch time in seconds (`issued_at <= exp`).

#### Response Body (Requester → Wallet)

The requester validates `nonce`, `exp`, `chain`, `address`, and (if required) `proof`,
consumes the single-use `nonce`, and returns HTTP `200 OK` (or `201 Created`):

```json
{
  "ok": true,
  "message": "Payout address linked for @alice"
}
```

On error, the requester returns HTTP `4xx` with:

```json
{
  "ok": false,
  "error": "NONCE_EXPIRED",
  "message": "This link has expired. Request a new link from the bot."
}
```

The wallet displays the plain-text `message` (HTML-escaped, capped at 160 characters) as
confirmation or error feedback.

### 3.3 Same-Device Return URL (`ret`) Handoff

There are two modes for `ret`:

1. **Paired with `cb` (Recommended)**:
   - The wallet MUST complete the `POST` to `cb` **first**.
   - Only after `cb` succeeds (or the user cancels), the wallet navigates the OS browser or
     calling app to:
     ```text
     <ret>?nonce=<nonce>&status=ok
     ```
     (or `status=cancelled` / `status=error`). No address or signature is placed in the
     query string.
   - **Origin-match rule**: When `ret` is an `https://` URL, its eTLD+1 MUST match `cb`'s
     eTLD+1; otherwise the wallet MUST display an explicit cross-domain redirect warning
     before navigating.
2. **Stateless `ret`-only mode (`cb` omitted)**:
   - Intended only for purely client-side same-device flows where no backend callback
     server exists.
   - `ret` MUST be `https://` (or an explicitly user-confirmed app deep link).
   - The wallet MUST place all response fields in the **URL fragment (`#...`)**, never in
     the query string (`?...`), so HTTP servers, reverse proxies, and `Referer` headers
     never log the address or proof:
     ```text
     https://app.example.com/receive#version=1&chain=bip122%3A%3Cgenesis-id-prefix%3E&address=xpi1q...&nonce=...&issued_at=...&sig=...
     ```
   - When `proof=1` is used in stateless `ret`-only mode, `origin` in the signed statement
     is the verified `https://` origin of `ret`.

### 3.4 Origin-Bound Proof of Ownership (`lotus-receive-callback/1`)

When `proof=1`, the requester needs cryptographic assurance that the user controls the
returned address and explicitly authorized binding it to *this* requester on *this*
network.

**Hard Rule**: A wallet MUST NEVER sign an arbitrary caller-supplied string during
`lotus:receive`. It MUST construct the exact canonical UTF-8 statement below (LF `\n`
line endings, no trailing newline):

```text
lotus-receive-callback/1
origin: <https-origin>
chain: <canonical-caip2>
address: <native-type-1-address>
nonce: <nonce>
issued_at: <unix-seconds>
exp: <unix-seconds>
```

Where:
- `<https-origin>` is `scheme + "://" + lowercase-ascii-host` of `cb` (or `ret` in
  `ret`-only mode), with no path, query, fragment, or default `:443` port.
- `<canonical-caip2>` is the full CAIP-2 string from Section 2.5 (never the short alias).
- `<native-type-1-address>` is the freshly derived Lotus type-1 single-key address
  ([`addresses.md`](addresses.md)).

The wallet signs this exact UTF-8 byte string using
**`lotus-chain-bound-compact-ecdsa-v1`** ([`message-signing.md`](message-signing.md)):

```text
preimage = CompactSize(22) || UTF8("Lotus Signed Message:\n")
           || 0x01 || ChainID[32]
           || CompactSize(len(statement)) || statement
digest   = SHA256(SHA256(preimage))
```

Verifiers check:
1. `statement` matches the expected `origin`, `chain`, `nonce`, and `exp` for the active
   pending request, and `issued_at <= exp`.
2. `verifymessage(address, signature, statement)` succeeds under
   `lotus-chain-bound-compact-ecdsa-v1` for the target network's `ChainID[32]`.
3. `nonce` has not been used previously (atomically mark `nonce` consumed on success).

---

## 4. Wallet Security & Privacy Invariants

Every compliant wallet MUST enforce all six invariants below:

1. **Zero silent execution**: Opening a `lotus:` URI MUST NEVER transmit an address,
   broadcast a transaction, or sign a message without an explicit, affirmative user tap
   on a dedicated confirmation modal.
2. **Verified-origin consent modal**:
   - Prominently display the verified HTTPS **origin** (e.g., `bot.example.com`) derived
     directly from `cb` (or `ret`).
   - Visually subordinate any untrusted `label` string so an attacker cannot spoof
     `"Lotus Foundation"` while `cb` points to `evil.example`.
   - Clearly indicate whether an ownership proof (`proof=1`) is requested and which
     network (`Mainnet`, `Testnet`, `Regtest`) is targeted.
3. **SSRF, Private-IP, DNS-Rebinding & Redirect Blocking**:
   - `cb` MUST use `https://` on port `443` and MUST NOT be an IP literal or contain
     userinfo (`user:pass@`).
   - Immediately after DNS resolution and before connecting (to defeat DNS rebinding),
     the wallet MUST reject loopback (`127.0.0.0/8`, `::1`), RFC 1918 private ranges
     (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), CGNAT (`100.64.0.0/10`),
     link-local (`169.254.0.0/16`, `fe80::/10`), and IPv6 ULA (`fc00::/7`) unless
     explicitly configured in local regtest/development mode.
   - HTTP client MUST enforce `followRedirects: false`, timeout `<= 10,000 ms`, and
     response body cap `<= 4,096 bytes` (4 KiB).
4. **Fresh unused address per requester (anti-supercookie)**:
   - Every approved `lotus:receive` MUST derive a **fresh, previously unused** receiving
     address from the wallet's HD receive chain so unrelated websites/bots cannot
     correlate the user by a shared static address.
   - Wallets SHOULD automatically tag the derived address locally with the requester's
     verified `origin` and timestamp for user coin-control visibility.
5. **Network mismatch blocking**:
   - If the wallet is currently operating on a different network than `chain` (e.g.,
     Mainnet wallet receiving a Testnet request, or vice versa), the wallet MUST block
     execution or require an explicit network switch before approving.
6. **Replay & expiry enforcement**:
   - Wallets MUST check `now <= exp` before showing the confirm button and again before
     sending `POST cb`.
   - Wallets SHOULD cache recently fulfilled `(origin, nonce)` tuples locally to warn if a
     QR code or link is accidentally scanned twice.

---

## 5. Multi-Wallet OS Integration & Trampoline Pattern

Different operating systems handle custom URI schemes differently:

| Platform | Native `lotus:` Behavior | Guidance |
| :--- | :--- | :--- |
| **Android** | Standard intent filter (`<data android:scheme="lotus"/>`). When multiple Lotus wallets are installed, Android automatically presents an OS wallet chooser. | Register `lotus` in `AndroidManifest.xml`; never hardcode a single wallet's package name. |
| **macOS / Windows / Linux** | OS default protocol handler for `lotus:`. Users select their preferred wallet in OS settings. | Register `lotus` URI handler in desktop installer / `Info.plist` / `.desktop`. |
| **iOS** | iOS does **not** display a picker when multiple apps register the same custom scheme (`lotus:`); dispatch order among multiple installed apps is undefined. | Pair `lotus:` with a **neutral HTTPS web trampoline** (below). |
| **Chat Apps (Telegram, Discord, Slack)** | Many chat clients refuse to hyperlink non-`https://` custom schemes. | Send a neutral HTTPS trampoline link that forwards to `lotus:...` or renders a scannable QR code. |

### Neutral HTTPS Web Trampoline

An application MAY wrap a `lotus:` URI in a stateless, neutral HTTPS landing page (for
example, `https://pay.example.com/open#lotus:receive?...` using the URL fragment so the
trampoline server never receives the URI parameters):
- On mobile browsers, the page offers a **"Open in Wallet"** button triggering the
  `lotus:...` URI alongside optional Universal Link shortcuts for installed wallets.
- On desktop browsers without a local handler, the page renders the exact `lotus:...` URI
  as a scannable QR code for the user's phone wallet.

---

## 6. Reference Flows

### 6.1 Chat Bot Payout / Account Link (e.g., Discord / Telegram Bot)

1. User runs `/link` or `/withdraw` in chat.
2. Bot generates a single-use 128-bit `nonce` with 5-minute `exp` and replies with a
   neutral HTTPS trampoline link (and/or QR image) encoding:
   `lotus:receive?cb=https%3A%2F%2Fbot.example.com%2Fcb&chain=lotus%3Amainnet&nonce=<nonce>&exp=<exp>&proof=1&label=Example%20Bot`
3. User opens the link (or scans the QR) in any Lotus wallet (Vase, Rapture, etc.).
4. Wallet displays: *"Share a fresh Lotus Mainnet receive address & ownership proof with
   **bot.example.com**?"*
5. User taps **Approve** → wallet derives fresh `xpi1...`, signs
   `lotus-receive-callback/1`, `POST`s to `cb`, and shows *"Payout address linked"*.

### 6.2 Exchange Withdrawal Whitelist with Ownership Proof

1. User clicks **Connect Wallet / Add Withdrawal Address** on `exchange.example.com`.
2. Exchange renders a QR code containing `lotus:receive?cb=https%3A%2F%2Fapi.exchange.example.com%2Fv1%2Flotus-cb&chain=lotus%3Amainnet&nonce=<nonce>&exp=<exp>&proof=1`.
3. User scans QR with mobile wallet, verifies `api.exchange.example.com`, and approves.
4. Exchange verifies `lotus-chain-bound-compact-ecdsa-v1` proof (satisfying travel-rule /
   self-custody address-ownership checks) and immediately updates the desktop browser UI
   via WebSocket/SSE.

### 6.3 Merchant Refund (Same-Device Mobile Browser)

1. Customer requests a refund on `shop.example.com` on their phone.
2. Merchant links to `lotus:receive?cb=https%3A%2F%2Fshop.example.com%2Frefund-cb&ret=https%3A%2F%2Fshop.example.com%2Frefund%2Fstatus&chain=lotus%3Amainnet&nonce=<nonce>&exp=<exp>`.
3. Mobile wallet opens, customer approves a fresh refund address, wallet `POST`s to `cb`,
   then returns the customer to `https://shop.example.com/refund/status?nonce=<nonce>&status=ok`.

---

## 7. Normative Test Vectors

### 7.1 Vector 1 — Compact `lotus:receive` QR URI Length (Regtest)

- Full CAIP-2 URI (181 bytes, well within 350-byte QR budget):
  ```text
  lotus:receive?cb=https%3A%2F%2Fbot.example.com%2Fcb&chain=bip122%3Aa5333ff94c5e5c1d82649917d3f6ed5d&nonce=9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c&exp=1796585100&proof=1&label=Example%20Bot
  ```
- Compact alias URI (155 bytes):
  ```text
  lotus:receive?cb=https%3A%2F%2Fbot.example.com%2Fcb&chain=lotus%3Aregtest&nonce=9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c&exp=1796585100&proof=1&label=Example%20Bot
  ```

### 7.2 Vector 2 — Canonical `lotus-receive-callback/1` Statement & Digest (Regtest)

- Network: Regtest (`ChainID[32]` = `244898178ea06f0573852df89bc01ad80a65953abe6450d9bdf860ec5b2a5d7a`, `chain` = `bip122:a5333ff94c5e5c1d82649917d3f6ed5d`)
- Exact UTF-8 `statement` (257 bytes, LF line endings, no trailing newline):

```text
lotus-receive-callback/1
origin: https://bot.example.com
chain: bip122:a5333ff94c5e5c1d82649917d3f6ed5d
address: rxpi1qqqqsyqcyq5rqwzqfpg9scrgwpugpzysnzs23v9ccrydpk8qarc0s5npts63v
nonce: 9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c
issued_at: 1796584800
exp: 1796585100
```

- Exact `lotus-chain-bound-compact-ecdsa-v1` digest (`SHA256(SHA256(preimage))`, raw order):

```text
e5fbb884eea4d8848803f41197a2d0ecede4cfb9eef42ed8ae70f326c4f3fe41
```

### 7.3 Vector 3 — Reject Cases (MUST Fail)

Implementations MUST reject all of the following:
1. `lotus:receive?cb=http://bot.example.com/cb&nonce=abc1234567890123&exp=1796585100` (non-HTTPS `cb`).
2. `lotus:receive?cb=https://127.0.0.1/cb&nonce=abc1234567890123&exp=1796585100` (IP literal / loopback SSRF).
3. `lotus:receive?cb=https://bot.example.com:8443/cb&nonce=abc1234567890123&exp=1796585100` (non-443 port).
4. `lotus:receive?cb=https://bot.example.com/cb&nonce=abc1234567890123&exp=1000000000` (expired `exp`).
5. `cb` returning HTTP `302 Found` redirect (MUST NOT follow redirects).

---

## References

1. **[Lotus Browser Connect (`lotus-connect/1`)](browser-connect.md)** — W3C `MessageChannel` dApp-to-wallet capability protocol and canonical CAIP-2 chain table.
2. **[Lotus Application Message Signing (`message-signing.md`)](message-signing.md)** — `lotus-chain-bound-compact-ecdsa-v1` digest and compact recoverable ECDSA format.
3. **[Lotus Native Addresses (`addresses.md`)](addresses.md)** — Typed Bech32m `xpi1...` / `txpi1...` / `rxpi1...` address encoding.
4. **[Open Handle Discovery (`open-handle-discovery.md`)](open-handle-discovery.md)** — Brand-neutral `open-handle/1` handle resolution.
5. **BIP 21** — Nils Schneider, Matt Corallo, *"URI Scheme"*, January 2012.
6. **CAIP-2** — Chain Agnostic Improvement Proposals, *"Blockchain ID Specification"*, `https://chainagnostic.org/CAIPs/caip-2`.
