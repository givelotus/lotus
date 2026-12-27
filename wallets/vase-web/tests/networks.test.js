import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { build } from 'vite';
import registry from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };
import {
  defaultNetworks, deploymentNetworks, enabledNetworks, knownNetworks, networkAvailable, networkChoiceKey,
  networkIdentityFailure, networkLabel, networksMeta, offeredNetworks, selectNetwork, showNetworkChoice,
  storeNetworkChoice, storedNetworkChoice, withNetworksMeta,
} from '../src/networks.js';
import { connectSrcDirective, deploymentNetworkSetting, handleWalletEntryRequest, resolveMiningPoolOrigin } from '../scripts/live-server.mjs';
import { cachedBalance, cacheConfirmedCoins, coinCacheKey } from '../src/coin-cache.js';
import { listContacts, saveContact } from '../src/contacts.js';
import { hostedGatewayIdentity } from './connect-fixture.js';

const ids = networks => networks.map(network => network.id);
// A stand-in for the day mainnet exists: the same entry with a genesis constant.
const mainnetGenesis = '00' + 'ab'.repeat(31);
const afterLaunch = Object.freeze({ ...knownNetworks,
  mainnet: Object.freeze({ ...knownNetworks.mainnet, genesis: Object.freeze({ from: 'constant', hash: mainnetGenesis }) }) });
// And the same entry while the registry records no genesis for it.
const notRecorded = Object.freeze({ ...knownNetworks,
  mainnet: Object.freeze({ ...knownNetworks.mainnet, genesis: Object.freeze({ from: 'constant', hash: null }) }) });
const memoryStorage = () => {
  const all = new Map();
  return { getItem: key => all.get(key) ?? null, setItem: (key, value) => all.set(key, String(value)),
    removeItem: key => all.delete(key), keys: () => [...all.keys()] };
};

test('the wallet knows testnet and mainnet, each with its own endpoints, prefix, backup profile and features', () => {
  assert.deepEqual(Object.keys(knownNetworks), ['testnet', 'mainnet']);
  const { testnet, mainnet } = knownNetworks;
  assert.notEqual(testnet.endpoints.nodeProfile, mainnet.endpoints.nodeProfile);
  assert.notEqual(testnet.endpoints.chronik, mainnet.endpoints.chronik);
  assert.deepEqual([testnet.addressPrefix, mainnet.addressPrefix], ['txpi', 'xpi']);
  assert.deepEqual([testnet.backupProfile, mainnet.backupProfile], ['lotus-testnet', 'lotus-mainnet']);
  assert.deepEqual([testnet.poolOrigin, mainnet.poolOrigin], ['https://testnet.lotus.net', 'https://mainnet.lotus.net']);
  assert.equal(testnet.features.testFunds, true);
  assert.equal(mainnet.features.testFunds, false);
  assert.equal(mainnet.features.mining, true);
  // No chain identity is written into the list: testnet's comes from its
  // node, and mainnet's genesis is the registry's.
  assert.deepEqual(testnet.genesis, { from: 'node' });
  assert.deepEqual(mainnet.genesis, { from: 'constant',
    hash: registry.profiles[registry.signing_profiles.mainnet].genesis_rpc_hex ?? null });
  assert.equal(JSON.stringify({ ...knownNetworks, mainnet: notRecorded.mainnet }).match(/[0-9a-f]{64}/), null);
});

test('only networks the deployment turns on are offered, and unset that is testnet alone', () => {
  assert.equal(defaultNetworks, 'testnet');
  for (const setting of [undefined, '', 'testnet', ' testnet ', 'testnet,testnet']) {
    assert.deepEqual(ids(offeredNetworks(setting)), ['testnet']);
  }
  // Names this build does not know are not offered.
  assert.deepEqual(ids(offeredNetworks('testnet,devnet')), ['testnet']);
  // One network: no selector, a fixed label.
  assert.equal(showNetworkChoice(offeredNetworks('testnet')), false);
  assert.equal(networkLabel(knownNetworks.testnet), 'Lotus testnet · Test funds only');
  // Turned off means not offered, even once mainnet can be verified.
  assert.deepEqual(ids(offeredNetworks('testnet', afterLaunch)), ['testnet']);
  assert.deepEqual(ids(offeredNetworks('mainnet', afterLaunch)), ['mainnet']);
  const both = offeredNetworks('testnet,mainnet', afterLaunch);
  assert.deepEqual(ids(both), ['testnet', 'mainnet']);
  assert.equal(showNetworkChoice(both), true);
  assert.equal(networkLabel(afterLaunch.mainnet), 'Lotus');
});

