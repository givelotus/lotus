import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compactTarget, currentMiningTarget, decodeMiningWork, validateCandidate } from '../../src/lib/mining-work.js';
import { encodeLotusRpcHash } from '../../src/lib/lotus-rpc-hash.js';
import { bytesToHex, hexToBytes, meetsTarget, setHeaderNonce, sha256d, v2BlockHash } from '../../src/lib/mining-hashes.js';
import { BrowserMiner } from '../../src/lib/browser-miner.js';
import { chainDiscovery } from '../helpers/chain-discovery.mjs';
const descriptor = { version: 1, algorithm: 'sha256d', headerbytes: 80, nonceoffset: 76, noncebytes: 4, noncebyteorder: 'little', hashbyteorder: 'little', targetbyteorder: 'big', template_rpc: 'getrawunsolvedblock', submit_rpc: 'submitblock' };
const nativeDescriptor = chainDiscovery({ native: true, reset: true }).mining.pow;
const parentDigest = hexToBytes('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f');
const ecashParent = bytesToHex(parentDigest.slice().reverse());
const parent = encodeLotusRpcHash(parentDigest, nativeDescriptor.algorithm);
function fixture() {
  const header = new Uint8Array(80); header.set(parentDigest, 4);
  new DataView(header.buffer).setUint32(72, 0x207fffff, true);
  return { blockhex: bytesToHex(header) + '01ffdeadbeef', target: bytesToHex(compactTarget(0x207fffff).slice().reverse()) };
}
function nativeFixture(height = 18n) {
  const header = new Uint8Array(134); header.set(parentDigest);
  const fields = new DataView(header.buffer);
  fields.setUint32(32, 0x207fffff, true);
  fields.setBigUint64(62, height, true);
  return { blockhex: bytesToHex(header) + '01ffdeadbeef', target: bytesToHex(compactTarget(0x207fffff).reverse()) };
}
function solution(work) {
  for (let n = 0n; n < 1000n; ++n) {
    const header = setHeaderNonce(work.header, n);
    const digest = work.chainid ? v2BlockHash(header, work.chainid, work.descriptor.algorithm) : sha256d(header);
    if (meetsTarget(digest, work.target)) return n;
  }
  throw new Error('test solution not found');
}
test('work target and parent must match the exact node candidate; only nonce changes', () => {
  const raw = fixture(); const work = decodeMiningWork(raw, descriptor, ecashParent);
  const out = validateCandidate(work, solution(work));
  assert.equal(out.blockhex.slice(160), raw.blockhex.slice(160));
  assert.equal(out.blockhex.slice(0, 152), raw.blockhex.slice(0, 152));
  assert.throws(() => decodeMiningWork(raw, descriptor, 'cc'.repeat(32)), /changed parent/);
  assert.throws(() => decodeMiningWork(raw, descriptor, bytesToHex(parentDigest)), /changed parent/);
  assert.throws(() => decodeMiningWork({ ...raw, target: 'ff'.repeat(32) }, descriptor, ecashParent), /differs/);
  assert.throws(() => validateCandidate(work, 1n << 32n), /invalid nonce/);
  assert.throws(() => compactTarget(0), /Invalid/);
  assert.throws(() => compactTarget(0x2300ffff), /out of range/);
});
function fake({ changed = false, reject = null, raw = fixture(), tip = ecashParent, template, confirmations = 1 } = {}) {
  const calls = []; const workers = []; const states = [];
  let accepted = 0;
  const miner = new BrowserMiner({
    rpc: { async call(method, params) {
      calls.push({ method, params });
      if (method === 'getbestblockhash') return changed && calls.filter((c) => c.method === method).length > 1 ? 'cc'.repeat(32) : tip;
      if (method === 'getrawunsolvedblock') return raw;
      if (method === 'getblocktemplate') return template;
      if (method === 'submitblock') return reject;
      if (method === 'getblockheader') return { hash: params[0], confirmations };
    } },
    createWorker() { const worker = { terminate() { this.terminated = true; }, postMessage(message) { this.work = message.work; } }; workers.push(worker); return worker; },
    onState(s) { states.push(s); }, onBlock() { accepted++; },
  });
  return { miner, calls, workers, states, get accepted() { return accepted; } };
}
test('mining never starts implicitly and Stop ignores late worker candidates', async () => {
  const f = fake(); assert.equal(f.workers.length, 0);
  await f.miner.start('address', descriptor); const worker = f.workers[0];
  const work = decodeMiningWork(fixture(), descriptor, ecashParent);
  f.miner.stop();
  await worker.onmessage({ data: { type: 'candidate', nonce: solution(work).toString(), hashes: 1024 } });
  assert.equal(f.calls.filter((c) => c.method === 'submitblock').length, 0);
  assert.ok(worker.terminated);
});
test('CPU-verified current candidate submits unchanged block body; rejection stops', async () => {
  const f = fake({ reject: 'bad-candidate' }); await f.miner.start('address', descriptor);
  const work = decodeMiningWork(fixture(), descriptor, ecashParent);
  await f.workers[0].onmessage({ data: { type: 'candidate', nonce: solution(work).toString(), hashes: 1024 } });
  const submitted = f.calls.find((c) => c.method === 'submitblock').params[0];
  assert.equal(submitted.slice(160), fixture().blockhex.slice(160));
  assert.equal(f.accepted, 0);
  assert.match(f.states.at(-1).status, /Node rejected/);
  assert.equal(f.states.at(-1).running, false);
});
test('stale tip prevents candidate submission and malformed GPU output stops', async () => {
  const f = fake({ changed: true }); await f.miner.start('address', descriptor);
  const work = decodeMiningWork(fixture(), descriptor, ecashParent);
  await f.workers[0].onmessage({ data: { type: 'candidate', nonce: solution(work).toString(), hashes: 1024 } });
  assert.equal(f.calls.filter((c) => c.method === 'submitblock').length, 0);
  f.miner.stop();
  const g = fake(); await g.miner.start('address', descriptor);
  await g.workers[0].onmessage({ data: { type: 'candidate', nonce: '-1', hashes: 1024 } });
  assert.match(g.states.at(-1).status, /invalid nonce/);
  assert.equal(g.calls.filter((c) => c.method === 'submitblock').length, 0);
});

