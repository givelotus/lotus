# Vase and the Dart SDK on Lotus V2: plan

Status: working plan, 2026-11-11. Launch is 2026-12-21. Code lives on branch `vase/v2`
of the lotus repository (not pushed). This file is deliberately uncommitted.

Reference sources for every byte below:
- the daemon, `givelotus/lotusd` `phase6-legacy` at `d927da8c8c`;
- `tools/lotus-v2-compiler` (`src/transaction-runtime.ts`);
- `docs/lotus-v2/addresses.md` and `decisions/encoding-and-signatures.md`.

Where the spec and the daemon disagree, the SDK follows the daemon and the
disagreement is listed under "Decisions needed".

## 1. Recommendation on V1

**Ship V2 only.** V2 is a new chain with a new transaction format, signature
scheme, address format, hash function and Chronik API. None of the V1 code carries
over. The owner is not maintaining V1. Running both side by side would double the
signing paths, which is the riskiest code in the app, and the test surface with it.

So:
- the launch build of Vase is V2 only;
- the SDK keeps its V1 modules untouched (`lotus.dart`, `chronik.dart`) and adds V2
  as separate imports (`v2.dart`, `chronik_v2.dart`);
- the app keeps the same secure-storage keys and the same mnemonic. A user who
  upgrades keeps the seed, so V1 coins stay recoverable with a V1 build or any V1
  wallet.

**Open question for the owner:** do V1 balances carry into V2? The daemon contains a
"legacy bridge" (`src/test/data/v2_legacy_bridge.json`, PSBT schemes 1 and 2) for
spending imported V1 P2PKH/P2SH coins. If V2 genesis imports V1 UTXOs, Vase must also
spend legacy-bridge coins under its V1 keys (`m/44'/10605'/0'/{0,1}/i`). That is extra
work this plan does not include.

## 2. What changes

### Keys and derivation
- The BIP39 seed is unchanged. The BIP32 key is unchanged in form (secp256k1).
- V2 signs with **unmodified BIP340 over x-only keys**. That is not V1 Lotus Schnorr
  or ECDSA.
- **Path (proposed, needs sign-off):** `m/86'/10605'/0'/0/i` for receive and
  `m/86'/10605'/0'/1/i` for change.
  - The spec defines no V2 path.
  - Purpose 86' is BIP86's purpose for single-key x-only outputs. 10605 is Lotus's
    SLIP-44 coin type.
  - A purpose different from V1 Vase's `m/44'/10605'/0'` means the same seed's V1 and
    V2 public keys cannot be linked.
  - `docs/lotus-v2/browser-connect.md` uses `m/44'/10605'/1'/0/k` for per-origin
    personas. Frank and Vase should agree on the main account before launch, because
    one seed must show one balance in both wallets.
  - The path is the single constant `v2AccountPath` in `sdk/dart/lib/src/v2/wallet.dart`.

### Addresses
- V2 addresses are `xpi1…`, `txpi1…` and `rxpi1…`: 65 or 66 characters, a 40-bit
  checksum, no `:`.
- Vase receives at **type 1** (keyhash) addresses: `xpi1p…`.
  - The payload is `BLAKE3(xonly)`.
  - The output commits to `BranchLeaf(7a ba 20 <keyhash> 92 bb)`.
  - A spend reveals that program, with arguments `[sig64, xonly32]`.
  - This is exactly what the daemon's `getnewaddress <label> native` produces.
- Vase pays both type 0 (an explicit root) and type 1.
- Unknown types and wrong networks are rejected and never guessed.
- URIs follow the spec: `xpi:<address>?amount=<decimal XPI>`. QR codes without
  parameters use `XPI:` and the uppercase address.
  - This differs from V1 Vase, which put base units in `amount`.

### Transactions and signing
- Version 7, with a 16-byte prefix: `version u32, lock u64, nIn u16, nOut u16`.
- An input is `prev_txid, prev_index, sequence, flags=1, CS(path_index),
  Vec(witness)`. A witness is `Bytes(script), Vec(sibling), Vec(Bytes(arg))`.
- The TxID and TxHash are BLAKE3 Merkle commitments over `InputCore` (the input
  without its arguments) and the outputs, keyed by the 32-byte ChainID.
- Vase signs every input in mode 0 (FULL):
  `H_sighash(ChainID || 00 || TxID || CoinsRoot || 01 || i || branch || Leaf)`.
  - Partial modes 1 and 2 are implemented and tested in the SDK. Vase never uses
    them.
- Sizes:
  - a keyhash input is 181 bytes and an output 45;
  - a payment with one input and two outputs is 287 bytes.
- Hashes are kept in wire order. RPC and Chronik's `/tx/:txid` path print them
  reversed (`txidToRpcHex`). The spec says hashes are displayed in wire order, so
  Vase shows wire order.

### Fees, dust and maturity
- **Fee** = `ceil(feePerKb * max(size, 50*sigChecks) / 1000)`.
  - Current daemon: `feePerKb` = 1000 atoms (1 atom per byte), plus a max-fee guard
    of 10^7 atoms/kB.
  - The spec's current draft recommends 1,000,000 atoms/kB, calibrated for the
    superseded 10^9 atoms per XPI. The rescaled values for 10^6 are pending from
    the calibration lane; the SDK keeps the draft values until then.
