# IMPCD v3.0.0 run: "What Lotus built" section of Why Lotus

Date: 2026-12-15. Method: `conceptual-refinement/methodologies/iterative-multi-perspective-debugging-v3.0.0-runtime.md`.

## Run settings

- Concept: the factual claims the Why Lotus page makes about technology distinctive to Lotus, plus the corrections to four claims the live page gets wrong.
- Node evidence: `givelotus/lotusd`, branch `staging/testnet-reset`, commit `9b10591208`. Paths below starting `src/`, `doc/`, `contrib/` are in that tree; `src/(consensus)/` stands for the node's consensus library directory. Paths starting `docs/lotus/` are this repository.
- Critique perspectives (written by the run's lead model, one pass each): anchor, adversary, minimalist, node implementer, miner and pool operator, censorship-circumvention practitioner, sceptical Bitcoin-literate reader, plain-language reader.
- Revisions: two per iteration, by separate model instances that never saw each other's output. Reviser A ran on an Opus-class model, reviser B on a Sonnet-class model. Each received this file up to the end of the iteration's findings and nothing else.
- Tolerance: a step is accepted when the two revisions disagree on no more than one third of the claims either of them changed. Iteration cap: eight.
- Distance: claims added, removed, or changed in substance. Rewording does not count.
- No persona is a real expert, miner, or reader. No external test or stakeholder took part beyond the node source and the node's own documents.

## Intent (the author's; quoted where the words are his)

Pull Lotus's distinctive technology into the Why Lotus page: "We should pull all that nice stuff in Why Lotus".

- Names: "Snowstorm™" and "SnapBlock™", with the mark at first mention.
- SnapBlock is "a huge advancement in mined coins". He wants it advertised.
- The web-transport peering exists "to allow these nodes to run undetectably under oppressive internet censoring regimes". That item leads with censorship resistance.
- Browser reach is a perk he had not intended: "we could add it to the perks". There is no WebAssembly node.
- Rhythm and memorability; no hype; no emojis. Claims must be true of the node.
- Must not become: a feature dump, a wall of text, or a page that claims inherited work (Avalanche, ASERT, BLAKE3, Bitcoin's proof of work) as invented here.

## Completion criteria (proposed by the coordinator of this run, not by the author)

- K1. Every claim is true of the node at `staging/testnet-reset`, with evidence.
- K2. The four false live claims are corrected: "sub-second finality", "1–16 script branches", "parabolic" pricing, dust "swept".
- K3. Coin expiry is stated honestly: after expiry anyone may spend the coin.
- K4. The transport claim is the strongest the code supports. It may say what the design is for and what it takes (a domain on port 443). It does not promise undetectability.
- K5. SnapBlock is described by mechanism, with a size that is true and no invented timing.
- K6. Readable in about three minutes.
- K7. Plain English for a consumer page: jargon explained in everyday words or dropped (workspace rule "User-Facing Copy: Plain English Only").

## Evidence used

| Tag | Fact | Source |
| --- | --- | --- |
| E1 | Snowstorm is on by default. Sample size 37 on mainnet, 15 on testnet. No round opens with fewer pollable outbound peers than the sample size. | `src/node/snowstorm.h:45, 76-80`; `src/kernel/chainparams.cpp:259, 380` |
| E2 | A frozen batch is not finality; Snowstorm adds no consensus rule; a block may ignore the batches. Miner templates build on frozen batches while Snowstorm runs. | `docs/lotus/snowstorm.md:5, 105-110`; `src/node/mining_pool.cpp:860` |
| E3 | A new block is announced as `sealedheader`: the 134-byte header and the coinbase in plain serialization. No per-transaction identifiers are sent. A compact block sends a 6-byte identifier per transaction. | `src/blockencodings.h:27, 62-84`; `src/(consensus)/header.h:14`; `src/blockencodings.cpp:26-37` |
| E4 | The receiver rebuilds from its frozen batches (newest first, at most 64), then from its own waiting transactions, and accepts a rebuild only if the transaction root and state root match the header. The rebuilt block is then validated in full. On a miss it requests the compact block, then missing transactions, then the full block. | `src/net/v2_protocol_handler.cpp:455-600, 820-940` |
| E5 | Coinbase size: 107 bytes with one output (so a 241-byte announcement); 238 bytes with four outputs (372). Consensus maximum 10,000 bytes (10,134). The built-in pool pays workers as coinbase outputs, about 45 bytes each. No current measured propagation or rebuild time exists in either tree. | `docs/lotus/serialization.md:204-216`; `docs/lotus/costs-and-fees.md` (examples); `src/(consensus)/monetary.h:226`; `docs/lotus/snowstorm-core.md:39` |
| E6 | Plain-TCP peer connections are refused. Public peers are dialed as `wss://host:port/p2p/ws`; onion and private addresses use unencrypted `ws://`. | `src/net.cpp:378-379, 687-707` |
| E7 | A node can advertise `wss://domain:443/p2p/ws` and run behind a TLS-terminating proxy. Default ports are 10605 (mainnet) and 11605 (testnet), with a self-signed certificate; dials to bare IP addresses send no server name. | `src/init.cpp:1223-1248`; `src/kernel/chainparams.cpp:253, 373`; `src/net_websocket.cpp:311-315` |
| E8 | The node's own document: these features "do not make you anonymous or undetectable, and they have not been independently audited." The TLS fingerprint is not a browser's. Traffic is not shaped. An advertised domain is gossiped to every peer. A hidden endpoint (secret path and token) cannot be advertised. Xray and Tor recipes are provided. | `doc/p2p-websocket.md:340-376, 388-420, 503`; `contrib/censorship/` |
| E9 | Pool routes `/pool/jobs`, `/pool/submit`, `/pool/stats` and the node's index are served to browsers, on public listeners too. Vase calls them directly. No browser code speaks the peer protocol. The index (Chronik) is inherited from eCash. | `src/httpserver.cpp:621-636`; `src/httprpc.cpp:1096-1113`; `wallets/vase-web/src/native-mining-pool.js:74, 235` |
| E10 | A transaction's cost is 2 units per byte plus a static charge per script, computed without running the script or reading a coin. Loops are charged at their bound and conditionals at the dearer arm. Standard payment: 830 units. | `docs/lotus/costs-and-fees.md` (Transaction cost, Static charging); `src/validation.cpp:5149` |
| E11 | Consensus fee floor per transaction: rate = base + (2 × subsidy ÷ capacity) × fullness^9. The base (3.7 atoms per unit at launch) follows the subsidy index. A wallet's fee is inputs minus outputs, fixed when it signs. | `src/(consensus)/monetary.cpp:214, 235`; `src/(consensus)/monetary.h:214-218`; `src/validation.cpp:4819` |
| E12 | Token burns are burned in full; half of the remaining fees is burned. So at least half of every block's fees is burned. | `src/(consensus)/monetary.cpp:534, 604` |
| E13 | A coin expires at creation height + 262,980 blocks (one year of two-minute blocks) + one block per atom of fee share, capped at 21,024,000 blocks (about 80 years). Coinbase coins get the cap. The owner may spend at any time. After expiry anyone may spend it and receives its value. Nothing removes a coin automatically. At launch 1 XPI of fee share buys 1,000,000 blocks, about 3.8 years. | `src/(consensus)/sparse_state.h:57-62`; `src/consensus/tx_verify.cpp:430`; `docs/lotus/monetary.md` (Coin expiry) |
| E14 | Every header's state root commits to the coin set, the monetary record and a tree over all earlier block ids. A new node joins from a snapshot by default and then checks history backwards. | `src/node/chainstatemanager_args.cpp:60-61`; `src/(consensus)/fast_sync.h:30-32`; `docs/lotus/state.md:242-252` |
| E15 | A coin has 1 to 4 script branches, 1 to 6 paths, and an optional 32-byte state commitment. Scripts can constrain the spending transaction's outputs. A token id is the root of its mint scripts. | `src/(consensus)/output.h:18-19`; `docs/lotus/scripts.md:301-316`; `docs/lotus/tokens.md` |
| E16 | Four signature profiles: BIP340 Schnorr and ECDSA on secp256k1, ECDSA on P-256, Ed25519. P-256 takes a 32-byte digest and low-S signatures only; a WebAuthn assertion must be checked by the contract. | `docs/lotus/scripts.md:827-844` |
| E17 | Compiler 0.4.1 adds `view` functions: wallet-only, share helper formulas with methods, no consensus effect. | `tools/lotus-compiler/package.json:3`; `docs/lotus/lotus-language.md:772-802` |
| E18 | The pool is in the node, on by default when the node's server is on. It pays workers in the coinbase and holds no funds. Default operator fee 5%, paid to an address that defaults to the fund's key. | `src/node/mining_pool.h:54-56`; `docs/lotus/monetary.md` (Built-in pool fee) |
| E19 | Blocks target 120 seconds. Difficulty rule (ASERT) inherited from Bitcoin Cash. Avalanche finalization, staking rewards and block parking inherited from eCash; finalization needs a staking quorum. | `docs/lotus/blocks.md:151-193, 324-359` |
| E20 | The WebSocket peer engine is described by the node's document as part of "the shared eCash engine"; Lotus's part is that it is the only transport, the `p2p-lotus` framing, and the compression dictionary. | `doc/p2p-websocket.md:17-19, 114-150` |

## Ledger v0 (all claims open)

Framing
- C1. Lotus builds on other people's work: Bitcoin's proof of work and coin model, Bitcoin Cash's difficulty rule, eCash's Avalanche, the BLAKE3 hash. [E19]
- C2. Every item in this section was written for Lotus and is in the node today. [all]

Snowstorm
- C3. Between blocks, nodes compare the transactions they are holding with a sample of their peers, vote, and freeze the set they agree on as a batch. [E1, E2]
- C4. On mainnet a node polls 37 peers a round. [E1]
- C5. Miners build the next block on the frozen batches. [E2]
- C6. A frozen batch is agreement, not finality: a block is judged by the consensus rules alone. [E2]
- C7. Snowstorm runs only on a node that has at least that many peers to poll. [E1]

SnapBlock
- C8. A new block is announced as a SnapBlock: its 134-byte header and its block-reward transaction, and nothing else. [E3]
- C9. Peers rebuild the block from transactions they already hold, accept the rebuild only if it matches the header, and then validate it in full. [E4]
- C10. A typical announcement is about 250 to 400 bytes whatever the block's size. [E5]
- C11. A peer that cannot rebuild the block asks for it the ordinary way. [E4]
- C12. The announcement does not grow with the number of transactions in the block. [E3]
- C13. A block of any size is announced as fast as a small one, which is a large step for mining. [E3, owner's intent]

Transport
- C14. Lotus nodes accept peers only over web transports; a plain-TCP peer protocol is refused. [E6]
- C15. Every connection to a public peer is a WebSocket inside TLS. [E6]
- C16. The design is for running a node where the network is censored: on port 443 it looks like a browser talking to a website. [E7, E8]
- C17. A node can sit behind an ordinary web server. [E7]
- C18. That takes a domain name and port 443; out of the box a node listens on its own port. [E7]
- C19. This makes a node hard to find and hard to block. It does not make it invisible; where being found is dangerous, use Tor. [E8]

Browser
- C21. Because a node speaks web protocols, a web page can work with one directly, with no gateway: Vase mines against a node's pool and reads the chain from the node's index. [E9]
- C22. The page is not itself a peer on the network. [E9]

Cost
- C23. A script's cost is computed from its text before it runs, with loops at their limit and branches at their dearer arm. [E10]
- C24. A wallet knows the fee before it signs, and a node knows the cost before it reads a coin. [E10, E11]
- C25. A standard payment costs 830 cost units. [E10]

Fees
- C26. Consensus sets a minimum fee for every transaction, in proportion to its cost. [E11]
- C27. The minimum follows the block reward instead of a fixed constant. [E11]
- C28. It rises steeply only as a block fills. [E11]
- C29. Half of every fee is burned, so a miner that pads its own blocks pays for them. [E12]

Expiry
- C30. Every coin has an expiry set when it is created: at least one year, longer the more fee was paid, at most about eighty years. [E13]
- C31. The owner can spend the coin at any time, before or after expiry. [E13]
- C32. After expiry anyone may spend it. [E13]
- C33. Nothing removes a coin automatically. [E13]
- C34. The purpose is to bound the set of coins every node must store. [E13]

Joining
- C35. Every block header commits to the whole set of unspent coins and to every earlier block. [E14]
- C36. A new node downloads the current coins, checks them against a header, starts validating new blocks, and then checks history backwards. [E14]

Coins and tokens
- C37. A coin holds one to four script branches, one to six spending paths, and an optional commitment to its own state. [E15]
- C38. A script can dictate the outputs of the transaction that spends it. [E15]
- C39. A token is named by the root of the scripts allowed to mint it, and consensus conserves its amounts. [E15]

Signatures
- C40. Scripts verify four signature schemes: Schnorr and ECDSA on Bitcoin's curve, ECDSA on P-256, and Ed25519. [E16]
- C41. P-256 is the curve inside passkeys and phone secure hardware, so a contract can answer to a key that never leaves the device. [E16]

Views
- C42. The contract language has view functions: they run only in the wallet, share their formulas with the enforced methods, and change nothing a node enforces. [E17]

Pool
- C43. Every node is a mining pool: it hands out work, counts shares, pays workers in the block-reward transaction of each block it finds, and holds no funds. [E18]
- C44. The operator's cut is 5% unless changed. [E18]

Corrections to the live page
- C45. Snowstorm gives agreement between blocks; finality comes from Avalanche once stakers reach quorum. (Replaces "sub-second Snowstorm finality".) [E2, E19]
- C46. Blocks arrive about every two minutes. [E19]
- C47. The fee rule is C26 to C29. (Replaces "parabolic" pricing.)
- C48. The coin model is C37. (Replaces "1–16 script branches".)
- C49. Expiry is C31 to C33. (Replaces dust "swept from the set".)

Home page
- C50. One line on the home page states C8 and C9.

## Iteration 1

Scope: all claims.

### Findings

Each: id, claim, severity, evidence class, smallest fix.

Anchor
- F1. C13, severity 7, argument. The intent wants SnapBlock advertised as an advance in mining; the ledger offers one vague clause. Fix: state the consequence the evidence supports (see F21) and give SnapBlock the section's heaviest weight.
- F2. C19, severity 6, argument. The intent says "undetectably"; E8 forbids the word. The purpose statement (C16) should still lead, and the limit should be one clause of plain fact, not a retreat. Fix: keep the purpose first; keep one honest limit.
- F3. Ledger, severity 6, argument. Forty-odd claims in twelve groups is close to the feature dump the intent forbids. Fix: delete claims that carry no reader consequence.

Adversary
- F4. C2, severity 8, counterexample. "Written for Lotus" is false of the index Vase reads (E9, inherited), of the WebSocket engine (E20, shared), of the compact-block fallback, and of the signature schemes themselves. Fix: drop the universal; say per item what is new.
- F5. C3, C5, C7, severity 8, counterexample. With fewer than 37 pollable peers no round opens (E1), so on a small network nodes do not "agree before the block". Fix: keep C7 and make it plain.
- F6. C10, severity 7, counterexample. A block mined by the built-in pool pays each worker in the reward transaction, about 45 bytes each, up to 10,000 bytes (E5), so "250 to 400 bytes" is false of pool blocks, and the pool is on by default. Fix: bound it: a few hundred bytes for a block with a handful of payouts, never more than about ten kilobytes.
- F7. C13, severity 6, argument. "Announced as fast" implies a propagation time nobody has measured (E5). Fix: claim size, not speed.
- F8. C16, severity 8, counterexample. "A browser talking to a website" is false: the TLS fingerprint is not a browser's (E8), and the default port and bare-IP dials look nothing like it (E7). Fix: "an ordinary encrypted web connection to that domain", conditional on the domain and port 443.
- F9. C24, severity 5, counterexample. The wallet knows the cost before signing; the fee is whatever the transaction states. The minimum fee at inclusion depends on how full the block is (E11). Fix: "knows the cost".
- F10. C29, severity 4, counterexample. Token burns burn in full (E12). Fix: "at least half".
- F11. C30, severity 5, counterexample. The year is 262,980 blocks, a year only at two-minute blocks (E13). Fix: "about a year".
- F12. C41, severity 6, counterexample. Low-S only, and the contract must check a passkey's assertion itself (E16). "Never leaves the device" describes the hardware, not Lotus. Fix: claim only that a contract can check signatures from keys on that curve.
- F13. C45, severity 7, counterexample. No staking quorum exists at launch (E19). Fix: keep it conditional; never state finality as present.

Minimalist
- F14. C25, severity 3, preference. 830 units means nothing to the reader. Fix: delete.
- F15. C12, severity 3, argument. Duplicates C10 and C13. Fix: delete.
- F16. C33, severity 3, argument. Fold into C32. Fix: delete as a separate claim.
- F17. C17, severity 3, argument. Fold into C18. Fix: delete as a separate claim.
- F18. C28, severity 2, preference. Keep "steeply", no exponent.
- F19. C47, C48, C49, severity 2, argument. Pointers, not claims. Fix: delete; K2 tracks them.

Node implementer
- F20. C14, severity 5, counterexample. "Web transports" plural implies WebTransport, which the node's own document calls experimental with its acceptance gate not passed. Fix: say WebSocket only, in plain words.
- F21. C8, C12, severity 6, argument. The real difference from a compact block is concrete and true: a compact block sends a short identifier for every transaction; a SnapBlock sends none, because the set was agreed before the block was found (E3). Fix: add this comparison; it replaces C12.
- F22. C9, severity 4, argument. The rebuild also works from the node's own waiting transactions when no batch is frozen (E4). No change needed if C9 says "transactions they already hold".
- F23. C5, severity 4, counterexample. Templates build on frozen batches only while Snowstorm runs (E2). Covered if C7 stays.

Miner and pool operator
- F24. C43, severity 6, counterexample. "Every node is a mining pool" is false of a node with its server off or the pool switched off (E18). Fix: "the pool is built into the node and on by default".
- F25. C44, severity 7, argument. A miner would act on where the 5% goes: by default to the fund's address (E18). Fix: say so.
- F26. C13, severity 6, argument. A miner reads "advance in mining" as lower orphan risk. Nothing measured supports a number (E5). Fix: state the mechanism's consequence only (same as F7).

Censorship-circumvention practitioner
- F27. C19, severity 9, counterexample. "Hard to find" is false of any node that advertises itself: its domain is gossiped to every peer, so a censor who runs a node collects the list (E8). A hidden endpoint cannot be advertised. Fix: delete "hard to find"; claim only what a watcher on the wire sees, and name the gap.
- F28. C19, severity 8, argument. A reader may stake personal safety on this. E8 says not audited. Fix: say it is unaudited and is not a safety guarantee, in one sentence.
- F29. C16, severity 5, argument. Traffic timing is unshaped (E8). Covered by F27's fix if the limit names fingerprinting.

Sceptical Bitcoin-literate reader
- F30. C8 to C13, severity 7, argument. "This is just compact blocks." The text must say what is different (same fix as F21).
- F31. C32, severity 8, argument. "Anyone can take my coins after a year" is the line a critic quotes. The text must give the reason and the remedy: spending or moving a coin gives it a new expiry, and a larger fee buys a longer one (E13). Fix: add the remedy.
- F32. C1, severity 4, argument. Tokens and coin-set commitments have prior art too. Covered by F4's fix.

Plain-language reader
- F33. Many claims, severity 7, argument (K7). Jargon: coinbase, TLS, WebSocket, consensus, header, commitment, script branch, Schnorr, ECDSA, P-256, Ed25519, quorum. Fix: everyday words in the ledger wording; technical names live on the linked spec pages.
- F34. C40, severity 5, argument. Four scheme names are a wall. Fix: "four kinds of digital signature, among them the kind used by passkeys and phone security chips".
- F35. C37, severity 5, argument. "One to four branches, one to six paths" means nothing. Fix: "up to four separate rules, combined in up to six ways".

### Revisions

Both revisers returned a full ledger. Summary of each, by claim (K = keep, C = change, D = delete, A = add):

| Claim | Reviser A (Opus-class) | Reviser B (Sonnet-class) | Consensus |
| --- | --- | --- | --- |
| C1 | C: lists the index and the connection engine as eCash's | C: same | applied |
| C2 | D | D | applied |
| C3 | K | K | kept |
| C4 | D (number moves into C7) | K | disputed, kept |
| C5 | C: "while Snowstorm runs" | K | disputed, kept |
| C6 | C: plain words; adds "a block may leave it out" | C: plain words | common part applied |
| C7 | C: at least 37 peers (15 on testnet), else no vote | C: at least that many, else no vote | common part applied |
| C8 | C: header plus the transaction that pays the miner | C: same | applied |
| new C8a | A: compact block sends a 6-byte tag per transaction, SnapBlock none | A: "a short code" per transaction, SnapBlock none | applied ("short code") |
| C9 | K | K | kept |
| C10 | C: a few hundred bytes for a handful of payouts; cap about ten kilobytes | C: about 240 bytes with one payout, about 370 with four; cap about ten kilobytes | common part applied (A's weaker form); exact figures disputed |
| C11 | K | K | kept |
| C12 | D | D | applied |
| C13 | C: size, not speed | C: size, not speed | applied |
| C14 | C: names WebSocket and explains it | C: "web connections" | common part applied; the name disputed |
| C15 | C | C | applied |
| C16 | C | C | applied |
| C17 | D | D | applied |
| C18 | C: adds the self-made certificate | C | common part applied |
| C19 | C | C | applied |
| C21 | C: plain words | K | disputed, kept |
| C22 | K | K | kept |
| C23 | C: plain words | K | disputed, kept |
| C24 | C | C | applied |
| C25 | D | D | applied |
| C26 | C | C | applied |
| C27, C28 | K | K | kept |
| C29 | C | C | applied |
| C30 | C | C | applied |
| C31 | K | K | kept |
| C32 | C: remedy folded in | C, with the remedy as a new claim | applied (remedy as C32a) |
| C33 | D | D | applied |
| C34 | K | K | kept |
| C35 | C | C | applied |
| C36 | K | K | kept |
| C37 | C: "six ways to unlock them" | C: "combined in up to six ways" | common part applied ("up to six ways to spend it") |
| C38 | C: plain words | K | disputed, kept |
| C39 | C | C | applied |
| C40 | C | C | applied |
| C41 | D | D | applied |
| C42 | C: plain words | D | disputed, kept as it was |
| C43, C44, C45 | C | C | applied |
| C46 | K | K | kept |
| C47 to C49 | D | D | applied |
| C50 | K | K | kept |

Findings declined by both: F18 and F22 (no edit needed). Reviser A declined part of F2 (the limit in C19 stays longer than one clause, because F27 and F28 are counterexamples and outrank F2's argument); reviser B's C19 is the same length, so the two agree in effect.

Open concerns raised: reviser A on C16 (may still promise too much unless C19 sits beside it), C39 (conservation not in the evidence table) and C34 (purpose not in the evidence table); reviser B on C32a (check that a moved coin is a new coin with its own expiry) and on BLAKE3 not being in the table.

### Error estimate, decision, locks

- Claims changed by at least one reviser: 39. Claims where they disagreed on whether to change or on the direction: 6 (C4, C5, C21, C23, C38, C42). Three more agreed on direction and differed in detail (C10, C14, C37). Disagreement: 6 of 39 (15%), or 9 of 39 (23%) counting the details. Both are inside the tolerance of one third.
- Decision: step accepted. Ledger v1 below.
- Severity 8 and above: F4, F5, F8, F27, F28, F31 all answered by applied consensus changes.
- Locks: none yet (first iteration).
- Evidence added after the open concerns were checked: E21, E22.

| Tag | Fact | Source |
| --- | --- | --- |
| E21 | Token units "are conserved per token ID, and are created only by a mint input that runs one of those scripts". Outputs of a token may total less than inputs (the difference is burned), never more without a mint. | `docs/lotus/tokens.md:3, 62-71` |
| E22 | A coin's expiry is "set when the coin is created and never changed afterwards". A spend creates new coins, each with its own expiry. "No block removes coins on its own"; an expired coin stays in the coin set until a transaction spends it. The specification's expiry section states no purpose for expiry. | `docs/lotus/monetary.md:281-309` |

## Ledger v1

Framing
- C1. Lotus builds on other people's work: Bitcoin's proof of work and coin model, Bitcoin Cash's difficulty rule, and from eCash the Avalanche voting, the chain index and the engine behind its web connections. It also uses the BLAKE3 hash. [E19, E9, E20]

Snowstorm
- C3. Between blocks, nodes compare the transactions they are holding with a sample of their peers, vote, and freeze the set they agree on as a batch. [E1, E2]
- C4. On mainnet a node polls 37 peers a round. [E1]
- C5. Miners build the next block on the frozen batches. [E2]
- C6. A frozen batch is agreement, not finality: a block is judged by the network's ordinary block rules alone. [E2]
- C7. Snowstorm runs only on a node connected to at least that many peers; with fewer, no vote opens and nothing is frozen. [E1]

SnapBlock
- C8. A new block is announced as a SnapBlock: its 134-byte header and the transaction that pays out the block reward, and nothing else. [E3]
- C8a. A compact block, the usual way of announcing a block, sends a short code for every transaction in it; a SnapBlock sends none. [E3]
- C9. Peers rebuild the block from transactions they already hold, accept the rebuild only if it matches the header, and then validate it in full. [E4]
- C10. A block whose reward has a handful of payouts is announced in a few hundred bytes; no announcement can pass about ten kilobytes. [E5]
- C11. A peer that cannot rebuild the block asks for it the ordinary way. [E4]
- C13. However many transactions a block holds, its announcement does not grow; that is SnapBlock's advance for mined coins. [E3, E5, owner's intent]

Transport
- C14. Lotus nodes connect to each other only over web connections, the kind web pages use; the older plain connection is refused. [E6]
- C15. Every connection to a public peer is encrypted the way secure websites are. [E6]
- C16. The design is for running a node where the internet is censored: behind a web server on a domain and port 443, its connections look like ordinary encrypted web traffic to that domain. [E7, E8]
- C18. That takes a domain name, port 443 and an ordinary web server in front of the node; out of the box a node listens on its own port. [E7]
- C19. It does not make a node invisible: its connection details differ from a browser's, its timing is not disguised, and a node that advertises its domain hands it to every peer. It has not been independently audited and is no guarantee of safety; where being found is dangerous, use Tor, which the node's guide covers. [E8]

Browser
- C21. Because a node speaks web protocols, a web page can work with one directly, with no gateway: Vase mines against a node's pool and reads the chain from the node's index. [E9]
- C22. The page is not itself a peer on the network. [E9]

Cost
- C23. A script's cost is computed from its text before it runs, with loops at their limit and branches at their dearer arm. [E10]
- C24. A wallet knows a payment's cost before it signs, and a node knows the cost before it reads a coin. [E10]

Fees
- C26. The network's rules set a minimum fee for every transaction, in proportion to its cost. [E11]
- C27. The minimum follows the block reward instead of a fixed constant. [E11]
- C28. It rises steeply only as a block fills. [E11]
- C29. At least half of every block's fees is burned, so a miner that pads its own blocks pays for them. [E12]

Expiry
- C30. Every coin gets an expiry when it is created: about a year at least, longer the more fee was paid, at most about eighty years. [E13]
- C31. The owner can spend the coin at any time, before or after expiry. [E13]
- C32. After expiry anyone may spend the coin and keep its value; nothing removes it automatically. [E13]
- C32a. Spending or moving a coin gives the new coin a fresh expiry, and a larger fee buys a longer one. [E13, E22]
- C34. The purpose is to bound the set of coins every node must store. [E13]

Joining
- C35. Every block's header carries a fingerprint of all unspent coins and of every earlier block. [E14]
- C36. A new node downloads the current coins, checks them against a header, starts validating new blocks, and then checks history backwards. [E14]

Coins and tokens
- C37. A coin can carry up to four separate sets of spending rules, up to six ways to spend it, and an optional record of its own state. [E15]
- C38. A script can dictate the outputs of the transaction that spends it. [E15]
- C39. A token is identified by the rules allowed to create it, and the network's rules keep its amounts conserved. [E15, E21]

Signatures
- C40. A coin's rules can check four kinds of digital signature, among them the kind used by passkeys and phone security chips. [E16]

Views
- C42. The contract language has view functions: they run only in the wallet, share their formulas with the enforced methods, and change nothing a node enforces. [E17]

Pool
- C43. A mining pool is built into the node and is on by default when the node's server is on: it hands out work, counts shares, pays miners in the block-reward transaction of each block it finds, and holds no funds. [E18]
- C44. The operator's cut is 5% unless changed, and by default it goes to the fund's address. [E18]

Corrections to the live page
- C45. Snowstorm gives agreement between blocks, not finality; finality comes from Avalanche voting, and only once enough stakers take part. (Replaces "sub-second Snowstorm finality".) [E2, E19]
- C46. Blocks arrive about every two minutes. [E19]

Home page
- C50. One line on the home page states C8 and C9.

## Iteration 2

Scope: all claims of ledger v1.

### Findings

Anchor
- G1. C42, severity 4, argument. The intent is "all that nice stuff"; views are part of it. Against deletion unless the plain-language cost is too high (see G9).
- G2. C13, severity 3, argument. The intent's phrase is "advancement in mined coins"; the claim now carries it. No change needed.

Adversary
- G3. C5, severity 5, counterexample. "Miners build the next block on the frozen batches" is unconditional; templates do so only while Snowstorm runs (E2), and C7 says it may not run. Fix: "While Snowstorm runs, miners build the next block on the frozen batches."
- G4. C34, severity 6, counterexample. E22: the specification states no purpose for expiry, and nothing removes a coin, so expiry by itself bounds nothing. Fix: replace the purpose with what the rule does: a coin nobody spends is a record every node keeps, and after expiry anyone can clear it by spending it. Or delete.
- G5. C39, severity 4, counterexample. "Conserved" is not exact: a token's amounts can shrink by burning (E21). Fix: "only those rules can create it".
- G6. C16, severity 7, argument. "Look like ordinary encrypted web traffic" is honest only to someone watching the connection from outside, and only read together with C19. Fix: say "to someone watching the connection"; C19 must stay adjacent in every rendering.

Minimalist
- G7. C4, severity 3, argument. C7 says "that many" and depends on C4. Fix: put the number in C7 and delete C4.
- G8. C22, severity 3, argument. Could fold into C21. Fix: fold.
- G9. C42, severity 5, argument. Views give this page's reader no consequence, and the claim needs three terms of art. Fix: delete; the language page carries it.
- G10. C46, severity 2. Needed by the corrections; keep.

Node implementer
- G11. C10, severity 4, argument. E5 supports exact figures: 241 bytes with one payout, 372 with four. "A few hundred" is true and vaguer. Fix optional: "about 240 bytes with one payout".
- G12. C8a, severity 3, argument. "The usual way" is true of Bitcoin-family nodes; say "the Bitcoin way".

Miner and pool operator
- G13. C43, severity 3, argument. "When the node's server is on" is accurate (E18). No change.
- G14. C13, severity 5, argument. A miner still asks "so what". The true consequence is bounded: the announcement a miner must push to peers is the same small size for a full block as for an empty one. No orphan-rate claim is supported. Fix: none beyond keeping size language.

Censorship-circumvention practitioner
- G15. C19, severity 5, argument. "Use Tor, which the node's guide covers": E8 says recipes are provided for Xray and Tor. Accurate. No change.
- G16. C18, severity 4, counterexample. Out of the box the node also presents a self-made certificate and dials bare addresses without a server name (E7), so a default node does not blend in at all. Fix: say that a default node does not blend in.

Sceptical Bitcoin-literate reader
- G17. C29, severity 3. Fine.
- G18. C32, C32a, severity 5, argument. Reads honestly now. The critic's remaining question is "what must I do": spend or move the coin before it expires. C32a answers it. No change.

Plain-language reader (K7)
- G19. C21, severity 5, argument. "Gateway" and "speaks web protocols" are jargon. Fix: "with nothing in between".
- G20. C23, severity 5, argument. "Script", "branches at their dearer arm". Fix: "the cost of a coin's spending rules is worked out from the rules as written, before they run; loops are charged at their limit and either-or choices at the dearer side".
- G21. C38, severity 5, argument. "Dictate the outputs". Fix: "a coin's rules can limit where the transaction that spends it sends the money".
- G22. C45, severity 4, argument. "Stakers" is unexplained. Fix: "people who stake coins to vote", or explain once.
- G23. C1, severity 3, argument. "The engine behind its web connections" is vague but true (E20). Acceptable.

### Revisions

| Claim | Reviser A (Opus-class) | Reviser B (Sonnet-class) | Consensus |
| --- | --- | --- | --- |
| C4 | D (number moves into C7) | D | applied |
| C5 | C: "While Snowstorm runs, ..." | C: identical | applied |
| C7 | C: at least 37 peers (15 on the test network) | C: at least 37 peers | common part applied |
| C8a | K (declines G12: "the Bitcoin way" is not in the evidence) | C: "the way Bitcoin announces blocks" | disputed, kept |
| C16 | C: "to someone watching them" | C: "to someone watching the connection" | applied |
| C18 | C: own port and self-made certificate, does not blend in | C: same | applied |
| C21 | C: plain words, C22 folded in, opening clause dropped | C: plain words, C22 folded in, opening kept as "because a node uses web connections" | common part applied; the opening clause is dropped because only one reviser kept it and reviser A showed it misattributes the cause (E9: browser access comes from the node's web server) |
| C22 | D | D | applied |
| C23 | C | C: same | applied |
| C34 | D: no purpose is in the evidence; "anyone can clear it" is also false, since spending an expired coin makes a new coin | C: "a coin nobody spends is a record every node keeps; after expiry anyone can clear it by spending it" | both remove the purpose statement, so it is removed; the replacement is disputed and not applied (reviser A's objection is a counterexample) |
| C38 | C | C: identical | applied |
| C39 | C | C: identical | applied |
| C42 | C: plain words | D | disputed a second time, kept as it was |
| C45 | C: "people who put up coins to vote" | C: "people who stake coins to vote" | applied |
| all others | K | K | kept |

Declined by both: G11 (exact byte figures; the weaker form stays). Findings G2, G10, G13, G14, G15, G17, G18, G23 asked for no change.

Open concerns raised: no reason for expiry remains on the page, and only the author can supply one (A); "header" is unexplained (A); C7 hides that only peers the node dialed itself count (A); C8a's "Bitcoin" attribution has no evidence row (B); C16 is safe only beside C19 (both).

### Error estimate, decision, locks

- Claims changed by at least one reviser: 14. Disagreed: 2 (C8a, C42), plus the replacement text for C34. Disagreement 2 of 14 (14%), or 3 of 14 (21%). Inside the tolerance.
- Decision: step accepted. Ledger v2 below.
- No finding of severity 8 or above was raised this iteration.
- Locks: none. A claim locks when it is unchanged across two accepted iterations; the claims untouched in both iterations so far (C3, C9, C11, C27, C28, C31, C36, C46, C50) lock now.
- Rendering rule recorded from both revisers: C19 sits directly beside C16 wherever C16 appears.

## Ledger v2

Locked: C3, C9, C11, C27, C28, C31, C36, C46, C50.

Framing
- C1. Lotus builds on other people's work: Bitcoin's proof of work and coin model, Bitcoin Cash's difficulty rule, and from eCash the Avalanche voting, the chain index and the engine behind its web connections. It also uses the BLAKE3 hash. [E19, E9, E20]

Snowstorm
- C3 (locked). Between blocks, nodes compare the transactions they are holding with a sample of their peers, vote, and freeze the set they agree on as a batch. [E1, E2]
- C5. While Snowstorm runs, miners build the next block on the frozen batches. [E2]
- C6. A frozen batch is agreement, not finality: a block is judged by the network's ordinary block rules alone. [E2]
- C7. Snowstorm runs only on a node that can poll at least 37 peers; with fewer, no vote opens and nothing is frozen. [E1]

SnapBlock
- C8. A new block is announced as a SnapBlock: its 134-byte header and the transaction that pays out the block reward, and nothing else. [E3]
- C8a. A compact block, the usual way of announcing a block, sends a short code for every transaction in it; a SnapBlock sends none. [E3]
- C9 (locked). Peers rebuild the block from transactions they already hold, accept the rebuild only if it matches the header, and then validate it in full. [E4]
- C10. A block whose reward has a handful of payouts is announced in a few hundred bytes; no announcement can pass about ten kilobytes. [E5]
- C11 (locked). A peer that cannot rebuild the block asks for it the ordinary way. [E4]
- C13. However many transactions a block holds, its announcement does not grow; that is SnapBlock's advance for mined coins. [E3, E5, owner's intent]

Transport
- C14. Lotus nodes connect to each other only over web connections, the kind web pages use; the older plain connection is refused. [E6]
- C15. Every connection to a public peer is encrypted the way secure websites are. [E6]
- C16. The design is for running a node where the internet is censored: behind a web server on a domain and port 443, its connections look, to someone watching them, like ordinary encrypted web traffic to that domain. [E7, E8]
- C18. That takes a domain name, port 443 and an ordinary web server in front of the node. Out of the box a node uses its own port and a self-made security certificate, so it does not blend in. [E7]
- C19. It does not make a node invisible: its connection details differ from a browser's, its timing is not disguised, and a node that advertises its domain hands it to every peer. It has not been independently audited and is no guarantee of safety; where being found is dangerous, use Tor, which the node's guide covers. [E8]

Browser
- C21. A web page can work with a node directly, with nothing in between: Vase mines against a node's built-in pool and reads the chain from the node's index. The page is not itself a peer on the network. [E9]

Cost
- C23. The cost of a coin's spending rules is worked out from the rules as written, before they run; loops are charged at their limit and either-or choices at the dearer side. [E10]
- C24. A wallet knows a payment's cost before it signs, and a node knows the cost before it reads a coin. [E10]

Fees
- C26. The network's rules set a minimum fee for every transaction, in proportion to its cost. [E11]
- C27 (locked). The minimum follows the block reward instead of a fixed constant. [E11]
- C28 (locked). It rises steeply only as a block fills. [E11]
- C29. At least half of every block's fees is burned, so a miner that pads its own blocks pays for them. [E12]

Expiry
- C30. Every coin gets an expiry when it is created: about a year at least, longer the more fee was paid, at most about eighty years. [E13]
- C31 (locked). The owner can spend the coin at any time, before or after expiry. [E13]
- C32. After expiry anyone may spend the coin and keep its value; nothing removes it automatically. [E13]
- C32a. Spending or moving a coin gives the new coin a fresh expiry, and a larger fee buys a longer one. [E13, E22]

Joining
- C35. Every block's header carries a fingerprint of all unspent coins and of every earlier block. [E14]
- C36 (locked). A new node downloads the current coins, checks them against a header, starts validating new blocks, and then checks history backwards. [E14]

Coins and tokens
- C37. A coin can carry up to four separate sets of spending rules, up to six ways to spend it, and an optional record of its own state. [E15]
- C38. A coin's rules can limit where the transaction that spends it sends the money. [E15]
- C39. A token is identified by the rules allowed to create it, and only those rules can create more of it. [E15, E21]

Signatures
- C40. A coin's rules can check four kinds of digital signature, among them the kind used by passkeys and phone security chips. [E16]

Views
- C42. The contract language has view functions: they run only in the wallet, share their formulas with the enforced methods, and change nothing a node enforces. [E17]

Pool
- C43. A mining pool is built into the node and is on by default when the node's server is on: it hands out work, counts shares, pays miners in the block-reward transaction of each block it finds, and holds no funds. [E18]
- C44. The operator's cut is 5% unless changed, and by default it goes to the fund's address. [E18]

Corrections to the live page
- C45. Snowstorm gives agreement between blocks, not finality; finality comes from Avalanche voting, and only once enough people who stake coins to vote take part. (Replaces "sub-second Snowstorm finality".) [E2, E19]
- C46 (locked). Blocks arrive about every two minutes. [E19]

Home page
- C50 (locked). One line on the home page states C8 and C9.

## Iteration 3

Scope: unlocked claims of ledger v2.

### Findings

Anchor
- H1. Expiry group, severity 5, argument. With the purpose gone the page says what expiry does and how to avoid it, and gives no reason. The evidence states none, so no ledger claim can supply one. Fix: none in the ledger; record for the author.

Adversary
- H2. C7, severity 4, counterexample. E1 counts only peers the node itself connected out to; "can poll" hides that a node with many incoming peers and few outgoing ones does not vote. Fix: "at least 37 peers it has connected to itself".
- H3. C42, severity 5, argument. The wording has now been disputed twice (reword against delete) and still breaks K7 as it stands: "view functions", "enforced methods". It cannot stay as written. Fix: either reviser A's plain wording ("Contracts can include helper calculations that run only in the wallet, use the same formulas as the contract's rules, and change nothing the network checks") or deletion.

Minimalist
- H4. C24, C23, severity 2. Could merge; no change needed.
- H5. C15, severity 2. Could fold into C14; no change needed.

Node implementer
- H6. C8a, severity 3, argument. "The usual way of announcing a block" has no evidence row. It is consistent with C11, where the same compact block is "the ordinary way" a peer falls back to (E4). No change needed, or say "the older way".
- H7. C21, severity 3. Accurate against E9. No change.

Miner and pool operator
- H8. C10, C13, C43, C44. No new finding.

Censorship-circumvention practitioner
- H9. C16, C18, C19. Read together they are accurate against E7 and E8. No new finding.

Sceptical Bitcoin-literate reader
- H10. C32, C32a. No new finding beyond H1.

Plain-language reader (K7)
- H11. C8, C35, severity 4, argument. "Header" is never explained. Fix: explain it once, in C8: "its 134-byte header (the block's short summary)".
- H12. C1, severity 3, argument. "Proof of work" and "difficulty rule" are terms of art, used here only to name what was inherited. Acceptable in an acknowledgement; no change needed.

### Revisions

| Claim | Reviser A (Opus-class) | Reviser B (Sonnet-class) | Consensus |
| --- | --- | --- | --- |
| C7 | C: "On the main network, Snowstorm runs only on a node that has itself connected out to at least 37 peers; ..." | C: "Snowstorm runs only on a node that has itself connected out to at least 37 peers; ..." | common part applied; "on the main network" was added by one reviser only and is carried to iteration 4 as a finding |
| C8 | C: header explained as "the block's short summary" | C: identical | applied |
| C42 | C: plain wording, kept | C: identical plain wording, kept | applied; the two-round dispute over C42 is settled |
| all others | K | K | kept |

Both declined H6 (C8a stays "the usual way"). Both recorded H1 for the author: the page gives no reason for coin expiry and the evidence states none.

### Error estimate, decision, locks

- Claims changed by at least one reviser: 3. Disagreement on direction: 0. One difference of detail (C7).
- Decision: step accepted. Ledger v3 is ledger v2 with these three claims replaced:
  - C7. Snowstorm runs only on a node that has itself connected out to at least 37 peers; with fewer, no vote opens and nothing is frozen. [E1]
  - C8. A new block is announced as a SnapBlock: its 134-byte header (the block's short summary) and the transaction that pays out the block reward, and nothing else. [E3]
  - C42. Contracts can include helper calculations that run only in the wallet, use the same formulas as the contract's rules, and change nothing the network checks. [E17]
- Newly locked (unchanged across iterations 2 and 3): C1, C6, C10, C13, C14, C15, C19, C24, C26, C29, C30, C32, C32a, C35, C37, C40, C43, C44. Still open: C5, C7, C8, C8a, C16, C18, C21, C23, C38, C39, C42, C45.
- Rendering rules so far: C19 sits directly beside C16 and C18; C8 comes before any other claim that says "header".

## Iteration 4

Scope: open claims of ledger v3 (C5, C7, C8, C8a, C16, C18, C21, C23, C38, C39, C42, C45).

### Findings

Adversary
- I1. C7, severity 5, counterexample. "At least 37 peers" is false of the test network, where the sample is 15 (E1), and the test network is the one running today. Fix: "On the main network, ..." or drop the number's universality some other way.

Anchor, minimalist, node implementer, miner and pool operator, censorship-circumvention practitioner, sceptical Bitcoin-literate reader, plain-language reader
- Each perspective was run again over the open claims. None produced a new finding against C5, C8, C8a, C16, C18, C21, C23, C38, C39, C42 or C45. The standing author item (no stated reason for expiry) is unchanged and is not a ledger defect.

### Revisions

| Claim | Reviser A (Opus-class) | Reviser B (Sonnet-class) | Consensus |
| --- | --- | --- | --- |
| C7 | C: "... at least 37 peers on the main network (15 on the test network); ..." | C: "... enough peers to poll a full sample: 37 on the main network, 15 on the test network. ..." | applied (both name both networks) |
| all others | K | K | kept |

Reviser A checked the other open claims against the evidence and found no defect. Open concerns: "finality" in C45 has no plain gloss, and a gloss would need evidence (A); C5 is true of the blocks a node prepares, not of every miner, and relies on C6 sitting nearby (A); C8a's "the usual way" has no evidence row (both); "connected out" and "fingerprint" may be opaque (B).

### Error estimate, decision, locks

- Claims changed: 1. Disagreement: 0.
- Decision: step accepted. Ledger v4 is ledger v3 with:
  - C7. Snowstorm runs only on a node that has itself connected out to at least 37 peers on the main network (15 on the test network); with fewer, no vote opens and nothing is frozen. [E1]
- Newly locked (unchanged across iterations 3 and 4): C5, C8a, C16, C18, C21, C23, C38, C39, C45. Still open: C7, C8, C42.
- Evidence added while checking reviser A's concern about C5:

| Tag | Fact | Source |
| --- | --- | --- |
| E23 | The node's block assembler, which builds every block template the node hands out (to the built-in pool and to outside mining software alike), builds on the frozen batches while Snowstorm runs. A miner running other software is not bound to do so; C6 already says a block is judged by the block rules alone. | `src/node/miner.cpp:257-263, 550-640` |

- Rendering rule added: C5 sits beside C6.

## Iteration 5

Scope: open claims C7, C8, C42, and a last check of the whole ledger against K1 to K7.

### Findings

- J1. C5, severity 3, argument (from reviser A's concern). E23 shows the claim is true of every template a Lotus node hands out, and C6 covers miners who do otherwise. No change needed.
- J2. C45, severity 3, argument. "Finality" has no plain gloss. E19 supports only that Avalanche finalization exists and needs a staking quorum; a gloss such as "can no longer be replaced" is not in the evidence. No change; the rendering may say "final settlement".
- J3. C8a, severity 3, argument. Declined twice by both revisers in different rounds; consistent with C11 and E4. No change.
- No perspective produced a finding against C7, C8 or C42 as they now stand.

### Revisions

| Claim | Reviser A (Opus-class) | Reviser B (Sonnet-class) | Consensus |
| --- | --- | --- | --- |
| C42 | C: "... can share formulas with the contract's rules ..." (E17 says a view may share a helper, not that it must) | K | disputed, kept |
| C7, C8 | K | K | kept |

Both agreed with J1, J2 and J3 (no change). Open concerns on locked claims: C1 has no evidence row for BLAKE3 or for Bitcoin's proof of work and coin model (both, severity 3 to 4); C13 read alone overstates, and C10 beside it bounds it (B, severity 3); C40's passkey link rests on outside knowledge (B, severity 2); C16 is safe only beside C19 (A, severity 5); the evidence did not show whether a default node makes enough outgoing connections to vote (A, severity 4).

### Error estimate, decision, locks

- Claims changed by at least one reviser: 1. Disagreement: 1 of 1, which is outside the tolerance, so nothing is applied on this step. The consensus step changes no claim.
- The run does not stop here: reviser A's objection to C42 is a counterexample, checked and confirmed below (E25), so it goes to iteration 6 as a finding.
- Locked: C7 and C8 (unchanged across iterations 4 and 5). Open: C42.
- Evidence added while checking the open concerns:

| Tag | Fact | Source |
| --- | --- | --- |
| E24 | With Snowstorm on (the default), the node raises its target of outgoing connections so that it can fill a sample; without Snowstorm the limit is 16. | `src/init.cpp:4074-4102`; `src/net.h:83` |
| E25 | A view shares a formula with a method only when both are written to call the same helper function ("Put any formula a view shares with a method in a top-level `function`"). Nothing forces a view to use a method's formula. | `docs/lotus/lotus-language.md:770-797` |
| E26 | BLAKE3 is a hash function published in 2020 by O'Connor, Aumasson, Neves and Wilcox-O'Hearn; the live page already cites the paper. Proof of work and the unspent-coin model are Bitcoin's (Nakamoto, 2008). General knowledge, not node evidence. | `web/lotus-net/app/pages/why-lotus.vue` (card 3 citations) |

## Iteration 6

Scope: C42.

### Findings

- K1. C42, severity 5, counterexample. "Use the same formulas as the contract's rules" is false in general: E25 shows a view shares a formula only when it is written to call the same helper. Fix: "can share formulas with the contract's rules".

### Revisions

Both revisers changed C42 to the same wording: "Contracts can include helper calculations that run only in the wallet, can share formulas with the contract's rules, and change nothing the network checks." [E17, E25]. Neither declined K1. Open concerns, severity 2 to 3: the claim gives a consumer reader little consequence (both), and "helper calculations" is a loose gloss for view functions (B).

### Error estimate, decision, locks

- Claims changed: 1. Disagreement: 0. Step accepted. Ledger v5 is ledger v4 with C42 as above. C42 stays open; every other claim is locked.

## Iteration 7

Scope: C42, and a last check of the whole of ledger v5 against K1 to K7.

### Findings

- No perspective produced a finding against C42 as it now stands. Earlier concerns about locked claims (C1's evidence, now E26; C13 beside C10; C16 beside C19; C7's outgoing connections, now E24) are answered by evidence rows or rendering rules and need no ledger change.

### Revisions

Both revisers kept C42 and found no claim of ledger v5 false of the evidence. Both confirmed that K2 to K5 are each carried by a content claim (K2: C45, C37, C26 to C28, C32; K3: C32; K4: C16, C18, C19; K5: C8, C10, C13).

### Decision

- The consensus step changes no claim. No finding of severity 8 or above is open. Every completion criterion has an answer, with one reservation on K6 recorded below.
- **Stop rule: converged, at iteration 7 of a cap of 8.**

## Final ledger (v5)

Framing
- C1. Lotus builds on other people's work: Bitcoin's proof of work and coin model, Bitcoin Cash's difficulty rule, and from eCash the Avalanche voting, the chain index and the engine behind its web connections. It also uses the BLAKE3 hash. [E19, E9, E20, E26]

Snowstorm
- C3. Between blocks, nodes compare the transactions they are holding with a sample of their peers, vote, and freeze the set they agree on as a batch. [E1, E2]
- C5. While Snowstorm runs, miners build the next block on the frozen batches. [E2, E23]
- C6. A frozen batch is agreement, not finality: a block is judged by the network's ordinary block rules alone. [E2]
- C7. Snowstorm runs only on a node that has itself connected out to at least 37 peers on the main network (15 on the test network); with fewer, no vote opens and nothing is frozen. [E1, E24]

SnapBlock
- C8. A new block is announced as a SnapBlock: its 134-byte header (the block's short summary) and the transaction that pays out the block reward, and nothing else. [E3]
- C8a. A compact block, the usual way of announcing a block, sends a short code for every transaction in it; a SnapBlock sends none. [E3]
- C9. Peers rebuild the block from transactions they already hold, accept the rebuild only if it matches the header, and then validate it in full. [E4]
- C10. A block whose reward has a handful of payouts is announced in a few hundred bytes; no announcement can pass about ten kilobytes. [E5]
- C11. A peer that cannot rebuild the block asks for it the ordinary way. [E4]
- C13. However many transactions a block holds, its announcement does not grow; that is SnapBlock's advance for mined coins. [E3, E5, owner's intent]

Transport
- C14. Lotus nodes connect to each other only over web connections, the kind web pages use; the older plain connection is refused. [E6]
- C15. Every connection to a public peer is encrypted the way secure websites are. [E6]
- C16. The design is for running a node where the internet is censored: behind a web server on a domain and port 443, its connections look, to someone watching them, like ordinary encrypted web traffic to that domain. [E7, E8]
- C18. That takes a domain name, port 443 and an ordinary web server in front of the node. Out of the box a node uses its own port and a self-made security certificate, so it does not blend in. [E7]
- C19. It does not make a node invisible: its connection details differ from a browser's, its timing is not disguised, and a node that advertises its domain hands it to every peer. It has not been independently audited and is no guarantee of safety; where being found is dangerous, use Tor, which the node's guide covers. [E8]

Browser
- C21. A web page can work with a node directly, with nothing in between: Vase mines against a node's built-in pool and reads the chain from the node's index. The page is not itself a peer on the network. [E9]

Cost
- C23. The cost of a coin's spending rules is worked out from the rules as written, before they run; loops are charged at their limit and either-or choices at the dearer side. [E10]
- C24. A wallet knows a payment's cost before it signs, and a node knows the cost before it reads a coin. [E10]

Fees
- C26. The network's rules set a minimum fee for every transaction, in proportion to its cost. [E11]
- C27. The minimum follows the block reward instead of a fixed constant. [E11]
- C28. It rises steeply only as a block fills. [E11]
- C29. At least half of every block's fees is burned, so a miner that pads its own blocks pays for them. [E12]

Expiry
- C30. Every coin gets an expiry when it is created: about a year at least, longer the more fee was paid, at most about eighty years. [E13]
- C31. The owner can spend the coin at any time, before or after expiry. [E13]
- C32. After expiry anyone may spend the coin and keep its value; nothing removes it automatically. [E13]
- C32a. Spending or moving a coin gives the new coin a fresh expiry, and a larger fee buys a longer one. [E13, E22]

Joining
- C35. Every block's header carries a fingerprint of all unspent coins and of every earlier block. [E14]
- C36. A new node downloads the current coins, checks them against a header, starts validating new blocks, and then checks history backwards. [E14]

Coins and tokens
- C37. A coin can carry up to four separate sets of spending rules, up to six ways to spend it, and an optional record of its own state. [E15]
- C38. A coin's rules can limit where the transaction that spends it sends the money. [E15]
- C39. A token is identified by the rules allowed to create it, and only those rules can create more of it. [E15, E21]

Signatures
- C40. A coin's rules can check four kinds of digital signature, among them the kind used by passkeys and phone security chips. [E16]

Wallet helpers
- C42. Contracts can include helper calculations that run only in the wallet, can share formulas with the contract's rules, and change nothing the network checks. [E17, E25]

Pool
- C43. A mining pool is built into the node and is on by default when the node's server is on: it hands out work, counts shares, pays miners in the block-reward transaction of each block it finds, and holds no funds. [E18]
- C44. The operator's cut is 5% unless changed, and by default it goes to the fund's address. [E18]

Corrections to the live page
- C45. Snowstorm gives agreement between blocks, not finality; finality comes from Avalanche voting, and only once enough people who stake coins to vote take part. (Replaces "sub-second Snowstorm finality".) [E2, E19]
- C46. Blocks arrive about every two minutes. [E19]

Home page
- C50. One line on the home page states C8 and C9.

Rendering rules: C19 sits directly beside C16 and C18. C5 sits beside C6. C13 sits beside C10. C8 comes before any other claim that says "header". The fund in C44 is the one whose key is the default treasury key (`docs/lotus/monetary.md`, Built-in pool fee), so the page may call it the treasury.

## Trajectory

| Iteration | Claims in | Changed by either reviser | Disagreed | Applied | Outcome |
| --- | --- | --- | --- | --- | --- |
| 1 | 49 | 39 | 6 (15%) | 33 | accepted |
| 2 | 43 | 14 | 2 (14%) | 12 | accepted |
| 3 | 39 | 3 | 0 | 3 | accepted |
| 4 | 39 | 1 | 0 | 1 | accepted |
| 5 | 39 | 1 | 1 | 0 | nothing applied; objection confirmed against the source and carried forward |
| 6 | 39 | 1 | 0 | 1 | accepted |
| 7 | 39 | 0 | 0 | 0 | converged |

The ledger shrank from 49 claims to 39; the growth guard never came near.

## Disputed changes (not applied)

- C8a: "the Bitcoin way" in place of "the usual way" (one reviser, iteration 2; declined by the other for want of evidence).
- C10: exact figures "about 240 bytes with one payout, about 370 with four" (one reviser, iteration 1). The weaker "a few hundred bytes" stands.
- C14: naming WebSocket (one reviser, iteration 1).
- C21: opening clause "because a node uses web connections" (one reviser, iteration 2).
- C34 replacement: "a coin nobody spends is a record every node keeps; after expiry anyone can clear it by spending it" (one reviser, iteration 2; the other showed it false).
- C7: the 15-peer test-network figure was first added by one reviser (iteration 3) and adopted by both in iteration 4.

## Minority report

No concern of severity 8 or above is unresolved. Lower concerns left standing:

- Coin expiry has no stated reason (severity 5, both revisers, iterations 2 and 3). The purpose claim was removed because the specification states none. Only the author can supply the reason; without it a critic's question "why may anyone take an expired coin" has a remedy on the page and no answer.
- K6 and the feature-dump limit (severity 4, reviser B, iteration 7). Thirty-nine claims is a lot for a three-minute read. Pruning is the author's call.
- C6 (severity 3, reviser A, iteration 7). "Judged by the ordinary block rules alone" says more than the evidence once Avalanche parking is active. The rendering says "whatever the batches say" and does not say "alone".
- C18 (severity 2). A web server in front of the node is the usual arrangement, not a strict requirement.
- C40 (severity 3). The link from P-256 to passkeys is general knowledge, not node evidence; the contract must check a passkey's assertion itself.
- C15 (severity 3). Supported for the connections a node dials; Tor and private addresses use an unencrypted web connection.
- C8a (severity 3). "The usual way of announcing a block" has no evidence row of its own.
- C42 (severity 3). Gives a consumer reader little.

## Independence, as it happened

- The two revisions in each iteration came from separate model instances, one Opus-class and one Sonnet-class, started together with the same brief, each reading only this file as it stood at that point. Neither saw the other's output for the same iteration. From iteration 2 on, each could read the summaries of both revisers' earlier rounds in this file, so later rounds are independent of each other but not of the run's history.
- All critique perspectives were written by the run's lead model, one voice wearing eight hats. They are not independent of each other or of the lead.
- The lead judged whether two revisions were "substantively the same". Where it applied a common part, the table above says so.
- No real miner, censorship practitioner, or reader took part. No claim here was tested outside the node source and its documents. The transport claims in particular have had no adversarial test.

## Follow-up, 2026-12-15: author-supplied purpose and site-wide corrections

### Author-supplied purpose for coin expiry (A1)

The author stated the purpose of coin expiry in his own words:

> Because otherwise the UTXO set grows indefinitely which is a problem many chains have. This allows cleanup for people who are simply inactive, or wallets can track and move coins as necessary. Also helps w/ quantum problems later.

This enters the ledger as author intent, not as a claim that needs node evidence beyond the mechanism already recorded for the expiry section.

| ID | Statement on the page | Kind | Basis |
|---|---|---|---|
| A1a | Without expiry, the set of unspent coins every node must keep only grows, a problem many chains have. | Author purpose | Author statement |
| A1b | Expiry lets coins nobody is using be cleaned up, since anyone may spend them once their date has passed. | Author purpose, bounded by mechanism | Author statement; the existing expiry claims (anyone may spend after expiry; nothing removes a coin automatically) |
| A1c | A wallet can keep track of the coins you use and move them in time. | Author purpose | Author statement; spending gives the new coin a fresh expiry |
| A1d | Because every coin in use moves within its lifetime, the network has a way to retire old kinds of signature if quantum computers ever make them unsafe. | Author purpose, stated as a possibility | Author statement. Worded as what expiry makes possible. No such retirement exists in the node today and the page does not say one does. |

Published text (`whyLotus.builtHere.expiry.why`):

> Why do it this way? Without expiry, the set of unspent coins every node must keep only grows, and that is a problem many chains have. Expiry lets coins nobody is using be cleaned up, since anyone may spend them once their date has passed. A wallet can keep track of the coins you do use and move them in time. It also helps with a later problem. Because every coin in use moves within its lifetime, the network has a way to retire old kinds of signature if quantum computers ever make them unsafe.

No new IMPCD iteration was run for this paragraph. It is one author-supplied addition, checked by the lead against the locked expiry claims only.

### The finality correction applied to the rest of the site

The correction made on Why Lotus (Snowstorm gives agreement between blocks; finality comes from Avalanche voting once enough stake takes part; blocks about every two minutes) was applied wherever the site still said payments are final in under a second:

- Locale strings, all 14 locales: get started (lead and two answers), learn step 4, updates call to action, game plan merchants card, explorer description, credit money note, currency comparison (two strings), vision outcomes, tour section 4 (two strings), crypto guide, three press descriptions, guides staking description, software node description, the home page network pulse label, and the payment walkthrough (heading, lead, buttons, timer and the Snowstorm and confirmed steps). The walkthrough now says it runs at demo speed and that a real block takes about two minutes.
- Network pulse value changed from "<1s" to the block time, "120 s" (component default, edge worker constant and its tests).
- `public/llms.txt`, `public/llms-full.txt`, the wallets page structured data, `guides/staking.md`, `guides/treasury-voting.md`, the flyer SVG, and fortune 24 in both mirrored fortune lists.
- The agent notes at the repository root.

Not changed: the PDF flyers generated from the SVG (binary, not regenerated here), unpublished drafts under `writing/drafts/`, and history pages about Chaum's blind signatures, which are a different and real technology.

### "Blind signing" removed

The term appeared in the Why Lotus comparison table and twice in `public/llms-full.txt`. It is replaced by what is meant: the wallet shows the amount, the recipient and what the contract will do before you sign. Checked against the wallet's approval screen (`wallets/vase-web/src/CheckoutApproval.vue`, `BalanceDiffCard.vue`): it shows recipient, your XPI change and token changes, network fee and maximum fee, the contract's branch root, allowed contracts and methods with caps, and the wallet checks and contract intent.

### SnapBlock byte table

Added under the pull-quote, from `docs/lotus/serialization.md` and `docs/lotus/costs-and-fees.md`: header 134 bytes; reward transaction 107 bytes with one payout (241 in all) and 238 bytes with four payouts (372 in all).

### SnapBlock measurements (not on the page)

One non-mining testnet node (outgoing connections only, one added peer), read at 2026-12-16 00:23 UTC after about 81 minutes of running:

| Measure | Value |
|---|---|
| Blocks received as SnapBlocks and rebuilt | 148 |
| Fell back to a full block fetch | 0 |
| Rebuilt as empty blocks | 144 |
| Rebuilt from waiting transactions | 4 |
| Rebuilt from a frozen Snowstorm batch | 0 |
| Announcement size | all 148 between 257 and 512 bytes; mean 332 bytes |
| Full size of the 4 non-empty blocks | 42,115 bytes in all, about 10.5 kB each, each announced in about 332 bytes |
| Rebuild time, empty (n=144) | mean 4.3 ms; 104 within 2.5 ms, 131 within 10 ms, all within 100 ms |
| Rebuild time, non-empty (n=4) | mean 5.9 ms; all within 25 ms |

No number was put on the page. The sample passes thirty blocks, but 144 of the 148 were empty, where a SnapBlock saves nothing, and none exercised the frozen-batch path. Four blocks with transactions are not enough. The cluster monitoring could not be reached from this run, so the pool node and the hosted peers are not in this table.
