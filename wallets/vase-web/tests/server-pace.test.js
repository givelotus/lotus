import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServerPace } from '../src/server-pace.js';
import { createForeignChainClient, createQuorumForeignChainClient } from '../src/cross-chain-utxo.js';

const MINUTE = 60_000;

function paceWorld(answer = () => new Response('{}')) {
  let clock = 1_800_000_000_000;
  const asked = [];
  const fetchImpl = async (url, init) => {
    asked.push({ url, at: clock });
    return answer(url, init);
  };
  // The gap between two questions passes on the clock of the test.
  const pace = createServerPace({ now: () => clock, wait: async (ms) => { clock += ms; } });
  return {
    asked,
    pass: (ms) => { clock += ms; },
    ask: (url, { server = 'blockcypher', init = { method: 'GET' }, ...rest } = {}) => pace(server, url, init, fetchImpl, rest),
  };
}

test('three hours of an open swap stay below the hourly limit of a free server, and no answer gets old', async () => {
  const w = paceWorld();
  const start = w.asked.length;
  for (let minute = 0; minute < 180; minute += 1) {
    for (let i = 0; i < 6; i += 1) assert.equal((await w.ask(`/q${i}`)).status, 200);
    w.pass(MINUTE);
  }
  const times = w.asked.slice(start).map(({ at }) => at);
  for (const from of times) {
    const inHour = times.filter((at) => at >= from && at < from + 60 * MINUTE).length;
    assert.ok(inHour <= 100, `${inHour} questions in an hour: the server answers 100`);
  }
  const first = w.asked.filter(({ url }) => url === '/q0').map(({ at }) => at);
  const longest = Math.max(...first.slice(1).map((at, i) => at - first[i]));
  assert.ok(longest <= 31 * MINUTE, `an answer was used for ${longest / MINUTE} minutes`);
});

test('a new question and what the user is doing right now are never answered from before', async () => {
  let n = 0;
  const w = paceWorld(() => new Response(String(++n)));
  assert.equal(await (await w.ask('/a')).text(), '1');
  assert.equal(await (await w.ask('/a')).text(), '1', 'asked again within a second');
  assert.equal(await (await w.ask('/b')).text(), '2', 'a question without an answer is asked');
  assert.equal(await (await w.ask('/a', { isFresh: true })).text(), '3');
});

test('a server that says "too many" is left alone for ten minutes, but still gets a claim', async () => {
  let isFull = false;
  const w = paceWorld(() => (isFull ? new Response('too many', { status: 430 }) : new Response('ok')));
  await w.ask('/a');
  isFull = true;
  w.pass(31 * MINUTE);
  assert.equal((await w.ask('/a')).status, 430);
  const before = w.asked.length;
  assert.equal((await w.ask('/a')).status, 429);
  assert.equal(w.asked.length, before, 'the server was asked while it rests: that can turn an hour into a ban');
  isFull = false;
  assert.equal((await w.ask('/push', { init: { method: 'POST', body: 'aa' } })).status, 200, 'a claim does not wait for the rest');
  w.pass(11 * MINUTE);
  assert.equal((await w.ask('/a')).status, 200);
});

test('a server without a published limit is asked every time', async () => {
  const w = paceWorld();
  for (let i = 0; i < 5; i += 1) await w.ask('/a', { server: 'esplora' });
  assert.equal(w.asked.length, 5);
});

test('A3b: a server that takes the question and never answers does not hold up a claim with a public secret', async () => {
  const realFetch = globalThis.fetch;
  const realTimeout = AbortSignal.timeout;
  const waits = [];
  const keepAlive = setInterval(() => {}, 1_000);
  AbortSignal.timeout = (ms) => { waits.push(ms); return realTimeout.call(AbortSignal, 30); };
  globalThis.fetch = (url, { signal } = {}) => (url.startsWith('http://silent')
    ? new Promise((_, reject) => { signal?.addEventListener('abort', () => reject(signal.reason)); })
    : Promise.resolve(url.endsWith('/hash') ? new Response('aa'.repeat(32)) : Response.json({ height: 7, mediantime: 9 })));
  try {
    const client = createQuorumForeignChainClient({
      chain: 'bitcoin', network: 'regtest', endpoints: ['http://silent.example', 'http://fine.example'], createSingleClient: createForeignChainClient,
    });
    const limit = new Promise((done) => { setTimeout(done, 3_000, 'it never ended'); });
    assert.equal((await Promise.race([client.anyServer.getTipInfo(), limit])).height, 7, 'one silent server holds up the claim');
    await assert.rejects(Promise.race([client.getTipInfo(), limit.then(() => null)]), { code: 'server_quorum_wait' });
    assert.ok(waits.length > 0 && waits.every((ms) => ms <= 30_000));
  } finally {
    globalThis.fetch = realFetch;
    AbortSignal.timeout = realTimeout;
    clearInterval(keepAlive);
  }
});

test('A3a: of three servers, one with a wrong height changes nothing, and two that disagree stop Vase', async () => {
  const tipOf = (heights) => createQuorumForeignChainClient({
    chain: 'ecash', network: 'regtest', endpoints: heights.map(String),
    createSingleClient: ({ endpoint }) => ({ getTipInfo: async () => ({ height: Number(endpoint), medianTimePast: Number(endpoint) }) }),
  }).getTipInfo();
  for (const wrong of [1, 98, 103, 9_000_000]) {
    for (const heights of [[wrong, 100, 101], [100, wrong, 101], [101, 100, wrong]]) {
      const { height } = await tipOf(heights);
      assert.ok(height === 100 || (height === 101 && wrong === 103), `${heights} gives ${height}`);
    }
  }
  await assert.rejects(tipOf([1, 100, 9_000_000]), { code: 'server_quorum_wait' });
  await assert.rejects(tipOf([1, 100]), { code: 'server_quorum_wait' });
});
