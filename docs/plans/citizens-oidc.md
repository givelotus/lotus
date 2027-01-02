# Continue with Lotus and connected apps in Citizens

**Status** — Proposal, revised 21 December 2026 to the owner's decisions on [issue #37](https://github.com/givelotus/lotus/issues/37). Nothing here is built.

## Purpose

The aim is as many real wallet installs as possible. Most websites will not add wallet code, but nearly all can add a standard OpenID Connect library. **Continue with Lotus** is an OpenID Connect provider for those sites: the site knows nothing about wallets, and the provider's sign-in page puts Vase in front of the site's users.

## Two ways for a site to sign people in

These are separate routes. A site picks one, and the identities they produce are not the same thing.

| | Continue with Lotus (the provider) | Sign in with Vase, integrated directly |
| --- | --- | --- |
| Who it is for | Ordinary websites that want a standard sign-in and no wallet code | Sites willing to talk to the wallet themselves |
| What the site integrates | A standard OpenID Connect library, an issuer URL and client credentials | The [Browser Connect](../lotus/browser-connect.md) sign-in request, using the [TypeScript](../../sdk/typescript/browser-connect/README.md) or [Go](../../sdk/go/browserconnect/go.mod) library to issue a challenge and check the wallet's signature |
| What the site learns about the person | An account ID made for that site, plus a name or email address if the person approves | A public key the wallet derives for that site alone, in the manner of SLIP-0013. The person is pseudonymous: no name, email or address unless the site asks and the person approves |

In both routes each site gets its own identifier for a person, and two sites cannot match their identifiers to find the same person.

## First version

### What the member sees

1. The member chooses **Continue with Lotus** on a site and lands on the Lotus sign-in page.
2. They sign in with Vase, where the wallet approves the sign-in, or with their Citizens account. Either way they arrive as the same Citizens member.
3. On the first visit from a site, Lotus shows the site's registered name, its domain and the fields it asks for. The member approves or declines. Later visits asking for the same fields skip this step.
4. The member returns to the site signed in. The site keeps its own session, roles and recovery.

Citizens gains an **Apps** tab: one tile per connected site, with the fields granted, the date connected, the last sign-in through Lotus, **Open** and **Disconnect**. Disconnecting withdraws the grant and stops further profile requests. The site keeps its own sessions and whatever it already received, and the page says so first. Reconnecting gives the same account ID.

### What the site receives

| Scope | The site receives |
| --- | --- |
| `openid` | `sub`: a stable, opaque account ID for this member at this site. It is the same whichever way the member signed in, differs at every other site, and survives email changes, reconnection and signing-key rotation. |
| `profile` | Display name, and a user name and picture when they exist and the member approves. |
| `email` | A verified email address after approval. Wallet-created accounts carry a placeholder address, which is never released. |

The site keys its account on the issuer and `sub` together. Wallet addresses, balances and membership details are not part of the profile.

### Protocol

Authorization Code flow with S256 PKCE, for server-side sites holding a client secret. Callbacks are registered exactly and must be HTTPS. State and nonce are required. Codes are short-lived and single use. There are no refresh tokens. Profile tokens are short-lived and stop working on disconnect. ID tokens are signed with RS256 and name their key; the provider publishes pairwise subjects, `client_secret_basic` and the three scopes above in its discovery document. [OpenID Connect Core](https://openid.net/specs/openid-connect-core-1_0.html) and the [OAuth security practice](https://www.rfc-editor.org/rfc/rfc9700.html) govern the rest. The [metadata check](tools/check_oidc_metadata.py) tests a published issuer against this profile.

### Where it is built: no new backend

The provider is part of the one Go backend that already serves Citizens accounts, the wallet relay and the wallet connect discovery document, [`web/lotus-net/hosting/members/go`](../../web/lotus-net/hosting/members/go/README.md). It adds no service, deployment, database, or build and deploy job. The issuer is a host name routed to that backend; `https://id.lotus.net` and `https://id.staging.lotus.net` are proposed.

Already on main, to be reused and not written again:

- Citizens accounts, email sign-in and sessions held in PostgreSQL, with numbered migrations.
- Sign in with Vase for Citizens itself: a single-use challenge, signature checking through the Go Browser Connect library, sign-in from a browser extension or by scanning a code with a phone, and a table tying each wallet key to an account.
- Per-site wallet keys in the manner of SLIP-0013: [specified](../lotus/browser-connect.md#deterministic-per-origin-bip-340-key-derivation) and implemented in the TypeScript and Dart libraries, with server-side checking in TypeScript and Go.
- The [wallet relay](../lotus/wallet-relay-connect.md) and the discovery-document check for wallets on another device.

To build, all inside that backend and the Citizens pages of the website:

- The discovery, key, authorization, token and profile endpoints, from a maintained provider library compiled into the backend.
- Tables for registered sites, grants with their per-site account IDs, and codes and tokens.
- The sign-in page offering both ways in, and the consent page.
- Attaching a wallet to an existing Citizens account. The specification defines this (`link`), but the backend does not do it: today a member who signs in to Citizens with Vase for the first time gets a new account, separate from their email one. One identity for one person depends on this.
- The Apps tab.

### Pilot

FairClassifieds is the first site, registered separately for staging and production.

| Environment | Registration | Exact callbacks |
| --- | --- | --- |
| Staging | `fairclassifieds-staging` | `https://api.staging.fairclassifieds.com/v1/auth/oidc/lotus/callback`, `http://localhost:8080/v1/auth/oidc/lotus/callback` (development only) |
| Production | `fairclassifieds-prod` | `https://api.fairclassifieds.com/v1/auth/oidc/lotus/callback` |

Before it is switched on: first sign-in, repeat sign-in with the same `sub`, the same `sub` by wallet and by Citizens account, a different `sub` for a second site, a declined consent, a reused code refused, and profile requests refused after disconnect.

## Member benefit: an address for each site

An idea to plan, for paying Citizens members: an email gateway that gives the member a different address for each site and forwards to their real one, so a site never learns the real address. Other member benefits may follow.

## Later

- A second, independently run pilot site, then the OpenID Foundation [conformance tests](https://openid.net/certification/) before wider onboarding.
- A public developer guide, a runnable example, and button artwork.
- Self-service site registration.
- SAML 2.0, if a customer needs it.

## Open questions

1. Can a person with a wallet but no Citizens account sign in through the provider? That would mean the provider creates an identity from the wallet alone. (Citizens' own Sign in with Vase already does this on main.)
2. If so, what links that identity to a Citizens account the person creates later?
3. Email gateway: which existing mail system carries it? The backend on main sends mail and does not receive or forward any.
4. Email gateway: what does a non-paying member get instead when a site asks for `email`?
5. Email gateway: how does the backend know a member is paying?
6. Which host shows the sign-in page? The wallet derives its key from the page's address, so a sign-in page on a new host name gives members who already sign in to Citizens with Vase a different key there.
7. Is `id.lotus.net` the production issuer? It becomes part of every site's account key and cannot change afterwards.
