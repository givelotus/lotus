import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decodePoolJob, decodePoolWorkerReply, memberPoolInfo, poolTerms, poolUnpaidWeight, poolWorkerId,
  poolWorkerPayout, validatePoolCandidate,
} from '../../src/lib/pool-mining.js';
import { BrowserPoolMiner, RetryablePoolWorkError } from '../../src/lib/browser-pool-miner.js';
import { parse } from '../../src/lib/json.js';
import { RPC_IN_WARMUP, RpcError } from '../../src/lib/rpc.js';
import { encode } from '../../src/lib/xpiaddr.js';
import { encodeLotusRpcHash, lotusRpcHashOrder } from '../../src/lib/lotus-rpc-hash.js';
import { bytesToHex, hexToBytes, setHeaderNonce, v2BlockHash } from '../../src/lib/mining-hashes.js';
import { compactTarget } from '../../src/lib/mining-work.js';
const descriptor = { version: 1, algorithm: 'lotus-v2-blockid', headerbytes: 134, nonceoffset: 42, noncebytes: 8, noncebyteorder: 'little', hashbyteorder: 'little', targetbyteorder: 'big', template_rpc: 'getrawunsolvedblock', submit_rpc: 'submitblock', chainid: '17'.repeat(32) };
const address = encode('rxpi', new Uint8Array(32).fill(3));
const workerId = `${address}.browser`;
const info = { enabled: true, payout_ready: true, pool_address: address, operator_fee_bps: 125, operator_address: address, unpaid_weight: '0' };
const terms = poolTerms(info);
const parentDigest = hexToBytes('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f');
function fixture({ prefix = 0xffffff, target = 'bf' + 'ff'.repeat(31) } = {}) {
  let header = new Uint8Array(134);
  header.set(parentDigest);
  new DataView(header.buffer).setUint32(32, 0x207fffff, true);
  header = setHeaderNonce(header, BigInt(prefix) << 40n);
  return { protocol: 'v2', worker_id: workerId, job_id: '18446744073709551615', chain_id: descriptor.chainid,
    header_hex: bytesToHex(header), prev_block_hash: encodeLotusRpcHash(parentDigest, descriptor.algorithm), nonce_prefix: prefix,
    share_target: target, network_target: bytesToHex(compactTarget(0x207fffff).reverse()), operator_fee_bps: 125, operator_address: address,
    worker_reward_sats: '9007199254740993', operator_commission_sats: 125,
    coinbase_outputs: [{ value_sats: '9007199254741118', script_hex: '', branch_root: '12'.repeat(32) }] };
}
function solve(work, blockCandidate) {
  for (let nonce = work.nonceStart; nonce < work.nonceStart + 100n; nonce++) {
    try {
      const candidate = validatePoolCandidate(work, nonce);
      if (blockCandidate === undefined || candidate.blockCandidate === blockCandidate) return nonce;
    } catch {}
  }
  throw new Error('No test nonce found');
}
test('native worker destination validates network and excludes symbolic fallback', () => {
  assert.equal(poolWorkerId(address, 'browser', { features: { nativeTransactions: true }, address: { nativeHrp: 'rxpi', acceptedFormats: ['xpiaddr'] } }), workerId);
  assert.throws(() => poolWorkerId(address, 'browser', { features: { nativeTransactions: true }, address: { nativeHrp: 'xpi', acceptedFormats: ['xpiaddr'] } }), /wrong network/);
  assert.throws(() => poolWorkerId(address, 'sub:operator', { features: { nativeTransactions: true }, address: { nativeHrp: 'rxpi', acceptedFormats: ['xpiaddr'] } }), /Worker name/);
  assert.throws(() => poolWorkerId('alice', 'browser', { features: { nativeTransactions: true }, address: { nativeHrp: 'rxpi', acceptedFormats: ['xpiaddr'] } }));
});
test('native jobs validate layout, chain, terms, target, identity and unsigned nonce bounds', () => {
  const raw = fixture(); const work = decodePoolJob(raw, descriptor, workerId, terms);
  assert.equal(work.nonceStart, 0xffffff0000000000n); assert.equal(work.nonceEnd, 1n << 64n);
  const wrongOrder = bytesToHex(hexToBytes(raw.prev_block_hash).reverse());
  assert.throws(() => decodePoolJob({ ...raw, prev_block_hash: wrongOrder }, descriptor, workerId, terms), /header parent differs/);
  assert.equal(work.payout.worker_reward_sats, '9007199254740993');
  assert.equal(work.payout.operator_commission_sats, '125');
  assert.deepEqual(work.payout.coinbase_outputs, raw.coinbase_outputs);
  assert.throws(() => decodePoolJob({ ...raw, coinbase_outputs: [] }, descriptor, workerId, terms), /Invalid payout list/);
  assert.throws(() => decodePoolJob({ ...raw, worker_reward_sats: '9007199254740994' }, descriptor, workerId, terms), /more rewards/);
  assert.doesNotThrow(() => validatePoolCandidate(work, solve(work)));
  assert.throws(() => validatePoolCandidate(work, work.nonceStart - 1n), /range/);
  assert.throws(() => validatePoolCandidate(work, work.nonceEnd), /range/);
  for (const patch of [{ protocol: 'ecash' }, { chain_id: '99'.repeat(32) }, { worker_id: 'alice' }, { job_id: '18446744073709551616' }, { nonce_prefix: 0 }, { nonce_prefix: 0x1000000 }, { network_target: 'ff'.repeat(32) }, { operator_fee_bps: 126 }, { header_hex: raw.header_hex.slice(2) }]) assert.throws(() => decodePoolJob({ ...raw, ...patch }, descriptor, workerId, terms));
  assert.throws(() => poolTerms({ ...info, operator_fee_bps: 10001 }));
  assert.throws(() => poolTerms({ ...info, payout_ready: false }));
});
test('unpaid work and next-block estimates preserve full precision and allow an empty estimate', () => {
  const beforeJob = { unpaid_weight: '9007199254740993' };
  assert.equal(poolUnpaidWeight(beforeJob), '9007199254740993');
  assert.equal(poolUnpaidWeight({ unpaid_weight: 9007199254740993 }), null);
  assert.equal(poolUnpaidWeight({ unpaid_weight: String(2n ** 62n) }), null);
  assert.equal(poolWorkerPayout(beforeJob), null);
  const wire = '{"unpaid_weight":"9007199254740993","paid_next_block":true,"expected_payment_sats":9007199254740995}';
  for (const decode of [parse, decodePoolWorkerReply]) {
    assert.deepEqual(poolWorkerPayout(decode(wire)), { eligible: true, atoms: '9007199254740995' });
  }
  assert.deepEqual(poolWorkerPayout({ paid_next_block: false, expected_payment_sats: 0 }),
    { eligible: false, atoms: '0' });
});
test('member pool info preserves the published field order and values', () => {
  const raw = { blocks_found: 0, payout_round: 7, block_held: false, unpaid_recipients: 2,
    pool_hashrate: 3, ...info, unpaid_weight: '9007199254740997' };
  assert.equal(JSON.stringify(memberPoolInfo(raw)), JSON.stringify({
    enabled: true, payout_ready: true, pool_address: address, operator_address: address,
    operator_fee_bps: 125, unpaid_weight: '9007199254740997', unpaid_recipients: 2,
    payout_round: 7, block_held: false, blocks_found: 0,
  }));
});
test('reset jobs require the integer protocol and validate work with the reset hash domains', () => {
  const reset = { ...descriptor, algorithm: 'lotus-blockid' };
  const establishedJob = fixture();
  const resetJob = { ...establishedJob, protocol: 1, prev_block_hash: encodeLotusRpcHash(parentDigest, reset.algorithm) };
  assert.throws(() => decodePoolJob(establishedJob, reset, workerId, terms), /Unsupported pool proof-of-work protocol/);
  assert.throws(() => decodePoolJob(resetJob, descriptor, workerId, terms), /Unsupported pool proof-of-work protocol/);
  assert.throws(() => decodePoolJob({ ...resetJob, protocol: '1' }, reset, workerId, terms), /Unsupported pool proof-of-work protocol/);
  const work = decodePoolJob(parse(JSON.stringify(resetJob)), reset, workerId, terms);
  const nonce = solve(work);
  assert.deepEqual(validatePoolCandidate(work, nonce).digest,
    v2BlockHash(setHeaderNonce(work.header, nonce), work.chainid, reset.algorithm));
});
function fakeWorker(workers) {
  const worker = {
    updates: [],
    hashes: 0,
    terminate() { this.terminated = true; },
    postMessage(message) {
      this.updates.push(message);
      if (message.type === 'target') return;
      if (message.type === 'pause') {
        void this.emit({ type: 'retired', hashes: this.hashes });
        return;
      }
      if (message.type === 'work') void this.emit({ type: 'retired', hashes: this.hashes });
      this.work = message.work;
      this.hashes = 0;
    },
    emit(data) {
      this.hashes = data.hashes;
      return this.onmessage({ data: {
        dispatchId: this.work.dispatchId, nonceStart: this.work.nonceStart, ...data,
      } });
    },
  };
  workers.push(worker);
  return worker;
}
function fake({ reject = false, changedTerms = false, unavailableOnce = false, unavailableJobs = 0, invalidPayout = false, poolStats = {}, workerStats, submitResult = {}, jobFixture = fixture, rpcHashOrder, nonceCursors, confirmBlock } = {}) {
  const calls = [], workers = [], states = []; let job = 0;
  const blocks = [], reportedBlocks = [];
  const miner = new BrowserPoolMiner({ rpcHashOrder, nonceCursors, rpc: { async call(method, params) {
    calls.push({ method, params });
    if (method === 'getpoolinfo') return { ...info, ...poolStats, ...(changedTerms ? { operator_fee_bps: 200 } : {}) };
    if (method === 'getpoolworker') return workerStats ?? { estimated_hashrate: 123, unpaid_weight: '5' };
    if (method === 'getminingjob') {
      if (unavailableOnce || unavailableJobs > 0) {
        unavailableOnce = false;
        unavailableJobs--;
        throw new RpcError(RPC_IN_WARMUP, 'Mining template snapshot unavailable', method);
      }
      const work = jobFixture({ target: job++ ? '7f' + 'ff'.repeat(31) : undefined });
      if (invalidPayout) work.coinbase_outputs = [];
      return { ...work, job_id: String(job) };
    }
    if (method === 'submitminingshare') {
      if (typeof submitResult === 'function') return submitResult(params);
      return { accepted: !reject, block_found: false, accepted_shares: reject ? 0 : 1, rejected_shares: reject ? 1 : 0, reason: reject ? 'nonce-prefix-mismatch' : 'accepted', share_target: '7f' + 'ff'.repeat(31), ...submitResult };
    }
    throw new Error(method);
  } }, createWorker: () => fakeWorker(workers),
  onState(patch) { states.push(patch); }, onBlock(result) { blocks.push('submitted'); reportedBlocks.push(result); return confirmBlock?.(result); }, onPoolBlock() { blocks.push('observed'); } });
  return { calls, workers, states, miner, blocks, reportedBlocks };
}
test('reviewed terms precede registration; changed commission never dispatches GPU', async () => {
  const f = fake({ changedTerms: true }); assert.equal(f.calls.length, 0);
  await f.miner.start(workerId, descriptor, terms);
  assert.equal(f.workers.length, 0); assert.equal(f.states.at(-1).running, false);
  assert.match(f.states.at(-1).status, /commission changed/);
});
test('a job with invalid payout data never dispatches the GPU worker', async () => {
  const run = fake({ invalidPayout: true });
  await run.miner.start(workerId, descriptor, terms);
  assert.equal(run.workers.length, 0);
  assert.equal(run.states.at(-1).running, false);
  assert.match(run.states.at(-1).status, /Invalid payout list/);
});
test('a temporarily unavailable template is retried before reading the worker estimate', async () => {
  const run = fake({ unavailableOnce: true });
  try {
    await run.miner.start(workerId, descriptor, terms);
    assert.equal(run.workers.length, 1);
    const calls = run.calls.map(({ method }) => method);
    assert.equal(calls.filter(method => method === 'getminingjob').length, 2);
    assert.ok(calls.indexOf('getpoolworker') > calls.lastIndexOf('getminingjob'));
    assert.equal(run.states.at(-1).poolJobPayout.worker_reward_sats, '9007199254740993');
  } finally {
    run.miner.stop();
  }
});
test('the miner resumes after more than three consecutive unavailable jobs', async () => {
  const run = fake({ unavailableJobs: 4 });
  try {
    await run.miner.start(workerId, descriptor, terms);
    assert.equal(run.calls.filter(call => call.method === 'getminingjob').length, 5);
    assert.equal(run.workers.length, 1);
    assert.equal(run.states.at(-1).running ?? true, true);
  } finally {
    run.miner.stop();
  }
});
test('a rate-limited share pauses and resumes on fresh work without repeating the submission', async () => {
  const pendingStats = Promise.withResolvers();
  const run = fake({ workerStats: pendingStats.promise,
    submitResult() { throw new RetryablePoolWorkError('Rate limited.', 100); } });
  await run.miner.start(workerId, descriptor, terms);
  try {
    const worker = run.workers[0];
    const work = decodePoolJob(fixture(), descriptor, workerId, terms);
    await worker.emit({ type: 'candidate', nonce: solve(work, false).toString(), hashes: 1024 });
    assert.deepEqual(worker.updates.map(message => message.type), ['start', 'pause', 'work']);
    assert.equal(run.calls.filter(call => call.method === 'submitminingshare').length, 1);
    assert.equal(run.calls.filter(call => call.method === 'getminingjob').length, 2);
    assert.ok(run.states.some(state => state.status === 'Waiting for fresh pool work…'));
  } finally {
    run.miner.stop();
    pendingStats.resolve({ accepted_shares: 0 });
  }
});
test('share submits exact uint64 string, updates VarDiff in place and advances nonce cursor', async () => {
  const f = fake(); await f.miner.start(workerId, descriptor, terms);
  try {
    const work = decodePoolJob(fixture(), descriptor, workerId, terms); const nonce = solve(work, false);
    await f.workers[0].emit({ type: 'candidate', nonce: nonce.toString(), hashes: 1024 });
    const submission = f.calls.find((c) => c.method === 'submitminingshare');
    assert.equal(submission.params[2], nonce.toString()); assert.equal(typeof submission.params[2], 'string');
    assert.equal(f.workers.length, 1);
    assert.equal(f.miner.cursor, work.nonceStart + 1024n);
    const update = f.workers[0].updates.at(-1);
    assert.equal(update.type, 'target');
    assert.equal(bytesToHex(update.target), 'ff'.repeat(31) + '7f');
    assert.ok(f.states.some((s) => s.acceptedShares === 1));
  } finally { f.miner.stop(); }
});
test('a pool win must identify the accepted block candidate in the pool reply', async t => {
  const work = decodePoolJob(fixture(), descriptor, workerId, terms);
  const ordinaryNonce = solve(work, false);
  const blockNonce = solve(work, true);
  const displayHash = nonce => encodeLotusRpcHash(validatePoolCandidate(work, nonce).digest, descriptor.algorithm);
  const blockHash = displayHash(blockNonce);
  const wrongOrder = bytesToHex(hexToBytes(blockHash).reverse());
  for (const [name, nonce, reportedHash, accepted, win] of [
    ['ordinary share reported as a win', ordinaryNonce, displayHash(ordinaryNonce), true, false],
    ['different block hash reported for the winning share', blockNonce, displayHash(ordinaryNonce), true, false],
    ['block hash reported in the wrong byte order', blockNonce, wrongOrder, true, false],
    ['rejected share reported as a win', blockNonce, blockHash, false, false],
    ['accepted block candidate with its matching hash', blockNonce, blockHash, true, true],
  ]) {
    await t.test(name, async () => {
      const run = fake({ poolStats: { blocks_found: 4 }, submitResult: { accepted, block_found: true, block_hash: reportedHash } });
      try {
        await run.miner.start(workerId, descriptor, terms);
        await run.workers[0].emit({ type: 'candidate', nonce: nonce.toString(), hashes: 1024 });
        assert.equal(run.calls.filter(call => call.method === 'submitminingshare').length, 1);
        assert.deepEqual(run.blocks, win ? ['submitted'] : []);
        assert.equal(run.states.some(state => state.shareResult?.block_found), win);
        if (!win) {
          assert.equal(run.miner.poolBlocksFound, 4);
          assert.equal(run.workers.length, 1);
          assert.equal(run.states.at(-1).running, false);
          assert.match(run.states.at(-1).status, /reported a block that does not match/);
        }
      } finally {
        run.miner.stop();
      }
    });
  }
});

