// Mainnet is offered before it starts and opens by itself: a wallet shows it
// as not open until its node has block 1, then moves to it once.
//
// No mainnet block 1 can be mined here, so the node is a stand-in for Chronik
// whose chain grows when the test says so. Everything above it is the real
// code: the gateway's second node, its routes, and one compiled wallet module.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { build } from 'vite';
import registry from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };
import {
  knownNetworks, networkChoiceKey, networksOpenedKey, offeredNetworks, openingRetryDelayMs, openNetworks,
  pendingNetworks, recordNetworkOpened, selectNetwork, storedNetworkChoice, storeNetworkChoice,
} from '../src/networks.js';
import { MAINNET_BLOCK_ONE_BURIAL, mainnetNode } from '../scripts/chronik-node.mjs';
import { createLiveGateway, deploymentNetworkSetting } from '../scripts/live-server.mjs';
import { hostedGatewayIdentity } from './connect-fixture.js';

const ids = networks => networks.map(network => network.id);
const reversed = hash => Buffer.from(hash, 'hex').reverse().toString('hex');
// A stand-in genesis, so nothing here depends on which one the registry records.
const genesis = '00000000' + 'ab'.repeat(28);
const row = registry.profiles[registry.signing_profiles.mainnet];
const launched = Object.freeze({ ...knownNetworks,
  mainnet: Object.freeze({ ...knownNetworks.mainnet, genesis: Object.freeze({ from: 'constant', hash: genesis }) }) });
const notRecorded = Object.freeze({ ...knownNetworks,
  mainnet: Object.freeze({ ...knownNetworks.mainnet, genesis: Object.freeze({ from: 'constant', hash: null }) }) });
const memoryStorage = () => {
  const all = new Map();
  return { getItem: key => all.get(key) ?? null, setItem: (key, value) => all.set(key, String(value)),
    removeItem: key => all.delete(key) };
};

// Chronik as the gateway reads it. Blocks are kept as native-order ids by height.
function chronikNode({ chainId = row.signing_chain_id_hex, genesisRpc = genesis, indexProfile = '16' + '9e'.repeat(31) } = {}) {
  const blocks = [reversed(genesisRpc)];
  const tip = () => ({ blockId: blocks.at(-1), height: blocks.length - 1 });
  const binding = { chainId, genesis: blocks[0], profileId: indexProfile };
  const node = {
    down: false,
    mine(rpcHash) { blocks.push(reversed(rpcHash)); },
    // Blocks on top of the tip, up to `height`.
    grow(height) { while (blocks.length <= height) blocks.push(reversed('00000000' + String(blocks.length).padStart(2, '0').repeat(28))); },
    // A reorganisation that replaces block 1 and everything above it.
    replaceBlockOne(rpcHash) { const height = blocks.length - 1; blocks.length = 1; node.mine(rpcHash); node.grow(height); },
    client: {
      async status() {
        if (node.down) throw new Error('unreachable');
        return { ready: true, serviceEpoch: 'epoch', generation: 3, binding, indexedAnchor: tip(), authoritativeAnchor: tip() };
      },
      async explorerBlockByHeight(height) {
        if (height >= blocks.length) throw new Error('not found');
        return {
          snapshotToken: 'snapshot',
          snapshot: { ...binding, tip: tip().blockId, height: tip().height, serviceEpoch: 'epoch', generation: 3 },
          block: { summary: { blockId: blocks[height], height, status: 'confirmed' } },
        };
      },
    },
  };
  return node;
}

function gatewayNode(node, clock = { now: 0 }) {
  return mainnetNode({ VASE_MAINNET_CHRONIK_ORIGIN: 'http://10.70.0.20:10605' },
    { networks: 'testnet,mainnet', network: launched.mainnet, client: () => node.client, now: () => clock.now,
      log: line => (node.logged ??= []).push(line) });
}

const walletOrigin = 'https://wallet.lotus.net';
async function request(gateway, url, headers = {}, method = 'GET') {
  let status;
  let body;
  const sent = {};
  const response = {
    setHeader(name, value) { sent[name.toLowerCase()] = value; },
    writeHead(code, extra = {}) { status = code; Object.assign(sent, extra); },
    end(payload) { body = payload; },
  };
  let passed = false;
  await gateway({ method, url, headers: { host: 'wallet.lotus.net', 'sec-fetch-site': 'same-origin', ...headers } },
    response, () => { passed = true; }, walletOrigin, null);
  return { status, headers: sent, passed, json: () => JSON.parse(String(body)), text: () => String(body) };
}

