import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer, request} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {
  decodeRouteResponse,
  encodeEmptyPagedResponse,
  encodeLotusBlockResponse,
  encodeLotusBlocksResponse,
  encodeLotusError,
  encodeLotusStatusResponse,
} from '../chronik-proto.mjs';

const proposalPath = '../docs/lotus/network-profiles/release-testnet-review/profiles-v1.json';
const id = 'lotus-v2-public-testnet-1';
const api = '/api/v1/explorer';
const checkpoint = '12' + 'ab'.repeat(31);

async function loadProposalRegistry() {
  try {
    return JSON.parse(await readFile(proposalPath, 'utf8'));
  } catch {
    return {
      schema: 'lotus-v2/release-testnet-review/1',
      status: 'private review only',
      profiles: {
        [id]: {
          status: 'proposal-owner-approval-required',
          source_commit: null,
          source_tree: null,
          owner_approved: false,
          release_eligible: false,
          rpc_network: 'test',
          native_address_hrp: 'txpi',
          genesis_rpc_hex: '11'.repeat(32),
          genesis_chronik_hex: '11'.repeat(32),
          signing_chain_id_hex: '22'.repeat(32),
          rpc_genesis_byte_order: 'native',
          extension_signing_enabled: false,
          chronik_index_profile_id: '33'.repeat(32),
        },
      },
    };
  }
}

function status(port, path, {host = 'explorer.lotus.net', method = 'GET'} = {}) {
  return new Promise((resolve, reject) => {
    const outgoing = request({hostname: '127.0.0.1', port, path, method, headers: {host}}, response => {
      response.resume();
      response.on('end', () => resolve(response.statusCode));
    });
    outgoing.on('error', reject);
    outgoing.end();
  });
}

function staticAsset(port, path) {
  return new Promise((resolve, reject) => {
    const outgoing = request({hostname: '127.0.0.1', port, path, headers: {host: 'explorer.lotus.net'}}, incoming => {
      const chunks = [];
      incoming.on('data', chunk => chunks.push(chunk));
      incoming.on('error', reject);
      incoming.on('end', () => resolve({
        status: incoming.statusCode,
        type: incoming.headers['content-type'],
        body: Buffer.concat(chunks),
      }));
    });
    outgoing.on('error', reject);
    outgoing.end();
  });
}

