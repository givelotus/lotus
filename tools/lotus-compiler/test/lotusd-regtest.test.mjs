import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { schnorr } from '@noble/curves/secp256k1';
import { ChainConfig } from '../../../wallets/node-pwa/src/lib/chainconfig.js';
import { launchRuleArgs, requireLaunchRuleQuote } from '../../../wallets/node-pwa/test/smoke/regtest.mjs';
import { hex, unhex } from '../dist/compiler.js';
import { compileContract } from '../dist/generic.js';
import { instantiateContractArtifact } from '../dist/template.js';
import {
  contractSpendIntent,
  encodeAssetOutput,
  finalizeTransactionCall,
  prepareTransactionCall,
} from '../dist/transaction-runtime.js';

const lotusd = process.env.LOTUS_V2_REGTEST_BIN;
const scratch = process.env.LOTUS_V2_REGTEST_SCRATCH;
const scalar = unhex('00'.repeat(31) + '01'); // Public test vector, regtest only.
const key = hex(schnorr.getPublicKey(scalar));
const coinbaseMaturity = 100;
const giftTemplate = JSON.parse(readFileSync(new URL('../fixtures/gift-claim-template.json', import.meta.url), 'utf8'));
const hash = /^[0-9a-f]{64}$/;

function identifyRegtestRpc(chain, rpcGenesis, binding) {
  assert.equal(chain.network, 'regtest');
  assert.match(chain.chainid, hash);
  assert.equal(binding?.chainId, chain.chainid, 'Chronik signing identity disagrees with RPC');
  assert.equal(chain.genesis, rpcGenesis, 'RPC genesis disagrees with chain configuration');
  assert.match(binding.genesis, hash);
  const reversed = hex(unhex(binding.genesis).reverse());
  assert.notEqual(reversed, binding.genesis, 'Regtest genesis has ambiguous byte order');
  assert.ok(rpcGenesis === binding.genesis || rpcGenesis === reversed, 'RPC and Chronik genesis disagree');
  return {
    coreHashOrder: rpcGenesis === binding.genesis ? 'native' : 'reverse-native',
    vmMethod: chain.kind === 'lotus' ? 'testvmtransaction' : 'testv2transaction',
  };
}