for (const rpcHashOrder of [undefined, 'reversed', 'reverse-native', 'digest', 'native']) {
  test(`pool mining uses ${rpcHashOrder ?? 'default (reversed)'} RPC hashes for jobs and winning acknowledgements`, async t => {
    const resolved = lotusRpcHashOrder(rpcHashOrder);
    const reset = { ...descriptor, algorithm: 'lotus-blockid' };
    const rpcHex = digest => bytesToHex(resolved === 'digest' ? digest : digest.slice().reverse());
    const jobFixture = options => ({ ...fixture(options), protocol: 1, prev_block_hash: rpcHex(parentDigest) });
    const work = decodePoolJob({ ...fixture(), protocol: 1 }, reset, workerId, terms);
    const nonce = solve(work, true);
    const blockHash = rpcHex(validatePoolCandidate(work, nonce).digest);
    const wrongOrder = bytesToHex(hexToBytes(blockHash).reverse());
    assert.notEqual(blockHash, wrongOrder);
    for (const [reportedHash, wins] of [[blockHash, true], [wrongOrder, false]]) {
      await t.test(wins ? 'matching acknowledgement' : 'opposite-order acknowledgement', async () => {
        const run = fake({ rpcHashOrder,
          jobFixture, submitResult: { block_found: true, block_hash: reportedHash } });
        try {
          await run.miner.start(workerId, reset, terms);
          assert.equal(run.workers.length, 1);
          await run.workers[0].emit({ type: 'candidate', nonce: nonce.toString(), hashes: 1024 });
          assert.deepEqual(run.calls.filter(call => call.method === 'submitminingshare'), [
            { method: 'submitminingshare', params: ['1', workerId, nonce.toString()] },
          ]);
          assert.deepEqual(run.blocks, wins ? ['submitted'] : []);
          if (!wins) assert.match(run.states.at(-1).status, /reported a block that does not match/);
        } finally {
          run.miner.stop();
        }
      });
    }
  });
}
test('a held share keeps mining and the wallet refresh waits for a pool block on chain', async () => {
  const poolStats = { block_held: false, blocks_found: 4 };
  const run = fake({ poolStats });
  await run.miner.start(workerId, descriptor, terms);
  try {
    poolStats.block_held = true;
    const work = decodePoolJob(fixture(), descriptor, workerId, terms);
    await run.workers[0].emit({ type: 'candidate', nonce: solve(work, true).toString(), hashes: 1024 });
    assert.equal(run.states.findLast(state => state.shareResult).shareResult.block_found, false);
    assert.deepEqual(run.blocks, []);
    assert.equal(run.workers.length, 1);
    assert.equal(run.workers[0].terminated, undefined);
    await run.miner.next(run.miner.generation);
    assert.equal(run.states.findLast(state => state.poolInfo).poolInfo.block_held, true);

    poolStats.block_held = false;
    await run.miner.next(run.miner.generation);
    assert.deepEqual(run.blocks, []);

    poolStats.blocks_found++;
    await run.miner.next(run.miner.generation);
    await run.miner.next(run.miner.generation);
    assert.deepEqual(run.blocks, ['observed']);
  } finally {
    run.miner.stop();
  }
});
test('stop ignores late shares; invalid candidates never reach RPC', async () => {
  const f = fake(); await f.miner.start(workerId, descriptor, terms);
  const worker = f.workers[0]; f.miner.stop();
  await worker.onmessage({ data: { type: 'candidate', nonce: '1', hashes: 1024 } });
  assert.ok(worker.terminated); assert.equal(f.calls.filter((c) => c.method === 'submitminingshare').length, 0);
  const g = fake(); await g.miner.start(workerId, descriptor, terms);
  await g.workers[0].emit({ type: 'candidate', nonce: '1', hashes: 1024 });
  assert.match(g.states.at(-1).status, /outside its completed dispatch/); assert.equal(g.calls.filter((c) => c.method === 'submitminingshare').length, 0);
});
test('protocol errors stop without retry mining', async () => {
  const f = fake({ reject: true }); await f.miner.start(workerId, descriptor, terms);
  const work = decodePoolJob(fixture(), descriptor, workerId, terms);
  await f.workers[0].emit({ type: 'candidate', nonce: solve(work).toString(), hashes: 1024 });
  assert.equal(f.workers.length, 1); assert.equal(f.states.at(-1).running, false);
  assert.match(f.states.at(-1).status, /nonce-prefix-mismatch/);
});

