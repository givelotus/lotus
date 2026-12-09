export const PRIMARY_NAV_TABS = ['home', 'send', 'receive', 'contacts', 'more'];

export const MORE_SUB_SCREENS = new Set([
  'mine',
  'plugins',
  'more-shipping',
  'more-account',
  'more-backup',
  'more-passwords',
  'more-pairing',
  'more-install',
  'more-network',
]);

export function detectExtensionRuntime(loc = globalThis.location, doc = globalThis.document) {
  const protocol = String(loc?.protocol ?? '');
  if (
    protocol === 'chrome-extension:' ||
    protocol === 'moz-extension:' ||
    protocol === 'safari-web-extension:'
  ) {
    return true;
  }
  return Boolean(doc?.documentElement?.hasAttribute?.('data-ext-mode'));
}

export function isMoreTabScreen(screen) {
  return screen === 'more' || MORE_SUB_SCREENS.has(screen);
}

export function backTargetForScreen(screen, { hasPaymentIntent = false } = {}) {
  if (MORE_SUB_SCREENS.has(screen)) return 'more';
  if (screen === 'contact-detail') return 'contacts';
  if (screen === 'review') return hasPaymentIntent ? 'home' : 'send';
  if (screen === 'receipt') return 'history';
  return 'home';
}

export function backAriaLabelForScreen(screen, { hasPaymentIntent = false } = {}) {
  const target = backTargetForScreen(screen, { hasPaymentIntent });
  if (target === 'more') return 'Back to More';
  if (target === 'contacts') return 'Back to Contacts';
  if (target === 'send') return 'Back to Send';
  if (target === 'history') return 'Back to payments';
  return 'Back to balance';
}

export function shouldShowBrowserExtensions({ isExtension = false } = {}) {
  return !isExtension;
}

export function shouldShowAppInstallation({ isExtension = false, canInstall = false } = {}) {
  return !isExtension && Boolean(canInstall);
}
