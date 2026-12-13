# Multi-chain Browser Connect protocol (`browser-connect/1`)

Status: candidate browser and multi-chain wallet connection specification,
provisional through pre-launch testnet. This is an application and
wallet-bridge protocol, not a consensus change. It defines how web applications
discover and communicate with a user's browser extension or companion wallet
over a dedicated W3C `MessageChannel` (`MessagePort`), how intent-first native
Lotus transactions and contract calls integrate with
[`@lotus/compiler/transaction-runtime`](../../tools/lotus-compiler/TRANSACTION-RUNTIME.md)
(`prepareTransactionCall` / `finalizeTransactionCall`, `lotus/contract-artifact/2`,
`lotus/policy-artifact/1`) and [Lotus PSBT profile 1 (`0x4c560001`)](psbt.md),
how origin-bound personas and [application message signatures (`lotus-chain-bound-compact-ecdsa-v1`)](message-signing.md)
prevent cross-site tracking, and how the same envelope dispatches across
multi-chain CAIP-2 namespaces (`bip122:*`, `eip155:*`, `solana:*`).

In examples, `bip122:<genesis-id-prefix>` stands for a network's chain id: the first 32 hex characters of its genesis block id as the node prints it (`getblockhash 0`). The mainnet value does not exist until the mainnet genesis is mined.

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
intent fulfillment (`wallet_fulfillIntent`), and per-origin cryptographic
persona isolation (`account = 1'`).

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
    requestedChains: [
      "bip122:<genesis-id-prefix>",            // the network's chain id
      "eip155:143",                              // Monad mainnet
      "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", // Solana mainnet
    ],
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
   The wallet replies on `port2` with `handshake-ack` containing only non-identifying
   protocol support metadata (`protocol: "browser-connect/1"`, supported CAIP-2
   chain IDs, and Lotus compiler/ABI profile `'P01-P02-P03-candidate-2026-10-14'`).
   No account address, public key, UTXO, or persistent wallet UUID is returned
   during `handshake-init` / `handshake-ack`.

## CAIP-2 chain identification

Every `browser-connect/1` request carries an explicit, non-null
[CAIP-2](https://chainagnostic.org/CAIPs/caip-2) chain identifier (`caip2`).
Wallets MUST validate both the CAIP-2 identifier and the underlying consensus
chain parameters (`ChainID[32]` on Lotus, `eth_chainId` + block checkpoint on
EVM, `genesisHash` on Solana, and fork/genesis block checkpoint on Bitcoin-family
chains).

| Chain family | Network | Canonical `caip2` identifier | Lotus `ChainID[32]` / native binding |
| --- | --- | --- | --- |
| Lotus (`xpi`) | Mainnet | `bip122:` and the first 32 hex characters of the genesis block id; the genesis nonce is not chosen yet | `36df495b8bf7cd48ed5a3edc73f94ecfc83ac88aa3132d25e2728695ba424aab` (`hrp = xpi`) |
| Lotus (`xpi`) | Testnet | `bip122:5041555a85275ac0428b7aa9c65b65f7` (the first 32 hex characters of `getblockhash 0`, in digest order) | `351f977dc036298ecd5e3fd985695a29ecf5e0f8ddf8a8b41007f4b51367f806` (`hrp = txpi`) |
| Lotus (`xpi`) | Regtest | `bip122:a5333ff94c5e5c1d82649917d3f6ed5d` *(alias `bip122:xpi-regtest`)* | `244898178ea06f0573852df89bc01ad80a65953abe6450d9bdf860ec5b2a5d7a` (`hrp = rxpi`) |
| EVM (`evm`) | Monad / ETH / L2s | `eip155:<decimal_chain_id>` (e.g. `eip155:143`, `eip155:1`, `eip155:8453`) | EIP-155 `chainId` uint256 |
| Solana (`solana`) | Mainnet / Devnet / Testnet | `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` / `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` | 32-byte genesis hash |
| Bitcoin (`btc`) | Mainnet / Testnet3 / Testnet4 / Regtest | `bip122:000000000019d6689c085ae165831e93` / `bip122:000000000933ea01ad0ee984209779ba` / `bip122:00000000da84f2bafbbc53dee25a72ae` / `bip122:btc-regtest` | Genesis hash prefix |
| Bitcoin Cash (`bch`) | Mainnet / Testnet / Regtest | `bip122:000000000000000000651ef99cb9fcbe` / `bip122:00000000000e38fef93ed9582a7df438` / `bip122:bch-regtest` | Post-fork checkpoint hash prefix |
| eCash (`xec`) | Mainnet / Testnet / Regtest | `bip122:000000000000000004284c9d8b2c8ff7` / `bip122:00000000062c7f32591d883c99fc89eb` / `bip122:xec-regtest` | Post-fork checkpoint hash prefix |
| Dogecoin (`doge`) | Mainnet / Testnet | `bip122:1a91e3dace36e2be3bf030a65679fe82` / `bip122:bb0a78264637406b6360aad926284d54` | Genesis hash prefix |
| Litecoin (`ltc`) | Mainnet / Testnet | `bip122:12a765e31ffd4059bada1e25190f6e98` / `bip122:4966625a4b2851d9fdee139e56211a0d` | Genesis hash prefix |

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

export type CustomFieldType =
  | "text"
  | "handle"
  | "email"
  | "tel"
  | "url"
  | "date"
  | "boolean"
  | "select";

export type CustomFieldSpec = {
  key: string;             // ^[a-zA-Z][a-zA-Z0-9_-]{0,31}$ (unique within customFields)
  label: string;           // plain-text display label (1..48 UTF-8 chars, single-line)
  type: CustomFieldType;   // drives native control; password/secret/recovery types are FORBIDDEN
  required?: boolean;      // default false
  placeholder?: string;    // optional plain-text hint (<= 64 UTF-8 chars)
  options?: string[];      // REQUIRED iff type === "select" (1..20 plain-text items, <= 48 chars each)
  maxLength?: number;      // optional bound for text/handle/email/tel/url (1..280, default 140)
};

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
  custom?: Record<string, string | boolean>; // present iff customFields requested & approved
};

