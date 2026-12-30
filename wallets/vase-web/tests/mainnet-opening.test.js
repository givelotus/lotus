// Mainnet is offered before it starts and opens by itself: a wallet shows it
// as not open until its gateway's node answers on the registry's genesis,
// then makes it the stored choice once and offers a reload. No page changes
// network while it is open. Mainnet is pinned to its genesis block, so it is
// open before any block is mined and stays open when block 1 is replaced.
//
// The node is a stand-in for Chronik whose chain grows when the test says so.
// Everything above it is the real code: the gateway's second node, its
// routes, and one compiled wallet module.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { build } from 'vite';
import registry from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };
import {
  knownNetworks, networkChoiceKey, networksOpenedKey, offeredNetworks, openingRetryDelayMs, openNetworks,
  pendingNetworks, recordNetworkOpened, selectNetwork, storedNetworkChoice, storeNetworkChoice,
} from '../src/networks.js';
import { createHash } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { Readable } from 'node:stream';
import { chronikOrigin, mainnetNode } from '../scripts/chronik-node.mjs';
import { attachChronikWsProxy } from '../scripts/chronik-ws-proxy.mjs';
import { ChronikClient } from '@givelotus/chronik-client';
import { createLiveGateway, deploymentNetworkSetting } from '../scripts/live-server.mjs';
import { hostedGatewayIdentity } from './connect-fixture.js';
import { linkNetworkId, requestChainsHash } from '../src/link-network.js';
import { openNotice, startedFromOneTimeLink } from '../src/network-notice.js';
import { readdirSync, readFileSync } from 'node:fs';
import { DEFAULT_FOREIGN_ENDPOINTS, foreignEndpoint } from '../src/foreign-endpoints.js';
import { readOneTimeLinks } from '../src/entry-handoffs.js';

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
        node.statusReads = (node.statusReads ?? 0) + 1;
        if (node.down) throw new Error('unreachable');
        return { ready: true, serviceEpoch: 'epoch', generation: 3, binding, indexedAnchor: tip(), authoritativeAnchor: tip() };
      },
      async explorerBlockByHeight(height) {
        (node.heightsRead ??= []).push(height);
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
  return mainnetNode({ VASE_MAINNET_CHRONIK_ORIGIN: 'http://10.70.0.20:19445' },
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
  const incoming = Object.assign(Readable.from(method === 'POST' ? [Buffer.from('body')] : []),
    { method, url, headers: { host: 'wallet.lotus.net', 'sec-fetch-site': 'same-origin', ...headers } });
  await gateway(incoming, response, () => { passed = true; }, walletOrigin, null);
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

  // A person who chose testnet earlier is moved once. The choice is written
  // before the record of the opening, so a tab that hears of the opening
  // never finds it without the choice that goes with it.
  storage.setItem(networkChoiceKey, 'testnet');
  const writes = [];
  const setItem = storage.setItem;
  storage.setItem = (key, value) => { writes.push(key); setItem(key, value); };
  assert.equal(recordNetworkOpened(offered, 'mainnet', storage), true);
  assert.deepEqual(writes, [networkChoiceKey, networksOpenedKey]);
  storage.setItem = setItem;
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
  const env = { VASE_MAINNET_CHRONIK_ORIGIN: 'http://10.70.0.20:19445' };
  const options = { network: launched.mainnet, client: () => ({}) };
  assert.ok(mainnetNode(env, { ...options, networks: 'testnet,mainnet' }));
  assert.equal(mainnetNode(env, { ...options, networks: 'testnet' }), null);
  assert.equal(mainnetNode({}, { ...options, networks: 'testnet,mainnet' }), null);
  assert.equal(mainnetNode(env, { ...options, network: notRecorded.mainnet, networks: 'testnet,mainnet' }), null);
});

test('a wrong mainnet node setting is reported once and leaves mainnet not open; it never stops the gateway', async () => {
  const good = 'http://10.70.0.20:19445';
  assert.equal(chronikOrigin(good), good);
  assert.equal(chronikOrigin(good + '/'), good, 'one trailing slash is dropped');
  assert.equal(chronikOrigin('https://chronik.example'), 'https://chronik.example');
  const wrong = [good + '//', good + '/chronik', good + '/?a=1', good + '/#a', '10.70.0.20:19445', 'ws://10.70.0.20:19445',
    'http://user@10.70.0.20:19445', 'http://10.70.0.20:19445 ', 'not a url', 'http://'];
  for (const setting of wrong) assert.equal(chronikOrigin(setting), null, setting);

  const options = { network: launched.mainnet, networks: 'testnet,mainnet' };
  // The node the setting names is the node asked, with or without the slash.
  for (const setting of [good, good + '/']) {
    const origins = [];
    const node = mainnetNode({ VASE_MAINNET_CHRONIK_ORIGIN: setting }, { ...options, client: (origin) => { origins.push(origin); return {}; } });
    assert.equal(node.wsUpstreamUrl, good);
    await node.checkIdentity().catch(() => {});
    assert.deepEqual([...new Set(origins)], [good]);
  }
  for (const setting of wrong) {
    const logged = [];
    assert.equal(mainnetNode({ VASE_MAINNET_CHRONIK_ORIGIN: setting }, { ...options, client: () => ({}), log: line => logged.push(line) }), null, setting);
    assert.equal(logged.length, 1, setting);
    assert.match(logged[0], /VASE_MAINNET_CHRONIK_ORIGIN must be an origin such as http:\/\/10\.0\.0\.1:19445; it is ignored/);
  }
  // With no mainnet node the gateway serves testnet and answers "not open" for mainnet.
  const gateway = createLiveGateway({ output: 'dist-live', hosted: true, networks: 'testnet,mainnet', testnetProfileId: 'lotus-testnet',
    paymentMarker: '<meta>', readIdentity: async () => ({ network: 'test' }), fetchChronik: async () => new Response('test'),
    mainnet: mainnetNode({ VASE_MAINNET_CHRONIK_ORIGIN: good + '/chronik' }, { ...options, client: () => ({}), log() {} }) });
  assert.equal((await request(gateway, '/node-profile')).status, 200);
  assert.equal((await request(gateway, '/api/v1/chronik/status')).text(), 'test');
  assert.equal((await request(gateway, '/mainnet/node-profile')).status, 503);
});

