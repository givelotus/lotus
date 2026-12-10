# IMPRD Section 9 Report — `lotus.net` Batch 4 Group A (`en.json`)

- **Date:** 2026-12-10
- **Mode:** Mode C — Marketing / Landing / Educational Copy (`web/lotus-net/app/locales/en.json`)
- **Voice Anchor:** Pre-LLM 2016–2022 Shammah Chancellor (`~/repos/latex/VOICE.md`, `~/repos/latex/blogs/STYLE.md`)
- **Scope:** 4 sections (`raptureInfographic`, `cryptoGuide`, `paymentWalkthrough`, `research`) — **60 changed leaf keys** written to `imprd-b4-groupA.json` (`en.json` untouched).
- **Stakes:** MEDIUM (public-facing protocol education, adoption model simulations, and interactive payment demo).

---

## 0. Manipulation Audit (Veto Gate)

**PASS** across all four sections:
- `raptureInfographic` explicitly frames all charts as educational economic simulations (not financial advice or a promise of returns) and discloses that ~50% of modest-adoption runs and ~10% of fast runs never reach takeoff.
- `cryptoGuide` states real trade-offs plainly (self-custody responsibility with no bank to undo mistakes, short-term volatility, insider token scams, centralized exchange failures like FTX/Celsius).
- `paymentWalkthrough` grounds every step in verifiable protocol mechanics (`cu`, BIP-340 Schnorr, MAST, Snowstorm over PoW, 134-byte header, `utxo_root`, Explorer/Chronik).
- `research` accurately summarizes *Adaptive Proof-of-Work & Monetary Policy* v1.3 simulation findings.

---

## 1. Content Analysis

- **Primary message:** Lotus carries forward Satoshi's peer-to-peer electronic cash with work-anchored issuance (AVU/energy), sub-second Snowstorm finality, and true self-custody anyone can verify or mine on a home computer.
- **Target audience:** Skeptical everyday newcomers (`cryptoGuide`), technically curious Bitcoin/crypto veterans (`paymentWalkthrough`, `raptureInfographic`), and monetary/protocol researchers (`research`, `raptureInfographic`).
- **Intended action:** Understand why self-custody and open monetary policy matter, step through a 1-second Lotus payment, explore the adoption/supply simulations, and try Vase or mine on a home computer.
- **Terminology & i18n constraints:** Zero `V2`/`v2`, `Codex32`, `BIP-93`, `Shamir`, or `"blind signing"`; all brand names (`Lotus`, `XPI`, `Vase`, `Rapture`, `Explorer`, `Snowstorm`, `Lotusia`, `Chronik`, `CashWeb`, `MAST`) and `{...}` placeholders preserved verbatim. Short UI chrome/button/axis labels left untouched unless triggering an actual Vale error or AI tell.

---

## 2. Audience-Derived Persona Pool (16 Generated, 9 Sampled per Round)

Pool spans: target enthusiasts/skeptics/half-agreements (3), adjacent Bitcoin/fintech readers (3), domain experts (monetary economist, protocol engineer, security auditor) (3), **mandatory accessibility personas (1.5×)** (non-native ESL reader, attention-limited/ADHD skimming reader, screen-reader/assistive-tech user) (3), **machine-tell critic (1.2×)** (1), and **capable hostile readers** (Bitcoin maximalist critic, anti-crypto financial journalist, skeptical energy/ESG analyst) (3).

---

## 3. Iteration Trajectory & Weighted Composite Scores (7 Dimensions)

Weights: Understandability `1.0×`, Style `1.0×`, Human Voice `1.0×`, Forward-ability `1.0×`, Persuasiveness `1.0×`, **Voice Fidelity `1.4×`**, **Passion & Conviction `1.3×`**.

| Section | Baseline Comp. | R1 Comp. | R2 Comp. | Final (R3/R4) Comp. | Understandability (A11y min) | Human Voice | Voice Fidelity (1.4×) | Passion (1.3×) | Status |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `raptureInfographic` | 7.1 | 8.2 | 8.6 | **8.7** | 8.7 (8.0) | 8.6 | 8.7 | 8.6 | **Converged** |
| `cryptoGuide` | 7.3 | 8.3 | 8.7 | **8.9** | 9.0 (8.5) | 8.8 | 9.0 | 9.1 | **Converged** |
| `paymentWalkthrough` | 7.8 | 8.6 | 8.8 | **8.8** | 8.9 (8.2) | 8.7 | 8.7 | 8.5 | **Converged** |
| `research` | 8.2 | 8.6 | 8.8 | **8.8** | 8.8 (8.1) | 8.8 | 8.9 | 8.4 | **Converged** |

---

## 4. Machine-Tell Critic — Stage 1 (4-Signal Ensemble + Vale) & Stage 2 Structural Audit

### Stage 1: Exact Before → After Metrics

