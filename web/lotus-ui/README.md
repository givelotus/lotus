# `@givelotus/ui`

Theme-agnostic **Vue 3.5 + Reka UI** primitive component library, multi-brand `--ui-*` CSS design tokens, 195-icon inline SVG registry, and `@givelotus/ui/lotus` domain widgets.

## Highlights

- **39 Decoupled Reka UI & Layout Primitives (`@givelotus/ui`):** `UiDialog`, `UiTooltip`, `UiSwitch`, `UiSelect`, `UiMenu`, `UiContextMenu`, `UiCombobox`, `UiTabs`, `UiAccordion`, `UiSlider`, `UiCheckbox`, `UiToast` + `useToast`, `UiButton`, `UiIcon` + 195-icon `UI_ICON_REGISTRY`, `UiCard` / `UiCardSection` / `UiCardActions`, `UiList` / `UiListItem`, `UiForm` / `UiInput`, `UiBadge`, `UiChip`, `UiBanner`, `UiAvatar`, `UiSeparator`, `UiSkeleton`, `UiSpinner`, `UiProgress`, `UiPasswordStrength` (4-segment bar + `~N bits` + confirm-match badge), `UiInnerLoading`, `UiScrollArea`, `UiLayout` / `UiHeader` / `UiToolbar` / `UiDrawer` / `UiPageContainer` / `UiPage` / `UiFooter` / `UiPageSticky`.
- **Zero Framework or Router Lock-In:**
  - Zero `vue-router` dependency (`linkComponent` prop + `provideUiLinkComponent` + automatic global `RouterLink`/`NuxtLink` detection with native `<a>` fallback).
  - Zero app i18n coupling (explicit `closeLabel` / `clearLabel` / `removeLabel` / `toggleLabel` props + optional `provideUiTranslate`).
  - Zero platform singleton coupling (`UiDrawer` uses `viewportWidth` prop + standard `window.matchMedia`; additive `flush` / `teleport` / `title` / `open` props give a flush-right modal sheet that replaces Vase's `VaseDrawer`).
  - Zero `--q-*` / `--frank-*` / `.q-*` or hardcoded brand hex leaks (`[data-ui-overlay]` + `.ui-sr-only` + neutral `--ui-*` tokens).
- **Multi-Brand AA Light & Dark Mode Token Slots (`tokens.css` & `@givelotus/ui/themes`):**
  - **Lotus** (default `:root` / `[data-ui-brand="lotus"]`)
  - **Rapture** (`[data-ui-brand="rapture"]` / `[data-signet-theme="rapture"]`)
  - **Signet Stone 7-Theme Palette** (`[data-ui-theme="<id>"]` / `[data-signet-theme="<id>"]`: `carnelian`, `lapis`, `bloodstone`, `onyx`, `sardonyx`, `classic`, `brand`)
- **Dual ESM + CJS Pure-TS Helpers:** Pure TypeScript helpers (`./helpers`, `./icon-registry`, `./popup-close`, `./toast`, `./context`, `./form-context`, `./layout-shell`, `./themes`) ship both ESM (`dist/helpers/*`) and CommonJS (`dist/cjs/*` with `{"type":"commonjs"}`) for seamless consumption in CommonJS Jest suites alongside Vite/Nuxt ESM builds.
- **Lotus Domain Widgets (`@givelotus/ui/lotus`):** `LotusAmount`, `LotusAmountInput` (locale grouping, over-balance state, unit pill), `LotusAddress`, `LotusAddressPill`, `LotusTable`, `LotusTestnetBanner`, `LotusPaymentQr`, `LotusRpnKeypad`, `LotusSyncPinEntry`, `LotusHeader`, `LotusFooter`, and XPI formatting helpers.

## Development

```bash
npm run tokens:check
npm run typecheck
npm run build
npm test
```