test('explicit restart does not replay a completed nonce batch for the same worker', async () => {
  const f = fake(); await f.miner.start(workerId, descriptor, terms);
  const first = BigInt(f.workers[0].work.nonceStart);
  await f.workers[0].emit({ type: 'progress', hashes: 1024 });
  f.miner.stop(); await f.miner.start(workerId, descriptor, terms);
  try { assert.equal(f.workers[1].work.nonceStart, (first + 1024n).toString()); }
  finally { f.miner.stop(); }
});

test('a replacement miner keeps the completed nonce cursor when its native worker ID is unchanged', async () => {
  const nonceCursors = new Map();
  const first = fake({ nonceCursors });
  const replacement = fake({ nonceCursors });
  try {
    await first.miner.start(workerId, descriptor, terms);
    const start = BigInt(first.workers[0].work.nonceStart);
    await first.workers[0].emit({ type: 'progress', hashes: 1024 });
    first.miner.stop();
    await replacement.miner.start(workerId, descriptor, terms);
    assert.equal(replacement.workers[0].work.nonceStart, (start + 1024n).toString());
  } finally {
    first.miner.stop();
    replacement.miner.stop();
  }
});

test('pool payout accepts genuine type1 backend keyhash addresses without treating payload as a branch root', () => {
  const native = 'rxpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlmsq2859j5u';
  assert.equal(poolWorkerId(native, 'wallet', { features: { nativeTransactions: true }, address: { nativeHrp: 'rxpi', acceptedFormats: ['xpiaddr'] } }), `${native}.wallet`);
});

