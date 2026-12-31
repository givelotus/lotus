import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile, spawn} from 'node:child_process';
import {once} from 'node:events';
import {promisify} from 'node:util';
import {convertNodeHash, formatHashBytes, parseHashBytes} from '../node-hash.mjs';
import {
  decodeCorePendingTx,
  decodeRouteResponse,
  encodeBranchQueryRequest,
  encodeEmptyPagedResponse,
  encodeLotusBlockResponse,
  encodeLotusError,
  encodeLotusStatusResponse,
} from '../chronik-proto.mjs';

function fixtureVarint(value) {
  const bytes = [];
  while (value >= 128) {
    bytes.push((value & 127) | 128);
    value >>>= 7;
  }
  return Buffer.from([...bytes, value]);
}

function fixtureField(field, value) {
  return typeof value === 'number'
    ? Buffer.concat([fixtureVarint(field * 8), fixtureVarint(value)])
    : Buffer.concat([fixtureVarint(field * 8 + 2), fixtureVarint(value.length), value]);
}

const pendingID = '01' + 'ab'.repeat(30) + '02';
const pendingIDWire = fixtureField(1, Buffer.from(pendingID, 'hex'));

test('branch protobuf keeps pending outputs and spend information separate from confirmation', () => {
  const confirmedID = Buffer.from('cd'.repeat(32), 'hex');
  const spend = Buffer.concat([pendingIDWire, fixtureField(2, 3), fixtureField(3, 1)]);
  const confirmed = fixtureField(1, Buffer.concat([fixtureField(1, confirmedID),
    fixtureField(14, Buffer.alloc(0)), fixtureField(18, spend)]));
  const pending = fixtureField(1, Buffer.concat([pendingIDWire, fixtureField(17, 1)]));
  const wire = Buffer.concat([fixtureField(4, confirmed), fixtureField(6, 1), fixtureField(9, pending)]);
  for (const order of ['reverse-native', 'native']) {
    const expectedPending = convertNodeHash(pendingID, order);
    for (const route of ['/branches/outputs', '/branches/utxos']) {
      const {data} = decodeRouteResponse(route, wire, order);
      assert.equal(data.items.length, 1);
      assert.equal(data.items[0].record.tx_status, 'confirmed');
      assert.deepEqual(data.items[0].record.unconfirmed_spend, {txid: expectedPending, input_index: '3', tx_status: 'frozen'});
      assert.equal(data.unconfirmed_items.length, 1);
      assert.equal(data.unconfirmed_items[0].record.creation, null);
      assert.equal(data.unconfirmed_items[0].record.tx_status, 'frozen');
      assert.equal(data.unconfirmed_items[0].record.txid, expectedPending);
    }
    assert.deepEqual(decodeCorePendingTx(pendingIDWire, expectedPending, order),
      {api_version: '1', txid: expectedPending, tx_status: 'unconfirmed'});
    assert.equal(decodeCorePendingTx(Buffer.concat([pendingIDWire, fixtureField(8, Buffer.alloc(0))]), expectedPending, order), null);
    assert.throws(() => decodeCorePendingTx(pendingIDWire, confirmedID.toString('hex'), order), /requested ID/);
  }
  // Default order is reverse-native.
  const reversedPending = convertNodeHash(pendingID, 'reverse-native');
  assert.deepEqual(decodeCorePendingTx(pendingIDWire, reversedPending),
    {api_version: '1', txid: reversedPending, tx_status: 'unconfirmed'});
});

test('converts asymmetric hashes in either node byte order', () => {
  const digest = '12' + 'ab'.repeat(30) + '00';
  const reversed = '00' + 'ab'.repeat(30) + '12';
  const digestBytes = Buffer.from(digest, 'hex');
  assert.equal(convertNodeHash(digest), reversed);
  assert.equal(convertNodeHash(digest, 'native'), digest);
  assert.equal(convertNodeHash(digest, 'reverse-native'), reversed);
  assert.equal(convertNodeHash(reversed, 'reverse-native'), digest);
  assert.equal(convertNodeHash(digest.slice(2), 'native'), undefined);
  assert.equal(formatHashBytes(digestBytes), reversed);
  assert.equal(formatHashBytes(digestBytes, 'native'), digest);
  assert.equal(formatHashBytes(digestBytes, 'reverse-native'), reversed);
  assert.deepEqual(parseHashBytes(reversed), digestBytes);
  assert.deepEqual(parseHashBytes(digest, 'native'), digestBytes);
  assert.deepEqual(parseHashBytes(reversed, 'reverse-native'), digestBytes);
});

