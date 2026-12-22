# Exploratory QA loop scenario catalog

This page codifies the mandatory real-world QA scenarios that every `exploratory-qa-loop` run executes across **Vase**, **Citizens**, and **Explorer** on an isolated local stack. Each scenario preserves regression coverage for production edge cases across responsive viewports, browser storage boundaries, OPAQUE account authentication, and live chain indexing.

## Execution environment and viewports

### Isolation and safety rules

- Execute all interactive tests against a **disposable local stack** (isolated node/Chronik data directory, temporary account database, and local mail sink). Never target, mutate, or send mail from production or staging endpoints.
- Keep raw credentials, Recovery Codes, Recovery Shares, and signed transaction hex out of bug tickets and console logs.
- Verify `Cache-Control: no-store` and `Referrer-Policy: no-referrer` on authenticated and claim routes.

### Mandatory viewport matrix

Every scenario group below MUST pass in a real browser across all three canonical viewports:

| Viewport | Dimensions | Simulation requirements |
| --- | --- | --- |
| Desktop | `1440x900` | Pointer hover, keyboard Tab/Escape focus order, wide split panels and flush-right drawers |
| Tablet | `834x1194` | Touch targets (`>= 44x44` CSS px), medium grid breakpoints, drawer backdrop dismissal |
| Mobile | `390x844` | iOS Safari safe-area simulation (`env(safe-area-inset-top)`, `env(safe-area-inset-bottom)`), virtual-keyboard viewport shrink, `overscroll-behavior: contain`, zero horizontal scroll (`document.documentElement.scrollWidth <= window.innerWidth`) |

## Claim links

### Logged-out mobile claim overlay visibility (`QA-CLAIM-01`)

- **Precondition:** Browser has no unlocked session (logged out or fresh storage). Open `/claim/<code>` (or `#claim=...`) at `390x844` with iOS Safari safe-area insets enabled.
- **Steps:** Inspect the rendered DOM and bounding box of the incoming Claim Link envelope dialog.
- **Assertions:**
  - The claim overlay renders via `<Teleport to="body" :disabled="!isBrowser">` directly under `document.body`, escaping any parent stacking context, `overflow: hidden`, or transform clipping.
  - The envelope card, amount, optional PIN input, and primary action button are 100% visible within the `390x844` viewport without overlapping the bottom safe-area bar, and scrolling inside the backdrop uses `overscroll-behavior: contain`.
  - SSR and non-browser unit-test renders disable `<Teleport>` cleanly with zero hydration or unmount errors.

### Create Wallet & Claim flow (`QA-CLAIM-02`)

- **Precondition:** Fresh browser storage (`vaultStatus === 'create'`) visiting `/claim/<code>`.
- **Steps:** Tap **Create Wallet & Claim** on the logged-out claim overlay, then complete wallet creation or account sign-in; repeat with an existing locked local vault (`vaultStatus !== 'create'`).
- **Assertions:**
  - When no vault exists, tapping **Create Wallet & Claim** closes the overlay without throwing an uncaught vault error, scrolls smoothly to the onboarding card, and shows the contextual notice explaining that the Lotus Payment Link will open automatically right after wallet creation or sign-in.
  - When a locked vault already exists on the active network profile, the notice prompts the user to unlock their existing wallet rather than attempting to overwrite it.
  - Immediately after the wallet opens, the pending Claim Link modal re-opens automatically with the exact claim code preserved.

### Instant contact refresh on claim (`QA-CLAIM-03`)

- **Precondition:** Unlocked wallet claiming an incoming link (or sender receiving a verified `gift_claimed` return update carrying `recipientPaymentCode`).
- **Steps:** Complete the claim (or refresh Inbox after the recipient claims) and immediately open the **Contacts** list and the **Send -> To** picker without reloading the page.
- **Assertions:**
  - `savedContacts` refreshes reactively in memory (`refreshContacts()`), so the newly saved counterparty contact label appears immediately in both the Contacts drawer and the Send recipient autocomplete badge.

### `/claim/<code>` URL cleanup on completion or close (`QA-CLAIM-04`)

- **Precondition:** Open the wallet directly via `/claim/<code>` or `#claim=<code>`.
- **Steps:** Either complete the claim transaction or dismiss/close the claim overlay, then inspect `window.location.pathname` and `window.location.hash` and refresh the browser.
- **Assertions:**
  - Completing or closing the claim flow invokes `window.history.replaceState(null, '', '/')` and clears the in-memory pending claim entry.
  - Reloading the page or locking/unlocking the wallet does not re-trigger the already-claimed or dismissed `/claim/<code>` modal.

### Inbox `gift_claimed` amount and recipient label (`QA-CLAIM-05`)

