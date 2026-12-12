import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [checkout, daemon, cli, ...extra] = process.argv.slice(2);
if (!checkout || !daemon || !cli || extra.length || !isAbsolute(daemon) || !isAbsolute(cli)) {
  throw new Error('Usage: sh checkpoint.sh --launch /path/to/worktree /path/to/lotusd /path/to/lotus-cli');
}

const root = resolve(checkout);
const registry = JSON.parse(await readFile(join(root, 'docs/lotus/network-profiles/v1.json'), 'utf8'));
const profileId = registry.active_profiles.regtest;
const profile = registry.profiles[profileId];
assert.equal(profile.rpc_network, 'regtest');
assert.match(profile.genesis_rpc_hex, /^[0-9a-f]{64}$/);
assert.match(profile.signing_chain_id_hex, /^[0-9a-f]{64}$/);

const { freePort, startNode } = await import(pathToFileURL(join(root, 'wallets/node-pwa/test/smoke/regtest.mjs')));
const scratch = await mkdtemp(join(tmpdir(), 'vase-launch-checkpoint-'));
const daemonCopy = join(scratch, 'lotusd');
const cliCopy = join(scratch, 'lotus-cli');
await Promise.all([copyFile(daemon, daemonCopy), copyFile(cli, cliCopy)]);
const digest = createHash('sha256').update(await readFile(daemonCopy)).digest('hex');
console.log(`Regtest profile ${profileId}, daemon SHA-256 ${digest}`);
console.log(`Checkpoint directory ${scratch}`);

const chronikPort = await freePort();
const node = await startNode(daemonCopy, {
  datadirBase: scratch,
  launchRules: true,
  extraArgs: [
    '-networkactive=0', '-acceptnonstdtxn=0', '-gbtwithoutpeers=1',
    '-chronik=1', '-chronikpubliconrpcport=0', `-chronikbind=127.0.0.1:${chronikPort}`,
  ],
});
try {
  assert.equal(await node.rpc('getblockhash', [0]), profile.genesis_rpc_hex, 'Regtest genesis differs from the SDK profile');
  const { chain } = await node.rpc('getchainconfig');
  assert.equal(chain.chainid, profile.signing_chain_id_hex, 'Regtest signing chain ID differs from the SDK profile');
  await node.rpc('createwallet', ['checkpoint']);
  const address = await node.rpc('getnewaddress', ['', 'native'], 'checkpoint');
  const [blockOne] = await node.rpc('generatetoaddress', [1, address]);
  await node.rpc('syncwithvalidationinterfacequeue');

  const child = spawn('flutter', [
    'test', '--no-pub', '--dart-define=LOTUS_NETWORK=regtest',
    '--reporter', 'expanded', 'test/e2e/regtest_e2e_test.dart',
  ], {
    cwd: join(root, 'wallets/vase/vase-client'),
    env: {
      ...process.env,
      LOTUS_CLI: cliCopy,
      LOTUS_DATADIR: node.datadir,
      LOTUS_RPC_PORT: String(node.rpcPort),
      CHRONIK_URL: `http://127.0.0.1:${chronikPort}`,
      LOTUS_REGTEST_BLOCK_ONE: blockOne,
    },
    stdio: 'inherit',
  });
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`Vase payment check exited with ${signal ?? code}`));
    });
  });
} finally {
  await node.stop();
}
