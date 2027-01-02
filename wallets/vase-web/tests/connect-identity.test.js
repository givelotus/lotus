import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startVite } from './vite-server.mjs';
import { CoreProto, LotusProto } from '@givelotus/chronik-client';
import { encodeTyped } from '../../node-pwa/src/lib/xpiaddr.js';
import vaseFixture from '../../../sdk/fixtures/vase-v2-regtest/1.json' with { type: 'json' };
import profiles from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };
import testnetRegistry from '../../../docs/lotus/network-profiles/release-testnet-review/profiles-v1.json' with { type: 'json' };
import { checkConnectIdentity, checkpointHash, checkpointHeight, configuredRegtestCapture, pinnedRegtestIdentityFailure, profileIdentityFailure, regtestIdentityFailure, regtestProfile, rpcChainDescription } from '../src/connect-check.js';
import { caip2, chainId, supportedHandshake } from '../src/protocol.js';
import { gatewayChainProfile, hostedPaymentBuildMarker, hostedVaseNetworkProfile, qualifiedHostedVaseProfile, selectTestnetReviewProfile, selectVaseTestnetProfile, testnetStatusEntry, withChainIdentity } from '../src/testnet-review-profile.js';
import { fixtureIdentity, hostedGatewayIdentity } from './connect-fixture.js';
import { retryNativeIndexRead } from '../scripts/loopback-node-fetch.mjs';
import { foreignOrigins } from '../src/foreign-endpoints.js';

const foreignGenesis = 'c3'.repeat(32);
const foreignChainId = '3c'.repeat(32);
const foreignCaip2 = `bip122:${foreignGenesis.slice(0, 32)}`;
const vaseRoot = fileURLToPath(new URL('../', import.meta.url));
const json = 'application/json';
const protobuf = 'application/x-protobuf';
const indexUnavailable = { code: 'index_unavailable', message: 'Native output index is busy' };

function indexErrorBody(accept, problem = indexUnavailable, legacy = false) {
  return accept === protobuf ? Buffer.from(LotusProto.LotusError.encode({ message: '', ...problem }).finish())
    : Buffer.from(JSON.stringify(legacy ? { error: problem } : problem));
}

const reverse = hash => Buffer.from(hash, 'hex').reverse().toString('hex');
const genesisDigest = '01' + '12'.repeat(31);
const blockOneDigest = '02' + '12'.repeat(31);
const captureFixture = {
  profile_pins: {
    rpc_chain_kind: 'lotus', rpc_network: 'regtest', native_transaction_version: 7,
    native_address_hrp: 'rxpi', rpc_genesis_byte_order: 'reverse-native',
    genesis_rpc_hex: reverse(genesisDigest), genesis_chronik_hex: genesisDigest,
    caip2: `bip122:${reverse(genesisDigest).slice(0, 32)}`,
    signing_chain_id_hex: foreignChainId, chronik_index_profile_id: 'ab'.repeat(32),
  },
  block_one: { height: 1, block_id_hex: blockOneDigest, rpc_block_id_hex: reverse(blockOneDigest) },
  extras: 'THIS CAPTURE METADATA MUST STAY OUT OF THE WALLET',
};

test('explicit regtest capture validates both RPC hash orders and refuses partial or nonlocal setup', () => {
  const load = (fixture, extra) => configuredRegtestCapture({
    VASE_REGTEST_PROFILE: JSON.stringify(fixture), ...extra,
  });
  assert.equal(configuredRegtestCapture({}), null);
  const selected = load(captureFixture);
  assert.equal(selected.checkpoint.hash, reverse(blockOneDigest));
  assert.doesNotMatch(JSON.stringify(selected), /THIS CAPTURE METADATA/);
  const native = structuredClone(captureFixture);
  Object.assign(native.profile_pins, {
    rpc_genesis_byte_order: 'native', genesis_rpc_hex: genesisDigest, caip2: `bip122:${genesisDigest.slice(0, 32)}`,
  });
  native.block_one.rpc_block_id_hex = blockOneDigest;
  assert.equal(load(native).checkpoint.hash, blockOneDigest);
  assert.throws(() => load({ ...native, block_one: captureFixture.block_one }), /captured regtest profile and block 1/);
  assert.throws(() => load({ profile_pins: captureFixture.profile_pins }), /captured regtest profile and block 1/);
  assert.throws(() => load(captureFixture, { VASE_REGTEST_PROFILE: '' }), /captured regtest profile and block 1/);
  assert.throws(() => load(captureFixture, { VASE_REGTEST_CHECKPOINT: blockOneDigest }), /captured regtest profile and block 1/);
  for (const flags of [
    { VASE_BIND_HOST: '0.0.0.0' },
    { VITE_VASE_HOSTED_TESTNET: '1' },
    { VITE_VASE_TESTNET_REVIEW_PROFILE: 'testnet' },
    { VASE_CHRONIK_ORIGIN: 'http://127.0.0.1:33333' },
    { VASE_NODE_RELAY_ORIGIN: 'https://relay.invalid' },
  ]) assert.throws(() => load(captureFixture, flags), /requires a local Vase Web gateway and node/);
});

