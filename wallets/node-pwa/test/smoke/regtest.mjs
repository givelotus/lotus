// Starts and stops a throwaway regtest lotusd for the smoke test: fresh
// datadir, free ports, P2P listening disabled. Never touches other datadirs.

import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function startNode(binary, options = {}) {
  const base = options.datadirBase ?? process.env.NODE_PWA_SMOKE_TMP ?? tmpdir();
  const datadir = mkdtempSync(join(base, 'node-pwa-regtest-'));
  const rpcPort = options.rpcPort ?? await freePort();
  const p2pPort = options.p2pPort ?? await freePort();
  const args = ['-regtest', `-datadir=${datadir}`, `-rpcport=${rpcPort}`, `-port=${p2pPort}`, '-listen=0',
    '-server=1', '-rpcbind=127.0.0.1', '-rpcallowip=127.0.0.1', '-printtoconsole=0', '-discover=0', '-dnsseed=0', '-fixedseeds=0',
    // Encrypting a wallet encrypts its whole keypool, which is slow with the default 1000 keys.
    '-keypool=5', ...(options.extraArgs ?? [])];
  const cookieFile = join(datadir, 'regtest', '.cookie');
  const rpcUrl = `http://127.0.0.1:${rpcPort}/`;
  let proc, exited;
  const node = {
    datadir, rpcPort, p2pPort, rpcUrl, cookieFile,
    get proc() { return proc; },
    async rpc(method, params = [], wallet) {
      const auth = 'Basic ' + Buffer.from(readFileSync(cookieFile, 'utf8').trim()).toString('base64');
      const resp = await fetch(new URL(wallet === undefined ? '/' : `/wallet/${encodeURIComponent(wallet)}`, rpcUrl), {
        method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '1.0', id: 1, method, params }),
        signal: AbortSignal.timeout(5000),
      });
      const j = await resp.json();
      if (j.error) throw new Error(`${method}: ${j.error.message} (${j.error.code})`);
      return j.result;
    },
    async stop() {
      if (proc.exitCode !== null || proc.signalCode !== null || !proc.pid) {
        return { ...await exited, requested: false };
      }
      const t = setTimeout(() => proc.kill('SIGKILL'), 30000);
      let requested = false;
      try {
        try {
          await node.rpc('stop');
          requested = true;
        } catch {
          proc.kill('SIGTERM');
        }
        return { ...await exited, requested };
      } finally {
        clearTimeout(t);
      }
    },
    async restart() {
      const { code, signal, requested } = await node.stop();
      if (!requested || code !== 0) {
        throw new Error(`lotusd did not stop cleanly before restart (${signal ?? code})`);
      }
      await start();
    },
  };
  async function start() {
    proc = spawn(binary, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '', failure;
    proc.stderr.on('data', (data) => { stderr += data; });
    exited = new Promise((resolve) => {
      proc.once('error', (error) => { failure = error; });
      proc.once('close', (code, signal) => resolve({ code, signal }));
    });
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      if (failure) throw failure;
      if (proc.exitCode !== null || proc.signalCode !== null) {
        const { code, signal } = await exited;
        throw new Error(`lotusd exited (${signal ?? code}): ${stderr}`);
      }
      if (existsSync(cookieFile)) {
        try {
          await node.rpc('getblockcount');
          return;
        } catch {
          // warming up
        }
      }
      await sleep(100);
    }
    await node.stop();
    throw new Error('lotusd did not become ready');
  }
  await start();
  return node;
}