test('the first time a waiting network opens it becomes the network in use, and only that time', () => {
  const offered = offeredNetworks('testnet,mainnet', launched);
  const storage = memoryStorage();
  // Before it opens: offered, but neither usable nor selectable.
  assert.deepEqual(ids(openNetworks(offered, storage)), ['testnet']);
  assert.deepEqual(ids(pendingNetworks(offered, storage)), ['mainnet']);
  assert.equal(selectNetwork(openNetworks(offered, storage), 'mainnet').id, 'testnet');
  assert.throws(() => storeNetworkChoice(openNetworks(offered, storage), 'mainnet', storage), /not available/);

  // A person who chose testnet earlier is moved once.
  storage.setItem(networkChoiceKey, 'testnet');
  assert.equal(recordNetworkOpened(offered, 'mainnet', storage), true);
  assert.equal(storage.getItem(networksOpenedKey), 'mainnet');
  assert.equal(storedNetworkChoice(storage), 'mainnet');
  // Open, and the default: listed first.
  assert.deepEqual(ids(openNetworks(offered, storage)), ['mainnet', 'testnet']);
  assert.deepEqual(pendingNetworks(offered, storage), []);
  assert.equal(selectNetwork(openNetworks(offered, storage), storedNetworkChoice(storage)).id, 'mainnet');
  assert.equal(selectNetwork(openNetworks(offered, storage), null).id, 'mainnet');

  // They switch back to testnet and stay there, however often it is seen open.
  storeNetworkChoice(openNetworks(offered, storage), 'testnet', storage);
  assert.equal(recordNetworkOpened(offered, 'mainnet', storage), false);
  assert.equal(storedNetworkChoice(storage), 'testnet');
  assert.equal(selectNetwork(openNetworks(offered, storage), storedNetworkChoice(storage)).id, 'testnet');

  // Testnet never waits, and a network that is off cannot be opened.
  assert.equal(recordNetworkOpened(offered, 'testnet', memoryStorage()), false);
  assert.equal(recordNetworkOpened(offeredNetworks('testnet', launched), 'mainnet', memoryStorage()), false);
  // Without a recorded genesis mainnet is not offered, so it never waits or opens.
  const before = offeredNetworks('testnet,mainnet', notRecorded);
  assert.deepEqual(ids(before), ['testnet']);
  assert.deepEqual(pendingNetworks(before, memoryStorage()), []);
  assert.equal(recordNetworkOpened(before, 'mainnet', memoryStorage()), false);

  assert.deepEqual([0, 1, 2, 6, 50].map(openingRetryDelayMs), [30_000, 45_000, 67_500, 300_000, 300_000]);
});

test('mainnet has one genesis, the registry\'s, and the gateway offers it only with that', () => {
  assert.equal(knownNetworks.mainnet.genesis.hash, row.genesis_rpc_hex ?? null);
  const warnings = [];
  const warn = line => warnings.push(line);
  assert.equal(deploymentNetworkSetting({ VASE_NETWORKS: 'testnet,mainnet' }, warn, launched), 'testnet,mainnet');
  assert.deepEqual(warnings, []);
  assert.equal(deploymentNetworkSetting({ VASE_NETWORKS: 'testnet,mainnet' }, warn, notRecorded), 'testnet,mainnet');
  assert.match(warnings.pop(), /genesis is not in the network registry; it is not offered/);
  assert.throws(() => deploymentNetworkSetting({ VASE_NETWORKS: 'mainnet' }, warn, notRecorded), /offers no network/);

  // The second node exists only when mainnet is on, its node is named and its genesis is known.
  const env = { VASE_MAINNET_CHRONIK_ORIGIN: 'http://10.70.0.20:10605' };
  const options = { network: launched.mainnet, client: () => ({}) };
  assert.ok(mainnetNode(env, { ...options, networks: 'testnet,mainnet' }));
  assert.equal(mainnetNode(env, { ...options, networks: 'testnet' }), null);
  assert.equal(mainnetNode({}, { ...options, networks: 'testnet,mainnet' }), null);
  assert.equal(mainnetNode(env, { ...options, network: notRecorded.mainnet, networks: 'testnet,mainnet' }), null);
  assert.throws(() => mainnetNode({ VASE_MAINNET_CHRONIK_ORIGIN: 'http://10.70.0.20:10605/chronik' },
    { ...options, networks: 'testnet,mainnet' }), /exact origin/);
});