test('the gateway uses the registered or captured RPC checkpoint', async () => {
  const native = {
    profile_pins: {
      ...captureFixture.profile_pins,
      rpc_genesis_byte_order: 'native', genesis_rpc_hex: genesisDigest,
      caip2: `bip122:${genesisDigest.slice(0, 32)}`,
    },
    block_one: { ...captureFixture.block_one, rpc_block_id_hex: blockOneDigest },
  };
  const registered = regtestProfile.rpc_genesis_byte_order === 'native'
    ? blockOneDigest : reverse(blockOneDigest);
  for (const [settings, rpcCheckpoint] of [
    [{ VASE_REGTEST_CHECKPOINT: registered }, registered],
    [{ VASE_REGTEST_PROFILE: JSON.stringify(native) }, blockOneDigest],
  ]) {
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
      import { checkpoint } from './scripts/lab-node.mjs';
      console.log(checkpoint);
    `], { cwd: vaseRoot, env: { PATH: process.env.PATH, VASE_REGTEST_COOKIE: 'fixture', ...settings } });
    assert.equal(stdout.trim(), rpcCheckpoint);
  }
});

test('the live gateway and normal wallet startup both require the independently captured checkpoint', async t => {
  const pins = captureFixture.profile_pins;
  const bytes = hash => Buffer.from(hash, 'hex');
  const blockOne = bytes(blockOneDigest);
  const binding = { chainId: bytes(pins.signing_chain_id_hex), genesis: bytes(genesisDigest),
    profileId: bytes(pins.chronik_index_profile_id) };
  const anchor = { height: 1n, blockId: blockOne };
  const serviceEpoch = Buffer.alloc(16, 1);
  const snapshot = { ...binding, tip: blockOne, height: 1n, serviceEpoch, generation: 1n };
  const coverage = { fromHeight: 0n, throughHeight: 1n, complete: true, scope: 'canonical_confirmed' };
  const expectedCheckpoint = captureFixture.block_one.rpc_block_id_hex;
  const worker = encodeTyped('rxpi', new Uint8Array(32).fill(3), 1) + '.browser';
  let rpcCheckpoint = expectedCheckpoint;
  let nativeSnapshot = snapshot;
  const miningRequests = [];
  const calls = [];
  const forwarded = [];
  let contention;
  const node = createServer(async (request, response) => {
    const proto = data => {
      response.setHeader('content-type', 'application/x-protobuf');
      response.end(data);
    };
    calls.push(request.url);
    if (request.url === contention?.path && request.method === contention.method) {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      forwarded.push({ accept: request.headers.accept, body: Buffer.concat(chunks) });
      const held = forwarded.length === 1;
      response.writeHead(held ? contention.status : 200, { 'content-type': contention.accept });
      response.end(held ? contention.error : contention.success);
      return;
    }
    switch (request.url) {
      case '/': {
        let body = '';
        for await (const chunk of request) body += chunk;
        const { method, params } = JSON.parse(body);
        const results = {
          getblockchaininfo: { chain: 'regtest', blocks: 1, bestblockhash: expectedCheckpoint },
          getchainconfig: { version: 1, address: { nativehrp: 'rxpi' }, chain: {
            family: 'bitcoin', kind: 'lotus', network: 'regtest', identifier: `lotus-regtest:${pins.genesis_rpc_hex}`,
            genesis: pins.genesis_rpc_hex, chainid: pins.signing_chain_id_hex,
          } },
          getnetworkinfo: { networkactive: false, connections: 0 },
          getblockhash: params?.[0] === 0 ? pins.genesis_rpc_hex : rpcCheckpoint,
        };
        response.end(JSON.stringify({ error: null, result: results[method] }));
        break;
      }
      case '/status':
        proto(LotusProto.LotusStatusResponse.encode({
          ...LotusProto.LotusStatusResponse.decode(new Uint8Array()),
          ready: true, binding, indexedAnchor: anchor, authoritativeAnchor: anchor, serviceEpoch, generation: 1n,
        }).finish());
        break;
      case '/block/0':
      case '/block/1': {
        const height = Number(request.url.at(-1));
        proto(CoreProto.Block.encode({ blockInfo: {
          ...CoreProto.BlockInfo.decode(new Uint8Array()), height, hash: height ? blockOne : bytes(genesisDigest),
          sumInputSats: '0', sumCoinbaseOutputSats: '0', sumNormalOutputSats: '0', sumBurnedSats: '0',
        } }).finish());
        break;
      }
      case '/explorer/blocks/by-height/1':
        proto(LotusProto.LotusBlockResponse.encode({
          snapshot: nativeSnapshot, coverage, snapshotToken: 'local-capture-fixture',
          block: { headerWire: new Uint8Array(), bodyAvailability: 'complete', finality: 'unknown',
            summary: { blockId: blockOne, prevId: binding.genesis, height: 1n, time: 1n, size: 134n,
              txCount: 1, confirmations: 1n, status: 'confirmed' } },
        }).finish());
        break;
      case '/pool/stats':
      case `/pool/jobs?worker=${worker}`:
      case `/pool/submit?worker=${worker}&job_id=1&nonce=0`: {
        let body = '';
        for await (const chunk of request) body += chunk;
        miningRequests.push([request.method, request.url, body, request.headers.authorization]);
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{}');
        break;
      }
      default:
        response.writeHead(404);
        response.end();
    }
  }).listen(0, '127.0.0.1');
  t.after(() => node.close());
  const portHolder = createServer().listen(0, '127.0.0.1');
  await Promise.all([once(node, 'listening'), once(portHolder, 'listening')]);
  const port = portHolder.address().port;
  await promisify(portHolder.close.bind(portHolder))();
  const origin = `http://127.0.0.1:${port}`;
  const out = await mkdtemp(resolve(vaseRoot, 'tests', '.capture-gateway-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  const cookie = resolve(out, '.cookie');
  await writeFile(cookie, '__cookie__:disposable');
  const env = {
    VASE_REGTEST_PROFILE: JSON.stringify(captureFixture), VASE_REGTEST_COOKIE: cookie,
    VASE_RPC_PORT: String(node.address().port), VASE_CHRONIK_PORT: String(node.address().port),
    VITE_VASE_LIVE_PORT: String(port), VASE_LIVE_OUT_DIR: out,
    VASE_MINING_POOL_URL: `http://127.0.0.1:${node.address().port}`,
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, env);
  const gateway = spawn(process.execPath, ['scripts/live-server.mjs'], {
    cwd: vaseRoot,
    env: { ...process.env, NODE_USE_ENV_PROXY: '1', HTTP_PROXY: `http://127.0.0.1:${node.address().port}`, NO_PROXY: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exit = once(gateway, 'exit');
  t.after(async () => { gateway.kill(); await exit; });
  let log = '';
  gateway.stdout.on('data', chunk => { log += chunk; });
  gateway.stderr.on('data', chunk => { log += chunk; });
  const networkFetch = globalThis.fetch;
  let response;
  for (let i = 0; i < 100 && gateway.exitCode === null; i++) {
    response = await networkFetch(origin + '/node-profile').catch(() => undefined);
    if (response) break;
    await delay(25);
  }
  assert.equal(response?.status, 200, log);
  const identity = await response.json();
  assert.deepEqual(identity.checkpoint, { height: 1, hash: expectedCheckpoint });
  assert.equal(identity.walletPayments, undefined);
  assert.equal(identity.miningPoolUrl, `http://127.0.0.1:${node.address().port}`);
  const connectSources = response.headers.get('content-security-policy')?.split(';')
    .map(directive => directive.trim()).find(directive => directive.startsWith('connect-src '))?.split(' ').slice(1);
  assert.deepEqual(connectSources, ["'self'", 'wss://relay.lotus.net', ...foreignOrigins(['regtest']), `http://127.0.0.1:${node.address().port}`]);
  assert.equal(pinnedRegtestIdentityFailure(identity, configuredRegtestCapture(env)), undefined);

  const { BranchQueryRequest, BranchQueryResponse } = LotusProto;
  const queryBody = Buffer.from(BranchQueryRequest.encode({ anyBranch: [blockOne], positions: [] }).finish());
  const branchResponse = Buffer.from(BranchQueryResponse.encode({
    ...BranchQueryResponse.decode(new Uint8Array()),
    snapshot, coverage, snapshotToken: 'local-capture-fixture', exhausted: true,
  }).finish());
  for (const [path, accept, legacy, body, success] of [
    ['/status', json, false, undefined, Buffer.from(JSON.stringify({ ready: true }))],
    ['/status', json, true, undefined, Buffer.from(JSON.stringify({ ready: true }))],
    ['/branches/utxos', protobuf, false, queryBody, branchResponse],
  ]) {
    forwarded.length = 0;
    contention = { path, accept, method: body ? 'POST' : 'GET', status: 503,
      error: indexErrorBody(accept, indexUnavailable, legacy), success };
    const reply = await networkFetch(origin + '/api/v1/chronik' + path, {
      method: contention.method, headers: { accept, ...(body && { origin, 'content-type': protobuf }) }, body,
    });
    assert.equal(reply.status, 200, `expected recovery for ${path} with ${accept}`);
    assert.equal(reply.headers.get('content-type'), accept);
    assert.deepEqual(Buffer.from(await reply.arrayBuffer()), success);
    assert.deepEqual(forwarded, Array(2).fill({ accept, body: body ?? Buffer.alloc(0) }));
  }

  // A broadcast mutation and a stale Explorer snapshot must keep their original responses.
  const { BroadcastTxRequest } = CoreProto;
  const broadcastBody = Buffer.from(BroadcastTxRequest.encode({
    ...BroadcastTxRequest.decode(new Uint8Array()), rawTx: Uint8Array.of(1),
  }).finish());
  for (const [path, method, status, problem, body] of [
    ['/broadcast-tx', 'POST', 503, indexUnavailable, broadcastBody],
    ['/explorer/blocks/by-height/1?snapshot_token=stale', 'GET', 409, { code: 'stale_snapshot' }],
  ]) {
    forwarded.length = 0;
    const error = indexErrorBody(protobuf, problem);
    contention = { path, method, status, accept: protobuf, error };
    const reply = await networkFetch(origin + '/api/v1/chronik' + path, {
      method, headers: { accept: protobuf, ...(body && { origin, 'content-type': protobuf }) }, body,
    });
    assert.equal(reply.status, status);
    assert.equal(reply.headers.get('content-type'), protobuf);
    assert.deepEqual(Buffer.from(await reply.arrayBuffer()), error);
    assert.deepEqual(forwarded, [{ accept: protobuf, body: body ?? Buffer.alloc(0) }]);
  }
  contention = undefined;

  assert.equal((await networkFetch(origin + '/node-profile', {
    headers: { origin: 'chrome-extension://fixture' },
  })).status, 403);

  // Vase no longer proxies /pool/*; browsers talk directly to the node pool URL.
  assert.equal(miningRequests.length, 0);

  const vite = await startVite();
  t.after(() => vite.close());
  const priorLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const priorStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  t.after(() => {
    for (const [key, descriptor] of [['location', priorLocation], ['localStorage', priorStorage]]) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  const storageReads = [];
  Object.defineProperty(globalThis, 'location', { value: new URL(origin), configurable: true });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem(key) { storageReads.push(key); return expectedCheckpoint; },
    setItem() {},
  } });
  let browserIdentity;
  t.mock.method(globalThis, 'fetch', (input, init) => {
    if (input === '/node-profile' && browserIdentity) return Promise.resolve(Response.json(browserIdentity));
    return networkFetch(new URL(input, origin), { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), origin } });
  });
  const { openVaseWallet, paymentChain } = await vite.ssrLoadModule('/src/live-wallet.js');
  const { lastVerifiedCheckpoint } = await vite.ssrLoadModule('/src/wallet-profile.js');
  assert.equal(paymentChain.chainId, pins.signing_chain_id_hex);
  assert.equal(lastVerifiedCheckpoint(), null);
  const seed = new Uint8Array(32).fill(3);
  const onIdentity = value => {
    assert.equal(value.checkpoint, expectedCheckpoint);
    assert.equal(value.chainId, pins.signing_chain_id_hex);
  };
  const realStorage = globalThis.localStorage;
  realStorage.getItem = key => { storageReads.push(key); return null; };
  const wallet = await openVaseWallet(seed, onIdentity);
  assert.match(wallet.identity.address.raw, /^rxpi1/);
  assert.ok(calls.includes('/explorer/blocks/by-height/1'));
  assert.ok(storageReads.some(key => key.includes(expectedCheckpoint)));
  const attemptedStorage = storageReads.length;

  rpcCheckpoint = 'ba'.repeat(32);
  assert.equal((await networkFetch(origin + '/node-profile')).status, 503);
  await assert.rejects(openVaseWallet(seed, () => assert.fail('wrong RPC checkpoint opened storage')), /could not verify/);
  rpcCheckpoint = expectedCheckpoint;
  const otherCheckpoint = expectedCheckpoint.replace(/^../, 'fe');
  const otherTip = reverse(otherCheckpoint);
  browserIdentity = structuredClone(identity);
  browserIdentity.checkpoint.hash = otherCheckpoint;
  browserIdentity.expectedCheckpoint = otherCheckpoint;
  browserIdentity.chronikCheckpoint = otherTip;
  browserIdentity.rpcBefore.bestblockhash = otherCheckpoint;
  browserIdentity.rpcAfter.bestblockhash = otherCheckpoint;
  browserIdentity.snapshot.snapshot.tip = otherTip;
  browserIdentity.explorer.indexed_anchor.block_id = otherTip;
  browserIdentity.explorer.authoritative_anchor.block_id = otherTip;
  assert.equal(profileIdentityFailure(browserIdentity, pins, false), undefined);
  await assert.rejects(openVaseWallet(seed, () => assert.fail('mismatched bundle opened storage')), /does not match/);
  browserIdentity = undefined;
  nativeSnapshot = { ...snapshot, profileId: Buffer.alloc(32, 7) };
  await assert.rejects(openVaseWallet(seed, () => assert.fail('unbound native snapshot opened storage')), /unbound native snapshot/);
  assert.equal(storageReads.length, attemptedStorage);
  assert.ok(calls.every(path => path.startsWith('/')), 'node traffic bypasses the process-wide proxy');
});

test('default loopback wallet keeps the admitted signing profile through node and index checks', async t => {
  const identity = fixtureIdentity();
  const origin = 'http://127.0.0.1:4181';
  const profile = profiles.profiles[profiles.active_profiles.regtest];
  const current = profiles.profiles[profiles.signing_profiles.regtest];
  assert.notEqual(profile.signing_chain_id_hex, current.signing_chain_id_hex);
  const wire = hex => Buffer.from(hex, 'hex');
  const block = wire(reverse(identity.checkpoint.hash));
  const binding = {
    genesis: wire(profile.genesis_chronik_hex), profileId: wire(profile.chronik_index_profile_id),
    chainId: wire(profile.signing_chain_id_hex),
  };
  let snapshot = { ...binding, tip: block, height: 1n, serviceEpoch: Buffer.alloc(16, 1), generation: 1n };
  const coverage = { fromHeight: 0n, throughHeight: 1n, complete: true, scope: 'canonical_confirmed' };
  const proto = data => new Response(data, { headers: { 'content-type': protobuf } });
  const vite = await startVite();
  t.after(() => vite.close());
  const restore = ['location', 'localStorage'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  t.after(() => {
    for (const [key, descriptor] of restore) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  Object.defineProperty(globalThis, 'location', { value: new URL(origin), configurable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null }, configurable: true });
  t.mock.method(globalThis, 'fetch', async input => {
    const { pathname } = new URL(input, origin);
    if (pathname === '/node-profile') return Response.json(identity);
    if (pathname === '/api/v1/chronik/explorer/blocks/by-height/1') {
      return proto(LotusProto.LotusBlockResponse.encode({
        snapshot, coverage, snapshotToken: 'local-regtest-fixture',
        block: { headerWire: new Uint8Array(), bodyAvailability: 'complete', finality: 'unknown',
          summary: { blockId: block, prevId: binding.genesis, height: 1n, time: 1n, size: 134n,
            txCount: 1, confirmations: 1n, status: 'confirmed' } },
      }).finish());
    }
    if (pathname === '/api/v1/chronik/branches/utxos' || pathname === '/api/v1/chronik/branches/outputs') {
      return proto(LotusProto.BranchQueryResponse.encode({
        ...LotusProto.BranchQueryResponse.decode(new Uint8Array()),
        snapshot, coverage, snapshotToken: 'local-regtest-fixture', exhausted: true,
      }).finish());
    }
    return new Response(null, { status: 404 });
  });
  const { openVaseWallet, paymentChain } = await vite.ssrLoadModule('/src/live-wallet.js');
  const seed = new Uint8Array(32).fill(3);
  const wallet = await openVaseWallet(seed, opened => {
    assert.equal(opened.chainId, profile.signing_chain_id_hex);
    assert.equal(opened.checkpoint, identity.checkpoint.hash);
  });
  assert.equal(paymentChain.genesisHash, profile.genesis_chronik_hex);
  assert.equal(wallet.chain.chainId, paymentChain.chainId);
  assert.equal(wallet.chain.genesisHash, paymentChain.genesisHash);
  let asked = 0;
  await openVaseWallet(seed, undefined, { fetch: (input, init) => { asked += 1; return fetch(input, init); } });
  assert.ok(asked > 0, 'A3a: the wallet asks its server through the fetch that it was given');
  snapshot = { ...snapshot, chainId: wire(current.signing_chain_id_hex) };
  await assert.rejects(openVaseWallet(seed, () => assert.fail('nonmatching index opened wallet storage')),
    /unbound native snapshot/);
});

test('native index retry recovers contention without changing other errors or masking an outage', async () => {
  const unavailable = (accept, legacy) => new Response(indexErrorBody(accept, indexUnavailable, legacy), {
    status: 503, headers: { 'content-type': accept + (accept === json ? '; charset=utf-8' : '') },
  });
  for (const [accept, legacy] of [[json, false], [json, true], [protobuf, false]]) {
    let attempts = 0;
    const recovered = await retryNativeIndexRead(async () => ++attempts === 1
      ? unavailable(accept, legacy) : Response.json({ ready: true }));
    assert.equal(attempts, 2);
    assert.deepEqual(await recovered.json(), { ready: true });
  }

  let attempts = 0;
  const exhausted = await retryNativeIndexRead(async () => { attempts++; return unavailable(protobuf); });
  assert.equal(attempts, 5);
  assert.equal(exhausted.status, 503);
  assert.deepEqual(Buffer.from(await exhausted.arrayBuffer()), indexErrorBody(protobuf));

  for (const [status, accept, body] of [
    [409, json, indexErrorBody(json, { code: 'stale_snapshot' })],
    [502, protobuf, indexErrorBody(protobuf)],
    [503, protobuf, indexErrorBody(protobuf, { code: 'different_error' })],
    [503, protobuf, Buffer.of(0x0a, 0xff)],
    [503, json, Buffer.from('!')],
    [503, 'text/plain', indexErrorBody(json)],
  ]) {
    attempts = 0;
    const failure = new Response(body, { status, headers: { 'content-type': accept } });
    assert.equal(await retryNativeIndexRead(async () => { attempts++; return failure; }), failure);
    assert.deepEqual(Buffer.from(await failure.arrayBuffer()), body);
    assert.equal(attempts, 1);
  }

  attempts = 0;
  const controller = new AbortController();
  await assert.rejects(retryNativeIndexRead(async () => {
    attempts++;
    controller.abort();
    return unavailable(protobuf);
  }, controller.signal), { name: 'AbortError' });
  assert.equal(attempts, 1);
});

test('hosted node requests keep RPC auth and Chronik reads off environment proxies', async t => {
  const sent = [];
  let proxyRequests = 0;
  const node = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    sent.push({ path: req.url, auth: req.headers.authorization, length: req.headers['content-length'], body });
    res.end('{"ok":true}');
  }).listen(0, '127.0.0.1');
  const proxy = createServer((req, res) => {
    proxyRequests += 1;
    res.end('{"proxied":true}');
  }).listen(0, '127.0.0.1');
  t.after(() => { node.close(); proxy.close(); });
  await Promise.all([once(node, 'listening'), once(proxy, 'listening')]);
  const module = new URL('../scripts/loopback-node-fetch.mjs', import.meta.url);
  const base = `http://127.0.0.1:${node.address().port}`;
  const source = `
    import assert from 'node:assert/strict';
    import { fetchLoopbackNode } from ${JSON.stringify(module.href)};
    const base = ${JSON.stringify(base)};
    const reply = await fetchLoopbackNode(base + '/', {
      method: 'POST', headers: { authorization: 'Basic disposable' }, body: '{}',
    });
    assert.deepEqual(await reply.json(), { ok: true });
    assert.deepEqual(await (await fetchLoopbackNode(base + '/status')).json(), { ok: true });
    await assert.rejects(fetchLoopbackNode('https://not-used.example/'), /loopback/);
  `;
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e', source], {
    env: { ...process.env, NODE_USE_ENV_PROXY: '1', HTTP_PROXY: `http://127.0.0.1:${proxy.address().port}`, NO_PROXY: '' },
  });
  assert.deepEqual(sent, [
    { path: '/', auth: 'Basic disposable', length: '2', body: '{}' },
    { path: '/status', auth: undefined, length: undefined, body: '' },
  ]);
  assert.equal(proxyRequests, 0);
});

test('direct testnet payments require the hosted build and qualified registry', () => {
  assert.equal(hostedPaymentBuildMarker({}), null);
  assert.throws(() => hostedPaymentBuildMarker({ VITE_VASE_HOSTED_PAYMENTS: '1' }), /require hosted Vase/);
  assert.throws(() => hostedPaymentBuildMarker({
    VITE_VASE_HOSTED_PAYMENTS: '1',
    VITE_VASE_HOSTED_TESTNET: '1',
    VITE_VASE_TESTNET_REVIEW_PROFILE: 'lotus-v2-public-testnet-1',
  }), /qualified public testnet/);
});

test('a hosted payment build names its profile and carries no chain identity', () => {
  const id = profiles.active_profiles.testnet;
  const marker = hostedPaymentBuildMarker({
    VITE_VASE_HOSTED_PAYMENTS: '1', VITE_VASE_HOSTED_TESTNET: '1', VITE_VASE_TESTNET_REVIEW_PROFILE: id,
  });
  assert.equal(marker, `<meta name="vase-testnet-payments" content="${id}">`);
  assert.doesNotMatch(marker, /[0-9a-f]{64}/);
  // A checkpoint left over in a build environment is ignored, whatever it says.
  assert.equal(hostedPaymentBuildMarker({
    VITE_VASE_HOSTED_PAYMENTS: '1', VITE_VASE_HOSTED_TESTNET: '1', VITE_VASE_TESTNET_REVIEW_PROFILE: id,
    VITE_VASE_TESTNET_REVIEW_CHECKPOINT: 'f1'.repeat(32),
  }), marker);
});

test('a reset testnet is accepted from the gateway at runtime and a disagreeing node is refused', () => {
  const id = profiles.active_profiles.testnet;
  const bundled = selectVaseTestnetProfile(id, true);
  // A new genesis, block 1 and index profile that no registry row records.
  const reset = { genesis: '14' + 'c3'.repeat(27) + '00000000', indexProfile: '16' + '9e'.repeat(31),
    checkpoint: '42' + '8b'.repeat(29) + '0000' };
  for (const value of Object.values(reset)) assert.equal(JSON.stringify(profiles).includes(value), false);

  const identity = hostedGatewayIdentity(bundled, id, reset);
  const chainProfile = gatewayChainProfile(bundled, identity);
  const expectedChronikGenesis = bundled.rpc_genesis_byte_order === 'reverse-native'
    ? reverse(reset.genesis) : reset.genesis;
  assert.equal(chainProfile.genesis_chronik_hex, expectedChronikGenesis);
  assert.equal(chainProfile.chronik_index_profile_id, reset.indexProfile);
  assert.equal(chainProfile.block_1_rpc_hex, reset.checkpoint);
  assert.equal(chainProfile.caip2, `bip122:${reset.genesis.slice(0, 32)}`);
  // Network facts still come from the bundled registry row.
  assert.equal(chainProfile.signing_chain_id_hex, bundled.signing_chain_id_hex);
  assert.equal(chainProfile.native_address_hrp, 'txpi');
  assert.equal(profileIdentityFailure(identity, chainProfile, true), undefined);
  // The same observation does not satisfy the chain the registry recorded.
  assert.equal(profileIdentityFailure(identity, bundled, true).code, 'CHAIN_IDENTITY_MISMATCH');

  // The node behind the gateway is on some other chain than the one configured.
  for (const observed of [
    { genesis: 'aa'.repeat(32) }, { indexProfile: 'bb'.repeat(32) }, { checkpoint: 'cc'.repeat(32) },
  ]) {
    const wrong = hostedGatewayIdentity(bundled, id, reset, observed);
    assert.equal(profileIdentityFailure(wrong, gatewayChainProfile(bundled, wrong), true).code,
      'CHAIN_IDENTITY_MISMATCH');
  }
  // Another signing chain or address prefix is refused whatever the gateway says.
  const otherChain = structuredClone(identity);
  otherChain.chain.chainid = otherChain.explorer.binding.chain_id = 'dd'.repeat(32);
  assert.equal(profileIdentityFailure(otherChain, chainProfile, true).code, 'CHAIN_IDENTITY_MISMATCH');
  assert.equal(profileIdentityFailure({ ...identity, addressHrp: 'rxpi' }, chainProfile, true).code,
    'CHAIN_IDENTITY_MISMATCH');

  // A gateway that does not name its chain cannot be adopted.
  for (const broken of [
    { expectedIdentity: undefined }, { expectedCheckpoint: undefined },
    { expectedIdentity: { ...identity.expectedIdentity, genesisChronik: '0'.repeat(64) } },
    { expectedIdentity: { ...identity.expectedIdentity, indexProfile: 'short' } },
  ]) {
    assert.throws(() => gatewayChainProfile(bundled, { ...identity, ...broken }), /missing or malformed/);
  }
  assert.throws(() => withChainIdentity(bundled), /missing or malformed/);
});

test('Vase hosted builds use the canonical admitted profile and cannot select a provisional one', () => {
  const id = 'lotus-v2-public-testnet-1';
  const provisional = 'lotus-v2-testnet-placeholder-5e8fa08f';
  assert.equal(selectVaseTestnetProfile(provisional, false).owner_approved, false);
  assert.throws(() => selectVaseTestnetProfile(provisional, true), /qualified public testnet/);
  assert.throws(() => selectVaseTestnetProfile(undefined, true), /qualified public testnet/);
  assert.throws(() => hostedVaseNetworkProfile({
    ...profiles,
    active_profiles: { ...profiles.active_profiles, testnet: provisional },
    profiles: { ...profiles.profiles, [provisional]: {
      ...testnetRegistry.profiles[provisional], rpc_chain_kind: 'lotus',
    } },
  }, provisional), /qualified public testnet/);

  // Model the shape of a future approved row in memory. No build or gateway
  // consumes this fixture as a trusted registry.
  const profile = {
    ...testnetRegistry.profiles[id], status: 'implemented-testnet', owner_approved: true, release_eligible: true,
    extension_signing_enabled: true,
    source_commit: 'c'.repeat(40), source_tree: 'e'.repeat(40), daemon_sha256: 'a'.repeat(64),
    block_1_rpc_hex: 'bc'.repeat(32),
  };
  const checkpoint = profile.block_1_rpc_hex;
  const registry = { schema: profiles.schema, active_profiles: { testnet: id }, profiles: { [id]: profile } };
  assert.deepEqual(qualifiedHostedVaseProfile(registry, id, checkpoint), profile);
  assert.deepEqual(hostedVaseNetworkProfile(registry, id), profile);
  assert.throws(() => qualifiedHostedVaseProfile(registry, id, 'ab'.repeat(32)), /checkpoint differs/);
  for (const change of [
    { owner_approved: false }, { release_eligible: false }, { extension_signing_enabled: false },
    { rpc_genesis_byte_order: 'reverse-native' }, { genesis_chronik_hex: 'a'.repeat(64) },
    { signing_chain_id_hex: '0'.repeat(64) }, { chronik_index_profile_id: 'wrong' },
    { source_tree: null }, { daemon_sha256: null }, { block_1_rpc_hex: null },
    { native_address_hrp: 'rxpi' }, { native_transaction_version: 1 },
    { caip2: 'wrong' },
  ]) {
    assert.throws(() => qualifiedHostedVaseProfile({
      ...registry, profiles: { [id]: { ...profile, ...change } },
    }, id, checkpoint), /qualified public testnet/);
  }
  assert.throws(() => qualifiedHostedVaseProfile({ ...registry, active_profiles: {} }, id), /qualified public testnet/);
  assert.throws(() => qualifiedHostedVaseProfile({ ...registry, schema: testnetRegistry.schema }, id), /qualified public testnet/);
  for (const field of ['caip2', 'genesis_chronik_hex', 'signing_chain_id_hex', 'chronik_index_profile_id', 'block_1_rpc_hex']) {
    const retired = { status: 'retired-testnet', [field]: profile[field] };
    assert.throws(() => qualifiedHostedVaseProfile({
      ...registry, profiles: { ...registry.profiles, retired },
    }, id, checkpoint), /identity collides/);
  }
});

test('a qualified reversed-RPC profile admits only matching native Chronik checkpoints', () => {
  const id = profiles.active_profiles.testnet;
  const existing = profiles.profiles[id];
  const reverse = hash => Buffer.from(hash, 'hex').reverse().toString('hex');
  const genesis = reverse(existing.genesis_chronik_hex);
  const checkpoint = 'ae' + '23'.repeat(31);
  const profile = {
    ...existing, rpc_genesis_byte_order: 'reverse-native', genesis_rpc_hex: genesis,
    caip2: `bip122:${genesis.slice(0, 32)}`, block_1_rpc_hex: checkpoint,
  };
  const registry = { ...profiles, profiles: { ...profiles.profiles, [id]: profile } };
  const qualified = qualifiedHostedVaseProfile(registry, id, checkpoint);
  const identity = hostedGatewayIdentity(qualified, id, { genesis, checkpoint, indexProfile: profile.chronik_index_profile_id });
  const runtime = gatewayChainProfile(qualified, identity);
  assert.equal(runtime.genesis_chronik_hex, existing.genesis_chronik_hex);
  assert.equal(profileIdentityFailure(identity, runtime, true), undefined);
  identity.nativeCheckpoints[1].blockId = checkpoint;
  assert.equal(profileIdentityFailure(identity, runtime, true).code, 'CHECKPOINT_UNAVAILABLE');
  assert.throws(() => qualifiedHostedVaseProfile(registry, id, reverse(checkpoint)), /checkpoint differs/);
});

test('mainnet is pinned to its genesis at height 0, and no other network may be', () => {
  const row = profiles.profiles[profiles.signing_profiles.mainnet];
  const genesis = '00000000' + 'ab'.repeat(28);
  const indexProfile = '16' + '9e'.repeat(31);
  const network = { rpc_network: 'main', native_address_hrp: 'xpi', rpc_genesis_byte_order: 'reverse-native',
    signing_chain_id_hex: row.signing_chain_id_hex };
  // Mainnet's profile takes its checkpoint from the genesis and records no block 1.
  const mainnet = withChainIdentity(network, { genesisRpc: genesis, genesisChronik: reverse(genesis), indexProfile });
  assert.equal('block_1_rpc_hex' in mainnet, false);
  assert.equal(checkpointHeight(mainnet), 0);
  assert.equal(checkpointHash(mainnet), genesis);
  // What a gateway reports for a mainnet node at a given tip. `blockOne`
  // is reported as the checkpoint only where a case asks for it.
  const report = (blocks, tipRpc, pinned = [genesis]) => {
    const anchor = { height: String(blocks), block_id: reverse(tipRpc) };
    const rpcTip = { chain: 'main', blocks, bestblockhash: tipRpc };
    return {
      ...hostedGatewayIdentity(network, undefined, { genesis, indexProfile, checkpoint: pinned.at(-1) }),
      rpcBefore: { ...rpcTip }, rpcAfter: { ...rpcTip },
      checkpoint: { height: pinned.length - 1, hash: pinned.at(-1) },
      explorer: { api_version: '1', ready: true, service_epoch: 'epoch', generation: '3',
        binding: { chain_id: network.signing_chain_id_hex, genesis: reverse(genesis), profile_id: indexProfile },
        indexed_anchor: { ...anchor }, authoritative_anchor: { ...anchor } },
      nativeCheckpoints: pinned.map((hash, height) => ({
        version: '1', token: 'snapshot', status: 'confirmed', height: String(height), blockId: reverse(hash),
        snapshot: { tip: reverse(tipRpc), height: String(blocks), service_epoch: 'epoch', generation: '3',
          chain_id: network.signing_chain_id_hex, profile_id: indexProfile, genesis: reverse(genesis) },
      })),
    };
  };
  const blockOne = '00000000' + 'c1'.repeat(28);
  const tip = '00000000' + 'f7'.repeat(28);
  // Open before any block is mined, and at any later tip.
  assert.equal(profileIdentityFailure(report(0, genesis), mainnet, true), undefined);
  assert.equal(profileIdentityFailure(report(7, tip), mainnet, true), undefined);
  // The checkpoint must be the registry's genesis at height 0: not block 1,
  // not the genesis called block 1, and not another block called the genesis.
  assert.equal(profileIdentityFailure(report(7, tip, [genesis, blockOne]), mainnet, true)?.code, 'CHAIN_IDENTITY_MISMATCH');
  assert.equal(profileIdentityFailure({ ...report(7, tip), checkpoint: { height: 1, hash: genesis } }, mainnet, true)?.code,
    'CHAIN_IDENTITY_MISMATCH');
  assert.equal(profileIdentityFailure({ ...report(7, tip), checkpoint: { height: 0, hash: blockOne }, expectedCheckpoint: blockOne },
    mainnet, true)?.code, 'CHAIN_IDENTITY_MISMATCH');
  // The genesis read from the index must be the one pinned, alone.
  assert.equal(profileIdentityFailure({ ...report(7, tip), nativeCheckpoints: report(7, tip, [genesis, blockOne]).nativeCheckpoints },
    mainnet, true)?.code, 'CHECKPOINT_UNAVAILABLE');

  // Testnet keeps block 1: the same report on a testnet profile is refused
  // at height 0, and a testnet with no block 1 is not available.
  const id = profiles.active_profiles.testnet;
  const bundled = hostedVaseNetworkProfile(profiles, id);
  const chain = { genesis: bundled.genesis_rpc_hex, indexProfile: bundled.chronik_index_profile_id, checkpoint: bundled.block_1_rpc_hex };
  const testnetReport = hostedGatewayIdentity(bundled, id, chain);
  const testnet = gatewayChainProfile(bundled, testnetReport);
  assert.equal(checkpointHeight(testnet), 1);
  assert.equal(checkpointHash(testnet), bundled.block_1_rpc_hex);
  assert.equal(profileIdentityFailure(testnetReport, testnet, true), undefined);
  assert.equal(profileIdentityFailure({ ...testnetReport, checkpoint: { height: 0, hash: bundled.genesis_rpc_hex },
    expectedCheckpoint: bundled.genesis_rpc_hex, nativeCheckpoints: testnetReport.nativeCheckpoints.slice(0, 1) }, testnet, true)?.code,
  'CHAIN_IDENTITY_MISMATCH');
  const atGenesis = { chain: 'test', blocks: 0, bestblockhash: bundled.genesis_rpc_hex };
  assert.equal(profileIdentityFailure({ ...testnetReport, rpcBefore: atGenesis, rpcAfter: atGenesis }, testnet, true)?.code,
    'CHECKPOINT_UNAVAILABLE');
  assert.throws(() => withChainIdentity(bundled, { genesisRpc: chain.genesis, genesisChronik: bundled.genesis_chronik_hex,
    indexProfile: chain.indexProfile }), /missing or malformed/);
});

test('the authoritative regtest profile agrees with the independently retained Vase fixture', () => {
  assert.equal(profiles.schema, 'lotus-v2/network-profiles/1');
  assert.equal(regtestProfile.source_commit, vaseFixture.daemon);
  assert.equal(regtestProfile.source_tree, vaseFixture.daemon_tree);
  assert.equal(regtestProfile.native_transaction_version, 7);
  assert.equal(regtestProfile.genesis_rpc_hex, vaseFixture.genesis_rpc_hex);
  assert.equal(regtestProfile.signing_chain_id_hex, vaseFixture.signing_chain_id_hex);
  assert.equal(regtestProfile.native_address_hrp, vaseFixture.address_hrp);
  assert.equal(caip2, `bip122:${vaseFixture.genesis_rpc_hex.slice(0, 32)}`);
  assert.equal(regtestProfile.extension_signing_enabled, false);
  assert.equal(chainId, vaseFixture.signing_chain_id_hex);
  assert(supportedHandshake({ requestedChains: [caip2] }));
  assert(!supportedHandshake({ requestedChains: [foreignCaip2] }));
  assert(!supportedHandshake({ requestedChains: [caip2, foreignCaip2] }));
});

test('matching RPC and Chronik identity yields diagnostic only', () => {
  const observation = fixtureIdentity();
  assert.equal(regtestIdentityFailure(observation), undefined);
  assert.deepEqual(Object.keys(checkConnectIdentity(observation)).sort(), ['code', 'error']);
  assert.equal(checkConnectIdentity(observation).code, 'NATIVE_INTENT_UNAVAILABLE');
});

test('Browser Connect checks the selected capture and refuses a different checkpoint or chain', () => {
  const native = structuredClone(captureFixture);
  Object.assign(native.profile_pins, {
    rpc_genesis_byte_order: 'native', genesis_rpc_hex: genesisDigest,
    caip2: `bip122:${genesisDigest.slice(0, 32)}`,
  });
  native.block_one.rpc_block_id_hex = blockOneDigest;
  const capture = configuredRegtestCapture({ VASE_REGTEST_PROFILE: JSON.stringify(native) });
  const identity = fixtureIdentity(capture);
  assert.equal(pinnedRegtestIdentityFailure(identity, capture), undefined);
  assert.equal(checkConnectIdentity(identity, capture).code, 'NATIVE_INTENT_UNAVAILABLE');
  assert.equal(checkConnectIdentity(undefined, capture).code, 'CHECKPOINT_UNAVAILABLE');

  const foreign = fixtureIdentity();
  assert.equal(checkConnectIdentity(foreign).code, 'NATIVE_INTENT_UNAVAILABLE');
  for (const other of [foreign, fixtureIdentity({ ...capture, checkpoint: { height: 1, hash: foreignGenesis } })]) {
    const failure = checkConnectIdentity(other, capture);
    assert.equal(failure.code, 'CHAIN_IDENTITY_MISMATCH');
    assert.equal(failure.candidateGenesis, genesisDigest);
  }
});

test('the RPC kind and full identifier must match the pinned profile', () => {
  const commissioned = fixtureIdentity();
  const capture = { ...regtestProfile, rpc_chain_kind: 'lotus' };
  const reset = {
    ...commissioned,
    chain: {
      ...commissioned.chain, kind: 'lotus', identifier: `lotus-regtest:${commissioned.rpcGenesis}`,
    },
  };
  assert.equal(profileIdentityFailure(commissioned, regtestProfile, false), undefined);
  assert.equal(profileIdentityFailure(reset, capture, false), undefined);
  for (const [observation, profile] of [
    [commissioned, capture],
    [reset, regtestProfile],
    [{ ...reset, chain: { ...reset.chain, kind: commissioned.chain.kind } }, capture],
    [{ ...reset, chain: { ...reset.chain, identifier: commissioned.chain.identifier } }, capture],
    [{ ...reset, chain: { ...reset.chain, identifier: `lotus-regtest:${foreignGenesis}` } }, capture],
    [reset, { ...capture, rpc_chain_kind: null }],
  ]) {
    assert.equal(profileIdentityFailure(observation, profile, false).code, 'CHAIN_IDENTITY_MISMATCH');
  }

  const wrongCheckpoint = { ...reset, chronikCheckpoint: foreignGenesis };
  assert.equal(profileIdentityFailure(wrongCheckpoint, capture, false).code, 'CHAIN_IDENTITY_MISMATCH');
  const wrongAnchor = { ...reset, explorer: {
    ...reset.explorer, authoritative_anchor: { height: '2', block_id: foreignGenesis },
  } };
  assert.equal(profileIdentityFailure(wrongAnchor, capture, false).code, 'CHECKPOINT_UNAVAILABLE');
});

test('the gateway projects the vocabulary from the qualified profile', () => {
  const commissioned = fixtureIdentity().chain.kind;
  assert.deepEqual(rpcChainDescription(null, foreignGenesis), {
    kind: commissioned, network: 'test', identifier: `${commissioned}-test:${foreignGenesis}`,
  });
  const id = profiles.active_profiles.testnet;
  const admitted = profiles.profiles[id];
  const captured = { ...admitted, rpc_chain_kind: 'lotus' };
  const registry = { ...profiles, profiles: { ...profiles.profiles, [id]: captured } };
  const profile = qualifiedHostedVaseProfile(registry, id, admitted.block_1_rpc_hex);
  const observation = hostedGatewayIdentity(profile, id, {
    genesis: profile.genesis_rpc_hex, indexProfile: profile.chronik_index_profile_id,
    checkpoint: profile.block_1_rpc_hex,
  });
  assert.equal(profileIdentityFailure(observation, profile, true).code, 'CHAIN_IDENTITY_MISMATCH');
  const projected = rpcChainDescription(profile, observation.rpcGenesis);
  assert.deepEqual(projected, {
    kind: 'lotus', network: 'test', identifier: `lotus-test:${profile.genesis_rpc_hex}`,
  });
  Object.assign(observation.chain, projected);
  assert.equal(profileIdentityFailure(observation, gatewayChainProfile(profile, observation), true), undefined);
  assert.equal(rpcChainDescription({ ...profile, rpc_chain_kind: 'other' }, foreignGenesis), undefined);
});

for (const [name, alter] of [
  ['foreign RPC genesis', o => { o.rpcGenesis = foreignGenesis; }],
  ['wire-order RPC genesis', o => { o.rpcGenesis = regtestProfile.genesis_chronik_hex; }],
  ['RPC-order explorer genesis', o => { o.explorer.binding.genesis = regtestProfile.genesis_rpc_hex; }],
  ['wrong RPC signing domain', o => { o.chain.chainid = foreignChainId; }],
  ['wrong Chronik signing domain', o => { o.explorer.binding.chain_id = foreignChainId; }],
  ['unrelated explorer index profile', o => { o.explorer.binding.profile_id = 'ff'.repeat(32); }],
  ['unrelated Chronik block zero', o => { o.chronikGenesis = foreignGenesis; }],
  ['foreign observed checkpoint', o => { o.checkpoint.hash = '12'.repeat(32); }],
  ['foreign Chronik checkpoint', o => { o.chronikCheckpoint = '12'.repeat(32); }],
  ['enabled peer network', o => { o.networkActive = true; }],
]) {
  test(`rejects ${name} with no approval fields`, () => {
    const observation = fixtureIdentity();
    alter(observation);
    const result = checkConnectIdentity(observation);
    assert.equal(result.code, 'CHAIN_IDENTITY_MISMATCH');
    assert(!('result' in result) && !('supportedChains' in result));
  });
}

for (const [name, alter] of [
  ['missing index', o => { delete o.explorer; }],
  ['not-ready index', o => { o.snapshot.ready = false; }],
  ['unstable RPC tip', o => { o.rpcAfter.bestblockhash = '22'.repeat(32); }],
  ['stale explorer', o => { o.explorer.indexed_anchor.height = '1'; }],
  ['stale compact index', o => { o.snapshot.snapshot.tip = '12'.repeat(32); }],
  ['RPC-order Chronik tip', o => { o.snapshot.snapshot.tip = o.rpcBefore.bestblockhash; }],
  ['absent operator checkpoint', o => { delete o.expectedCheckpoint; }],
  ['malformed operator checkpoint', o => { o.expectedCheckpoint = { toString: null }; }],
]) {
  test(`rejects ${name}`, () => {
    const observation = fixtureIdentity();
    alter(observation);
    assert.equal(checkConnectIdentity(observation).code, 'CHECKPOINT_UNAVAILABLE');
  });
}

function addNativeCheckpoints(observation, genesis, checkpoint) {
  const { explorer } = observation;
  Object.assign(explorer, { service_epoch: 'test-epoch', generation: '8' });
  const view = {
    ...explorer.binding, tip: explorer.indexed_anchor.block_id, height: explorer.indexed_anchor.height,
    service_epoch: explorer.service_epoch, generation: explorer.generation,
  };
  observation.nativeCheckpoints = [genesis, checkpoint].map((blockId, height) => ({
    blockId, height: String(height), status: 'confirmed', version: '1',
    token: 'test-snapshot', snapshot: { ...view },
  }));
  delete observation.snapshot;
  delete observation.chronikGenesis;
  delete observation.chronikCheckpoint;
}

test('private testnet review requires its exact network and a connected peer', () => {
  const { genesis_rpc_hex: genesis, signing_chain_id_hex: signing, native_address_hrp: hrp,
    genesis_chronik_hex: wire, chronik_index_profile_id: index } = selectTestnetReviewProfile(
    'lotus-v2-testnet-placeholder-5e8fa08f');
  const profile = selectTestnetReviewProfile('lotus-v2-testnet-placeholder-5e8fa08f');
  const observation = fixtureIdentity();
  Object.assign(observation, { networkActive: true, peerCount: 1, addressHrp: hrp, rpcGenesis: genesis });
  Object.assign(observation.chain, { genesis, chainid: signing, network: 'test', identifier: 'lotus-v2-test:' + genesis });
  observation.rpcBefore.chain = observation.rpcAfter.chain = 'test';
  Object.assign(observation.explorer.binding, { chain_id: signing, genesis: wire, profile_id: index });
  addNativeCheckpoints(observation, wire, Buffer.from(observation.checkpoint.hash, 'hex').reverse().toString('hex'));

  assert.equal(profileIdentityFailure(observation, profile, true), undefined);
  assert.equal(checkConnectIdentity(observation).code, 'CHECKPOINT_UNAVAILABLE');
  observation.peerCount = 0;
  assert.equal(profileIdentityFailure(observation, profile, true).code, 'CHAIN_IDENTITY_MISMATCH');
  assert.throws(() => selectTestnetReviewProfile('lotus-v2-regtest-5e8fa08f'));
  assert.throws(() => selectTestnetReviewProfile('lotus-v2-public-testnet-1'));
});

test('the private live gateway serves a native-order review without enabling wallet access', async t => {
  const id = 'private-native-review-fixture';
  const profile = {
    status: 'provisional-daemon',
    rpc_chain_kind: 'lotus', rpc_network: 'test', rpc_genesis_byte_order: 'native',
    native_address_hrp: 'txpi', source_commit: 'cd'.repeat(20),
    owner_approved: false, release_eligible: false, extension_signing_enabled: false,
    genesis_rpc_hex: genesisDigest, genesis_chronik_hex: genesisDigest,
    signing_chain_id_hex: foreignChainId, chronik_index_profile_id: 'ab'.repeat(32),
  };
  const excluded = {
    'wrong-order': { rpc_genesis_byte_order: 'unknown' },
    'wrong-genesis': { genesis_rpc_hex: reverse(genesisDigest) },
    'malformed-genesis': { genesis_rpc_hex: 'short', genesis_chronik_hex: 'short' },
    'proposal-only': { status: 'proposal-owner-approval-required' },
    'owner-approved': { owner_approved: true },
    'release-eligible': { release_eligible: true },
    'extension-enabled': { extension_signing_enabled: true },
  };
  const registry = { ...testnetRegistry, profiles: {
    [id]: profile,
    ...Object.fromEntries(Object.entries(excluded).map(([name, change]) => [name, { ...profile, ...change }])),
  } };
  // The synthetic row exists only in child test processes.
  const registryUrl = new URL('../../../docs/lotus/network-profiles/release-testnet-review/profiles-v1.json', import.meta.url);
  const loadRegistry = 'data:text/javascript,' + encodeURIComponent(`
    import { registerHooks } from 'node:module';
    registerHooks({ load(url, context, nextLoad) {
      if (url === ${JSON.stringify(registryUrl.href)}) {
        return { format: 'json', source: ${JSON.stringify(JSON.stringify(registry))}, shortCircuit: true };
      }
      return nextLoad(url, context);
    } });
  `);

  const bytes = hash => Buffer.from(hash, 'hex');
  const genesis = bytes(genesisDigest);
  const blockOne = bytes(blockOneDigest);
  const binding = { genesis, chainId: bytes(profile.signing_chain_id_hex), profileId: bytes(profile.chronik_index_profile_id) };
  const anchor = { height: 1n, blockId: blockOne };
  const serviceEpoch = Buffer.alloc(16, 1);
  const snapshot = { ...binding, tip: blockOne, height: 1n, serviceEpoch, generation: 1n };
  let checkpointObserved = blockOneDigest;
  const upstream = createServer(async (request, response) => {
    const [path, search] = request.url.split('?');
    if (path === '/') {
      let body = '';
      for await (const chunk of request) body += chunk;
      const { method, params } = JSON.parse(body);
      response.end(JSON.stringify({ result: {
        getblockchaininfo: { chain: 'test', blocks: 1, bestblockhash: blockOneDigest },
        getchainconfig: { version: 1, address: { nativehrp: 'txpi' }, chain: {
          family: 'bitcoin', kind: 'lotus', network: 'test', identifier: 'lotus-test:' + genesisDigest,
          genesis: genesisDigest, chainid: profile.signing_chain_id_hex,
        } },
        getnetworkinfo: { networkactive: true, connections: 1 },
        getblockhash: params?.[0] === 0 ? genesisDigest : checkpointObserved,
      }[method] }));
      return;
    }
    response.setHeader('content-type', 'application/x-protobuf');
    if (path === '/status') {
      response.end(LotusProto.LotusStatusResponse.encode({
        ...LotusProto.LotusStatusResponse.decode(new Uint8Array()),
        ready: true, binding, indexedAnchor: anchor, authoritativeAnchor: anchor, serviceEpoch, generation: 1n,
      }).finish());
      return;
    }
    const height = /^\/explorer\/blocks\/by-height\/([01])$/.exec(path)?.[1];
    if (height === '0' || (height === '1' && new URLSearchParams(search).get('snapshot_token') === 'private-review-fixture')) {
      const blockId = height === '0' ? genesis : blockOne;
      response.end(LotusProto.LotusBlockResponse.encode({
        snapshot, snapshotToken: 'private-review-fixture',
        coverage: { fromHeight: 0n, throughHeight: 1n, complete: true, scope: 'canonical_confirmed' },
        block: { headerWire: new Uint8Array(), bodyAvailability: 'complete', finality: 'unknown',
          summary: { blockId, prevId: genesis, height: BigInt(height), time: 1n, size: 134n,
            txCount: 1, confirmations: 1n, status: 'confirmed' } },
      }).finish());
      return;
    }
    response.writeHead(404).end();
  }).listen(0, '127.0.0.1');
  t.after(() => upstream.close());
  const portHolder = createServer().listen(0, '127.0.0.1');
  await Promise.all([once(upstream, 'listening'), once(portHolder, 'listening')]);
  const port = portHolder.address().port;
  await promisify(portHolder.close.bind(portHolder))();
  const origin = `http://127.0.0.1:${port}`;
  const out = await mkdtemp(resolve(vaseRoot, 'tests', '.native-review-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  const cookie = resolve(out, '.cookie');
  await writeFile(cookie, '__cookie__:disposable');
  await writeFile(resolve(out, 'testnet-status.html'), '<h1>Private review fixture</h1>');
  const gateway = spawn(process.execPath, ['--import', loadRegistry, 'scripts/live-server.mjs'], {
    cwd: vaseRoot,
    env: {
      PATH: process.env.PATH,
      VASE_TESTNET_COOKIE: cookie, VASE_TESTNET_CHECKPOINT: blockOneDigest, VASE_LIVE_OUT_DIR: out,
      VITE_VASE_TESTNET_REVIEW_PROFILE: id, VITE_VASE_LIVE_PORT: String(port),
      VASE_RPC_PORT: String(upstream.address().port), VASE_CHRONIK_PORT: String(upstream.address().port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exit = once(gateway, 'exit');
  t.after(async () => { gateway.kill(); await exit; });
  let log = '';
  gateway.stdout.on('data', chunk => { log += chunk; });
  gateway.stderr.on('data', chunk => { log += chunk; });
  let response;
  for (let i = 0; i < 100 && gateway.exitCode === null; i++) {
    response = await fetch(origin + '/node-profile').catch(() => undefined);
    if (response) break;
    await delay(25);
  }
  assert.equal(response?.status, 200, log);
  const identity = await response.json();
  assert.equal(identity.profileId, id);
  assert.equal(identity.walletPayments, undefined);
  assert.deepEqual(identity.checkpoint, { height: 1, hash: blockOneDigest });
  assert.equal(profileIdentityFailure(identity, gatewayChainProfile(profile, identity), true), undefined);
  assert.throws(() => gatewayChainProfile(profile, {
    ...identity, expectedIdentity: { ...identity.expectedIdentity, genesisChronik: reverse(genesisDigest) },
  }), /missing or malformed/);
  const status = await fetch(origin + testnetStatusEntry(id, blockOneDigest));
  assert.equal(status.status, 200);
  assert.match(await status.text(), /Private review fixture/);
  for (const path of [
    testnetStatusEntry('wrong-review', blockOneDigest),
    testnetStatusEntry(id, reverse(blockOneDigest)),
    '/connect.html',
    '/api/v1/chronik/status',
  ]) {
    assert.equal((await fetch(origin + path)).status, 404, path);
  }
  assert.equal((await fetch(origin + '/api/v1/chronik/broadcast-tx', { method: 'POST' })).status, 404);
  checkpointObserved = reverse(blockOneDigest);
  assert.equal((await fetch(origin + '/node-profile')).status, 503);

  await promisify(execFile)(process.execPath, ['--import', loadRegistry, '--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { selectTestnetReviewProfile, selectVaseTestnetProfile } from './src/testnet-review-profile.js';
    assert.equal(selectTestnetReviewProfile(${JSON.stringify(id)}).rpc_genesis_byte_order, 'native');
    for (const id of ${JSON.stringify([...Object.keys(excluded), 'unknown', 'constructor'])}) {
      assert.throws(() => selectTestnetReviewProfile(id), /exact provisional Lotus testnet/);
    }
    assert.throws(() => selectVaseTestnetProfile(${JSON.stringify(id)}, true), /qualified public testnet/);
  `], { cwd: vaseRoot });
});

test('native-order peer RPC checks the native Chronik snapshot alone', () => {
  const profile = testnetRegistry.profiles['lotus-v2-public-testnet-1'];
  const observation = fixtureIdentity();
  const genesis = profile.genesis_rpc_hex;
  const signing = profile.signing_chain_id_hex;
  const index = profile.chronik_index_profile_id;
  const reverse = hash => Buffer.from(hash, 'hex').reverse().toString('hex');
  Object.assign(observation, {
    networkActive: true, peerCount: 1, addressHrp: profile.native_address_hrp,
    rpcGenesis: genesis,
  });
  Object.assign(observation.chain, { genesis, chainid: signing, network: 'test', identifier: 'lotus-v2-test:' + genesis });
  observation.rpcBefore.chain = observation.rpcAfter.chain = 'test';
  const tip = observation.rpcAfter.bestblockhash;
  Object.assign(observation.explorer.binding, { chain_id: signing, genesis, profile_id: index });
  for (const anchor of [observation.explorer.indexed_anchor, observation.explorer.authoritative_anchor]) anchor.block_id = tip;
  addNativeCheckpoints(observation, genesis, observation.checkpoint.hash);

  assert.equal(profileIdentityFailure(observation, profile, true), undefined);
  assert.equal(profileIdentityFailure(observation, { ...profile, rpc_genesis_byte_order: 'unknown' }, true).code,
    'CHAIN_IDENTITY_MISMATCH');
  for (const alter of [
    entry => { entry.blockId = reverse(observation.checkpoint.hash); },
    entry => { entry.token = 'another-snapshot'; },
    entry => { entry.snapshot.service_epoch = 'previous-process'; },
    entry => { entry.snapshot.generation = '7'; },
    entry => { entry.snapshot.profile_id = 'f'.repeat(64); },
    entry => { entry.snapshot.tip = reverse(tip); },
  ]) {
    const wrongCheckpoint = structuredClone(observation);
    alter(wrongCheckpoint.nativeCheckpoints[1]);
    assert.equal(profileIdentityFailure(wrongCheckpoint, profile, true).code, 'CHECKPOINT_UNAVAILABLE');
  }
  observation.explorer.indexed_anchor.block_id = reverse(tip);
  assert.equal(profileIdentityFailure(observation, profile, true).code, 'CHECKPOINT_UNAVAILABLE');
  assert.throws(() => selectTestnetReviewProfile('lotus-v2-public-testnet-1'));
});

test('the loopback gateway picks up new RPC authentication after a daemon restart', async t => {
  const directory = await mkdtemp(resolve('tests', '.cookie-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cookie = resolve(directory, '.cookie');
  const authorization = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:42457/');
    authorization.push(options.headers.authorization);
    return Response.json({ error: null, result: 'regtest' });
  });
  for (const name of [
    'VITE_VASE_HOSTED_TESTNET',
    'VITE_VASE_TESTNET_REVIEW_PROFILE',
    'VITE_VASE_TESTNET_REVIEW_CHECKPOINT',
    'VASE_NODE_RELAY_ORIGIN',
    'VASE_TESTNET_COOKIE',
    'VASE_TESTNET_CHECKPOINT',
  ]) {
    const previous = process.env[name];
    delete process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  for (const [name, value] of Object.entries({
    VASE_RPC_PORT: '42457',
    VASE_REGTEST_COOKIE: cookie,
    VASE_REGTEST_CHECKPOINT: fixtureIdentity().expectedCheckpoint,
  })) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  const { rpc } = await import('../scripts/lab-node.mjs');
  for (const value of ['__cookie__:fixture-before', '__cookie__:fixture-after']) {
    await writeFile(cookie, value, { mode: 0o600 });
    assert.equal(await rpc('getblockchaininfo'), 'regtest');
    assert.equal(authorization.at(-1), `Basic ${Buffer.from(value).toString('base64')}`);
  }
  assert.notEqual(authorization[0], authorization[1]);
});

// A regtest node and its Chronik over HTTP. `blocksAfter(read, chainReads)` says how many blocks arrive once `read`
// has been answered, and `blocksBehind(chainReads)` how far Chronik is behind the node. `chainReads` counts how often
// the chain tip was read. The check runs in its own process.
async function checkLabNode(t, { blocksAfter = () => 0, blocksBehind = () => 0, indexProfile = captureFixture.profile_pins.chronik_index_profile_id } = {}) {
  const pins = captureFixture.profile_pins;
  const bytes = hash => Buffer.from(hash, 'hex');
  const blockId = height => [genesisDigest, blockOneDigest][height] ?? Buffer.alloc(32, height).toString('hex');
  const identity = fixtureIdentity({ profile: pins, checkpoint: { height: 1, hash: captureFixture.block_one.rpc_block_id_hex } });
  let height = 2;
  let chainReads = 0;
  const indexHeight = () => height - blocksBehind(chainReads);
  const answers = {
    getchainconfig: () => ({ version: 1, chain: identity.chain, address: { nativehrp: identity.addressHrp } }),
    getnetworkinfo: () => ({ networkactive: false, connections: 0 }),
    getblockhash: ([at]) => reverse(blockId(at)),
    getsnowstorminfo: () => ({ enabled: false }),
    getblockchaininfo: () => {
      chainReads += 1;
      return { chain: 'regtest', blocks: height, bestblockhash: reverse(blockId(height)) };
    },
  };
  const server = createServer(async (req, res) => {
    let read = new URL(req.url, 'http://127.0.0.1').pathname;
    if (req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { method, params } = JSON.parse(Buffer.concat(chunks).toString());
      read = method;
      res.writeHead(200, { 'content-type': json }).end(JSON.stringify({ error: null, result: answers[method](params) }));
    } else if (read === '/status') {
      const anchor = { height: BigInt(indexHeight()), blockId: bytes(blockId(indexHeight())) };
      res.writeHead(200, { 'content-type': protobuf }).end(LotusProto.LotusStatusResponse.encode({
        ...LotusProto.LotusStatusResponse.decode(new Uint8Array()),
        ready: true, indexedAnchor: anchor, authoritativeAnchor: anchor, serviceEpoch: Buffer.alloc(16, 2), generation: 3n,
        binding: { chainId: bytes(pins.signing_chain_id_hex), genesis: bytes(genesisDigest), profileId: bytes(indexProfile) },
      }).finish());
    } else {
      const at = Number(/^\/block\/([01])$/.exec(read)?.[1]);
      res.writeHead(200, { 'content-type': protobuf }).end(CoreProto.Block.encode({
        ...CoreProto.Block.decode(new Uint8Array()),
        blockInfo: {
          ...CoreProto.BlockInfo.decode(new Uint8Array()), hash: bytes(blockId(at)), height: at,
          sumInputSats: '0', sumCoinbaseOutputSats: '0', sumNormalOutputSats: '0', sumBurnedSats: '0',
        },
      }).finish());
    }
    height += blocksAfter(read, chainReads);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const directory = await mkdtemp(resolve('tests', '.cookie-test-'));
  t.after(async () => {
    server.close();
    await rm(directory, { recursive: true, force: true });
  });
  const cookie = resolve(directory, '.cookie');
  await writeFile(cookie, '__cookie__:fixture', { mode: 0o600 });
  const port = String(server.address().port);
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
    import { checkIdentity } from './scripts/lab-node.mjs';
    console.log(JSON.stringify(await checkIdentity().catch(({ message }) => ({ message }))));
  `], {
    cwd: vaseRoot,
    env: { PATH: process.env.PATH, VASE_RPC_PORT: port, VASE_CHRONIK_PORT: port, VASE_REGTEST_COOKIE: cookie,
      VASE_REGTEST_PROFILE: JSON.stringify(captureFixture) },
  });
  const { message, rpcAfter } = JSON.parse(stdout);
  return { message, height: rpcAfter?.blocks, chainReads };
}

test('a block that arrives during the network check is read again on the new tip', async t => {
  assert.deepEqual(await checkLabNode(t), { message: undefined, height: 2, chainReads: 2 });
  for (const [when, blocks] of [['getblockchaininfo', 1], ['/status', 1], ['getblockchaininfo', 3]]) {
    const blocksAfter = (read, chainReads) => read === when && chainReads === 1 ? blocks : 0;
    assert.deepEqual(await checkLabNode(t, { blocksAfter }), { message: undefined, height: 2 + blocks, chainReads: 4 }, when);
  }
  assert.deepEqual(await checkLabNode(t, { blocksBehind: chainReads => chainReads === 1 ? 1 : 0 }),
    { message: undefined, height: 2, chainReads: 4 }, 'Chronik has the block a moment later');
  const everyTime = await checkLabNode(t, { blocksAfter: read => read === '/status' ? 1 : 0 });
  assert.match(everyTime.message, /could not be verified/);
  assert.equal(everyTime.chainReads, 6);
  const stuckIndex = await checkLabNode(t, { blocksBehind: () => 1 });
  assert.match(stuckIndex.message, /could not be verified/);
  assert.equal(stuckIndex.chainReads, 6);
});

test('a node with the wrong index fails at once, whether or not a block arrives', async t => {
  for (const blocks of [0, 1]) {
    const result = await checkLabNode(t, { indexProfile: 'cd'.repeat(32),
      blocksAfter: (read, chainReads) => read === '/status' && chainReads === 1 ? blocks : 0 });
    assert.match(result.message, blocks ? /could not be verified/ : /do not match/);
    assert.equal(result.chainReads, 2);
  }
});

test('hosted gateway runtime identity upgrades cleanly between native and reverse-native orders', async t => {
  const id = profiles.active_profiles.testnet;
  const bundled = selectVaseTestnetProfile(id, true);
  assert.equal(bundled.rpc_genesis_byte_order, 'reverse-native');
  const chronikGenesis = '14' + 'c3'.repeat(27) + '00000000';
  const chronikBlockOne = '42' + '8b'.repeat(29) + '0000';
  const chronikTip = '5d'.repeat(31) + 'f1';
  const indexProfile = '16' + '9e'.repeat(31);
  const bytes = hash => Buffer.from(hash, 'hex');
  const binding = { chainId: bytes(bundled.signing_chain_id_hex), genesis: bytes(chronikGenesis), profileId: bytes(indexProfile) };
  const anchor = { height: 7n, blockId: bytes(chronikTip) };
  const serviceEpoch = Buffer.alloc(16, 2);
  const snapshot = { ...binding, tip: anchor.blockId, height: anchor.height, serviceEpoch, generation: 3n };
  const coverage = { fromHeight: 0n, throughHeight: 7n, complete: true, scope: 'canonical_confirmed' };

  const chronikServer = createServer((req, res) => {
    const proto = data => res.writeHead(200, { 'content-type': protobuf }).end(data);
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    if (pathname === '/status') {
      return proto(LotusProto.LotusStatusResponse.encode({
        ...LotusProto.LotusStatusResponse.decode(new Uint8Array()),
        ready: true, binding, indexedAnchor: anchor, authoritativeAnchor: anchor, serviceEpoch, generation: 3n,
      }).finish());
    }
    const height = /^\/explorer\/blocks\/by-height\/([01])$/.exec(pathname)?.[1];
    if (height !== undefined) {
      const blockId = height === '0' ? bytes(chronikGenesis) : bytes(chronikBlockOne);
      return proto(LotusProto.LotusBlockResponse.encode({
        snapshot, coverage, snapshotToken: 'direct-chronik-order-token',
        block: {
          headerWire: new Uint8Array(), bodyAvailability: 'complete', finality: 'unknown',
          summary: { blockId, prevId: bytes(chronikGenesis), height: BigInt(height), time: 1n, size: 134n,
            txCount: 1, confirmations: 7n, status: 'confirmed' },
        },
      }).finish());
    }
    res.writeHead(404).end();
  }).listen(0, '127.0.0.1');
  t.after(() => chronikServer.close());
  await once(chronikServer, 'listening');
  const chronikOrigin = `http://127.0.0.1:${chronikServer.address().port}`;

  for (const order of ['reverse-native', 'native']) {
    const formatRpc = hash => order === 'reverse-native' ? reverse(hash) : hash;
    const expectedGenesisRpc = formatRpc(chronikGenesis);
    const expectedBlockOneRpc = formatRpc(chronikBlockOne);
    const expectedTipRpc = formatRpc(chronikTip);
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
      import { checkIdentity } from './scripts/lab-node.mjs';
      console.log(JSON.stringify(await checkIdentity()));
    `], {
      cwd: vaseRoot,
      env: {
        PATH: process.env.PATH,
        VITE_VASE_HOSTED_TESTNET: '1',
        VITE_VASE_TESTNET_REVIEW_PROFILE: id,
        VASE_CHRONIK_ORIGIN: chronikOrigin,
        VASE_GENESIS_CHRONIK: chronikGenesis,
        VASE_INDEX_PROFILE: indexProfile,
        VASE_TESTNET_CHECKPOINT: expectedBlockOneRpc,
        VASE_RPC_GENESIS_BYTE_ORDER: order,
      },
    });
    const identity = JSON.parse(stdout);
    assert.equal(identity.rpcGenesis, expectedGenesisRpc);
    assert.equal(identity.chain.genesis, expectedGenesisRpc);
    assert.equal(identity.checkpoint.hash, expectedBlockOneRpc);
    assert.equal(identity.rpcAfter.bestblockhash, expectedTipRpc);
    assert.equal(identity.explorer.binding.genesis, chronikGenesis);
    assert.equal(identity.nativeCheckpoints[1].blockId, chronikBlockOne);
    assert.equal(identity.expectedIdentity.rpcGenesisByteOrder, order);
    const adopted = gatewayChainProfile(bundled, identity);
    assert.equal(adopted.rpc_genesis_byte_order, order);
    assert.equal(adopted.genesis_rpc_hex, expectedGenesisRpc);
    assert.equal(adopted.genesis_chronik_hex, chronikGenesis);
    assert.equal(profileIdentityFailure(identity, adopted, true), undefined);
  }
});

test('local reset regtest with reverse-native RPC keeps Lotus/ commitment domain', async t => {
  const pins = captureFixture.profile_pins;
  assert.equal(pins.rpc_chain_kind, 'lotus');
  assert.equal(pins.rpc_genesis_byte_order, 'reverse-native');
  const identity = fixtureIdentity({
    profile: pins,
    checkpoint: { height: 1, hash: captureFixture.block_one.rpc_block_id_hex },
  });
  const origin = 'http://127.0.0.1:4181';
  const bytes = hash => Buffer.from(hash, 'hex');
  const blockOne = bytes(blockOneDigest);
  const binding = {
    genesis: bytes(genesisDigest), profileId: bytes(pins.chronik_index_profile_id),
    chainId: bytes(pins.signing_chain_id_hex),
  };
  const snapshot = { ...binding, tip: blockOne, height: 1n, serviceEpoch: Buffer.alloc(16, 1), generation: 1n };
  const coverage = { fromHeight: 0n, throughHeight: 1n, complete: true, scope: 'canonical_confirmed' };
  const proto = data => new Response(data, { headers: { 'content-type': protobuf } });
  const vite = await startVite();
  t.after(() => vite.close());
  const restore = ['location', 'localStorage'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  t.after(() => {
    for (const [key, descriptor] of restore) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  Object.defineProperty(globalThis, 'location', { value: new URL(origin), configurable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null }, configurable: true });
  t.mock.method(globalThis, 'fetch', async input => {
    const { pathname } = new URL(input, origin);
    if (pathname === '/node-profile') return Response.json(identity);
    if (pathname === '/api/v1/chronik/explorer/blocks/by-height/1') {
      return proto(LotusProto.LotusBlockResponse.encode({
        snapshot, coverage, snapshotToken: 'local-reset-reverse',
        block: { headerWire: new Uint8Array(), bodyAvailability: 'complete', finality: 'unknown',
          summary: { blockId: blockOne, prevId: binding.genesis, height: 1n, time: 1n, size: 134n,
            txCount: 1, confirmations: 1n, status: 'confirmed' } },
      }).finish());
    }
    if (pathname === '/api/v1/chronik/branches/utxos' || pathname === '/api/v1/chronik/branches/outputs') {
      return proto(LotusProto.BranchQueryResponse.encode({
        ...LotusProto.BranchQueryResponse.decode(new Uint8Array()),
        snapshot, coverage, snapshotToken: 'local-reset-reverse', exhausted: true,
      }).finish());
    }
    return new Response(null, { status: 404 });
  });
  const { openVaseWallet } = await vite.ssrLoadModule('/src/live-wallet.js');
  const wallet = await openVaseWallet(new Uint8Array(32).fill(5));
  assert.equal(wallet.chain.hash.tagPrefix, 'Lotus/');
  assert.equal(wallet.chain.chainId, pins.signing_chain_id_hex);
});
