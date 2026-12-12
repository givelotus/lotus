# Client changes for the testnet reset

Status: working list for the teams that build against the node: the explorer, the TypeScript, Rust, Python and Dart SDKs, the Vase wallet, Chronik clients, mining pool software and the services that run on top of them. Mainnet launches 2026-12-21; the rules freeze 2026-12-15. Every item says what changed, the old and the new value, where the node defines it, and how to check a client against it.

The rules themselves are in the specification ([consensus](consensus.md), [P05](decisions/resources-and-parameters.md) for cost and fees, [P02](decisions/commitments-and-state.md) for state, [P04](decisions/header-and-mining.md), [P06](decisions/issuance-and-time.md), [peering](peering.md)). This page does not restate them; it lists what a client has to do about them.

## 0. Read this first

**No node ref holds all of these changes.** The integrated branch is `staging/testnet-reset`. Eight branches are not merged into it, nor into each other. Each item below names the ref that defines it. Until they are merged, a client cannot test everything against one binary.

| Short name | Node ref (`givelotus/lotusd`) | Tip | Holds |
| --- | --- | --- | --- |
| staging | `staging/testnet-reset` | `7cf8264c5d` | Coin expiry, the one relay fee, indexed dust limit and rent, the ten-tip window, the coinbase split, native addresses, the chain-work record |
| cost | `feat/cost-followups` | `20385c288f` | Transaction cost without the size surcharge |
| floor | `feat/consensus-fee-floor` | `5c2c126f2e` | The consensus fee floor, the maximum coinbase size, relay at four times the floor, the 10,000-atom dust limit, the token burn at twice the dust limit, the removal discount; built on cost and on staging |
| size | `feat/block-size-median` | `47371b567e` | Block size limit, 28-byte message header, 2 MiB unsolicited cap, 64-bit positions, transaction-count bound |
| launch | `fix/launch-parameters` | `7fc2386e0f` | Block wire format, new testnet genesis, no minimum-difficulty exception, fund address, stake amounts, `treasuryrewards`, removed treasury switches |
| chronik-expiry | `feat/chronik-coin-expiry` | `bbf0a51cc3` | `expiry_height` in Chronik and RPC, `/status` field 12 |
| tree | `fix/compressed-tree-persisted` | `a93eda53ce` | Prefix-compressed coin tree and its store |
| history | `feat/summed-history-tree` | `0eeaff4c9c` | Summed header history tree, two-step state root, record without `chain_work` (section 12) |

Client-side work that already exists is on the parent repository's branch `feat/wallet-coin-expiry` (`301625dbb8`).

**Two kinds of statement.** *In node* means a named ref implements it. *Decided, pending in node* means the owner has decided it and no ref implements it yet: build for it behind a switch, and do not ship it as the rule.