test('the gateway reads mainnet from its own node: nothing until block 1, then the chain that node proves', async () => {
  const clock = { now: 0 };
  const node = chronikNode();
  const mainnet = gatewayNode(node, clock);
  // Only the genesis exists.
  await assert.rejects(mainnet.readIdentity(), /not found/);
  // Block 1 alone does not open it: several may compete at first. It opens
  // when block 1 has six blocks on top of it.
  const blockOne = '00000000' + 'c1'.repeat(28);
  node.mine(blockOne);
  assert.equal(MAINNET_BLOCK_ONE_BURIAL, 6);
  for (let height = 1; height <= 6; height += 1) {
    node.grow(height);
    await assert.rejects(mainnet.checkIdentity(), /not buried yet/, `height ${height}`);
  }
  node.grow(7);
  // A failed read is remembered briefly, so waiting wallets do not pile onto the node.
  clock.now = 4_999;
  await assert.rejects(mainnet.readIdentity(), /not open yet/);
  clock.now = 5_000;
  const identity = await mainnet.readIdentity();
  assert.equal(identity.rpcBefore.blocks, 7);
  assert.equal(identity.rpcGenesis, genesis);
  assert.deepEqual(identity.checkpoint, { height: 1, hash: blockOne });
  assert.equal(identity.expectedCheckpoint, blockOne, 'block 1 is the one the node has; none is configured');
  assert.deepEqual(identity.expectedIdentity, { genesisRpc: genesis, genesisChronik: reversed(genesis),
    indexProfile: '16' + '9e'.repeat(31), rpcGenesisByteOrder: 'reverse-native' });
  assert.deepEqual([identity.chain.network, identity.addressHrp, identity.chain.chainid], ['main', 'xpi', row.signing_chain_id_hex]);

  // A node on another chain is never served as mainnet.
  for (const other of [chronikNode({ genesisRpc: '00000000' + 'ee'.repeat(28) }), chronikNode({ chainId: '77'.repeat(32) })]) {
    other.mine(blockOne);
    other.grow(7);
    await assert.rejects(gatewayNode(other).checkIdentity(), /do not match/);
  }

  // A deep reorganisation replaces block 1. The gateway has served one
  // mainnet and never serves a second: it goes back to "not open".
  const replacement = '00000000' + 'd2'.repeat(28);
  node.replaceBlockOne(replacement);
  node.grow(20);
  clock.now = 60_000;
  await assert.rejects(mainnet.readIdentity(), /block 1 changed/);
  await assert.rejects(mainnet.checkIdentity(), /block 1 changed/);
  assert.equal(node.logged.length, 2);
  assert.match(node.logged[0], new RegExp(`now shows block 1 ${replacement}; this gateway served ${blockOne}`));
  // The chain it served comes back: so does the gateway.
  node.replaceBlockOne(blockOne);
  assert.equal((await mainnet.checkIdentity()).checkpoint.hash, blockOne);
  node.down = true;
  await assert.rejects(mainnet.checkIdentity(), /unreachable/);
});

