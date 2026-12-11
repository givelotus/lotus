# Lotus Citizens Cloudflare Pages Edge Worker

This directory contains the portable, secret-free Cloudflare Pages Advanced Mode
Worker (`member-edge.mjs`) and invocation rules (`_routes.json`) for routing
Lotusia Citizens traffic on `lotus.net`.

## Routing Scope (`_routes.json`)

The Worker intercepts `/`, the localized homepages (`/<locale>` and `/<locale>/`
for all 14 supported locales, for fail-open Network Pulse SSR pre-seeding),
`/api`, `/api/*`, `/citizens`, and `/citizens/*`. All other static pages and
assets (docs, specs, updates, images, `/_nuxt/*`) bypass the Worker completely
and are served directly by Cloudflare Pages.

## Bundling into `.output/public/`

- Automatically runs during `npm run generate` when `LOTUS_PUBLIC_BUILD=1`
  (unless opted out with `LOTUS_PUBLIC_CITIZENS=0`) or whenever
  `LOTUS_PUBLIC_CITIZENS=1`.
- Can also be staged explicitly after a build with:
  ```bash
  npm run stage:citizens-edge
  ```
- Copies:
  - `edge/member-edge.mjs` -> `.output/public/_worker.js`
  - `edge/_routes.json` -> `.output/public/_routes.json`

Keep all secrets and environment bindings in the Cloudflare Pages project
configuration — never commit secrets or write them into `.output/public/`.

## Required Cloudflare Pages Environment Variables

Configure these bindings in the Cloudflare Pages **production** environment
(keep `LOTUS_MEMBER_EDGE_ENABLED` unset in Preview/staging deployments unless
explicitly testing against a dedicated non-production origin):

| Variable | Required | Description |
| --- | --- | --- |
| `LOTUS_MEMBER_EDGE_ENABLED` | Yes (`"1"` to enable) | Master kill switch. When unset or not `"1"`, `/api/*` fails closed with `503` JSON (`Cache-Control: no-store`) and `/citizens/*` serves static Nuxt assets directly. |
| `LOTUS_CITIZENS_ORIGIN` | Yes (when enabled) | Exact `https://<hostname>` origin of the Go Citizens backend (no path, port, or query; must differ from `LOTUS_SITE_ORIGIN`). |
| `LOTUS_CITIZENS_EDGE_SECRET` | Yes (when enabled) | 32-byte base64url (43-char) shared secret sent in `X-Lotus-Citizens-Edge` and validated by `hosted_edge.go`. Store as a Cloudflare Pages **Secret**. |
| `LOTUS_SITE_ORIGIN` | Optional | Public site origin. Defaults to `https://lotus.net`. Requests arriving on other origins (e.g. `*.pages.dev` preview URLs) are rejected with `404` on `/api/*`. |
| `CF_ACCESS_CLIENT_ID` | Optional | Cloudflare Access service token client ID, forwarded as `CF-Access-Client-Id` when both Access vars are configured. Store as a **Secret**. |
| `CF_ACCESS_CLIENT_SECRET` | Optional | Cloudflare Access service token client secret, forwarded as `CF-Access-Client-Secret` when both Access vars are configured. Store as a **Secret**. |
| `LOTUS_MEMBER_RESEND_WEBHOOK_ENABLED` | Optional (`"1"`) | Enables `POST /api/member/webhooks/resend` forwarding with Svix signature headers. Off by default. |
| `LOTUS_MEMBER_SPONSORSHIP_WEBHOOK_ENABLED` | Optional (`"1"`) | Enables `POST /api/member/sponsorship/webhook` forwarding with `Stripe-Signature`. Off by default. |

> **IMPORTANT (IMPCD C1 Origin Isolation):** Production `lotus.net` **MUST** set
> `LOTUS_CITIZENS_ORIGIN` to the **unified production Citizens origin** (for
> example, `https://wallet.lotus.net`) backed by production PostgreSQL
> and production credentials. **NEVER** point production `LOTUS_CITIZENS_ORIGIN`
> at a staging, testnet, or preview Citizens backend.

## Security Invariants (IMPCD C1)

1. **Fail-closed when disabled or misconfigured:** Missing/invalid
   `LOTUS_CITIZENS_ORIGIN` or `LOTUS_CITIZENS_EDGE_SECRET`, or
   `LOTUS_MEMBER_EDGE_ENABLED !== "1"`, returns `503` JSON with
   `Cache-Control: no-store` on allowlisted `/api/*` routes while `/citizens/*`
   continues serving static assets cleanly.
2. **Strict `/api/*` allowlist:** Only approved Citizens auth, member, wallet,
   test-funds, distribution, mining, and sponsorship routes (and optionally
   enabled webhooks) are forwarded. Arbitrary `/api/*` paths return `404`.
3. **Spoof-proof client IP:** Reconstructs upstream headers from an explicit
   allowlist, setting `X-Lotus-Client-Ip` exclusively from Cloudflare's
   `CF-Connecting-IP` and stripping any client-supplied `X-Lotus-Client-Ip`,
   `X-Forwarded-For`, `Forwarded`, or `X-Real-IP`.
4. **Origin & secret authentication:** Sends `X-Lotus-Citizens-Edge` on every
   upstream call and enforces exact `Origin` and `application/json` checks on
   browser mutations.
5. **No-store API responses & verbatim session cookies:** Forces
   `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, and
   `X-Content-Type-Options: nosniff` on all `/api/*` responses, and forwards
   `__Host-lotus.citizens_session` `Set-Cookie` headers verbatim without
   stripping attributes.
6. **Guest HTML fast-path:** On `/citizens/` HTML responses when enabled,
   injects `data-citizens-guest=""` on `<html>` when no
   `__Host-lotus.citizens_session` cookie is present (skipping the initial
   `/api/member` 401 round-trip) and sets `Cache-Control: private, no-store`
   with `Vary: Cookie`.

## Testing

```bash
node --test edge/member-edge.test.mjs
```
