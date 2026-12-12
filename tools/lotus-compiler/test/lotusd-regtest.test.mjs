const testRates = { relayAtomsPerKcu: 1000n, floorAtomsPerKcu: 250n, dustLimitAtoms: 546n };
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { schnorr } from '@noble/curves/secp256k1';
import { hex, unhex } from '../dist/compiler.js';
import { compileContract } from '../dist/generic.js';
import {
  encodeAssetOutput,
  finalizeTransactionCall,
  prepareTransactionCall,
} from '../dist/transaction-runtime.js';

const lotusd = process.env.LOTUS_V2_REGTEST_BIN;
const scratch = process.env.LOTUS_V2_REGTEST_SCRATCH;
const chainId = '00'.repeat(32);
const scalar = unhex('00'.repeat(31) + '01'); // Public test vector, regtest only.
const key = hex(schnorr.getPublicKey(scalar));
// Root of the compiled payment below, encoded by the daemon's xpiaddr test helper.
const address = 'rxpi1qkdegkkck6nx8zvqtvmkn2usglk8ngth58y6uymjw5hrl2sarsqmq62ztllzc';
const lastSequence = 0xffffffff;
const coinbaseMaturity = 100;

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

function rpcFor(port, datadir) {
  const cookie = join(datadir, 'regtest', '.cookie');
  return async (method, ...params) => {
    const token = Buffer.from(readFileSync(cookie, 'utf8').trim()).toString('base64');
    const response = await fetch(`http://127.0.0.1:${port}`, {
      method: 'POST',
      headers: { authorization: `Basic ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '1.0', id: method, method, params }),
      signal: AbortSignal.timeout(30_000),
    });
    const { error, result } = await response.json();
    if (error) throw new Error(`${method}: ${error.message}`);
    return result;
  };
}

async function withRegtest(run) {
  assert.ok(isAbsolute(lotusd), 'LOTUS_V2_REGTEST_BIN must be an absolute path');
  assert.ok(scratch && isAbsolute(scratch), 'set LOTUS_V2_REGTEST_SCRATCH to an existing private scratch directory');
  const port = await freePort();
  const datadir = mkdtempSync(join(scratch, 'compiler-regtest-'));
  const log = openSync(join(datadir, 'lotusd.log'), 'w');
  const node = spawn(lotusd, ['-regtest', `-datadir=${datadir}`, '-server=1', '-listen=0',
    '-networkactive=0', '-disablewallet=1', '-rpcbind=127.0.0.1', `-rpcport=${port}`, '-printtoconsole=1'],
  { stdio: ['ignore', log, log] });
  closeSync(log);
  let closed = false, spawnError;
  node.on('error', error => { spawnError = error; });
  const finished = new Promise(resolve => node.once('close', () => { closed = true; resolve(); }));
  const rpc = rpcFor(port, datadir);
  let passed = false;
  try {
    const deadline = Date.now() + 25_000;
    while (true) {
      if (spawnError) throw spawnError;
      if (closed) throw new Error('lotusd exited during startup');
      try { await rpc('getblockcount'); break; }
      catch (error) {
        if (Date.now() >= deadline) throw error;
        await delay(150);
      }
    }
    const { chain } = await rpc('getblockchaininfo');
    assert.equal(chain, 'regtest');
    await run(rpc);
    passed = true;
  } catch (error) {
    throw new Error(`compiler regtest node log: ${join(datadir, 'lotusd.log')}`, { cause: error });
  } finally {
    if (!closed && node.pid) node.kill('SIGTERM');
    const killTimer = setTimeout(() => { if (!closed && node.pid) node.kill('SIGKILL'); }, 5_000);
    await finished;
    clearTimeout(killTimer);
    if (passed) rmSync(datadir, { recursive: true, force: true });
  }
}

test('compiler transactions pass the real node script and fee checks and mine a token mint',
  { skip: !lotusd && 'set LOTUS_V2_REGTEST_BIN to a fresh V2 lotusd', timeout: 120_000 },
  async () => withRegtest(async rpc => {
    const payment = compileContract(
      'contract Payment<owner: PublicKey> { function spend(signature: Signature) { require(checksig(signature, owner)); } }',
      { contract: 'Payment', bindings: { Payment: { owner: key } } },
    );
    const native = value => ({ flags: 0, value, branches: [payment.policy.root], paths: [[0]] });
    const decoded = await rpc('validateaddress', address);
    assert.equal(decoded.isvalid, true);
    assert.equal(decoded.scriptPubKey, hex(encodeAssetOutput(native(0n))));
    const [firstBlock] = await rpc('generatetoaddress', coinbaseMaturity + 1, address);
    const { tx: [coinbase] } = await rpc('getblock', firstBlock, 2);
    const amount = coinbase.vout[0].v2.value;
    assert.ok(Number.isSafeInteger(amount) && amount > 0, 'regtest coinbase must resolve to an exact atom count');
    const value = BigInt(amount);
    const spend = (prevTxid, prevIndex, coin) => ({
      kind: 'spend', prevTxid, prevIndex, sequence: lastSequence, coin, pathIndex: 0,
      witnesses: [{ artifact: payment, methodName: 'spend', args: { signature: null } }],
    });
    const sign = plan => finalizeTransactionCall(plan, Object.fromEntries(plan.requests.map(request => [
      request.key, schnorr.sign(unhex(request.digest), scalar, new Uint8Array(32)),
    ])));
    const common = { profile: payment.target, chainId, fee: { parameters: testRates } };
    async function policy(final) {
      const wire = hex(final.wire);
      const vm = await rpc('testv2transaction', wire);
      assert.equal(vm.valid, true, JSON.stringify(vm));
      assert.equal(vm.txid, final.txid);
      const [result] = await rpc('testmempoolaccept', [wire]);
      return result;
    }
    async function mine(final) {
      const result = await policy(final);
      assert.equal(result.allowed, true, JSON.stringify(result));
      assert.equal(await rpc('sendrawtransaction', hex(final.wire)), final.txid);
      const [block] = await rpc('generatetoaddress', 1, address);
      assert.ok((await rpc('getblock', block)).tx.includes(final.txid), 'transaction was not mined');
    }

    const input = spend(coinbase.txid, 0, native(value));
    const insufficient = sign(prepareTransactionCall({
      ...common,
      inputs: [input],
      outputs: [native(value - 1n)],
      fee: { parameters: { ...testRates, minFeePerKb: 0n }, maxFeeAtoms: 1n },
    }));
    const rejected = await policy(insufficient);
    assert.equal(rejected.allowed, false, JSON.stringify(rejected));
    assert.match(rejected['reject-reason'], /fee/i);

    const plan = prepareTransactionCall({ ...common, inputs: [input], outputs: [], change: { output: native(0n) } });
    const paymentTx = sign(plan);
    await mine(paymentTx);

    const mint = compileContract(
      'token TestToken<issuer: PublicKey> { function issue(amount: Amount, signature: Signature) { require(amount > 0); require(checksig(signature, issuer)); } }',
      { contract: 'TestToken', bindings: { TestToken: { issuer: key } } },
    );
    const minted = sign(prepareTransactionCall({
      ...common,
      inputs: [spend(paymentTx.txid, 0, plan.intent.outputs[0]), { kind: 'mint', artifact: mint, methodName: 'issue', args: { signature: null } }],
      outputs: [{ ...native(1_000n), flags: 1, tokenId: mint.policy.root }],
      change: { output: native(0n) },
    }));
    await mine(minted);
    const coin = await rpc('gettxout', minted.txid, 0);
    assert.equal(coin.v2.token_id, mint.policy.root);
    assert.equal(coin.v2.value, 1_000);
  }),
);
