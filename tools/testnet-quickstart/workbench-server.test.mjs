import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { encodeLotusError, encodeLotusStatusResponse } from '../../explorer/chronik-proto.mjs';

async function listen(t, handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return server.address().port;
}

async function startWorkbench(t, node) {
  const script = fileURLToPath(new URL('./workbench-server.mjs', import.meta.url));
  const nodes = [{ name: 'Test wallet', wallet: 'demo', ...node }];
  const child = spawn(process.execPath, [script, '--port', '0', '--bind', '127.0.0.1', '--nodes-json', JSON.stringify(nodes)], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exit = once(child, 'exit');
  t.after(async () => {
    child.kill();
    await exit;
  });
  const stdout = createInterface({ input: child.stdout });
  const [line] = await Promise.race([
    once(stdout, 'line'),
    exit.then(([code]) => { throw new Error(`Workbench exited with code ${code}`); }),
  ]);
  const baseUrl = line.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
  assert.ok(baseUrl, line);
  return baseUrl;
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks));
}

test('workbench forwards exact payment amounts to the wallet', { timeout: 10_000 }, async (t) => {
  const requests = [];
  const rpcPort = await listen(t, async (req, res) => {
    requests.push(await readJsonBody(req));
    res.end(JSON.stringify({ result: 'a'.repeat(64) }));
  });
  const baseUrl = await startWorkbench(t, { rpcPort });

  const exactAmount = '4.5678910000000001';
  const post = (amountField) => fetch(new URL('api/send-tx', baseUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: `{"address":"recipient"${amountField}}`,
  });
  for (const [amountField, expected] of [
    [`,"amount":${exactAmount}`, exactAmount],
    [',"amount":" 4.567891 "', '4.567891'],
    [',"amount":0', '0'],
    ['', '25'],
  ]) {
    const response = await post(amountField);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).amountXpi, expected);
    assert.equal(requests.at(-1).method, 'sendtoaddress');
    assert.deepEqual(requests.at(-1).params, ['recipient', expected]);
  }
  assert.equal((await post(',"amount":true')).status, 500);
  assert.equal(requests.length, 4);
});

test('Explorer fallback requires a stable node and index snapshot', { timeout: 10_000 }, async (t) => {
  const genesisDisplay = '01' + 'ab'.repeat(30) + '02';
  const genesis = '02' + 'ab'.repeat(30) + '01';
  const binding = { chain_id: '23'.repeat(32), genesis, profile_id: '34'.repeat(32) };
  const anchor = { block_id: genesis, height: '0' };
  const ready = {
    api_version: '1', ready: true, reason: 'ready', binding,
    service_epoch: '45'.repeat(16), generation: '9007199254740993',
    indexed_anchor: anchor, authoritative_anchor: anchor,
    coverage: { complete: true, scope: 'canonical_confirmed', from_height: '0', through_height: '0' },
    capabilities: null, limits: null,
  };
  let status = ready;
  let advanceDuringRead = false;
  const rpc = {
    getblockchaininfo: { blocks: 0, bestblockhash: genesisDisplay },
    getchainconfig: { chain: { genesis: genesisDisplay, chainid: binding.chain_id } },
    getblockhash: genesisDisplay,
    getblockheader: { height: 0, time: 1, size: 200, nTx: 1, confirmations: 1 },
  };
  const rpcPort = await listen(t, async (req, res) => {
    const { method } = await readJsonBody(req);
    if (advanceDuringRead && method === 'getblockheader') status = { ...ready, generation: '9007199254740994' };
    res.end(JSON.stringify({ result: rpc[method] }));
  });
  const expectedSnapshot = {
    ...binding, tip: genesis, height: '0', service_epoch: ready.service_epoch, generation: ready.generation,
  };
  const missing = {
    api_version: '1', error: { code: 'not_in_covered_chain', meaning: 'Absent' },
    snapshot: expectedSnapshot, coverage: ready.coverage,
  };
  const chronikPort = await listen(t, (req, res) => {
    assert.equal(req.headers.accept, 'application/x-protobuf');
    res.setHeader('Content-Type', 'application/x-protobuf');
    if (req.url === '/status' && status) return res.end(encodeLotusStatusResponse(status));
    res.statusCode = 404;
    res.end(req.url === '/explorer/blocks/absent' ? encodeLotusError(missing) : undefined);
  });
  const baseUrl = await startWorkbench(t, { rpcPort, chronikPort });
  const read = async (route) => {
    const response = await fetch(new URL('api/v1/explorer' + route, baseUrl));
    return { status: response.status, json: await response.json() };
  };

  assert.deepEqual(await read('/status'), { status: 200, json: ready });
  const blocks = await read('/blocks');
  assert.equal(blocks.status, 200);
  assert.deepEqual(blocks.json.snapshot, expectedSnapshot);
  assert.deepEqual(blocks.json.coverage, ready.coverage);
  assert.equal(blocks.json.data.items[0].block_id, genesis);
  assert.deepEqual(await read('/blocks/absent'), { status: 404, json: missing });
  assert.equal((await read('/assets')).status, 503);

  for (const invalid of [
    null,
    { ...ready, ready: false },
    { ...ready, binding: { ...binding, chain_id: '56'.repeat(32) } },
    { ...ready, binding: { ...binding, genesis: genesisDisplay } },
    { ...ready, indexed_anchor: { ...anchor, block_id: '12'.repeat(32) } },
    { ...ready, coverage: { ...ready.coverage, from_height: '1' } },
  ]) {
    status = invalid;
    const unavailable = await read('/blocks');
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.json.error.code, 'index_unavailable');
    assert.equal(unavailable.json.snapshot, null);
  }
  status = null;
  assert.equal((await read('/status')).status, 503);
  status = ready;
  advanceDuringRead = true;
  assert.equal((await read('/blocks')).status, 503);
});
