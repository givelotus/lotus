# Lotus Documentation

- **[Lotus V2 Specification & Dual-Lens Architecture Overview (`lotus/README.md`)](lotus/README.md)** — Start here for the **Why, How, and What** of Lotus V2, with split explanations for everyday users & product builders alongside senior protocol engineers.
- **[Interactive HTML Specification Site (`lotus/site/index.html`)](lotus/site/index.html)** — Rendered multi-page HTML book with an interactive **Split / Everyday / Protocol Engineer** audience-lens toggle, KaTeX math, and Mermaid diagrams (regenerate anytime with `python3 docs/lotus/tools/render_html.py`).
- **[Header History Merkle Tree (`lotus/header-history-tree.md`)](lotus/header-history-tree.md)** — Binary carry-chain `HeaderHistoryFrontier`, `MonetaryState::history_root`, and $O(\log H)$ historical header inclusion proofs.

For the V1 mainnet daemon, see the [build and run guide](../daemon/README.md). The repository [README](../README.md) describes its components and release downloads.

The files under `specs/` and the 2021 running/mining guides are historical protocol and operational references. Use current daemon instructions when running a node.

[Architecture decisions](architecture-decisions.md) describes the current component layout.

[Continue with Lotus and connected apps in Citizens](plans/citizens-oidc.md) is the proposed web sign-in and app dashboard for Citizens.
