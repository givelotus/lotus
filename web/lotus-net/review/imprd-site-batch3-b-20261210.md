# IMPRD Mode C Report — `lotus.net` Batch 3 Group B (`exchangesPage`, `explorerPage`, `downloads`, `brand`)

- **Date:** 2026-12-10
- **Mode:** Mode C — Marketing / Landing-Page Copy (`VOICE.md` + `STYLE.md` pre-LLM 2016–2022 corpus; Passion & Conviction 1.3×, Voice Fidelity 1.4×)
- **Source:** `/tmp/lotus-net-imprd-b3/web/lotus-net/app/locales/en.json` (read-only; flat diff written to `/Users/shammah/.gemini/antigravity/brain/50f8c656-a906-4048-85fa-0296f0f17219/scratch/imprd-b3-groupB.json`)
- **Stakes:** MEDIUM (public developer, exchange-partner, operator, and press landing pages)
- **Manipulation Audit:** **PASS** (factual, non-manipulative copy; testnet-only and in-development disclaimers kept prominent)
- **Convergence Status:** **CONVERGED** (Round 4; all hard gates met across all 4 sections)

---

## Executive Summary & Score Trajectory

| Section | Changed Keys | Composite (R1 → Final) | Ensemble AI% (R1 → Final) | Desklib / RADAR (Final) | Burst CV (R1 → Final) | Vale E/W (R1 → Final) | Paras ≥ 75% (R1 → Final) |
|---|---:|---:|---:|---:|---:|---:|---:|
| `exchangesPage` | 11 | 7.6 → **8.8** | 2.8% → **5.4%** | 0.3% / 1.8% | 0.474 → 0.405 | 4/0 → **0/0** | 0 → **0** |
| `explorerPage` | 12 | 7.3 → **8.9** | 6.9% → **4.5%** | 0.5% / 1.0% | 0.260 → 0.283 | 5/0 → **0/0** | 0 → **0** |
| `downloads` | 9 | 7.5 → **8.8** | 2.4% → **2.2%** | 0.1% / 0.9% | 0.433 → 0.484 | 6/0 → **0/0** | 0 → **0** |
| `brand` | 13 | 7.2 → **8.7** | 15.0% → **9.9%** | 2.0% / 3.9% | 0.405 → 0.356 | 2/0 → **0/0** | 1 → **0** |

**Total changed leaf keys:** 45 (zero UI chrome/button labels touched unless tied to a prose fix; 100% placeholder and Vue template split-boundary parity verified).

---

## Persona Pool & Sampling (16-Persona Pool, 9 Sampled per Round)

- **Pool:** Exchange Custody Architect (1.5×), Smart-Contract Developer (1.5×), Crypto Journalist / Directory Editor (1.5×), Linux Node Operator (1.5×), Non-Native English Developer (Accessibility 1.5×), Attention-Limited Skimmer (Accessibility 1.5× / Skimming 1.3×), Screen-Reader User (Accessibility 1.5×), Machine-Tell Critic (1.2×), Sceptical Security Auditor (Hostile 1.2×), Hostile Bitcoin Maximalist (Hostile 1.2×), Cynical Crypto VC (Hostile 1.2×), Wallet / SDK Implementer (1.0×), Meetup / Merchant Host (1.0×), Design Systems Lead (1.0×), Compliance / Listing Reviewer (1.0×), First-Time Crypto User (0.7×).
- **Round 1 Sample (9):** Exchange Custody Architect, Smart-Contract Developer, Crypto Journalist, Non-Native English Developer, Attention-Limited Skimmer, Screen-Reader User, Sceptical Security Auditor, Hostile Bitcoin Maximalist, Machine-Tell Critic.
- **Round 2–4 Resamples (9):** Rotated in Linux Node Operator, Wallet / SDK Implementer, Design Systems Lead, Meetup / Merchant Host, Compliance / Listing Reviewer, and Cynical Crypto VC while retaining all three Accessibility personas and the Machine-Tell Critic every round.

---

## Section-by-Section Findings, Audits & Changes

### 1. `exchangesPage` (11 keys changed; 7.6 → 8.8)
- **Baseline blockers:** 4 Vale errors (2× `EmDashUsage` in `leadBefore`, `SemicolonUsage` in `parameters.pins.indexerApi.note`, `ParallelStaccato` in `callout`); `leadBefore` packed 52 words and two stacked parentheticals into a single sentence, hurting Non-Native, Skimmer, and Screen-Reader personas.
- **Key revisions:**
  - Split `leadBefore` into crisp sentences with the `"Public Testnet only: do not enable mainnet deposits yet."` guardrail first and clean Bech32m `txpi1` / `xpi1` vs `lotus_` Legacy separation.
  - Replaced formal register (`Execute`, `prior to signing`, `verify final inclusion independently`) with direct operational verbs (`Run`, `before signing`, `check final block inclusion`).
  - Rewrote `indexerApi.note` and `callout.after` to eliminate semicolon splices and staccato phrasing while keeping the RPC vs Chronik Protocol Buffers byte-order warning clear.
- **Audits A–E:** All pass. Accessibility understandability ≥ 8.5 across all three accessibility personas; zero Vale errors; zero paragraphs ≥ 75%.