- **Precondition:** Wallet A generates a Payment Link for a known XPI amount (for example `1,250 XPI`) with an optional recipient label; Wallet B claims the link and sends the signed `gift_claimed` notification.
- **Steps:** Open Wallet A's **Inbox** after `refreshInbox()` processes the `gift_claimed` message.
- **Assertions:**
  - The Inbox card displays the exact claimed XPI amount resolved from the matching pending gift record (`giftAtoms`) or funding transaction output (`amountAtoms`), never `0 XPI` or blank.
  - The card title uses the recipient's name or saved recipient label (`"<Label> claimed your link"`), shows the `Verified` badge when `senderVerified` is true, marks the outgoing pending gift status as `claimed`, and saves the recipient's payment code to contacts.

### Deterministic on-chain gift discovery and encrypted `StateCiphertext` cloud sync (`QA-CLAIM-06`)

- **Precondition:** Account-connected Wallet A creates pending Payment Links, saves contacts, and attaches transaction notes.
- **Steps:**
  1. Restore the same Recovery Code in a clean browser profile (no local storage) and run outgoing gift discovery against Chronik/Explorer.
  2. Sign in to the same Lotus account on Device B and pull the account state bundle.
- **Assertions:**
  - Outgoing gift keys derive deterministically from the wallet seed, `listTransactionOutputs` acquires a valid `snapshotToken` (via block height `1`), and unclaimed on-chain gifts are rediscovered and reclaimable even without prior local metadata.
  - Contacts, transaction notes, and pending gift metadata sync end-to-end across devices inside encrypted `StateCiphertext` (`WalletStateBundle`), never exposing plaintext labels, notes, or claim secrets to the server.

## Authentication and password hygiene

### Already-registered email starting enrollment (`QA-AUTH-01`)

- **Precondition:** `alice@example.com` already owns a verified Lotus account.
- **Steps:** Submit `alice@example.com` to the new-account signup / `POST /api/auth/start-enrollment` form on Citizens or Vase, and compare the HTTP response timing/payload against an unregistered email address while inspecting the local mail outbox.
- **Assertions:**
  - The HTTP response status and user-facing confirmation copy are indistinguishable from a fresh enrollment request (zero account enumeration over HTTP).
  - Instead of silently dropping the request or creating a duplicate enrollment row, the mail queue dispatches an `existing-account` sign-in reminder email (`"You already have a Lotus account"`) containing a `#signin=<token>` link and a reminder that resetting a forgotten password cannot unlock an existing cloud wallet backup without the user's Recovery Code.

### Expired or already-used 15-minute reset link (`QA-AUTH-02`)

- **Precondition:** Generate a password-reset link (`/review/reset-password/#token=...`) that is older than 15 minutes, malformed, or already consumed once.
- **Steps:** Open the link on Desktop and Mobile (`390x844`) and submit a valid new password (if the form is shown) or inspect the initial validation state.
- **Assertions:**
  - When `INVALID_TOKEN` (or an expired/used reset-link error) is returned, the UI clears sensitive form fields and displays a clear `role="alert"` error banner stating that the reset link has expired or was already used, paired with a full-width **Go to sign in** action to request a fresh link (never a generic `"password could not be saved"` message).
  - HTTP `429` responses display a specific rate-limit retry message, and safe-area bottom padding keeps the action button clear of the mobile home indicator.

### Confirm Password and entropy bar on Citizens and Vase (`QA-AUTH-03`)

- **Precondition:** Open account enrollment and password-reset forms in Citizens (`/citizens/`, `/review/reset-password/`) and wallet/account password forms in Vase.
- **Steps:** Type passwords of increasing complexity (`< 12` chars, repeated chars, mixed-case + digits + symbols), then enter mismatched and matching values in **Confirm new password**.
- **Assertions:**
  - Both Citizens and Vase render the shared `@givelotus/ui` `UiPasswordStrength` 4-segment strength bar with live `~N bits` entropy readout (`Weak`, `Fair`, `Good`, `Strong`) styled strictly via `--ui-*` theme tokens (and without pulling multi-megabyte dictionary chunks into the main bundle).
  - **Confirm new password** is required on all enrollment (including public Citizens enrollment), reset, and password-change flows, displaying a live match/mismatch badge (`✓ Passwords match` vs `Passwords don’t match`) and keeping submit buttons disabled while `password.length < 12` or `password !== confirmation`.

### Inline Forgot Password with wallet-loss warning (`QA-AUTH-04`)

