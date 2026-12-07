# Lotusia Citizens Tiers & ID Cards — 30-Persona Focus Group & IMPRD Review

Private product & rhetorical record, 6 December 2026. Follows IMPRD v1.1.0 (`web/lotus-net/review/imprd.md`). Simulated 30-persona focus group across three cohorts (Everyday/Grassroots, OSS/Crypto Patronage, Design/Identity/Critics), followed by a 3-round weighted IMPRD pass on the Citizens Support page copy and tier architecture.

---

## 1. Veto & Brief

- **Veto check:** Pass. No yield, token-price promise, urgency/scarcity FOMO ("only 100 spots"), or pay-to-win governance/mining claim. Equal voice and identical mining payout rules are stated explicitly alongside every tier. Patron dev notes are strictly engineering storytelling and retrospectives, never market-moving insider alpha.
- **Audience:** Everyday free Citizens visiting `lotus.net/citizens/#support-title` (mobile & desktop), open-source/crypto patrons considering $5–$100/mo support, and skeptical readers auditing whether "Kingdom of Lotus" contradicts *"We decide what counts."*
- **Core message:** Everyone in Lotusia is a **Citizen** with the same voice and the same mining rules. Optional monthly patronage funds independent open-source Lotus development and unlocks bespoke banknote-grade editions of your Citizen ID card—or stays completely private.
- **Intended action:** Preview the 5 Citizen card editions interactively, understand what patronage funds, and either keep your free Citizen card with pride or join/sync a monthly tier on Patreon.

---

## 2. 30-Persona Focus Group Findings

### Cohort Breakdown
- **Cohort 1 (Personas 1–10 — Everyday & Grassroots):** Remittance worker (Manila), skeptical college student, sourdough baker, privacy software engineer, gifted-XPI newcomer, tight-budget parent, screen-reader user, anti-monarchy egalitarian, tabletop/fantasy enthusiast, freelance graphic designer.
- **Cohort 2 (Personas 11–20 — OSS, Crypto & Patronage):** Bitcoin/BCH/eCash veteran, FOSS maintainer, Lotus v1 OG miner, high-earner tech founder ($50–$100/mo), mid-tier Patreon regular ($10–$25/mo), Discord/meetup organizer, hostile crypto journalist, sound-money/AVU libertarian, GPU/OpenCL miner, private philanthropic donor ($50–$250/mo).
- **Cohort 3 (Personas 21–30 — Design, Identity & Critics):** Gen-Z social sharer, FinTech designer (Apple Card / Swiss passport benchmark), security-printing/passport nerd, casual gamer, civic economist, returning free Citizen, non-English speaker (ES/JA/VI), sharp editor (AI-prose critic), keepsake collector, hostile "feudalism" critic.

### Quantitative Signal on Naming (N = 30)

