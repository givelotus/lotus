// Compares wallet.lotus.net with a separate build of public main, once a
// minute. .github/workflows/wallet-watch.yml runs it; see
// ../README.md, "Watching the live site", for what it catches and what not.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const host = 'wallet.lotus.net';
const ownFiles = ['watch-live.mjs', 'browser-headers.json'];
const pick = list => list[randomInt(list.length)];
const text = (letters, length) => Array.from({ length }, () => pick(letters)).join('');

// Every address that answers with the wallet page. A link is made up again
// for each check, in the form of a real one.
export const pages = {
  '/': null, '/live.html': null, '/send': null, '/auth': null, '/connect': null, '/connect/': null, '/pair': null, '/claim': null,
  '/send?to=…': () => `/send?to=xpi1p${text('qpzry9x8gf2tvdw0s3jn54khce6mua7l', 60)}${pick(['', `&amount=${randomInt(1, 5_000)}`])}`,
  '/pair?s=…': () => `/pair?v=1&s=${randomBytes(16).toString('hex')}`,
  '/auth?nonce=…': () => `/auth?v=1&action=login&origin=https%3A%2F%2F${text('abcdefghijklmnopqrstuvwxyz', 9)}.com&nonce=${randomBytes(16).toString('hex')}`,
  '/?utm_source=…': () => `/?utm_source=${text('abcdefghijklmnopqrstuvwxyz', 7)}`,
  '/connect?origin=…': () => `/connect?v=1&origin=https%3A%2F%2F${text('abcdefghijklmnopqrstuvwxyz', 9)}.com&nonce=${randomBytes(16).toString('hex')}`,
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
// files come from one build. Any other cookie, form or second one sets off the
// alarm.
const podCookie = /^GCLB="[0-9a-f]{16}"; Max-Age=600; Path=\/; HttpOnly$/;
// What Cloudflare adds since 2026-12-31, and the owner keeps. A header that lets
// browsers fetch a page early. On about one page visit in thirty, two headers
// that have the browser report the page's scripts to Cloudflare and block
// nothing; the CSP that does block is compared with the build's like before.
const cloudflareHeaders = [
  /^speculation-rules: "\/cdn-cgi\/speculation"$/,
  /^content-security-policy-report-only: script-src 'unsafe-inline' 'unsafe-eval'; connect-src 'none'; report-uri https:\/\/csp-reporting\.cloudflare\.com\/cdn-cgi\/script_monitor\/report\?m=[\w.-]+; report-to cf-csp-endpoint$/,
  /^reporting-endpoints: cf-csp-endpoint="https:\/\/csp-reporting\.cloudflare\.com\/cdn-cgi\/script_monitor\/report\?m=[\w.-]+"$/,
];
// On page visits also one analytics script just before </body>, which the page's
// CSP blocks. A new release of it changes only its path, hash and version.
const analyticsScript = new RegExp([
  /<script type="module" src="https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js\/v[0-9a-f]{32}\d{13}"/,
  / integrity="sha512-[A-Za-z0-9+/]{86}=="/,
  / data-cf-beacon='{"version":"\d{4}\.\d{1,2}\.\d{1,2}","token":"7d4e2b951f1a4208bbfe76bd30d3e1f8","spa":2}'/,
  / crossorigin="anonymous"><\/script>\n(?=<\/body>\n<\/html>\n$)/,
].map(({ source }) => source).join(''));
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
  // People type a page's address, follow a link on another site, or reload.
  // The wallet's server refuses links from other sites to anything else.
  if (kind === 'document' && name in pages) kind = pick(['document', 'link', 'reload']);
  const headers = pick(browsers.filter(browser => browser[kind]))[kind];
  if (kind !== 'link') return headers;
  const from = pick(['https://lotus.net/', `https://${text('abcdefghijklmnopqrstuvwxyz', 9)}.com/`, null]);
  return headers.flatMap(([header, value]) => {
    if (header === 'referer') return from ? [[header, from]] : [];
    return [[header, header === 'sec-fetch-site' && from === 'https://lotus.net/' ? 'same-site' : value]];
  });
}

