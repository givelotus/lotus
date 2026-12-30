// Compares wallet.lotus.net with a separate build of public main, once a
// minute. .github/workflows/wallet-watch.yml runs it; see
// ../README.md, "Watching the live site", for what it catches and what not.
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { fileURLToPath } from 'node:url';

const host = 'wallet.lotus.net';
// Every address that answers with the wallet page.
const pages = ['/', '/live.html', '/send', '/auth', '/connect', '/connect/', '/pair', '/claim', '/claim/wallet-watch'];
// Set by the network on the way, or different on every server. Any other
// header has to be the one the build sends.
const ignoredHeaders = new Set(['accept-ranges', 'age', 'alt-svc', 'cache-control', 'cf-cache-status', 'cf-ray', 'connection',
  'content-encoding', 'content-length', 'date', 'etag', 'keep-alive', 'last-modified', 'nel', 'priority', 'report-to', 'server', 'server-timing',
  'transfer-encoding', 'vary', 'via']);
// Longest time a merged build may take to go live. The last 31 took 9 to 84 minutes.
export const deployWindow = 2 * 60 * 60_000;
const unreadableLimit = 10 * 60_000;

function get(origin, path) {
  return new Promise((done, fail) => {
    const request = (origin.startsWith('https:') ? https : http).get(origin + path, {
      headers: { host, 'user-agent': 'Mozilla/5.0', 'accept-encoding': 'identity' }, timeout: 20_000,
    }, response => {
      const hash = createHash('sha256');
      response.on('data', chunk => hash.update(chunk));
      response.on('error', fail);
      response.on('end', () => {
        const { statusCode } = response;
        if (statusCode >= 500 || statusCode === 403 || statusCode === 429) {
          fail(new Error(`answered ${statusCode}`));
          return;
        }
        const headers = Object.entries(response.headers).filter(([name]) => !ignoredHeaders.has(name))
          .map(([name, value]) => `${name}: ${value}`).sort();
        done({ status: statusCode, sha256: hash.digest('hex'), headers });
      });
    });
    request.on('timeout', () => request.destroy(new Error('timed out')));
    request.on('error', fail);
  }).catch(error => ({ unreadable: `${path}: ${error.message}` }));
}

/**
 * What a site answers for each path. The network keeps copies of the scripts
 * for hours. `round` counts the checks: in each, one path in ten has a query
 * nobody used before, which only the wallet's own server can answer.
 */
export async function snapshot(origin, paths, round = null) {
  const answers = {};
  const queue = [...paths].map((path, index) => [path,
    round !== null && (index + round) % 10 === 0 ? `?${randomBytes(6).toString('hex')}` : '']);
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let next; (next = queue.shift());) answers[next[0]] = await get(origin, next.join(''));
  }));
  return answers;
}

function difference(path, expected, served) {
  if (served.unreadable) return null;
  if (!expected) return served.status === 404 ? null : `${path}: not in the build, served sha256 ${served.sha256}`;
  if (served.status !== expected.status) return `${path}: expected status ${expected.status} sha256 ${expected.sha256}, served status ${served.status} sha256 ${served.sha256}`;
  if (served.sha256 !== expected.sha256) return `${path}: expected sha256 ${expected.sha256}, served sha256 ${served.sha256}`;
  const missing = expected.headers.filter(line => !served.headers.includes(line));
  const added = served.headers.filter(line => !expected.headers.includes(line));
  return missing.length || added.length
    ? `${path}: header expected [${missing.join(' | ')}], served [${added.join(' | ')}]` : null;
}

/**
 * The commits whose build may be live, newest first: the tip of main, and one
 * it replaced less than deployWindow ago, but never one older than a build
 * already seen live. `history` is main, newest first, as { rev, time }.
 */
export function allowedCommits(history, live, now) {
  const allowed = [];
  for (const [index, { rev }] of history.entries()) {
    if (index > 0 && now - history[index - 1].time > deployWindow) break;
    allowed.push(rev);
    if (rev === live) break;
  }
  return allowed;
}

/** Which of the builds [{ rev, files }] is served; what is wrong if none is. */
export function judge(served, builds) {
  const against = builds.map(({ files }) => Object.keys(served).map(path => difference(path, files[path], served[path])));
  const whole = against.findIndex(found => found.every(problem => !problem));
  if (whole >= 0) return { live: builds[whole].rev, problems: [] };
  // While a deploy replaces the servers one by one, both builds answer.
  const problems = (against[0] ?? []).filter((_, path) => against.every(found => found[path]));
  return { live: null, problems: builds.length ? problems : ['no build to compare with'] };
}

