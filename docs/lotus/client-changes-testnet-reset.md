# Client changes for the testnet reset

Status: working list for the teams that build against the node: the explorer, the TypeScript, Rust, Python and Dart SDKs, the Vase wallet, Chronik clients, mining pool software and the services that run on top of them. Mainnet's genesis block is timed 2026-12-21T20:50:00Z. Every item says what changed, the old and the new value, where the node defines it, and how to check a client against it.

The node described here is `givelotus/lotusd` at `staging/testnet-reset`, commit `0d62c87770`, plus four unmerged node branches whose client-visible items are included below and explicitly marked **pending merge** (`feat/snowstorm-estimate-gate`, `feat/ready-made-templates-2`, `fix/chronik-mint-and-mempool`, and `feat/testnet-validation-metrics`). Every "Node" line names a file, symbol, and commit verified in the node source. The page was first written against `c13ccc317b`, updated through `44e9532708`, and now includes what `staging/testnet-reset` gained through `0d62c87770`: automatic rebuild of older coin tree stores (12.3), the `NODE_NETWORK_SIZE` service bit and `netsize` gossip (3.9), native-only block and transaction totals (1.4), fee vectors schema 10 on the node with schema 11 on `docs/testnet-reset` pending node re-pin (5.6), Chronik's fee quote `block_id` (11.1), Chronik serving coinbases and transactions as mined with the `-chronikreindex` requirement (11.9), and Snowstorm small-network polling with a testnet sample size of 15 (13.7). What is still outside `0d62c87770` is listed in section 0.1 and section 14.

The rules themselves are in the specification ([consensus](consensus.md), [P05](decisions/resources-and-parameters.md) for cost and fees, [P02](decisions/commitments-and-state.md) for state, [P04](decisions/header-and-mining.md), [P06](decisions/issuance-and-time.md), [peering](peering.md)). This page does not restate them; it lists what a client has to do about them.

## 0. Read this first

### 0.1 What is still going to change before the reset

These are not yet merged into `staging/testnet-reset` (`0d62c87770`). Keep the values they touch in one replaceable place, or read them from the node.

1. **The mainnet genesis nonce.** `MAINNET_GENESIS_NONCE` is 0 and `MAINNET_GENESIS_ID` is empty in `src/kernel/chainparams.cpp`. The nonce is found last, after everything the block commits to is final. Until then the node refuses to start on mainnet ("Lotus mainnet has not launched, so this node does not start on it. Not yet set: the genesis block's nonce and id.", `test/functional/feature_network_startup.py`).
2. **Four unmerged node branches (marked "pending merge" in this document):**
   - `feat/snowstorm-estimate-gate` (`565acf9169`): Snowstorm estimate gate below sample size and 3-round unanimity for 1 to 6 peers (13.7).
   - `feat/ready-made-templates-2` (`da6e347ff6`): mining templates built on the frozen overlay one behind the newest, shared `getblocktemplate` / `getrawunsolvedblock` cache, and removal of `-snowstormtemplatelagms` (8.9, section 10).
   - `fix/chronik-mint-and-mempool` (`6c8d41b955`): `TxInput.is_mint = 12`, `/script/branch` and `/script/asset` HTTP and batch routes with unconfirmed view, token coins separated from native `sats`, and Chronik core schema 13 → 14 requiring `-chronikreindex` (11.3, 11.7, 11.10).
   - `feat/testnet-validation-metrics` (`0bf4ba8e92`): netsize, Snowstorm, and sealed-header block rebuild metrics plus `getnetworksizeinfo` and `getsnowstorminfo` fields (9.6).
3. **Node re-pin to fee vectors schema 11.** `docs/testnet-reset` already carries schema `lotus/fee-vectors/11` (SHA-256 `82b149b67bbfb0ea70def8eb7c5071164c31707dc6c00d0e5d64424092cfc421`, commits `a92be07244` and `0f8f3c1cb9`); `staging/testnet-reset` (`0d62c87770`) is still on schema 10 (`30f09b28ad`, SHA-256 `7e8385706303e30aa5d37f0d8ac8ba9473f839d2856e48ac429c8a8a41426bb3`) until the node re-pin merges (5.6).

No longer on this list, because they are in `0d62c87770`: rebuilding an older coin tree store by itself (`fd51477e47`, 12.3), hashes in digest order (0.6), coinbase coins one block later (0.7), the deletion of the development rule set (2.5), the pool's hold for the real-time target (8.8), the hash labels, chain ids and names without a version (0.5), the prefix-compressed coin tree with batched writes (12.3), `CHECKMULTISIG` (4.5), the pool that keeps unpaid shares (8.7), the node wallet's version 7 sends and native defaults (9.5) and the named rule for the largest transaction (4.3).

What a client must therefore read from the node, or hold in one place that a release can replace:

| Value | Where a client reads it |
| --- | --- |
| Genesis hash of each network | RPC `getblockhash 0`; Chronik `/status` `binding.genesis` |
| Chain id of each network | RPC `getblocktemplate` `chainid`; Chronik `/status` `binding.chain_id` |
| Hash tag strings | no interface reports them: one table in the client, as in `src/lotus_v2/tagged_hash.cpp` and [P02](decisions/commitments-and-state.md). They are final in form: `Lotus/<name>` (0.5) |
| State roots, history roots, block hashes, transaction ids in fixtures | regenerate from the node or from the shared vectors: every one changed with the labels (0.5) |
| Any regtest fixture (genesis header, coinbase amounts, fees, recorded blocks) | regenerate: regtest has a new genesis block and runs the launch rules (2.5) |
| The shared vector files (`fee_vectors.json`, `header_history_vectors.json`, `block_size_vectors.json`) | take the copy that ships with the node build under test; a vector that holds a hash was regenerated with the labels (0.5) |

Values a client can build on now, on testnet and regtest alike: every wire layout, field number, RPC field name and type on this page, the fee and cost arithmetic, the dust limit rule, the expiry rule, the address format, network magic and ports.

### 0.2 What the node has at `0d62c87770`

Items not marked **pending merge** are in `staging/testnet-reset` at `0d62c87770`:

- one XPI of 1,000,000 atoms, single amounts up to `2^62`, and sums of amounts reported exactly as strings, counting native atoms only (section 1);
- the new genesis blocks, the chain ids computed from the network names, native addresses, the fund address (section 2);
- hash labels, RPC and Chronik values, the WebSocket subprotocol token and reject reasons that name no version (0.5);
- the 28-byte message header with a 64-bit length, the 2 MiB rule for unsolicited messages, the framed block format with a u32 transaction count of at most 33,554,432, the block size limit of four times the median, 64-bit positions, and the `NODE_NETWORK_SIZE` service bit with `netsize` gossip (section 3);
- version 7 transactions only on mainnet and testnet, the expired spend, a largest transaction of 33,554,432 bytes, `CHECKMULTISIG` (opcode `c4`), and output bounds of 4 branches, 6 paths, 227 bytes (section 4);
- transaction cost without the size surcharge, the relay fee from the published relay rate, floor rate and dust limit, the removal discount, the consensus fee floor, fee vectors schema 10 in the node (schema 11 on `docs/testnet-reset`, node re-pin pending merge) (section 5);
- the indexed dust limit, 10,000 atoms at launch, and the token burn of twice the dust limit (section 6);
- coin expiry, rent, `expiryheight` in RPC and `expiry_height` in Chronik (section 7);
- the built-in pool that keeps unpaid shares and pays each once (8.7), and the node wallet's version 7 sends, native addresses by default and native multisig addresses (9.5);
- every hash written and read in digest order (0.6);
- a block's coinbase coins entering the committed coin set with the next block, and the coin tree store's schema 5 with automatic rebuild of older schemas (0.7, 12.3);
- the prefix-compressed coin tree, kept in a store of its own (12.3);
- the coinbase split, the `getblocktemplate` changes, no minimum-difficulty exception on testnet, the script budget, the 10,000-byte coinbase with up to 8,192 bytes of coinbase data (section 8);
- Chronik `/status` fields 11 to 15 including `fee_rate.block_id`, expired spends, `BlockInfo` sums as strings, finality fields and the 340-character snapshot token, and coinbases and transactions served as mined with `-chronikreindex` (section 11);
- the summed header history tree, the two-step state root, the 92-byte launch monetary record, stored as 124 bytes with the history root (section 12);
- the Avalanche stake amounts and parking rules, a quorum of 15 nodes on testnet, a finalized block that survives a restart, no Avalanche transaction pre-consensus while Snowstorm is on, and Snowstorm small-network polling with a testnet sample size of 15 (section 13).

Outside `0d62c87770`: the items of 0.1 (including the four **pending merge** branches) and the interfaces of section 14.

### 0.3 Where client work starts

Client-side work on fees and coin renewal exists on one branch of the parent repository (`givelotus/lotus`), `feat/wallet-coin-expiry`, tip `301625dbb8`. That tip is now inside `origin/work/testnet-reset-clients`, which also holds the specification branch `docs/testnet-reset` through `56d75b56d2`; the client work goes on there. The table below describes `feat/wallet-coin-expiry` as it was, so that a client can see what had to change.

The specification branch is `docs/testnet-reset`. The two branches part at `1b26b4e7b3`, and `feat/wallet-coin-expiry` is 26 commits past it. They change one file in common, `tools/lotus-v2-reference/vectors/fee_vectors.json`.

**`docs/testnet-reset` has neither `sdk/typescript/lotus-wallet/src/fees.ts` nor `sdk/typescript/lotus-wallet/src/expiry.ts`.** Its `sdk/typescript/lotus-wallet/src/` holds `chain-types.ts`, `chronik.ts`, `index.ts`, `network.ts`, `wallet-failure.ts` and `wallet.ts` only. Its `tools/lotus-compiler/src/fees.ts` is the fee model from before the published rate, and its generated Chronik codecs have no `fee_rate`.

What `feat/wallet-coin-expiry` holds:

| Path | Content |
| --- | --- |
| `tools/lotus-compiler/src/fees.ts` | the fee arithmetic, exported as `@givelotus/compiler/fees`: `linearCost`, `relayCost`, `relayFee`, `relayFeeForCost`, `tokenOutputBurn` |
| `sdk/typescript/lotus-wallet/src/fees.ts` | the shape of a key-hash payment (`keyhashPaymentShape`, `keyhashPaymentCost`, `keyhashPaymentFee`) over the compiler's arithmetic |
| `sdk/typescript/lotus-wallet/src/expiry.ts` | `planCoinRenewal`, `coinExpiry`, `coinLifeBlocks`, `COIN_RENEWAL_POLICY` |
| `sdk/typescript/chronik-client/src/proto/*.ts`, `convert.ts`, `types.ts`, `errors.ts` | codecs generated from an earlier node proto: `fee_rate` (field 11), `coin_lifespan` (field 12), `expiry_height`, the `expired` flag of a spend; fee refusals parsed |
| `wallets/vase-web/src/coin-expiry.js`, `src/lotus-wallet/wallet.ts`, `tests/coin-renewal.test.js`, `tests/coin-renewal-regtest.mjs`, `tests/fee-planning.test.js` | the wallet's renewal of its coins and the text it shows |
| `tools/lotus-v2-reference/vectors/fee_vectors.json` | schema `lotus/fee-vectors/3` |

Its fee and renewal arithmetic is stale against the node at `44e9532708`:

| On `feat/wallet-coin-expiry` | The node now |
| --- | --- |
| `C_tx = L + ((L × L) >> 18)` (`relayCost`) | `C_tx = L`: twice the bytes plus the static script charge, no size surcharge (5.1) |
| `fee = tokenBurn + ceil(C_tx × rate / 1000)`, one published rate | `fee = tokenBurn + max(ceil(C_tx × floor_rate / 1000), ceil(C_tx × rate / 1000) − dust_limit × coins_removed)`, three published numbers: relay rate, floor rate, dust limit (`IndexedRelayFee`, `src/lotus_v2/monetary.h`; 5.2) |
| no removal discount | `coins_removed = max(0, coins spent − coins created)`; the fee at the floor rate is the minimum (5.2) |
| `tokenBurn = 2 × 546` per token output; `dustAtoms: 546n` in `COIN_RENEWAL_POLICY`; `dustLimitAtoms: 546n` in `SPEC_FEE_PARAMETERS` | dust limit read from the node, 10,000 atoms at launch; token burn twice that (6.1) |
| rent from `coin_lifespan.rent_atoms_per_block`, a flat `uint64` at field 5 of `LotusCoinLifespan` | that field does not exist: `LotusCoinLifespan` has fields 1 to 4. Rent is `LotusStatusResponse.rent_atoms_per_block_q32`, field 15, a decimal string of atoms times `2^32`; a coin lives `min_blocks + floor(fee share × 2^32 / rent)` blocks, at most `max_blocks` (7.2, 7.3) |
| Chronik codecs without `fee_rate.floor_atoms_per_kcu`, `block_size_limit` (13), `dust_limit_atoms` (14), `rent_atoms_per_block_q32` (15) | all four present (11.1) |
| `BlockInfo` sums decoded as `int64` at fields 10 to 13 | strings at fields 15 to 18; 10 to 13 are reserved, so the old codec reads every sum as zero (1.4) |
| fee vectors schema 3 | schema 11 (5.6) |

**Recommendation.** Start client work from `docs/testnet-reset`: it holds the specification, the reference model and the vectors the node checks, byte-identical to the node's copies. `work/testnet-reset-clients` has brought `feat/wallet-coin-expiry` onto it; keep `docs/testnet-reset`'s `fee_vectors.json` there.

- **Carry over as it is:** the module layout (one fee implementation in `@givelotus/compiler/fees`, the key-hash shape in `lotus-wallet`), the renewal policy and plan structure of `expiry.ts`, the Chronik client's reading of `expiry_height` and of fee refusals, the wallet's renewal flow and text.
- **Rewrite:** `relayCost` (drop the surcharge); `relayFee` and `relayFeeForCost` (floor rate, removal discount, dust limit as arguments); `tokenOutputBurn` and every `546` (dust limit from the node); `CoinLifespan.rentAtomsPerBlock`, `coinLifeBlocks` and the target-fee line of `planCoinRenewal` (Q32 rent from field 15; a renewal that spends more coins than it creates earns the removal discount, so `requiredFee` changes too); the worked numbers in the comments of `COIN_RENEWAL_POLICY`.
- **Regenerate:** the Chronik codecs from the node's `chronik/chronik-proto/proto/chronik.proto` and `lotus_index.proto` at the commit under test (11.3).
- **Replace:** the fee tests, to read schema 11 (5.6).
- **Not verified:** the byte constants of the key-hash payment shape in `lotus-wallet/src/fees.ts` (`KEYHASH_INPUT_FULL_BYTES` 181, `KEYHASH_WITNESS_CU` 256 and the others) were not checked against the node. The schema 9 vectors check them.

### 0.4 How to read an item

Each item has four parts. **Changed** says what is different. **Old → new** gives the values, field names and byte layouts. **Node** names the file and function at `44e9532708`. **Test** says how a client checks itself, with a node test or a shared vector where one exists. A value marked *changes again* is one of those in 0.1.

### 0.5 Names changed in `d3bd0e7921`

Nothing a client or another node sees names a version any more. All of it changed in one node commit, `d3bd0e7921`, and nothing reads the earlier names: a node before the commit and a node after it are on different chains (the genesis blocks differ) and cannot connect (the WebSocket token differs).

**Hash labels.** A tagged hash is `BLAKE3(ASCII(label) || 00 || payload)`. Every label lost its version segment: what was `Lotus/v2/<name>` is `Lotus/<name>`, for all of them (`Lotus/txid`, `Lotus/txhash`, `Lotus/sighash`, `Lotus/branch`, `Lotus/output`, `Lotus/coinentry`, `Lotus/owninput`, `Lotus/inputcore`, `Lotus/inputfull`, `Lotus/txroot`, `Lotus/utxo`, `Lotus/state`, `Lotus/contractstate`, `Lotus/header/body`, `Lotus/header/work`, `Lotus/header/history`, `Lotus/blockid`, `Lotus/merkleidx`, `Lotus/outpointkey`, `Lotus/vmprofile`, `Lotus/txid/nonstructural`, `Lotus/recon/sipkey`, `Lotus/sim/placeholder`). The two dotted labels follow: `lotus.v2.preconsensus.batch` is `lotus.preconsensus.batch` and `lotus.v2.ava.treasury_contender` is `lotus.ava.treasury_contender`. One label is new, `Lotus/chain` (2.2). The table is `TagView`, `src/lotus_v2/tagged_hash.cpp`, and [P02](decisions/commitments-and-state.md).

What changes with the labels: every transaction id and transaction hash, every signature message (a signature made before the commit is invalid after it), every branch leaf and branch root, and so every address of type `0` and every token id; every coin tree root, state root, history root and block id, and the genesis blocks (2.1). What does not: a key hash is plain BLAKE3 of the key with no label, so a key-hash address (type `1`, 2.3) is the same string; the address checksum constants; every wire layout.

- **Test:** the key-hash program of the key with secret 1 (`7a ba 20 f9f2a0b353f482f415281da3a00929d08a7d9a6498054f5ef6623b5580e607f7 92 bb`) has branch leaf `ca8f5799ed929f3228759c15646b8bf67e407ebf477261f4021093dce28f4f48` (before: `84f3ac422780d391bc9210fa6e19dc8d0fd2bb1acd390e065c6a0acda9f667bb`). The script `51` has leaf `106f23ac5ac1916f3f28e37eed7453a79ef5732e244eb145296d4777f8223181` (`src/lotus_v2/test_commitment.cpp`; `469dd82c…` is the leaf of the script `4e`). The empty coin tree's root is `3763010e14d6c5ed4943d1046982fc73ad0bdc317eff69999efc1dca78dfc90d`. The shared vector files of this page hold the rest.

**Names a client matches on.** The left column is what the node sent before the commit; the right column is what it sends now.

| Where | Before | Kind | Now | Note |
| --- | --- | --- | --- | --- |
| `src/rpc/mining.cpp` | `lotus-v2-blockid` | `pow.algorithm` value in `getchainconfig` and `getmininginfo` | `lotus-blockid` | Miners whitelist this string |
| `src/rpc/mining.cpp` | `lotus-v2` | `chain.kind` value in `getchainconfig` | `lotus` | |
| `src/rpc/mining.cpp` | `lotus-v2-<network>:<genesis>` | `chain.identifier` | `lotus-<network>:<genesis>` | Follows `chain.kind` |
| `src/rpc/v2vm.cpp` | `getv2vmprofile` | RPC method | `getvmprofile` | |
| `src/rpc/v2vm.cpp` | `testv2transaction` | RPC method | `testvmtransaction` | |
| `src/rpc/v2vm.cpp`, `src/rpc/client.cpp` | `simulatev2transaction` | RPC method and `lotus-cli` argument table | `simulatevmtransaction` | |
| `src/init.cpp`, `src/rpc/v2vm.cpp` | `-v2simulationrpc` | option and configuration key | `-vmsimulationrpc` | The old key in a configuration file is an unknown option, and the node does not start (section 10) |
| `src/net_websocket.h`, `src/net_websocket_dialer.h` | `p2p-v2` | `Sec-WebSocket-Protocol` token every peer must offer; also the default of `-p2pwebsocketoffer`, the `websocket.compression` value in `getpeerinfo`, and a metric label value | `p2p-lotus` | A wire token: an upgrade that offers the old token is refused (3.1) |
| `src/node/mining_pool.cpp` | `"protocol": "v2"` | value in the pool job (`getminingjob`, `/pool/jobs`, the `job` event) | `"protocol": 1`, a number | It is the pool protocol's own version. The JSON type changed from string to number |
| Chronik, `chronik/native/ext/lotus_v2/groups/groups.cpp` | `v2-branch`, `v2-asset` | WebSocket `script_type` values | `branch`, `asset` | |
| `src/consensus/tx_check.cpp` | `bad-txns-v2-too-many-inputs`, `bad-txns-v2-too-many-outputs` | reject reasons | `bad-txns-too-many-inputs`, `bad-txns-too-many-outputs` | |
| `src/consensus/tx_verify.cpp` | `bad-txns-legacy-spends-v2-coin` | reject reason | `bad-txns-legacy-spends-native-coin` | |
| `src/consensus/tx_verify.cpp` | `bad-txns-v2-legacy-coin-template`, `-coin-witness`, `-p2sh-hash`, `-p2pkh` | reject reasons | `bad-txns-native-legacy-coin-template`, `…-coin-witness`, `…-p2sh-hash`, `…-p2pkh` | |
| `src/primitives/transaction.cpp` | `bad-txns-v2-identity: ` | decode failure text | `bad-txns-identity: ` | |

**Names on disk (node operators).** No data directory from before the commit is read: the chain is new, so each is built fresh.

| Where | Before | Kind | Now |
| --- | --- | --- | --- |
| Chronik, `chronik/native/hosts/abc/abc_v2.cpp` | `indexes/chronik/v2_index` | index directory | `indexes/chronik/branch_index` |
| Chronik, `chronik/native/ext/lotus_v2/groups/groups.h` | `v2_branch_history`, `v2_branch_history_num_txs`, `v2_branch_utxo`, `v2_asset_history`, `v2_asset_history_num_txs`, `v2_asset_utxo` | table names | the same without `v2_` |
| Chronik, `chronik/native/ext/lotus_v2/db/branch.cpp`, `db/env.cpp` | `v2-binding` | meta key | `binding` |
| `src/wallet/sqlite.cpp` | application id `0x4c563257` (1280717399) | SQLite wallet file magic | `0x4c4f5457`, ASCII `LOTW` (1280267351). A wallet file with the earlier id is refused |
| `src/wallet/wallet.cpp`, `src/wallet/wallettool.cpp` | `lotus-v2-wallet-storage-development` | storage profile written in the wallet | `lotus-wallet-storage-development` |
| Chronik, `chronik/native/ext/lotus_v2/query/branches.cpp` | `LotusV2BranchQuery\0v1` (21 bytes) | tag of the branch query digest in pagination cursors | `LotusBranchQuery\0v1` (19 bytes). A cursor issued before is invalid |

**Client code to change for it.** On `docs/testnet-reset` the reference model (`tools/lotus-v2-reference`) and the compiler's hash (`tools/lotus-compiler/src/compiler.ts`, its Python runtime and examples) have the new labels. Of the compiler's golden files that pin roots and digests, `fixtures/fungible-token-v2.json` and `fixtures/generic-payment-v2.json` were regenerated with the labels (`e7903d092c`); the others (package locks and artifacts, linked fixtures, the gallery, the offline bundles, the gift claim runtime) were not, and the compiler's tests that read them fail until they are. How many fail was not measured for this page. None of the following is changed with this document; each still has the earlier value:

- Hash labels: `sdk/typescript/nakamoto/src/chain/lotus.ts`, `src/chain/types.ts` and `src/lotus/address.ts`; `sdk/rust/crates/lotus-core/src/hash.rs`; `sdk/dart/lib/src/v2/hash.dart` (and `test/v2/hash_test.dart`) and `sdk/dart/lib/src/multichain/payment_code.dart`; `explorer/src/address-codec.ts`; `wallets/vase-web/src/contract-call.js`; `wallets/node-pwa/src/lib/mining-hashes.js` and `src/mining/blake3.wgsl`; `miner/lotus-miner-lib/src/v2_header.rs` and `v2_gpu.rs`, `miner/V2-MINING.md`; `web/lotus-net/hosting/members/go/mining_payouts.go`; `tools/testnet-quickstart/workbench-server.mjs`.
- Chain ids and the names of the table above: `sdk/typescript/lotus-wallet/src/network.ts`; `sdk/typescript/nakamoto/src/chain/lotus.ts` and `test/lotus.jest.test.ts`; `sdk/typescript/passkey-envelope/test/passkey-envelope.test.mjs`; `sdk/dart/lib/chronik_v2.dart`, `lib/src/v2/public_testnet.dart`, `lib/src/multichain/payment_code.dart` and `test/v2/chronik_v2_test.dart`; `wallets/node-pwa/src/lib/chainconfig.js`, `src/lib/pool-mining.js`, `src/mining/worker.js`, their unit tests and `test/helpers/chain-discovery.mjs`, `test/smoke/mining-node-proof.mjs`; `wallets/vase/vase-client/lib/wallet/wallet.dart`, `lib/services/cloud_backup_service.dart` and `test/wallet_v2_test.dart`; `explorer/stats/testdata/public-testnet-blocks-0-1.json` (recorded blocks of the earlier testnet).
- A miner that whitelists `lotus-v2-blockid` or expects `"protocol": "v2"` refuses to mine against the node until it follows.

The `getblocktemplate` field `v2target` is not in this table: it was deleted, not renamed (8.2). No P2P message name, service flag, user agent, address prefix, URI scheme, pool HTTP path, Chronik proto package, message, field or route, metric name or installed binary name changes. Help, error and log wording changed as well; no client should match on it. Source file names, C++ namespaces and test names in the node keep their earlier spelling, which is why the "Node" lines of this page still name files such as `src/lotus_v2/`.

### 0.6 Hashes in digest order

- **Changed:** every 32-byte hash is written and read as the hex of its bytes as hashed and as sent on the wire, never reversed: block ids, transaction ids and hashes, token ids, proof and delegation ids, state and Merkle roots, in RPC results and arguments, REST, Chronik URL paths and WebSocket messages, the wallet, `lotus-cli`, `lotus-tx` and logs. The reversed form is not accepted: it names another hash, and a lookup with it answers "not found". 20-byte hashes follow the same rule. Chronik's protobuf bytes fields already carried digest order and are unchanged; nothing on the wire or on disk changes.
- **Not changed:** chain work and targets are numbers and are still written most significant digit first: `chainwork`, the `target` of `getblocktemplate` and `getrawunsolvedblock`, `rtt.nexttarget`, the pool's `share_target`, `network_target` and `target`, and `-minimumchainwork`. A block id meets its target when its bytes, read as a little-endian number, are at most the target, so in digest order a valid block id ends in zeros. `getchainconfig` reports this as `pow.hashbyteorder` `little` and `pow.targetbyteorder` `big`.
- **Old → new:** the testnet genesis was printed `00000003bcd153666757a5cfe795200bf7655bc6a97a8b42c05a27855a554150` and is now `5041555a85275ac0428b7aa9c65b65f70b2095e7cfa557676653d1bc03000000`; the regtest genesis was `40c4d549e3c74ebfafa991bdee3f79ef5dedf6d3179964821d5c5e4cf93f33a5` and is now `a5333ff94c5e5c1d82649917d3f6ed5def793feebd91a9afbf4ec7e349d5c440`. Any identifier a client derives from the printed genesis (a CAIP-2 id, `chain.identifier` of `getchainconfig`) changes with it.
- **Node:** `base_blob::GetHex`, `FromHex`, `SetHexDeprecated`, `src/uint256.cpp`; `arith_uint256::GetHex` for the numbers; `doc/release-notes.md`.
- **Test:** `getblockhash 0` on testnet prints the string above; `getblockheader` with the reversed string answers "Block not found", and Chronik `/block/<reversed>` answers 404. A client that reverses hashes for display or before a lookup must stop.

### 0.7 Coinbase coins enter the committed coin set one block later

- **Changed:** the coins a block's coinbase creates are inserted into the coin tree by the next block: the coin tree a block commits in its state root holds its parent's coinbase coins and not its own. The block's coin tree root is therefore the same whatever its coinbase pays. The coins can still be looked up as soon as the block is connected (`gettxout` of the tip's coinbase answers the coin, with `"coinbase": true`); maturity is unchanged.
- **Interfaces:** `getblockmonetarystate` has an optional `utxo_root`, the root of the coin tree the block commits, while the node still holds the block's record (block 1's is the empty tree's root `3763010e…c90d`, since genesis's coinbase is never inserted). `setfastsyncpivot` takes a fourth argument, `block_hex`, the pivot block itself, needed with shards when the node has not stored it: the pivot's own coinbase coins are not in its coin tree and come from the block. The tree store is schema 5 (12.3).
- **Node:** `src/lotus_v2/utxo_tree_store.cpp` (`SCHEMA_VERSION`); `getblockmonetarystate` and `setfastsyncpivot`, `src/rpc/blockchain.cpp`; [P02](decisions/commitments-and-state.md), "Coinbase and root dependency order".
- **Test:** a client that computes a coin proof or a coin tree root for block `h` leaves out block `h`'s coinbase and includes block `h − 1`'s.

## 1. Units and amounts

### 1.1 One XPI is 1,000,000 atoms

- **Changed:** nothing for a client that already uses atoms; the node defines the constant once.
- **Old → new:** `1 XPI = 1,000,000 atoms` (6 decimals) everywhere. The words "sat" and "satoshi" in field names (`sats`, `feerate_sats_per_kb`, `sum_burned_sats`, `satoshisperunit`, `expected_payment_sats`) mean atoms.
- **Node:** `ATOMS_PER_XPI`, `src/lotus_v2/unit.h`; `COIN = ATOMS_PER_XPI × SATOSHI` and the `XPI` currency (6 decimals), `src/consensus/amount.h` and `src/consensus/amount.cpp` (`3fb7847e2c`).
- **Test:** `getcurrencyinfo` reports `ticker` `XPI`, `satoshisperunit` 1000000 and `decimals` 6 (`CurrencyInfoToJSON`, `src/rpc/util.cpp`); format 1 atom as `0.000001`. Regtest started with `-ecash=1` states the same atoms in XEC with two decimals, for inherited tests only; no other network does.

### 1.2 Amount limits

- **Changed:** the per-amount limit and a per-transaction total.
- **Old → new:** a single amount, native or token: at most `2^62` atoms (4,611,686,018,427,387,904), was `21,000,000 × COIN`. Within one transaction, the native inputs total at most `2^62`, the native outputs total at most `2^62`, and the same holds for the inputs and for the outputs of each token. The bootstrap reserve is the only amount the chain stores in 128 bits.
- **Node:** `MAX_MONEY`, `MoneyRange`, `src/consensus/amount.h`; `MAX_MONEY_ATOMS`, `src/lotus_v2/output.h`; outputs in `CheckTransactionCommon`, `src/consensus/tx_check.cpp` (`bad-txns-vout-negative`, `bad-txns-vout-toolarge`, `bad-txns-txouttotal-toolarge`); inputs and token totals in `Consensus::CheckTxInputs`, `src/consensus/tx_verify.cpp` (`bad-txns-inputvalues-outofrange`, `bad-txns-txouttotal-toolarge`).
- **Test:** an output of exactly `2^62` atoms decodes and validates; `2^62 + 1` is refused as `bad-txns-vout-toolarge`; two outputs of `2^62` are refused as `bad-txns-txouttotal-toolarge`; two inputs of `2^62` of one asset are refused as `bad-txns-inputvalues-outofrange`. `amount_tests/MoneyRangeTest`, `src/test/amount_tests.cpp`.

### 1.3 Amounts above 2^53 must be strings or big integers

- **Changed:** amounts now pass `2^53` atoms (9,007,199,254.740992 XPI) routinely: the first block's subsidy is 12,413,580,322,265 atoms and one amount may be `2^62`. The node now reports every sum of amounts as a JSON string (1.4); single amounts are still JSON numbers.
- **Rule for clients:** never pass an amount through an IEEE double. Parse JSON with a parser that keeps number text (or a big-number reviver), and hold amounts as `bigint`, `u64`/`i64`, `u128` or decimal strings.
- **Single amounts: JSON numbers.** `Amount::operator UniValue()`, `src/consensus/amount.cpp`, prints `<integer>.<6 digits>` XPI as a bare number: exact as text, lossy in a double. Other fields are integer atoms, also as bare numbers.

  | RPC | Fields | Form |
  | --- | --- | --- |
  | `getrawtransaction`, `decoderawtransaction`, `getblock` verbosity 2 | `vout[].value`, `vin[].prevout.value`, `fee` | decimal XPI number |
  | `getrawtransaction`, `decoderawtransaction`, `getblock` verbosity 2 (version 7 transactions), `gettxout` (every coin) | `output.value` | integer atoms number. `output` holds the output's own fields: `flags`, `value`, `has_token`, `token_id` (with a token), `is_burn`, `has_state`, `state_root` (with state), `branches`, `paths`; for a legacy coin `is_legacy`, `value`, `legacy_script` (`OutputFieldsToUniv`, `src/core_write.cpp`) |
  | `gettxout` | `value` | decimal XPI number |
  | `scantxoutset` | `unspents[].amount` | decimal XPI number |
  | `getblockstats` | `avgfee`, `maxfee`, `medianfee`, `minfee`, `avgfeerate`, `maxfeerate`, `medianfeerate`, `minfeerate`, `subsidy` | decimal XPI number |
  | `getmempoolentry`, `getrawmempool` verbose | `fees.base`, `fees.modified` | decimal XPI number |
  | `testmempoolaccept`, `submitpackage`, `testrawtxbatch`, `submitrawtxbatch` | `fees.base`; `fees.effective-feerate` where given | decimal XPI number |
  | `getmempoolinfo` | `total_fee`, `mempoolminfee` | decimal XPI number |
  | `estimatefee`, `estimatesmartfee` | result; `feerate` | decimal XPI number |
  | `decodeavalancheproof`, `getavalancheinfo`, `getflakyproofs` | `staked_amount`, `stakes[].amount`, `local.stake_amount`, `network.total_stake_amount`, `network.connected_stake_amount`, `network.dangling_stake_amount`, `network.immature_stake_amount` | decimal XPI number |
  | `analyzepsbt`, `decodepsbt` | `fee`, input amounts | decimal XPI number |
  | wallet RPCs (`getbalance`, `getbalances`, `listunspent`, `listtransactions`, `gettransaction`, native PSBT funding `fee`) | every balance, amount and fee | decimal XPI number (sampled, not enumerated) |
  | `getblocktemplate` | `coinbasevalue`, `transactions[].fee`, `stakingrewards.amount`, `coinbasetxn.stakingrewards.minimumvalue`, `treasuryrewards[].amount` | integer atoms number |
  | `getfeerateinfo` | `indexed_feerate_per_kcu`, `indexed_feerate_accepted_per_kcu`, `floor_feerate_per_kcu`, `floor_feerate_accepted_per_kcu`, `dust_limit`, `indexed_dust_limit_accepted`, `recent_block_cost`, `block_cost_capacity` | integer number (small in practice, 64-bit by type) |
  | `getblockmonetarystate` | `next_fee_floor_base_per_kcu` | integer number |
  | `estimatesmartfee` | `feerate_sats_per_kb` | integer atoms number |
  | built-in pool (`src/node/mining_pool.cpp`) | `value_sats`, `operator_commission_sats`, `worker_reward_sats`, `expected_payment_sats` | integer atoms number |
  | built-in pool (8.7) | `unpaid_weight` | not a number: a decimal string, below `2^62` (not an amount; listed here because it passes `2^53`) |
  | v2vm RPCs (`src/rpc/v2vm.cpp`) | `claims[].amount`, `outputs[].value`, `outputs[].claimed`, `outputs[].unclaimed` | integer atoms number |

