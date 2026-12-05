// The private loopback regtest lab for the POP v2 end-to-end tests: one lotusd -regtest with Chronik,
// x402-lotus demo-api in real-explorer mode, and x402-pop-gateway fronting a header-logging upstream.
// Everything binds 127.0.0.1 on free ports and lives in a temporary directory. Never mainnet.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const sleep = ms => new Promise(done => setTimeout(done, ms));

/** Missing prerequisites as messages; empty when the lab can run. */
export function prerequisites(env = process.env) {
  const repo = env.X402_LOTUS_REPO;
  const bins = {
    lotusd: env.LOTUSD_BIN,
    demoApi: env.DEMO_API_BIN || (repo && join(repo, 'target/debug/demo-api')),
    gateway: env.X402_POP_GATEWAY_BIN || (repo && join(repo, 'target/debug/x402-pop-gateway')),
  };
  const missing = [];
  if (!bins.lotusd || !existsSync(bins.lotusd)) missing.push('LOTUSD_BIN (a Lotus lotusd built with Chronik)');
  else if (spawnSync(bins.lotusd, ['-version']).status !== 0) missing.push(`LOTUSD_BIN=${bins.lotusd} does not run`);
  if (!bins.demoApi || !existsSync(bins.demoApi)) missing.push('X402_LOTUS_REPO with target/debug/demo-api (cargo build -p demo-api), or DEMO_API_BIN');
  if (!bins.gateway || !existsSync(bins.gateway)) missing.push('X402_LOTUS_REPO with target/debug/x402-pop-gateway, or X402_POP_GATEWAY_BIN');
  return { bins, missing };
}

/** Print SKIP and exit 0, or exit 1 under POP_E2E_REQUIRE=1. */
export function skip(reasons) {
  console.log(`SKIP pop-regtest-e2e: ${reasons.join('; ')}`);
  process.exit(process.env.POP_E2E_REQUIRE === '1' ? 1 : 0);
}

export async function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const cleanups = [];
export function onCleanup(task) { cleanups.push(task); }
export async function cleanup() {
  while (cleanups.length) await cleanups.pop()().catch(error => console.warn('cleanup:', error.message));
}

function track(name, child) {
  let log = '';
  child.stdout?.on('data', chunk => { log += chunk; });
  child.stderr?.on('data', chunk => { log += chunk; });
  let exited = false;
  const exit = new Promise(done => child.once('exit', code => { exited = true; done(code); }));
  return {
    child,
    get log() { return log; },
    get exited() { return exited; },
    async stop() {
      if (exited) return;
      child.kill('SIGTERM');
      await Promise.race([exit, sleep(10_000)]);
      if (!exited) child.kill('SIGKILL');
      await exit;
    },
    name,
  };
}

async function waitFor(what, probe, { timeoutMs = 60_000, proc } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (proc?.exited) throw new Error(`${what}: process exited\n${proc.log.slice(-2000)}`);
    try {
      if (await probe()) return;
    } catch { /* not yet */ }
    if (Date.now() > deadline) throw new Error(`${what} did not come up in time\n${proc?.log.slice(-2000) ?? ''}`);
    await sleep(200);
  }
}

