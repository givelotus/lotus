import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bytesToHex, hexToBytes, setHeaderNonce } from '../../node-pwa/src/lib/mining-hashes.js';
import { lotusRpcHashOrder } from '../../node-pwa/src/lib/lotus-rpc-hash.js';
import { compactTarget } from '../../node-pwa/src/lib/mining-work.js';
import { decodePoolJob, poolWorkerPayout } from '../../node-pwa/src/lib/pool-mining.js';
import { encodeTyped } from '../../node-pwa/src/lib/xpiaddr.js';
import { BrowserPoolMiner, RetryablePoolWorkError } from '../../node-pwa/src/lib/browser-pool-miner.js';
import { createNativeMiningPool } from '../src/native-mining-pool.js';
import { knownNetworks } from '../src/networks.js';
import { connectSrcDirective, resolveMiningPoolOrigin } from '../scripts/live-server.mjs';

const address = encodeTyped('txpi', new Uint8Array(32).fill(3), 1);
const worker = `${address}.vase-fixture`;
const parent = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
const checkpoint = '02'.repeat(32);
const baseProfile = {
  genesis_chronik_hex: '03'.repeat(32), signing_chain_id_hex: '04'.repeat(32),
  chronik_index_profile_id: '05'.repeat(32), native_address_hrp: 'txpi', rpc_genesis_byte_order: 'reverse-native',
};
const reverseHex = value => bytesToHex(hexToBytes(value).reverse());
const rpcHexFor = (digest, rpcOrder) => rpcOrder === 'native' ? digest : reverseHex(digest);
const binding = { genesis: baseProfile.genesis_chronik_hex, chainId: baseProfile.signing_chain_id_hex, profileId: baseProfile.chronik_index_profile_id };
const feeAddress = encodeTyped('txpi', new Uint8Array(32).fill(6), 1);
const header = new Uint8Array(134);
header.set(hexToBytes(parent));
new DataView(header.buffer).setUint32(32, 0x207fffff, true);
function makeJob(rpcOrder = 'reverse-native') {
  return {
    protocol: 1, worker_id: worker, job_id: '18446744073709551615', height: 5,
    chain_id: binding.chainId, prev_block_hash: rpcHexFor(parent, rpcOrder), nonce_prefix: 0xffffff,
    header_hex: bytesToHex(setHeaderNonce(header, 0xffffffn << 40n)),
    share_target: 'bf' + 'ff'.repeat(31), network_target: bytesToHex(compactTarget(0x207fffff).reverse()),
    operator_fee_bps: 125, operator_address: feeAddress,
    worker_reward_sats: '9007199254740993', operator_commission_sats: 125,
    coinbase_outputs: [{ value_sats: '9007199254741118', script_hex: '', branch_root: '12'.repeat(32) }],
  };
}
const job = makeJob('reverse-native');
const wonBlockDigest = '07' + '89'.repeat(31);

function fixture({ poolOrigin = '', EventSource, rpcOrder = 'reverse-native' } = {}) {
  const calls = [];
  const profile = { ...baseProfile, rpc_genesis_byte_order: rpcOrder };
  const tip = { blockId: parent, height: 4n };
  const initialJob = makeJob(rpcOrder);
  const data = {
    checkpoint, job: initialJob, block: null, tip,
    status: { ready: true, binding, indexedAnchor: tip, authoritativeAnchor: tip },
    stats: { enabled: true, payout_ready: true, pool_address: feeAddress, operator_fee_bps: 125, operator_address: feeAddress, unpaid_weight: '42042' },
    async verifyCheckpoint() { return { hash: data.checkpoint }; },
    async submit() { return { accepted: true, block_found: true, block_hash: rpcHexFor(wonBlockDigest, rpcOrder) }; },
  };
  const pool = createNativeMiningPool({
    address, label: 'vase-fixture', profile, checkpoint, poolOrigin, EventSource,
    verifyCheckpoint: () => data.verifyCheckpoint(),
    chronik: {
      async status() { return data.status; },
      async explorerBlockByHeight(height) { assert.equal(height, 5); return { block: data.block, snapshot: binding }; },
    },
    async fetcher(path, options) {
      const url = new URL(path, 'https://wallet.example');
      const parsedBody = options.body ? JSON.parse(options.body) : undefined;
      calls.push({ origin: url.origin, url: url.pathname, query: Object.fromEntries(url.searchParams), method: options.method, body: parsedBody, credentials: options.credentials });
      if (url.pathname === '/pool/stats' && !url.search) return Response.json(data.stats);
      if (url.pathname === '/pool/stats') return new Response(`{"worker_id":"${worker}","expected_payment_sats":9007199254740993,"paid_next_block":true}`);
      if (url.pathname === '/pool/jobs') return data.job instanceof Response ? data.job : Response.json(data.job);
      if (url.pathname === '/pool/submit') {
        const result = await data.submit(parsedBody);
        return result instanceof Response ? result : Response.json(result);
      }
      assert.fail(`Unexpected native request ${url.pathname}`);
    },
  });
  return { calls, pool, data };
}

