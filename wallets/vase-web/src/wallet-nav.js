export const PRIMARY_NAV_TABS = ['home', 'send', 'receive', 'contacts', 'more'];

export const MORE_SUB_SCREENS = new Set([
  'mine',
  'plugins',
  'more-wallets',
  'more-shipping',
  'more-account',
  'more-backup',
  'more-pairing',
  'more-notifications',
  'more-install',
  'more-network',
  'more-help',
]);

/**
 * Canonical Settings / More section grouping aligned with Dart Vase.
 */
export const SETTINGS_GROUPS = Object.freeze([
  Object.freeze({
    id: 'wallet-security',
    title: 'Wallet & Security',
    screens: Object.freeze(['more-wallets', 'more-account', 'more-backup', 'more-pairing', 'more-shipping']),
  }),
  Object.freeze({
    id: 'notifications',
    title: 'Notifications',
    screens: Object.freeze(['more-notifications']),
  }),
  Object.freeze({
    id: 'more',
    title: 'More',
    screens: Object.freeze(['more-network', 'more-help', 'more-install', 'plugins', 'mine']),
  }),
]);

/** Where people can fund Lotus development. */
export const SUPPORT_LOTUS_URL = 'https://lotus.net/donate/';

/**
 * External Help & Community links aligned with Dart Vase (never direct Telegram links).
 */
export const SETTINGS_COMMUNITY_LINKS = Object.freeze([
  Object.freeze({
    id: 'help',
    label: 'Help',
    subtitle: 'lotus.net/help',
    url: 'https://lotus.net/help',
  }),
  Object.freeze({
    id: 'website',
    label: 'Website',
    subtitle: 'lotus.net',
    url: 'https://lotus.net',
  }),
  Object.freeze({
    id: 'community',
    label: 'Community',
    subtitle: 'lotus.net/community',
    url: 'https://lotus.net/community',
  }),
  Object.freeze({
    id: 'telegram',
    label: 'Telegram',
    subtitle: 't.me/TheLotusNetwork',
    url: 'https://t.me/TheLotusNetwork',
  }),
  Object.freeze({
    id: 'discord',
    label: 'Discord',
    subtitle: 'discord.gg/KECbh3JEmm',
    url: 'https://discord.gg/KECbh3JEmm',
  }),
  Object.freeze({
    id: 'privacy',
    label: 'Privacy Policy',
    subtitle: 'lotus.net/privacy',
    url: 'https://lotus.net/privacy',
  }),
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
