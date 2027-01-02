# Browser Connect (`browser-connect/1`)

`browser-connect/1` connects a web page to a user's Lotus wallet: a browser
extension, or a companion wallet on another device. It defines the private
W3C `MessageChannel` (`MessagePort`) handshake, the intent requests a page sends
(`wallet_fulfillIntent`), bounded session allowances, passwordless sign-in
(`wallet_authenticate`, `browser-connect-auth/1`), and the mobile link and callback
routes. It is an application protocol, not a consensus rule.

Implementations: `@givelotus/browser-connect` (`sdk/typescript/browser-connect`),
the Dart SDK (`sdk/dart/lib/src/v2/lotus_connect.dart`), the Go SDK
(`sdk/go/browserconnect`), and the Vase wallet (`wallets/vase-web`).

In examples, `bip122:<genesis-id-prefix>` stands for a network's chain id: the first 32 hex characters of its genesis block id as the node prints it (`getblockhash 0`, following the profile's `rpc_genesis_byte_order`).

## Why legacy Web3 attachment protocols fail

Existing browser wallet injection standards (`window.ethereum` / EIP-1193,
EIP-6963, Solana `@wallet-standard`, Bitcoin WBIP004 / `window.unisat`, and
eCash Cashtab `window.postMessage` broadcasts) share four structural flaws:

1. **Ambient authority and passive fingerprinting**:
   Injecting provider objects onto `window` at `document_start` or replying to
   unprompted `eip6963:requestProvider` / `wallet-standard:app-ready` broadcasts
   allows every visited webpage to enumerate the user's installed wallet
   extensions in under 1 ms without a user gesture. A static `info.uuid` or
   combination of `window.*` flags acts as a cross-origin browser fingerprint
   bitmask that persists across IP rotations.
2. **Cross-site address correlation ("identity-first" supercookies)**:
   Legacy dApps call `eth_requestAccounts`, `solana.connect()`, or
   `unisat.requestAccounts()` immediately on page load before any transaction
   intent exists. When a wallet returns one global primary address across
   origins, third-party analytics scripts correlate the user's identity, net
   worth, and transaction history across unrelated websites.
3. **UTXO inventory leakage and Common-Input-Ownership Heuristic (CIOH)**:
   On UTXO chains (Lotus, Bitcoin, Bitcoin Cash, eCash, Dogecoin, Litecoin),
   legacy dApps query the user's wallet UTXO set to build unsigned transactions
   in page JavaScript. Exposing the wallet's UTXO inventory reveals the user's
   total balance to the webpage, and co-spending multiple wallet UTXOs in an
   application-constructed transaction permanently links those addresses on
   chain under CIOH.
4. **Cross-world DOM event cloning hazards and shared-bus eavesdropping**:
   In WebKit/Safari Web Extensions, dispatching a `CustomEvent` whose `detail`
   contains functions (such as an EIP-1193 or Wallet Standard provider) from an
   `ISOLATED` content script to the `MAIN` page world causes structured cloning
   to strip `event.detail` to `null`. Conversely, broadcasting RPC payloads over
   `window.postMessage(..., '*')` exposes every request and response to any
   third-party script running in the same document and requires hex/Base64
   stringification of binary transaction templates, Merkle proofs, and
   signatures.

`browser-connect/1` replaces ambient globals and shared-bus broadcasts with a
capability-scoped W3C `MessageChannel` (`MessagePort`), connectless transaction
intent fulfillment (`wallet_fulfillIntent`), and per-origin authentication keys
(`wallet_authenticate`).

## Transport layer: W3C `MessageChannel` (`MessagePort`) handshake

### Stealth discovery and explicit port transfer

A compliant wallet MUST NOT mutate `window` or emit unsolicited provider
announcements on arbitrary origins when configured in `stealth` or
`connected-only` mode. Instead, a dedicated point-to-point `MessagePort` is
established only when:

1. The user explicitly invokes a connection or payment gesture, or
2. The current `window.location.origin` already holds an active, non-expired
   session grant in the wallet enclave.

To initiate a channel, the page creates a standard W3C `MessageChannel` and
transfers `port2` to the extension's isolated content script via a one-time
handshake message:

```ts
const channel = new MessageChannel();
const clientPort: MessagePort = channel.port1;
clientPort.start();

window.postMessage(
  {
    protocol: "browser-connect/1",
    type: "handshake-init",
    requestedChains: ["bip122:<genesis-id-prefix>"], // the network's chain id
  },
  window.location.origin,
  [channel.port2],
);
```

### Transport invariants

1. **Private point-to-point pipe**:
   Once `channel.port2` is transferred in the `MessageEvent.ports` array to the
   extension's `ISOLATED` content script, all subsequent requests, responses,
   and lifecycle events flow exclusively across `port1 <-> port2`. Third-party
   scripts injected into the page after the handshake cannot eavesdrop on or
   spoof messages on the port.
2. **Native W3C Structured Clone payloads**:
   Messages over `MessagePort` use the browser's native Structured Clone
   algorithm (`Uint8Array`, `bigint`, `Map`, `Set`, and nested typed records),
   eliminating hex/Base64 serialization overhead and `JSON.stringify` `BigInt`
   exceptions when transporting Lotus transaction wire bytes, sparse-state
   `CoinProof`s, or `lotus/contract-artifact/2` bundles.
3. **Unspoofable origin and frame binding**:
   The `ISOLATED` content script MUST ignore any origin claim inside the page's
   payload and attach the browser-verified `origin: window.location.origin`,
   `href: window.location.href`, and `isTopFrame: window.top === window` to
   every envelope forwarded to the wallet background enclave. Cross-origin
   `<iframe>` contexts without explicit user activation MUST be rejected before
   reaching the signing engine.
4. **Handshake response (`handshake-ack`)**:
   The wallet replies on `port2` with `handshake-ack`. It carries
   `protocol: "browser-connect/1"`, `type`, the supported `methods`, `authTag`,
   and optionally the wallet product's `walletId`, `name`, `icon` and
   `supportedChains`. No account address, public key, UTXO, or per-user
   identifier is returned during `handshake-init` / `handshake-ack`.
5. **Several installed wallets (`handshake-discover` / `handshake-offer`)**:
   A page may broadcast `handshake-discover` with a `discoveryId`. Each wallet
   answers with `handshake-offer` (`discoveryId`, `walletId`, `name`, optional
   `icon`, `methods`). The page then sends `handshake-init` with
   `targetWalletId` to the wallet it chose.

## CAIP-2 chain identification

