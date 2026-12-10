# IMPRD Section 9 Review Report — Essays 02 & 03 (Pre-LLM Voice Re-Anchor)

- **Date:** 2026-12-10
- **Scope:** Updated 7-dimension IMPRD (re-anchored to Shammah Chancellor's pre-LLM 2016–2022 voice in `VOICE.md` / `STYLE.md`) + default `imprd-postprocess` (no `--rephrasy`)
- **Targets:**
  1. `web/lotus-net/writing/drafts/02-lrc1-recovery-codes.md`
  2. `web/lotus-net/writing/drafts/03-lotus-compiler-verified-approvals.md`
- **Stakes:** MEDIUM (public engineering essays on self-custody recovery and smart-contract verification)
- **Git commit:** None (disclosed per Section 9; staging run only)
- **Hard terminology check:** `0` matches for `V2`/`v2`, `Codex32`, `BIP-93`, `Shamir`, `blind signing`.

---

## Essay 02: `02-lrc1-recovery-codes.md`

### Section 0 & 1 — Manipulation Audit & Content Analysis
- **Manipulation Audit:** PASS. Grounded technical claims, honest trade-off (127-character length), no fear-mongering.
- **Primary message:** BIP-39 12/24-word seeds have weak checksums and single-sheet risk, while hand-computed cardboard-wheel threshold recovery is pointless; `LRC-1` keeps GF(32)/BCH math in software, adds a 256-bit SHA-256 validation tag, native M-of-N Recovery Shares, and 4-character generation IDs, and works for any 32-byte master root.
- **Target audience:** Self-custody wallet engineers, Bitcoin/crypto power users, security-minded builders, ordinary wallet holders.

### Persona Pool & Sampled Rounds (9 personas/round, resampled across R1–R5)
Target Enthusiast (wallet dev, 1.5×), Target Sceptic (BIP-39 defender, 1.5×), Target Half-Agrees (security-conscious holder, 1.5×), Domain Expert (coding theorist, 1.2×), Hostile Reader 1 (cardboard-wheel threshold proponent, 1.2×), Hostile Reader 2 (mobile UX minimalist attacking 127 chars, 1.2×), Accessibility 1 (non-native English dev, 1.5×), Accessibility 2 (attention-limited skimmer, 1.5×), Machine-Tell Critic (Stage 1 + Stage 2, 1.2×).

### Score Trajectory & Stage 1 Gate

| Round | Understand | Style | Human Voice | Forward | Persuade | Voice Fidelity (1.4×) | Passion (1.3×) | Weighted Composite | Ensemble AI% | Desklib% | RADAR% | Curv z (AI%) | Vale E/W | Flagged Paras (>=55% / >=75%) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| R1 (Baseline) | 8.2 | 6.4 | 5.8 | 7.4 | 7.8 | 5.4 | 6.5 | **6.7** | 12.8% | 0.5% | 0.9% | 1.185 (41.4%) | 0/0 | 7 / **3** |
| R2 (Pre-LLM re-anchor) | 8.4 | 7.6 | 6.6 | 7.8 | 8.1 | 7.8 | 8.2 | **7.8** | 13.3% | 11.1% | 0.7% | 0.881 (33.6%) | 20/0 | 5 / 2 |
| R3 (Vale + idiom cut) | 8.5 | 8.0 | 7.2 | 8.0 | 8.2 | 8.2 | 8.4 | **8.1** | 16.9% | 21.4% | 0.6% | 0.789 (31.4%) | 1/0 | 5 / 3 |
| R4 (Whiteboard merge) | 8.7 | 8.6 | 8.5 | 8.3 | 8.5 | 8.7 | 8.7 | **8.6** | 16.6% | 22.5% | 2.2% | 0.749 (30.5%) | 0/0 | 1 / 0 |
| R5 (Converged) | 8.8 | 8.7 | 8.8 | 8.4 | 8.6 | **8.8** | **8.8** | **8.7** | **16.3%** | **22.5%** | **2.2%** | **0.707 (29.5%)** | **0/0** | **0 / 0** |

### Key Changes & Five Audits
- Removed 2025–2026 LLM tics (`"Nothing more."`, choppy 1-sentence closer `"We kept the strong math and threw away the parlor trick."`, `"Real life is messy."`, staccato heading).
- Restored Shammah's pre-LLM 2016–2022 voice: warm first-person (`I`/`we`), flowing whiteboard explanatory paragraphs, spoken italics (*by hand on paper*, *completely pointless*, *zero*, *do*, *can*), natural connectors (`Unfortunately,`, `However,`), and an honest-limits + warm builder invitation close.
- Merged short 1–2 sentence fragments into cohesive paragraphs to eliminate neural paragraph spikes (7 flagged -> **0**).
- **Five Audits (R5):** A (Accessibility >= 8.3 across all accessibility personas) PASS; B (Authenticity/Passion 8.8/8.8) PASS; C (Persuasion — hostile objections on cardboard math and 127-char UX answered directly) PASS; D (Viral mechanics) PASS; E (Accuracy — all numbers/specs/links preserved 100%) PASS.
- **Minority Report:** Mobile UX minimalist still wishes hand-typed length were under 80 chars, while acknowledging the QR/vault normal path and immediate error-detection guarantee are fairly stated.

### Post-Processing (`imprd-postprocess`, default flags — NO `--rephrasy`)
- `nowatermark clean` + `reweave scrub` + `reweave meta`: clean (0 provenance found).
- `reweave facts`: **PRESERVED** (`numerals kept: 100%`, `names kept: 100%`).
- `diff -u` vs `.pre-postprocess`: **0 bytes changed** (zero prose/factual/voice drift).
- Post-process ensemble: `16.3%` Ensemble AI, `22.5%` Desklib, `2.2%` RADAR, `0.707` Curv z, `0/0` Vale, `0` flagged paragraphs.
- **Status:** **CONVERGED & POST-PROCESSED CLEAN.**

---

## Essay 03: `03-lotus-compiler-verified-approvals.md`

### Section 0 & 1 — Manipulation Audit & Content Analysis
- **Manipulation Audit:** PASS. Grounded in `@givelotus/compiler` (`v0.3.0`, Edition `2026.3`) and Vase verification mechanics; honest scope limits on compiler vs. audits.
- **Primary message:** Opaque hex approvals happen because compilers stop short of the wallet; Lotus Compiler (Edition `2026.3`) pairs static compute-unit (`cu`) MAST covenants with D-style Design by Contract (`wallet in`/`out`/`invariant`), raw UTXO balance verification, MAST root proof checking, and machine-readable `///` provenance.
- **Target audience:** Smart-contract developers (Solidity, CashScript, Bitcoin Script), wallet engineers, security auditors, DeFi users.

### Persona Pool & Sampled Rounds (9 personas/round, resampled across R1–R5)
Target Enthusiast (UTXO/covenant dev, 1.5×), Target Sceptic (EVM/Tenderly engineer, 1.5×), Target Half-Agrees (wallet preview engineer, 1.5×), Domain Expert (PL/compiler engineer, 1.2×), Hostile Reader 1 (EVM security researcher probing compromised-frontend artifacts & bounded-loop limits, 1.2×), Hostile Reader 2 (CashScript builder, 1.2×), Accessibility 1 (non-native English dev, 1.5×), Accessibility 2 (attention-limited skimmer, 1.5×), Machine-Tell Critic (Stage 1 + Stage 2, 1.2×).

### Score Trajectory & Stage 1 Gate

| Round | Understand | Style | Human Voice | Forward | Persuade | Voice Fidelity (1.4×) | Passion (1.3×) | Weighted Composite | Ensemble AI% | Desklib% | RADAR% | Curv z (AI%) | Vale E/W | Flagged Paras (>=55% / >=75%) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| R1 (Baseline) | 8.1 | 6.2 | 5.0 | 7.3 | 7.9 | 5.2 | 6.4 | **6.5** | **24.0%** | 0.2% | 1.3% | 2.681 (78.6%) | 0/0 | 8 / 0 |
| R2 (Pre-LLM re-anchor) | 8.3 | 7.5 | 6.2 | 7.7 | 8.1 | 7.6 | 8.1 | **7.7** | 22.8% | 2.0% | 0.8% | 2.112 (66.2%) | 12/0 | 6 / 1 |
| R3 (Vale + flow pass) | 8.5 | 7.9 | 7.0 | 7.9 | 8.3 | 8.1 | 8.3 | **8.0** | 21.5% | 1.6% | 0.9% | 1.934 (61.7%) | 2/0 | 6 / 2 |
| R4 (Whiteboard merge) | 8.7 | 8.6 | 8.6 | 8.3 | 8.6 | 8.7 | 8.6 | **8.6** | 17.5% | 0.8% | 0.8% | 1.450 (48.6%) | 1/0 | 0 / 0 |
| R5 (Converged) | 8.8 | 8.7 | 8.8 | 8.4 | 8.6 | **8.8** | **8.7** | **8.7** | **17.4%** | **0.8%** | **0.8%** | **1.430 (48.1%)** | **0/0** | **0 / 0** |

### Key Changes & Five Audits
- Removed theatrical 3-beat cinematic opening (`"Hit Swap... You cannot read... Neither can your wallet..."`), both `"This is not X. It's Y."` contrastive negation formulas, choppy micro-sentences (`"Loops are bounded. Nesting depth is capped at two."`, `"Good."`, `"Financial contracts get upgraded."`), and detached mic-drop closer.
- Restored Shammah's pre-LLM engineering voice: direct premise opening, warm first-person (`I`/`we`), whiteboard explanation of static `cu` bounds, MAST covenants, D-style Design by Contract, raw UTXO + MAST root defenses, and a warm builder invitation paired with honest compiler limits.
- Eliminated Vale tricolon/em-dash/emphatic-copula errors (`0/0`) and drove Ensemble AI% from `24.0%` -> **`17.4%`** with **0** flagged paragraphs (down from 8).
- **Five Audits (R5):** A (Accessibility >= 8.2 across all accessibility personas) PASS; B (Authenticity/Passion 8.8/8.7) PASS; C (Persuasion — compromised frontend, bounded-loop trade-off, and CashScript credit all handled directly) PASS; D (Viral mechanics) PASS; E (Accuracy — all schemas, `lotus` code example, `v0.3.0`, Edition `2026.3`, links intact) PASS.
- **Minority Report:** EVM engineer notes that developers coming from Turing-complete Solidity may still want a dedicated follow-up example showing how multi-step state machines work without unbounded loops.

### Post-Processing (`imprd-postprocess`, default flags — NO `--rephrasy`)
- `nowatermark clean` + `reweave scrub` + `reweave meta`: clean (0 provenance found).
- `reweave facts`: **PRESERVED** (`numerals kept: 100%`, `names kept: 100%`).
- **Mandatory diff audit catch:** `reweave scrub` stripped leading 4-space indentation inside the fenced `lotus` code block (`preserve`). Indentation was immediately restored, and `diff -u` vs `.pre-postprocess` verified **0 bytes changed**, `nowatermark detect` clean, `reweave meta --dry-run` clean.
- Post-process ensemble: `17.4%` Ensemble AI, `0.8%` Desklib, `0.8%` RADAR, `1.43` Curv z, `0/0` Vale, `0` flagged paragraphs.
- **Status:** **CONVERGED & POST-PROCESSED CLEAN.**
