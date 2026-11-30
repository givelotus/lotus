import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import vaseFixture from '../../../sdk/fixtures/vase-v2-regtest/1.json' with { type: 'json' };
import profiles from '../../../docs/lotus-v2/network-profiles/v1.json' with { type: 'json' };
import testnetRegistry from '../../../docs/lotus-v2/network-profiles/release-testnet-review/profiles-v1.json' with { type: 'json' };
import collaboratorRegistry from '../../../docs/lotus-v2/network-profiles/collaborator-testnet/profiles-testnet-2-v1.json' with { type: 'json' };
import { checkConnectIdentity, profileIdentityFailure, regtestIdentityFailure, regtestProfile } from '../src/connect-check.js';
import { caip2, chainId, supportedHandshake } from '../src/protocol.js';
import { hostedPaymentBuildMarker, qualifiedHostedVaseProfile, selectTestnetReviewProfile, selectVaseTestnetProfile } from '../src/testnet-review-profile.js';
import { fixtureIdentity } from './connect-fixture.js';

const devnet = profiles.profiles[profiles.active_profiles.devnet];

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
    assert.deepEqual(await (await fetchLoopbackNode(base + '/v2/status')).json(), { ok: true });
    await assert.rejects(fetchLoopbackNode('https://not-used.example/'), /loopback/);
  `;
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e', source], {
    env: { ...process.env, NODE_USE_ENV_PROXY: '1', HTTP_PROXY: `http://127.0.0.1:${proxy.address().port}`, NO_PROXY: '' },
  });
  assert.deepEqual(sent, [
    { path: '/', auth: 'Basic disposable', length: '2', body: '{}' },
    { path: '/v2/status', auth: undefined, length: undefined, body: '' },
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
    VITE_VASE_TESTNET_REVIEW_CHECKPOINT: 'f1'.repeat(32),
  }), /qualified public testnet/);
});

test('Vase hosted builds use the canonical admitted profile and cannot select a provisional one', () => {
  const id = 'lotus-v2-public-testnet-1';
  const provisional = 'lotus-v2-testnet-placeholder-5e8fa08f';
  assert.equal(selectVaseTestnetProfile(provisional, false).owner_approved, false);
  assert.throws(() => selectVaseTestnetProfile(provisional, true), /qualified public testnet/);
  assert.throws(() => selectVaseTestnetProfile(undefined, true), /qualified public testnet/);

  // Model the shape of a future approved row in memory. No build or gateway
  // consumes this fixture as a trusted registry.
  const profile = {
    ...testnetRegistry.profiles[id], status: 'implemented-testnet', owner_approved: true, release_eligible: true,
    source_commit: 'c'.repeat(40), source_tree: 'e'.repeat(40), daemon_sha256: 'a'.repeat(64),
    block_1_rpc_hex: 'bc'.repeat(32),
  };
  const checkpoint = profile.block_1_rpc_hex;
  const registry = { schema: profiles.schema, active_profiles: { testnet: id }, profiles: { [id]: profile } };
  assert.deepEqual(qualifiedHostedVaseProfile(registry, id, checkpoint), profile);
  assert.throws(() => qualifiedHostedVaseProfile(registry, id, 'ab'.repeat(32)), /checkpoint differs/);
  for (const change of [
    { owner_approved: false }, { release_eligible: false }, { extension_signing_enabled: true },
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
  assert(!supportedHandshake({ requestedChains: [devnet.caip2] }));
  assert(!supportedHandshake({ requestedChains: [caip2, devnet.caip2] }));
});

test('matching RPC and Chronik identity yields diagnostic only', () => {
  const observation = fixtureIdentity();
  assert.equal(regtestIdentityFailure(observation), undefined);
  assert.deepEqual(Object.keys(checkConnectIdentity(observation)).sort(), ['code', 'error']);
  assert.equal(checkConnectIdentity(observation).code, 'NATIVE_INTENT_UNAVAILABLE');
});

for (const [name, alter] of [
  ['development genesis', o => { o.rpcGenesis = devnet.genesis_rpc_hex; }],
  ['wire-order RPC genesis', o => { o.rpcGenesis = regtestProfile.genesis_chronik_hex; }],
  ['RPC-order explorer genesis', o => { o.explorer.binding.genesis = regtestProfile.genesis_rpc_hex; }],
  ['wrong RPC signing domain', o => { o.chain.chainid = devnet.signing_chain_id_hex; }],
  ['wrong Chronik signing domain', o => { o.explorer.binding.chain_id = devnet.signing_chain_id_hex; }],
  ['unrelated explorer index profile', o => { o.explorer.binding.profile_id = 'ff'.repeat(32); }],
  ['unrelated Chronik block zero', o => { o.chronikGenesis = devnet.genesis_rpc_hex; }],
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

test('Vase accepts the staged collaborator profile for private status only', () => {
  const id = 'lotus-v2-testnet-placeholder-a6d79759-stake-trial';
  const profile = selectVaseTestnetProfile(id, false);
  assert.deepEqual(profile, collaboratorRegistry.profiles[id]);
  const observation = fixtureIdentity();
  Object.assign(observation, {
    networkActive: true, peerCount: 1, addressHrp: profile.native_address_hrp, rpcGenesis: profile.genesis_rpc_hex,
  });
  Object.assign(observation.chain, {
    genesis: profile.genesis_rpc_hex, chainid: profile.signing_chain_id_hex, network: 'test',
    identifier: 'lotus-v2-test:' + profile.genesis_rpc_hex,
  });
  observation.rpcBefore.chain = observation.rpcAfter.chain = 'test';
  Object.assign(observation.explorer.binding, {
    chain_id: profile.signing_chain_id_hex, genesis: profile.genesis_chronik_hex,
    profile_id: profile.chronik_index_profile_id,
  });
  const checkpoint = observation.checkpoint.hash;
  addNativeCheckpoints(observation, profile.genesis_chronik_hex,
    Buffer.from(checkpoint, 'hex').reverse().toString('hex'));

  assert.equal(profileIdentityFailure(observation, profile, true), undefined);
  assert.throws(() => selectVaseTestnetProfile(id, true, checkpoint), /qualified public testnet/);
  assert.throws(() => hostedPaymentBuildMarker({ VITE_VASE_HOSTED_PAYMENTS: '1', VITE_VASE_HOSTED_TESTNET: '1',
    VITE_VASE_TESTNET_REVIEW_PROFILE: id, VITE_VASE_TESTNET_REVIEW_CHECKPOINT: checkpoint,
  }), /qualified public testnet/);
  observation.expectedCheckpoint = 'fa'.repeat(32);
  assert.equal(profileIdentityFailure(observation, profile, true).code, 'CHAIN_IDENTITY_MISMATCH');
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