test('the gateway serves mainnet under /mainnet beside testnet, and each path reaches only its own node', async () => {
  const node = chronikNode();
  const asked = [];
  const withChronik = (served) => {
    served.fetchChronik = async (path) => { asked.push('mainnet ' + path); return new Response('main'); };
    return served;
  };
  const options = {
    output: 'dist-live', hosted: true, networks: 'testnet,mainnet', testnetProfileId: 'lotus-testnet',
    paymentMarker: '<meta name="vase-testnet-payments" content="lotus-testnet">', miningPoolOrigin: 'https://testnet.lotus.net',
    readIdentity: async () => ({ network: 'test' }),
    fetchChronik: async (path) => { asked.push('testnet ' + path); return new Response('test'); },
  };
  const clock = { now: 0 };
  const gateway = createLiveGateway({ ...options, mainnet: withChronik(gatewayNode(node, clock)) });

  // Not open yet, and testnet is unaffected.
  const waiting = await request(gateway, '/mainnet/node-profile');
  assert.equal(waiting.status, 503);
  assert.deepEqual(waiting.json(), { error: 'Lotus mainnet is not open yet.' });
  const testnet = await request(gateway, '/node-profile');
  assert.equal(testnet.status, 200);
  assert.deepEqual(testnet.json(), { network: 'test', walletPayments: true, miningPoolUrl: 'https://testnet.lotus.net' });

  // Block 1 arrives and is not enough; buried, the same gateway answers, with
  // no restart and no new setting.
  node.mine('00000000' + 'c1'.repeat(28));
  node.grow(6);
  clock.now = 30_000;
  assert.equal((await request(gateway, '/mainnet/node-profile')).status, 503);
  node.grow(7);
  clock.now = 60_000;
  const open = await request(gateway, '/mainnet/node-profile');
  assert.equal(open.status, 200);
  assert.equal(open.json().walletPayments, true);
  assert.equal(open.json().checkpoint.hash, '00000000' + 'c1'.repeat(28));
  assert.equal('miningPoolUrl' in open.json(), false, 'Vase does not mine on mainnet');

  // Index reads go to the node the path names.
  assert.equal((await request(gateway, '/mainnet/api/v1/chronik/status')).text(), 'main');
  assert.equal((await request(gateway, '/api/v1/chronik/status')).text(), 'test');
  assert.equal((await request(gateway, '/mainnet/api/v1/chronik/tx/' + 'ab'.repeat(32))).text(), 'main');
  assert.deepEqual(asked, ['mainnet /status', 'testnet /status', 'mainnet /tx/' + 'ab'.repeat(32)]);
  assert.equal((await request(gateway, '/mainnet/api/v1/chronik/blockchain-info')).status, 404);

  // The same origin rules as testnet: another site is refused, the extension is admitted.
  assert.equal((await request(gateway, '/mainnet/node-profile', { 'sec-fetch-site': 'cross-site' })).status, 403);
  const extension = await request(gateway, '/mainnet/node-profile',
    { 'sec-fetch-site': 'cross-site', origin: 'chrome-extension://' + 'a'.repeat(32) });
  assert.equal(extension.status, 200);
  assert.equal(extension.headers['access-control-allow-origin'], 'chrome-extension://' + 'a'.repeat(32));

  // The node moves to another block 1: 503 again, not a second mainnet.
  node.replaceBlockOne('00000000' + 'd2'.repeat(28));
  const changed = await request(gateway, '/mainnet/node-profile');
  assert.equal(changed.status, 503);
  assert.deepEqual(changed.json(), { error: 'Lotus mainnet is not open yet.' });
  assert.equal((await request(gateway, '/node-profile')).status, 200);

  // A deployment without a mainnet node answers the same way as one whose node has no block 1.
  const without = createLiveGateway(options);
  for (const path of ['/mainnet/node-profile', '/mainnet/api/v1/chronik/status']) {
    const refused = await request(without, path);
    assert.equal(refused.status, 503);
    assert.equal(refused.passed, false);
  }
  assert.equal(asked.length, 3, 'and reaches no node');
  assert.equal((await request(without, '/node-profile')).status, 200);
});