test('share submission is non-blocking and keeps the GPU worker hashing while RPC is in flight', async () => {
  let resolveSubmit;
  const submitPending = new Promise(resolve => { resolveSubmit = resolve; });
  const workers = [];
  const states = [];
  const baseJob = fixture();
  const miner = new BrowserPoolMiner({
    rpc: {
      async call(method) {
        if (method === 'getpoolinfo') return info;
        if (method === 'getpoolworker') return { estimated_hashrate: 123, unpaid_weight: '5', accepted_shares: 0, rejected_shares: 0 };
        if (method === 'getminingjob') return { ...baseJob, job_id: '1' };
        if (method === 'submitminingshare') return submitPending;
        throw new Error(method);
      },
    },
    createWorker: () => fakeWorker(workers),
    onState(patch) { states.push(patch); },
  });
  await miner.start(workerId, descriptor, terms);
  try {
    assert.equal(workers.length, 1);
    assert.equal(workers[0].work.continueOnCandidate, true);
    const work = decodePoolJob(baseJob, descriptor, workerId, terms);
    const nonce = solve(work, false);

    // Fire candidate without awaiting — submitminingshare is still in flight
    const sharePromise = workers[0].emit({ type: 'candidate', nonce: nonce.toString(), hashes: 1024 });
    // Worker must NOT be terminated while submitminingshare is pending
    assert.equal(workers[0].terminated, undefined);
    // Worker continues reporting progress while share submission is in flight
    await workers[0].emit({ type: 'progress', hashes: 2048 });
    assert.equal(miner.cursor, work.nonceStart + 2048n);

    // Resolve with unchanged share_target: worker stays alive without respawning
    resolveSubmit({
      accepted: true,
      block_found: false,
      accepted_shares: 1,
      rejected_shares: 0,
      reason: 'accepted',
      share_target: baseJob.share_target,
    });
    await sharePromise;
    assert.equal(workers[0].terminated, undefined);
    assert.equal(workers.length, 1);
    assert.ok(states.some(s => s.acceptedShares === 1));
  } finally {
    miner.stop();
  }
});

