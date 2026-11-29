import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer, request} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

const proposalPath = '../../docs/lotus-v2/network-profiles/release-testnet-review/profiles-v1.json';
const id = 'lotus-v2-public-testnet-1';
const api = '/v2/explorer/v1';
const checkpoint = '12' + 'ab'.repeat(31);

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

function launch(upstream, {directory = process.cwd(), instanceCheckpoint = checkpoint, override, deployed = false} = {}) {
  const env = {...process.env, LOTUS_PROFILE: id, LOTUS_BLOCK_ONE_RPC: instanceCheckpoint};
  delete env.LOTUS_PROFILE_REGISTRY;
  if (override) env.LOTUS_PROFILE_REGISTRY = override;
  let transport = ['--port', '0', '--api', upstream];
  if (deployed) {
    env.PORT = '0';
    env.CHRONIK_ORIGIN = upstream;
    transport = ['--deployed'];
  }
  return spawn(process.execPath, ['server.mjs', '--public-testnet', ...transport], {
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
  for (const file of ['server.mjs', 'index.html', 'style.css', 'dist']) {
    await cp(file, join(directory, file), {recursive: true});
  }
  await writeFile(join(directory, 'dist', 'network-profiles.json'), JSON.stringify(registry));
  return directory;
}

test('public explorer refuses the unapproved registry and path overrides', async t => {
  const directory = await stageReleaseFixture(t, JSON.parse(await readFile(proposalPath, 'utf8')));
  await expectRefusal(launch('http://127.0.0.1:1', {directory}), /owner-approved, qualified public testnet/);
  await expectRefusal(launch('http://127.0.0.1:1', {directory, override: proposalPath}), /registry bundled with its release/);
});

async function checkPublicReads(t, deployed) {
  const proposal = JSON.parse(await readFile(proposalPath, 'utf8')).profiles[id];
  const directory = await stageReleaseFixture(t, {
    schema: 'lotus-v2/network-profiles/1', active_profiles: {testnet: id}, profiles: {
      [id]: {...proposal, status: 'implemented-testnet', owner_approved: true, release_eligible: true,
        source_commit: '12'.repeat(20), source_tree: '34'.repeat(20), daemon_sha256: '56'.repeat(32),
        block_1_rpc_hex: checkpoint},
    },
  });
  await expectRefusal(launch('http://127.0.0.1:1', {directory, deployed, instanceCheckpoint: 'cd'.repeat(32)}),
    /checkpoint differs from the canonical public testnet/);
  const binding = {chain_id: proposal.signing_chain_id_hex, genesis: proposal.genesis_chronik_hex,
    profile_id: proposal.chronik_index_profile_id};
  const tip = {block_id: 'aa'.repeat(32), height: '5'};
  let authoritative = tip;
  let reportedCheckpoint = checkpoint;
  let changeReadPublication = false;
  let missingTransaction = false;
  let statusReads = 0;
  let changeStatusPublication = false;
  const calls = [];
  const upstream = createServer((incoming, response) => {
    calls.push(incoming.url);
    const epoch = {generation: '1', service_epoch: 'fixture'};
    const snapshot = {...binding, ...epoch, tip: tip.block_id, height: tip.height};
    const changed = incoming.url === api + '/status'
      ? ++statusReads % 2 === 0 && changeStatusPublication
      : changeReadPublication && incoming.url.startsWith(api + '/transactions/');
    const result = incoming.url === api + '/status'
      ? {ready: true, binding, ...epoch, generation: changed ? '2' : epoch.generation,
        indexed_anchor: tip, authoritative_anchor: authoritative}
      : incoming.url === api + '/blocks/by-height/1'
        ? {data: {height: '1', block_id: reportedCheckpoint}, snapshot}
        : {data: [], snapshot: changed ? {...snapshot, generation: '2'} : snapshot};
    if (missingTransaction && incoming.url.startsWith(api + '/transactions/')) {
      response.statusCode = 404;
      result.error = {code: 'not_in_covered_chain'};
    }
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({api_version: '1', ...result}));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => new Promise(resolve => upstream.close(resolve)));
  const child = launch('http://127.0.0.1:' + upstream.address().port, {directory, deployed});
  const closed = once(child, 'close');
  t.after(async () => { child.kill(); await closed; });
  const [output] = await once(child.stdout, 'data');
  const port = Number(String(output).match(deployed ? /0\.0\.0\.0:(\d+)/ : /127\.0\.0\.1:(\d+)/)[1]);
  assert.equal(await status(port, '/readyz', {host: '127.0.0.1'}), 421);
  assert.equal(await status(port, '/readyz'), 200);
  const transaction = api + '/transactions/by-id/' + '12'.repeat(32);
  assert.equal(await status(port, transaction), 200);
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
  const forwarded = calls.length;
  assert.equal(await status(port, api + '/unlisted'), 404);
  assert.equal(await status(port, '/v2/status'), 404);
  assert.equal(await status(port, api + '/blocks', {method: 'POST'}), 405);
  assert.equal(calls.length, forwarded);
  authoritative = {...tip, height: '6'};
  assert.equal(await status(port, '/readyz'), 503);
  authoritative = tip;
  reportedCheckpoint = Buffer.from(checkpoint, 'hex').reverse().toString('hex');
  assert.equal(await status(port, '/readyz'), 503);
}
for (const deployed of [false, true]) {
  const mode = deployed ? 'container' : 'loopback';
  test(`public explorer serves only matching testnet reads in ${mode} mode`, t => checkPublicReads(t, deployed));
}