test('real-time targets are bound to the same chain and candidate parent', () => {
  const work = decodeMiningWork(nativeFixture(), nativeDescriptor, parent);
  const wrongOrder = bytesToHex(hexToBytes(parent).reverse());
  assert.throws(() => decodeMiningWork(nativeFixture(), nativeDescriptor, wrongOrder), /changed parent/);
  const template = { chainid: nativeDescriptor.chainid, previousblockhash: parent };
  assert.deepEqual(currentMiningTarget(work, template), work.target);
  assert.equal(currentMiningTarget(work, { ...template, previousblockhash: 'cd'.repeat(32) }), null);
  assert.throws(() => currentMiningTarget(work, { ...template, chainid: 'ff'.repeat(32) }), /verified against this network/);
  assert.throws(() => currentMiningTarget(work, { ...template, rtt: { nexttarget: 'xyz' } }), /invalid real-time/);
  assert.deepEqual(currentMiningTarget(work, { ...template, rtt: { nexttarget: '2000ffff' } }), compactTarget(0x2000ffff));
});

test('the GPU uses the stricter real-time target advertised for its raw candidate', async () => {
  const raw = { ...nativeFixture(), rtt: { nexttarget: '2000ffff' } };
  const f = fake({ raw, tip: parent });
  await f.miner.start('address', nativeDescriptor);
  try {
    assert.deepEqual(f.workers[0].work.target, compactTarget(0x2000ffff));
    assert.equal(f.calls.some(call => call.method === 'getblocktemplate'), false);
    assert.deepEqual(decodeMiningWork(raw, nativeDescriptor, parent).target, compactTarget(0x207fffff));
    assert.throws(() => decodeMiningWork({ ...raw, rtt: { nexttarget: 'xyz' } }, nativeDescriptor, parent), /invalid real-time/);
  } finally {
    f.miner.stop();
  }
});

test('a valid native candidate waits for the real-time target before submission', async () => {
  const raw = nativeFixture();
  const work = decodeMiningWork(raw, nativeDescriptor, parent);
  const template = { chainid: nativeDescriptor.chainid, previousblockhash: parent, rtt: { nexttarget: '01010000' } };
  const f = fake({ raw, tip: parent, template });
  await f.miner.start('address', nativeDescriptor);
  try {
    const nonce = solution(work);
    const candidate = validateCandidate(work, nonce);
    await f.workers[0].onmessage({ data: { type: 'candidate', nonce: nonce.toString(), hashes: 1024 } });
    assert.match(f.states.at(-1).status, /Holding a block/);
    assert.equal(f.calls.some(call => call.method === 'submitblock'), false);
    template.rtt.nexttarget = '207fffff';
    await new Promise(resolve => setTimeout(resolve, 1100));
    assert.deepEqual(f.calls.find(call => call.method === 'submitblock').params, [candidate.blockhex]);
    assert.deepEqual(f.calls.find(call => call.method === 'getblockheader').params, [encodeLotusRpcHash(candidate.digest, nativeDescriptor.algorithm)]);
    assert.equal(f.accepted, 1);
  } finally {
    f.miner.stop();
  }
});

test('a native block outside the active chain does not report a reward', async () => {
  const raw = nativeFixture();
  const work = decodeMiningWork(raw, nativeDescriptor, parent);
  const template = { chainid: nativeDescriptor.chainid, previousblockhash: parent };
  const f = fake({ raw, tip: parent, template, confirmations: -1 });
  await f.miner.start('address', nativeDescriptor);
  try {
    await f.workers[0].onmessage({ data: { type: 'candidate', nonce: solution(work).toString(), hashes: 1024 } });
    assert.equal(f.calls.some(call => call.method === 'submitblock'), true);
    assert.equal(f.accepted, 0);
  } finally {
    f.miner.stop();
  }
});

test('solo mining can build the first native block while the node is bootstrapping', async () => {
  const raw = nativeFixture(1n);
  const work = decodeMiningWork(raw, nativeDescriptor, parent);
  const f = fake({ raw, tip: parent });
  await f.miner.start('address', nativeDescriptor);
  try {
    await f.workers[0].onmessage({ data: { type: 'candidate', nonce: solution(work).toString(), hashes: 1024 } });
    assert.equal(f.calls.some(call => call.method === 'getblocktemplate'), false);
    assert.equal(f.accepted, 1);
  } finally {
    f.miner.stop();
  }
});
