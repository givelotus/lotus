import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import http from 'node:http';
import {connect} from 'node:net';
import {test} from 'node:test';
import {Window} from 'happy-dom';

const registry = JSON.parse(await readFile('../../docs/lotus-v2/network-profiles/v1.json', 'utf8'));
const name = registry.active_profiles.regtest;
const profile = registry.profiles[name];
const checkpoint = '12' + 'ab'.repeat(31);
const hostedRegistryPath = '../../docs/lotus-v2/network-profiles/release-testnet-review/profiles-v1.json';
const hostedName = 'lotus-v2-testnet-placeholder-5e8fa08f';
const hostedProfile = JSON.parse(await readFile(hostedRegistryPath, 'utf8')).profiles[hostedName];
const hostedHost = 'explorer.lotus.net';

function statsIdentity(name, profile) {
  const bytes = Buffer.from(checkpoint, 'hex');
  return {
    profile: name,
    genesis: profile.genesis_chronik_hex,
    signing_chain_id: profile.signing_chain_id_hex,
    index_profile_id: profile.chronik_index_profile_id,
    block_one: (profile.rpc_genesis_byte_order === 'reverse-native' ? bytes.reverse() : bytes).toString('hex'),
  };
}

const identity = statsIdentity(name, profile);
const from = '2026-11-28';
const to = '2026-11-30';
const daily = '/v1/stats/daily';
const route = daily + '?' + new URLSearchParams({from, to});
const asOf = {height: '1220', block_id: '23'.repeat(32)};
const sourceTip = {height: '1221', block_id: '45'.repeat(32)};
const buckets = [
  {day: from, blocks: '5', transactions: '23', provisional: false},
  {day: '2026-11-29', blocks: '2', transactions: '9007199254740993', provisional: true},
];
const response = {
  ...identity, as_of: asOf, last_observed_source_tip: asOf, revision: '7',
  observed_at: '2026-11-29T01:02:03Z', validated_at: '2026-11-29T01:03:04Z',
  coverage: {from_height: '0', through_height: asOf.height, complete: true, scope: 'canonical_confirmed'},
  from, to, buckets, freshness: 'current', fresh: true,
};

async function fixture(t, options = {pinned: true}) {
  const calls = [];
  const expected = options.hosted ? {...response, ...statsIdentity(hostedName, hostedProfile)} : response;
  let reply = (req, res) => {
    const {searchParams} = new URL(req.url, 'http://localhost');
    res.end(JSON.stringify({...expected, from: searchParams.get('from'), to: searchParams.get('to'),
      buckets: req.url === route ? buckets : []}));
  };
  const stats = http.createServer((req, res) => {
    calls.push({url: req.url, method: req.method, headers: req.headers});
    reply(req, res);
  });
  stats.listen(0, '127.0.0.1');
  await once(stats, 'listening');
  const env = {...process.env, LOTUS_PROFILE: options.hosted ? hostedName : name,
    LOTUS_BLOCK_ONE_RPC: checkpoint};
  if (options.hosted) env.LOTUS_PROFILE_REGISTRY = hostedRegistryPath;
  else delete env.LOTUS_PROFILE_REGISTRY;
  const child = spawn(process.execPath,
    ['server.mjs', '--port', '0', '--api', 'http://127.0.0.1:1',
      ...(options.hosted ? ['--hosted-review'] : options.pinned ? ['--pinned'] : []),
      ...(options.disabled ? [] : ['--stats-api', 'http://127.0.0.1:' + stats.address().port])],
    {env, stdio: ['ignore', 'pipe', 'pipe']});
  const stopped = once(child, 'close');
  let stderr = '';
  child.stderr.on('data', chunk => stderr += chunk);
  t.after(async () => {
    child.kill();
    await stopped;
    stats.closeAllConnections();
    await new Promise(resolve => stats.close(resolve));
  });
  const output = await Promise.race([once(child.stdout, 'data'), stopped]);
  const origin = String(output[0]).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(origin, 'private Explorer starts: ' + stderr);
  return {origin, calls, expected, setReply: handler => { reply = handler; }};
}

