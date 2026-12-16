# Lotus decision record

The decisions that shaped the Lotus specification, one line each, with where the rule is specified. The [decision history](decisions/history.md) gives the dated record of each change, including the designs that were superseded. The specification itself states the rules; this page is a record, not part of it.

| ID | Decision | Decided | Specified in |
| --- | --- | --- | --- |
| D01 | Transaction encoding: a 16-byte prefix, a packed lock word, flag-selected input kinds, output flags `0x01` `HAS_TOKEN`, `0x02` `IS_BURN`, `0x04` `HAS_STATE`, and outputs of at most 4 branches, 6 paths and 227 bytes. | 2026-10-09; bounds 2026-12-13 | [Serialization formats](serialization.md), [Transactions](transactions.md) |
| D02 | Hash domains and trees: tagged BLAKE3 with `Lotus/<name>` tags, the indexed binary tree, the prefix-sharded transaction root, the prefix-compressed coin tree and the two-step state root over a 92-byte monetary record and the summed header history tree. | 2026-10-16; coin tree 2026-11-16; record and state root 2026-12-11; tags 2026-12-12 | [State and commitments](state.md), [Serialization formats](serialization.md) |
| D03 | Paths and witnesses: nonempty sorted paths, exact positional witnesses and committed branch order. | 2026-10-09; bounds 2026-12-13 | [Transactions](transactions.md) |
| D04 | Identities and signatures: chain-bound TxID and TxHash and three signing modes (full, own input with all outputs, own input with one output). | 2026-10-09 | [Serialization formats](serialization.md), [Scripts and opcodes](scripts.md) |
| D05 | Token identity: a token's id is the root of its mint scripts. | 2026-10-09 | [Tokens](tokens.md) |
| D06 | Read inputs (flags `05`): a transaction may read a coin of its parent block's coin set without spending it, through `TXREADCOUNT` and `READCOIN`; reads are signed, add no value and pay by their bytes. | 2026-10-09; reversed 2026-12-15 | [Transactions](transactions.md#read-inputs), [Rationale](rationale.md#read-inputs) |
| D07 | The VM: 240 assigned instructions and 16 generic success bytes, exact arithmetic and control, spend and mint contexts, four signature profiles, and one result rule for the plain and VERIFY signature forms. | 2026-10-09; CHECKMULTISIG 2026-12-11; signature forms 2026-12-15 | [Scripts and opcodes](scripts.md) |
| D08 | Costs and fees: cost units, a transaction cost of 2 `cu` per byte plus its scripts' static charge, half of a block's fees burned, the token burn, the consensus fee floor, the indexed dust limit, coin rent and expiry, and one published relay rate per tip. | 2026-11-18 to 2026-12-11 | [Costs and fees](costs-and-fees.md), [Monetary rules](monetary.md) |
| D09 | Optimizations: a cache, batch or parallel path must give exactly the scalar result. | 2026-10-09 | [Overview](README.md) |
| D10 | Monetary policy: `1 XPI = 10^6` atoms, subsidy = bootstrap payment + work-responsive tail against a two-year average of work, `MAX_MONEY = 2^62` per amount and no supply cap; launch values k_boot 22, R_0 42 trillion XPI, T_g 2,400,000 XPI, k_ref 19. | 2026-10-15; formula and values 2026-12-05 | [Monetary rules](monetary.md) |
| D11 | Coinbase payouts by Avalanche and block construction, not by consensus: 25% stakers and 75% miner before a quorum exists, 25% stakers, 25% treasury and 50% miner after. Snowstorm reconciles mempools before blocks. | 2026-10-14; split 2026-12-11; Snowstorm core v5.44 2026-12-15 | [Monetary rules](monetary.md), [Snowstorm](snowstorm.md) |
| D12 | Header, proof of work and time: a 134-byte header, tagged BLAKE3 for header hashing and proof of work, ASERT with a two-day half-life, the median-time-past rule and a 7,200-second future limit. | 2026-10-13 | [Blocks, headers and proof of work](blocks.md) |
| D13 | State and coinbase: a block's coinbase coins enter the coin set in the next block, burn outputs never enter it, and the state root commits the monetary record. | 2026-10-16 | [State and commitments](state.md) |
| D14 | Network identity: chain ids from network names, network magic, ports and seeds per network; the mainnet genesis nonce and block id are set at launch when the genesis is ground. | 2026-12-11; names 2026-12-12 | [Network parameters](network-parameters.md) |
| D15 | Extension policy: every unassigned opcode byte succeeds unconditionally; an assignment may only narrow validity. After mainnet, a rule change ships in a node released six months ahead. | 2026-10-11 | [Scripts and opcodes](scripts.md), [Overview](README.md) |
| Addresses | Typed addresses: type 0 carries a branch root, type 1 a key hash. | 2026-10-19, 2026-10-20 | [Addresses](addresses.md) |
| Message signing | Compact recoverable ECDSA over a chain-bound digest. | 2026-10-20 | [Message signing](message-signing.md) |
| PSBT | The Lotus PSBT profile `0x4c560001`. | 2026-10-20 | [Partially signed transactions](psbt.md) |
| Browser Connect | `browser-connect/1`. | 2026-10-20 | [Browser Connect](browser-connect.md) |
| Sync | A node catches up from an authenticated snapshot and peels history backwards; syncing from genesis stays available. | 2026-10-20 | [Networking and sync](networking.md) |
