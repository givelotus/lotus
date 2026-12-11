/**
 * Disposable, real-service local integration runner. It never accepts a DB
 * URL or any public origin. The production edge adapter is qualified
 * independently by its own tests and deployment smoke checks.
 */
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { createServer as createHTTPS, request as httpsRequest } from 'node:https';
import { createServer as createTCP, connect } from 'node:net';
import { request as httpRequest } from 'node:http';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { waitFor } from '../tests/shared-account-e2e-support.mjs';
import { startSyntheticWalletReads } from '../tests/shared-account-node-fixture.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const web = join(repo, 'web/lotus-net');
const wallet = join(repo, 'wallets/vase-web');
const citizensServer = join(web, 'hosting/members/go');
const vaseServer = join(repo, 'wallets/vase/vase-server');
if (process.env.DATABASE_URL || process.env.DB_STRING || process.env.VASE_BACKUP_DB_STRING) {
  throw Error('Unset inherited database credentials before running the disposable integration fixture.');
}
const workspace = await mkdtemp('/tmp/lotus-account-e2e-');
const children = [];
const servers = [];
let startedPG = false;
let pgBin;
const env = { HOME: process.env.HOME, PATH: process.env.PATH, TMPDIR: workspace, GOTOOLCHAIN: 'local',
  GOPATH: process.env.GOPATH, GOROOT: process.env.GOROOT, GOCACHE: process.env.GOCACHE, npm_config_cache: process.env.npm_config_cache };