function launch(upstream, {directory = process.cwd(), instanceCheckpoint = checkpoint, override, deployed = false, canonical = true} = {}) {
  const env = {...process.env, LOTUS_PROFILE: id, LOTUS_BLOCK_ONE_RPC: instanceCheckpoint};
  delete env.LOTUS_PROFILE_REGISTRY;
  if (override) env.LOTUS_PROFILE_REGISTRY = override;
  let transport = ['--port', '0', '--api', upstream];
  if (deployed) {
    env.PORT = '0';
    env.CHRONIK_ORIGIN = upstream;
    transport = ['--deployed'];
  }
  return spawn(process.execPath, ['server.mjs', ...(canonical ? ['--public-testnet'] : []), ...transport], {
    cwd: directory, env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function expectRefusal(child, message) {
  let stderr = '';
  child.stderr.on('data', chunk => stderr += chunk);
  const [code] = await once(child, 'close');
  assert.notEqual(code, 0);
  assert.match(stderr, message);
}

async function stageReleaseFixture(t, registry) {
  const directory = await mkdtemp(join(tmpdir(), 'explorer-public-testnet-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  for (const file of ['server.mjs', 'node-hash.mjs', 'chronik-proto.mjs', 'watch-feed.mjs', 'live-feed.mjs', 'watch-wire.generated.mjs', 'oracle-source.mjs', 'oracle-api.mjs', 'native-read-gate.mjs', 'economic-data.mjs', 'durable-history.mjs', 'webui', 'dist']) {
    await cp(file, join(directory, file), {recursive: true});
  }
  await writeFile(join(directory, 'dist', 'network-profiles.json'), JSON.stringify(registry));
  return directory;
}

test('public explorer refuses the unapproved registry and path overrides', async t => {
  const directory = await stageReleaseFixture(t, await loadProposalRegistry());
  await expectRefusal(launch('http://127.0.0.1:1', {directory}), /owner-approved, qualified public testnet/);
  await expectRefusal(launch('http://127.0.0.1:1', {directory, override: proposalPath}), /registry bundled with its release/);
});

const reverse = hash => Buffer.from(hash, 'hex').reverse().toString('hex');

async function checkPublicReads(t, deployed, order) {
  const proposal = (await loadProposalRegistry()).profiles[id];
  const toRpc = order === 'reverse-native' ? reverse : hash => hash;
  const rpcCheckpoint = toRpc(checkpoint);
  const directory = await stageReleaseFixture(t, {
    schema: 'lotus-v2/network-profiles/1', active_profiles: {testnet: id}, profiles: {
      [id]: {...proposal, status: 'implemented-testnet', owner_approved: true, release_eligible: true,
        source_commit: '12'.repeat(20), source_tree: '34'.repeat(20), daemon_sha256: '56'.repeat(32),
        rpc_genesis_byte_order: order, genesis_rpc_hex: toRpc(proposal.genesis_chronik_hex),
        block_1_rpc_hex: rpcCheckpoint},
    },
  });
  await expectRefusal(launch('http://127.0.0.1:1', {directory, deployed, instanceCheckpoint: 'cd'.repeat(32)}),
    /checkpoint differs from the canonical public testnet/);
  const binding = {chain_id: proposal.signing_chain_id_hex, genesis: proposal.genesis_chronik_hex,
    profile_id: proposal.chronik_index_profile_id};
  const tip = {block_id: 'aa' + '01'.repeat(30) + 'bb', height: '5'};
  const {records} = JSON.parse(await readFile(new URL('../stats/testdata/public-testnet-reset-blocks-0-1.pb.json', import.meta.url)));
  const block = Object.entries(records).filter(([path]) => /^blocks\/[a-f0-9]{64}$/.test(path))
    .map(([path, raw]) => decodeRouteResponse('/' + path, Buffer.from(raw, 'base64'), 'native').data)
    .find(item => item.height === '0');
  const displayBlockId = toRpc(block.block_id);
  const displayHeader = header => header ? {
    ...header,
    prev_id: toRpc(header.prev_id),
    tx_root: toRpc(header.tx_root),
    state_root: toRpc(header.state_root),
  } : null;
  const blockByHeight = '/blocks/by-height/' + block.height;
  const blockByDigest = '/blocks/' + displayBlockId;
  let returnedBlock = block;
  const txidWire = '12' + 'ab'.repeat(31);
  const txidDisplay = toRpc(txidWire);
  const txhashWire = '34' + 'cd'.repeat(31);
  const txhashDisplay = toRpc(txhashWire);
  const transactionPath = '/transactions/by-id/' + txidDisplay;
  const txSummary = Buffer.concat([
    Buffer.from([0x0a, 32]), Buffer.from(txidWire, 'hex'),
    Buffer.from([0x12, 32]), Buffer.from(txhashWire, 'hex'),
  ]);
  const txDetail = Buffer.concat([Buffer.from([0x0a, txSummary.length]), txSummary]);
  let authoritative = tip;
  let reportedCheckpoint = checkpoint;
  let changeReadPublication = false;
  let missingTransaction = false;
  let statusReads = 0;
  let changeStatusPublication = false;
  let metricsAvailable = true;
  const calls = [];
  const epochHex = 'ee'.repeat(16);
  const upstream = createServer((incoming, response) => {
    calls.push(incoming.url);
    const epoch = {generation: '1', service_epoch: epochHex};
    const snapshot = {...binding, ...epoch, tip: tip.block_id, height: tip.height};
    const changed = incoming.url === '/status'
      ? ++statusReads % 2 === 0 && changeStatusPublication
      : changeReadPublication && incoming.url.startsWith('/explorer/transactions/');
    response.setHeader('content-type', 'application/x-protobuf');
    if (incoming.url === '/status') {
      response.end(encodeLotusStatusResponse({
        ready: true, binding, ...epoch, generation: changed ? '2' : epoch.generation,
        indexed_anchor: tip, authoritative_anchor: authoritative,
        capabilities: {blocks: true, transactions: metricsAvailable, outputs: true},
      }));
      return;
    }
    if (incoming.url === '/explorer/blocks/by-height/1') {
      response.end(encodeLotusBlockResponse({
        data: {height: '1', block_id: reportedCheckpoint}, snapshot,
      }));
      return;
    }
    if (incoming.url === '/explorer' + blockByHeight || incoming.url === '/explorer' + blockByDigest) {
      response.end(encodeLotusBlockResponse({snapshot_token: 'same-snapshot', snapshot, data: returnedBlock}));
      return;
    }
    if (incoming.url === '/explorer/blocks') {
      response.end(encodeLotusBlocksResponse({snapshot_token: 'same-snapshot', snapshot, data: {items: [returnedBlock]}}));
      return;
    }
    if (incoming.url.startsWith('/explorer/blocks/')) {
      response.statusCode = 404;
      response.end(encodeLotusError({error: {code: 'not_in_covered_chain', meaning: 'Missing'}, snapshot}));
      return;
    }
    const respSnap = changed ? {...snapshot, generation: '2'} : snapshot;
    if (missingTransaction && incoming.url.startsWith('/explorer/transactions/')) {
      response.statusCode = 404;
      response.end(encodeLotusError({
        error: {code: 'not_in_covered_chain', meaning: 'Missing'},
        snapshot: respSnap,
      }));
      return;
    }
    if (incoming.url === '/explorer' + transactionPath) {
      response.end(Buffer.concat([
        encodeLotusBlockResponse({snapshot: respSnap}),
        Buffer.from([0x22, txDetail.length]), txDetail,
      ]));
      return;
    }
    response.end(encodeEmptyPagedResponse({snapshot: respSnap}));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => new Promise(resolve => upstream.close(resolve)));
  const child = launch('http://127.0.0.1:' + upstream.address().port, {directory, deployed, instanceCheckpoint: rpcCheckpoint});
  const closed = once(child, 'close');
  t.after(async () => { child.kill(); await closed; });
  let startupError = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { startupError += chunk; });
  const [output] = await Promise.race([
    once(child.stdout, 'data'),
    closed.then(([code]) => { throw new Error(`Explorer exited before listening (${code}): ${startupError}`); }),
  ]);
  const port = Number(String(output).match(deployed ? /0\.0\.0\.0:(\d+)/ : /127\.0\.0\.1:(\d+)/)[1]);
  const index = await staticAsset(port, '/');
  assert.equal(index.status, 200);
  const indexHtml = index.body.toString();
  assert.match(indexHtml, /<title>Lotus · Explorer<\/title>/);
  assert.match(indexHtml, /TESTNET · LOTUS · TEST FUNDS ONLY/);
  assert.match(indexHtml, /aria-label="Network">/);
  assert.match(indexHtml, new RegExp(`data-hash-order="${order}"`));
  assert.match(indexHtml, new RegExp(`data-watch-scope="${binding.chain_id}:${toRpc(binding.genesis)}:${binding.profile_id}"`));
  assert.match(indexHtml, /<form id="connect" hidden>/);
  assert.match(indexHtml, /data-ui-theme="lotus-dark"/);
  assert.doesNotMatch(indexHtml, /lotus v2/i);
  assert.match(indexHtml, /<link rel="icon" type="image\/png" sizes="192x192" href="\/favicon\.png">/);
  const spa = await staticAsset(port, '/block/1');
  assert.equal(spa.status, 200);
  assert.match(spa.body.toString(), /TESTNET · LOTUS · TEST FUNDS ONLY/);
  const icon = await staticAsset(port, '/favicon.png');
  assert.equal(icon.status, 200);
  assert.equal(icon.type, 'image/png');
  const expectedIcon = await readFile('../web/lotus-net/public/assets/lotus-icon.png').catch(() => readFile('public/favicon.png'));
  assert.deepEqual(icon.body, expectedIcon);
  assert.equal(await status(port, '/readyz', {host: '127.0.0.1'}), 421);
  assert.equal(await status(port, '/readyz'), 200);
  const modifiedWire = Buffer.from(block.header_wire, 'hex');
  modifiedWire[42] ^= 1;
  const pruned = {...block, header: null, header_wire: '', body_availability: 'pruned'};
  for (const [route, reply, code] of [
    [blockByHeight, block, 200],
    [blockByDigest, block, 200],
    [blockByHeight, {...block, tx_count: '33554432'}, 200],
    [blockByHeight, {...block, tx_count: '33554433'}, 503],
    [blockByHeight, {...block, height: '4'}, 503],
    [blockByDigest, {...block, block_id: checkpoint}, 503],
    [blockByHeight, {...block, header_wire: modifiedWire.toString('hex')}, 503],
    [blockByDigest, {...block, header: {...block.header, tx_root: '00'.repeat(32)}}, 503],
    [blockByDigest, {...block, size: '0'}, 503],
    [blockByHeight, {...block, header_wire: block.header_wire.slice(2)}, 503],
    [blockByHeight, pruned, 200],
    [blockByHeight, null, 503],
    ['/blocks/' + 'bb'.repeat(32), null, 404],
  ]) {
    returnedBlock = reply;
    const before = calls.length;
    const response = await staticAsset(port, api + route);
    assert.equal(response.status, code, route);
    assert.deepEqual(calls.slice(before).filter(path => path.startsWith('/block/')),
      code === 200 ? ['/block/' + block.height] : [], route);
    const body = JSON.parse(response.body);
    if (code === 200) {
      assert.equal(body.data.block_id, displayBlockId);
      assert.equal(body.data.prev_id, toRpc(block.prev_id));
      assert.equal(body.data.height, block.height);
      assert.equal(body.data.tx_count, reply.tx_count);
      assert.equal(body.data.header_wire, reply.header_wire);
      assert.deepEqual(body.data.header, displayHeader(reply.header));
      assert.equal(body.snapshot.genesis, toRpc(binding.genesis));
      assert.equal(body.snapshot.tip, toRpc(tip.block_id));
      assert.equal(body.snapshot.chain_id, binding.chain_id);
      assert.equal(body.snapshot.profile_id, binding.profile_id);
      assert.equal(body.snapshot_token, 'same-snapshot');
    } else {
      assert.equal(body.error.code, code === 404 ? 'not_in_covered_chain' : 'index_unavailable');
    }
  }
  for (const [count, code] of [[block.tx_count, 200], ['33554432', 200], ['33554433', 503]]) {
    returnedBlock = {...block, tx_count: count};
    const response = await staticAsset(port, api + '/blocks');
    assert.equal(response.status, code, count);
    const body = JSON.parse(response.body);
    if (code === 200) assert.equal(body.data.items[0].tx_count, count);
    else assert.equal(body.error.code, 'index_unavailable');
  }
  const transaction = api + transactionPath;
  const txResp = await staticAsset(port, transaction);
  assert.equal(txResp.status, 200);
  const txJson = JSON.parse(txResp.body);
  assert.equal(txJson.data.txid, txidDisplay);
  assert.equal(txJson.data.txhash, txhashDisplay);
  changeReadPublication = true;
  assert.equal(await status(port, transaction), 503);
  changeReadPublication = false;
  assert.equal(await status(port, transaction), 200);
  missingTransaction = true;
  assert.equal(await status(port, transaction), 404);
  changeReadPublication = true;
  assert.equal(await status(port, transaction), 503);
  changeReadPublication = false;
  missingTransaction = false;
  statusReads = 0;
  changeStatusPublication = true;
  assert.equal(await status(port, api + '/status'), 503);
  changeStatusPublication = false;
  assert.equal(await status(port, api + '/status'), 200);
  const statusBody = JSON.parse((await staticAsset(port, api + '/status')).body);
  assert.equal(statusBody.binding.genesis, toRpc(binding.genesis));
  assert.equal(statusBody.binding.chain_id, binding.chain_id);
  assert.equal(statusBody.binding.profile_id, binding.profile_id);
  assert.equal(statusBody.indexed_anchor.block_id, toRpc(tip.block_id));
  const capabilities = statusBody.capabilities;
  assert.equal(capabilities.stats, true);
  assert.equal(capabilities.price_oracle, true);
  metricsAvailable = false;
  const unavailableMetrics = JSON.parse((await staticAsset(port, api + '/status')).body).capabilities;
  assert.equal(unavailableMetrics.stats, false);
  assert.equal(unavailableMetrics.price_oracle, false);
  metricsAvailable = true;
  const forwarded = calls.length;
  assert.equal(await status(port, api + '/unlisted'), 404);
  // `/status` is the SPA index-status page (index.html), never a forwarded API read.
  assert.equal(await status(port, '/status'), 200);
  assert.equal(await status(port, '/not-a-route'), 404);
  assert.equal(await status(port, api + '/blocks', {method: 'POST'}), 405);
  assert.equal(calls.length, forwarded);
  authoritative = {...tip, height: '6'};
  assert.equal(await status(port, '/readyz'), 503);
  authoritative = tip;
  reportedCheckpoint = reverse(checkpoint);
  assert.equal(await status(port, '/readyz'), 503);
  if (deployed) {
    // A generic deployed preview can intentionally pin a different instance but
    // must not advertise the approved public-testnet payout reference.
    const alternate = toRpc(reportedCheckpoint);
    const privateChild = launch('http://127.0.0.1:' + upstream.address().port, {
      directory, deployed: true, canonical: false, instanceCheckpoint: alternate,
    });
    const finished = once(privateChild, 'close');
    t.after(async () => { privateChild.kill(); await finished; });
    const [out] = await once(privateChild.stdout, 'data');
    const privatePort = Number(String(out).match(/0\.0\.0\.0:(\d+)/)[1]);
    const privateCaps = JSON.parse((await staticAsset(privatePort, api + '/status')).body).capabilities;
    assert.equal(privateCaps.stats, true);
    assert.equal(privateCaps.price_oracle, false);
  }
}
for (const deployed of [false, true]) {
  const mode = deployed ? 'container' : 'loopback';
  for (const order of ['native', 'reverse-native']) {
    test(`public explorer serves matching ${order} testnet reads in ${mode} mode`, t => checkPublicReads(t, deployed, order));
  }
}