test('refresh waits for the current share, drops retired queued shares and keeps the GPU worker', async () => {
  const work = decodePoolJob(fixture(), descriptor, workerId, terms);
  const blockNonce = solve(work, true);
  const ordinaryNonce = solve(work, false);
  const winningShare = Promise.withResolvers();
  const run = fake({ submitResult: () => winningShare.promise });
  await run.miner.start(workerId, descriptor, terms);
  try {
    const worker = run.workers[0];
    const win = worker.emit({ type: 'candidate', nonce: blockNonce.toString(), hashes: 1024 });
    await worker.emit({ type: 'candidate', nonce: ordinaryNonce.toString(), hashes: 1024 });
    const refresh = run.miner.next(run.miner.generation);
    assert.equal(run.calls.filter(call => call.method === 'getminingjob').length, 1);
    assert.equal(run.calls.filter(call => call.method === 'submitminingshare').length, 1);

    const result = { accepted: true, block_found: true,
      block_hash: encodeLotusRpcHash(validatePoolCandidate(work, blockNonce).digest, descriptor.algorithm) };
    winningShare.resolve(result);
    await Promise.all([win, refresh]);
    assert.equal(run.reportedBlocks[0], result);
    assert.equal(run.calls.filter(call => call.method === 'submitminingshare').length, 1);
    assert.equal(run.workers.length, 1);
    assert.equal(worker.updates.at(-1).type, 'work');
    assert.equal(worker.work.nonceStart, (work.nonceStart + 1024n).toString());
    assert.equal(worker.terminated, undefined);
  } finally {
    run.miner.stop();
  }
});

