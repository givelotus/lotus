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


## UI Component Library Policy (`reka-ui` + `app/components/ui/`)

Do **not** hand-roll bespoke raw `<select>`, accordions, dialogs, drawers, buttons, or card chrome per page. `web/lotus-net` standardizes on **`reka-ui`** headless accessible primitives wrapped in Lotus design-system components under `app/components/ui/`:

- `LotusSelect.vue` — Reka UI `SelectRoot` dropdown (`tone="light" | "dark"`, `fullWidth`) — replaces native `<select>` everywhere so Safari/WebKit/Chrome/Firefox render identically.
- `LotusAccordion.vue` — Reka UI `AccordionRoot` disclosure list for FAQs and expandable sections.
- `LotusButton.vue` — Standardized primary/secondary/ghost pill button & link with 44px touch target and accessible focus ring.
- `LotusCard.vue` — Standardized surface card (`default` / `tinted`).

When adding a new interactive control (modal, popover, tabs, tooltip, drawer, switch), build it as a reusable primitive in `app/components/ui/` backed by `reka-ui` rather than inline page-specific CSS.