**Everything changes again at the final freeze.** Every block hash, every genesis hash and every state root on every network changes when the branches are merged, and again when the state-root change of section 12 merges (on its branch testnet's genesis is already re-mined: nonce 4850080969). Do not pin a genesis hash in a release before the freeze.

## 1. Units and amounts

### 1.1 One XPI is 1,000,000 atoms

- **Changed:** nothing for a client that already uses atoms; the node now defines the constant once.
- **Old → new:** `1 XPI = 1,000,000 atoms` (6 decimals) everywhere. The words "sat" and "satoshi" in field names (`sats`, `feerate_sats_per_kb`, `sum_burned_sats`) mean atoms.
- **Node:** `ATOMS_PER_XPI`, `src/lotus_v2/monetary.h` (staging); `COIN`, `src/consensus/amount.h`, defined once (launch, `3fb7847e2c`).
- **Test:** `getcurrencyinfo`-style output reports `satoshisperunit` 1000000; format 1 atom as `0.000001`.

### 1.2 Amount limits

- **Changed:** the per-amount limit and a per-transaction total.
- **Old → new:** a single amount, native or token: at most `2^62` atoms (4,611,686,018,427,387,904), was `21,000,000 × COIN`. Within one transaction, the inputs of one asset and separately the outputs of one asset total at most `2^62`. The bootstrap reserve is the only amount the chain stores in 128 bits.
- **Node:** `MAX_MONEY`, `MoneyRange`, `src/consensus/amount.h`; per-asset totals in `CheckTxInputs`, `src/consensus/tx_verify.cpp` (`bad-txns-inputvalues-outofrange`, `bad-txns-txouttotal-toolarge`); `MAX_MONEY_ATOMS`, `src/lotus_v2/monetary.h` (staging).
- **Test:** an output of exactly `2^62` atoms decodes and validates; `2^62 + 1` is refused; two inputs of `2^62` of one asset are refused.

### 1.3 Amounts above 2^53 must be strings or big integers

- **Changed:** nothing in the encoding, but amounts now pass `2^53` atoms (9,007,199,254.740992 XPI) routinely: one block's subsidy is about `1.24 × 10^13` atoms and one amount may be `2^62`.
- **Rule for clients:** never pass an amount through an IEEE double. Parse JSON with a parser that keeps number text (or a big-number reviver), and hold amounts as `bigint`, `u64`/`i64`, `u128` or decimal strings.
- **Where the node emits amounts as JSON numbers** (staging unless noted; from `Amount::operator UniValue()`, `src/consensus/amount.cpp`, which prints `<integer>.<6 digits>` XPI as a bare number: exact as text, lossy in a double):

  | RPC | Fields | Form |
  | --- | --- | --- |
  | `getrawtransaction`, `decoderawtransaction`, `getblock` verbosity 2 | `vout[].value`, `vin[].prevout.value`, `fee` | decimal XPI number |
  | `gettxout`, `scantxoutset` | `value`; `unspents[].amount`, `total_amount` | decimal XPI number |
  | `gettxoutsetinfo` | `total_amount`, `total_unspendable_amount`, `block_info.*` | decimal XPI number |
  | `getblockstats` | `avgfee`, `maxfee`, `medianfee`, `minfee`, the `*feerate` fields, `subsidy`, `total_out`, `totalfee` | decimal XPI number |
  | `getmempoolentry`, `getrawmempool` verbose, `testmempoolaccept`, `testrawtxbatch`, `submitrawtxbatch`, `submitpackage` | `fees.base`, `fees.modified`, `fees.effective-feerate` | decimal XPI number |
  | `getmempoolinfo` | `total_fee`, `mempoolminfee`, `minrelaytxfee` | decimal XPI number |
  | `estimatefee`, `estimatesmartfee` | result; `feerate` | decimal XPI number |
  | `decodeavalancheproof`, `getavalancheinfo`, `getflakyproofs` | `staked_amount`, `stakes[].amount`, `local.stake_amount`, `network.*_stake_amount` | decimal XPI number |
  | `analyzepsbt`, `decodepsbt` | `fee`, input amounts | decimal XPI number |
  | wallet RPCs (`getbalance`, `getbalances`, `listunspent`, `listtransactions`, `gettransaction`, native PSBT funding) | every balance, amount and fee | decimal XPI number (sampled, not enumerated) |
  | `getblocktemplate` | `coinbasevalue`, `transactions[].fee`, `stakingrewards.amount`, `treasuryrewards[].amount` (launch) | integer atoms number |
  | `getblocktemplate` | `coinbasetxn.stakingrewards.minimumvalue` | decimal XPI number |
  | `getfeerateinfo` | `indexed_feerate_per_kcu`, `indexed_feerate_accepted_per_kcu`, `dust_limit`, `indexed_dust_limit_accepted` | integer number (small in practice, 64-bit by type) |
  | `estimatesmartfee` | `feerate_sats_per_kb` | integer number |
  | v2vm RPCs (`src/rpc/v2vm.cpp`) | `claims[].amount`, `outputs[].value`, `outputs[].claimed`, `outputs[].unclaimed` | integer atoms number |

- **Already strings:** `getfeerateinfo` `rent_atoms_per_block_q32` and `rent_atoms_per_block`; every amount of `getblockmonetarystate` (`bootstrap_reserve`, `tail_subsidy`, `next_bootstrap`, `next_subsidy`); native PSBT `value_atoms`; `chainwork` (hex).
- **Chronik:** JSON is canonical Proto3 JSON, so every 64-bit field is a decimal string and no amount is a JSON number; only 32-bit counts and indices are numbers. A JavaScript client must not call `Number()` on them. The legacy-shaped routes (`chronik.proto`: `/tx`, `/script/.../utxos`, `/block`, WebSocket) are protobuf only, where `sats` fields are `int64`: generated TypeScript must map them to `bigint` or string, not `number`.
- **Test:** round-trip `4611686018427.387904` XPI and the integer `4611686018427387904` through the client's JSON layer and compare as text.

### 1.4 Totals need more than 64 bits

- **Changed:** the launch bootstrap reserve is `4.2 × 10^19` atoms, above `2^64 ≈ 1.845 × 10^19` on its own, and the first block pays 12,413,580.322265 XPI. Issued supply passes `2^63` atoms within a few years and has no cap.
- **Rule for clients:** any client that sums supply, cumulative issuance, cumulative burn or cumulative fees must use 128-bit or arbitrary-precision integers. Per-block sums can also overflow 64 bits: two amounts of `2^62` already do.
- **What the node reports, and how wide:**

  | Source | Field | Width and behaviour |
  | --- | --- | --- |
  | RPC `getblockmonetarystate` | `bootstrap_reserve` | 128-bit, decimal string. The only supply-related total the node reports at full width |
  | RPC `gettxoutsetinfo` | `total_amount` | `int64` atoms. The scan path fails with "The total amount of the UTXO set exceeds the range of an amount field"; the coin-statistics-index path saturates at `2^63 − 1` |
  | RPC `gettxoutsetinfo` | `total_unspendable_amount`, `block_info.*` | `int64`, saturating |
  | RPC `getblockstats` | `total_out`, `totalfee` | `int64`; the RPC fails with "A total of this block exceeds the range of an amount field" when one saturates |
  | RPC `scantxoutset` | `total_amount` | `int64`, saturates silently |
  | RPC `getavalancheinfo` | `network.total_stake_amount` and the other stake totals | `int64`, saturating |
  | RPC `getmempoolinfo` | `total_fee` | `int64` |
  | RPC `getblockchaininfo`, `getmininginfo` | none | no supply, burned or reserve field exists |
  | Chronik `BlockInfo` | `sum_input_sats`, `sum_coinbase_output_sats`, `sum_normal_output_sats`, `sum_burned_sats` | `int64`, saturating at `INT64_MAX`: read that value as "at least" |
  | Chronik asset events | `spent_units`, `output_units`, `minted_units`, `explicit_burn_units`, `implicit_burn_units`, `mint_cap` | 128-bit decimal strings |
  | Chronik | supply | none: `LotusAssetSupply` carries only `availability` |

- **Node:** `ApplyStats`, `src/kernel/coinstats.cpp`; `src/index/coinstatsindex.cpp`; `gettxoutsetinfo`, `getblockstats`, `getblockmonetarystate` in `src/rpc/blockchain.cpp`; `chronik/native/core/index/block_stats.cpp` (staging).
- **How to get supply:** issued supply through a block is `R_0 − bootstrap_reserve` plus the sum of tails, less burns; sum from blocks in wide integers, or start from `getblockmonetarystate`. No RPC returns it.
- **Test:** sum `2^62` three times in the client's supply accumulator and compare with `13835058055282163712`.

## 2. Networks, genesis and addresses

### 2.1 Genesis blocks

- **Changed:** every network has a new genesis block, built one way: no previous block, one version 7 coinbase that claims nothing, no coins created. The first coins are block 1's.
- **Old → new** (all of these change again at the final freeze):

  | Network | Field | Before the reset | staging | launch |
  | --- | --- | --- | --- | --- |
  | mainnet | time | old chain | 1797886200 (2026-12-21T20:50:00Z) | same |
  | mainnet | bits | old chain | `0x1a280830` | same |
  | mainnet | nonce, hash | old chain | not set: the nonce is still to be found, and the node refuses to start on mainnet | same |
  | testnet | time | | 1796947200 | 1796947200 |
  | testnet | bits | `0x1d00ffff` | `0x1d00ffff` | `0x1d050000` |
  | testnet | hash | `00000000fb90f332c1f88e2c59bfa4aba21ee3450063c1fdfb9176be3c7b0214` | `000000004e70735f8446e6795fca8ca8806d3ee5cdcf55698fc0e50bdd671991` | `0000000470f1efea2946da6a36003773fa307c0662a550725dc40a1feb36b4dc` |
  | regtest | hash | `5297d8c90656af6365bd4c2280f100b13b6fee2e9d909cd29eb509fa3feb7605` | `1614b2e172660ccd9ecf8860a4a45ab34d94daed2b7d44c78ea7862dc45a83e2` | `2f6c415e6b9e9730622beb64c716f58b3fa3c371f754f805c743ca0a9116e4c6` |

  On the history branch (section 12), which changes every state root, testnet's genesis is `0000000002e961204b0d811143b504f41056b67a7c2264244c557149ba1f725f` and regtest's `7dd002d29c9e2d36cbcafebcf6293266e255d17aa4034ee728652106877ae8d8`. That branch does not have the launch branch's block format or testnet target, so the merged tree will have others again. With the development profile deleted (2.5), regtest's genesis is `43e1c389eca17072a45b755a1430bbd40f6df18c4a0a870619b0efbe22bf23d5`.

- **Node:** `CreateGenesisBlock` and the three nonce constants, `src/kernel/chainparams.cpp` (staging `84fd2969ce`; launch `585cef15a0`, `2b06f8e8b7`). Hashes are computed, not written down; the values above are from `test/functional/feature_network_startup.py` and `test/functional/test_framework/blocktools.py` on each ref.
- **Test:** read the genesis hash from the node (`getblockhash 0`, Chronik `/status` `binding.genesis`) at start-up and compare with the client's configured value; do not ship a constant before the freeze.

### 2.2 What does not change

- Network magic (mainnet `ce ae de 98`, testnet `c2 b6 f0 cf`, regtest `9e bd fd c5`), default ports (10605, 11605, 12605), the 120-second block interval, the protocol version numbers and the chain IDs (mainnet `960da6d7e4c6f4fe0b639f08e7c344a2c654610aed4b3377149666406a0d1597`, testnet `5f5e904cc5dfab62a8b62ee22551bca02e47a6d92d0de1f73c150e906bc3851b`, regtest all zero).
- **Consequence:** an old client that connects to a new node is not turned away by a version check. It fails when it parses the first message header (3.1). Tell old and new apart by the genesis hash, not by magic or version.
- **Node:** `src/kernel/chainparams.cpp`, `src/node/protocol_version.h` (same on the pre-reset `main`, staging and launch; the chain IDs were compared on staging and launch only).

### 2.3 Addresses

- **Changed:** native addresses are the only addresses outside regtest; the node no longer prints or accepts the inherited forms there.
- **Old → new:** `getnewaddress` returns a native address by default and refuses `legacy` outside regtest. Legacy cashaddr prefixes are renamed `ecash` → `lotus` and `ectest` → `lotustest`; nothing prints them on mainnet or testnet.
- **Format:** `<hrp>1<type><payload><checksum>`: hrp `xpi` (mainnet), `txpi` (testnet), `rxpi` (regtest); one type symbol, `q` for a branch root and `p` for a key hash (BLAKE3 of the 32-byte x-only key); 52 payload symbols; 8 checksum symbols; 65 characters for `xpi`, 66 for the others. [Addresses](addresses.md) has the checksum constants and the vectors.
- **Node:** `EncodeAddress`, `DecodeAddress`, `KeyHashProgram`, `src/lotus_v2/address.cpp`; vectors `src/test/data/lotus_v2_address.json`; `getnewaddress` in the wallet RPCs (staging `3bd3965e83`).
- **Test:** decode `xpi1pmuv6d58e3n6hn3yursftdpsm0x4aml9nakzy5vntrvqu82f849vqacwkmxke` and `txpi1pmuv6d58e3n6hn3yursftdpsm0x4aml9nakzy5vntrvqu82f849vq7nrs8jmj`: both are type `p` with key hash `df19a6d0f98cf579c49c1c12b6861b79abddfcb3ed844a326b1b01c3a927a958`, and re-encoding the hash gives the same strings. Run the shared address vectors.

### 2.4 The fund address

- **Changed:** mainnet and testnet have a default treasury destination and a default pool-fee destination: one key, the address pair of 2.3.
- **Old → new:** staging: testnet pays the regtest test key and mainnet has none. launch: both pay key hash `df19a6d0…a958`.
- **Node:** `FUND_KEY_HASH`, `SetDefaultFundPayee`, `src/kernel/chainparams.cpp` (launch `c2dd43cc44`).
- **Test:** on a node with no quorum, `getblocktemplate` `treasuryrewards[0].script` is the key-hash program of that hash.

### 2.5 One set of rules: the development profile is deleted

- **Changed:** regtest ran a second, test-only rule set, the development profile. It is deleted (owner decision 2026-12-11). Regtest runs the rules of mainnet and testnet, and differs only in the values [consensus](consensus.md#what-regtest-keeps-different) lists: a trivial target that never changes (`0x207fffff`, block work 2), its own genesis block and the all-zero chain id, start-up options for the block size floor and window, and its inherited test-chain parameters.
- **Old → new, on regtest:**

  | What | Development profile | Now |
  | --- | --- | --- |
  | Genesis block (as `getblockhash 0` prints it) | `0ebb67231977f23bfedb223f36090d29734c6a11824ec14c11e3128d253deb60` | `43e1c389eca17072a45b755a1430bbd40f6df18c4a0a870619b0efbe22bf23d5` (nonce 2, bits `0x207fffff`, time 1296688602, 254 bytes) |
  | CAIP-2 | from the old genesis | `bip122:43e1c389eca17072a45b755a1430bbd4` |
  | Subsidy of block 1 | from toy anchors | 12,413,580.322265 XPI: 10,013,580.322265 XPI from the bootstrap reserve and the 2,400,000 XPI tail |
  | `MonetaryState` record | 56 bytes, with `ema_block_cost` | 92 bytes (12.1) |
  | Dust limit | 3 atoms, constant | 10,000 atoms at launch, indexed (6.1) |
  | Transaction cost | stand-in costs, every opcode 1 | `L(tx)` under the approved schedule (5.1) |
  | Fee a block requires | a byte fee per kilobyte and a block burn floor | the fee floor on each transaction's cost (5.7) |
  | Coin rent | flat | indexed (7.2) |
  | Coinbase | a height schedule | the monetary rule: at most the subsidy plus half of the fees (5.5) |

- **Node:** the option `-regtestlaunchissuance` no longer exists: a regtest node always runs these rules. `-minrelaytxfee` is being removed: the relay fee is the indexed fee that `getfeerateinfo` reports (5.2), and a client must not configure or read a fixed minimum.
- **Reference model:** `tools/lotus-v2-reference` holds one rule set. `regtest_genesis.regtest_genesis()` builds the regtest genesis block and reproduces the id above. A `Profile` no longer takes `ema_shift`, `ema_min`, `linear_shift`, `quad_shift` or `min_fee_per_kb`, and a `MonetaryState` no longer takes `ema_block_cost`.
- **Client code to change** (none of it is changed with this document; each line names the file and what it must do):
  - `sdk/typescript/lotus-wallet/src/network.ts`, `LOTUS_REGTEST`: `caip2` and `genesisHash` hold the genesis of the deleted development network (`b585aa892e1c5386…`). Set them from the regtest genesis above, or read the genesis from the node (2.1).
  - `sdk/typescript/browser-connect/src/protocol.ts`, `LOTUS_REGTEST_CAIP2`: the same old value; becomes `bip122:43e1c389eca17072a45b755a1430bbd4`.
  - `wallets/vase-web/tests/connect-identity.test.js`: reads `active_profiles.devnet` from `docs/lotus/network-profiles/v1.json` for its wrong-network cases. That key and its profile are removed from the registry; use another network's entry (testnet) as the wrong network.
  - `wallets/vase-web/tests/connect-browser.mjs` (`rejectedMixedCaip2`) and `wallets/vase-web/tests/browser.mjs`: use the development network's CAIP-2 as a chain the wallet refuses. Any unknown chain serves; replace the constant so that no deleted network is named.
  - `web/lotus-net/scripts/docs-reference.mjs` and `web/lotus-net/scripts/full-spec.mjs`: list the page `development-profile`, which no longer exists. Remove the entry. `web/lotus-net/app/pages/developers/index.vue` links the same page (`developersPage.specs.chapters.developmentProfile`): remove the link and its translation key.
  - `sdk/dart/lib/src/v2/wallet.dart`: a comment gives the dust limit as "546 atoms in the current development profile". The dust limit is read from the node (6.1).
  - `tools/lotus-compiler/docs/cabi06.md`: describes limits of "the explicit development profile". There is no such profile; state them as the limits its tests use.
  - `tools/lotus-compiler/test/fees.test.mjs`, `tools/lotus-compiler/src/fees.ts` and `sdk/dart/test/contract_runtime_test.dart`: read `ema_block_cost` from a fee vector's inputs and `min_fee_per_kb` from the vector file's profile. No vector has `ema_block_cost` (schema 9, 5.6), and no rule reads a fee per kilobyte; the profile's `min_fee_per_kb` key is still written, with the value 1000, only so that the file does not change, and goes with the next schema.
  - Clients that take regtest from the registry entry `lotus-v2-regtest-0464de78` of `docs/lotus/network-profiles/v1.json` (`active_profiles.regtest`), or that pin its genesis `1974af31…7afe`: that entry describes a regtest build of November 2026 and is kept so that those clients' tests keep passing. The regtest of the current rules is the entry `lotus-regtest-43e1c389`. Files: `wallets/vase-web/src/connect-check.js`, `web/lotus-net/hosting/members/mining-profile.mjs`, `sdk/dart/lib/src/v2/regtest.g.dart` and `sdk/dart/test/v2/profile_test.dart`, `sdk/typescript/nakamoto/src/chain/lotus.ts`, `sdk/dart/lib/src/multichain/payment_code.dart`, `sdk/fixtures/vase-v2-regtest/1.json`, `explorer/tests/server.test.mjs`, `explorer/stats/native_regtest_test.go`, `web/lotus-net/hosting/vase-vm/mine-if-stale.sh`, `web/lotus-net/review/checkpoint.sh`. Move each to the new entry; `active_profiles.regtest` can then follow.
- **Test:** `getblockhash 0` on a regtest node returns the id above, and block 1 may claim 12,413,580.322265 XPI.

## 3. Wire formats

### 3.1 Message header: 28 bytes, 64-bit length

- **Changed:** the length field of every P2P message header.
- **Old → new:** 24 bytes `magic[4] || command[12] || length:u32 || checksum[4]` → 28 bytes `magic[4] || command[12] || length:u64 (little-endian) || checksum[4]`. WebTransport frames: `length:u64 || flags:u8 || body` (was a 4-byte length). In the WebSocket `p2p-v2` subprotocol one WebSocket message is one P2P message, with no header. The `-capturemessages` file's length field is 8 bytes.
- **Compatibility:** none. There is no version bump and no new magic.
- **Node:** `CMessageHeader`, `MESSAGE_SIZE_SIZE`, `src/protocol.h` (size `47371b567e`).
- **Test:** `p2p_invalid_messages.py`, `p2p_websocket_block_limits.py` on size; send a `ping` with the 28-byte header and check the `pong`.

### 3.2 Unsolicited messages: 2 MiB

- **Changed:** what a peer may send without being asked.
- **Old → new:** block-carrying messages could arrive unsolicited up to the block limit → any message a node did not ask for is at most 2 MiB (2,097,152 bytes); a larger one disconnects the sender when its header arrives. A larger reply is accepted only for a request the node sent that peer (`getdata` for a block, `getblocktxn`, `getutxoshard`, `getblockundo`).
- **For pools and block submitters:** a block over 2 MiB cannot be pushed over P2P. Announce it and let the node fetch it, or submit it by RPC (`submitblock`; an authenticated HTTP body has no size limit).
- **Node:** `MAX_PROTOCOL_MESSAGE_LENGTH`, `src/protocol.h`; `SolicitedReplies`, `P2PReceiveBudget` (size `a4304b80b9`). On staging the 2 MiB constant exists but block-carrying types are still accepted unsolicited at the block limit.
- **Test:** `p2p_v2_large_block_relay.py` on size.

### 3.3 Block format

- **Changed:** the bytes of a block after the header.
- **Old → new:** `header(134) || CompactSize(tx_count) || tx || tx || …` → `header(134) || tx_count:u32 (little-endian) || { CompactSize(len) || len bytes of transaction } × tx_count`. Each length is the shortest CompactSize and each transaction must fill its frame exactly. The header's `size` field is the length of this whole encoding, so it changes too.
- **Transaction count:** at most 33,554,432.
- **Node:** `CBlock::Serialize` / `Unserialize`, `UnserializeFramedTransaction`, `BlockFramedTxSize`, `src/primitives/block.h` and `block.cpp` (launch `2b06f8e8b7`). The count bound `MAX_BLOCK_TRANSACTIONS` is on size (`ce4f95f191`), where the count is still a CompactSize: the decided combination is in no ref yet.
- **Affects:** anything that parses raw blocks (`getblock` verbosity 0, block files, P2P `block`), and anything that locates a transaction inside a block by offset: a transaction's position is its first byte, after its length prefix.
- **Test:** decode the launch regtest genesis block: 254 bytes, with `01 00 00 00` after the 134-byte header and a one-byte frame length; `feature_block.py` and `src/test/lotus_v2_tests.cpp` on launch.

### 3.4 Block size limit

- **Changed:** the limit is a rule of the chain, not a node setting.
- **Old → new:** `-excessiveblocksize` (default 32,000,000) with `-adaptiveblocksize` → `max(32,000,000, 4 × median)`, the median being the lower median of the sizes declared by the previous 5,040 blocks on the block's own chain, with 0 for each slot before genesis. No ceiling. Checked at the header: a header that declares more is refused with `bad-blk-size` before the block is fetched.
- **Node:** `BlockSizeLimit`, `src/lotus_v2/block_size_limit.h`; `BlockManager::NextBlockSizeLimit`, `src/node/blockstorage.h`; `ContextualCheckBlockHeader`, `src/validation.cpp`; `Consensus::BlockSizeLimitParams`, `src/consensus/params.h` (size `82edeed0d0`).
- **Vectors:** `tools/lotus-v2-reference/vectors/block_size_vectors.json`; the node's copy is `src/test/data/block_size_vectors.json` on size.
- **Test:** run the vectors through the client's implementation; `feature_block_size_limit.py` on size. A pool reads the limit from `getblocktemplate` `sizelimit`, never from configuration.

### 3.5 Block and index positions are 64-bit

- **Changed:** block files, undo files, the transaction index and Chronik's index store positions and lengths in 64 bits.
- **Old → new:** `u32` → `u64`. No protobuf field changes, and no reindex is needed for this alone (the reset wipes chain data anyway). Chronik's `LotusWireRange.offset` / `length` and `LotusTxWireResponse.total_bytes` were already `uint64`.
- **Node:** size `f035c5298a`, `008a3cbc0e`, `fb02c2da26`, `ae2767af12`, `225b166e75`; the same Chronik change also exists on chronik-expiry (`bbf0a51cc3`).
- **Test:** clients that read block files directly must read a `u64` record length after the 4-byte disk magic.

## 4. Transactions

### 4.1 Version 7 only

- **Changed:** the inherited transaction versions are gone outside regtest.
- **Old → new:** versions 1, 2 and 7 → version 7 only on mainnet and testnet, the coinbase included (`bad-txns-version`). Regtest also accepts 1 and 2 for its inherited tests. No legacy coin can exist on mainnet or testnet.
- **Node:** `ContextualCheckTransaction`, `src/consensus/tx_verify.cpp`; `allowLegacyTransactions`, `src/consensus/params.h` (staging). `-coinbaseversion` is refused outside regtest on launch; on staging it still accepts 7 anywhere.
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

  Nothing follows the flags byte: no path index, no witness, no script. The core and full encodings of the input are the same bytes. The transaction ID commits to the kind byte.
- **Validity:** only in a block at or above the coin's expiry height (`bad-txns-input-not-expired` otherwise). The coin's whole native value and token amount enter the transaction. Its cost is its bytes, 82 cost units (inferred from the cost rule; the per-input code was not read).
- **Every decoder must accept it:** a transaction decoder that only allows flags 1 to 3 cannot decode a block that contains an expired spend. Check the TypeScript, Rust, Dart and Python codecs, the compiler and the explorer.
- **Node:** `InputWire`, `src/lotus_v2/transaction.cpp`; `CheckExpiredSpend`, `src/consensus/tx_verify.cpp`; `CTxIn::IsExpiredSpend`, `src/primitives/transaction.h` (staging `04729e86f4`).
- **Client status:** no SDK builds or decodes kind 04 yet.
- **Test:** `feature_expired_spend.py` on staging; the reference model's `tests/test_expired_spend.py`.

### 4.3 No transaction size ceiling

- **Changed:** the 1,000,000-byte limit is removed.
- **Old → new:** `bad-txns-oversize` above 1,000,000 bytes → no limit of its own; a transaction is bounded by its block, by 256 inputs and 256 outputs, and by what a node relays.
- **Node:** staging `1e765df68a`.
- **Test:** remove any client-side 1,000,000-byte check that is presented as a consensus rule. Chronik's legacy `Tx.size` is `uint32`.

## 5. Cost and fees

### 5.1 Transaction cost

- **Changed:** the size surcharge is removed.
- **Old → new:** `C_tx = L + ((L × L) >> 18)` → `C_tx = L = 2 × bytes + the static charge of every script the transaction reveals`. Nothing else enters: no surcharge for size, and no term for coins read, keys read or tree depth. The standard 287-byte payment is 830 cost units (was 832); a 100-input keyhash consolidation 61,922 (was 76,548).
- **Node:** `TransactionEffectiveCost`, `src/lotus_v2/monetary.cpp` (cost `91cd04d8b9`); staging still applies the surcharge. Static charges: `src/lotus_v2/vm_cost.*`, a true upper bound on what a script does (staging `00d5564879`).
- **Client status:** `tools/lotus-compiler/src/fees.ts` (`transactionCost`, `txKneeShift: 18n`) and `sdk/typescript/lotus-wallet/src/fees.ts` on `feat/wallet-coin-expiry` still apply the surcharge.
- **Test:** the `vectors` rows of the fee vectors (5.6): `size_bytes`, cost and fee for each template.

### 5.2 The relay fee

- **Changed:** one fee rule for every way a transaction reaches a node, and one published rate.
- **Old → new:** three rates for RPC submissions (admission, peer relay, recommended) and a fixed 1 atom per byte → one fee, the same from a peer, `sendrawtransaction`, `testmempoolaccept`, the batch RPCs, the node's wallet and Chronik broadcast:

  ```text
  staging:   fee = 1092 × token_outputs + max(0, ceil(C_tx × rate / 1000) − dust × coins_spent)
  floor:     fee = 2 × dust × token_outputs
                   + max(floor_fee, cost_fee − dust × max(0, coins_spent − coins_created))
             with cost_fee  = ceil(C_tx × rate / 1000)
                  floor_fee = ceil(C_tx × floor_rate / 1000)
  ```

  `rate` and `floor_rate` are in atoms per 1,000 cost units, and a node publishes both (5.3): 14,800 and 3,700 at launch on a quiet chain, so the standard payment owes 12,284 atoms (0.012284 XPI). Both rise when recent blocks have been full (5.7). Fee means inputs less all outputs; value sent to a burn output is an output, not fee.
- **Refusal:** `indexed-fee-too-low`, with `required=<atoms> paid=<atoms> rate=<rate>`. The `rpc-fee-hysteresis-insufficient` reason and the `(required_fee_sats=…)` suffix on `sendrawtransaction` errors are gone.
- **Cap on a broadcast:** a node refuses a fee above 100 times what it requires (`max-fee-exceeded`) when the caller names no maximum.
- **Node:** `IndexedRelayRates`, `IndexedRelayFee`, `RELAY_FLOOR_MULTIPLE`, `src/lotus_v2/monetary.*`; `V2IndexedRelayFee`, `V2IndexedFeeToPay`, `src/validation.cpp`; `DEFAULT_MAX_INDEXED_FEE_MULTIPLE`, `src/validation.h` (floor `5c2c126f2e`; on staging `IndexedFeeRatePerKcu` and `RELAY_RATE_SCALE`, `9d551d60c7`, `b3b6a70845`, `7b97767a0a`).
- **Test:** `p2p_indexed_fee_relay.py`, `chronik_indexed_fee.py`, `wallet_native_send_indexed_fee.py` on staging: one atom below the fee is refused on every path, the fee itself is accepted.

### 5.3 Which rate: the ten-tip window

- **Changed:** the published rate is not the tip's rate.
- **Old → new:** `indexed_feerate_per_kcu` was the rate of the tip → it is the highest rate of the last 10 tips, and the node accepts the lowest of them. The floor rate, `floor_feerate_per_kcu`, is selected the same way (floor). A fee computed from the published rates stays acceptable for the next 9 blocks. For the discount the selection runs the other way: the node publishes the tip's dust limit and accepts the highest of the window.
- **Node:** `GetV2IndexedFeeRate`, `V2_INDEXED_FEE_WINDOW`, `src/validation.cpp` (staging `0dd9baa62b`).
- **Test:** `p2p_launch_fee_rate_window.py`. A wallet pays `indexed_feerate_per_kcu` (RPC) or `fee_rate.atoms_per_kcu` (Chronik) and never the `…accepted…` fields. To compute a fee a wallet needs three numbers of one tip: the relay rate, the floor rate and the dust limit. Chronik `/status` gives all three (`fee_rate.atoms_per_kcu`, `fee_rate.floor_atoms_per_kcu`, `dust_limit_atoms`), as RPC `getfeerateinfo` does (`indexed_feerate_per_kcu`, `floor_feerate_per_kcu`, `dust_limit`); only a transaction that removes coins reads the floor rate.

### 5.4 The index

- **Changed:** the rate, the dust limit and the rent come from one index, measured against a moving reference.
- **Old → new:** fixed atom constants, and for a time an index against a constant set at genesis → `factor = sqrt((S / S_ref) × (W̄ / W))`, with `S` the next block's subsidy, `W` the tip's work, `W̄` the two-year average of work the tail is paid against and `S_ref = 12,413,580,322,265` atoms. Launch values: floor base rate 3,700 atoms per 1,000 cost units and relay rate 14,800, dust limit 10,000 atoms (floor; staging's profile still holds 546, see 6.1), rent 1 atom per block per coin.
- **Rule for clients:** read the three values from the node; do not compute the index and do not hard-code the launch values.
- **Node:** `IndexedAmount`, `IndexReferenceSubsidy`, `src/lotus_v2/monetary.cpp` (staging `b3b6a70845`).
- **Test:** the `rate_vectors` rows of the fee vectors, for a client that does compute it.

### 5.5 Fee burn and the coinbase entitlement

- **Changed:** the expiry bounty is gone from the coinbase.
- **Old → new:** entitlement `S + floor(G/2) + Bounty` → `S + floor((F − T_tok) / 2)`: the subsidy plus half of the fees after the token burn. Half of the fees burn. Token burn per token output: twice the indexed dust limit, 20,000 atoms at a 10,000-atom dust limit (floor); 1,092 atoms on staging.
- **Node:** `CoinbaseEntitlement`, `TokenOutputBurn`, `src/lotus_v2/monetary.h` (staging `5b30c3c2c3`).
- **Test:** `feature_launch_issuance.py` on staging; `getblocktemplate` `coinbasevalue` equals the entitlement.

### 5.6 Fee vectors

- **Where:** one shared file, `tools/lotus-v2-reference/vectors/fee_vectors.json`, written by `tools/lotus-v2-reference/vectors/gen_fee_vectors.py`. The node's copy is `src/test/data/fee_vectors.json`. Clients read the shared file; none keeps a private copy.
- **Schema:** `lotus/fee-vectors/9` on this branch and on the node's floor branch (schema 9 is schema 8 without the profile's `ema_shift`, `ema_min`, `linear_shift` and `quad_shift`, and with 92-byte state records); 6 on the node's cost branch; 5 on node staging; 3 on the node's `main`, on launch and on `feat/wallet-coin-expiry`. Schema 8 has `rate_vectors` (relay rate, floor rate, dust limit and rent per state and recent block cost), `fee_rule_vectors` (the relay fee for a cost, the two rates, token outputs and coins spent and created), `fee_floor_vectors` (the consensus floor: `M`, `D` and what transactions owe, for block size limits of 32 MB, 1 GB and 3.4 GB and a range of block costs) and `vectors` (whole transactions with their bytes, cost and fee). Amounts are decimal strings.
- **Client status:** `tools/lotus-compiler/test/fees.test.mjs` accepts only schema 3 (and the older schema 2); `sdk/typescript/lotus-wallet/test/fees.test.mjs` and `sdk/dart/test/contract_runtime_test.dart` read the same file. All three must be updated for schema 8. No Rust reader exists.
- **Test:** run every row; fail on an unknown schema instead of skipping.

### 5.7 The consensus fee floor

- **Changed:** a block is invalid if one of its transactions pays too little. Until now only relay asked a fee.
- **Old → new:** no consensus fee beyond the token burn → every transaction of a block other than the coinbase pays, beyond its token burn, at least `ceil(c × M / D)`, with `c` its cost and

  ```text
  K = 2 × block size limit        (getfeerateinfo block_cost_capacity)
  C = the sum of the costs of the block's transactions, coinbase excluded
  M = base × K^10 + 2000 × S × C^9
  D = 1000 × K^10
  ```

  `S` is the block's subsidy and `base` the indexed base rate, 3,700 atoms per 1,000 cost units at launch (`getblockmonetarystate` `next_subsidy` and `next_fee_floor_base_per_kcu` of the parent block). Use arbitrary-precision integers: `K^10` has over 300 bits. The rate is flat while a block is mostly empty and rises with the ninth power of its fullness; a full block's transactions pay two subsidies between them. P05 section 5 has tables for 32 MB, 1 GB and 3.4 GB.
- **Refusal:** a block is refused as `bad-txns-fee-below-floor`. The mempool's refusal is unchanged (`indexed-fee-too-low`).
- **What a wallet does:** nothing new on a quiet chain: it pays the relay fee of 5.2 from the two published rates, which is four times the floor. When blocks fill, both published rates rise, and a wallet that reads them for each payment follows. A wallet must not cache the rates across blocks beyond the ten-tip window (5.3).
- **What a pool or any software that selects its own transactions does:** sort candidates by `(fee − token burn) / cost`, highest first, and take the longest prefix whose last member still meets the floor at the prefix's total cost, then drop descendants of anything left out. Adding a transaction raises the floor for every transaction already chosen. `getblocktemplate` already returns such a set; a pool that takes the template's transactions unchanged, or removes transactions from the end of that order, needs no code. There is no exemption for a miner's own transactions, and fee priority set with `prioritisetransaction` does not count.
- **Node:** `FeeFloorFor`, `SelectAtFeeFloor`, `src/lotus_v2/monetary.*`; the block check `CheckV2BlockIssuance`, `src/validation.cpp`; `node::SelectForFeeFloor`, `src/node/miner.cpp` (floor `5c2c126f2e`).
- **Test:** the `fee_floor_vectors` rows (5.6); `feature_launch_fee_floor.py`.

## 6. Dust limit

### 6.1 The dust limit is consensus and moves

- **Changed:** the smallest native output is a consensus rule that follows the index.
- **Old → new:** a fixed 546 atoms → the indexed dust limit of the block that includes the transaction, read from the parent block's committed state. A transaction with a spendable native output below it is invalid (`bad-txns-vout-dust`), in a block and in the mempool; coinbase outputs are held to it too. Burn outputs may hold zero. Launch value: 10,000 atoms (floor); 546 in the node at staging.
- **It can rise before a transaction confirms.** The mempool is checked against the next block's limit, and when a new tip raises the limit the mempool removes every transaction with an output below it, with its descendants. An output of exactly the published limit is not guaranteed to stay valid: give small outputs a margin, and rebroadcast after an eviction.
- **Where to read it:** RPC `getfeerateinfo` `dust_limit`; Chronik `/status` `dust_limit_atoms` (field 14).
- **Node:** `IndexedDustLimit`, `src/lotus_v2/monetary.cpp`; `CheckNativeOutputMinimum`, `ContextualCheckTransactionForCurrentBlock`, `src/consensus/tx_verify.cpp`; the block check in `ConnectBlock`, `src/validation.cpp`; `CTxMemPool::RemoveBelowDustLimit`, `src/txmempool.cpp` (staging `88e8f30b4f`).
- **Client status:** `dustAtoms: 546n` is hard-coded in the renewal policy (`sdk/typescript/lotus-wallet/src/expiry.ts`) and `SPEC_FEE_PARAMETERS.dustLimitAtoms = 546n` in `tools/lotus-compiler/src/fees.ts`.
- **Test:** `feature_expired_spend.py` on staging checks an output one atom below the limit against the mempool and a block. In a client: change outputs, sweep outputs and split outputs are never below the limit read from the node.

## 7. Coin expiry

### 7.1 Coins expire

- **Changed:** what happens to an old coin.
- **Old → new:** each block removed up to 1,024 expired coins on its own, burned their value and paid the miner 2,000 atoms each; a spend of an expired coin was invalid even when its owner signed it → nothing is removed, burned or paid. A coin has an expiry height fixed when it is created. Before and after it, the owner spends the coin normally. From that height on, anyone may also spend it with an expired-spend input (4.2) and receives its full value.
- **Lifetime:** `min_blocks + floor(fee_share × 2^32 / rent)`, at most `max_blocks`, where `fee_share` is the creating transaction's fee divided by the number of coins it creates, rounded down, and `rent` is the rent rate of the creating block times `2^32`. Mainnet and testnet: `min_blocks` 262,980 (one year at 120 seconds), `max_blocks` 21,024,000 (about 80 years); regtest 1,000 and 21,024,000. A coinbase coin lives `max_blocks`. Burned value buys no lifetime.
- **Removed with the sweep:** the reject reason `bad-txns-input-expired`; `gettxoutsetinfo` `block_info.cleaning_bounty` and `block_info.unspendables.expired`; expired coins in block undo data and in the `BLOCKUNDO` message; the coin statistics index is format version 3.
- **Node:** `ComputeCoinTerms`, `IndexedRentLifetime`, `MAIN_UTXO_LIFESPAN`, `REGTEST_UTXO_LIFESPAN`, `src/lotus_v2/sparse_state.h`; `IndexedRentPerBlock`, `src/lotus_v2/monetary.cpp` (staging `04729e86f4`, `e7ea001e56`).
- **Test:** `feature_expired_spend.py` on staging.

### 7.2 Reading the rent and a coin's expiry

- **Changed:** new fields.
- **Old → new:**
  - RPC `getfeerateinfo`: `rent_atoms_per_block_q32` (decimal string, atoms per block per coin times `2^32`), `rent_atoms_per_block` (decimal string, 12 places, display), `rent_min_blocks`, `rent_max_blocks`, `rent_height` (staging). A field named `rent_blocks_per_atom_q64` existed only on an integration branch and never in a release; a client that used it must switch to `rent_atoms_per_block_q32`, which is the inverse quantity at another scale.
  - RPC `gettxout`, `scantxoutset` `unspents[]`, wallet `listunspent`: `expiryheight` (no underscore), for confirmed coins (chronik-expiry `d21e3d879a`; not on staging).
  - Chronik: 11.1 and 11.2.
- **Test:** at launch conditions `rent_atoms_per_block_q32` is `"4294967296"`.

### 7.3 Renewing coins: `planCoinRenewal`

- **Changed:** a wallet must renew coins before they expire, or anyone may take them.
- **What exists:** `planCoinRenewal` in `sdk/typescript/lotus-wallet/src/expiry.ts` on `feat/wallet-coin-expiry`, exported as `@givelotus/lotus-wallet/expiry`:

  ```ts
  planCoinRenewal<C extends RenewableCoin>(params: {
    coins: readonly C[];
    lifespan: CoinLifespan;      // { height, targetBlockIntervalSeconds, minBlocks, maxBlocks, rentAtomsPerBlock }
    rate: bigint;                // published atoms per 1,000 cost units
    policy?: CoinRenewalPolicy;
  }): CoinRenewalPlan<C>
  ```

  A renewal is an ordinary owner-signed spend of the due coins into one new output of the wallet's own. Default policy: renew when half the minimum lifetime or less remains, urgent at a twenty-fourth, target life 5 years, fee at most 2% of the value and at most 90 times the required fee, at most 50 inputs per transaction. Tokens are not renewed automatically. Vase runs it after each sync (`wallets/vase-web/src/coin-expiry.js`).
- **What it must change for the reset:**
  1. It prices extra life with the flat `rentAtomsPerBlock` of `/status` field 12. The rule is the indexed rate of field 15: `floor(fee_share × 2^32 / rent_q32)`. The two agree at launch and part as the index moves.
  2. Its dust limit is the constant 546; read `dust_limit_atoms`.
  3. Its fee arithmetic has the size surcharge and no removal discount (5.1, 5.2).
  4. Its comments quote a rate of 8,000; the launch rate is 14,800.
- **Other SDKs:** Rust, Dart and Python have no renewal helper.
- **Test:** `sdk/typescript/lotus-wallet/test/expiry.test.mjs`; `wallets/vase-web/tests/coin-renewal-regtest.mjs` (regtest coins live 1,000 blocks).

## 8. Mining and the coinbase

### 8.1 Coinbase split

- **Changed:** how a coinbase is divided, and who enforces it.
- **Old → new:** miner fund and a staking share of the subsidy → 50% miner, 25% staking reward winner, 25% treasury, of the whole entitlement (5.5). Enforced by Avalanche policy, not consensus: a node with a quorum parks a block that does not follow it. Until a quorum exists the staker share goes to the miner (75% miner, 25% treasury). A share too small to make an output stays with the miner. Payees are native key addresses.
- **Node:** `SplitCoinbaseClaim`, `GetCoinbasePayees`, `PayCoinbaseShares`, `src/node/miner.cpp`; `StakingRewardsPolicy`, `TreasuryPolicy`, `src/policy/block/` (staging `e8cd37ab32`).
- **Test:** `abc_mining_coinbase_split.py` on staging.

### 8.2 `getblocktemplate`

- **Old → new:**
  - `minerfund` removed, in both shapes (staging).
  - `stakingrewards` present only when a quorum winner exists (staging).
  - `treasuryrewards` added: an array of `{ script (hex), amount (integer atoms) }` in coinbase order, the minimum each output must pay; empty when nothing is owed (launch `f00dab5d6f`).
  - `sizelimit` was the constant 32,000,000 → the consensus size limit of this block; `sigchecklimit` is one check per 141 bytes of it (size `82edeed0d0`).
  - `bits` is never replaced by the easiest target on testnet (launch `585cef15a0`).
  - `coinbasevalue` is the entitlement in integer atoms: read it as a 64-bit integer.
  - `transactions` holds only what the fee floor allows together (5.7), so it can be shorter than the mempool when blocks are filling (floor).
- **Node:** `getblocktemplate`, `TreasuryRewardsToUniv`, `src/rpc/mining.cpp`.
- **Test:** build a coinbase from a template that pays `treasuryrewards` and, when present, `stakingrewards`, and submit it to a node with a quorum.

### 8.3 Pool fee

- **Old → new:** the built-in pool's fee was 0 and needed `-pooladdress` → 5% of the miners' share by default (`-poolfeepercent`), paid to `-poolfeeaddress`, whose default is the fund address (2.4). It is a separate setting from the treasury: a treasury vote does not move it.
- **Node:** `DEFAULT_POOL_FEE_PERCENT`, `src/node/mining_pool.h` and `.cpp` (staging `e8cd37ab32`).

### 8.4 Difficulty and time

- **Old → new:** testnet allowed an easiest-target block more than four minutes after its parent → no exception on testnet or mainnet: every block after genesis takes the ASERT target anchored on the genesis block. Testnet starts from `0x1d050000` (about 859 million hashes a block). The timestamp rule is unchanged: later than the median of the previous 11 blocks, at most 7,200 seconds ahead.
- **Node:** `fPowAllowMinDifficultyBlocks = false`, `src/kernel/chainparams.cpp` (launch `585cef15a0`; staging still has the exception on testnet).
- **Test:** testnet mining software must not wait for a minimum-difficulty block; remove any such code path.

### 8.5 Script budget of a block

- **Changed:** a new block rule a template builder must respect.
- **Old → new:** none → the scripts of one block may be charged at most 2 cost units per byte of the block size limit, 64,000,000 at 32,000,000 bytes (`bad-blk-script-cost`).
- **Node:** `GetMaxBlockScriptCost`, `src/consensus/consensus.h`; `V2BlockScriptCostWithinBudget`, `src/validation.cpp` (staging `f25dc78586`).
- **Test:** `feature_launch_costly_block.py`. A pool that selects its own transactions counts script cost beside size.

### 8.6 Maximum coinbase size

- **Changed:** a new block rule a coinbase builder must respect.
- **Old → new:** no limit beyond 256 outputs → a coinbase is at most 10,000 bytes of plain serialized size (`bad-cb-size`). The same constant limits the block announcement that carries the coinbase. About 200 native key outputs fit.
- **What a pool does:** keep the payouts of one block within the size and carry the rest to later blocks. The node's built-in pool does not split payouts for you: when its coinbase would be larger it fails with "coinbase of N bytes with M payout outputs is over the maximum coinbase size of 10000 bytes".
- **Node:** `MAX_COINBASE_BYTES`, `src/lotus_v2/monetary.h`; `src/node/miner.cpp`, `src/node/mining_pool.cpp` (floor `5c2c126f2e`).
- **Test:** a coinbase of 10,000 bytes is accepted and one of 10,001 refused (`feature_launch_fee_floor.py`).

## 9. RPC changes

| RPC | Removed | Added or changed | Node ref |
| --- | --- | --- | --- |
| `getfeerateinfo` | `consensus_floor_per_kcu`, `p2p_relay_feerate_per_kcu`, `rpc_admission_feerate_per_kcu`, `recommended_sdk_feerate_per_kcu`, `marginal_burn_feerate_per_kcu`, `hysteresis_window_ms`, `hysteresis_discount_permille` | `indexed_feerate_per_kcu` now the highest of 10 tips; new `indexed_feerate_accepted_per_kcu`, `indexed_dust_limit_accepted`, `dust_limit`, `rent_atoms_per_block_q32` (string), `rent_atoms_per_block` (string), `rent_min_blocks`, `rent_max_blocks`, `rent_height`. `indexed_feerate_height` unchanged | staging |
| `getfeerateinfo` | none | new `floor_feerate_per_kcu`, `floor_feerate_accepted_per_kcu` (integers, atoms per 1,000 cost units), `recent_block_cost` and `block_cost_capacity` (integers, cost units) | floor |
| `getblockmonetarystate` | none | new `next_fee_floor_base_per_kcu` (integer), present on the launch rules | floor |
| `getfeerateinfo` | none | `adaptive_history_available`, `ema_block_size_bytes`, `adaptive_target_block_size`, `adaptive_max_block_size`, `adaptive_max_generated_block_size`, `mempool_backlog_bytes` remain, described as fee-controller figures and not limits | size |
| `getmempoolinfo` | `rpc_admission_feerate_sats_per_kb`, `recommended_feerate_sats_per_kb`, `p2p_relay_feerate_sats_per_kb` | `mempoolminfee` is the mempool's own minimum | staging |
| `estimatefee` | none | value no longer includes the RPC tier; it is a per-byte figure and not the relay fee | staging |
| `estimatesmartfee` | `rpc_admission_feerate_per_kcu`, `recommended_sdk_feerate_per_kcu`, `p2p_relay_feerate_per_kcu` | every `estimate_mode` returns the same estimate | staging |
| `testrawtxbatch`, `submitrawtxbatch` | `required_cu`, `required_fee_sats`, `recommended_sdk_fee_sats`; reject reason `rpc-fee-hysteresis-insufficient` | an entry is allowed exactly when mempool acceptance says so | staging |
| `sendrawtransaction` | the `(required_fee_sats=…, required_rate_per_kcu=…, recommended_sdk_feerate_per_kcu=…)` error suffix | none | staging |
| `testmempoolaccept` | none | a package is fee-capped per transaction | staging |
| `getblocktemplate` | `minerfund` | `treasuryrewards`; `sizelimit` and `sigchecklimit` follow the consensus limit (8.2) | staging, launch, size |
| `getblockchaininfo`, `getmininginfo` | none | `block_size_limit`, `block_size_median`, `block_size_window` | size |
| `getexcessiveblock` | the RPC | none | size |
| `getblock` | none | `size` is a 64-bit number | size |
| `gettxoutsetinfo` | `block_info.cleaning_bounty`, `block_info.unspendables.expired` | none | staging |
| `gettxout`, `scantxoutset`, `listunspent` | none | `expiryheight` | chronik-expiry |
| `getnewaddress` | `legacy` outside regtest | default `native` outside regtest | staging |
| `buildavalancheproof`, `decodeavalancheproof` | none | payout address must be a native key address outside regtest; `stakes[].address` is the native key-hash address | staging, launch |
| `getblockmonetarystate` | none | the record includes `chain_work` on staging (section 12) | staging |

Metrics: gauges `block_size_limit_bytes` and `block_size_median_bytes` (under the node's metric prefix) are new, and the label of the adaptive block size gauge is renamed `limit` → `figure` (size).

**How to test:** call each RPC against a node of the named ref and fail on a missing field instead of defaulting it. For the fee: compute it from `indexed_feerate_per_kcu` and compare with what `testmempoolaccept` accepts and refuses one atom lower.

## 10. Removed and changed options

| Option | Change | Node ref |
| --- | --- | --- |
| `-excessiveblocksize`, `-adaptiveblocksize` | removed; the limit is consensus (3.4) | size |
| `-automaticunparking` | removed; the node's quorum state decides (section 13) | staging |
| `-avalanchedefaulttreasury`, `-avalancheusedefaulttreasury` | removed; `-avalanchetreasury` and `-avalanchetreasuryaddress=<addr[:weight]>` remain, and the address must be of the running network | launch |
| `-enableminerfund` | removed | staging |
| `-coinbaseversion` | refused outside regtest | launch |
| `-blockmaxsize` | default was 16 MB → the block size limit | size |
| `-maxconnections` | default 500, 250 of them outbound | staging |
| `-poolfeepercent`, `-poolfeeaddress` | default 5; new | staging |
| `-avaminquorumstake`, `-avaproofstakeutxodustthreshold`, `-avaproofstakeutxoconfirmations` | defaults come from each network's chain parameters (section 13) | launch |
| `-regtestblocksizefloor`, `-regtestblocksizewindow` | new, regtest only | size |
| `-regtestlaunchissuance` | removed; regtest always runs the launch rules (2.5) | |
| `-minrelaytxfee` | being removed; the relay fee is the indexed fee of `getfeerateinfo` (5.2) | |

A removed option is no longer registered, so a node started with one is expected to refuse to start (read from the option registration and the branch's release notes, not run). Remove them from every configuration file, container image and service unit before upgrading.

## 11. Chronik

### 11.1 `/status` (`LotusStatusResponse`, `lotus_index.proto`)

Fields 1 to 10 are unchanged; 11 is `fee_rate { atoms_per_kcu = 1, height = 2, floor_atoms_per_kcu = 3 }`, where 3 is new on the node's floor branch: the floor rate of the same tip, which a transaction that removes coins pays at least (5.3).

| Number | Field | Type | Meaning | Node ref |
| --- | --- | --- | --- | --- |
| 12 | `coin_lifespan` | `LotusCoinLifespan { uint64 height = 1; uint32 target_block_interval_seconds = 2; uint64 min_blocks = 3; uint64 max_blocks = 4; uint64 rent_atoms_per_block = 5 }` | The network's lifespan parameters | chronik-expiry `929afed043` |
| 13 | `block_size_limit` | `LotusBlockSizeLimit { uint64 limit = 1; uint64 median = 2; uint32 window = 3; uint64 height = 4 }` | The size limit of the next block | size `c494248b10` |
| 14 | `dust_limit_atoms` | `optional uint64` | The dust limit of the next block | staging `810d6c0929` |
| 15 | `rent_atoms_per_block_q32` | `optional string` | The rent of the next block times `2^32`, a decimal integer up to 128 bits | staging `810d6c0929` |

- 14 and 15 are present exactly when `fee_rate` is, and are for the block built on the tip `fee_rate.height` names.
- **Mismatch to know about:** `coin_lifespan.rent_atoms_per_block` (field 12, sub-field 5) is a flat value from a commit marked as a temporary stand-in. The rate a coin is charged is field 15. Compute lifetimes from field 15.
- **Node:** `StatusRoute`, `chronik/native/ext/lotus_v2/http/explorer_routes.cpp`; `AbcHost::GetIndexedFeeRate` (staging) and `AbcHost::GetCoinLifespan` (chronik-expiry), `chronik/native/hosts/abc/abc_host.cpp`.
- **Test:** `chronik_indexed_fee.py` (staging), `chronik_coin_expiry.py` (chronik-expiry). A multi-node client treats nodes that publish different lifespan rules as disagreeing.

### 11.2 `expiry_height`

- **Added** (chronik-expiry `929afed043`; none on staging): `LotusOutputRecord.expiry_height` (`optional uint64 = 16`); `ScriptUtxo.expiry_height` (`optional uint64 = 14`) and `Utxo.expiry_height` (`optional uint64 = 10`) in `chronik.proto`; `LotusSpendInfo.expired` (`bool = 3`), which nodes may not set yet.
- **Present** only for a confirmed coin the node holds unspent; absent for a mempool output, a spent output and a burn.
- **Routes:** `/script/:type/:payload/utxos`, `/branches/utxos`, `/branches/outputs`, `/outputs/:txid/:index`, the explorer output lists.
- **Input kinds:** staging's `LotusTxInputRecord.kind` strings are `spend`, `legacy_spend`, `coinbase`, `legacy_coinbase`, `mint`; chronik-expiry adds `expired_spend`. An explorer must show an expired spend as such: no script, no signer.

### 11.3 Generated code to regenerate

| Client | State on `feat/wallet-coin-expiry` | Needs |
| --- | --- | --- |
| `sdk/typescript/chronik-client/src/proto` | has 11, 12, `expiryHeight`, `LotusSpendInfo.expired` | 13, 14, 15 |
| `sdk/rust/crates/lotus-chronik/proto` | none of 11 to 15, no `expiry_height` | all |
| `sdk/dart/proto/chronik.proto` | none | all |
| `explorer/stats/chronikpb`, `explorer/chronik-proto.mjs`, `explorer/stats/chronik_json.go` | decodes the node's protobuf and re-emits JSON with decimal-string integers | the new fields |

### 11.4 64-bit positions and limits

No protobuf change (3.5). `Bounds::MAX_BLOCK_BYTES` and the service limits are 64-bit on size. `BlockchainInfo.tip_height`, `BlockInfo.height` and `MsgBlock.block_height` remain `int32`.

## 12. State roots and proofs

### 12.1 State root: two steps, and a 32-byte opening

- **Changed:** how a header's `state_root` is hashed, and the monetary record.
- **Old → new:**
  - State root: one hash, `H_state(00 || ChainID || height:u64 || UtxoRoot || len || record || history_root)` → two:

    ```text
    core       = H_state(01 || UtxoRoot:32 || len:u8 || record)                       134-byte preimage
    state_root = H_state(00 || ChainID:32 || height:u64 || core:32 || history_root:32)  105-byte preimage
    ```

    Integers are little-endian. The hash tag is in [P02's hash registry](decisions/commitments-and-state.md#hash-registry) and will be renamed once, mechanically, before the freeze.
  - Record: 92 bytes, `bootstrap_reserve:u128 || tail_subsidy:u64 || prev_work:u256 || ref_work_acc:u288`, on every network. Its former last field `ema_block_cost:u64` is gone: no rule read it. `len` is `0x5c` and the `core` preimage 126 bytes. Staging's extra last field `chain_work:u256` (record 132 and 88 bytes, a 238-byte preimage) is gone and was never in a release.
  - Genesis: no exception. The genesis block commits `history_root` = 32 zero bytes like any other value. The earlier forms left something out of the hash at height zero.
  - Opening the history root from a header: was the coin tree's root plus the whole record → the 32-byte `core` alone.
  - `getblockmonetarystate`: `core` is the record (92 bytes), `history_root` the root, and `committed` the record followed by the root (124 bytes). `ema_block_cost` is no longer returned. `committed` is a stored and sent form; it is no longer what the state root hashes.
  - Chain work has no field. The work of the chain through a block is the top node's sum in the tree it commits plus the work of its own bits (12.2).
- **Node:** `StateCore`, `StateRootFromCore`, `StateRoot`, `VerifyHistoryOpening`, `src/lotus_v2/sparse_state.h` and `.cpp` (history `1a9a6eaeaa`, `b81b6e0178`). Staging still has the single hash with `chain_work` (`33526f2e7c`).
- **Affects:** every state root, so every block hash; light clients, snapshot verifiers, anything that recomputes a state root or decodes `getblockmonetarystate`.
- **Test:** the `state` object of the shared vectors (12.2): `core_preimage`, `core`, and for a block at height 5 and a genesis block the root's `preimage` and `state_root`. The reference model's `block.state_root(chain_id, height, utxo_root, record)` reproduces the node's testnet genesis state root on this branch, `da977d10f7e506fb1f12985f63486abc356eaf9d47678e713877a8048cfd7531` as RPC prints it, and regtest's, `b5369259e818a7d92cbb81b90485c1f93c0e3155f39718a96af8159674d4f614`; both change again when the launch parameters merge.

### 12.2 Header history tree: nodes carry work and time

- **Changed:** every node of the tree a block commits over its ancestors.
- **Old → new:** a node was a 32-byte hash → a triple `(hash: 32 bytes, w: u256, mtp: u64)`, 72 bytes in a preimage.

  ```text
  leaf j     hash = H_hh(ChainID || 00 || j:u64 || BlockID_j)          unchanged
             w    = floor(2^256 / (target_j + 1)); mtp = block j's median time past
  internal   hash = H_hh(ChainID || 01 || k:u8 || L (72 bytes) || R (72 bytes))
             w = L.w + R.w, below 2^256; mtp = R.mtp; L.mtp <= R.mtp
  padding    the empty right child is 72 zero bytes; the parent keeps L.w and L.mtp
  root       H_hh(ChainID || 02 || count:u64 || top (72 bytes)); 32 zero bytes for count 0
  ```

  [The header history tree](header-history-tree.md) is the normative text.
- **Proof wire format** (defined, and implemented as a library in the node and the reference model):

  ```text
  leaf_height:u64 || total_count:u64 || block_hash:32 || w:32 || mtp:u64 || n:u8 || n × 72 bytes
  ```

  `n` is the depth of the tree of `total_count` leaves; the proof is `89 + 72n` bytes, 1,529 at a million blocks. A verified proof also gives the work of the chain before the leaf.
- **Nothing serves proofs yet.** No RPC and no P2P message returns or checks a history proof, and the sampling verifier is not written. A client cannot fetch a proof from a node today; it can only build and check them from headers it already has.
- **Node:** `src/lotus_v2/header_history.h` and `.cpp` (history `febf42fdf3`): `AppendHeaderToFrontier`, `HeaderHistoryRoot`, `VerifyHeaderInclusionProof`, `VerifyHistoryPrefix`, `VerifyHistoryWindow`, `EncodeHeaderInclusionProof`.
- **Vectors:** `src/test/data/header_history_vectors.json` in the node, copied byte for byte as `tools/lotus-v2-reference/vectors/header_history_vectors.json`; the two must stay identical. Every node, internal preimage, root preimage and root for 0, 1, 2, 3, 4, 5 and 8 leaves.
- **Test:** rebuild every tree of the vector file and compare each byte, as `tools/lotus-v2-reference/tests/test_header_history.py` does. The vectors hold no proofs: test a proof implementation against the reference model's `header_history` module.

### 12.3 Coin tree

- **Changed:** the tree behind `UtxoRoot`, and its proofs.
- **Old → new:** a node at every level two keys share → a prefix-compressed tree with a node only where two keys part: `leaf = H(00 || key || coin)`, `node = H(03 || u16(depth) || prefix || left || right)`, `empty = H(02)`. Every non-empty root changes, and each step of a membership proof carries a depth and a prefix.
- **Node:** tree `cdc8c8dc39`. The tree and each block's state are kept in a store of their own under `<datadir>/utxo_tree` (`29e77f7c02`); a data directory from an earlier build must be resynchronised.
- **Test:** the reference model's coin-tree hashes (`tools/lotus-v2-reference/tests/test_utxo_tree.py`) and the node's `utxo_tree_reference_tests` on tree.

## 13. Avalanche (policy)

- **Stakes:** only native key-hash coins of the stake key can be staked; a legacy coin is refused as `destination-type-not-supported` and any other lock as `destination-mismatch` (launch `88dde7af73`).
- **Amounts:** was 10,000 XPI a stake and 1,000,000 XPI for a quorum → mainnet and testnet: at least 100,000 XPI a staked coin, 5,040 confirmations, and a quorum at 62,500,000,000 XPI staked and 1% of the issued supply. Regtest: 100 XPI, 2,016 confirmations, 10,000 XPI, 0.1%.
- **Parked blocks:** with a quorum, a parked chain is released only by a vote or by `unparkblock`; without one, by more than twice the work. Finalized blocks are never reorganised away.
- **Pending in node:** finality and the quorum do not survive a restart yet; until the node has a quorum again the work rule applies.
- **Node:** `avalancheStakeDust`, `avalancheStakeMaturity`, `avalancheMinQuorumStake`, `avalancheMinQuorumSupplyPermille`, `src/kernel/chainparams.cpp` (launch); parking in `src/validation.cpp` (staging `a886dd701d`, `5462742124`).
- **Test:** `abc_feature_unpark_by_work.py`, `abc_feature_resync_follows_quorum.py` on staging. An explorer shows `parked` tips as such and does not present a restart's loss of finality as a reorganisation.

## 14. Decided, pending in node

Build for these behind a switch; none is the rule until a node ref implements it.

| Item | Decided | Node today |
| --- | --- | --- |
| Launch dust limit | 10,000 atoms | implemented on `feat/consensus-fee-floor`, not merged; staging holds 546 |
| Token burn | twice the indexed dust limit per token output | implemented on `feat/consensus-fee-floor`, not merged; staging has a fixed 1,092 atoms |
| Removal discount | `dust × max(0, coins spent − coins created)`, never below the fee at the floor rate | implemented on `feat/consensus-fee-floor`, not merged; staging has `dust × coins spent`, no floor, coins created ignored |
| Consensus fee floor | section 5.7 | implemented on `feat/consensus-fee-floor`, not merged; staging has no consensus fee beyond the token burn |
| Maximum coinbase size | section 8.6 | implemented on `feat/consensus-fee-floor`, not merged; staging limits only the announcement |
| Floor rate in Chronik `/status` | beside `fee_rate` | built: `fee_rate.floor_atoms_per_kcu` (11.1) |
| Finality across restart | persists | in memory only |
| Summed history tree, two-step state root | section 12 | implemented on `feat/summed-history-tree` (`0eeaff4c9c`), not merged; staging still commits `chain_work` in the record |
| History proofs over RPC or P2P, and the sampling verifier | a light client checks ancestry and work from one header | proof library only; nothing serves a proof |
| No minimum-difficulty exception on testnet | every block takes the ASERT target (8.4) | staging still has the exception; removed on `fix/launch-parameters`, not merged |
| Transaction-count bound with the u32 count | 33,554,432 | the bound and the u32 count are on different branches |

## 15. Checklist by client

- **Every client:** genesis hash from the node, not a constant (2.1); amounts as strings or big integers (1.3); wide integers for totals (1.4); accept input kind 04 (4.2); fee from the two published rates with `C_tx = L` (5.1, 5.2); dust limit from the node (6.1).
- **TypeScript SDK and Vase:** regenerate Chronik codecs for fields 13 to 15 (11.3); remove the surcharge and the 546 constant (5.1, 6.1); make `planCoinRenewal` use field 15 (7.3); fee vectors schema 9 (5.6); build and decode expired spends (4.2).
- **Rust and Dart SDKs:** regenerate Chronik protobufs (11.3); block format (3.3); input kind 04; a fee-vector reader for Rust (5.6).
- **Python reference users:** `tools/lotus-v2-reference` on this branch has the expired spend, the indexed dust limit and the entitlement.
- **Explorer:** block format and transaction offsets (3.3); `expiry_height` and expired spends (11.2); supply in wide integers (1.4); block size limit (3.4); removed `gettxoutsetinfo` fields (7.1).
- **Chronik clients:** `/status` 12 to 15 (11.1); never `Number()` a 64-bit JSON string (1.3); treat saturated block sums as lower bounds (1.4).
- **Mining pools:** 28-byte header and the 2 MiB rule (3.1, 3.2); block format (3.3); `getblocktemplate` changes and the split (8.1, 8.2); version 7 coinbase (4.1); no minimum-difficulty path (8.4); script budget (8.5); the fee floor when selecting transactions (5.7); coinbase at most 10,000 bytes (8.6); remove deleted options (section 10).
- **Node operators and services:** remove deleted options (section 10); resynchronise data directories (12.3); do not push blocks over 2 MiB by P2P (3.2).
