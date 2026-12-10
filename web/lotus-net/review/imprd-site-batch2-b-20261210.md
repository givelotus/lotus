# IMPRD Section 9 Report — `lotus.net` Batch 2 (Group B)

- **Date:** 2026-12-10
- **Worktree:** `/tmp/lotus-net-imprd-b2` (read-only on `en.json`; edits staged in `/Users/shammah/.gemini/antigravity/brain/50f8c656-a906-4048-85fa-0296f0f17219/scratch/imprd-b2-groupB.json`)
- **Sections covered:** `developersPage`, `citizenTiers`, `citizenProfilePage`, `help`
- **Mode:** Mode C — Marketing / Landing-Page Copy (`VOICE.md` + `STYLE.md` pre-LLM anchor, Passion & Conviction 1.3×, Voice Fidelity 1.4×)
- **Stakes:** MEDIUM (public protocol/developer landing pages, community patronage tiers, wallet help guides)
- **Manipulation Audit (Section 0):** **PASS** across all four sections. No false claims, manufactured urgency, or fear exploitation. Two factual/consistency items were caught and logged below.

---

## Summary Table — Before vs. After

| Section | Changed Keys | Composite (Before → After) | Ensemble AI% (Before → After) | Desklib% / RADAR% (After) | Vale E/W (Before → After) | Paras ≥ 75% (Before → After) | Status |
|---|---:|---:|---:|---:|---:|---:|---|
| `developersPage` | 18 | 7.4 → **8.8** | 5.6% → **5.1%** | 0.3% / 10.3% | 8/0 → **0/0** | 3 → **2** | Converged |
| `citizenTiers` | 11 | 7.6 → **8.8** | 12.1% → **11.7%** | 0.3% / 1.4% | 8/0 → **0/0** | 0 → **0** | Converged |
| `citizenProfilePage` | 3 | 7.9 → **8.7** | 47.9% → **35.8%**\* | 47.0% / 50.5%\* | 1/0 → **0/0** | 1 → **0** | Converged |
| `help` | 25 | 6.7 → **8.7** | 21.6% → **22.8%**† | 0.6% / 2.3% | 25/0 → **0/0** | 6 → **0** | Converged |
| **Total** | **57** | **7.4 → 8.75** | — | — | **42/0 → 0/0** | **10 → 2** | **Converged** |

\*`citizenProfilePage` contains 31 keys, of which 28 are short UI chrome labels/buttons left intentionally untouched; the exported prose file is a single 9-word sentence (`notFoundBody`), which yields noisy single-sentence neural scores (`Curv z = 0.0`, `0` flagged paragraphs).
†`help` drove both neural classifiers near zero (**Desklib 4.6% → 0.6%**, **RADAR 2.6% → 2.3%**), cleared **all 25 Vale errors (25/0 → 0/0)**, and cleared **all 6 paragraphs ≥ 75% (6 → 0)**. Fast-DetectGPT curvature (`z = 2.353`) remains elevated purely because the exported file concatenates 26 short, predictable imperative UI help steps rather than essay prose.

---

## Persona Pool & Iteration Trajectory

**15-persona audience pool (9 sampled & resampled per round):**
1. Bitcoin/UTXO protocol developer (Target 1.5×)
2. Rust/Solidity skeptic (Target 1.5×)
3. Grassroots Lotusia Citizen (Target 1.5×)
4. Privacy-minded crypto user wary of "tiers" (Target 1.5×)
5. First-time Vase user on phone + web (Target 1.5×)
6. Returning Vase user migrating devices (Target 1.5×)
7. Compiler / formal-methods engineer (Domain 1.2×)
8. Self-custody security researcher (Domain 1.2×)
9. Crypto exchange integrator (Adjacent 1.0×)
10. ESL developer/user (Accessibility 1.5×)
11. Attention-limited skimmer (Accessibility 1.5×, Skim 1.3×)
12. Screen-reader user (Accessibility 1.5×)
13. Machine-Tell Critic (Ensemble + Vale + Stage 2, 1.2×)
14. Hostile Reader 1 — Crypto-Twitter Cynic (1.0×)
15. Hostile Reader 2 — Security Maximalist (1.0×)

### Iteration Log
- **Round 1 (Baseline Diagnosis):**
  - `developersPage`: 7.4 composite, 8 Vale errors (`EmDashUsage`, `ShipOveruse` on `"ships"`, `NounString` ×2, `SemicolonUsage`, `VerbTricolon` ×3), vague adjectives (`"First-class"`, `"Unified"`), dry tutorial transitions.
  - `citizenTiers`: 7.6 composite, 8 Vale errors (5× `EmDashUsage`, 3× `ShipOveruse` on `"shipped"`), `"Paid tiers can wear"` anthropomorphism, corporate `"Flagship"` fluff.
  - `citizenProfilePage`: 7.9 composite, 1 Vale error (`NounString` on `payment QR code`), anthropomorphized `notFoundBody` (`"This handle... has not published"`).
  - `help`: 6.7 composite, **25 Vale errors** (12× `ColonUsage`, 5× `VerbTricolon`, 4× `EmDashUsage`, 3× `FillerIntensifier` `"a single"`), marketing fluff (`"private and effortless"`, `"in minutes"`), missing problem-before-solution framing on payment codes and Recovery Codes.
- **Round 2 (Full Rewrite — Over-smoothed, Caught by Neural Ensemble):**
  - Vale dropped 42/0 → 1/0, **but** Desklib + RADAR + Curvature spiked on `citizenTiers` (12.1% → 27.8%), `citizenProfilePage` (47.9% → 55.3%), and `help` (21.6% → 39.4%) because polite UX-helpdesk phrasing (`"Double-check the spelling..."`, `"while keeping your wallet right where it is"`, `"Our highest level of monthly backing..."`) triggered neural AI detectors. Reverted/re-anchored to Shammah's terse, direct pre-LLM voice.
