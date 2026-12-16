# Contract gap review, 2026-12-15

Question: before mainnet genesis, which script or consensus capabilities will contract developers need that are missing today? Every opcode or consensus rule added after genesis needs six months' notice.

Method: real contracts, each with at least one passing spend and at least one rejected spend. They run in the compiler's reference VM (`tools/lotus-compiler/dist/vm.js`) and its `MockChain`. Raw-script probes run with the node's limits: 10,000-byte script and 65,535 arguments. Costs are static compute units (cu) from the compiler's cost model (`dist/vm-cost.js`), which mirrors the node's `vm_cost.inc`. Bytes are script bytes.

Source:

- Contracts and tests: `tools/lotus-compiler/examples/contract-gap-review/`.
- Run any test with `node t-*.mjs` or `node raw-*.mjs` from that directory, after `npm ci && npm run build` in `tools/lotus-compiler`.
- Each test writes a `results-*.json` file.

Classes used below:

- **A**: impossible today; needs a consensus change.
- **B**: possible, but impractical because of cost or size.
- **C**: a compiler gap only.

## Decision list

### 1. Must be decided before genesis (cannot be added later through a success byte)

1. **Reference (read-only) inputs. Class A.**
   - What a developer cannot build: a contract that reads the current oracle coin without consuming it.
   - Measured: `Loan.liquidate` accepted a day-old signed price under a day-old lock (`t-channels.mjs`). Staleness has no upper bound, because by design no current height is readable (`rationale.md:52`).
   - The only workaround is to spend and recreate the oracle coin in every transaction, which forces every user to contend for one coin.
   - Smallest change: an input kind or flag meaning "must exist unspent, not consumed, fields introspectable". This keeps validity monotone, the same as a normal input.
   - Later? No. Unknown input flags reject (input flags above 4), so a new kind is a hard fork.
   - The alternative is to accept touch-and-recreate as the oracle pattern for good.
2. **Expired coins bypass every script. Class A, a design decision.**
   - What a developer cannot build: a token rule or covenant that outlives one year of inactivity, unless the creating transaction paid for a longer lifetime.
   - Why: an expired spend (input kind `04`) runs no script (`monetary.md:302`). Pools, vaults, HTLC refunds, DAO tallies and NFT covenants then go to whoever spends them first.
   - A covenant cannot even require its successor to buy lifetime: neither the spent coin's nor an output's expiration height is introspectable.
   - Smallest change, either of two:
     - forbid expired spends of `HAS_STATE` and token coins (a soft-fork tightening); or
     - add an expiration-height introspection opcode, so covenants can require their successor to buy lifetime (a success byte).
   - Later? Yes, as a soft fork. But it must activate before the first genesis-era coins can expire, at genesis plus 262,980 blocks, roughly 2027-12. With six months' notice it must be announced by about 2027-06.
   - Decide now whether expiry is meant to apply to contract coins.

### 2. Can be added later through success bytes, but wanted on day one

1. **Coin creation height and expiration height introspection. Class A.**
   - What a developer cannot build:
     - a snapshot-at-height DAO vote (a lock-to-vote tally works instead: `t-defi.mjs`);
     - "coin age" vesting;
     - covenants that bound their successor's lifetime (item 1.2).
   - Smallest change: `INPUTCREATIONHEIGHT` and `INPUTEXPIRATIONHEIGHT`. Both are fixed per coin, so validity stays monotone.
   - Later? Yes, through a single-byte success opcode.
2. **Sparse Merkle root (`SMT_ROOT`, 0xc7, already in progress). Class B today.**
   - What a developer cannot build cheaply: a 256-bit-key map. Every `MERKLEROOT_INDEXED` proof carries all 256 siblings: 8,192 bytes, exactly `MAX_ELEMENT_BYTES` (`t-maps.mjs`, name registry).
   - Measured cost: each insert spends 16,384 cu of wire cost on the proof alone, plus 1,778 cu static.
   - A key wider than 256 bits, or a second proof in one argument, does not fit at all.
   - Later? Yes (0xc7 is a success byte today). Ship it at genesis.
3. **Keccak-256. Class B.**
   - Measured: an Ethereum address check costs 55,564 cu in 4,246 bytes. Verifying `personal_sign` costs 111,431 cu in 8,569 bytes, which only fits under the node's 10,000-byte limit (`raw-keccak.mjs`).
   - Smallest change: a KECCAK256 opcode.
   - Later? Yes, through a success byte or EXT2.
4. **Pairing check (BN254 / BLS12-381). Class A in practice.**
   - What a developer cannot build: Groth16 or KZG verification.
   - Estimate, built from measured field multiplication (43 cu for BN254, 49 cu for BLS12-381, `raw-math.mjs`):
     - BN254: 1.46M cu with 1 public input.
     - BLS12-381: 1.9M cu.
   - Either exceeds the 1,000,000 cu per-invocation cap and the 10 KB script.
   - Smallest change: an EXT2 pairing-product precompile.
   - Later? Yes, through EXT2.