/**
 * Cloudflare keeps a copy for each address and `origin` header, and may go on
 * showing a good one here. In turn, a new query and a new origin get past it.
 * Both happen once with the load balancer's cookie and once without.
 * `copy` is the answer that a returning browser has kept.
 */
function requestFor(name, turn, copy, cookies) {
  let headers = browserHeaders(name);
  const withCookie = [0, 5].includes(turn) || (![2, 8].includes(turn) && randomInt(2));
  if (cookies.length && withCookie) headers = [...headers, ['cookie', pick(cookies)]];
  if (pages[name]) return [pages[name](), headers];
  if (name in pages) return [name, headers];
  if (turn === 0 || turn === 2) return [`${name}?${randomBytes(6).toString('hex')}`, headers];
  if (turn === 5 || turn === 8) return [name, [...headers.filter(([header]) => header !== 'origin'), ['origin', `chrome-extension://${text('abcdefghijklmnop', 32)}`]]];
  return copy?.validators.length && turn % 2 ? [name, [...headers, ...copy.validators], copy] : [name, headers];
}

function get(origin, [path, headers, copy]) {
  return new Promise((done, fail) => {
    const request = (origin.startsWith('https:') ? https : http).get(origin + path, {
      headers: ['host', host, ...headers.flat()], timeout: 20_000,
    }, response => {
      const chunks = [];
      const decoder = decoders[response.headers['content-encoding']]?.();
      const body = decoder ? response.on('error', fail).pipe(decoder) : response;
      body.on('data', chunk => chunks.push(chunk));
      body.on('error', fail);
      body.on('end', () => {
        const { statusCode } = response;
        if (statusCode >= 500 || statusCode === 403 || statusCode === 429) {
          fail(new Error(`answered ${statusCode}`));
          return;
        }
        let content = Buffer.concat(chunks);
        if (response.headers['content-type']?.startsWith('text/html')) {
          content = Buffer.from(content.toString('latin1').replace(analyticsScript, ''), 'latin1');
        }
        const sha256 = createHash('sha256').update(content).digest('hex');
        const [setCookie, ...others] = response.headers['set-cookie'] ?? [];
        const fromBalancer = !others.length && podCookie.test(setCookie);
        const answered = Object.entries(response.headers)
          .filter(([name]) => !ignoredHeaders.has(name) && !(name === 'set-cookie' && fromBalancer))
          .map(([name, value]) => `${name}: ${value}`).filter(line => !cloudflareHeaders.some(form => form.test(line))).sort();
        const cookie = fromBalancer ? setCookie.split(';')[0] : headers.find(([name]) => name === 'cookie')?.[1];
        if (statusCode === 304 && copy) {
          // The browser shows its copy, with any header that this answer adds.
          done({ ...copy, cookie, headers: [...new Set([...copy.headers, ...answered])] });
          return;
        }
        const { etag, 'last-modified': modified } = response.headers;
        const validators = [['if-none-match', etag], ['if-modified-since', modified]].filter(([, value]) => value);
        done({ status: statusCode, sha256, headers: answered, validators, cookie });
      });
    });
    request.on('timeout', () => request.destroy(new Error('timed out')));
    request.on('error', fail);
  }).catch(error => ({ unreadable: `${path}: ${error.message}` }));
}

/**
 * What a site answers for each page and file. `round` counts the checks, and
 * `copies` are the answers of an earlier one.
 */
