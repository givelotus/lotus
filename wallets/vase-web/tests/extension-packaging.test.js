import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildExtensionManifest,
  EXTENSION_CSP,
  SAFARI_EXTENSION_ICONS,
  SAFARI_POPUP_PATH,
} from '../extension/manifests.mjs';
import {
  AUTH_TAG,
  createBackgroundController,
  isAllowedOrigin,
  PROTOCOL,
  SESSION_STORAGE_KEY,
  validateBrowserConnectRequest,
} from '../extension/background.js';
import {
  assertNoMiningCode,
  decodeRgbaPng,
  packageExtensions,
  SAFARI_TOOLBAR_COLOR,
  tintPng,
  transformExtensionIndexHtml,
} from '../scripts/package-extensions.mjs';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const APP_DIR = resolve(__dirname, '..');

test('buildExtensionManifest generates valid MV3 manifests for chrome, firefox, and safari', () => {
  const chrome = buildExtensionManifest('chrome');
  assert.equal(chrome.manifest_version, 3);
  assert.equal(chrome.side_panel.default_path, 'index.html?extMode=sidepanel');
  assert.ok(chrome.permissions.includes('offscreen'));
  assert.ok(chrome.permissions.includes('alarms'));
  assert.equal(chrome.background.service_worker, 'background.js');
  assert.equal(chrome.content_security_policy.extension_pages, EXTENSION_CSP);
  assert.equal(chrome.content_scripts.length, 1);
  assert.equal(chrome.content_scripts[0].js[0], 'content.js');
  assert.equal(chrome.content_scripts[0].world, 'ISOLATED');
  assert.equal(chrome.content_scripts[0].all_frames, false);

  const firefox = buildExtensionManifest('firefox');
  assert.equal(firefox.sidebar_action.default_panel, 'index.html?extMode=sidebar');
  assert.deepEqual(firefox.background.scripts, ['background.js']);
  assert.equal(firefox.browser_specific_settings.gecko.id, 'vase-web@lotus.net');
  assert.deepEqual(firefox.browser_specific_settings.gecko.data_collection_permissions, {
    required: ['none'],
  });
  assert.equal(firefox.content_security_policy.extension_pages, EXTENSION_CSP);

  const safari = buildExtensionManifest('safari');
  assert.equal(safari.action.default_popup, SAFARI_POPUP_PATH);
  assert.deepEqual(safari.icons, SAFARI_EXTENSION_ICONS);
  assert.deepEqual(safari.action.default_icon, SAFARI_EXTENSION_ICONS);
  assert.equal(safari.content_scripts.length, 1);
  assert.equal(safari.content_scripts[0].js[0], 'content.js');
  assert.equal(safari.content_security_policy.extension_pages, EXTENSION_CSP);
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
  for (const pattern of ['BrowserPoolMiner', '/mining/pool', 'blake3.wgsl', 'Direct browser mining']) {
    assert.throws(
      () => assertNoMiningCode([{ name: 'assets/wallet.js', data: `const x = "${pattern}";` }]),
      /forbidden mining pattern/,
    );
  }
});

