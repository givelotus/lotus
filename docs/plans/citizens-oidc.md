# Continue with Lotus and connected apps in Citizens

**Status** — Proposal for an initial web sign-in pilot. [Implementation issue #37](https://github.com/givelotus/lotus/issues/37)

Citizens members can use their Lotus account to sign in to FairClassifieds and independently operated sites. Citizens gives members a place to open those apps and control what they share. A site gets a verified account identifier and any approved profile fields. Browser Connect remains the way an app asks a wallet to connect or approve a payment.

## Member experience

1. Choose **Continue with Lotus** on an app. The browser opens a Lotus-hosted page whose address the member can recognize.
2. Sign in to Citizens if needed. On the first connection, Lotus shows the registered app name, verified domain, and requested fields. The member can approve or decline. A previously approved app can continue directly when the member has an active Lotus session and asks for the same approved fields. Additional fields require fresh consent.
3. Return to the app signed in. Each app creates its own session and handles its own account recovery, roles, and policies.

The **Apps** tab in Citizens shows one tile per connected app, with its name, domain, and an **Open** action. Selecting a tile shows the granted fields, connection date, and last successful sign-in *through Lotus*. **Disconnect** withdraws the grant and invalidates its active profile tokens. The site retains control of its own sessions and any data it already received. The UI explains this before disconnecting. A member can reconnect and receive the same account identifier. Keep an app's launch URL distinct from its registered sign-in callback.

## Identity and profile

| Requested scope | Information the app can receive |
| --- | --- |
| `openid` | A stable, opaque pairwise `sub` for the app's registered sector. Independent apps get different IDs. |
| `profile` | `name` for the member's display name, plus `preferred_username` and `picture` when available and approved. |
| `email` | The email address and `email_verified` after approval. Include an email only when Citizens has verified the current address. |

The app uses the combination of issuer and subject (`iss`, `sub`) as its account key. An app linking an existing account requires the user to authenticate to that account as well. Shared email is insufficient proof of ownership. The issuer preserves pairwise subjects across email changes, reconnection, key rotation, and service migrations. Phase one assigns separate sectors to independent apps and records the sector with registration.

The profile contract excludes wallet addresses, balances, membership or subscription details, and shipping information. The consent screen should summarize the actual fields, since partner apps may already know or correlate a shared email address. [OIDC Core sections 5 and 8](https://openid.net/specs/openid-connect-core-1_0.html#Claims)

## What happens during sign-in

1. The app's backend starts a sign-in and stores one-time state, a nonce, and a PKCE verifier against that browser session. It redirects to the Lotus authorization endpoint with its client ID, exact registered callback URL, requested scopes, state, nonce, and a SHA-256 PKCE challenge.
2. Lotus authenticates the member against the existing Citizens identity and checks the grant. After approval, Lotus redirects the browser to the registered callback with a short-lived, one-use authorization code and the original state. A decline returns the standard authorization error to the validated callback.
3. The app verifies the returned state and trades the code for tokens over HTTPS from its backend, presenting its client credentials and PKCE verifier. Lotus checks client and redirect binding, code lifetime, and the verifier, then consumes the code atomically.
4. The app's OIDC library validates the signed ID token against the issuer's published signing keys, including issuer, audience, signature, expiry, and nonce. If the app requests profile data, its backend uses the access token at UserInfo and verifies that the returned subject matches the ID token. The app then establishes its own session.

Use a maintained OIDC provider implementation and standard client libraries. Start with confidential server-side web clients, Authorization Code with S256 PKCE, exact HTTPS callback registration, short-lived opaque UserInfo tokens, and no refresh tokens. A disconnected grant must fail subsequent UserInfo requests even if a token has time left. Keep provider signing keys managed, publish overlapping verification keys during rotation, and exclude secrets, tokens, authorization codes, and profile fields from routine logs. Token, authorization, and user-specific responses use `Cache-Control: no-store`. [OIDC Core](https://openid.net/specs/openid-connect-core-1_0.html#CodeFlowAuth) · [OAuth security best current practice](https://www.rfc-editor.org/rfc/rfc9700.html#section-2)

## FairClassifieds integration contract

Use the Rust `openidconnect` crate with discovery. The production issuer is proposed as `https://id.lotus.net` and staging as `https://id.staging.lotus.net`. Each discovery document's `issuer` must exactly match its ID tokens' `iss`. Publish `authorization_endpoint`, `token_endpoint`, `userinfo_endpoint`, and `jwks_uri` as absolute HTTPS URLs. Publish `response_types_supported: ["code"]`, `grant_types_supported: ["authorization_code"]`, `code_challenge_methods_supported: ["S256"]`, `subject_types_supported: ["pairwise"]`, and `scopes_supported: ["openid", "email", "profile"]`. The initial contract selects `client_secret_basic` and RS256. Advertise both choices in discovery and put a `kid` in each ID token that identifies its public signing key in JWKS.

Require state, nonce, and S256 PKCE on authorization requests. Echo the original state on success and `error=access_denied` when a member declines or cancels after callback validation. Include the original nonce verbatim in the signed ID token. Reject unknown callbacks locally. `/token` authenticates the confidential client and checks the exact callback and verifier bound to the authorization code. Redemption is atomic. Return `invalid_grant` for a reused code without issuing tokens. A pairwise `sub` remains opaque, stable, and permanently reserved to its original account.

| Environment | Client registration label | Exact callbacks |
| --- | --- | --- |
| Staging | `fairclassifieds-staging` | `https://api.staging.fairclassifieds.com/v1/auth/oidc/lotus/callback`, `http://localhost:8080/v1/auth/oidc/lotus/callback` |
| Production | `fairclassifieds-prod` | `https://api.fairclassifieds.com/v1/auth/oidc/lotus/callback` |

Allow the exact loopback URL as an explicit staging-only development exception. Keep the production callback and credentials separate. Registration labels are distinct from the client IDs the provider returns.

Before FairClassifieds enables `AUTH_LOTUS_OIDC_ENABLED=true` in an environment, provide its verified issuer URL, registered client ID, signing algorithm, and scope list. Transfer that environment's client secret through the approved secret store. Verify first login, repeat login with the same subject, consent denial with unchanged state, and code replay rejection through FairClassifieds' relying-party integration. Record the environment and result without copying secrets or tokens into the ticket. The [metadata check](tools/check_oidc_metadata.py) covers public discovery and JWKS before the interactive tests.

## Publishing and integration

Use **`https://id.lotus.net`** as the proposed production issuer and a separate issuer with separate credentials and keys for staging. Confirm the production hostname before onboarding partners because the issuer becomes part of the external account identifier.

| Deliverable | Proposed publication |
| --- | --- |
| Provider metadata and signing keys | Serve `/.well-known/openid-configuration` at the issuer. It advertises the authorization, token, UserInfo, and key URLs. Discovery and public keys can be cached with explicit lifetimes coordinated with key rotation. |
| Sign-in and account data | Run the authorization, token, and UserInfo endpoints on the HTTPS identity service. Bridge to the existing Citizens account using its stable internal account ID. Keep private signing keys and the member's session at Lotus. |
| Developer docs and example | Publish a guide under `lotus.net/developers/sign-in/` and a runnable server-side example in the repository. Give pilot partners an issuer URL, client ID, and a securely delivered client credential after verifying their domain and registering their exact callbacks. |
| Button assets | Publish versioned artwork and CSS through the website's static hosting. The button links to the site's own sign-in route, which starts the redirect. |

The first integration needs an issuer URL, app credentials and a standard OIDC library. An optional JavaScript package can come later if multiple integrations need the same UI helper. Its role would be to start navigation to the app's sign-in route. Client credentials, token exchange, and validation belong on the server. [OIDC Discovery](https://openid.net/specs/openid-connect-discovery-1_0.html#ProviderConfig)

## Pilot and release criteria

- Pilot FairClassifieds first using the public contract. Confirm its launch and callback URLs with the FairClassifieds team during registration. Add an independently hosted pilot with a standard client library. Verify new sign-in, returning sign-in, scope requests and refusal, existing-account linking, and the Citizens launcher and disconnect flow.
- Verify stable subjects on email change and reconnection, distinct subjects across independent clients, and continued verification during signing-key rotation. Verify rejected redirect mismatches, nonce and state mismatches, incorrect PKCE, reused or expired codes, and blocked UserInfo access after disconnect.
- Run OpenID Foundation conformance tests for the supported pilot profile before expanding onboarding. Set provider ownership, support and recovery procedures, client registration and disablement, retention, monitoring, and rollback before offering self-service registration. [OpenID conformance testing](https://openid.net/certification/)

## SAML

SAML 2.0 also supports browser single sign-on. It exchanges signed XML assertions and is an option when an enterprise customer already uses SAML. Start with OIDC for web partners. If a pilot requires SAML, define its metadata, certificate rollover, attribute mapping, and account and session behavior through a separate federation integration. [OASIS SAML 2.0 overview](https://docs.oasis-open.org/security/saml/Post2.0/sstc-saml-tech-overview-2.0.html)
