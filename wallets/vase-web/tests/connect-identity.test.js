import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import vaseFixture from '../../../sdk/fixtures/vase-v2-regtest/1.json' with { type: 'json' };
import profiles from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };
import testnetRegistry from '../../../docs/lotus/network-profiles/release-testnet-review/profiles-v1.json' with { type: 'json' };
import { checkConnectIdentity, profileIdentityFailure, regtestIdentityFailure, regtestProfile, rpcChainDescription } from '../src/connect-check.js';
import { caip2, chainId, supportedHandshake } from '../src/protocol.js';
import { gatewayChainProfile, hostedPaymentBuildMarker, hostedVaseNetworkProfile, qualifiedHostedVaseProfile, selectTestnetReviewProfile, selectVaseTestnetProfile, withChainIdentity } from '../src/testnet-review-profile.js';
import { fixtureIdentity, hostedGatewayIdentity } from './connect-fixture.js';
import { retryNativeIndexRead } from '../scripts/loopback-node-fetch.mjs';

const foreignGenesis = 'c3'.repeat(32);
const foreignChainId = '3c'.repeat(32);
const foreignCaip2 = `bip122:${foreignGenesis.slice(0, 32)}`;

test('native index retry recovers contention without changing other errors or masking an outage', async () => {
  const unavailable = () => Response.json({ error: { code: 'index_unavailable' } }, { status: 503 });
  let attempts = 0;
  const recovered = await retryNativeIndexRead(async () => ++attempts === 1 ? unavailable() : Response.json({ ready: true }));
  assert.equal(attempts, 2);
  assert.deepEqual(await recovered.json(), { ready: true });

  attempts = 0;
  const exhausted = await retryNativeIndexRead(async () => { attempts++; return unavailable(); });
  assert.equal(attempts, 5);
  assert.equal(exhausted.status, 503);
  assert.deepEqual(await exhausted.json(), { error: { code: 'index_unavailable' } });

  for (const failure of [Response.json({ error: { code: 'stale_snapshot' } }, { status: 409 }), new Response('outage', { status: 503 })]) {
    attempts = 0;
    assert.equal(await retryNativeIndexRead(async () => { attempts++; return failure; }), failure);
    assert.equal(attempts, 1);
  }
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
  assert.equal(chainProfile.genesis_chronik_hex, reset.genesis);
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
