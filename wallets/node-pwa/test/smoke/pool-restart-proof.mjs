// Qualifies a fresh, peer-disabled regtest daemon through its actual pool RPCs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { meetsTarget, setHeaderNonce, v2BlockHash } from '../../src/lib/mining-hashes.js';
import { assertPoolTerms, decodePoolJob, poolTerms, validatePoolCandidate } from '../../src/lib/pool-mining.js';
import { encode } from '../../src/lib/xpiaddr.js';
import { startNode } from './regtest.mjs';

const [binary, output] = process.argv.slice(2);
if (!binary || !output || process.argv.length !== 4) {
  throw new Error('Usage: node test/smoke/pool-restart-proof.mjs /path/to/lotusd /fresh/evidence-directory');
}
mkdirSync(output, { mode: 0o700 });
const checkout = fileURLToPath(new URL('../../../../', import.meta.url));
const report = {
  status: 'running',
  harness_commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8' }).trim(),
  lotusd_sha256: createHash('sha256').update(readFileSync(binary)).digest('hex'),
};

function mineBlockCandidate(work) {
  const limit = work.nonceStart + 1024n;
  for (let nonce = work.nonceStart; nonce < limit; nonce++) {
    const digest = v2BlockHash(setHeaderNonce(work.header, nonce), work.chainid);
    if (meetsTarget(digest, work.networkTarget) && meetsTarget(digest, work.target)) {
      return validatePoolCandidate(work, nonce);
    }
  }
  throw new Error('No block candidate found within 1024 regtest nonces');
}

async function accounting(node, workerId) {
  const pool = await node.rpc('getpoolinfo');
  const worker = await node.rpc('getpoolworker', [workerId]);
  assert.equal(worker.worker_id, workerId);
  const counters = {
    pool_accepted_shares: pool.total_accepted_shares,
    pool_blocks_found: pool.blocks_found,
    pplns_window_shares: pool.pplns_window_shares,
    worker_accepted_shares: worker.accepted_shares,
    worker_blocks_found: worker.worker_blocks_found,
  };
  assert.ok(Object.values(counters).every((value) => Number.isSafeInteger(value) && value >= 0));
  return counters;
}

let node;
try {
  const operator = encode('rxpi', new Uint8Array(32).fill(1));
  const worker = encode('rxpi', new Uint8Array(32).fill(2));
  const workerId = `${worker}.restart-proof`;
  node = await startNode(binary, {
    datadirBase: output,
    extraArgs: ['-networkactive=0', '-connect=0', '-listenonion=0', '-gbtwithoutpeers=1',
      `-pooladdress=${operator}`, '-poolfeepercent=1.25'],
  });
  const { chain, address, mining } = await node.rpc('getchainconfig');
  const genesis = await node.rpc('getblockhash', [0]);
  assert.deepEqual([chain.kind, chain.network, chain.genesis, address.nativehrp], ['lotus-v2', 'regtest', genesis, 'rxpi']);
  assert.equal(await node.rpc('getblockcount'), 0);
  assert.equal((await node.rpc('getnetworkinfo')).networkactive, false);
  report.chain = { network: chain.network, genesis, signing_chain_id: chain.chainid };

  const terms = poolTerms(await node.rpc('getpoolinfo'));
  assert.equal(terms.feeBps, 125);
  assert.equal(terms.operatorAddress, operator);
  const job = await node.rpc('getminingjob', [workerId, false]);
  const work = decodePoolJob(job, mining.pow, workerId, terms);
  assert.equal(work.parent, genesis);
  const candidate = mineBlockCandidate(work);
  const share = await node.rpc('submitminingshare', [work.jobId, workerId, candidate.nonce]);
  assert.equal(share.accepted, true);
  assert.equal(share.block_found, true);
  const blockHash = share.block_hash;
  assert.equal(await node.rpc('getblockhash', [1]), blockHash);
  const rawBlock = await node.rpc('getblock', [blockHash, 0]);
  const block = await node.rpc('getblock', [blockHash]);
  const coinbase = await node.rpc('decoderawtransaction', [job.coinbase_tx_hex]);
  assert.equal(block.tx[0], coinbase.txid);
  const total = job.coinbase_outputs.reduce((sum, out) => sum + BigInt(out.value_sats), 0n);
  assert.equal(BigInt(job.operator_commission_sats), total * 125n / 10000n);
  assert.equal(BigInt(job.worker_reward_sats), total - BigInt(job.operator_commission_sats));
  report.accepted_block = blockHash;
  report.accepted_coinbase_txid = coinbase.txid;
  report.operator_commission_atoms = job.operator_commission_sats;
  report.worker_reward_atoms = job.worker_reward_sats;
  report.accounting_before = await accounting(node, workerId);
  assert.ok(Object.values(report.accounting_before).every((value) => value === 1));

  await node.restart();
  assert.equal(await node.rpc('getbestblockhash'), blockHash);
  assert.equal(await node.rpc('getblockhash', [1]), blockHash);
  assert.equal(await node.rpc('getblock', [blockHash, 0]), rawBlock);
  report.block_and_coinbase_preserved = true;
  const resumed = await node.rpc('getpoolinfo');
  poolTerms(resumed);
  assertPoolTerms(resumed, terms);
  report.accounting_after = await accounting(node, workerId);
  report.share_accounting_preserved = isDeepStrictEqual(report.accounting_before, report.accounting_after);
  report.status = 'ok';
} catch (error) {
  report.status = 'failed';
  report.error = error.stack;
  process.exitCode = 1;
} finally {
  await node?.stop();
  const receipt = JSON.stringify(report, null, 2) + '\n';
  writeFileSync(join(output, 'receipt.json'), receipt);
  process.stdout.write(receipt);
}