5. **New signature algorithms (post-quantum). Class B.**
   - CHECKDATASIG selectors 0..3 are closed: another value is an error, not a success.
   - Measured: WOTS w=16 costs 86,734 cu with a 2,144-byte signature (`raw-pq.mjs`), so a hash-based fallback leaf is deployable today.
   - Estimates: SLH-DSA-128s about 181k cu, which is feasible. ML-DSA about 4M cu, which is impossible.
   - Later? Yes, as a new opcode (success byte or EXT2), not as a new selector.
6. **POPCOUNT. Class B.**
   - Measured: 55,883 cu for 256 bits (`raw-misc.mjs`). Needed for bitfield quorums and Merkle path indexing.
   - Later? Yes, through a success byte.

### 3. Fine as is

- **Arithmetic:** a 2^61-atom AMM swap, with products past int128, passes exactly. RSA-2048 verify costs 5,625 cu.
- **Bytes:** byte reversal of 32 bytes costs 1,843 cu without REVERSEBYTES. `SLICE`/`SPLICE` are in progress.
- **Hashing:** HASH256 indexed proofs verify Bitcoin SPV at 4,491 cu (mainnet headers 1–2 and a 4-transaction tree).
- **Signatures:**
  - P-256 WebAuthn passkey: 12,049 cu, 6,567 bytes.
  - BIP340, ECDSA and Ed25519 are native.
- **Sighash and APO:**
  - Only modes 00/01/02 exist, and an unknown mode fails rather than succeeds, so a new mode must be a new opcode.
  - APO-style rebinding is emulated with CHECKDATASIG plus state: an eltoo channel update costs 1,466 cu, and an older state is rejected.
  - Fee sponsorship works with mode 01.
- **Introspection:** a hash over 255 output records costs 2,854 cu.
- **Control flow and stack:** enough for every contract here.
- **State:** a 32-byte root per output. Multi-field state works with `state inline`.
- **Tokens:**
  - The capped-supply token with a release schedule works.
  - LP mint works.
  - An NFT royalty works as a fixed fee. A royalty as a percentage of the price is impossible in any UTXO design, since the price is not observable.
- **Merkle:** the payment pool with unilateral exit costs 916 cu.
- **Time locks:**
  - Locks give a lower bound only, by design. Deadlines become quiet periods: the English auction closes 30 blocks after the last bid, and the sealed-bid reveal phase is the same.
  - The HTLC refund, the vault delay and the Dutch-auction price from the lock height all work.
- **Randomness:** only commit-reveal between participants (the coin flip passes). No beacon, by design.
- **Upgrade room:**
  - 27 single-byte success opcodes and 256 EXT2 opcodes.
  - The success scan runs at scan time, over the whole invocation, independent of control flow. Verified in the compiler VM: inside push data it does not trigger, and `EMITLOG` first still rejects.
  - Everything else is closed and can change only by hard fork: tx version 7, output flag bits 3–7, lock kinds 3–255, input flags above 4, CHECKDATASIG selectors and sighash modes.

### Upgrade-path note (node, not consensus)

- **Relay policy (a node issue, but it gates every future soft fork).**
  - The node does not refuse success-opcode spends in relay: the standardness check is skipped for version-7 transactions (`validation.cpp:1851`), and `AutomaticSuccess` is accepted (`validation.cpp:6416`).
  - This contradicts `scripts.md:1029`.
  - It must be fixed before the first opcode activates, or coins that use that byte today become confiscatable or frozen.

### 4. Compiler-only gaps (C)

- **No template constructor.** Every stateful contract hand-assembles the binary `OutputTemplate` (`contracts/templates.lotus.inc`).
- **Computed templates break the cost bound.** The node's size pass is exact only for a literal `<template push> <claim push> ENFORCEOUTPUT` (`vm_cost.inc:661`).
  - After a computed template every later stack size is unknown and is charged at 8,192 bytes.
  - Measured: one `enforce_output` costs 397 cu, but two in separate `if` arms cost 16,197 cu. The sealed-bid `reveal` costs 54,991 cu static.
  - The compiler should emit a literal template with state and value taken from the stack (`state_mode 2`, value `FROM_STACK`).
- **Types:**
  - `Amount == Int` does not type-check, although `<=` and `>=` mix the two.
  - `enforce_output` takes an Int claim, so an Amount needs a `bin2num(num2bin(a,16))` round trip.
  - `Bytes(N)` has no subtyping and no comparison across widths.
- **Missing language features:**
  - No byte locals in methods.
  - No range `for` (the base64 decoder was unrolled to 6,567 bytes).
  - Byte accumulation in a loop makes sizes unknown and charges them at 8,192 bytes.
- **Compiler limits are tighter than the node's.**
  - The compiler caps scripts at 8,192 bytes and arguments at 64, where the node allows 10,000 bytes and 65,535 arguments.
  - Measured: `personal_sign` at 8,569 bytes compiles only under the node's limit.