test('compiler regtest accepts both RPC hash orders for a matching native index', () => {
  const genesis = '12'.repeat(31) + '34';
  const reversed = '34' + '12'.repeat(31);
  const chainId = '56'.repeat(32);
  const chain = { kind: 'lotus', network: 'regtest', chainid: chainId, genesis };
  const binding = { genesis, chainId };
  assert.deepEqual(identifyRegtestRpc(chain, genesis, binding), {
    coreHashOrder: 'native', vmMethod: 'testvmtransaction',
  });
  assert.deepEqual(identifyRegtestRpc({ ...chain, genesis: reversed }, reversed, binding), {
    coreHashOrder: 'reverse-native', vmMethod: 'testvmtransaction',
  });
  const differentGenesis = '78'.repeat(32);
  assert.throws(() => identifyRegtestRpc(chain, differentGenesis, binding), /chain configuration/);
  assert.throws(() => identifyRegtestRpc(chain, genesis, { ...binding, chainId: differentGenesis }), /signing identity/);
  assert.throws(() => identifyRegtestRpc(chain, genesis, { ...binding, genesis: '78'.repeat(31) + '9a' }), /genesis disagree/);
});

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
  const launchArgs = launchRuleArgs(lotusd);
  const port = await freePort();
  const chronikPort = await freePort();
  const datadir = mkdtempSync(join(scratch, 'compiler-regtest-'));
  const log = openSync(join(datadir, 'lotusd.log'), 'w');
  const node = spawn(lotusd, ['-regtest', `-datadir=${datadir}`, '-server=1', '-listen=0',
    '-networkactive=0', '-disablewallet=1', '-gbtwithoutpeers=1', ...launchArgs,
    '-acceptnonstdtxn=0', '-chronik=1', `-chronikbind=127.0.0.1:${chronikPort}`,
    '-rpcbind=127.0.0.1', `-rpcport=${port}`, '-printtoconsole=1'],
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
    await requireLaunchRuleQuote(rpc);
    await run(rpc, `http://127.0.0.1:${chronikPort}`);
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
  { skip: !lotusd && 'set LOTUS_V2_REGTEST_BIN to a Chronik-enabled lotusd', timeout: 120_000 },
  async () => withRegtest(async (rpc, chronikUrl) => {
    // The optional node test uses the same wire codecs as the clients.
    const [sdk, { ChronikClient }] = await Promise.all([
      import('../../../sdk/typescript/nakamoto/dist/lotus.js'),
      import('../../../sdk/typescript/chronik-client/dist/client.js'),
    ]);
    const discovery = await rpc('getchainconfig');
    assert.ok(new ChainConfig(discovery).features.nativeTransactions, 'Expected a native Lotus node');
    const { chain: config } = discovery;
    const statusClient = new ChronikClient(chronikUrl);
    let binding;
    for (let attempt = 0; attempt < 100 && !binding; attempt++) {
      const status = await statusClient.status();
      if (status.ready) binding = status.binding;
      if (!binding) await delay(100);
    }
    const rpcGenesis = await rpc('getblockhash', 0);
    const { coreHashOrder, vmMethod } = identifyRegtestRpc(config, rpcGenesis, binding);
    const chronik = new ChronikClient({ baseUrl: chronikUrl, coreHashOrder });
    const chain = {
      ...sdk.LOTUS_REGTEST,
      chainId: config.chainid,
      hash: { ...sdk.LOTUS_REGTEST.hash, tagPrefix: 'Lotus/' },
    };
    const payment = compileContract(
      'contract Payment<owner: PublicKey> { function spend(signature: Signature) { require(checksig(signature, owner)); } }',
      { contract: 'Payment', bindings: { Payment: { owner: key } } },
    );
    const native = value => ({ flags: 0, value, branches: [payment.policy.root], paths: [[0]] });
    const address = sdk.encodeLotusAddress(chain, 0, unhex(payment.policy.root));
    const decoded = await rpc('validateaddress', address);
    assert.equal(decoded.isvalid, true);
    assert.equal(decoded.scriptPubKey, hex(encodeAssetOutput(native(0n))));
    const [firstBlock] = await rpc('generatetoaddress', coinbaseMaturity + 1, address);
    const [blockHex, block] = await Promise.all([
      rpc('getblock', firstBlock, 0), rpc('getblock', firstBlock),
    ]);
    const blockBytes = unhex(blockHex);
    const [{ transaction: coinbase }] = sdk.decodeLotusBlock(chain, blockBytes).transactions;
    const value = coinbase.outputs[0].value;
    const { txid: coinbaseId } = sdk.lotusTransactionIdentities(chain, coinbase);
    assert.equal(chronik.coreHashFromDigest(hex(coinbaseId)), block.tx[0], 'Coinbase ID disagrees with the node');
    const spend = (prevTxid, prevIndex, coin) => ({
      kind: 'spend', prevTxid, prevIndex, sequence: sdk.LOTUS_SEQUENCE_FINAL, coin, pathIndex: 0,
      witnesses: [{ artifact: payment, methodName: 'spend', args: { signature: null } }],
    });
    const sign = plan => finalizeTransactionCall(plan, Object.fromEntries(plan.requests.map(request => [
      request.key, schnorr.sign(unhex(request.digest), scalar, new Uint8Array(32)),
    ])));
    async function quotedIntent() {
      const tip = BigInt(await rpc('getblockcount'));
      for (let attempt = 0; attempt < 100; attempt++) {
        const { ready, binding, feeRate, dustLimitAtoms } = await chronik.status();
        if (ready && feeRate?.height === tip && dustLimitAtoms) {
          assert.equal(binding?.chainId, chain.chainId);
          return {
            profile: payment.target,
            chainId: binding.chainId,
            fee: { parameters: {
              relayAtomsPerKcu: feeRate.atomsPerKcu,
              floorAtomsPerKcu: feeRate.floorAtomsPerKcu,
              dustLimitAtoms,
            } },
          };
        }
        await delay(100);
      }
      throw new Error('Chronik did not publish the fee quote for the mined tip');
    }
    const rpcId = txid => chronik.coreHashFromDigest(txid);
    async function policy(final) {
      const wire = hex(final.wire);
      const vm = await rpc(vmMethod, wire);
      assert.equal(vm.valid, true, JSON.stringify(vm));
      assert.equal(vm.txid, rpcId(final.txid));
      const [result] = await rpc('testmempoolaccept', [wire]);
      return result;
    }
    async function mine(final) {
      const result = await policy(final);
      assert.equal(result.allowed, true, JSON.stringify(result));
      assert.equal((await chronik.broadcastTx(final.wire)).txid, rpcId(final.txid));
      const [block] = await rpc('generatetoaddress', 1, address);
      assert.ok((await rpc('getblock', block)).tx.includes(rpcId(final.txid)), 'transaction was not mined');
    }

    const common = await quotedIntent();
    const input = spend(hex(coinbaseId), 0, native(value));
    const plan = prepareTransactionCall({ ...common, inputs: [input], outputs: [], change: { output: native(0n) } });
    const underpriced = prepareTransactionCall({
      ...common,
      inputs: [input],
      outputs: [],
      change: { output: native(0n) },
      fee: { parameters: { ...common.fee.parameters, relayAtomsPerKcu: 1n, floorAtomsPerKcu: 1n } },
    });
    assert.ok(underpriced.feeAtoms < plan.feeAtoms);
    const rejected = await policy(sign(underpriced));
    assert.equal(rejected.allowed, false, JSON.stringify(rejected));
    assert.match(rejected['reject-reason'], /fee/i);

    const paymentTx = sign(plan);
    await mine(paymentTx);

    const mint = compileContract(
      'token TestToken<issuer: PublicKey> { function issue(amount: Amount, signature: Signature) { require(amount > 0); require(checksig(signature, issuer)); } }',
      { contract: 'TestToken', bindings: { TestToken: { issuer: key } } },
    );
    const mintPlan = prepareTransactionCall({
      ...await quotedIntent(),
      inputs: [spend(paymentTx.txid, 0, plan.intent.outputs[0]), { kind: 'mint', artifact: mint, methodName: 'issue', args: { signature: null } }],
      outputs: [{ ...native(1_000n), flags: 1, tokenId: mint.policy.root }],
      change: { output: native(0n) },
    });
    const minted = sign(mintPlan);
    await mine(minted);
    const { output: coin } = await chronik.output(minted.txid, 0);
    assert.equal(coin?.tokenId, mint.policy.root);
    assert.equal(coin?.value, 1_000n);

    // The wallet's GiftClaim template: fund two gifts, claim one, refund the other once its height is reached.
    const refundHeight = BigInt(await rpc('getblockcount')) + 10n;
    const gift = instantiateContractArtifact(giftTemplate, { claim_key: key, refund_key: key, refund_height: refundHeight });
    const giftCoin = value => ({ flags: 0, value, branches: [...gift.policy.branches], paths: gift.policy.paths.map(p => [...p]) });
    const changeIndex = mintPlan.intent.outputs.length - 1;
    const funded = sign(prepareTransactionCall({
      ...await quotedIntent(),
      inputs: [spend(minted.txid, changeIndex, mintPlan.intent.outputs[changeIndex])],
      outputs: [giftCoin(1_000_000n), giftCoin(1_000_000n)],
      change: { output: native(0n) },
    }));
    await mine(funded);
    const sweep = async (methodName, prevIndex, lock) => {
      const intent = contractSpendIntent(gift, methodName, {
        ...await quotedIntent(),
        prevTxid: funded.txid, prevIndex, sequence: 0xffffffff, coin: giftCoin(1_000_000n),
        ...(lock === undefined ? {} : { lock }),
        outputs: [native(1_000_000n - 20_000n)],
      }, { signature: 'FULL' });
      return sign(prepareTransactionCall(intent));
    };
    await mine(await sweep('claim', 0));
    const early = await policy(await sweep('refund', 1, (refundHeight << 8n) | 1n));
    assert.equal(early.allowed, false, JSON.stringify(early));
    await rpc('generatetoaddress', Number(refundHeight - BigInt(await rpc('getblockcount'))) - 1, address);
    await mine(await sweep('refund', 1, (refundHeight << 8n) | 1n));
  }),
);