- **Single amounts that are already strings:** `getfeerateinfo` `rent_atoms_per_block_q32` (atoms times `2^32`, decimal integer) and `rent_atoms_per_block` (decimal, 12 places); `getblockmonetarystate` `bootstrap_reserve`, `tail_subsidy`, `next_bootstrap`, `next_subsidy` (decimal atoms); native PSBT `value_atoms` (decimal atoms, `src/rpc/native_psbt.cpp`); `chainwork` (a number in hex, most significant digit first, 0.6).
- **Sums of amounts: JSON strings.** See 1.4 for the full list. A client that read `total_amount` or `totalfee` as a number must now parse a string.
- **Chronik:** the routes of `lotus_index.proto` (`/status` and the other routes of `explorer_routes.cpp`) serve Protobuf by default and canonical Proto3 JSON under `Accept: application/json` (`NegotiateFormat` and `SerializeMessage`, `chronik/native/core/http/http.cpp`; field names stay in `snake_case`, bytes fields are base64). In that JSON every 64-bit field is a decimal string, so no amount is a JSON number; only 32-bit counts and indices are numbers. The routes of `chronik.proto` (`/block`, `/tx`, `/block-txs`, `/raw-tx`, the script and token routes) always answer Protobuf, whatever the `Accept` header (`HttpResponse::Protobuf`, `chronik/native/core/query/handlers.cpp`). A JavaScript client must not call `Number()` on them. In Protobuf the `sats` fields of `chronik.proto` (`TxInput`, `TxOutput`, `ScriptUtxo`, `Utxo`) are `int64` and `LotusOutputRecord.value` is `uint64`: generated TypeScript must map them to `bigint` or string, not `number`.
- **Node:** `Amount::operator UniValue()` and `AmountTotal::operator UniValue()`, `src/consensus/amount.cpp`.
- **Test:** round-trip `4611686018427.387904` XPI and the integer `4611686018427387904` through the client's JSON layer and compare as text. `amount_tests/univalue_conversion_matches_printf_formatting`.

### 1.4 Totals need more than 64 bits

- **Changed:** the node keeps every sum of amounts in 128 bits and reports it exactly. Before, these sums were 64-bit: they saturated at `2^63 − 1`, and `gettxoutsetinfo` and `getblockstats` failed when one passed the range of an amount. Those failures are gone.
- **Why:** the launch bootstrap reserve is `4.2 × 10^19` atoms (42,000,000,000,000 XPI, `LAUNCH_BOOTSTRAP_RESERVE_XPI`), above `2^64 ≈ 1.845 × 10^19` on its own, and the first block pays 12,413,580.322265 XPI. One block's outputs can also pass 64 bits: two amounts of `2^62` already reach `2^63`.
- **Old → new, RPC.** Each field below was a JSON number in XPI; it is now a JSON **string** holding a decimal number in XPI with six decimals, for example `"46116860184273.879040"`. A difference can be negative (`"-0.000001"`).

  | RPC | Field | Unit and form |
  | --- | --- | --- |
  | `gettxoutsetinfo` | `total_amount` | XPI, decimal string, six decimals |
  | `gettxoutsetinfo` (with `-coinstatsindex`) | `total_unspendable_amount` | XPI, decimal string |
  | `gettxoutsetinfo` (with `-coinstatsindex`) | `block_info.prevout_spent`, `block_info.coinbase`, `block_info.new_outputs_ex_coinbase`, `block_info.unspendable` | XPI, decimal string |
  | `gettxoutsetinfo` (with `-coinstatsindex`) | `block_info.unspendables.genesis_block`, `.bip30`, `.scripts`, `.unclaimed_rewards` | XPI, decimal string |
  | `getblockstats` | `total_out`, `totalfee` | XPI, decimal string |
  | `scantxoutset` | `total_amount` | XPI, decimal string |

  These are all the RPC fields of type `AmountTotal`. An existing `-coinstatsindex` database is rebuilt with `-reindex`.

- **The genesis block issues nothing.** `gettxoutsetinfo` `total_unspendable_amount` was 5,000 XPI too high at every height, `block_info.unspendables.genesis_block` was 5,000 XPI at height 0, and `getblockstats` `subsidy` at height 0 was 5,000 XPI, on every network. All three are corrected: the genesis figures are 0 and the total is 5,000 XPI lower (commit `52258f1b32`). An explorer that derives supply from these figures, or that subtracted the 5,000 XPI itself, must stop correcting. An index built before the change keeps the old total until it is rebuilt (`-reindex`, or delete `indexes/coinstats`). Test: `test/functional/feature_coinstatsindex.py`.

- **Old → new, Chronik.** `BlockInfo` in `chronik.proto`:

  | Field | Before | Now |
  | --- | --- | --- |
  | `sum_input_sats` | `int64`, field 10 | `string`, field 15: decimal integer, atoms |
  | `sum_coinbase_output_sats` | `int64`, field 11 | `string`, field 16: decimal integer, atoms |
  | `sum_normal_output_sats` | `int64`, field 12 | `string`, field 17: decimal integer, atoms |
  | `sum_burned_sats` | `int64`, field 13 | `string`, field 18: decimal integer, atoms |

  Fields 10 to 13 are `reserved`. A client with the old codec decodes every sum as zero and gets no error, so regenerate (11.3). Note the two forms: RPC totals are XPI with a decimal point, Chronik sums are whole units.

- **Block and transaction totals count native atoms only.** A token output's `value` is a quantity of its token, not native atoms. Previously `getblock` (verbosity 2 and 3), `getrawtransaction`, `getblockstats`, and Chronik's `BlockInfo` sums added token quantities into native totals, which could make fees negative and fail with `Internal bug detected: MoneyRange(fee)`. As of commit `feacf7a174`, one rule governs every native total: `CTxOut::NativeValue()` (`src/primitives/transaction.h`, zero when `CTxOut::HasToken()` is true) for `CTransaction::GetValueOut`, `TxToUniv`, and `getblockstats`, and `TxOutput::NativeSats()` (`chronik/native/include/chronik/native/types.h`, `chronik/native/core/index/block_stats.cpp`, `chronik/native/hosts/abc/abc_host.cpp`) for Chronik's `BlockInfo` sums. Token quantities are still reported per output (`value` and `token_id`) and are summed nowhere. Test: `test/functional/rpc_token_block_totals.py`.

- **Totals that are still 64-bit.** These are sums the node still adds in an `Amount`, whose addition saturates at `2^63 − 1` atoms (`Amount::operator+=`, `src/consensus/amount.h`), and prints as a JSON number:

  | Source | Field | Behaviour |
  | --- | --- | --- |
  | RPC `getavalancheinfo` | `network.total_stake_amount`, `connected_stake_amount`, `dangling_stake_amount`, `immature_stake_amount` | `Amount`, saturating, decimal XPI number |
  | RPC `getmempoolinfo` | `total_fee` | `int64` atoms in the snapshot, decimal XPI number |
  | RPC `getblockstats` | `avgfee`, `avgfeerate` | the exact total divided, then an `Amount` (an average of amounts is an amount) |

- **Other wide values, unchanged:**

  | Source | Field | Width |
  | --- | --- | --- |
  | RPC `getblockmonetarystate` | `bootstrap_reserve` | 128-bit, decimal string of atoms |
  | RPC `getblockmonetarystate` | `next_subsidy` | decimal string of atoms |
  | RPC `getblockchaininfo`, `getmininginfo` | none | no supply, burned or reserve field exists |
  | Chronik `LotusAssetEvent` | `spent_units`, `output_units`, `explicit_burn_units`, `minted_units`, `implicit_burn_units` | decimal strings |
  | Chronik `LotusAssetMetadata` | `mint_cap` | optional decimal string |
  | Chronik | supply | none: `LotusAssetSupply` carries only `availability` |

- **Rule for clients:** any client that sums supply, cumulative issuance, cumulative burn or cumulative fees must use 128-bit or arbitrary-precision integers, and must parse the strings above without a double.
- **Node:** `AmountTotal`, `src/consensus/amount.h` (`ToDecimalString`, `DividedBy`); `CCoinsStats`, `src/kernel/coinstats.h`; `src/index/coinstatsindex.cpp`; `gettxoutsetinfo`, `getblockstats`, `scantxoutset`, `getblockmonetarystate` in `src/rpc/blockchain.cpp`; `chronik/native/core/index/block_stats.cpp` and `DecimalString`, `chronik/native/core/query/blocks.cpp` (`d9a8b93fca`).
- **How to get supply:** no RPC returns issued supply. `gettxoutsetinfo` `total_amount` is the exact total of unspent native coins. `getblockmonetarystate` gives what is left of the reserve, so the bootstrap paid through a block is 42,000,000,000,000 XPI less `bootstrap_reserve`; tails are summed block by block from `tail_subsidy`.
- **Test:** sum `2^62` ten times in the client's accumulator and compare with `46116860184273879040` atoms, `46116860184273.879040` XPI, as `amount_tests/amount_total_exceeds_64_bits` does. `test/functional/chronik_block_info.py` checks the four Chronik sums as strings; `test/functional/feature_coinstatsindex.py`, `rpc_scantxoutset.py` and `rpc_blockchain.py` check the RPC strings.

## 2. Networks, genesis and addresses

### 2.1 Genesis blocks

- **Changed:** every network has a new genesis block, built one way: no previous block, height 0, and one version 7 coinbase that carries the network's message as its coinbase data and claims nothing; its one output is an empty burn. Genesis is never connected, so it creates no coins. The first coins are block 1's.
- **Old → new.** The node at `44e9532708` has these. The labels and chain ids of 0.5 changed every one of them, and the testnet and regtest nonces with them. The deletion of the development rule set changed regtest's once more. Both are final unless a rule the block commits to changes.

  | Network | Time | Bits | Nonce | Genesis hash at `44e9532708` (digest order, 0.6) | Before the reset (as printed then) |
  | --- | --- | --- | --- | --- | --- |
  | mainnet | 1797886200 (2026-12-21T20:50:00Z) | `0x1a280830` | not set (`MAINNET_GENESIS_NONCE = 0`, `MAINNET_GENESIS_ID` empty); the node refuses to start on mainnet | none yet | old chain |
  | testnet | 1796947200 (2026-12-11T00:00:00Z) | `0x1d050000` | 901469460 | `5041555a85275ac0428b7aa9c65b65f70b2095e7cfa557676653d1bc03000000` | bits `0x1d00ffff`, hash `00000000fb90f332c1f88e2c59bfa4aba21ee3450063c1fdfb9176be3c7b0214` |
  | regtest | 1296688602 | `0x207fffff` | 1 | `a5333ff94c5e5c1d82649917d3f6ed5def793feebd91a9afbf4ec7e349d5c440` | `5297d8c90656af6365bd4c2280f100b13b6fee2e9d909cd29eb509fa3feb7605` |

  The testnet coinbase data is `11/Dec/2026 Lotus testnet: one rule in one place`. The reference model builds the testnet and the regtest block from the rules and gets the same two ids.

  The mainnet genesis id need not meet the block's own target: the nonce will be the one that gives the lowest id found by the deadline, and nothing checks a genesis block's proof of work. Its bits still set block 1's difficulty and the work anchor.

  The testnet genesis commits the 92-byte launch monetary record: `getblockmonetarystate <genesis>` returns `core` of 92 bytes, `committed` of 124 bytes (the record followed by 32 zero bytes of history root) and `next_subsidy` `"12413580322265"`. The regtest genesis returns the same.

- **Node:** `CreateGenesisBlock`, the constants `MAINNET_GENESIS_NONCE`, `MAINNET_GENESIS_ID`, `TESTNET_GENESIS_NONCE`, `REGTEST_GENESIS_NONCE`, and `CMainParams`, `CTestNetParams`, `CRegTestParams`, `src/kernel/chainparams.cpp`. Hashes are computed from the parameters, not written in the source. The hashes above are `TESTNET_GENESIS` in `test/functional/feature_network_startup.py` and `GENESIS_BLOCK_HASH` in `test/functional/test_framework/blocktools.py`, which also holds the regtest header (`GENESIS_BLOCK_HEADER`) and coinbase id (`GENESIS_CB_TXID`). Unit tests: `lotus_v2_genesis_tests` (`mainnet_genesis_is_not_final`, `testnet_genesis`, `regtest_genesis`), `src/test/lotus_v2_genesis_tests.cpp`.
- **Test:** read the genesis hash from the node (`getblockhash 0`, Chronik `/status` `binding.genesis`) at start-up and compare with the client's configured value. Keep that value in one replaceable place; do not ship a mainnet value until the nonce of 0.1 is set.

### 2.2 What does not change

- **Unchanged:** network magic (mainnet `ce ae de 98`, testnet `c2 b6 f0 cf`, regtest `9e bd fd c5`), default P2P ports (10605, 11605, 12605), the 120-second block interval and the protocol version numbers (`PROTOCOL_VERSION` 70017, `MIN_PEER_PROTO_VERSION` 70016). These are the same on the pre-reset `main` and at `44e9532708`.
- **Chain ids: changed.** A network's chain id is the tagged hash of its name, `BLAKE3(ASCII("Lotus/chain") || 00 || ASCII(name))`, on every network. Regtest's is no longer 32 zero bytes.

  | Network | Name | Chain id (raw byte order) | Before |
  | --- | --- | --- | --- |
  | mainnet | `Lotus mainnet` | `36df495b8bf7cd48ed5a3edc73f94ecfc83ac88aa3132d25e2728695ba424aab` | `960da6d7e4c6f4fe0b639f08e7c344a2c654610aed4b3377149666406a0d1597` |
  | testnet | `Lotus testnet` | `351f977dc036298ecd5e3fd985695a29ecf5e0f8ddf8a8b41007f4b51367f806` | `5f5e904cc5dfab62a8b62ee22551bca02e47a6d92d0de1f73c150e906bc3851b` |
  | regtest | `Lotus regtest` | `244898178ea06f0573852df89bc01ad80a65953abe6450d9bdf860ec5b2a5d7a` | 32 zero bytes |

  The chain id is in every transaction id, signature message, state root and block id, and in the digest of a signed message (`signmessage`), so a client that assumed zero on regtest computes wrong values for all of them. Read the chain id from the node (`getchainconfig` `chain.chainid`, `getblocktemplate` `chainid`, Chronik `/status` `binding.chain_id`) or compute it from the name. **Test:** the three values above (`chain_ids_are_derived_from_the_network_names`, `src/test/lotus_v2_genesis_tests.cpp`). For a signed message on regtest: the message `"  Lotus message\nwith whitespace\t"` has digest `1180861576413a4c43b9722323aa65ada5c77c4ec307ba4e3bc94f0cff84f583` (`lotus_message_signing`, `src/test/util_tests.cpp`; [message signing](message-signing.md)).