test('without a genesis in the registry, turning mainnet on offers nothing and it cannot be chosen', () => {
  assert.equal(networkAvailable(notRecorded.mainnet), false);
  assert.deepEqual(ids(enabledNetworks('testnet,mainnet', notRecorded)), ['testnet', 'mainnet']);
  assert.deepEqual(ids(offeredNetworks('testnet,mainnet', notRecorded)), ['testnet']);
  assert.deepEqual(offeredNetworks('mainnet', notRecorded), []);
  assert.equal(selectNetwork(offeredNetworks('mainnet', notRecorded), 'mainnet'), null);
  // Any report from a node is refused, even one that looks like mainnet.
  const report = { chain: { network: 'main' }, addressHrp: 'xpi', rpcGenesis: mainnetGenesis };
  assert.equal(networkIdentityFailure(notRecorded.mainnet, report), 'This network is not available.');
});

test('a network that is off cannot be selected or stored as a choice', () => {
  const offered = offeredNetworks('testnet', afterLaunch);
  assert.equal(selectNetwork(offered, 'mainnet').id, 'testnet');
  assert.equal(selectNetwork(offered, 'nonsense').id, 'testnet');
  const storage = memoryStorage();
  assert.throws(() => storeNetworkChoice(offered, 'mainnet', storage), /not available/);
  assert.equal(storedNetworkChoice(storage), null);
  storeNetworkChoice(offered, 'testnet', storage);
  assert.equal(storage.getItem(networkChoiceKey), 'testnet');
  // An earlier choice of a network that has since been turned off is ignored.
  storage.setItem(networkChoiceKey, 'mainnet');
  assert.equal(selectNetwork(offered, storedNetworkChoice(storage)).id, 'testnet');
});

test('a node is accepted only for the network it belongs to; mainnet must match its genesis constant', () => {
  const { testnet } = knownNetworks;
  const mainnet = afterLaunch.mainnet;
  const testReport = genesis => ({ chain: { network: 'test' }, addressHrp: 'txpi', rpcGenesis: genesis });
  const mainReport = genesis => ({ chain: { network: 'main' }, addressHrp: 'xpi', rpcGenesis: genesis });
  // Testnet is reset from time to time: whatever genesis its node reports.
  assert.equal(networkIdentityFailure(testnet, testReport('14' + '02'.repeat(31))), null);
  assert.equal(networkIdentityFailure(testnet, testReport('73' + '38'.repeat(31))), null);
  assert.equal(networkIdentityFailure(testnet, testReport('0'.repeat(64))), 'The node did not report its chain.');
  assert.equal(networkIdentityFailure(testnet, mainReport(mainnetGenesis)), 'The node is on a different network.');
  assert.equal(networkIdentityFailure(testnet, { ...testReport('14' + '02'.repeat(31)), addressHrp: 'xpi' }), 'The node is on a different network.');
  assert.equal(networkIdentityFailure(mainnet, mainReport(mainnetGenesis)), null);
  assert.equal(networkIdentityFailure(mainnet, mainReport('14' + '02'.repeat(31))), 'The node is not on the Lotus main network.');
  assert.equal(networkIdentityFailure(mainnet, testReport(mainnetGenesis)), 'The node is on a different network.');
  assert.equal(networkIdentityFailure(mainnet, undefined), 'The node is on a different network.');
});