export type RequestedCustomerInfo = {
  fields?: CustomerInfoField[];     // standard auto-filled Vase profile fields
  required?: CustomerInfoField[];   // subset of `fields` that MUST be non-empty on approval
  customFields?: CustomFieldSpec[]; // optional site-defined typed fields (max 8)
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
    | LotusV2TransactionIntentPayload
    | LotusV2PsbtIntentPayload
    | EvmCallBundleIntentPayload
    | SolanaInstructionIntentPayload
    | BitcoinUtxoIntentPayload;
};

export type WalletFulfillIntentResponse = {
  protocol: "browser-connect/1";
  id: string;
  result: {
    txid: string;
    txhash?: string;                    // Lotus witness-inclusive TxHash when applicable
    rawTx: Uint8Array;                  // finalized wire transaction bytes
    broadcast: boolean;                 // true if wallet broadcast; false if merchant-broadcast
    customerInfo?: CustomerInfoPayload; // present iff requestedCustomerInfo was requested & approved
  };
};
```

### Chain-agnostic `PaymentIntentPayload` (`kind: "payment"`)

Ordinary storefronts and checkout flows do not need to construct chain-specific
transaction templates, UTXO coin proofs, or MAST covenant structures. They submit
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
   storage). Values entered for `customFields` MAY be pre-filled on repeat
   requests ONLY for the exact same canonical `origin` — wallets MUST NEVER
   auto-fill one site's custom field values into a different origin.
4. **Typed `customFields` validation & anti-phishing guardrails**:
   - At most **8** entries in `customFields`; every `key` MUST be unique and
     match `^[a-zA-Z][a-zA-Z0-9_-]{0,31}$`.
   - `type` MUST be one of `"text" | "handle" | "email" | "tel" | "url" | "date" | "boolean" | "select"`.
     Wallets MUST reject unknown types and MUST NEVER support `password`,
     `secret`, `seed`, or `recovery` input types so no site can spoof a
     credential or recovery-code prompt inside the wallet.
   - `label` (`1..48` chars), `placeholder` (`<= 64` chars), and `options`
     (`1..20` entries, `<= 48` chars each, allowed only when `type === "select"`)
     MUST be rendered as plain text (zero HTML/Markdown).
   - At least one of `fields` (non-empty) or `customFields` (non-empty) MUST be
     present when `requestedCustomerInfo` is supplied.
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

### Lotus native integration with `@lotus/compiler/transaction-runtime` and `psbt.md`

On Lotus (any of the Lotus identifiers in the table of
[CAIP-2 chain identification](#caip-2-chain-identification)), a dApp
submits either a structured **Partial `TransactionIntent`** compatible with
`@lotus/compiler/transaction-runtime` (`prepareTransactionCall` /
`finalizeTransactionCall`) or a binary **[Lotus PSBT Profile 1 (`0x4c560001`)](psbt.md)**
document (`Uint8Array`).

#### Mode A: Partial `TransactionIntent` with symbolic wallet slots

When interacting with compiled Lotus contracts (`lotus/contract-artifact/2`)
and policies (`lotus/policy-artifact/1`), the dApp knows the protocol
outpoints (e.g., an AMM pool UTXO, vault singleton, or orderbook covenant) and
the required contract outputs, but does **not** know the user's funding UTXOs
or destination policy. The dApp supplies a `LotusV2TransactionIntentPayload`:

```ts
export type WalletPolicyPlaceholder =
  | "$WALLET_FRESH_RECEIVE_POLICY"
  | "$WALLET_PERSONA_POLICY";