async function hostedRead(origin, path, {
  method = 'GET', headers = {Host: hostedHost},
} = {}) {
  const [res] = await once(http.request(origin, {path, method, headers}).end(), 'response');
  res.setEncoding('utf8');
  let body = '';
  for await (const chunk of res) body += chunk;
  return {status: res.statusCode, headers: res.headers, body};
}


test('daily proxy allows the fixed private route, rejects bad input and checks every identity field', async t => {
  const {origin, calls, setReply} = await fixture(t);
  const read = (path, options) => fetch(origin + path, options);
  const result = await read(route, {headers: {Authorization: 'fixture', Cookie: 'secret=fixture'}});
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.equal(result.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(await result.json(), response);
  assert.equal(calls[0].url, route);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].headers.authorization, undefined);
  assert.equal(calls[0].headers.cookie, undefined);

  const authority = new URL(origin).host;
  for (const host of ['another.example', '127.0.0.1:1', 'user@' + authority]) {
    const [rejected] = await once(http.get(origin + route, {headers: {Host: host}}), 'response');
    assert.equal(rejected.statusCode, 421, host);
    rejected.resume();
  }
  assert.equal(calls.length, 1);

  for (const query of [
    '', '?from=2026-11-28&to=2026-12-30', '?from=2026-11-28&to=2026-11-28',
    '?from=2026-02-29&to=2026-03-01', '?from=0000-01-01&to=0000-01-02',
    '?from=2026-11-28&from=2026-11-29', '?%66rom=2026-11-28&to=2026-11-30',
    '?from=2026-11-28&to=2026-11-30&url=http://127.0.0.1:1',
  ]) {
    assert.equal((await read(daily + query)).status, 400, query);
  }
  assert.equal((await read(route, {method: 'HEAD'})).status, 405);
  assert.equal((await read(route, {method: 'POST', body: 'a'})).status, 405);
  assert.equal((await read('/v1/stats/healthz')).status, 404);
  assert.equal((await read('/getblockchaininfo')).status, 404);
  const socket = connect({host: '127.0.0.1', port: Number(new URL(origin).port)});
  try {
    await once(socket, 'connect');
    socket.write('GET ' + route + ' HTTP/1.1\r\nHost: ' + authority + '\r\nContent-Length: 200\r\n\r\na');
    const [badBody] = await once(socket, 'data', {signal: AbortSignal.timeout(1000)});
    assert.match(String(badBody), /HTTP\/1.1 400/);
    assert.match(String(badBody), /Connection: close/i);
  } finally {
    socket.destroy();
  }
  assert.equal(calls.length, 1);
  assert.equal((await read(daily + '?to=2026-12-29&from=2026-11-28')).status, 200);
  assert.equal(calls.at(-1).url, daily + '?from=2026-11-28&to=2026-12-29');

  for (const key of Object.keys(identity)) {
    setReply((req, res) => res.end(JSON.stringify({...response, [key]: 'wrong'})));
    const mismatch = await read(route);
    assert.equal(mismatch.status, 503, key);
    assert.equal((await mismatch.json()).error.code, 'stats_identity_mismatch');
  }

  const count = calls.length;
  setReply((req, res) => res.writeHead(302, {Location: '/v1/stats/other'}).end());
  assert.equal((await read(route)).status, 503);
  assert.equal(calls.length, count + 1);
  setReply((req, res) => res.end('x'.repeat(262145)));
  assert.equal((await read(route)).status, 503);
});

