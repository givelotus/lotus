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
      "bip122:000000000abc0cde58ee7e919d3d4de1", // Lotus mainnet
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
| Lotus (`xpi`) | Mainnet | `bip122:000000000abc0cde58ee7e919d3d4de1` | `960da6d7e4c6f4fe0b639f08e7c344a2c654610aed4b3377149666406a0d1597` (`hrp = xpi`) |
| Lotus (`xpi`) | Testnet | `bip122:00000000080a6c9633aae9d24b9acda1` | `5f5e904cc5dfab62a8b62ee22551bca02e47a6d92d0de1f73c150e906bc3851b` (`hrp = txpi`) |
| Lotus (`xpi`) | Regtest / Devnet | `bip122:b585aa892e1c53863bcb5810074a187f` *(alias `bip122:xpi-regtest`)* | `0000000000000000000000000000000000000000000000000000000000000000` (`hrp = rxpi`) |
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
  fields: CustomerInfoField[];    // fields the merchant asks to receive off-chain
  required?: CustomerInfoField[]; // subset of `fields` that MUST be non-empty on approval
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
3. **Encrypted local storage**:
   Any locally saved customer profile MUST be stored encrypted at rest under the
   wallet's vault encryption key (never plaintext in `localStorage` or unencrypted
   extension storage).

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

On Lotus (`bip122:000000000abc0cde58ee7e919d3d4de1`,
`bip122:00000000080a6c9633aae9d24b9acda1`, `bip122:b585aa892e1c53863bcb5810074a187f`), a dApp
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
     complete-wire byte fee floor (`BigInt(predicted.wire.length)`), the token
     output dust floor (`2n * dustLimitAtoms * BigInt(tokenOutputCount)`), and
     P05's parabolic fee-burn calculation (`simulateFeeAndAdjustChange`).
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
   where `ChainID[32]` is in raw digest byte order (`960da6d7...` on mainnet,
   `5f5e904c...` on testnet, `00..00` on regtest).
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
vector. Signing uses BIP-340 with 32 zero bytes of auxiliary randomness
(`aux_rand = 00..00`) so the signature is 100% reproducible across languages:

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

### Mobile QR and deep-link transport

`wallet_authenticate` also supports mobile wallets without a browser extension
via a QR code or deep link:

```text
lotus-auth://auth/v1?origin=<urlenc>&nonce=<urlenc>&issuedAt=<urlenc>&expiresAt=<urlenc>&action=<action>&callback=<https-urlenc>[&statement=<urlenc>][&requestedChains=<csv>][&requestedFields=<csv>][&requiredFields=<csv>]
```

1. **Same-origin HTTPS callback enforcement**: The mobile wallet MUST verify
   that `callback` uses `https://` and that `new URL(callback).origin === origin`.
   Mismatched or non-HTTPS callbacks MUST be rejected before prompting the user.
2. **Response delivery**: Upon user approval, the mobile wallet derives the
   origin's BIP-340 keypair, signs `challenge_digest`, and sends an HTTPS
   `POST` to `callback` with `Content-Type: application/json` containing the
   `WalletAuthenticateResponse.result` JSON object.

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
7. **[RFC 3339]** G. Klyne and C. Newman, *"Date and Time on the Internet: Timestamps"*, IETF RFC 3339, July 2002.
8. **[NIP-05]** Nostr Protocol, *"NIP-05: Mapping Nostr keys to DNS-based internet identifiers"*, `https://github.com/nostr-protocol/nips/blob/master/05.md`.
9. **[NIP-07]** Nostr Protocol, *"NIP-07: `window.nostr` capability for web browsers"*, `https://github.com/nostr-protocol/nips/blob/master/07.md`.
10. **[NIP-98]** Nostr Protocol, *"NIP-98: HTTP Auth"*, `https://github.com/nostr-protocol/nips/blob/master/98.md`.