for (const rpcOrder of ['reverse-native', 'native']) {
  test(`native wallet mining preserves numeric job, ${rpcOrder} parent and direct JSON uint64 submit`, async () => {
    const { calls, pool, data } = fixture({ poolOrigin: 'https://testnet.lotus.net', rpcOrder });
    assert.equal(pool.rpcHashOrder, lotusRpcHashOrder(rpcOrder));
    const { terms, worker: stats } = await pool.review();
    assert.deepEqual(poolWorkerPayout(stats), { eligible: true, atoms: '9007199254740993' });
    const raw = await pool.call('getminingjob', [pool.workerId], {});
    const work = decodePoolJob(raw, pool.descriptor, pool.workerId, terms, pool.rpcHashOrder);
    assert.equal(work.parent, rpcHexFor(parent, rpcOrder));
    assert.equal(work.payout.worker_reward_sats, '9007199254740993');
    const nonce = '18446744073709551615';
    const result = await pool.call('submitminingshare', [work.jobId, pool.workerId, nonce], {});
    assert.deepEqual(calls.at(-1), {
      origin: 'https://testnet.lotus.net',
      url: '/pool/submit',
      query: {},
      method: 'POST',
      body: { job_id: work.jobId, worker, nonce },
      credentials: 'omit',
    });
    assert.equal(result.accepted, true);
    assert.equal(result.block_hash, rpcHexFor(wonBlockDigest, rpcOrder));
    assert.equal(await pool.confirmedBlock(result), false);
    data.block = {
      summary: { blockId: wonBlockDigest, status: 'confirmed', confirmations: 1n },
      headerWire: data.job.header_hex,
    };
    assert.equal(await pool.confirmedBlock(result), false);
    data.block.headerWire = bytesToHex(setHeaderNonce(header, BigInt(nonce)));
    assert.equal(await pool.confirmedBlock(result), true);
    if (rpcOrder === 'reverse-native') {
      data.block.summary = { ...data.block.summary, blockId: result.block_hash };
      assert.equal(await pool.confirmedBlock(result), false);
      data.block.summary = { ...data.block.summary, blockId: wonBlockDigest };
    }
    await assert.rejects(pool.call('submitminingshare', [work.jobId, pool.workerId, nonce], {}), /current work/);

    data.submit = async () => ({ accepted: true, block_found: false });
    const next = await pool.call('submitminingshare', [work.jobId, pool.workerId, '18446744073709551614'], {});
    assert.equal(next.accepted, true);
    assert.equal(await pool.confirmedBlock(next), false);
    assert.equal(await pool.confirmedBlock(result), true);

    // Opposite-order prev_block_hash is rejected as a tip mismatch.
    data.job = { ...data.job, prev_block_hash: reverseHex(data.job.prev_block_hash) };
    await assert.rejects(pool.call('getminingjob', [pool.workerId], {}), /tip changed/);
  });
}

test('native mining rejects unknown RPC hash byte orders', () => {
  assert.throws(() => createNativeMiningPool({
    address, label: 'vase-fixture', checkpoint,
    profile: { ...baseProfile, rpc_genesis_byte_order: 'unknown' },
    chronik: {}, verifyCheckpoint: async () => ({ hash: checkpoint }),
  }), /verified Lotus network/);
});

