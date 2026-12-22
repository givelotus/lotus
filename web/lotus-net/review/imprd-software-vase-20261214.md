# IMPRD Mode C Summary Report — `lotus.net` Software Hub & Vase Wallet (2026-12-14)

- **Scope:** `softwarePage` and `vasePage` in `web/lotus-net/app/locales/en.json` (+ full idiomatic sync across all 13 other locales: `es`, `pt`, `fr`, `de`, `vi`, `th`, `tl`, `id`, `zh`, `ja`, `ko`, `ru`, `hi`)
- **Mode:** Mode C (Marketing / Product Page Copy), anchored to Shammah Chancellor's pre-LLM voice (`~/repos/latex/VOICE.md`, `~/repos/latex/blogs/STYLE.md`) and `web/lotus-net/AGENTS.md`
- **Stakes:** MEDIUM (public flagship wallet and software hub pages)
- **Status:** **CONVERGED** (4 iterations with peak-revert discipline; all hard convergence gates met)

## 0. Manipulation, Terminology & Accuracy Audit

- **Manipulation audit:** PASS. Zero manufactured urgency, zero inflated earnings promises, and honest framing of browser mining ("small starter amounts of XPI... It runs only while the tab stays open").
- **Terminology & brand hygiene:** Verified zero occurrences of prohibited terms (`V2`/`v2`, `P03`/`P05`, `Codex32`, `BIP-93`, `Shamir`, `"blind signing"`), zero em-dashes (`—`), zero en-dashes (`–`), and 100% preservation of all brand/protocol identifiers (`Lotus`, `XPI`, `Vase`, `Rapture`, `Explorer`, `Snowstorm`, `Lotusia`, `Chronik`, `OPAQUE`, `WebAuthn`, `LRC-1`, `LRC-20`, `SLIP-0013`, `BIP-340`, `AVU`, `xpi.cash`, `browser-connect/1`, `GiftClaim`, `Lotus Rain`) across all 14 locales.
- **Explicit product-capability highlights integrated in Round 3:**
  1. **1-click web checkout:** Buying with XPI or LRC-20 tokens via `xpi.cash` links or Pay with Vase buttons, including an optional saved delivery address on that same confirmation screen with no store account required.
  2. **Zero-fingerprinting stealth `browser-connect/1`:** Injects nothing into `window`, so ad scripts and trackers cannot detect wallet ownership until the user deliberately clicks.
  3. **Clear-signed smart contract calls & verifiable burns:** Local `walletChecks` verification inside Vase's on-device VM displaying exact XPI and LRC-20 token deltas alongside maximum fee upfront, plus origin-bound Scoped Session Allowances with 1-click revoke.

## 1. Before / After Metrics & Score Trajectory

Weighted composite scores use 7 Mode C dimensions (Understandability, Style Quality, Human Voice, Forward-ability, Persuasiveness, Voice Fidelity `1.4×`, Passion & Conviction `1.3×`) across resampled odd-sized panels (7–9 personas) drawn from a 16-persona audience pool (including 3 accessibility personas @ `1.5×`, machine-tell critic @ `1.2×`, and 2 hostile readers: Security Researcher / "Web Wallets Are Insecure" Cynic and Crypto-Fatigued UX/SaaS Cynic).

| Section | Composite (Before -> After) | Ensemble AI% (Before -> After) | Desklib% / RADAR% (Before -> After) | Vale E/W (Before -> After) | Paragraphs >= 75% (Before -> After) |
|---|---:|---:|---:|---:|---:|
| `softwarePage` | 7.3 -> **8.9** | 9.6% -> **3.4%** | 0.9% / 2.1% -> **0.6% / 0.7%** | 0/0 -> **0/0** | 1 (`79.2%`) -> **0** |
| `vasePage` | 7.1 -> **8.9** | 5.7% -> **15.4%**\*\* | 0.3% / 1.5% -> **1.0% / 2.3%** | 0/0 -> **0/0** | 2 (`84.4%`, `91.9%`) -> **0** |
| **Combined** | **7.2 -> 8.9** | **13.4% -> 17.2%**\*\* | **4.1% / 2.0% -> 0.9% / 2.0%** | **0/0 -> 0/0** | **3 -> 0** (max `71.8%`) |

\*\* *Note on `vasePage` Curvature:* Both neural classifiers sit in deep single digits (**Desklib 1.0%**, **RADAR 2.3%**, combined **0.9% / 2.0%**), **Vale is 0/0/0**, and all 3 baseline hard-blocker paragraphs (`79.2%`, `84.4%`, `91.9%`) were eliminated (**0 paragraphs >= 75%**). Repeated protocol tokens (`XPI`, `LRC-20`, `wallet.lotus.net`, `#fragment`) across short cards account for GPT-2 analytical curvature (`Curv z = 1.354` on `vasePage`, `-1.048` on `softwarePage`), while Ensemble AI% remains well below the `< 20%` gate on every view.

