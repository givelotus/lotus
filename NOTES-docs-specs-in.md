# NOTES: docs-specs-in (ticket S4)

Done
- docs/lotus/mining-pool.md: from origin/backup/mining-pool-spec, rewritten against node staging 52c999accb (payout by unpaid shares, query strings, fields, real-time targeting).
- docs/lotus/open-handle-discovery.md, docs/lotus/wallet-deep-links.md: brought in unchanged from origin/docs/open-handle-and-wallet-deep-links.
- Index lines: docs/lotus/README.md (3 rows), docs/lotus/tools/render_html.py (summaries and nav).
- Render step (python3 docs/lotus/tools/render_html.py --out <dir>) passes, 188 pages; links in the three files resolve.

Open
- The two moved documents still say lotus-connect/1; browser-connect.md now says browser-connect/1 (left unchanged on purpose).
- guides/mining.md should link to mining-pool.md (not in this ticket's files).
- Hash display in mining-pool.md follows the node today; changes with node item 5.8.
