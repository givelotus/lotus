# IMPRD Section 9 Review Report — Essays 04 & 05 (Pre-LLM Voice Re-Anchor)

- **Date:** 2026-12-10
- **Methodology:** 7-dimension IMPRD (re-anchored Dec 2026 to Shammah Chancellor's pre-LLM 2016–2022 voice in `VOICE.md` and `blogs/STYLE.md`) + default `imprd-postprocess` (no `--rephrasy` — technical writing)
- **Targets:**
  1. `/tmp/lotus-imprd-02-08/web/lotus-net/writing/drafts/04-open-handle-unified-handles.md`
  2. `/tmp/lotus-imprd-02-08/web/lotus-net/writing/drafts/05-difficulty-governed-issuance.md`
- **Stakes:** MEDIUM (public engineering/monetary essays on `lotus.net`; no Git commit made)
- **Manipulation Audit (Section 0):** PASS on both essays (zero false claims, zero manufactured urgency, candid trade-offs)
- **Hard Terminology Audit:** PASS — zero occurrences of `V2`/`v2`, `Codex32`, `BIP-93`, `Shamir`, or `blind signing`; Essay 05 explicitly states XPI is a freely traded market asset, never a dollar peg or stablecoin.

---

## Essay 04: `04-open-handle-unified-handles.md`

### Content Analysis
- **Primary message:** `open-handle/1` brings two-second `@alice` payments to self-custodial crypto without custodial silos or name-squatters by pairing domain-scoped handles with wallet-signed records, TOFU key pinning, and Type-2 stealth codes.
- **Target audience:** Wallet developers, crypto builders, privacy-conscious everyday users, and skeptical Bitcoin/Lightning engineers familiar with Lightning Address and BIP-353.
- **Intended action:** Understand the domain-scoped + client-signed security model, try handles in Vase Wallet, or integrate `@givelotus/open-handle`.

### Score Trajectory (7 Dimensions, 9 Resampled Personas per Round)

| Metric | R1 (Baseline) | R2 (Voice Re-Anchor) | R3 (Converged) |
|---|---:|---:|---:|
| Understandability | 8.1 (A11y min 7.5) | 8.6 (A11y min 8.0) | **8.7** (A11y min 8.2) |
| Style quality | 6.4 | 8.1 | **8.5** |
| Human voice (≥7) | 5.5 | 7.4 | **8.6** |
| Forward-ability | 7.0 | 8.0 | **8.2** |
| Persuasiveness | 7.4 | 8.3 | **8.5** |
| Voice fidelity (1.4×, ≥7) | 5.2 | 8.4 | **8.7** |
| Passion & conviction (1.3×, ≥7) | 5.6 | 8.2 | **8.4** |
| **Weighted Composite** | **6.38** | **8.16** | **8.53** |

### Stage 1 Machine-Tell Ensemble & Vale Trajectory

| Stage | Ensemble AI% | Desklib% | RADAR% | Curv z (AI%) | PPL | Burst CV | Vale E/W | Flagged Paras (≥55%) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| R1 Baseline | 24.8% | 2.9% | 2.8% | 2.617 (77.4%) | 50.90 | 0.443 | 0/0 | 6 (max 68.8%) |
| R2 Re-Anchor | 16.4% | 8.0% | 0.5% | 1.389 (47.0%) | 39.26 | 0.435 | 16/0 | 1 (P4 55.4%) |
| R3 Converged | **14.8%** | **4.3%** | **0.5%** | **1.304 (44.6%)** | **41.72** | **0.443** | **0/0** | **0** |
| Post-Process (default) | **14.8%** | **4.3%** | **0.5%** | **1.304 (44.6%)** | **41.72** | **0.443** | **0/0** | **0** |

### Key Changes & Hostile-Reader Hardening
- **Pre-LLM voice re-anchor:** Replaced choppy 1–2 sentence staccato hooks ("This is a solved problem.", "Publishing a static address on your handle is a privacy disaster.") and antithetical framing ("`open-handle/1` is not a Lotus walled garden.") with flowing whiteboard paragraphs, first-person `I`/`we` builder conviction, natural connectors (`Unfortunately,`, `However,`, `Now,`), spoken italics (`*cannot*`, `*already*`), and a warm builder invitation at the end.
- **Hostile #1 (Lightning/BIP-353 skeptic):** Tightened the closing registrar claim — instead of claiming a domain name outlives a registrar, clarified that your signing key and record aren't locked inside any wallet or company, and contacts' pinned keys prevent silent hijacking while you move the signed record elsewhere.
- **Hostile #2 (On-chain naming advocate):** Clarified that $10/yr buys an entire controlled namespace (family, church, business) without speculative squatting rent on `mom@yourfamily.org`.
- **Minority report preserved:** Privacy auditor noted TOFU's first-contact exposure; preserved explicit out-of-band verification advice for large first payments.
- **Five Audits (R3):** A (Accessibility) PASS, B (Authenticity/Passion) PASS, C (Persuasion) PASS, D (Viral mechanics) PASS, E (Accuracy) PASS.
- **Convergence:** **CONVERGED at R3.**

---

## Essay 05: `05-difficulty-governed-issuance.md`

### Content Analysis
- **Primary message:** Lotus replaces both central-bank discretion and rigid four-year halving cliffs with a difficulty-governed issuance curve (smooth bootstrap reserve plus a square-root work-responsive tail relative to a two-year rolling baseline) paired with usage-driven fee and token burns.
- **Target audience:** Bitcoiners / hard-cap skeptics, crypto protocol engineers, PoW miners, economists, and readers frustrated by fiat debasement and crypto volatility.
- **Intended action:** Understand the exact mechanics and trade-offs of difficulty-governed issuance, then inspect the formal equations or stress-test parameters in `lotus.net/labs/`.

### Score Trajectory (7 Dimensions, 9 Resampled Personas per Round)

| Metric | R1 (Baseline) | R2 (Voice Re-Anchor) | R4 (Converged) |
|---|---:|---:|---:|
| Understandability | 8.2 (A11y min 7.4) | 8.7 (A11y min 8.1) | **8.8** (A11y min 8.3) |
| Style quality | 6.3 | 8.2 | **8.6** |
| Human voice (≥7) | 5.4 | 7.2 | **8.7** |
| Forward-ability | 7.1 | 8.2 | **8.4** |
| Persuasiveness | 7.6 | 8.5 | **8.7** |
| Voice fidelity (1.4×, ≥7) | 5.0 | 8.5 | **8.8** |
| Passion & conviction (1.3×, ≥7) | 5.8 | 8.4 | **8.6** |
| **Weighted Composite** | **6.40** | **8.28** | **8.67** |

### Stage 1 Machine-Tell Ensemble & Vale Trajectory

| Stage | Ensemble AI% | Desklib% | RADAR% | Curv z (AI%) | PPL | Burst CV | Vale E/W | Flagged Paras (≥55%) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| R1 Baseline | 20.3% | 1.9% | 0.7% | 2.072 (65.2%) | 48.57 | 0.515 | 0/0 | 9 (P1 **75.6%**, P18 74.2%) |
| R2 Re-Anchor | 11.8% | 21.0% | 0.8% | 0.200 (19.3%) | 46.44 | 0.479 | 13/0 | 2 (P6 **85.8%**, P3 60.2%) |
| R3 Structure/Vale | 9.1% | 14.1% | 0.5% | -0.024 (15.8%) | 48.88 | 0.429 | 3/0 | 0 |
| R4 Converged | **12.4%** | **21.0%** | **0.4%** | **0.263 (20.4%)** | **48.27** | **0.426** | **0/0** | **0** |
| Post-Process (default) | **12.4%** | **21.0%** | **0.4%** | **0.263 (20.4%)** | **48.27** | **0.426** | **0/0** | **0** |

### Key Changes & Hostile-Reader Hardening
- **Pre-LLM voice re-anchor:** Brought in Shammah's authentic first-person `I`/`we` ethical-money conviction, eliminated choppy 1–2 sentence LLM setup stubs (including the P1 75.6% opener and P6 85.8% overview stub) and antithetical templates ("Lotus refuses both traps. Issuance is not set by... It is governed directly by..."), added natural connectors (`Unfortunately,`, `Now,`, `Put another way,`, `however`) and spoken italics (`*secure*`, `*why*`, `*relative*`, `*less*`), and replaced the cold ending with an honest empirical concession and a warm builder invitation.
- **Hostile #1 (Bitcoin hard-cap maximalist):** Answered the hashpower-attack objection mechanically — quadrupling electricity spend only doubles tail subsidy under the square-root curve (lower XPI per joule), and the rolling 524,288-block two-year baseline absorbs sustained hashpower over time.
- **Hostile #2 (Monetary economist / algo-stablecoin skeptic):** Dropped the unanchored "60% in a cycle" figure, stated plainly that if demand collapses completely any PoW issuance curve hits the same physical reality, and stated cleanly that XPI is a freely traded market asset, never a dollar peg or stablecoin.
- **Minority report preserved:** Hard-cap advocate still dislikes uncapped tail issuance on principle; Essay 05 explicitly owns that trade-off ("This is a real trade-off, and we make it with our eyes open. Lotus has no hard supply cap.").
- **Five Audits (R4):** A (Accessibility) PASS, B (Authenticity/Passion) PASS, C (Persuasion) PASS, D (Viral mechanics) PASS, E (Accuracy) PASS.
- **Convergence:** **CONVERGED at R4.**

---

## Post-Processing Verification (`imprd-postprocess`, default flags — NO `--rephrasy`)

- **Command:** `~/.agents/skills/imprd-postprocess/tools/postprocess_imprd.sh <file>` on both converged drafts.
- **Provenance (`reweave meta`):** No provenance found in either file.
- **Fact gate (`reweave facts`):** `PRESERVED` — `numerals kept: 100%`, `names kept: 100%` on both essays.
- **Diff check (`diff -u <file>.pre-postprocess <file>`):** `0` bytes diff (identical) on both essays — zero factual drift and zero voice drift.
- **Post-process Stage 1 Hard Gate:** PASS on both essays (`0/0` Vale, `< 20%` Ensemble AI%, `0` flagged paragraphs `>= 55%`).
- **Cleanup:** Both `.pre-postprocess` backup files deleted after verification.
