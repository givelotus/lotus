# Lotus V2 launch windows and the December solstice

Private working plan as of November 29, 2026. The selected date is Monday, December 21, 2026. It anchors the annual Lotusian holiday and is a stretch target for the mainnet launch. The temporary testnet, formal testnet and mainnet each need a release decision based on their own evidence.

| Milestone | Working date | Readiness rule |
| --- | --- | --- |
| Formal public testnet | First qualified day before December 21 if possible | Open after formal identity, independent peers and discovery, recovery, quorum, app readback and release evidence pass. Begin testing as soon as the exact candidate is ready. |
| Mainnet review | December 14, 2026 | Check what can actually be qualified by the solstice. Review the live formal testnet, mainnet genesis and issuance parity, amount bounds, mining and operator coverage, recovery, artifact provenance, wallet and Explorer. |
| Mainnet stretch target | Monday, December 21, 2026 | Launch after a separate mainnet go decision on the exact artifact and profile. If a gate stays open, publish the actual status after approval and choose the next viable date. |
| Annual Lotusian holiday | Monday, December 21, 2026 at the December solstice, 20:50 UTC | Observe the astronomical event each year. Feature the highest qualified network. If formal testnet is still under review, use the temporary testnet if commissioned or run a local walkthrough. |

The December solstice is the same astronomical event worldwide. It falls in winter north of the equator and summer south of it. Use “December Solstice” as the shared public holiday name and let chapters observe it on their local date. The February 6 annular eclipse falls on a Saturday and overlaps Lunar New Year, so it is suitable for optional community content. Keep required operator work away from the holiday weekend. The August 2 total eclipse reaches greatest eclipse around 10:07 UT, with maximum totality of 6 minutes 23 seconds along its central path. Use the event as a theme and choose the release hour from verified operator coverage. [U.S. Naval Observatory seasonal data](https://aa.usno.navy.mil/calculated/seasons?dst=false&submit=Get+Data&tz=1&tz_label=true&tz_sign=1&year=2026) · [2027 astronomical seasons](https://cnrc.canada.ca/en/certifications-evaluations-standards/canadas-official-time/when-do-seasons-start) · [NASA eclipse tables](https://eclipse.gsfc.nasa.gov/OH/OH2027.html) · [Hong Kong 2027 holiday calendar](https://www.info.gov.hk/gia/general/202605/15/P2026051400300p.htm)

## Simulated IMPRD review

Adapted the repository’s multi-perspective review method. These perspectives are hypothetical evaluations. Scores, turnout and preferences from real participants are unmeasured. The first pass examined what could go wrong for each participant. The second pass checked the revised plan against those objections. [Repository review method](../../daemon/docs/impcpd-methodology.md)

| Perspective | First pass objection | Resulting change |
| --- | --- | --- |
| Solo home-node operator | A first-time install fails if the only seed or the release instructions are unavailable. | At the solstice, provide a local path that can be repeated asynchronously. On formal testnet, prove discovery and sync from empty data using independent operators. |
| Independent seed or quorum operator | Holiday staffing and immature stake can give a false sense of readiness. | Confirm operator coverage in advance. Keep the live quorum and loss-of-peer recovery as formal gates. Use the dates as review checkpoints. |
| Small GPU miner | A launch feels inaccessible if it starts before a home miner can get a job and reach a spendable payout. | Before mainnet, measure native hardware, publish tested mining setup and rehearse loss and return of the first miner. |
| Wallet or explorer developer | Users can accidentally sign or report balances against the temporary chain if the profile switch is unclear. | Keep the chains explicitly labeled. Pin the live checkpoint across the daemon, wallet and explorer. Test send, receipt, restart and wrong-chain rejection. |
| First-time wallet user | Launch symbolism is memorable, but the first receive and send remain the test of whether the product works for them. | Give the holiday a concrete activity with disposable coins. Make a recording and publish written steps after approval. |
| Merchant on an intermittent connection | A launch demo says little about retries, fees or cash-out. | Run repeated merchant payment trials with disposable coins during the formal testnet window. Record confirmation and reconnect behavior and keep printed Lotusnotes trials small and explicit about redemption. |
| Users outside the presenter’s time zone, including shift workers | One live hour can exclude a region even when the event is globally defined. | Offer a second support window and an asynchronous guide. Make local date and UTC visible together. Keep plain-text instructions alongside the visual material. |
| Community member drawn to astronomy and numerology | A yearly ritual rewards attention. A consensus parameter chosen for a pattern would invite doubt. | Keep the December solstice as the recurrent holiday. Use eclipse dates, release artwork and human-facing timestamps for easter eggs. Keep genesis work, issuance and quorum under technical review. |

The simulated operator and user review supports opening formal testnet as soon as the checks pass, with a real activity for the solstice even if mainnet needs more time. The calendar sets a review deadline. Live testnet evidence, mainnet issuance and genesis parity, amount bounds, independent operators, recovery and the wallet and Explorer rehearsal determine release readiness. June 21 and the earlier proposed 120-day interval have been removed as defaults. [Formal testnet and mainnet gates](launch-v2-next-gates-2026-11-29.md)

## Easter eggs

- Use `12·21` and the 2026 solstice instant on an optional event card. Publish the UTC instant and let the viewer display their local date.
- If mainnet uses August 2, work `08·02` and `6m23s` into the artwork or an optional release note. The second number refers to NASA’s predicted maximum central totality.
- Print a short receipt from the verified release checksum alongside the date. This gives curious readers something they can independently check while keeping the artifact’s full checksum available.
