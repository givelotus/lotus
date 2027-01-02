import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import networkRegistry from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };
import { formatUtcTimestamp, LOTUS_MAINNET_CAIP2, LOTUS_TESTNET_CAIP2 } from '@givelotus/browser-connect';
import { compileContract } from '@givelotus/compiler/generic';
import {
  buildExtensionManifest,
  DEFAULT_EXTENSION_VERSION,
  EXTENSION_CSP,
  SAFARI_EXTENSION_ICONS,
  SAFARI_POPUP_PATH,
  STORE_CONTENT_MATCHES,
  STORE_EXTENSION_CSP,
  validateExtensionVersion,
} from '../extension/manifests.mjs';
import {
  AUTH_TAG,
  canAttemptSilentFulfill,
  createBackgroundController,
  GRANT_KEY_PREFIX,
  isAllowedOrigin,
  PROTOCOL,
  resolveSenderOrigin,
  SESSION_ALLOWANCE_STORAGE_KEY,
  SESSION_STORAGE_KEY,
  SILENT_OFFSCREEN_PATH,
  SUPPORTED_METHODS,
  validateBrowserConnectRequest,
  VAULT_SESSION_STORAGE_KEY,
} from '../extension/background.js';
import {
  EXTENSION_RELOADED_MESSAGE,
  EXTENSION_UNAVAILABLE_MESSAGE,
  formatConnectUnavailableMessage,
} from '../extension/content.js';
import {
  assertNoMiningCode,
  decodeRgbaPng,
  DEFAULT_EXTENSION_TESTNET_PROFILE,
  DEFAULT_EXTENSION_WALLET_ORIGIN,
  packageExtensions,
  resolveExtensionBuildEnv,
  SAFARI_TOOLBAR_COLOR,
  tintPng,
  transformExtensionIndexHtml,
} from '../scripts/package-extensions.mjs';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const APP_DIR = resolve(__dirname, '..');

test('a captured Chromium package keeps wallet and approval surfaces with exact loopback access', () => {
  const localOrigin = 'http://127.0.0.1:4181';
  const chrome = buildExtensionManifest('chrome', { localOrigin });
  assert.deepEqual(chrome.host_permissions, []);
  assert.deepEqual(chrome.content_scripts[0].matches, ['http://127.0.0.1/*']);
  assert.equal(chrome.action.default_popup, 'index.html');
  assert.equal(chrome.background.service_worker, 'background.js');
  assert.match(chrome.content_security_policy.extension_pages, /connect-src 'self' http:\/\/127\.0\.0\.1:4181;/);
  assert.doesNotMatch(chrome.content_security_policy.extension_pages, /lotus\.net|localhost|:\*/);
  assert.throws(() => buildExtensionManifest('chrome', { localOrigin: 'https://wallet.lotus.net' }), /exact loopback origin/);
  assert.throws(() => buildExtensionManifest('firefox', { localOrigin }), /Chromium package/);
});

test('buildExtensionManifest generates valid MV3 manifests for chrome, firefox, and safari (omitting Safari SW type:module)', async () => {
  const pkg = JSON.parse(await readFile(resolve(APP_DIR, 'package.json'), 'utf8'));
  assert.equal(DEFAULT_EXTENSION_VERSION, pkg.version);

  const chrome = buildExtensionManifest('chrome');
  assert.equal(chrome.manifest_version, 3);
  assert.equal(chrome.version, pkg.version);
  assert.equal(chrome.side_panel.default_path, 'index.html?extMode=sidepanel');
  assert.deepEqual(chrome.permissions, ['storage', 'sidePanel', 'alarms', 'offscreen']);
  assert.equal(chrome.background.service_worker, 'background.js');
  assert.equal(chrome.content_security_policy.extension_pages, EXTENSION_CSP);
  assert.match(chrome.content_security_policy.extension_pages, /connect-src 'self' https: wss:/);
  assert.equal(chrome.content_scripts.length, 1);
  assert.equal(chrome.content_scripts[0].js[0], 'content.js');
  assert.equal(chrome.content_scripts[0].run_at, 'document_start');
  assert.equal(chrome.content_scripts[0].world, 'ISOLATED');
  assert.equal(chrome.content_scripts[0].all_frames, false);

  const firefox = buildExtensionManifest('firefox');
  assert.equal(firefox.version, pkg.version);
  assert.deepEqual(firefox.permissions, ['storage', 'alarms']);
  assert.equal(firefox.sidebar_action.default_panel, 'index.html?extMode=sidebar');
  assert.deepEqual(firefox.background.scripts, ['background.js']);
  assert.equal(firefox.browser_specific_settings.gecko.id, 'vase-web@lotus.net');
  assert.deepEqual(firefox.browser_specific_settings.gecko.data_collection_permissions, {
    required: ['none'],
  });
  assert.equal(firefox.content_security_policy.extension_pages, EXTENSION_CSP);

  const safari = buildExtensionManifest('safari');
  assert.equal(safari.version, pkg.version);
  assert.deepEqual(safari.permissions, ['storage', 'alarms']);
  assert.equal(safari.action.default_popup, SAFARI_POPUP_PATH);
  assert.deepEqual(safari.icons, SAFARI_EXTENSION_ICONS);
  assert.deepEqual(safari.action.default_icon, SAFARI_EXTENSION_ICONS);
  assert.equal(safari.background.service_worker, 'background.js');
  assert.equal('type' in safari.background, false, 'Safari SW must omit type: module');
  assert.equal(safari.content_scripts.length, 1);
  assert.equal(safari.content_scripts[0].js[0], 'content.js');
  assert.equal(safari.content_security_policy.extension_pages, EXTENSION_CSP);

  // Unused 'scripting' and 'activeTab' permissions must never be requested on any target.
  // 'offscreen' is Chromium-only (used for zero-popup silent session allowances) and must never be requested on Firefox or Safari.
  for (const manifest of [chrome, firefox, safari]) {
    assert.equal(manifest.permissions.includes('scripting'), false);
    assert.equal(manifest.permissions.includes('activeTab'), false);
  }
  assert.equal(chrome.permissions.includes('offscreen'), true);
  assert.equal(firefox.permissions.includes('offscreen'), false);
  assert.equal(safari.permissions.includes('offscreen'), false);
});