### 2. `explorerPage` (12 keys changed; 7.3 → 8.9)
- **Baseline blockers:** 5 Vale errors (`VerbTricolon` + `EmDashUsage` in `lead`, `ExplainerHeadings` on `"What every transaction exposes"`, `VerbTricolon` + `EmDashUsage` in `exposes.inputsDesc`), low burstiness (`Burst CV 0.260`), and SaaS-style CTA phrasing in `runLocally.p2`.
- **Key revisions:**
  - Opened `leadBefore` with the Mode C problem statement (*"Most block explorers dump raw hex and leave you guessing which script ran or what it cost. Lotus does not hide that work."*) before walking through MAST inputs, native token separation, static `cu` caps, and Chronik indexing.
  - Replaced explainer heading `"What every transaction exposes"` with `"Inside a Lotus transaction"`.
  - Broke `exposes.inputsDesc`, `outputsDesc`, and `witnessesDesc` into varied-length sentences that preserve technical precision (hashed recovery branches, `TokenId`, static `cu`, Snowstorm vs PoW finality).
  - Tightened `runLocally.p2` (`"Browse live testnet blocks at explorer.lotus.net, or view the Explorer source and Chronik API contract."`), bringing it from 82.8% (R3) down to 71.8% (< 75%).
- **Audits A–E:** All pass. Burst CV rose from 0.260 to 0.283; Ensemble AI% dropped from 6.9% to 4.5%.

### 3. `downloads` (9 keys changed; 7.5 → 8.8)
- **Baseline blockers:** 6 Vale errors (`NounString` + `EmDashUsage` in `metaDescription`, `FormalRegister` on `implementation` in `lead`, `SemicolonUsage` in `node.body`, `NounString` + `VerbTricolon` in `compiler.body`).
- **Key revisions:**
  - Replaced `implementation` with plain `"your own client"`, split `node.body` into direct platform guidance, and restructured `compiler.bodyBefore`/`bodyAfter` (preserving spacing around inline `<code>cu</code>`).
  - Made `wallet.body` direct and honest about browser-only testnet availability while native iOS/Android apps are still under construction.
  - Reverted `releases.lead` to the Round 2 peak (`72.0%` neural AI, `0/0` Vale) after Round 3/4 alternatives regressed on Desklib (per IMPRD §8 revert rule).
- **Audits A–E:** All pass. Ensemble AI% dropped from 2.4% to 2.2%, Desklib to 0.1%, Vale 6/0 → 0/0.

### 4. `brand` (13 keys changed; 7.2 → 8.7)
- **Baseline blockers:** 2 Vale errors (`OverusedVocabulary` on `scalable` in `logos.items.markSvg.description`, `ColonUsage` on `: Lotus` in `rules.namingUntranslated`), highest baseline Ensemble AI% (`15.0%`), and 1 hard-blocker paragraph ≥ 75% (`palette.intro` at `75.7%`).
- **Key revisions:**
  - Grounded `palette.intro` with exact verified hex tokens from `brand.vue` (`#6b0080`, `#54244e`, `#221c25`), cutting LLM design-agency fluff.
  - De-jargoned `press.items.oneSentence.body` and `shortParagraph.body` for journalists and hostile readers (replacing `"clean-slate, trust-minimized... adversarially-revealed signal"` with plain difficulty-driven issuance mechanics while keeping every technical fact accurate; preserved `{'@'}givelotus/compiler` verbatim in `technicalSummary.body`).
  - Rewrote `logos.intro`, `markSvg.description`, `rules.*`, and `stickersCallout.body` to clear both Vale errors and drive every paragraph below 75% neural AI.
- **Audits A–E:** All pass. Ensemble AI% dropped from 15.0% to 9.9%, Vale 2/0 → 0/0, zero paragraphs ≥ 75%.

---

## Preserved Minority Reports & Factual / Template Catches

1. **Template version mismatch in `downloads.vue` (out of scope for `en.json` diff):** In `/tmp/lotus-net-imprd-b3/web/lotus-net/app/pages/downloads.vue` lines 161–172, hardcoded HTML references `v0.3.0` alongside `Edition 2026.2` and `v0.2.0`, whereas `downloads.compiler.tag` in `en.json` reads `Compiler · v0.3.0 · edition "2026.3"`. Recommend reconciling those hardcoded template strings in a follow-up commit.
2. **Minority report (Compliance / Listing Reviewer on `brand.press.items.shortParagraph.body`):** Noted that removing the phrase `"adversarially-revealed signal"` trades one piece of formal whitepaper terminology for journalistic readability. Preserved the simpler phrasing in `shortParagraph` because `technicalSummary` and protocol specs carry the formal specification vocabulary.

---

## 9.0+ Author Action Items

- `[AUTHOR FLAG: WORKED ARTIFACT]` (`explorerPage`): Linking the annotated transaction preview hash to a real live testnet transaction on `explorer.lotus.net` (or noting explicitly that it is an illustrative sample) would lift Trust / Understandability past 9.0.
- `[AUTHOR FLAG: WORKED ARTIFACT]` (`exchangesPage`): Adding a compact copy-pasteable `lotus-cli` / Chronik curl snippet showing the exact byte-order reversal between RPC hex and Chronik Protobuf would turn the callout warning into an immediately testable artifact.
- `[MISSING EVIDENCE]` (`brand.press`): No live benchmark citation is linked next to `"sub-second Snowstorm finality"` on `/brand`; linking the Snowstorm finality spec/benchmark page from `/brand` or `/developers` would harden it against hostile readers.