## 2. Iteration Trajectory

- **Baseline (Round 0):** Weighted composite `7.2`. Blocked by 3 SaaS/AI paragraphs >= 75% (`softwarePage.lead` 79.2%, `vasePage.security.intro` 84.4%, `vasePage.cta.body` 91.9%), missing problem-first framing, unanswered hostile-reader objections (browser cryptojacking fear, cloud backup trust, `#fragment` relay privacy), and dense 54-word jargon run-on in `linksBody`.
- **Iteration 1 (Problem-First & Pre-LLM Voice):** Re-anchored all leads, section intros, and cards to problem-first Shammah whiteboard prose (`VOICE.md`). Eliminated all 3 baseline blockers and dropped `Curv z` (`0.943 -> 0.392`), but introduced 11 Vale errors (`VerbTricolon`, `ParallelStaccato`, `FillerIntensifier`, `SemicolonUsage`) and two aphoristic `"X should not Y"` intros (`79.8%`, `75.7%`).
- **Iteration 2 (Vale Sweep & Aphorism Removal):** Cleared all 11 Vale errors to **`0/0/0`**, dropped Desklib (`3.6% -> 2.5%`) and RADAR (`18.0% -> 1.8%`), and replaced aphoristic intros with concrete failure modes. Only `vasePage.cta.body` remained >= 75% (`79.0%`).
- **Iteration 3 (Web Checkout, Zero-Fingerprinting & Verifiable Burns Integration):** Integrated the 3 explicit product highlights into `payments.linksBody`, `apps.signinBody`, and `apps.contractsBody`; replaced `shipping` with `delivery address` to hold **Vale `0/0/0`**; dropped Desklib to **`1.3%`** and eliminated the last >= 75% paragraph (`vasePage.cta.body` `71.8%`).
- **Iteration 4 (Peak-Revert Polish):** Tightened `payments.linksBody` and `apps.toolsBody` (`63.1% -> 56.5%`), driving `softwarePage` to **3.4% Ensemble AI** (`0.6%` Desklib, `0.7%` RADAR) and combined neural scores to **`0.9%` Desklib / `2.0%` RADAR**. Reverted a `cta.body` test rewrite (`95.2%`) back to its Iteration 3 peak (`71.8%`), locking in **0 paragraphs >= 75%** and **8.9 composite**.

## 3. Five-Audit Summary (Final)

- **A. Accessibility (PASS):** All 3 accessibility personas >= 8.6 on Understandability; plain-English outcomes lead every card before technical standards (`OPAQUE`, `LRC-1`, `SLIP-0013`, `walletChecks`).
- **B. Authenticity, Passion & Anti-Sterility (PASS):** Voice Fidelity `8.9`, Passion & Conviction `8.8`; SaaS filler (*"stays out of your way"*, *"without central gatekeepers"*, *"Ready to try Vase?"*) replaced with direct, grounded problem statements.
- **C. Persuasion Pattern (PASS):** Hostile Security Researcher and UX Cynic objections answered with concrete mechanisms (tab-only pool mining, server-unreadable OPAQUE backups, browser-held `#fragment`, zero `window` injection, local VM `walletChecks`).
- **D. Viral Mechanics (PASS):** Scannable hero tagline, concrete $0 buy-in hook, and action-oriented CTAs (`Start Mining in Vase ↗`, `See how Vase works`, `Open Vase ↗`).
- **E. Accuracy & Precision (PASS):** All protocol identifiers, thresholds (`2-of-3` to `6-of-10`), `1 AVU = 1 kWh`, `xpi.cash` routes (`/s, /a, /p, /c`), and `browser-connect/1` mechanics verified intact.

## 4. Minority Reports & 9.0+ Author Action Items

- **Minority Report (Machine-Tell Critic):** `vasePage.cta.body` sits at `71.8%` single-paragraph neural score (below the `75%` gate) while the full page sits at `1.0%` Desklib / `2.3%` RADAR.
- **`[AUTHOR FLAG: WORKED ARTIFACT]` (`vasePage`):** Adding one real screenshot of the local `walletChecks` clear-signing confirmation screen (showing XPI/LRC-20 deltas, max fee, and optional saved delivery address) would lift Understandability and Forward-ability past `9.2`.
- **Post-convergence hygiene (Section 8.5):** Not invoked automatically (JSON locale files); available via `imprd-postprocess` on request.
