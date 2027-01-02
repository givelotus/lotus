# Lotus Citizens Cloudflare Pages Edge Worker

This directory contains the portable, secret-free Cloudflare Pages Advanced Mode
Worker (`member-edge.mjs`) and invocation rules (`_routes.json`) for routing
Lotusia Citizens traffic on `lotus.net`.

## Routing Scope (`_routes.json`)

The Worker intercepts `/`, the localized homepages (`/<locale>` and `/<locale>/`
for all 14 supported locales, for fail-open Network Pulse SSR pre-seeding),
`/updates/`, its 14 localized pages and `/updates/feed.xml` (the posts published
now replace the built ones; see below),
`/api/network-pulse`, `/citizens/@*` (for public profile OpenGraph metadata
injection directly from `https://citizens.lotus.net`), and `/samples/games/*`.
All Citizens browser API calls go directly to `https://citizens.lotus.net`, and
all other static pages and assets (docs, specs, images, `/_nuxt/*`)
bypass the Worker completely and are served directly by Cloudflare Pages.

`/api/member/vase-auth/verify` must stay in the list. Account traffic goes straight to
`citizens.lotus.net`, but a wallet answering a Sign in with Vase QR code only posts to the
origin that asked, which is `lotus.net`.

`/updates/` is a built page with a copy of the posts in `[data-update-posts]`.
The Worker asks the account service for the current ones
(`GET /api/v1/updates`, kept for a minute) and writes them there, so search
engines and feed readers see a post as soon as it is published. If the service
does not answer within 1.2 seconds, the built page or feed is served as it is.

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

Account routes work when `LOTUS_CITIZENS_ORIGIN` and
`LOTUS_CITIZENS_EDGE_SECRET` are both set, and cannot work when either is
missing. There is no separate switch. Configure the bindings in the Cloudflare
Pages **production** environment, and leave both unset in Preview deployments
unless you are testing against a dedicated non-production origin:

| Variable | Required | Description |
| --- | --- | --- |
| `LOTUS_CITIZENS_ORIGIN` | Optional for `/citizens/@*` | Exact `https://<hostname>` origin of the Go Citizens backend (no path, port, or query; must differ from `LOTUS_SITE_ORIGIN`). When unset or set to `https://citizens.lotus.net`, `/citizens/@handle` fetches public OpenGraph metadata directly from `https://citizens.lotus.net/api/citizens/profile?handle=...&og=1` without `X-Lotus-Citizens-Edge`. |
| `LOTUS_CITIZENS_EDGE_SECRET` | Yes | 32-byte base64url (43-char) shared secret sent in `X-Lotus-Citizens-Edge` and validated by `hosted_edge.go`. Store as a Cloudflare Pages **Secret**. |
| `LOTUS_SITE_ORIGIN` | Optional | Public site origin. Defaults to `https://lotus.net`. Requests arriving on other origins (e.g. `*.pages.dev` preview URLs) are rejected with `404` on `/api/*`. |
| `CF_ACCESS_CLIENT_ID` | Optional | Cloudflare Access service token client ID, forwarded as `CF-Access-Client-Id` when both Access vars are configured. Store as a **Secret**. |
| `CF_ACCESS_CLIENT_SECRET` | Optional | Cloudflare Access service token client secret, forwarded as `CF-Access-Client-Secret` when both Access vars are configured. Store as a **Secret**. |

To stop forwarding, remove `LOTUS_CITIZENS_ORIGIN` or
`LOTUS_CITIZENS_EDGE_SECRET`. `/api/*` then returns `503` JSON
(`Cache-Control: no-store`) and `/citizens/*` serves the static pages.

The two webhook routes (`POST /api/member/webhooks/resend` and
`POST /api/member/sponsorship/webhook`) are always forwarded with their
signature headers. The account service decides whether to accept them: it
answers a webhook only when its own signing secret is set
(`LOTUS_CITIZENS_RESEND_WEBHOOK_SECRET` for Resend,
`LOTUS_STRIPE_WEBHOOK_SECRET` for sponsorship) and the signature verifies. A
service without that secret has no such route and the caller gets an error.

> **IMPORTANT (IMPCD C1 Origin Isolation):** Production `lotus.net` **MUST** set
> `LOTUS_CITIZENS_ORIGIN` to the **unified production Citizens origin** (for
> example, `https://wallet.lotus.net`) backed by production PostgreSQL
> and production credentials. **NEVER** point production `LOTUS_CITIZENS_ORIGIN`
> at a staging, testnet, or preview Citizens backend.

## Security Invariants (IMPCD C1)

1. **Fail-closed when not configured:** Missing/invalid
   `LOTUS_CITIZENS_ORIGIN` or `LOTUS_CITIZENS_EDGE_SECRET` returns `503` JSON with
   `Cache-Control: no-store` on allowlisted `/api/*` routes while `/citizens/*`
   continues serving static assets cleanly.
2. **Strict `/api/*` allowlist:** Only approved Citizens auth, member, wallet,
   test-funds, distribution, mining, sponsorship, and webhook routes are
   forwarded. Arbitrary `/api/*` paths return `404`.
3. **Spoof-proof client IP:** Reconstructs upstream headers from an explicit
   allowlist, setting `X-Lotus-Client-Ip` exclusively from Cloudflare's
   `CF-Connecting-IP` and stripping any client-supplied `X-Lotus-Client-Ip`,
   `X-Forwarded-For`, `Forwarded`, or `X-Real-IP`. The account service parses
   the address and refuses a request that has none.
4. **Origin & secret authentication:** Sends `X-Lotus-Citizens-Edge` on every
   upstream call and enforces exact `Origin` and `application/json` checks on
   browser mutations.
5. **No-store API responses & verbatim session cookies:** Forces
   `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, and
   `X-Content-Type-Options: nosniff` on all `/api/*` responses, and forwards
   `__Host-lotus.citizens_session` `Set-Cookie` headers verbatim without
   stripping attributes.
6. **Guest HTML fast-path:** On `/citizens/` HTML responses when configured,
   injects `data-citizens-guest=""` on `<html>` when no
   `__Host-lotus.citizens_session` cookie is present (skipping the initial
   `/api/member` 401 round-trip) and sets `Cache-Control: private, no-store`
   with `Vary: Cookie`.

## Testing

```bash
node --test edge/member-edge.test.mjs
```