- **Precondition:** Open the Lotus account sign-in panel in Vase (`AccountWalletPanel`) or Citizens.
- **Steps:** Click the inline **Forgot password?** control next to the password label; also inspect `/review/reset-password/` when `sharedAccountAuth` is enabled.
- **Assertions:**
  - Vase switches inline to the password-reset request form without opening a broken external window, displaying a prominent `data-testid="lotus-account-reset-warning"` notice that resetting a forgotten password (unlike changing it while signed in) cannot decrypt an existing cloud wallet backup and that the wallet will be lost without the user's **Recovery Code** or **Recovery Shares**.
  - On `/review/reset-password/`, the submit button stays disabled until the user checks the explicit acknowledgment checkbox confirming that a reset will not unlock an existing wallet backup without their Recovery Code.

### Safe account password change vs local-only vault password change (`QA-AUTH-05`)

- **Precondition:** Test two distinct wallets in Vase: (a) a local-only browser vault not linked to a Lotus account, and (b) an unlocked Lotus account wallet with a server backup.
- **Steps:**
  1. In the local-only wallet, open **Settings -> Security** and change the local vault password using the current password, new password, and confirmation.
  2. In the account-connected wallet, run **Change Lotus account password safely**.
- **Assertions:**
  - **Local-only Change Password** re-encrypts the local vault (`vase-vault:wallet:1`) completely offline with zero network calls, rejects an wrong current password without corrupting the existing vault, and immediately unlocks cleanly with the new password.
  - **Account Change Password** re-wraps and verifies the encrypted server wallet backup under the new credential before rotating the OPAQUE password so cloud backup continuity is preserved.

## Send and calculator

### Over-balance red amount and disabled actions, including huge overflows (`QA-SEND-01`)

- **Precondition:** Funded wallet with a known spendable balance (for example `500 XPI`), tested both with an empty **To** field (**Generate Payment Link** mode) and with a valid `xpi1...` / `txpi1...` recipient (**Send** mode).
- **Steps:**
  1. Enter an amount `1` atom above spendable balance (for example `500.000001`).
  2. Enter an astronomical overflow input exceeding `MAX_MONEY` / `u64` (for example `999999999999999999999999`).
  3. Reduce the amount back below the spendable balance.
- **Assertions:**
  - Whenever the entered amount exceeds spendable balance — including huge numeric strings that throw or overflow fixed-width integer parsers — the hero amount input, `XPI` unit label, and `AmountCalculator` result turn semantic danger red (`#f87171`), and the calculator expression bar announces `Exceeds spendable balance` with `role="alert"`.
  - Both **Send** and **Generate Payment Link** primary buttons (`data-testid="send-primary-btn"`) are strictly `:disabled` while over balance and re-enable immediately once the amount returns within spendable bounds.

### Localized grouping commas (`QA-SEND-02`)

- **Precondition:** Open the **Send** composer and `AmountCalculator` on Desktop and Mobile.
- **Steps:** Type multi-digit integer and decimal amounts (`1000`, `1234567.89`, `1000000000.000001`) via both hardware keyboard and on-screen calculator buttons, and edit digits in the middle or paste grouped text (`1,250.50`).
- **Assertions:**
  - Integer digits render with `Intl.NumberFormat` locale grouping separators (`1,234,567.89`) in both the Send composer input and the calculator hero readout while preserving trailing decimal points and exact fractional digits up to 6 decimal places during active typing.
  - Pasting or editing grouped numbers strips grouping whitespace/commas cleanly into the underlying raw decimal model without NaN glitches or rejected form submission.

### Fresh amount sync when opening Generate Payment Link (`QA-SEND-03`)

- **Precondition:** Unlocked wallet on the **Send** tab with no recipient entered.
- **Steps:**
  1. Enter `25` XPI on the Send screen, click **Generate Payment Link**, then close the drawer without creating the link (or after creating one).
  2. Change the Send screen amount to `80` XPI and click **Generate Payment Link** again.
- **Assertions:**
  - Opening the **Generate Payment Link** drawer always syncs `amountInput` (and resets `amountUnit` to `XPI`) from the current Send composer `initialAmount` rather than retaining a stale cached `25` XPI from the previous drawer session.

### Zero keypad vertical bounce (`QA-SEND-04`)

- **Precondition:** Open the **Send** tab at `390x844` (Mobile), `834x1194` (Tablet), and `1440x900` (Desktop).
- **Steps:** Rapidly tap digits, `+`, `-`, `MAX`, `⌫`, and `C` on `AmountCalculator`, transitioning across empty expression, active arithmetic expression, secondary USD/XPI conversion line, and `Exceeds spendable balance` error state, and across medium (`11-15` chars) and compact (`> 15` chars) font-size thresholds.
- **Assertions:**
  - The calculator keypad grid buttons maintain fixed `getBoundingClientRect().top` and `.height` coordinates (`0px` vertical jitter/bounce) across all expression, conversion, error, and font-scaling state changes, with **To** and **Note** fields stably anchored below the keypad.

## Explorer and cross-app visual parity

