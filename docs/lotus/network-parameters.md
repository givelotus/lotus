# Network parameters

Lotus runs three networks with one set of rules: mainnet, the public testnet and regtest, the local test network. This page lists the values that differ between them. Every rule these values feed is specified on its topic page.

## Networks

| Parameter | Mainnet | Testnet | Regtest |
| --- | --- | --- | --- |
| Chain name | `Lotus mainnet` | `Lotus testnet` | `Lotus regtest` |
| Chain id, `H_chain(name)` (raw byte order) | `36df495b8bf7cd48ed5a3edc73f94ecfc83ac88aa3132d25e2728695ba424aab` | `351f977dc036298ecd5e3fd985695a29ecf5e0f8ddf8a8b41007f4b51367f806` | `244898178ea06f0573852df89bc01ad80a65953abe6450d9bdf860ec5b2a5d7a` |
| Address prefix | `xpi` | `txpi` | `rxpi` |
| P2P port | 10605 | 11605 | 12605 |
| RPC port | 10604 | 11604 | 12604 |
| P2P magic (`netMagic`) | `ce ae de 98` | `c2 b6 f0 cf` | `9e bd fd c5` |
| Block-file magic (`diskMagic`) | `da c6 dd e4` | `f3 9f f4 96` | `8d 99 bf cc` |
| First peer (`vSeeds`) | `mainnet.lotus.net` | `testnet.lotus.net` | none |
| Snowstorm sample size K (default) | 37 | 15 | 37 |
| Shortest coin life ([coin expiry](monetary.md#coin-expiry)) | 262,980 blocks | 262,980 blocks | 1,000 blocks |
| Longest coin life | 21,024,000 blocks | 21,024,000 blocks | 21,024,000 blocks |

- A chain id is the tagged hash of the network's name, `ChainID = H_chain(ASCII(name))`, that is `B3("Lotus/chain" || 00 || ASCII(name))`. Every network uses this rule, regtest included. The tag is listed in [Serialization formats](serialization.md#tagged-hash-labels).
- The first peer is a public node, not a DNS seeder. Finding no seeder records under the name, the node keeps the name as a peer address on the default port, syncs from it as an outbound peer, and learns the rest by address gossip.
- The node has no fixed seeds.
- RPC binds to loopback with the inherited authenticated RPC controls. Tests use separate data directories and dynamically allocated loopback ports, never the live defaults.
- The P2P magic is used only where the 28-byte message header is ([Serialization formats](serialization.md#p2p-message-header)); `p2p-lotus` messages carry no magic ([Networking and sync](networking.md#transports)).
- CAIP-2 chain identifiers for applications are listed in [Browser Connect](browser-connect.md#caip-2-chain-identification).

## Genesis

| Parameter | Mainnet | Testnet | Regtest |
| --- | --- | --- | --- |
| Genesis time | 2026-12-21T20:50:00Z (Unix 1797886200) | 2026-12-11T00:00:00Z (Unix 1796947200) | Unix 1296688602 |
| Genesis target (`nBits`) | `0x1a280830` | `0x1d050000` | `0x207fffff` |
| Genesis work $W_g$ | 1,800,000,641,450,944 | 858,993,459 | 2 |
| Genesis nonce | 17503505717181416971 | 901469460 | 1 |
| Genesis block id | `00000000000079514549e150a0954d6345c16f71b8ce6989332eec5e3601d324` (byte-reversed text, as `getblockhash 0` prints it; raw digest `24d301365eec2e338969ceb8716fc145634d95a050e149455179000000000000`) | `00000003bcd153666757a5cfe795200bf7655bc6a97a8b42c05a27855a554150` (byte-reversed text, as `getblockhash 0` prints it; raw digest `5041555a85275ac0428b7aa9c65b65f70b2095e7cfa557676653d1bc03000000`) | `40c4d549e3c74ebfafa991bdee3f79ef5dedf6d3179964821d5c5e4cf93f33a5` (byte-reversed text, as `getblockhash 0` prints it; raw digest `a5333ff94c5e5c1d82649917d3f6ed5def793feebd91a9afbf4ec7e349d5c440`) |
| Genesis allocations | None; the genesis coin set is empty | None | None |

- Genesis has a zero previous id, its network's target and time, and the initial monetary state ([State and commitments](state.md)).
- The genesis target is not passed through the difficulty rule. It sets block 1's difficulty and is the network's work anchor $W_g$.
- The node refuses to build a network whose genesis bits have any other work than its $W_g$.
- The mainnet $W_g$ is the expected work of an assumed launch fleet of 1,000 high-end GPUs (about 15 TH/s) in one 120-second block.
- No genesis package depends on unspecified behavior inherited from Bitcoin ABC.
- Standalone hashes in text forms (JSON-RPC, REST, Chronik URLs and Proto3 JSON, WebSocket strings, logs, and `decodepsbt`) are byte-reversed (`rpc_genesis_byte_order: "reverse-native"` in `docs/lotus/network-profiles/v1.json`) across mainnet, testnet (`preview.10`+), and regtest; binary forms (Chronik binary Protobuf, wire, disk, raw transaction/block/script/PSBT hex, keys, signatures, and addresses) stay raw.

### Mainnet launch values

The mainnet genesis block contains a version 7 coinbase with “In the beginning was the Logos” and the Lotus Legacy genesis ID. A symbolic version 1 “Returned to sender” transaction references output zero of the Bitcoin genesis coinbase. Both 50 XPI outputs name the Bitcoin genesis key. Neither enters the coin set or supply. This exception applies only to the configured genesis block.

The mainnet genesis nonce and genesis block id were set when the genesis block was ground.

- The nonce is the one found by the launch deadline that gave the lowest block id.
- The id need not meet the genesis target, because nothing checks a genesis block's proof of work.
- The node refuses to start on mainnet unless the block built with the nonce has the id.
- The mainnet CAIP-2 identifier, derived from the genesis block id, is `bip122:00000000000079514549e150a0954d63`.
- Mainnet has no block 1 before the genesis time. The network registry (`docs/lotus/network-profiles/v1.json`) therefore records the mainnet genesis with status `genesis-published-mainnet` and no block-1 checkpoint or index profile; both are added once the network has produced blocks. It names the node release that carries this genesis by `source_commit`, `source_tree` and `daemon_sha256` (the `lotusd` binary of the x86_64 Linux build of `lotus-v20.0.0`). The registry writes the nonce as a decimal string because it is larger than a JSON reader's exact integers.

## Avalanche stakes and quorum

The rules that use these values are in [Blocks, headers and proof of work](blocks.md) and [Networking and sync](networking.md#stake-ownership).

| Parameter | Mainnet | Testnet | Regtest |
| --- | --- | --- | --- |
| Least value of a staked coin | 100,000 XPI | 100,000 XPI | 100 XPI |
| Confirmations of a staked coin | 5,040 (a week of blocks) | 5,040 | 2,016 |
| Least total stake of known proofs | 62,500,000,000 XPI (about 5,040 blocks of issuance at launch) | 62,500,000,000 XPI | 10,000 XPI |
| Least share of the issued supply staked | 1% | 1% | 0.1% |
| Least number of Avalanche nodes | 8 | 15 | 8 |

## Default treasury slate

| Network | Default treasury slate |
| --- | --- |
| Mainnet | `xpi1pmuv6d58e3n6hn3yursftdpsm0x4aml9nakzy5vntrvqu82f849vqacwkmxke` |
| Testnet | `txpi1pmuv6d58e3n6hn3yursftdpsm0x4aml9nakzy5vntrvqu82f849vq7nrs8jmj` |
| Regtest | A published test key |

Both public networks pay one key held by the fund, key hash `df19a6d0f98cf579c49c1c12b6861b79abddfcb3ed844a326b1b01c3a927a958` (`FUND_KEY_HASH` in `src/kernel/chainparams.cpp`). How the treasury share is chosen and paid is in [coinbase payouts](monetary.md#coinbase-payouts).

## What regtest keeps different

Regtest runs the same rules as mainnet and testnet: the same issuance, the same 92-byte `MonetaryState` record, the same fee floor, the same indexed dust limit and coin rent, the same cost schedule and the same coinbase rules. Its own values are these.

| Item | Regtest |
| --- | --- |
| Target | Genesis target `0x207fffff`, never retargets, so every block's work is $W_g = 2$. The reference work stays at $W_g$ and the tail stays at $T_g$. |
| Genesis block and chain id | Its own, from the name `Lotus regtest` (table above) |
| Block size floor and window | Settable at startup with `-regtestblocksizefloor` and `-regtestblocksizewindow`, so tests reach the size rules with small blocks |
| Transaction versions | Also accepts the inherited transaction versions 1 and 2, for the node's inherited tests |
| Coin lifetime minimum | 1,000 blocks ([Monetary rules](monetary.md)) |
| Snowstorm minimum polled | May be lowered below K with `-snowstormminpolled` ([Snowstorm](snowstorm.md)) |
| Coinbase split | Staking rewards and the treasury are off by default (`enableStakingRewards` and `enableTreasury` false), so the inherited tests keep one-output coinbases; tests of the split turn both on. Mainnet and testnet have both on. |
| Other test-chain parameters | As inherited. Coinbase maturity is 100 blocks, as on every network. |

Testnet has no difficulty exception: it follows the same difficulty rule as mainnet, so its subsidy index also reads 1 at its first block.

Node: `src/kernel/chainparams.cpp` (networks, genesis at `:36-56`, `:253-288`, `:373-404`, `:490-519`; stakes and quorum at `:222-227`, `:346-352`), `src/chainparamsbase.cpp:46-57` (RPC ports), `src/lotus_v2/monetary.cpp:124-147` (per-network monetary profiles).
