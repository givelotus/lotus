import '../tokens.css'
import '../primitives.css'

// Wave 1 Reka UI primitives
export { default as UiDialog } from '../app/components/ui/UiDialog.vue'
export type { UiDialogSize } from '../app/components/ui/UiDialog.vue'
export { default as UiTooltip } from '../app/components/ui/UiTooltip.vue'
export { default as UiSwitch } from '../app/components/ui/UiSwitch.vue'
export { default as UiSelect } from '../app/components/ui/UiSelect.vue'
export type { UiSelectOption } from '../app/components/ui/UiSelect.vue'

// Interactive overlay primitives & helpers
export { default as UiMenu } from '../app/components/ui/UiMenu.vue'
export type { UiMenuItem } from '../app/components/ui/UiMenu.vue'
export { default as UiContextMenu } from '../app/components/ui/UiContextMenu.vue'
export type { UiContextMenuItem } from '../app/components/ui/UiContextMenu.vue'
export { default as UiCombobox } from '../app/components/ui/UiCombobox.vue'
export type {
  UiComboboxOption,
  UiComboboxRule,
} from '../app/components/ui/UiCombobox.vue'
export { default as UiTabs } from '../app/components/ui/UiTabs.vue'
export type { UiTabItem } from '../app/components/ui/UiTabs.vue'
export { default as UiAccordion } from '../app/components/ui/UiAccordion.vue'
export type { UiAccordionItem } from '../app/components/ui/UiAccordion.vue'
export { default as UiSlider } from '../app/components/ui/UiSlider.vue'
export { default as UiCheckbox } from '../app/components/ui/UiCheckbox.vue'
export { default as UiToast } from '../app/components/ui/UiToast.vue'

// Static primitives, form/input/scroll, icons, and layout shell wrappers
export { default as UiButton } from '../app/components/ui/UiButton.vue'
export { default as UiIcon } from '../app/components/ui/UiIcon.vue'
export { default as UiCard } from '../app/components/ui/UiCard.vue'
export { default as UiCardSection } from '../app/components/ui/UiCardSection.vue'
export { default as UiCardActions } from '../app/components/ui/UiCardActions.vue'
export { default as UiList } from '../app/components/ui/UiList.vue'
export { default as UiListItem } from '../app/components/ui/UiListItem.vue'
export { default as UiForm } from '../app/components/ui/UiForm.vue'
export { default as UiInput } from '../app/components/ui/UiInput.vue'
export { default as UiBadge } from '../app/components/ui/UiBadge.vue'
export { default as UiChip } from '../app/components/ui/UiChip.vue'
export { default as UiBanner } from '../app/components/ui/UiBanner.vue'
export { default as UiAvatar } from '../app/components/ui/UiAvatar.vue'
export { default as UiSeparator } from '../app/components/ui/UiSeparator.vue'
export { default as UiSkeleton } from '../app/components/ui/UiSkeleton.vue'
export { default as UiSpinner } from '../app/components/ui/UiSpinner.vue'
export { default as UiProgress } from '../app/components/ui/UiProgress.vue'
export { default as UiPasswordStrength } from '../app/components/ui/UiPasswordStrength.vue'
export {
  estimatePasswordEntropyBits,
  evaluatePasswordStrength,
  formatPasswordBits,
} from './utils/password'
export type {
  PasswordStrengthResult,
  PasswordStrengthTier,
} from './utils/password'
export { default as UiInnerLoading } from '../app/components/ui/UiInnerLoading.vue'
export { default as UiScrollArea } from '../app/components/ui/UiScrollArea.vue'
export type { UiScrollInfo } from '../app/components/ui/UiScrollArea.vue'
export { default as UiLayout } from '../app/components/ui/UiLayout.vue'
export { default as UiDrawer } from '../app/components/ui/UiDrawer.vue'
export { default as UiHeader } from '../app/components/ui/UiHeader.vue'
export { default as UiToolbar } from '../app/components/ui/UiToolbar.vue'
export { default as UiPageContainer } from '../app/components/ui/UiPageContainer.vue'
export { default as UiPage } from '../app/components/ui/UiPage.vue'
export { default as UiFooter } from '../app/components/ui/UiFooter.vue'
export { default as UiPageSticky } from '../app/components/ui/UiPageSticky.vue'

// Pure TypeScript composables, registries, providers, and multi-brand token helpers
export {
  showToast,
  dismissToast,
  clearToasts,
  toastController,
  useToast,
} from './helpers/useToast'
export type {
  UiToastTone,
  UiToastAction,
  UiToastOptions,
  UiToastItem,
  UiToastHandle,
  UiToastController,
} from './helpers/useToast'

export {
  POPUP_CLOSE_KEY,
  ACTIVE_UI_OVERLAY_SELECTOR,
  providePopupClose,
  usePopupClose,
  useClosePopup,
  resolveOverlayElement,
  isTopMostOverlay,
  coordinateOverlayEscape,
  useTopMostEscapeGuard,
} from './helpers/popup-close'

export {
  UI_ICON_REGISTRY,
  isRawSvgPathSpec,
  resolveSvgIcon,
  parseSvgIconSpec,
} from './helpers/icon-registry'
export type {
  ParsedSvgPath,
  ParsedSvgIcon,
  UiIconName,
} from './helpers/icon-registry'

export {
  UI_FORM_KEY,
  useUiFormField,
  runValidationRules,
} from './helpers/ui-form-context'
export type {
  UiValidationRule,
  UiFormFieldRegistration,
  UiFormContext,
} from './helpers/ui-form-context'

export {
  UI_LAYOUT_SHELL_KEY,
  createUiLayoutShellContext,
  provideUiLayoutShell,
  useUiLayoutShell,
} from './helpers/UiLayoutShell'
export type {
  UiPageStyleFn,
  UiLayoutShellContext,
} from './helpers/UiLayoutShell'

export {
  UI_LINK_COMPONENT_KEY,
  provideUiLinkComponent,
  useUiLinkComponent,
  DEFAULT_UI_LABELS,
  UI_TRANSLATE_KEY,
  provideUiTranslate,
  useUiTranslate,
} from './helpers/ui-context'
export type { UiRouteLocation, UiTranslator } from './helpers/ui-context'

export {
  SIGNET_STONE_IDS,
  SIGNET_THEME_IDS,
  UI_BRAND_THEME_IDS,
  UI_BRAND_PALETTES,
  createUiThemeVars,
} from './helpers/themes'
export type {
  SignetStoneId,
  SignetThemeId,
  UiBrandThemeId,
  UiThemeModeColors,
  UiBrandPalette,
} from './helpers/themes'