test('distinct shares can be in flight for one job, without posting duplicate or retired work', async () => {
  const { calls, pool, data } = fixture();
  const firstNonce = '18446744073709551615';
  const secondNonce = '18446744073709551614';
  const firstPosted = Promise.withResolvers();
  const firstResponse = Promise.withResolvers();
  data.submit = async body => {
    if (body.nonce === firstNonce) {
      firstPosted.resolve();
      await firstResponse.promise;
    }
    return { accepted: true, block_found: false, share_target: job.share_target };
  };

  await pool.review();
  await pool.call('getminingjob', [pool.workerId], {});
  const first = pool.call('submitminingshare', [job.job_id, pool.workerId, firstNonce], {});
  try {
    await firstPosted.promise;
    const second = await pool.call('submitminingshare', [job.job_id, pool.workerId, secondNonce], {});
    assert.equal(second.accepted, true);
    await pool.call('getminingjob', [pool.workerId], {});
    await assert.rejects(pool.call('submitminingshare', [job.job_id, pool.workerId, firstNonce], {}), /current work/);
    data.job = { ...job, job_id: '4' };
    await pool.call('getminingjob', [pool.workerId], {});
    await assert.rejects(pool.call('submitminingshare', [job.job_id, pool.workerId, '18446744073709551613'], {}), /current work/);
  } finally {
    firstResponse.resolve();
  }
  assert.equal((await first).accepted, true);
  assert.deepEqual(calls.filter(call => call.url === '/pool/submit').map(call => call.body.nonce), [firstNonce, secondNonce]);
});

test('a job replaced while checking its share never posts that share', async () => {
  const { calls, pool, data } = fixture();
  await pool.review();
  await pool.call('getminingjob', [pool.workerId], {});
  const checkingTip = Promise.withResolvers();
  const releaseTip = Promise.withResolvers();
  const check = data.verifyCheckpoint;
  data.verifyCheckpoint = async () => {
    data.verifyCheckpoint = check;
    checkingTip.resolve();
    await releaseTip.promise;
    return check();
  };
  const share = pool.call('submitminingshare', [job.job_id, pool.workerId, '18446744073709551615'], {});
  await checkingTip.promise;
  data.job = { ...job, job_id: '4' };
  await pool.call('getminingjob', [pool.workerId], {});
  releaseTip.resolve();
  await assert.rejects(share, /Waiting for fresh work/);
  assert.equal(calls.some(call => call.url === '/pool/submit'), false);
});

test('wrong checkpoint, binding or tip does not allow mining on a different chain', async () => {
  const { calls, pool, data } = fixture();
  await pool.review();
  data.checkpoint = 'ff'.repeat(32);
  await assert.rejects(pool.call('getminingjob', [pool.workerId], {}), /node changed/);
  assert.equal(calls.some(call => call.url === '/pool/jobs'), false);
  data.checkpoint = checkpoint;
  data.status = { ...data.status, binding: { ...binding, profileId: 'ff'.repeat(32) } };
  await assert.rejects(pool.call('getminingjob', [pool.workerId], {}), /node changed/);
  assert.equal(calls.some(call => call.url === '/pool/jobs'), false);
  data.status = { ...data.status, binding };
  data.job = { ...job, prev_block_hash: 'ff'.repeat(32) };
  await assert.rejects(pool.call('getminingjob', [pool.workerId], {}), /tip changed/);
  assert.equal(calls.some(call => call.url === '/pool/submit'), false);
});

test('pool terms and tip are checked again just before posting a share', async () => {
  const { calls, pool, data } = fixture();
  await pool.review();
  await pool.call('getminingjob', [pool.workerId], {});
  data.stats.operator_fee_bps = 126;
  await assert.rejects(pool.call('submitminingshare', [job.job_id, pool.workerId, '18446744073709551615'], {}), /commission changed/);
  assert.equal(calls.some(call => call.url === '/pool/submit'), false);
  data.stats.operator_fee_bps = 125;
  await pool.call('getminingjob', [pool.workerId], {});
  data.status = { ...data.status, indexedAnchor: { ...data.tip, blockId: 'ff'.repeat(32) } };
  await assert.rejects(pool.call('submitminingshare', [job.job_id, pool.workerId, '18446744073709551615'], {}), /same tip/);
  assert.equal(calls.some(call => call.url === '/pool/submit'), false);
});