export async function watch({ origin, history, build, now = Date.now, wait, until, report = console.log }) {
  const built = new Map();
  let building = Promise.resolve();
  const started = new Set();
  // One build at a time, while the checks go on.
  const start = rev => {
    if (started.has(rev)) return;
    started.add(rev);
    building = building.then(() => build(rev)).then(
      files => { built.set(rev, files); },
      error => { started.delete(rev); report(`Could not build ${rev}: ${error.message}`); });
  };
  const failed = reason => ({ ok: false, message: `${host} could not be checked`, problems: [reason] });
  const opened = now();
  let live = null;
  let readable = null;
  let unreadable;
  let round = 0;
  while (now() < until) {
    const begun = now();
    round += 1;
    try {
      let allowed = allowedCommits(await history(), live, now());
      start(allowed[0]);
      let result;
      if (!built.size) await building;
      for (const complete of [false, true]) {
        // The other builds are needed only when the ones at hand do not match.
        if (complete) {
          allowed = allowedCommits(await history(), live, now());
          allowed.forEach(start);
          await building;
        }
        const builds = allowed.filter(rev => built.has(rev)).map(rev => ({ rev, files: built.get(rev) }));
        const paths = new Set(builds.flatMap(({ files }) => Object.keys(files)));
        const served = await snapshot(origin, paths, round);
        unreadable = Object.values(served).find(answer => answer.unreadable)?.unreadable;
        result = judge(served, builds);
        if (!result.problems.length) break;
      }
      if (result.problems.length) {
        return { ok: false, message: `${host} does not serve the build of main at ${allowed[0]}`
          + (allowed.length > 1 ? ` or of ${allowed.slice(1).join(', ')}` : '')
          + (live ? ` (last seen live: ${live})` : ''), problems: result.problems };
      }
      if (!unreadable) {
        readable = now();
        if (result.live && result.live !== live) report(`Live and unchanged: ${result.live}`);
        live = result.live ?? live;
      }
    } catch (error) {
      unreadable = error.message;
    }
    if (unreadable) {
      report(`Not readable: ${unreadable}`);
      if (now() - (readable ?? opened) >= unreadableLimit) return failed(unreadable);
    }
    await wait(Math.max(0, begun + 60_000 - now()));
  }
  return readable === null ? failed(unreadable) : { ok: true };
}

// The same image, steps and public settings as the release build. It runs
// apart from the watcher: it is given the source and hands back checksums.
const image = 'node:24.22.3-bookworm@sha256:49f7adaf9f1574bc45c20ea317139b39a59d7e758d0e93745e112fd85cb42623';
const settings = {
  CI: 'true', HOME: '/tmp',
  VITE_LOTUS_ACCOUNT_REALMS: '{"https://localhost:18443":{"rpId":"localhost","serverPublicKey":"-lGxhgIK9AiD3vDSb12lFN_2HRocr906gENuW00wlGo"},"https://wallet.lotus.net":{"rpId":"lotus.net","serverPublicKey":"XPBYd72PEdnd2dWwfr7SprCpQAx6i4XGNyN6jCJe_yg"}}',
  VITE_VASE_HOSTED_TESTNET: '1', VITE_VASE_HOSTED_PAYMENTS: '1', VITE_VASE_SHARED_ACCOUNT: '1', VITE_VASE_ENABLE_MINING: '1',
};
const buildSteps = `
mkdir /tmp/lotus && tar -C /tmp/lotus -xf -
cd /tmp/lotus
for pkg in web/lotus-ui tools/lotus-compiler sdk/typescript/{nakamoto,chronik-client,wallet-core,lotus-wallet,recovery-code,sync-pairing,passkey-envelope,passwords,open-handle,browser-connect}; do
  (cd $pkg && npm ci --ignore-scripts --no-audit --no-fund && npm run build --if-present)
done
cd wallets/vase-web
npm ci --include=dev --ignore-scripts --no-audit --no-fund
export VITE_VASE_TESTNET_REVIEW_PROFILE="$(node -p 'require("/tmp/lotus/docs/lotus/network-profiles/v1.json").active_profiles.testnet')"
npm run build:live
node /watch-live.mjs expected`;