- **Dust:**
  - the daemon mempool has no native dust rule;
  - the daemon's `MonetaryProfile` has `dust_limit = 3`;
  - the compiler defaults to 546;
  - the spec (C14c) recommends 546,000 atoms.
- The SDK takes both values as data (`V2FeePolicy`). The default is the spec's
  recommendation, which the daemon accepts. Change below dust goes to the fee.
- **Coinbase maturity** is 100 blocks.
  - Chronik has no coinbase flag; the SDK treats `creation.tx_index == 0` as a
    coinbase.

### Units
- 1 XPI = 10^6 atoms, the owner's decision. Display stays at 2 decimals.
- The single constant is `xpiDecimals = 6` in `sdk/dart/lib/src/v2/units.dart`.
  Vase's amount code reads it from there. V1 Vase already used 10^6, so Vase's
  amounts do not change.
- **RPC matches; `COIN` does not.** RPC JSON shows 1 XPI as 10^6 atoms
  (`consensus/amount.cpp`), the same as the wallet. `COIN` is still 10^8 atoms, so a
  regtest block reward of `50 * COIN` = 5,000,000,000 atoms is 5000 XPI in both Vase
  and `lotus-cli`.

### Chronik client (`sdk/dart/lib/chronik_v2.dart`)
- **Confirmed coins:** `POST /v2/branches/utxos` with the wallet's branch roots,
  256 per request. The client follows the cursor and restarts on `409 stale_cursor`.
- **Pending activity:**
  - a WebSocket `v2-branch` subscription for every watched root, which fires on both
    receives and spends;
  - then `GET /tx/:txid` (protobuf) to read the pending transaction's outputs
    (native frames) and spent outpoints.
- **Broadcast:** `POST /broadcast-tx` (protobuf). Never retried automatically.
- The existing generated protobuf types are reused. The V2 proto only adds
  `is_legacy` and `state_root`, which the old bindings keep as unknown fields.
  Regenerating needs `protoc-gen-dart`, which isn't installed here.

### Vase (`wallets/vase/vase-client`)
- `wallet/keys.dart`: derive V2 keys (10 receive, 10 change) in the existing isolate.
  Watch their branch roots.
- `wallet/wallet.dart`: build the coin set as follows.
  - Take the confirmed Chronik UTXOs.
  - Remove coins spent by pending transactions the wallet has seen.
  - Add pending outputs paying its own roots.
  - Sign and broadcast with `buildV2Payment`.
  - Nothing is reserved before Chronik accepts the broadcast, so a rejected or
    failed broadcast leaves the coins spendable.
- Receive, request and contacts use V2 addresses. Send, the scanner and the clipboard
  parse V2 URIs. Receipts show the TxID in RPC order, as `lotus-cli` and explorers
  print it.
- Contacts move to the storage key `vase_contacts_v2` and the cached balance to
  `balance_v2`. The V1 entries stay in storage untouched, so a V1 address or
  balance is never shown as V2.
- Configuration:
  - `CHRONIK_URL` and `LOTUS_NETWORK` (`mainnet`, `testnet` or `regtest`) are build
    defines.
  - **There is no public V2 Chronik**, so there is no safe default URL. A build
    without `CHRONIK_URL` shows "Balance unavailable" instead of talking to the V1
    endpoint `chronik.be.cash/xpi`.
- Amounts: 6 entry decimals, from `xpiDecimals`. Display is 2 decimals.

### vase-server
- It stores the address as an opaque string (`type = 'XPI'`), and the client never
  calls `/userinfo`. No launch change is needed.
- When registration is wired up, validate `xpi1` addresses on the server with the
  same reason strings, or keep the address opaque. That is a later item.

## 3. Order of work

1. SDK primitives, each with failing-first vectors from the daemon and the compiler:
   - BLAKE3
   - addresses, units, tagged hashes
   - transactions and TxID
   - signature messages and BIP340
   - keys, fee policy and the builder
   - a dart2js check
2. SDK Chronik V2 client, with loopback tests.
3. SDK payment URI and amount conversion.
4. Vase: units from the SDK, the V2 wallet core (keys, coins, pending tracking,
   send), then the UI address/URI/receipt changes and configuration.
5. `V2-SECURITY.md`.
6. Regtest: a lotusd built from `phase6-legacy` with Chronik.
   - Mine to a Vase receive address.
   - Mature the coinbase.
   - Vase finds it through `/v2/branches/utxos`, then signs and broadcasts a spend
     through `/broadcast-tx`.
   - Mine the spend and check the recipient and change outputs through Chronik and
     `lotus-cli`.
7. Before release (not done here): a device build of the iOS and Android secure-storage
   upgrade, with the V1→V2 seed retained, and a review of `V2-SECURITY.md`.

## 4. Chronik routes Vase needs that don't exist