test('native mining retains Retry-After on jobs and shares without requiring a JSON body', async () => {
  const { pool, data } = fixture();
  await pool.review();
  await pool.call('getminingjob', [pool.workerId], {});
  const limited = () => new Response('Too Many Requests', { status: 429, headers: { 'Retry-After': '11' } });
  const expected = error => error instanceof RetryablePoolWorkError && error.retryAfterMs === 11000;
  data.submit = async () => limited();
  await assert.rejects(pool.call('submitminingshare', [job.job_id, pool.workerId, '18446744073709551615'], {}), expected);
  data.job = limited();
  await assert.rejects(pool.call('getminingjob', [pool.workerId], {}), expected);
});

test('native mining treats node-disabled and unconfigured replies as terminal', async () => {
  const { pool, data } = fixture();
  for (const reply of [{ code: 'disabled', error: 'Built-in pool is disabled' },
    { error: 'Mining is not configured on this server.' }]) {
    data.job = Response.json(reply, { status: 503 });
    await assert.rejects(pool.call('getminingjob', [pool.workerId], {}),
      error => !(error instanceof RetryablePoolWorkError) && error.message === reply.error);
  }
});

test('job retry replies respect Retry-After just like HTTP 429', async () => {
  const { pool, data } = fixture();
  await pool.review();
  for (const status of [503, 429, 200]) {
    data.job = Response.json({ code: 'retry', error: 'Mining template snapshot unavailable' },
      { status, headers: { 'Retry-After': '1' } });
    await assert.rejects(pool.call('getminingjob', [pool.workerId], {}),
      error => error instanceof RetryablePoolWorkError && error.retryAfterMs === 1000);
  }
});

test('a new header resets submitted nonces even if the node reuses a job number', async () => {
  const { pool, data } = fixture();
  await pool.review();
  const submit = () => pool.call('submitminingshare', [job.job_id, pool.workerId, '18446744073709551615'], {});
  await pool.call('getminingjob', [pool.workerId], {});
  assert.ok((await submit()).accepted);
  data.job = { ...job, header_hex: job.header_hex.slice(0, -2) + '01' };
  await pool.call('getminingjob', [pool.workerId], {});
  assert.ok((await submit()).accepted);
  await assert.rejects(submit(), /already submitted/);
});

test('canonical node pool origins default per network in hosted mode and remain empty on local regtest', () => {
  assert.equal(knownNetworks.testnet.poolOrigin, 'https://testnet.lotus.net');
  assert.equal(knownNetworks.mainnet.poolOrigin, 'https://mainnet.lotus.net');
  assert.equal(resolveMiningPoolOrigin({}, { hosted: true }), 'https://testnet.lotus.net');
  assert.equal(resolveMiningPoolOrigin({ VASE_MINING_POOL_URL: 'off' }, { hosted: true }), '');
  assert.equal(resolveMiningPoolOrigin({ VASE_MINING_POOL_URL: 'none' }, { hosted: true }), '');
  assert.equal(resolveMiningPoolOrigin({}, { hosted: false }), '');
  assert.equal(
    connectSrcDirective({ miningPoolOrigin: 'https://testnet.lotus.net', hosted: true, networks: 'testnet' }),
    "'self' https://testnet.lotus.net",
  );
  const launched = Object.freeze({
    ...knownNetworks,
    mainnet: Object.freeze({ ...knownNetworks.mainnet, genesis: Object.freeze({ from: 'constant', hash: '00' + 'ab'.repeat(31) }) }),
  });
  assert.equal(
    connectSrcDirective({ miningPoolOrigin: 'https://testnet.lotus.net', hosted: true, networks: 'testnet,mainnet', known: launched }),
    "'self' https://testnet.lotus.net https://mainnet.lotus.net",
  );
  assert.equal(
    connectSrcDirective({ miningPoolOrigin: '', hosted: false, networks: 'testnet' }),
    "'self'",
  );
  assert.equal(
    connectSrcDirective({ walletRelay: true }),
    "'self' wss://relay.lotus.net",
  );
  assert.equal(
    connectSrcDirective({ walletRelay: true, hosted: true, miningPoolOrigin: 'https://testnet.lotus.net', networks: 'testnet' }),
    "'self' wss://relay.lotus.net https: https://testnet.lotus.net",
  );
});