- **State bootstrapping:** a `HAS_STATE` output needs an authorising `ENFORCEOUTPUT`, and a mint input does not authorise one. Every stateful contract, including the NFT, needs a hand-written `init`. The language could generate it.
- **Test harness:**
  - The planner throws on unbacked token outputs instead of returning a rejection.
  - `MockChain` maps signers by argument name, which collides with the `PayToKey` argument `sig`.

### 5. Assessment of work in progress

- **SLICE (0x95) / SPLICE (0x96).** Needed: the Keccak and base64 code is dominated by SPLIT chains.
  - Today SPLIT pieces keep the source's size bound, and mixing bounds widened every Keccak lane to 8,192 bytes, which cost 2–3M cu before the rewrite.
  - So SLICE with a constant length must give a bound equal to that length in the size pass, or it inherits the same blowup.
- **SMT_ROOT (0xc7, fixed 515 cu).** Cheaper than the measured 8,192-byte, 16k-cu indexed proof, and needed for the registry and `MerkleMap`.
  - Make sure the proof format compresses empty siblings (a bitmap plus non-empty siblings only). Otherwise the opcode saves cu but not bytes.
- **Edition 2026.4 types** (struct, `String(N)`, unit enum, `SmallMap`, `MerkleMap`):
  - These address the state-shape boilerplate seen here.
  - They do not address what this review hit: the Amount/Int split, byte locals, range loops, the template constructor and the computed-template cost cliff.
  - The 2026.4 types were not run here; that work is in another tree.

## Contracts written

All of them pass their spends and reject their bad spends. Costs are static.

| Contract | Test | Rejected spend | Script bytes / static cu |
| --- | --- | --- | --- |
| HTLC | t-basic | wrong preimage, early refund | claim 72 B |
| Vault with delay and clawback | t-basic | early complete | unvault 148 B / 746; complete 42 / 97; clawback 49 / 293 |
| 2-of-3 rotating multisig, spending limit per period | t-basic | over limit | spend 200 B / 2,134; rotate 118 / 1,629 |
| Dutch auction | t-basic | underpay | 164 B / 277 |
| English auction (quiet-period close) | t-basic | low bid, early settle | bid 119 B / 706; settle 78 / 142 |
| Channel to_local | t-channels | delayed path before CSV | delayed 56 B / 280; revoke 75 / 307 |
| Eltoo channel (APO emulated) | t-channels | older state over newer | update 185 B / 1,466; open 161 / 1,073; settle 80 / 218 |
| Oracle binary option | t-channels | losing side claims | 190 B / 488 |
| Lending liquidation | t-channels | healthy loan (stale price accepted: gap 1.1) | 186 B / 525 |
| Upgradable perpetual covenant, 2-of-3 | t-channels | deposit paid out to a wallet | deposit 11 B / 34; upgrade 124 / 599 |
| Fee sponsorship | t-channels | short payment | 78 B / 314 |
| WebAuthn P-256 passkey | t-webauthn | wrong challenge, bad signature | 6,567 B / 12,049 |
| Bitcoin SPV bounty | t-spv | changed nonce, wrong tree | 813 B / 4,491 |
| RSA-2048 verify | raw-math | wrong message | 378 B / 5,625 |
| Ethereum address (Keccak) | raw-keccak | wrong address | 4,246 B / 55,564 |
| Ethereum personal_sign | raw-keccak | wrong message | 8,569 B / 111,431 |
| WOTS w=16 | raw-pq | forged signature | 268 B / 86,734 |
| Name registry, 256-level sparse Merkle tree | t-maps | duplicate name | register 156 B / 1,778 + 8,192 B proof |
| Payment pool, unilateral exit | t-maps | over-claim | 142 B / 916 |
| Capped token, release schedule, burn | t-defi | over-schedule mint, inflation | mint 167 B / 1,031; issue 66 / 332 |
| AMM, LP token, 0.3% fee (1 XPI and 2^61 reserves) | t-defi | dy+1 | swap 326 B / 1,486; init 151 / 863 |
| DAO lock-to-vote | t-defi | over-claimed weight | vote 167 B / 1,042 |
| Sealed-bid second-price auction | t-sealed | reveal not matching commitment | start 230 / 1,634; reveal 522 / 54,991; settle 665 / 1,007 |
| Coin flip | t-sealed | wrong winner | 198 B / 308 |
| NFT with royalty | t-nft | underpaid royalty | transfer 209 B / 2,630 |
| Batch payout, 255 outputs | raw-misc | one value changed | 41 B / 2,854 |
| REVERSEBYTES emulation | raw-misc | wrong value | 32 B / 1,843 |
| POPCOUNT emulation | raw-misc | wrong count | 37 B / 55,883 |
| Success-byte scan | raw-misc | push-data and EMITLOG cases | n/a |

The partial-fill limit order is already covered by `examples/gallery/limit-order.lotus` and `test/cabi04-limit-order.test.mjs`; it was not rewritten.
