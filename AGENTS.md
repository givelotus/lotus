# Lotus — canonical repository and daemon submodules

The permanent working checkout is `/Users/shammah/repos/lotus`. Daemon source
belongs in the registered `daemon/` submodules, with exact pins in
`daemon/sources.json`. `daemon/stack-review.json` records their source ancestry.

- Use `make -C daemon setup SERIES=all`, `source-verify`, and `source-plan`.
  Setup initializes exact submodule commits; it never replays mailboxes or
  overwrites a changed checkout. Builds use `daemon/.build/<series>`.
- Shared engine changes belong in `daemon/ecashd` (`givelotus/ecashd`).
  Lotus-specific changes belong in `daemon/lotusd` (`givelotus/lotusd`). V1 uses
  the separate `daemon/lotusv1` checkout of that repository. Doged, Core and BCHN
  use `daemon/doged`, `daemon/bitcoind` and `daemon/bitcoincashd`.
- The selected Doged source is the original Doged implementation. Current-ABC
  port candidates remain explicitly separate; do not describe them as selected.
- Setup, sync, autosquash, history-bridge and upstream-extract tooling is in
  `daemon/scripts/daemon_sources.py`; use it before inventing a new workflow.
  Publish required source commits before parent gitlinks. Verify exact source
  trees and tests before promoting behavior changes.
- Temporary PR branches/worktrees have a bounded purpose. Finish by merging or
  explicitly closing the work, accounting for every retained change, and removing
  the temporary checkout. Do not use temporary worktrees as permanent project homes.
- Do not recreate `lotus-v2-optimizations` or `lotus-v2-specifications`. Their
  histories and working changes are preserved outside this repository in
  `/Users/shammah/repos/archive/`.
  Recovery artifacts are outside the tracked source tree. Historical logs may
  retain original paths; those paths are provenance, not operational entrypoints.
- Preserve source history, dirty work, production nodes/data, existing release
  tags and published assets. Source migration does not authorize deployment.
- After a Serena source edit, run `get_diagnostics_for_file` and fix all errors.

Daemon work follows `daemon/AGENTS.md`: tiers, branches, commands, commit identity and
how `-s ours` bridges work.

## Pull request merge gate

Squash-merge a reviewed pull request into `main` only after
`TeamCity / Lotus CI` succeeds on the current head and GitHub confirms the
branch is up to date. A pull request with no result yet is not green.
Pending, failed and canceled runs also block the merge. Documentation changes
receive the same check.

## Terminology & Naming Policy

- **"Lotus" and "XPI" always refer to the current protocol.** Write **Lotus** and **XPI** in user-facing copy, specs, headings, and new tool/package names. Do **not** prefix new tools, packages, or prose with `V2` / `v2` (e.g., name tools `lotus-compiler` rather than adding a `v2` prefix—there was never a v1 compiler).
- **"Lotus Legacy", "Legacy Lotus", or "Lotus v1" refer to the old chain**, and should be mentioned only when historical, migration, or archival context genuinely requires it.
- **Frozen internal identifiers:** Retain existing `lotus-v2` strings only where required for wire/path compatibility (e.g., daemon C++ PSBT proprietary key `lotus-v2`, existing directory paths until formally renamed)—never let them bleed into user-facing prose or new names. Compiler and artifact schemas use `lotus/` (e.g., `lotus/contract-artifact/2`).
- **Recovery Code Naming Policy:** Canonical standard: **Lotus Recovery Code** (`LRC-1` / `lotus/recovery-code/1`, specified in `docs/lotus/recovery-codes.md`); libraries: `@givelotus/recovery-code` (TS), `recovery_code.dart` (Dart), `lotus-recovery-code` (Rust). User-facing copy MUST say **Recovery Code** and **Recovery Shares** — never `Codex32`, `BIP-93`, or `Shamir`.
- **HTTP API Versioning Policy:** All Lotus HTTP APIs MUST put the major version once at the API root: `/api/v1/<service>/<resource>` (never `/api/<service>/v1/...` and never unversioned for new endpoints). Only bump to `v2` for breaking wire changes.

## Website i18n & Translation Sync Policy (`web/lotus-net`)

- Any new or modified user-facing copy in `web/lotus-net` MUST use `vue-i18n` (`t(...)` / `$t(...)`) and update **all** locale files in `web/lotus-net/app/locales/` (`en.json`, `es.json`, `vi.json`, `th.json`, `tl.json`, `zh.json`, `ja.json`, `ko.json`, `id.json`, `pt.json`, `ru.json`, `fr.json`, `de.json`, `hi.json`) in the same PR.
- Always run `npm --prefix web/lotus-net run test:i18n` before committing (also enforced automatically during `npm run generate` / `npm run build` via `prepare:site`).
- Keep protocol and product brand names (`Lotus`, `XPI`, `Vase`, `Rapture`, `Explorer`, `Snowstorm`, `Lotusia`) untranslated, write natural idiomatic copy, and never introduce `V2` / `v2` prefixes in localized text. See `web/lotus-net/AGENTS.md` for details.