test('the gateway reads mainnet from its own node: open at the genesis alone, and a replaced block 1 does not close it', async () => {
  const clock = { now: 0 };
  const node = chronikNode();
  const mainnet = gatewayNode(node, clock);
  // A node that does not answer is not open, and a failed read is remembered
  // briefly, so waiting wallets do not pile onto the node.
  node.down = true;
  await assert.rejects(mainnet.readIdentity(), /unreachable/);
  node.down = false;
  clock.now = 4_999;
  await assert.rejects(mainnet.readIdentity(), /not open yet/);
  clock.now = 5_000;
  // Only the genesis exists, and that is enough: the tip is height 0.
  const identity = await mainnet.readIdentity();
  assert.equal(identity.rpcBefore.blocks, 0);
  assert.equal(identity.rpcBefore.bestblockhash, genesis);
  assert.equal(identity.rpcGenesis, genesis);
  assert.deepEqual(identity.checkpoint, { height: 0, hash: genesis });
  assert.equal(identity.expectedCheckpoint, genesis);
  assert.equal(identity.nativeCheckpoints.length, 1);
  assert.deepEqual(identity.expectedIdentity, { genesisRpc: genesis, genesisChronik: reversed(genesis),
    indexProfile: '16' + '9e'.repeat(31), rpcGenesisByteOrder: 'reverse-native' });
  assert.deepEqual([identity.chain.network, identity.addressHrp, identity.chain.chainid], ['main', 'xpi', row.signing_chain_id_hex]);

  // A node on another chain is never served as mainnet, with or without blocks.
  const blockOne = '00000000' + 'c1'.repeat(28);
  for (const other of [chronikNode({ genesisRpc: '00000000' + 'ee'.repeat(28) }), chronikNode({ chainId: '77'.repeat(32) })]) {
    await assert.rejects(gatewayNode(other).checkIdentity(), /do not match/);
    other.mine(blockOne);
    other.grow(7);
    await assert.rejects(gatewayNode(other).checkIdentity(), /do not match/);
  }

  // Blocks arrive, and then a reorganisation replaces block 1 and everything
  // above it. Mainnet stays open on the same checkpoint throughout: block 1
  // is a block like any other.
  node.mine(blockOne);
  clock.now = 60_000;
  assert.deepEqual((await mainnet.readIdentity()).checkpoint, { height: 0, hash: genesis });
  node.grow(7);
  const replacement = '00000000' + 'd2'.repeat(28);
  node.replaceBlockOne(replacement);
  node.grow(20);
  clock.now = 120_000;
  const after = await mainnet.readIdentity();
  assert.equal(after.rpcBefore.blocks, 20);
  assert.deepEqual(after.checkpoint, { height: 0, hash: genesis });
  assert.deepEqual((await mainnet.checkIdentity()).checkpoint, { height: 0, hash: genesis });
  assert.equal(node.logged, undefined);
  // The gateway never asked its node for block 1.
  assert.deepEqual([...new Set(node.heightsRead)], [0]);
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
  node.down = true;
  const gateway = createLiveGateway({ ...options, mainnet: withChronik(gatewayNode(node, clock)) });

  // Not open yet, and testnet is unaffected. Nothing of mainnet is served:
  // not its profile, not an index read, not a branch query, not a broadcast.
  const post = { origin: walletOrigin, 'content-type': 'application/x-protobuf', 'content-length': '4' };
  const mainnetRoutes = [['GET', '/mainnet/node-profile'], ['GET', '/mainnet/api/v1/chronik/status'],
    ['GET', '/mainnet/api/v1/chronik/tx/' + 'ab'.repeat(32)],
    ['GET', '/mainnet/api/v1/chronik/explorer/blocks/by-height/1'],
    ['POST', '/mainnet/api/v1/chronik/branches/utxos', post], ['POST', '/mainnet/api/v1/chronik/branches/outputs', post],
    ['POST', '/mainnet/api/v1/chronik/broadcast-tx', post]];
  const allRefused = async (why) => {
    const before = asked.length;
    for (const [method, path, headers = {}] of mainnetRoutes) {
      const refused = await request(gateway, path, headers, method);
      assert.equal(refused.status, 503, `${why}: ${method} ${path}`);
      assert.deepEqual(refused.json(), { error: 'Lotus mainnet is not open yet.' });
    }
    assert.deepEqual(asked.slice(before), [], why + ': no index is reached');
  };
  await allRefused('the mainnet node does not answer');
  const testnet = await request(gateway, '/node-profile');
  assert.equal(testnet.status, 200);
  assert.deepEqual(testnet.json(), { network: 'test', walletPayments: true, miningPoolUrl: 'https://testnet.lotus.net' });

  // The node answers with only its genesis, tip height 0, and the same
  // gateway serves mainnet, with no restart, no new setting and no block 1.
  node.down = false;
  clock.now = 60_000;
  const open = await request(gateway, '/mainnet/node-profile');
  assert.equal(open.status, 200);
  assert.equal(open.json().walletPayments, true);
  assert.equal(open.json().rpcBefore.blocks, 0);
  assert.deepEqual(open.json().checkpoint, { height: 0, hash: genesis });
  assert.equal(open.json().miningPoolUrl, 'https://mainnet.lotus.net');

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

  // "Is mainnet open" is answered from the node once and reused for five
  // seconds: these reads did not ask the node again.
  const asksOfNode = () => node.statusReads;
  const reads = asksOfNode();
  clock.now = 64_999;
  assert.equal((await request(gateway, '/mainnet/node-profile')).status, 200);
  assert.equal((await request(gateway, '/mainnet/api/v1/chronik/status')).text(), 'main');
  assert.equal(asksOfNode(), reads, 'reused');
  // A broadcast is different: it is checked against the node every time.
  asked.length = 0;
  const sent = await request(gateway, '/mainnet/api/v1/chronik/broadcast-tx', post, 'POST');
  assert.equal(sent.text(), 'main');
  assert.deepEqual(asked, ['mainnet /broadcast-tx']);
  assert.ok(asksOfNode() > reads, 'the broadcast asked the node');

  // Block 1 is mined, buried and then replaced by a reorganisation. Mainnet
  // stays open and its checkpoint is still the genesis.
  node.mine('00000000' + 'c1'.repeat(28));
  node.grow(7);
  clock.now = 70_000;
  assert.equal((await request(gateway, '/mainnet/node-profile')).json().rpcBefore.blocks, 7);
  node.replaceBlockOne('00000000' + 'd2'.repeat(28));
  clock.now = 80_000;
  const reorganised = await request(gateway, '/mainnet/node-profile');
  assert.equal(reorganised.status, 200);
  assert.deepEqual(reorganised.json().checkpoint, { height: 0, hash: genesis });
  assert.equal((await request(gateway, '/mainnet/api/v1/chronik/broadcast-tx', post, 'POST')).text(), 'main');

  // The node stops answering. Within the five seconds a read is still
  // answered from what was known, and a broadcast is already refused, as
  // "not open", without reaching the index.
  node.down = true;
  asked.length = 0;
  assert.equal((await request(gateway, '/mainnet/api/v1/chronik/status')).text(), 'main');
  const refusedBroadcast = await request(gateway, '/mainnet/api/v1/chronik/broadcast-tx', post, 'POST');
  assert.equal(refusedBroadcast.status, 503);
  assert.deepEqual(refusedBroadcast.json(), { error: 'Lotus mainnet is not open yet.' });
  assert.deepEqual(asked, ['mainnet /status']);
  // After them: 503 again on every route.
  clock.now = 90_000;
  await allRefused('the mainnet node stopped answering');
  assert.equal((await request(gateway, '/node-profile')).status, 200);
  assert.equal((await request(gateway, '/api/v1/chronik/status')).text(), 'test');

  // A deployment without a mainnet node answers the same way as one whose node does not answer.
  const without = createLiveGateway(options);
  asked.length = 0;
  for (const path of ['/mainnet/node-profile', '/mainnet/api/v1/chronik/status']) {
    const refused = await request(without, path);
    assert.equal(refused.status, 503);
    assert.equal(refused.passed, false);
  }
  assert.deepEqual(asked, [], 'and reaches no node');
  assert.equal((await request(without, '/node-profile')).status, 200);
});

test('the gateway serves the asset events and raw transactions that prove the transfer rules of a token', async () => {
  const asked = [];
  const gateway = createLiveGateway({ output: 'dist-live', hosted: true, networks: 'testnet', testnetProfileId: 'lotus-testnet',
    paymentMarker: '<meta>', readIdentity: async () => ({ network: 'test' }),
    fetchChronik: async path => { asked.push(path); return new Response('events'); } });
  const statuses = [];
  const client = new ChronikClient({ baseUrl: 'http://chronik.test', fetch: async url => {
    const { pathname, search } = new URL(String(url));
    statuses.push((await request(gateway, '/api/v1/chronik' + pathname + search)).status);
    throw new Error('The answer is not needed.');
  } });
  for (const page of [{ pageSize: 100 }, { pageSize: 100, snapshotToken: 'aZ_-9', cursor: 'ab'.repeat(174) }]) {
    await assert.rejects(client.explorerAssetEvents('ab'.repeat(32), page));
  }
  assert.deepEqual([...new Set(statuses)], [200], 'the wallet cannot read the mint of a token');
  await assert.rejects(client.rawTx('ab'.repeat(32)));
  assert.equal(statuses.at(-1), 200, 'the wallet cannot read an upgrade of a token');
  assert.match(asked.at(-2), /cursor=(?:ab){174}/);
  // Anybody can mint to more outputs than one page holds.
  for (const cursor of [undefined, 'ab'.repeat(174)]) {
    await assert.rejects(client.explorerTxOutputs('ab'.repeat(32), { snapshotToken: 'aZ_-9', pageSize: 100, cursor }));
    assert.equal(statuses.at(-1), 200, 'the wallet cannot read all outputs of a mint');
  }
  for (const path of [asked[0] + '&other=1', asked.at(-1) + '&other=1', asked[0].replace('/events', '/../x'), asked[0] + '/x', '/raw-tx/ab', `/raw-tx/${'ab'.repeat(32)}/x`]) {
    assert.equal((await request(gateway, '/api/v1/chronik' + path)).status, 404, path);
  }
});