const run = (file, args, opts = {}) => {
  try { return execFileSync(file, args, { env, cwd: repo, stdio: 'pipe', encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, ...opts }); }
  catch { throw Error('Fixture command failed: ' + basename(file)); }
};
const pg = (file, args) => run(join(pgBin, file), args);
// Child output is held only in process memory. Match known static startup
// errors exactly; never emit arbitrary child stderr, private env, stack frames
// containing payloads, or raw output even if a future dependency logs secrets.
const safeStartupErrors = [
  'Invalid shared account edge credentials.', 'Invalid shared account environment.',
  'Shared account upstream must be an exact private HTTPS origin with port.',
  'Local account qualification requires a loopback upstream.',
  'Qualification requires an explicit isolated HTTPS localhost origin.',
  'Shared account TLS configuration is incomplete.',
  'Local qualification must bind only to its exact loopback origin.',
  'Shared account routes require hosted wallet qualification.',
  'Shared account bundle and runtime activation must agree.',
  'The Vase bundle and gateway disagree about direct testnet payments.',
  'The Vase bundle and gateway disagree about shared account activation.',
  'The pinned loopback wallet and Chronik identity could not be verified.',
  'The connected node and Chronik do not match the pinned Lotus testnet.',
  'Set the isolated node cookie path and expected block-1 hash.',
  'The hosted node must use the qualified block-one checkpoint.',
  'Use a direct loopback node endpoint.',
  'The isolated Chronik node is unavailable.',
  'The requested port is already in use.',
];
function launch(name, file, args, cwd, extraEnv) {
  const child = spawn(file, args, { cwd, env: { ...env, ...extraEnv }, stdio: ['ignore', 'ignore', 'pipe'] });
  let diagnostic = '';
  child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk.toString('utf8')).slice(-16_384); });
  child.fixtureDiagnostic = () => {
    const matched = safeStartupErrors.find(message => diagnostic.includes(message));
    if (matched) return ': ' + matched;
    const source = /(?:\/|^)([a-zA-Z0-9-]+\.mjs):(\d+):\d+/.exec(diagnostic);
    return source ? ' at ' + source[1] + ':' + source[2] : '';
  };
  children.push({ name, child });
  child.on('error', () => {}); // readiness reports a generic failure, never secret-bearing logs
  return child;
}
async function freePort() {
  const server = createTCP();
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
async function ready(name, port, child) {
  await waitFor(async () => {
    if (child && child.exitCode !== null) throw Error(`${name} exited before readiness${child.fixtureDiagnostic?.() ?? ''}.`);
    return new Promise(resolve => {
      const socket = connect(port, '127.0.0.1');
      socket.once('connect', () => { socket.destroy(); resolve(true); });
      socket.once('error', () => { socket.destroy(); resolve(false); });
    });
  }, `${name} did not start.`, 120_000);
}
async function readyHTTPS(name, port, ca, path = '/readyz') {
  await waitFor(() => new Promise(resolve => {
    const req = httpsRequest({ hostname: '127.0.0.1', servername: 'localhost', port, path, method: 'GET', ca, headers: { host: 'localhost:' + port },
      rejectUnauthorized: true, timeout: 5_000 }, res => { res.resume(); resolve(res.statusCode >= 200 && res.statusCode < 300); });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.end();
  }), name + ' did not establish TLS readiness.', 120_000);
}
async function serveHTTPS(server, port) {
  servers.push(server);
  await new Promise((resolve, reject) => server.listen(port, '127.0.0.1', resolve).once('error', reject));
}
function proxy(request, response, port) {
  const local = httpRequest({ hostname: '127.0.0.1', port, path: request.url, method: request.method,
    headers: { ...request.headers } }, upstream => {
    response.writeHead(upstream.statusCode, upstream.headers); upstream.pipe(response);
  });
  local.once('error', () => { response.writeHead(503).end(); });
  request.pipe(local);
}
function staticSite(root, backend, tlsOptions) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
    '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png',
    '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
  return createHTTPS(tlsOptions, async (request, response) => {
    try {
      const url = new URL(request.url, 'https://localhost');
      if (url.pathname.startsWith('/api/internal/')) return response.writeHead(404).end();
      if (url.pathname.startsWith('/api/auth/') || url.pathname === '/api/member' || url.pathname.startsWith('/api/member/')) {
        return proxy(request, response, backend);
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') return response.writeHead(405).end();
      let path = resolve(root, '.' + decodeURIComponent(url.pathname));
      if (url.pathname.endsWith('/')) path = join(path, 'index.html');
      if ((await stat(path)).isDirectory()) path = join(path, 'index.html');
      path = await realpath(path);
      if (!path.startsWith(root + sep)) return response.writeHead(404).end();
      const content = await readFile(path);
      response.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
      response.end(request.method === 'HEAD' ? undefined : content);
    } catch { response.writeHead(404).end(); }
  });
}
async function main() {
  pgBin = process.env.VASE_TEST_POSTGRES_BIN || dirname(run('which', ['initdb']).trim());
  await access(join(pgBin, 'initdb'));
  const profileRegistry = JSON.parse(await readFile(join(repo, 'docs/lotus/network-profiles/v1.json'), 'utf8'));
  const id = profileRegistry.active_profiles.testnet;
  const profile = profileRegistry.profiles[id];
  if (!profile?.owner_approved || !profile?.release_eligible || !profile?.block_1_rpc_hex) throw Error('No qualified testnet profile.');
  const checkpoint = profile.block_1_rpc_hex;
  const data = join(workspace, 'pg');
  const socket = join(workspace, 'socket');
  const outbox = join(workspace, 'outbox');
  await mkdir(socket, { mode: 0o700 }); await mkdir(outbox, { mode: 0o700 });
  pg('initdb', ['-D', data, '-U', 'fixture_owner', '--auth=trust', '--encoding=UTF8', '--no-locale']);
  pg('pg_ctl', ['-D', data, '-l', join(workspace, 'postgres.log'), '-o', `-h '' -k ${socket}`, '-w', 'start']);
  startedPG = true;
  // Separate fixture role credentials and database ownership mirror the
  // intended service split; private socket trust is confined to this cluster.
  for (const name of ['citizens_fixture', 'vase_fixture']) {
    pg('createuser', ['-h', socket, '-U', 'fixture_owner', name]);
    pg('createdb', ['-h', socket, '-U', 'fixture_owner', '-O', name, name]);
    pg('psql', ['-h', socket, '-U', 'fixture_owner', '-d', 'postgres', '-c',
      `REVOKE CONNECT ON DATABASE ${name} FROM PUBLIC; GRANT CONNECT ON DATABASE ${name} TO ${name};`]);
  }
  const dsn = name => `host=${socket} user=${name} dbname=${name} sslmode=disable`;

  const cert = join(workspace, 'localhost.crt'), key = join(workspace, 'localhost.key');
  run('openssl', ['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', '1',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
    '-addext', 'basicConstraints=critical,CA:TRUE', '-keyout', key, '-out', cert]);
  const tlsOptions = { cert: await readFile(cert), key: await readFile(key) };
  const [backendPort, internalPort, sitePort, backupPort, walletPort] = await Promise.all(Array.from({ length: 5 }, freePort));
  if (new Set([backendPort, internalPort, sitePort, backupPort, walletPort]).size !== 5) throw Error('Fixture ports collided. Retry.');
  const site = `https://localhost:${sitePort}`, walletOrigin = `https://localhost:${walletPort}`;
  const serviceSecret = randomBytes(32).toString('base64url');
  const rotationSecret = randomBytes(32).toString('base64url');
  const citizensBinary = join(workspace, 'citizens'), backupBinary = join(workspace, 'vase'), migrateBinary = join(workspace, 'vase-migrate');

  run('go', ['build', '-o', citizensBinary, '.'], { cwd: citizensServer });
  run('go', ['build', '-o', backupBinary, '.'], { cwd: vaseServer });
  run('go', ['build', '-o', migrateBinary, './migrate'], { cwd: vaseServer });
  // Local setup generation is an explicit account authority command, never a shared live secret.
  const setupFile = join(workspace, 'opaque-setup');
  run(citizensBinary, ['generate-opaque-setup', setupFile], { cwd: citizensServer });
  const setup = (await readFile(setupFile, 'utf8')).trim();
  const publicPin = run(citizensBinary, ['opaque-public-key', setupFile], { cwd: citizensServer }).trim();
  if (!/^[A-Za-z0-9_-]+$/.test(setup)) throw Error('Local OPAQUE setup generation did not produce one key.');
  const authEnv = {
    DATABASE_URL: dsn('citizens_fixture'), LOTUS_CITIZENS_PRIVATE_SIGNUP: '1',
    LOTUS_CITIZENS_LISTEN: `127.0.0.1:${backendPort}`, LOTUS_CITIZENS_ORIGIN: site,
    LOTUS_CITIZENS_OUTBOX: outbox, LOTUS_CITIZENS_OPAQUE_SETUP: setup,
    LOTUS_CITIZENS_VASE_ASSERTION_SECRET: serviceSecret,
    LOTUS_CITIZENS_WALLET_ORIGIN: walletOrigin, LOTUS_CITIZENS_PASSKEY_RP_ID: 'localhost',
    LOTUS_CITIZENS_VASE_ROTATION_URL: `https://localhost:${backupPort}`,
    LOTUS_CITIZENS_VASE_ROTATION_TOKEN: rotationSecret, LOTUS_CITIZENS_VASE_ROTATION_CA: cert,
    LOTUS_CITIZENS_INTERNAL_TLS_CERT: cert, LOTUS_CITIZENS_INTERNAL_TLS_KEY: key,
    LOTUS_CITIZENS_INTERNAL_TLS_LISTEN: `127.0.0.1:${internalPort}`,
  };
  console.log('Fixture phase: starting local Citizens authority.');
  const citizens = launch('Citizens', citizensBinary, [], citizensServer, authEnv);
  await ready('Citizens', backendPort, citizens);
  await ready('Citizens introspection', internalPort, citizens);
  const backupEnv = {
    VASE_BACKUP_DB_STRING: dsn('vase_fixture'), VASE_ENABLE_BACKUPS: 'true', VASE_BACKUP_ONLY: 'true',
    PORT: String(backupPort), VASE_BACKUP_BIND_HOST: '127.0.0.1', VASE_ROTATION_SERVICE_TOKEN: rotationSecret,
    VASE_ACCOUNT_AUTH_INTROSPECT_URL: `https://localhost:${internalPort}/api/internal/vase-assertion/introspect`,
    VASE_ACCOUNT_AUTH_SERVICE_TOKEN: serviceSecret, VASE_ACCOUNT_AUTH_CA_FILE: cert,
    VASE_BACKUP_TLS_CERT_FILE: cert, VASE_BACKUP_TLS_KEY_FILE: key,
    // As deployed: the network-bound profile new backups use, beside the
    // chain-bound profile that keeps older backups readable.
    VASE_BACKUP_PROFILES_JSON: JSON.stringify([
      { ProfileID: 'lotus-testnet', ChainID: profile.signing_chain_id_hex, Genesis: '0'.repeat(64), Checkpoint: '0'.repeat(64) },
      { ProfileID: id, ChainID: profile.signing_chain_id_hex, Genesis: profile.genesis_rpc_hex, Checkpoint: checkpoint },
    ]),
  };
  run(migrateBinary, [], { cwd: vaseServer, env: { ...env, ...backupEnv, VASE_MIGRATE_BACKUPS_ONLY: 'true' } });
  console.log('Fixture phase: starting local Vase encrypted backup API.');
  const backups = launch('Vase backups', backupBinary, [], vaseServer, backupEnv);
  await ready('Vase backups', backupPort, backups);
  await readyHTTPS('Vase backups', backupPort, tlsOptions.cert);

  // Build and serve Citizens static application against the actual private Go
  // service. The local fixture edge exposes only public/auth/member paths.
  console.log('Fixture phase: generating Citizens application.');
  const buildEnv = { ...env, LOTUS_PUBLIC_BUILD: '1', LOTUS_PUBLIC_CITIZENS: '1', LOTUS_SHARED_ACCOUNT_AUTH: '1', LOTUS_OPAQUE_SERVER_KEYS: JSON.stringify({ [site]: publicPin }) };
  run('npm', ['run', 'generate'], { cwd: web, env: buildEnv });
  const publicRoot = await realpath(join(web, '.output/public'));
  await serveHTTPS(staticSite(publicRoot, backendPort, tlsOptions), sitePort);

  // Real account/backup services and wallet code; the node is an empty,
  // synthetic read fixture only. Never use this as production-chain proof.
  // A reviewed deployed-node gate uses its own qualified actual relay.
  if (process.env.VASE_TESTNET_COOKIE || process.env.VASE_NODE_RELAY_ORIGIN || process.env.VASE_RPC_PORT || process.env.VASE_CHRONIK_PORT) {
    throw Error('Unset inherited chain settings. This local fixture owns its hermetic synthetic node reads.');
  }
  const { rpcPort, chronikPort, cookiePath: nodeCookie, servers: nodeServers } =
    await startSyntheticWalletReads(profile, join(workspace, 'synthetic-node.cookie'));
  servers.push(...nodeServers);
  const walletEnv = {
    VITE_VASE_SHARED_ACCOUNT: '1', VITE_VASE_WALLET_ORIGIN: walletOrigin, VITE_LOTUS_ACCOUNT_REALMS: JSON.stringify({ [walletOrigin]: { serverPublicKey: publicPin, rpId: 'localhost' } }),
    VASE_SHARED_ACCOUNT_ENABLED: '1', VASE_ACCOUNT_ENV: 'local', VASE_ACCOUNT_LOCAL_QUALIFICATION: '1',
    VITE_VASE_HOSTED_TESTNET: '1', VITE_VASE_HOSTED_PAYMENTS: '1',
    VITE_VASE_TESTNET_REVIEW_PROFILE: id, VITE_VASE_TESTNET_REVIEW_CHECKPOINT: checkpoint,
    VASE_TESTNET_CHECKPOINT: checkpoint, VASE_TESTNET_COOKIE: nodeCookie, VASE_RPC_PORT: rpcPort, VASE_CHRONIK_PORT: chronikPort,
    VITE_VASE_LIVE_PORT: String(walletPort), VASE_BIND_HOST: '127.0.0.1',
    VASE_ACCOUNT_ORIGIN: walletOrigin, VASE_ACCOUNT_AUTH_ORIGIN: `https://localhost:${internalPort}`,
    VASE_ACCOUNT_UPSTREAM_HOST: new URL(walletOrigin).host, VASE_ACCOUNT_EDGE_SECRET: randomBytes(32).toString('base64url'),
    VASE_BACKUP_ORIGIN: `https://localhost:${backupPort}`, VASE_ACCOUNT_AUTH_CA_FILE: cert, VASE_BACKUP_CA_FILE: cert,
    VASE_ACCOUNT_TLS_CERT: cert, VASE_ACCOUNT_TLS_KEY: key,
  };
  console.log('Fixture phase: building qualified Vase application.');
  run('npm', ['run', 'build:live'], { cwd: wallet, env: { ...env, ...walletEnv } });
  console.log('Fixture phase: starting local Vase wallet gateway.');
  const walletServer = launch('Vase wallet', process.execPath, ['scripts/live-server.mjs'], wallet, walletEnv);
  await ready('Vase wallet', walletPort, walletServer);
  await readyHTTPS('Vase wallet', walletPort, tlsOptions.cert);
  console.log('Fixture phase: browser restore and account lifecycle.');
  const test = spawn(process.execPath, ['tests/shared-account-e2e.mjs'], { cwd: wallet,
    env: { ...env, LOTUS_E2E_CITIZENS_ORIGIN: site, LOTUS_E2E_WALLET_ORIGIN: walletOrigin,
      LOTUS_E2E_BACKUP_ORIGIN: `https://localhost:${backupPort}`, LOTUS_E2E_OUTBOX: outbox }, stdio: 'inherit' });
  children.push({ name: 'browser', child: test });
  const status = await new Promise((resolve, reject) => { test.on('exit', resolve); test.on('error', reject); });
  if (status !== 0) throw Error('Shared-account browser fixture failed.');
}
function terminate({ child }) {
  if (child.exitCode !== null || child.killed) return Promise.resolve();
  return new Promise(resolve => {
    child.once('exit', resolve);
    child.kill('SIGTERM');
    setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL'); resolve(); }, 5_000).unref();
  });
}
let cleanupPromise;
function cleanup() {
  return cleanupPromise ??= cleanupOnce();
}
async function cleanupOnce() {
  await Promise.all(children.reverse().map(terminate));
  await Promise.all(servers.reverse().map(server => new Promise(resolve => server.close(resolve))));
  if (startedPG) pg('pg_ctl', ['-D', join(workspace, 'pg'), '-m', 'fast', '-w', 'stop']);
  await rm(workspace, { recursive: true, force: true });
}
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, async () => {
  await cleanup(); process.exit(signal === 'SIGINT' ? 130 : 143);
});
let failed = false;
try { await main(); } catch (failure) { failed = true;
  const safe = failure instanceof Error && !failure.stdout && !failure.stderr ? failure.message : 'A fixture command failed.';
  console.error('Shared-account fixture failed: ' + safe + ' (no secret-bearing process output retained).');
}
finally { await cleanup(); }
if (failed) process.exitCode = 1;
