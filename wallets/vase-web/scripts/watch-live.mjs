// Compares wallet.lotus.net with a separate build of public main, once a
// minute. .github/workflows/wallet-watch.yml runs it; see
// ../README.md, "Watching the live site", for what it catches and what not.
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const host = 'wallet.lotus.net';
const pick = list => list[randomInt(list.length)];
const text = (letters, length) => Array.from({ length }, () => pick(letters)).join('');

// Every address that answers with the wallet page. A link is made up again
// for each check, in the form of a real one.
export const pages = {
  '/': null, '/live.html': null, '/send': null, '/auth': null, '/connect': null, '/connect/': null, '/pair': null, '/claim': null,
  '/send?to=…': () => `/send?to=xpi1p${text('qpzry9x8gf2tvdw0s3jn54khce6mua7l', 60)}${pick(['', `&amount=${randomInt(1, 5_000)}`])}`,
  '/pair?s=…': () => `/pair?v=1&s=${randomBytes(16).toString('hex')}`,
  '/auth?nonce=…': () => `/auth?v=1&action=login&origin=https%3A%2F%2F${text('abcdefghijklmnopqrstuvwxyz', 9)}.com&nonce=${randomBytes(16).toString('hex')}`,
  '/claim/…': () => `/claim/${randomBytes(8).toString('base64url')}`,
};
// What real browsers send, by the kind of request; capture-browser-headers.mjs records it.
const browsers = Object.values(JSON.parse(readFileSync(new URL('./browser-headers.json', import.meta.url), 'utf8')));
const kinds = { js: 'script', css: 'style', otf: 'font', png: 'image', webmanifest: 'manifest' };
// Set by the network on the way, or different on every server. Any other
// header has to be the one the build sends.
const ignoredHeaders = new Set(['accept-ranges', 'age', 'alt-svc', 'cache-control', 'cf-cache-status', 'cf-ray', 'connection',
  'content-encoding', 'content-length', 'date', 'etag', 'keep-alive', 'last-modified', 'nel', 'priority', 'report-to', 'server', 'server-timing',
  'transfer-encoding', 'vary', 'via']);
// The load balancer's: it keeps a visitor on one server, so that a page and its
// files come from one build. Any other cookie sets off the alarm.
const podCookie = /^GCLB=/;
const decoders = { gzip: zlib.createGunzip, deflate: zlib.createInflate, br: zlib.createBrotliDecompress, zstd: zlib.createZstdDecompress };
// Longest time a merged build may take to go live. 44 deploys took 10 to 101
// minutes, half of them under 15: the rest is the queue in TeamCity.
export const deployWindow = 105 * 60_000;
// How long the site or main may be unreadable, or main not build.
const troubleLimit = 10 * 60_000;

function browserHeaders(name) {
  let kind = name === '/sw.js' ? 'serviceworker' : kinds[name.split('.').at(-1)] ?? 'document';
  // The service worker fetches its own copy of the page and its parts.
  if ((name === '/' || !['document', 'serviceworker'].includes(kind)) && randomInt(2)) kind = 'empty';
  return pick(browsers.filter(browser => browser[kind]))[kind];
}

/**
 * Cloudflare keeps a copy for each address and `origin` header, and may go on
 * showing a good one here. In turn, a new query and a new origin get past it.
 */
function requestFor(name, turn) {
  const headers = browserHeaders(name);
  if (pages[name]) return [pages[name](), headers];
  if (name in pages) return [name, headers];
  if (turn === 0) return [`${name}?${randomBytes(6).toString('hex')}`, headers];
  if (turn === 5) return [name, [...headers.filter(([header]) => header !== 'origin'), ['origin', `chrome-extension://${text('abcdefghijklmnop', 32)}`]]];
  return [name, headers];
}

function get(origin, [path, headers]) {
  return new Promise((done, fail) => {
    const request = (origin.startsWith('https:') ? https : http).get(origin + path, {
      headers: ['host', host, ...headers.flat()], timeout: 20_000,
    }, response => {
      const hash = createHash('sha256');
      const decoder = decoders[response.headers['content-encoding']]?.();
      const body = decoder ? response.on('error', fail).pipe(decoder) : response;
      body.on('data', chunk => hash.update(chunk));
      body.on('error', fail);
      body.on('end', () => {
        const { statusCode } = response;
        if (statusCode >= 500 || statusCode === 403 || statusCode === 429) {
          fail(new Error(`answered ${statusCode}`));
          return;
        }
        const answered = Object.entries(response.headers)
          .filter(([name, value]) => !ignoredHeaders.has(name) && !(name === 'set-cookie' && value.every(cookie => podCookie.test(cookie))))
          .map(([name, value]) => `${name}: ${value}`).sort();
        done({ status: statusCode, sha256: hash.digest('hex'), headers: answered });
      });
    });
    request.on('timeout', () => request.destroy(new Error('timed out')));
    request.on('error', fail);
  }).catch(error => ({ unreadable: `${path}: ${error.message}` }));
}

