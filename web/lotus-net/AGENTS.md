# `web/lotus-net` — Agent Guidelines & Translation Sync Policy

## i18n & Translation Sync Policy

`web/lotus-net` uses `vue-i18n` with `app/locales/en.json` as the canonical key schema and fourteen supported locales:

- `app/locales/en.json` (English — canonical schema)
- `app/locales/es.json` (Español)
- `app/locales/vi.json` (Tiếng Việt)
- `app/locales/th.json` (ไทย)
- `app/locales/tl.json` (Tagalog)
- `app/locales/zh.json` (简体中文)
- `app/locales/ja.json` (日本語)
- `app/locales/ko.json` (한국어)
- `app/locales/id.json` (Bahasa Indonesia)
- `app/locales/pt.json` (Português)
- `app/locales/ru.json` (Русский)
- `app/locales/fr.json` (Français)
- `app/locales/de.json` (Deutsch)
- `app/locales/hi.json` (हिन्दी)

Rules for every PR touching `web/lotus-net`:

1. **Use `vue-i18n` for user-facing copy:** Any new or modified user-facing copy in translated shells or pages MUST go through `t(...)` / `$t(...)` (`useI18n({ useScope: "global" })`) rather than hardcoded strings.
2. **Keep all 14 locales in sync in the same PR:** Whenever you add, rename, or remove keys in `en.json`, update every locale file in `app/locales/` with natural, idiomatic translations in the same commit/PR.
3. **Run the parity check before committing:** Always run:
   ```sh
   npm --prefix web/lotus-net run test:i18n
   ```
   `scripts/check-i18n.mjs` also runs automatically inside `prepare:site` (before `dev`, `build`, and `generate`) and fails the build if any locale has missing keys, extra/orphan keys, empty or non-string values, or mismatched `{placeholder}` variables.
4. **Brand names & terminology:** Keep `Lotus`, `XPI`, `Vase`, `Rapture`, `Explorer`, `Snowstorm`, and `Lotusia` untranslated. Never introduce `V2` / `v2` prefixes in localized user-facing copy.
5. **Locale registration:** `app/utils/locales.ts` is the single source of truth for `SUPPORTED_LOCALES` and `LOCALE_STORAGE_KEY`, shared between `app/plugins/i18n.ts` and `app/app.vue`.
6. **New localized page:** a page served at `/<locale>/<path>/` must be listed in `LOCALIZED_PATHS` (`app/utils/locales.ts`), in `localizedPublicPaths` and `localizedPageNames` (`nuxt.config.ts`), and in `localizedPaths` and `publicSections` (`scripts/sitemap.mjs`). A path missing from `localizedPageNames` fails `npm run generate` with 404s for every non-English locale.


## UI Component Library Policy (`@lotus/ui` + `reka-ui`)

Use the canonical `@lotus/ui` primitives from `web/lotus-ui/` first (this app extends that Nuxt layer). Do **not** hand-roll bespoke raw `<select>`, checkbox toggles, tabs, dialogs, drawers, or custom modals per page.

- `LotusSelect`, `LotusSwitch`, `LotusDialog` (`size="drawer"` for mobile sheets), `LotusTabs`, `LotusAddress`, `LotusBadge` — use directly from `@lotus/ui`. Pass localized `t(...)` props for `copy-label`, `copied-label`, `close-label`, and `placeholder`; never leave English defaults on localized pages. `LotusSelect` option values must be non-empty (Reka `SelectItem` throws on `""`); use a sentinel such as `'default'`.
- Use `reka-ui` primitives (`TabsRoot`, etc.) directly only when an `@lotus/ui` primitive lacks a needed slot.
- Local wrappers in `app/components/ui/` (`LotusButton.vue`, `LotusCard.vue`, `LotusAccordion.vue`) are thin compatibility adapters kept for existing call sites (locale-aware `:to`/`:external`, anchor `:id`s). Do not add new site-local primitives; extend `web/lotus-ui/` instead.

## Citizens account pages: mainnet by default, testnet kept

The Citizens account pages (`app/review/account.vue` and the panels it mounts) show Lotus mainnet unless the member picks the testnet with the switch above the receiving address. The choice lives in `app/composables/useCitizensNetwork.ts`; use it instead of naming a network, a chain ID or an Explorer URL in a component.

- Chain IDs come from the generated `sdk/typescript/browser-connect` bindings, and address prefixes from the account service's answers (`profile.addressHrp`, `networks[].address_hrp`). Do not write `xpi`, `txpi` or a `bip122:` value into a page.
- Requests for a receiving address or payout history name their network (`withNetwork(path)`). The Pages edge (`edge/member-edge.mjs`) passes `?network=mainnet|testnet` on those routes only; a new route that needs it must be added there and to `edge/member-edge.test.mjs`.
- A panel must not show an address under one network's name when the account service answered for another: compare `profile.network` with what was asked, as `MemberWalletAddress.vue` does.
- The service side is described in [`hosting/members/go/README.md`](hosting/members/go/README.md#receiving-address).