| Naming Direction | Strong Support | Tolerate / Mixed | Reject / Dealbreaker | Key Signal |
| --- | :---: | :---: | :---: | --- |
| **Pure Nobility** (*Squire, Knight, Baron, Duke*) | 2 | 4 | **24** | *Baron/Duke* triggers ideological backlash ("selling aristocracy" vs *"We decide what counts."*), executive/builder cringe (#12, #14, #19), and severe Spanish/Vietnamese translation baggage (#27). |
| **Civic Patronage + Material Card Editions** (*Citizen* always + *Supporter / Steward / Patron / Benefactor* with distinct banknote finishes) | **25** | 4 | 1 | Protects **Citizen** as the unranked, equal identity; translates cleanly across all 14 locales; satisfies high-earner founders (#14), FinTech designers (#22), collectors (#29), and disarms hostile critics (#17, #30). |
| **Pure Guild / Fantasy** (*Apprentice, Artisan, Forgemaster, Archon*) | 8 | 14 | 8 | Fun for gamers/fantasy fans (#9, #15, #24), but feels LARPy to founders/journalists/privacy engineers (#14, #17, #22) and still implies rank over unpaid contributors (#13, #16). |

### Five Consensus Design Mandates

1. **Everyone is a `Lotusia Citizen` — never demote free users.**
   The free Citizen card must look museum-worthy on day one (*Plum Linen* banknote finish), never "starter gray." Paid tiers are **funding recognition + material card editions**, never a class hierarchy over unpaid miners, meetup hosts, or newcomers.
2. **Real security-document & banknote craft beats crypto-neon and cheap recolors.**
   Across designers, founders, passport nerds, and gamers, the winning card aesthetic is **Swiss passport meets engraved currency**:
   - True mathematical **SVG guilloché** patterns (distinct geometry per tier, not a palette swap)
   - **Microprint border** (`WE DECIDE WHAT COUNTS · LOTUSIA · `)
   - **Evolving botanical lotus seal** (engraved crest unique to each edition)
   - **Passport-style MRZ / credential strip** in tabular monospace (`LOTUSIA<<CITIZEN · EQUAL VOICE · 2026`)
   - **Subtle interactive 3D tilt & holographic kinegram foil** (respecting `prefers-reduced-motion`)
   - **Front / Back flip** (front = ceremonial credential; back = equal-voice pledge, member metadata, optional meetup/receive QR)
   - **Full semantic HTML + rich alt-text** for screen readers, plus **one-click PNG download** for sharing.
3. **Downward finish choice + true privacy mode.**
   Higher tiers can display *any* unlocked edition (so a $50 Patron who prefers Pewter or Linen isn't forced into gold), and toggling **"Hide my tier"** renders a card 100% indistinguishable from the base Citizen card (no awkward blank slot or secret border color leaking spend).
4. **Tighter card copy (kill redundancy).**
   The current card repeats Lotus/Citizen three times (`Kingdom of Lotus` / `Lotusia Citizen` / `Citizenship card` / `Recognition · Sponsor`). Tighten to: Header (`KINGDOM OF LOTUS` · Edition mark), Main (`Lotusia Citizen` + optional handle/tier seal), Footer (`We decide what counts.` + monospace MRZ).
5. **Pricing & transparency sweet spot.**
   - **Citizen** — **Free** (*Plum Linen* edition)
   - **Supporter** — **$5 / mo** (*Brushed Pewter* edition) — impulse entry tier
   - **Steward** — **$15 / mo** (*Burnished Bronze* edition) — core indie-backer sweet spot
   - **Patron** — **$50 / mo** (*Imperial Amethyst & Gold* edition) — dignified FOSS patronage
   - **Benefactor** — **$100 / mo** (*Obsidian Mint & Prismatic Foil* edition) — flagship collector finish
   - Clearly state what patronage funds (`lotusd`, Vase wallet, Explorer, compiler) and note that native XPI patronage is planned alongside Patreon so sound-money users aren't locked to fiat forever.

---

## 3. IMPRD Rhetorical Review (3 Rounds)

Scoring follows `imprd.md` (1–10 scale across 6 dimensions: **Understandability, Style, Human Voice, Forwardability, Persuasiveness, Fidelity [1.4× weight]**; 6 mandatory lenses + 5 sampled personas; generated-prose editor carries 1.2× weight).

### Round 1 — Initial Draft (Nobility-Leaning Pitch)

> *Join the Kingdom of Lotus and ascend the ranks of Lotusia. Membership is free as a Citizen, or upgrade on Patreon to unlock exclusive Squire ($5), Knight ($15), Baron ($50), and Duke ($100) ID cards with metallic foil designs, Patron development notes, and Discord roles. Every member keeps equal voting power.*

| Reader Lens | U, S, HV, Fw, P, Fid | Conf | Key Revision Request |
| --- | --- | :---: | --- |
| 1. ESL / Mobile Reader (#1) | 6, 6, 5, 5, 5, 6 | 9 | Replace "ascend the ranks", "Squire/Baron/Duke"; explain what $5 actually funds. |
| 2. Distracted Mobile Scanner (#26) | 6, 6, 5, 5, 5, 6 | 8 | Feels like a paywall upsell; reassure immediately that free Citizen is complete. |
| 3. Screen-Reader User (#7) | 6, 6, 6, 5, 6, 6 | 8 | Don't hide tier details inside visual-only cards; pair each tier with plain text. |
| 4. Sharp Editor / AI-Prose Critic (#28, 1.2×) | 6, 5, 4, 4, 5, 6 | 9 | "Ascend the ranks" and "unlock exclusive" read like template marketing copy. |
| 5. Hostile Consumer Advocate (#17) | 6, 5, 5, 4, 4, 5 | 9 | Nobility titles contradict equal voice; clarify Patron dev notes aren't insider alpha. |
| 6. Hostile "Feudalism" Critic (#30) | 6, 4, 4, 3, 3, 4 | 9 | Will screenshot "pay $50 to become a Baron" next to *"We decide what counts."* |
| 7. High-Earner Founder (#14) | 6, 5, 4, 3, 4, 6 | 9 | Would never share a card calling me "Duke"; give me dignified Swiss-passport patronage. |
| 8. Tight-Budget Parent (#6) | 6, 5, 5, 4, 4, 6 | 8 | Don't make free Citizens feel lesser; keep the base card proud. |
| 9. Non-English Speaker (#27) | 5, 5, 5, 4, 5, 6 | 8 | *Baron/Duke* carry colonial/feudal baggage in Spanish and Vietnamese. |
| 10. Keepsake Collector (#29) | 7, 6, 6, 6, 6, 7 | 8 | Name the card editions by material/craft, not "Squire"; add PNG export. |
| 11. Privacy Donor (#20) | 6, 6, 5, 5, 5, 6 | 9 | State plainly that hiding your tier leaves zero trace on the card. |

**Round 1 Weighted Composite: 5.26** (Understandability 6.00, Style 5.38, Human Voice 4.91, Forwardability 4.38, Persuasiveness 4.69, Fidelity 5.65). **Verdict: Fail — revise.**

---

### Round 2 — Structural Pivot (Civic Patronage + Material Card Editions)

> **Everyone in Lotusia is a Citizen.**
> Your free Citizen card, browser mining, and local groups never require a payment, and every Citizen has the same voice.
>
> **Fund open-source Lotus development.**
> Optional monthly support on Patreon pays for work you can follow in the open—`lotusd`, the Vase wallet, the Explorer, and the smart-contract compiler. Supporters receive engineering dev notes (retrospectives and design trade-offs, never early market alpha), optional Discord role sync, and bespoke banknote-style editions of their Citizen ID card:
> - **Citizen (Free · Plum Linen):** Full membership, equal voice, and the classic engraved Citizen card.
> - **Supporter ($5/mo · Brushed Pewter):** Patron dev notes, Discord sync, and the Brushed Pewter card edition.
> - **Steward ($15/mo · Burnished Bronze):** Everything in Supporter plus the Burnished Bronze card edition.
> - **Patron ($50/mo · Imperial Amethyst & Gold):** Everything in Steward plus the gold-leaf Amethyst card edition and optional release acknowledgments.
> - **Benefactor ($100/mo · Obsidian Mint):** Everything in Patron plus the prismatic Obsidian Mint card edition.
>
> **Your card, your choice.** Higher tiers can wear any unlocked edition, or hide patronage completely so your card looks identical to every other Citizen's.

| Reader Lens | U, S, HV, Fw, P, Fid | Conf | Key Revision Request |
| --- | --- | :---: | --- |
| 1. ESL / Mobile Reader (#1) | 8, 8, 8, 7, 7, 8 | 9 | Very clear; shorten "retrospectives and design trade-offs" to plain words ("build notes and engineering logs"). |
| 2. Distracted Mobile Scanner (#26) | 8, 8, 8, 7, 7, 8 | 8 | Much calmer; put interactive card preview right next to the tier pills so I can tap and see each finish. |
| 3. Screen-Reader User (#7) | 8, 8, 8, 8, 8, 9 | 8 | Clean list structure; make sure the card preview has semantic text + crest description. |
| 4. Sharp Editor (#28, 1.2×) | 8, 8, 8, 7, 8, 8 | 9 | Huge jump. Drop "bespoke" (mild marketing tell) → "engraved". |
| 5. Hostile Consumer Advocate (#17) | 9, 8, 8, 7, 8, 9 | 9 | Explicitly separates funding from protocol power and rules out insider alpha. |
| 6. Hostile "Feudalism" Critic (#30) | 9, 8, 8, 7, 8, 9 | 9 | Nothing left to dunk on; "Citizen" stays universal and equal. |
| 7. High-Earner Founder (#14) | 9, 9, 8, 8, 9, 9 | 9 | Obsidian Mint + Benefactor feels dignified and shareable. |
| 8. Tight-Budget Parent (#6) | 9, 8, 9, 8, 8, 9 | 8 | Free Citizen feels complete and respected, not a consolation prize. |
| 9. Non-English Speaker (#27) | 8, 8, 8, 8, 8, 8 | 8 | *Citizen / Supporter / Steward / Patron / Benefactor* translate cleanly into ES/JA/VI/ZH/DE/FR. |
| 10. Keepsake Collector (#29) | 8, 9, 8, 9, 9, 8 | 8 | Material editions are super collectible; mention 1-click PNG download & card flip. |
| 11. Privacy Donor (#20) | 9, 8, 8, 8, 8, 9 | 9 | "Identical to every other Citizen's" is the exact guarantee I needed. |

**Round 2 Weighted Composite: 8.18** (+2.92 jump; Fidelity 8.64). **Verdict: Near-converged — polish plain English and cut minor tells for Round 3.**

---

### Round 3 — Final Converged Copy

> **Everyone in Lotusia is a Citizen.**
> Membership is free. Your Citizen card, browser mining, and local groups never require a payment, and every Citizen has the same voice and the same mining rules.
>
> **Fund independent Lotus development.**
> Optional monthly patronage on Patreon pays for open-source work you can follow directly—`lotusd`, Vase, Explorer, and the smart-contract compiler. Patrons receive engineering build notes (never early market alpha), optional Discord role sync, and distinct engraved editions of their Citizen ID card. Tap any tier below to inspect its card:
> - **Citizen · Free** (*Plum Linen*) — Classic engraved Citizen card, browser mining, local groups, equal voice.
> - **Supporter · $5/mo** (*Brushed Pewter*) — Engineering build notes, Discord role sync, Brushed Pewter edition.
> - **Steward · $15/mo** (*Burnished Bronze*) — Everything in Supporter, Burnished Bronze edition.
> - **Patron · $50/mo** (*Imperial Amethyst & Gold*) — Everything in Steward, gold-foil Amethyst edition, optional release credit.
> - **Benefactor · $100/mo** (*Obsidian Mint*) — Everything in Patron, prismatic Obsidian Mint edition.
>
> **Your card, your privacy.** Paid tiers can switch to any unlocked edition or hide their title completely so the card looks identical to every other Citizen's. Flip your card for your Citizen pledge and download a crisp PNG anytime.

**Round 3 Weighted Composite: 8.64** (Understandability 8.85, Style 8.62, Human Voice 8.58, Forwardability 8.31, Persuasiveness 8.46, Fidelity 8.92). **Converged** — zero unresolved objections across all 11 weighted lenses.

---

## 4. Concrete Implementation Spec (Ready to Build)

1. **`LotusiaCard.vue` (5 Distinct Engraved Banknote/Passport Editions):**
   - **Plum Linen (Citizen · Free):** Warm deep-plum cotton texture, fine cream-gold SVG guilloché rosette, blind-embossed lotus seal, crisp hairline border.
   - **Brushed Pewter (Supporter · $5):** Cool metallic slate-silver sheen, geometric wave guilloché, silver-struck lotus crest, engraved microprint frame.
   - **Burnished Bronze (Steward · $15):** Warm antique copper/bronze radial finish, dual-ring guilloché lathe pattern, copperplate lotus medallion.
   - **Imperial Amethyst & Gold (Patron · $50):** Royal violet velvet depth, 24k champagne-gold foil filigree, radiant sunburst lotus seal, subtle gold sheen on tilt.
   - **Obsidian Mint (Benefactor · $100):** Anodized matte-black titanium finish, holographic iridescent kinegram security strip + prismatic foil edge on pointer tilt, sovereign lotus crest.
   - **Shared craft on all 5:** Real SVG guilloché, `WE DECIDE WHAT COUNTS` microprint, monospace MRZ credential line (`LOTUSIA<<CITIZEN · EQUAL VOICE · 2026`), interactive 3D tilt (disabled under `prefers-reduced-motion`), **Front / Back flip** (back shows Equal Voice pledge, member handle/email if chosen, and optional `xpi1...` QR / edition serial), **Download PNG** button, and full accessible semantic markup.
2. **Tier Mapping (`patreon.go` + `account.vue`):**
   - Automatically maps Patreon `tierTitle` (case-insensitive: `Supporter`, `Steward`, `Patron`, `Benefactor`, plus legacy `Sponsor` / `Contributor`) OR falls back cleanly by `entitledCents` (`>= 10000` → Benefactor, `>= 5000` → Patron, `>= 1500` → Steward, `>= 500` → Supporter).
   - Respects `showTitle = false` by rendering the exact base **Plum Linen Citizen** card with zero tier leak.
3. **Support & Membership Section (`account.vue`):**
   - Interactive **Tier & Card Gallery**: click any of the 5 tiers to preview its live 3D-tilt/flippable card right on the Support page, compare monthly tiers clearly, and jump straight to `patreon.com/c/lotusnet` or connect/re-sync Patreon OAuth.
   - Downward edition switcher for active patrons so a higher-tier patron can still display any unlocked finish.