All `/v2` JSON conventions apply:
- hex in wire order;
- atoms and heights as decimal strings;
- errors as `{"error":"<code>"}`;
- `snapshot` as in `/v2/status`.

`RECORD` means the existing `/v2` output record, with the additions in item 4.

1. **Pool-aware branch UTXOs** (required for a correct balance right after sending or
   receiving). Today `/v2` is confirmed-only (`pool_indexed:false`). A spend that is
   only in the mempool is invisible, so a wallet can try to double-spend its own coin.
   ```
   POST /v2/branches/utxos
   {"any_branch":["<64hex>"], "cursor":null, "page_size":100, "include_pool":true}
   → {"version":2, "confirmed_only":false, "pool_indexed":true, "snapshot":{…},
      "pool_generation":"<decimal>",
      "outputs":[{"record":RECORD, "matching_positions":[0]}],
      "cursor":null}
   ```
   - In `RECORD`, `creation` is `null` for a mempool output.
   - With `include_pool`, outputs spent by a mempool transaction are excluded.
   - `spend` stays `null` in `utxos` mode.
2. **Address route.** It is equivalent to item 1 with `root = DecodeAddress(a).BranchRoot()`.
   ```
   POST /v2/addresses/utxos
   {"addresses":["xpi1…"], "cursor":null, "page_size":100, "include_pool":true}
   → same envelope as item 1, plus "matching_addresses":["xpi1…"] per output
   ```
   - Errors: `400 invalid_address` (with the daemon reason in `"reason"`) and
     `400 wrong_network`.
3. **Branch transaction history**, confirmed and pending, newest first, for the
   activity list. The `v2_branch_history` table is already written; no HTTP route
   reads it.
   ```
   POST /v2/branches/history
   {"any_branch":["<64hex>"], "cursor":null, "page_size":50, "include_pool":true}
   → {"version":2, "snapshot":{…}, "cursor":"<hex>"|null,
      "items":[{"txid":"<64hex>", "txhash":"<64hex>",
                "location":{"block_id":"…","height":"…","tx_index":0}|null,
                "time_first_seen":"<unix seconds>",
                "received":"<atoms to the queried branches>",
                "sent":"<atoms from the queried branches>",
                "fee":"<atoms>"|null}]}
   ```
4. **`RECORD` additions:**
   - `"state_root":"<64hex>"|null`. Without it a `HAS_STATE` output cannot be rebuilt
     byte for byte, and `CoinsRoot` signing needs the exact bytes.
   - `"is_coinbase":bool`. Today the client infers it from `tx_index == 0`.
   - `"mature_height":"<decimal>"|null`, the first height at which a coinbase output
     can be spent.
5. **Policy route.** Fee, dust and units are still being calibrated. The wallet should
   read them rather than hardcode them.
   ```
   GET /v2/policy
   → {"version":2, "chain_id":"<64hex>",
      "min_fee_per_kb":"<atoms>", "bytes_per_sigcheck":50,
      "dust_limit":"<atoms>", "coinbase_maturity":100,
      "atoms_per_xpi":"1000000",
      "max_tx_inputs":256, "max_tx_outputs":256,
      "max_fee_per_kb":"<atoms>"}
   ```
6. **Pool-aware transaction by wire-order TxID.** This is optional, because `/tx/:txid`
   works today but uses reversed hex and V1-shaped protobuf.
   ```
   GET /v2/transactions/:txid
   → {"version":2, "txid":"…", "txhash":"…", "wire":"<hex>",
      "location":LOCATION|null, "time_first_seen":"<unix>",
      "inputs":[{"prev_txid":"…","prev_index":0,"coin":RECORD|null}],
      "outputs":[RECORD]}
   ```
7. **Optional JSON broadcast with structured rejection.**
   ```
   POST /v2/broadcast
   {"wire":"<hex>"}
   → {"txid":"<64hex wire order>", "txhash":"<64hex>"}
   ```
   - On rejection: `400 {"error":"mempool_rejected", "reason":"bad-txns-…"}`.

## 5. Decisions needed from the owner

1. **Derivation path:** accept `m/86'/10605'/0'/{0,1}/i`, or use `m/44'/10605'/0'`.
   The 44' path reuses V1 keys on V2 and matches `browser-connect.md`'s 44' personas.
2. **V1 support:** V2 only for the launch app (recommended). Also: do V1 balances
   carry into V2 (the legacy bridge)?
3. **Address type 1** is still marked "candidate".
   - Vase depends on it for receive addresses.
   - Freeze it before launch, or tell Vase to show the type-0 address of the same
     root. The output is identical on chain.
4. **Units in the daemon:** RPC uses 10^6, matching the wallet, but `COIN` is
   still 10^8. Decide whether `COIN` (and the subsidy written in it) moves to 10^6.
5. **Fee and dust values:** 1,000,000 atoms/kB and 546,000 atoms (spec draft),
   against the daemon's 1000 atoms/kB and no native dust rule.
6. **Chronik endpoint:** the production V2 Chronik URL, and whether it serves the
   routes in section 4.
7. **V1 contacts:** they are kept in storage but not shown. Decide whether to show
   them read-only, or to delete them in a later release.