/** What a site answers for each page and file. `round` counts the checks. */
export async function snapshot(origin, names, round = 1) {
  const answers = {};
  const queue = [...names].entries();
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (const [index, name] of queue) answers[name] = await get(origin, requestFor(name, (index + round) % 10));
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
  const names = Object.keys(served);
  const against = builds.map(({ files }) => names.map(name => difference(name, files[name], served[name])));
  const whole = against.findIndex(found => found.every(problem => !problem));
  if (whole >= 0) return { live: builds[whole].rev, problems: [] };
  // While a deploy replaces the servers one by one, both builds answer.
  const wrong = names.flatMap((name, index) => against.every(found => found[index]) ? [index] : []);
  return {
    live: null,
    problems: wrong.map(index => against[0]?.[index] ?? `${names[index]}: no build to compare with`),
    missing: wrong.every(index => served[names[index]].status === 404),
  };
}

/** Compares until `until`. `live` is the build an earlier watch saw last. */
export async function watch({ origin, history, build, now = Date.now, wait, until, live = null, seen = () => {}, report = console.log }) {
  const built = new Map();
  const failures = new Map();
  const started = new Set();
  let building = Promise.resolve();
  // One build at a time, while the checks go on.
  const start = rev => {
    if (started.has(rev)) return;
    started.add(rev);
    building = building.then(() => build(rev)).then(
      files => { built.set(rev, files); failures.delete(rev); },
      error => { started.delete(rev); failures.set(rev, error.message); });
  };
  let checked = false;
  let troubleSince = null;
  let round = 0;
  while (now() < until) {
    const begun = now();
    round += 1;
    let trouble;
    try {
      let allowed = allowedCommits(await history(), live, now());
      const builds = () => allowed.filter(rev => built.has(rev)).map(rev => ({ rev, files: built.get(rev) }));
      const look = () => snapshot(origin, new Set([...Object.keys(pages), ...builds().flatMap(({ files }) => Object.keys(files))]), round);
      start(allowed[0]);
      if (!builds().length) await building;
      let served = await look();
      let result = judge(served, builds());
      if (result.problems.length) {
        // The other builds are needed only now.
        allowed = allowedCommits(await history(), live, now());
        allowed.forEach(start);
        await building;
        result = judge(served, builds());
      }
      if (result.problems.length && result.missing) {
        await wait(30_000);
        served = await look();
        result = judge(served, builds());
      }
      const unbuilt = allowed.find(rev => !built.has(rev));
      const unreadable = Object.values(served).find(answer => answer.unreadable)?.unreadable;
      if (result.problems.length && unbuilt) {
        trouble = { message: `Could not build main at ${unbuilt}, so ${host} is not checked`, problems: [failures.get(unbuilt), ...result.problems] };
      } else if (result.problems.length) {
        return { ok: false, message: `${host} does not serve the build of main at ${allowed.join(' or ')}${live ? ` (last seen live: ${live})` : ''}`, problems: result.problems };
      } else if (unreadable) {
        trouble = { message: `${host} could not be read`, problems: [unreadable] };
      } else {
        checked = true;
        if (result.live && result.live !== live) {
          live = result.live;
          seen(live);
          report(`Live and unchanged: ${live}`);
        }
      }
    } catch (error) {
      trouble = { message: `${host} could not be checked`, problems: [error.message] };
    }
    troubleSince = trouble ? troubleSince ?? now() : null;
    if (trouble) {
      report([trouble.message, trouble.problems[0]].join('\n'));
      if (now() - troubleSince >= troubleLimit || (!checked && now() + 60_000 >= until)) return { ok: false, ...trouble };
    }
    await wait(Math.max(0, begun + 60_000 - now()));
  }
  return { ok: true };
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
node /watch/watch-live.mjs expected`;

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
    ...['watch-live.mjs', 'browser-headers.json'].flatMap(name => ['-v', `${fileURLToPath(new URL(name, import.meta.url))}:/watch/${name}:ro`]),
    image, 'bash', '-euo', 'pipefail', '-c', buildSteps], source.stdout);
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
      const answers = await snapshot('http://127.0.0.1:8080', [...Object.keys(pages), ...files]);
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
    const memory = process.env.WATCH_MEMORY;
    const result = await watch({
      origin: process.env.WATCH_ORIGIN ?? `https://${host}`, history: mainHistory, build: buildCommit,
      until: Date.now() + Number(process.env.WATCH_MINUTES) * 60_000,
      live: memory && existsSync(memory) ? readFileSync(memory, 'utf8') : null,
      seen: rev => { if (memory) writeFileSync(memory, rev); },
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