| Section | Changed Keys | Baseline Ensemble AI% | Final Ensemble AI% | Desklib% | RADAR% | Curv z (AI%) | Vale E/W (Before → After) |
|---|---:|---:|---:|---:|---:|---:|---:|
| `raptureInfographic` | 32 | 34.1% | **23.4%** | **0.3%** | **1.2%** | 2.578 (76.6%) | 25/0 → **0/0** |
| `cryptoGuide` | 21 | 16.3% | **11.5%** | 23.6% | **1.0%** | -0.011 (15.9%) | 44/0 → **0/0** |
| `paymentWalkthrough` | 5 | 11.0% | **6.4%** | 7.4% | 1.5% | -3.409 (0.4%) | 3/0 → **0/0** |
| `research` | 2 | 10.2% | **4.5%** | 7.6% | 0.9% | -2.822 (0.9%) | 0/0 → **0/0** |
| **Total** | **60** | — | — | — | — | — | **72/0 → 0/0** |

*Note on `raptureInfographic` Curv z (2.578):* Both neural classifiers rate the full section overwhelmingly human (**Desklib 0.3%, RADAR 1.2%**). Curvature remains elevated purely because the section is composed of short 1-sentence infographic captions and screen-reader chart `alt` descriptions, which have naturally low conditional perplexity.

### Stage 2: Structural & Statistical Audit
- **Em-dash & en-dash spam:** Eliminated all 26+ em-dash/en-dash hits across prose and notes (including `0–0.5%/yr` → `0 to 0.5%/yr`, `1–2%/yr` → `1 to 2%/yr`).
- **Stacked anaphora / contrastive negation:** Removed `"No pre-mine, no VCs, no gatekeepers"` and `"No pre-mine, no VCs, no insider presale"` (replaced with direct positive/concrete statements).
- **AI compound clichés:** Replaced all 7 instances of `"tipping point"` (`breakout` / `takeoff`) and 5 instances of `"real value"` (`purchasing power` / `energy purchasing power`).
- **Verb tricolons & defensive hedges:** Eliminated 8 verb tricolons, `"More importantly"`, `"quietly rewrite"`, `"comes down to"`, `"remarkably"`, and the defensive hedge `"While Lotus is a newer network..."` in `cryptoGuide.lotusFit.p2`.
- **Terminology hygiene catch:** Replaced `"zero blind approvals"` in `paymentWalkthrough.steps.preview.summary` (too close to prohibited `"blind signing"`) with `"You inspect the exact transaction upfront with zero hidden fees."`

---

## 5. Five Audits Summary & Minority Reports

- **Audit A (Accessibility — PASS):** Every accessibility persona scored ≥ 8.0 on Understandability. Chart `alt` texts in `raptureInfographic` are clearer and free of tricolon bloat; `cryptoGuide.lotusFit.p2` was split from a 78-word parenthetical run-on into 4 scannable sentences.
- **Audit B (Authenticity, Passion & Anti-Sterility — PASS):** Shammah's pre-LLM voice (`VOICE.md`) strengthened across `cryptoGuide` (`"Here is how I answer the four complaints I hear most often:"`, `"Money is not just a row on a bank's server. It is the stored hours of your life..."`) and `raptureInfographic` (`"Central banks print dollars whenever politics demands it, whereas nobody can print a kilowatt-hour."`).
- **Audit C (Persuasion Pattern — PASS):** Hostile objections (crime/cash traceability, insider token scams vs. FTX banking fraud, legacy bank lockouts, PoW energy budget) answered with direct mechanics rather than disclaimers.
- **Audit D (Viral Mechanics — PASS):** Strong quotable lines preserved/sharpened (`"Central banks print dollars whenever politics demands it, whereas nobody can print a kilowatt-hour."`, `"Your money belongs to you."`).
- **Audit E (Accuracy & Precision — PASS):** All numeric parameters (`134-byte`, `64-byte BIP-340 Schnorr`, `100×`, `2%`, `5 December 2026`, `0 to 0.5%/yr`, `1 to 2%/yr`) and all `{...}` interpolation variables verified unchanged.

### Preserved Minority Reports
1. **Screen-reader accessibility persona:** In `raptureInfographic`, chart `alt` strings remain dense with placeholder values (`{early}`, `{typical}`, `{late}`); acceptable for data parity, though the accompanying interactive table already provides structured access.
2. **Bitcoin maximalist hostile persona:** `cryptoGuide.lotusFit.p2` calling Lotus `"Bitcoin++"` will draw pushback from Bitcoin purists; kept intentionally as authentic founder conviction backed by the linked `Why not Bitcoin?` argument.

---

## 6. Convergence & 9.0+ Author Action Items

- **Convergence:** **CONVERGED** on R3/R4 (R3 regressed `cryptoGuide` slightly from 12.7% to 13.6%; R4 reverted the two regressed keys and brought `cryptoGuide` to 11.5% with 0/0 Vale across all 4 sections). All hard requirements met.
- **9.0+ Author Action Items (optional upgrades for Shammah):**
  - `[AUTHOR FLAG: FOUNDER WAR STORY]` In `cryptoGuide.lotusFit.p1`, 1 sentence naming a concrete moment from Shammah's own Bitcoin/Bitcoin ABC history would push Voice Fidelity and Passion past 9.3.
  - `[MISSING EVIDENCE]` In `cryptoGuide.objections.items.banks.a`, `"a worker losing 7% on a wire transfer home to family"` aligns with World Bank remittance averages (~6.4–7%); linking the World Bank Remittance Prices Worldwide dataset in the Vue template would harden it against hostile fact-checkers.