test('private static server binds explicit loopback ephemeral port and denies unknown files', async () => {
  const child = spawn(process.execPath, ['server.mjs', '--port', '0'], {stdio: ['ignore', 'pipe', 'pipe']});
  try {
    const [output] = await once(child.stdout, 'data');
    const url = String(output).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    const index = await fetch(url);
    assert.equal(index.status, 200);
    assert.match(await index.text(), /Lotus · Explorer/);
    assert.equal(index.headers.get('cache-control'), 'no-store');
    assert.match(index.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    const html = await (await fetch(url)).text();
    const entry = html.match(/<script type="module" src="(\/_nuxt\/[^"]+\.js)"/)?.[1];
    assert.ok(entry, 'Nuxt entry module is referenced from index.html');
    const script = await fetch(url + entry);
    assert.equal(script.status, 200);
    assert.match(script.headers.get('content-type'), /text\/javascript/);
    assert.doesNotMatch(html, /<script>(?!<)/, 'no inline executable scripts (CSP script-src self)');
    for (const route of ['/blocks', '/block/1', '/tx/' + 'a'.repeat(64), '/address/txpi1abc', '/mining', '/economics']) {
      const page = await fetch(url + route);
      assert.equal(page.status, 200, route);
      assert.match(page.headers.get('content-type'), /text\/html/);
    }
    assert.equal((await fetch(url + '/not-a-route')).status, 404);
    assert.equal((await fetch(url + '/package.json')).status, 404);
    assert.equal((await fetch(url + '/api/v1/explorer/status')).status, 404);
  } finally {
    child.kill();
    await once(child, 'exit');
  }
});

test('server refuses missing port and public proxy', async () => {
  for (const args of [[], ['--port', '0', '--api', 'http://example.com']]) {
    const child = spawn(process.execPath, ['server.mjs', ...args], {stdio: 'ignore'});
    const [code] = await once(child, 'exit');
    assert.notEqual(code, 0);
  }
});

test('app manifest and icons are same-origin static assets', async () => {
  const child = spawn(process.execPath, ['server.mjs', '--port', '0'], {stdio: ['ignore', 'pipe', 'pipe']});
  try {
    const [output] = await once(child.stdout, 'data');
    const origin = String(output).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    const html = await (await fetch(origin)).text();
    assert.match(html, /<link rel="manifest" href="\/manifest.webmanifest">/);
    const response = await fetch(origin + '/manifest.webmanifest');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/manifest+json');
    const manifest = await response.json();
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.start_url, '/');
    assert.equal(manifest.scope, '/');
    for (const [i, size] of [192, 512].entries()) {
      const icon = manifest.icons[i];
      const iconURL = new URL(icon.src, origin);
      assert.equal(iconURL.origin, origin);
      assert.equal(icon.sizes, size + 'x' + size);
      const asset = await fetch(iconURL);
      assert.equal(asset.headers.get('content-type'), 'image/png');
      const png = Buffer.from(await asset.arrayBuffer());
      assert.equal(png.readUInt32BE(16), size);
      assert.equal(png.readUInt32BE(20), size);
    }
  } finally {
    child.kill();
    await once(child, 'exit');
  }
});

test('private proxy closes an incomplete incoming body at its absolute 15 second deadline', {timeout: 19000}, async () => {
  const {connect} = await import('node:net');
  const child = spawn(process.execPath, ['server.mjs', '--port', '0', '--api', 'http://127.0.0.1:1'], {stdio: ['ignore', 'pipe', 'pipe']});
  let socket;
  try {
    const [output] = await once(child.stdout, 'data');
    const port = Number(String(output).match(/127\.0\.0\.1:(\d+)/)[1]);
    socket = connect({host: '127.0.0.1', port});
    await once(socket, 'connect');
    const started = Date.now();
    socket.write('POST /api/v1/explorer/branches/outputs HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 32000\r\n\r\n{');
    const [response] = await once(socket, 'data');
    assert.match(String(response), /503/);
    assert.match(String(response), /incoming body deadline exceeded/);
    assert.ok(Date.now() - started < 17000);
  } finally {
    socket?.destroy();
    child.kill();
    await once(child, 'exit');
  }
});