test('the gateway serves every request that the wallet makes to its node', async () => {
  const id = 'ab'.repeat(32);
  const page = { snapshotToken: 'aZ_-9', pageSize: 100 };
  const calls = {
    status: [], block: [7], tx: [id], rawTx: [id], output: [id, 1], broadcastTx: [new Uint8Array(10)],
    branchUtxos: [{ anyBranch: [id], pageSize: 100 }], branchOutputs: [{ anyBranch: [id], pageSize: 100 }],
    explorerBlockByHeight: [7], explorerTxById: [id, page], explorerTxOutputs: [id, page], explorerAsset: [id], explorerAssetEvents: [id, page],
  };
  const src = new URL('../src/', import.meta.url);
  const code = readdirSync(src, { recursive: true }).filter(name => /\.(?:js|ts|vue)$/.test(name)).map(name => readFileSync(new URL(name, src), 'utf8')).join('\n');
  const used = new Set([...code.matchAll(/\bchronik\??\.([a-zA-Z]+)(?=\??\.?\(|\??\.bind\()/g)].map(match => match[1]));
  used.delete('coreHashFromDigest'); // makes no request
  const gateway = createLiveGateway({ output: 'dist-live', readIdentity: async () => ({}), fetchChronik: async () => new Response('served') });
  const refused = [];
  for (const method of used) {
    assert.ok(calls[method], `add an example call of chronik.${method} to this test`);
    const client = new ChronikClient({ baseUrl: 'http://chronik.test', fetch: async (url, init = {}) => {
      const { pathname, search } = new URL(String(url));
      const headers = { ...Object.fromEntries(new Headers(init.headers)), origin: walletOrigin, 'content-length': '4' };
      const answer = await request(gateway, '/api/v1/chronik' + pathname + search, headers, init.method);
      if (answer.status !== 200) refused.push(`${method}: ${pathname} ${answer.status}`);
      throw new Error('The answer is not needed.');
    } });
    await assert.rejects(client[method](...calls[method]));
  }
  assert.ok(used.has('output') && used.has('broadcastTx'), 'the calls in the code were found');
  assert.deepEqual([...new Set(refused)], [], 'the wallet asks for something that its own gateway refuses');
});

test('the page may ask every server that a swap needs, and no others', async () => {
  const connectSrc = async options => (await request(createLiveGateway({ output: 'dist-live', readIdentity: async () => ({}), fetchChronik: async () => new Response(''), ...options }), '/readyz'))
    .headers['content-security-policy'].match(/connect-src ([^;]+)/)[1].split(' ');
  const hosted = { hosted: true, testnetProfileId: 'lotus-testnet', paymentMarker: '<meta>' };
  const live = await connectSrc({ ...hosted, networks: 'testnet,mainnet' });
  for (const network of ['testnet', 'mainnet']) {
    for (const chain of Object.keys(DEFAULT_FOREIGN_ENDPOINTS)) {
      const { origin } = new URL(foreignEndpoint({}, chain, network));
      assert.ok(live.includes(origin), `the page of Vase may not ask ${origin}, so a swap with ${chain} on ${network} can never be claimed or refunded`);
    }
  }
  assert.ok(live.every(source => source === "'self'" || /^(?:https|wss):\/\/[a-z0-9.-]+\.[a-z]+(?:\/|$)/.test(source)), 'only exact servers');
  assert.ok(!(await connectSrc({ ...hosted, networks: 'testnet' })).includes(new URL(DEFAULT_FOREIGN_ENDPOINTS.dogecoin.mainnet).origin));
  // The servers that the deployment sets, in either form, take the place of ours. A mistake there does not stop the wallet.
  const own = await connectSrc({ ...hosted, networks: 'testnet', foreignEndpoints: { bitcoin: 'https://btc.example/api', dogecoin: { testnet: 'https://doge.example' }, ecash: 'no address' } });
  assert.ok(own.includes('https://btc.example') && own.includes('https://doge.example') && !own.includes('https://mempool.space'));
  // The status page of a testnet preview has no wallet.
  assert.ok(!(await connectSrc({ ...hosted, paymentMarker: null })).some(source => source.includes('mempool')));
});

test('one built wallet waits on testnet, opens mainnet by itself when its node answers, and never mixes the two', async () => {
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
      resolve: { alias: { '#frank-lotus-wallet': resolve('src/lotus-wallet') } },
      plugins: [{ name: 'registry-with-mainnet-genesis', enforce: 'pre', load(id) {
        if (!id.endsWith('/docs/lotus/network-profiles/v1.json')) return null;
        return JSON.stringify({ ...registry, profiles: { ...registry.profiles, [registry.signing_profiles.mainnet]:
          { ...row, genesis_rpc_hex: genesis, genesis_chronik_hex: reversed(genesis), caip2: `bip122:${genesis.slice(0, 32)}` } } });
      } }],
      build: { write: false, minify: false, lib: { entry: resolve('tests/page-fixture.js'), formats: ['es'], fileName: 'page' },
        rollupOptions: { output: { inlineDynamicImports: true } } } });
    const chunks = (Array.isArray(compiled) ? compiled : [compiled]).flatMap(item => item.output ?? []).filter(item => item.type === 'chunk');
    assert.equal(chunks.length, 1);
    const artifact = 'data:text/javascript;base64,' + Buffer.from(chunks[0].code).toString('base64');

    const testnetCheckpoint = 'a8' + '4e'.repeat(29) + '0000';
    const testnetReport = () => hostedGatewayIdentity(profile, profileId,
      { genesis: profile.genesis_rpc_hex, indexProfile: profile.chronik_index_profile_id, checkpoint: testnetCheckpoint });
    const node = chronikNode();
    node.down = true;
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
    const at = (pathname = '/', search = '', hash = '') => define('location',
      { origin: walletOrigin, protocol: 'https:', pathname, search, hash, reload() { reloads += 1; } });
    at();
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

    // The mainnet node still does not answer, so the wallet keeps waiting.
    clock.now = 30_000;
    await timers.pop().ask();
    assert.deepEqual(opened, []);
    assert.deepEqual(timers.map(timer => timer.delay), [45_000]);
    // The node answers with only its genesis: no block has been mined. The
    // next ask finds mainnet open: no deploy, no reload by anyone.
    node.down = false;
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

    // The open page is not moved and not reloaded. It shows, reads and signs
    // for the network it loaded on, and has no way to change that in place.
    assert.equal(reloads, 0);
    assert.equal(waiting.selectActiveNetwork, undefined);
    const shownAndSigned = wallet => [wallet.networkName, wallet.currentNetwork().name, wallet.verifiedChainProfile().rpc_network,
      wallet.verifiedChainProfile().native_address_hrp, wallet.networkEndpoint('chronik')];
    assert.deepEqual(shownAndSigned(waiting), ['Lotus testnet', 'Lotus testnet', 'test', 'txpi', '/api/v1/chronik']);
    assert.equal(waiting.networkLabel, 'Lotus testnet · Test funds only');
    // It offers a reload, because the next load opens on mainnet.
    const [mainnet] = waiting.networkChoices;
    assert.equal(waiting.networkToReloadFor(mainnet), mainnet);
    // A page that began from a one-time link is not offered one: a reload would lose the link.
    assert.equal(waiting.networkToReloadFor(mainnet, { oneTimeLink: true }), null);
    assert.equal(waiting.networkToReloadFor(waiting.networkChoices[1]), null);
    // The chain every feature of this page is given is still testnet's.
    const keyhash = new Uint8Array(32).fill(7);
    const address = wallet => wallet.encodeLotusKeyhashAddress(wallet.paymentChain, keyhash);
    assert.deepEqual([waiting.paymentChain.network, waiting.paymentChain.address.hrp, waiting.paymentChain.chainId],
      ['testnet', 'txpi', profile.signing_chain_id_hex]);
    assert.match(address(waiting), /^txpi1/);
    // A site request for mainnet is not answered from this page, although
    // mainnet is open now: exactly as before mainnet existed.
    const mainnetCaip2 = `bip122:${genesis.slice(0, 32)}`;
    assert.deepEqual(waiting.availableRoutingProfiles().map(item => item.networkId), ['testnet']);
    for (const named of [{ caip2: mainnetCaip2 }, { network: 'mainnet' }, { chainId: row.signing_chain_id_hex },
      { address: 'xpi1' + 'q'.repeat(40) }]) {
      await assert.rejects(waiting.resolveTargetNetworkForRequest(named), /Unsupported network/, JSON.stringify(named));
    }
    assert.equal(await waiting.resolveTargetNetworkForRequest({ requestedChains: [mainnetCaip2] }), null, 'no chain it serves is named');
    assert.equal((await waiting.resolveTargetNetworkForRequest({ network: 'testnet' })).targetNetwork, waiting.network);
    assert.equal((await waiting.resolveTargetNetworkForRequest({ requestedChains: [mainnetCaip2, profile.caip2] })).targetNetwork, waiting.network);

    // The person would rather stay: choosing the network the page is on
    // stores that choice, reloads nothing and ends the offer.
    waiting.chooseNetwork('testnet');
    assert.equal(reloads, 0);
    assert.equal(storedNetworkChoice(storage), 'testnet');
    assert.equal(waiting.networkToReloadFor(mainnet), null);
    // (The rest of this story follows the person who did not.)
    storage.setItem(networkChoiceKey, 'mainnet');

    // A page loaded from now on starts on mainnet and has nothing to wait for.
    requested.length = 0;
    const after = await load();
    assert.equal(after.network.id, 'mainnet');
    assert.equal(after.networkLabel, 'Lotus');
    watch(after, opened);
    await settled();
    assert.deepEqual(requested, []);
    clock.now = 80_000;
    // The wallet is pinned to the genesis block, at height 0.
    assert.deepEqual(await after.walletCheckpoint(), { height: 0, hash: genesis });
    assert.deepEqual(requested, ['/mainnet/node-profile']);
    const chain = after.verifiedChainProfile();
    assert.deepEqual([chain.rpc_network, chain.native_address_hrp, chain.genesis_rpc_hex, chain.signing_chain_id_hex],
      ['main', 'xpi', genesis, row.signing_chain_id_hex]);
    assert.equal('block_1_rpc_hex' in chain, false, 'mainnet records no block 1');
    assert.deepEqual(shownAndSigned(after), ['Lotus', 'Lotus', 'main', 'xpi', '/mainnet/api/v1/chronik']);
    assert.equal(after.lastVerifiedCheckpoint(), genesis);
    // Block 1 arrives and is later replaced: the wallet's checkpoint, and so
    // everything it files under it, does not move.
    const blockOne = '00000000' + 'c1'.repeat(28);
    node.mine(blockOne);
    node.grow(7);
    clock.now = 90_000;
    assert.deepEqual(await after.walletCheckpoint(), { height: 0, hash: genesis });
    node.replaceBlockOne('00000000' + 'd2'.repeat(28));
    clock.now = 100_000;
    assert.deepEqual(await after.walletCheckpoint(), { height: 0, hash: genesis });
    assert.equal(after.lastVerifiedCheckpoint(), genesis);
    assert.equal(after.networkToReloadFor(after.networkChoices[0]), null, 'already on it');
    // On a mainnet page the one chain is mainnet's: prefix, signing chain,
    // genesis and CAIP-2. Rain, gifts, handles, coupons and the recipient
    // field are all given this object.
    assert.deepEqual([after.paymentChain.network, after.paymentChain.address.hrp, after.paymentChain.chainId,
      after.paymentChain.genesisHash, after.paymentChain.caip2, after.paymentChain.protocolId],
    ['mainnet', 'xpi', row.signing_chain_id_hex, reversed(genesis), mainnetCaip2, registry.signing_profiles.mainnet]);
    assert.match(address(after), /^xpi1/);
    assert.equal(after.parseLiveRecipient(address(after), after.paymentChain), address(after));
    assert.throws(() => after.parseLiveRecipient(address(waiting), after.paymentChain), /valid Lotus mainnet address/);
    assert.throws(() => waiting.parseLiveRecipient(address(after), waiting.paymentChain), /valid Lotus testnet address/);
    // And a testnet request is not answered from a mainnet page.
    assert.deepEqual(after.availableRoutingProfiles().map(item => [item.networkId, item.caip2, item.chainId, item.addressPrefix]),
      [['mainnet', mainnetCaip2, row.signing_chain_id_hex, 'xpi']]);
    await assert.rejects(after.resolveTargetNetworkForRequest({ caip2: profile.caip2 }), /Unsupported network/);
    await assert.rejects(after.resolveTargetNetworkForRequest({ address: address(waiting) }), /Unsupported network/);
    assert.equal((await after.resolveTargetNetworkForRequest({ caip2: mainnetCaip2, address: address(after) })).targetNetwork, after.network);
    // A browser that will not store the choice: nothing is reloaded.
    const setItem = storage.setItem;
    storage.setItem = () => { throw new Error('denied'); };
    assert.throws(() => after.chooseNetwork('testnet'), /did not let Vase save the network choice/);
    storage.setItem = setItem;
    assert.equal(reloads, 0);
    assert.equal(storedNetworkChoice(storage), 'mainnet');

    // With several gateways behind one address, the first to answer after a
    // reload may not have seen mainnet open. The page asks again a few times.
    const lagging = [true, true];
    const waits = [];
    const viaLagging = options => (lagging.shift() ? Promise.reject(new Error('Vase could not verify the network.')) : after.walletCheckpoint(options));
    assert.equal((await after.walletCheckpointWithRetry({ check: viaLagging, sleep: async ms => { waits.push(ms); } })).hash, genesis);
    assert.deepEqual(waits, [500, 1_500]);
    // A gateway that keeps saying no is given up on after four asks, with no loop.
    let asks = 0;
    await assert.rejects(after.walletCheckpointWithRetry({ check: async () => { asks += 1; throw new Error('not open'); },
      sleep: async ms => { waits.push(ms); } }), /not open/);
    assert.equal(asks, 4);
    assert.deepEqual(waits.slice(2), [500, 1_500, 3_000]);

    // The person switches back to testnet and stays there.
    after.chooseNetwork('testnet');
    assert.equal(reloads, 1);
    const back = await load();
    assert.equal(back.network.id, 'testnet');
    await watch(back, opened).ask();
    assert.equal(storedNetworkChoice(storage), 'testnet');
    assert.deepEqual(opened, ['mainnet']);
    assert.equal(back.networkToReloadFor(back.networkChoices[0]), null, 'testnet was chosen after the move: no reload is offered');
    assert.equal((await back.walletCheckpoint()).hash, testnetCheckpoint);
    assert.deepEqual(shownAndSigned(back), ['Lotus testnet', 'Lotus testnet', 'test', 'txpi', '/api/v1/chronik']);
    assert.equal(back.lastVerifiedCheckpoint(), testnetCheckpoint, 'each network remembers its own checkpoint');
    assert.equal(reloads, 1, 'the only reload was the one the person asked for');

    // A page that began from a one-time link that names no network (a
    // pairing) while mainnet opens: the choice is recorded for the next load,
    // no reload is offered, and this load is left as it is.
    storage.removeItem(networksOpenedKey);
    storage.setItem(networkChoiceKey, 'testnet');
    at('/pair', '?s=abc');
    const linked = await load();
    const offer = openNotice({ oneTimeLink: startedFromOneTimeLink({ pairEntry: { request: {} } }), reloadFor: linked.networkToReloadFor });
    watch(linked, []);
    await settled();
    offer.add(linked.networkChoices[0]);
    assert.equal(storedNetworkChoice(storage), 'mainnet');
    assert.equal(offer.current(), null);
    assert.equal(linked.currentNetwork().id, 'testnet');
    assert.equal(linked.linkWaitsFor, null);
    assert.equal(reloads, 1);

    // A one-time link that names a network is handled by a page on that
    // network. A payment link to a mainnet address, opened in a browser whose
    // choice is testnet, loads on mainnet when mainnet is open here.
    storage.setItem(networkChoiceKey, 'testnet');
    at('/send', '?to=' + address(after) + '&amount=5');
    const paying = await load();
    assert.equal(paying.network.id, 'mainnet');
    assert.equal(paying.paymentChain.address.hrp, 'xpi');
    assert.equal(paying.linkWaitsFor, null);
    assert.equal(storedNetworkChoice(storage), 'testnet', 'the link does not change the choice');
    // And a testnet link in a browser whose choice is mainnet loads on testnet.
    storage.setItem(networkChoiceKey, 'mainnet');
    at('/send', '?to=' + address(waiting));
    assert.equal((await load()).network.id, 'testnet');
    // Before mainnet is open in this browser the page cannot load on it. It
    // loads where it would have, says which network the link waits for, and
    // leaves the link in the address.
    storage.removeItem(networksOpenedKey);
    storage.setItem(networkChoiceKey, 'testnet');
    at('/send', '?to=' + address(after) + '&amount=5');
    const early = await load();
    assert.equal(early.network.id, 'testnet');
    assert.equal(early.linkWaitsFor?.id, 'mainnet');
    const stripped = [];
    const history = { replaceState: (...args) => stripped.push(args) };
    assert.deepEqual(readOneTimeLinks(globalThis.location, history, { waitsFor: early.linkWaitsFor, returnOrigins: new Set() }), {});
    assert.deepEqual(stripped, [], 'nothing is stripped');
    // The page keeps asking. Once mainnet is confirmed open the same address,
    // loaded again, is a mainnet page, and there the link is read and stripped.
    const earlyOpened = [];
    watch(early, earlyOpened);
    await settled();
    assert.deepEqual(earlyOpened, ['mainnet']);
    assert.equal(reloads, 1, 'still nothing reloads by itself');
    const arrived = await load();
    assert.equal(arrived.network.id, 'mainnet');
    assert.equal(arrived.linkWaitsFor, null);
    const read = readOneTimeLinks({ ...globalThis.location, href: walletOrigin + '/send?to=' + address(after) + '&amount=5', hostname: 'wallet.lotus.net' },
      history, { waitsFor: arrived.linkWaitsFor, returnOrigins: new Set() });
    assert.equal(read.paymentEntry.request?.recipient ?? read.paymentEntry.request?.to, address(after), JSON.stringify(read.paymentEntry));
    assert.deepEqual(stripped, [[null, '', '/send']]);
    // A deployment that does not offer mainnet treats the link as it always did.
    assert.equal((await load('testnet')).linkWaitsFor, null);
    at();
    storage.setItem(networkChoiceKey, 'testnet');

    // Another tab records the opening while this page is still asking its own
    // gateway, which says no: what was stored in the meantime is read when the
    // ask finishes, so it is not missed.
    storage.removeItem(networksOpenedKey);
    const racing = await load();
    let fail;
    const heard = [];
    const racingWatch = racing.watchNetworkOpening(item => heard.push(item.id),
      { check: () => new Promise((yes, no) => { fail = no; }), setTimer, clearTimer() {} });
    await settled();
    storage.setItem(networkChoiceKey, 'mainnet');
    await racingWatch.ask();
    storage.setItem(networksOpenedKey, 'mainnet');
    await racingWatch.ask();
    assert.deepEqual(heard, []);
    fail(new Error('not yet'));
    await settled();
    assert.deepEqual(heard, ['mainnet']);
    assert.equal(racing.networkToReloadFor(racing.networkChoices[0])?.id, 'mainnet');
    timers.length = 0;
    storage.setItem(networkChoiceKey, 'testnet');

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
      // The checkpoint is the genesis at height 0 and nothing else: not a
      // block 1, and not another block offered as the genesis.
      { ...good, checkpoint: { height: 1, hash: '00000000' + 'd2'.repeat(28) } },
      { ...good, checkpoint: { height: 1, hash: '00000000' + 'd2'.repeat(28) }, expectedCheckpoint: '00000000' + 'd2'.repeat(28) },
      { ...good, checkpoint: { height: 1, hash: genesis } },
      { ...good, checkpoint: { height: 0, hash: '00000000' + 'd2'.repeat(28) }, expectedCheckpoint: '00000000' + 'd2'.repeat(28) },
    ]) {
      override = { '/mainnet/node-profile': report };
      await assert.rejects(second.walletCheckpoint({ targetNetwork: target }), /does not match/);
    }
    override = { '/mainnet/node-profile': good };
    assert.deepEqual(await second.walletCheckpoint({ targetNetwork: target }), { height: 0, hash: genesis });
    // And a mainnet node behind the testnet path is refused as testnet.
    override = { '/node-profile': good };
    await assert.rejects(second.walletCheckpoint({ targetNetwork: testnet }), /does not match/);
    override = undefined;

    // A site request names its chains in the address of the page that answers
    // it, and that page loads on the first of them this browser can use. A
    // sign-in for testnet, in a browser whose choice is mainnet, is answered
    // by a testnet page with a testnet address.
    storage.setItem(networkChoiceKey, 'mainnet');
    const origin = '#origin=https%3A%2F%2Flotus.net';
    const signIn = async (chains, { pathname = '/connect', search = '' } = {}) => {
      at(pathname, search, origin + (chains ? '&chains=' + chains.map(encodeURIComponent).join(',') : ''));
      const page = await load();
      // The address a wallet opened on this page gives: its chain's encoding of the wallet's key.
      return { page, address: address(page) };
    };
    const onTestnet = await signIn([profile.caip2]);
    assert.equal(onTestnet.page.network.id, 'testnet');
    assert.match(onTestnet.address, /^txpi1/);
    onTestnet.page.refuseSignInForAnotherNetwork([profile.caip2]);
    assert.equal(onTestnet.page.linkWaitsFor, null);
    // One for mainnet, in a browser whose choice is testnet, by a mainnet page.
    storage.setItem(networkChoiceKey, 'testnet');
    const onMainnet = await signIn([mainnetCaip2]);
    assert.equal(onMainnet.page.network.id, 'mainnet');
    assert.match(onMainnet.address, /^xpi1/);
    onMainnet.page.refuseSignInForAnotherNetwork([mainnetCaip2]);
    assert.equal(storedNetworkChoice(storage), 'testnet', 'a request never changes the choice');
    // The site's order decides between two this browser can use.
    assert.equal((await signIn([mainnetCaip2, profile.caip2])).page.network.id, 'mainnet');
    assert.equal((await signIn([profile.caip2, mainnetCaip2])).page.network.id, 'testnet');
    assert.equal((await signIn(['eip155:1', mainnetCaip2])).page.network.id, 'mainnet');
    // Only a request page reads them.
    assert.equal((await signIn([mainnetCaip2], { pathname: '/' })).page.network.id, 'testnet');
    assert.equal((await signIn([mainnetCaip2], { pathname: '/', search: '?extMode=approval' })).page.network.id, 'testnet');
    // A site with the earlier connect code names no chain in the address: the
    // page loads on the stored choice. Where that is the network asked for,
    // nothing has changed; where it is not, the site is told so at once.
    const sameAsBefore = await signIn();
    assert.equal(sameAsBefore.page.network.id, 'testnet');
    sameAsBefore.page.refuseSignInForAnotherNetwork([profile.caip2]);
    storage.setItem(networkChoiceKey, 'mainnet');
    const refused = await signIn();
    assert.equal(refused.page.network.id, 'mainnet');
    assert.throws(() => refused.page.refuseSignInForAnotherNetwork([profile.caip2]), { code: 'invalid_request',
      message: 'Unsupported network: this site asks for Lotus testnet, and this wallet is on Lotus mainnet.' });
    // A sign-in that asks for no address, or for chains that are not Lotus, is as before.
    refused.page.refuseSignInForAnotherNetwork(undefined);
    refused.page.refuseSignInForAnotherNetwork(['eip155:1']);
    assert.equal(storedNetworkChoice(storage), 'mainnet');
    // Mainnet asked for where it is not open yet: the page stays on testnet and refuses.
    storage.removeItem(networksOpenedKey);
    storage.setItem(networkChoiceKey, 'testnet');
    const tooEarly = await signIn([mainnetCaip2]);
    assert.equal(tooEarly.page.network.id, 'testnet');
    assert.equal(tooEarly.page.linkWaitsFor, null);
    assert.throws(() => tooEarly.page.refuseSignInForAnotherNetwork([mainnetCaip2]), /asks for Lotus mainnet, and this wallet is on Lotus testnet/);
    assert.equal(storedNetworkChoice(storage), 'testnet');
    assert.equal(storage.getItem(networksOpenedKey), null);
    storage.setItem(networksOpenedKey, 'mainnet');
    at();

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
    // Its request pages are told the chains the same way, by the extension itself.
    const extensionPage = (hash, choice) => {
      const own = memoryStorage();
      own.setItem(networkChoiceKey, choice);
      own.setItem(networksOpenedKey, 'mainnet');
      define('localStorage', own);
      define('location', { origin: 'chrome-extension://' + 'a'.repeat(32), protocol: 'chrome-extension:', pathname: '/index.html',
        search: '?extMode=approval', hash, reload() {} });
      return load(null).then(page => [page.network.id, storedNetworkChoice(own)]);
    };
    const signInRequest = { method: 'wallet_authenticate', requestedChains: [profile.caip2] };
    assert.deepEqual(await extensionPage(requestChainsHash(signInRequest), 'mainnet'), ['testnet', 'mainnet']);
    assert.deepEqual(await extensionPage(requestChainsHash({ ...signInRequest, requestedChains: [mainnetCaip2] }), 'testnet'), ['mainnet', 'testnet']);
    assert.deepEqual(await extensionPage(requestChainsHash({ method: 'wallet_disconnect' }), 'mainnet'), ['mainnet', 'mainnet']);
    // Every other request names one chain: by CAIP-2, signing chain, network name or address.
    for (const request of [{ caip2: mainnetCaip2 }, { intent: { chainId: row.signing_chain_id_hex } },
      { params: { network: 'mainnet' } }, { params: { address: 'xpi1' + 'q'.repeat(40) } }, { intent: { recipient: 'xpi1' + 'q'.repeat(40) } }]) {
      assert.deepEqual(await extensionPage(requestChainsHash(request), 'testnet'), ['mainnet', 'testnet'], JSON.stringify(request));
    }
    assert.equal(requestChainsHash({ params: { message: 'hello' } }), '');
  } finally {
    for (const [key, value] of Object.entries(original)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    for (const [name, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name];
    }
  }
});