Every `browser-connect/1` request carries an explicit, non-null
[CAIP-2](https://chainagnostic.org/CAIPs/caip-2) chain identifier (`caip2`).
Wallets MUST validate both the CAIP-2 identifier and the underlying consensus
chain parameters (`ChainID[32]` on Lotus, `eth_chainId` + block checkpoint on
EVM, `genesisHash` on Solana, and fork/genesis block checkpoint on Bitcoin-family
chains).

| Chain family | Network | Canonical `caip2` identifier | Lotus `ChainID[32]` / native binding |
| --- | --- | --- | --- |
| Lotus (`xpi`) | Mainnet | `bip122:00000000000079514549e150a0954d63` | `36df495b8bf7cd48ed5a3edc73f94ecfc83ac88aa3132d25e2728695ba424aab` (`hrp = xpi`) |
| Lotus (`xpi`) | Testnet | `bip122:00000003bcd153666757a5cfe795200b` | `351f977dc036298ecd5e3fd985695a29ecf5e0f8ddf8a8b41007f4b51367f806` (`hrp = txpi`) |
| Lotus (`xpi`) | Regtest | `bip122:40c4d549e3c74ebfafa991bdee3f79ef` *(alias `bip122:xpi-regtest`)* | `244898178ea06f0573852df89bc01ad80a65953abe6450d9bdf860ec5b2a5d7a` (`hrp = rxpi`) |
| EVM (`evm`) | Monad / ETH / L2s | `eip155:<decimal_chain_id>` (e.g. `eip155:143`, `eip155:1`, `eip155:8453`) | EIP-155 `chainId` uint256 |
| Solana (`solana`) | Mainnet / Devnet / Testnet | `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` / `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` | 32-byte genesis hash |
| Bitcoin (`btc`) | Mainnet / Testnet3 / Testnet4 / Regtest | `bip122:000000000019d6689c085ae165831e93` / `bip122:000000000933ea01ad0ee984209779ba` / `bip122:00000000da84f2bafbbc53dee25a72ae` / `bip122:btc-regtest` | Genesis hash prefix |
| Bitcoin Cash (`bch`) | Mainnet / Testnet / Regtest | `bip122:000000000000000000651ef99cb9fcbe` / `bip122:00000000000e38fef93ed9582a7df438` / `bip122:bch-regtest` | Post-fork checkpoint hash prefix |
| eCash (`xec`) | Mainnet / Testnet / Regtest | `bip122:000000000000000004284c9d8b2c8ff7` / `bip122:00000000062c7f32591d883c99fc89eb` / `bip122:xec-regtest` | Post-fork checkpoint hash prefix |
| Dogecoin (`doge`) | Mainnet / Testnet | `bip122:1a91e3dace36e2be3bf030a65679fe82` / `bip122:bb0a78264637406b6360aad926284d54` | Genesis hash prefix |
| Litecoin (`ltc`) | Mainnet / Testnet | `bip122:12a765e31ffd4059bada1e25190f6e98` / `bip122:4966625a4b2851d9fdee139e56211a0d` | Genesis hash prefix |

Each Lotus value comes from the network's genesis block id
(`rpc_genesis_byte_order: "reverse-native"`). Standalone hashes in text forms
(RPC, REST, Chronik URLs and Proto3 JSON, WebSocket strings, logs, and
`decodepsbt`) are byte-reversed across mainnet, testnet (`preview.10`+), and
regtest; binary forms (Chronik binary Protobuf, wire, disk, raw
transaction/block/script/PSBT hex, keys, signatures, and `xpi1...`
addresses) stay raw. The other chain families are listed
so that a request naming one is identified. Vase fulfils requests only for the
Lotus network it is on and rejects any other `caip2`.

## Core primitive 1: `wallet_fulfillIntent` (connectless transaction and contract-call fulfillment)

The primary operation in `browser-connect/1` is `wallet_fulfillIntent`. A web
application submits a declarative payment, token transfer, or covenant
interaction **without first calling `connect()` or learning the user's
persistent address or UTXO inventory**. The wallet enclave privately selects
funding inputs, derives fresh receive/change policies, verifies contract
artifacts and state proofs, presents the exact net balance deltas to the user,
signs, and broadcasts or returns the finalized transaction.

### Request and response envelopes

```ts
export type CustomerInfoField = "name" | "email" | "phone" | "shippingAddress";

export type CustomerShippingAddress = {
  line1: string;
  line2?: string;
  city: string;
  region?: string;
  postalCode: string;
  country: string;        // ISO 3166-1 alpha-2 (e.g. "US")
};

export type CustomerInfoPayload = {
  name?: string;
  email?: string;
  phone?: string;
  shippingAddress?: CustomerShippingAddress;
};

export type RequestedCustomerInfo = {
  fields?: CustomerInfoField[];     // standard auto-filled Vase profile fields
  required?: CustomerInfoField[];   // subset of `fields` that MUST be non-empty on approval
};

export type WalletFulfillIntentRequest = {
  protocol: "browser-connect/1";
  id: string;
  method: "wallet_fulfillIntent";
  caip2: string;
  broadcast?: boolean; // default true; false = merchant-broadcast mode
  requestedCustomerInfo?: RequestedCustomerInfo; // optional off-chain checkout profile
  intent:
    | PaymentIntentPayload
    | BurnIntentPayload
    | ContractCallIntentPayload;
};

export type WalletFulfillIntentResponse = {
  protocol: "browser-connect/1";
  id: string;
  result: {
    txid: string;                       // 64 lowercase hex chars in Lotus node JSON-RPC (display) byte order for `bip122:` chains (exact 32-byte reversal of wire/digest txid; see vectors/txid-byte-order.json)
    txhash?: string;                    // Lotus witness-inclusive TxHash in node JSON-RPC byte order when applicable
    rawTx: Uint8Array;                  // finalized wire transaction bytes
    broadcast: boolean;                 // true if wallet broadcast; false if merchant-broadcast
    customerInfo?: CustomerInfoPayload; // present iff requestedCustomerInfo was requested & approved
  };
};
```

### Chain-agnostic `PaymentIntentPayload` (`kind: "payment"`)

Ordinary storefronts and checkout flows do not need to construct chain-specific
transaction templates, coin proofs, or branch structures. They submit
a chain-agnostic `PaymentIntentPayload` paired with `request.caip2`:

```ts
export type PaymentIntentPayload = {
  kind: "payment";
  recipient: string;      // chain-native address or payment code for request.caip2
  amountAtoms: bigint;    // base units for request.caip2 (e.g. 1 XPI = 10^6 atoms, satoshis, wei, lamports)
  asset?: string;         // optional CAIP-19 / token ID; omit for native chain currency
  memo?: string;          // optional human-readable order summary (max 140 chars, off-chain)
  orderId?: string;       // optional merchant order reference (off-chain)
  expiresAt?: number;     // optional unix ms deadline; wallet rejects expired quotes
};
```

Wallet requirements for `PaymentIntentPayload`:
1. **Quote expiry**: If `expiresAt` is present and `Date.now() > expiresAt`, the
   wallet MUST reject the request before prompting the user.
2. **Recipient & amount validation**: Validate `recipient` against `request.caip2`
   (e.g., `xpi1...` / `txpi1...` / `rxpi1...` on Lotus, EIP-55 on EVM, base58 on
   Solana, Bech32/CashAddr on Bitcoin-family chains) and require `amountAtoms > 0n`.
3. **Off-chain metadata**: `memo` (truncated/rejected above 140 UTF-8 characters)
   and `orderId` are displayed in the wallet confirmation sheet and stored in the
   user's local receipt history; they MUST NOT be embedded on-chain by default.

### Off-chain customer information (`requestedCustomerInfo` & `customerInfo`)

Storefronts shipping physical goods or issuing receipts may include
`requestedCustomerInfo` on `WalletFulfillIntentRequest` so the user can approve
payment and release shipping/contact details in a single confirmation prompt:

1. **Strict non-on-chain invariant (zero PII on-chain)**:
   `customerInfo` is strictly off-chain and returned directly to the merchant over
   the private `MessagePort`. Wallets MUST NEVER write any `customerInfo` field
   into an `OP_RETURN`, memo output, witness, state root, or any other on-chain
   transaction field.
2. **Explicit single-prompt origin & field-list consent**:
   Wallets MUST NEVER release `customerInfo` silently or under a prior session
   grant. The confirmation UI MUST clearly frame the exact browser-verified
   merchant `origin` and the exact requested field list as *"Shared with this
   merchant only (off-chain)"*, allow inline editing before approval, and reject
   requests where `required` contains any field not listed in `fields` or any
   unknown field name.
3. **Encrypted local storage & origin scoping**:
   Any locally saved standard customer profile (`name`, `email`, `phone`,
   `shippingAddress`) MUST be stored encrypted at rest under the wallet's vault
   encryption key (never plaintext in `localStorage` or unencrypted extension
   storage).
4. **Field validation**:
   - `fields` MUST be a non-empty array of distinct names from `name`, `email`,
     `phone`, `shippingAddress`; wallets reject unknown names.
   - Every entry of `required` MUST also be in `fields`, without duplicates.
5. **Site-driven login vs. signup flow (no silent wallet consent cache)**:
   Avoiding re-prompting returning users is the **relying party's**
   responsibility, not the wallet's:
   - For returning-user login, the site sends `wallet_authenticate` with
     `action: "login"` and **omits `requestedCustomerInfo`**. If the returned
     BIP-340 `pubkey` is already registered, the site issues a session
     immediately with zero profile prompt.
   - If the `pubkey` is not yet registered (first-time visitor), the site
     initiates a follow-up `wallet_authenticate` with `action: "signup"` and
     `requestedCustomerInfo` (or exposes separate *"Sign in"* vs. *"Sign up"*
     buttons).
   - Wallets stay stateless and transparent: whenever `requestedCustomerInfo` is
     present, both web/extension and mobile (Dart Vase) wallets MUST display the
     requested fields (marking required vs. optional) and require explicit user
     confirmation on that request.

### Merchant-broadcast mode (`broadcast: false`) and local UTXO/nonce reservation

When `broadcast: false` (BIP-70 / x402 merchant-broadcast mode), the wallet signs
and locally verifies the finalized transaction, then returns
`{ txid, txhash?, rawTx: Uint8Array, broadcast: false, customerInfo? }` directly
to the merchant over `MessagePort` without broadcasting to the P2P network:

1. **Mandatory local input/nonce reservation**:
   Immediately upon signing and **before** returning `rawTx` to the page, the
   wallet MUST persist a local pending-spend reservation covering every spent
   input outpoint (on UTXO chains: Lotus, Bitcoin, BCH, eCash, Dogecoin, Litecoin)
   or account nonce (on EVM). Concurrent tabs or subsequent requests MUST NOT
   select reserved inputs or reuse reserved nonces while the reservation is active.
2. **Reservation lifecycle**:
   A reservation clears automatically once the transaction is observed in the
   mempool or a confirmed block, when the user explicitly cancels/replaces it, or
   after a bounded local TTL if the merchant never broadcasts `rawTx`.

### Burn intent (`kind: "burn"`)

```ts
export type BurnIntentPayload = {
  kind: "burn";
  amountAtoms: bigint;     // native XPI atoms or token units to burn
  asset?: string;          // optional CAIP-19 asset or 64-hex token ID
  commitmentHex?: string;  // optional 32-byte commitment (64 hex characters)
  memo?: string;           // off-chain, single line, at most 140 characters
  orderId?: string;        // off-chain, 1..128 characters
  expiresAt?: number;      // optional unix ms deadline
};
```

The wallet builds a transaction with a provable burn output (`IS_BURN`) of the
amount and asset, and shows the burn in its confirmation sheet.

### Contract-call intent (`kind: "contractCall"`)

A page that drives a compiled Lotus contract sends the artifact, the method and
its arguments. The wallet funds, plans, signs and verifies the call. A call
that spends several contract coins (an AMM swap spends a controller and two
reserves; a sweep spends several orders) names, for each of those inputs, the
path it takes and one witness per branch on that path.

```ts
export type ContractCallIntentPayload = {
  kind: "contractCall";
  artifact: object;                 // `lotus/contract-artifact/2` JSON
  method: string;                   // method name declared by the artifact
  args?: Record<string, bigint | boolean | number | string | Uint8Array | null>; // null = wallet-filled Signature slot
  contractInputs?: ContractCallInputSpec[];   // at most 16 existing contract coins to spend
  reads?: ContractCallReadSpec[];             // coins read without spending; with contractInputs at most 256
  outputs?: ContractCallOutputSpec[];         // at most 64 outputs the call requires
  lock?: bigint;                    // transaction lock, fits in uint64
  maxFeeAtoms?: bigint;             // wallet refuses to sign above this fee
  tradePreview?: ContractCallTradePreview;    // what the wallet shows beside its own check
  tokenMetadata?: object[];         // proofs of token names, see below
  memo?: string;                    // off-chain, at most 140 characters
  orderId?: string;                 // off-chain, 1..128 characters
  expiresAt?: number;               // optional unix ms deadline
};

export type ContractCallInputSpec = {
  prevTxid: string;                 // 64 hex characters in Lotus node JSON-RPC (display) byte order (exact 32-byte reversal of wire/digest txid; see vectors/txid-byte-order.json)
  prevIndex: number;                // u32
  sequence?: number;                // default 0xffffffff
  coin?: ContractCallOutputSpec;    // the coin; optional when the wallet resolves it from Chronik
  spend?: ContractCallSpendSpec;    // absent: the top-level artifact, method and args alone
};

export type ContractCallSpendSpec = {
  path: number[];                   // branch indices of one of the coin's paths, strictly increasing, 1..4 of 0..3
  witnesses: ContractCallWitnessSpec[];  // exactly path.length; witness j invokes branch path[j]
};

export type ContractCallWitnessSpec = {
  artifact: object;                 // `lotus/contract-artifact/2` JSON of that branch
  method: string;                   // method name declared by that artifact
  args?: Record<string, bigint | boolean | number | string | Uint8Array | null>;
};

export type ContractCallReadSpec = {
  prevTxid: string;                 // 64 hex characters in Lotus node JSON-RPC (display) byte order (exact 32-byte reversal of wire/digest txid; see vectors/txid-byte-order.json)
  prevIndex: number;                // u32; unique across contractInputs and reads
};

export type ContractCallOutputSpec = {
  value: bigint | string | number;  // atoms or token units
  branches?: string[];              // 1..4 branch roots (64 hex each); or `recipient`
  paths?: number[][];               // at most 6 paths; default [[0]], [] for a burn
  recipient?: string;               // Lotus address; resolves to branches [root], paths [[0]]
  asset?: string;                   // CAIP-19 asset or 64-hex token ID
  tokenId?: string;                 // alias of `asset`
  stateRoot?: string;               // 64 hex characters
  burn?: boolean;                   // provable IS_BURN output
};

export type ContractCallTradePreview =
  | {
      kind: "swap";
      payAsset: string; payAmountAtoms: bigint | string | number; payDisplay: string;
      receiveAsset: string; receiveAmountAtoms: bigint | string | number;
      receiveMinAtoms: bigint | string | number;   // at most receiveAmountAtoms
      receiveDisplay: string;
      slippageBps: number; poolFeeBps: number;     // 0..10000
      routeLabel: "AMM" | "Limit Book" | "Cross-Chain";
      verifiedToken?: boolean; safetySummary?: string;
    }
  | {
      kind: "prediction";
      marketTitle: string; side: "YES" | "NO"; action: "buy" | "sell" | "redeem";
      priceCents: number;                          // 0..100
      costAtoms: bigint | string | number; maxPayoutAtoms: bigint | string | number;
      resolvesAtUnix: number; oracleName: string;
      refundAfterUnix: number;                     // >= resolvesAtUnix
    };
```

- Every artifact (top-level and per witness) has `schema`
  `lotus/contract-artifact/2`, a contract name, a `constructor` array, at least
  one method and a 32-byte `policy.root`.
- A `spend` follows the node's rule for spend inputs
  ([transactions](transactions.md#spend-inputs-and-witnesses)): its witness count
  equals its path length, and witness `j` proves and invokes branch `path[j]`.
  A request whose witness count differs from its path length is refused before
  it reaches the wallet. The wallet checks that the path is one of the coin's
  paths.
- An input without `spend` is the 0.2.0 shape: it runs the top-level artifact,
  method and args on the coin's single-branch path. Such calls still validate.
- `coin` is what the site believes the input holds. The wallet reads the coin
  itself and signs for what the chain says. It refuses the call when the coin
  holds more than `coin.value`: the site made its outputs from that value, so the
  difference would go to the miner.
- `reads` are coins the call reads without spending; an outpoint appears at
  most once across `contractInputs` and `reads`.
- `tradePreview` is display metadata. The wallet shows it beside the net asset
  changes it computes itself, and its amounts count toward a session allowance.
- `tokenMetadata` holds one proof `{ tokenId, metadata, mintScript }` for each
  token that the call names. The node does not know names, so without a proof the
  wallet shows raw units and the token ID. `mintScript` is the script (hex) of the
  token's own mint, a std `MetadataFungibleToken`: its branch leaf is the token ID,
  and it holds the hash of `metadata`. The wallet checks both, and ignores a proof
  that does not match. `mintArtifact`, the whole artifact, can stand in its place.
- Output bounds follow the consensus output limits of
  [transactions](transactions.md#output-size-bounds): at most 4 branches and 6 paths.
- The wallet fetches every input coin from its own node connection and ignores
  the page's `coin`. It selects its own funding inputs and change, pays the
  relay fee at the node's published rate, signs with BIP-340, and runs every
  spent branch in the VM before it broadcasts or returns the transaction.

## Core primitive 2: session allowances (`wallet_requestSessionAllowance`)

A page that sends many small intents (games, tips, micro-payments) asks once for
a bounded allowance. While the allowance lasts, the wallet fulfils matching
intents from that origin without a prompt.

```ts
export type WalletRequestSessionAllowanceRequest = {
  protocol: "browser-connect/1";
  id: string;
  method: "wallet_requestSessionAllowance";
  caip2?: string;                  // optional chain scope
  maxPerTxAtoms: bigint;           // cap per transaction
  maxTotalAtoms: bigint;           // cumulative cap for the session
  allowedKinds: ("payment" | "burn" | "contractCall")[];
  allowedBranchRoots?: string[];   // for contractCall: allowlist of 32-byte branch roots
  allowedMethods?: string[];       // for contractCall: allowlist of contract method names
  expiresAt?: number;              // unix ms
  label?: string;                  // reason shown in the approval sheet
};
```

| Rule | Value |
| --- | --- |
| `maxPerTxAtoms` | at most `maxTotalAtoms` |
| `allowedKinds` | non-empty; `payment`, `burn`, `contractCall` |
| `allowedBranchRoots` | 1 to 32 distinct 32-byte roots |
| `allowedMethods` | 1 to 32 distinct contract method identifiers (`^[A-Za-z_][A-Za-z_0-9]{0,63}$`) |
| Default lifetime | 1 hour |
| Longest lifetime | 24 hours; a later `expiresAt` is rejected |
| `label` | at most 80 characters |

- The grant is bound to the browser-verified origin, never to an origin named in
  the payload.
- `wallet_getSessionAllowanceStatus` returns whether a grant is active, the
  amount spent, the amount remaining, the transaction count and the expiry.
- `wallet_revokeSessionAllowance` ends the grant.
- A `contractCall` is inside the allowance only if every artifact it runs, the
  top-level one and each witness of each `spend`, has an allowed root and an
  allowed method.
- An intent outside the allowance (another kind, a larger amount, another branch
  root, another contract method, after expiry) gets the ordinary approval prompt.

## Cross-chain HTLC methods

A page arranges a hash-locked swap between a Lotus wallet and a wallet on
another chain with the `lotus_htlc*` methods of the SDK's cross-chain module
(`@givelotus/browser-connect`, `src/cross-chain.ts`). Both locks are real HTLC
transactions that the two wallets build, sign and broadcast.

| Method | Params | Result |
| --- | --- | --- |
| `lotus_htlcPrepareSecret` | `{ chain? }` (the other leg's chain; nothing else) | `{ swapId, hashLockHex, algorithm: "sha256" }` |
| `lotus_htlcCreateLock` | `{ terms, broadcast? }` | lock receipt (`txid`, `lockId`, ...) |
| `lotus_htlcClaim` | `{ swapId, chain, caip2, lockId, hashLockHex, counterparty, preimageHex?, recipientAddress?, broadcast? }` | claim receipt, without a preimage |
| `lotus_htlcRefund` | `{ swapId, chain, caip2, lockId, terms?, refundAddress?, broadcast? }`; `terms` is the user's own lock, for a wallet that lost its record | refund receipt |
| `lotus_htlcGetStatus` | `{ swapId, chain, caip2, lockId }` | lock state, confirmations of the lock, `spendConfirmed`, the preimage once revealed on chain |

- **The wallet chooses the swap id.** It is random and kept in the wallet's swap
  ledger and backup. The page never supplies it; it passes the returned id back
  in later calls, and the wallet refuses an id it did not issue or has used.
- **The page never receives the preimage.** The wallet generates and keeps it.
  There is no way to ask for it, and the SDK refuses a prepare result that
  carries one. In a claim, the initiator omits `preimageHex`; the responder
  passes the value it read from the initiator's claim on chain.
- **A page has to know the swap keys of both sides on both chains**, from
  `lotus_getMultiChainAccounts` of each wallet; an address is only a hash of a
  key. A lock needs `terms.recipientPubkeyHex`. A claim needs `counterparty`, the
  terms of the lock to claim: `{ chain, hashLockHex, amountAtoms,
  senderPubkeyHex, recipientPubkeyHex, refundTimeUnix, lockId? }`. The wallet
  finds that lock by itself, so the page may offer the claim before it has seen
  the lock; without the terms the wallet refuses, and the user can only wait for
  the refund. The initiator's lock also carries `terms.responderChain` and
  `terms.responderRefundTimeUnix` (`T_B`), or the wallet cannot tell its user
  until when to claim, and `terms.counterpartyAmountAtoms`, the amount of the
  other lock, or the wallet cannot warn that a claim of so little costs more than
  it brings, or can never be sent.
- **`claimed` and `refunded` are not final by themselves.** The state is reported
  as soon as the spend is sent; `spendConfirmed` is true once it is in a block. A
  page may call a swap finished for its user only when the lock that pays *that
  user* is spent with `spendConfirmed: true`: the counterparty's lock for a claim,
  the user's own lock for a refund. That the other side was paid proves nothing.
  Nor does the secret in the spend: once it is public, the counterparty can put it
  in the refund of their own lock. Only the method that the spend called tells a
  claim from a refund.
  A user who has the other coins can still have their own in a lock that nobody
  took: their wallet keeps saying so, and takes them back at the refund time.
- **One HTLC rule.** The hash is single SHA-256 over a preimage of exactly 32
  bytes, enforced in script on every chain (`OP_SIZE 32 OP_EQUALVERIFY` on
  Bitcoin-family chains, `buildBitcoinFamilyHtlcScript`). Refund is by Unix time
  (at least `500000000`). `T_A - T_B` must be at least the margin, 14,400 seconds
  or more for slow chain pairs.
- **Confirmation depth.** Before it locks or claims, each wallet checks on its
  own connection that the counterparty's lock is unspent, has the agreed
  address and value, and has reached the depth of `HTLC_CHAIN_DEPTHS`. A lock
  seen only in the mempool does not count. On Lotus a lock in a finalized block
  also counts. Anyone can send more coins of that value to the lock, on the same
  terms, so one coin that passes every check is enough: a newer one, or one that
  cannot be spent yet, never makes the wallet refuse.

  | Chain | Confirmations | Block interval (s) | Lock clock lag (s) |
  | --- | --- | --- | --- |
  | `lotus` | 6 (or finalized) | 120 | 720 |
  | `bitcoin`, `bitcoincash`, `ecash` | 6 | 600 | 3,600 |
  | `dogecoin` | 40 | 60 | 360 |
  | `evm` | 64 | 12 | 12 |
  | `solana` | 32 | 1 | 1 |

- **One deadline per step.** `computeSwapDeadlines` turns `T_A`, `T_B` and the
  depth table into a window for each step, compared with that chain's lock
  clock (median time past on UTXO chains, which runs behind the wall clock).
  With `w_claim` the time the initiator's claim needs to reach depth on the
  responder's chain and `w_lock = w_claim` plus the time the responder's lock
  needs: the responder locks only if the initiator's lock reached depth before
  `T_B - w_lock`; the initiator claims only before `T_B - w_claim`; the
  responder's wallet refunds as soon as `T_B` passes unclaimed, also when it has
  the initiator's coins already; the responder
  claims on the initiator's chain before `T_A` less that chain's depth time; the
  initiator refunds after `T_A`. The responder must be online from `T_B` until
  its refund or claim confirms. The end of its claim window says until when a claim
  is safe. It is no reason to refuse one: the responder's wallet claims with a known
  secret for as long as the lock is there. The windows allow only for the usual lag of each
  clock. When the responder's chain has slow blocks, its clock can be days behind
  the other one, so `T_A` can pass there before `T_B` passes here. Before it
  locks, the responder's wallet compares the two real clocks and warns the user
  when `T_B` plus the difference is after the end of the responder's claim window.
  It checks the lock and the clocks again after the user has approved.
  A site can have several requests open, each in a wallet window of its own. Just
  before a lock goes out, the wallet compares its saved swaps with what the user
  approved, and asks again when another window locked coins for the same secret.
  Name a lock with its output, `txid:vout`. A txid alone, or an output number alone,
  names no lock: the wallet then looks for a free one with the same terms.
- **Vectors.** `@givelotus/browser-connect/vectors/htlc.json` holds the rule's
  vectors: 31-, 32- and 33-byte preimages, margins, deadlines and the
  Bitcoin-family script. The SDK's tests check them, and a regtest bitcoind
  test claims the script with a 32-byte preimage (accepted) and a 33-byte one
  whose hash matches (rejected). Other HTLC implementations test against the
  same file.

## Core primitive 3: `wallet_authenticate` (`browser-connect-auth/1`)

`wallet_authenticate` provides chain-agnostic, zero-email, passwordless
authentication across websites and mobile wallets. Unlike `wallet_signMessage`
(which binds to a specific CAIP-2 chain and address via
[`message-signing.md`](message-signing.md)), `wallet_authenticate` derives an
unlinkable per-origin BIP-340 Schnorr identity directly from the user's master
seed and signs a domain-separated tagged hash challenge.

### Identity-only permissions (least privilege)

`browser-connect/1` separates wallet capabilities into three strict permission
boundaries:

| Capability tier | Method(s) | Scope granted to origin |
| --- | --- | --- |
| **`identity`** | `wallet_authenticate` | Proves control of an unlinkable per-origin BIP-340 `pubkey` for authentication only. **Zero** balance/UTXO visibility, **zero** address disclosure, and **zero** spending authority. |
| **`session`** | `wallet_requestSessionAllowance` | Lets the origin's matching intents run without a prompt, within a per-transaction and total cap, for at most 24 hours. |
| **`payment`** | `wallet_fulfillIntent` | Executes a single user-approved payment, token transfer, or contract call without revealing unrelated addresses or UTXO inventory. |

Normative least-privilege rules for `wallet_authenticate`:
1. **Identity-only by default**: `wallet_authenticate` MUST succeed as a pure
   identity flow without requiring a prior session allowance, without
   disclosing any on-chain address, balance, or UTXO inventory, and without
   granting any signing or spending authority.
2. **Strict opt-in scope expansion**: `requestedChains` and
   `requestedCustomerInfo` are strictly optional and MUST be omitted by relying
   parties that only need authentication. When either field is present, the
   wallet MUST clearly display the expanded scope in the same approval sheet
   and require explicit per-request user consent.

### Deterministic per-origin BIP-340 key derivation

For a canonical browser origin `origin` (UTF-8 `scheme "://" host [":" port]`,
lowercase scheme and host, no trailing slash, no path/query/fragment, e.g.
`"https://lotus.net"`) and unsigned 32-bit identity index `index` (default `0`),
the wallet derives a hardened BIP-32 secp256k1 keypair (using the deterministic
hardened path construction of [SLIP-0013](#references)):

1. Compute the 32-byte digest:
   ```text
   digest = SHA256(uint32_le(index) || UTF8(origin))
   ```
2. Split the first 16 bytes of `digest` into four 32-bit little-endian unsigned
   integers and mask the high bit to 31 bits:
   ```text
   a = uint32_le(digest[0..4])   & 0x7fffffff
   b = uint32_le(digest[4..8])   & 0x7fffffff
   c = uint32_le(digest[8..12])  & 0x7fffffff
   d = uint32_le(digest[12..16]) & 0x7fffffff
   ```
3. Derive the hardened BIP-32 secp256k1 private key at:
   ```text
   m / 13' / a' / b' / c' / d'
   ```
4. Extract the 32-byte **BIP-340 x-only public key** (`pubkey`).

Properties:
- **Chain-agnostic & recoverable**: Identical keypair regardless of which chain
  or currency is active in the wallet, and deterministically recoverable from a
  single Recovery Code or BIP-39 recovery seed.
- **Unlinkable across origins**: Distinct origins yield cryptographically
  independent public keys with zero cross-site correlation.

### Request and response envelopes

```ts
export type WalletAuthenticateAction = "login" | "signup" | "link";

export type WalletAuthenticateRequest = {
  protocol: "browser-connect/1";
  id: string;
  method: "wallet_authenticate";
  nonce: string;              // single-use server challenge (>= 128 bits entropy)
  issuedAt: string;           // RFC 3339 UTC timestamp
  expiresAt: string;          // RFC 3339 UTC timestamp (short-lived, recommended <= 5 min)
  action?: WalletAuthenticateAction; // default "login"
  statement?: string;         // optional human-readable prompt (max 280 chars)
  requestedChains?: string[]; // optional CAIP-2 chains if the site also wants payout address(es)
  requestedCustomerInfo?: RequestedCustomerInfo; // optional off-chain profile fields
};

export type WalletAuthenticateResponse = {
  protocol: "browser-connect/1";
  id: string;
  result: {
    scheme: "browser-connect-auth/1";
    pubkey: string;           // 32-byte BIP-340 x-only public key (64 lowercase hex chars)
    signature: string;        // 64-byte BIP-340 Schnorr signature (128 lowercase hex chars)
    origin: string;           // browser-verified canonical origin (e.g. "https://lotus.net")
    nonce: string;            // echoed server challenge
    issuedAt: string;         // echoed RFC 3339 timestamp
    expiresAt: string;        // echoed RFC 3339 timestamp
    action: WalletAuthenticateAction; // resolved action (default "login")
    chainAddresses?: Record<string, string>; // caip2 -> address, iff requestedChains approved; covered by the signature
    customerInfo?: CustomerInfoPayload;      // iff requestedCustomerInfo approved
  };
};
```

### Domain-separated tagged hash challenge (`browser-connect-auth/1`)

Both the wallet (signer) and relying party (verifier) construct the exact UTF-8
canonical challenge string (`\n`-delimited, no trailing newline) using the
resolved `action` (defaulting to `"login"`):

```text
browser-connect-auth/1
origin:<origin>
nonce:<nonce>
issuedAt:<issuedAt>
expiresAt:<expiresAt>
action:<action>
```

When `chainAddresses` is present (1 to 16 entries), both signer and verifier
append one line per entry sorted by CAIP-2 key in ascending ASCII byte order:

```text
chainAddress:<caip2>=<address>
```

When `chainAddresses` is omitted, no `chainAddress:` lines are appended.

The 32-byte signing digest is the BIP-340 tagged hash with tag
`"browser-connect-auth/1"`:

```text
tag_hash         = SHA256(UTF8("browser-connect-auth/1"))
challenge_digest = SHA256(tag_hash || tag_hash || UTF8(canonicalChallenge))
```

The wallet signs `challenge_digest` with the origin's derived BIP-340 keypair
and returns `pubkey` and `signature` as lowercase hex strings.

### Verification and anti-phishing invariants

1. **Unspoofable origin binding**: Over `MessagePort`, the wallet MUST use the
   browser-verified `window.location.origin` attached by the `ISOLATED` content
   script and ignore any origin claim from page JavaScript.
2. **Freshness and entropy**: Wallets MUST reject requests where `nonce` has
   fewer than 128 bits of entropy, `expiresAt <= issuedAt`, or `now > expiresAt`.
   Relying parties MUST generate single-use nonces, consume them on verification,
   and verify `origin`, `expiresAt`, and `bip340_verify(pubkey, challenge_digest, signature)`.
3. **Optional chain addresses and customer info**: If `requestedChains` or
   `requestedCustomerInfo` are present, the wallet MUST display them in the same
   approval prompt. `chainAddresses` is canonically included in the
   `browser-connect-auth/1` signed challenge (sorted by CAIP-2 key as
   `chainAddress:<caip2>=<address>` lines) so any post-signing edit, addition,
   or removal fails BIP-340 verification. However, a signed `chainAddresses`
   entry is only a **claim by the sign-in key** (`pubkey`), **NOT**
   cryptographic proof that the signer owns or controls the private key for
   that address (any sign-in key can sign any address string; relying parties
   that require proof of address ownership MUST verify a separate signature
   from that address's own key). `customerInfo` is supplied by the wallet
   outside the BIP-340 challenge signature and follows the same off-chain
   privacy invariants as `wallet_fulfillIntent`.

### Authentication session lifecycle

Relying parties (RPs) and wallets follow a deterministic state machine that
decouples server-side authentication sessions from wallet availability:

1. **Challenge issuance**:
   When a user initiates sign-in, the RP generates a fresh single-use `nonce`
   from a CSPRNG with at least `128` bits of entropy (`256` bits recommended),
   binds it to the RP's canonical `origin`, `action`, `issuedAt`, and a short
   `expiresAt` TTL (`<= 5 minutes` recommended), and persists the challenge
   server-side as unconsumed.
2. **Atomic single-use nonce consumption**:
   On `verify`, the RP MUST atomically mark the challenge consumed (e.g., an
   atomic `UPDATE ... WHERE nonce = $1 AND origin = $2 AND consumed_at IS NULL AND expires_at > now() RETURNING ...`)
   **before** evaluating the BIP-340 signature. This prevents replay attacks,
   concurrent race conditions, and oracle retries against a single nonce.
3. **Decoupled RP session issuance**:
   Upon successful verification, the RP issues its own application session
   (e.g., an `HttpOnly`, `Secure`, `SameSite=Lax` or `Strict` session cookie,
   or a short-lived bearer token). Once issued, the RP session is completely
   decoupled from the wallet's lock state, browser extension lifecycle, or
   `MessagePort` connection.
4. **Action semantics (`login`, `signup`, `link`)**:
   - `"login"`: Authenticate an existing `(origin, pubkey)` identity, or
     auto-provision a passwordless account if permitted by RP policy.
   - `"signup"`: Explicitly create a new account bound to `(origin, pubkey)`.
     RPs SHOULD reject `"signup"` if `(origin, pubkey)` is already bound to an
     existing account rather than silently merging accounts.
   - `"link"`: Attach `(origin, pubkey)` to an **already-authenticated** RP
     account. The RP MUST require an active authenticated RP session (or
     equivalent step-up proof) when processing `action: "link"`, and MUST
     reject unauthenticated `"link"` requests to prevent account takeover.
5. **Expiry and `401 Unauthorized` handling**:
   When an RP session expires or an API call returns `401 Unauthorized`, the RP
   MUST issue a fresh server challenge for re-authentication. A wallet MUST
   NEVER sign or replay an expired or previously signed nonce.

### Identity persistence, multi-identity, and recovery

- **Canonical RP subject**: The RP's canonical subject identifier for a user is
  the tuple `(origin, pubkey)`, derived deterministically from the user's master
  seed and `(origin, index)`.
- **Cross-device and recovery stability**: Because key derivation is purely
  deterministic from the master seed and `(origin, index)`, the user's `pubkey`
  for a given origin is identical across browser reloads, browsers, mobile and
  desktop devices, and full wallet recovery from a Recovery Code or BIP-39 seed.
- **Multi-identity (`index > 0`) and wallet switching**: Incrementing `index`
  (or switching to a different master seed/wallet) produces a cryptographically
  distinct `pubkey`. RPs MUST treat each distinct `pubkey` as a separate account
  unless the user explicitly associates multiple keys with one account via
  `action: "link"`.

### Revocation

1. **RP session logout / revocation**:
   Logging out or revoking a session on the RP invalidates the server-side
   session token/cookie. It does **not** alter, rotate, or revoke the user's
   underlying deterministic BIP-340 keypair.
2. **Wallet-side origin revocation**:
   When the user revokes an origin inside the wallet, the wallet MUST clear any
   remembered origin consent for `wallet_authenticate` and revoke any active
   session allowance for that origin. The next
   `wallet_authenticate` request from that origin MUST require explicit user
   approval.
3. **Account unlink and key rotation**:
   To rotate an origin identity to a new `index` (e.g., `index + 1`) without
   losing access to an RP account, the user first authenticates with the active
   session, binds the new `pubkey` using `action: "link"`, verifies the new
   binding, and only then unlinks the old `pubkey` in RP account settings. RPs
   SHOULD refuse to unlink the last remaining authentication credential unless
   the user explicitly confirms account deletion.

### Reconnection and session resumption

1. **No background wallet polling**:
   On page load or navigation while a valid RP session exists, the web
   application MUST NOT poll the wallet or invoke `wallet_authenticate`.
2. **Fresh challenge on explicit re-authentication**:
   Re-authentication after session expiry or explicit user sign-in requires a
   fresh server challenge and an explicit user gesture.
3. **Guardrails for opt-in remembered origin approval**:
   A wallet MAY offer an opt-in "remember this origin" setting to streamline
   repeat logins, subject to strict guardrails:
   - Permitted **ONLY** for identity-only `action: "login"` requests.
   - **NEVER** permitted for `action: "signup"` or `action: "link"`.
   - **NEVER** permitted when `requestedChains` or `requestedCustomerInfo` is
     present (any scope expansion MUST trigger an explicit approval sheet).
   - MUST be inspectable and independently revocable per origin in wallet
     settings.
4. **Locked wallet and account mismatch handling**:
   - **Locked wallet**: If the wallet vault is locked when `wallet_authenticate`
     arrives, the wallet prompts the user to unlock before displaying the
     approval sheet. If `now > expiresAt` after unlock, the wallet MUST reject
     the expired challenge cleanly so the RP can issue a fresh one.
   - **Account mismatch**: If the active wallet seed or selected `index`
     produces a `pubkey` that differs from an active RP session's bound identity,
     the RP MUST treat it as a distinct account (or prompt explicit sign-out
     before switching) and MUST NOT silently overwrite an existing session.

### Canonical test vectors

Implementations of `browser-connect-auth/1` (both wallet signers and relying
party verifiers) MUST reproduce the following deterministic end-to-end test
vectors. Signing uses BIP-340 with 32 zero bytes of auxiliary randomness
(`aux_rand = 00..00`) so signatures are 100% reproducible across languages:

#### Vector 1: 64-byte BIP-39 master seed

```text
seed (64 bytes hex)   = 000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f
origin                = https://lotus.net
index                 = 0
derivation_path       = m/13'/2057342934'/2109982340'/2052321508'/1513634846'
privkey (test only)   = 6e9935fdabc0e86ef493979b3466a0e68c3ee8b1625bf84b4e985c512c7c8919
pubkey (BIP-340 x)    = 879b1e70626977cf301ad180701d88b6a93e6bc23ba9ee3cb578b262fb5a931a

nonce                 = 0123456789abcdef0123456789abcdef
issuedAt              = 2026-12-08T00:00:00Z
expiresAt             = 2026-12-08T00:05:00Z
action                = login

canonical_challenge   =
browser-connect-auth/1
origin:https://lotus.net
nonce:0123456789abcdef0123456789abcdef
issuedAt:2026-12-08T00:00:00Z
expiresAt:2026-12-08T00:05:00Z
action:login

challenge_digest      = f4cabba396ba0e43a446965cbb6cdc69135b6097125502bcd9fc6034395a0978
aux_rand (32 bytes)   = 0000000000000000000000000000000000000000000000000000000000000000
signature (64 bytes)  = c065e3f7d2b1dda7d0fa10f6f6d4a877610dd25233b9e6303ac8e89af660b5c86b1f691b14be533f029bd184cea9cc661cf927fc0626d799aa5cf9f59eab5d2f
```

#### Vector 2: 32-byte `root32` master seed (Recovery Code / cross-wallet parity)

Wallets deriving from a 32-byte raw master seed (`root32`, e.g. from a Recovery Code) MUST
pass the 32 raw bytes directly to BIP-32 `"Bitcoin seed"` master key derivation
(without any wallet-specific intermediate HKDF) so identical `root32` bytes yield
the exact same per-origin `pubkey` across Vase, Rapture, and third-party wallets:

```text
seed (32 bytes hex)   = 000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f
origin                = https://example.org
index                 = 0
derivation_path       = m/13'/1487562129'/1744981026'/2145194563'/2089401305'
privkey (test only)   = 5625fa4f6c532fba755a3013e48ad20c37804f5e09d65de555b2ad6d52976903
pubkey (BIP-340 x)    = afbbb2a2f08df17c870ca2ad8edea6e0a7c6a5b1c0cda94b588dbb7534bc7d8e

nonce                 = r0ot32_Test-Nonce_0123456789abcdef012345678
issuedAt              = 2026-12-08T00:00:00Z
expiresAt             = 2026-12-08T00:05:00Z
action                = login

canonical_challenge   =
browser-connect-auth/1
origin:https://example.org
nonce:r0ot32_Test-Nonce_0123456789abcdef012345678
issuedAt:2026-12-08T00:00:00Z
expiresAt:2026-12-08T00:05:00Z
action:login

challenge_digest      = dea092c32ade201e1d0406e345bfa4e358c9230e7a45a3d97f48e9d19eda51e6
aux_rand (32 bytes)   = 0000000000000000000000000000000000000000000000000000000000000000
signature (64 bytes)  = b48f6341eb49ee75b823f36ed396cc4e0695b313c7f272016bd460f063405f726992242034ba8bd8570db3678411ff6d6fed06fad16be6962e999b9f043f5ce3
```

#### Vector 3: 64-byte BIP-39 master seed with canonical `chainAddresses`

Machine-readable vectors live in `sdk/typescript/browser-connect/vectors/auth.json`.
Entries are sorted by CAIP-2 key in ascending ASCII byte order regardless of JSON
key insertion order:

```text
seed (64 bytes hex)   = 000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f
origin                = https://lotus.net
index                 = 0
derivation_path       = m/13'/2057342934'/2109982340'/2052321508'/1513634846'
privkey (test only)   = 6e9935fdabc0e86ef493979b3466a0e68c3ee8b1625bf84b4e985c512c7c8919
pubkey (BIP-340 x)    = 879b1e70626977cf301ad180701d88b6a93e6bc23ba9ee3cb578b262fb5a931a

nonce                 = 0123456789abcdef0123456789abcdef
issuedAt              = 2026-12-08T00:00:00Z
expiresAt             = 2026-12-08T00:05:00Z
action                = login
chainAddresses        = { "eip155:1": "0x000000000000000000000000000000000000dEaD", "bip122:00000000000079514549e150a0954d63": "lotus_16PSJMStv9sve3DfhDpiwUCa7RtqkyNBoS8RjFZSt" }

canonical_challenge   =
browser-connect-auth/1
origin:https://lotus.net
nonce:0123456789abcdef0123456789abcdef
issuedAt:2026-12-08T00:00:00Z
expiresAt:2026-12-08T00:05:00Z
action:login
chainAddress:bip122:00000000000079514549e150a0954d63=lotus_16PSJMStv9sve3DfhDpiwUCa7RtqkyNBoS8RjFZSt
chainAddress:eip155:1=0x000000000000000000000000000000000000dEaD

challenge_digest      = 22eecb8ed6cfa026ea5878e746335ad96e666a8875728d693f8fa30c97f11333
aux_rand (32 bytes)   = 0000000000000000000000000000000000000000000000000000000000000000
signature (64 bytes)  = 908b13806a6a24a0862be4991fd6b29923cd07057df263cd125f3ec5bb28657d3c1068ab1354307d2617c09f886de13ebf4f60642cd40b8a23a9f8acd80a4e06
```

## Mobile Universal Links, Deep Links, and Callback Transport

This section normatively specifies how web applications, native mobile wallets,
and Progressive Web App (PWA) wallets execute `browser-connect/1` authentication,
payout-address return, payment fulfillment, and device pairing when no browser
extension is present (such as mobile Safari without an enabled extension, iOS
in-app browsers, or Android Chrome).

The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHALL**, **SHALL NOT**,
**SHOULD**, **SHOULD NOT**, **RECOMMENDED**, **MAY**, and **OPTIONAL** in this
section are to be interpreted as described in [RFC 2119](#references).

For operational deployment manifests (`apple-app-site-association`,
`assetlinks.json`, Xcode Associated Domains, and iOS Safari Web Extension App
Group wiring), see the companion guide
[`guides/mobile-deep-links-and-extensions.md`](guides/mobile-deep-links-and-extensions.md).

### 1. Transport selection and graceful fallback order

When a user triggers a wallet action (sign-in, payout address request, or
payment), the relying party (RP) web application MUST resolve the transport in
the following strict priority order:

1. **Tier 1 — W3C `MessageChannel` (`browser-connect/1` browser extension):**
   - On explicit user gesture, the RP creates a `MessageChannel`, starts
     `channel.port1`, and posts `{ protocol: "browser-connect/1", type: "handshake-init", ... }`
     to `window.location.origin`, transferring `channel.port2`.
   - The RP starts a bounded probe timer (`DEFAULT_EXTENSION_PROBE_MS = 400`,
     RECOMMENDED range `300`–`500 ms`).
   - If the extension responds on `port1` before the timer expires, the RP
     executes the request over `MessagePort` and MUST cancel any fallback
     navigation.
2. **Tier 2 — HTTPS Universal Link / Android App Link (`https://xpi.cash/{s,a,p,c}` or `https://<wallet-host>/{auth,send,pair,claim}`):**
   - If the probe timer expires without a `MessagePort` response (or on
     platforms known not to expose third-party extensions, such as Android
     Chrome), the RP navigates the top-level window to an HTTPS Universal Link
     / App Link:
     - **Canonical short domain (`https://xpi.cash`):** compact QR- and
       share-friendly routes `/s` (alias for `/send`), `/a` (alias for `/auth`),
       `/p` (alias for `/pair`), and `/c` (alias for `/claim`, server-blind
       Gift / Claim link using `#fragment` only).
     - **Direct PWA host (`https://wallet.lotus.net`):** full routes `/send`,
       `/auth`, `/pair`, and `/claim`.
   - If a native wallet app registered for `xpi.cash` or `<wallet-host>` is
     installed and domain-verified via `/.well-known/apple-app-site-association`
     (iOS) or `/.well-known/assetlinks.json` (Android), the OS intercepts the
     HTTPS URL and launches the native wallet directly.
   - **Normative `xpi.cash` edge fallback rules:**
     - `https://xpi.cash/.well-known/apple-app-site-association` and
       `https://xpi.cash/.well-known/assetlinks.json` MUST be served directly
       with HTTP `200 OK` and `Content-Type: application/json; charset=utf-8`
       (MUST NOT redirect, because Apple CDN and Android App Link verifiers
       reject `3xx` responses on `/.well-known/`).
     - When a non-app browser requests `https://xpi.cash/s?...`, `/a?...`,
       `/p?...`, or `/c`, the `xpi.cash` edge MUST respond with an HTTP `302 Found`
       redirect preserving the exact query string (when present) to
       `https://wallet.lotus.net/send?...`, `/auth?...`, `/pair?...`, or
       `/claim` respectively, loading the Web Vase PWA with **zero** dead-end OS
       error dialogs. For `/c#<fragment>`, browsers preserve `#fragment`
       client-side across the `302` redirect without ever transmitting it to
       either server.
3. **Tier 3 — Wallet-neutral protocol scheme / QR (`lotus:` and `lotus-auth:`):**
   - **Wallet-agnostic interoperability rule:** Relying parties SHOULD offer a
     wallet-neutral `lotus:` (payment) or `lotus-auth://auth/v1` (sign-in /
     payout) QR code or secondary link alongside any HTTPS Universal Link
     button so that **any** compliant third-party Lotus wallet can fulfill the
     request without vendor lock-in.
   - On desktop browsers without an extension, displaying a QR code encoding
     the `lotus:` or `lotus-auth://auth/v1` URI with `responseMode=post` lets
     the user scan and approve with any mobile Lotus wallet.

### 2. Exact URI grammars and parameter schemas

All query parameter names are case-sensitive ASCII. Parameter values MUST be
percent-encoded per RFC 3986 (`encodeURIComponent`). Unknown query parameters
MUST be ignored by wallets unless explicitly forbidden below. Total request URI
length MUST NOT exceed `2048` bytes; wallets MUST reject URIs exceeding `2048`
bytes with `INVALID_REQUEST`.

#### 2.1 Route 1: `/auth` (`xpi.cash/a`) and `lotus-auth://auth/v1` (Sign-in & Payout-Address Return)

```abnf
auth-short-uri     = "https://xpi.cash/a?" auth-query
auth-universal-uri = "https://" wallet-host "/auth?" auth-query
auth-scheme-uri    = "lotus-auth://auth/v1?" auth-query
auth-query         = param *( "&" param )
```

| Parameter | Type & Format | Max Length | `login` / `signup` / `link` | `payout` | `login+payout` | Semantics |
| --- | --- | --- | --- | --- | --- | --- |
| `v` | Literal `"1"` | 1 | REQUIRED | REQUIRED | REQUIRED | Protocol version. Wallets MUST reject any value other than `"1"` with `INVALID_REQUEST`. |
| `action` | Enum: `"login"` \| `"signup"` \| `"link"` \| `"payout"` \| `"login+payout"` | 12 | REQUIRED | REQUIRED | REQUIRED | Requested capability. |
| `origin` | Canonical HTTPS origin (`scheme://host[:port]`, no trailing slash) | 256 | REQUIRED | REQUIRED | REQUIRED | Requesting RP origin. |
| `callback` | Exact HTTPS URL whose `.origin === origin` | 512 | REQUIRED | REQUIRED | REQUIRED | Destination URL for response delivery. |
| `responseMode` | Enum: `"fragment"` \| `"post"` | 8 | OPTIONAL (default `"fragment"` on HTTPS Universal Link, `"post"` on `lotus-auth:` QR) | OPTIONAL (same default) | OPTIONAL (same default) | Selects same-device URL fragment bounce-back vs cross-device HTTPS `POST`. |
| `state` | Opaque URL-safe CSRF token (`[A-Za-z0-9._~-]`, >= 128 bits entropy) | 128 | REQUIRED | REQUIRED | REQUIRED | Echoed unchanged in response; RP MUST verify constant-time equality. |
| `nonce` | Single-use server challenge (`[A-Za-z0-9._~-]`, >= 128 bits entropy) | 128 | REQUIRED | OPTIONAL | REQUIRED | Single-use server challenge signed in `browser-connect-auth/1`. |
| `issuedAt` | RFC 3339 UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ`) | 32 | REQUIRED | OPTIONAL | REQUIRED | Challenge issuance time. |
| `expiresAt` | RFC 3339 UTC timestamp (`expiresAt > issuedAt`, TTL <= `600 s`) | 32 | REQUIRED | REQUIRED | REQUIRED | Hard request expiration; wallets MUST reject when `now > expiresAt`. |
| `statement` | UTF-8 human-readable prompt (single-line, no control chars) | 280 | OPTIONAL | OPTIONAL | OPTIONAL | Displayed verbatim in the wallet approval sheet. |
| `chainId` | Single CAIP-2 chain ID (e.g. `bip122:<genesis-id-prefix>`) | 64 | OMITTED | REQUIRED (if `requestedChains` omitted) | OPTIONAL | Primary target chain for single payout destination return. |
| `requestedChains` | Comma-separated CAIP-2 chain IDs (1..8 entries) | 512 | OPTIONAL (MUST be omitted for identity-only login) | OPTIONAL (alternative to `chainId`) | REQUIRED (if `chainId` omitted) | Chains for which the RP requests origin-isolated payout/persona destinations. |
| `destinationKind` | Enum: `"address"` \| `"payment-code"` | 12 | OMITTED | OPTIONAL (default `"address"`) | OPTIONAL (default `"address"`) | Requests a fresh receive address (`xpi1...`) or reusable BIP-47 payment code (`PM8T...`). |
| `requestedFields` | Comma-separated standard customer profile field names (`name,email,phone,shippingAddress`) | 256 | OPTIONAL | OPTIONAL | OPTIONAL | Optional off-chain standard profile fields. |
| `requiredFields` | Comma-separated subset of `requestedFields` | 256 | OPTIONAL | OPTIONAL | OPTIONAL | Subset of `requestedFields` required by the RP. |

Normative action rules:

1. **Identity-only login (`action=login`, `action=signup`, `action=link`):**
   - MUST obey least privilege: when `requestedChains` is omitted, the wallet
     MUST NOT disclose any on-chain address, payment code, balance, or UTXO.
   - Signs the exact `browser-connect-auth/1` canonical challenge defined in
     [Domain-separated tagged hash challenge](#domain-separated-tagged-hash-challenge-browser-connect-auth1).
2. **Payout-address return (`action=payout`):**
   - Requests a fresh origin-isolated receive address (`receiveAddress`, e.g.
     `xpi1...`) or reusable BIP-47 payment code (`paymentCode`, e.g. `PM8T...`)
     for the specified `chainId` (or `requestedChains`) without requiring a
     browser extension or exposing wallet balances/UTXOs.
   - Wallets MUST validate that the requested `chainId` / `requestedChains` are
     supported; otherwise return `UNSUPPORTED_CHAIN`.
   - Result JSON schema:
     ```ts
     export type PayoutReturnResult = {
       action: "payout";
       origin: string;
       chainId: string;                     // resolved primary CAIP-2 chain ID
       destinationKind: "address" | "payment-code";
       receiveAddress?: string;             // present when destinationKind === "address"
       paymentCode?: string;                // present when destinationKind === "payment-code"
       chainAddresses?: Record<string, string>; // present when multiple requestedChains approved
       customerInfo?: CustomerInfoPayload;  // iff requestedFields approved
     };
     ```
3. **Combined sign-in and payout-address return (`action=login+payout`):**
   - Derives both the origin BIP-340 identity key (`m / 13' / a' / b' / c' / d'`)
     and the approved payout destination(s) in one user consent sheet.
   - To cryptographically bind the returned payout destination to the signed
     authentication challenge (preventing MITM substitution of payout
     addresses), the wallet and RP MUST append one sorted `payout:` line per
     approved chain to the canonical challenge string before computing the
     BIP-340 tagged hash:
     ```text
     browser-connect-auth/1
     origin:<origin>
     nonce:<nonce>
     issuedAt:<issuedAt>
     expiresAt:<expiresAt>
     action:login+payout
     payout:<chainId>:<destination>
     ```
     where `<destination>` is the exact `receiveAddress` or `paymentCode`
     returned in the response, and multiple `payout:` lines (if multiple chains
     are approved) are sorted lexicographically by `<chainId>`.
   - Note: `action=login`, `action=signup`, and `action=link` NEVER append
     `payout:` lines, preserving exact byte compatibility with the canonical
     test vector above.

#### 2.2 Route 2: `/send` (`xpi.cash/s`) and `lotus:<address>?...` (Payment Request / Intent Fulfillment)

```abnf
send-short-uri     = "https://xpi.cash/s?" send-query
send-universal-uri = "https://" wallet-host "/send?" send-query
send-scheme-uri    = "lotus:" lotus-address [ "?" send-query ]
```

| Parameter | Type & Format | Max Length | Requirement | Semantics |
| --- | --- | --- | --- | --- |
| `to` / `address` | Valid Lotus address (`xpi1...`, `txpi1...`, `rxpi1...`) or payment code | 128 | REQUIRED (`to` or `address` on `/send`; path segment on `lotus:`) | Payment recipient. If both `to` and `address` are present and differ, wallet MUST reject with `INVALID_REQUEST`. |
| `amount` | Decimal XPI string (`^\d+(?:\.\d{1,6})?$`, `> 0`) | 24 | OPTIONAL (REQUIRED for fixed-price checkout) | Exact payment amount in XPI (`1 XPI = 1,000,000 atoms`). Wallets MUST NOT accept negative, zero, scientific-notation, or `> 6`-decimal values. |
| `chainId` | CAIP-2 chain ID | 64 | OPTIONAL (defaults to wallet's active Lotus network matching address HRP) | Target chain; MUST match address HRP (`xpi1` mainnet, `txpi1` testnet, `rxpi1` regtest) or fail closed with `UNSUPPORTED_CHAIN`. |
| `memo` / `label` | UTF-8 string | 140 | OPTIONAL | Untrusted display hint. Wallets MUST treat `memo`/`label` as untrusted text (never as verified merchant identity) and MAY ignore them. |
| `callback` | Exact HTTPS URL (`callback.origin === origin` when `origin` present) | 512 | OPTIONAL (REQUIRED if RP expects automated receipt return) | Return URL for payment receipt. |
| `origin` | Canonical HTTPS origin | 256 | REQUIRED when `callback` is present | Requesting merchant origin for `callback` validation and approval display. |
| `responseMode` | Enum: `"fragment"` \| `"post"` | 8 | OPTIONAL (default `"fragment"` on `/send`, `"post"` on `lotus:` QR) | Delivery transport for payment result. |
| `state` | Opaque URL-safe CSRF token (`>= 128` bits entropy) | 128 | REQUIRED when `callback` is present | Echoed unchanged in receipt return. |
| `broadcast` | Enum: `"true"` \| `"false"` | 5 | OPTIONAL (default `"true"`) | If `"true"`, wallet broadcasts and returns `txid`. If `"false"`, wallet signs without broadcasting and returns `rawTx` (hex) + `txid`. |
| `intentId` | Opaque RP invoice/intent ID (`[A-Za-z0-9._:-]`) | 128 | OPTIONAL | Echoed in receipt for merchant reconciliation. |
| `expiresAt` | RFC 3339 UTC timestamp (`TTL <= 600 s`) | 32 | OPTIONAL (RECOMMENDED for checkout intents) | Wallet MUST reject expired payment intents with `EXPIRED_REQUEST`. |
| `requestedCustomerInfo` | Comma-separated profile fields (`email,name,shippingAddress`) | 256 | OPTIONAL | Off-chain checkout fulfillment fields returned only on explicit user approval. |
| `requiredCustomerInfo` | Comma-separated subset of `requestedCustomerInfo` | 256 | OPTIONAL | Subset of `requestedCustomerInfo` that MUST be non-empty on approval (must be a subset of `requestedCustomerInfo`). |

Payment return result JSON schema:

```ts
export type PaymentReturnResult = {
  intentId?: string;
  chainId: string;
  broadcast: boolean;
  txid: string;                            // 64 lowercase hex chars
  rawTx?: string;                          // lowercase hex signed tx, present iff broadcast === false
  customerInfo?: CustomerInfoPayload;      // present iff requestedCustomerInfo approved
};
```

#### 2.3 Route 3: `/pair` (`xpi.cash/p`) (Device Pairing Pointer)

```abnf
pair-short-uri     = "https://xpi.cash/p?v=1&scheme=vase-pair:v1&session=" 32HEXDIG [ "&bouncer=" https-origin ]
pair-universal-uri = "https://" wallet-host "/pair?v=1&scheme=vase-pair:v1&session=" 32HEXDIG [ "&bouncer=" https-origin ]
pair-scheme-uri    = "vase-pair:v1?s=" 32HEXDIG [ "&b=" https-origin ]
```

Cross-device pairing uses `@lotus/sync-pairing` (CPace PAKE + HKDF-SHA256 +
AEAD with mandatory application domain separation `appDomain: "vase-pair/v1"`):

1. **Zero secrets in URLs:** `/pair` and `vase-pair:v1` URIs MUST carry ONLY
   the ephemeral 32-hex `session` ID and optional HTTPS `bouncer` origin (e.g.
   `https://wallet.lotus.net`). Seeds, private keys, and the 6-digit pairing
   PIN MUST NEVER appear in any URL, query string, or fragment.
2. **Out-of-band PIN:** The 6-digit pairing PIN MUST be entered manually by the
   user on the receiving device to complete the CPace key exchange.

#### 2.4 Route 4: `/claim` (`xpi.cash/c`) (Server-Blind Gift / Claim Universal Link)

`/claim` (`xpi.cash/c`) supports two server-blind link modes:

1. **Preferred Short Blind-Blob Link (`https://xpi.cash/c/<id>#<16B-url-secret-b64url>`):**
   Compact (~48-character) Universal Link backed by `/api/v1/claims/{id}` with
   two-layer client-side E2E encryption so the storage server never sees any
   plaintext metadata, theme, sender, amount, note, or `claim_key`.
2. **Serverless Fallback Link (`https://xpi.cash/c#v=1&...`):**
   Self-contained link requiring zero backend storage (basic, no theme), used
   when `/api/v1/claims` is unreachable or when the sender selects an
   offline/basic link.

##### Mode A: Preferred Short Blind-Blob Link (`https://xpi.cash/c/<id>#<url-secret>`)

```abnf
claim-blob-short-uri     = "https://xpi.cash/c/" claim-id "#" b64url-16B
claim-blob-universal-uri = "https://" wallet-host "/claim/" claim-id "#" b64url-16B
claim-id                 = 10*24( ALPHA / DIGIT / "-" / "_" )
b64url-16B               = 22( ALPHA / DIGIT / "-" / "_" ) ; unpadded 16-byte CSPRNG url-secret
```

Canonical example:

```text
https://xpi.cash/c/<id>#<16B-url-secret-b64url>
```

Two-layer E2E envelope stored as an opaque binary blob at `POST /api/v1/claims`
(fetched via `GET /api/v1/claims/{id}`):

- **Outer layer** (HKDF(`urlSecret`, `"lotus/claim-outer/v1"`) + AES-256-GCM):
  `{ v: 2, theme, senderName, amountAtoms, messagePreview, pinRequired }`.
  Decrypted immediately on `/claim` using `#<url-secret>` to render the themed
  envelope (`lotus`, `red-envelope`, `gold-seal`, `celebration`) and preview
  before PIN entry.
  `amountAtoms` is what the sender typed, not what `outpoint` holds. A wallet
  MUST show the value of the coin once it can read it, and until then MUST say
  that the amount is the sender's. A token coin and a coin of value 0 are no XPI.
- **Inner layer** (PBKDF2/HKDF(`urlSecret || pin`, `"lotus/claim-inner/v1"`) +
  AES-256-GCM):
  `{ network, claimKey, refundPubKey, refundHeight, outpoint, senderPaymentCode, senderName, note }`.
  Decrypted only after the recipient enters the 4-digit PIN (when `pinRequired`
  is `true`), unlocking `claimKey`, `outpoint`, sender Payment Code, and note.
- **Native share message:** By default, the native share text carries the
  4-digit PIN outside the URL (e.g.,
  `"I sent you <amount> XPI on Lotus — tap to open: <url>\nPIN: <4-digit-pin>"`),
  with an option to omit the PIN from the share text so the sender can deliver
  the PIN out-of-band.

##### Mode B: Serverless Fallback Link (`https://xpi.cash/c#v=1&...`)

```abnf
claim-short-uri     = "https://xpi.cash/c#" claim-fragment
claim-universal-uri = "https://" wallet-host "/claim#" claim-fragment
claim-fragment      = "v=1&n=" network "&k=" b64url-32B "&r=" b64url-32B "&h=" 1*DIGIT "&o=" 64HEXDIG ":" 1*DIGIT [ "&p=" payment-code ] [ "&fn=" utf8-name ] [ "&m=" utf8-note ]
network             = "mainnet" / "testnet" / "regtest"
```

Canonical example:

```text
https://xpi.cash/c#v=1&n=<mainnet|testnet|regtest>&k=<32B-claim-privkey-b64url>&r=<32B-refund-pubkey-b64url>&h=<refund_height>&o=<txid:vout>[&p=<sender-payment-code>][&fn=<sender-display-name>][&m=<utf8-note>]
```

| Parameter | Type & Format | Max Length | Requirement | Semantics |
| --- | --- | --- | --- | --- |
| `v` | Literal `"1"` | 1 | REQUIRED | Link format version. Wallets MUST reject any value other than `"1"` with `INVALID_REQUEST`. |
| `n` | Enum: `"mainnet"` \| `"testnet"` \| `"regtest"` | 7 | REQUIRED | Target Lotus network (`xpi` / `txpi` / `rxpi`). |
| `k` | 32-byte secp256k1 private key (`[A-Za-z0-9_-]{43}`, unpadded RFC 4648 §5 base64url) | 43 | REQUIRED | Ephemeral `claim_key` secret scalar authorizing the `claim` branch of `gift_claim.lotus`. |
| `r` | 32-byte BIP-340 x-only public key (`[A-Za-z0-9_-]{43}`, unpadded RFC 4648 §5 base64url) | 43 | REQUIRED | Sender `refund_key` x-only public key authorizing the `refund` branch after `refund_height`. |
| `h` | Positive decimal integer (`1..2^32-1`) | 10 | REQUIRED | Absolute `refund_height` enforced by `check_lock(1, refund_height)` on the `refund` branch. |
| `o` | `<txid>:<vout>` (`64` lowercase hex chars + `:` + non-negative decimal integer) | 70 | REQUIRED | Funding UTXO outpoint (`txid:vout`). |
| `p` | Reusable BIP-47 Payment Code (`PM8T...`) | 128 | OPTIONAL | Sender's Payment Code for bi-directional contact pairing and `gift_claimed` receipt delivery. |
| `fn` | Percent-encoded UTF-8 string (`encodeURIComponent`) | 64 bytes (decoded) | OPTIONAL | Sender's display name for contact pairing. Wallets MUST treat `fn` as untrusted plain text. |
| `m` | Percent-encoded UTF-8 string (`encodeURIComponent`) | 140 bytes (decoded) | OPTIONAL | Untrusted display note from the sender. Wallets MUST treat `m` as untrusted plain text. |

##### Mandatory Gift / Claim security invariants (both modes)

1. **`#fragment`-only secret transport:** All secret material—both
   `#<16B-url-secret-b64url>` (Mode A) and `#k` (Mode B)—MUST be encoded
   strictly in the URL `#fragment` and MUST NEVER be placed in the URL path or
   query string (`?`). URL fragments are never sent in HTTP requests,
   server/CDN access logs, or `Referer` headers, and standard browsers preserve
   `#fragment` client-side across the `302 Found` redirect from
   `https://xpi.cash/c` (or `/c/<id>`) to `https://wallet.lotus.net/claim` (or
   `/claim/<id>`).
2. **Immediate `history.replaceState` hash stripping on web `/claim`:** Upon
   loading `/claim` (or `/claim/<id>`), the Web Vase PWA MUST parse
   `window.location.hash` into ephemeral in-memory state and immediately clear
   the fragment via
   `history.replaceState(null, "", location.pathname + location.search)` so
   `#<url-secret>` / `#k` cannot linger in browser history or leak to subsequent
   scripts.
3. **Zero logging or Sentry breadcrumbs of `#<url-secret>` / `#k`:** Both native
   and web wallets MUST redact `#<url-secret>`, `#k`, and the full `#fragment`
   of `/c` and `/claim` URIs from all logs, error strings, diagnostics, and
   Sentry breadcrumbs.
4. **Fail-closed `n=<network>` check:** `n=<network>` (or inner `network` in
   Mode A) is REQUIRED; wallets MUST fail closed with `UNSUPPORTED_CHAIN` (and
   present a clear network-mismatch banner) whenever the network is missing,
   unrecognized, or does not match the wallet's active Lotus network
   (`mainnet`, `testnet`, or `regtest`).
5. **Dust + claim fee floor (`giftAtoms >= dustLimitAtoms + estimateTransactionCuAndFee(claimIntent)`):**
   Before broadcasting the funding transaction, the sender wallet MUST evaluate
   `estimateTransactionCuAndFee(claimIntent)` on the projected `claim` spend
   and MUST reject any gift where
   `giftAtoms < dustLimitAtoms + estimateTransactionCuAndFee(claimIntent)`,
   guaranteeing the recipient can always sweep the gift on-chain without
   getting trapped below dust.

Bi-directional contact pairing on claim:

When a sender includes optional `&p=<sender-payment-code>` (and optional
`&fn=<sender-display-name>`) in the server-blind `#fragment`, claiming the link
completes a mutual contact exchange without exposing either party's identity to
the link server:

1. **Recipient imports sender contact (with opt-out toggle):** The recipient's
   wallet reads `&p` and `&fn` from `#fragment`, validates that `&p` is a
   well-formed Payment Code for `n`, and adds the sender to Contacts upon
   claim (presenting a clear opt-out toggle in the claim confirmation UI).
2. **Sealed-sender `gift_claimed` receipt bounce-back:** Immediately after
   broadcasting the `claim` sweep transaction (producing `claimTxid`), if `&p`
   was provided and the recipient did not opt out, the recipient's wallet
   encrypts and signs a sealed-sender E2E Rapture CBOR v1 `gift_claimed`
   receipt (`{ claimTxid, recipientPaymentCode, recipientName }`) and POSTs it
   to the sender's `/api/v1/payreq/inbox` (`credentials: "omit"`). Delivery of
   this off-chain receipt is best-effort and MUST NOT fail or roll back the
   on-chain `claim` sweep.
3. **Sender verification & `.vcf` write-back:** When the sender's wallet pulls
   the `gift_claimed` receipt from `/api/v1/payreq/inbox`, it MUST decrypt the
   sealed-sender envelope, verify that `claimTxid` spends the funded outpoint
   `o` (`txid:vout`) on-chain, and verify the inner BIP-340 signature over the
   receipt payload before marking the Pending Claim as claimed and attaching
   `recipientPaymentCode` (and `recipientName` if absent) to the contact—with
   `.vcf` contact write-back on mobile.

### 3. Response transport and callback specification

#### 3.1 Same-device bounce-back (`responseMode=fragment`)

When `responseMode=fragment`, the wallet redirects the user back to `callback`
with the response encoded in the **URL fragment (`#`)**:

- **Success format:**
  ```text
  <callback>#state=<urlenc>&status=ok&result=<base64url-json>
  ```
  where `<base64url-json>` is the unpadded RFC 4648 §5 base64url encoding
  (`+` -> `-`, `/` -> `_`, trailing `=` stripped) of the UTF-8 JSON-serialized
  result object (`WalletAuthenticateResponse.result`, `PayoutReturnResult`, or
  `PaymentReturnResult`).
- **Error format:**
  ```text
  <callback>#state=<urlenc>&status=error&code=<ERROR_CODE>&message=<urlenc>
  ```

Normative `responseMode=fragment` invariants:

1. **Fragment-only delivery:** Wallets MUST NOT place `result`, `signature`,
   `pubkey`, `rawTx`, `txid`, or `customerInfo` in the URL query string (`?`).
   URL fragments are never transmitted in HTTP requests, server/proxy access
   logs, CDN logs, or `Referer` headers.
2. **RP verification sequence:** Upon loading `callback`, the RP client script
   MUST:
   1. Parse `window.location.hash` (`new URLSearchParams(location.hash.slice(1))`).
   2. Immediately clear the fragment via
      `history.replaceState(null, "", location.pathname + location.search)`.
   3. Verify `state` against the session-bound CSRF token stored before
      navigation; abort if missing or mismatched.
   4. If `status === "error"`, surface the error code/message without mutating
      session state.
   5. If `status === "ok"`, base64url-decode `result`, parse JSON, and forward
      the proof to the RP backend over HTTPS `POST` for atomic nonce
      consumption and BIP-340 signature verification.

#### 3.2 Cross-device QR / server callback (`responseMode=post`)

When `responseMode=post` (typical for scanning a desktop QR code from a mobile
wallet), the wallet delivers the response directly via HTTPS `POST` to
`callback`:

- **Request headers:**
  - `Content-Type: application/json`
  - `Accept: application/json`
  - `Cache-Control: no-store`
  - `Referrer-Policy: no-referrer`
  - **Zero ambient credentials:** Wallets MUST NOT attach cookies, `Authorization`
    headers, or session tokens (`credentials: "omit"`).
- **Success body:**
  ```json
  {
    "protocol": "browser-connect/1",
    "state": "<echoed-state>",
    "status": "ok",
    "result": { "...": "..." }
  }
  ```
- **Error body:**
  ```json
  {
    "protocol": "browser-connect/1",
    "state": "<echoed-state>",
    "status": "error",
    "error": {
      "code": "USER_REJECTED",
      "message": "User declined the request."
    }
  }
  ```
- **Timeout and retry rules:** Wallets MUST enforce a request timeout
  (RECOMMENDED `10 s`), require an HTTP `2xx` acknowledgement before displaying
  completion, MUST NOT retry `4xx` responses, and MAY perform at most `1`
  idempotent retry on transient network failure or `5xx` response.

### 4. Normative error codes and fail-closed security invariants

#### 4.1 Canonical error code table

| Code | Meaning | When emitted |
| --- | --- | --- |
| `USER_REJECTED` | User explicitly declined the approval sheet | User taps Cancel / Reject |
| `INVALID_REQUEST` | Malformed URI, missing required param, bad `v`, bad `amount`, or URI > 2048 B | Pre-prompt validation fails |
| `UNSUPPORTED_CHAIN` | Requested CAIP-2 `chainId` or address HRP is not supported by this wallet | Chain/HRP check fails |
| `ORIGIN_MISMATCH` | `origin` is not a canonical HTTPS origin or disagrees with request context | Origin parser check fails |
| `CALLBACK_REJECTED` | `callback` is non-HTTPS, has credentials, uses forbidden scheme, or `callback.origin !== origin` | Fail-closed callback gate (wallet MUST NOT redirect or POST to rejected callback; display local error only) |
| `EXPIRED_REQUEST` | `now > expiresAt` or `expiresAt - issuedAt > 600 s` | Freshness check fails (before or after vault unlock) |
| `WALLET_LOCKED` | Wallet vault remained locked or user aborted unlock | Unlock cancelled |
| `INTERNAL_ERROR` | Unexpected local signing, broadcast, or storage error | Unrecoverable wallet error |

#### 4.2 Mandatory fail-closed security invariants

1. **Strict HTTPS & same-origin callback:** Before prompting the user, the
   wallet MUST parse both `origin` and `callback` with a strict URL parser and
   verify:
   - Both schemes are `https:` (an explicit loopback `http://127.0.0.1:<port>`
     or `http://localhost:<port>` exception MAY be enabled **only** in
     non-production development builds).
   - Neither URL contains a `username` or `password`.
   - `callbackUrl.origin === originUrl.origin`.
   - Schemes such as `javascript:`, `data:`, `blob:`, `file:`, or arbitrary
     custom schemes MUST be rejected with `CALLBACK_REJECTED`.
   - When `CALLBACK_REJECTED` occurs, the wallet MUST display the error locally
     and MUST NOT navigate or POST to the untrusted `callback`.
2. **Bounded expiry (`expiresAt`):** Wallets MUST reject requests where
   `expiresAt <= issuedAt`, `expiresAt - issuedAt > 600` seconds (10 minutes;
   `<= 300` seconds RECOMMENDED), or `now > expiresAt` (checked both before
   prompting and again immediately after unlocking a locked vault).
3. **Single-use `nonce` and CSRF `state`:** RPs MUST generate both `nonce` and
   `state` from a CSPRNG with `>= 128` bits of entropy (`256` bits RECOMMENDED).
   `nonce` MUST be atomically consumed server-side on first verification.
   `state` MUST be bound to the initiating browser session and verified before
   processing any returned fragment or callback.

### 5. End-to-end concrete worked examples and test vectors

#### Example A: Sign in with Vase (`action=login`, Universal Link -> fragment return -> BIP-340 verify)

Uses the exact canonical BIP-340 test vector from
[Canonical test vectors](#canonical-test-vectors) above (`origin = https://lotus.net`,
`nonce = 0123456789abcdef0123456789abcdef`, `issuedAt = 2026-12-08T00:00:00Z`,
`expiresAt = 2026-12-08T00:05:00Z`).

1. **Universal Link request (RP navigates when extension probe times out):**
   ```text
   https://wallet.lotus.net/auth?v=1&action=login&origin=https%3A%2F%2Flotus.net&nonce=0123456789abcdef0123456789abcdef&issuedAt=2026-12-08T00%3A00%3A00Z&expiresAt=2026-12-08T00%3A05%3A00Z&callback=https%3A%2F%2Flotus.net%2Fcitizens%2F&responseMode=fragment&state=st_9f8e7d6c5b4a3210fedcba9876543210
   ```
2. **Wallet-approved fragment bounce-back to `callback`:**
   ```text
   https://lotus.net/citizens/#state=st_9f8e7d6c5b4a3210fedcba9876543210&status=ok&result=eyJzY2hlbWUiOiJicm93c2VyLWNvbm5lY3QtYXV0aC8xIiwicHVia2V5IjoiODc5YjFlNzA2MjY5NzdjZjMwMWFkMTgwNzAxZDg4YjZhOTNlNmJjMjNiYTllZTNjYjU3OGIyNjJmYjVhOTMxYSIsInNpZ25hdHVyZSI6ImMwNjVlM2Y3ZDJiMWRkYTdkMGZhMTBmNmY2ZDRhODc3NjEwZGQyNTIzM2I5ZTYzMDNhYzhlODlhZjY2MGI1Yzg2YjFmNjkxYjE0YmU1MzNmMDI5YmQxODRjZWE5Y2M2NjFjZjkyN2ZjMDYyNmQ3OTlhYTVjZjlmNTllYWI1ZDJmIiwib3JpZ2luIjoiaHR0cHM6Ly9sb3R1cy5uZXQiLCJub25jZSI6IjAxMjM0NTY3ODlhYmNkZWYwMTIzNDU2Nzg5YWJjZGVmIiwiaXNzdWVkQXQiOiIyMDI2LTEyLTA4VDAwOjAwOjAwWiIsImV4cGlyZXNBdCI6IjIwMjYtMTItMDhUMDA6MDU6MDBaIiwiYWN0aW9uIjoibG9naW4ifQ
   ```
3. **Decoded `result` JSON (forwarded by RP client to backend for BIP-340 verify):**
   ```json
   {
     "scheme": "browser-connect-auth/1",
     "pubkey": "879b1e70626977cf301ad180701d88b6a93e6bc23ba9ee3cb578b262fb5a931a",
     "signature": "c065e3f7d2b1dda7d0fa10f6f6d4a877610dd25233b9e6303ac8e89af660b5c86b1f691b14be533f029bd184cea9cc661cf927fc0626d799aa5cf9f59eab5d2f",
     "origin": "https://lotus.net",
     "nonce": "0123456789abcdef0123456789abcdef",
     "issuedAt": "2026-12-08T00:00:00Z",
     "expiresAt": "2026-12-08T00:05:00Z",
     "action": "login"
   }
   ```
   Backend atomically consumes `nonce`, reconstructs `challenge_digest = f4cabba396ba0e43a446965cbb6cdc69135b6097125502bcd9fc6034395a0978`, verifies `bip340_verify(pubkey, challenge_digest, signature) === true`, and issues an `HttpOnly` session cookie.

#### Example B: Payout-address return (`action=payout`, Universal Link -> fragment return)

1. **Universal Link request (mining pool requesting a payout address; the vector is for regtest):**
   ```text
   https://wallet.lotus.net/auth?v=1&action=payout&origin=https%3A%2F%2Fpool.example.org&chainId=bip122%3A40c4d549e3c74ebfafa991bdee3f79ef&destinationKind=address&expiresAt=2026-12-08T00%3A05%3A00Z&callback=https%3A%2F%2Fpool.example.org%2Fpayouts&responseMode=fragment&state=st_payout_0123456789abcdef0123456789abcdef
   ```
2. **Wallet-approved fragment bounce-back to `callback`:**
   ```text
   https://pool.example.org/payouts#state=st_payout_0123456789abcdef0123456789abcdef&status=ok&result=eyJhY3Rpb24iOiJwYXlvdXQiLCJvcmlnaW4iOiJodHRwczovL3Bvb2wuZXhhbXBsZS5vcmciLCJjaGFpbklkIjoiYmlwMTIyOjQwYzRkNTQ5ZTNjNzRlYmZhZmE5OTFiZGVlM2Y3OWVmIiwiZGVzdGluYXRpb25LaW5kIjoiYWRkcmVzcyIsInJlY2VpdmVBZGRyZXNzIjoicnhwaTFxcXFxc3lxY3lxNXJxd3pxZnBnOXNjcmd3cHVncHp5c256czIzdjljY3J5ZHBrOHFhcmMwczVucHRzNjN2In0
   ```
3. **Decoded `result` JSON:**
   ```json
   {
     "action": "payout",
     "origin": "https://pool.example.org",
     "chainId": "bip122:40c4d549e3c74ebfafa991bdee3f79ef",
     "destinationKind": "address",
     "receiveAddress": "rxpi1qqqqsyqcyq5rqwzqfpg9scrgwpugpzysnzs23v9ccrydpk8qarc0s5npts63v"
   }
   ```

#### Example C: Payment request (`/send`, Universal Link -> fragment return with `txid`)

1. **Universal Link request (merchant checkout for `25 XPI`; the vector is for regtest):**
   ```text
   https://wallet.lotus.net/send?to=rxpi1qqqqsyqcyq5rqwzqfpg9scrgwpugpzysnzs23v9ccrydpk8qarc0s5npts63v&amount=25&chainId=bip122%3A40c4d549e3c74ebfafa991bdee3f79ef&origin=https%3A%2F%2Fshop.example.org&callback=https%3A%2F%2Fshop.example.org%2Fcheckout%2Freceipt&responseMode=fragment&broadcast=true&intentId=inv_20261208_0042&expiresAt=2026-12-08T00%3A05%3A00Z&state=st_pay_fedcba9876543210fedcba9876543210
   ```
2. **Wallet-approved fragment bounce-back to `callback`:**
   ```text
   https://shop.example.org/checkout/receipt#state=st_pay_fedcba9876543210fedcba9876543210&status=ok&result=eyJpbnRlbnRJZCI6Imludl8yMDI2MTIwOF8wMDQyIiwiY2hhaW5JZCI6ImJpcDEyMjo0MGM0ZDU0OWUzYzc0ZWJmYWZhOTkxYmRlZTNmNzllZiIsImJyb2FkY2FzdCI6dHJ1ZSwidHhpZCI6ImExYjJjM2Q0ZTVmNjA3MTgyOTNhNGI1YzZkN2U4ZjkwYTFiMmMzZDRlNWY2MDcxODI5M2E0YjVjNmQ3ZThmOTAifQ
   ```
3. **Decoded `result` JSON:**
   ```json
   {
     "intentId": "inv_20261208_0042",
     "chainId": "bip122:40c4d549e3c74ebfafa991bdee3f79ef",
     "broadcast": true,
     "txid": "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90"
   }
   ```

### 6. Relying party reference flow (Extension -> Mobile Fragment -> Desktop QR + Poll)

A relying party SHOULD present a single **Sign in with Vase** button that
automatically selects the optimal transport without forcing users to know
whether they have a browser extension or native mobile app installed:

1. **Step 1 — Stealth extension probe (`300`–`500 ms`):**
   - On explicit user click, attempt `connectWallet({ timeoutMs: 400 })` over
     W3C `MessageChannel`.
   - If the browser extension replies with `handshake-ack`, run
     `session.authenticate({ nonce, issuedAt, expiresAt, action })` directly
     over `MessagePort` and submit the signed proof to the RP's `verify`
     endpoint.
2. **Step 2 — Same-device mobile fallback (`responseMode=fragment`):**
   - If the extension probe times out on a mobile device (or when the user
     clicks *"Open Web Vase in this browser"*), navigate the top-level window
     to `https://xpi.cash/a?v=1&action=login&origin=...&nonce=...&issuedAt=...&expiresAt=...&callback=...&responseMode=fragment&state=...`.
   - Native Dart Vase intercepts via Universal Link / App Link if installed;
     otherwise `xpi.cash/a` redirects (`302`) to Web Vase PWA at
     `https://wallet.lotus.net/auth?...`.
   - Upon redirect back to `callback`, the RP client parses
     `#state=...&status=ok&result=<base64url-json>`, immediately clears
     `location.hash` via `history.replaceState`, verifies `state`, and POSTs
     the proof to its backend.
3. **Step 3 — Desktop cross-device QR + browser-bound poll (`responseMode=post`):**
   - If the extension probe times out on a desktop browser, the RP calls its
     own `POST /challenge` endpoint, which creates:
     - a single-use `challengeId` and `nonce` (`>= 128` bits entropy) with
       short `expiresAt` (`<= 5` minutes),
     - a browser-bound `pollToken` delivered in an
       `HttpOnly; Secure; SameSite=Lax` cookie (or equivalent session-bound
       secret) attached **only** to the initiating desktop browser, and
     - a `qrUrl` encoding
       `https://xpi.cash/a?v=1&action=login&origin=...&nonce=...&issuedAt=...&expiresAt=...&state=<challengeId>&responseMode=post&callback=https://<rp-host>/api/.../verify`.
   - The desktop UI displays a QR code for `qrUrl`, starts polling
     `GET /status?challengeId=<challengeId>` (RECOMMENDED interval
     `1500`–`2000 ms`, stopping on `approved`, `expired`, or modal close), and
     also renders an **"Open Web Vase in this browser"** link (using
     `responseMode=fragment`) for users without a mobile phone handy.
   - When the user scans the QR with Dart Vase (or any compliant mobile
     wallet), the phone signs the canonical `browser-connect-auth/1` challenge
     and sends an unauthenticated HTTPS `POST` (`credentials: "omit"`) to
     `callback`. The RP backend verifies the BIP-340 signature and marks
     `challengeId` as `approved` without issuing a session cookie to the phone.
   - On the desktop browser's next `GET /status` poll, the RP backend MUST
     verify that the desktop browser presents the exact matching `pollToken`
     cookie/secret, atomically mark `challengeId` as `consumed`, and set the
     desktop browser's authenticated session cookie.
   - **Anti-session-fixation & anti-QR-phishing invariant:** Binding `GET /status`
     to the initiating browser's `HttpOnly` `pollToken` and consuming
     `challengeId` atomically ensures that an attacker who observes
     `challengeId` cannot claim the approved session, and that cross-device
     approval can only complete in the exact browser that initiated the flow.

## References

1. **[WHATWG / W3C Channel Messaging]** WHATWG, *"HTML Living Standard — §9.4 Channel messaging (`MessageChannel` / `MessagePort`)"*, `https://html.spec.whatwg.org/multipage/web-messaging.html#channel-messaging`.
2. **[agnusdei et al. 2018]** Ryan Ghods, Fabian Vogelsteller, et al., *"EIP-1193: Ethereum Provider JavaScript API"*, Ethereum Improvement Proposals, June 2018.
3. **[Chow 2017]** Andrew Chow, *"BIP 174: Partially Signed Bitcoin Transaction Format"*, Bitcoin Improvement Proposals, July 2017.
4. **[Wuille, Nick, & Ruffing 2020]** Pieter Wuille, Jonas Nick, and Tim Ruffing, *"BIP 340: Schnorr Signatures for secp256k1"*, Bitcoin Improvement Proposals, January 2020.
5. **[SLIP-0013]** SatoshiLabs, *"SLIP-0013: Authentication using deterministic hierarchy"*, SatoshiLabs Improvement Proposals, `https://github.com/satoshilabs/slips/blob/master/slip-0013.md` *(informative reference for the deterministic hardened origin derivation path)*.
6. **[CashID]** Jonathan Silverblood, *"CashID: Authentication protocol for Bitcoin Cash"*, `https://gitlab.com/cashid/protocol-specification`.
7. **[RFC 2119]** S. Bradner, *"Key words for use in RFCs to Indicate Requirement Levels"*, IETF RFC 2119, March 1997.
8. **[RFC 3339]** G. Klyne and C. Newman, *"Date and Time on the Internet: Timestamps"*, IETF RFC 3339, July 2002.
9. **[RFC 4648]** S. Josefsson, *"The Base16, Base32, and Base64 Data Encodings"*, IETF RFC 4648, October 2006.
10. **[NIP-05]** Nostr Protocol, *"NIP-05: Mapping Nostr keys to DNS-based internet identifiers"*, `https://github.com/nostr-protocol/nips/blob/master/05.md`.
11. **[NIP-07]** Nostr Protocol, *"NIP-07: `window.nostr` capability for web browsers"*, `https://github.com/nostr-protocol/nips/blob/master/07.md`.
12. **[NIP-98]** Nostr Protocol, *"NIP-98: HTTP Auth"*, `https://github.com/nostr-protocol/nips/blob/master/98.md`.
