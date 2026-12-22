import { readFileSync } from 'node:fs';

export const EXTENSION_TARGETS = ['chrome', 'firefox', 'safari'];

const PACKAGE_JSON = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
);
export const DEFAULT_EXTENSION_VERSION = PACKAGE_JSON.version;

export const EXTENSION_CONTENT_MATCHES = [
  'https://*/*',
  'http://localhost/*',
  'http://127.0.0.1/*',
];

export const STORE_CONTENT_MATCHES = ['https://*/*'];

export const EXTENSION_ICONS = {
  16: 'icons/extension-16x16.png',
  32: 'icons/extension-32x32.png',
  48: 'icons/extension-48x48.png',
  64: 'icons/extension-64x64.png',
  128: 'icons/extension-128x128.png',
};

export const SAFARI_EXTENSION_ICONS = {
  16: 'icons/extension-safari-16x16.png',
  32: 'icons/extension-safari-32x32.png',
  64: 'icons/extension-safari-64x64.png',
  128: 'icons/extension-safari-128x128.png',
};

export const PAID_REQUEST_PERMISSIONS = ['declarativeNetRequestWithHostAccess', 'webRequest', 'webNavigation'];

export const EXTENSION_POPUP_PATH = 'index.html';
export const SAFARI_POPUP_PATH = 'popup.html';

export const EXTENSION_CSP =
  "script-src 'self'; style-src 'self'; object-src 'none'; connect-src 'self' https: wss: http://127.0.0.1:* http://localhost:*; img-src 'self' data:";

export const STORE_EXTENSION_CSP =
  "script-src 'self'; style-src 'self'; object-src 'none'; connect-src 'self' https: wss:; img-src 'self' data:";

const STORE_VERSION_RE = /^\d+\.\d+\.\d+$/;

export function validateExtensionVersion(version) {
  const clean = String(version ?? '').trim();
  if (!STORE_VERSION_RE.test(clean)) {
    throw new Error(`Extension version must be numeric X.Y.Z semver for store submission, got: ${String(version)}`);
  }
  return clean;
}

export function normalizeExtensionTarget(target) {
  if (target === 'chromium') return 'chrome';
  if (EXTENSION_TARGETS.includes(target)) return target;
  throw new Error(`Unsupported extension target: ${String(target)}`);
}

/**
 * Stealth browser-connect/1 content scripts:
 * Only injects an ISOLATED-world MessageChannel bridge (`content.js`).
 * Never injects a MAIN-world script or ambient `window.lotus` globals.
 */
export function buildContentScripts(target = 'chrome', { storeRelease = false, storeBuild = false } = {}) {
  const normalized = normalizeExtensionTarget(target);
  const matches = storeRelease || storeBuild ? STORE_CONTENT_MATCHES : EXTENSION_CONTENT_MATCHES;
  const entry = {
    matches: [...matches],
    js: ['content.js'],
    run_at: 'document_start',
    all_frames: false,
  };
  if (normalized !== 'safari') {
    entry.world = 'ISOLATED';
  }
  return [entry];
}

export function buildExtensionManifest(target, options = {}) {
  const normalized = normalizeExtensionTarget(target);
  const storeRelease = Boolean(options.storeRelease ?? options.storeBuild);
  const version = validateExtensionVersion(options.version ?? DEFAULT_EXTENSION_VERSION);
  const name = options.name ?? 'Vase';
  const description =
    options.description ?? 'Vase Lotus (XPI) wallet and browser-connect/1 companion.';
  const geckoId = options.geckoId ?? 'vase-web@lotus.net';
  const { localOrigin } = options;
  if (localOrigin && storeRelease) {
    throw new Error('Cannot combine storeRelease with a localOrigin regtest capture.');
  }
  if (localOrigin && (normalized !== 'chrome' || !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(localOrigin))) {
    throw new Error('A captured regtest extension requires a Chromium package and an exact loopback origin.');
  }

  const matches = storeRelease ? STORE_CONTENT_MATCHES : EXTENSION_CONTENT_MATCHES;
  const csp = storeRelease ? STORE_EXTENSION_CSP : EXTENSION_CSP;

  const baseManifest = {
    manifest_version: 3,
    name,
    version,
    description,
    icons: { ...EXTENSION_ICONS },
    action: {
      default_popup: EXTENSION_POPUP_PATH,
      default_title: name,
      default_icon: { ...EXTENSION_ICONS },
    },
    content_security_policy: {
      extension_pages: csp,
    },
    host_permissions: [...matches],
    content_scripts: buildContentScripts(normalized, { storeRelease }),
  };
  if (localOrigin) {
    baseManifest.content_security_policy.extension_pages =
      `script-src 'self'; style-src 'self'; object-src 'none'; connect-src 'self' ${localOrigin}; img-src 'self' data:`;
    baseManifest.host_permissions = [];
    baseManifest.content_scripts[0].matches = ['http://127.0.0.1/*'];
  }

  if (normalized === 'chrome') {
    return {
      ...baseManifest,
      // Paid requests (extension/pop/client.js) need to see 402 answers and to attach a prepaid
      // token to requests. Store releases and the captured regtest package do not ask for that.
      permissions: [
        'storage', 'sidePanel', 'alarms', 'offscreen',
        ...(storeRelease || localOrigin ? [] : PAID_REQUEST_PERMISSIONS),
      ],
      background: {
        service_worker: 'background.js',
        type: 'module',
      },
      side_panel: {
        default_path: 'index.html?extMode=sidepanel',
      },
    };
  }

  if (normalized === 'firefox') {
    return {
      ...baseManifest,
      browser_specific_settings: {
        gecko: {
          id: geckoId,
          strict_min_version: '140.0',
          data_collection_permissions: {
            required: ['none'],
          },
        },
      },
      permissions: ['storage', 'alarms'],
      background: {
        scripts: ['background.js'],
        type: 'module',
      },
      sidebar_action: {
        default_panel: 'index.html?extMode=sidebar',
        default_title: name,
        default_icon: { ...EXTENSION_ICONS },
      },
    };
  }

  // safari
  return {
    ...baseManifest,
    icons: { ...SAFARI_EXTENSION_ICONS },
    action: {
      ...baseManifest.action,
      default_popup: SAFARI_POPUP_PATH,
      default_icon: { ...SAFARI_EXTENSION_ICONS },
    },
    permissions: ['storage', 'alarms'],
    background: {
      service_worker: 'background.js',
    },
  };
}