test('a queued block candidate is submitted before a routine job refresh', async () => {
  const work = decodePoolJob(fixture(), descriptor, workerId, terms);
  const blockNonce = solve(work, true);
  const ordinaryNonce = solve(work, false);
  const ordinaryShare = Promise.withResolvers();
  const acceptedBlock = { accepted: true, block_found: true,
    block_hash: encodeLotusRpcHash(validatePoolCandidate(work, blockNonce).digest, descriptor.algorithm) };
  const run = fake({ submitResult: params =>
    params[2] === ordinaryNonce.toString() ? ordinaryShare.promise : acceptedBlock });
  await run.miner.start(workerId, descriptor, terms);
  try {
    const worker = run.workers[0];
    const share = worker.emit({ type: 'candidate', nonce: ordinaryNonce.toString(), hashes: 1024 });
    await worker.emit({ type: 'candidate', nonce: blockNonce.toString(), hashes: 1024 });
    const refresh = run.miner.next(run.miner.generation);
    ordinaryShare.resolve({ accepted: true, block_found: false });
    await Promise.all([share, refresh]);
    assert.deepEqual(run.calls.filter(call => call.method === 'submitminingshare').map(call => call.params[2]),
      [ordinaryNonce.toString(), blockNonce.toString()]);
    assert.deepEqual(run.reportedBlocks, [acceptedBlock]);
    assert.equal(run.calls.filter(call => call.method === 'getminingjob').length, 2);
  } finally {
    run.miner.stop();
  }
});