test('private proxy forwards GET and protobuf-encoded branch POST to bare-root Chronik API', {timeout: 5000}, async () => {
  const {createServer} = await import('node:http');
  const calls = [];
  const upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    calls.push({
      method: req.method,
      url: req.url,
      accept: req.headers.accept,
      contentType: req.headers['content-type'],
      bodyHex: body.toString('hex'),
    });
    res.writeHead(200, {'Content-Type': 'application/x-protobuf'});
    if (req.url === '/status') {
      res.end(encodeLotusStatusResponse({ready: true, reason: 'ready', service_epoch: '01'.repeat(16), generation: '1'}));
    } else {
      res.end(encodeEmptyPagedResponse({snapshot_token: 'opaque', data: {exhausted: true}}));
    }
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const child = spawn(process.execPath, ['server.mjs', '--port', '0', '--api', 'http://127.0.0.1:' + upstream.address().port], {stdio: ['ignore', 'pipe', 'pipe']});
  try {
    const [output] = await once(child.stdout, 'data');
    const url = String(output).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    const get = await fetch(url + '/api/v1/explorer/status', {signal: AbortSignal.timeout(2000)});
    assert.equal(get.status, 200);
    const statusJson = await get.json();
    assert.equal(statusJson.api_version, '1');
    assert.equal(statusJson.ready, true);
    assert.equal(statusJson.capabilities.stats, false);
    assert.equal(statusJson.capabilities.price_oracle, false);
    const branchRootDisplay = '01' + 'cd'.repeat(30) + '02';
    const payload = {any_branch: [branchRootDisplay], positions: [], page_size: '25', include_burn: true};
    const post = await fetch(url + '/api/v1/explorer/branches/outputs?snapshot_token=opaque', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(2000),
    });
    assert.equal(post.status, 200);
    const postJson = await post.json();
    assert.equal(postJson.api_version, '1');
    assert.equal(postJson.data.exhausted, true);
    assert.deepEqual(calls, [
      {method: 'GET', url: '/status', accept: 'application/x-protobuf', contentType: undefined, bodyHex: ''},
      {
        method: 'POST',
        url: '/branches/outputs?snapshot_token=opaque',
        accept: 'application/x-protobuf',
        contentType: 'application/x-protobuf',
        bodyHex: encodeBranchQueryRequest(payload, 'reverse-native').toString('hex'),
      },
    ]);
    assert.ok(calls[1].bodyHex.includes(convertNodeHash(branchRootDisplay, 'reverse-native')),
      'default unpinned proxy encodes reversed JSON branch roots as raw digest bytes');

    const {validateEnvelope, validateRoute} = await import('../dist/client.js');
    for (const oraclePath of [
      '/price',
      '/price/history?interval=1d&page_size=100&from=2026-12-01&to=2026-12-08',
      '/stats',
      '/stats/history?interval=1d&page_size=100&from=2026-12-01&to=2026-12-08',
      '/electricity/history',
      '/mining/efficiency/history',
      '/oracle/methodology',
    ]) {
      const resp = await fetch(url + '/api/v1/explorer' + oraclePath, {signal: AbortSignal.timeout(2000)});
      assert.equal(resp.status, 200, oraclePath);
      const body = await resp.json();
      validateEnvelope(body);
      validateRoute(oraclePath, body.data);
    }
  } finally {
    child.kill();
    await once(child, 'exit');
    await new Promise(resolve => upstream.close(resolve));
  }
});

