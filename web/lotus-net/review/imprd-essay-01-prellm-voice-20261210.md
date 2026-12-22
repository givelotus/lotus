# IMPRD Report — Essay 01 (`01-why-we-built-browser-connect.md`) — Pre-LLM Voice Re-Anchor

Private editorial record, 10 December 2026. Executed under reloaded `imprd` skill (7 dimensions including Voice Fidelity `1.4×` and Passion & Conviction `1.3×`, 2-stage local AI-detector ensemble, Section 8.5 `imprd-postprocess`) anchored to the re-calibrated pre-LLM `VOICE.md` and `blogs/STYLE.md` (2016–2022 corpus).

## Manipulation Audit & Content Analysis
- **Manipulation Audit:** PASS. Factually framed, honest trade-offs disclosed (single-root blast radius, merchant fulfillment/refunds), zero manufactured urgency.
- **Primary message:** Existing wallet-connect and web-identity standards leak browser fingerprints, lock users into cloud passkey ecosystems, and ignore physical commerce; `browser-connect/1` fixes all three on CAIP-2/CAIP-19 with stealth `MessageChannel` handshakes, deterministic SLIP-0013 login, and one-click delivery checkout.
- **Stakes:** MEDIUM (public engineering essay for `lotus.net/writing/`).
- **Voice Anchor:** Pre-LLM Shammah (2016–2022 essays): warm first-person conviction (`I`, `we`), flowing whiteboard prose, spoken italics, natural connectors, honest limits paired with a personal invitation—eliminating 2025–2026 LLM-era tics (`"Convenience is not ownership. Platform sync is not portability."`, `"Nothing more."`, choppy 1-sentence staccato paragraphs).

## Score Trajectory (Round 1 Baseline → Round 3 Converged)

| Dimension | Weight | R1 Baseline | R2 Revision | R3 Final | Status |
|---|---:|---:|---:|---:|---|
| Understandability | 1.0× | 8.5 | 8.7 | **8.8** | PASS (all 3 ACC ≥ 8) |
| Style Quality | 1.0× | 8.2 | 8.6 | **8.8** | PASS |
| Human Voice | 1.0× | 7.4 | 8.7 | **8.9** | PASS (≥ 7) |
| Forward-ability | 1.0× | 8.4 | 8.6 | **8.7** | PASS |
| Persuasiveness | 1.0× | 8.5 | 8.7 | **8.7** | PASS |
| Voice Fidelity (pre-LLM `VOICE.md`) | 1.4× | 5.8 | 9.0 | **9.1** | PASS (≥ 7) |
| Passion & Conviction | 1.3× | 7.2 | 8.8 | **8.9** | PASS (≥ 7) |
| **Weighted Composite** | — | **7.58** | **8.74** | **8.85** | **CONVERGED** |

## Stage 1 Local AI-Detector Ensemble Trajectory

| Stage | Ensemble AI% | Desklib% (RAID #1) | RADAR% | Curv z (AI%) | PPL | Burst CV | Vale E/W/S | Flagged Paras (`≥55%`) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| R1 Baseline | `17.8%` | `0.4%` | `7.2%` | `1.593 (52.5%)` | `54.57` | `0.431` | `0/0/0` | `10` *(peak `82.8%` — FAIL)* |
| R2 Pre-LLM Voice | `12.1%` | `0.6%` | `0.8%` | `0.847 (32.8%)` | `49.60` | `0.319` | `9/0/0` | `0` |
| R3 Converged | **`12.2%`** | **`0.6%`** | **`0.8%`** | **`1.085 (38.8%)`** | **`49.97`** | **`0.393`** | **`0/0/0`** | **`0`** |

## Key Changes Made
1. **Removed 2026 LLM-era tics flagged by pre-LLM `VOICE.md`:** Cut the isocolon pair (`"Convenience is not ownership. Platform sync is not portability."`), the cold mic-drop closer (`"Nothing more."`), and the isolated `"Keep passkeys in the one job..."` paragraph (which had scored `82.8%` neural AI).
2. **Restored whiteboard paragraph cadence:** Merged choppy 1-sentence staccato lines into flowing, varied-length explanatory paragraphs with natural logical connectors (`Unfortunately,`, `However,`), spoken italics (*root*, *you*), and a warm, direct closing invitation to builders.
3. **Preserved every hostile-reader defense:** Retained EIP-6963 passive load broadcasts, `xpi.cash` optional self-hostable Universal Link fallback, 1Password/Bitwarden/FIDO export specs vs. offline reproducible root, single-root blast radius + M-of-N Recovery Shares + fund isolation, and merchant fulfillment/refunds.
4. **Cleared all 9 R2 Vale alerts:** Eliminated em-dashes, tricolons, intensifiers, and figurative verbs to hit `0/0/0` while keeping `0` flagged paragraphs on Desklib + RADAR.

## Section 8.5 Post-Convergence Hygiene (`imprd-postprocess`)
- **Command:** `~/.agents/skills/imprd-postprocess/tools/postprocess_imprd.sh web/lotus-net/writing/drafts/01-why-we-built-browser-connect.md` (default flags: `nowatermark clean` + `reweave scrub` + `reweave meta` + `reweave facts`).
- **Results:**
  - `nowatermark clean` & `reweave scrub`: clean (`0` invisible Unicode watermarks).
  - `reweave meta`: `no provenance found, this file gives nothing away`.
  - `reweave facts`: `PRESERVED` (`numerals kept: 100%`, `names kept: 100%`).
  - **Mandatory post-diff vs. `.pre-postprocess`:** `0` byte changes (identical to converged R3 draft); zero factual drift, zero voice drift.
  - **Ensemble re-verification:** Identical (`12.2%` Ensemble AI, `Desklib 0.6%`, `RADAR 0.8%`, `Vale 0/0/0`, `0` flagged paragraphs).
  - *(Fixed a macOS bash 3.2 `ENS_ARGS[@]: unbound variable` empty-array guard on line 116 of `postprocess_imprd.sh`.)*

## Verdict
**CONVERGED.** All hard requirements passed across all 7 dimensions, all 5 audits (A–E), Stage 1 local ensemble (`12.2%`, `0` flagged paragraphs, `0` Vale errors), and Section 8.5 post-processing verification.
