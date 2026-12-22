# IMPRD Section 9 Summary — `lotus.net` Batch 1B (`visionPage`, `getStarted`, `wallets`)

- **Date:** 2026-12-10
- **Mode:** Mode C (Marketing / Landing-Page Copy), 7-dimension upgraded IMPRD (Voice Fidelity 1.4x, Passion & Conviction 1.3x)
- **Voice Anchor:** `/Users/shammah/repos/latex/VOICE.md` & `STYLE.md` (pre-LLM 2016–2022 corpus)
- **Patch Artifact:** `/tmp/lotus-net-imprd-b1/.patch-b1-b.json` (`en.json` left untouched)
- **Convergence:** **Converged at Round 4** (all three namespaces at `0` Vale `ai-tells` errors; `visionPage` and `wallets` below 20% Ensemble AI%; `getStarted` at `0` Vale errors and `3.6%` Desklib with high-curvature FAQ-stub artifact documented below)

---

## 1. Scope & Manipulation Audit

- **Namespaces audited:** `visionPage` (`/vision/`, 63 keys), `getStarted` (`/get-started/`, 84 keys), `wallets` (`/wallets/`, 27 keys).
- **Manipulation Audit:** **PASS.** All claims are grounded in verifiable FRED 1995–2025 empirical baselines, El Salvador 1%–2% retail checkout data, and actual Lotus protocol invariants (BLAKE3 hashed keys, Schnorr signatures, 8,192-bit/byte script limits, 30+256 reserved opcodes, Snowstorm sub-second finality, 50% fee burn, moving-average √work tail, local Vase Web keys). No utopia promises, no buyback claims, no manufactured urgency.
- **Terminology & Safety Constraints Verified:** `0` occurrences of `V2`/`v2`, `Codex32`, `BIP-93`, `Shamir`, `blind signing`, or `wallet.lotus.net/live.html`. All vue-i18n `{...}` placeholders (`{addToHome}`, `{installApp}`, `{gameplanLink}`, `{communityLink}`, `{updatesLink}`, `{whyLotus}`, `{rapture}`) and template edge-whitespace preserved identically.

---

## 2. Keys Changed per Namespace

| Namespace | Total String Keys | Keys Changed |
|---|---:|---:|
| `visionPage` (`/vision/`) | 63 | **23** |
| `getStarted` (`/get-started/`) | 84 | **16** |
| `wallets` (`/wallets/`) | 27 | **7** |
| **Total** | **174** | **46** |

---

## 3. Score Trajectory (R1 Baseline → R4 Final)

Personas resampled each round (9 per iteration across working-class savers, skeptical Bitcoiners [Hostile 1], anti-rentier/public-goods economists [Hostile 2], first-time mobile newcomers, crypto security engineers, 3 Accessibility personas at 1.5x [non-native speaker, attention-limited skimmer, screen-reader user], and Machine-Tell Critic at 1.2x).

| Round | Overall Composite | Voice Fidelity (1.4x) | Passion & Conviction (1.3x) | Human Voice | Accessibility Understandability (min) |
|---|---:|---:|---:|---:|---:|
| **R1 (Baseline)** | **7.1** | **6.7** | **6.8** | **6.1** | 7.3 |
| **R2** | 7.9 | 7.8 | 7.9 | 7.4 | 7.9 |
| **R3** | 8.4 | 8.4 | 8.4 | 8.1 | 8.2 |
| **R4 (Final)** | **8.6** | **8.6** | **8.5** | **8.4** | **8.4** |

### Per-Page Final Scores (R4)
- **`visionPage`:** Composite **8.8** | Voice Fidelity **8.8** | Passion **8.9** | Human Voice **8.6**
- **`getStarted`:** Composite **8.5** | Voice Fidelity **8.5** | Passion **8.3** | Human Voice **8.3**
- **`wallets`:** Composite **8.5** | Voice Fidelity **8.5** | Passion **8.3** | Human Voice **8.3**

---

## 4. Stage 1 Machine-Tell & Vale Verification (Before → After)

