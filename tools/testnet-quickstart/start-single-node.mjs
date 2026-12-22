import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  accessSync, appendFileSync, closeSync, constants, mkdtempSync, openSync, readFileSync, realpathSync, statSync,
} from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { freePort, startNode } from '../../wallets/node-pwa/test/smoke/regtest.mjs';

const repo = new URL('../../', import.meta.url);
const initialBlocks = 115;
const wallet = 'node0';

async function waitForWorkbench(workbench, log, signal) {
  let url;
  let spawnError;
  workbench.once('error', error => { spawnError = error; });
  const output = createInterface({ input: workbench.stdout });
  output.on('line', line => {
    appendFileSync(log, line + '\n');
    const match = / listening at (http:\/\/127\.0\.0\.1:[1-9]\d*\/)$/u.exec(line);
    if (match) url = new URL(match[1]);
  });

  for (let attempt = 0; attempt < 100; attempt++) {
    signal.throwIfAborted();
    if (spawnError) throw spawnError;
    if (workbench.exitCode !== null || workbench.signalCode !== null) break;
    if (url) {
      const overview = await fetch(new URL('api/overview', url), {
        signal: AbortSignal.timeout(500),
      }).then(response => response.ok ? response.json() : null).catch(() => null);
      if (overview?.ok && overview.chronik?.synced && overview.chronik.tipHeight === initialBlocks) {
        return url;
      }
    }
    await delay(100, undefined, { signal });
  }
  throw new Error('Workbench and Chronik did not become ready. See ' + log);
}

async function main() {
  const [parent, ...extra] = process.argv.slice(2);
  if (!parent || extra.length) {
    throw new Error('Usage: start-testnet.sh --single-node <existing scratch directory>');
  }
  const binDir = process.env.LOTUS_BIN_DIR;
  if (!binDir) throw new Error('Set LOTUS_BIN_DIR to the directory containing the approved lotusd copy.');

  const scratch = realpathSync(parent);
  const info = statSync(scratch);
  if (!info.isDirectory() || info.uid !== process.getuid()) {
    throw new Error('The scratch directory must be an existing directory owned by the current user.');
  }
  const binary = realpathSync(join(binDir, 'lotusd'));
  if (!statSync(binary).isFile()) throw new Error('LOTUS_BIN_DIR must contain an executable lotusd file.');
  accessSync(binary, constants.X_OK);

  for (const dependency of [
    'tools/lotus-compiler/dist/transaction-runtime.js',
    'sdk/typescript/nakamoto/dist/lotus.js',
    'sdk/typescript/chronik-client/dist/client.js',
  ]) {
    try {
      accessSync(new URL(dependency, repo), constants.R_OK);
    } catch {
      throw new Error('Build the Quickstart dependency containing ' + dependency + ' first.');
    }
  }

  const runDir = mkdtempSync(join(scratch, 'quickstart-regtest-'));
  const log = join(runDir, 'workbench.log');
  console.log('Run directory ' + runDir);

  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);

  let node;
  let workbench;
  try {
    const chronikPort = await freePort();
    node = await startNode(binary, {
      datadirBase: runDir,
      launchRules: true,
      extraArgs: [
        '-networkactive=0', '-acceptnonstdtxn=0', '-gbtwithoutpeers=1',
        '-chronik=1', '-chronikpubliconrpcport=0', `-chronikbind=127.0.0.1:${chronikPort}`,
      ],
    });
    const nodeExited = once(node.proc, 'exit');
    stop.signal.throwIfAborted();

    const network = await node.rpc('getnetworkinfo');
    if (network.networkactive !== false || network.connections !== 0) {
      throw new Error('Private regtest requires peer networking to be disabled.');
    }
    await node.rpc('createwallet', [wallet]);
    const miningAddress = await node.rpc('getnewaddress', ['', 'native'], wallet);
    await node.rpc('generatetoaddress', [initialBlocks, miningAddress]);
    await node.rpc('syncwithvalidationinterfacequeue');
    stop.signal.throwIfAborted();

    const cookie = readFileSync(node.cookieFile, 'utf8').trim();
    const separator = cookie.indexOf(':');
    if (separator <= 0 || separator === cookie.length - 1) throw new Error('Invalid private RPC cookie.');
    const logFd = openSync(log, 'a', 0o600);
    try {
      workbench = spawn(process.execPath, [
        fileURLToPath(new URL('workbench-server.mjs', import.meta.url)),
        '--port', '0', '--bind', '127.0.0.1',
      ], {
        cwd: repo,
        env: {
          PATH: process.env.PATH,
          RPC_USER: cookie.slice(0, separator),
          RPC_PASS: cookie.slice(separator + 1),
          LOTUS_NODES_JSON: JSON.stringify([{
            idx: 0, name: 'Private regtest', rpcPort: node.rpcPort, chronikPort, wallet,
          }]),
        },
        stdio: ['ignore', 'pipe', logFd],
      });
    } finally {
      closeSync(logFd);
    }

    const url = await waitForWorkbench(workbench, log, stop.signal);
    console.log('Workbench ' + url);
    console.log('WORKBENCH_PORT=' + url.port);
    console.log('Press Ctrl+C to stop this run. Its data and logs will remain in the run directory.');
    await Promise.race([
      once(workbench, 'exit', { signal: stop.signal }),
      nodeExited,
    ]);
    if (!stop.signal.aborted) throw new Error('A Quickstart process exited. See ' + runDir);
  } catch (error) {
    if (!stop.signal.aborted) throw error;
  } finally {
    try {
      if (workbench?.pid && workbench.exitCode === null && workbench.signalCode === null) {
        const exited = once(workbench, 'exit');
        workbench.kill();
        await exited;
      }
    } finally {
      await node?.stop();
      process.removeListener('SIGINT', interrupt);
      process.removeListener('SIGTERM', interrupt);
    }
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
