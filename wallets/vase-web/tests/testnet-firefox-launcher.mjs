import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { testnetStatusEntry, testnetStatusPath } from '../src/testnet-review-profile.js';

const expectedProfile = process.env.VITE_VASE_TESTNET_REVIEW_PROFILE;
const checkpoint = process.env.VITE_VASE_TESTNET_REVIEW_CHECKPOINT;
const hosted = process.argv.includes('--hosted-launcher');
const regtestWallet = process.argv.includes('--regtest-wallet');
assert.ok(!(hosted && regtestWallet), 'Choose a single configuration.');
if (!hosted && !regtestWallet) assert.ok(expectedProfile, 'Set the exact private testnet profile.');
const regtestPort = Number(process.env.VITE_VASE_LIVE_PORT);
if (regtestWallet) {
  assert.ok(!expectedProfile && Number.isInteger(regtestPort) && regtestPort >= 1024 && regtestPort <= 65535);
}
const vase = hosted
  ? new URL('https://wallet.lotus.net/')
  : regtestWallet ? new URL('http://127.0.0.1:' + regtestPort + '/')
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
if (!hosted && !regtestWallet) {
  await checkStatus(testnetStatusPath, 404);
  await checkStatus(testnetStatusEntry(expectedProfile, 'f'.repeat(64)), 404);
  await checkStatus(testnetStatusEntry('wrong-profile', checkpoint), 404);
}

const archive = resolve(hosted
  ? 'artifacts/vase-firefox-hosted-launcher.zip'
  : regtestWallet ? 'artifacts/vase-firefox-network-wallet.zip' : 'artifacts/vase-firefox-testnet-status.zip');
const entries = execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' }).trim().split('\n').sort();
assert.deepEqual(entries, ['icon.png', 'index.html', 'manifest.json']);
const manifest = JSON.parse(execFileSync('unzip', ['-p', archive, 'manifest.json'], { encoding: 'utf8' }));
for (const field of ['permissions', 'host_permissions', 'optional_permissions', 'optional_host_permissions',
  'background', 'content_scripts']) {
  assert.equal(manifest[field], undefined);
}
const addonId = manifest.browser_specific_settings.gecko.id;
const expectedCopy = hosted ? 'Opens the Vase web wallet in a new tab.'
  : regtestWallet ? 'Private regtest · Test funds only' : 'Private testnet · Read-only status';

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
const locate = (using, value) => command(session + '/element', 'POST', { using, value }).then(Object.values).then(([id]) => id);
const click = (id) => command(session + '/element/' + id + '/click', 'POST', {});
const type = (id, text) => command(session + '/element/' + id + '/value', 'POST', { text, value: Array.from(text) });
const waitText = text => until(async () => (await execute('return document.body?.innerText ?? ""')).includes(text), text);
const press = async (name) => {
  const selector = `//button[(normalize-space(.)="${name}" or @aria-label="${name}") and not(@disabled)]`;
  const id = await until(() => locate('xpath', selector).catch(() => null), 'Missing enabled button ' + name);
  await click(id);
};
const fill = async (name, value) => type(await locate('xpath', `//label[normalize-space(.)="${name}"]/*[self::input or self::textarea] | //*[self::input or self::textarea][@id=//label[normalize-space(.)="${name}"]/@for]`), value);