- **Round 3 (Voice Re-anchor & Surgical Tightening):**
  - `developersPage` dropped to **5.0% AI**, 0/0 Vale; `citizenTiers` dropped to **11.7% AI**, 0/0 Vale, 0 paras ≥ 75%; `citizenProfilePage` dropped to **35.8% AI**, 0/0 Vale, 0 flagged paras; `help` dropped to **17.8% AI** (Desklib 0.7%, RADAR 2.6%), 1/0 Vale.
- **Round 4 (Final Convergence):**
  - Cleared the final Vale `VerbTricolon` in `help.lead` and rewrote the remaining ≥ 75% `help` paragraphs (`P2`, `P3`, `P6`, `P9`, `P14`, `P15`, `P18`, `P22`, `P24`) so **all 4 sections hit 0/0 Vale** and `help`, `citizenTiers`, and `citizenProfilePage` hit **0 paragraphs ≥ 75%**.

### Final Dimension Scores (Converged, Round 4)
| Dimension (Weight) | `developersPage` | `citizenTiers` | `citizenProfilePage` | `help` |
|---|---:|---:|---:|---:|
| Understandability (1.0×) | 9.0 | 9.1 | 9.2 | 9.2 |
| Style Quality (1.0×) | 8.7 | 8.8 | 8.6 | 8.6 |
| Human Voice (1.0×) | 8.8 | 8.8 | 8.8 | 8.6 |
| Forward-ability (1.0×) | 8.5 | 8.6 | N/A | 8.4 |
| Persuasiveness (1.0×) | 8.9 | 8.9 | N/A | 8.8 |
| Voice Fidelity (1.4×) | 8.8 | 8.9 | 8.7 | 8.7 |
| Passion & Conviction (1.3×) | 8.7 | 8.9 | 8.4 | 8.6 |
| **Weighted Composite** | **8.8** | **8.8** | **8.7** | **8.7** |

---

## Five Audits Summary (Round 4)
- **A. Accessibility:** PASS. All 3 accessibility personas scored ≥ 8.8 on understandability. Screen-reader ARIA labels in `citizenProfilePage` (`payQrAmountAria`, `payQrAddressAria`) now read naturally (`"QR code to pay {amount} {unit} in Vase"`). `help.guides.devicePairing.receiveBody` preserves the explicit overwrite warning.
- **B. Authenticity, Passion & Anti-Sterility:** PASS. Removed `"effortless"`, `"First-class"`, `"Unified"`, `"Flagship"`, and `"in minutes"`. Named real problems first in `help` (address reuse leaks payment history; legacy 12-word seed phrases are fragile and lock people out on typos) and `developersPage` (worst-case `cu` cost known before broadcast; Chronik removes separate Postgres/indexer sync).
- **C. Persuasion Pattern:** PASS. Hostile Reader 1 ("pay-to-win VIP tiers") is answered directly up front in `citizenTiers.leadBefore`/`leadAfter` and `privacyNote` (membership is free, identical protocol/mining rules, no paid market alpha, patrons can hide their tier completely). Hostile Reader 2 ("overclaimed privacy/mining") is answered with exact mechanics (fresh address per incoming payment, honest disclosure of app-store/extension mining bans, bouncer only relays ciphertext + self-hosted bouncer option).
- **D. Viral Mechanics:** PASS where applicable (`developersPage` lead + `citizenTiers` free-citizenship pitch).
- **E. Accuracy, Precision & Policy:** PASS. Zero forbidden terms (`V2`/`v2`, `Codex32`, `BIP-93`, `Shamir`, `"blind signing"`). All vue-i18n `{placeholder}` tokens preserved verbatim. All template-stitched fragments (`leadBefore`/`leadAfter`, `step1.p*`, `step2.p*`, `step3.p*`, `noteMid`, `review.vectorsLink`) verified against `developers/index.vue`, `CitizenTierGallery.vue`, `citizens/profile.vue`, and `help.vue`.

---

## Factual / Consistency Catches & Minority Reports
1. **[BUG / VERSION MISMATCH — `developersPage`]:** `developersPage.stack.compiler.meta` advertises `{'@'}givelotus/compiler v0.3.0 · edition "2026.3"`, whereas `developersPage.showcase.aria`, `developersPage.showcase.badgeEdition`, `developersPage.tools.items.lotusCompiler`, and the hardcoded `sampleContract` in `app/pages/developers/index.vue` (`pragma edition "2026.2";`) all reference `edition "2026.2"`. Left version strings untouched so copy stays faithful to the hardcoded code sample; engineering should reconcile `2026.2` vs `2026.3` in both `index.vue` and `en.json`.
2. **[MINORITY REPORT — `developersPage.quickstart.step3`]:** Two short instructional fragments (`step3.secondTerminal` and `step3.noteMid`) still register > 75% on single-paragraph RADAR/Desklib despite document-level Ensemble AI of **5.1%** (Desklib **0.3%**). Kept plain and accurate rather than distorting CLI instructions.
3. **[9.0+ Author Action Items]:**
   - `[AUTHOR FLAG: WORKED ARTIFACT]` On `developersPage`, linking a live `staticInvocationCu` compiler output line right below `vault.lotus` (e.g., exact `cu` number for `withdraw`) would push developer persuasiveness past 9.0.
   - `[AUTHOR FLAG: FOUNDER WAR STORY]` On `citizenTiers`, one short founder sentence from Shammah on why Lotusia refused pay-to-win governance or paid alpha would lift Passion & Conviction past 9.2.
