import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DESKTOP_MINER_RELEASES_URL,
  detectBrowserEnvironment,
  isWebGpuAdapterError,
  webGpuSetupGuide,
} from '../src/webgpu-guide.js';

test('detects Brave on Linux and returns Brave + Vulkan setup instructions', () => {
  const env = detectBrowserEnvironment({
    brave: {},
    platform: 'Linux x86_64',
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36',
  });
  assert.equal(env.browser, 'brave');
  assert.equal(env.os, 'linux');
  const guide = webGpuSetupGuide(env);
  assert.equal(guide.title, 'WebGPU is disabled in Brave on Linux');
  assert.equal(guide.preferDesktopMiner, true);
  assert.match(guide.warning, /--disable-features=Vulkan/);
  const codes = guide.steps.map(step => step.code).filter(Boolean);
  assert.deepEqual(codes, [
    'brave://settings/system',
    'brave://flags/#enable-unsafe-webgpu',
    'brave://flags/#enable-vulkan',
    'brave://gpu',
  ]);
  assert.equal(guide.desktopMinerUrl, DESKTOP_MINER_RELEASES_URL);
});

test('detects Chrome on Windows and includes dual-GPU graphics tip without Linux Vulkan step', () => {
  const env = detectBrowserEnvironment({
    platform: 'Win32',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36',
  });
  assert.equal(env.browser, 'chrome');
  assert.equal(env.os, 'windows');
  const guide = webGpuSetupGuide(env);
  assert.equal(guide.title, 'Enable WebGPU in Chrome on Windows');
  const codes = guide.steps.map(step => step.code).filter(Boolean);
  assert.deepEqual(codes, [
    'chrome://settings/system',
    'chrome://flags/#enable-unsafe-webgpu',
    'chrome://gpu',
  ]);
  assert.match(guide.tip, /High performance/);
});

test('detects Firefox on Linux and includes about:config + ignore-blocklist', () => {
  const env = detectBrowserEnvironment({
    platform: 'Linux x86_64',
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:136.0) Gecko/20100101 Firefox/136.0',
  });
  assert.equal(env.browser, 'firefox');
  assert.equal(env.os, 'linux');
  const guide = webGpuSetupGuide(env);
  const codes = guide.steps.map(step => step.code).filter(Boolean);
  assert.deepEqual(codes, ['about:config', 'dom.webgpu.enabled', 'gfx.webgpu.ignore-blocklist']);
});

test('detects Safari on macOS and iOS and recognizes WebGPU adapter errors', () => {
  const mac = webGpuSetupGuide(detectBrowserEnvironment({
    platform: 'MacIntel',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15',
  }));
  assert.equal(mac.title, 'Enable WebGPU in Safari on macOS');
  assert.match(mac.steps[1].prefix, /Feature Flags/);

  const ios = webGpuSetupGuide(detectBrowserEnvironment({
    platform: 'iPhone',
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1',
  }));
  assert.equal(ios.title, 'Enable WebGPU in Safari on iOS');
  assert.equal(isWebGpuAdapterError('No WebGPU adapter is available.'), true);
  assert.equal(isWebGpuAdapterError('WebGPU is unavailable in this browser worker.'), true);
  assert.equal(isWebGpuAdapterError('The mining pool is unavailable.'), false);
});
