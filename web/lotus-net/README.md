# Lotus.net private preview

Build the Nuxt site from this directory using Node.js 24.15+ LTS (or another version listed in package.json).

```sh
npm ci
npm run generate
python3 -m http.server 4178 --bind 127.0.0.1 --directory .output/public
```

The dedicated wallet hostname serves Vase Web (`wallets/vase-web`). The marketing site links to the recorded private test payment. The integrated preview links to the network-connected wallet on loopback.

Open http://127.0.0.1:4178/ on this Mac. The server root is .output/public/. Page components live in app/pages/ and share navigation in app/app.vue. For local editing with hot reload, run npm run dev. The local branch site/lotus-net-private-preview owns this review. The running preview and its worktree can be retired after approval and integration, or explicit closure.

The public routes are rendered to HTML at build time. When accounts are needed, the same Nuxt project can use a server build with authenticated routes. Private account data must be served per user and kept out of the static output.

For the integrated release review, generate with `LOTUS_INTEGRATED_REVIEW=1 npm run generate` and serve the output on 127.0.0.1:4179. This build includes the local generated profile registry in Developers and links to Vase on 4191 and the explorer on 4192. The 4178 preview remains available for comparison. For a publication rehearsal, build separately with `LOTUS_PUBLIC_BUILD=1 npm run generate`. This excludes the private registry and both local application destinations.

For a separate loopback build, set `LOTUS_REVIEW_SITE_PORT` to the port that will serve its files. Enable `LOTUS_PEER_TESTNET_REVIEW=1` to link the read-only peer testnet. Set `LOTUS_PEER_WALLET_PORT` and `LOTUS_PEER_EXPLORER_PORT` to the matching status gateway and pinned explorer. Use `LOTUS_REVIEW_WALLET_PORT` and `LOTUS_REVIEW_EXPLORER_PORT` for the independent regtest pair. The member pilot continues to use `LOTUS_MEMBER_WEB_PORT`. Confirm both pairs against their own checkpoints before sharing the local URL.

## Site languages

English is the only site locale. Shared navigation and accessibility labels
read from `app/locales/en.json` through the Vue I18n plugin. The layout sets
the document language from the active locale. Editable body copy stays
in the pages and writing sources during English review. Add locales only
after that review.

## Website brief

Lead with Lotus. Tell a first-time wallet user why Lotus exists, how it works and what they can do today. Keep V1 out of the homepage, primary navigation and onboarding. Put older specifications under Build → Documentation → Legacy. Do not link Lotus Legacy node binaries from the site: the Legacy page explains why they are retired, and `scripts/releases.mjs` leaves them out of the release data. Mark Lotus V2 as in development wherever availability matters.

Use Cloudflare Pages for marketing and the approved lotus-network GCP project for state and backend services. Public cutover follows owner approval. Review the loopback preview first. Keep deployment independent of the paused social product, preserve its code, data and deployment state, and reserve wallet.lotus.net for Vase. The [hosting inventory and rollback procedure](hosting/README.md) record the observed routing and the proposed cutover.

Apply Roost’s October 2021 Lotus Logo Usage Guidelines. Use the full-colour primary lockup on white or black. Use Brandon Grotesque when installed and the guide’s digital fallback, Arial, otherwise.

## Product plan

The [V2 product roadmap](review/v2-product-plan.md) covers user research, wallet and extension milestones, specifications, releases and explorer qualification.

## Review materials

- [Homepage draft](review/homepage.md) and [source notes](review/story-sources.md)
- [Concept review](review/impcd.md) and [rhetorical review](review/imprd.md)
- [Product, release and acquisition evidence](review/product-evidence.md)
- [ABC rebase plan and wallet checkpoint](review/abc-rebase.md)

## Visitor checks • November 26, 2026

Automated Chrome visits at 1440, 390 and 320 CSS pixels started at Home for each task. Find a wallet reached the Lotusia Web Wallet listing. How to get XPI reached the receiving instructions. The release route continues through Legacy releases to the versioned v11.6.1 files. Build → Documentation → Legacy releases reaches the same archive. Build with Lotus reached the Dart SDK quickstart. Learn reached the explanation of public payments. Each destination had one primary heading, no horizontal page overflow and no browser runtime error. The original fifteen external destinations responded over HTTPS. The two release archives matched their published checksums. Both public SDK quickstarts passed at the revision shown on Build.

These checks cover routes and visible instructions. First-time-user comprehension and the author’s approval of the first-person text still need human review.

The Developers directory and its downloadable JSON share app/data/tooling.json and the wallet profile in sdk/fixtures/vase-v2-regtest/1.json. The generate, build and dev commands first render the specification pages from `docs/lotus/` in the tree being built, so a merge that changes a specification changes the site. A specification file the site publishes that is missing from the tree fails the build. Source links name the build's commit (`BUILD_VCS_NUMBER`, else `git rev-parse HEAD`, else `main`).

## Browser journeys by visitor goal

With the private site preview running, use `npm run test:personas`. The runner uses the Vase Playwright dependency and starts each role in a fresh browser context. Set `LOTUS_SITE_BROWSER=webkit` for WebKit or `LOTUS_SITE_URL` for another build with the same journeys. The runner prints the text it found for each question alongside the page where it found the evidence.

The assertions verify discoverability, page evidence and actions. For an IMPRD pass, ask readers to answer those questions in their own words before showing them the intended answer. Record where they clicked first and where they got stuck. Run the same prompts with actual first-time users to learn what they understood and whether they would return.

## Add an essay

Add its Markdown body to `writing/<slug>.md` and publication metadata to
`writing/index.json`. Retain the original link. Use an archive note if the
piece names old software, old programs or historical payment instructions.
The regular site build renders the essay and indexes it at `/writing/`.

## Rebuild the Why Lotus PDF

Edit `presentations/why-lotus.html`, then run `node scripts/why-lotus-pdf.mjs`
with the Vase Playwright Chromium installed. Commit the editable deck and the
rendered `public/why-lotus/why-lotus.pdf` together. Why Lotus links to the PDF.