async function checkRegtestWallet() {
  const node = await import('../scripts/lab-node.mjs');
  const before = await node.checkIdentity();
  assert.equal(before.chain.network, 'regtest');
  const gateway = await fetch(new URL('/node-profile', vase)).then(response => response.json());
  assert.equal(gateway.checkpoint.hash, before.checkpoint.hash);
  assert.equal(gateway.rpcAfter.bestblockhash, before.rpcAfter.bestblockhash);
  await waitText('Create your wallet');
  const password = 'Disposable Firefox wallet check';
  await fill('Wallet password', password);
  await fill('Confirm password', password);
  await press('Create wallet');
  await press('Receive');
  await press('Show full address');
  const address = await execute('return [...document.querySelectorAll("textarea,input")].find(e => e.value?.startsWith("rxpi1p"))?.value');
  assert.match(address, /^rxpi1p/);
  await press('Back to balance');
  execFileSync(process.execPath, ['scripts/fund-live.mjs', address]);
  await press('Refresh balance');
  await press('Send');
  const { encodeTyped } = await import('../../node-pwa/src/lib/xpiaddr.js');
  const recipient = encodeTyped('rxpi', new Uint8Array(32).fill(91), 1);
  await fill('Recipient address', recipient);
  await fill('Amount in XPI', '1.234567');
  await press('Review payment');
  await waitText('Total debit');
  const payButton = await until(() => locate('xpath', '//button[starts-with(normalize-space(.), "Pay ") and not(@disabled)]').catch(() => null), 'Missing enabled Pay button');
  await click(payButton);
  await waitText('Sent · Waiting for confirmation');
  const txid = await execute('return document.querySelector("#live-txid")?.value');
  assert.match(txid, /^[a-f0-9]{64}$/);
  const reverse = (id) => Buffer.from(id, 'hex').reverse().toString('hex');
  const rpcId = reverse(txid);
  assert.ok((await node.rpc('getrawmempool')).includes(rpcId));
  const [mined] = await node.rpc('generatetoaddress', [1, recipient]);
  assert.ok((await node.rpc('getblock', [mined])).tx.includes(rpcId));
  await press('Refresh payment status');
  await waitText('Confirmed');
  const b64ToHex = (value) => Buffer.from(value, 'base64').toString('hex');
  const native = await fetch(node.chronikUrl + '/explorer/transactions/by-id/' + txid, { headers: { Accept: 'application/json' } }).then(response => response.json());
  assert.equal(b64ToHex(native.tx.summary.location.block_id), reverse(mined));
  const indexed = await fetch(node.chronikUrl + '/outputs/' + txid + '/0', { headers: { Accept: 'application/json' } }).then(response => response.json());
  assert.equal(indexed.output.value, '1234567');
  const validated = await node.rpc('validateaddress', [recipient]);
  assert.deepEqual(indexed.output.branches.map(b64ToHex), [validated.scriptPubKey.slice(20, 84)]);
  const transactionUrl = new URL('#/transactions/by-id/' + txid, explorer).href;
  const link = await locate('link text', 'Open in private explorer');
  assert.equal(await command(session + '/element/' + link + '/attribute/href'), transactionUrl);
  const tabs = new Set(await command(session + '/window/handles'));
  await click(link);
  const explorerTab = await until(async () => (await command(session + '/window/handles')).find(handle => !tabs.has(handle)),
    'The receipt must open the transaction in the explorer.');
  await command(session + '/window', 'POST', { handle: explorerTab });
  await until(async () => await command(session + '/url') === transactionUrl, 'The explorer must open the exact transaction.');
  await until(async () => (await execute('return document.querySelector("#results")?.innerText ?? ""')).includes(txid),
    'The explorer must render the same transaction.');
  return { txid, rpcId, blockId: reverse(mined), checkpoint: before.checkpoint.hash };
}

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
  `, args: [popupContext, vase.href, expectedCopy] });
  assert.deepEqual(popupResult, { href: vase.href });
  await command(session + '/moz/context', 'POST', { context: 'content' });
  const opened = await until(async () => (await command(session + '/window/handles')).find(handle => !initialTabs.has(handle)),
    'The toolbar popup link must open a new browser tab.');
  await command(session + '/window', 'POST', { handle: opened });
  await until(async () => await command(session + '/url') === vase.href, 'The expected Vase page must open.');
  assert.equal(await execute('return window.opener'), null);
  if (hosted) {
    await until(async () => (await execute('return document.title')).includes('Vase'), 'The Vase page must render.');
    console.log(JSON.stringify({ firefox: capabilities.browserVersion, addonId, url: vase.href,
      extensionAction: 'native-toolbar-popup', status: 'hosted launcher passed' }));
  } else if (regtestWallet) {
    const payment = await checkRegtestWallet();
    console.log(JSON.stringify({ firefox: capabilities.browserVersion, addonId, url: vase.href,
      extensionAction: 'native-toolbar-popup', payment }));
  } else {
    await until(async () => (await execute('return document.body?.innerText ?? ""')).includes('Connected to the private Lotus testnet.'),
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