test('private hosted review opts into the same-origin history and retains its request bounds', async t => {
  const {origin, calls, expected, setReply} = await fixture(t, {hosted: true});
  const root = await hostedRead(origin, '/');
  assert.equal(root.status, 200);
  assert.match(root.body, /TESTNET · LOTUS V2 · TEST FUNDS ONLY/);
  assert.match(root.body, /id="open-history" href="#\/history"(?=>)/);

  for (const headers of [
    {Host: new URL(origin).host},
    {Host: 'another.example'},
    ['Host', hostedHost, 'Host', 'another.example'],
  ]) {
    assert.equal((await hostedRead(origin, route, {headers})).status, 421);
  }
  assert.equal((await hostedRead(origin, 'https://another.example' + route)).status, 421);
  assert.equal((await hostedRead(origin, route, {method: 'POST'})).status, 405);
  assert.equal((await hostedRead(origin, daily + '?from=2026-11-28&to=2026-12-30')).status, 400);
  assert.equal(calls.length, 0);

  const result = await hostedRead(origin, route);
  assert.equal(result.status, 200);
  assert.equal(result.headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(result.body), expected);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].url, route);

  for (const key of Object.keys(identity)) {
    setReply((req, res) => res.end(JSON.stringify({...expected, [key]: 'mismatch'})));
    const denied = await hostedRead(origin, route);
    assert.equal(denied.status, 503, key);
    const body = JSON.parse(denied.body);
    assert.equal(body.error.code, 'stats_identity_mismatch');
    assert.equal(body.snapshot, null);
    assert.equal(body.coverage, null);
    assert.doesNotMatch(denied.body, /"buckets"|:"mismatch"/);
  }

  const stale = {...expected, freshness: 'source_unavailable', fresh: false};
  setReply((req, res) => res.end(JSON.stringify(stale)));
  assert.equal((await hostedRead(origin, '/readyz')).status, 503);
  const stored = await hostedRead(origin, route);
  assert.equal(stored.status, 200);
  assert.deepEqual(JSON.parse(stored.body), stale);
});

test('daily proxy stays dark without opt-in and rejects unpinned or public configuration', async t => {
  const {origin, calls} = await fixture(t, {pinned: true, disabled: true});
  assert.equal((await fetch(origin + route)).status, 404);
  assert.match(await (await fetch(origin)).text(), /id="open-history" href="#\/history" hidden/);
  assert.equal(calls.length, 0);
  const hosted = await fixture(t, {hosted: true, disabled: true});
  assert.equal((await hostedRead(hosted.origin, route)).status, 404);
  assert.match((await hostedRead(hosted.origin, '/')).body, /id="open-history" href="#\/history" hidden/);
  assert.equal(hosted.calls.length, 0);
  const env = {...process.env, CHRONIK_ORIGIN: 'http://127.0.0.1:1',
    LOTUS_PROFILE: name, LOTUS_BLOCK_ONE_RPC: checkpoint};
  delete env.LOTUS_PROFILE_REGISTRY;
  for (const args of [
    ['--stats-api', 'http://127.0.0.1:1'],
    ['--public-testnet', '--stats-api', 'http://127.0.0.1:1'],
    ['--hosted-review', '--stats-api', 'http://127.0.0.1:1'],
    ['--deployed', '--stats-api', 'http://127.0.0.1:1'],
    ['--pinned', '--stats-api', 'http://example.com'],
    ['--pinned', '--stats-api', 'http://localhost:8091/another'],
    ['--pinned', '--stats-api', 'http://user@localhost:8091'],
  ]) {
    const child = spawn(process.execPath, ['server.mjs', '--port', '0', '--api', 'http://127.0.0.1:1', ...args],
      {env, stdio: 'ignore'});
    assert.notEqual((await once(child, 'exit'))[0], 0, args);
  }
});