/** A Lotus regtest node with Chronik on loopback. Its own datadir; removed on cleanup. */
export async function startLotusRegtest(lotusd) {
  const dir = await mkdtemp(join(tmpdir(), 'vase-pop-e2e-lotusd-'));
  const [rpcPort, chronikPort, p2pPort] = [await freePort(), await freePort(), await freePort()];
  const proc = track('lotusd', spawn(lotusd, [
    '-regtest', `-datadir=${dir}`, '-server', '-listen=0', `-port=${p2pPort}`, '-rpcuser=e2e', '-rpcpassword=e2e',
    `-rpcport=${rpcPort}`, '-rpcbind=127.0.0.1', '-rpcallowip=127.0.0.1', '-txindex=1', '-chronik=1',
    `-chronikbind=127.0.0.1:${chronikPort}`,
  ], { stdio: ['ignore', 'pipe', 'pipe'] }));
  const rpc = async (method, params = []) => {
    const response = await fetch(`http://127.0.0.1:${rpcPort}/`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Basic ${Buffer.from('e2e:e2e').toString('base64')}` },
      body: JSON.stringify({ jsonrpc: '1.0', id: 'e2e', method, params }),
    });
    const body = await response.json();
    if (body.error) throw new Error(`lotusd ${method}: ${body.error.message}`);
    return body.result;
  };
  onCleanup(async () => {
    if (!proc.exited) await rpc('stop').catch(() => {});
    await Promise.race([new Promise(done => proc.child.once('exit', done)), sleep(20_000)]);
    await proc.stop();
    await rm(dir, { recursive: true, force: true });
  });
  try {
    await waitFor('lotusd RPC', async () => { await rpc('getblockcount'); return true; }, { proc });
  } catch (error) {
    // A lotusd built without Chronik refuses -chronik at startup.
    if (proc.exited && /chronik/i.test(proc.log)) {
      throw Object.assign(new Error(`lotusd has no Chronik: ${proc.log.trim().split('\n').at(-1)}`), { chronikMissing: true });
    }
    throw error;
  }
  const chronikUrl = `http://127.0.0.1:${chronikPort}`;
  try {
    await waitFor('Chronik', async () => (await fetch(`${chronikUrl}/v2/status`)).ok, { proc, timeoutMs: 30_000 });
  } catch (error) {
    throw Object.assign(new Error(`Chronik did not answer on ${chronikUrl}: is this lotusd built with Chronik?`), { chronikMissing: true, cause: error });
  }
  const waitIndexed = async () => {
    const height = await rpc('getblockcount');
    await waitFor('Chronik index', async () => {
      const status = await (await fetch(`${chronikUrl}/v2/status`)).json();
      return status.ready !== false && Number(status.snapshot?.height ?? status.height) >= height;
    }, { proc, timeoutMs: 30_000 });
    return height;
  };
  return {
    chronikUrl,
    rpc,
    /** Mine `blocks` to `address`; returns the new height once Chronik has indexed it. */
    async mine(blocks, address) {
      await rpc('generatetoaddress', [blocks, address]);
      return waitIndexed();
    },
    async outputs(txid) {
      const body = await (await fetch(`${chronikUrl}/v2/explorer/v1/transactions/by-id/${txid}/outputs?page_size=100`)).json();
      return (body.data?.items ?? []).map(o => ({ vout: Number(o.out_idx), value: o.value, burn: o.is_burn, branch: o.branches?.[0] }));
    },
  };
}

/** x402-lotus demo-api in regtest-real mode: unknown payments are verified by Chronik's Explorer. */
export async function startDemoApi(bin, { chronikUrl }) {
  const port = await freePort();
  const proc = track('demo-api', spawn(bin, [], {
    env: {
      PATH: process.env.PATH, X402_DEMO_ADDR: `127.0.0.1:${port}`, X402_EXPLORER_URL: chronikUrl, X402_EXPLORER_PATH: 'chronik',
      X402_DEMO_PLAYGROUND_DIR: '/nonexistent',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  }));
  onCleanup(() => proc.stop());
  const origin = `http://127.0.0.1:${port}`;
  await waitFor('demo-api', async () => (await fetch(`${origin}/origin/fortune`)).ok, { proc });
  if (!/regtest-real mode/.test(proc.log)) throw new Error(`demo-api is not in explorer mode:\n${proc.log}`);
  return { origin, paidPath: '/api/fortune', landingPath: '/origin/fortune', proc, purchasePath: '/x402/pop/purchase/fortune10' };
}

/** An origin that logs every request's headers. `/page` is HTML, `/origin/fortune` JSON, `/redirect?to=` a 302. */
export async function startUpstream() {
  const seen = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://upstream');
    seen.push({ method: request.method, path: url.pathname, headers: { ...request.headers } });
    if (url.pathname === '/redirect') {
      response.writeHead(302, { location: url.searchParams.get('to') ?? '/' }).end();
    } else if (url.pathname === '/origin/fortune') {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        fortune: 'Upstream fortune.', popJti: request.headers['x-pop-jti'] ?? null, popRemaining: request.headers['x-pop-remaining'] ?? null,
      }));
    } else {
      response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Upstream page</title><h1>Upstream page</h1>');
    }
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  onCleanup(() => new Promise(done => server.close(done)));
  return { origin: `http://127.0.0.1:${server.address().port}`, seen };
}

