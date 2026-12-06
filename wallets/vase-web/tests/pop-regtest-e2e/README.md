# POP v2 regtest end-to-end tests

These tests run the extension's POP v2 client against the real x402-lotus implementation, with real
Lotus regtest payments. Everything runs on loopback, on free ports, in temporary directories, and
nothing touches mainnet. Each run starts its own `lotusd -regtest` with Chronik, so it never uses the
lab's shared node.

| Script | What it checks |
| --- | --- |
| `headless.mjs` (E2E A) | The extension's vault (`extension/wallet/*`), payer and `wire.js` buy a token, spend it until `pop_exhausted`, and buy again silently within a grant. It runs against demo-api in regtest-real mode and against `x402-pop-gateway serve` in front of a header-logging upstream. It also checks re-presentation (the stored token is served again, and an observer's replay gets `payment_already_used`), `pop_not_accepted` on a route that sells no POP, and `purchase_pending` with its 30 s backoff on demo-api's mock chain layer. |
| `browser.mjs` (E2E B) | The built extension in Chromium creates and funds its vault, then runs the same flow on both targets through the approval window: the tab reload with `PAYMENT-POP`, page fetches until `pop_exhausted`, and a silent purchase again within the grant. It checks that the token never reaches another origin, on a direct fetch or on a redirect hop, and that the gateway's upstream never sees `PAYMENT-POP`. |
| `lab.mjs` | The shared harness: lotusd and Chronik, demo-api, the gateway (with a config adapted from x402-lotus `examples/gateway.example.toml`), the upstream, and clean-up. |

## Requirements

| Variable | Required | Meaning |
| --- | --- | --- |
| `LOTUSD_BIN` | yes | A Lotus `lotusd` built with Chronik that serves the pinned regtest index profile, for example `<lotus>/daemon/.build/v2-current/lotusd` |
| `X402_LOTUS_REPO` | yes, unless both `*_BIN` below are set | An x402-lotus checkout of branch `pop2-impl` with `cargo build -p demo-api -p x402-pop-gateway` done |
| `DEMO_API_BIN`, `X402_POP_GATEWAY_BIN` | no | Override the two binaries |
| `VASE_FRANK_REPO` | for `npm run build` | See "Frank source" in the vase-web README |
| `VASE_CHROMIUM_PATH` | no | An existing Chromium for E2E B |
| `POP_E2E_TARGETS` | no | `demo-api,gateway` (default), or one of them |
| `POP_E2E_PENDING` | no | `0` skips the 30 s `purchase_pending` scenario in E2E A |
| `POP_E2E_REQUIRE` | no | `1` turns a skip into a failure |

Without `lotusd`, Chronik or the x402-lotus binaries, each script prints `SKIP pop-regtest-e2e: …`
and exits 0. Neither script needs Postgres, Valkey or Docker: the gateway uses its regtest-only
in-memory stores.

## Run

```sh
export LOTUSD_BIN=/path/to/lotus/daemon/.build/v2-current/lotusd
export X402_LOTUS_REPO=/path/to/x402-lotus          # pop2-impl, binaries built
npm run test:pop-e2e                                 # E2E A, about 1 min
VASE_FRANK_REPO=/path/to/frank npm run build
npm run test:pop-e2e-browser                         # E2E B, about 1 min
```

Each script ends with an `EVIDENCE` JSON block that lists the transaction ids, the HTTP status
sequence and the remaining counts, followed by `E2E A OK` or `E2E B OK`.

## What to expect

- Chronik's Explorer serves only confirmed outputs, so a purchase is first answered `402 tx_not_found`
  with `Retry-After: 3`. No record is created and nothing is charged (IMPL-DECISIONS ID-10, ID-11). The
  tests mine a block, and the client then presents the same payment again with `claimSecret` and gets
  `200` with the grant. `purchase_pending` therefore appears only in the mock-chain scenario.
- Each target sells `fortune10` (10 units for 15000 atoms) and charges one unit per call. The first
  grant covers two purchases, so the second purchase is silent and a third would need a new approval.