- **Search every client for a zero chain id on regtest.** Any test, fixture or tool that writes 32 zero bytes where regtest's chain id belongs is now wrong, and fails as a bad signature, a wrong transaction id or a wrong block hash, not as a clear error. The node had four such places, each fixed after the labels changed; they show what to search for (`"00" * 32`, `bytes(32)`, `b"\x00" * 32`, a default argument of zeros, a comment that says regtest's chain id is zero):
  - transaction signing: the test framework's wallet signed with `b"\x00" * 32` (`test/functional/test_framework/wallet.py`);
  - message signing: the test built the digest with `bytes(32)` and pinned the digest and signature that gives (`test/functional/feature_v2_message_signing.py`, `rpc_signmessage.py`);
  - header hashing: the proof-of-work descriptor test expected `"chainid": "00" * 32` from `getchainconfig` and hashed headers with a default of zeros (`test/functional/mining_pow_descriptor.py`; `doc/mining/pow-descriptor.md` said regtest's chain id is all zeros);
  - block files: `contrib/linearize/linearize-data.py` hashed every header with zeros. It now takes a required setting, `chainid=<64 hex digits>`, the value of `getchainconfig` `chain.chainid`, and stops without it ("Missing chainid setting"). An existing `linearize.cfg` needs the line added, on every network.
- **Consequence:** an old client that connects to a new node is not turned away by a version check. It fails when it parses the first message header (3.1). Tell old and new apart by the genesis hash, not by magic or version.
- **Node:** `netMagic`, `nDefaultPort`, `nPowTargetSpacing`, `V2_MAINNET_CHAIN_ID`, `V2_TESTNET_CHAIN_ID`, `V2_REGTEST_CHAIN_ID`, `src/kernel/chainparams.cpp`; `ChainIdFromName`, `src/lotus_v2/tagged_hash.cpp`; `src/node/protocol_version.h`.

### 2.3 Addresses

- **Changed:** native addresses are the only addresses outside regtest.
- **Old → new:** `getnewaddress` takes `address_type`, `native` or `legacy`. The default is `native` on every network, regtest included; a wallet started with `-wallettxversion=2` defaults to `legacy` (`WalletAddressTypeIsNative`, `src/wallet/rpcwallet.cpp`). `legacy` exists only on regtest, the one network that still accepts legacy transactions (`allowLegacyTransactions`). Outside regtest any value but `native` is refused with "Unknown address_type; this network has only native addresses"; on regtest an unknown value is refused (`-8`) with "Unknown address_type; use legacy or native". `getrawchangeaddress` and `addmultisigaddress` follow the same default (9.5). The legacy cashaddr prefixes are `lotus` (mainnet) and `lotustest` (testnet), were `ecash` and `ectest`.
- **Format:** `<hrp>1<type><payload><checksum>`: hrp `xpi` (mainnet), `txpi` (testnet), `rxpi` (regtest); one type symbol, `q` (type 0) for a branch root and `p` (type 1) for a key hash, which is the BLAKE3 hash of the 32-byte x-only public key; 52 payload symbols; 8 checksum symbols; 65 characters for `xpi`, 66 for the others. Input is all lowercase or all uppercase; output is lowercase. The checksum constant is per network: `0xb70061479e` (`xpi`), `0xadda0f1635` (`txpi`), `0x8172b45d63` (`rxpi`). [Addresses](addresses.md) has the checksum and the vectors.
- **Node:** `EncodeAddress`, `EncodeKeyHashAddress`, `DecodeAddress`, `NativeKeyHash`, `KeyHashProgram`, `src/lotus_v2/address.cpp`; vectors `src/test/data/lotus_v2_address.json`; `getnewaddress`, `src/wallet/rpcwallet.cpp`.
- **Test:** decode `xpi1pmuv6d58e3n6hn3yursftdpsm0x4aml9nakzy5vntrvqu82f849vqacwkmxke` and `txpi1pmuv6d58e3n6hn3yursftdpsm0x4aml9nakzy5vntrvqu82f849vq7nrs8jmj`: both are type `p` with key hash `df19a6d0f98cf579c49c1c12b6861b79abddfcb3ed844a326b1b01c3a927a958`, and re-encoding the hash gives the same strings (`lotus_v2_genesis_tests/fund_address` does this). Run the address vectors. The encoding takes no hash tag and no chain id, so the rename of 0.5 does not change a key-hash address. A branch root (type `q`) is itself a tagged hash, so the root of a given script changes with the rename.

### 2.4 The fund address

- **Changed:** mainnet and testnet have a default treasury destination and a default pool-fee destination: one key, the address pair of 2.3. An operator may still point either one elsewhere.
- **Old → new:** no default on mainnet → mainnet and testnet both pay the key-hash program of `df19a6d0f98cf579c49c1c12b6861b79abddfcb3ed844a326b1b01c3a927a958`. Regtest pays a test key that anyone can derive (secp256k1 secret key 1, x-only key `79be667e…16f81798`); coins paid to it have no value.
- **Node:** `FUND_KEY_HASH`, `REGTEST_FUND_KEY`, `KeyHashPayee`, `SetDefaultFundPayee` (sets `defaultTreasuryOutputs` and `defaultPoolFeeScript`), `src/kernel/chainparams.cpp`.
- **Test:** `lotus_v2_genesis_tests/fund_address`. On a running node, `getblocktemplate` `treasuryrewards[].script` is the script the treasury share must pay and `treasuryrewards[].amount` the least it may pay, in atoms (`TreasuryRewardsToUniv`, `src/rpc/mining.cpp`; `test/functional/abc_mining_coinbase_split.py`).

### 2.5 Regtest runs the launch rules

- **Changed:** the development rule set is deleted from the node (commit `0e6eb5378f`, owner decision 2026-12-11). There is one rule set. Regtest runs the rules of mainnet and testnet by default, and no option selects another.
- **Old → new, on regtest:**

  | What | Before (the development profile) | Now |
  | --- | --- | --- |
  | Genesis block (`getblockhash 0`) | `650114761ae1b12ab30013aa32743cca709e01575a099c7a933f9b7df57f6dd2` at `8edc4a9985` | `a5333ff94c5e5c1d82649917d3f6ed5def793feebd91a9afbf4ec7e349d5c440` (nonce 1, bits `0x207fffff`, time 1296688602, chain id of `Lotus regtest`) |
  | CAIP-2 | from the old genesis | `bip122:a5333ff94c5e5c1d82649917d3f6ed5d`, by the registry's rule (the first 32 hex characters of `getblockhash 0`). The registry entry `lotus-regtest-40c4d549` still holds `bip122:40c4d549…`, taken from the reversed form |
  | Block reward | 5,000 XPI, halving every 150 blocks | the launch subsidy: block 1 issues 12,413,580.322265 XPI (10,013,580.322265 from the bootstrap reserve, 2,400,000 tail). Each later block issues `reserve >> 22` of what is left of the reserve plus the same tail, so the amount falls a little every block |
  | What a coinbase may claim | the subsidy plus the fees | the subsidy plus half of the fees left after the token burn (5.5) |
  | Fee a transaction must pay | 1,000 atoms per kB (`-minrelaytxfee`) | the consensus fee floor in every block (5.7), and the indexed relay fee to enter the mempool (5.2): 12,284 atoms for the standard payment on a quiet chain at the launch index |
  | Dust limit | a fixed constant, relay policy | the indexed consensus limit, 10,000 atoms at the launch index (6.1) |
  | Transaction cost | serialized size plus 64 per input and output | `L(tx)` under the approved schedule (5.1) |
  | Coin rent | flat | indexed (7.1) |
  | Monetary record | 56 bytes, with `ema_block_cost` | 92 bytes (12.1) |
  | Script budget of a block, largest coinbase | not enforced | enforced (8.5, 8.6) |
  | `getfeerateinfo`, Chronik `/status` `fee_rate` | absent | present, as on testnet (9.2, 11.1) |

- **What regtest keeps of its own:** a trivial target that never changes (`0x207fffff`, block work 2), so the tail stays at its genesis value; its genesis block and chain id; start-up options for the block size floor and window; and the inherited test-chain parameters: legacy transactions accepted (`allowLegacyTransactions`), a null state root accepted (`allowNullStateRoot`), a short coin lifespan (`REGTEST_UTXO_LIFESPAN`), the staking reward and the treasury off by default, and the Avalanche amounts of 13.2.
- **Gone with the profile**, each verified absent from the node source:

  | Gone | What a client uses instead |
  | --- | --- |
  | option `-minrelaytxfee`. It is not registered: a node given it does not start (section 10) | nothing to set. The relay fee is the indexed fee |
  | `getnetworkinfo` `relayfee` | `getfeerateinfo` `indexed_feerate_per_kcu`, `floor_feerate_per_kcu` and `dust_limit` (9.2), and the fee of 5.2 |
  | `getmempoolinfo` `minrelaytxfee` | the same. `mempoolminfee` is still there and is not the fee to pay |
  | `getblockmonetarystate` `ema_block_cost`, `tail_formula_version`, `fees_indexed` | nothing: they only told the two rule sets apart. `next_fee_floor_base_per_kcu` is always present (9.3) |
  | option `-regtestlaunchissuance`. Not registered: a node given it does not start | nothing: regtest always runs these rules. Remove the option from every test harness |
  | Chronik's host call for the minimum relay fee per kB (`MinRelayFeeRateSatsPerKb`) | Chronik `/status` `fee_rate` (11.1), which is now present on every network |
  | the subsidy by height and the halving interval | `getblockmonetarystate` `next_subsidy` of the parent block |
  | the 56-byte monetary record | the 92-byte record, on every network (12.1) |

- **What a client's regtest test suite must change.** Stated plainly:
  1. **No fixed block reward.** A test that expects 5,000 XPI a block (5,000,000,000 atoms), or any other constant such as 50,000,000, or a halving at height 150, fails. Read what a block paid from the chain (the coinbase's outputs, `getblockstats` `subsidy`), or what the next block may pay from `getblockmonetarystate <tip>` `next_subsidy`; a coinbase may claim less than it is entitled to. The node's own framework computes it from the height (`regtest_subsidy`, `test/functional/test_framework/blocktools.py`), which is valid on regtest only because every regtest block has the same work.
  2. **No fixed fee and no fixed fee rate.** A transaction built with a constant fee, or with 1,000 atoms per kB, is refused by the mempool and makes a block invalid if mined. Read `getfeerateinfo` (or Chronik `/status` `fee_rate`) and compute the fee of 5.2 from the transaction's cost; for a block built by hand, every transaction pays at least the fee floor of 5.7 at the block's own cost, which rises steeply as the block fills (5.10). A zero-fee transaction is valid in no block.
  3. **No output under the dust limit.** Read `dust_limit` from the node; it is 10,000 atoms at the launch index.
  4. **Coinbase values.** A hand-built coinbase claims at most the subsidy plus half of the fees after the token burn, is at most 10,000 bytes, and is version 7 unless the test means to exercise the inherited format.
  5. **A new genesis and new recorded data.** Every pinned regtest block hash, header, transaction id, state root, UTXO set hash and snapshot is replaced. Read the genesis hash from the node.
  6. **Remove `-regtestlaunchissuance` and `-minrelaytxfee`** from node arguments and configuration files: the node does not start with either.
  7. **Staking amounts.** A test that stakes what it mines has far larger coins than before; the regtest stake and quorum amounts are unchanged (13.2).
- **Node:** `CRegTestParams` and `RegtestMonetaryStateAt`, `src/kernel/chainparams.cpp`; `MonetaryNetwork::Regtest`, `MonetaryProfileFor`, `src/lotus_v2/monetary.h`; `GENESIS_BLOCK_HASH`, `regtest_subsidy`, `test/functional/test_framework/blocktools.py`.
- **Test:** `getblockhash 0` on a regtest node with no options returns the hash above; `getblockmonetarystate` of it returns `next_subsidy` `"12413580322265"`; `getfeerateinfo` returns `indexed_feerate_per_kcu` 14800 and `dust_limit` 10000 at genesis.
- **Reference model:** `tools/lotus-v2-reference` on `docs/testnet-reset` holds the same one rule set, and the node's differential against it passes (`src/lotus_v2/monetary_test/check_reference.py`). `regtest_genesis.regtest_genesis()` builds the regtest genesis block and gets the node's id. A `Profile` no longer takes `ema_shift`, `ema_min`, `linear_shift`, `quad_shift` or `min_fee_per_kb`, and a `MonetaryState` no longer takes `ema_block_cost`.
- **Client code to change for it** (none of it is changed with this document; each line names the file and what it must do):
  - `sdk/typescript/lotus-wallet/src/network.ts`, `LOTUS_REGTEST`: `caip2` and `genesisHash` hold the genesis of the deleted development network (`b585aa892e1c5386…`). Read the genesis from the node (2.1), or set them from the regtest genesis above.
  - `sdk/typescript/browser-connect/src/protocol.ts`, `LOTUS_REGTEST_CAIP2`: the same old value; it follows the regtest genesis.
  - `wallets/vase-web/tests/connect-identity.test.js`: reads `active_profiles.devnet` from `docs/lotus/network-profiles/v1.json` for its wrong-network cases. That key and its profile are removed from the registry; use another network's entry (testnet) as the wrong network.
  - `wallets/vase-web/tests/connect-browser.mjs` (`rejectedMixedCaip2`) and `wallets/vase-web/tests/browser.mjs`: use the development network's CAIP-2 as a chain the wallet refuses. Any unknown chain serves; replace the constant so that no deleted network is named.
  - `web/lotus-net/scripts/docs-reference.mjs` and `web/lotus-net/scripts/full-spec.mjs`: list the page `development-profile`, which no longer exists. Remove the entry. `web/lotus-net/app/pages/developers/index.vue` links the same page (`developersPage.specs.chapters.developmentProfile`): remove the link and its translation key.
  - `sdk/dart/lib/src/v2/wallet.dart`: a comment gives the dust limit as "546 atoms in the current development profile". The dust limit is read from the node (6.1).
  - `tools/lotus-compiler/docs/cabi06.md`: describes limits of "the explicit development profile". There is no such profile; state them as the limits its tests use.
  - `tools/lotus-compiler/test/fees.test.mjs`, `tools/lotus-compiler/src/fees.ts` and `sdk/dart/test/contract_runtime_test.dart`: read `ema_block_cost` from a fee vector's inputs and `min_fee_per_kb` from the vector file's profile. No vector has `ema_block_cost` (schema 9, 5.6), and no rule reads a fee per kilobyte; the profile's `min_fee_per_kb` key is still written, with the value 1000, only so that the file does not change, and goes with the next schema.
  - Clients that take regtest from the registry entry `lotus-v2-regtest-0464de78` of `docs/lotus/network-profiles/v1.json` (`active_profiles.regtest`), or that pin its genesis `1974af31…7afe`: that entry describes a regtest build of November 2026 and is kept so that those clients' tests keep passing. The regtest of the single rule set is the entry `lotus-regtest-40c4d549`. Files: `wallets/vase-web/src/connect-check.js`, `web/lotus-net/hosting/members/mining-profile.mjs`, `sdk/dart/lib/src/v2/regtest.g.dart` and `sdk/dart/test/v2/profile_test.dart`, `sdk/typescript/nakamoto/src/chain/lotus.ts`, `sdk/dart/lib/src/multichain/payment_code.dart`, `sdk/fixtures/vase-v2-regtest/1.json`, `explorer/tests/server.test.mjs`, `explorer/stats/native_regtest_test.go`, `web/lotus-net/hosting/vase-vm/mine-if-stale.sh`, `web/lotus-net/review/checkpoint.sh`. Move each to the new entry; `active_profiles.regtest` can then follow.

## 3. Wire formats

### 3.1 Message header: 28 bytes, 64-bit length

- **Changed:** the length field of every P2P message header.
- **Old → new:** 24 bytes `magic[4] || command[12] || length:u32 || checksum[4]` → 28 bytes `magic[4] || command[12] || length:u64 (little-endian) || checksum[4]`. Other transports:
  - WebTransport (`wt-protocol` token `p2p-v1`): each application message is `length:u64 (little-endian) || flags:u8 || body`, the length counting the flags byte and the body (it was a 4-byte length). The body carries messages with the 28-byte header.
  - WebSocket subprotocol `p2p-lotus` (0.5): one WebSocket message is one P2P message, `id || payload`, where `id` is one byte, or `00` followed by a one-byte name length and the message type name. No magic, no length field and no checksum are on the wire. (Inside the node the same message carries an 8-byte length prefix between the connection manager and the WebSocket socket; a peer never sees it.)
  - The `-capturemessages` files (`msgs_recv.dat`, `msgs_sent.dat`): each record is `time:u64 || command[12] || length:u64 || payload`; the length was 4 bytes.
- **Compatibility:** none. There is no version bump and no new magic.
- **Node:** `CMessageHeader` (`MESSAGE_SIZE_SIZE = 8`, `HEADER_SIZE = 28`, `nMessageSize` a `uint64_t`), `src/protocol.h`; `V1TransportDeserializer::readHeader`, `P2PV2TransportDeserializer`, `CaptureMessageToFile`, `src/net.cpp` and `src/net.h`; `P2P_WS_PROTOCOL_V2`, `src/net_websocket.h`; `P2P_WT_PROTOCOL_V1`, `src/net_webtransport.h`; `doc/p2p-webtransport.md` (commit `47371b567e`).
- **Test:** `test/functional/p2p_invalid_messages.py`, `test/functional/p2p_websocket_block_limits.py`; send a `ping` with the 28-byte header and check the `pong`.

### 3.2 Unsolicited messages: 2 MiB

- **Changed:** what a peer may send without being asked.
- **Old → new:** block-carrying messages could arrive unsolicited up to the block limit → any message a node did not ask for is at most 2 MiB (2,097,152 bytes). A larger one is refused when its header arrives and the sender is disconnected. A larger message is accepted only as the reply to a request the node sent that peer, and only up to what that reply can need:

  | Request the node sent | Reply that may exceed 2 MiB | Bound |
  | --- | --- | --- |
  | `getdata` naming a block (`MSG_BLOCK`) | `block` | the size the block's header declares, plus 2 MiB |
  | `getdata` naming a compact block (`MSG_CMPCT_BLOCK`) | `cmpctblock`, or `block` | the same |
  | `getblocktxn` | `blocktxn` | the same |
  | `getutxoshard` | `utxoshard` | the structure of one shard |
  | `getblockundo` | `blockundo` | the coins the block spends, or what its declared size allows |

  While the node does not yet know the size a block's header declares, the reply is held to 2 MiB too. A `shorttx` reply is never above 2 MiB; a server splits it into several replies.
- **For pools and block submitters:** a block over 2 MiB cannot be pushed over P2P. Announce it and let the node fetch it, or submit it by RPC: `submitblock` with valid RPC credentials has no body size limit (a request without valid credentials is held to 32 MiB).
- **Node:** `MAX_PROTOCOL_MESSAGE_LENGTH`, `src/protocol.h`; `SolicitedReplies`, `SolicitedReplyKind`, `MaxBlockReplyBytes`, `BLOCK_REPLY_ENVELOPE`, `src/net.h`; `ReplyKindsOf`, `SolicitedReplies::OnSend`, `src/net.cpp`; `HTTPBodyLimit`, `src/httpserver.h` (commit `a4304b80b9`).
- **Test:** `test/functional/p2p_v2_large_block_relay.py`.

### 3.3 Block format

- **Changed:** the bytes of a block after the header.
- **Old → new:** `header(134) || CompactSize(tx_count) || tx || tx || …` → `header(134) || tx_count:u32 (little-endian) || { CompactSize(len) || len bytes of transaction } × tx_count`. Each length is written as the shortest CompactSize and each transaction must fill its frame exactly. The header's `size` field is the length of this whole encoding, so it changes too: a block of one transaction of `L` bytes is `134 + 4 + CompactSizeLength(L) + L` bytes.
- **Transaction count:** at most `MAX_BLOCK_TRANSACTIONS = 33,554,432` (2^25). The reader checks the count as soon as it has read the four bytes, before it reads any transaction: a larger count fails decoding with the error "block has more than MAX_BLOCK_TRANSACTIONS transactions", so such a block cannot be decoded and is invalid on every node. The writer refuses to encode such a block with the same error. The bound is the block's own and does not follow `MAX_SIZE`.
- **Node:** `BlockTransactionsFormatter` (`Ser`, `Unser`), `MAX_BLOCK_TRANSACTIONS`, `BLOCK_TX_COUNT_SIZE`, `UnserializeFramedTransaction`, `BlockFramedTxSize`, `src/primitives/block.h` (commits `2b06f8e8b7`, `ce4f95f191`). This is the one reader and the one writer, for the wire and for block files.
- **Affects:** anything that parses raw blocks (`getblock` verbosity 0, block files, P2P `block`), and anything that locates a transaction inside a block by offset: a transaction's position is its first byte, after its length prefix.
- **Test:** `src/test/block_size_limit_tests.cpp` (a count of `MAX_BLOCK_TRANSACTIONS + 1` is refused; 12,000,000 and `MAX_BLOCK_TRANSACTIONS` are not refused for their count); `src/test/lotus_v2_tests.cpp` and `src/test/blockstorage_tests.cpp` (framing). In a client: decode a block fetched with `getblock <hash> 0` and check that the four bytes after the 134-byte header are the transaction count and that the frame lengths add up to the header's `size`.

### 3.4 Block size limit

- **Changed:** the limit is a rule of the chain, not a node setting.
- **Old → new:** `-excessiveblocksize` (default 32,000,000) with `-adaptiveblocksize` → `max(32,000,000, 4 × median)`, the median being the lower median of the sizes declared by the previous 5,040 blocks on the block's own chain, with 0 for each slot before genesis (`median = sorted(window)[(5040 − 1) // 2]`). The product saturates at `2^64 − 1`; there is no other ceiling. Checked at the header: a header that declares more is refused with `bad-blk-size` before the block is fetched. A block whose bytes are not the size its header declares is refused with `bad-blk-size-mismatch`.
- **Constants:** `Consensus::BlockSizeLimitParams`: `floor = 32'000'000`, `multiplier = 4`, `window = 5040`.
- **Node:** `BlockSizeLimit`, `BlockSizeWindowMedian`, `ComputeNextBlockSizeLimit`, `BlockSizeLimitCache`, `src/lotus_v2/block_size_limit.h`; `BlockManager::NextBlockSizeLimit`, `src/node/blockstorage.h`; `ContextualCheckBlockHeader` and `CheckBlock`, `src/validation.cpp`; `Consensus::BlockSizeLimitParams`, `src/consensus/params.h` (commit `82edeed0d0`).
- **Vectors:** `tools/lotus-v2-reference/vectors/block_size_vectors.json`, written by `vectors/gen_block_size_vectors.py`. The node's copy, `src/test/data/block_size_vectors.json`, is byte-identical to it.
- **Test:** run the vectors through the client's implementation; `test/functional/feature_block_size_limit.py`; `src/test/block_size_limit_tests.cpp`. A pool reads the limit from `getblocktemplate` `sizelimit`, never from configuration. Chronik `/status` reports it as `block_size_limit` (field 13: `limit`, `median`, `window`, `height`).

### 3.5 Block and index positions are 64-bit

- **Changed:** block files, undo files, the transaction index and Chronik's index store positions and lengths in 64 bits.
- **Old → new:** `u32` → `u64`. In a block file each record is the 4-byte disk magic, a little-endian `u64` record length, then the block (`BLOCK_SERIALIZATION_HEADER_SIZE` is 12 bytes); undo records have the same 12-byte header and a 32-byte checksum. No protobuf field number changes for this. Chronik's `LotusWireRange.offset` and `length` and `LotusTxWireResponse.total_bytes` are `uint64`; the legacy-shaped `Tx.size` is still `uint32` and `BlockInfo.block_size` is `uint64`.
- **Node:** `BLOCK_SERIALIZATION_HEADER_SIZE`, `UNDO_DATA_DISK_OVERHEAD`, `src/node/blockstorage.h` (commits `f035c5298a`, `008a3cbc0e`, `fb02c2da26`); Chronik `ae2767af12`, `225b166e75`.
- **Test:** clients that read block files directly must read a `u64` record length after the 4-byte disk magic.

### 3.6 Removed P2P behaviour a client might still rely on

- **The 24-byte message header.** Not accepted. The node reads eight length bytes where the old header has a 4-byte length followed by the 4-byte checksum, so an old header does not parse as the sender meant it. Nothing negotiates the old header.
- **Pushing a block of more than 2 MiB unasked.** The sender is disconnected (3.2).
- **The old block encoding** (CompactSize transaction count, unframed transactions). It does not decode (3.3).
- **`MSG_BLOCK_UNDO` (inventory type 6) and `notfound` for a block undo.** The inventory type is removed from `src/protocol.h` (commit `519e8a8009`) and the node never answers a `getblockundo` with `notfound`. What is true at this commit:
  - `getblockundo` and `blockundo` are still messages (`NetMsgType::GETBLOCKUNDO`, `NetMsgType::BLOCKUNDO`, `src/protocol.cpp`). A node serves `getblockundo` when `-serveutxoshards` is on (default on) and the request is within the per-peer rate limit, and replies with one `blockundo`.
  - It sends **no reply at all** when it cannot answer: serving is off, the rate limit is exceeded, the block is unknown, is the genesis block, is not on the active chain, cannot be read from disk, or the node does not hold the parent's state (a pruned node, for one). The requester must use its own timeout and ask another peer.
  - A malformed `getblockundo` disconnects the sender and discourages it (`bad-getblockundo`).
  - A `notfound` that names inventory type 6 is ignored like any unknown type, and a `getdata` that names type 6 is dropped without a reply.
  - **Node:** `V2PeerProtocolHandler::HandleGetBlockUndo`, `src/net/v2_protocol_handler.cpp`; `ProcessGetData` and the `notfound` handler, `src/net_processing.cpp`; the `GetDataMsg` enumeration, `src/protocol.h`.
- **Expired coins in a `blockundo`.** A `blockundo` carries the parent's monetary record and the coins the block's inputs spent that were created before the block (`BlockUndoMessage`, `src/lotus_v2/fast_sync.h`). It no longer carries coins removed by expiry, because no block removes any (7.1).

### 3.7 A new testnet node finds its first peer

- **Changed:** testnet had no seed and no fixed seed, so a fresh `lotusd -testnet` stayed alone until given `-addnode` or `-connect`. Its seed list is now one name, `testnet.lotus.net`, the testnet's public node. It is not a seeder: finding no seeder records under the name, the node connects to the name itself to fetch addresses, on port 11605, and address gossip gives the rest. Mainnet and regtest name no seed.
- **Node:** `CTestNetParams` `vSeeds`, `src/kernel/chainparams.cpp`; `ThreadDNSAddressSeed`, `src/net.cpp`.
- **For operators and test harnesses:** a testnet node started without `-connect=0` or `-dnsseed=0` now dials `testnet.lotus.net`. An isolated test node on testnet must pass one of them.
- **Test:** `dnsseeds_tests/testnet_first_peer`; `test/functional/p2p_seed_first_peer.py`.

### 3.8 A late short-id reply is still accepted

- **Changed:** a `getshorttx` request to the only peer that announced a transaction stays valid for 60 seconds, as a `getdata` for a transaction does; with another announcer it expires after 2 seconds, as before, and a long request is cut to at most 2 seconds when a second announcer appears. A body the peer was asked for is validated and admitted even after its request expired, as long as the node still holds the request; before, a reply later than 2 seconds was dropped and, with one announcer, the transaction was never asked for again. A reply nobody asked for is dropped as before, and the 2 MiB bound on unsolicited messages (3.2) is unchanged.
- **Node:** `SHORTID_REQUEST_PARAMS`, `SHORTID_SOLE_ANNOUNCER_INTERVAL`, `src/net_processing.cpp`; `TX_REQUEST_PARAMS`, `src/node/txdownloadman.h`; `CapRequestExpiry`, `WasRequested`, `src/invrequest.cpp`.
- **Test:** `test/functional/p2p_shortid_late_reply.py`; `txrequest_tests/answer_after_expiry_and_capped_expiry`. A peer implementation that answers `getshorttx` may answer late; it should still split replies so that none passes 2 MiB.

### 3.9 Network-size service bit (`NODE_NETWORK_SIZE`) and `netsize` gossip

- **Changed:** peers now advertise support for network-size estimation via a new service bit and relay verifiable per-block claims to estimate the number of nodes on the network.
- **Old → new:** no service bit or message →
  - **Service bit:** `NODE_NETWORK_SIZE = (1 << 29)` (bit 29; formatted as `"NETWORK_SIZE"` in `serviceFlagToStr`, `src/protocol.h` and `src/protocol.cpp`, commit `2c4e278e44`). Claims are sent only to full-relay peers that advertise this bit; peers without it are never sent `netsize`.
  - **Message `netsize`:** `NetMsgType::NETSIZE` (`p2p-lotus` WebSocket id `60`; travels on WebTransport's block stream, `src/net_webtransport.cpp`, commit `78540cf632`). Each payload is 162 bytes: `{block_hash (32), pubkey (33), gamma (33), c (32), s (32)}`, a Chaum-Pedersen proof produced with the node's persistent secp256k1 key in `<datadir>/netsize_key` (mode `0600`, commit `b248269935`). Claims for a block are sent once a child block is on top of it (commit `1e0bf3c6ad`), over a 64-block window; only improvements to a block's minimum are relayed. An improving claim with an invalid proof is misbehaviour; non-improving claims and claims outside the window are ignored without penalty.
  - **RPC and metrics:** `getnetworkinfo` adds `estimated_network_size` (number, or `null` when fewer than 16 settled blocks at least 3 below the tip have a minimum) and `estimated_network_size_blocks` (number); hidden RPC `getnetworksizeinfo` lists the window (`src/rpc/net.cpp`, commit `1582593310`). Metrics `fullnode_estimated_network_size` (gauge, absent while unknown) and `fullnode_estimated_network_size_blocks` (`src/node/metrics.cpp`, `src/node/metrics_collectors.cpp`).
- **Node:** `NODE_NETWORK_SIZE`, `NetMsgType::NETSIZE`, `src/protocol.h` and `src/protocol.cpp`; `src/net/netsize.h` and `src/net/netsize.cpp`; `src/net/netsize_gossip.h` and `src/net/netsize_gossip.cpp`; `src/rpc/net.cpp`; `doc/p2p-network-size.md` (commits `b248269935`, `2c4e278e44`, `1e0bf3c6ad`, `1582593310`, `78540cf632`).
- **Test:** `test/functional/p2p_network_size_estimate.py`; `src/test/netsize_tests.cpp`; `src/test/netsize_gossip_tests.cpp`; `test/functional/p2p_node_network_limited.py`. A custom P2P client that does not implement `netsize` must leave bit 29 clear; one that implements it must handle message id 60 on `p2p-lotus`.

## 4. Transactions

### 4.1 Version 7 only

- **Changed:** the inherited transaction versions are gone outside regtest.
- **Old → new:** versions 1, 2 and 7 → version 7 only on mainnet and testnet, the coinbase included (`bad-txns-version`). Regtest also accepts 1 and 2 for its inherited tests (`allowLegacyTransactions`, set only in the regtest parameters). No legacy coin can be created on mainnet or testnet. `-coinbaseversion` is refused at start-up outside regtest ("-coinbaseversion applies to regtest only."), and the mining RPCs refuse a coinbase version other than 7 where legacy transactions are not allowed.
- **Node:** `ContextualCheckTransaction`, `src/consensus/tx_verify.cpp`; `allowLegacyTransactions`, `src/consensus/params.h` and `src/kernel/chainparams.cpp`; the `-coinbaseversion` check, `src/init.cpp`.
- **Test:** a version 2 transaction is refused on testnet; pool software builds a version 7 coinbase.

### 4.2 Input kind 04, the expired spend

- **Changed:** a fourth input kind.
- **Old → new:** input kinds `01` spend, `02` coinbase, `03` mint → those and `04` expired spend. Encoding, 41 bytes:

  ```text
  prev_txid   32 bytes
  prev_index  u32 little-endian
  sequence    u32 little-endian, must be ffffffff
  flags       04
  ```

  Nothing follows the flags byte: no path index, no witness, no script, no coinbase data. The core and full encodings of the input are the same bytes. The transaction ID commits to the kind byte.
- **Decoding rules:** an input whose flags byte is not 1, 2, 3 or 4 fails decoding ("input flags"). A kind 04 input whose sequence is not `ffffffff` fails decoding ("expired spend carries no authorization"). These are codec errors: the transaction does not deserialize, so it never reaches a validation reject reason.
- **Validity:** only in a block whose height is at or above the coin's expiry height; earlier it is refused as `bad-txns-input-not-expired`, in a block and in the mempool. In every other respect the input is a spend: the coin's whole native value, or its token amount, enters the transaction and the coin leaves the coin set. The other input rules apply unchanged (`bad-txns-inputs-missingorspent`, `bad-txns-inputs-duplicate`, `bad-txns-premature-spend-of-coinbase`).
- **Cost:** 82 cost units, which is 2 for each of its 41 bytes and nothing else. The static script charge is summed over the witnesses of kind 01 and kind 03 inputs only (`TransactionStaticInvocationCost` skips every other kind), and a kind 04 input has no witness. It counts as a coin spent for the removal discount (5.2): `CoinsRemoved` counts kinds 01 and 04.
- **Relay:** a transaction whose inputs are all kind 04 relays like any other version 7 transaction, where standard transactions are required too. The mempool skips the inherited standardness rules for a transaction by its version, 7, in both admission paths; it no longer looks for an input with a witness, which an expired spend does not have. A sweep needs no ordinary spend input beside the expired ones. Before commit `bb7841827d` such a transaction was refused as `scriptpubkey`. Node: `src/validation.cpp`; `test/functional/feature_expired_spend.py` now requires standard transactions and relays a sweep of five expired coins in one transaction.
- **Every decoder must accept it:** a transaction decoder that only allows flags 1 to 3 cannot decode a block that contains an expired spend. Check the TypeScript, Rust, Dart and Python codecs, the compiler and the explorer. Client code status is in 0.3.
- **Node:** `InputWire`, `ReadInput`, `src/lotus_v2/transaction.cpp`; `Input::SpendsCoin`, `src/lotus_v2/transaction.h`; `CheckExpiredSpend`, `CoinsRemoved`, `src/consensus/tx_verify.cpp`; `CTxIn::IsExpiredSpend`, `src/primitives/transaction.h`; `Coin::IsExpired`, `src/coins.h`; `TransactionStaticInvocationCost`, `src/lotus_v2/vm.cpp` (commit `04729e86f4`).
- **Chronik:** a spent output's `LotusSpendInfo.expired` (field 3) is true when the spending input was a kind 04 input.
- **Test:** `test/functional/feature_expired_spend.py`; the reference model's `tools/lotus-v2-reference/tests/test_expired_spend.py`.

### 4.3 Transaction size: at most 33,554,432 bytes

- **Changed:** the 1,000,000-byte limit is removed, and the bound that remained has a name.
- **Old → new:** `bad-txns-oversize` above 1,000,000 bytes → `bad-txns-oversize` above `MAX_TX_SIZE` = 33,554,432 bytes (2^25), a consensus rule on the serialized transaction. The reject reason is the old one; the number is new. The value is the one the block reader already enforced implicitly, through the general bound on a decoded length, so no block that was valid becomes invalid. The block reader now compares each transaction's frame length (3.3) with this constant: a block that frames a larger transaction cannot be decoded and is invalid on every node.
- **In relay:** a `tx` message is unsolicited, so a transaction of more than 2 MiB (3.2) cannot be sent to a peer; between 2 MiB and 33,554,432 bytes it reaches a block only through the miner's own node. Chronik's broadcast routes take a request body of at most 2,097,216 bytes ("413: Request body exceeds maximum size of 2097216 bytes").
- **Other bounds:** 256 inputs and 256 outputs (`MAX_TX_INPUTS`, `MAX_TX_OUTPUTS`: `bad-txns-too-many-inputs`, `bad-txns-too-many-outputs`), the witness caps of `DefaultTxProfile` (script 10,000 bytes, 65,535 arguments of at most 8,192 bytes, 64 siblings) and coinbase data of at most 8,192 bytes. Those caps alone would allow a transaction of about 81 MB, so the size rule is the one that binds. The lower bound is unchanged: a transaction under 100 bytes is refused (`bad-txns-undersize`).
- **Node:** `MAX_TX_SIZE`, `src/consensus/consensus.h`; `CheckTransactionCommon`, `src/consensus/tx_check.cpp`; `BlockTransactionsFormatter::Unser`, `src/primitives/block.h`; `MAX_PROTOCOL_MESSAGE_LENGTH`, `src/protocol.h`; `MAX_TX_INPUTS`, `MAX_TX_OUTPUTS`, `DefaultTxProfile`, `src/lotus_v2/transaction.h`; `ParseProtobufRequest`, `chronik/native/include/chronik/native/http.h`.
- **Test:** replace any client-side 1,000,000-byte check with 33,554,432, or remove it. Chronik's legacy `Tx.size` is `uint32`.

### 4.4 Sequence numbers and relative locks

- **Changed:** which sequence values a version 7 input may carry, and which of them mean "no relative lock".
- **Old → new:** in the inherited rule, bit 31 set disables the relative lock and every 32-bit value is encodable → in a version 7 transaction:
  - A kind 01 (spend) input's sequence is either `ffffffff`, or a value with bits only in positions 0 to 15 and 22 (mask `0x0040ffff`). Any other value fails decoding ("spend authorization"): it is an encoding error, not a lock that is ignored.
  - Only `ffffffff` means no relative lock (`InputHasNoRelativeLock`). Every other encodable value is a relative lock: bits 0 to 15 are the amount and bit 22 selects time over height, as in the inherited rule.
  - Kind 02 (coinbase), 03 (mint) and 04 (expired spend) inputs must carry `ffffffff`. A mint input has no relative lock.
- **Node:** `InputWire`, `src/lotus_v2/transaction.cpp`; `InputHasNoRelativeLock`, `CalculateSequenceLocks`, `src/consensus/tx_verify.cpp`.
- **Test:** a builder that writes `fffffffe`, or any value with bit 31 set other than `ffffffff`, produces a transaction that does not decode; a builder that writes `00000000` produces a relative lock of zero blocks, not "no lock". Check that the client writes `ffffffff` wherever it wants no relative lock. `src/lotus_v2/test_transaction.cpp`.

### 4.5 `CHECKMULTISIG`, opcode `c4`

In the node at `44e9532708`.

- **Changed:** the new script engine has a multisignature opcode. Byte `c4` was an unassigned success byte (`OP_SUCCESS_196`): a script containing it used to succeed without running, and no standard transaction could contain it. It now runs. 227 opcode bytes are assigned and 29 are success bytes (were 226 and 30).
- **Old → new:** none → `bitfield sig_1 … sig_m key_1 … key_n N(m) N(n) CHECKMULTISIG → Boolean`, with `1 ≤ m ≤ n ≤ 64`. The rule in full is [P03](decisions/vm-semantics.md#checkmultisig).
  - **How a wallet builds an m-of-n output.** The script is the n 32-byte x-only keys, each as a 33-byte push (`20` then the key), then the constant m, the constant n, then `c4`. A constant from 1 to 16 is the one byte `4d + value` (`4e` is 1, `5d` is 16); above 16 it is a 16-byte push, `10` then the value as 16 little-endian bytes. A 2-of-3 is `20 <k1> 20 <k2> 20 <k3> 4f 50 c4`, 102 bytes. Hash the script as a leaf and pay to it as to any other script (a type-0 address of the one-leaf root). Keep the key order: it is the order the bitfield and the signatures refer to.
  - **How a wallet spends it.** The witness reveals the script, an empty proof for a one-leaf tree, and the arguments `bitfield, sig_1, …, sig_m` in that order. The bitfield is exactly `ceil(n / 8)` bytes; bit `i` (bit `i mod 8` of byte `i / 8`, least significant bit first) selects key `i + 1`; exactly m bits are set and none at or above n. For a 2-of-3: `03` for keys 1 and 2, `05` for keys 1 and 3, `06` for keys 2 and 3. The signatures are in ascending key order, each made exactly as a `CHECKSIG` signature for this input and witness (64 bytes, or 65 with a partial-mode byte). The bitfield and the signatures are not covered by any signature and are not part of the TxID, so the signers can be chosen after the transaction is built and signatures can be collected in any order.
  - **Failure, not false.** A wrong bitfield, signatures in the wrong order, a signature that does not verify and a mix of real and abstain (64 zero bytes) signatures all fail the script. Only m abstain signatures give false.
  - **Price.** 210 cost units for each of the m signatures, on top of 1 per script byte and 2 for each push or constant, provided m and n are the two constants directly before `c4`; otherwise 13,440 (64 signatures). The script above is charged `(33n + 3) + 2(n + 2) + 210m`: 532 for 2-of-3, 812 for 3-of-5, 2,842 for 11-of-15. An input's cost is that plus 2 per witness byte: 1,006, 1,548 and 5,284 for a 237-, 368- and 1,221-byte witness.
  - **The node builds these scripts.** `createmultisig m [keys] native` returns the type-0 address of the one-leaf tree of exactly this script and the script itself as `redeemScript`: for the 2-of-3 of the keys with secrets 1, 2 and 3 it returns `20 79be…1798 20 c604…9ee5 20 f930…36f9 4f 50 c4` and `rxpi1qkryteylg6s8m9y4ptk39vdxvpyatuk07t6qhprn78gxyv63camvs742695jn` on regtest. It takes up to 64 compressed keys, keeps the order given, uses each key's x coordinate, and refuses an uncompressed key ("A native multisig address takes compressed public keys") and two keys with one x coordinate ("Duplicate multisig key"). `native` is the default on mainnet and testnet; on regtest the default is `legacy` (`NativeMultisigDestination`, `IsNativeAddressType`, `src/rpc/util.cpp`; `createmultisig`, `src/rpc/misc.cpp`). The node wallet adds, funds and signs such addresses (9.5). The leaf-per-signer-set convention (`xpimulti/1`) is a client convention; the node has no code for it. The [treasury guide](guides/treasury-multisig.md) compares the two.
  - **Compiler.** `checkmultisig(bitfield, sig_1, …, sig_m, pk_1, …, pk_n)` returns `Bool`; m and n come from the argument types ([language reference](lotus-language.md)). The compiler prices it as the node does.
- **Opcode and cost tables to update.** Anything that classifies bytes, disassembles scripts or computes a script charge needs the new entry:
  - `docs/lotus/tools/opcodes.json`, the registry: done. Its SHA-256 is now `2312264073aa234ddf9ac09da2fe38b3e6a57381580f216200615d3f674d2c86`; a client that pins the hash updates it.
  - `tools/lotus-compiler/src/opcodes.ts` and `src/vm-cost.ts`: done.
  - `tools/lotus-v2-reference` (`vm.py`, `vm_cost.py`, `approved_cost.py`): done.
  - `sdk/dart/lib/src/v2/vm_cost.dart`, the Dart SDK's copy of the static charge: **to do.** It has no entry for `c4`, so it prices a `CHECKMULTISIG` at the default 2 instead of `210 · m`. It also tracks one preceding instruction, where the count rule above reads the two instructions before the opcode. As it stands it underprices every `CHECKMULTISIG` script, and a fee computed from it is too low and is refused.
  - `sdk/typescript/nakamoto/src/lotus/template.ts`: holds the fixed key and key-hash templates only, with no general opcode table. Nothing breaks; a multisig template is an addition if the wallet wants one.
  - The TypeScript, Rust and Python SDKs have no script-charge calculator of their own and no table of the new engine's opcodes. The opcode tables in `sdk/typescript/nakamoto/src/script.ts`, `sdk/dart/lib/script/opcodes.dart` and `sdk/rust/legacy-v1` are for the inherited script and other chains; they do not change.
  - The explorer shows scripts as hex and takes costs from the node; it has no table to update.
- **Node:** `case 0xc4` and `CheckTransactionSignature` in `Machine::Execute`, `GenesisAssigned`, `ApprovedVmCostProfile`, `src/lotus_v2/vm.cpp`; `MultisigCounts` and `PriceSelector`, `src/lotus_v2/vm_cost.inc`; `VM_OPCODE_REGISTRY_SHA256`, `src/lotus_v2/vm.h` (merged into staging as `5e775f558c`). RPC `getvmprofile` lists `c4` as assigned.
- **Test:** `tools/lotus-v2-reference/vectors/checkmultisig_vectors.json` (the node's copy is `src/test/data/checkmultisig_vectors.json`): 71 signed spends, each with the transaction, the coin, the three signing messages, `valid` and `static_cost`. A client that executes scripts checks `valid`; one that prices them checks `static_cost`; one that signs checks `messages`. The file was regenerated with the labels of 0.5 and the two copies are byte-identical. Node tests: `src/test/vm_checkmultisig_tests.cpp`, `test/functional/feature_checkmultisig.py`.

### 4.6 Output bounds: 4 branches, 6 paths, 227 bytes

- **Changed:** the node bounds an output at 4 branches (was 16), 6 paths (was 16) and 227 bytes (was 812, or 844 with a state root): 195 bytes for the largest stateless output plus a 32-byte state root. An output past any bound does not encode or decode, so a transaction that holds one does not deserialize, and a block that holds one is invalid. A path holds at most 4 indices, each below the output's branch count. The bounds were tightened in node commit `5afe220263`.
- **Rule:** an output has at most 4 branches and 6 paths and is at most 227 bytes; a native coin record is at most 298 bytes. [Consensus](consensus.md) C09 states the bounds and how 227 is reached; the owner decided them as the launch rule on 2026-12-13 ([decision history](decisions/history.md)). A spend carries at most 4 witnesses and a path index below 6.
- **Node:** `MAX_OUTPUT_BRANCHES`, `MAX_OUTPUT_PATHS`, `MAX_OUTPUT_BYTES`, `src/lotus_v2/output.h`; the encoder and decoder, `src/lotus_v2/output.cpp`; the coin compressor, `src/compressor.h`; Chronik's copy, `chronik/bitcoinsuite-core/src/lotus_v2.rs`.
- **Test:** `src/lotus_v2/test_output.cpp` `FixedVectors`: the largest output, 4 branches and 6 paths with a token and a state root, is exactly 227 bytes; a branch count of 5 is refused. The reference model's `tools/lotus-v2-reference/fixtures/outputs-v1.json` holds the largest outputs, 195 and 227 bytes, as valid rows, and 5 branches, 7 paths and 228 bytes as invalid rows; the node decodes the transactions holding the valid rows and refuses the others. A client's encoder refuses what the node refuses.

## 5. Cost and fees

### 5.1 Transaction cost

- **Changed:** the size surcharge is removed.
- **Old → new:** `C_tx = L + ((L × L) >> 18)` → `C_tx = L = 2 × bytes + the static charge of every script the transaction reveals`. Nothing else enters: no surcharge for size, and no term for coins read, keys read or tree depth. Both terms are read from the transaction alone; the coins it spends play no part, so a client can compute the cost before it looks up any coin.
  - Bytes: the transaction's full serialized size; 2 cost units each (`WIRE_BYTE_COST`).
  - Static charge: summed over the witnesses of spend (kind 01) and mint (kind 03) inputs. A spend witness with an empty script is charged one signature check. Coinbase and expired-spend inputs add nothing.
  - Examples from the fee vectors: the standard 287-byte key-hash payment is `2 × 287 + 256 = 830` cost units (was 832); a 100-input key-hash consolidation of 18,161 bytes is 61,922 (was 76,548); a 505-byte token transfer is 1,502.
- **Node:** `TransactionLinearCost`, `WIRE_BYTE_COST`, `src/lotus_v2/block_cost.h` and `block_cost.cpp`; `TransactionStaticInvocationCost`, `ApprovedVmCostProfile`, `src/lotus_v2/vm.cpp`; `LaunchLinearCost`, `src/validation.cpp`; `V2TransactionLinearCost` (the cached entry point every caller uses), `src/primitives/block.cpp` (commits `91cd04d8b9`, `00d5564879`). There is no function named `TransactionEffectiveCost`; `BlockEffectiveCost` in `src/lotus_v2/monetary.cpp` sums transaction costs and adds no surcharge.
- **Client status:** 0.3.
- **Test:** the `vectors` rows of the fee vectors (5.6): `size_bytes` and `cost.transaction_cost_cu` for each template.

### 5.2 The relay fee

- **Changed:** one fee rule for every way a transaction reaches a node, and one set of published numbers.
- **Old → new:** three rates for RPC submissions (admission, peer relay, recommended) and a fixed 1 atom per byte → one fee, the same from a peer, `sendrawtransaction`, `testmempoolaccept`, the batch RPCs, the node's wallet and Chronik broadcast:

  ```text
  fee = token_burn + max(floor_fee, cost_fee − dust × coins_removed)

  token_burn    = 2 × dust × token_outputs
  cost_fee      = ceil(C_tx × rate / 1000)
  floor_fee     = ceil(C_tx × floor_rate / 1000)
  coins_removed = max(0, coins_spent − coins_created)
  ```

  `rate` and `floor_rate` are integers in atoms per 1,000 cost units and `dust` is the dust limit in atoms (5.3 says which value of each). `coins_spent` counts the inputs that spend a coin (kinds 01 and 04; a coinbase input and a mint input spend none). `coins_created` counts the outputs that become coins (every output that is not a burn output). `token_outputs` counts the outputs that carry a token, burn outputs included. The discount takes the cost part down to `floor_fee` and no further; the token burn is never discounted. Fee means native inputs less all native outputs; value sent to a burn output is an output, not fee.

  How the two rates are made, for the block built on a tip, with `M / D` the consensus floor of 5.7 at `C = recent_block_cost`:

  ```text
  rate       = max(1, floor(4 × 1000 × M / D))        RELAY_FLOOR_MULTIPLE = 4
  floor_rate = ceil(1000 × M / D)
  recent_block_cost = 2 × floor((sum of the sizes declared by the last 8 blocks ending at the tip) / 8)
  ```

  With `recent_block_cost` 0 at the launch index, the quiet case of the fee vectors: `rate` 14,800 and `floor_rate` 3,700, so the standard payment owes 12,284 atoms (0.012284 XPI). Both rise when recent blocks have been full. A running chain's recent cost is never 0: the window counts the declared size of every block in it, the genesis block's too while it is among the last 8. A regtest node at height 2 publishes `recent_block_cost` 186, `floor_feerate_per_kcu` 3,701 and `indexed_feerate_per_kcu` 14,800; the standard payment still owes 12,284 atoms. Compare a node with the vectors by its inputs, not by assuming a zero cost.
- **Refusal:** `indexed-fee-too-low`, with the debug text `required=<atoms> paid=<atoms> rate=<accepted rate>`. If the node cannot price, the refusal is `indexed fee floor unavailable`. The `rpc-fee-hysteresis-insufficient` reason and the `(required_fee_sats=…)` suffix are gone from the node.
- **Cap on a broadcast:** when the caller names no maximum, a node refuses a fee above 100 times what it requires (`max-fee-exceeded`). This applies to `sendrawtransaction` and the batch RPCs, to the native PSBT wallet RPC and to Chronik broadcast.
- **Nothing bypasses it:** a transaction returned by a reorganisation or reloaded from disk is priced the same way, and a fee delta set with `prioritisetransaction` does not count toward it.
- **Node:** `IndexedRelayRates`, `IndexedRelayFee`, `IndexedFloorFee`, `RELAY_FLOOR_MULTIPLE`, `src/lotus_v2/monetary.h` and `monetary.cpp`; `V2RecentBlockCost`, `V2_RECENT_FULLNESS_BLOCKS`, `V2IndexedRelayFee`, `V2IndexedFeeToPay`, `GetV2IndexedFeeRate`, `src/validation.cpp` and `validation.h`; `CoinsRemoved`, `TokenOutputBurn`, `src/consensus/tx_verify.cpp`; `DEFAULT_MAX_INDEXED_FEE_MULTIPLE`, `src/validation.h`.
- **Test:** `test/functional/p2p_indexed_fee_relay.py`, `chronik_indexed_fee.py`, `wallet_native_send_indexed_fee.py`; `src/test/indexed_fee_tests.cpp` (runs the shared fee vectors). One atom below the fee is refused on every path, the fee itself is accepted.

### 5.3 Which rate: the ten-tip window

- **Changed:** the published rate is not the tip's rate.
- **Old → new:** a published number was the tip's → the window is the tip and its 9 ancestors (`V2_INDEXED_FEE_WINDOW = 10`; fewer where the node does not hold the state of older blocks). For each number the node publishes the value that is safe for a wallet and holds a transaction to the value that is lenient:

  | Number | Published (a wallet computes with this) | Accepted (the node admits and relays at this) |
  | --- | --- | --- |
  | Relay rate | highest of the window | lowest of the window |
  | Floor rate | highest of the window | lowest of the window |
  | Dust limit, in the removal discount | the tip's (the dust limit of the next block) | highest of the window |
  | Dust limit, in the token burn | the tip's | the tip's: no window |
  | Dust limit, for output values (section 6) | the tip's | the tip's: no window |

  A fee without token outputs, computed from the published numbers at some tip, stays acceptable while that tip is inside the window: for the next 9 blocks, on the same branch or on one that forked inside the window. The token burn is a consensus amount of the next block and rises at once when the dust limit does.
- **Where published:**

  | Number | RPC `getfeerateinfo` | Chronik `/status` |
  | --- | --- | --- |
  | Relay rate, published | `indexed_feerate_per_kcu` | `fee_rate.atoms_per_kcu` (field 11, sub-field 1) |
  | Relay rate, accepted | `indexed_feerate_accepted_per_kcu` | not published |
  | Floor rate, published | `floor_feerate_per_kcu` | `fee_rate.floor_atoms_per_kcu` (sub-field 3) |
  | Floor rate, accepted | `floor_feerate_accepted_per_kcu` | not published |
  | Dust limit of the next block | `dust_limit` | `dust_limit_atoms` (field 14) |
  | Dust limit accepted in the discount | `indexed_dust_limit_accepted` | not published |
  | Tip the numbers were computed on | `indexed_feerate_height`, `rent_height` | `fee_rate.height` (sub-field 2) |
  | Recent fullness and capacity | `recent_block_cost`, `block_cost_capacity` | not published |

  All `getfeerateinfo` fields are optional: the indexed fields are present on every network and absent only when the node cannot price (`getfeerateinfo`, `src/rpc/mempool.cpp`). In Chronik, `fee_rate` is absent when the node cannot price, and `dust_limit_atoms` and `rent_atoms_per_block_q32` are present exactly when `fee_rate` is.
- **Node:** `GetV2IndexedFeeRate`, `V2IndexedFeeRate`, `V2_INDEXED_FEE_WINDOW`, `src/validation.cpp` and `validation.h`; `getfeerateinfo`, `src/rpc/mempool.cpp`; `AbcHost::GetIndexedFeeRate`, `chronik/native/hosts/abc/abc_host.cpp`; `LotusFeeRate`, `LotusStatusResponse`, `chronik/chronik-proto/proto/lotus_index.proto` (commit `0dd9baa62b`).
- **Test:** `test/functional/p2p_launch_fee_rate_window.py`. A wallet never computes with the `…accepted…` fields; they are for diagnosis.

### 5.4 The index

- **Changed:** the rate, the dust limit and the rent come from one index, measured against a moving reference.
- **Old → new:** fixed atom constants, and for a time an index against a constant set at genesis → each indexed amount is its launch constant times `factor = sqrt((S / S_ref) × (R / W))`, with `S` the subsidy the next block pays, `W` the tip's own work, `R` the reference work (the average of per-block work carried over `2^19` blocks, the one the tail subsidy is paid against) and `S_ref = 12,413,580,322,265` atoms, the subsidy of a launch network's first block. As one exact integer expression, for a launch constant `amount`:

  ```text
  N      = floor(floor(amount^2 × S × R / W) / S_ref)
  result = the least integer whose square is at least N      (rounded up)
  ```

  The floor base rate, the dust limit and the rent are each `max(1, result)`.
- **Launch values** (the launch profile; mainnet, testnet and regtest share them): floor base rate 3,700 atoms per 1,000 cost units (`FEE_FLOOR_BASE_PER_KCU`), relay rate four times the floor, so 14,800 on a quiet chain; dust limit 10,000 atoms (`profile.dust_limit = ATOMS_PER_XPI / 100`); rent 1 atom per block per coin (`rent_atoms_per_block_q32` = 4,294,967,296). At a network's genesis state the factor is 1. It moves from the first block on. Testnet genesis has bits `0x1d050000` and work 858,993,459 (`chainwork` of `getblockheader` at height 0), and follows genesis-anchored ASERT with no minimum-difficulty exception.
- **Rule for clients:** read the numbers from the node; do not compute the index and do not hard-code the launch values.
- **Node:** `IndexedAmount`, `IndexReferenceSubsidy`, `SubsidyIndex`, `FeeFloorBaseRate`, `IndexedDustLimit`, `IndexedRentPerBlock`, `LaunchMonetaryProfile`, `src/lotus_v2/monetary.cpp` (commit `b3b6a70845`).
- **Test:** the `rate_vectors` rows of the fee vectors, for a client that does compute it.

### 5.5 Fee burn and the coinbase entitlement

- **Changed:** the expiry bounty is gone from the coinbase, and the token burn follows the dust limit.
- **Old → new:** entitlement `S + floor(G/2) + Bounty` → `S + floor((F − T_tok) / 2)`: the subsidy plus half of the fees left after the token burn, rounded down. The other half, rounded up, burns. `F` is the sum of the block's transaction fees and `T_tok` the sum of their token burns. Token burn per token output: twice the dust limit of the block that includes the transaction, 20,000 atoms at a 10,000-atom dust limit (was a fixed 1,092 atoms). A coinbase may claim less than its entitlement; nothing requires it to.
- **Reject reasons:** a transaction whose fee is below its token burn makes the block invalid, `bad-txns-fee-floor`; a coinbase that claims more than the entitlement, `bad-cb-amount`.
- **Node:** `CoinbaseEntitlement`, `TokenOutputBurn`, `AdvanceMonetary`, `src/lotus_v2/monetary.h` and `monetary.cpp`; `CheckV2BlockIssuance`, `src/validation.cpp` (commit `5b30c3c2c3`).
- **Test:** `test/functional/feature_launch_issuance.py`; `getblocktemplate` `coinbasevalue` equals the entitlement; the `consensus_block_alone` object of each `vectors` row (`burned_fees_atoms`, `coinbase_payout_atoms`).

### 5.6 Fee vectors

- **Where:** one shared file, `tools/lotus-v2-reference/vectors/fee_vectors.json`, written by `tools/lotus-v2-reference/vectors/gen_fee_vectors.py`. The node's copy is `src/test/data/fee_vectors.json`; the node checks the hashes in the file as well as the numbers (`src/test/indexed_fee_tests.cpp`). Clients read the shared file; none keeps a private copy.
- **Schema:**
  - On `docs/testnet-reset` (commits `a92be07244`, `0f8f3c1cb9`), the top-level `schema` string is `lotus/fee-vectors/11` (SHA-256 `82b149b67bbfb0ea70def8eb7c5071164c31707dc6c00d0e5d64424092cfc421`). Schema 11 replaces the unrealistic proof-of-work-limit testnet scenario (which cannot occur with `fPowAllowMinDifficultyBlocks = false`) with a genesis-anchored ASERT testnet chain mined at 30-minute block spacing (block 1 keeps `0x1d050000`; block 115 eases to `0x1d0ac7ec`). **Node re-pin pending merge** (the node's `src/test/data/fee_vectors.json` on `staging/testnet-reset` at `0d62c87770` is still schema 10 until the node re-pin merges).
  - On `staging/testnet-reset` (`0d62c87770`, commit `30f09b28ad`), `src/test/data/fee_vectors.json` is schema `lotus/fee-vectors/10` (SHA-256 `7e8385706303e30aa5d37f0d8ac8ba9473f839d2856e48ac429c8a8a41426bb3`), which priced the testnet scenarios at the testnet's own genesis work, the work of `0x1d050000` (858,993,459). The mainnet and regtest rows did not change. The node's readers require the pinned schema string (`src/test/indexed_fee_tests.cpp`, `src/lotus_v2/monetary_test/check_reference.py`). Amounts, costs above `2^53`, work and index terms are decimal strings; sizes, counts and per-transaction cost units are JSON numbers.
- **Top-level members:**
  - `schema`, `generator`, `status`, `rules`, `rule`, `conventions`, `formulas`, `derived`: text. `formulas` states every formula the rows are computed with.
  - `profile`: the launch constants: `wire_byte_cu` 2, `dust_limit` 10000, `fee_floor_exponent` 10, `fee_floor_base_per_kcu` 3700, `relay_floor_multiple` 4, `max_coinbase_bytes` 10000, `genesis_tail`, `index_tail`, `ref_shift` 19, `tail_formula_version` 2, `genesis_work`, `boot_shift` 22, `chain_id`, `min_fee_per_kb`.
  - `reference_subsidy` (`"12413580322265"`), `rent_atoms_per_block` (1), `rent_shift` (32), `broadcast_fee_cap_multiple` (100).
  - `rate_vectors` (17 rows): the published numbers for a chain state. Fields: `name`, `network` (`mainnet`, `testnet`, `regtest-launch`), `description`, `genesis_work`, `monetary_state_hex` (the 92-byte record), `subsidy`, `tip_work`, `reference_work`, `reference_subsidy`, `index_reduced`, `index_approx`, `floor_base_per_kcu`, `block_size_limit`, `recent_block_cost`, `floor_rate_per_kcu`, `rate_per_kcu`, `dust_limit_atoms`, `rent_per_block_q32`.
  - `fee_rule_vectors` (440 rows): the relay fee on its own. Fields: `rate_vector`, `rate_per_kcu`, `floor_rate_per_kcu`, `transaction_cost_cu`, `token_outputs`, `token_burn_atoms`, `coins_spent`, `coins_created`, `coins_removed`, `dust_limit_atoms`, `floor_fee_atoms`, `removal_discount_atoms`, `fee_atoms`.
  - `fee_floor_vectors` (216 rows): the consensus floor of 5.7, for block size limits of 32,000,000, 1,000,000,000 and 3,400,000,000 bytes and a range of block costs. Fields: `rate_vector`, `network`, `monetary_state_hex`, `subsidy`, `floor_base_per_kcu`, `block_size_limit`, `block_cost_cu`, `numerator` (`M`), `denominator` (`D`), `floor_rate_per_kcu`, and `transactions`, a list of `{transaction_cost_cu, floor_fee_atoms}`.
  - `vectors` (34 rows): whole signed transactions. Fields: `name`, `transaction_kind`, `template`, `scenario`, `description`, `scenario_description`, `size_bytes`, `transaction_hex`, `txid`, `spent_coins`, `cost` (`invocation_charges_cu`, `invocation_charges_derived`, `linear_cost_cu`, `transaction_cost_cu`), `network`, `inputs` (the fields of a rate vector row), `rate_per_kcu`, `floor_rate_per_kcu`, `cost_fee_atoms`, `token_outputs`, `token_burn_atoms`, `coins_spent`, `coins_created`, `coins_removed`, `floor_fee_atoms`, `removal_discount_atoms`, `relay_fee_atoms`, `fee_paid_atoms`, and `consensus_block_alone` (a block of the transaction and a coinbase that claims its whole entitlement: `coinbase_hex`, `coinbase_size_bytes`, `fee_floor_atoms`, `burned_fees_atoms`, `required_underclaim_atoms`, `coinbase_payout_atoms` and the block's cost and size limit). Each transaction pays exactly `relay_fee_atoms`.
- **Client status:** 0.3. A reader written for an earlier schema must be updated to schema 11 and must fail on any other schema string instead of skipping.
- **Test:** run every row of `fee_rule_vectors`, `fee_floor_vectors` and `vectors`; a client that computes the index also runs `rate_vectors`.

### 5.7 The consensus fee floor

- **Changed:** a block is invalid if one of its transactions pays too little. Before, only relay asked a fee.
- **Old → new:** no consensus fee beyond the token burn → every transaction of a block other than the coinbase pays, beyond its token burn, at least `ceil(c × M / D)` atoms, with `c` its cost and

  ```text
  K = 2 × block size limit of the block, in bytes     (getfeerateinfo block_cost_capacity, for the next block)
  C = the sum of the costs of the block's transactions, coinbase excluded
  M = base × K^10 + 2000 × S × C^9
  D = 1000 × K^10
  ```

  `S` is the subsidy the block pays and `base` the indexed base rate in atoms per 1,000 cost units, 3,700 at launch; both are fixed by the parent block's state (RPC `getblockmonetarystate` of the parent: `next_subsidy`, a decimal string, and `next_fee_floor_base_per_kcu`). A transaction meets the floor exactly when `(fee − token_burn) × D >= c × M`. No fraction is rounded before the final `ceil`. Use arbitrary-precision integers: at a 32,000,000-byte limit `K^10` has 260 bits and `M` up to 288, and both grow with the limit. `C` may exceed `K` when scripts are costly; the same expression holds. A block that holds only its coinbase owes nothing. The rate is flat while a block is mostly empty and rises with the ninth power of its fullness; summed over a block at capacity the transactions owe two subsidies on top of the base rate. From the vectors, at the mainnet genesis state and a 32,000,000-byte limit: the 830-unit payment owes 3,071 atoms in an empty block's terms (`C = 0`), 631,933 at `C = 32,000,000` and 321,980,311 at `C = 64,000,000`.
- **Refusal:** a block is refused as `bad-txns-fee-below-floor`. The same rule set refuses a coinbase of more than 10,000 serialized bytes as `bad-cb-size` (8.6). The mempool's refusal is unchanged (`indexed-fee-too-low`).
- **What a wallet does:** nothing new on a quiet chain: it pays the relay fee of 5.2 from the published numbers, whose rate is four times the floor of a block as full as recent blocks. When blocks fill, both published rates rise, and a wallet that reads them for each payment follows. A wallet must not keep the rates across blocks beyond the ten-tip window (5.3).
- **What `getblocktemplate` does:** it returns a set that meets the floor. The assembler takes the candidates in descending order of `(fee − token burn) / cost`, keeps the longest run from the top in which the last member still meets the floor at the run's total cost, then drops every transaction that spends an output of a dropped one. The fee used is the transaction's own fee: a delta set with `prioritisetransaction` does not count, and there is no exemption for a miner's own transactions. A candidate whose fee does not cover its token burn is never selected.
- **What a pool or any software that selects its own transactions does:** the same selection. Adding a transaction raises the floor for every transaction already chosen; removing one never raises it. A pool that takes the template's transactions unchanged, or removes transactions from it, needs no code.
- **Node:** `FeeFloorFor`, `FeeFloor::Fee`, `FeeFloor::Meets`, `SelectAtFeeFloor`, `FEE_FLOOR_EXPONENT`, `FEE_FLOOR_BASE_PER_KCU`, `MAX_COINBASE_BYTES`, `AdvanceMonetary`, `src/lotus_v2/monetary.h` and `monetary.cpp`; the block check `CheckV2BlockIssuance`, `src/validation.cpp`; `node::SelectForFeeFloor`, `BlockAssembler::SelectAtFeeFloor`, `BlockAssembler::TrimToFeeFloor`, `src/node/miner.cpp`; `getblockmonetarystate`, `src/rpc/blockchain.cpp` (commit `5c2c126f2e`).
- **Test:** the `fee_floor_vectors` rows (5.6); `test/functional/feature_launch_fee_floor.py`; `src/lotus_v2/test_monetary.cpp`.

### 5.8 The wallet fee formula

A wallet computes the fee of a transaction from three published numbers, read together from one response, and from the transaction itself.

- **The three numbers:**

  | Number | RPC `getfeerateinfo` | Chronik `/status` | Type |
  | --- | --- | --- | --- |
  | `rate`: relay rate, atoms per 1,000 cost units | `indexed_feerate_per_kcu` | `fee_rate.atoms_per_kcu` | RPC: JSON number. Chronik: `uint64`, a decimal string in JSON |
  | `floor_rate`: floor rate, atoms per 1,000 cost units | `floor_feerate_per_kcu` | `fee_rate.floor_atoms_per_kcu` | the same |
  | `dust`: dust limit of the next block, atoms | `dust_limit` | `dust_limit_atoms` | the same |

- **From the transaction:** `C_tx`, its cost (5.1: `2 × bytes + static script charge`, of the final signed bytes); `token_outputs`, the outputs that carry a token; `coins_spent`, the inputs of kind 01 or 04; `coins_created`, the outputs that are not burn outputs.
- **The fee:**

  ```text
  token_burn    = 2 × dust × token_outputs
  cost_fee      = ceil(C_tx × rate / 1000)
  floor_fee     = ceil(C_tx × floor_rate / 1000)
  coins_removed = max(0, coins_spent − coins_created)
  fee           = token_burn + max(floor_fee, cost_fee − dust × coins_removed)
  ```

- **Rounding:** both products round up, each on its own; nothing else rounds. All terms are integers; use 128-bit or arbitrary-precision arithmetic, as `C_tx × rate` can pass 64 bits.
- **The token burn:** twice the dust limit for each token output, added after the `max`. It is not discounted and is not part of what the floor compares.
- **The removal discount:** each coin the transaction removes from the coin set (spends more than it creates) takes one dust limit off `cost_fee`. A transaction that creates as many coins as it spends, or more, gets none. Only a transaction that removes coins needs `floor_rate`; for every other transaction `cost_fee >= floor_fee` already, since `rate` is four times the floor it was derived from.
- **The minimum:** `floor_fee` is the least a transaction pays for its cost, whatever discount it earns. There is no other minimum on a launch network: no per-kilobyte rate applies (5.9). `rate` and `floor_rate` are never zero.
- **The maximum:** a broadcast without an explicit limit is refused above 100 times the fee the node requires (`max-fee-exceeded`).
- **Change and fixed point:** the fee depends on the cost, and the cost on whether there is a change output. Compute the fee for the final shape; if the change would be below `dust`, drop the change output and recompute (section 6).
- **How long it holds:** 5.3. Recompute from a fresh response if the transaction is not broadcast within 9 blocks, and at once for a transaction with token outputs if `dust` has changed.
- **Worked examples, checked against the shared fee vectors** (mainnet genesis state: `rate` 14800, `floor_rate` 3700, `dust` 10000):

  | Vector | `C_tx` | Token outputs | Spent, created | `cost_fee` | `floor_fee` | Discount applied | Fee |
  | --- | --- | --- | --- | --- | --- | --- | --- |
  | `keyhash-payment-1in-2out` (287 bytes) | 830 | 0 | 1, 2 | `ceil(830 × 14800 / 1000)` = 12,284 | 3,071 | 0 | 12,284 |
  | `token-transfer` (505 bytes) | 1,502 | 2 | 2, 3 | 22,230 | 5,558 | 0 | 40,000 + 22,230 = 62,230 |
  | `keyhash-consolidation-100in-1out` (18,161 bytes) | 61,922 | 0 | 100, 1 | 916,446 | 229,112 | 99 × 10,000 = 990,000 offered, 687,334 used | 229,112 (the floor) |

  With fuller blocks (`keyhash-payment-1in-2out@I=1,F=1/2`: `rate` 3045459, `floor_rate` 761365) the same payment owes `ceil(830 × 3045459 / 1000)` = 2,527,731 atoms. All 440 `fee_rule_vectors` rows and all 34 `vectors` rows reproduce from this formula.
- **Node:** `IndexedRelayFee`, `src/lotus_v2/monetary.cpp`; `V2IndexedFeeToPay` (the published-value form the node's own wallet uses), `src/validation.cpp`; the `getfeerateinfo` help text, `src/rpc/mempool.cpp`; the `LotusFeeRate` comment, `chronik/chronik-proto/proto/lotus_index.proto`.
- **Test:** `fee_rule_vectors` (`fee_atoms`) and `vectors` (`relay_fee_atoms`) of 5.6.

### 5.9 Fee settings that no longer apply

- **`-minrelaytxfee`:** removed. The option is not registered, so a node given it does not start (section 10). The mempool asks the indexed relay fee and nothing else (5.2).
- **`getmempoolinfo` `minrelaytxfee`, `getnetworkinfo` `relayfee`:** removed. Read `getfeerateinfo`.
- **`-blockmintxfee`:** still read by the block assembler (default 1,000 atoms per kB, `DEFAULT_BLOCK_MIN_TX_FEE_PER_KB`): a mempool transaction below that rate per byte is left out of the node's own templates. It is not a consensus rule and does not replace the fee floor of 5.7. Node: `BlockFitter::isBelowBlockMinFeeRate`, `src/node/blockfitter.cpp`.
- **`-dustrelayfee`:** still parsed; it feeds only the inherited standardness check (`IsStandardTx`), which the mempool skips for every version 7 transaction (4.2). The dust limit that applies to native outputs is the consensus one of section 6.
- **Per-byte fee estimation:** a fee computed as bytes times a rate per kilobyte (`estimatefee`, `estimatesmartfee`, `feerate_sats_per_kb`) is not the relay fee on the indexed networks. A client that still pays by size will be refused with `indexed-fee-too-low` whenever the result is below the fee of 5.8.
- **Removed reject reasons and names:** `rpc-fee-hysteresis-insufficient`, the `(required_fee_sats=…)` error suffix, the constant `RELAY_RATE_SCALE` and the function `IndexedFeeRatePerKcu` (its name survives only in a comment in `src/validation.h`; the function is `IndexedRelayRates`).

### 5.10 What the fee floor asks as a block fills

This states the consequence of the rule of 5.7 in numbers. It proposes nothing.

- **The rule.** A block whose transactions other than the coinbase cost `C` in total owes, summed over those transactions and beyond their token burns,

  ```text
  total floor = base × C / 1000 + 2 × S × (C / K)^10        atoms
  K = 2 × block size limit                                   cost units
  ```

  with `S` the subsidy the block pays, in atoms, and `base` the base rate in atoms per 1,000 cost units. Each transaction of cost `c` owes `ceil(c × (base × K^10 + 2000 × S × C^9) / (1000 × K^10))` atoms, so every transaction of a block pays the same rate, and that rate is set by the whole block's cost.
- **At launch, on mainnet and testnet.** `S` = 12,413,580,322,265 atoms (12,413,580.322265 XPI, the subsidy of block 1), `base` = 3,700, and the block size limit is its floor of 32,000,000 bytes, so `K` = 64,000,000 cost units. The limit cannot leave the floor before height 2,521 (3.4). The standard payment is the 287-byte key-hash payment of 830 cost units (5.1). Computed with the reference model's own function (`fee_floor`, `tools/lotus-v2-reference/lotus_v2_reference/monetary.py`) on the genesis state of each network; the two networks give the same numbers.

  | Block cost `C` | Standard payments that fill it | Floor rate, atoms per 1,000 cost units | Fee one standard payment owes, atoms | Fee one standard payment owes, XPI | Total floor of the block, XPI | Total floor as a share of the subsidy |
  | --- | --- | --- | --- | --- | --- | --- |
  | 830 (the payment alone) | 1 | 3,700 | 3,071 | 0.003071 | 0.003071 | 0.00000002% |
  | 0.1 K = 6,400,000 | 7,710 | 3,701 | 3,072 | 0.003072 | 23.682483 | 0.0002% |
  | 0.25 K = 16,000,000 | 19,277 | 5,180 | 4,300 | 0.004300 | 82.877026 | 0.0007% |
  | 0.5 K = 32,000,000 | 38,554 | 761,365 | 631,933 | 0.631933 | 24,363.674067 | 0.196% |
  | 0.75 K = 48,000,000 | 57,831 | 29,130,881 | 24,178,632 | 24.178632 | 1,398,282.276151 | 11.26% |
  | K = 64,000,000 | 77,108 | 387,928,086 | 321,980,311 | 321.980311 | 24,827,397.444530 | 200.002% |

  Units: cost in cost units, fees in atoms (1 XPI = 1,000,000 atoms), totals in XPI rounded up to the atom. The floor rate is rounded up to the whole atom per 1,000 cost units as `getfeerateinfo` prints it; the fees are computed from the exact ratio.
- **Reading the table.** Up to a quarter of capacity the floor is the base rate and a payment owes about 0.003 XPI. From half of capacity the second term governs: it grows as the tenth power of `C / K`, and at `C = K` the block's transactions together owe twice the block's subsidy, plus the base term. `C = K` is not the byte limit: a wire byte costs 2 cost units and scripts add to that, so 77,108 standard payments are 22.1 MB of the 32 MB limit. `C` may exceed `K`, and the same expression holds.
- **What follows for clients.**
  - The fee to pay is not a constant and not a slow-moving rate: read it for each transaction (5.2). The relay rate a node publishes is four times the floor at the fullness of the last 8 blocks, taken as the highest of the last 10 tips (5.3).
  - The fee of one payment at half of capacity is about 206 times the fee on a quiet chain, and at `C = K` about 105,000 times. A quote of that size is the rule, not an error of the node.
  - A miner or pool that fills a template past about half of capacity includes only transactions that pay the floor at the block's own cost; the node's template does this (5.7, 8.2). Software that adds transactions to a template itself recomputes the floor at the new `C`, because adding a transaction raises what every transaction of the block owes.
  - Both terms follow the chain: `S` is the next block's subsidy and `base` is indexed (5.2), and `K` follows the block size limit, which is four times the median declared size of the last 5,040 blocks once that exceeds the floor (3.4). The table is the launch state only.
- **Node:** `FeeFloorFor`, `FEE_FLOOR_EXPONENT`, `FEE_FLOOR_BASE_PER_KCU`, `src/lotus_v2/monetary.h`; the help text of `getblockmonetarystate` gives the same formula.
- **Test:** the fee vectors' fee floor rows (5.6) hold the floor at named shares of capacity: `keyhash-payment-1in-2out@I=1,F=1/2` has `floor_rate` 761365, the 0.5 K row above.

## 6. Dust limit

### 6.1 The dust limit is consensus and moves

- **Changed:** the smallest native output is a consensus rule that follows the index.
- **Old → new:** a fixed 546 atoms, as relay policy → the indexed dust limit of the block that includes the transaction, computed from the parent block's committed monetary state: `max(1, IndexedAmount(parent, profile.dust_limit, rounded up))` (5.4). Launch value in the node's launch profile: `profile.dust_limit = ATOMS_PER_XPI / 100` = 10,000 atoms (0.01 XPI), in `LaunchMonetaryProfile`, shared by mainnet, testnet and regtest (2.5).
- **What is checked:** in a version 7 transaction, every output that is neither a token output nor a burn output (output flag bits `0x01` and `0x02` both clear) holds at least the dust limit. Otherwise the transaction is invalid: `bad-txns-vout-dust`. Coinbase outputs are held to it too, so a pool's smallest payout is bounded by it. Burn outputs may hold zero. Token outputs are not held to it; they pay the token burn instead, which is twice the same limit (5.5).
- **Where it is checked:**
  - In a block: `ConnectBlock`, `src/validation.cpp`, runs `CheckNativeOutputMinimum` over every transaction of the block, the coinbase included, at the dust limit `V2DustLimitAfter(parent)`. The block is refused with the transaction's reason, `bad-txns-vout-dust`.
  - In the mempool: `ContextualCheckTransactionForCurrentBlock`, `src/consensus/tx_verify.cpp`, checks a transaction against the dust limit of the next block, `V2DustLimitAfter(tip)`. If the node does not hold the tip's state, the refusal is `dust-limit-unavailable`.
  - The same limit is the unit of the token burn in `AdvanceMonetary`, `src/lotus_v2/monetary.cpp`, and of the removal discount in the relay fee (5.2).
- **It can rise before a transaction confirms.** When a new tip raises the limit, the mempool removes every transaction that has an output below the new limit, or whose fee no longer covers its token burn at the new limit, together with its descendants (`CTxMemPool::RemoveBelowDustLimit`; nothing is removed when the limit falls or stays). An output of exactly the published limit is not guaranteed to stay valid: give small outputs a margin, and rebuild and rebroadcast after an eviction. There is no ten-tip window for output values or for the token burn (5.3).
- **Where to read it:** RPC `getfeerateinfo` `dust_limit` (JSON number, atoms, the limit of the next block; computed on the tip named by `rent_height`); Chronik `/status` `dust_limit_atoms` (field 14, `optional uint64`, present when `fee_rate` is; the tip is `fee_rate.height`). `getfeerateinfo` `indexed_dust_limit_accepted` is the highest limit of the ten-tip window and is used only in the removal discount; do not size outputs with it.
- **Gone:** the 546-atom constant, and `-dustrelayfee` as the rule for native outputs (5.9). A client that hard-codes 546 builds outputs the node refuses.
- **Node:** `IndexedDustLimit`, `LaunchMonetaryProfile`, `src/lotus_v2/monetary.cpp`; `V2DustLimitAfter`, `src/primitives/block.cpp`; `CheckNativeOutputMinimum`, `ContextualCheckTransactionForCurrentBlock`, `src/consensus/tx_verify.cpp`; the block check in `ConnectBlock`, `src/validation.cpp`; `CTxMemPool::RemoveBelowDustLimit`, `src/txmempool.cpp`; `getfeerateinfo`, `src/rpc/mempool.cpp` (commit `88e8f30b4f`).
- **Client status:** 0.3.
- **Test:** `test/functional/feature_expired_spend.py` checks an output one atom below the limit against the mempool and a block. The `rate_vectors` rows of the fee vectors give `dust_limit_atoms` for each chain state (10,000 at each network's genesis state; 7,072, 14,143 and 20,000 at index one half, 2 and 4). In a client: change outputs, sweep outputs and split outputs are never below the limit read from the node.

## 7. Coin expiry

### 7.1 Coins expire

- **Changed:** what happens to an old coin.
- **Old → new:** each block removed up to 1,024 expired coins on its own, burned their value and paid the miner 2,000 atoms each; a spend of an expired coin was invalid even when its owner signed it → nothing is removed, burned or paid. A coin has an expiry height fixed when it is created. Before and after it, the owner spends the coin normally. In a block at that height or later, anyone may also spend it with an expired-spend input (4.2): the coin's whole value enters the spending transaction, which pays its fee out of it like any other, so the spender's outputs receive the value less that fee.
- **Lifetime:** `min_blocks + floor(fee_share × 2^32 / rent)`, at most `max_blocks`, where `fee_share` is the creating transaction's fee divided by the number of coins it creates, rounded down, and `rent` is the rent rate of the creating block in atoms times `2^32` (7.4 has the exact steps). Mainnet and testnet (`MAIN_UTXO_LIFESPAN`): `min_blocks` 262,980 (365.25 days at 120 seconds), `max_blocks` 21,024,000 (29,200 days, about 80 years), rent constant 1 atom per block before the index. Regtest (`REGTEST_UTXO_LIFESPAN`): 1,000, 21,024,000 and 1. A coinbase coin lives `max_blocks`. Value sent to a burn output buys no lifetime. The expiry is stored with the coin and later rent rates do not move it.
- **The rent rate:** `max(1, IndexedAmount(parent, rent_atoms_per_block × 2^32, rounded up))` of the creating block's parent state (5.4): 4,294,967,296 at launch, which is one block per atom of fee share. Every network, regtest included, indexes it (2.5).
- **Removed with the sweep:** the reject reason `bad-txns-input-expired`; `gettxoutsetinfo` `block_info.cleaning_bounty` and `block_info.unspendables.expired`; expired coins in block undo data and in the `blockundo` message (3.6). The coin statistics index is at format version 4 (`NATIVE_INDEX_VERSION`).
- **Node:** `ComputeCoinTerms`, `ComputeUtxoLifespanBlocks`, `ComputeUtxoExpirationHeight`, `IndexedRentLifetime`, `RentRate`, `INDEXED_RENT_SHIFT`, `MAIN_UTXO_LIFESPAN`, `REGTEST_UTXO_LIFESPAN`, `src/lotus_v2/sparse_state.h`; `IndexedRentPerBlock`, `src/lotus_v2/monetary.cpp`; `CoinTermsOf`, `TransactionFee`, `CTransaction::CoinOutputCount`, `src/primitives/transaction.cpp`; `V2RentRateAfter`, `src/primitives/block.cpp`; `CheckExpiredSpend`, `src/consensus/tx_verify.cpp`; `Coin::GetExpirationHeight`, `src/coins.h` (commits `04729e86f4`, `e7ea001e56`).
- **Test:** `test/functional/feature_expired_spend.py`; `src/lotus_v2/test_sparse_state.cpp`.

### 7.2 Reading the rent and a coin's expiry

- **Changed:** new fields.
- **Old → new:**
  - RPC `getfeerateinfo` (all optional; absent when the node does not hold the tip's state):
    - `rent_atoms_per_block_q32`: string, a decimal integer: atoms one coin pays for each block beyond the minimum lifespan, times `2^32`, for a coin created in the next block.
    - `rent_atoms_per_block`: string, the same rate in atoms per block per coin, rounded down to 12 decimal places, for display.
    - `rent_min_blocks`, `rent_max_blocks`: numbers, the network's lifespan bounds.
    - `rent_height`: number, the height of the tip the rent rate and `dust_limit` were computed on.
    - A field named `rent_blocks_per_atom_q64` existed only on an integration branch and never in a release; it is not in the node. A client that used it must switch to `rent_atoms_per_block_q32`, which is the inverse quantity at another scale.
  - RPC `gettxout`: `expiryheight` (number, no underscore), present only for a confirmed coin; absent for a coin still in the mempool.
  - RPC `scantxoutset`: `unspents[].expiryheight` (number).
  - Wallet RPC `listunspent`: `expiryheight` (number, optional), from the node's record of the coin.
  - Chronik `/status`: `coin_lifespan` (field 12, `LotusCoinLifespan`: `height` 1, `target_block_interval_seconds` 2, `min_blocks` 3, `max_blocks` 4) and `rent_atoms_per_block_q32` (field 15, `optional string`). `LotusCoinLifespan` carries no rent field.
  - Chronik coins: `expiry_height`, `optional uint64`, on `LotusOutputRecord` (field 16, `lotus_index.proto`), `ScriptUtxo` (field 14) and `Utxo` (field 10, both `chronik.proto`). Section 11.2 has the routes.
- **Node:** `getfeerateinfo`, `src/rpc/mempool.cpp`; `gettxout`, `scantxoutset`, `src/rpc/blockchain.cpp`; `listunspent`, `src/wallet/rpcwallet.cpp`; `AbcHost::GetCoinLifespan`, `AbcHost::CoinExpiryHeights`, `chronik/native/hosts/abc/abc_host.cpp`; `AttachCoinExpiry`, `chronik/native/ext/lotus_v2/http/explorer_routes.cpp`.
- **Test:** at a network's genesis state `rent_atoms_per_block_q32` is `"4294967296"`; `test/functional/chronik_coin_expiry.py`, `chronik_script_utxos.py`, `chronik_scripthash.py`.

### 7.3 Renewing coins: `planCoinRenewal`

- **Changed:** a wallet must renew coins before they expire, or anyone may take them.
- **What a renewal is:** an ordinary owner-signed spend of the coins that are due into a new output of the wallet's own. The new coin gets a new expiry from the block that includes the renewal (7.4); a higher fee buys a longer life. Nothing in the node marks a transaction as a renewal.
- **What a planner needs:** for each coin, its `expiry_height` and value (and whether it carries a token); the tip height and the target block interval, to turn heights into time (`coin_lifespan.height`, `coin_lifespan.target_block_interval_seconds`); `coin_lifespan.min_blocks` and `max_blocks`; `rent_atoms_per_block_q32`, to price extra life; and the three fee numbers of 5.8 (`fee_rate.atoms_per_kcu`, `fee_rate.floor_atoms_per_kcu`, `dust_limit_atoms`), to price the transaction and to keep its output above the dust limit. A renewal that merges several coins into one removes coins, so the removal discount of 5.8 applies to it.
- **Client code status:** 0.3.

### 7.4 The expiry formula as a Chronik client needs it

**The expiry of a coin a client is about to create.** Read `/status` once and use these fields of that one response:

| Symbol | `/status` field | Type |
| --- | --- | --- |
| `min_blocks` | `coin_lifespan.min_blocks` (field 12, sub-field 3) | `uint64` |
| `max_blocks` | `coin_lifespan.max_blocks` (field 12, sub-field 4) | `uint64` |
| `rent_q32` | `rent_atoms_per_block_q32` (field 15) | `string`, a decimal integer; parse as a big integer |
| `tip` | `fee_rate.height` (field 11, sub-field 2), the tip the rent was computed on; `coin_lifespan.height` is the tip when the lifespan was read | `uint64` |

In Proto3 JSON every `uint64` is a decimal string. `rent_atoms_per_block_q32` is present exactly when `fee_rate` is.

Steps, all in integers:

```text
fee        = (sum of the native values of the coins the transaction spends)
             − (sum of the native values of all of its outputs)
coins      = the number of its outputs that become coins
fee_share  = floor(fee / coins)                         0 if coins = 0
extension  = floor(fee_share × 2^32 / rent_q32)
lifespan   = max_blocks                 if extension >= max_blocks − min_blocks
             min_blocks + extension     otherwise
expiry     = H + lifespan
```

- **Fee.** Inputs less all outputs, burn outputs counted among the outputs: value placed on a burn output is destroyed, is not fee and buys no lifetime. Only native value enters: a coin or an output that carries a token contributes its token amount to the token totals and nothing to this sum. The token burn (5.5) is not an output; it is part of the fee, so the atoms a transaction pays as token burn do count toward `fee_share`. The node takes the fee from one function for block validation, the mempool and the state tree (`TransactionFee`), and does not subtract `TokenOutputBurn` before `ComputeCoinTerms`.
- **Coins created.** Every output that is not a burn output, token outputs included (`CTxOut::CreatesCoin`: burn flag `0x02` clear and no unspendable legacy script). Every coin of one transaction gets the same `fee_share` and the same expiry.
- **Rounding.** Both divisions round down. `fee_share × 2^32` needs more than 64 bits.
- **The cap.** `lifespan` never exceeds `max_blocks`. The extension that reaches the cap is `max_blocks − min_blocks` = 20,761,020 blocks on mainnet and testnet.
- **Which height.** `H` is the height of the block that includes the transaction, not the tip and not the height at which it was built or broadcast. The earliest possible value is `tip + 1`.
- **Which rent.** The rent rate is that of the including block, fixed by its parent's state. The published `rent_atoms_per_block_q32` is the rate for the block built on `tip`. A transaction included later is priced at that later block's rate, which the index may have moved, so the result computed before confirmation is an estimate: exact if the transaction enters block `tip + 1`, otherwise off by `H − (tip + 1)` blocks and by any change of the rate. There is no ten-tip window for rent.
- **Coinbase coins.** `expiry = H + max_blocks`, whatever the block's fees. Coinbase coins pay no rent.
- **After confirmation, do not recompute.** Read the coin's `expiry_height`; it is the node's own record.
- **Example.** At launch `rent_q32` = 4294967296. The standard payment pays 12,284 atoms (5.8) and creates 2 coins: `fee_share` = 6,142, `extension` = 6,142, `lifespan` = 262,980 + 6,142 = 269,122 blocks. Each of its two coins expires at `H + 269,122`.

**The expiry of an existing coin.** Read it; never derive it from the coin's age.

| Source | Field | When present |
| --- | --- | --- |
| Chronik `LotusOutputRecord` (`lotus_index.proto`) | `expiry_height`, field 16, `optional uint64` | for a coin the node holds unspent; absent for spent outputs and burn outputs |
| Chronik `ScriptUtxo` (`chronik.proto`) | `expiry_height`, field 14, `optional uint64` | absent for a UTXO still in the mempool (its expiry is set by the block that confirms it), for a coin the node no longer holds, and on a node without coin expiry |
| Chronik `Utxo` (`chronik.proto`) | `expiry_height`, field 10, `optional uint64` | the same |
| RPC `gettxout` | `expiryheight` | confirmed coins only |
| RPC `scantxoutset` | `unspents[].expiryheight` | always |
| Wallet RPC `listunspent` | `expiryheight` | optional |

Chronik fills the field from the node's coin record (`AbcHost::CoinExpiryHeights` reads `Coin::GetExpirationHeight`), not from a second formula. The coin can be taken by anyone in a block of height `expiry_height` or higher; a wallet that wants to keep it must have a renewal confirmed in a block below that height. A spent output whose `LotusSpendInfo.expired` is true was taken that way.

- **Node:** `ComputeCoinTerms`, `ComputeUtxoLifespanBlocks`, `IndexedRentLifetime`, `src/lotus_v2/sparse_state.h`; `IndexedRentPerBlock`, `src/lotus_v2/monetary.cpp`; `CoinTermsOf`, `TransactionFee`, `CTransaction::GetValueOut`, `CTransaction::CoinOutputCount`, `src/primitives/transaction.cpp`; `CTxOut::CreatesCoin`, `src/primitives/transaction.h`; the call in `ConnectBlock`, `src/validation.cpp`; `GetV2IndexedFeeRate` (the `rent` member), `src/validation.cpp`; `AbcHost::GetIndexedFeeRate`, `AbcHost::GetCoinLifespan`, `AbcHost::CoinExpiryHeights`, `chronik/native/hosts/abc/abc_host.cpp`; `LotusCoinLifespan`, `LotusStatusResponse`, `LotusOutputRecord`, `chronik/chronik-proto/proto/lotus_index.proto`.
- **Test:** `test/functional/chronik_coin_expiry.py`; `test/functional/feature_expired_spend.py` (regtest: coins live 1,000 blocks plus one block per atom of fee share at the flat rate); the `rent_per_block_q32` values of the fee vectors' `rate_vectors` for a client that computes the rate.

## 8. Mining and the coinbase

All of this section describes the node at `44e9532708`. Amounts named `*_sats` or documented "in satoshis" are atoms.

### 8.1 Coinbase split

- **Changed:** how a coinbase is divided, and who enforces it.
- **Old → new:** miner fund and a staking share of the subsidy → of whatever the coinbase claims (at most the entitlement of 5.5): 25% to the staking reward winner (`STAKING_REWARD_RATIO = 25`), 25% to the treasury slate (`TREASURY_REWARD_RATIO = 25`), the rest to the miner. Each quarter is `floor(25 × claim / 100)`.
  - **Not consensus.** The split is enforced by Avalanche block policy. A node applies the two policies only when it is out of initial block download and has an established quorum; it then parks a block that breaks one (`policy-bad-staking-reward`, `bad-cb-treasury-reward`). A node without a quorum enforces neither.
  - **Without a quorum winner** the staker's quarter stays with the miner: 75% miner, 25% treasury. The treasury is still paid, to the network's default slate (the fund address of 2.4, weight 1), or to the slate stakers voted once a quorum has one.
  - **Shares too small.** A staking quarter below the block's dust limit (6.1) is not paid and stays with the miner. The treasury quarter is divided over the slate in proportion to the slate's values, the remainder going to the first output (`ScaleTreasuryOutputs`).
  - **What the policies accept.** Staking: some coinbase output pays the winner's script at least the staking quarter of the coinbase's total output value. Treasury: for each slate output, a distinct coinbase output pays its script at least its scaled amount, the quarter being taken of the coinbase's total output value. Output order is not checked.
  - **Payees are scripts paid through native outputs.** A version 7 coinbase pays a payee script through a native output whose single branch is the leaf of that script (`V0LeafOutput`). The node orders its own coinbase miner, staker, treasury.
  - Mainnet and testnet have both shares on by default (`enableStakingRewards`, `enableTreasury`); regtest has both off, and tests turn them on with `-avalanchestakingrewards=1 -avalanchetreasury=1`.
- **Node:** `GetCoinbasePayees`, `SplitCoinbaseClaim`, `PayCoinbaseShares`, `src/node/miner.cpp`; `StakingRewardsPolicy::operator()`, `GetStakingRewardsAmount`, `src/policy/block/stakingrewards.cpp`; `TreasuryPolicy::operator()`, `GetTreasurySlate`, `GetTreasuryRewardsAmount`, `ScaleTreasuryOutputs`, `src/avalanche/treasury.cpp` (`src/policy/block/treasury.h` only includes `avalanche/treasury.h`); the policies are installed in `Chainstate::ConnectTip`, `src/validation.cpp`, under `avalanche->isQuorumEstablished()`.
- **Test:** `test/functional/abc_mining_coinbase_split.py` (75/25 before a quorum, 50/25/25 after, and a quorum node parking a block that keeps the stakers' quarter); `src/avalanche/test/stakingrewards_tests.cpp`, `src/avalanche/test/treasury_tests.cpp`.

### 8.2 `getblocktemplate`

- **Old → new:**
  - `minerfund` is gone, in both shapes. No field of that name exists in `src/rpc/mining.cpp`.
  - `treasuryrewards` (always present): array of `{ "script": hex, "amount": integer atoms }` in coinbase order, the least each treasury output must pay when the coinbase claims `coinbasevalue`; empty when the block owes the treasury nothing.
  - Staking reward, present only when the node has a quorum winner and the quarter is at least the dust limit. Its place depends on `-simplegbt`:
    - without `-simplegbt` (the default): `coinbasetxn.stakingrewards = { "payoutscript": { asm, hex, type, reqSigs, addresses }, "minimumvalue": integer atoms }`;
    - with `-simplegbt=1`: top-level `stakingrewards = { "script": hex, "amount": integer atoms }`.
    Both amounts are pushed as 64-bit integers of atoms. The help text types them `STR_AMOUNT`, but the value is not a decimal XPI amount.
  - `coinbasevalue`: integer atoms, the most the coinbase may claim (the entitlement of 5.5). Read it as a 64-bit integer.
  - `sizelimit`: was the constant 32,000,000 → the consensus block size limit of this block (3.4), equal to `block_size_limit` of `getmininginfo`. `sigchecklimit`: `floor(sizelimit / 141)` (`BLOCK_MAXBYTES_MAXSIGCHECKS_RATIO`).
  - `bits`: 8 hex digits. On mainnet and testnet it is always the ASERT target (8.4); only regtest replaces it for a late block.
  - `transactions[].fee`: integer atoms. `transactions` holds only what meets the fee floor together (5.7), so it can be shorter than the mempool when blocks are filling. Omitted in `compact_template` mode.
  - Unchanged in name and present: `capabilities`, `version`, `previousblockhash`, `templateid`, `subtreearoot`, `merkleroot`, `stateroot`, `headerhex`, `coinbasetxhex`, `chainid`, `blocksize`, `coinbaseaux`, `coinbasetxn`, `longpollid`, `target`, `mintime`, `mutable`, `noncerange`, `curtime`, `height`, and `rtt` when `-enablertt` is set (the default; 8.8 says what a miner must do with it).
- **Node:** `getblocktemplate`, `TreasuryRewardsToUniv`, `src/rpc/mining.cpp`; fee floor selection in `BlockAssembler::SelectAtFeeFloor` and `BlockAssembler::TrimToFeeFloor`, `src/node/miner.cpp`; `GetMaxBlockSigChecksCount`, `src/consensus/consensus.h`.
- **Test:** build a coinbase from a template that pays every entry of `treasuryrewards` and, when present, the staking reward, and submit it to a node with a quorum. `test/functional/abc_mining_coinbase_split.py` reads `treasuryrewards`; `test/functional/feature_launch_costly_block.py` checks that the template holds only what meets the floor.

### 8.3 Pool fee

- **Old → new:** the built-in pool's fee was 0 → `-poolfeepercent` defaults to `5` (`DEFAULT_POOL_FEE_PERCENT = "5"`): an exact decimal percentage from 0 to 100 with at most two decimals, held as basis points. The fee is `floor(miner share × basis points / 10000)` of the miner's share of the coinbase, that is, after the staking reward and the treasury; a fee below the dust limit is not taken and stays with the workers. It is paid to `-poolfeeaddress`, whose default is the network's fund address (2.4, `defaultPoolFeeScript`). The default is read once at start-up: a treasury vote does not move it.
- `-pooladdress` is still required. It is the payout address for the `default` worker, symbolic worker labels and `sub:` workers, and it must be a native address of the running network. Without it no job is created (`payout_ready` false, `payout_error` "Native pool requires an explicit -pooladdress for this network"). With a non-zero fee and no usable fee address the error is "The pool fee needs a native -poolfeeaddress for this network".
- A job and `getpoolinfo` report the terms: `operator_fee_bps` (integer), `operator_address` (string, empty when the fee is 0); a job also reports `operator_commission_sats` and `worker_reward_sats` (integer atoms).
- **Node:** `MiningPoolManager::Configure`, `ParseOperatorFeePercent`, `OperatorCommission`, `src/node/mining_pool.cpp`; `DEFAULT_POOL_FEE_PERCENT`, `src/node/mining_pool.h`; `SetDefaultFundPayee`, `src/kernel/chainparams.cpp`; option text in `src/init.cpp`.
- **Test:** `test/functional/mining_pool_operator_commission.py`; `doc/mining-pool.md` in the node states the terms.

### 8.4 Difficulty and time

- **Old → new:** testnet allowed an easiest-target block when a block came late → no exception on testnet or mainnet (`fPowAllowMinDifficultyBlocks = false` on both). Every block after genesis takes the ASERT target anchored on the genesis block: its target and time, a spacing of 120 seconds and a half-life of two days (`nDAAHalfLife = 2 * 24 * 60 * 60`). A header's target follows from its height, its parent's time and the genesis block alone.
  - Testnet genesis `nBits` is `0x1d050000`, about 859 million hashes a block (858,993,459, the testnet work anchor `kTestnetMonetaryProfile`). Mainnet genesis `nBits` is `0x1a280830`.
  - Regtest keeps `fPowAllowMinDifficultyBlocks = true` and never retargets (`fPowNoRetargeting = true`).
  - The timestamp rule is unchanged: later than the median of the previous 11 blocks (`time-too-old`), at most 7,200 seconds ahead of the node's clock (`MAX_FUTURE_BLOCK_TIME`, `time-too-new`).
- **Node:** `CMainParams`, `CTestNetParams`, `CRegTestParams`, `src/kernel/chainparams.cpp`; `GetNextWorkRequired`, `src/pow/pow.cpp`; `kTestnetMonetaryProfile`, `src/lotus_v2/monetary.cpp`.
- **Test:** `src/pow/test/v2_asert_anchor_tests.cpp` (testnet genesis bits and the absence of the exception). Testnet mining software must not wait for a minimum-difficulty block; remove any such code path.

### 8.5 Script budget of a block

- **Changed:** a block rule a template builder must respect.
- **Old → new:** none → the scripts of one block may be charged in total at most 2 cost units per byte of the block size limit (`BLOCK_MAXBYTES_SCRIPT_COST_RATIO = 2`): 64,000,000 at a limit of 32,000,000 bytes. The budget scales with the limit of 3.4, not with the block's own size. A transaction's script charge is its cost less 2 per byte (5.1). A block over the budget is refused with `bad-blk-script-cost` before any coin is read or any script runs. It applies on every network (2.5).
- **Node:** `GetMaxBlockScriptCost`, `src/consensus/consensus.h`; `V2BlockScriptCostWithinBudget`, called from `Chainstate::ConnectBlock`, `src/validation.cpp`; `V2TransactionScriptCost`, `src/primitives/block.h`; the node's own builder keeps to it in `BlockFitter::setBlockSizeLimit`, `src/node/blockfitter.cpp`.
- **Test:** `test/functional/feature_launch_issuance.py` submits a block one script over the budget and expects `bad-blk-script-cost`; `src/test/lotus_v2_static_cost_bound_tests.cpp` checks the budget values; `test/functional/feature_launch_costly_block.py` checks that a template stays within it. A pool that selects its own transactions counts script cost beside size.

### 8.6 Maximum coinbase size

- **Changed:** two block rules a coinbase builder must respect.
- **Old → new:**
  - **Coinbase size.** No limit beyond 256 outputs → a coinbase is at most 10,000 bytes of plain serialized size (`MAX_COINBASE_BYTES = 10'000`). A block whose coinbase is larger is refused with `bad-cb-size`, on every network (2.5).
  - **Coinbase data.** The data field of the version 7 coinbase input is at most 8,192 bytes; a longer one is refused with `bad-cb-length`. The node has no named constant for it: the literal `8192` is in `CheckCoinbase` and in the transaction codec. When the field is present it is not empty. The 10,000-byte cap still bounds the whole coinbase, so data and outputs share it.
  - **Block announcement.** A new block is announced with the `sealedheader` message, which carries the header and the coinbase. The network code reads the same constant: a `sealedheader` message longer than `MAX_COINBASE_BYTES + 256` bytes (`MAX_SEALEDHEADER_OTHER_BYTES = 256`) is dropped without decoding, and one whose decoded coinbase is over `MAX_COINBASE_BYTES` is rejected. In both cases the receiver asks that peer for headers instead, so the block is still learned. Because consensus caps the coinbase at the same number, every valid block's coinbase fits the announcement.
  - **Capacity.** A native key output is 45 bytes in the node's pool tests, and a coinbase with three required outputs is 198 bytes, which leaves room for 217 more outputs (8.7).
- **The node's own builder** does not shrink a coinbase. When the coinbase it built for a template (miner, staker and treasury outputs) is over the cap, template creation fails with `coinbase of N bytes with M outputs is over the maximum coinbase size of 10000 bytes`.
- **Node:** `MAX_COINBASE_BYTES`, `src/lotus_v2/monetary.h`; the check is in `AdvanceMonetary`, `src/lotus_v2/monetary.cpp` ("coinbase size"), mapped to `bad-cb-size` in `CheckV2BlockIssuance`, `src/validation.cpp`; `CheckCoinbase`, `src/consensus/tx_check.cpp` (`bad-cb-length`); `src/lotus_v2/transaction.cpp` ("coinbase data"); `BlockAssembler::CreateNewBlock`, `src/node/miner.cpp`; `V2PeerProtocolHandler::HandleSealedHeader`, `src/net/v2_protocol_handler.cpp`, and `MAX_SEALEDHEADER_OTHER_BYTES`, `src/net/v2_protocol_handler.h`.
- **Test:** a coinbase of 10,000 bytes is accepted and one of 10,001 refused with `bad-cb-size`, and the 10,000-byte block reaches a second node from its announcement: `test/functional/feature_launch_fee_floor.py`. Unit tests: `src/test/indexed_fee_tests.cpp` (`MAX_COINBASE_BYTES`, `bad-cb-size`), `src/lotus_v2/test_monetary.cpp`, `src/test/v2_protocol_handler_tests.cpp` (oversized announcement falls back to headers), `src/lotus_v2/test_transaction.cpp` (8,192 bytes of coinbase data).

### 8.7 The built-in pool keeps unpaid shares and pays each once

In the node at `44e9532708`. It replaces the earlier pool, which paid only the most recent shares and reported `in_payout_window`.

- **Changed:** how the node's built-in pool chooses whom a block pays, and what it remembers.
- **Old → new:** every recipient of a PPLNS window was paid in each coinbase → shares are kept until a block pays for them, each share is paid once, and each block the pool finds pays for the oldest eighth of the unpaid work.
  - **No money held.** The pool pays workers only in the coinbase of each block it finds. A block's whole worker reward goes to workers in that block. What the pool keeps is work: the shares it has not paid, by recipient and by round, as weights. A recipient is a payout address; all workers of one address are one recipient. A share's weight is its difficulty in units of 1/65536. A round is the work between two blocks of the pool.
  - **Room.** A coinbase is at most 10,000 bytes and 256 outputs (8.6), which leaves about 217 worker outputs beside the pool fee, the staking reward and the treasury.
  - **Which work a block pays.** One eighth of all the unpaid weight, oldest first. The recipients are those with the most unpaid weight until they hold the target weight between them, then, in every output left, those whose unpaid work is oldest; at least an eighth of the outputs go to the longest waiting. A recipient whose unpaid work would be worth less than the dust limit keeps its work and waits.
  - **Payment.** Each recipient gets `floor(R × weight / total)` by the weight of its work paid, where `R` is the worker reward (the miner's share less the pool fee). The few atoms the division leaves go to the recipient with the most work paid. The worker outputs sum to exactly `R` and each is at least the dust limit. When `R` is below the dust limit no worker is paid and the coinbase does not claim it. When the pool has no unpaid work that can be paid, the job pays the worker asking for it.
  - **When work counts as paid.** When the block is on the chain. A block that is reorganised out gives its work back. Jobs that found no block, and blocks found by others, change nothing.
  - **What a miner sees.** A share is paid about seven pool blocks after it is found (the node's simulations: mean 7, longest 11 to 20; mean 11 with 5,000 miners). A miner that stops is paid for all it did, as long as the pool goes on finding blocks. Unpaid shares are a claim on blocks the pool has yet to find: if the pool stops finding blocks they are never paid.
  - **On disk.** `pool_unpaid_shares.dat` in the data directory, written at each pool block, on shutdown and at most every 30 seconds; a crash can lose the last 30 seconds of shares. The pool does not start on a file it cannot read. Bounds: 16 rounds kept per recipient, at most 16,384 recipients, and work older than 128 pool blocks dropped if all its recipient has unpaid is still worth less than the dust limit.
- **Fields, `getpoolinfo` and `GET /pool/stats`:**

  | Field | Type | Meaning |
  | --- | --- | --- |
  | `unpaid_recipients` | number | new: how many addresses have unpaid work |
  | `unpaid_weight` | string, decimal integer (`"0"` for zero) | new: the total unpaid weight, below `2^62` |
  | `payout_round` | number | new: how many of the pool's blocks have paid |
  | `block_held` | boolean | new: whether the pool is holding a block for the real-time target (8.8) |
  | `pplns_window_shares`, `pplns_window_max` | | removed |

- **Fields, `getpoolworker` and `GET /pool/stats?worker=`:**

  | Field | Type | Meaning |
  | --- | --- | --- |
  | `unpaid_weight` | string, decimal integer (`"0"` for zero) | the unpaid weight of the worker's payout address |
  | `paid_next_block` | boolean | whether a block found now would pay that address; replaces `in_payout_window` |
  | `expected_payment_sats` | number, integer atoms | how much that block would pay the address, on the terms of the last job built |
  | `unpaid_recipients` | number | as in `getpoolinfo` |
  | `pplns_weight`, `pplns_window_shares`, `in_payout_window` | | removed |

  `paid_next_block` and `expected_payment_sats` are present only once the pool has built a job; a client must accept a reply without them. All of these change with every share the pool accepts.
- **`unpaid_weight` is a decimal string** in `getpoolinfo`, `getpoolworker` and both `/pool/stats` forms; parse it as amounts are parsed (1.3). `unpaid_recipients`, `payout_round` and `expected_payment_sats` are numbers.
- **A job request can be refused when the chain moves: ask again.** When a block arrives between taking the template and working out the job's payments, the job would be for a chain that has moved, and the request is refused. It is not a fault.
  - RPC `getminingjob`: error code `-28` with the message "Mining template snapshot unavailable".
  - `GET /pool/jobs`: HTTP 503 with the header `Retry-After: 1` and the body `{"error": "Mining template snapshot unavailable", "code": "retry"}`.
  - The other two 503 answers, on all three pool routes (`/pool/jobs`, `/pool/submit`, `/pool/stats`): `{"error": "mining-pool-disabled", "code": "disabled"}` when the pool is switched off, and `{"error": "mining-pool-unavailable", "code": "unavailable"}` when the node has no pool running.
  - A client retries on `"code": "retry"` (or RPC `-28`) only. `disabled` and `unavailable` do not clear by asking again.
- **The per-worker routes work.** `GET /pool/stats?worker=NAME` and `/pool/jobs` with a query string answered 404 before commit `631e0c55c4`: an exact route was matched against the whole request target, query string included. A client that worked around the 404 by using the RPC can use the routes.
- **`-poolpplnswindow` is removed.** A configuration that still sets it stops the node from starting (section 10).
- **What mining clients of the built-in pool must change:**
  1. Remove any display of a balance in atoms: none exists. Show `unpaid_weight`, `paid_next_block` and `expected_payment_sats`, and treat the last two as a statement about a block found now, not a promise.
  2. Do not treat a block that does not pay the miner as an error: each share is paid once, some seven pool blocks later.
  3. Retry a job request refused with RPC error `-28` or with `"code": "retry"`, and no other.
  4. Read a job's `coinbase_outputs` (`value_sats`, `script_hex`, `branch_root`), `worker_reward_sats`, `operator_commission_sats`, `operator_fee_bps` and `operator_address` to see what the job pays before hashing it.
- **What other pool software must change:** a pool that builds its own coinbase from `getblocktemplate` faces the same limits (8.6): at most 10,000 bytes and 256 outputs, of which the treasury outputs and the staking reward are required (8.1, 8.2). It cannot pay an unbounded number of workers in one coinbase. It either pays a bounded set per block, as the built-in pool does, or keeps its own accounts and pays by ordinary transactions.
- **Node:** `PoolUnpaid`, `POOL_PAYOUT_DIVISOR`, `POOL_UNPAID_MAX_WEIGHT`, `src/node/pool_payout.h`; `MiningPoolManager::GetMiningJobJSON`, `GetPoolInfoJSON` and `GetWorkerStatsJSON`, `ShareWeight`, `src/node/mining_pool.cpp`; `getpoolinfo`, `getpoolworker`, `getminingjob`, `src/rpc/mining.cpp`; `MiningJobRetry`, `src/node/mining_pool.h`; the pool routes, `src/httprpc.cpp`; `doc/mining-pool.md`, which has the rule in full and the simulation figures.
- **Test:** `test/functional/mining_pool_unpaid_shares.py`, `mining_pool_job_retry.py`, `mining_pool_lifecycle.py` (both forms of `/pool/stats`); the simulations the node's `doc/mining-pool.md` cites as `pool_payout_tests`; `src/test/mining_pool_tests.cpp`.

### 8.8 The real-time target: the pool holds a block, other miners must act

In the node at `44e9532708`. The real-time target itself is inherited; what is new is that the built-in pool obeys it, and that it now matters to anyone who mines without the pool.

- **The rule (policy, not consensus).** A node that has finalized a block by Avalanche holds each new block to a second target: the block's hash must not exceed a target that starts far below the network's and grows with the seconds since the node received the headers of the block's ancestors. The target is `target(parent bits) × factor_i × t_i^5`, where `t_i` is the seconds (at least 1) since the node received the header of the ancestor `i` blocks back, taken for `i` = 1, 2, 5, 11 and 17 with `factor_i = 6 × Γ(7/6)^6 / T_i^5` and `T_i` = 30, 120, 480, 1200 and 1920 seconds; the lowest of the five applies. A block whose hash is above it when its header arrives is parked with the reason `policy-bad-rtt`. The node's `doc/mining-pool.md` puts it at about three blocks in ten found at the network target, nearly all of them found within some 23 seconds of their parent. The rule has no value, and parks nothing, when the node lacks a receive time for any of the 17 ancestors (it started, or read them from disk, less than 17 blocks ago), when `-enablertt=0`, or before the node has finalized any block. On regtest only, a block timed more than 240 seconds after its parent is exempt; mainnet and testnet have no such exemption (8.4).
- **The built-in pool: changed.** Before, the pool submitted every share that met the network target, and the node parked the ones found too soon. Now the pool asks the node's rule first. A share that meets both targets is submitted at once. A share that meets the network target only is held: the pool keeps the block with the lowest hash found on the current tip and submits it in the second the real-time target reaches that hash, checking every second and on every share. If another block becomes the tip first the held block is dropped. A held block is not kept across a restart. The share itself is accepted and counted either way, and its work stays unpaid like any other share's (8.7); the shares of a dropped block are paid by the pool's later blocks.
- **Fields.**

  | Where | Field | Type | Meaning |
  | --- | --- | --- | --- |
  | `getpoolinfo`, `GET /pool/stats` | `block_held` | boolean | new: the pool holds a block that meets the network target and waits for the real-time target |
  | `getpoolinfo`, `GET /pool/stats` | `blocks_found` | number | meaning narrowed: blocks of the pool that joined the active chain |
  | `getpoolworker`, `GET /pool/stats?worker=` | `worker_blocks_found` | number | the same, for the worker whose share was the block |
  | reply to `submitminingshare` and `POST /pool/submit` | `block_found` | boolean | meaning narrowed: true only if this share's own block joined the active chain during this call. `block_hash` is present only then |

- **What pool clients must change.** `block_found: false` does not mean the share was not a block. A block that is held and released later is reported by no share reply: it shows as `block_held` going true and then `blocks_found` and the finder's `worker_blocks_found` increasing. A client that counts blocks, celebrates one or refreshes its work on `block_found` reads the counters as well. A block counts as found only when the active chain has it; a block the node parked or that lost to another is not counted.
- **Miners that do not use the pool: `getblocktemplate` and `submitblock`.** Stated plainly: a block that meets `bits` (or `target`) and is found soon after its parent is parked by every enforcing node with `policy-bad-rtt`, once Avalanche has finalized a block on the network, and the miner loses it unless the chain later builds on it. `submitblock` and `submitsealedblock` do not hold a block: they hand it to validation at once. Such a miner does one of two things:
  1. Mine to the real-time target. `getblocktemplate` and `getrawunsolvedblock` both return `rtt` when `-enablertt` is set (the default), built by one function: `nexttarget`, 8 hex digits, a compact target that is the lower of `bits` and the real-time target at `nodetime`; `nodetime`, the node's clock; `prevbits`, the parent's compact target; and `prevheadertime`, five receive times, for the ancestors 1, 2, 5, 11 and 17 blocks back. `getrawunsolvedblock` also returns `target`, the block's own consensus target as a number in hex. `nexttarget` only grows with time, so it is stale as soon as it is read: a miner either asks for a template often and grinds to the latest `nexttarget`, or recomputes the target itself from `prevbits` and `prevheadertime` with the formula above and its own clock.
  2. Hold the block itself and submit it when the target, recomputed each second, has reached the block's hash, as the pool does.

  A miner that does neither still mines valid blocks; enforcing nodes park about three in ten of them.
- **Where to check in this repository.** The Rust miner under `miner/` in its solo mode (`getrawunsolvedblock` and `submitblock`; `miner/lotus-miner-lib/src/block.rs`): it reads no `rtt` field and holds nothing. `getrawunsolvedblock` now returns `rtt`, so it can read `nexttarget` there. In pool mode it mines pool jobs and the pool covers it. The browser miner (`wallets/node-pwa/src/lib/browser-pool-miner.js`) mines pool jobs only, so the pool covers it; it does act on `block_found` (it refreshes its work when true), as do `web/lotus-net/app/review/MemberMining.vue` and `web/lotus-net/hosting/members/member-pool.mjs`, and each must also follow the counters.
- **A template that cannot be built on the tip.** `getblocktemplate` publishes the tip's snapshot when the latest one is not the announced tip's, and starts again when a block arrives while it assembles a template. Only after more than three such restarts in a row does it fail, with error `-25` (`RPC_VERIFY_ERROR`), "Template parent changed during assembly; retry". A miner retries the call on that error.
- **Node:** `GetRTTWorkRequiredForBlock`, `GetNextRTTWorkRequired`, `RTTAppliesAtBlockTime`, `RTTPolicy`, `src/policy/block/rtt.cpp`; the policy is added only when `avalanche->hasFinalizedTip()`, `src/validation.cpp`; `MiningPoolManager::HoldBlockLocked`, `ReleaseHeld`, `GetPoolInfoJSON`, `src/node/mining_pool.cpp`; the `rtt` object of `getblocktemplate` and `getrawunsolvedblock`, and the restart count of `getblocktemplate`, `src/rpc/mining.cpp`; `-enablertt`, `src/init.cpp`; `doc/mining-pool.md`, "Real-time targeting".
- **Test:** `test/functional/mining_pool_rtt.py` (a share that is a block by `bits` 10 seconds after the tip is held, `block_held` is true and `blocks_found` 0; the same block submitted directly is parked; the pool's timer releases the held block a second later and the node connects it); `src/test/rtt_tests.cpp`; `src/test/mining_pool_tests.cpp`.

### 8.9 Mining templates: frozen overlay one behind newest, shared cache, and removed option (pending merge)

**Pending merge** on `feat/ready-made-templates-2` (tip `da6e347ff6`).

- **Changed:** which frozen overlay a Snowstorm miner places in a template, how `getblocktemplate` and `getrawunsolvedblock` share a cached template, and the removal of `-snowstormtemplatelagms`.
- **Old → new:**
  - **Frozen overlay one behind the newest** (commit `93795212b6`): on a Snowstorm tip, the miner builds on the complete frozen overlay one behind the newest complete one (or the newest while it is the tip's only one), in block order without trimming to the fee floor; an overlay whose members do not all meet the floor together gives way to the one before it. Peers that have not yet frozen the newest overlay still hold the earlier one and rebuild the announced block from its sealed header without requesting missing transactions.
  - **`-snowstormtemplatelagms` removed** (commit `93795212b6`): the option is no longer registered in `SetupServerArgs` (`src/init.cpp`), so a node started with it refuses to start (section 10).
  - **Shared template cache and 5-second mempool inclusion** (commits `8c46a3db04`, `45e7529ae0`, `da6e347ff6`): `CreateNewBlock` caches full transaction validation per tip and selected transaction set (`TestBlockHeaderAndCoinbase`, `src/validation.cpp`, `src/node/miner.cpp`), and `getblocktemplate` and `getrawunsolvedblock` share one cached template (`MiningTemplateOf`, `src/rpc/mining.cpp`). Requesting a different miner payout address rebuilds only the coinbase and the two-hash merkle root from subtree A; `rtt` is still computed fresh per call. Like `getblocktemplate`, `getrawunsolvedblock` now includes a transaction that reached the mempool in the last five seconds only once the tip or frozen overlay changes.
- **Node:** `src/node/miner.cpp`, `src/node/miner.h`, `src/node/snowstorm.h`, `src/node/snowstorm_host.cpp`, `src/validation.cpp` (`TestBlockHeaderAndCoinbase`, `ContextualCheckCoinbase`), `src/rpc/mining.cpp`, `src/init.cpp` (commits `93795212b6`, `8c46a3db04`, `45e7529ae0`, `da6e347ff6`).
- **Test:** `test/functional/feature_snowstorm_template_lag.py` (commit `0386d34410`), `src/test/snowstorm_host_order_tests.cpp`, and the Snowstorm template tests updated in `7dc9f2c5d0`.

## 9. RPC changes

Every row was read from the RPC's result definition and its handler at `44e9532708`. "Number" means a JSON number, "string" a JSON string. "Integer atoms" is a JSON integer counting atoms; "decimal XPI number" is the bare `<integer>.<6 digits>` number of 1.3; "decimal XPI string" is the same text inside a JSON string. Fields named `*_sats` count atoms.

### 9.1 Table

| RPC | Removed | Added or changed | Node (file, function) |
| --- | --- | --- | --- |
| `getfeerateinfo` | `consensus_floor_per_kcu`, `p2p_relay_feerate_per_kcu`, `rpc_admission_feerate_per_kcu`, `recommended_sdk_feerate_per_kcu`, `marginal_burn_feerate_per_kcu`, `hysteresis_window_ms`, `hysteresis_discount_permille`; also `adaptive_history_available`, `ema_block_size_bytes`, `adaptive_target_block_size`, `adaptive_max_block_size`, `adaptive_max_generated_block_size`, `mempool_backlog_bytes` | the complete reply is the fourteen fields of 9.2 | `src/rpc/mempool.cpp`, `getfeerateinfo`; `GetV2IndexedFeeRate`, `src/validation.cpp` |
| `getblockmonetarystate` | `chain_work` (the record holds none, section 12) | the complete reply is the fields of 9.3: `core` is 92 bytes and `committed` 124 bytes; `history_root`, `utxo_root` (optional, 0.7) and `next_fee_floor_base_per_kcu` are reported | `src/rpc/blockchain.cpp`, `getblockmonetarystate`; `EncodeMonetaryState`, `EncodeCommittedMonetaryState`, `src/lotus_v2/sparse_state.cpp` |
| `gettxoutsetinfo` | `block_info.cleaning_bounty`, `block_info.unspendables.expired` | `total_amount`, `total_unspendable_amount`, `block_info.prevout_spent`, `block_info.coinbase`, `block_info.new_outputs_ex_coinbase`, `block_info.unspendable`, `block_info.unspendables.genesis_block`, `.bip30`, `.scripts`, `.unclaimed_rewards`: each was a number → a decimal XPI string, summed in 128 bits. The RPC no longer fails when a sum passes the range of one amount | `src/rpc/blockchain.cpp`, `gettxoutsetinfo`; `AmountTotal`, `src/consensus/amount.h`, `AmountTotal::operator UniValue`, `src/consensus/amount.cpp`; `CCoinsStats`, `src/kernel/coinstats.h` |
| `getblockstats` | none | `total_out` and `totalfee`: number → decimal XPI string. `avgfee`, `maxfee`, `medianfee`, `minfee`, `avgfeerate`, `maxfeerate`, `medianfeerate`, `minfeerate`, `subsidy` stay decimal XPI numbers. The RPC no longer fails on a large total | `src/rpc/blockchain.cpp`, `getblockstats` |
| `scantxoutset` | none | `total_amount`: number → decimal XPI string. `unspents[].amount` stays a decimal XPI number. `unspents[].expiryheight` (number) added, always present | `src/rpc/blockchain.cpp`, `scantxoutset` |
| `gettxout` | none | `expiryheight` (number): the height from which anyone may spend the coin. Present for a confirmed coin, absent for a mempool coin. `value` stays a decimal XPI number | `src/rpc/blockchain.cpp`, `gettxout`; `Coin::GetExpirationHeight` |
| `listunspent` | none | `expiryheight` (number), present for a confirmed coin the node still holds unspent | `src/wallet/rpcwallet.cpp`, `listunspent` |
| `getblocktemplate` | `minerfund` | `treasuryrewards` (array of `{script, amount}`, integer atoms); staking reward as `coinbasetxn.stakingrewards` or, with `-simplegbt`, `stakingrewards`, amounts in integer atoms; `sizelimit` is the consensus limit and `sigchecklimit` is `floor(sizelimit / 141)`; `coinbasevalue` integer atoms (8.2) | `src/rpc/mining.cpp`, `getblocktemplate`, `TreasuryRewardsToUniv` |
| `getblockchaininfo` | none | `block_size_limit`, `block_size_median`, `block_size_window` (numbers): the largest size in bytes the next block may declare (4 times the median, never below 32,000,000), the median of the 5,040 sizes it is computed from, and how many of those are sizes of real blocks | `src/rpc/blockchain.cpp`, `getblockchaininfo` |
| `getmininginfo` | none | the same three fields, computed by `BlockManager::NextBlockSizeLimit` of the tip. `currentblocksize` and `currentblocktx` remain, present only once the node has assembled a block | `src/rpc/mining.cpp`, `getmininginfo` |
| `getexcessiveblock` | the RPC | none. `setexcessiveblock` is not registered either | not in any command table at `44e9532708` |
| `getblock`, `getblockheader` | none | `size` is a 64-bit number (a block may pass 4 GiB under 3.4) | `src/rpc/blockchain.cpp`, `blockheaderToJSON`, `blockToJSON` |
| `getmempoolinfo` | `rpc_admission_feerate_sats_per_kb`, `recommended_feerate_sats_per_kb`, `p2p_relay_feerate_sats_per_kb`, `minrelaytxfee` | the reply is `loaded`, `size`, `bytes`, `finalized_txs_size`, `finalized_txs_bytes`, `finalized_txs_sigchecks`, `usage`, `total_fee`, `maxmempool`, `mempoolminfee`, `unbroadcastcount`. `mempoolminfee` is the rate a transaction pays on top of the indexed relay fee to enter a mempool that has evicted for lack of room, zero otherwise. It is not the relay fee: read `getfeerateinfo` | `src/rpc/mempool.cpp`, `getmempoolinfo`, `MempoolInfoToJSON`; `ApplyArgsManOptions`, `src/mempool_args.cpp` |
| `estimatefee` | none | returns `max(per-kilobyte relay rate, mempool minimum)` as a decimal XPI number per kB. On the launch rules the first term is zero. It is not the relay fee | `src/rpc/mining.cpp`, `estimatefee`; `CTxMemPool::estimateFee`, `src/txmempool.cpp` |
| `estimatesmartfee` | `rpc_admission_feerate_per_kcu`, `recommended_sdk_feerate_per_kcu`, `p2p_relay_feerate_per_kcu` | the reply is `feerate` (decimal XPI number per kB), `feerate_sats_per_kb` (integer atoms), `blocks` (the `conf_target` given). Every `estimate_mode` returns the same estimate, the one `estimatefee` returns | `src/rpc/mining.cpp`, `estimatesmartfee` |
| `testrawtxbatch`, `submitrawtxbatch` | `required_cu`, `required_fee_sats`, `recommended_sdk_fee_sats`; reject reason `rpc-fee-hysteresis-insufficient` | an entry is `allowed` exactly when mempool acceptance says so; entries carry `txid`, `allowed`, `size`, `fees.base`, `fees.effective-feerate`, `fees.effective-includes`, `reject-reason`, `reject-details` | `src/rpc/mempool.cpp`, `testrawtxbatch`, `submitrawtxbatch` |
| `sendrawtransaction` | the `(required_fee_sats=…, required_rate_per_kcu=…, recommended_sdk_feerate_per_kcu=…)` error suffix | none | `src/rpc/mempool.cpp`, `sendrawtransaction` |
| `testmempoolaccept` | none | when `maxfeerate` is omitted on the launch rules, each transaction, alone or in a package, is capped inside admission at a multiple of the fee the node requires; a `maxfeerate` the caller names is still applied per transaction (`max-fee-exceeded`) | `src/rpc/mempool.cpp`, `testmempoolaccept` |
| `getpoolworker` | none | `unpaid_weight` (decimal string), `unpaid_recipients`, and, once the pool has built a job, `paid_next_block` (boolean) and `expected_payment_sats` (integer atoms) (8.7). No balance field exists | `src/rpc/mining.cpp`, `getpoolworker`; `MiningPoolManager::GetWorkerStatsJSON`, `src/node/mining_pool.cpp` |
| `getminingjob`, `getpoolinfo` | none | a job reports `operator_fee_bps`, `operator_address`, `operator_commission_sats`, `worker_reward_sats` and `coinbase_outputs[]` (`value_sats`, `script_hex`, `branch_root`); `getpoolinfo` reports `operator_fee_bps`, `operator_address`, `payout_ready`, `payout_error` (8.3) | `src/rpc/mining.cpp`; `MiningPoolManager::GetMiningJobJSON`, `GetPoolInfoJSON`, `src/node/mining_pool.cpp` |
| `getnewaddress`, `getrawchangeaddress` | `legacy` outside regtest ("Unknown address_type; this network has only native addresses") | `address_type` is `native` or `legacy`; the default is `native` on every network, `legacy` for a regtest wallet started with `-wallettxversion=2` (2.3) | `src/wallet/rpcwallet.cpp`, `getnewaddress`, `getrawchangeaddress`, `WalletAddressTypeIsNative` |
| `createmultisig`, `addmultisigaddress` | none | `native` makes the address of a `CHECKMULTISIG` script (4.5); `createmultisig` defaults to `native` except on regtest, `addmultisigaddress` follows the wallet as `getnewaddress` does (9.5) | `src/rpc/misc.cpp`, `createmultisig`; `src/wallet/rpcwallet.cpp`, `addmultisigaddress`; `NativeMultisigDestination`, `src/rpc/util.cpp` |
| `getrawtransaction`, `decoderawtransaction`, `getblock` verbosity 2, `gettxout` | none | `output`: each version 7 output's own fields, and every coin's for `gettxout` (1.3) | `TxToUniv`, `OutputFieldsToUniv`, `src/core_write.cpp`; `gettxout`, `src/rpc/blockchain.cpp` |
| `getrawunsolvedblock` | none | `target` (a number in hex) and `rtt`, as in `getblocktemplate` (8.8) | `src/rpc/mining.cpp`, `getrawunsolvedblock` |
| `getchainconfig` | none | `features.legacytransactions` is the network's `allowLegacyTransactions`: true on regtest only (was always true) | `src/rpc/mining.cpp`, `getchainconfig` |
| `setfastsyncpivot` | none | fourth argument `block_hex`, the pivot block (0.7) | `src/rpc/blockchain.cpp`, `setfastsyncpivot` |
| `getpeerinfo` | none | `last_inv_sequence` (the mempool sequence number of the peer's last announcement) and `inv_to_send` (how many transactions are queued to announce to it) | `src/rpc/net.cpp`, `getpeerinfo` |
| `buildavalancheproof` | none | `payoutAddress` must be a native key address ("The payout address must be a native key address"); only regtest also takes a legacy address | `src/rpc/avalanche.cpp`, `buildavalancheproof` |
| `decodeavalancheproof` | none | `stakes[].address` is the native key-hash address of the stake key, present when the key is a valid compressed key | `src/rpc/avalanche.cpp`, `decodeavalancheproof` |
| `getnetworkinfo` | `relayfee` (2.5) | `estimated_network_size` (number or `null`) and `estimated_network_size_blocks` (number) (3.9; commit `1582593310`) | `src/rpc/net.cpp`, `getnetworkinfo` |
| `getnetworksizeinfo` (hidden) | none | new hidden RPC returning `pubkey`, `sent`, `received`, `blocks[]` (3.9; commit `1582593310`); **pending merge** (`24a3ccb652`) adds `unverified`, `verified`, `bad_proof`, `minimum_changes`, `verify_ns`, `peers_inbound`, `peers_outbound` (9.6) | `src/rpc/net.cpp`, `getnetworksizeinfo` |
| `getsnowstorminfo` | none | `host.polled_per_round` (commit `c12377ef2a`); **pending merge** (`e084ee0298`) adds `host.network_size_at_tip`, `host.rounds_may_open` (13.7); **pending merge** (`dda764755a`) adds `core.rounds`, `core.run_resets_polled_change`, `core.contested_sets`, `core.contested_bounds_reached`, `core.repairs_*`, `host.tips_on` (9.6) | `src/node/snowstorm_host.cpp` |

### 9.2 `getfeerateinfo`, complete

All fields are optional in the result definition and are present whenever the node holds the tip's state, on every network.

| Field | JSON type | Meaning |
| --- | --- | --- |
| `indexed_feerate_per_kcu` | number (integer) | relay fee rate to pay, atoms per 1,000 cost units: the highest rate of the last 10 tips (`V2_INDEXED_FEE_WINDOW`) |
| `indexed_feerate_accepted_per_kcu` | number (integer) | the lowest rate of the same tips, which is what the node asks of a transaction it admits or relays |
| `floor_feerate_per_kcu` | number (integer) | the consensus fee floor of a block as full as recent blocks were, atoms per 1,000 cost units, rounded up: the highest of the same tips |
| `floor_feerate_accepted_per_kcu` | number (integer) | the lowest floor rate of the same tips |
| `recent_block_cost` | number (integer) | cost units: twice the mean size in bytes of the last 8 blocks ending at the tip (`V2_RECENT_FULLNESS_BLOCKS`) |
| `block_cost_capacity` | number (integer) | cost units: 2 for each byte of the next block's size limit |
| `indexed_dust_limit_accepted` | number (integer) | atoms: the highest dust limit of the same tips, which is what the node takes off the fee it asks for each coin removed |
| `indexed_feerate_height` | number (integer) | height of the tip the rates were computed on |
| `rent_atoms_per_block_q32` | string | decimal integer: atoms one coin pays per block beyond the minimum lifespan, times 2^32 |
| `rent_atoms_per_block` | string | the same rate as a decimal with 12 places, rounded down, for display |
| `rent_min_blocks` | number (integer) | lifespan of a coin whose transaction paid no fee |
| `rent_max_blocks` | number (integer) | longest lifespan a fee can buy |
| `rent_height` | number (integer) | height of the tip the rent rate and the dust limit were computed on |
| `dust_limit` | number (integer) | atoms: the consensus dust limit of the next block |

The integer fields are 64-bit by type. Only the two `rent_atoms_per_block*` fields are strings.

### 9.3 `getblockmonetarystate`, complete

Argument: a block hash. The reply describes the state that block commits and what it pays the next block.

| Field | JSON type | Value |
| --- | --- | --- |
| `height` | number | the block's height |
| `committed` | string (hex) | 124 bytes: `core` followed by `history_root` |
| `core` | string (hex) | 92 bytes: reserve `u128` LE (bytes 0 to 15), tail `u64` LE (16 to 23), previous work `u256` LE (24 to 55), carried reference work `u288` LE (56 to 91) |
| `history_root` | string (hex) | 32 bytes, the header history root committed with the record; zero at genesis |
| `utxo_root` | string (hex), optional | the root of the coin tree the block commits, while the node still holds the block's record; it holds the parent's coinbase coins and not the block's own (0.7) |
| `bootstrap_reserve` | string | decimal atoms, 128-bit |
| `tail_subsidy` | string | decimal atoms: the tail the next block is paid |
| `next_bootstrap` | string | decimal atoms: the bootstrap payment of the next block |
| `next_subsidy` | string | decimal atoms: `next_bootstrap + tail_subsidy` |
| `next_fee_floor_base_per_kcu` | number (integer) | atoms per 1,000 cost units, the base rate of the next block's fee floor (5.7). Always present |

These ten fields are the whole reply, on every network. `ema_block_cost`, `tail_formula_version` and `fees_indexed` are removed (2.5): a client that reads them, or that branches on `fees_indexed`, deletes that code.

There is no `chain_work` field and the record holds none. `test/functional/feature_launch_issuance.py` asserts the 124 bytes.

### 9.4 Gone: what a client might still call

- RPCs: `getexcessiveblock` (and `setexcessiveblock`); `getzmqnotifications` (ZeroMQ is removed; the node's release notes point to Chronik's WebSocket). Comparing the command tables of `44e9532708` with the earlier staging tip `7cf8264c5d`, `getexcessiveblock` is the only RPC that left, apart from the three renamed in 0.5.
- `getblocktemplate`: `minerfund`; `v2target` (deleted in commit `fd45a8590a`: it was the target again with its bytes reversed; read `target`).
- `getfeerateinfo`: every tier field (`consensus_floor_per_kcu`, `p2p_relay_feerate_per_kcu`, `rpc_admission_feerate_per_kcu`, `recommended_sdk_feerate_per_kcu`, `marginal_burn_feerate_per_kcu`, `hysteresis_window_ms`, `hysteresis_discount_permille`) and every adaptive block size field (`adaptive_history_available`, `ema_block_size_bytes`, `adaptive_target_block_size`, `adaptive_max_block_size`, `adaptive_max_generated_block_size`, `mempool_backlog_bytes`).
- `getmempoolinfo`: `rpc_admission_feerate_sats_per_kb`, `recommended_feerate_sats_per_kb`, `p2p_relay_feerate_sats_per_kb`.
- `estimatesmartfee`: `rpc_admission_feerate_per_kcu`, `recommended_sdk_feerate_per_kcu`, `p2p_relay_feerate_per_kcu`.
- `testrawtxbatch`, `submitrawtxbatch`: `required_cu`, `required_fee_sats`, `recommended_sdk_fee_sats`, and the reject reason `rpc-fee-hysteresis-insufficient`.
- `gettxoutsetinfo`: `block_info.cleaning_bounty`, `block_info.unspendables.expired`.
- `getblockmonetarystate`: `chain_work`, `ema_block_cost`, `tail_formula_version`, `fees_indexed`.
- `getnetworkinfo`: `relayfee`. `getmempoolinfo`: `minrelaytxfee`.
- Numeric totals: code that reads `gettxoutsetinfo` amounts, `getblockstats` `total_out` and `totalfee`, or `scantxoutset` `total_amount` as JSON numbers now receives strings.
- `getpoolworker`: any pending or carried balance (the pool holds no money; it keeps unpaid work, 8.7). Also `pplns_weight`, `pplns_window_shares`, `in_payout_window`; and in `getpoolinfo`, `pplns_window_shares` and `pplns_window_max`.

Metrics: the gauges `block_size_limit_bytes` and `block_size_median_bytes` (under the node's metric prefix) follow the tip (`src/node/metrics.cpp`). No adaptive block size gauge is defined in `src/node/metrics.cpp` at `44e9532708`.

**How to test:** call each RPC against a node at `44e9532708` and fail on a missing field instead of defaulting it; fail on a number where this section says string. For the fee: compute it from `indexed_feerate_per_kcu` and compare with what `testmempoolaccept` accepts and refuses one atom lower. Node tests that pin these replies: `src/test/indexed_fee_tests.cpp` (the tier fields of `getfeerateinfo` are null; no `adaptive_max_block_size`), `test/functional/feature_launch_issuance.py` (`getblockmonetarystate`), `test/functional/rpc_blockchain.py` (`gettxoutsetinfo`, block size fields), `test/functional/feature_block_size_limit.py`, `test/functional/chronik_coin_expiry.py` (`expiryheight`), `test/functional/mining_pool_recent_shares.py` (`getpoolworker`).

### 9.5 The node's wallet sends version 7

In the node at `44e9532708` (merge `6272a76a7f`). Read from the code and from `test/functional/wallet_send_version7.py`; the node's `doc/inherited-format.md` lists every site that still handles only the inherited format. `test/functional/wallet_send_fee_rule.py` runs on the test framework's default wallet setting, `wallettxversion=2` (`test/functional/test_framework/util.py`), so it tests the inherited path, not version 7.

- **`sendtoaddress`, `sendmany`:** build version 7 transactions from the wallet's native coins, with native change, and pay the fee the node's mempool asks (5.2). An address of the inherited form is refused with error `-5` ("inherited form"); pay a native address (2.3).
- **A send can spend the wallet's own unconfirmed change** (commit `3c44bf017f`). `sendtoaddress` and `sendmany` select every confirmed coin first, then the change of transactions the wallet itself made that are in the mempool. Before, a wallet holding one coin could send once per block. Coins received unconfirmed from someone else are still not spent, and `walletcreatefundednativepsbt` still uses confirmed coins only. The test sends three times from one confirmed coin and mines all three in one block (`wallet_send_version7.py`; `src/wallet/rpc/native_psbt.cpp`).
- **A refused send is an error.** The wallet offers the transaction to the node's mempool before it records anything. If the mempool refuses, the RPC fails with error `-26` and the mempool's reason, the code `sendrawtransaction` uses, and the wallet is unchanged: no wallet transaction, and the coins stay spendable. Before, the call returned a transaction id for a transaction that was in no mempool, and counted its inputs as spent. A client must treat the error as "not sent".
- **Gone:** `-fallbackfee` and `-mintxfee`. Neither is registered; a node started with one does not start (section 10). The fee is the mempool's, not a wallet setting.
- **`-wallettxversion=<n>`:** regtest only, 7 or 2, default 7. With 2 a regtest wallet sends in the inherited format, makes legacy addresses by default, and may use the calls that fund a transaction in that format. On any other network the node refuses to start ("-wallettxversion applies to regtest only.").
- **Native addresses by default.** `getnewaddress`, `getrawchangeaddress` and `addmultisigaddress` default to `native` on every network, `legacy` only with `-wallettxversion=2` (2.3).
- **Multisig.** `addmultisigaddress m [keys] label native` adds the native `CHECKMULTISIG` address of the keys (4.5) to the wallet as a watched address, with address book purpose `send`; keys may be given as the wallet's own native addresses. The coins paid to it are spent with `walletcreatefundednativepsbt outputs [] "<multisig address>"`: the third argument, `from`, spends the confirmed coins of that address, returns the change to it, and sets the fee for the signatures the address needs. Pass the PSBT to `walletprocesspsbt` in each signing wallet in turn, then `finalizepsbt` and `sendrawtransaction`.
- **Two outputs to one destination.** `walletcreatefundednativepsbt` refuses two outputs that pay one key hash, whether given as a type-1 address or as the type-0 address of its key-hash program, with `-8` ("duplicate native output policy", `src/wallet/rpc/native_psbt.cpp`).
- **Calls that work with version 7:** `sendtoaddress`, `sendmany`, `walletcreatefundednativepsbt`, `walletprocesspsbt`, `decodepsbt`, `combinepsbt`, `finalizepsbt`, `utxoupdatepsbt`, `converttopsbt` (each on a native PSBT or a version 7 template), `decoderawtransaction`, `getrawtransaction`, `sendrawtransaction`.
- **Calls that refuse, with error `-1`.** The message is "This call works only with transactions in the inherited format, which this network does not accept. Use …", naming the call to use instead (`EnsureInheritedFormat`, `src/rpc/util.cpp`).
  - On mainnet and testnet, always: `createrawtransaction`, `createpsbt`, `combinerawtransaction`, `signrawtransactionwithkey`, `signrawtransactionwithwallet`, `joinpsbts`, `analyzepsbt`; and `combinepsbt`, `finalizepsbt`, `utxoupdatepsbt` and `walletprocesspsbt` given an inherited PSBT, and `converttopsbt` given a transaction that is not version 7. On regtest these answer in the inherited format.
  - Unless the wallet is a regtest wallet with `-wallettxversion=2`: `send`, `fundrawtransaction`, `walletcreatefundedpsbt` and `createwallettransaction`, which fund a transaction in the inherited format and have no version 7 form ("… Use sendtoaddress, sendmany or walletcreatefundednativepsbt.").
- **Reading the network's formats.** `getchainconfig` `features.legacytransactions` is true only where the network accepts the inherited format (regtest); it was always true (`src/rpc/mining.cpp`).
- **Small replies.** `gettxout` for a coin that does not exist or is spent returns JSON `null`. `setlabel` gives an address the purpose `receive` when the wallet owns it and `send` otherwise.
- **Node:** `WalletBuildsInheritedFormat`, `EnsureWalletBuildsInheritedFormat`, `FundTransaction`, `addmultisigaddress`, `setlabel`, `src/wallet/rpcwallet.cpp`; `EnsureInheritedFormat`, `NativeMultisigDestination`, `src/rpc/util.cpp`; the raw transaction and PSBT calls, `src/rpc/rawtransaction.cpp`; `src/wallet/rpc/native_psbt.cpp`; `CWallet::CommitTransaction`, `src/wallet/wallet.cpp`; `-wallettxversion`, `src/wallet/init.cpp` and `src/init.cpp`; `doc/inherited-format.md`.

### 9.6 Testnet validation metrics and diagnostic RPC fields (pending merge)

**Pending merge** on `feat/testnet-validation-metrics` (tip `0bf4ba8e92`).

- **Changed:** `/metrics` gains Prometheus series for `netsize` gossip, Snowstorm polling/freezes/rounds/repairs, and sealed-header block rebuilds, backed by scrape-time `CollectedCounter`s (`fd00a84219`, `src/metrics/metrics.h` and `.cpp`) reading the same totals exposed by `getnetworksizeinfo` and `getsnowstorminfo`.
- **Added metrics and RPC fields:**
  - **Network-size gossip** (commit `24a3ccb652`): `fullnode_netsize_claims_sent_total`, `fullnode_netsize_claims_received_total{check}` (`unverified`, `verified`, `bad_proof`), `fullnode_netsize_minimum_changes_total`, `fullnode_netsize_verify_seconds_total`, `fullnode_netsize_peers{direction}` (`inbound`, `outbound`), and `fullnode_p2p_misbehavior_total{reason="netsize"}` (previously counted under `"other"`). `getnetworksizeinfo` adds `unverified`, `verified`, `bad_proof`, `minimum_changes`, `verify_ns`, `peers_inbound`, `peers_outbound`.
  - **Snowstorm** (commit `dda764755a`): `fullnode_snowstorm_pollable_peers`, `fullnode_snowstorm_polled_peers`, `fullnode_snowstorm_tip_polled_peers`, `fullnode_snowstorm_tips_total{state}` (`on`, `off`), `fullnode_snowstorm_freeze_rounds{polled}`, `fullnode_snowstorm_freeze_seconds{polled}`, `fullnode_snowstorm_frozen_batches_total`, `fullnode_snowstorm_frozen_transactions_total`, `fullnode_snowstorm_rounds_total{polled,result}` (`succeeded`, `failed_silent`, `failed_abstained`, `failed_other`), `fullnode_snowstorm_run_resets_total`, `fullnode_snowstorm_contested_bounds_total`, `fullnode_snowstorm_prefix_isolated_rounds_total`, `fullnode_snowstorm_repairs_total{outcome}` (`started`, `completed`, `aborted`, `short_of_reporters`), `fullnode_snowstorm_frames_total{direction,kind}`, and `fullnode_snowstorm_bytes_total{direction,kind}` (with `polled` bucketed as `1`..`6`, `7-14`, `15-36`, `37+`). `getsnowstorminfo` adds `core.rounds`, `core.run_resets_polled_change`, `core.contested_sets`, `core.contested_bounds_reached`, `core.repairs_started`, `core.repairs_completed`, `core.repairs_aborted`, `core.repairs_short_of_reporters`, and `host.tips_on`.
  - **Sealed-header block rebuilds** (commit `0bf4ba8e92`): `fullnode_block_rebuilds_total{source,parent_frozen}` (`source` in `frozen_newest`, `frozen_older`, `avalanche_epoch`, `announced`, `mempool`, `empty`, `fallback`, `not_requested`), `fullnode_block_rebuild_layers_back`, `fullnode_block_relay_seconds{source}`, `fullnode_block_relay_received_bytes{source}`, `fullnode_block_relay_block_bytes_total{source}`, `fullnode_block_rebuild_fallback_fetches_total{fetched}` (`compact_block`, `missing_transactions`, `full_block`, `none`), and `fullnode_block_rebuild_missing_transactions`.
- **Node:** `src/metrics/metrics.h` and `.cpp`, `src/node/metrics.cpp`, `src/node/metrics.h`, `src/node/metrics_collectors.cpp`, `src/net/netsize_gossip.cpp`, `src/node/snowstorm_host.cpp`, `src/net/v2_protocol_handler.cpp`, `src/rpc/net.cpp`, `doc/metrics.md` (commits `fd00a84219`, `24a3ccb652`, `dda764755a`, `0bf4ba8e92`).
- **Test:** `test/functional/interface_metrics_snowstorm.py`, `test/functional/interface_metrics_p2p.py`, `src/test/metrics_tests.cpp`, `src/test/netsize_gossip_tests.cpp`, `src/test/v2_protocol_handler_tests.cpp`.

## 10. Removed and changed options

Every row was read from the option registration in `SetupServerArgs`, `src/init.cpp`, and from the code that reads the option, at `44e9532708`.

| Option | State at `44e9532708` | Node (file, function) |
| --- | --- | --- |
| `-excessiveblocksize`, `-adaptiveblocksize` | not registered. The block size limit is consensus (3.4), not a node setting | no occurrence in `src/`; `doc/release-notes.md` |
| `-automaticunparking` | not registered. The node's quorum state decides (section 13) | no occurrence in `src/` |
| `-avalanchedefaulttreasury`, `-avalancheusedefaulttreasury` | not registered | no occurrence in `src/` |
| `-avalanchetreasury` | registered. Pays a quarter of each coinbase to the treasury. Default is each network's `enableTreasury`: 1 on mainnet and testnet, 0 on regtest | `src/init.cpp`; `GetTreasurySlate`, `IsTreasuryActivated`, `src/avalanche/treasury.cpp` |
| `-avalanchetreasuryaddress=<addr[:weight]>` | registered. The slate this node proposes and votes in place of the network's default: one or more weighted entries, repeatable or comma-separated, at most 64. An entry is a native address of the running network or a hex script; a legacy address is taken only on regtest. The weight is a positive 32-bit integer | `src/init.cpp`; `ParseTreasuryAddressEntry`, `ParseTreasuryAddressArgs`, `GetDefaultTreasuryTemplate`, `src/avalanche/treasury.cpp` |
| `-avalanchestakingrewards` | registered. Default is each network's `enableStakingRewards`: 1 on mainnet and testnet, 0 on regtest | `src/init.cpp`; `GetCoinbasePayees`, `src/node/miner.cpp`; `IsStakingRewardsActivated`, `src/policy/block/stakingrewards.cpp` |
| `-enableminerfund` | not registered | no occurrence in `src/` |
| `-coinbaseversion=<n>` | regtest only, a debug option. Set on any other network, start-up fails with "-coinbaseversion applies to regtest only." Values 1, 2 or 7 ("-coinbaseversion must be 1, 2 or 7."); default 7 (`DEFAULT_COINBASE_VERSION`) | `src/init.cpp`, `AppInitParameterInteraction`; `src/node/miner.h` |
| `-blockmaxsize=<n>` | registered: the largest block this node builds, in bytes. It has no numeric default: without it the node builds up to the block size limit of the next block, less 1,000 bytes reserved for the coinbase. A larger value builds to the limit. Zero or negative fails start-up ("Max generated block size must be greater than 0") | `src/init.cpp`; `ApplyArgsManOptions` and `BlockFitter::setBlockSizeLimit`, `src/node/blockfitter.cpp` |
| `-maxconnections=<n>` | default 500 with Snowstorm (`SNOWSTORM_MAX_CONNECTIONS`), of which 250 are the outbound target (`SNOWSTORM_OUTBOUND_TARGET`). Snowstorm is on by default (`DEFAULT_SNOWSTORM = true`). Without Snowstorm the default is 1,024 (`DEFAULT_MAX_PEER_CONNECTIONS`). An explicit value wins | `src/init.cpp`, `AppInitParameterInteraction`; `src/node/snowstorm.h`; `src/net.h` |
| `-poolfeepercent=<percent>` | default `5`; exact percent from 0 to 100 with at most two decimals (8.3) | `src/init.cpp`; `DEFAULT_POOL_FEE_PERCENT`, `src/node/mining_pool.h`; `MiningPoolManager::ParseOperatorFeePercent`, `src/node/mining_pool.cpp` |
| `-poolfeeaddress=<addr>` | default: the network's fund address (2.4). A native address of the running network. A treasury vote does not change it | `src/init.cpp`; `MiningPoolManager::Configure`, `src/node/mining_pool.cpp` |
| `-pooladdress=<addr>` | registered, no default, required for jobs: a native address of the running network that the `default` worker, symbolic worker labels and `sub:` workers are paid to | `src/init.cpp`; `MiningPoolManager::Configure` |
| `-miningpool=<0|1>`, `-poolpplnswindow=<n>`, `-pooltargetspacing=<sec>` | registered. The pool is on by default when `-server` is set (`DEFAULT_MINING_POOL_ENABLED = true`); the share spacing defaults to 5 seconds. `-poolpplnswindow` is removed (8.7): a configuration that still sets it stops the node from starting | `src/init.cpp`; `src/node/mining_pool.h`; `StartMiningPool`, `src/node/mining_pool.cpp` |
| `-avaminquorumstake` | default from each network's chain parameters: 62,500,000,000 XPI on mainnet and testnet, 10,000 XPI on regtest (`avalancheMinQuorumStake`) | `src/init.cpp`; `Processor::MakeProcessor`, `src/avalanche/processor.cpp`; `src/kernel/chainparams.cpp` |
| `-avaproofstakeutxodustthreshold` | default from chain parameters: 100,000 XPI on mainnet and testnet, 100 XPI on regtest (`avalancheStakeDust`). A hidden option. On mainnet, the only chain that is not a test chain, a value other than the default fails start-up ("Avalanche stake UTXO dust threshold can only be set on test chains.") | `src/init.cpp`, `AppInitParameterInteraction`; `src/avalanche/processor.cpp` |
| `-avaproofstakeutxoconfirmations` | default from chain parameters: 5,040 on mainnet and testnet, 2,016 on regtest (`avalancheStakeMaturity`). A hidden option. On mainnet, the only chain that is not a test chain, a value other than the default fails start-up ("Avalanche stake UTXO minimum confirmations can only be set on test chains.") | `src/init.cpp`, `AppInitParameterInteraction`; `Proof::verifyUtxos`, `src/avalanche/proof.cpp` |
| `-regtestblocksizefloor=<n>`, `-regtestblocksizewindow=<n>` | regtest only, debug options: the floor of the block size limit in place of 32,000,000 bytes, and the number of previous blocks the median is taken over in place of 5,040. Each must be at least 1, and every node of a test network needs the same values. On another network start-up fails with "<option> applies to regtest only." | `src/init.cpp`, `AppInitParameterInteraction`; `ReadChainArgs`, `src/chainparams.cpp`; `CRegTestParams`, `src/kernel/chainparams.cpp` |
| `-regtestlaunchissuance` | removed: not registered. Regtest always runs the launch rules (2.5) | no longer in `src/init.cpp` |
| `-minrelaytxfee=<amt>` | removed: not registered. The relay fee is the indexed fee (5.2) | no longer in `src/init.cpp` or `src/mempool_args.cpp` |
| `-snowstormtemplatelagms=<n>` | **pending merge** (`feat/ready-made-templates-2`, commit `93795212b6`): removed; not registered. The miner builds on the frozen overlay one behind the newest (8.9) | removed from `SetupServerArgs`, `src/init.cpp` |

An option that is not registered is refused: on the command line with "Invalid parameter <option>" (`src/common/args.cpp`) and in a configuration file with "Invalid configuration value <option>" (`src/common/configfile.cpp`), and the node does not start. The node's `doc/release-notes.md` says the same of `-excessiveblocksize` and `-adaptiveblocksize`. This was read from the code, not run. Remove these options from every configuration file, container image and service unit before upgrading.

### 10.1 One rule set

The node has one rule set for money and fees. `MonetaryNetwork` (`src/lotus_v2/monetary.h`) names the networks, which differ only in the work anchor, the work of each network's genesis target. The development profile that regtest ran by default is deleted; 2.5 says what regtest runs now, what went with the profile and what a regtest test suite must change.

### 10.2 `-minrelaytxfee`

- **Changed:** the option is removed.
- **Old → new:** a per-kilobyte relay fee rate → no such rate exists. The only fee rule the mempool applies is the indexed relay fee (5.2). A node started with `-minrelaytxfee`, on the command line or in a configuration file, does not start.
- **Consequence:** `getmempoolinfo` has no `minrelaytxfee` and `getnetworkinfo` no `relayfee`. `estimatefee` and `estimatesmartfee` return only the mempool's own minimum (section 9) and are not the fee to pay.
- **Node:** the option is no longer registered in `src/init.cpp` nor read in `src/mempool_args.cpp`; `V2IndexedRelayFee`, `src/validation.h`.
- **Test:** remove the option from every deployed configuration and test harness.

## 11. Chronik

Everything in this section is in the node at `44e9532708`. The two files a client generates from are `chronik/chronik-proto/proto/lotus_index.proto` and `chronik/chronik-proto/proto/chronik.proto`; both declare package `chronik`, proto3.

### 11.1 `/status` (`LotusStatusResponse`, `lotus_index.proto`)

- **Changed:** `GET /status` carries five fields after `limits`. Fields 1 to 10 are unchanged.
- **Old → new:** nothing after field 10 →

  | Number | Field | Type | Meaning | Present when |
  | --- | --- | --- | --- | --- |
  | 11 | `fee_rate` | `optional LotusFeeRate` | The relay rate, its tip and the floor rate | the node can price its tip (below) |
  | 12 | `coin_lifespan` | `optional LotusCoinLifespan` | The network's lifespan bounds and block interval | the node has a chain tip |
  | 13 | `block_size_limit` | `optional LotusBlockSizeLimit` | The size limit of the next block | the node has a chain tip |
  | 14 | `dust_limit_atoms` | `optional uint64` | The least a spendable native output of the next block may hold, in atoms | exactly when `fee_rate` is |
  | 15 | `rent_atoms_per_block_q32` | `optional string` | Atoms a coin pays for each block of lifespan beyond the minimum, times `2^32`: a decimal integer of up to 128 bits | exactly when `fee_rate` is |

  Sub-messages, with every field number:

  ```text
  LotusFeeRate        { uint64 atoms_per_kcu = 1; uint64 height = 2; uint64 floor_atoms_per_kcu = 3;
                        bytes block_id = 4; }
  LotusCoinLifespan   { uint64 height = 1; uint32 target_block_interval_seconds = 2;
                        uint64 min_blocks = 3; uint64 max_blocks = 4; }
  LotusBlockSizeLimit { uint64 limit = 1; uint64 median = 2; uint32 window = 3; uint64 height = 4; }
  ```

- **Which block each describes:**
  - `fee_rate.height` is the height of the tip the rates were computed on. `atoms_per_kcu` is the rate the node publishes for a transaction entering the next block, in atoms per 1,000 cost units; `floor_atoms_per_kcu` is the floor rate of the same tip, which a transaction that removes coins pays at least (5.3). Both products round up.
  - `dust_limit_atoms` and `rent_atoms_per_block_q32` are read from the same tip as `fee_rate` and apply to the block built on the tip `fee_rate.height` names. They are set in the same branch of the handler as `fee_rate`, so a response has all three or none.
  - `coin_lifespan.height` is the node's tip height when the value was read. `min_blocks`, `max_blocks` and `target_block_interval_seconds` are the network's parameters (`Consensus::Params::utxoLifespan`, `nPowTargetSpacing`) and do not move with the tip.
  - `block_size_limit.height` is the height of the tip the limit was computed on; no block larger than `limit` is valid on top of it. `limit` is 4 times `median` and never below 32,000,000; `median` is the median of the 5,040 sizes the limit reads; `window` is how many of those are sizes of real blocks (5,040, or the chain's length while it is shorter).
- **`fee_rate`, 14 and 15 are present on every network**, regtest included. They are absent in two cases: the node has no chain state manager, or pricing the tip fails (`AbcHost::GetIndexedFeeRate` returns no rate). A client treats a reply without them as "cannot price now" and asks again or reads `getfeerateinfo`. The host call that returned the per-kilobyte minimum relay fee (`MinRelayFeeRateSatsPerKb`) is removed.
- **The quote names the block it prices (`block_id`, field 4).** The node reads the fee rate, the height, and `block_id` (32 bytes, digest order) together from one tip under `cs_main` (commit `c75881567a`), before taking the index's database lock (`Handle`, `explorer_routes.cpp`). Because the index's anchor is read after, `fee_rate.height` and `fee_rate.block_id` can still differ from the reply's anchor during a tip change or reorganisation, but a client can now compare `(fee_rate.height, fee_rate.block_id)` directly against the tip it builds on and ask again if they differ.
- **`LotusCoinLifespan` has no rent field.** A draft of this message carried `rent_atoms_per_block = 5`, a flat stand-in. It is not in the node: the message ends at field 4, and the only rent a client reads is field 15 of the response, the indexed rate of the block that creates the coin. A coin that is not a coinbase lives `min_blocks` plus `floor(fee_share × 2^32 / rent_atoms_per_block_q32)` blocks, capped at `max_blocks`, where `fee_share` is its creating transaction's fee divided by the number of coins that transaction created; a coinbase coin lives `max_blocks`. A client generated from the draft must drop sub-field 5.
- **JSON form.** With `Accept: application/json` the field names are the proto names (`fee_rate`, `dust_limit_atoms`, …), 64-bit integers are decimal strings, and `target_block_interval_seconds` and `window` are JSON numbers.
- **Node:** `StatusRoute` and `Handle`, `chronik/native/ext/lotus_v2/http/explorer_routes.cpp`; `AbcHost::GetIndexedFeeRate`, `AbcHost::GetNextBlockSizeLimit`, `AbcHost::GetCoinLifespan`, `chronik/native/hosts/abc/abc_host.cpp`; `GetV2IndexedFeeRate`, `src/validation.cpp`; `BlockManager::NextBlockSizeLimit`, `src/node/blockstorage.h`. Commits `0aeeb34245` (floor rate), `810d6c0929` (fields 14 and 15), `c494248b10` (field 13), `4b861eebaf` (field 12), `c75881567a` (`LotusFeeRate.block_id = 4`).
- **Test:** `test/functional/chronik_fee_quote_block.py` checks `(height, block_id)` and the quoted rate across 40 mined blocks; `test/functional/chronik_indexed_fee.py` checks `fee_rate`, `dust_limit_atoms` and `rent_atoms_per_block_q32` against the RPC `getfeerateinfo`; `test/functional/chronik_coin_expiry.py` checks `coin_lifespan` and computes a coin's expiry height from field 15. Unit tests: `lotus_v2_http_tests` (`chronik/native/ext/lotus_v2/http/test/v2_http_tests.cpp`, including `status_reports_the_coin_lifespan` and the block size limit case) and `chronik_native_abc_v2_tests` (`src/test/chronik_native_abc_v2_tests.cpp`, commit `a431a81eaf`). A multi-node client treats nodes that publish different lifespan bounds as disagreeing.

### 11.2 `expiry_height`

- **Changed:** Chronik reports each unspent coin's expiry height, and marks a spend that took a coin under the expiry rule.
- **Old → new:** no such fields →

  | File | Message | Field | Type and number |
  | --- | --- | --- | --- |
  | `lotus_index.proto` | `LotusOutputRecord` | `expiry_height` | `optional uint64 = 16` |
  | `lotus_index.proto` | `LotusSpendInfo` | `expired` | `bool = 3` |
  | `chronik.proto` | `ScriptUtxo` | `expiry_height` | `optional uint64 = 14` |
  | `chronik.proto` | `Utxo` | `expiry_height` | `optional uint64 = 10` |
  | `chronik.proto` | `TxInput` | `expired_spend` | `bool = 11` |

  These are the only `expiry_height` fields in the two files.
- **Meaning:** until the expiry height only the coin's own script can spend it; from a block at that height on, anyone may, with an expired-spend input. The value is the node's own record of the coin (`Coin::GetExpirationHeight`), read from the node's coin set when the response is built, not a second computation in the index.
- **Present:**
  - `LotusOutputRecord.expiry_height`: only for a coin the node holds unspent. Absent for a spent output, for a burn, and where the node's coin set has no such coin.
  - `ScriptUtxo.expiry_height`, `Utxo.expiry_height`: only for a confirmed UTXO (`block_height >= 0`) the node holds. Absent for a UTXO still in the mempool (`block_height = -1`), whose expiry is fixed by the block that confirms it.
- **Routes that carry it:** `LotusOutputRecord` in `GET /outputs/:txid/:out_idx`, `POST /branches/utxos`, `POST /branches/outputs`, `GET /explorer/transactions/by-id/:txid/outputs` and `GET /explorer/assets/:token_id/outputs`; `ScriptUtxo` in `GET /script/:type/:payload/utxos` and `POST /script/batch/utxos`; `Utxo` in `GET /token-id/:token_id/utxos`. The coin inside an input record's `resolved_coin` is a spent coin and has no expiry height.
- **How an expired spend appears:**
  - On the coin: `LotusOutputRecord.spend.expired` is `true`, and `spend.transaction` and `spend.input_index` name the input that took it. It is `false` for every spend that satisfied the coin's script.
  - On the taking transaction's input list (`GET /explorer/transactions/by-id/:txid/inputs`, `LotusTxInputRecord`): `kind` is `"expired_spend"`, and `resolved_coin` is the coin taken (`availability` `"complete"`). The input has no witness and no `path_index`.
  - On the transaction in the older API (`/tx/:txid` and every route that returns a `Tx`): `TxInput.expired_spend` is `true`, in the mempool and once confirmed.
- **Input kinds: read `kind`, not `flags`.** `LotusTxInputRecord.kind` (`string = 3`) is one of `spend`, `legacy_spend`, `coinbase`, `legacy_coinbase`, `mint`, `expired_spend`. `LotusTxInputRecord.flags` (`uint32 = 2`) is the index's own number for the same thing: 1 spend, 2 coinbase, 3 mint, 4 legacy_spend, 5 legacy_coinbase, 6 expired_spend. It is not the input kind byte of the transaction, where an expired spend is 4, so a client that switches on `flags` as if it were the wire byte reads an expired spend as a legacy spend. An explorer shows an expired spend as such: no script, no signer.
- **Node:** `MakeOutputRecord`, `AttachCoinExpiry` and the inputs handler in `Dispatch`, `chronik/native/ext/lotus_v2/http/explorer_routes.cpp` (the kind strings are produced there); `INPUT_EXPIRED_SPEND` and `SpendsCoin`, `chronik/native/ext/lotus_v2/db/model.h`; `FinishUtxosImpl`, `chronik/native/core/query/group_utxos.cpp`; `AbcHost::CoinExpiryHeights`, `chronik/native/hosts/abc/abc_host.cpp`; `TxInput.expired_spend` is set in `chronik/native/core/query/util.cpp`. Commit `4b861eebaf`.
- **Test:** `test/functional/chronik_coin_expiry.py`: the expiry height on `/outputs`, on the transaction's output list and on the script's UTXO list equals `gettxout` and `scantxoutset` `expiryheight`; a mempool UTXO has none; a spent record has none; a stranger's expired spend shows `spend.expired`, `kind` `"expired_spend"`, `flags` 6 and `TxInput.expired_spend`; a spend by the coin's own script shows `legacy_spend` and no `expired_spend`. `test/functional/chronik_script_utxos.py` and `chronik_scripthash.py` compare `ScriptUtxo.expiry_height` with `gettxout`. Unit test: `expired_spend_is_indexed_as_such`, `chronik/native/ext/lotus_v2/db/test/v2_branch_tests.cpp`.

### 11.3 Generated code to regenerate

Every generated client regenerates from the two proto files at `44e9532708`: the TypeScript client, the Rust crate, the Dart client and the explorer's Go and JavaScript codecs. The messages that changed:

| File | Message | Change |
| --- | --- | --- |
| `lotus_index.proto` | `LotusStatusResponse` | new fields 11 to 15 (11.1) |
| `lotus_index.proto` | `LotusFeeRate`, `LotusCoinLifespan`, `LotusBlockSizeLimit` | new messages (11.1); `LotusFeeRate` gains `bytes block_id = 4` (commit `c75881567a`) |
| `lotus_index.proto` | `LotusOutputRecord` | new `expiry_height = 16` |
| `lotus_index.proto` | `LotusSpendInfo` | new `expired = 3` |
| `lotus_index.proto` | `LotusTxInputRecord` | no new field; `kind` gains the value `expired_spend` and `flags` the value 6 |
| `lotus_index.proto` | `LotusCapabilities`, `LotusBlockDetail`, `LotusTxDetail` | `finality` reported (11.6): `LotusCapabilities.finality = 10` is true on a node that runs Avalanche; `LotusBlockDetail.finality = 4` and `LotusTxDetail.finality = 6` are `"finalized"` or `"unknown"` |
| `chronik.proto` | `BlockInfo` | the four sums are `string` at 15 to 18; 10 to 13 are reserved (below) |
| `chronik.proto` | `ScriptUtxo` | new `expiry_height = 14`; **pending merge** (`53a404c7eb`): `sats` is 0 for a Lotus token coin and `token` carries `token_id` and `atoms` (11.10) |
| `chronik.proto` | `Utxo` | new `expiry_height = 10`; **pending merge** (`53a404c7eb`): same token-coin separation (11.10) |
| `chronik.proto` | `TxInput` | new `expired_spend = 11`; **pending merge** (`fb0d903912`): new `bool is_mint = 12` (11.10); **pending merge** (`53a404c7eb`): `sats` is 0 for a spent token coin and `token` carries its token |
| `chronik.proto` | `TxOutput`, `Token`, `ScriptRef` | **pending merge** (`53a404c7eb`, `f01d6646c2`): `TxOutput.sats` is 0 for a token output with `token` populated (`token_id` hex, `atoms`, `entry_idx = -1`, no `token_type`); `ScriptRef.script_type` accepts `branch`, `taproot`, and `asset` (11.10) |

- **`BlockInfo` sums.** `sum_input_sats = 15`, `sum_coinbase_output_sats = 16`, `sum_normal_output_sats = 17`, `sum_burned_sats = 18` are `string` fields holding decimal integers of atoms: a block can move more atoms than a 64-bit field holds. The former 64-bit fields at 10 to 13 are `reserved 10 to 13` and are never sent. A client built from the old file reads all four sums as zero. Commit `d9a8b93fca`; `test/functional/chronik_block_info.py`, `chronik_block.py` and `chronik_blocks.py` expect the strings.
- **State of the copies** in the parent repository at `861f099e88` (branch `docs/testnet-reset`), an earlier tip, checked by searching each file for the field names. It is kept as a list of what had to change; the client branch `work/testnet-reset-clients` has since regenerated codecs, and its state was not checked for this page. Regenerate against the proto files of the node under test whatever this table says:

  | Copy | Lacks |
  | --- | --- |
  | `sdk/typescript/chronik-client/src/proto/lotus_index.ts`, `chronik.ts` | status fields 11 to 15, `expiry_height`, `LotusSpendInfo.expired`, `TxInput.expired_spend`; `BlockInfo` sums are still 64-bit integers |
  | `sdk/rust/crates/lotus-chronik/proto/lotus_index.proto`, `chronik.proto` | the same: `LotusStatusResponse` ends at field 10, the sums are `int64` at 10 to 13 |
  | `sdk/dart/proto/chronik.proto` | `expiry_height`, `expired_spend`; the sums are `int64` at 10 to 13. There is no copy of `lotus_index.proto` |
  | `explorer/stats/chronikpb/lotus_index.pb.go` | status fields 11 to 15, `expiry_height`, `expired` |
  | `explorer/chronik-proto.mjs` (a hand-written codec) | `decodeLotusStatusResponse` stops at field 10; no `expiry_height`, no `expired` |

- **Test:** after regenerating, decode a `/status` reply from a regtest node started with `-chronik` and check fields 11 to 15 against `getfeerateinfo`, as `chronik_indexed_fee.py` does; decode a `BlockInfo` and check that the four sums are non-empty strings.

### 11.4 64-bit positions and limits

- **Changed:** nothing in either proto file. Inside the index, sizes and positions are 64-bit (3.5): `Bounds::MAX_BLOCK_BYTES`, `chronik/native/ext/lotus_v2/db/model.h`, is the largest block-size limit for which the index's bounds fit 64 bits, and is above `2^53`; a transaction's `data_pos` and `undo_pos` are `uint64_t` (`chronik/native/include/chronik/native/types.h`, `Host::LoadTx`, `Host::LoadRawTx`).
- **Unchanged widths a client should know:** `BlockchainInfo.tip_height = 2`, `BlockInfo.height = 3`, `ScriptUtxo.block_height = 2`, `Utxo.block_height = 2` and `MsgBlock.block_height = 3` are `int32`; `Tx.size = 11` is `uint32`; `BlockInfo.block_size = 6` is `uint64`. In `lotus_index.proto` heights, sizes, offsets and lengths are `uint64`.
- **Service limits** reported in `/status` `limits` are unchanged: `request_bytes` 32,768, `response_bytes` 262,144, `page_size` 100, `cursor_bytes` 2,048, `wire_chunk_bytes` 32,768, `examined_records` 1,024, `key_reads` 4,096 (`StatusRoute`).
- **Test:** `lotus_v2_branch_tests` (`chronik/native/ext/lotus_v2/db/test/v2_branch_tests.cpp`) checks `Bounds::MAX_BLOCK_BYTES` is above `2^53` and that one more is refused.

### 11.5 The node's Chronik functional tests for this section

All in `test/functional/` at `44e9532708`:

| Test | Covers |
| --- | --- |
| `chronik_indexed_fee.py` | `/status` `fee_rate`, `dust_limit_atoms`, `rent_atoms_per_block_q32`; fee bounds on `/broadcast-tx` and `/broadcast-txs` |
| `chronik_fee_quote_block.py` | `/status` `fee_rate.block_id` and `(height, block_id)` consistency across mined blocks (11.1) |
| `chronik_serves_block_bytes.py` | coinbase and transaction bytes as mined, `Tx.size`, output scripts (11.9); **pending merge** (`fb0d903912`, `53a404c7eb`): `is_mint` inputs and token `sats`/`token` separation (11.10) |
| `chronik_branch_unconfirmed.py` | **pending merge** (`532895b97d`, `6c8d41b955`): `/script/branch` and `/script/asset` unconfirmed and confirmed history/UTXOs, batch routes, token coins, and two-node Snowstorm scenario (11.10) |
| `chronik_coin_expiry.py` | `/status` `coin_lifespan`; `expiry_height` on every route; `spend.expired`, `kind` `expired_spend`, `TxInput.expired_spend` |
| `chronik_script_utxos.py`, `chronik_scripthash.py` | `ScriptUtxo.expiry_height` against `gettxout` |
| `chronik_block_info.py`, `chronik_block.py`, `chronik_blocks.py` | `BlockInfo` sums as decimal strings |

No functional test reads `/status` `block_size_limit`; it is covered by the unit tests named in 11.1.

### 11.6 Finality, the snapshot token and errors of the explorer routes

- **Finality.** `LotusBlockDetail.finality` (field 4) and `LotusTxDetail.finality` (field 6) are `"finalized"` for a block at or below the height the node's Avalanche vote has finalized, and for a transaction in such a block; everything else is `"unknown"`. Confirmation depth never makes a block final. The boundary is used only when the node's view is of the same tip as the index's anchor. `/status` `capabilities.finality` (field 10) is true on a node that runs Avalanche. Block and transaction summaries carry no finality. Before, every block and transaction was `"unknown"` and the capability false. Node: `FinalizedHeight`, `Context::Finality`, `chronik/native/ext/lotus_v2/http/explorer_routes.cpp`; `ChainFinalitySource`, `chronik/native/hosts/abc/abc_v2.cpp`. Test: `test/functional/chronik_avalanche.py`.
- **Snapshot token: 340 hex characters, version 2.** The token is lowercase hex of `02 || service epoch (16) || generation (u64, big-endian) || chain id || genesis || profile id || tip (32 each) || anchor height (u64, big-endian) || finalized flag (1) || finalized height (u64, big-endian)`: 170 bytes. The finality part pins the boundary, so a pinned request or a cursor goes stale when finality changes on the same tip. A version 1 token (322 characters starting `01`) is well formed and is answered `409 stale_snapshot`, so its holder asks again; any other malformed token is `400 invalid_request`. A client or relay that limits the token's length must allow 340. Node: `TOKEN_V1_HEX_SIZE`, `TOKEN_HEX_SIZE`, `IsSnapshotToken`, `Context::Token`, `Context::CheckToken`.
- **Errors.** An explorer route that fails answers with the HTTP status and a `LotusError` body: `code`, `message`, and, when the failure came after the snapshot was taken, `snapshot` and `coverage`. In JSON these are top-level fields. The codes: `400 invalid_request`, `400 invalid_limits`, `400 invalid_cursor`, `404 not_in_covered_chain`, `409 stale_cursor`, `409 stale_snapshot`, `413 record_limit`, `413 request_limit`, `416 invalid_range`, `503 index_unavailable`. Node: `Invalid`, `Limits`, `Unavailable`, `Missing`, `RecordLimit`, `InvalidCursor`, `StaleCursor`, `Meaning`, `Failure`.
- **`503 index_unavailable` under contention.** A request that finds the index's lock taken is answered `503 index_unavailable` at once, without `snapshot`; so is a request during which the tip or the finality boundary moved. It is not an outage: retry after a short delay. `/status` is answered this way too when the lock is taken.
- **Wire bytes.** `GET /explorer/transactions/by-id/:txid/wire` takes `offset` (default 0) and `length` (1 to 32,768, default 32,768; anything else `400 invalid_limits`). An `offset` above 0 needs a pinned snapshot token (`400 invalid_request` without one). An `offset` past the transaction's `wire_size` is `416 invalid_range`; an `offset` equal to it returns no bytes. The reply holds the bytes from `offset` to `min(offset + length, wire_size)`, so the last chunk is short. Node: `Wire`.
- **`/block-txs/:hash_or_height`** (core route, Protobuf only, 1.3) takes `page` (default 0) and `page_size` (1 to 200, default 25; outside that, `400`). `num_txs` is the block's transaction count, the coinbase included, and `num_pages` is `ceil(num_txs / page_size)`, whatever page was asked for. Node: `PlanBlockTxs`, `chronik/native/core/query/blocks.cpp`; `GetPageParams`, `chronik/native/core/query/handlers.cpp`; `MIN_BLOCK_TXS_PAGE_SIZE`, `MAX_BLOCK_TXS_PAGE_SIZE`, `DEFAULT_PAGE_SIZE`, `chronik/native/core/query/query.h`.

### 11.7 Native branch groups have no unconfirmed-transaction route (superseded by 11.10, pending merge)

At `0d62c87770`, the explorer routes serve confirmed history only (`coverage.scope` is `canonical_confirmed`), and the core route `/script/:type/:payload/unconfirmed-txs` takes the script types `p2pkh`, `p2sh`, `p2pk` and `other`, not a branch root; `branch` is a WebSocket subscription type only. **Pending merge** (`fix/chronik-mint-and-mempool`, 11.10) adds unconfirmed mempool tracking and HTTP + batch `/script` routes for `branch` (and `taproot`) and `asset`. Node: `FillCoverage`, `explorer_routes.cpp`; `chronik/native/core/script/script.cpp`; `chronik/native/ext/lotus_v2/groups/groups.cpp`.

### 11.8 A full Chronik event queue holds the node back

- **Changed:** Chronik's event queue (65,536 events or 256 MiB) no longer stops the node when it overflows. When Chronik falls behind, the thread that delivers validation events waits for it: the node keeps running and answering RPC, and Chronik misses no event, but validation and the other subscribers on that thread are held back until Chronik catches up. A Chronik task that throws still stops the node.
- **For operators:** the metrics `chronik_queue_events_total`, `chronik_queue_full_waits_total`, `chronik_queue_full_wait_seconds_total`, `chronik_queue_lock_wait_seconds_total`, `chronik_queue_depth_at_enqueue_total`, `chronik_queue_tasks_total` and `chronik_queue_task_seconds_total` (under the node's metric prefix) show waits, depth and indexing time. A rising full-wait count means Chronik is the bottleneck of the node.
- **For clients:** during such a wait Chronik's replies lag the node's RPC; read a reply's anchor height rather than assume it is the node's tip.
- **Node:** `NativeChronikValidationInterface`, `BoundedTaskQueue::Overflow::BLOCK`, `chronik/native/hosts/abc/abc_subscriber.cpp`; `src/node/metrics.cpp`. Test: `test/functional/chronik_queue_backpressure.py`.

### 11.9 Coinbase and transaction bytes as mined, `Tx.size`, and `-chronikreindex`

In `staging/testnet-reset` (`0d62c87770`, commits `82e0f04271` and `d72f220948`).

- **Changed:** Chronik's branch index and core routes now serve each block's and transaction's exact mined bytes, size, and output scripts instead of re-encoding from converted fields.
- **Old → new:**
  - **Coinbase input and wire bytes** (commit `d72f220948`): the branch index previously re-encoded every version 7 transaction and rewrote every coinbase input's outpoint to `prev_txid = 00..00` and `prev_index = 4294967295`, so the served wire did not hash to `txid`. It now slices each transaction directly from the block file and serves the block's exact 134-byte header and each coinbase's mined input (`prev_txid` = parent block id, `prev_index` = height; genesis coinbase `0` and `0`). Clients and explorers that normalised coinbase selectors to `00..00:4294967295` must match the mined outpoint instead.
  - **Core `Tx.size` and output scripts** (commit `82e0f04271`): `Tx.size` is now the exact serialized byte length of the node's version 7 transaction (for example, the genesis coinbase is 115 bytes, was 117), and each output's `output_script` is the node's own `scriptPubKey` (`CTxOut::V2ScriptPubKey`).
  - **Branch index schema 4 → 5 (`-chronikreindex` required):** because stored transaction wire sizes and checksums now reflect the real block bytes, `SCHEMA_VERSION` in `chronik/native/ext/lotus_v2/db/model.h` is bumped from `4` to `5`. An operator upgrading an existing version 4 Chronik index must restart with **`-chronikreindex`**.
- **Node:** `chronik/native/ext/lotus_v2/db/model.h` (`SCHEMA_VERSION = 5`), `chronik/native/hosts/abc/abc_v2.cpp`, `chronik/native/hosts/abc/abc_host.cpp` (commits `82e0f04271`, `d72f220948`).
- **Test:** `test/functional/chronik_serves_block_bytes.py`, `src/test/chronik_native_abc_v2_tests.cpp`, `src/test/chronik_native_abc_tests.cpp`.

### 11.10 Mint inputs, `/script/branch` & `/script/asset` HTTP and batch routes, and token coins separated from `sats` (pending merge)

**Pending merge** on `fix/chronik-mint-and-mempool` (tip `6c8d41b955`).

- **Changed:** four client-visible Chronik fixes and additions:
  1. **Mint inputs served in node order (`TxInput.is_mint = 12`, commit `fb0d903912`):** core routes (`/tx`, `/block-txs`, script/token histories, `/validate-tx`) previously dropped mint inputs, shifting every subsequent input's index. Every input is now served in the node's order, and `TxInput` in `chronik.proto` adds `bool is_mint = 12`: a mint input has `prev_out = (token_id, 0)`, `input_script` set to the mint witness script, and `output_script`, `sats`, and `is_legacy` unset. `BlockInfo.num_inputs` counts mint inputs, and `spent_by` indices match the node's input index (an older index keeps old spent-by indices after mint inputs until `-chronikreindex`).
  2. **Unconfirmed view and HTTP `/script/branch` and `/script/asset` routes (commits `76b06e28ce`, `532895b97d`):** the core mempool now tracks unconfirmed history and coins for every extension group (`branch` and `asset`). `GET /script/:type/:payload/{history,confirmed-txs,unconfirmed-txs,utxos}` now accept `branch` (and alias `taproot`, 32-byte branch root) and `asset` (32-byte token id) alongside `p2pkh`, `p2sh`, `p2pk`, and `other`.
  3. **Batch script routes accept `branch` and `asset` (commit `f01d6646c2`):** `POST /script/batch/utxos` and `POST /script/batch/summary` (`ScriptRef` in `chronik.proto`) resolve script types through the same `ScriptTarget::Find` lookup (`chronik/native/core/query/handlers.cpp`) and now accept `branch`, `taproot`, and `asset`.
  4. **Token coins separated from native `sats` + core schema 13 → 14 (`-chronikreindex` required, commit `53a404c7eb`):** previously Chronik served a Lotus token output's token quantity in `sats` with nothing marking it. `SetOutputValue` (`chronik/native/core/query/query.h`) now sets `sats = 0` for every Lotus token output (`HAS_TOKEN`) across `TxOutput`, `TxInput`, `ScriptUtxo`, and `Utxo`, and populates the existing `token` field (`token_id` = hex id as the node writes it, `atoms` = token quantity, `entry_idx = -1`, no `token_type`). Confirmed branch and asset UTXO tables are renamed `branch_utxo` / `asset_utxo` → `branch_coin` / `asset_coin` (`chronik/native/ext/lotus_v2/groups/groups.h`) storing each coin's output frame (`UtxoDataOutput`), and `chronik::native::schema::kCurrentIndexerVersion` bumps from `13` to `14` (`chronik/native/include/chronik/native/schema.h`), requiring **`-chronikreindex`**.
- **Node:** `chronik/chronik-proto/proto/chronik.proto`, `chronik/native/core/query/handlers.cpp`, `chronik/native/core/query/query.h`, `chronik/native/core/query/group_utxos.cpp`, `chronik/native/core/mem/mempool.cpp`, `chronik/native/ext/lotus_v2/groups/groups.h` and `.cpp`, `chronik/native/hosts/abc/abc_host.cpp`, `chronik/native/include/chronik/native/schema.h` (commits `fb0d903912`, `76b06e28ce`, `532895b97d`, `53a404c7eb`, `f01d6646c2`, `6c8d41b955`).
- **Test:** `test/functional/chronik_branch_unconfirmed.py`, `test/functional/chronik_serves_block_bytes.py`, `chronik/native/test/query_tests.cpp`, `chronik/native/test/mem_mempool_tests.cpp`, `chronik/native/test/index_spent_by_tests.cpp`, `src/test/chronik_native_abc_tests.cpp`.

## 12. State roots and proofs

All of this section describes the node at `44e9532708`. 12.3 is the prefix-compressed coin tree, which is now the node's tree.

### 12.1 State root: two steps, and a 32-byte opening

- **Changed:** how a header's `state_root` is hashed, and the monetary record.
- **Old → new:**
  - State root: one hash, `H_state(00 || ChainID || height:u64 || UtxoRoot || len || record || history_root)` → two:

    ```text
    core       = H_state(01 || UtxoRoot:32 || len:u8 || record)                         126-byte preimage
    state_root = H_state(00 || ChainID:32 || height:u64 || core:32 || history_root:32)  105-byte preimage
    ```

    Integers are little-endian. `H_state` is `TaggedHash(HashDomain::State, ·)`; its tag is in [P02's hash registry](decisions/commitments-and-state.md#hash-registry) and is `Lotus/state` (0.5).
  - Record, on every network: 92 bytes, `len = 0x5c`.

    | Offset | Bytes | Field |
    | --- | --- | --- |
    | 0 | 16 | `bootstrap_reserve:u128` |
    | 16 | 8 | `tail_subsidy:u64` |
    | 24 | 32 | `prev_work:u256` |
    | 56 | 36 | `ref_work_acc:u288` |

    There is no `ema_block_cost` field and no `chain_work` field. Encoding a launch state with a non-zero average of block cost throws; decoding refuses a zero `prev_work` and a zero `ref_work_acc`.
  - The 56-byte record of the development profile is deleted; only 92 bytes is accepted.
  - Genesis: no exception. The genesis block commits `history_root` = 32 zero bytes, the root of the empty tree, in the same place every other block commits its tree. The node derives the root from the headers it holds and never takes it from a peer or a state file: a fast-sync state whose `history_root` differs from the derived one is refused, which also refuses a zero root above genesis.
  - Opening the history root from a header: was the coin tree's root plus the whole record → the 32-byte `core` alone (`VerifyHistoryOpening`).
  - Stored and sent form (`EncodeCommittedMonetaryState`): the record followed by the 32-byte history root, 124 bytes, always. The state root does not hash these bytes.
  - `getblockmonetarystate <blockhash>` returns:

    | Field | Type | Value |
    | --- | --- | --- |
    | `height` | number | the block's height |
    | `committed` | hex | the record followed by the history root: 124 bytes |
    | `core` | hex | the record alone: 92 bytes. This is the record, not the 32-byte `core` hash of the formula above |
    | `history_root` | hex | the 32-byte root, in digest order (0.6) |
    | `utxo_root` | hex, optional | the coin tree root the block commits, while the node holds the block's record (0.7) |
    | `bootstrap_reserve`, `tail_subsidy`, `next_bootstrap`, `next_subsidy` | decimal strings | atoms |
    | `next_fee_floor_base_per_kcu` | number | the base rate of the next block's fee floor |

    The RPC does not return the 32-byte `core` hash. With `utxo_root`, the record, `history_root`, the chain id and the height, a client recomputes `core` and the state root and compares it with the header's.
  - Chain work has no field. The work of the chain through a block is the top node's sum in the tree it commits plus the work of its own bits (12.2).
- **Node:** `EncodeMonetaryState`, `DecodeMonetaryState`, `EncodeCommittedMonetaryState`, `StateCore`, `StateRootFromCore`, `StateRoot`, `VerifyHistoryOpening`, and the constant `MONETARY_RECORD_BYTES` (92), `src/lotus_v2/sparse_state.h` and `.cpp`; `getblockmonetarystate`, `src/rpc/blockchain.cpp`. Commits `1a9a6eaeaa` (two steps), `b81b6e0178` (no cumulative work), `3cac5d9401` (no average of block cost in the launch record).
- **Affects:** every state root, so every block hash; light clients, snapshot verifiers, anything that recomputes a state root or decodes `getblockmonetarystate`.
- **Test:** the `state` object of the shared vectors (12.2): `utxo_root`, a 92-byte `record`, the 126-byte `core_preimage`, `core`, and under `roots` a block at height 5 and a genesis block (height 0, zero `history_root`), each with its 105-byte `preimage` and `state_root`. The `proofs.opening` object adds one more: height 37 with `utxo_root`, `record`, `core`, `history_root` and `state_root`. The node checks these in `reference_vectors`, `reference_proof_vectors` and `state_root_is_core_then_history`, `src/test/lotus_v2_header_history_tests.cpp`. The genesis state roots printed in the earlier edition of this page were not re-derived at `44e9532708` and are removed; read a network's genesis state root from `getblockheader` on a node built from that commit.

### 12.2 Header history tree: nodes carry work and time

- **Changed:** every node of the tree a block commits over its ancestors.
- **Old → new:** a node was a 32-byte hash → a triple `(hash: 32 bytes, w: u256, mtp: u64)`, 72 bytes in a preimage (`hash || w as 32 bytes || mtp as 8 bytes`).

  ```text
  leaf j     hash = H_hh(ChainID || 00 || j:u64 || BlockID_j)
             w    = floor(2^256 / (target_j + 1)); mtp = block j's median time past
  internal   hash = H_hh(ChainID || 01 || k:u8 || L (72 bytes) || R (72 bytes))     k = height of the children
             w = L.w + R.w, below 2^256; mtp = R.mtp; L.mtp <= R.mtp
  padding    the empty right child is 72 zero bytes; the parent keeps L.w and L.mtp
  root       H_hh(ChainID || 02 || count:u64 || top (72 bytes)); 32 zero bytes for count 0
  ```

  `H_hh` is `TaggedHash(HashDomain::HeaderHistory, ·)`. The block at height `h` commits the tree over heights 0 to `h − 1`. An append that would make times decrease or work reach `2^256` is invalid, and so is the block. [The header history tree](header-history-tree.md) is the normative text.
- **Proof wire format** (`EncodeHeaderInclusionProof`, `DecodeHeaderInclusionProof`):

  ```text
  leaf_height:u64 || total_count:u64 || block_hash:32 || w:32 || mtp:u64 || n:u8 || n × 72 bytes
  ```

  One sibling for each level from the leaf's own level up; `n` is the depth of the tree of `total_count` leaves, at most 64. The proof is `89 + 72n` bytes: 521 for the 37-leaf tree of the vectors, 1,529 at a million blocks. A verified proof also gives the work of the chain before the leaf (the sum of the left siblings) and the total work. A sibling where the tree is padded must be exactly the empty node, and no other sibling may be.
- **Other proof shapes in the library:** a node proof (`HeaderNodeProof`: `level`, `index`, `total_count`, the node, and one sibling per level above it), the prefix check (`VerifyHistoryPrefix`: the tree block `h` itself committed is the left part of a later tree) and the window check (`VerifyHistoryWindow`: the exact work of a run of blocks before `h`). Only the inclusion proof and the frontier have a byte encoding in the node; a node proof is a structure, given field by field in the vectors.
- **Nothing serves proofs.** At `44e9532708` no RPC and no P2P message returns or checks a history proof: `src/rpc` and `src/net_processing.cpp` contain no use of the proof functions, and the only history value an RPC returns is `getblockmonetarystate` `history_root`. The node keeps the whole tree in memory (`Chainstate::m_header_history_tree`), but nothing reads proofs out of it. A client cannot fetch a proof from a node; it can build and check them from headers it already has.
- **Node:** `src/lotus_v2/header_history.h` and `.cpp`: `HeaderLeafNode`, `HeaderInternalNode`, `AppendHeaderToFrontier`, `HeaderHistoryTop`, `HeaderHistoryRoot`, `VerifyHeaderInclusionProof`, `VerifyHeaderNodeProof`, `VerifyHistoryPrefix`, `VerifyHistoryWindow`, `EncodeHeaderInclusionProof`, `HeaderHistoryTree`. Commit `febf42fdf3`.
- **Vectors:** `src/test/data/header_history_vectors.json` in the node and `tools/lotus-v2-reference/vectors/header_history_vectors.json` are byte-identical (SHA-256 `ce289daa820925548ff682fd23038c0a089022b68e3ade6651cd80865cae9c99`, regenerated with the labels of 0.5) and must stay so. The file has five top-level keys:
  - `chain_id`, and `leaves`: 8 leaves, each with `height`, `block_id`, `bits`, `preimage`, `hash`, `w`, `mtp`.
  - `trees`: for 0, 1, 2, 3, 4, 5 and 8 leaves, `levels` (every node), `internal_preimages`, `root_preimage`, `root` and `total_work`.
  - `state`: the two-step state root (12.1).
  - `proofs`: a tree of 37 leaves (`count`, `leaves`, `root`) and
    - `inclusion`: 5 proofs, for leaves 0, 31, 32, 35 and 36, each with `leaf_height`, `total_count`, the `proof` bytes (521 each), `root`, `prefix_work` and `total_work`;
    - `opening`: the state root of a block at height 37 that commits that tree's root (`height`, `utxo_root`, `record`, `core`, `history_root`, `state_root`);
    - `prefix`: 5 cases (leaf 5 of 37, 20 of 33, 32 of 37, 36 of 37, 1 of 2), each with the `proof`, its `root`, the `committed_root` that must be accepted and `other_roots` that must not;
    - `windows`: 3 leaves (36 with levels 4 and 5, 20 with level 4, 31 with level 4), each level giving the `left_neighbour` node proof and the expected `begin` and `work`;
    - `must_reject`: 14 proofs with a `why`, a `proof` and a `root`, each of which a verifier must refuse: a padding sibling with work, with a time, with a hash; a real sibling replaced by padding; wrong leaf work; wrong leaf time; wrong sibling work; wrong sibling time; count one more; count one less; wrong leaf height; wrong block; one sibling too few; one sibling too many.
- **Test:** rebuild every tree of the file and compare each byte; verify every `inclusion`, `opening`, `prefix` and `windows` case and produce the same bytes; refuse every `must_reject` proof. The node does this in `reference_vectors` and `reference_proof_vectors`, `src/test/lotus_v2_header_history_tests.cpp` (suite `lotus_v2_header_history_tests`); the reference model in `tools/lotus-v2-reference/tests/test_header_history.py`. The vectors are generated by `src/test/data/generate_header_history_vectors.py`.

### 12.3 Coin tree: prefix-compressed, in a store of its own

- **Changed:** the tree behind the coin root, and where the node keeps it. In the node since merge `62e8164657`.
- **What it means for a client that does not verify coin proofs: nothing in any interface.** No RPC, P2P message or Chronik field changed shape or meaning with it. A state root still commits what 12.1 says; only the value of every non-empty coin root is different from a node before the merge, and so every state root and block hash after a chain's first coin. Genesis hashes did not change: a genesis block creates no coins and the empty root is the same. A fixture that recorded blocks, state roots or block hashes from an earlier build is regenerated.
- **Old → new, the tree:** a node at every depth where two or more coins shared the prefix, `node = H_utxo(01 || depth:u16 || left || right)` → a node only where two non-empty subtrees split, with the shared prefix in its preimage:

  ```text
  key    = TxID, with bytes 28..31 XORed with the output index (u32, little-endian)
  bit d  = (key[d / 8] >> (d % 8)) & 1; 0 goes left, 1 goes right
  leaf   = H_utxo(00 || key:32 || CompactSize(len) || coin record)
  node   = H_utxo(03 || depth:u16 || prefix:32 || left:32 || right:32)     depth 0..255, a 99-byte preimage
  empty  = H_utxo(02)
  prefix = the key's bits below depth, every bit at or above depth zero
  ```

  A subtree with no coin does not appear, a subtree with one coin is that coin's `leaf` whatever its depth, and a subtree with more is the `node` at the first bit where its keys part. Neither side of a node is empty. The root of an empty tree is `empty`. The coin record is unchanged: `TxID:32 || index:u32 || CompactSize(n) || output (n bytes) || creation_height:u64 || creation_parent_mtp:u64 || coinbase:u8 || version:u8 (2) || fee_per_output:u64 || expiration_height:u64`. The rule in full is [P02](decisions/commitments-and-state.md).
- **Proof shape** (`CoinProof`, a structure; the node defines no byte encoding for it and serves it nowhere): `presence`, 0 empty tree, 1 the queried coin, 2 another coin ends the query's walk, 3 a node whose prefix the query's key leaves ends the walk (new); the coin when `presence` is 1 or 2; when it is 3, that node's `depth`, `prefix`, `left` and `right`; a 256-bit `bitmap` whose bit `d` marks a node splitting at depth `d` on the walk; and the `siblings`, one 32-byte hash per set bit, deepest first.
- **Nothing serves coin proofs.** No RPC returns a `CoinProof` (`src/rpc` has no use of it). A client that wants one builds it from coins it holds.
- **Old → new, on disk (node operators):** block states were one file per block under `<datadir>/v2_state/`, every tree held whole in memory → the tree's nodes and the block states live in a store under `utxo_tree` beside the coins database, written in bulk when the coins are flushed. Memory and start-up time no longer grow with the number of coins. At start-up the node compares the stored state of the tip with the tip header's state root; if the store has no matching state it derives the states again from the blocks on disk, and if it cannot it refuses to start and names the block. `-reindex` starts the store afresh. States more than 2,016 blocks below the tip are dropped. A data directory from a build before the merge holds blocks whose state roots the new tree does not reproduce: resynchronise it.
- **Store schema 5 and automatic rebuild of older stores.** The store records a schema version, now 5 (3: a block's state ends with its difficulty bits; 4: every value carries a check; 5: a block's coinbase coins enter the tree with its child, 0.7). As of commit `fd51477e47`, opening a store written with an older schema deletes it and rebuilds it automatically from the blocks on disk (verifying every derived state against its block's header; no `-reindex` needed for an older schema on valid blocks). A store written by a newer version is still refused and left untouched, and a store of another chain or a damaged store still stops the node. As of commit `573adfabb7`, tree store errors no longer derive from `std::runtime_error`, so `getfeerateinfo`, wallet sends, dust checks, and Chronik stop the node on a damaged store instead of swallowing the error. Node: `SCHEMA_VERSION` and `UtxoTreeStore::Open`, `src/lotus_v2/utxo_tree_store.cpp` and `.h`; `src/validation.cpp`; `chronik/native/hosts/abc/abc_host.cpp`. Test: `test/functional/feature_utxo_tree_store.py`, `src/test/utxo_tree_store_tests.cpp`, `test/functional/feature_utxo_tree_damage.py`.
- **Reference model:** `tools/lotus-v2-reference/lotus_v2_reference/utxo_tree.py` (`tests/test_utxo_tree.py`, `tests/test_utxo_proof.py`) is the same tree. The node's vectors, `src/test/data/utxo_tree_reference.json`, are written from the reference model by `src/lotus_v2/generate_utxo_tree_reference_vectors.py`: an empty root, leaves, nodes and roots a client's implementation can be run against. There is no copy of that file under `tools/lotus-v2-reference/vectors`.
- **Node:** `OutpointKey`, `UtxoLeaf`, `UtxoNode`, `EmptyUtxoRoot`, `EncodeCoin`, `ProofPresence`, `UtxoProofNode`, `CoinProof`, `VerifyCoinProof`, `src/lotus_v2/sparse_state.h` and `.cpp`; `src/lotus_v2/utxo_tree_store.h`, `utxo_tree_cache.h`; the store's directory, `src/validation.cpp`.
- **Test:** `src/test/utxo_tree_reference_tests.cpp` (the vectors), `utxo_tree_store_tests.cpp`, `utxo_tree_flush_tests.cpp`; `test/functional/feature_utxo_tree_store.py`, `feature_utxo_tree_crash.py`, `feature_utxo_tree_reorg.py`, `feature_utxo_tree_fast_sync.py`.

## 13. Avalanche (policy)

None of this is consensus. The amounts are per-network defaults in `Consensus::Params`; a node's options can override them, on test chains only for the two stake options.

### 13.1 What can be staked

- **Changed:** the kind of coin a proof may stake.
- **Old → new:** any coin paying the stake key → only a plain native coin whose single branch is the key-hash leaf of the stake key, the lock of that key's type-1 address. A stake is refused as `destination-type-not-supported` when the coin is a legacy output, has flags, a token or a state root, has more than one branch or a path other than `{0}`, or the stake key is not compressed; and as `destination-mismatch` when it has that shape but is locked to another key or script. The other checks are unchanged: `utxo-missing-or-spent`, `coinbase-mismatch`, `height-mismatch`, `amount-mismatch`, `immature-utxo`, `amount-below-dust-threshold`, `expired-proof`.
- **Node:** `Proof::verifyUtxos` and `Proof::verify`, `src/avalanche/proof.cpp`. Commit `88dde7af73`.
- **Test:** `test/functional/abc_rpc_avalancheproof.py` (a legacy stake fails with `destination-type-not-supported`).

### 13.2 Amounts, maturity and quorum

- **Changed:** the stake and quorum amounts, now set per network.
- **Old → new:** one constant of 10,000 XPI a stake (still `PROOF_DUST_THRESHOLD`, used by tests only) →

  | | Mainnet | Testnet | Regtest | Field | Option that overrides it |
  | --- | --- | --- | --- | --- | --- |
  | Smallest staked coin | 100,000 XPI | 100,000 XPI | 100 XPI | `avalancheStakeDust` | `-avaproofstakeutxodustthreshold` (test chains only) |
  | Confirmations a stake needs | 5,040 | 5,040 | 2,016 | `avalancheStakeMaturity` | `-avaproofstakeutxoconfirmations` (test chains only) |
  | Total stake for a quorum | 62,500,000,000 XPI | 62,500,000,000 XPI | 10,000 XPI | `avalancheMinQuorumStake` | `-avaminquorumstake` |
  | Stake as a share of the issued supply | 10 per mille (1%) | 10 per mille (1%) | 1 per mille (0.1%) | `avalancheMinQuorumSupplyPermille` | `-avaminquorumsupplypermille` |
  | Connected Avalanche nodes for a quorum | 8 | 15 | 8 | `avalancheMinQuorumNodes` | `-avaminquorumnodes` |

  A stake at height `h` is mature once the tip is at `h + confirmations − 1` or higher.
- **When a quorum is established** (`Processor::isQuorumEstablished`): the node is out of initial block download; at least the network's number of connected Avalanche nodes, 8 on mainnet and regtest and 15 on testnet (`-avaminquorumnodes`); at least 8 peers have sent `avaproofs` (`-avaminavaproofsnodecount`); the total stake of known proofs is at least the quorum amount; the node has a connected node for at least 80% of that stake (`-avaminquorumconnectedstakeratio`); and the total stake is at least the per-mille share of the supply the tip's state commits. Once true it is latched for the life of the process, except the node count, which is checked every time.
- **Node:** `avalancheStakeDust`, `avalancheStakeMaturity`, `avalancheMinQuorumStake`, `avalancheMinQuorumSupplyPermille`, `src/consensus/params.h` and `src/kernel/chainparams.cpp`; `Processor::MakeProcessor` and `Processor::isQuorumEstablished`, `src/avalanche/processor.cpp`; `avalancheMinQuorumNodes`, `src/kernel/chainparams.cpp`; the defaults `AVALANCHE_DEFAULT_MIN_AVAPROOFS_NODE_COUNT`, `AVALANCHE_DEFAULT_MIN_QUORUM_CONNECTED_STAKE_RATIO`, `src/avalanche/avalanche.h`; the option checks in `src/init.cpp`.
- **Test:** `test/functional/abc_p2p_avalanche_quorum.py` (quorum detection), `abc_feature_avalanche_options.py` (how the options interact); `src/avalanche/test/processor_tests.cpp` asserts the node counts of the three networks. No test was found that asserts the mainnet and testnet amounts; read them from `src/kernel/chainparams.cpp` or from the defaults `lotusd -help` prints for the four options.

### 13.3 Parked blocks

- **Changed:** who releases a parked chain.
- **Old → new:** enough work always released a parked chain → it depends on whether the node has an established quorum:
  - With a quorum, a parked chain is released only by a vote or by the operator (`unparkblock`), whatever work it gathers. A reorganisation of more than one block is parked on arrival (`-parkdeepreorg`, on by default) so the quorum can vote on it.
  - Without a quorum, a deep reorganisation is not parked, and a parked chain that competes with the active chain is released once it has more work than the active tip plus the work the active chain added since the fork; for a fork 1 to 3 blocks deep the added amount is halved. A parked chain that builds on the active tip is not released by work.
  - A chain that leaves out an Avalanche-finalized block is never released by work, with or without a quorum.
  - A park for a finalized-batch mismatch is a work penalty and is retried by work in both cases.
- **Node:** `Chainstate::FindMostWorkChain` and `ChainstateManager::AcceptBlock`, `src/validation.cpp`. Commits `a886dd701d`, `5462742124`.
- **Test:** `test/functional/abc_feature_unpark_by_work.py`, `abc_feature_parkedchain.py`. An explorer shows `getchaintips` status `parked` as such.

### 13.4 Across a restart

- **Changed:** finality now survives a restart. The earlier edition of this page listed it as pending.
- **Old → new:** the finalized block was held in memory only → the hash of the last block finalized by votes is recorded with the block index (written at the next block index flush) and restored at startup. If the recorded block is on the active chain it is final again at once; if it is not, finality resumes from the fork point between it and the active chain, and the recorded block is remembered and becomes final as soon as it is active. A vote for a block that is not on the active chain is likewise kept and applied when the block becomes active; it does not move the node to another chain.
- **The quorum itself is not stored.** Whether a quorum is established is a latch in memory and is recomputed after a restart. Known peers and their proofs are saved to the peers file and reloaded (`-persistavapeers`, on by default), then voted on again. Until the node has a quorum again the no-quorum rules of 13.3 apply, with the restored finalized block still protected: a chain that leaves it out stays parked.
- **Node:** `Chainstate::SetAvalancheFinalizedBlock`, `RestoreAvalancheFinalizedBlock`, `AvalancheFinalizeBlock`, `ApplyPendingAvalancheFinalization`, `src/validation.cpp`; `BlockManager::SetFinalizedBlock` and `GetFinalizedBlock`, `src/node/blockstorage.h`; the call at startup in `src/node/chainstate.cpp`; the peers file in the `Processor` constructor and destructor, `src/avalanche/processor.cpp`. Commits `6c53b70afb`, `f775933be7`.
- **Test:** `test/functional/abc_feature_resync_follows_quorum.py` (finality is kept across a restart; with no quorum yet the rejected chain stays parked at three times the work; the operator can still release it), `abc_rpc_getblockchaininfo_avalanche_finalized.py` (`getblockchaininfo` `finalized_blockhash`). An explorer reads `finalized_blockhash` after a node restart instead of assuming finality was lost.

### 13.5 Finality after a reset: none for at least two weeks

Unchanged in the node at `44e9532708`; stated here because every client that shows or waits on finality meets it on the first day.

- **What a quorum needs on mainnet and testnet** (13.2): 62,500,000,000 XPI staked in total, which must also be at least 1% of the issued supply; every staked coin at least 100,000 XPI and 5,040 blocks old; at least 8 connected Avalanche nodes on mainnet and 15 on testnet, and `avaproofs` received from at least 8 peers; a connected node for 80% of the known stake.
- **What that takes.** A new chain starts with no coins (2.1). Block 1 issues 12,413,580.322265 XPI and the subsidy falls slowly from there, so the chain has issued 62,500,000,000 XPI only after about 5,040 blocks, one week at 120 seconds a block. A coin staked then is 5,040 blocks old a week later. So no node has a quorum before about block 10,080, two weeks after the first block, and only if the whole issue of the first week is staked the moment it exists, in coins of at least 100,000 XPI. Any smaller share staked puts the date later.
- **What a client sees until then.**
  - RPC `isfinalblock` and `isfinaltransaction` do not return `false`. They fail with error code `-1` (`RPC_MISC_ERROR`) and the message "Avalanche is not ready to poll yet.".
  - Chronik's `is_final` is `false` wherever the field appears: blocks, transactions and UTXOs.
  - Nothing is parked by the real-time target (8.8), which needs a finalized block, or for the treasury's share of the coinbase, which is checked only with a quorum.
  - Transactions and blocks confirm as on any proof-of-work chain, and a reorganisation is settled by work (13.3, without a quorum).
- **What clients must do.** Do not wait on finality: a wallet, exchange integration or test that blocks until `is_final` is true, or until `isfinaltransaction` returns true, never proceeds during this period. Use confirmations. Treat the error "Avalanche is not ready to poll yet." as "not final", not as a failure of the node. Keep the finality display, since it becomes meaningful when a quorum forms, and make no assumption about when that is.
- **Regtest** needs 10,000 XPI in coins of at least 100 XPI that are 2,016 blocks old, 0.1% of supply, and 8 nodes; tests lower these with the options of 13.2.
- **Node:** `avalancheStakeDust`, `avalancheStakeMaturity`, `avalancheMinQuorumStake`, `avalancheMinQuorumSupplyPermille` in `CMainParams` and `CTestNetParams`, `src/kernel/chainparams.cpp`; `Processor::isQuorumEstablished`, `src/avalanche/processor.cpp`; `isfinalblock`, `isfinaltransaction`, `src/rpc/avalanche.cpp`; `set_is_final`, `chronik/native/core/query/blocks.cpp` and `group_utxos.cpp`.
- **Test:** against a new testnet or a regtest node with no stake, call `isfinalblock <tip>` and expect the error above; read a block from Chronik and expect `is_final` false.

### 13.6 No Avalanche transaction pre-consensus while Snowstorm is on

- **Changed:** Snowstorm and Avalanche pre-consensus both decide between mempool transactions, and could decide a double spend opposite ways. Snowstorm is on by default (`-snowstorm`, default 1) on every network. Before, `-avalanchepreconsensus=1` given without an explicit `-snowstorm` silently turned Snowstorm off, and `finalizetransaction` and Avalanche transaction batches worked while Snowstorm ran.
- **Now, while Snowstorm decides transactions** (the default):
  - `-avalanchepreconsensus` and `-avalanchepreconsensusmining` are refused at start-up: "Avalanche transaction pre-consensus (-avalanchepreconsensus, -avalanchepreconsensusmining) cannot run while Snowstorm decides transactions on this node (Snowstorm is on by default). Pass -snowstorm=0 to use pre-consensus." `-txrelayshortids=0` is refused the same way ("Snowstorm needs -txrelayshortids=1 …").
  - RPC `finalizetransaction` fails with `-1` (`RPC_MISC_ERROR`), "finalizetransaction can't be used while Snowstorm decides transactions on this node (pass -snowstorm=0 to use it)", and finalizes nothing.
  - An `avabatch` announcement from a peer is ignored.
- **Escape:** `-snowstorm=0` turns Snowstorm off; pre-consensus and `finalizetransaction` then work as before. Avalanche still finalizes blocks, proofs, staking reward winners and the treasury's share with Snowstorm on.
- **Node:** `node::SnowstormDecidesTransactions`, `src/node/snowstorm_host.cpp`; `DEFAULT_SNOWSTORM`, `src/node/snowstorm.h`; the start-up checks in `src/init.cpp`; `finalizetransaction`, `src/rpc/avalanche.cpp`; the `avabatch` handlers in `src/net_processing.cpp`.
- **Test:** `test/functional/feature_snowstorm_avalanche_txs.py`; `abc_mining_avalanche_preconsensus.py` runs with `-snowstorm=0`. A test harness or service that passes `-avalanchepreconsensus` must also pass `-snowstorm=0`.

### 13.7 Snowstorm on small networks and below the sample size (partially pending merge)

- **In `staging/testnet-reset` (`0d62c87770`, commits `9c9cb25982`, `c12377ef2a`, `e747ac06c4`, `0d62c87770`):**
  - **Testnet sample size is 15:** each network sets its own default Snowstorm sample size `K` in chain parameters (`node::SnowstormSampleSize`, `src/kernel/chainparams.cpp`, `src/node/snowstorm.h`): `15` on testnet, `37` on mainnet and regtest (`-snowstormsamplesize` still overrides it).
  - **Polling below `K`:** a round polls `polled_peers(D, K) = min(D, K)` pollable outbound peers (`src/snowstorm/include/snowstorm/v2/evidence.h`). `getsnowstorminfo` adds `host.polled_per_round` (`src/node/snowstorm_host.cpp`).
  - **Test:** `src/test/snowstorm_host_tests.cpp`, `src/test/snowstorm_host_order_tests.cpp`, `test/functional/p2p_snowstorm_small_networks.py`.
- **Pending merge on `feat/snowstorm-estimate-gate` (tip `565acf9169`, commits `d5aed55025`, `e084ee0298`, `366d705735`, `373120b734`, `565acf9169`):**
  - **3 unanimous rounds for 1 to 6 polled peers** (commit `d5aed55025`): when polling 1 to 6 peers, every polled peer must answer and agree, and both root and item runs qualify after `UNANIMOUS_RUN_LENGTH = 3` consecutive unanimous rounds (`src/snowstorm/include/snowstorm/v2/evidence.h`, `src/snowstorm/src/v2/run_table.cpp`), replacing the earlier 41/21/14/11/9/7 run-length formula.
  - **Network-size estimate gate below `K`** (commits `e084ee0298`, `366d705735`): below `K`, a node opens Snowstorm rounds only when its network-size estimate `E` (sampled once per tip into `TipChanged::network_size`, ignoring estimates derived solely from the node's own claims) is covered by the node and its `n` polled peers with a 3/2 margin: `(n + 1) * 3 >= E * 2` (`may_freeze` in `src/snowstorm/include/snowstorm/v2/evidence.h`). With no estimate or when the gate does not hold, the tip runs with Snowstorm off (ordinary relay and templates), so small-network test harnesses and two-node setups must exchange `netsize` claims (3.9) before Snowstorm activates.
  - **`getsnowstorminfo` fields:** adds `host.network_size_at_tip` and `host.rounds_may_open` (`src/node/snowstorm_host.cpp`).
  - **Test:** `src/snowstorm/test/v2_impl_node_tests.cpp`, `src/test/snowstorm_host_tests.cpp`, `src/test/snowstorm_host_order_tests.cpp`, `src/test/netsize_gossip_tests.cpp`, `test/functional/p2p_snowstorm_small_networks.py`, `test/functional/p2p_snowstorm_few_peers.py`, `test/functional/audit_fin_small_network.py`.

## 14. Not yet in the node

These are absent from `staging/testnet-reset` at `0d62c87770`. Everything else on this page (not marked **pending merge**) is in that commit. Keep the values they touch replaceable, and do not ship pending constants.

| Item | Decided | Node at `0d62c87770` | What a client does now |
| --- | --- | --- | --- |
| Mainnet genesis nonce and id | the lowest id found by the launch deadline | `MAINNET_GENESIS_NONCE = 0`, `MAINNET_GENESIS_ID` empty; the node refuses to start on mainnet (2.1) | no mainnet genesis hash exists to configure |
| Snowstorm estimate gate & 3-round unanimity (**pending merge**) | `feat/snowstorm-estimate-gate` (`565acf9169`) | `0d62c87770` opens rounds with any pollable peer and uses the old run-length formula below 7 (13.7) | small-network harnesses must exchange `netsize` claims before expecting Snowstorm to freeze; read `getsnowstorminfo` `host.network_size_at_tip` and `host.rounds_may_open` |
| Ready-made templates & cache (**pending merge**) | `feat/ready-made-templates-2` (`da6e347ff6`) | `-snowstormtemplatelagms` still exists on `0d62c87770` (8.9, section 10) | remove `-snowstormtemplatelagms` from configs; expect `getrawunsolvedblock` to share `getblocktemplate`'s 5-second cache |
| Chronik mint inputs, `/script/branch` & `/script/asset`, token `sats` separation (**pending merge**) | `fix/chronik-mint-and-mempool` (`6c8d41b955`) | `0d62c87770` drops mint inputs on core routes, lacks HTTP/batch `/script/branch` & `/script/asset`, and puts token quantities in `sats` (11.10) | regenerate `chronik.proto` codecs once merged (`TxInput.is_mint = 12`, `ScriptRef`), read token amounts from `token.atoms` with `sats = 0`, and run `-chronikreindex` (schema 13 → 14) |
| Testnet validation metrics (**pending merge**) | `feat/testnet-validation-metrics` (`0bf4ba8e92`) | absent from `/metrics`, `getnetworksizeinfo`, and `getsnowstorminfo` on `0d62c87770` (9.6) | add dashboards/alerts against the new series once merged |
| Node re-pin to fee vectors schema 11 (**pending merge**) | `docs/testnet-reset` (`a92be07244`, `0f8f3c1cb9`) | `0d62c87770` pins schema 10 (`30f09b28ad`, SHA-256 `7e838570…26bb3`) (5.6) | clients reading `tools/lotus-v2-reference/vectors/fee_vectors.json` already see schema 11 (SHA-256 `82b149b6…fc421`) |
| History proofs over RPC or P2P, and the sampling verifier | a light client checks ancestry and work from one header (12.2) | library only: `VerifyHeaderInclusionProof`, `VerifyHistoryPrefix`, `VerifyHistoryWindow`, `EncodeHeaderInclusionProof`, `src/lotus_v2/header_history.h`. No RPC and no P2P message returns or checks a proof. The checks a sampling verifier must make are written as a comment in that file; the verifier is not | build and check proofs from headers already held; test against the proofs in `header_history_vectors.json` |

Rows of the earlier list that are now in the node, with where this page describes them: the single rule set (2.5); the hash labels, chain ids and names without a version (0.5, 2.2); the prefix-compressed coin tree with batched writes (12.3); the pool that keeps unpaid shares (8.7); the node wallet's version 7 sends (9.5); the named largest transaction (4.3); `CHECKMULTISIG`, opcode `c4` (4.5; do not fund such outputs on a network whose nodes are older than `c13ccc317b`, where `c4` is a success byte and anyone could spend the coin); the 10,000-atom launch dust limit and the token burn of twice the dust limit (6.1; `IndexedDustLimit`, `TokenOutputBurn`, `src/lotus_v2/monetary.h`); the removal discount and the fee at the floor rate as minimum (5.2; `IndexedRelayFee`); the consensus fee floor (5.7; `FeeFloorFor`); the maximum coinbase size (8.6; `MAX_COINBASE_BYTES`); the floor rate in Chronik `/status` (11.1; `LotusFeeRate.floor_atoms_per_kcu`, field 3); the summed history tree and the two-step state root (section 12); no minimum-difficulty exception on testnet (8.4; `fPowAllowMinDifficultyBlocks = false` in `CTestNetParams`); the transaction-count bound with the u32 count (3.3; `MAX_BLOCK_TRANSACTIONS`, `BlockTransactionsFormatter`, `src/primitives/block.h`).

Finality across a restart is also in the node: the finalized block is recorded with the block index and restored at start-up (`BlockManager::SetFinalizedBlock`, `src/node/blockstorage.cpp`; `Chainstate::RestoreAvalancheFinalizedBlock`, `src/validation.cpp`; `f775933be7`, `6c53b70afb`). What is not kept across a restart is a vote for a block that was not yet on the active chain (`m_avalanchePendingFinalizedBlockIndex`, `src/validation.h`); that is how the node is meant to behave, not a pending item. Whether the quorum itself is kept across a restart was not verified.

## 15. Checklist by client

Everything below is in the node at `0d62c87770` unless marked **pending merge** (section 0.1, section 14). The mainnet genesis of 0.1 is not yet set.

- **Every client:** hashes in digest order, shown and looked up as the node prints them, and chain work and targets as numbers (0.6); no waiting on Avalanche finality, and the error "Avalanche is not ready to poll yet." handled as not final (13.5); no zero chain id on regtest anywhere (2.2); genesis hash and chain id from the node, not constants (0.1, 2.1, 2.2); hash tag strings in one table, in the form `Lotus/<name>`, and the chain id of regtest no longer zero (0.5, 2.2); the names of 0.5 wherever a client matches on a string; amounts as strings or big integers (1.3); totals parsed from strings in wide integers, counting native atoms only (1.4); accept input kind 04 (4.2); output bounds of 4 branches, 6 paths, 227 bytes (4.6); cost `C_tx = L` with no surcharge (5.1); fee from the three published numbers, relay rate, floor rate and dust limit, with the removal discount and the floor fee as minimum (5.2); dust limit from the node, 10,000 atoms at launch, and the token burn of twice that (6.1); regtest suites with no fixed reward, no fixed fee, the dust limit from the node and neither `-regtestlaunchissuance` nor `-minrelaytxfee` (2.5); opcode `c4` in any opcode or script-cost table (4.5); P2P clients leave `NODE_NETWORK_SIZE` (bit 29) clear unless they handle `netsize` (3.9).
- **TypeScript SDK and Vase:** continue on `work/testnet-reset-clients`, which holds the specification branch and the fee and renewal work (0.3); regenerate Chronik codecs from the node's two proto files (11.3), which gives `/status` fields 11 to 15 including `fee_rate.block_id`, `expiry_height`, the `expired` flag, the string block sums, and (**pending merge**) `TxInput.is_mint = 12` and `ScriptRef` types `branch`/`taproot`/`asset`; remove the surcharge and every `546` (5.1, 6.1); add the floor rate and the removal discount to the fee (5.2); make `planCoinRenewal` use the rent of `/status` field 15, a Q32 decimal string, not a flat field (7.3); fee vectors schema 11 on `docs/testnet-reset` (node re-pin pending merge, 5.6); build and decode expired spends (4.2); (**pending merge**) read token amounts from `token.atoms` with `sats = 0` and use `/script/branch` & `/script/asset` (11.10).
- **Rust and Dart SDKs:** `CHECKMULTISIG` in the Dart SDK's static charge, `sdk/dart/lib/src/v2/vm_cost.dart` (4.5); regenerate Chronik protobufs (11.3); block format (3.3), where a raw-block decoder reports each transaction's position as its first byte, after the frame length; input kind 04 (4.2); a fee-vector reader for schema 11 (node re-pin pending merge, 5.6).
- **Python reference users:** `tools/lotus-v2-reference` on `docs/testnet-reset` has the expired spend, the indexed dust limit, the fee floor, the relay fee with the removal discount, the coinbase entitlement and the two-step state root; its `vectors/fee_vectors.json` is schema 11 (SHA-256 `82b149b6…fc421`, node re-pin pending merge; `0d62c87770` is schema 10, 5.6), and its `header_history_vectors.json`, `checkmultisig_vectors.json` and `block_size_vectors.json` match the node's `src/test/data` copies. Its labels, chain ids and regtest genesis are those of 0.5 and 2.5.
- **Explorer:** coinbase selectors match the mined coinbase outpoint (`parent_block_id:height`, genesis `0:0`) rather than `00..00:4294967295`, and `Tx.size` is the real version 7 byte length (11.9); decode `fee_rate.block_id` (11.1); supply figures: the genesis block issues nothing, so drop any 5,000 XPI correction, and block/transaction totals count native atoms only (1.4); nothing to do for the block format: the explorer reads the node's native records and ranges relative to a transaction (`explorer/stats/chronik_json.go`), not offsets into a raw block; `expiry_height` and expired spends (11.2); `BlockInfo` sums as decimal atom strings at fields 15 to 18 (1.4); RPC totals as XPI strings (1.4); supply in wide integers (1.4); block size limit (3.4); removed `gettxoutsetinfo` fields (7.1).
- **Chronik clients:** WebSocket `script_type` `branch` and `asset` (0.5); `/status` fields 11 to 15 including `fee_rate.block_id` (11.1); coinbase and transaction bytes as mined and real `Tx.size` (11.9); finality fields, the 340-character snapshot token, the error codes and a retry on `503 index_unavailable` (11.6); the `chronik.proto` routes answer Protobuf only (1.3); never `Number()` a 64-bit JSON string (1.3); read the four block sums as strings (1.4); (**pending merge**) `TxInput.is_mint = 12`, `/script/branch` & `/script/asset` HTTP and batch routes with unconfirmed view, and token coins with `sats = 0` and `token` populated (11.10).
- **Mining pools:** `pow.algorithm` `lotus-blockid` and the pool job's `"protocol": 1` (0.5); 28-byte header and the 2 MiB rule (3.1, 3.2); block format (3.3); `getblocktemplate` changes and the split (8.1, 8.2); `treasuryrewards` and the fund address (2.4); version 7 coinbase (4.1); no minimum-difficulty path on testnet (8.4); script budget (8.5); the fee floor when selecting transactions (5.7); coinbase at most 10,000 bytes, coinbase data at most 8,192 (8.6); clients of the built-in pool: the unpaid-share fields and the retry on a refused job (8.7), `block_held`, and blocks counted from `blocks_found` and not from `block_found` alone (8.8); miners on `getblocktemplate` or `getrawunsolvedblock`: mine to `rtt.nexttarget` or hold the block, retry `getblocktemplate` on error `-25` (8.8), and (**pending merge**) note shared 5-second template caching on `getrawunsolvedblock` and removal of `-snowstormtemplatelagms` (8.9); remove deleted options (section 10).
- **Node operators and services:** add `chainid=` to a `linearize.cfg` (2.2); start from an empty data directory and a new wallet file, and rename `-v2simulationrpc` to `-vmsimulationrpc` in configuration files (0.5); remove deleted options (section 10, including `-snowstormtemplatelagms` once merged); rebuild a `-coinstatsindex` database with `-reindex` (1.4); run `-chronikreindex` when upgrading a Chronik index from branch schema 4 to 5 (11.9) and (**pending merge**) core schema 13 to 14 (11.10); an older UTXO tree store schema now rebuilds automatically (12.3); an isolated testnet node passes `-connect=0` or `-dnsseed=0`, since a new one dials `testnet.lotus.net` (3.7); pass `-snowstorm=0` with `-avalanchepreconsensus` (13.6); watch the `chronik_queue_*` metrics (11.8) and (**pending merge**) the `netsize`, Snowstorm, and block-rebuild metrics (9.6); rebuild the coin statistics index for the genesis fix (1.4); remove `-fallbackfee`, `-mintxfee` and `-poolpplnswindow` (9.5, 8.7); do not push blocks over 2 MiB by P2P (3.2); mainnet does not start until its genesis nonce is set (2.1).