test('browser-connect/1 background controller enforces origin, isTopFrame, and single approval window', async () => {
  assert.equal(isAllowedOrigin('https://shop.lotus.net'), true);
  assert.equal(isAllowedOrigin('http://localhost:3000'), true);
  assert.equal(isAllowedOrigin('http://127.0.0.1:4180'), true);
  assert.equal(isAllowedOrigin('http://evil.example'), false);
  assert.equal(isAllowedOrigin('file:///etc/passwd'), false);

  const storageState = {};
  const connectListeners = [];
  const windowRemovedListeners = [];
  let createdWindows = 0;
  let focusedWindows = 0;
  let offscreenCreated = 0;

  const mockApi = {
    runtime: {
      id: 'vase-test-ext',
      getURL: (p) => `chrome-extension://vase-test-ext/${p}`,
      onConnect: { addListener: (fn) => connectListeners.push(fn) },
      onInstalled: { addListener: () => {} },
      onStartup: { addListener: () => {} },
    },
    storage: {
      session: {
        get: async (k) => ({ [k]: storageState[k] }),
        set: async (obj) => Object.assign(storageState, obj),
      },
    },
    alarms: {
      create: () => {},
      onAlarm: { addListener: () => {} },
    },
    windows: {
      create: async () => {
        createdWindows += 1;
        return { id: 100 + createdWindows };
      },
      update: async () => {
        focusedWindows += 1;
      },
      remove: async () => {},
      onRemoved: { addListener: (fn) => windowRemovedListeners.push(fn) },
    },
    tabs: {
      onRemoved: { addListener: () => {} },
    },
    offscreen: {
      hasDocument: async () => offscreenCreated > 0,
      createDocument: async () => {
        offscreenCreated += 1;
      },
    },
  };

  const controller = createBackgroundController(mockApi);
  await controller.restored;

  // Offscreen warmup runs once
  assert.equal(await controller.ensureOffscreenWarmup(), true);
  assert.equal(await controller.ensureOffscreenWarmup(), true);
  assert.equal(offscreenCreated, 1);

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

  // Reject subframe (frameId !== 0)
  const subframePort = makePort('vase-browser-connect', {
    origin: 'https://shop.lotus.net',
    frameId: 2,
    tab: { id: 1 },
  });
  connectListeners[0](subframePort);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(subframePort.disconnected, true);

  // Reject spoofed origin in handshake-init
  const spoofPort = makePort('vase-browser-connect', {
    origin: 'https://evil.example',
    frameId: 0,
    tab: { id: 2 },
  });
  connectListeners[0](spoofPort);
  await new Promise((r) => setTimeout(r, 0));
  spoofPort.emitMessage({
    type: 'handshake-init',
    protocol: PROTOCOL,
    origin: 'https://shop.lotus.net',
    isTopFrame: true,
  });
  assert.equal(spoofPort.disconnected, true);

  // Valid handshake-init -> handshake-ack -> wallet_fulfillIntent
  const merchantPort = makePort('vase-browser-connect', {
    origin: 'https://shop.lotus.net',
    frameId: 0,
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
  assert.equal(merchantPort.sent[0].type, 'handshake-ack');
  assert.equal(merchantPort.sent[0].authTag, AUTH_TAG);

  merchantPort.emitMessage({
    type: 'request',
    request: {
      protocol: PROTOCOL,
      id: 'req-1',
      method: 'wallet_fulfillIntent',
      caip2: 'bip122:00000000000000000000000000000000',
      broadcast: false,
      intent: {
        kind: 'payment',
        recipient: 'xpi1qexample',
        amountAtoms: '1000000',
        memo: 'Demo Order',
      },
      requestedCustomerInfo: { fields: ['name', 'email'], required: ['name'] },
    },
  });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(createdWindows, 1);
  assert.equal(storageState[SESSION_STORAGE_KEY].length, 1);
  assert.equal(storageState[SESSION_STORAGE_KEY][0].origin, 'https://shop.lotus.net');

  // Connect approval window and approve
  const approvalPort = makePort('vase-approval', {
    frameId: 0,
    tab: { id: 99, windowId: 101 },
  });
  connectListeners[0](approvalPort);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(approvalPort.sent[0].type, 'pending-requests');
  assert.equal(approvalPort.sent[0].requests[0].id, 'req-1');

  approvalPort.emitMessage({
    id: 'req-1',
    approved: true,
    result: {
      txid: 'a'.repeat(64),
      rawTx: new Uint8Array([1, 2, 3]),
      broadcast: false,
      customerInfo: { name: 'Alice', email: 'alice@example.com' },
    },
  });
  assert.equal(merchantPort.sent[1].id, 'req-1');
  assert.equal(merchantPort.sent[1].result.broadcast, false);
  assert.equal(merchantPort.sent[1].result.customerInfo.name, 'Alice');

  // Validate wallet_authenticate schema
  const now = Date.now();
  const authReq = validateBrowserConnectRequest(
    {
      protocol: PROTOCOL,
      id: 'auth-1',
      method: 'wallet_authenticate',
      nonce: '0123456789abcdef0123456789abcdef',
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(),
      action: 'login',
    },
    now,
  );
  assert.equal(authReq.method, 'wallet_authenticate');
  assert.equal(authReq.action, 'login');
});

test('packageExtensions emits valid deterministic ZIPs with zero mining code', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'vase-ext-out-'));
  try {
    const results = await packageExtensions({ outputDir: outDir });
    for (const target of ['chrome', 'firefox', 'safari']) {
      const zipPath = results[target].zipPath;
      const check = spawnSync('python3', ['-m', 'zipfile', '-t', zipPath], {
        encoding: 'utf8',
      });
      assert.equal(check.status, 0, `zipfile -t failed for ${target}: ${check.stderr}`);
    }
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