test('a found block starts new work while the wallet still checks confirmation', async () => {
  const work = decodePoolJob(fixture(), descriptor, workerId, terms);
  const nonce = solve(work, true);
  const confirmation = Promise.withResolvers();
  const run = fake({
    submitResult: { block_found: true,
      block_hash: encodeLotusRpcHash(validatePoolCandidate(work, nonce).digest, descriptor.algorithm) },
    confirmBlock: () => confirmation.promise,
  });
  await run.miner.start(workerId, descriptor, terms);
  let timer;
  try {
    const worker = run.workers[0];
    const submission = worker.emit({ type: 'candidate', nonce: nonce.toString(), hashes: 1024 });
    const resumed = await Promise.race([
      submission.then(() => true),
      new Promise(resolve => { timer = setTimeout(resolve, 350, false); }),
    ]);
    assert.equal(resumed, true, 'fresh work should start while confirmation is still pending');
    assert.equal(worker.updates.at(-1).type, 'work');
    assert.equal(run.workers.length, 1);
    assert.equal(run.reportedBlocks.length, 1);

    confirmation.reject(new Error('Confirmation lookup failed.'));
    await new Promise(resolve => setImmediate(resolve));
    assert.notEqual(run.miner.session, null);
    assert.equal(worker.terminated, undefined);
  } finally {
    clearTimeout(timer);
    confirmation.resolve();
    run.miner.stop();
  }
});