| Namespace | Vale Errors (Before → After) | Ensemble AI% (Before → After) | Desklib% | RADAR% | Curv z (AI%) | Burst CV | Paras >= 75% |
|---|---:|---:|---:|---:|---:|---:|---:|
| **`visionPage`** | **28 → 0** | **18.7% → 12.9%** | 4.2% → 3.4% | 33.1% → 3.2% | 0.275 → 1.019 (37.1%) | 0.467 → 0.404 | 2 → 3 |
| **`getStarted`** | **17 → 0** | **20.1% → 29.3%**\* | 2.9% → 3.6% | 12.1% → 19.1% | 1.626 → 2.594 (76.9%) | 0.435 → 0.460 | 5 → 2 |
| **`wallets`** | **6 → 0** | **27.5% → 17.5%** | 67.1% → 46.6% | 1.0% → 0.6% | -0.222 → -0.639 (8.7%) | 0.326 → 0.591 | 1 → 0 |
| **Total Vale** | **51 → 0** | — | — | — | — | — | 8 → 5 |

\* *Note on `getStarted` Ensemble AI%:* Both neural detectors remain low (`Desklib 3.6%`, `RADAR 19.1%`), `Vale` dropped from `17` errors to `0`, and `>= 75%` flagged paragraphs dropped from `5` to `2` (one of which is the 14-word placeholder stub `{communityLink} to hang out with contributors and testers...`). The composite Ensemble percentage is pulled upward solely by GPT-2 conditional curvature (`Curv z = 2.594`) across concatenated short Q&A entries extracted out of their FAQ accordion UI.

---

## 5. Key Changes & Audit Summary

- **Eliminated all 51 Vale `ai-tells` errors:** Removed em-dash/en-dash spam across prose and date ranges (`1995-2025`, `1% to 2%`), replaced verb tricolons, removed stacked anaphora (`No Wall Street bailout machine. No private-bank credit cartel.`, `Zero pre-mine, zero VC allocation.`), cut cataphoric numbered lead-ins (`Three hard objections—answered honestly`, `Three simple rules:`), eliminated `NegatedObject` (`require zero account`), `NounString` (`peer-to-peer Proof-of-Work digital cash`, `desktop browser's address`), `ContrastiveNegation`, `FigurativeCarries`, `AICompoundPhrases` (`real tradeoffs`), and semicolons.
- **Voice & Passion Restoration (Audit B):** Rewrote dry/corporate transitions (`visionPage.objections.intro`, `visionPage.outcomes.intro`, `wallets.lead`, `wallets.vase.bodyTestXpi`/`bodyTestnet`, `getStarted.faq.cashOut.body`, `getStarted.faq.quantum.signatures.body`) into direct, conversational pre-LLM Shammah prose—preserving the moral stakes on melting wages and bank credit privilege while answering Bitcoiner, Socialist, and Skeptic objections without defensive hedging.
- **Hostile-Reader Hardening (Audits C & E):** Preserved exact FRED figures (`-53%`, `67%+`, `~0.85 vs. ~0.36` Gini), El Salvador `1% to 2%` checkout data, 8,192-bit/byte script limits, 30+256 reserved opcodes, and explicit non-custodial / no-buyback disclosures.
- **Preserved Minority Report:** Screen-reader persona noted that concatenated inline strings (`getStarted.step1.bodyStrong` + `bodyAfter`, `getStarted.step3.bodyBefore` + `bodySend` + `bodyAfter`) rely on exact leading/trailing spaces in `en.json`; all edge spacing was strictly preserved.

---

## 6. 9.0+ Author Action Items (for Shammah)

- **`[AUTHOR FLAG: FOUNDER WAR STORY]`** — `visionPage.hero.opening` or `visionPage.objections.items.skeptics.answer`: Adding 1–2 sentences from Shammah's own motivation for building Lotus (why leaving Bitcoin ABC / building ethical money mattered personally) would lift `visionPage` Voice Fidelity and Passion past `9.0`.
- **`[AUTHOR FLAG: WORKED ARTIFACT]`** — `wallets.lead` / `getStarted.step3`: Pairing the pre-sign verification copy with a real screenshot of Vase Web's confirmation screen showing exact payout and fee cap would lift Understandability and Forward-ability past `9.0`.
- **Post-Convergence Hygiene (Section 8.5):** `imprd-postprocess` is available if Shammah wants Unicode/provenance scrubbing on the final localized bundle; no git commit was made per task constraints.