function createFakeEventSourceClass() {
  const instances = [];
  class FakeEventSource {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 2;
    constructor(url, options) {
      this.url = url;
      this.options = options;
      this.readyState = FakeEventSource.CONNECTING;
      this.closed = false;
      this.listeners = new Map();
      instances.push(this);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    emit(type, event = {}) {
      if (type === 'open') this.readyState = FakeEventSource.OPEN;
      for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
    }
    close() {
      this.closed = true;
      this.readyState = FakeEventSource.CLOSED;
    }
  }
  return { FakeEventSource, instances };
}

function makeNextTipJob(nextParent, nextHeight, nextJobId, rpcOrder = 'reverse-native') {
  const nextHeader = new Uint8Array(134);
  nextHeader.set(hexToBytes(nextParent));
  new DataView(nextHeader.buffer).setUint32(32, 0x207fffff, true);
  return {
    ...makeJob(rpcOrder),
    job_id: nextJobId,
    height: nextHeight,
    prev_block_hash: rpcHexFor(nextParent, rpcOrder),
    header_hex: bytesToHex(setHeaderNonce(nextHeader, 0xffffffn << 40n)),
  };
}

for (const rpcOrder of ['reverse-native', 'native']) {
  test(`SSE happy path delivers pushed ${rpcOrder} job events immediately to BrowserPoolMiner without polling`, async () => {
    const { FakeEventSource, instances } = createFakeEventSourceClass();
    const { calls, pool, data } = fixture({
      poolOrigin: 'https://testnet.lotus.net',
      EventSource: FakeEventSource,
      rpcOrder,
    });
    const { terms } = await pool.review();

    const messages = [];
    const secondWorkDispatched = Promise.withResolvers();
    const fakeWorker = {
      terminated: false,
      postMessage(msg) {
        messages.push(msg);
        if (msg.type === 'work') secondWorkDispatched.resolve(msg);
      },
      terminate() { this.terminated = true; },
    };

    const states = [];
    const miner = new BrowserPoolMiner({
      rpc: pool,
      rpcHashOrder: pool.rpcHashOrder,
      createWorker: () => fakeWorker,
      jobRefreshMs: 60_000,
      onState: patch => states.push(patch),
    });

    try {
      await miner.start(pool.workerId, pool.descriptor, terms);
      assert.equal(instances.length, 1);
      const source = instances[0];
      const sseUrl = new URL(source.url);
      assert.equal(sseUrl.origin, 'https://testnet.lotus.net');
      assert.equal(sseUrl.pathname, '/pool/jobs');
      assert.equal(sseUrl.searchParams.get('worker'), worker);
      assert.equal(sseUrl.searchParams.get('sse'), '1');
      assert.equal(sseUrl.searchParams.get('longpoll'), '1');
      assert.deepEqual(source.options, { withCredentials: false });
      assert.equal(calls.filter(c => c.url === '/pool/jobs').length, 1);
      assert.equal(messages.filter(m => m.type === 'start').length, 1);

      // Advance chain tip and push new job over SSE `event: job`.
      const nextParent = '11' + '23'.repeat(31);
      const pushedJob = makeNextTipJob(nextParent, 6, '18446744073709551614', rpcOrder);
      const nextTip = { blockId: nextParent, height: 5n };
      data.tip = nextTip;
      data.status = { ready: true, binding, indexedAnchor: nextTip, authoritativeAnchor: nextTip };
      data.job = pushedJob;

      source.emit('open');
      source.emit('job', { data: JSON.stringify(pushedJob) });
      const dispatched = await secondWorkDispatched.promise;
      assert.equal(dispatched.type, 'work');
      assert.equal(bytesToHex(dispatched.work.header), pushedJob.header_hex);
      // No additional GET /pool/jobs poll was needed.
      assert.equal(calls.filter(c => c.url === '/pool/jobs').length, 1);

      // Simulate normal lotusd single-event EOF reconnect (CONNECTING = 0): must NOT fall back.
      source.readyState = FakeEventSource.CONNECTING;
      source.emit('error');
      assert.equal(source.closed, false);

      // Shares against the SSE-pushed job are accepted by native-mining-pool.
      const shareResult = await pool.call('submitminingshare', [pushedJob.job_id, pool.workerId, '18446744073709551615'], {});
      assert.equal(shareResult.accepted, true);

      miner.stop();
      assert.equal(source.closed, true);
      assert.equal(fakeWorker.terminated, true);
      assert.equal(states.some(s => s.running === false && /error|failed|unavailable/i.test(s.status ?? '')), false);
    } finally {
      miner.stop();
    }
  });
}

test('SSE 404/unsupported error seamlessly falls back to GET /pool/jobs polling with zero errors', async () => {
  const { FakeEventSource, instances } = createFakeEventSourceClass();
  const { calls, pool, data } = fixture({
    poolOrigin: 'https://testnet.lotus.net',
    EventSource: FakeEventSource,
  });
  const { terms } = await pool.review();

  const polledWorkDispatched = Promise.withResolvers();
  const fakeWorker = {
    postMessage(msg) {
      if (msg.type === 'work') polledWorkDispatched.resolve(msg);
    },
    terminate() {},
  };

  const states = [];
  const miner = new BrowserPoolMiner({
    rpc: pool,
    rpcHashOrder: pool.rpcHashOrder,
    createWorker: () => fakeWorker,
    jobRefreshMs: 25,
    onState: patch => states.push(patch),
  });

  try {
    await miner.start(pool.workerId, pool.descriptor, terms);
    states.length = 0;
    assert.equal(instances.length, 1);
    const source = instances[0];
    assert.equal(calls.filter(c => c.url === '/pool/jobs').length, 1);

    // Advance chain tip for the next polled job, then simulate 404/501/non-SSE error.
    const nextParent = '22' + '34'.repeat(31);
    const polledJob = makeNextTipJob(nextParent, 6, '999', 'reverse-native');
    const nextTip = { blockId: nextParent, height: 5n };
    data.tip = nextTip;
    data.status = { ready: true, binding, indexedAnchor: nextTip, authoritativeAnchor: nextTip };
    data.job = polledJob;

    source.readyState = FakeEventSource.CLOSED;
    source.emit('error');
    assert.equal(source.closed, true);

    const dispatched = await polledWorkDispatched.promise;
    assert.equal(bytesToHex(dispatched.work.header), polledJob.header_hex);
    assert.ok(calls.filter(c => c.url === '/pool/jobs').length >= 2);
    // Zero user-facing stop/error states during fallback.
    assert.equal(states.some(s => s.running === false), false);
  } finally {
    miner.stop();
  }
});

test('missing EventSource immediately falls back to polling and abort cleanly tears down SSE', async () => {
  // Missing EventSource in environment -> immediate fallback, no throw.
  const { pool: noSsePool } = fixture({ EventSource: undefined });
  let fallbackCount = 0;
  const noopClose = noSsePool.subscribeJobs({
    onFallback() { fallbackCount++; },
    onError() { assert.fail('Should not report an error on fallback'); },
  });
  assert.equal(fallbackCount, 1);
  noopClose();

  // AbortSignal cleanly closes EventSource and ignores subsequent events.
  const { FakeEventSource, instances } = createFakeEventSourceClass();
  const { pool } = fixture({ EventSource: FakeEventSource });
  const controller = new AbortController();
  const received = [];
  let abortedFallback = 0;
  pool.subscribeJobs({
    signal: controller.signal,
    onJob: j => received.push(j),
    onFallback: () => { abortedFallback++; },
    onError: () => { assert.fail('Should not report an error on abort'); },
  });
  assert.equal(instances.length, 1);
  const source = instances[0];
  assert.equal(source.closed, false);

  controller.abort();
  assert.equal(source.closed, true);
  assert.equal(source.listeners.get('job')?.size ?? 0, 0);
  assert.equal(source.listeners.get('error')?.size ?? 0, 0);

  // Late events after abort are ignored and do not trigger fallback.
  source.emit('job', { data: JSON.stringify(job) });
  source.emit('error');
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(received.length, 0);
  assert.equal(abortedFallback, 0);
});
