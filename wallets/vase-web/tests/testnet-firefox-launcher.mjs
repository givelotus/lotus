import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { testnetStatusEntry, testnetStatusPath } from '../src/testnet-review-profile.js';

const expectedProfile = process.env.VITE_VASE_TESTNET_REVIEW_PROFILE;
const checkpoint = process.env.VITE_VASE_TESTNET_REVIEW_CHECKPOINT;
const hosted = process.argv.includes('--hosted-launcher');
if (!hosted) assert.ok(expectedProfile, 'Set the exact private testnet profile.');
const vase = hosted
  ? new URL('https://wallet.lotus.net/live.html')
  : new URL(testnetStatusEntry(expectedProfile, checkpoint),
    process.env.VASE_TESTNET_STATUS_ORIGIN ?? 'http://127.0.0.1:5091');
const explorer = new URL(process.env.VASE_TESTNET_EXPLORER_ORIGIN ?? 'http://127.0.0.1:5092');
const driver = new URL(process.env.VASE_GECKODRIVER_ORIGIN ?? 'http://127.0.0.1:4444');
for (const target of hosted ? [driver] : [vase, explorer, driver]) {
  assert.equal(target.protocol, 'http:');
  assert.equal(target.hostname, '127.0.0.1');
  assert.ok(!target.username && !target.password);
}
async function checkStatus(path, status) {
  const response = await fetch(new URL(path, vase), { redirect: 'error', signal: AbortSignal.timeout(5_000) });
  assert.equal(response.status, status);
}
if (!hosted) {
  await checkStatus(testnetStatusPath, 404);
  await checkStatus(testnetStatusEntry(expectedProfile, 'f'.repeat(64)), 404);
  await checkStatus(testnetStatusEntry('wrong-profile', checkpoint), 404);
}

const archive = resolve(hosted
  ? 'artifacts/vase-firefox-hosted-launcher.zip'
  : 'artifacts/vase-firefox-testnet-status.zip');
const entries = execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' }).trim().split('\n').sort();
assert.deepEqual(entries, ['icon.png', 'index.html', 'manifest.json']);
const manifest = JSON.parse(execFileSync('unzip', ['-p', archive, 'manifest.json'], { encoding: 'utf8' }));
for (const field of ['permissions', 'host_permissions', 'optional_permissions', 'optional_host_permissions',
  'background', 'content_scripts']) {
  assert.equal(manifest[field], undefined);
}
const addonId = manifest.browser_specific_settings.gecko.id;

async function command(path, method = 'GET', data) {
  const response = await fetch(new URL(path, driver), {
    method,
    ...(data && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
    signal: AbortSignal.timeout(35_000),
  });
  const { value } = await response.json();
  assert.ok(response.ok, `${method} ${path}: ${value?.message ?? response.status}`);
  return value;
}

async function until(check, label) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const result = await check();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  assert.fail(label);
}

const { sessionId, capabilities } = await command('/session', 'POST', { capabilities: {
  alwaysMatch: {
    browserName: 'firefox',
    'moz:firefoxOptions': {
      args: ['-headless'],
      ...(process.env.VASE_FIREFOX_BINARY && { binary: process.env.VASE_FIREFOX_BINARY }),
    },
  },
} });
const session = '/session/' + sessionId;
const execute = (script, args = []) => command(session + '/execute/sync', 'POST', { script, args });