test('a link names its network by address, chain or name, and only when it names one', () => {
  const caip2 = { mainnet: 'bip122:' + 'ab'.repeat(16), testnet: 'bip122:' + 'cd'.repeat(16) };
  const of = (pathname, search = '', hash = '') => linkNetworkId({ pathname, search, hash }, caip2);
  assert.equal(of('/send', '?to=xpi1qqqq&amount=5'), 'mainnet');
  assert.equal(of('/send', '?address=txpi1qqqq'), 'testnet');
  assert.equal(of('/send', '?to=rxpi1qqqq'), 'regtest');
  assert.equal(of('/send', '?to=someone@example.com'), null);
  assert.equal(of('/send', '?to=someone@example.com&chainId=' + row.signing_chain_id_hex), 'mainnet');
  assert.equal(of('/send', '?to=txpi1qqqq&chainId=' + row.signing_chain_id_hex), null, 'two networks named: neither');
  assert.equal(of('/auth', '?chainId=' + caip2.mainnet), 'mainnet');
  assert.equal(of('/auth', '?requestedChains=eip155:1,' + caip2.testnet + ',' + caip2.mainnet), 'testnet', 'the first the wallet knows');
  assert.equal(of('/auth', '?requestedChains=eip155:1'), null);
  assert.equal(of('/c', '', '#v=1&n=mainnet&k=abc'), 'mainnet');
  assert.equal(of('/claim', '', '#v=1&n=testnet'), 'testnet');
  assert.equal(of('/c/abcdef12', '', '#secret'), null, 'a short gift link keeps its network in the sealed envelope');
  assert.equal(of('/pair', '?s=abc'), null);
  assert.equal(of('/', '?to=xpi1qqqq'), null, 'only a link path is read');
  assert.equal(linkNetworkId(undefined), null);
});