test('one built wallet waits on testnet, opens mainnet by itself when block 1 appears, and never mixes the two', async () => {
  const profileId = registry.active_profiles.testnet;
  const profile = registry.profiles[profileId];
  const environment = { VITE_VASE_HOSTED_PAYMENTS: '1', VITE_VASE_HOSTED_TESTNET: '1', VITE_VASE_TESTNET_REVIEW_PROFILE: profileId };
  const original = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
  const saved = Object.fromEntries(['location', 'document', 'localStorage', 'fetch'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  try {
    Object.assign(process.env, environment);
    // The wallet as it is built from a registry that records this genesis.
    const compiled = await build({ configFile: false, logLevel: 'silent',
      plugins: [{ name: 'registry-with-mainnet-genesis', enforce: 'pre', load(id) {
        if (!id.endsWith('/docs/lotus/network-profiles/v1.json')) return null;
        return JSON.stringify({ ...registry, profiles: { ...registry.profiles, [registry.signing_profiles.mainnet]:
          { ...row, genesis_rpc_hex: genesis, genesis_chronik_hex: reversed(genesis), caip2: `bip122:${genesis.slice(0, 32)}` } } });
      } }],
      build: { write: false, minify: false, lib: { entry: resolve('src/wallet-profile.js'), formats: ['es'], fileName: 'wallet-profile' },
        rollupOptions: { output: { inlineDynamicImports: true } } } });
    const chunks = (Array.isArray(compiled) ? compiled : [compiled]).flatMap(item => item.output ?? []).filter(item => item.type === 'chunk');
    assert.equal(chunks.length, 1);
    const artifact = 'data:text/javascript;base64,' + Buffer.from(chunks[0].code).toString('base64');

    const testnetCheckpoint = 'a8' + '4e'.repeat(29) + '0000';
    const testnetReport = () => hostedGatewayIdentity(profile, profileId,
      { genesis: profile.genesis_rpc_hex, indexProfile: profile.chronik_index_profile_id, checkpoint: testnetCheckpoint });
    const node = chronikNode();
    const clock = { now: 0 };
    const gateway = createLiveGateway({
      output: 'dist-live', hosted: true, networks: 'testnet,mainnet', testnetProfileId: profileId,
      paymentMarker: '<meta>', mainnet: gatewayNode(node, clock),
      readIdentity: async () => testnetReport(),
      fetchChronik: async () => new Response(''),
    });
    // The browser's requests go through the gateway to the nodes behind it.
    const requested = [];
    let override;
    define('fetch', async (url) => {
      requested.push(url);
      if (override?.[url]) return Response.json(override[url]);
      const answer = await request(gateway, url);
      return new Response(answer.text(), { status: answer.status, headers: { 'content-type': 'application/json' } });
    });
    let reloads = 0;
    define('location', { origin: walletOrigin, protocol: 'https:', reload() { reloads += 1; } });
    const storage = memoryStorage();
    define('localStorage', storage);
    let run = 0;
    const load = (setting = 'testnet,mainnet') => {
      define('document', { querySelector: selector => setting && selector === 'meta[name="vase-networks"]'
        ? { getAttribute: () => setting } : null });
      return import(artifact + '#' + run++);
    };
    const timers = [];
    const setTimer = (ask, delay) => { timers.push({ ask, delay }); return timers.length; };
    const watch = (wallet, opened) => wallet.watchNetworkOpening(item => opened.push(item.id), { setTimer, clearTimer() {} });
    const settled = () => new Promise(done => setImmediate(done));

    // Before mainnet starts: testnet in use, mainnet shown as waiting.
    storage.setItem(networkChoiceKey, 'testnet');
    const waiting = await load();
    assert.equal(waiting.network.id, 'testnet');
    assert.deepEqual(ids(waiting.networkChoices), ['testnet']);
    assert.deepEqual(ids(waiting.waitingNetworks()), ['mainnet']);
    assert.equal(waiting.networkChoiceVisible, true);
    assert.throws(() => waiting.chooseNetwork('mainnet'), /not available/);
    assert.equal((await waiting.walletCheckpoint()).hash, testnetCheckpoint);
    assert.equal(waiting.lastVerifiedCheckpoint(), testnetCheckpoint);

    // The open page asks, is told "not yet", and will ask again in half a minute.
    const opened = [];
    watch(waiting, opened);
    await settled();
    assert.deepEqual(opened, []);
    assert.deepEqual(timers.map(timer => timer.delay), [30_000]);
    assert.equal(storage.getItem(networksOpenedKey), null);

    // Block 1 is mined, and the wallet keeps waiting while it is fresh.
    const blockOne = '00000000' + 'c1'.repeat(28);
    node.mine(blockOne);
    node.grow(6);
    clock.now = 30_000;
    await timers.pop().ask();
    assert.deepEqual(opened, []);
    assert.deepEqual(timers.map(timer => timer.delay), [45_000]);
    // Buried. The next ask finds it: no deploy, no reload by anyone.
    node.grow(7);
    clock.now = 75_000;
    await timers.pop().ask();
    assert.deepEqual(opened, ['mainnet']);
    assert.deepEqual(ids(waiting.networkChoices), ['mainnet', 'testnet']);
    assert.deepEqual(waiting.waitingNetworks(), []);
    assert.equal(storedNetworkChoice(storage), 'mainnet', 'an earlier choice of testnet is replaced, once');
    assert.deepEqual(timers, [], 'nothing is waiting, so nothing asks again');
    // It verified mainnet without disturbing the network still in use.
    assert.equal(waiting.currentNetwork().id, 'testnet');
    assert.equal(waiting.verifiedChainProfile().genesis_rpc_hex, profile.genesis_rpc_hex);
    assert.equal(waiting.lastVerifiedCheckpoint(), testnetCheckpoint);

    // The page moves in place, as an unlocked wallet does.
    const mainnet = waiting.selectActiveNetwork('mainnet');
    assert.equal((await waiting.walletCheckpoint({ targetNetwork: mainnet })).hash, blockOne);
    const chain = waiting.verifiedChainProfile();
    assert.deepEqual([chain.rpc_network, chain.native_address_hrp, chain.genesis_rpc_hex, chain.block_1_rpc_hex, chain.signing_chain_id_hex],
      ['main', 'xpi', genesis, blockOne, row.signing_chain_id_hex]);
    assert.equal(waiting.networkEndpoint('chronik'), '/mainnet/api/v1/chronik');
    assert.equal(waiting.lastVerifiedCheckpoint(), blockOne);
    // Testnet's chain is still there, under testnet.
    assert.equal(waiting.verifiedChainProfile(waiting.networkChoices[1]).genesis_rpc_hex, profile.genesis_rpc_hex);
    assert.equal(waiting.networkEndpoint('chronik', waiting.networkChoices[1]), '/api/v1/chronik');

    // A page loaded from now on starts on mainnet and has nothing to wait for.
    requested.length = 0;
    const after = await load();
    assert.equal(after.network.id, 'mainnet');
    assert.equal(after.networkLabel, 'Lotus');
    watch(after, opened);
    await settled();
    assert.deepEqual(requested, []);
    assert.equal((await after.walletCheckpoint()).hash, blockOne);
    assert.deepEqual(requested, ['/mainnet/node-profile']);

    // The person switches back to testnet and stays there.
    after.chooseNetwork('testnet');
    assert.equal(reloads, 1);
    const back = await load();
    assert.equal(back.network.id, 'testnet');
    await watch(back, opened).ask();
    assert.equal(storedNetworkChoice(storage), 'testnet');
    assert.deepEqual(opened, ['mainnet']);
    assert.equal(back.lastVerifiedCheckpoint(), testnetCheckpoint, 'each network remembers its own checkpoint');

    // Another tab saw it open first: this one learns from the shared record, without asking the node.
    storage.removeItem(networksOpenedKey);
    const second = await load();
    assert.deepEqual(ids(second.waitingNetworks()), ['mainnet']);
    storage.setItem(networksOpenedKey, 'mainnet');
    requested.length = 0;
    const seen = [];
    const secondWatch = watch(second, seen);
    await secondWatch.ask();
    await secondWatch.ask();
    assert.deepEqual(seen, ['mainnet']);
    assert.deepEqual(requested, []);

    // Mainnet is only ever the chain with the registry's genesis and signing chain.
    const [target, testnet] = second.networkChoices;
    const good = (await request(gateway, '/mainnet/node-profile')).json();
    const otherGenesis = '00000000' + 'ee'.repeat(28);
    for (const report of [
      testnetReport(),
      { ...good, walletPayments: false },
      { ...good, rpcGenesis: otherGenesis, chain: { ...good.chain, genesis: otherGenesis },
        expectedIdentity: { ...good.expectedIdentity, genesisRpc: otherGenesis, genesisChronik: reversed(otherGenesis) } },
      { ...good, chain: { ...good.chain, chainid: '77'.repeat(32) },
        explorer: { ...good.explorer, binding: { ...good.explorer.binding, chain_id: '77'.repeat(32) } } },
      { ...good, checkpoint: { height: 1, hash: '00000000' + 'd2'.repeat(28) } },
    ]) {
      override = { '/mainnet/node-profile': report };
      await assert.rejects(second.walletCheckpoint({ targetNetwork: target }), /does not match/);
    }
    override = { '/mainnet/node-profile': good };
    assert.equal((await second.walletCheckpoint({ targetNetwork: target })).hash, blockOne);
    // And a mainnet node behind the testnet path is refused as testnet.
    override = { '/node-profile': good };
    await assert.rejects(second.walletCheckpoint({ targetNetwork: testnet }), /does not match/);
    override = undefined;

    // A deployment that leaves mainnet off offers none of this.
    const off = await load('testnet');
    assert.deepEqual(ids(off.networkChoices), ['testnet']);
    assert.deepEqual(off.waitingNetworks(), []);
    assert.equal(off.networkChoiceVisible, false);
    // The extension and the desktop app carry their own page: they wait for mainnet too.
    define('location', { origin: 'chrome-extension://' + 'a'.repeat(32), protocol: 'chrome-extension:', reload() {} });
    define('localStorage', memoryStorage());
    const extension = await load(null);
    assert.deepEqual(ids(extension.networkChoices), ['testnet']);
    assert.deepEqual(ids(extension.waitingNetworks()), ['mainnet']);
  } finally {
    for (const [key, value] of Object.entries(original)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    for (const [name, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name];
    }
  }
});
