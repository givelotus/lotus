import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectInstallPlatform,
  installInstructionsFor,
  isStandaloneDisplay,
  usePwaInstall,
} from '../src/pwa-install.js';

function createMockWindow({ standalone = false } = {}) {
  const listeners = new Map();
  const mqListeners = new Set();
  const mq = {
    matches: standalone,
    addEventListener(type, fn) {
      if (type === 'change') mqListeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'change') mqListeners.delete(fn);
    },
  };
  return {
    matchMedia(query) {
      assert.equal(query, '(display-mode: standalone)');
      return mq;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, event) {
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
    setStandalone(matches) {
      mq.matches = matches;
      for (const fn of mqListeners) fn({ matches });
    },
  };
}

test('detects standalone display via matchMedia and navigator.standalone', () => {
  const winStandalone = createMockWindow({ standalone: true });
  assert.equal(isStandaloneDisplay(winStandalone, {}), true);

  const winBrowser = createMockWindow({ standalone: false });
  assert.equal(isStandaloneDisplay(winBrowser, { standalone: false }), false);
  assert.equal(isStandaloneDisplay(winBrowser, { standalone: true }), true);

  const pwa = usePwaInstall({ win: winStandalone, nav: { userAgent: 'Chrome/125.0' } });
  assert.equal(pwa.isInstalled.value, true);
  assert.equal(pwa.canInstall.value, false);
  assert.equal(pwa.canNativePrompt.value, false);
  pwa.detach();
});

test('captures beforeinstallprompt and handles accepted and dismissed native install flows', async () => {
  const win = createMockWindow({ standalone: false });
  const nav = { userAgent: 'Mozilla/5.0 Chrome/125.0.0.0 Safari/537.36' };
  const pwa = usePwaInstall({ win, nav });

  assert.equal(pwa.canInstall.value, true);
  assert.equal(pwa.canNativePrompt.value, false);

  let prevented = false;
  let prompted = 0;
  win.dispatch('beforeinstallprompt', {
    preventDefault() { prevented = true; },
    async prompt() { prompted += 1; },
    userChoice: Promise.resolve({ outcome: 'dismissed' }),
  });

  assert.equal(prevented, true);
  assert.equal(pwa.canNativePrompt.value, true);

  const first = await pwa.promptInstall();
  assert.deepEqual(first, { outcome: 'dismissed', mode: 'native' });
  assert.equal(prompted, 1);
  assert.equal(pwa.isInstalled.value, false);
  assert.equal(pwa.canNativePrompt.value, false);

  win.dispatch('beforeinstallprompt', {
    preventDefault() {},
    async prompt() { prompted += 1; },
    userChoice: Promise.resolve({ outcome: 'accepted' }),
  });
  const second = await pwa.promptInstall();
  assert.deepEqual(second, { outcome: 'accepted', mode: 'native' });
  assert.equal(prompted, 2);
  assert.equal(pwa.isInstalled.value, true);
  assert.equal(pwa.canInstall.value, false);
  pwa.detach();
});

test('hides install action when appinstalled event fires', () => {
  const win = createMockWindow({ standalone: false });
  const pwa = usePwaInstall({ win, nav: { userAgent: 'Mozilla/5.0 Chrome/125.0.0.0 Safari/537.36' } });

  assert.equal(pwa.canInstall.value, true);
  win.dispatch('appinstalled', {});
  assert.equal(pwa.isInstalled.value, true);
  assert.equal(pwa.canInstall.value, false);
  pwa.detach();
});

test('falls back to inline instructions for Safari macOS, Safari iOS, and Firefox', async () => {
  const safariMacNav = {
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
    platform: 'MacIntel',
    maxTouchPoints: 0,
  };
  assert.equal(detectInstallPlatform(safariMacNav), 'safari-macos');
  assert.match(installInstructionsFor('safari-macos'), /File → Add to Dock/);

  const safariIosNav = {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    platform: 'iPhone',
    maxTouchPoints: 5,
  };
  assert.equal(detectInstallPlatform(safariIosNav), 'safari-ios');
  assert.match(installInstructionsFor('safari-ios'), /Share.*Add to Home Screen/);

  const ipadDesktopUaNav = {
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
    platform: 'MacIntel',
    maxTouchPoints: 5,
  };
  assert.equal(detectInstallPlatform(ipadDesktopUaNav), 'safari-ios');

  const firefoxNav = {
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:128.0) Gecko/20100101 Firefox/128.0',
  };
  assert.equal(detectInstallPlatform(firefoxNav), 'firefox');

  const win = createMockWindow({ standalone: false });
  const pwa = usePwaInstall({ win, nav: safariMacNav });
  assert.equal(pwa.canNativePrompt.value, false);
  assert.equal(pwa.showInstructions.value, false);

  const openRes = await pwa.promptInstall();
  assert.deepEqual(openRes, { outcome: 'shown', mode: 'instructions' });
  assert.equal(pwa.showInstructions.value, true);

  pwa.dismissInstructions();
  assert.equal(pwa.showInstructions.value, false);
  pwa.detach();
});