test('reading the one-time link strips it, except while it waits for its network', () => {
  const location = { pathname: '/auth', search: '?v=1&nonce=abc', href: 'https://wallet.lotus.net/auth?v=1&nonce=abc', hostname: 'wallet.lotus.net' };
  const stripped = [];
  const history = { replaceState: (...args) => stripped.push(args[2]) };
  assert.deepEqual(readOneTimeLinks(location, history, { waitsFor: knownNetworks.mainnet }), {});
  assert.deepEqual(stripped, []);
  assert.deepEqual(Object.keys(readOneTimeLinks(location, history, {})), ['authEntry']);
  assert.deepEqual(stripped, ['/auth']);
  const claim = { consume: (at, past) => { past.replaceState(null, '', '/c'); return { network: 'testnet' }; }, redact: text => text };
  assert.deepEqual(readOneTimeLinks({ pathname: '/c', hash: '#v=1' }, history, { claim }), { claimEntry: { parsed: { network: 'testnet' } } });
  assert.deepEqual(readOneTimeLinks({ pathname: '/c', hash: '#v=1' }, history, { claim, waitsFor: knownNetworks.mainnet }), {});
  assert.deepEqual(stripped, ['/auth', '/c']);
});

test('the reload offer follows the stored choice, whichever of the two stored values another tab hears of first', async () => {
  const offered = offeredNetworks('testnet,mainnet', launched);
  const [testnet, mainnet] = offered;
  const storage = memoryStorage();
  // The rule the page uses, on a page that loaded on testnet.
  const reloadFor = (opened, { oneTimeLink = false } = {}) =>
    (!oneTimeLink && opened.id !== testnet.id && storedNetworkChoice(storage) === opened.id ? opened : null);

  // Which loads began from a one-time link.
  assert.equal(startedFromOneTimeLink({}), false);
  assert.equal(startedFromOneTimeLink({ registration: Promise.resolve(), extApproval: true, connectEntry: false }), false);
  for (const entry of ['paymentEntry', 'pairEntry', 'authEntry', 'claimEntry', 'relayEntry']) {
    assert.equal(startedFromOneTimeLink({ [entry]: { request: {} } }), true, entry);
    assert.equal(startedFromOneTimeLink({ [entry]: { error: 'Invalid link.' } }), true, entry + ' that failed to parse');
  }
  assert.equal(startedFromOneTimeLink({ connectEntry: true }), true);
  assert.equal(startedFromOneTimeLink({}, { kind: 'enroll', token: 'x' }), true);
  assert.equal(startedFromOneTimeLink({}, { kind: 'signin', token: 'x' }), true);

  // Another tab records the opening. This tab hears of the opening first, when
  // the choice has not arrived: no offer yet. Then the choice arrives.
  const notice = openNotice({ oneTimeLink: false, reloadFor });
  assert.equal(notice.current(), null);
  storage.setItem(networksOpenedKey, 'mainnet');
  notice.add(mainnet);
  assert.equal(notice.current(), null);
  storage.setItem(networkChoiceKey, 'mainnet');
  assert.equal(notice.current(), mainnet);
  // The other order: the choice first, the opening after.
  const second = openNotice({ oneTimeLink: false, reloadFor });
  assert.equal(second.current(), null, 'nothing has opened in this page yet');
  second.add(mainnet);
  second.add(mainnet);
  assert.equal(second.current(), mainnet);
  // The person chooses testnet in any tab: the offer goes away everywhere.
  storage.setItem(networkChoiceKey, 'testnet');
  assert.equal(notice.current(), null);
  assert.equal(second.current(), null);
  // A page that began from a one-time link never offers.
  storage.setItem(networkChoiceKey, 'mainnet');
  const linked = openNotice({ oneTimeLink: startedFromOneTimeLink({ authEntry: {} }), reloadFor });
  linked.add(mainnet);
  assert.equal(linked.current(), null);
});