export async function snapshot(origin, names, round = 1, copies = {}) {
  const answers = {};
  // A visitor sends back the cookie of an earlier answer.
  const cookies = Object.values(copies).flatMap(({ cookie }) => cookie ?? []);
  const queue = [...names].entries();
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (const [index, name] of queue) answers[name] = await get(origin, requestFor(name, (index + round) % 10, copies[name], cookies));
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

/**
 * Compares until `until`, or until this script is `outdated`. `live` is the
 * build an earlier watch saw last.
 */
export async function watch({ origin, history, build, now = Date.now, wait, until, outdated = () => false, live = null, seen = () => {}, report = console.log }) {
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
  let copies = {};
  while (now() < until) {
    const begun = now();
    round += 1;
    let trouble;
    try {
      let allowed = allowedCommits(await history(), live, now());
      if (outdated()) return { ok: true, outdated: true };
      const builds = () => allowed.filter(rev => built.has(rev)).map(rev => ({ rev, files: built.get(rev) }));
      const look = () => snapshot(origin, new Set([...Object.keys(pages), ...builds().flatMap(({ files }) => Object.keys(files))]), round, copies);
      start(allowed[0]);
      if (!builds().length) await building;
      let served = await look();
      let result = judge(served, builds());
      if (result.problems.length) {
        // The other builds are needed only now.
        allowed = allowedCommits(await history(), live, now());
        if (outdated()) return { ok: true, outdated: true };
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
        copies = served;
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

// The image of the release build. Each commit is built and served by its own
// watch-live-site.sh, so that a change to it can't trip the watch. That runs
// apart from the watcher and hands back checksums.
const image = 'node:24.22.3-bookworm@sha256:49f7adaf9f1574bc45c20ea317139b39a59d7e758d0e93745e112fd85cb42623';
const buildSteps = `
mkdir /tmp/lotus && tar -C /tmp/lotus -xf -
cd /tmp/lotus
site=wallets/vase-web/scripts/watch-live-site.sh
[ -f $site ] || site=/watch/watch-live-site.sh
bash $site
cd wallets/vase-web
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
    ...[...ownFiles, 'watch-live-site.sh'].flatMap(name => ['-v', `${fileURLToPath(new URL(name, import.meta.url))}:/watch/${name}:ro`]),
    image, 'bash', '-euo', 'pipefail', '-c', buildSteps], source.stdout);
  return JSON.parse(output.trim().split('\n').at(-1));
}

/** In the build container: print what the wallet's own server answers. */
async function printExpected() {
  const files = (await readdir('dist-live', { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile()).map(entry => `${entry.parentPath}/${entry.name}`.slice('dist-live'.length));
  for (let attempt = 0; ; attempt += 1) {
    const answers = await snapshot('http://127.0.0.1:8080', [...Object.keys(pages), ...files]);
    const failed = Object.values(answers).find(answer => answer.unreadable)?.unreadable
      ?? (answers['/'].status !== 200 && 'The wallet page is missing.');
    if (!failed) {
      console.log(JSON.stringify(answers));
      return;
    }
    if (attempt === 30) throw new Error(failed);
    await new Promise(done => { setTimeout(done, 1_000); });
  }
}

function mainHistory() {
  execFileSync('git', ['fetch', '-q', 'origin', 'main'], { timeout: 60_000 });
  return execFileSync('git', ['log', '--first-parent', '-100', '--format=%H %ct', 'FETCH_HEAD'], { encoding: 'utf8' })
    .trim().split('\n').map(line => ({ rev: line.slice(0, 40), time: Number(line.slice(41)) * 1_000 }));
}

/** Whether main has another version of this script than the one that runs. */
function mainHasNewScript() {
  const files = ownFiles.map(name => fileURLToPath(new URL(name, import.meta.url)));
  return spawnSync('git', ['diff', '--quiet', 'HEAD', 'FETCH_HEAD', '--', ...files]).status === 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'expected') {
    await printExpected();
  } else {
    const memory = process.env.WATCH_MEMORY;
    const result = process.env.TEST_ALARM === 'true' ? {
      ok: false, message: `TEST ALARM: nothing is wrong with ${host}`, problems: ['A real alarm names here each file that differs, its expected and served checksum, and the commit.'],
    } : await watch({
      origin: process.env.WATCH_ORIGIN ?? `https://${host}`, history: mainHistory, build: buildCommit, outdated: mainHasNewScript,
      until: Number(process.env.WATCH_UNTIL) * 1_000,
      live: memory && existsSync(memory) ? readFileSync(memory, 'utf8') : null,
      seen: rev => { if (memory) writeFileSync(memory, rev); },
      wait: ms => new Promise(done => { setTimeout(done, ms); }),
    });
    // The workflow then goes on with the new script.
    if (result.outdated) process.exitCode = 75;
    if (!result.ok) {
      const text = [result.message, ...result.problems].join('\n');
      console.log(`::error title=wallet.lotus.net::${text.slice(0, 4_000).replaceAll('%', '%25').replaceAll('\n', '%0A')}`);
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`\n${text}\n\`\`\`\n`);
      process.exitCode = 1;
    }
  }
}