test('hung share submission times out and recovers with fresh pool work', async () => {
  const workers = [];
  let job = 0;
  let wasAborted = false;
  const miner = new BrowserPoolMiner({
    shareTimeoutMs: 30,
    rpc: {
      async call(method, _params, { signal }) {
        if (method === 'getpoolinfo') return info;
        if (method === 'getpoolworker') return { estimated_hashrate: 123, unpaid_weight: '5', accepted_shares: 0, rejected_shares: 0 };
        if (method === 'getminingjob') return { ...fixture(), job_id: String(++job) };
        if (method === 'submitminingshare') return new Promise(() => {
          signal.addEventListener('abort', () => { wasAborted = true; });
        });
        throw new Error(method);
      },
    },
    createWorker: () => fakeWorker(workers),
    onState() {},
  });
  await miner.start(workerId, descriptor, terms);
  try {
    const work = decodePoolJob(fixture(), descriptor, workerId, terms);
    await workers[0].emit({ type: 'candidate', nonce: solve(work, false).toString(), hashes: 1024 });
    assert.equal(wasAborted, true);
    assert.equal(workers.length, 1);
    assert.equal(workers[0].updates.at(-1).type, 'work', 'timed-out share should trigger fresh work on the same GPU worker');
  } finally {
    miner.stop();
  }
});

test('a new job on the same tip can reuse the nonce range with its own header', async () => {
  let sequence = 0;
  const run = fake({ jobFixture(options) {
    const job = fixture(options);
    const header = hexToBytes(job.header_hex);
    header[70] = ++sequence;
    return { ...job, header_hex: bytesToHex(header) };
  } });
  try {
    await run.miner.start(workerId, descriptor, terms);
    const worker = run.workers[0];
    const first = worker.work;
    await worker.emit({ type: 'progress', hashes: 1024 });
    await run.miner.next(run.miner.generation);
    assert.equal(worker.work.header[70], 2);
    assert.equal(worker.work.nonceStart, first.nonceStart);
  } finally {
    run.miner.stop();
  }
});

test('a retry job reply during a refresh leaves the miner running and asks again', async () => {
  const run = fake();
  try {
    await run.miner.start(workerId, descriptor, terms);
    const call = run.miner.rpc.call;
    let attempts = 0;
    run.miner.rpc.call = async (method, ...args) => {
      if (method === 'getminingjob' && ++attempts === 1) return { code: 'retry' };
      return call(method, ...args);
    };
    const before = performance.now();
    await run.miner.next(run.miner.generation);
    assert.ok(performance.now() - before >= 249);
    assert.equal(attempts, 2);
    assert.equal(run.workers.length, 1);
    assert.equal(run.workers[0].work.dispatchId, 2);
    assert.equal(run.workers[0].terminated, undefined);
  } finally {
    run.miner.stop();
  }
});