## Deployment, Configuration & Release Hygiene

- **Single source of truth — do not hardcode chain identity or release pins across services.** Never duplicate testnet genesis hashes, block-1 checkpoints, profile registry SHA-256s, or build-time `<meta>` marker assertions across multiple services, systemd units, Dockerfiles, or CI scripts (`explorer`, `vase-web`, `mining-worker`, relays, TeamCity). Services on testnet should read chain identity dynamically from the node/Chronik or a single runtime env/ConfigMap — never require multi-repo edits and Docker rebuilds just to reset testnet.
- **No ceremonial CI/release locks.** Release pipelines must trigger automatically on matching release tags (e.g. `lotus-v*`) without requiring manual `settings.kts` tag/SHA pin edits, "re-type the tag name" confirmation parameters, or cross-daemon coupling (`lotusd` releases must never be blocked by `ecashd`).
- **Keep health checks local.** Kubernetes `readinessProbe`, `livenessProbe`, and GKE `HealthCheckPolicy` endpoints (`/healthz`, `/live.html`) MUST only verify local process/asset health — never probe upstream nodes or databases in a way that causes cascading 503s or crashloops during node restarts or chain resets.

## Frontend Standardization Policy (`web/lotus-ui` / `@lotus/ui`)

- All Lotus web applications MUST use **Nuxt 4 + Vue 3.5 + Reka UI (`@lotus/ui`)**, extending the canonical Nuxt 4 layer at `web/lotus-ui/` (or importing `@lotus/ui`) and consuming its shared design tokens (`tokens.css` / `tokens.json`).
- Do **not** build user-facing web UIs with raw HTML template strings or unstyled custom DOM widgets (custom modals, dropdowns, tabs, switches, selects, accordions, tooltips, toasts) where Reka UI / `@lotus/ui` primitives belong.
- Flutter/Vase theme constants should stay aligned with `web/lotus-ui/tokens.json` so mobile and web surfaces share the same Lotus palette and typography.

## What is Lotus?

Lotus (`XPI`) is a clean-slate, trust-minimized peer-to-peer Proof-of-Work monetary protocol whose issuance is governed by mining difficulty as an adversarially-revealed signal. The current protocol features:
- **134-byte block headers** and a **prefix-compressed UTXO tree** (`utxo_root` commitment)
- **Snowstorm** agreement on waiting transactions between two-minute Proof-of-Work blocks (agreement, not finality; finality comes from Avalanche voting once enough stake takes part)
- **Native tokens** and **multi-branch MAST covenants** with a static compute-unit (`cu`) VM
- **Bech32m addresses** (`xpi1...`) and the Lotus smart-contract compiler (`tools/lotus-compiler/`)
- **In-process Rust/C++ Chronik indexer** (`-chronik=1`) and an **NNG pub/sub interface** (`src/nng_interface/`)

### Lotus Legacy (v1)

The previous Lotus Legacy (v1) chain (maintained in `daemon/lotusv1`) was forked from eCash (Bitcoin ABC) and features a $\log_2(\text{difficulty})$ issuance curve (`GetBlockSubsidy` in `src/validation.cpp`), 50% base-burn fee splitting (`GetBlockValue`), Merkleized `TxId`s (`GetId()`) alongside `TxHash` (`GetHash()`), 160-byte `CBlockHeader` with block-level `vMetadata`, Taproot (`P2TR`) with `SIGHASH_LOTUS`, and `lotus_` XAddresses.

See the [historical Lotus Legacy validation report](docs/archive/lotus-legacy/v1-8c67fe1e85-validation.md) for the earlier candidate's evidence and [the pin manifest](daemon/sources.json) for the current Legacy source.

Trademark: "Lotus" is owned by Shammah Chancellor. All repos under `givelotus/` use it with permission.

---

## Repository Layout

```
lotus/
├── daemon/              # Daemon build and pinned source submodules
│   ├── sources.json     # Exact daemon source pins
│   ├── Makefile
│   ├── scripts/         # daemon_sources.py and build helpers
│   ├── ecashd, lotusd, lotusv1, doged, bitcoind, bitcoincashd   # Source submodules
│   ├── patches/         # Frozen exports and review candidates; see patches/README.md
│   └── docs/            # Daemon guides and raw validation evidence
├── tools/
│   └── lotus-compiler/  # Lotus smart-contract compiler, standard library, and test suite
├── sdk/
│   ├── go/              # Go SDK
│   │   └── browserconnect/ # Standalone Go browser-connect module
│   ├── typescript/nakamoto/ # Browser-safe multichain TypeScript SDK
│   ├── typescript/browser-connect/ # Browser and wallet connection SDK
│   ├── typescript/chronik-client/ # Unified Chronik client (Protobuf & Explorer JSON gateway)
│   ├── typescript/{lotus-wallet,wallet-core}/ # Wallet engine and adapter types
│   ├── dart/            # Dart SDK (extracted from wallets/vase)
│   └── rust/            # Standalone Rust bitcoinsuite / chronik-client crates (see Issue #8)
├── wallets/
│   ├── vase/            # Flutter mobile wallet (vase-client Dart) + Go vase-server
│   └── vase-web/        # Vase Web wallet
├── miner/               # GPU miner (OpenCL)
└── docs/                # Current Lotus protocol specifications, legacy archive, and guides
```