function run(command, args, input) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { stdio: [input, 'pipe', 'pipe'], timeout: 20 * 60_000 });
    let output = '';
    let log = '';
    child.stdout.on('data', data => { output += data; });
    child.stderr.on('data', data => { log += data; });
    child.on('error', fail);
    child.on('close', (code, signal) => code !== 0 ? fail(new Error(`${command} ended with ${code ?? signal}\n${(output + log).slice(-2_000)}`)) : done(output));
  });
}

async function buildCommit(rev) {
  const source = spawn('git', ['archive', rev, '--', '.', ':!daemon'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const output = await run('docker', ['run', '--rm', '-i', '--init',
    ...Object.entries(settings).flatMap(([name, value]) => ['-e', `${name}=${value}`]),
    '-v', `${fileURLToPath(import.meta.url)}:/watch-live.mjs:ro`, image, 'bash', '-euo', 'pipefail', '-c', buildSteps], source.stdout);
  return JSON.parse(output.trim().split('\n').at(-1));
}

/** In the build container: start the wallet's own server and print its answers. */
async function printExpected() {
  const files = (await readdir('dist-live', { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile()).map(entry => `${entry.parentPath}/${entry.name}`.slice('dist-live'.length));
  // The deployment's public settings. Its private addresses and secret change
  // nothing in these answers, so made-up ones stand in for them.
  const madeUp = '1'.repeat(64);
  const server = spawn('node', ['scripts/live-server.mjs'], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env,
    VASE_BIND_HOST: '0.0.0.0', VITE_VASE_LIVE_PORT: '8080', VASE_NETWORKS: 'testnet,mainnet',
    VASE_CHRONIK_ORIGIN: 'http://127.0.0.1:9', VASE_MAINNET_CHRONIK_ORIGIN: 'http://127.0.0.1:9',
    VASE_TESTNET_CHECKPOINT: madeUp, VASE_GENESIS_RPC: madeUp, VASE_GENESIS_CHRONIK: madeUp, VASE_INDEX_PROFILE: madeUp,
    VASE_SHARED_ACCOUNT_ENABLED: '1', VASE_ACCOUNT_ENV: 'prod', VASE_ACCOUNT_GATEWAY_IP: '127.0.0.1',
    VASE_ACCOUNT_AUTH_ORIGIN: 'https://citizens-account-private.lotus-staging.svc.cluster.local:8443',
    VASE_BACKUP_ORIGIN: 'https://vase-backup.lotus-staging.svc.cluster.local:8080',
    VASE_ACCOUNT_EDGE_SECRET: 'A'.repeat(43), VASE_ACCOUNT_UPSTREAM_HOST: 'account.invalid',
    VASE_ACCOUNT_AUTH_CA_FILE: '/etc/ssl/certs/ca-certificates.crt', VASE_BACKUP_CA_FILE: '/etc/ssl/certs/ca-certificates.crt' } });
  for (let attempt = 0; ; attempt += 1) {
    try {
      const answers = await snapshot('http://127.0.0.1:8080', [...pages, ...files]);
      const failed = Object.values(answers).find(answer => answer.unreadable);
      if (failed || answers['/'].status !== 200) throw new Error(failed?.unreadable ?? 'The wallet page is missing.');
      console.log(JSON.stringify(answers));
      break;
    } catch (error) {
      if (attempt === 30 || server.exitCode !== null) throw error;
      await new Promise(done => { setTimeout(done, 1_000); });
    }
  }
  server.kill('SIGKILL');
}

function mainHistory() {
  execFileSync('git', ['fetch', '-q', 'origin', 'main'], { timeout: 60_000 });
  return execFileSync('git', ['log', '--first-parent', '-100', '--format=%H %ct', 'FETCH_HEAD'], { encoding: 'utf8' })
    .trim().split('\n').map(line => ({ rev: line.slice(0, 40), time: Number(line.slice(41)) * 1_000 }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'expected') {
    await printExpected();
  } else {
    const result = await watch({
      origin: process.env.WATCH_ORIGIN ?? `https://${host}`, history: mainHistory, build: buildCommit,
      until: Date.now() + Number(process.env.WATCH_MINUTES) * 60_000,
      wait: ms => new Promise(done => { setTimeout(done, ms); }),
    });
    if (!result.ok) {
      const text = [result.message, ...result.problems].join('\n');
      console.log(`::error title=wallet.lotus.net::${text.slice(0, 4_000).replaceAll('%', '%25').replaceAll('\n', '%0A')}`);
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`\n${text}\n\`\`\`\n`);
      process.exitCode = 1;
    }
  }
}