/** A different origin that logs requests and answers CORS, for the cross-origin checks. */
export async function startOther() {
  const seen = [];
  const server = createServer((request, response) => {
    seen.push({ method: request.method, path: request.url, headers: { ...request.headers } });
    response.writeHead(200, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'content-type': 'text/html' })
      .end('<!doctype html><title>Other origin</title><h1>Other origin</h1>');
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  onCleanup(() => new Promise(done => server.close(done)));
  return { origin: `http://127.0.0.1:${server.address().port}`, seen };
}

/**
 * x402-pop-gateway in the inline-gateway profile (Issuer embedded), adapted from
 * x402-lotus examples/gateway.example.toml: explorer verifier on the loopback Chronik, in-memory
 * stores (regtest only), `/origin/` paid per request or one POP unit, everything else free.
 */
export async function startGateway(bin, { chronikUrl, upstream, payTo }) {
  const dir = await mkdtemp(join(tmpdir(), 'vase-pop-e2e-gateway-'));
  onCleanup(() => rm(dir, { recursive: true, force: true }));
  const [port, adminPort] = [await freePort(), await freePort()];
  const origin = `http://127.0.0.1:${port}`;
  const keygen = spawnSync(bin, ['keygen', '--kid', 'e2e1', '--out', join(dir, 'issuer-token.key')], { encoding: 'utf8' });
  if (keygen.status !== 0) throw new Error(`gateway keygen failed: ${keygen.stderr}`);
  const config = `
[server]
public_origin = "${origin}"
log_level = "info"
log_format = "text"
shutdown_grace_seconds = 2

[[listeners]]
addr = "127.0.0.1:${port}"

[admin]
addr = "127.0.0.1:${adminPort}"

[x402]
network = "lotus:regtest"
pay_to = "${payTo}"
scope = "e2e:api"
prefix = "/x402"
quote_keys_env = "X402_GATEWAY_QUOTE_KEYS"
signing_kid = "k1"
store_url = "memory:"
verifier = "explorer"
explorer_url = "${chronikUrl}"
explorer_path = "chronik"
xpi_usd_fixed = "0.0001"

[pop]
iss = "${origin}"

[[pop.keys]]
kid = "e2e1"
use = "token"
public_key_file = "${join(dir, 'issuer-token.key.pub')}"

[pop.budget]
url = "memory:"
namespace = "vase-e2e"

[issuer]
embedded = true
public_origin = "${origin}"
iss = "${origin}"
audience = "${origin}"
signing_kid = "e2e1"
signing_key_file = "${join(dir, 'issuer-token.key')}"
purchases_url = "memory:"
claim_window_seconds = 86400

[[products]]
id = "fortune10"
units = 10
ttl_seconds = 3600
scope = "api"
price = "atoms:15000"

[[upstreams]]
name = "origin"
urls = ["${upstream.origin}"]
connect_timeout_ms = 2000
timeout_ms = 30000
max_body_bytes = 1048576

[[routes]]
path_prefix = "/origin/"
upstream = "origin"
mode = "paid"
price = "atoms:1500"
pop_scope = "api"
pop_cost = 1
description = "A fortune"

[[routes]]
path_prefix = "/"
upstream = "origin"
mode = "free"
`;
  const configPath = join(dir, 'gateway.toml');
  await writeFile(configPath, config);
  const env = { PATH: process.env.PATH, X402_GATEWAY_QUOTE_KEYS: `k1=hex:${randomBytes(32).toString('hex')}` };
  const check = spawnSync(bin, ['-c', configPath, 'config', 'check'], { env, encoding: 'utf8' });
  if (check.status !== 0) throw new Error(`gateway config check failed: ${check.stdout}${check.stderr}`);
  const proc = track('x402-pop-gateway', spawn(bin, ['-c', configPath, 'serve'], { env, stdio: ['ignore', 'pipe', 'pipe'] }));
  onCleanup(() => proc.stop());
  await waitFor('x402-pop-gateway', async () => (await fetch(`http://127.0.0.1:${adminPort}/readyz`)).ok, { proc });
  return { origin, paidPath: '/origin/fortune', landingPath: '/page', proc, purchasePath: '/x402/pop/purchase/fortune10', configPath };
}

/** A regtest address no wallet here controls (x402-lotus's demo payee), for blocks nobody needs. */
export const BURN_ADDRESS = 'rxpi1qtfd95kj6tfd95kj6tfd95kj6tfd95kj6tfd95kj6tfd95kj6tfdqe3d7n6qh';