CI and releases run on TeamCity (`https://ci.chancellor.dev`). The job definitions live in
`chancellordev/chancellor.dev` under `infra/ci/.teamcity/`; this repository has no GitHub
Actions workflows and none may be added, with one exception. Node releases are published to the releases of
`givelotus/lotusd` (Lotus and Lotus Legacy) and `givelotus/ecashd`, never to `givelotus/lotus`.

The exception is `.github/workflows/wallet-watch.yml`, which the owner allowed on 2026-12-29 only
as the alarm that wallet.lotus.net serves something other than the reviewed build of `main`
([how it works](wallets/vase-web/README.md#watching-the-live-site)). It has to run where control of
TeamCity or the cluster cannot change what it expects. Do not add a second workflow, and do not give
this one another purpose, a secret, a write permission or a pull request trigger.

Lotus maintains the [Go SDK](sdk/go/go.mod), the standalone [Go browser-connect module](sdk/go/browserconnect/go.mod), the [Nakamoto TypeScript core](sdk/typescript/nakamoto/package.json), its [TypeScript Browser Connect package](sdk/typescript/browser-connect/package.json), and [Vase Web](wallets/vase-web/README.md). [Rapture](https://github.com/givelotus/rapture) maintains CashWeb and the Rapture wallet, which consume the Lotus SDK.

---

## CI & Deployment Ownership (TeamCity)

- **`web/lotus-net/` & `web/lotus-ui/` (`lotus.net`):** TeamCity (`chancellordev/chancellor.dev` → `Lotus_WebSitePromoteProd`) automatically builds, stages, smoke-tests, and promotes to Cloudflare Pages production (`lotus.net`) on merge to `main`. **Do NOT run manual `wrangler pages deploy` commands unless the user explicitly asks.**
- **Vase Web (`wallets/vase-web/`, `wallet.lotus.net`):** TeamCity (`Lotus_AppsBuildAndPublish`, the image build shared with the other Lotus apps, → `Lotus_VaseDeploy`) automatically builds and rolls out the pinned `@sha256` image to `deploy/lotus-vase` on merge to `main` (60s quiet period; triggers on `wallets/vase-web/**`, `web/lotus-ui/**`, `wallets/node-pwa/src/{mining,lib}/**`, `sdk/typescript/**`, and `docs/lotus/network-profiles/**`). Do not manually push or deploy `wallet.lotus.net`.
- **Explorer / Citizens (`Lotus_AppsPromoteProd`):** TeamCity owns image builds and GKE promotion (including `citizens-resend-relay` alongside `citizens`); production promotion is operator-gated. Do not manually push or deploy production services.

---

## Linting, Typechecking & Pre-Push Verification

All agents and contributors MUST run the full lint, typecheck, and test suite for every touched package before opening a PR, and MUST NEVER pass `--no-verify` to `git push` or `git commit`.

- **Git hook setup:** Enable the repo pre-push hook once per clone with `git config core.hooksPath .githooks`. `.githooks/pre-push` runs:
  - ESLint flat config (`npm --prefix <pkg> run lint`) and TypeScript checks (`typecheck`) across `sdk/typescript/*`, `tools/lotus-compiler`, `web/lotus-ui`, `web/lotus-net`, `explorer`, `wallets/vase-web`, and `wallets/node-pwa` (plus `npm --prefix web/lotus-net run test:i18n`).
  - `cargo fmt --all --check` and `cargo clippy --workspace --all-targets --all-features -- -D warnings` across `sdk/rust`, `sdk/rust/legacy-v1`, `miner`, and `wallets/vase-desktop/src-tauri`.
  - `dart format --output=none --set-exit-if-changed .` and `dart analyze --fatal-infos` in `sdk/dart` and `flutter analyze --fatal-infos` in `wallets/vase/vase-client`.
  - `go vet ./...` in `explorer/stats`, `sdk/go`, `sdk/go/browserconnect`, and `wallets/vase/vase-server`.
- **No bulk suppressions:** Do not add blanket `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `#[allow(...)]`, or `// ignore_for_file:` comments; fix violations cleanly at the source.

---

## Historical notes

Earlier findings live in `docs/archive/project-notes-2026-10.md`. They cover the Lotus V1
consensus invariants (the 160-byte header, Merkleized TxIds, Chronik porting and the
`secondKingsActivationTime` replay-protection deadline of 2026-12-21), release engineering,
and the BCHN, Doged and Vase work. Check there before re-deriving any of it.
