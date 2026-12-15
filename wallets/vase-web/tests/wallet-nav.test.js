import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  MORE_SUB_SCREENS,
  PRIMARY_NAV_TABS,
  SETTINGS_COMMUNITY_LINKS,
  SETTINGS_GROUPS,
  backAriaLabelForScreen,
  backTargetForScreen,
  detectExtensionRuntime,
  isMoreTabScreen,
  shouldShowAppInstallation,
  shouldShowBrowserExtensions,
} from '../src/wallet-nav.js';

test('primary navigation stays a single 5-tab row with More replacing Settings', () => {
  assert.deepEqual(PRIMARY_NAV_TABS, ['home', 'send', 'receive', 'contacts', 'more']);
  assert.equal(PRIMARY_NAV_TABS.length, 5);
});

test('miner activity reaches the wallet idle timer through one status transition', async () => {
  const [miner, wallet, access] = await Promise.all(['WalletMining', 'LiveWallet', 'WalletAccess']
    .map(name => readFile(new URL(`../src/${name}.vue`, import.meta.url), 'utf8')));
  const miningComponent = wallet.match(/:is="WalletMining"[\s\S]*?\/>/)?.[0];
  assert.ok(miningComponent);
  assert.match(miningComponent, /@mining-status="onMiningStatus"/);
  assert.doesNotMatch(miningComponent, /@mining-active=/, 'a second listener must not update the activity before it is forwarded');
  assert.doesNotMatch(miner, /emit\(['"]mining-active['"]/);
  assert.match(wallet, /emit\('mining-active', nextActive\)/);
  assert.match(miner, /onBeforeUnmount\(\(\) => \{[\s\S]*?emit\('mining-status', \{ active: false/);
  assert.match(access, /@mining-active="onMiningActive"/);
});

test('More menu recognizes all grouped sub-screens and routes Back to More', () => {
  assert.equal(isMoreTabScreen('more'), true);
  assert.equal(isMoreTabScreen('home'), false);
  assert.equal(isMoreTabScreen('send'), false);
  assert.equal(isMoreTabScreen('receive'), false);
  assert.equal(isMoreTabScreen('contacts'), false);

  for (const sub of [
    'mine',
    'plugins',
    'more-shipping',
    'more-account',
    'more-backup',
    'more-pairing',
    'more-notifications',
    'more-install',
    'more-network',
    'more-help',
  ]) {
    assert.equal(MORE_SUB_SCREENS.has(sub), true, `${sub} should be a More sub-screen`);
    assert.equal(isMoreTabScreen(sub), true, `${sub} should highlight the More tab`);
    assert.equal(backTargetForScreen(sub), 'more', `${sub} Back should return to More`);
    assert.equal(backAriaLabelForScreen(sub), 'Back to More');
  }

  assert.equal(backTargetForScreen('more'), 'home');
  assert.equal(backTargetForScreen('contact-detail'), 'contacts');
  assert.equal(backTargetForScreen('review'), 'send');
  assert.equal(backTargetForScreen('review', { hasPaymentIntent: true }), 'home');
  assert.equal(backTargetForScreen('receipt'), 'history');
  assert.equal(backAriaLabelForScreen('contact-detail'), 'Back to Contacts');
  assert.equal(backAriaLabelForScreen('review'), 'Back to Send');
  assert.equal(backAriaLabelForScreen('receipt'), 'Back to payments');
  assert.equal(backAriaLabelForScreen('more'), 'Back to balance');
});

test('the mining header opens Mine and its copy action uses the full payout address', async () => {
  const [wallet, miner] = await Promise.all(['LiveWallet', 'WalletMining']
    .map(name => readFile(new URL(`../src/${name}.vue`, import.meta.url), 'utf8')));
  const chip = wallet.match(/<button[^>]*class="header-mining-chip"[^>]*>/)?.[0];
  assert.ok(chip);
  assert.match(chip, /@click="show\('mine'\)"/);
  assert.match(miner, /data-testid="mining-copy-payout-address"\s*@click="copyPayoutAddress"/);
  assert.match(miner, /const addr = displayAddress\.value;\s*if \(!addr\) return;\s*try \{\s*await navigator\.clipboard\.writeText\(addr\)/);
  assert.match(miner, /aria-label="Full payout address"\s*:value="displayAddress"\s*readonly/);
});

test('detectExtensionRuntime identifies extension protocols and data-ext-mode attribute', () => {
  assert.equal(detectExtensionRuntime({ protocol: 'https:' }, {}), false);
  assert.equal(detectExtensionRuntime({ protocol: 'chrome-extension:' }, {}), true);
  assert.equal(detectExtensionRuntime({ protocol: 'moz-extension:' }, {}), true);
  assert.equal(detectExtensionRuntime({ protocol: 'safari-web-extension:' }, {}), true);
  assert.equal(
    detectExtensionRuntime(
      { protocol: 'https:' },
      { documentElement: { hasAttribute: (name) => name === 'data-ext-mode' } },
    ),
    true,
  );
});

test('Browser extensions and App installation entries hide in extension runtime', () => {
  assert.equal(shouldShowBrowserExtensions({ isExtension: false }), true);
  assert.equal(shouldShowBrowserExtensions({ isExtension: true }), false);

  assert.equal(shouldShowAppInstallation({ isExtension: false, canInstall: true }), true);
  assert.equal(shouldShowAppInstallation({ isExtension: false, canInstall: false }), false);
  assert.equal(shouldShowAppInstallation({ isExtension: true, canInstall: true }), false);
});

test('Settings grouping and community links include Help, Website, Community, Telegram, Discord, and Privacy', () => {
  assert.deepEqual(
    SETTINGS_GROUPS.map((g) => g.title),
    ['Wallet & Security', 'Notifications', 'More'],
  );
  assert.deepEqual(
    SETTINGS_COMMUNITY_LINKS.map((l) => l.url),
    [
      'https://lotus.net/help',
      'https://lotus.net',
      'https://lotus.net/community',
      'https://t.me/TheLotusNetwork',
      'https://discord.gg/KECbh3JEmm',
      'https://lotus.net/privacy',
    ],
  );
});