try {
  assert.equal(await command(session + '/moz/addon/install', 'POST', { path: archive, temporary: true }), addonId);
  const initialTabs = new Set(await command(session + '/window/handles'));
  await command(session + '/moz/context', 'POST', { context: 'chrome' });
  const { popupUrl, buttonId } = await execute(`
    const policy = WebExtensionPolicy.getByID(arguments[0]);
    if (policy.id !== arguments[0]) throw new Error('Wrong extension.');
    const widget = arguments[0].toLowerCase().replace(/[^a-z0-9_-]/g, '_') + '-browser-action';
    CustomizableUI.addWidgetToArea(widget, CustomizableUI.AREA_NAVBAR);
    const button = document.getElementById(widget)?.querySelector('toolbarbutton');
    if (!button) throw new Error('The installed extension has no toolbar button.');
    return { popupUrl: policy.getURL(arguments[1]), buttonId: button.id };
  `, [addonId, manifest.action.default_popup]);
  const button = await command(session + '/element', 'POST', { using: 'css selector', value: '#' + buttonId });
  await command(session + '/element/' + Object.values(button)[0] + '/click', 'POST', {});
  const popupContext = await until(() => execute(`
    return [...document.querySelectorAll('panel browser')].find(browser =>
      browser.currentURI?.spec === arguments[0] && browser.isRemoteBrowser
      && browser.closest('panel').state === 'open' && browser.getBoundingClientRect().width > 0
    )?.browsingContext.id ?? null;
  `, [popupUrl]), 'Firefox must show the installed extension’s real toolbar panel.');
  const popupResult = await command(session + '/execute/async', 'POST', { script: `
    const [contextId, expectedHref, expectedCopy, done] = arguments;
    const actor = BrowsingContext.get(contextId).currentWindowGlobal.getActor('MarionetteCommands');
    (async () => {
      const [link] = await actor.findElements('css selector', 'a', { all: false, timeout: 5000 });
      const [body, href] = await actor.executeScript(
        'return [document.body.innerText, document.querySelector("a")?.href]', [],
        { sandboxName: null, timeout: 5000 }
      );
      if (!body.includes(expectedCopy) || href !== expectedHref) {
        throw new Error('The toolbar popup did not show the expected Vase link.');
      }
      const settings = new Map([['moz:webdriverClick', true], ['moz:accessibilityChecks', false]]);
      settings.toJSON = () => Object.fromEntries(settings);
      await actor.clickElement(link, settings);
      return { href };
    })().then(done, error => done({ error: error.message }));
  `, args: [popupContext, vase.href, hosted
    ? 'Opens the Vase web wallet in a new tab.'
    : 'Private testnet · Read-only status'] });
  assert.deepEqual(popupResult, { href: vase.href });
  await command(session + '/moz/context', 'POST', { context: 'content' });
  const opened = await until(async () => (await command(session + '/window/handles')).find(handle => !initialTabs.has(handle)),
    'The toolbar popup link must open a new browser tab.');
  await command(session + '/window', 'POST', { handle: opened });
  await until(async () => await command(session + '/url') === vase.href, 'The expected Vase page must open.');
  if (hosted) {
    await until(async () => (await execute('return document.title')).includes('Vase'), 'The Vase page must render.');
    assert.equal(await execute('return window.opener'), null);
    console.log(JSON.stringify({ firefox: capabilities.browserVersion, addonId, url: vase.href,
      extensionAction: 'native-toolbar-popup', status: 'hosted launcher passed' }));
  } else {
    await until(async () => (await execute('return document.body?.innerText ?? ""')).includes('Connected to the private Lotus V2 testnet.'),
      'Vase must verify the private testnet.');
    assert.match(await execute('return document.body.innerText'), /Wallet setup and payments require separate approval/);
    assert.equal(await execute('return document.querySelectorAll("input[type=password]").length'), 0);

    const response = await fetch(new URL('/node-profile', vase), { redirect: 'error', signal: AbortSignal.timeout(5_000) });
    assert.ok(response.ok);
    const profile = await response.json();
    assert.equal(profile.profileId, expectedProfile);
    assert.equal(profile.checkpoint.hash, checkpoint);
    assert.ok(profile.peerCount > 0);
    const blockId = profile.explorer.authoritative_anchor.block_id;
    assert.match(blockId, /^[a-f0-9]{64}$/);
    const blockLink = new URL('#/blocks/' + blockId, explorer).href;
    const block = await command(session + '/element', 'POST', { using: 'link text', value: 'View this block in the explorer' });
    const blockIdKey = Object.values(block)[0];
    assert.equal(await command(session + '/element/' + blockIdKey + '/attribute/href'), blockLink);
    await command(session + '/element/' + blockIdKey + '/click', 'POST', {});
    await until(async () => await command(session + '/url') === blockLink, 'The browser must open the pinned explorer block.');
    await until(async () => (await execute('return document.querySelector("#results")?.innerText ?? ""')).includes(blockId),
      'The exact block must be present in the explorer.');
    console.log(JSON.stringify({ firefox: capabilities.browserVersion, addonId, expectedProfile, checkpoint,
      peers: profile.peerCount, blockId, extensionAction: 'native-toolbar-popup', status: 'read-only launcher passed' }));
  }
} finally {
  await command(session, 'DELETE');
}
