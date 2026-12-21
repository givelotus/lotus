// Shared real-node harness for the compiler's regtest suites (`*regtest*.test.mjs`).
// It starts a private Chronik-enabled lotusd, checks its identity, and gives each suite
// the node's fee quote, a VM-plus-mempool policy check and a mine-and-confirm step.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ChainConfig } from '../../../wallets/node-pwa/src/lib/chainconfig.js';
import { launchRuleArgs, requireLaunchRuleQuote } from '../../../wallets/node-pwa/test/smoke/regtest.mjs';
import { hex, unhex } from '../dist/compiler.js';

export const lotusd = process.env.LOTUS_V2_REGTEST_BIN;
const scratch = process.env.LOTUS_V2_REGTEST_SCRATCH;
export const skipWithoutNode = !lotusd && 'set LOTUS_V2_REGTEST_BIN to a Chronik-enabled lotusd';
export const coinbaseMaturity = 100;
const hash = /^[0-9a-f]{64}$/;

export function identifyRegtestRpc(chain, rpcGenesis, binding) {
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

/** Run `run(rpc, chronikUrl)` against a fresh regtest node; keeps the node log on failure. */
export async function withRegtest(run) {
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

/**
 * Connect the wire codecs to the running node: the chain parameters, a Chronik client in
 * the node's hash order, the node's fee quote, the VM-plus-mempool check and mining.
 */
export async function openRegtestChain(rpc, chronikUrl) {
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
  const rpcId = txid => chronik.coreHashFromDigest(txid);

  /** The intent fields the node's current tip prices: profile, chain ID and fee parameters. */
  async function quotedIntent(profile) {
    const tip = BigInt(await rpc('getblockcount'));
    for (let attempt = 0; attempt < 100; attempt++) {
      const { ready, binding, feeRate, dustLimitAtoms } = await chronik.status();
      if (ready && feeRate?.height === tip && dustLimitAtoms) {
        assert.equal(binding?.chainId, chain.chainId);
        return {
          profile,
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
  /** The node's script verdict and its mempool verdict for a signed transaction. */
  async function check(final) {
    const wire = hex(final.wire);
    const vm = await rpc(vmMethod, wire);
    const [mempool] = await rpc('testmempoolaccept', [wire]);
    return { vm, mempool };
  }
  /** The mempool verdict of a transaction whose scripts the node's VM accepts. */
  async function policy(final) {
    const { vm, mempool } = await check(final);
    assert.equal(vm.valid, true, JSON.stringify(vm));
    assert.equal(vm.txid, rpcId(final.txid));
    return mempool;
  }
  /** Broadcast through Chronik and mine one block to `address`; asserts the block holds it. */
  async function mine(final, address) {
    const result = await policy(final);
    assert.equal(result.allowed, true, JSON.stringify(result));
    assert.equal((await chronik.broadcastTx(final.wire)).txid, rpcId(final.txid));
    const [block] = await rpc('generatetoaddress', 1, address);
    assert.ok((await rpc('getblock', block)).tx.includes(rpcId(final.txid)), 'transaction was not mined');
  }
  return { sdk, chain, chronik, rpcId, quotedIntent, check, policy, mine };
}