### Deep links across Block, Transaction, Address, and Token routes (`QA-EXP-01`)

- **Precondition:** Local `explorer/stats` server serving the static Nuxt 4 Explorer SPA (`/webui`) connected to the local Chronik/node stack with at least one mined block, native XPI transfer, and token transaction.
- **Steps:** Perform both in-app client navigation and cold browser reloads (`Cmd+R` / direct `curl -i` HTML entry) on `/block/<hash-or-height>`, `/tx/<txid>`, `/address/<xpi-or-txpi-addr>`, `/token/<tokenId>`, `/mining`, and `/economics`, plus an unknown `/api/v1/explorer/nonexistent` endpoint and `/healthz`.
- **Assertions:**
  - Cold reloads on every SPA deep link return `200 OK` with `/webui/index.html` and hydrate directly into the requested entity view with zero multi-pass layout bounce.
  - Unknown `/api/*` paths still return real `404` JSON responses (never HTML SPA fallback), and `/healthz` responds locally without probing upstream node health.
  - Arbitrary coinbase/miner messages and script payloads render strictly as escaped text interpolation (zero `v-html` XSS vectors).

### Live SSE watch updates (`QA-EXP-02`)

- **Precondition:** Open Explorer home, an active `/address/<addr>` page (with watch enabled), and a pending `/tx/<txid>` page connected to `/api/watch` SSE.
- **Steps:** Broadcast a new transaction touching the watched address, observe mempool/Snowstorm status updates, mine a block confirming it, then simulate a brief SSE disconnect and reconnect.
- **Assertions:**
  - Live SSE events update the tip height pill, recent blocks/mempool table, and transaction status (`Unconfirmed` -> `Frozen` -> `Confirmed`) in place without full-page flicker or duplicate rows.
  - After SSE reconnect, Explorer re-establishes the stream and reconciles missed state via pinned HTTP snapshot reads.

### `lotus-dark` and `lotus-light` contrast and legibility (`QA-EXP-03`)

- **Precondition:** Render **Vase Web**, **Citizens** (`/citizens/*`, `/review/account*`, `/review/reset-password*`), and **Explorer** under `[data-ui-theme="lotus-dark"]` (default obsidian `#0b0e14` canvas, `#131822` surface, `#181f2c` elevated, `#e85d99` Lotus pink accent) and toggle `[data-ui-theme="lotus-light"]`; also inspect `lotus.net` public marketing pages.
- **Steps:** Audit computed contrast ratios and visual screenshots across cards, inputs, badges, disabled buttons, tabular amounts, QR codes, and focus rings.
- **Assertions:**
  - Body copy, muted metadata, semantic `ok` (`#34d399` dark) / `danger` (`#f87171` dark) states, pill badges, and Reka UI overlays (`UiDrawer`, `UiDialog`, `UiSelect`, `UiTabs`, `UiTooltip`, `UiPasswordStrength`) meet WCAG AA legibility in both `lotus-dark` and `lotus-light` with zero white-on-white or dark-on-dark text regressions.
  - `lotus.net` public editorial/marketing pages outside Citizens app routes retain their light editorial styling undisturbed.

### Mobile table responsiveness (`QA-EXP-04`)

- **Precondition:** Open Explorer home, Block transactions, Address history/UTXOs, Token holders/transfers, and Mining/Economics views at `390x844` and `834x1194`.
- **Steps:** Scroll vertically and horizontally across data tables containing full 64-hex digests, long `xpi1...` / `txpi1...` addresses, and large `u64` atom amounts.
- **Assertions:**
  - The page viewport never develops horizontal overflow (`scrollWidth <= innerWidth`); wide `LotusTable` containers scroll cleanly inside bounded `overflow-x: auto` wrappers or collapse cleanly into stacked mobile rows while keeping truncated hashes/addresses copyable and full-row hit targets clickable.

### Zero Rapture theme regression (`QA-EXP-05`)

- **Precondition:** Run `@givelotus/ui` (`web/lotus-ui`) Vitest + theme snapshot suite and build/typecheck Rapture (`givelotus/rapture`) against the shared `@givelotus/ui` package.
- **Steps:** Inspect `UI_BRAND_PALETTES.rapture`, the 7 Signet Stone themes, and shared `Ui*` component CSS variables and prop/slot signatures.
- **Assertions:**
  - `UI_BRAND_PALETTES.rapture` and Signet Stone theme tokens are byte-for-byte unchanged.
  - Shared `Ui*` primitives (`UiDrawer`, `UiPasswordStrength`, `UiDialog`, `UiTabs`, `UiButton`, `UiInput`) reference only `--ui-*` semantic tokens (zero hardcoded Lotus hex values inside theme-agnostic primitives), and Rapture's build and UI tests pass with zero visual or TypeScript regressions.