test('the gateway publishes its VASE_NETWORKS setting in the wallet page', async () => {
  const warnings = [];
  const warn = line => warnings.push(line);
  assert.equal(deploymentNetworkSetting({}, warn), 'testnet');
  assert.equal(deploymentNetworkSetting({ VASE_NETWORKS: 'testnet' }, warn), 'testnet');
  assert.deepEqual(warnings, []);
  // Mainnet turned on with no genesis recorded: testnet keeps working, mainnet is not offered.
  assert.equal(deploymentNetworkSetting({ VASE_NETWORKS: 'testnet,mainnet' }, warn, notRecorded), 'testnet,mainnet');
  assert.match(warnings.pop(), /not in the network registry; it is not offered/);
  assert.equal(deploymentNetworkSetting({ VASE_NETWORKS: 'testnet,devnet' }, warn), 'testnet,devnet');
  assert.match(warnings.pop(), /does not know/);
  // Nothing openable, or a malformed value, stops the gateway.
  assert.throws(() => deploymentNetworkSetting({ VASE_NETWORKS: 'mainnet' }, warn, notRecorded), /offers no network/);
  assert.throws(() => deploymentNetworkSetting({ VASE_NETWORKS: 'testnet"><script>' }, warn), /network names/);
  assert.throws(() => networksMeta('Testnet, mainnet'), /network names/);

  const page = '<!doctype html><html><head><title>Vase</title></head><body></body></html>';
  const served = withNetworksMeta(page, 'testnet');
  assert.equal(served, page.replace('</head>', '<meta name="vase-networks" content="testnet"></head>'));
  assert.equal(withNetworksMeta(served, 'testnet,mainnet'), served, 'a page that already carries the setting is left alone');
  const meta = content => ({ querySelector: selector => selector === 'meta[name="vase-networks"]' ? { getAttribute: () => content } : null });
  assert.equal(deploymentNetworks(meta('testnet,mainnet')), 'testnet,mainnet');
  // A page without the setting offers what the wallet always has.
  assert.equal(deploymentNetworks({ querySelector: () => null }), 'testnet');
  assert.equal(deploymentNetworks(undefined), 'testnet');

  const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'vase-networks-'));
  try {
    await writeFile(join(dir, 'index.html'), page);
    let body;
    const response = { writeHead() {}, end(value) { body = value; } };
    assert.equal(await handleWalletEntryRequest({ method: 'GET', url: '/' }, response, dir, { networks: 'testnet' }), true);
    assert.equal(body.toString(), served);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('state is kept per chain, so networks never share it and a reset leaves the old chain stored but not shown', () => {
  // Wallet state is filed under block 1 of the chain the network's node
  // serves. Distinct networks are distinct chains, and so is a reset testnet.
  const testnetBefore = 'a8' + '4e'.repeat(31);
  const testnetAfter = '42' + '56'.repeat(31);
  const mainnet = '00' + 'cd'.repeat(31);
  const storage = memoryStorage();
  const address = 'txpi1' + 'q'.repeat(40);
  saveContact(testnetBefore, address, 'Before the reset', storage);
  assert.deepEqual(listContacts(testnetAfter, storage), []);
  assert.deepEqual(listContacts(mainnet, storage), []);
  saveContact(testnetAfter, address, 'After the reset', storage);
  assert.equal(listContacts(testnetBefore, storage)[0].label, 'Before the reset');
  assert.equal(listContacts(testnetAfter, storage)[0].label, 'After the reset');
  assert.deepEqual(listContacts(mainnet, storage), []);

  // Balances: the cache key names the network and the chain.
  const chainId = registry.profiles[registry.active_profiles.testnet].signing_chain_id_hex;
  const before = { network: 'testnet', chainId, checkpoint: testnetBefore, address };
  const after = { ...before, checkpoint: testnetAfter };
  const main = { network: 'mainnet', chainId: '96'.repeat(32), checkpoint: mainnet, address: 'xpi1' + 'q'.repeat(40) };
  assert.equal(new Set([before, after, main].map(coinCacheKey)).size, 3);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  try {
    cacheConfirmedCoins(before, [{ txid: 'ab'.repeat(32), outIdx: 0, value: 1_000_000n, state: 'unspent' }], 1_000_000n);
    assert.equal(cachedBalance(before), 1_000_000n);
    assert.equal(cachedBalance(after), undefined, 'the old chain balance is not shown as current');
    assert.equal(cachedBalance(main), undefined);
    assert.ok(storage.getItem(coinCacheKey(before)), 'and it is still stored');
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous); else delete globalThis.localStorage;
  }
});