test('the mainnet update socket connects only while mainnet is open', async () => {
  const magic = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
  const listen = server => new Promise(done => server.listen(0, '127.0.0.1', () => done(server.address().port)));
  const upstreamSeen = [];
  const sockets = [];
  const upstream = createServer();
  upstream.on('upgrade', (request, socket) => {
    upstreamSeen.push(request.url);
    sockets.push(socket);
    const accept = createHash('sha1').update(request.headers['sec-websocket-key'] + magic).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  });
  const upstreamPort = await listen(upstream);
  const node = chronikNode();
  node.down = true;
  const clock = { now: 0 };
  const mainnet = mainnetNode({ VASE_MAINNET_CHRONIK_ORIGIN: `http://127.0.0.1:${upstreamPort}/` },
    { networks: 'testnet,mainnet', network: launched.mainnet, client: () => node.client, now: () => clock.now, log() {} });
  const server = createServer();
  const port = await listen(server);
  const origin = `http://127.0.0.1:${port}`;
  const proxy = attachChronikWsProxy(server, { origin, upstreamUrl: `http://127.0.0.1:${upstreamPort}`,
    recheckMs: 10,
    networkUpstreams: { '/mainnet/api/v1/chronik/ws': { url: mainnet.wsUpstreamUrl, open: mainnet.readIdentity } } });
  const clients = [];
  const upgrade = (path, at = port) => new Promise((done, failed) => {
    const sent = httpRequest({ hostname: '127.0.0.1', port: at, path, agent: false, headers: { host: `127.0.0.1:${at}`, origin: `http://127.0.0.1:${at}`,
      connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', 'sec-websocket-version': '13' } });
    sent.on('upgrade', (response, socket) => { sockets.push(socket); clients.push(socket); done(101); });
    sent.on('response', (response) => { response.resume(); done(response.statusCode); });
    sent.on('error', failed);
    sent.end();
  });
  try {
    assert.equal(await upgrade('/mainnet/api/v1/chronik/ws'), 503, 'the mainnet node does not answer');
    assert.deepEqual(upstreamSeen, [], 'the mainnet node is not connected to');
    // Testnet's socket never waits on mainnet.
    assert.equal(await upgrade('/api/v1/chronik/ws'), 101);
    // The node answers with only its genesis: that is open.
    node.down = false;
    clock.now = 20_000;
    assert.equal(await upgrade('/mainnet/api/v1/chronik/ws'), 101);
    assert.deepEqual(upstreamSeen, ['/ws', '/ws']);
    const [testnetSocket, mainnetSocket] = clients;
    assert.equal(proxy.activeCount(), 2);
    // Block 1 is mined and then replaced. The mainnet connection stays open
    // through several rechecks.
    node.mine('00000000' + 'c1'.repeat(28));
    node.grow(7);
    node.replaceBlockOne('00000000' + 'd2'.repeat(28));
    clock.now = 30_000;
    await new Promise(done => setTimeout(done, 100));
    assert.equal(proxy.activeCount(), 2);
    assert.equal(mainnetSocket.destroyed, false);
    // The node stops answering. The mainnet connection that was already open
    // is closed within the recheck interval; testnet's is left alone.
    const closed = new Promise(done => mainnetSocket.once('close', done));
    node.down = true;
    clock.now = 40_000;
    await closed;
    assert.equal(proxy.activeCount(), 1);
    assert.equal(testnetSocket.destroyed, false);
    assert.equal(await upgrade('/mainnet/api/v1/chronik/ws'), 503, 'the mainnet node stopped answering');

    // An upgrade that is still waiting to hear whether mainnet is open counts
    // towards the connection limit.
    let answer;
    const slow = createServer();
    const slowPort = await listen(slow);
    const limited = attachChronikWsProxy(slow, { origin: `http://127.0.0.1:${slowPort}`, upstreamUrl: `http://127.0.0.1:${upstreamPort}`,
      maxConnections: 1, networkUpstreams: { '/mainnet/api/v1/chronik/ws': {
        url: `http://127.0.0.1:${upstreamPort}`, open: () => new Promise((yes) => { answer = yes; }) } } });
    try {
      const first = upgrade('/mainnet/api/v1/chronik/ws', slowPort);
      while (!answer) await new Promise(done => setImmediate(done));
      assert.equal(await upgrade('/mainnet/api/v1/chronik/ws', slowPort), 503, 'the one place is taken by the waiting upgrade');
      assert.equal(await upgrade('/api/v1/chronik/ws', slowPort), 503);
      answer();
      assert.equal(await first, 101);
      assert.equal(limited.activeCount(), 1);
      clients.at(-1).destroy();
      while (limited.activeCount()) await new Promise(done => setImmediate(done));
      // The place is free again, for either network.
      assert.equal(await upgrade('/api/v1/chronik/ws', slowPort), 101);
    } finally {
      limited.detach();
      slow.closeAllConnections?.();
      await new Promise(done => slow.close(done));
    }
  } finally {
    sockets.forEach(socket => socket.destroy());
    proxy.detach();
    server.closeAllConnections?.();
    upstream.closeAllConnections?.();
    await Promise.all([server, upstream].map(item => new Promise(done => item.close(done))));
  }
});

test('mainnet addresses are mainnet addresses: prefix xpi, never a testnet address under another name', async () => {
  const { lotusMainnetDescriptor } = await import('../src/lotus-wallet/mainnet-chain.js');
  const { decodeLotusAddress, encodeLotusKeyhashAddress, lotusTestnetDescriptor } = await import('@givelotus/nakamoto/lotus');
  const chainId = row.signing_chain_id_hex;
  const mainnet = lotusMainnetDescriptor('lotus-mainnet', chainId, reversed(genesis));
  const testnet = lotusTestnetDescriptor('lotus-testnet-x', '11'.repeat(32), reversed(genesis));
  assert.deepEqual([mainnet.network, mainnet.address.hrp, mainnet.chainId, mainnet.genesisHash, mainnet.protocolId],
    ['mainnet', 'xpi', chainId, reversed(genesis), 'lotus-mainnet']);
  const keyhash = new Uint8Array(32).fill(9);
  const address = encodeLotusKeyhashAddress(mainnet, keyhash);
  assert.match(address, /^xpi1/);
  assert.equal(decodeLotusAddress(mainnet, address).ok, true);
  // Each network refuses the other's addresses.
  assert.equal(decodeLotusAddress(testnet, address).ok, false);
  assert.equal(decodeLotusAddress(mainnet, encodeLotusKeyhashAddress(testnet, keyhash)).ok, false);
  // The same key is a different address on each.
  assert.notEqual(address.slice(3), encodeLotusKeyhashAddress(testnet, keyhash).slice(4));
});

test('one inbox serves every network: a page takes only the items for its own', async () => {
  const { ingestDecryptedInboxItems } = await import('../src/payreq-inbox.js');
  const item = (id, replyDestination, extra = {}) => ({ id, envelope: { id, kindCode: 1, kind: 'payment_request', createdAt: new Date(0),
    body: { amountSats: 1000n, replyDestination }, sender: {}, ...extra } });
  const { PAYREQ_KIND_CODE_PAYMENT_REQUEST, PAYREQ_KIND_PAYMENT_REQUEST } = await import('../src/rapture-cbor.js');
  const request = (id, replyDestination, sender = {}) => {
    const made = item(id, replyDestination);
    return { ...made, envelope: { ...made.envelope, kindCode: PAYREQ_KIND_CODE_PAYMENT_REQUEST, kind: PAYREQ_KIND_PAYMENT_REQUEST, sender } };
  };
  const items = [request('m1', 'xpi1zmainnet'), request('t1', 'txpi1ztestnet'), request('t2', 'TXPI1ZUPPER'),
    request('s1', 'someone@example.com', { paymentCode: 'xpi1zsender' }), request('u1', 'someone@example.com')];
  const deleted = [];
  const take = async addressPrefix => (await ingestDecryptedInboxItems({ items, addressPrefix, storage: memoryStorage(),
    onRemoteDelete: entry => deleted.push(entry.id) })).items.map(entry => entry.id);
  assert.deepEqual(await take('xpi'), ['m1', 's1', 'u1']);
  assert.deepEqual(await take('txpi'), ['t1', 't2', 'u1']);
  assert.deepEqual(await take(''), ['m1', 't1', 't2', 's1', 'u1'], 'a caller that names no network gets everything, as before');
  assert.deepEqual(deleted, [], 'nothing of another network is removed from the server');
});

test('the notice in an open page: what it says, and that nothing in it works while something is in progress', async () => {
  const { createServer: createViteServer } = await import('vite');
  const { createSSRApp } = await import('vue');
  const { renderToString } = await import('vue/server-renderer');
  // Rendered on the server only, so the browser dependency cache other test
  // files rebuild at the same time is left alone.
  const vite = await createViteServer({ configFile: 'vite.live.config.js', logLevel: 'silent',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, watch: null, hmr: false }, appType: 'custom' });
  try {
    const { default: NetworkOpenNotice } = await vite.ssrLoadModule('/src/NetworkOpenNotice.vue');
    const render = props => renderToString(createSSRApp(NetworkOpenNotice, props));
    const button = (html, id) => html.match(new RegExp(`<button[^>]*data-testid="${id}"[^>]*>`))?.[0] ?? '';
    const idle = await render({ opened: knownNetworks.mainnet, current: knownNetworks.testnet, locked: false });
    assert.match(idle, /Lotus mainnet is open\. Reload to switch\./);
    assert.match(idle, /Stay on Lotus testnet/);
    assert.ok(button(idle, 'network-open-reload') && button(idle, 'network-open-stay'));
    assert.doesNotMatch(button(idle, 'network-open-reload'), /\sdisabled/);
    assert.doesNotMatch(button(idle, 'network-open-stay'), /\sdisabled/);
    const working = await render({ opened: knownNetworks.mainnet, current: knownNetworks.testnet, locked: true });
    assert.match(button(working, 'network-open-reload'), /\sdisabled/);
    assert.match(button(working, 'network-open-stay'), /\sdisabled/);
  } finally {
    await vite.close();
  }
});

test('one "anything in progress" state locks the reload notice and both network menus', async () => {
  const { readFile } = await import('node:fs/promises');
  const access = await readFile(new URL('../src/WalletAccess.vue', import.meta.url), 'utf8');
  const wallet = await readFile(new URL('../src/LiveWallet.vue', import.meta.url), 'utf8');
  // It covers a send, an account action, a site request, and a Rain or gift being sent.
  assert.match(access, /const inProgress = computed\(\(\) => busy\.value \|\| walletBusy\.value \|\| accountBusy\.value \|\| connectBusy\.value\s+\|\| walletWorking\.value \|\| claimWorking\.value\);/);
  assert.match(access, /<NetworkOpenNotice[^>]*:locked="inProgress"/);
  assert.match(access, /:network-locked="inProgress"/);
  assert.equal(wallet.match(/:disabled="chainBusy \|\| props\.networkLocked \|\| childWorking"/g).length, 2, 'the header menu and the one under More');
  // No page of this wallet switches network in place.
  const profile = await readFile(new URL('../src/wallet-profile.js', import.meta.url), 'utf8');
  for (const source of [access, wallet, profile]) assert.doesNotMatch(source, /selectActiveNetwork|handleSwitchNetwork|switchingNetwork|followOpenedNetwork/);
  // A wallet is only ever opened for the page's own network.
  const live = await readFile(new URL('../src/live-wallet.js', import.meta.url), 'utf8');
  assert.match(live, /export async function openVaseWallet\(seed, onIdentity, \{ fetch: doFetch \} = \{\}\) \{\n {2}const targetNetwork = currentNetwork\(\);/);
  assert.doesNotMatch(access + wallet, /openVaseWallet\([^)]*targetNetwork/);
});

test('A3a: on every network the wallet of the swap check asks its server through the fetch that it was given', async () => {
  const { readFile } = await import('node:fs/promises');
  const live = await readFile(new URL('../src/live-wallet.js', import.meta.url), 'utf8');
  assert.match(live, /const pins = \{[^}]*\bfetch: doFetch,\n {4}\};/);
  assert.match(live, /createForMainnet\(\{ \.\.\.pins,[^\n]*\n[^\n]*createForTestnet\(\{ \.\.\.pins,/);
  assert.match(live, /createForPinnedRegtest\(\{[^;]*\bfetch: doFetch,\n {2}\}\);/);
});

test('the notice and the network button stay inside the page: no extra height, a readable hover, an honest status dot', async () => {
  const { readFile } = await import('node:fs/promises');
  const [style, shell, access] = await Promise.all(['src/style.css', 'src/LiveWallet.vue', 'src/WalletAccess.vue']
    .map(file => readFile(resolve(file), 'utf8')));
  // The notices report their height, and everything sized to the viewport gives that much up.
  assert.match(access, /setProperty\('--vase-notice-block'/);
  assert.match(access, /removeProperty\('--vase-notice-block'\)/);
  assert.doesNotMatch(shell.replaceAll('calc(100dvh - var(--vase-notice-block, 0px))', ''), /100dvh/);
  assert.match(style, /\.panel \{[^}]*calc\(100svh - var\(--vase-notice-block, 0px\)\)/);
  // The page's white button hover does not reach a select, whose text is light.
  assert.match(style, /\.ui-select__trigger:hover:not\(:disabled\) \{\s*background: var\(--ui-surface-elevated\);/);
  // The dot is green only while the node answers.
  assert.match(style, /\.network-pill--offline::before \{\s*background: var\(--ui-danger\);/);
  assert.equal(shell.match(/'network-pill--offline': disconnected/g)?.length, 2);
  assert.match(shell, /const disconnected = computed\(\(\) => balance\.value === undefined && !chainBusy\.value\);/);
  assert.match(access, /'network-pill--offline': !checkpoint && !busy/);
  // The link card's button and link sit in one spaced row.
  assert.match(access, /<div class="actions link-network-actions">\s*<button[^>]*link-network-continue[^>]*>[^<]*<\/button>\s*<a href="\/">Open Vase wallet<\/a>\s*<\/div>/);
});