test('history navigation renders exact source and counts and distinguishes provisional, stale, empty and failed reads', async t => {
  const {origin, calls, setReply} = await fixture(t);
  const win = new Window({url: origin + '/#/history'});
  const index = await (await fetch(origin)).text();
  win.document.write(index);
  for (const key of ['window', 'document', 'location', 'sessionStorage']) {
    globalThis[key] = key === 'window' ? win : win[key];
  }
  t.after(() => win.happyDOM.abort());
  const query = selector => win.document.querySelector(selector);
  const waitFor = async (condition, description) => {
    for (let i = 0; i < 150; i++) {
      if (condition()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail(description);
  };
  await import('../dist/app.js?history-test');
  assert.equal(query('#open-history').hidden, false);
  assert.equal(query('#results h2').textContent, 'Chain history');
  const status = () => query('#results [role="status"]').textContent;
  const text = () => query('#results').textContent;
  await waitFor(() => status().includes('No blocks were recorded'), 'default range loaded');
  const defaultQuery = new URL(calls.at(-1).url, origin).searchParams;
  assert.equal((Date.parse(defaultQuery.get('to')) - Date.parse(defaultQuery.get('from'))) / 86400000, 7);

  const submit = () => query('#history-from').form.dispatchEvent(new win.Event('submit', {cancelable: true}));
  query('#history-from').value = from;
  query('#history-to').value = '2026-11-29';
  submit();
  await waitFor(() => query('table') !== null, 'daily window loaded');
  assert.equal(calls.at(-1).url, route);
  assert.match(text(), /Current at last verification/);
  assert.match(text(), /Revision observed at2026-11-29 01:02:03 UTC/);
  assert.match(text(), /Last verified at2026-11-29 01:03:04 UTC/);
  assert.match(text(), new RegExp('Last observed source block' + BigInt(asOf.height).toLocaleString() + ' · ' + asOf.block_id));
  const table = query('#results table');
  const details = query('#results details');
  assert.match(table.previousElementSibling.textContent, /^Counts through block /);
  assert.ok(table.compareDocumentPosition(details) & win.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.equal(details.open, false);
  assert.equal(details.querySelector('summary').textContent, 'Observation details');
  assert.deepEqual([...details.querySelectorAll('code')].map(code => code.textContent),
    [asOf.block_id, asOf.block_id]);
  assert.equal(query('caption').textContent, 'Confirmed daily activity (UTC)');
  assert.deepEqual([...query('tbody tr:first-child').children].map(cell => cell.textContent), [from, '5', '23', '—']);
  assert.deepEqual([...query('tbody tr:nth-child(2)').children].map(cell => cell.textContent),
    ['2026-11-29', '2', BigInt(buckets[1].transactions).toLocaleString(), 'Provisional']);
  assert.equal(query('tbody th').scope, 'row');
  assert.equal(query('thead th').scope, 'col');

  const resubmit = async (body, check, statusCode = 200) => {
    setReply((req, res) => res.writeHead(statusCode).end(JSON.stringify(body)));
    submit();
    await waitFor(check, 'new history state loaded');
  };
  await resubmit({...response, freshness: 'catching_up', fresh: false, last_observed_source_tip: sourceTip},
    () => text().includes('Catching up.'));
  assert.match(text(), new RegExp('Last observed source block' + BigInt(sourceTip.height).toLocaleString() + ' · ' + sourceTip.block_id));
  assert.deepEqual([...query('#results details').querySelectorAll('code')].map(code => code.textContent),
    [asOf.block_id, sourceTip.block_id]);
  await resubmit({...response, freshness: 'rebuilding', fresh: false}, () => text().includes('Stale.'));
  assert.match(text(), new RegExp(asOf.block_id));
  assert.ok(query('table'));
  const transient = async () => resubmit({}, () => /unavailable/i.test(status()), 503);
  for (let attempt = 0; attempt < 2; attempt++) {
    await transient();
    assert.match(status(), /2026-11-28 through 2026-11-29/);
    assert.match(status(), /stale/i);
    assert.equal(query('tbody tr:first-child td:nth-child(3)').textContent, '23');
    assert.deepEqual([...query('#results details').querySelectorAll('code')].map(code => code.textContent),
      [asOf.block_id, asOf.block_id]);
    assert.match(query('#results details').textContent, /Last verified at2026-11-29 01:03:04 UTC/);
  }
  const recovered = {...response, as_of: sourceTip, last_observed_source_tip: sourceTip, revision: '8',
    coverage: {...response.coverage, through_height: sourceTip.height},
    buckets: [{...buckets[0], transactions: '24'}]};
  await resubmit(recovered, () => status().includes('Current at last verification.'));
  assert.equal(query('tbody tr:first-child td:nth-child(3)').textContent, '24');
  assert.match(query('#results details').textContent, /Revision8/);
  assert.deepEqual([...query('#results details').querySelectorAll('code')].map(code => code.textContent),
    [sourceTip.block_id, sourceTip.block_id]);
  assert.doesNotMatch(status(), /stale/i);

  await resubmit({...recovered, buckets: [{...buckets[0], transactions: 'invalid'}]},
    () => /unavailable/i.test(status()));
  assert.equal(query('table'), null);
  await transient();
  assert.equal(query('table'), null);
  await resubmit(recovered, () => query('table') !== null);

  const originalFetch = globalThis.fetch;
  const malformedEnvelope = t.mock.method(globalThis, 'fetch', (url, options) => {
    if (new URL(url).pathname !== daily) return originalFetch(url, options);
    assert.equal(options.cache, 'no-store');
    return Promise.resolve(new Response(JSON.stringify({
      api_version: '1', error: {code: 'index_unavailable', meaning: 'Try again'},
      snapshot: null,
    }), {status: 503}));
  });
  submit();
  await waitFor(() => /unavailable/i.test(status()), 'malformed outage response handled');
  assert.equal(query('table'), null);
  malformedEnvelope.mock.restore();
  await transient();
  assert.equal(query('table'), null);
  await resubmit(recovered, () => query('table') !== null);

  query('#history-to').value = '2026-11-28';
  await transient();
  assert.equal(query('table'), null);
  query('#history-to').value = '2026-11-29';
  await transient();
  assert.equal(query('table'), null);

  let releaseOlder;
  setReply((_req, res) => { releaseOlder = () => res.end(JSON.stringify(response)); });
  submit();
  await waitFor(() => releaseOlder, 'older history response reached controlled delay');
  await resubmit(recovered, () => query('table') !== null);
  releaseOlder();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(query('tbody tr:first-child td:nth-child(3)').textContent, '24');
  assert.deepEqual([...query('#results details').querySelectorAll('code')].map(code => code.textContent),
    [sourceTip.block_id, sourceTip.block_id]);

  await resubmit({...response, buckets: []}, () => text().includes('No blocks were recorded'));
  assert.equal(query('table'), null);
  await resubmit(recovered, () => query('table') !== null);
  await resubmit({...response, profile: 'different-chain'}, () => text().includes('does not match'));
  assert.equal(query('table'), null);
  await resubmit({}, () => text().includes('temporarily unavailable'), 503);
  assert.equal(query('table'), null);
  assert.doesNotMatch(text(), /No blocks were recorded/);

  await resubmit(recovered, () => query('table') !== null);
  const beforeInvalid = calls.length;
  query('#history-to').value = '2026-12-29';
  submit();
  assert.match(text(), /Choose a valid range/);
  assert.equal(calls.length, beforeInvalid);
  query('#history-to').value = '2026-11-29';
  await transient();
  assert.equal(query('table'), null);

  let release;
  setReply((req, res) => { release = () => res.end(JSON.stringify(response)); });
  submit();
  await waitFor(() => release, 'history response reached controlled delay');
  win.location.hash = '#/mining-cost';
  await waitFor(() => !query('#history-from'), 'navigation left history');
  const nextScreen = text();
  release();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(text(), nextScreen);
});