test('storeRelease and storeBuild manifests strip localhost/127.0.0.1 and validate numeric X.Y.Z semver', () => {
  assert.equal(validateExtensionVersion('1.2.3'), '1.2.3');
  assert.throws(() => validateExtensionVersion('1.2.3-beta.1'), /numeric X\.Y\.Z/);
  assert.throws(() => validateExtensionVersion('v1.0.0'), /numeric X\.Y\.Z/);

  for (const flag of [{ storeRelease: true }, { storeBuild: true }]) {
    for (const target of ['chrome', 'firefox', 'safari']) {
      const manifest = buildExtensionManifest(target, { ...flag, version: '0.2.0' });
      assert.equal(manifest.version, '0.2.0');
      assert.deepEqual(manifest.host_permissions, STORE_CONTENT_MATCHES);
      assert.deepEqual(manifest.content_scripts[0].matches, STORE_CONTENT_MATCHES);
      assert.equal(manifest.content_security_policy.extension_pages, STORE_EXTENSION_CSP);
      assert.match(manifest.content_security_policy.extension_pages, /connect-src 'self' https: wss:;/);
      assert.doesNotMatch(JSON.stringify(manifest), /localhost|127\.0\.0\.1/);
    }
  }
});

test('public/wallet.webmanifest aligns theme_color with index.html and includes description and maskable icon', async () => {
  const manifest = JSON.parse(await readFile(resolve(APP_DIR, 'public/wallet.webmanifest'), 'utf8'));
  const indexHtml = await readFile(resolve(APP_DIR, 'index.html'), 'utf8');
  const themeMatch = indexHtml.match(/<meta\s+name="theme-color"\s+content="([^"]+)"/i);
  assert.ok(themeMatch, 'index.html must declare theme-color meta tag');
  assert.equal(manifest.theme_color, themeMatch[1]);
  assert.equal(manifest.background_color, themeMatch[1]);
  assert.ok(typeof manifest.description === 'string' && manifest.description.trim().length > 0);
  assert.ok(
    manifest.icons.some((icon) => typeof icon.purpose === 'string' && icon.purpose.split(/\s+/).includes('maskable')),
    'wallet.webmanifest must declare a maskable icon entry',
  );
});

test('transformExtensionIndexHtml enforces strict CSP and non-blocking popup boot', () => {
  const rawHtml = `<!doctype html>
<html>
<head>
  <link rel="manifest" href="./wallet.webmanifest">
  <link rel="modulepreload" href="./assets/vendor.js">
  <style>body { color: red; }</style>
  <script>alert('inline')</script>
</head>
<body>
  <div id="app"></div>
  <script type="module" src="./assets/wallet-abc.js"></script>
</body>
</html>`;
  const { html, bootScript, popupCss, entrySrc } = transformExtensionIndexHtml(rawHtml);
  assert.equal(entrySrc, './assets/wallet-abc.js');
  assert.ok(!html.includes('modulepreload'));
  assert.ok(!html.includes('wallet.webmanifest'));
  assert.ok(!html.includes('<style'));
  assert.ok(!html.includes("alert('inline')"));
  assert.ok(html.includes('src="./extension-boot.js"'));
  assert.ok(html.includes('href="./extension-popup.css"'));
  assert.ok(bootScript.includes("import('./assets/wallet-abc.js')"));
  assert.ok(popupCss.includes('400px'));
  assert.ok(popupCss.includes('600px'));
});

test('tintPng produces colored RGBA Safari toolbar icon', async () => {
  const icon192 = await readFile(resolve(APP_DIR, 'public/icon-192.png'));
  const tinted = tintPng(icon192, SAFARI_TOOLBAR_COLOR, 32);
  const decoded = decodeRgbaPng(tinted);
  assert.equal(decoded.width, 32);
  assert.equal(decoded.height, 32);
  let coloredPixels = 0;
  for (let i = 0; i < decoded.rgba.length; i += 4) {
    if (decoded.rgba[i + 3] > 0) {
      assert.equal(decoded.rgba[i], 0xe8);
      assert.equal(decoded.rgba[i + 1], 0x5d);
      assert.equal(decoded.rgba[i + 2], 0x99);
      coloredPixels += 1;
    }
  }
  assert.ok(coloredPixels > 0);
});

test('assertNoMiningCode rejects forbidden mining patterns', () => {
  assert.doesNotThrow(() =>
    assertNoMiningCode([{ name: 'assets/wallet.js', data: 'console.log("lotus")' }]),
  );
  for (const pattern of ['BrowserPoolMiner', '/pool/', 'blake3.wgsl', 'Direct browser mining']) {
    assert.throws(
      () => assertNoMiningCode([{ name: 'assets/wallet.js', data: `const x = "${pattern}";` }]),
      /forbidden mining pattern/,
    );
  }
});