export type IntentAssetOutput = {
  flags: 0 | 1 | 2 | 3 | 4 | 5; // 0=native, 1=token, 2=native burn, 3=token burn, 4=native HAS_STATE, 5=token HAS_STATE
  value: bigint;        // u64 atoms (1 XPI = 10^6 atoms) or token units
  tokenId?: string;     // 32-byte hex for flags 1, 3, or 5
  stateRoot?: string;   // nonzero 32-byte hex required iff flags is 4 or 5 (HAS_STATE); forbidden for flags 0..3
  branches: string[] | WalletPolicyPlaceholder;
  paths: number[][] | WalletPolicyPlaceholder;
  policyArtifact?: PolicyArtifactV1; // optional companion lotus/policy-artifact/1
};

export type IntentSpendInput = {
  kind: "spend";
  prevTxid: string;
  prevIndex: number;
  sequence: number;
  coin: AssetOutput;          // resolved CoinOutput
  rawCoinBytes?: Uint8Array;  // full sparse_state EncodeCoin bytes (with 34-byte suffix)
  coinProof?: Uint8Array;     // sparse_state Present CoinProof against UTXO_ROOT
  pathIndex: number;
  witnesses: {
    artifact: ContractArtifact; // schema: 'lotus/contract-artifact/2'
    methodName: string;
    args: Record<string, Uint8Array | bigint | boolean | null | "$WALLET_PUBKEY" | "$WALLET_SIG">;
  }[];
};

export type IntentMintInput = {
  kind: "mint";
  artifact: ContractArtifact; // schema: 'lotus/contract-artifact/2', kind: 'token'
  methodName: string;
  args: Record<string, Uint8Array | bigint | boolean | null | "$WALLET_PUBKEY" | "$WALLET_SIG">;
};

export type WalletFundingRequirement = {
  kind: "$WALLET_FUNDING_INPUTS";
  nativeAtomsRequired?: bigint;         // optional hint; wallet recomputes exact deficit + fee
  tokenAmountsRequired?: Record<string, bigint>; // tokenId (32-byte hex) -> required u128 amount
};

export type LotusV2TransactionIntentPayload = {
  kind: "lotus-transaction-intent";
  profile: "P01-P02-P03-candidate-2026-10-14";
  chainId: string;          // 32-byte raw digest order hex
  utxoRoot?: Uint8Array;    // 32-byte header state commitment for COIN_PROOF verification
  lock?: bigint;            // u64 P01 lock encoding
  dustLimitAtoms: bigint;
  /** Optional plain-English signing summary and canonical std template ID (e.g. "std/defi/amm-pool-v2"). */
  actionSummary?: string;
  templateId?: string;
  inputs: (IntentSpendInput | IntentMintInput | WalletFundingRequirement)[];
  outputs: (IntentAssetOutput | { kind: "$WALLET_CHANGE_OUTPUT" })[];
};
```

#### Mode B: Binary Lotus PSBT Profile 1 (`0x4c560001`)

For partially signed multiparty workflows or hardware-wallet interchange
defined in [`psbt.md`](psbt.md), the dApp supplies a binary PSBT container
directly as a `Uint8Array`:

```ts
export type LotusV2PsbtIntentPayload = {
  kind: "lotus-psbt";
  psbtBytes: Uint8Array; // Magic 70736274ff, global VERSION 0100564c (0x4c560001), proprietary "lotus-v2"
  contractArtifacts?: ContractArtifact[]; // optional schema-2 artifacts for human-readable method/arg decoding
  policyArtifacts?: PolicyArtifactV1[];   // optional schema-1 policy artifacts for multi-branch verification
};
```

#### Wallet enclave verification and completion pipeline (7 steps)

When the wallet enclave receives a `LotusV2TransactionIntentPayload` or
`LotusV2PsbtIntentPayload`, it MUST execute the following deterministic pipeline
before rendering the user approval prompt:

1. **Chain identity verification**:
   Verify `caip2` and the 32-byte `chainId` (`CHAIN_ID` global proprietary key
   `01` in PSBT) against the wallet's active local chain configuration. Reject
   immediately on mismatch.
2. **Sparse-state coin authentication (`COIN` + `COIN_PROOF`)**:
   For every application-supplied `SpendInput` (or PSBT input record), verify
   the full canonical `Coin-v2` bytes (`prev_txid:32 || prev_index:u32 || Bytes(CoinOutput) || creation_height:u64 || creation_parent_mtp:u64 || coinbase:u8 || encoding_version:u8 (=2) || fee_per_output:u64 || expiration_height:u64`)
   and verify its `COIN_PROOF` (`bitmap:32 || CS(sibling_count) || sibling:32*`)
   against the wallet's independently obtained `UTXO_ROOT` / validated chain
   header commitment, as required by [`psbt.md`](psbt.md#coin-authentication-and-signing).
   Never trust an attacker-supplied `UTXO_ROOT` without header/chainstate
   validation.
3. **Contract and policy artifact verification (`lotus/contract-artifact/2` & `lotus/policy-artifact/1`)**:
   Run `assertContractArtifact(artifact)` from `@lotus/compiler/call-runtime`
   on every supplied contract artifact. Recompute `methodRoot(m.scriptHex, m.proof)`,
   verify `sorted-leaves-largest-power-split-v1` tree construction, verify that
   each witness method's root matches `coin.branches[coin.paths[pathIndex][w]]`,
   and verify any companion `lotus/policy-artifact/1` branch-and-path lowering
   (`Vec(h32)||Vec(Vec(CS(index)))`). Unsupported bytecode without a verified
   policy or explicit user override MUST fail closed.
4. **Private wallet input selection and fresh policy substitution**:
   - Replace every `$WALLET_FRESH_RECEIVE_POLICY` placeholder with a freshly
     derived, unlinked single-key Type-1 policy (`DUP BLAKE3 PUSH32(keyhash) EQUALVERIFY CHECKSIG`,
     `flags = 0 | 1`, `branches = [BranchLeaf(program)]`, `paths = [[0]]`; see
     [`addresses.md`](addresses.md#type-1-x-only-keyhash-template-candidate)).
   - Replace `$WALLET_PERSONA_POLICY` (and any `$WALLET_PUBKEY` / `$WALLET_SIG`
     witness placeholders) with the x-only public key and policy bound to the
     origin's isolated `account = 1'` Persona (`Persona(origin, xpi)`).
   - Select uncorrelated wallet UTXOs (`planUtxoPersonaJitInputSelection`) to
     satisfy the transaction's native XPI deficit, token input deficits, the
     token burn of its token outputs, and the relay fee at the node's
     published rate (P05; `simulateFeeAndAdjustChange`).
   - Append fresh change output(s) (`$WALLET_CHANGE_OUTPUT`) locked to newly
     derived wallet change policies.
