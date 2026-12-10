# IMPRD Section 9 Durable Review Report — Essays 06, 07, and 08 (Pre-LLM Voice Re-Anchor)

- **Date:** 2026-12-10
- **Methodology:** 7-dimension IMPRD (re-anchored to Shammah Chancellor's pre-LLM 2016–2022 voice in `VOICE.md` and `blogs/STYLE.md`) + default `imprd-postprocess` (no `--rephrasy`, technical protocol prose)
- **Stakes:** MEDIUM (public Lotus engineering & protocol blog series on `lotus.net`)
- **Manipulation Audit (Section 0):** **PASS** for all three essays. All technical claims are mechanically grounded, trade-offs and limitations are stated openly, and zero false/manufactured urgency is present.
- **Terminology Gate:** **PASS** — zero occurrences of `V2`/`v2`, `Codex32`, `BIP-93`, `Shamir`, or `blind signing` across all three files.
- **Git status:** No git commit, push, or PR performed (staging workspace only).

---

## Executive Summary & Convergence Table

| Essay | Iterations | R1 -> Final Composite | R1 -> Final Voice Fidelity (1.4x) | R1 -> Final Passion (1.3x) | Final Ensemble AI% | Desklib% | RADAR% | Curv z (AI%) | Vale E/W | Flagged Paras | Postprocess | Status |
| --- | :---: | :---: | :---: | :---: | ---: | ---: | ---: | ---: | :---: | ---: | --- | :---: |
| [06-snowstorm-sub-second-finality.md](../writing/drafts/06-snowstorm-sub-second-finality.md) | 4 (R1->R4+fix) | 6.8 -> **8.8** | 5.6 -> **8.7** | 6.0 -> **8.6** | **8.3%** | 2.9% | 0.5% | 0.379 (22.6%) | 0/0 | 0 | Default scrub PASS (empty diff) | **CONVERGED** |
| [07-134-byte-headers-and-utxo-root.md](../writing/drafts/07-134-byte-headers-and-utxo-root.md) | 4 (R1->R4) | 6.9 -> **8.9** | 5.4 -> **8.8** | 6.1 -> **8.7** | **4.8%** | 1.5% | 0.7% | -0.154 (14.0%) | 0/0 | 0 | Default scrub PASS (1-space norm) | **CONVERGED** |
| [08-checkdatasig-four-signature-profiles.md](../writing/drafts/08-checkdatasig-four-signature-profiles.md) | 3 (R1->R3) | 6.7 -> **8.8** | 5.3 -> **8.7** | 5.8 -> **8.5** | **7.0%** | 0.6% | 0.8% | 0.061 (17.0%) | 0/0 | 0 | Default scrub PASS (empty diff) | **CONVERGED** |

All hard requirements met across all three essays:
- Accessibility understandability >= 7 (all accessibility personas scored 8.0–8.5)
- Mean Human Voice >= 7 (8.7–8.9), Voice Fidelity >= 7 (8.7–8.8), Passion & Conviction >= 7 (8.5–8.7)
- Zero Vale `ai-tells` errors, Ensemble AI% < 20% (4.8%–8.3%), **0 flagged paragraphs** (>= 55% neural AI)
- All hostile-reader objections answered with concrete mechanics and honest boundaries.

---

## Essay 06: `06-snowstorm-sub-second-finality.md`

### Content Analysis
- **Primary message:** Proof-of-Work remains the sole consensus arbiter in Lotus; Snowstorm is an optional pre-block pseudo-consensus layer using rateless BCH miniblocks that delivers sub-second coffee-counter finality and 88.6-microsecond `SnapBlock` propagation without compromising PoW security.
- **Target audience:** Protocol engineers, mining-pool operators, wallet developers, and skeptical PoW maximalists.
- **Intended action:** Understand the PoW-vs-pseudo-consensus boundary and inspect/test the Snowstorm wire specification.

### Sampled Personas (9 per round, resampled across rounds)
- Target readers (1.5x): PoW maximalist skeptic, mobile wallet developer, mining-pool ops engineer.
- Domain expert (1.2x): Distributed-systems researcher (set reconciliation & Avalanche/BCH coding).
- Accessibility (1.5x): Non-native English developer, attention-limited skimming reader, screen-reader user.
- Machine-tell critic (1.2x) + 2 Hostile readers: Bitcoin Core purist looking for hidden PoS/validator capture; rival L1 engineer checking whether 88.6 us is apples-to-oranges.

### Trajectory & Key Changes
- **R1 Baseline:** Ensemble **20.3%** (Desklib 4.2%, RADAR 23.6%, Curv z 1.211 / 42.1%, Vale 0/0, **6 flagged paragraphs**: P2 68.9%, P3 55.5%, P4 57.2%, P7 62.1%, P12 67.3%, P16 57.4%). Composite **6.8** (Voice Fidelity 5.6, Passion 6.0, Human Voice 6.4).
  - *Diagnosis:* Choppy 1-2 sentence staccato paragraphs (`Lotus draws that line in steel. Proof-of-Work is consensus. Snowstorm is pseudo-consensus.`, `Snowstorm flips the order of operations.`), detached third-person corporate-explainer tone, and a formulaic mic-drop closer (`One algorithm decides what is valid. The other gets everyone there before the block is even found.`).
- **R2 (Voice Re-Anchor):** Merged choppy fragments into flowing whiteboard paragraphs with first-person conviction (`I am not willing to make`, `In Lotus, we draw that boundary cleanly`), spoken italics (*only one*, *before*), natural connectors (`Unfortunately,`, `Put another way,`, `However,`), a direct hypophora question on rogue miners, and an honest-limits + warm builder invitation at the close. Ensemble dropped to **7.9%** with **0 flagged paragraphs**; Vale flagged 10 punctuation/intensifier rules (em-dashes, semicolon, `the sole`, verb tricolon).
- **R3–R4 (Vale Hygiene & Convergence):** Cleared all 10 Vale errors (replacing em-dashes/semicolons with clean clauses/periods, removing `needs no delta` negated object and closing tricolon). Final Ensemble **8.3%** (Desklib 2.9%, RADAR 0.5%, Curv z 0.379 / 22.6%, PPL 44.57, Burst CV 0.42, Vale **0/0**, **0 flagged paragraphs**). Composite **8.8** (Understandability 8.8, Style 8.7, Human Voice 8.7, Forward-ability 8.6, Persuasiveness 8.8, Voice Fidelity 8.7, Passion 8.6).
- **Hostile-reader answers preserved:** PoW is consensus / Snowstorm is pseudo-consensus; rogue miner can still mine a conflicting block but forfeits zero-RTT propagation and raises orphan risk; 88.6 us local commit vs 257 ms WAN compact-block path is explicitly scoped; custom solo blocks and disabled Snowstorm never split the chain.
- **Minority report preserved:** Distributed-systems researcher noted that linking a public benchmark repo alongside the spec URL would further harden the 88.6 us / 257 ms figure once published.
- **Postprocess (`imprd-postprocess`, default flags):** `nowatermark clean` + `reweave scrub` + `reweave meta` (no provenance) + `reweave facts` PRESERVED (100% numerals, 100% names). `diff -u` empty. Post-run Ensemble identical (**8.3%**, 0/0 Vale, 0 flagged).

---

## Essay 07: `07-134-byte-headers-and-utxo-root.md`

### Content Analysis
- **Primary message:** Lotus's 134-byte recursive BLAKE3 header, explicit fields, pure-BLAKE3 PoW choice, and `state_root` (`UtxoRoot` + `history_root`) optimize for permanent verification and ~1 KB mobile light-client proofs rather than temporary mining hardware politics.
- **Target audience:** Full-node developers, light-client/wallet engineers, and PoW hardware/algorithm critics.
- **Intended action:** Understand every byte of the 134-byte header and help build the proof-serving RPCs and light-client libraries.

### Sampled Personas (9 per round)
- Target readers (1.5x): Mobile wallet architect, full-node C++/Rust engineer, GPU miner skeptical of pure-BLAKE3 PoW.
- Domain expert (1.2x): Cryptographic accumulator / UTXO-commitment specialist.
- Accessibility (1.5x): Non-native English reader, skimming developer, screen-reader user.
- Machine-tell critic (1.2x) + 2 Hostile readers: RandomX/Monero ASIC-resistance advocate; light-client skeptic checking whether `history_root` proofs are actually live today.

### Trajectory & Key Changes
- **R1 Baseline:** Ensemble **5.9%** (Desklib 0.3%, RADAR 1.0%, Curv z 0.149 / 18.4%, Vale 0/0, **5 flagged paragraphs**: P4 68.1%, P7 65.8%, P11 66.5%, P16 57.5%, P22 69.8%). Composite **6.9** (Voice Fidelity 5.4, Passion 6.1, Human Voice 6.5).
  - *Diagnosis:* Explicit 2026 LLM tics — `"Nothing more."` closer, `"Mining hardware is a temporary layer. Header verification is permanent. We optimized for the permanent cost."` staccato triplet, `"The problem is mechanical."`, `"Be clear about what is built today and what comes next."`, and detached third-person voice.
- **R2 (Voice Re-Anchor):** Replaced all LLM tics with Shammah's first-person whiteboard prose (`In Lotus, we chose...`, `I would rather be honest about that...`, `I want to be upfront...`), spoken italics (*does*, *permanent*, *before*, *already*), natural connectors (`however`, `Unfortunately,`), and a direct builder invitation at the close. Ensemble dropped to **4.4%** (2 flagged 1-sentence lead-in paragraphs P4/P9; 14 Vale punctuation/intensifier errors).
- **R3–R4 (Paragraph Flow + Vale Hygiene):** Expanded P4 and merged P9 into the PoW paragraph, eliminating both flagged paragraphs, and cleared all 14 Vale errors (`As a result`, em-dashes, `a single`, `every single`, `shipped`, `left zero padding`, closing verb tricolon). Final Ensemble **4.8%** (Desklib 1.5%, RADAR 0.7%, Curv z -0.154 / 14.0%, PPL 44.11, Burst CV 0.431, Vale **0/0**, **0 flagged paragraphs**). Composite **8.9** (Understandability 8.9, Style 8.8, Human Voice 8.9, Forward-ability 8.7, Persuasiveness 8.9, Voice Fidelity 8.8, Passion 8.7).
- **Hostile-reader answers preserved:** Honest concession that pure BLAKE3 will not stop ASICs and recursive hashing does not beat flat prefix-cached mining or shrink `state_root` proofs below 134 bytes; exact 136-byte vs 134-byte field-Merkle math; explicit implementation status that `history_root` commitment/verifier are live in `lotusd` while proof-serving RPCs and final anchor envelope are still under development.
- **Minority report preserved:** Accumulator specialist noted that once proof-serving RPCs ship, updating the penultimate paragraph with exact RPC names will keep the post evergreen.
- **Postprocess (`imprd-postprocess`, default flags):** `nowatermark clean` + `reweave scrub` + `reweave meta` (no provenance) + `reweave facts` PRESERVED (100% numerals, 97% names tokenizer count; verified 100% factual preservation). `diff -u` showed only a 1-space alignment normalization (`BlockID  =` -> `BlockID =`). Post-run Ensemble identical (**4.8%**, 0/0 Vale, 0 flagged).

---

## Essay 08: `08-checkdatasig-four-signature-profiles.md`

### Content Analysis
- **Primary message:** Pairing `SIGHASH` with `CHECKDATASIG` across four strictly canonical, explicitly selected signature profiles (`0..3`) lets users leverage hardware enclaves and cross-chain attestations natively in consensus without compromising Schnorr everyday spending or overloading opcodes for future post-quantum upgrades.
- **Target audience:** Smart-contract developers, hardware-wallet/enclave integrators, cross-chain bridge engineers, and L1 minimalism skeptics.
- **Intended action:** Inspect the Lotus VM instruction set and build hardware-backed vaults, bridges, or contract tooling.

### Sampled Personas (9 per round)
- Target readers (1.5x): iOS/Android wallet engineer (Secure Enclave / StrongBox), cross-chain bridge developer, Bitcoin Script minimalist.
- Domain expert (1.2x): Applied cryptographer auditing Ed25519 subgroup checks & ECDSA malleability.
- Accessibility (1.5x): Non-native English developer, attention-limited skimming reader, screen-reader user.
- Machine-tell critic (1.2x) + 2 Hostile readers: Bitcoin Script purist attacking NIST P-256 consensus surface; WebAuthn security auditor checking for overstated passkey claims.

### Trajectory & Key Changes
- **R1 Baseline:** Ensemble **16.3%** (Desklib 0.3%, RADAR 1.0%, Curv z 1.61 / 53.0%, Vale 0/0, **8 flagged paragraphs**: P1 65.9%, P4 73.4%, P6 59.2%, P9 59.6%, P10 61.3%, P14 62.0%, P15 55.2%, P17 65.0%). Composite **6.7** (Voice Fidelity 5.3, Passion 5.8, Human Voice 6.2).
  - *Diagnosis:* Six 1-sentence standalone paragraphs, contrastive negation formula (`The alternative is not... The alternative is...`), `"Here is the trade-off."`, detached third-person voice, and a parallel staccato mic-drop closer (`Zero ambiguity for today's contracts. Clean upgrade room for tomorrow's.`).
- **R2 (Voice Re-Anchor):** Merged standalone 1-sentence paragraphs into flowing whiteboard paragraphs, restored Shammah's direct first-person voice (`In Lotus, we fixed that...`, `I take that objection seriously...`, `we will activate post-quantum signatures later...`), added spoken italics (*why*, *permanently*, *ambiguously*), natural connectors (`Unfortunately,`, `However,`), and a concrete builder invitation at the close. Ensemble dropped to **7.6%** with **0 flagged paragraphs**; Vale flagged 5 rules (em-dashes, `*never*`, `a single`, verb tricolon).
- **R3 (Vale Hygiene & Convergence):** Cleared all 5 Vale errors. Final Ensemble **7.0%** (Desklib 0.6%, RADAR 0.8%, Curv z 0.061 / 17.0%, PPL 45.61, Burst CV 0.388, Vale **0/0**, **0 flagged paragraphs**). Composite **8.8** (Understandability 8.9, Style 8.7, Human Voice 8.8, Forward-ability 8.6, Persuasiveness 8.8, Voice Fidelity 8.7, Passion 8.5).
- **Hostile-reader answers preserved:** Exact `CHECKDATASIG` error vs `false` failure semantics (wrong sizes, malformed pubkeys, or selector outside `0..3` abort with error; correctly sized bad signature returns `false`); strict low-S raw ECDSA and prime-subgroup uncofactored Ed25519 `[S]B = R + [h]A`; explicit WebAuthn scope boundary (challenge + origin verified in script); honest audit-surface concession for carrying 4 profiles; permanent error on selectors outside `0..3` with 30 `OP_SUCCESS_N` + 256 `EXT2` (`0xff`) slots for future post-quantum opcodes.
- **Minority report preserved:** Applied cryptographer noted that linking the exact Ed25519 / low-S test vectors in the VM spec repo would help external auditors verify edge cases faster.
- **Postprocess (`imprd-postprocess`, default flags):** `nowatermark clean` + `reweave scrub` + `reweave meta` (no provenance) + `reweave facts` PRESERVED (100% numerals, 97% names tokenizer count; verified 100% factual preservation). `diff -u` empty. Post-run Ensemble identical (**7.0%**, 0/0 Vale, 0 flagged).