test('browser-connect/1 background controller enforces C5/C6/C8 guards, per-origin grant store, global mutex, and keepWindowOpen on account_unsupported', async () => {
  assert.equal(isAllowedOrigin('https://shop.lotus.net'), true);
  assert.equal(isAllowedOrigin('http://localhost:3000'), true);
  assert.equal(isAllowedOrigin('http://127.0.0.1:4180'), true);
  assert.equal(isAllowedOrigin('http://evil.example'), false);
  assert.equal(isAllowedOrigin('file:///etc/passwd'), false);
  assert.equal(resolveSenderOrigin({ url: 'https://safari.example/page?x=1' }), 'https://safari.example');

  const sessionState = {};
  const localState = {};
  const connectListeners = [];
  const windowRemovedListeners = [];
  const tabUpdatedListeners = [];
  const tabRemovedListeners = [];
  const tabReplacedListeners = [];
  let createdWindows = 0;
  let removedWindows = 0;
  const approvalUrls = [];

  const mockApi = {
    runtime: {
      id: 'vase-test-ext',
      getURL: (p) => `chrome-extension://vase-test-ext/${p}`,
      onConnect: { addListener: (fn) => connectListeners.push(fn) },
    },
    storage: {
      session: {
        get: async (k) => ({ [k]: sessionState[k] }),
        set: async (obj) => Object.assign(sessionState, obj),
      },
      local: {
        get: async (k) => (k === null ? { ...localState } : { [k]: localState[k] }),
        set: async (obj) => Object.assign(localState, obj),
        remove: async (k) => { delete localState[k]; },
      },
    },
    alarms: {
      create: () => {},
      onAlarm: { addListener: () => {} },
    },
    windows: {
      create: async (opts) => {
        createdWindows += 1;
        approvalUrls.push(opts.url);
        return { id: 100 + createdWindows };
      },
      update: async () => {},
      remove: async () => { removedWindows += 1; },
      onRemoved: { addListener: (fn) => windowRemovedListeners.push(fn) },
    },
    tabs: {
      query: async ({ windowId }) => [{ id: 99, windowId }],
      update: async (tabId, opts) => { approvalUrls.push(opts.url); },
      onRemoved: { addListener: (fn) => tabRemovedListeners.push(fn) },
      onUpdated: { addListener: (fn) => tabUpdatedListeners.push(fn) },
      onReplaced: { addListener: (fn) => tabReplacedListeners.push(fn) },
    },
  };

  const controller = createBackgroundController(mockApi);
  await controller.restored;

  function makePort(name, sender) {
    const msgListeners = [];
    const discListeners = [];
    const sent = [];
    let disconnected = false;
    return {
      name,
      sender,
      sent,
      get disconnected() {
        return disconnected;
      },
      postMessage: (m) => sent.push(m),
      disconnect: () => {
        disconnected = true;
      },
      onMessage: { addListener: (fn) => msgListeners.push(fn) },
      onDisconnect: { addListener: (fn) => discListeners.push(fn) },
      emitMessage: (m) => msgListeners.forEach((fn) => fn(m)),
    };
  }

  // Reject wrong sender.id, subframe, and non-active documentLifecycle
  for (const badSender of [
    { id: 'other-ext', origin: 'https://shop.lotus.net', frameId: 0, tab: { id: 1 } },
    { id: 'vase-test-ext', origin: 'https://shop.lotus.net', frameId: 2, tab: { id: 1 } },
    { id: 'vase-test-ext', origin: 'https://shop.lotus.net', frameId: 0, documentLifecycle: 'prerender', tab: { id: 1 } },
  ]) {
    const p = makePort('vase-browser-connect', badSender);
    connectListeners[0](p);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(p.disconnected, true);
  }

  // Per-origin chrome.storage.local grant store + wallet_disconnect
  await controller.grants.put({
    origin: 'https://shop.lotus.net',
    pubkey: 'a'.repeat(64),
    createdAt: '2026-12-08T00:00:00Z',
    expiresAt: '2027-01-07T00:00:00Z',
  });
  assert.ok(localState[`${GRANT_KEY_PREFIX}https://shop.lotus.net`]);

  // Safari/Firefox sender.url fallback (no sender.origin)
  const disconnectPort = makePort('vase-browser-connect', {
    id: 'vase-test-ext',
    url: 'https://shop.lotus.net/account',
    frameId: 0,
    documentLifecycle: 'active',
    tab: { id: 10 },
  });
  connectListeners[0](disconnectPort);
  await new Promise((r) => setTimeout(r, 0));
  disconnectPort.emitMessage({
    type: 'handshake-init',
    protocol: PROTOCOL,
    origin: 'https://shop.lotus.net',
    isTopFrame: true,
  });
  assert.equal(disconnectPort.sent[0].type, 'handshake-ack');
  assert.ok(disconnectPort.sent[0].methods.includes('wallet_disconnect'));
  disconnectPort.emitMessage({
    type: 'request',
    request: { protocol: PROTOCOL, id: 'disc-1', method: 'wallet_disconnect' },
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(disconnectPort.sent[1].result.disconnected, true);
  assert.equal(localState[`${GRANT_KEY_PREFIX}https://shop.lotus.net`], undefined);

  // Valid handshake-init -> wallet_fulfillIntent + global single-pending-approval mutex
  const merchantPort = makePort('vase-browser-connect', {
    id: 'vase-test-ext',
    origin: 'https://shop.lotus.net',
    frameId: 0,
    documentLifecycle: 'active',
    tab: { id: 3 },
  });
  connectListeners[0](merchantPort);
  await new Promise((r) => setTimeout(r, 0));
  merchantPort.emitMessage({
    type: 'handshake-init',
    protocol: PROTOCOL,
    origin: 'https://shop.lotus.net',
    isTopFrame: true,
  });
  assert.equal(merchantPort.sent[0].authTag, AUTH_TAG);

  const paymentRequest = {
    protocol: PROTOCOL,
    id: 'req-1',
    method: 'wallet_fulfillIntent',
    caip2: LOTUS_TESTNET_CAIP2,
    broadcast: false,
    intent: {
      kind: 'payment',
      recipient: 'txpi1qexample',
      amountAtoms: '1000000',
      memo: 'Demo Order',
    },
    requestedCustomerInfo: { fields: ['name', 'email'], required: ['name'] },
  };
  // The mainnet chain is named by its genesis, and a testnet address is not a mainnet recipient.
  assert.equal(LOTUS_MAINNET_CAIP2, `bip122:${networkRegistry.profiles[networkRegistry.signing_profiles.mainnet].genesis_rpc_hex.slice(0, 32)}`);
  assert.throws(() => validateBrowserConnectRequest({ ...paymentRequest, caip2: LOTUS_MAINNET_CAIP2 }),
    { code: 'invalid_request' });
  merchantPort.emitMessage({ type: 'request', request: paymentRequest });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(createdWindows, 1);
  // The page that answers is told the chain the request names, so it loads on that network.
  const approvalPage = 'chrome-extension://vase-test-ext/index.html?extMode=approval';
  assert.deepEqual(approvalUrls, [`${approvalPage}#chains=${encodeURIComponent(LOTUS_TESTNET_CAIP2)}`]);
  assert.equal(sessionState[SESSION_STORAGE_KEY].length, 1);

  // Second concurrent tab MUST be rejected with structured { code: 'busy' }
  const secondTabPort = makePort('vase-browser-connect', {
    id: 'vase-test-ext',
    origin: 'https://other.example',
    frameId: 0,
    documentLifecycle: 'active',
    tab: { id: 4 },
  });
  connectListeners[0](secondTabPort);
  await new Promise((r) => setTimeout(r, 0));
  secondTabPort.emitMessage({
    type: 'handshake-init',
    protocol: PROTOCOL,
    origin: 'https://other.example',
    isTopFrame: true,
  });
  secondTabPort.emitMessage({
    type: 'request',
    request: {
      protocol: PROTOCOL,
      id: 'req-busy',
      method: 'wallet_authenticate',
      nonce: 'AbCdEfGhIjKlMnOpQrStUvWxYz012345',
      issuedAt: formatUtcTimestamp(Date.now()),
      expiresAt: formatUtcTimestamp(Date.now() + 60_000),
      action: 'login',
    },
  });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(secondTabPort.sent[1]?.error?.code, 'busy');

  // Connect approval window and return account_unsupported -> MUST NOT close approvalWindow!
  const approvalPort = makePort('vase-approval', {
    id: 'vase-test-ext',
    frameId: 0,
    tab: { id: 99, windowId: 101 },
  });
  connectListeners[0](approvalPort);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(approvalPort.sent[0].type, 'pending-requests');
  approvalPort.emitMessage({
    id: 'req-1',
    approved: false,
    keepWindowOpen: true,
    error: { code: 'account_unsupported', message: 'Recover your Vase account.' },
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(merchantPort.sent[1].error.code, 'account_unsupported');
  assert.equal(removedWindows, 0, 'approvalWindow MUST stay open on account_unsupported');

  // A sign-in that asks for other chains is answered by a page told those
  // chains: the window left open is given that page, not a second window.
  const signInPort = makePort('vase-browser-connect', {
    id: 'vase-test-ext',
    origin: 'https://lotus.net',
    frameId: 0,
    documentLifecycle: 'active',
    tab: { id: 6 },
  });
  connectListeners[0](signInPort);
  await new Promise((r) => setTimeout(r, 0));
  signInPort.emitMessage({ type: 'handshake-init', protocol: PROTOCOL, origin: 'https://lotus.net', isTopFrame: true });
  signInPort.emitMessage({
    type: 'request',
    request: {
      protocol: PROTOCOL,
      id: 'auth-chains',
      method: 'wallet_authenticate',
      nonce: 'AbCdEfGhIjKlMnOpQrStUvWxYz012345',
      issuedAt: formatUtcTimestamp(Date.now()),
      expiresAt: formatUtcTimestamp(Date.now() + 60_000),
      action: 'login',
      requestedChains: [LOTUS_MAINNET_CAIP2, LOTUS_TESTNET_CAIP2],
    },
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(createdWindows, 1);
  assert.equal(approvalUrls.at(-1),
    `${approvalPage}#chains=${encodeURIComponent(LOTUS_MAINNET_CAIP2)},${encodeURIComponent(LOTUS_TESTNET_CAIP2)}`);
  const signInApproval = makePort('vase-approval', { id: 'vase-test-ext', frameId: 0, tab: { id: 99, windowId: 101 } });
  connectListeners[0](signInApproval);
  await new Promise((r) => setTimeout(r, 0));
  signInApproval.emitMessage({ id: 'auth-chains', approved: false });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(signInPort.sent.at(-1).error,
    { code: 'user_rejected', message: 'The sign-in request was declined in Vase.' });

  // tabs.onUpdated cancels active tab session
  const navTabPort = makePort('vase-browser-connect', {
    id: 'vase-test-ext',
    origin: 'https://nav.example',
    frameId: 0,
    documentLifecycle: 'active',
    tab: { id: 55 },
  });
  connectListeners[0](navTabPort);
  await new Promise((r) => setTimeout(r, 0));
  navTabPort.emitMessage({
    type: 'handshake-init',
    protocol: PROTOCOL,
    origin: 'https://nav.example',
    isTopFrame: true,
  });
  tabUpdatedListeners.forEach((fn) => fn(55, { url: 'https://other.example' }));
  assert.equal(navTabPort.disconnected, true);

  // Strict validateBrowserConnectRequest checks (no silent statement.slice, canonical CAIP-2, >=32 nonce)
  const now = Date.now();
  const authReq = validateBrowserConnectRequest(
    {
      protocol: PROTOCOL,
      id: 'auth-1',
      method: 'wallet_authenticate',
      nonce: '0123456789abcdef0123456789abcdef',
      issuedAt: formatUtcTimestamp(now),
      expiresAt: formatUtcTimestamp(now + 60_000),
      action: 'login',
    },
    now,
  );
  assert.equal(authReq.method, 'wallet_authenticate');
  assert.throws(() =>
    validateBrowserConnectRequest(
      {
        protocol: PROTOCOL,
        id: 'auth-long-stmt',
        method: 'wallet_authenticate',
        nonce: '0123456789abcdef0123456789abcdef',
        issuedAt: formatUtcTimestamp(now),
        expiresAt: formatUtcTimestamp(now + 60_000),
        statement: 'x'.repeat(281),
      },
      now,
    ),
  );
});

test('content.js returns actionable reload error when extension context is invalidated or runtime.id is missing', () => {
  const reloadedMsg = 'Vase extension was updated or reloaded — please refresh this page.';
  const unavailableMsg = 'Vase extension background is unavailable.';
  assert.equal(EXTENSION_RELOADED_MESSAGE, reloadedMsg);
  assert.equal(EXTENSION_UNAVAILABLE_MESSAGE, unavailableMsg);

  // Chrome/Firefox: Extension context invalidated error message
  assert.equal(
    formatConnectUnavailableMessage(new Error('Extension context invalidated.'), { runtime: { id: 'vase-ext' } }),
    reloadedMsg,
  );
  assert.equal(
    formatConnectUnavailableMessage('extension context invalidated', { runtime: { id: 'vase-ext' } }),
    reloadedMsg,
  );

  // Missing or cleared api.runtime.id after extension reload/update
  assert.equal(
    formatConnectUnavailableMessage(new Error('Disconnected'), { runtime: {} }),
    reloadedMsg,
  );
  assert.equal(
    formatConnectUnavailableMessage(new Error('Disconnected'), { runtime: { id: '' } }),
    reloadedMsg,
  );
  assert.equal(
    formatConnectUnavailableMessage(null, {
      runtime: {
        get id() {
          throw new Error('Extension context invalidated.');
        },
      },
    }),
    reloadedMsg,
  );

  // Genuine background-unavailable error while extension runtime is still alive
  assert.equal(
    formatConnectUnavailableMessage(new Error('Could not establish connection.'), { runtime: { id: 'vase-ext' } }),
    unavailableMsg,
  );
});

test('MV3 cold-wake queues handshake-init before restored resolves, replaces idle tab sessions, and returns structured busy error', async () => {
  let resolveStorageGet;
  const connectListeners = [];
  const makePort = (name, sender) => {
    const messageListeners = [];
    const disconnectListeners = [];
    const sent = [];
    let disconnected = false;
    return {
      name,
      sender,
      sent,
      get disconnected() {
        return disconnected;
      },
      onMessage: { addListener: (fn) => messageListeners.push(fn) },
      onDisconnect: { addListener: (fn) => disconnectListeners.push(fn) },
      postMessage: (msg) => sent.push(msg),
      disconnect: () => {
        if (disconnected) return;
        disconnected = true;
        for (const fn of disconnectListeners) fn();
      },
      emitMessage: (msg) => {
        for (const fn of messageListeners) fn(msg);
      },
    };
  };

  const api = {
    runtime: {
      id: 'vase-mv3-test',
      getURL: (p) => `chrome-extension://vase-mv3-test/${p}`,
      onConnect: { addListener: (fn) => connectListeners.push(fn) },
      onMessage: { addListener: () => {} },
      onInstalled: { addListener: () => {} },
      onStartup: { addListener: () => {} },
    },
    storage: {
      local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      session: {
        get: (key) =>
          key === SESSION_STORAGE_KEY
            ? new Promise((resolve) => { resolveStorageGet = () => resolve({}); })
            : Promise.resolve({}),
        set: async () => {},
        remove: async () => {},
      },
    },
    windows: {
      create: async () => ({ id: 201 }),
      update: async () => {},
      remove: async () => {},
      onRemoved: { addListener: () => {} },
    },
    tabs: {
      onRemoved: { addListener: () => {} },
      onReplaced: { addListener: () => {} },
      onUpdated: { addListener: () => {} },
    },
    alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
  };

  createBackgroundController(api);

  // 1. Cold-wake: handshake-init arrives synchronously BEFORE restored resolves
  const coldPort = makePort('vase-browser-connect', {
    id: 'vase-mv3-test',
    origin: 'http://127.0.0.1:4312',
    frameId: 0,
    documentLifecycle: 'active',
    tab: { id: 77 },
  });
  connectListeners[0](coldPort);
  coldPort.emitMessage({
    type: 'handshake-init',
    protocol: PROTOCOL,
    origin: 'http://127.0.0.1:4312',
    isTopFrame: true,
  });
  // Now resolve chrome.storage.session.get (simulating MV3 SW startup completing)
  resolveStorageGet();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(coldPort.sent[0]?.type, 'handshake-ack', 'synchronous handshake-init before restored must not be dropped');

  // 2. Stale idle session (no request sent on coldPort) is cleanly replaced by a new handshake on same tab
  const retryPort = makePort('vase-browser-connect', {
    id: 'vase-mv3-test',
    origin: 'http://127.0.0.1:4312',
    frameId: 0,
    documentLifecycle: 'active',
    tab: { id: 77 },
  });
  connectListeners[0](retryPort);
  retryPort.emitMessage({
    type: 'handshake-init',
    protocol: PROTOCOL,
    origin: 'http://127.0.0.1:4312',
    isTopFrame: true,
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(coldPort.disconnected, true, 'stale idle session should be disconnected');
  assert.equal(retryPort.sent[0]?.type, 'handshake-ack', 'new handshake should succeed without connection-closed');

  // 3. Active in-flight request on retryPort causes a concurrent handshake on same tab to receive structured busy handshake-error
  retryPort.emitMessage({
    type: 'request',
    request: {
      protocol: PROTOCOL,
      id: 'in-flight-1',
      method: 'wallet_authenticate',
      nonce: 'AbCdEfGhIjKlMnOpQrStUvWxYz012345',
      issuedAt: formatUtcTimestamp(Date.now()),
      expiresAt: formatUtcTimestamp(Date.now() + 60_000),
      action: 'login',
    },
  });
  await new Promise((r) => setTimeout(r, 10));

  const concurrentSameTabPort = makePort('vase-browser-connect', {
    id: 'vase-mv3-test',
    origin: 'http://127.0.0.1:4312',
    frameId: 0,
    documentLifecycle: 'active',
    tab: { id: 77 },
  });
  connectListeners[0](concurrentSameTabPort);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(concurrentSameTabPort.sent[0]?.type, 'handshake-error');
  assert.equal(concurrentSameTabPort.sent[0]?.error?.code, 'busy');
  assert.equal(concurrentSameTabPort.disconnected, true);
});

test('packageExtensions bundles background.js (IIFE for Safari) + content.js (IIFE), excludes raw helper modules, and emits valid ZIPs', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'vase-ext-out-'));
  try {
    const results = await packageExtensions({ outputDir: outDir });
    for (const target of ['chrome', 'firefox', 'safari']) {
      const zipPath = results[target].zipPath;
      const check = spawnSync('python3', [
        '-c',
        `import zipfile, json, sys
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
names = set(z.namelist())
assert 'background.js' in names
assert 'content.js' in names
assert 'approval-window.js' not in names, 'raw approval-window.js must be inlined and excluded'
assert 'runtime-adapter.js' not in names, 'raw runtime-adapter.js must be inlined and excluded'
assert 'offscreen.html' not in names, 'unused offscreen.html must not be packaged'
assert 'offscreen.js' not in names, 'unused offscreen.js must not be packaged'
manifest = json.loads(z.read('manifest.json'))
if sys.argv[2] == 'safari':
  assert 'type' not in manifest['background']
  bg = z.read('background.js').decode('utf8')
  assert 'import ' not in bg[:200], 'Safari background.js must be bundled IIFE'
`,
        zipPath,
        target,
      ], { encoding: 'utf8' });
      assert.equal(check.status, 0, `zip check failed for ${target}: ${check.stderr}`);
    }
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('zero-popup silent allowance routing uses Chromium offscreen without windows.create and fails closed to interactive popup', async () => {
  const GAME_ORIGIN = 'https://chess.lotus.net';
  const chessArtifact = compileContract(
    `pragma edition "2026.3";
contract Chess {
  function move() { require(tx.outputs[0].value >= 1000); }
  function resign() { require(tx.outputs[0].value >= 2000); }
  function cancel() { require(tx.outputs[0].value >= 3000); }
}`,
    { contract: 'Chess', bindings: {} },
  );
  const BRANCH_ROOT = chessArtifact.policy.root;
  const VALID_SEED_HEX = '11'.repeat(32);
  let clock = 1_700_000_000_000;

  function makePort(name, sender) {
    const msgListeners = [];
    const discListeners = [];
    const sent = [];
    const port = {
      name,
      sender,
      sent,
      disconnected: false,
      onMessage: { addListener: (fn) => msgListeners.push(fn) },
      onDisconnect: { addListener: (fn) => discListeners.push(fn) },
      postMessage: (m) => sent.push(m),
      disconnect: () => {
        if (!port.disconnected) {
          port.disconnected = true;
          for (const fn of discListeners) fn();
        }
      },
      emitMessage: (m) => {
        for (const fn of msgListeners) fn(m);
      },
    };
    return port;
  }

  function makeContractCallRequest(id, { method = 'move', maxFeeAtoms = '5000', root = BRANCH_ROOT } = {}) {
    const artifact =
      root === BRANCH_ROOT
        ? chessArtifact
        : { ...chessArtifact, policy: { ...chessArtifact.policy, root } };
    return {
      protocol: PROTOCOL,
      id,
      method: 'wallet_fulfillIntent',
      caip2: LOTUS_TESTNET_CAIP2,
      broadcast: false,
      intent: {
        kind: 'contractCall',
        artifact,
        method,
        args: {},
        contractInputs: [
          {
            prevTxid: '22'.repeat(32),
            prevIndex: 0,
            coin: { value: '100000', branches: [root], paths: [[0]] },
          },
        ],
        outputs: [{ value: '95000', branches: [root] }],
        maxFeeAtoms,
      },
    };
  }

  function makeHarness({ hasOffscreen = true } = {}) {
    const sessionState = {
      [VAULT_SESSION_STORAGE_KEY]: {
        version: 1,
        seedHex: VALID_SEED_HEX,
        checkpoint: 'cc'.repeat(32),
        walletId: 'wallet-1',
        expiresAt: clock + 600_000,
      },
      [SESSION_ALLOWANCE_STORAGE_KEY]: {
        [GAME_ORIGIN]: {
          origin: GAME_ORIGIN,
          caip2: LOTUS_TESTNET_CAIP2,
          maxPerTxAtoms: '20000',
          maxTotalAtoms: '100000',
          spentTotalAtoms: '0',
          txCount: 0,
          allowedKinds: ['contractCall'],
          allowedBranchRoots: [BRANCH_ROOT],
          allowedMethods: ['move'],
          grantedAt: clock - 1000,
          expiresAt: clock + 3_600_000,
        },
      },
    };
    const connectListeners = [];
    let windowsCreated = 0;
    let offscreenCreated = 0;
    let offscreenClosed = 0;
    let lastOffscreenOpts = null;

    const api = {
      runtime: {
        id: 'vase-silent-test',
        getURL: (p) => `chrome-extension://vase-silent-test/${p}`,
        onConnect: { addListener: (fn) => connectListeners.push(fn) },
      },
      storage: {
        session: {
          get: async (keys) => {
            if (Array.isArray(keys)) {
              const out = {};
              for (const k of keys) out[k] = sessionState[k];
              return out;
            }
            return { [keys]: sessionState[keys] };
          },
          set: async (obj) => Object.assign(sessionState, obj),
          remove: async (k) => { delete sessionState[k]; },
        },
        local: {
          get: async () => ({}),
          set: async () => {},
          remove: async () => {},
        },
      },
      alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
      windows: {
        create: async () => {
          windowsCreated += 1;
          return { id: 500 + windowsCreated };
        },
        update: async () => {},
        remove: async () => {},
        onRemoved: { addListener: () => {} },
      },
      tabs: {
        onRemoved: { addListener: () => {} },
        onUpdated: { addListener: () => {} },
        onReplaced: { addListener: () => {} },
      },
      ...(hasOffscreen
        ? {
            offscreen: {
              hasDocument: async () => false,
              createDocument: async (opts) => {
                offscreenCreated += 1;
                lastOffscreenOpts = opts;
              },
              closeDocument: async () => {
                offscreenClosed += 1;
              },
            },
          }
        : {}),
    };

    const controller = createBackgroundController(api, { now: () => clock, lifetimeMs: 1_000 });
    return {
      api,
      controller,
      sessionState,
      connect: (port) => connectListeners[0](port),
      stats: () => ({ windowsCreated, offscreenCreated, offscreenClosed, lastOffscreenOpts }),
    };
  }

  // 1. Matching silent contractCall (`move`) uses offscreen and NEVER calls windows.create
  {
    const h = makeHarness({ hasOffscreen: true });
    await h.controller.restored;
    const pagePort = makePort('vase-browser-connect', {
      id: 'vase-silent-test',
      origin: GAME_ORIGIN,
      frameId: 0,
      documentLifecycle: 'active',
      tab: { id: 10 },
    });
    h.connect(pagePort);
    pagePort.emitMessage({
      type: 'handshake-init',
      protocol: PROTOCOL,
      origin: GAME_ORIGIN,
      isTopFrame: true,
    });
    await new Promise((r) => setTimeout(r, 10));
    pagePort.emitMessage({
      type: 'request',
      request: makeContractCallRequest('silent-move-1', { method: 'move', maxFeeAtoms: '5000' }),
    });
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(h.stats().offscreenCreated, 1, 'Matching silent contractCall should create offscreen document');
    // The silent page is told the request's chain too, and is still the page the background trusts.
    const silentPage = `${SILENT_OFFSCREEN_PATH}#chains=${encodeURIComponent(LOTUS_TESTNET_CAIP2)}`;
    assert.equal(h.stats().lastOffscreenOpts?.url, silentPage);
    assert.equal(h.stats().windowsCreated, 0, 'Matching silent contractCall must NEVER call windows.create');

    // Offscreen connects on 'vase-silent' and completes the transaction
    const silentPort = makePort('vase-silent', {
      id: 'vase-silent-test',
      url: `chrome-extension://vase-silent-test/${silentPage}`,
    });
    h.connect(silentPort);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(silentPort.sent[0]?.type, 'pending-requests');
    assert.equal(silentPort.sent[0]?.requests?.[0]?.id, 'silent-move-1');
    assert.equal(
      silentPort.sent[0]?.silentSession?.vaultSession?.seedHex,
      VALID_SEED_HEX,
      'background.js must forward vaultSession over trusted vase-silent port',
    );
    assert.equal(
      silentPort.sent[0]?.silentSession?.sessionAllowances?.[GAME_ORIGIN]?.maxPerTxAtoms,
      '20000',
      'background.js must forward sessionAllowances over trusted vase-silent port',
    );

    const touchedVaultExpiresAt = clock + 900_000;
    silentPort.emitMessage({
      id: 'silent-move-1',
      approved: true,
      result: { txid: 'ff'.repeat(32) },
      sessionSync: {
        sessionAllowances: {
          [GAME_ORIGIN]: {
            ...h.sessionState[SESSION_ALLOWANCE_STORAGE_KEY][GAME_ORIGIN],
            spentTotalAtoms: '5000',
            txCount: 1,
            // Attempted cap escalation must be ignored by background.js:
            maxPerTxAtoms: '999999999',
            maxTotalAtoms: '999999999',
          },
          'https://evil.example': {
            origin: 'https://evil.example',
            maxPerTxAtoms: '999999999',
            maxTotalAtoms: '999999999',
            spentTotalAtoms: '0',
            txCount: 0,
            allowedKinds: ['payment'],
            grantedAt: clock,
            expiresAt: clock + 3_600_000,
          },
        },
        vaultSessionExpiresAt: touchedVaultExpiresAt,
      },
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(h.stats().windowsCreated, 0, 'Silent completion must never open a window');
    assert.equal(h.stats().offscreenClosed, 1, 'Offscreen document closes once pending queue is empty');
    const pageResp = pagePort.sent.find((m) => m.id === 'silent-move-1');
    assert.equal(pageResp?.result?.txid, 'ff'.repeat(32));
    assert.equal(
      h.sessionState[SESSION_ALLOWANCE_STORAGE_KEY][GAME_ORIGIN].spentTotalAtoms,
      '5000',
      'background.js must persist incremented spentTotalAtoms to chrome.storage.session',
    );
    assert.equal(
      h.sessionState[SESSION_ALLOWANCE_STORAGE_KEY][GAME_ORIGIN].txCount,
      1,
      'background.js must persist incremented txCount to chrome.storage.session',
    );
    assert.equal(
      h.sessionState[SESSION_ALLOWANCE_STORAGE_KEY][GAME_ORIGIN].maxPerTxAtoms,
      '20000',
      'sessionSync must never allow cap escalation',
    );
    assert.equal(
      h.sessionState[SESSION_ALLOWANCE_STORAGE_KEY]['https://evil.example'],
      undefined,
      'sessionSync must never inject other origins',
    );
    assert.equal(
      h.sessionState[VAULT_SESSION_STORAGE_KEY].expiresAt,
      touchedVaultExpiresAt,
      'background.js must persist touched vaultSession.expiresAt',
    );
  }

  // 2. Disallowed method (`resign` / `cancel`) skips offscreen and opens interactive popup
  for (const disallowedMethod of ['resign', 'cancel']) {
    const h = makeHarness({ hasOffscreen: true });
    await h.controller.restored;
    const pagePort = makePort('vase-browser-connect', {
      id: 'vase-silent-test',
      origin: GAME_ORIGIN,
      frameId: 0,
      documentLifecycle: 'active',
      tab: { id: 11 },
    });
    h.connect(pagePort);
    pagePort.emitMessage({
      type: 'handshake-init',
      protocol: PROTOCOL,
      origin: GAME_ORIGIN,
      isTopFrame: true,
    });
    await new Promise((r) => setTimeout(r, 10));
    pagePort.emitMessage({
      type: 'request',
      request: makeContractCallRequest(`interactive-${disallowedMethod}`, { method: disallowedMethod }),
    });
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(h.stats().offscreenCreated, 0, `${disallowedMethod} must not use offscreen`);
    assert.equal(h.stats().windowsCreated, 1, `${disallowedMethod} must open interactive approval window`);
  }

  // 3. Out-of-budget request (fee > perTx cap) skips offscreen and opens interactive popup
  {
    const h = makeHarness({ hasOffscreen: true });
    await h.controller.restored;
    const pagePort = makePort('vase-browser-connect', {
      id: 'vase-silent-test',
      origin: GAME_ORIGIN,
      frameId: 0,
      documentLifecycle: 'active',
      tab: { id: 12 },
    });
    h.connect(pagePort);
    pagePort.emitMessage({
      type: 'handshake-init',
      protocol: PROTOCOL,
      origin: GAME_ORIGIN,
      isTopFrame: true,
    });
    await new Promise((r) => setTimeout(r, 10));
    pagePort.emitMessage({
      type: 'request',
      request: makeContractCallRequest('over-budget-1', { method: 'move', maxFeeAtoms: '25000' }),
    });
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(h.stats().offscreenCreated, 0);
    assert.equal(h.stats().windowsCreated, 1);
  }

  // 4. Locked vault session skips offscreen and opens interactive popup
  {
    const h = makeHarness({ hasOffscreen: true });
    delete h.sessionState[VAULT_SESSION_STORAGE_KEY];
    await h.controller.restored;
    const pagePort = makePort('vase-browser-connect', {
      id: 'vase-silent-test',
      origin: GAME_ORIGIN,
      frameId: 0,
      documentLifecycle: 'active',
      tab: { id: 13 },
    });
    h.connect(pagePort);
    pagePort.emitMessage({
      type: 'handshake-init',
      protocol: PROTOCOL,
      origin: GAME_ORIGIN,
      isTopFrame: true,
    });
    await new Promise((r) => setTimeout(r, 10));
    pagePort.emitMessage({
      type: 'request',
      request: makeContractCallRequest('locked-vault-1', { method: 'move' }),
    });
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(h.stats().offscreenCreated, 0);
    assert.equal(h.stats().windowsCreated, 1);
  }

  // 5. Fail-closed fallback: when offscreen reports requiresInteractive: true, close offscreen & open interactive popup
  {
    const h = makeHarness({ hasOffscreen: true });
    await h.controller.restored;
    const pagePort = makePort('vase-browser-connect', {
      id: 'vase-silent-test',
      origin: GAME_ORIGIN,
      frameId: 0,
      documentLifecycle: 'active',
      tab: { id: 14 },
    });
    h.connect(pagePort);
    pagePort.emitMessage({
      type: 'handshake-init',
      protocol: PROTOCOL,
      origin: GAME_ORIGIN,
      isTopFrame: true,
    });
    await new Promise((r) => setTimeout(r, 10));
    pagePort.emitMessage({
      type: 'request',
      request: makeContractCallRequest('fallback-1', { method: 'move', maxFeeAtoms: '5000' }),
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(h.stats().offscreenCreated, 1);
    assert.equal(h.stats().windowsCreated, 0);

    const silentPort = makePort('vase-silent', {
      id: 'vase-silent-test',
      url: `chrome-extension://vase-silent-test/${SILENT_OFFSCREEN_PATH}`,
    });
    h.connect(silentPort);
    await new Promise((r) => setTimeout(r, 10));
    silentPort.emitMessage({
      id: 'fallback-1',
      approved: false,
      requiresInteractive: true,
    });
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(h.stats().offscreenClosed, 1, 'Offscreen document must close on interactive fallback');
    assert.equal(h.stats().windowsCreated, 1, 'Interactive popup must open immediately on fallback');
  }

  // 5b. The silent page is gone: a request it was sending is not put to the user again, which could
  // pay twice. One it had not begun to send still is.
  for (const sending of [true, false]) {
    const h = makeHarness({ hasOffscreen: true });
    await h.controller.restored;
    const pagePort = makePort('vase-browser-connect', {
      id: 'vase-silent-test',
      origin: GAME_ORIGIN,
      frameId: 0,
      documentLifecycle: 'active',
      tab: { id: 16 },
    });
    h.connect(pagePort);
    pagePort.emitMessage({ type: 'handshake-init', protocol: PROTOCOL, origin: GAME_ORIGIN, isTopFrame: true });
    await new Promise((r) => setTimeout(r, 10));
    pagePort.emitMessage({ type: 'request', request: makeContractCallRequest('silent-gone', { method: 'move' }) });
    await new Promise((r) => setTimeout(r, 15));
    const silentPort = makePort('vase-silent', {
      id: 'vase-silent-test',
      url: `chrome-extension://vase-silent-test/${SILENT_OFFSCREEN_PATH}`,
    });
    h.connect(silentPort);
    await new Promise((r) => setTimeout(r, 10));
    if (sending) silentPort.emitMessage({ sending: 'silent-gone' });
    silentPort.disconnect();
    await new Promise((r) => setTimeout(r, 15));
    const answer = pagePort.sent.find((m) => m.id === 'silent-gone');
    assert.deepEqual(
      [answer?.error?.code, h.stats().windowsCreated],
      sending ? ['disconnected', 0] : [undefined, 1],
      `A4 A5 FAIL: a silent page that ${sending ? 'was sending' : 'had sent nothing'} is gone`,
    );
  }

  // 6. Firefox/Safari (no chrome.offscreen) falls back cleanly to interactive popup
  {
    const h = makeHarness({ hasOffscreen: false });
    await h.controller.restored;
    const pagePort = makePort('vase-browser-connect', {
      id: 'vase-silent-test',
      origin: GAME_ORIGIN,
      frameId: 0,
      documentLifecycle: 'active',
      tab: { id: 15 },
    });
    h.connect(pagePort);
    pagePort.emitMessage({
      type: 'handshake-init',
      protocol: PROTOCOL,
      origin: GAME_ORIGIN,
      isTopFrame: true,
    });
    await new Promise((r) => setTimeout(r, 10));
    pagePort.emitMessage({
      type: 'request',
      request: makeContractCallRequest('firefox-fallback-1', { method: 'move' }),
    });
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(h.stats().windowsCreated, 1);
  }

  // 7. Pure helper canAttemptSilentFulfill rejects expired vault/allowance and mismatched branch root
  assert.equal(
    canAttemptSilentFulfill(
      makeContractCallRequest('bad-root', { method: 'move', root: 'bb'.repeat(32) }),
      GAME_ORIGIN,
      makeHarness().sessionState,
      clock,
    ),
    false,
  );
});

test('resolveExtensionBuildEnv defaults --store builds to hosted wallet.lotus.net and rejects regtest overrides', () => {
  const storeEnv = resolveExtensionBuildEnv({ outDir: '/tmp/out', storeRelease: true, env: {} });
  assert.equal(storeEnv.VASE_EXTENSION_BUILD, '1');
  assert.equal(storeEnv.VITE_VASE_ENABLE_MINING, '0');
  assert.equal(storeEnv.VITE_VASE_WALLET_ORIGIN, DEFAULT_EXTENSION_WALLET_ORIGIN);
  assert.equal(storeEnv.VITE_VASE_HOSTED_PAYMENTS, '1');
  assert.equal(storeEnv.VITE_VASE_HOSTED_TESTNET, '1');
  assert.equal(storeEnv.VITE_VASE_TESTNET_REVIEW_PROFILE, DEFAULT_EXTENSION_TESTNET_PROFILE);

  assert.throws(
    () =>
      resolveExtensionBuildEnv({
        outDir: '/tmp/out',
        storeRelease: true,
        env: { VITE_VASE_HOSTED_PAYMENTS: '0' },
      }),
    /Refusing to build a store extension with VITE_VASE_HOSTED_PAYMENTS=0/,
  );

  const localEnv = resolveExtensionBuildEnv({
    outDir: '/tmp/out',
    storeRelease: false,
    localOrigin: 'http://127.0.0.1:4181',
    env: {},
  });
  assert.equal(localEnv.VITE_VASE_HOSTED_PAYMENTS, undefined);
});

test('extension advertises, validates, and relays wallet_getFundingOutpoint end-to-end', async () => {
  // 1. Both background SUPPORTED_METHODS and content.js advertise wallet_getFundingOutpoint
  assert.ok(
    SUPPORTED_METHODS.includes('wallet_getFundingOutpoint'),
    'background SUPPORTED_METHODS must include wallet_getFundingOutpoint',
  );
  const contentSource = await readFile(
    resolve(import.meta.dirname, '../extension/content.js'),
    'utf8',
  );
  assert.ok(
    contentSource.includes("'wallet_getFundingOutpoint'"),
    'content.js SUPPORTED_METHODS must include wallet_getFundingOutpoint',
  );

  // 2. validateBrowserConnectRequest accepts valid wallet_getFundingOutpoint and rejects invalid ones
  const validReq = {
    protocol: PROTOCOL,
    id: 'funding-1',
    method: 'wallet_getFundingOutpoint',
    caip2: LOTUS_MAINNET_CAIP2,
    minAtoms: '1000000',
  };
  const validated = validateBrowserConnectRequest(validReq);
  assert.equal(validated.method, 'wallet_getFundingOutpoint');
  assert.equal(validated.caip2, LOTUS_MAINNET_CAIP2);
  assert.equal(validated.minAtoms, 1000000n);
  assert.throws(
    () => validateBrowserConnectRequest({ ...validReq, caip2: 'not-a-caip2' }),
    { code: 'invalid_request' },
  );

  // 3. Background controller accepts wallet_getFundingOutpoint over vase-browser-connect,
  //    opens approval window with the requested chain hash, and relays the selected outpoint back.
  const connectListeners = [];
  const approvalUrls = [];
  let createdWindows = 0;
  const sessionState = {};
  const makePort = (name, sender) => {
    const msgListeners = [];
    const discListeners = [];
    const sent = [];
    return {
      name,
      sender,
      sent,
      postMessage(m) { sent.push(m); },
      disconnect() { discListeners.forEach((fn) => fn()); },
      onMessage: { addListener(fn) { msgListeners.push(fn); } },
      onDisconnect: { addListener(fn) { discListeners.push(fn); } },
      emitMessage(m) { msgListeners.forEach((fn) => fn(m)); },
    };
  };
  const api = {
    runtime: {
      id: 'vase-test-ext',
      getURL: (p) => `chrome-extension://vase-test-ext/${p}`,
      onConnect: { addListener(fn) { connectListeners.push(fn); } },
      onMessage: { addListener() {} },
    },
    storage: {
      local: { async get() { return {}; }, async set() {}, async remove() {} },
      session: {
        async get(k) { return typeof k === 'string' ? { [k]: sessionState[k] } : { ...sessionState }; },
        async set(obj) { Object.assign(sessionState, obj); },
        async remove(k) { delete sessionState[k]; },
      },
    },
    windows: {
      async create(opts) {
        createdWindows += 1;
        approvalUrls.push(opts.url);
        return { id: 201, tabs: [{ id: 199, windowId: 201 }] };
      },
      async update() {},
      async remove() {},
      onRemoved: { addListener() {} },
    },
    alarms: { create() {}, onAlarm: { addListener() {} } },
  };

  createBackgroundController(api);

  const pagePort = makePort('vase-browser-connect', {
    id: 'vase-test-ext',
    origin: 'https://xpi.win',
    frameId: 0,
    documentLifecycle: 'active',
    tab: { id: 7 },
  });
  connectListeners[0](pagePort);
  await new Promise((r) => setTimeout(r, 0));
  pagePort.emitMessage({
    type: 'handshake-init',
    protocol: PROTOCOL,
    origin: 'https://xpi.win',
    isTopFrame: true,
  });
  assert.ok(
    pagePort.sent[0]?.methods?.includes('wallet_getFundingOutpoint'),
    'handshake-ack must include wallet_getFundingOutpoint',
  );

  pagePort.emitMessage({ type: 'request', request: validReq });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(createdWindows, 1);
  assert.deepEqual(approvalUrls, [
    `chrome-extension://vase-test-ext/index.html?extMode=approval#chains=${encodeURIComponent(LOTUS_MAINNET_CAIP2)}`,
  ]);

  const approvalPort = makePort('vase-approval', {
    id: 'vase-test-ext',
    frameId: 0,
    tab: { id: 199, windowId: 201 },
  });
  connectListeners[0](approvalPort);
  await new Promise((r) => setTimeout(r, 0));
  approvalPort.emitMessage({
    id: 'funding-1',
    approved: true,
    result: {
      txid: 'ab'.repeat(32),
      vout: 0,
      valueAtoms: '25000000',
    },
  });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(pagePort.sent[1], {
    protocol: PROTOCOL,
    id: 'funding-1',
    result: {
      txid: 'ab'.repeat(32),
      vout: 0,
      valueAtoms: '25000000',
    },
  });
});