test('pinned proxy enforces generated binding and operator checkpoint on data reads', async (t) => {
  const {createServer} = await import('node:http');
  const {mkdtemp, readFile, rm, writeFile} = await import('node:fs/promises');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  let registryPath;
  let registry;
  try {
    registry = JSON.parse(await readFile('../docs/lotus/network-profiles/v1.json', 'utf8'));
  } catch {
    registry = {
      schema: 'lotus-v2/network-profiles/1',
      active_profiles: {regtest: 'lotus-v2-regtest-0464de78'},
      profiles: {
        'lotus-v2-regtest-0464de78': {
          status: 'implemented-regtest',
          source_commit: '0464de78596d78db30c769b09f7241ad15a99eb5',
          rpc_network: 'regtest',
          signing_chain_id_hex: '0000000000000000000000000000000000000000000000000000000000000000',
          native_address_hrp: 'rxpi',
          genesis_chronik_hex: 'fe7a9139937396ffbc37b1fdf51b58a37460d23c1dce73dc6f0a1fd031af7419',
          rpc_genesis_byte_order: 'reverse-native',
          chronik_index_profile_id: '79cfff930f7bf113d3f301ea962e090aa4da1c2ed04c54ecb91096a33fae3d96',
        },
      },
    };
    const dir = await mkdtemp(join(tmpdir(), 'explorer-pinned-registry-'));
    t.after(() => rm(dir, {recursive: true, force: true}));
    registryPath = join(dir, 'v1.json');
    await writeFile(registryPath, JSON.stringify(registry));
  }
  const name = registry.active_profiles.regtest;
  const profile = registry.profiles[name];
  const order = profile.rpc_genesis_byte_order;
  const binding = {chain_id: profile.signing_chain_id_hex, genesis: profile.genesis_chronik_hex,
    profile_id: profile.chronik_index_profile_id};
  const checkpoint = '12' + 'ab'.repeat(31);
  const wire = convertNodeHash(checkpoint, order);
  const pendingDisplay = convertNodeHash(pendingID, order);
  const epochHex = 'aa'.repeat(16);
  let reported = wire;
  let reportedBinding = binding;
  let dataEpoch = epochHex;
  let coreReads = 0;
  let coreReply = Buffer.concat([pendingIDWire, fixtureField(17, 1)]);
  let changeEpochAfterCoreRead = false;
  let readyEpoch = epochHex;
  const upstream = createServer((request, response) => {
    const snapshot = {...reportedBinding, generation: '1', service_epoch: readyEpoch};
    if (request.url === '/tx/' + pendingDisplay) {
      coreReads++;
      if (changeEpochAfterCoreRead) readyEpoch = 'dd'.repeat(16);
      response.writeHead(coreReply ? 200 : 404).end(coreReply);
      return;
    }
    response.writeHead(200, {'Content-Type': 'application/x-protobuf'});
    if (request.url === '/status') {
      response.end(encodeLotusStatusResponse({
        ready: true, binding: reportedBinding, generation: '1', service_epoch: readyEpoch,
      }));
    } else if (request.url === '/explorer/blocks/by-height/1') {
      response.end(encodeLotusBlockResponse({
        data: {height: '1', block_id: reported}, snapshot,
      }));
    } else {
      response.end(encodeEmptyPagedResponse({
        snapshot: {...snapshot, service_epoch: dataEpoch},
      }));
    }
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const child = spawn(process.execPath, ['server.mjs', '--pinned', '--port', '0', '--api',
    'http://127.0.0.1:' + upstream.address().port], {
    env: {...process.env, LOTUS_PROFILE: name, LOTUS_BLOCK_ONE_RPC: checkpoint,
      ...(registryPath ? {LOTUS_PROFILE_REGISTRY: registryPath} : {})},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    const [output] = await once(child.stdout, 'data');
    const url = String(output).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    const status = async path => (await fetch(url + path)).status;
    const index = await fetch(url);
    const csp = index.headers.get('content-security-policy');
    assert.match(csp, /connect-src 'self' https:\/\/cloudflareinsights\.com;/);
    assert.match(csp, /script-src 'self' https:\/\/static\.cloudflareinsights\.com;/);
    const html = await index.text();
    assert.match(html, /<form id="connect" hidden>/);
    assert.match(html, /PRIVATE REGTEST · LOTUS · TEST FUNDS ONLY/);
    assert.match(html, /data-watch-branch-domain="commissioned"/);
    assert.match(html, new RegExp(`data-hash-order="${order}"`));
    assert.doesNotMatch(html, /lotus v2/i);
    assert.equal(await status('/readyz'), 200);
    assert.equal(await status('/api/v1/explorer/blocks'), 200);
    const statusJson = await (await fetch(url + '/api/v1/explorer/status')).json();
    assert.equal(statusJson.binding.genesis, convertNodeHash(profile.genesis_chronik_hex, order));
    assert.equal(statusJson.binding.chain_id, profile.signing_chain_id_hex);
    assert.equal(statusJson.binding.profile_id, profile.chronik_index_profile_id);
    const pendingRoute = '/api/v1/explorer/transactions/by-id/' + pendingDisplay + '/pending';
    const pendingResponse = await fetch(url + pendingRoute);
    assert.equal(pendingResponse.status, 200);
    assert.deepEqual(await pendingResponse.json(), {api_version: '1', txid: pendingDisplay, tx_status: 'frozen'});
    assert.equal(await status(pendingRoute + '?snapshot_token=confirmed'), 400);
    coreReply = Buffer.concat([pendingIDWire, fixtureField(8, Buffer.alloc(0))]);
    assert.equal(await status(pendingRoute), 404);
    coreReply = fixtureField(1, Buffer.alloc(32));
    assert.equal(await status(pendingRoute), 503);
    coreReply = null;
    assert.equal(await status(pendingRoute), 404);
    coreReply = pendingIDWire;
    changeEpochAfterCoreRead = true;
    assert.equal(await status(pendingRoute), 503);
    changeEpochAfterCoreRead = false;
    readyEpoch = epochHex;
    reported = checkpoint;
    assert.equal(await status('/readyz'), 503);
    assert.equal(await status('/api/v1/explorer/blocks'), 503);
    const previousCoreReads = coreReads;
    assert.equal(await status(pendingRoute), 503);
    assert.equal(coreReads, previousCoreReads);
    reported = wire;
    reportedBinding = {...binding, genesis: 'f'.repeat(64)};
    assert.equal(await status('/readyz'), 503);
    assert.equal(await status('/api/v1/explorer/blocks'), 503);
    reportedBinding = binding;
    dataEpoch = 'bb'.repeat(16);
    assert.equal(await status('/api/v1/explorer/blocks'), 503);
    assert.equal(await status('/healthz'), 200);
    assert.equal((await fetch(url + '/api/v1/explorer/broadcast-tx', {method: 'POST'})).status, 405);
  } finally {
    child.kill();
    await once(child, 'exit');
    await new Promise(resolve => upstream.close(resolve));
  }
});

test('private pinned Explorer uses the captured digest-order block one and binding', async (t) => {
  const {createServer} = await import('node:http');
  const {mkdtemp, rm, writeFile} = await import('node:fs/promises');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'explorer-regtest-capture-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const path = join(dir, 'candidate.json');
  // The staged regtest genesis and signing domain with a synthetic index and block one.
  const genesis = 'a5333ff94c5e5c1d82649917d3f6ed5def793feebd91a9afbf4ec7e349d5c440';
  const chainId = '244898178ea06f0573852df89bc01ad80a65953abe6450d9bdf860ec5b2a5d7a';
  const indexProfile = '13'.repeat(32);
  const blockOne = '12' + 'ab'.repeat(31);
  const reverseBlockOne = 'ab'.repeat(31) + '12';
  const capture = {
    daemon_sha256: '56'.repeat(32),
    profile_pins: {
      rpc_chain_kind: 'lotus', rpc_network: 'regtest', native_address_hrp: 'rxpi', native_transaction_version: 7,
      rpc_genesis_byte_order: 'native', genesis_rpc_hex: genesis, genesis_chronik_hex: genesis,
      caip2: 'bip122:' + genesis.slice(0, 32), signing_chain_id_hex: chainId, chronik_index_profile_id: indexProfile,
    },
    genesis: {height: 0, block_id_hex: genesis, rpc_block_id_hex: genesis},
    block_one: {height: 1, block_id_hex: blockOne, rpc_block_id_hex: blockOne},
    mining_inputs: {block_time: 1296688722},
  };
  await writeFile(path, JSON.stringify(capture));
  const expectedBinding = {genesis, chain_id: chainId, profile_id: indexProfile};
  const anchor = {block_id: blockOne, height: '1'};
  let binding = expectedBinding;
  let checkpoint = blockOne;
  const upstream = createServer((request, response) => {
    const snapshot = {...binding, generation: '1', service_epoch: 'aa'.repeat(16), tip: blockOne, height: '1'};
    response.writeHead(200, {'Content-Type': 'application/x-protobuf'});
    if (request.url === '/status') {
      response.end(encodeLotusStatusResponse({
        ready: true, binding, generation: snapshot.generation, service_epoch: snapshot.service_epoch,
        indexed_anchor: anchor, authoritative_anchor: anchor,
      }));
    } else if (request.url === '/explorer/blocks/by-height/1') {
      response.end(encodeLotusBlockResponse({snapshot, data: {height: '1', block_id: checkpoint}}));
    } else {
      response.end(encodeEmptyPagedResponse({snapshot}));
    }
  }).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => upstream.close(resolve)));
  await once(upstream, 'listening');
  const upstreamURL = 'http://127.0.0.1:' + upstream.address().port;
  const args = ['server.mjs', '--pinned', '--port', '0', '--api', upstreamURL];
  const env = {...process.env, LOTUS_PROFILE_REGISTRY: path, LOTUS_PROFILE: undefined, LOTUS_BLOCK_ONE_RPC: undefined};
  const child = spawn(process.execPath, args, {env, stdio: ['ignore', 'pipe', 'pipe']});
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill();
    await once(child, 'exit');
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const output = await Promise.race([
    once(child.stdout, 'data').then(([chunk]) => String(chunk)),
    once(child, 'close').then(() => assert.fail(stderr)),
  ]);
  const url = output.match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const status = async path => (await fetch(url + path)).status;
  const expectPinnedStatus = async expected => {
    assert.equal(await status('/readyz'), expected);
    assert.equal(await status('/api/v1/explorer/blocks'), expected);
  };
  await expectPinnedStatus(200);
  const captureHtml = await (await fetch(url)).text();
  assert.match(captureHtml, /data-watch-branch-domain="reset"/);
  assert.match(captureHtml, /data-hash-order="native"/);
  for (const key of Object.keys(expectedBinding)) {
    binding = {...expectedBinding, [key]: '99'.repeat(32)};
    await expectPinnedStatus(503);
  }
  binding = expectedBinding;
  checkpoint = reverseBlockOne;
  await expectPinnedStatus(503);
  checkpoint = blockOne;
  await expectPinnedStatus(200);

  const launch = promisify(execFile);
  await assert.rejects(launch(process.execPath, args, {env: {...env, LOTUS_BLOCK_ONE_RPC: reverseBlockOne}, timeout: 2000}),
    /configured Explorer block one differs from the capture/);
  await assert.rejects(launch(process.execPath, args, {env: {...env, LOTUS_PROFILE: 'unrelated-profile'}, timeout: 2000}),
    /configured Explorer profile differs from the capture/);
  await assert.rejects(launch(process.execPath, [...args, '--hosted-review'], {env, timeout: 2000}),
    /Select a generated Lotus profile/);
  await assert.rejects(launch(process.execPath, [...args, '--deployed'], {
    env: {...env, PORT: '0', CHRONIK_ORIGIN: upstreamURL}, timeout: 2000,
  }), /Select a generated Lotus profile/);
  await assert.rejects(launch(process.execPath, [...args, '--public-testnet'], {env, timeout: 2000}),
    /The public testnet explorer uses the canonical registry/);
  capture.block_one.rpc_block_id_hex = reverseBlockOne;
  await writeFile(path, JSON.stringify(capture));
  await assert.rejects(launch(process.execPath, args, {env, timeout: 2000}), /Use a verified Lotus regtest capture/);
});

test('pinned proxy maps /api/v1/explorer/* to bare-root and /explorer/* upstream and supports /chronik mount', async (t) => {
  const {createServer} = await import('node:http');
  const {mkdtemp, readFile, rm, writeFile} = await import('node:fs/promises');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  let registryPath;
  let registry;
  try {
    registry = JSON.parse(await readFile('../docs/lotus/network-profiles/v1.json', 'utf8'));
  } catch {
    registry = {
      schema: 'lotus-v2/network-profiles/1',
      active_profiles: {regtest: 'lotus-v2-regtest-0464de78'},
      profiles: {
        'lotus-v2-regtest-0464de78': {
          status: 'implemented-regtest',
          source_commit: '0464de78596d78db30c769b09f7241ad15a99eb5',
          rpc_network: 'regtest',
          signing_chain_id_hex: '0000000000000000000000000000000000000000000000000000000000000000',
          native_address_hrp: 'rxpi',
          genesis_chronik_hex: 'fe7a9139937396ffbc37b1fdf51b58a37460d23c1dce73dc6f0a1fd031af7419',
          rpc_genesis_byte_order: 'reverse-native',
          chronik_index_profile_id: '79cfff930f7bf113d3f301ea962e090aa4da1c2ed04c54ecb91096a33fae3d96',
        },
      },
    };
    const dir = await mkdtemp(join(tmpdir(), 'explorer-mount-prefix-registry-'));
    t.after(() => rm(dir, {recursive: true, force: true}));
    registryPath = join(dir, 'v1.json');
    await writeFile(registryPath, JSON.stringify(registry));
  }
  const name = registry.active_profiles.regtest;
  const profile = registry.profiles[name];
  const order = profile.rpc_genesis_byte_order;
  const binding = {chain_id: profile.signing_chain_id_hex, genesis: profile.genesis_chronik_hex,
    profile_id: profile.chronik_index_profile_id};
  const checkpoint = '12' + 'ab'.repeat(31);
  const wire = convertNodeHash(checkpoint, order);
  const blockIdWire = '34' + 'cd'.repeat(31);
  const blockIdDisplay = convertNodeHash(blockIdWire, order);
  const blockHeight = 27;
  const epochHex = 'cc'.repeat(16);
  const upstreamCalls = [];
  const {totals, invalid} = JSON.parse(await readFile(new URL('../../sdk/fixtures/chronik-block-totals.json', import.meta.url), 'utf8'));
  const blockTotalsWire = (id, height, amounts) => {
    const tags = [[0x7a], [0x82, 0x01], [0x8a, 0x01], [0x92, 0x01]];
    const amountsWire = amounts.map((amount, i) =>
      Buffer.concat([Buffer.from([...tags[i], amount.length]), Buffer.from(amount)]));
    const info = Buffer.concat([
      Buffer.from([0x0a, 32]), Buffer.from(id, 'hex'),
      Buffer.from([0x18, height, 0x68, 42]), // Height and an obsolete field 13.
      ...amountsWire,
    ]);
    return Buffer.concat([Buffer.from([0x0a, info.length]), info]);
  };
  const amountStrings = Object.values(totals);
  let totalsReply = blockTotalsWire(blockIdWire, blockHeight, amountStrings);
  const txidWire = '01' + 'ab'.repeat(30) + '02';
  const txhashWire = '03' + 'cd'.repeat(30) + '04';
  const txidDisplay = convertNodeHash(txidWire, order);
  const txhashDisplay = convertNodeHash(txhashWire, order);
  const outputPath = '/outputs/' + txidDisplay + '/7';
  const zeroTxid = '00'.repeat(32);
  const zeroOutputPath = '/outputs/' + zeroTxid + '/0';
  const byIDPath = '/transactions/by-id/' + txidDisplay;
  const byHashPath = '/transactions/by-hash/' + txhashDisplay;
  const bytesField = (field, bytes) => Buffer.concat([Buffer.from([field * 8 + 2, bytes.length]), bytes]);
  const idField = (field, id) => bytesField(field, Buffer.from(id, 'hex'));
  const outputRecord = (id, index) => Buffer.concat([idField(1, id), Buffer.from([0x10, index])]);
  const transaction = (id, hash) => bytesField(1, Buffer.concat([idField(1, id), idField(2, hash)]));
  let record;
  const upstream = createServer((request, response) => {
    upstreamCalls.push(request.url);
    if (!request.url.startsWith('/chronik/')) {
      response.writeHead(404).end();
      return;
    }
    const snapshot = {...binding, generation: '1', service_epoch: epochHex};
    const route = request.url.slice('/chronik'.length);
    if (route === '/block/' + blockHeight) {
      response.writeHead(totalsReply ? 200 : 404, {'Content-Type': 'application/x-protobuf'});
      response.end(totalsReply);
      return;
    }
    if (record?.path === route.replace(/^\/explorer\//, '/')) {
      response.writeHead(record.status, {'Content-Type': 'application/x-protobuf'});
      response.end(record.status === 200
        ? Buffer.concat([encodeLotusBlockResponse({snapshot_token: 'opaque', snapshot}), bytesField(4, record.wire)])
        : encodeLotusError({error: {code: 'stale_cursor', meaning: 'Snapshot expired'}, snapshot}));
      return;
    }
    response.writeHead(200, {'Content-Type': 'application/x-protobuf'});
    if (route === '/status') {
      response.end(encodeLotusStatusResponse({ready: true, binding, generation: '1', service_epoch: epochHex}));
    } else if (route === '/explorer/blocks/by-height/1') {
      response.end(encodeLotusBlockResponse({data: {height: '1', block_id: wire}, snapshot}));
    } else if (route === '/explorer/blocks/by-height/' + blockHeight || route === '/explorer/blocks/' + blockIdDisplay) {
      response.end(encodeLotusBlockResponse({data: {height: String(blockHeight), block_id: blockIdWire}, snapshot}));
    } else {
      response.end(encodeEmptyPagedResponse({snapshot}));
    }
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const invalidPrefix = spawn(process.execPath, ['server.mjs', '--port', '0'], {
    env: {...process.env, CHRONIK_API_PREFIX: '/invalid/prefix'},
    stdio: 'ignore',
  });
  const [invalidCode] = await once(invalidPrefix, 'exit');
  assert.notEqual(invalidCode, 0);

  const child = spawn(process.execPath, ['server.mjs', '--pinned', '--port', '0', '--api',
    'http://127.0.0.1:' + upstream.address().port], {
    env: {...process.env, CHRONIK_API_PREFIX: '/chronik', LOTUS_PROFILE: name, LOTUS_BLOCK_ONE_RPC: checkpoint,
      ...(registryPath ? {LOTUS_PROFILE_REGISTRY: registryPath} : {})},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    const [output] = await once(child.stdout, 'data');
    const url = String(output).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    assert.equal((await fetch(url + '/readyz')).status, 200);
    const readDetail = async (selector = 'by-height/' + blockHeight) => {
      const resp = await fetch(url + '/api/v1/explorer/blocks/' + selector);
      assert.equal(resp.status, 200);
      const {data} = await resp.json();
      assert.equal(data.block_id, blockIdDisplay);
      assert.equal(data.height, String(blockHeight));
      return data;
    };
    assert.deepEqual((await readDetail()).totals, totals);
    assert.deepEqual((await readDetail(blockIdDisplay)).totals, totals);
    for (const [name, path, responseWire, expectedStatus, field, value] of [
      ['matching output', outputPath, outputRecord(txidWire, 7), 200, 'out_idx', '7'],
      ['wrong output txid', outputPath, outputRecord(txhashWire, 7), 503],
      ['wrong output index', outputPath, outputRecord(txidWire, 8), 503],
      ['zero output index', zeroOutputPath, idField(1, zeroTxid), 200, 'out_idx', '0'],
      ['missing output txid', zeroOutputPath, Buffer.alloc(0), 503],
      ['matching txid', byIDPath, transaction(txidWire, txhashWire), 200, 'txid', txidDisplay],
      ['wrong txid', byIDPath, transaction(txhashWire, txidWire), 503],
      ['matching txhash', byHashPath, transaction(txidWire, txhashWire), 200, 'txhash', txhashDisplay],
      ['wrong txhash', byHashPath, transaction(txhashWire, txidWire), 503],
      ['stale cursor', byHashPath, null, 409],
    ]) {
      await t.test(name, async () => {
        record = {path, wire: responseWire, status: responseWire ? 200 : 409};
        const response = await fetch(url + '/api/v1/explorer' + path);
        const json = await response.json();
        assert.equal(response.status, expectedStatus);
        if (expectedStatus === 200) {
          assert.equal(json.data[field], value);
          assert.equal(json.snapshot_token, 'opaque');
        } else {
          assert.equal(json.error.code, expectedStatus === 409 ? 'stale_cursor' : 'index_unavailable');
        }
      });
    }
    record = undefined;
    for (const reply of [
      blockTotalsWire('ff'.repeat(32), blockHeight, amountStrings),
      blockTotalsWire(blockIdWire, blockHeight + 1, amountStrings),
      blockTotalsWire(blockIdWire, blockHeight, amountStrings.slice(0, -1)),
      ...invalid.map(amount => blockTotalsWire(blockIdWire, blockHeight, [amount, ...amountStrings.slice(1)])),
      Buffer.from([0x0a, 99]),
      null,
    ]) {
      totalsReply = reply;
      assert.equal((await readDetail()).totals, undefined);
    }
    assert.equal((await fetch(url + '/api/v1/explorer/broadcast-tx', {method: 'POST'})).status, 405);
    assert.ok(upstreamCalls.includes('/chronik/status'));
    assert.ok(upstreamCalls.includes('/chronik/explorer/blocks/by-height/1'));
    assert.deepEqual(new Set(upstreamCalls.filter(path => path.startsWith('/chronik/block/'))),
      new Set(['/chronik/block/' + blockHeight]));
  } finally {
    child.kill();
    await once(child, 'exit');
    await new Promise(resolve => upstream.close(resolve));
  }
});

test('local workbench receives the display-order branch JSON unchanged', {timeout: 5000}, async t => {
  const {createServer} = await import('node:http');
  const upstream = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.end(JSON.stringify({url: req.url, body}));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => upstream.close());
  const child = spawn(process.execPath, ['server.mjs', '--port', '0', '--workbench',
    '--api', 'http://127.0.0.1:' + upstream.address().port]);
  t.after(() => child.kill());
  const [output] = await once(child.stdout, 'data');
  const url = '/api/v1/explorer/branches/outputs?snapshot_token=opaque';
  const body = JSON.stringify({any_branch: ['01' + 'cd'.repeat(30) + '02']});
  const reply = await fetch(String(output).match(/http:\/\/127\.0\.0\.1:\d+/)[0] + url, {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body,
  });
  assert.deepEqual(await reply.json(), {url, body});
});