5. **Transaction planning (`prepareTransactionCall`)**:
   Construct the complete `TransactionIntent` and execute
   `prepareTransactionCall(completeIntent)` from
   `@lotus/compiler/transaction-runtime` (or `PrepareSigningContextChecked`
   for PSBT Profile 1). This validates canonical framing, duplicate outpoints,
   checked `u128` per-asset sums, `int128` mint deltas, and produces the
   immutable `TransactionPlan` containing `txid`, `unsignedWire`,
   `projectedFullBytes`, `feeAtoms`, `minimumFeeAtoms`, `tokenDeltas`,
   `tokenBurns`, and `FullSignatureRequest[]`.
6. **Human-readable intent approval UI**:
   Present the verified `TransactionPlan` in the wallet's trusted UI (Chrome
   Side Panel, Firefox Sidebar, Safari extension sheet, or PWA modal):
   - **Native XPI formatting**: Display native XPI amounts and net balance
     changes formatted to **2 decimal places (`1.00 XPI`, like dollars and cents)**
     by default, hiding the lower 4 sub-cent decimal places (`0.00_0000`) while
     exposing exact 6-decimal atom counts (`1 XPI = 10^6 atoms`, e.g. `feeAtoms = 420 atoms = 0.000420 XPI`)
     in the expandable detail/hardware-wallet inspection view (per [`script-abi.md`](script-abi.md#signing-and-addresses)).
   - **Asset deltas, mints, and burns**: Display per-token net user debits/credits,
     positive `tokenDeltas` (minting), and `tokenBurns` (implicit input-minus-output
     burns plus explicit `flags = 2 | 3` burn outputs).
   - **Contract and method provenance**: Display the verified `artifact.contract`
     name, `methodName`, decoded typed arguments, and signing mode (`mode = 0`
     full transaction vs `mode = 1 | 2` partial sighash with explicit warning).
7. **BIP-340 Schnorr signing, finalization (`finalizeTransactionCall`), and branch verification**:
   Upon user approval, sign each `FullSignatureRequest.digest` belonging to the
   wallet's keys using native BIP-340 Schnorr (`scheme = 0`, 64 bytes for
   `mode = 0`, or 64 bytes + 1 mode byte for `mode = 1 | 2` in PSBT Profile 1).
   Execute `finalizeTransactionCall(plan, signatures)` to produce
   `{ wire, txid, txhash }`, run local VM branch verification over all spent
   inputs and mints, and either broadcast `wire` via the configured relay/node
   or return `{ txid, txhash, wire }` over the `MessagePort`.

### Multi-chain `wallet_fulfillIntent` dispatch across EVM, Solana, and Bitcoin-family chains

The same `wallet_fulfillIntent` method dispatches by `caip2` prefix across all
other supported chain families:

| `caip2` namespace | Intent payload kind | Enclave completion and anti-correlation mechanics |
| --- | --- | --- |
| `eip155:<chainId>` (EVM: Monad, Ethereum, Base, Arbitrum, Polygon, BNB, Hyperliquid, Tempo) | `evm-call-bundle`: `{ calls: { to, data, value }[], requiredTokens?: { token, amount }[] }` | Derives the origin's isolated `account = 1'` Persona EOA (`m/44'/60'/1'/0/k`). Computes $\Delta_{\text{shortfall}} = \max(0, V_{\text{tx}} + G_{\text{dapp}} \cdot F_{\max} - B_{\text{persona}})$. If $\Delta_{\text{shortfall}} > 0$, executes a Just-In-Time (JIT) Stamp Pool sweep (`executeDappJitSweepAndSignTx`) into the Persona EOA, prepends exact-amount ERC-20 `approve` calls (never unlimited `MAX_UINT256`), simulates net balance changes, signs EIP-1559 (Type 2), and broadcasts. |
| `solana:<genesisPrefix>` (Solana Mainnet, Devnet, Testnet) | `solana-instruction-intent`: `{ instructions: IntentInstruction[], lookupTables?: string[] }` with `$WALLET_FEE_PAYER` / `$WALLET_FRESH_RECEIVE` slots | Resolves the origin's `account = 1'` SLIP-0010 Ed25519 Persona (`m/44'/501'/1'/k'`) and Associated Token Accounts (ATAs). Fetches a fresh `recentBlockhash` and attaches `ComputeBudgetProgram` priority fees **at the moment of user approval** (eliminating Solana's 60-second pre-built transaction expiration bug), signs with Ed25519, and broadcasts. |
| `bip122:<genesisOrForkPrefix>` (Bitcoin, BCH, eCash, Dogecoin, Litecoin) | `bitcoin-utxo-intent`: declarative `{ outputs: { addressOrScript, valueSats }[] }` or BIP-174 PSBT (`0x70736274ff` with `PSBT_GLOBAL_UNSIGNED_TX`) | Verifies that a Bitcoin PSBT does not mix native Lotus `0x4c560001` global version keys (`psbt.md`). Uses `planUtxoPersonaJitInputSelection` to fund from the origin's `account = 1'` Persona UTXOs or a 1-hop JIT funding output so the dApp never links the user's primary UTXO cluster, signs via `@frank/nakamoto` (secp256k1 ECDSA or BIP-340 Taproot Schnorr), finalizes, and returns `{ txid, psbtBytes, rawTxHex }`. |

## Core primitive 2: `wallet_requestSession` and `wallet_signMessage` (origin-bound personas and scoped session keys)

When a web application genuinely requires a persistent session identity,
off-chain authentication, or high-frequency micro-actions (such as social
stamps, games, or orderbook cancellations), it invokes `wallet_requestSession`
or `wallet_signMessage` over the `MessagePort`.

### Cryptographic per-origin persona isolation (`account = 1'`)

To prevent cross-site address correlation across all 7 chain families:

1. **Dedicated HD account branch (`account = 1'`)**:
   Primary holdings and privacy/stamp pools reside at `account = 0'` and are
   **never** exposed to any browser origin. All dApp personas are derived under
   `account = 1'` (using SLIP-0044 coin type `10605'` `m/44'/10605'/1'/0/k` for native Lotus `xpi`, and `899'` `m/44'/899'/1'/0/k` for eCash `xec` / legacy compatibility,
   `m/44'/60'/1'/0/k` for EVM, `m/44'/501'/1'/k'` for Solana, `m/84'/0'/1'/0/k`
   and `m/86'/0'/1'/0/k` for Bitcoin SegWit/Taproot, `m/44'/145'/1'/0/k` for
   BCH, `m/44'/3'/1'/0/k` for Dogecoin, and `m/84'/2'/1'/0/k` for Litecoin).
2. **Default `'per-origin-burner'` mode**:
   Each origin `https://app-a.example` vs `https://app-b.example` is assigned a
   cryptographically distinct Persona index $k \ge 1$:
   $$\text{Persona}(\text{origin}, \text{caip2}) \neq \text{Persona}(\text{origin}', \text{caip2}) \quad \text{for } \text{origin} \neq \text{origin}'$$
   Two websites cannot correlate a user by comparing returned `xpi1p...`,
   `0x...`, `bc1q...`, or Solana base58 addresses.

### Lotus application message signing (`lotus-chain-bound-compact-ecdsa-v1`)

When a web application requests `wallet_signMessage` on a Lotus chain (`xpi`,
`txpi`, `rxpi`), the wallet uses the exact scheme defined in
[`message-signing.md`](message-signing.md) and [`addresses.md`](addresses.md):

1. **Mandatory origin and nonce binding for web sessions**:
   To prevent a malicious website from tricking a user into signing an off-chain
   challenge belonging to another origin, the wallet enforces or prepends canonical
   origin framing in the UTF-8 `message` body unless the user explicitly unlocks
   raw-text signing in an advanced warning flow:
   ```text
   <domain> wants you to sign in with your Lotus account:
   <xpi1p...>

   Origin: <https://origin>
   Chain ID: <caip2>
   Nonce: <nonce>
   Issued At: <ISO-8601 timestamp>
   ```
   The wallet verifies that `Origin:` matches the browser-verified
   `window.location.origin` attached by the isolated content script.
2. **Exact chain-bound digest (`message-signing.md`)**:
   ```text
   preimage = CompactSize(22) || UTF8("Lotus Signed Message:\n")
              || 0x01 || ChainID[32]
              || CompactSize(len(message)) || message
   digest = SHA256(SHA256(preimage))
   ```
   where `ChainID[32]` is in raw digest byte order (`36df495b...` on mainnet,
   `351f977d...` on testnet, `24489817...` on regtest).
3. **65-byte recoverable compact ECDSA signature and Type-1 address check**:
   The wallet signs `digest` using deterministic RFC 6979 low-$S$ secp256k1
   recoverable ECDSA (`ECDSA+Recovery  ` 16-byte personalization) with native
   Type-1 header byte `header = 27 + recovery_id + 4` (`31..34`), returning
   both the 65-byte `Uint8Array` and canonical padded RFC 4648 Base64 string.
   Verifiers recover the secp256k1 public key, extract its 32-byte big-endian
   x-coordinate, and check `BLAKE3(xonly_public_key) == address.payload`
   against the origin's Type-1 `xpi1p...` persona address.

### Scoped session keys and bounded micro-budgets

To eliminate repetitive popup fatigue for high-frequency dApp actions (such as
1-cent `0.01 XPI` micro-stamps, forum upvotes, or game moves):

1. The web application generates a non-extractable WebCrypto or in-memory
   ephemeral secp256k1 x-only keypair (`sessionPublicKey: Uint8Array` of length
   32) inside the browser tab and passes it in `wallet_requestSession`:
   ```ts
   export type WalletRequestSessionParams = {
     caip2: string;
     personaMode?: "per-origin-burner" | "selected-persona";
     sessionKey?: {
       sessionPublicKey: Uint8Array; // 32-byte BIP-340 x-only pubkey (or Ed25519/secp256k1 per chain)
       maxSpendAtoms: bigint;        // e.g. 5_000_000n = 5.00 XPI
       expiresAtUnix: number;        // bounded session TTL
       allowedContractRoots?: string[]; // optional whitelist of 32-byte branch roots
     };
   };
   ```
2. Upon a **single user approval**, the wallet either:
   - Funds a dedicated session UTXO locked to a 2-path policy (`branches = [OwnerPersonaRoot, SessionKeyRoot]`, `paths = [[0], [1]]`) containing at most `maxSpendAtoms`, or
   - Enforces the `maxSpendAtoms` and `expiresAtUnix` allowance inside the background enclave for silent `wallet_fulfillIntent` calls authenticated by `sessionPublicKey`.
3. If the web page is compromised, the maximum value at risk is strictly bounded
   by the session UTXO's `maxSpendAtoms` (e.g., `5.00 XPI`), while the user's
   primary `account = 0'` vault and other origin personas remain unreachable.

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
| **`session`** | `wallet_requestSession`, `wallet_signMessage` | Grants an origin-isolated `account = 1'` persona address (and optional bounded micro-budget session key) for a specific CAIP-2 chain. |
| **`payment`** | `wallet_fulfillIntent` | Executes a single user-approved payment, token transfer, or contract call without revealing unrelated addresses or UTXO inventory. |

Normative least-privilege rules for `wallet_authenticate`:
1. **Identity-only by default**: `wallet_authenticate` MUST succeed as a pure
   identity flow without requiring a prior `wallet_requestSession`, without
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
  single Codex32 or BIP-39 recovery seed.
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
  requestedChains?: string[]; // optional CAIP-2 chains if site also wants linked payout/persona address(es)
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
    chainAddresses?: Record<string, string>; // caip2 -> origin-isolated persona address, iff requestedChains approved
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
   approval prompt; `chainAddresses` MUST use `account = 1'` origin-isolated
   personas, and `customerInfo` follows the same off-chain privacy invariants as
   `wallet_fulfillIntent`.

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
  desktop devices, and full wallet recovery from a Codex32 or BIP-39 seed.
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
   scoped `wallet_requestSession` keys or grants for that origin. The next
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

#### Vector 2: 32-byte `root32` master seed (Codex32 / cross-wallet parity)

Wallets deriving from a 32-byte raw master seed (`root32`, e.g. Codex32) MUST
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
| `customFields` | Base64url-encoded JSON array of `CustomFieldSpec` (max 8 entries) | 2048 | OPTIONAL | OPTIONAL | OPTIONAL | Site-defined typed off-chain fields (no `password`/`secret` types); returned under `customerInfo.custom`. |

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
| `customFields` | Base64url-encoded JSON array of `CustomFieldSpec` (max 8 entries) | 2048 | OPTIONAL | Site-defined typed off-chain checkout fields returned under `customerInfo.custom`. |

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
   https://wallet.lotus.net/auth?v=1&action=payout&origin=https%3A%2F%2Fpool.example.org&chainId=bip122%3Aa5333ff94c5e5c1d82649917d3f6ed5d&destinationKind=address&expiresAt=2026-12-08T00%3A05%3A00Z&callback=https%3A%2F%2Fpool.example.org%2Fpayouts&responseMode=fragment&state=st_payout_0123456789abcdef0123456789abcdef
   ```
2. **Wallet-approved fragment bounce-back to `callback`:**
   ```text
   https://pool.example.org/payouts#state=st_payout_0123456789abcdef0123456789abcdef&status=ok&result=eyJhY3Rpb24iOiJwYXlvdXQiLCJvcmlnaW4iOiJodHRwczovL3Bvb2wuZXhhbXBsZS5vcmciLCJjaGFpbklkIjoiYmlwMTIyOmE1MzMzZmY5NGM1ZTVjMWQ4MjY0OTkxN2QzZjZlZDVkIiwiZGVzdGluYXRpb25LaW5kIjoiYWRkcmVzcyIsInJlY2VpdmVBZGRyZXNzIjoicnhwaTFxcXFxc3lxY3lxNXJxd3pxZnBnOXNjcmd3cHVncHp5c256czIzdjljY3J5ZHBrOHFhcmMwczVucHRzNjN2In0
   ```
3. **Decoded `result` JSON:**
   ```json
   {
     "action": "payout",
     "origin": "https://pool.example.org",
     "chainId": "bip122:a5333ff94c5e5c1d82649917d3f6ed5d",
     "destinationKind": "address",
     "receiveAddress": "rxpi1qqqqsyqcyq5rqwzqfpg9scrgwpugpzysnzs23v9ccrydpk8qarc0s5npts63v"
   }
   ```

#### Example C: Payment request (`/send`, Universal Link -> fragment return with `txid`)

1. **Universal Link request (merchant checkout for `25 XPI`; the vector is for regtest):**
   ```text
   https://wallet.lotus.net/send?to=rxpi1qqqqsyqcyq5rqwzqfpg9scrgwpugpzysnzs23v9ccrydpk8qarc0s5npts63v&amount=25&chainId=bip122%3Aa5333ff94c5e5c1d82649917d3f6ed5d&origin=https%3A%2F%2Fshop.example.org&callback=https%3A%2F%2Fshop.example.org%2Fcheckout%2Freceipt&responseMode=fragment&broadcast=true&intentId=inv_20261208_0042&expiresAt=2026-12-08T00%3A05%3A00Z&state=st_pay_fedcba9876543210fedcba9876543210
   ```
2. **Wallet-approved fragment bounce-back to `callback`:**
   ```text
   https://shop.example.org/checkout/receipt#state=st_pay_fedcba9876543210fedcba9876543210&status=ok&result=eyJpbnRlbnRJZCI6Imludl8yMDI2MTIwOF8wMDQyIiwiY2hhaW5JZCI6ImJpcDEyMjphNTMzM2ZmOTRjNWU1YzFkODI2NDk5MTdkM2Y2ZWQ1ZCIsImJyb2FkY2FzdCI6dHJ1ZSwidHhpZCI6ImExYjJjM2Q0ZTVmNjA3MTgyOTNhNGI1YzZkN2U4ZjkwYTFiMmMzZDRlNWY2MDcxODI5M2E0YjVjNmQ3ZThmOTAifQ
   ```
3. **Decoded `result` JSON:**
   ```json
   {
     "intentId": "inv_20261208_0042",
     "chainId": "bip122:a5333ff94c5e5c1d82649917d3f6ed5d",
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

## Legacy compatibility shims

While native Lotus and privacy-first multi-chain applications communicate
directly over `browser-connect/1` `MessagePort` channels, browser wallets MUST
remain compatible with existing EVM, Solana, Bitcoin, eCash, and Nostr websites.
A compliant wallet architecture layers thin in-page compatibility shims on top of
the exact same internal router and per-origin persona engine:

| Legacy ecosystem surface | In-page shim behavior | Internal mapping to `browser-connect/1` enclave |
| --- | --- | --- |
| **EVM (`EIP-6963` + `EIP-1193`)** | Announces `rdns: 'mx.signet.frank'` with a **per-page-load ephemeral `crypto.randomUUID()`** (never a static trackable UUID) when allowed by `DappTrackabilityPolicy`. | Maps `eth_requestAccounts` to `wallet_requestSession` (`account = 1'` per-origin burner EOA) and `eth_sendTransaction` to `wallet_fulfillIntent` with automatic JIT Stamp Pool sweeps (`executeDappJitSweepAndSignTx`). |
| **Solana (`@wallet-standard`)** | Registers `standard:connect`, `standard:disconnect`, `solana:signIn` (SIWS), `solana:signMessage`, `solana:signTransaction`, and `solana:signAndSendTransaction`. | Maps `solana:signIn` and `standard:connect` to `account = 1'` per-origin SLIP-0010 Ed25519 personas (`m/44'/501'/1'/k'`). |
| **Bitcoin (`WBIP004` / `sats-connect` + `window.unisat`)** | Exposes `BitcoinProvider` and `window.unisat` shims for `getAccounts`, `signMessage` (ECDSA & BIP-322), and `signPsbt` / `signPsbts`. | Maps each origin to isolated `m/84'/0'/1'/0/k` (`p2wpkh`) and `m/86'/0'/1'/0/k` (`p2tr`) personas, using `planUtxoPersonaJitInputSelection` and `@frank/nakamoto` BIP-174 PSBT signing. |
| **eCash (`Cashtab` `FROM_PAGE` / `FROM_CASHTAB`)** | Listens for `window.postMessage` `{ type: 'FROM_PAGE', text: 'Cashtab' }` requests. | Maps `addressRequest` and `txInfo` to `account = 1'` `ecash:q...` per-origin personas (`m/44'/899'/1'/0/k`) and uncorrelated UTXO selection. |
| **BCH / Doge / Litecoin (`bch_*`, `doge_*`, `ltc_*`)** | Exposes per-family RPC methods over the in-page bridge. | Maps to `m/44'/145'/1'/0/k`, `m/44'/3'/1'/0/k`, and `m/84'/2'/1'/0/k` per-origin personas with anti-cluster UTXO selection. |
| **Nostr (`NIP-07` `window.nostr` + `NIP-05` / `NIP-98`)** | Opt-in `window.nostr` shim (`getPublicKey`, `signEvent`) for NIP-98 HTTP Auth and NIP-42 relay auth; disabled by default in stealth mode. | Defaults to the origin-isolated BIP-340 keypair (`m / 13' / a' / b' / c' / d'`); shared portable Nostr keypair is strictly opt-in. |

### Backwards-compatible Nostr identity & login interoperability (NIP-05, NIP-07, NIP-98)

Because `wallet_authenticate` uses 32-byte BIP-340 x-only secp256k1 public keys
and BIP-340 Schnorr signatures, wallets can interoperate cleanly with existing
Nostr identity and HTTP authentication ecosystems without weakening
`browser-connect/1`'s anti-tracking guarantees:

1. **NIP-05 identifier resolution (`/.well-known/nostr.json`)**:
   [NIP-05](#references) maps human-readable internet identifiers
   (`name@domain`) to a 32-byte hex BIP-340 `pubkey` and optional relay URLs
   via a read-only HTTPS `GET` to `https://<domain>/.well-known/nostr.json?name=<name>`.
   NIP-05 resolution is strictly read-only and out-of-band: it does **not**
   inject any global into web pages and does **not** expose any wallet address,
   UTXO, or key material to visited origins.
2. **NIP-07 browser signer shim (`window.nostr`) for NIP-98 HTTP Auth and NIP-42 relay auth**:
   Existing web apps that authenticate users with [NIP-07](#references)
   (`window.nostr.getPublicKey()` and `window.nostr.signEvent()` — e.g., to sign
   [NIP-98](#references) `kind: 27235` HTTP Auth headers or NIP-42 relay
   challenges) MAY be supported via a thin compatibility shim subject to four
   mandatory privacy invariants:
   - **Opt-in only**: `window.nostr` MUST be an opt-in compatibility shim and
     MUST NOT be injected on arbitrary origins when the wallet is in `stealth`
     or `connected-only` mode.
   - **Zero passive disclosure**: The shim MUST NOT silently expose any public
     key or wallet address on page load.
   - **Explicit per-origin permission**: Both `getPublicKey()` and
     `signEvent()` MUST be gated behind explicit per-origin user permission
     (displaying the exact event `kind`, target URL/relay, and origin).
   - **Origin-isolated keypair by default**: The shim SHOULD default to the
     origin-isolated BIP-340 keypair (`m / 13' / a' / b' / c' / d'`) so
     unrelated Nostr-login websites cannot correlate the user across origins. A
     shared portable Nostr keypair (for cross-client Nostr social portability)
     MUST ONLY be exposed when the user explicitly opts in for that origin.

---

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