test('one built wallet: offers what its page says, never requests a network that is off, and follows a testnet reset', async () => {
  const profileId = registry.active_profiles.testnet;
  const profile = registry.profiles[profileId];
  const origin = 'https://wallet.lotus.net';
  const environment = { VITE_VASE_HOSTED_PAYMENTS: '1', VITE_VASE_HOSTED_TESTNET: '1', VITE_VASE_TESTNET_REVIEW_PROFILE: profileId };
  const original = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
  const saved = Object.fromEntries(['location', 'document', 'localStorage', 'fetch'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  try {
    Object.assign(process.env, environment);
    const compiled = await build({ configFile: false, logLevel: 'silent',
      build: { write: false, minify: false, lib: { entry: resolve('src/wallet-profile.js'), formats: ['es'], fileName: 'wallet-profile' },
        rollupOptions: { output: { inlineDynamicImports: true } } } });
    const chunks = (Array.isArray(compiled) ? compiled : [compiled]).flatMap(item => item.output ?? []).filter(item => item.type === 'chunk');
    assert.equal(chunks.length, 1);
    const artifact = 'data:text/javascript;base64,' + Buffer.from(chunks[0].code).toString('base64');
    const requested = [];
    let served;
    define('fetch', async url => { requested.push(url); return Response.json(served); });
    define('location', { origin, protocol: 'https:', reload() {} });
    let run = 0;
    // The same compiled bytes, loaded as a page whose gateway published `setting`.
    const load = async (setting, choice) => {
      const storage = memoryStorage();
      if (choice) storage.setItem(networkChoiceKey, choice);
      define('localStorage', storage);
      define('document', { querySelector: selector => setting !== undefined && selector === 'meta[name="vase-networks"]'
        ? { getAttribute: () => setting } : null });
      return import(artifact + '#' + run++);
    };
    const chain = (genesis, checkpoint) => hostedGatewayIdentity(profile, profileId,
      { genesis, indexProfile: '16' + '9e'.repeat(31), checkpoint });

    // Today's deployment, with or without the setting: testnet, fixed label, no selector.
    for (const setting of [undefined, 'testnet']) {
      const wallet = await load(setting);
      assert.deepEqual(ids(wallet.networkChoices), ['testnet']);
      assert.equal(wallet.network.id, 'testnet');
      assert.equal(wallet.networkChoiceVisible, false);
      assert.equal(wallet.networkLabel, 'Lotus testnet · Test funds only');
    }

    // Mainnet turned on before it is open, and even chosen earlier: still
    // testnet only, and nothing of mainnet is requested by loading the page.
    const early = await load('testnet,mainnet', 'mainnet');
    assert.deepEqual(ids(early.networkChoices), ['testnet']);
    assert.equal(early.network.id, 'testnet');
    assert.equal(early.miningPoolOrigin(), 'https://testnet.lotus.net');
    assert.equal(early.miningPoolOrigin(knownNetworks.mainnet), 'https://mainnet.lotus.net');
    assert.throws(() => early.chooseNetwork('mainnet'), /not available/);
    served = { ...chain('73' + '38'.repeat(27) + '00000000', 'a8' + '4e'.repeat(29) + '0000'), miningPoolUrl: 'https://override-testnet.lotus.net' };
    assert.equal((await early.walletCheckpoint()).hash, 'a8' + '4e'.repeat(29) + '0000');
    assert.equal(early.miningPoolOrigin(), 'https://override-testnet.lotus.net');
    // Testnet's verified pool origin never bleeds into mainnet.
    assert.equal(early.miningPoolOrigin(knownNetworks.mainnet), 'https://mainnet.lotus.net');

    // The testnet is reset: new genesis, new block 1. The same build and the
    // same setting accept it from the node, and state moves to a new slot.
    served = chain('14' + '02'.repeat(27) + '00000000', '42' + '56'.repeat(29) + '0000');
    assert.equal((await early.walletCheckpoint()).hash, '42' + '56'.repeat(29) + '0000');
    assert.equal(early.verifiedChainProfile().genesis_rpc_hex, '14' + '02'.repeat(27) + '00000000');
    for (const hash of [served.rpcGenesis, served.checkpoint.hash]) {
      assert.equal(chunks[0].code.includes(hash), false, 'no chain identity is compiled in');
    }
    // A node on another network is refused on testnet.
    served = { ...served, chain: { ...served.chain, network: 'main' }, addressHrp: 'xpi' };
    await assert.rejects(early.walletCheckpoint(), /does not match/);
    assert.deepEqual([...new Set(requested)], ['/node-profile']);
    assert.equal(early.networkEndpoint('chronik'), '/api/v1/chronik');

    // Only mainnet turned on: nothing is offered and nothing is requested.
    requested.length = 0;
    const closed = await load('mainnet');
    assert.deepEqual(closed.networkChoices, []);
    assert.equal(closed.network, null);
    assert.equal(closed.networkLabel, 'No network available');
    await assert.rejects(closed.walletCheckpoint(), /No Lotus network is available/);
    assert.throws(() => closed.networkEndpoint('chronik'), /No Lotus network is available/);
    assert.throws(() => closed.verifiedChainProfile(), /not verified/);
    assert.deepEqual(requested, []);
  } finally {
    for (const [key, value] of Object.entries(original)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    for (const [name, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name];
    }
  }
});

test('the opening screen shows a network selector only when there is a choice', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../src/WalletAccess.vue', import.meta.url), 'utf8');
  assert.match(source, /<UiSelect\s+v-if="networkChoiceVisible"\s+class="network-pill network-pill-select"[\s\S]*?<p v-else class="network-pill"[^>]*>\{\{ networkLabel \}\}<\/p>/);
  assert.match(source, /:options="logoutNetworkOptions"/);
  // A network that is not open yet is listed there, and cannot be picked.
  assert.match(source, /notOpenNetworks\.value\.map\(\(item\) => \(\{ value: item\.id, label: `\$\{item\.name\} · not open yet`, disabled: true \}\)\)/);
  assert.equal(source.match(/networkChoiceVisible/g).length, 2, 'the selector is rendered in exactly one place');
});

test('gateway resolves hosted mining pool defaults and includes all offered network pool origins in connect-src', () => {
  assert.equal(resolveMiningPoolOrigin({}, { hosted: true }), 'https://testnet.lotus.net');
  assert.equal(resolveMiningPoolOrigin({ VASE_MINING_POOL_URL: '' }, { hosted: true }), 'https://testnet.lotus.net');
  assert.equal(resolveMiningPoolOrigin({ VASE_MINING_POOL_URL: 'off' }, { hosted: true }), '');
  assert.equal(resolveMiningPoolOrigin({ VASE_MINING_POOL_URL: 'none' }, { hosted: true }), '');
  assert.equal(resolveMiningPoolOrigin({}, { hosted: false }), '');
  assert.equal(resolveMiningPoolOrigin({ VASE_MINING_POOL_URL: 'https://custom.lotus.net' }, { hosted: true }), 'https://custom.lotus.net');

  assert.equal(
    connectSrcDirective({ miningPoolOrigin: 'https://testnet.lotus.net', hosted: true, networks: 'testnet' }),
    "'self' https://lotus.net/api/member/vase-auth/verify https://testnet.lotus.net",
  );
  assert.equal(
    connectSrcDirective({ miningPoolOrigin: 'https://testnet.lotus.net', hosted: true, networks: 'testnet,mainnet', known: afterLaunch }),
    "'self' https://lotus.net/api/member/vase-auth/verify https://testnet.lotus.net https://mainnet.lotus.net",
  );
  assert.equal(
    connectSrcDirective({ miningPoolOrigin: '', hosted: true, miningPoolDisabled: true, networks: 'testnet,mainnet', known: afterLaunch }),
    "'self' https://lotus.net/api/member/vase-auth/verify",
  );
  assert.equal(
    connectSrcDirective({ miningPoolOrigin: '', hosted: false, networks: 'testnet' }),
    "'self'",
  );
});
