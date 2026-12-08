# Gameplan Open Utility Flywheel — IMPCD v3 Review Record

**Date:** 2026-12-05  
**Target:** `web/lotus-net/app/pages/gameplan.vue`  
**Method:** IMPCD v3.0.0 (2 iterations to convergence; single-model limitation noted — independent code/browser verification follows in QA).

## Author Intent & Guardrails
1. Present Lotus's real-world open utility flywheel on `/gameplan/`: **Earn (`LearnGains`) → Hold & Pay (`Lotus Vase`) → Spend on Everyday Essentials (Open-Source White-Label Prepaid Data/Electricity/eSIM Top-Up) → Open Web Commerce & AI APIs (`x402` + Independent Publishers/Classifieds/Auctions)**.
2. Embed the public-safe infographic (`public/assets/gameplan/lotus-real-world-flywheel.{avif,webp,jpg}`) with `<figcaption>` and accessible `<details>` text transcript.
3. Strict brand & legal separation: zero mention of Maison Marquee, PairAmour, internal USD profit subsidies, investment returns, or XPI price expectations.
4. Honest status tagging: distinguish **Live today** vs **Beta** vs **Open-source roadmap** accurately against actual repo code.

## Claim Ledger (Converged — Iteration 2)
- **C01 [locked]:** Lotus is an open-source, non-custodial digital cash network; anyone can build apps or accept XPI without permission.
- **C02 [locked]:** **LearnGains** (`learngains.com`, **Live today**) is a free, 3G-friendly spaced-repetition learning app whose optional Earn XPI mode distributes a floating XPI pool funded by opt-in research/data tasks and sponsors (no guaranteed fixed USD wage).
- **C03 [locked]:** **Lotus Vase** (Web & mobile, **Live today**) and **Rapture** let users hold their own keys and pay directly from a phone without a bank account or international card.
- **C04 [locked]:** **BidEnvelope** (`bidenvelope.com`, **Live today**) supports optional XPI settlement via `browser-connect/1`; **FairGazette** (`fairgazette.com`, **Live today**) is an independent zero-tracking news broadsheet with optional XPI support on its roadmap; **FairClassifieds** (**Beta**) builds in an XPI listing discount; **Explorer v2** (**Live today**) publishes open chain data and reference metrics.
- **C05 [locked]:** **White-Label Prepaid Top-Up** (**Open-source roadmap**) will let any independent merchant self-host a digital-goods checkout for prepaid mobile data, airtime, electricity tokens, and travel eSIMs — strictly prepaid digital goods, never cash remittance or money transmission.
- **C06 [locked]:** **`x402-lotus`** (**Open-source roadmap**) will add HTTP `402 Payment Required` pay-per-call support (with prepaid POP session tokens) for developers and AI agents.
- **C07 [locked]:** Honest limits: XPI's buying power varies; test XPI has no cash value; nothing on `/gameplan/` is a price forecast or guaranteed wage.

## Key Iteration-1 Findings Resolved in Iteration 2
1. **[Severity 9 — Legal/Compliance]:** Added explicit honest-limit disclosure under the flywheel stating rewards float with funded pools (no guaranteed wage) and prepaid top-up tools sell digital goods only (never cash remittance).
2. **[Severity 8 — Accuracy]:** Corrected `FairGazette` status so we never claim XPI billing is live there today — explicitly tagged **Live today · optional XPI on roadmap**, `FairClassifieds` as **Beta**, and Top-Up / `x402` as **Open-source roadmap**.
3. **[Severity 7 — Accessibility]:** Added explicit `width`/`height` (zero CLS), AVIF (59 KB) + WebP (89 KB) + JPG fallback, concise `alt`, `<figcaption>`, and `<details>` full text transcript.

**Stop Rule:** Fixed point reached at Iteration 2 (0 unresolved findings with severity ≥ 7).
