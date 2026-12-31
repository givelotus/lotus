import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { allowedCommits, deployWindow, pages, snapshot, watch } from '../scripts/watch-live.mjs';

const minute = 60_000;
const workflow = readFileSync(new URL('../../../.github/workflows/wallet-watch.yml', import.meta.url), 'utf8');
const csp = "default-src 'none'; script-src 'self'";

function site(version) {
  const page = `<html>\n  <head><script src="/assets/${version}.js"></script></head>\n  <body>\n    Vase\n  </body>\n</html>\n`;
  return { '/': page, '/index.html': page, '/sw.js': `shell ${version}`, [`/assets/${version}.js`]: `wallet ${version}` };
}

// Serves `current.files`, and answers like the wallet's own server otherwise.
async function serve(t, current) {
  const server = http.createServer((request, response) => {
    const files = typeof current.files === 'function' ? current.files() : current.files;
    const path = request.url.split('?')[0];
    const page = path === '/live.html' || !/[.]/.test(path);
    const body = current.answer?.(request) ?? files[page ? '/' : path];
    if (current.etag && request.headers['if-none-match'] === current.etag && !current.answer?.(request)) {
      response.writeHead(304, { 'content-security-policy': csp, etag: current.etag, ...current.headers304 });
      response.end();
      return;
    }
    const refused = /-site$/.test(request.headers['sec-fetch-site']) && path !== '/live.html' && /[.]/.test(path);
    response.writeHead(current.status ?? (refused ? 403 : path === current.failing ? 500 : body === undefined ? 404 : 200), { 'content-type': page || path.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/plain',
      'content-security-policy': current.csp ?? csp, ...(current.etag && { etag: current.etag }), ...current.headers });
    response.end(body ?? '');
  });
  await new Promise(done => { server.listen(0, '127.0.0.1', done); });
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

/** Watches for `minutes` on a clock of its own; `during(minute)` changes the site or main. */
async function run(t, { current, history, minutes = 5, during = () => {}, live, outdated }) {
  const origin = await serve(t, current);
  const versions = { ...current.versions };
  const reference = { files: {} };
  const referenceOrigin = await serve(t, reference);
  let clock = 1_000 * minute;
  const begun = clock;
  const result = await watch({
    origin, live, outdated, until: begun + minutes * minute, now: () => clock, report: () => {},
    history: () => history(clock - begun).map(([rev, landed]) => ({ rev, time: begun + landed * minute })),
    build: async rev => {
      if (!versions[rev] || current.failingBuilds?.pop()) throw new Error('npm is away');
      reference.files = versions[rev];
      return snapshot(referenceOrigin, new Set([...Object.keys(pages), ...Object.keys(versions[rev])]));
    },
    wait: async ms => { clock += ms; during((clock - begun) / minute); },
  });
  return { ...result, minutes: (clock - begun) / minute };
}

const versions = { a: site('a'), b: site('b'), c: site('c') };
const onlyB = () => [['b', -500], ['a', -900]];

test('an unchanged site passes', async t => {
  assert.equal((await run(t, { current: { files: versions.b, versions }, history: onlyB })).ok, true);
});

for (const [what, change, expected] of [
  ['one changed byte in a script', current => { current.files = { ...versions.b, '/assets/b.js': 'wallet B' }; }, /^\/assets\/b\.js: expected sha256 [0-9a-f]{64}, served sha256 [0-9a-f]{64}$/],
  ['an extra script tag', current => { current.files = { ...versions.b, '/': versions.b['/'] + '<script src="/x.js"></script>' }; }, /^\/: expected sha256/],
  ['a removed file', current => { current.files = { ...versions.b, '/sw.js': undefined }; }, /^\/sw\.js: expected status 200 .* served status 404/],
  ['a changed Content-Security-Policy', current => { current.csp = csp + " https://x.example"; }, /content-security-policy: default-src 'none'; script-src 'self' https:\/\/x\.example/],
  ['an added header', current => { current.headers = { refresh: '0; url=https://x.example' }; }, /served \[refresh: 0/],
]) {
  test(`${what} raises the alarm within a minute`, async t => {
    const current = { files: versions.b, versions };
    const result = await run(t, { current, history: onlyB, during: at => { if (at === 2) change(current); } });
    assert.equal(result.ok, false);
    assert.equal(Math.floor(result.minutes), 2);
    assert.match(result.message, /build of main at b/);
    assert.ok(result.problems.some(problem => expected.test(problem)), result.problems.join('\n'));
  });
}

test('the load balancer may set its cookie once and in its own form, nobody else', async t => {
  const watched = cookies => run(t, { current: { files: versions.b, versions, headers: { 'set-cookie': cookies } }, history: onlyB });
  assert.equal((await watched([pod])).ok, true);
  for (const cookies of [
    ['id=1'], [pod, 'id=1'], [pod, pod.replace('4fd2', '4fd3')],
    [`${pod}; Domain=lotus.net`], [pod.replace('600', '6000')], [pod.replace('; HttpOnly', '')], [pod.replace('4fd2', 'user')],
  ]) assert.equal((await watched(cookies)).ok, false, cookies.join());
});

// As served on 2026-12-31. The second is a later release of the same script.
const analytics = `<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js/vce701823e78c4301a35b7e07294d87301792088814092" integrity="sha512-UKNk8GbxkABxKcXYuLkO16EleLGUkcvJWtpSNmExE0Too3ZaFAxTscNWEc1OdAv5/BikHawapSCaiD2XCmp+Bw==" data-cf-beacon='{"version":"2024.11.0","token":"7d4e2b951f1a4208bbfe76bd30d3e1f8","spa":2}' crossorigin="anonymous"></script>\n`;
const laterAnalytics = analytics.replace('vce70', 'v0123').replace('sha512-UKNk', 'sha512-AAAA').replace('2024.11.0', '2027.1.0');
const speculation = { 'speculation-rules': '"/cdn-cgi/speculation"' };
const monitor = 'https://csp-reporting.cloudflare.com/cdn-cgi/script_monitor/report?m=3HYs5FfHlA.DOk9Jecwv3-1798754267.2765646-1.0.1.1-Yefdwfy1w7_VIJow0';
const reportOnly = `script-src 'unsafe-inline' 'unsafe-eval'; connect-src 'none'; report-uri ${monitor}; report-to cf-csp-endpoint`;
const monitored = { 'content-security-policy-report-only': reportOnly, 'reporting-endpoints': `cf-csp-endpoint="${monitor}"` };
const beforeBodyEnd = added => ({ ...versions.b, '/': versions.b['/'].replace('</body>', `${added}</body>`) });

test("Cloudflare's analytics script and headers pass, for all visitors or some", async t => {
  for (const added of [analytics, laterAnalytics]) {
    assert.equal((await run(t, { current: { files: beforeBodyEnd(added), versions, headers: speculation }, history: onlyB })).ok, true);
  }
  assert.equal((await run(t, { current: { files: beforeBodyEnd(analytics), versions, headers: { ...speculation, ...monitored } }, history: onlyB })).ok, true);
  const answer = ({ url, headers }) => url === '/' && headers['sec-fetch-dest'] === 'document' ? beforeBodyEnd(analytics)['/'] : undefined;
  assert.equal((await run(t, { current: { files: versions.b, versions, answer }, history: onlyB, minutes: 30 })).ok, true);
});

for (const [what, change] of [
  ['a second analytics script', { files: beforeBodyEnd(analytics + analytics) }],
  ['another script next to it', { files: beforeBodyEnd(`${analytics}<script src="/x.js"></script>\n`) }],
  ['the script from another host', { files: beforeBodyEnd(analytics.replace('static.cloudflareinsights.com', 'static.cloudflareinsights.com.x.example')) }],
  ['another file of that host', { files: beforeBodyEnd(analytics.replace('beacon.min.js/', 'x.js/')) }],
  ['an inline body in it', { files: beforeBodyEnd(analytics.replace('></script>', '>alert(1)</script>')) }],
  ['another attribute in it', { files: beforeBodyEnd(analytics.replace(' crossorigin', ' onload="alert(1)" crossorigin')) }],
  ['no hash in it', { files: beforeBodyEnd(analytics.replace(/ integrity="[^"]+"/, '')) }],
  ['another account in it', { files: beforeBodyEnd(analytics.replace('7d4e', '7d4f')) }],
  ['another setting in it', { files: beforeBodyEnd(analytics.replace('"spa":2', '"spa":2,"x":1')) }],
  ['the script in another place', { files: { ...versions.b, '/': versions.b['/'].replace('</head>', `${analytics}</head>`) } }],
  ['the script in a file that is no page', { files: { ...versions.b, '/sw.js': `${versions.b['/sw.js']}${analytics}</body>\n</html>\n` } }],
  ['a changed page beside it', { files: { ...versions.b, '/': beforeBodyEnd(analytics)['/'].replace('Vase', 'Vose') } }],
  ['a Content-Security-Policy that lets the script run', { files: beforeBodyEnd(analytics), csp: `${csp} https://static.cloudflareinsights.com` }],
  ['a report-only policy with another address', { files: versions.b, headers: { ...monitored, 'content-security-policy-report-only': reportOnly.replace('csp-reporting.cloudflare.com', 'x.example') } }],
  ['a report-only policy with another rule', { files: versions.b, headers: { ...monitored, 'content-security-policy-report-only': `img-src *; ${reportOnly}` } }],
  ['a second report-only policy', { files: versions.b, headers: { ...monitored, 'content-security-policy-report-only': [reportOnly, reportOnly] } }],
  ['another address for reports', { files: versions.b, headers: { ...monitored, 'reporting-endpoints': `${monitored['reporting-endpoints']}, x="https://x.example"` } }],
  ["Cloudflare's report-only policy as the real one", { files: versions.b, headers: monitored, csp: reportOnly }],
  ['a missing Content-Security-Policy beside the report-only one', { files: versions.b, headers: monitored, csp: '' }],
  ['other speculation rules', { files: versions.b, headers: { 'speculation-rules': '"/x"' } }],
  ['added speculation rules', { files: versions.b, headers: { 'speculation-rules': '"/cdn-cgi/speculation", "/x"' } }],
]) {
  test(`${what} raises the alarm`, async t => {
    const result = await run(t, { current: { versions, headers: speculation, ...change }, history: onlyB });
    assert.equal(result.ok, false);
    assert.match(result.message, /does not serve/);
  });
}

// A change that only some requests get, from the third minute on.
const pod = 'GCLB="0123456789ab4fd2"; Max-Age=600; Path=/; HttpOnly';
async function changedFor(t, matches, body = 'changed') {
  let on = false;
  const current = { files: versions.b, versions, etag: '"b"', headers: { 'set-cookie': [pod] }, answer: request => on && matches(request) ? body : undefined };
  return run(t, { current, history: onlyB, minutes: 90, during: at => { on ||= at === 3; } });
}

for (const [what, matches] of [
  ['payment links', ({ url }) => /^\/send\?to=xpi1[a-z0-9]{58,}/.test(url)],
  ['gift links', ({ url }) => /^\/claim\/[A-Za-z0-9_-]{11}$/.test(url) && !url.includes('wallet-watch')],
  ['a browser that opens the page', ({ url, headers }) => url === '/' && headers['sec-fetch-dest'] === 'document' && headers['sec-fetch-user'] === '?1'],
  ['a browser that loads the script', ({ url, headers }) => url.endsWith('.js') && headers['sec-fetch-dest'] === 'script'],
  ['the service worker', ({ url, headers }) => url === '/' && headers['sec-fetch-dest'] === 'empty'],
  ['people who follow a link on another site', ({ url, headers }) => url === '/' && headers['sec-fetch-site'] === 'cross-site' && headers.referer],
  ['payment links on another site', ({ url, headers }) => url.startsWith('/send?to=') && headers['sec-fetch-site'] === 'cross-site' && headers.referer],
  ['payment links from an app, without a referrer', ({ url, headers }) => url.startsWith('/send?to=') && headers['sec-fetch-site'] === 'cross-site' && !headers.referer],
  ['links on lotus.net', ({ headers }) => headers['sec-fetch-site'] === 'same-site' && headers.referer === 'https://lotus.net/'],
  ['the wallet with a query', ({ url }) => url.startsWith('/?')],
  ['connect links', ({ url }) => url.startsWith('/connect?')],
  ['a browser that returns', ({ url, headers }) => url.endsWith('.js') && headers['if-none-match']],
  ["the service worker's look for an update", ({ url, headers }) => url === '/sw.js' && headers['service-worker'] === 'script'],
  ['visitors with the load balancer\'s cookie', ({ url, headers }) => url === '/' && headers.cookie === 'GCLB="0123456789ab4fd2"'],
  ['visitors without that cookie', ({ url, headers }) => url === '/' && !headers.cookie],
  ['iPhones', ({ headers }) => /iPhone/.test(headers['user-agent'])],
  ['Chrome on Windows', ({ headers }) => headers['sec-ch-ua-platform'] === '"Windows"'],
]) {
  test(`a change only for ${what} raises the alarm`, async t => {
    const result = await changedFor(t, matches);
    assert.equal(result.ok, false);
    assert.ok(result.minutes >= 3);
    assert.match(result.message, /does not serve/);
  });
}

for (const [what, applies] of [
  ['with a query', ({ url }) => url.includes('?')],
  ['without a query', ({ url }) => !url.includes('?')],
  ['with a query and the cookie', ({ url, headers }) => url.includes('?') && headers.cookie],
  ['with a query and no cookie', ({ url, headers }) => url.includes('?') && !headers.cookie],
  ['without a query, with the cookie', ({ url, headers }) => !url.includes('?') && headers.cookie],
  ['without a query and no cookie', ({ url, headers }) => !url.includes('?') && !headers.cookie],
]) {
  test(`a script changed only ${what}, behind the network's good copy, raises the alarm within ten minutes`, async t => {
    // Like Cloudflare: one copy for each address and origin.
    const copies = new Set();
    let on = false;
    const current = { files: versions.b, versions, headers: { 'set-cookie': [pod] }, answer: request => {
      const { url, headers } = request;
      const copy = `${url} ${headers.origin}`;
      if (!url.startsWith('/assets/') || copies.has(copy)) return undefined;
      if (on && applies(request)) return 'changed';
      copies.add(copy);
      return undefined;
    } };
    const result = await run(t, { current, history: onlyB, minutes: 90, during: at => { on ||= at === 40; } });
    assert.equal(result.ok, false);
    assert.ok(result.minutes >= 40 && result.minutes <= 50, `${result.minutes}`);
  });
}

test('a browser that returns keeps its copy, but no header added to it', async t => {
  const current = { files: versions.b, versions, etag: '"b"' };
  assert.equal((await run(t, { current, history: onlyB, minutes: 30 })).ok, true);
  const result = await run(t, { current, history: onlyB, minutes: 90, during: at => { if (at === 3) current.headers304 = { link: '</x.js>; rel=preload' }; } });
  assert.match(result.problems[0], /served \[link: /);
});

test('a watch whose script changed on main ends quietly, even before an alarm', async t => {
  for (const change of [() => {}, current => { current.files = versions.c; }]) {
    const current = { files: versions.b, versions };
    let changed = false;
    const result = await run(t, { current, history: onlyB, minutes: 90, outdated: () => changed, during: at => { if (at === 3) { changed = true; change(current); } } });
    assert.deepEqual(result, { ok: true, outdated: true, minutes: 3 });
  }
});

test('the workflow goes on with the script of main, and keeps the last live build also after an alarm', () => {
  const watchSteps = workflow.split('- name: Watch\n')[1].split('\n  watch2:')[0];
  assert.match(watchSteps, /cache\/save@\w{40} .*\n +if: always\(\) && !inputs\.test\n/);
  const script = watchSteps.split('run: |\n')[1].split('\n      - uses:')[0];
  const dir = mkdtempSync(`${tmpdir()}/wallet-watch-`);
  const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd: dir, encoding: 'utf8' });
  const file = `${dir}/wallets/vase-web/scripts/watch-live.mjs`;
  git('init', '-q');
  mkdirSync(dirname(file), { recursive: true });
  for (const code of [1, 0, 75]) {
    writeFileSync(file, `console.log('ends with ${code}, until', process.env.WATCH_UNTIL); process.exitCode = ${code};`);
    git('add', '.');
    git('commit', '-qm', `${code}`);
  }
  const ends = next => {
    git('checkout', '-q', '--detach', first);
    writeFileSync(`${dir}/.git/FETCH_HEAD`, `${next}\t\tbranch 'main' of x\n`);
    const { status, stdout } = spawnSync('bash', ['-ec', script], { cwd: dir, encoding: 'utf8' });
    return [status, new Set(stdout.match(/\d{10,}/g)).size, stdout.match(/with \d+/g).join()];
  };
  const [first, good, bad] = git('log', '--format=%H').stdout.trim().split('\n');
  assert.deepEqual(ends(good), [0, 1, 'with 75,with 0']);
  assert.deepEqual(ends(bad), [1, 1, 'with 75,with 1']);
  rmSync(dir, { recursive: true });
});

test('a file missing for a moment raises no alarm, one that stays away does', async t => {
  const current = { files: versions.b, versions };
  const remove = () => { current.files = { ...versions.b, '/assets/b.js': undefined }; };
  assert.equal((await run(t, { current, history: onlyB, during: at => { if (at === 2) remove(); else current.files = versions.b; } })).ok, true);
  assert.equal((await run(t, { current, history: onlyB, during: at => { if (at === 2) remove(); } })).ok, false);
});

test('a build that fails at the start is tried again, and has its own message', async t => {
  const once = await run(t, { current: { files: versions.b, versions, failingBuilds: [1, 1, 1] }, history: onlyB, minutes: 30 });
  assert.equal(once.ok, true);
  const always = await run(t, { current: { files: versions.b, versions: {} }, history: onlyB, minutes: 30 });
  assert.equal(always.ok, false);
  assert.equal(always.minutes, 10);
  assert.match(always.message, /^Could not build main at b/);
  assert.equal(always.problems[0], 'npm is away');
});

test('a new job does not accept a build older than the one seen live before', async t => {
  const history = () => [['c', -30], ['b', -500], ['a', -900]];
  const current = { files: versions.b, versions };
  assert.equal((await run(t, { current, history, live: 'b' })).ok, true);
  assert.equal((await run(t, { current, history, live: 'c' })).ok, false);
});

// GitHub's answer about the first watch while it was running, shortened. It
// was listed only under "queued", because three of its jobs were waiting.
const firstWatch = { id: 52829297609, status: 'queued', conclusion: null, event: 'push', head_branch: 'main',
  display_title: "Raise an alarm when wallet.lotus.net serves anything but main's build…" };

test('a run starts a watch only if no other run is watching', () => {
  const step = workflow.slice(workflow.indexOf('- id: others'), workflow.indexOf('\n  # A job may last'));
  assert.match(step, /GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.deepEqual([...workflow.matchAll(/^ +(\w+): (read|write)$/gm)].map(([, name, access]) => `${name} ${access}`), ['contents read', 'actions read']);
  const dir = mkdtempSync(`${tmpdir()}/wallet-watch-`);
  const script = step.split('run: |\n')[1];
  const testAlarm = 'Test alarm, nothing is wrong';
  for (const [change, watches, TEST_ALARM = ''] of [
    [{}, false],
    [{ status: 'in_progress' }, false],
    [{ hoursAgo: 18 }, true],
    [{ status: 'completed' }, true],
    [{ event: 'workflow_dispatch', display_title: testAlarm }, true],
    [{ display_title: testAlarm }, false],
    [{}, true, 'true'],
  ]) {
    const { hoursAgo = 1, ...run } = { ...firstWatch, ...change };
    run.run_started_at = new Date(Date.now() - hoursAgo * 3_600_000).toISOString().replace(/\.\d+/, '');
    writeFileSync(`${dir}/runs`, `${JSON.stringify([run])}\n`);
    // Like GitHub, lists the run only under its own status.
    writeFileSync(`${dir}/gh`, `#!/bin/sh\n[ -n "$GH_TOKEN" ] && case "$2" in *'?status=${run.status}&'*) cat '${dir}/runs';; *) echo '[]';; esac\n`);
    chmodSync(`${dir}/gh`, 0o755);
    writeFileSync(`${dir}/output`, '');
    spawnSync('bash', ['-ec', script], { env: { PATH: `${dir}:${process.env.PATH}`, GH_TOKEN: 'x', TEST_ALARM, GITHUB_RUN_ID: '52829297999', GITHUB_OUTPUT: `${dir}/output` } });
    assert.equal(readFileSync(`${dir}/output`, 'utf8').includes('watch=true'), watches, JSON.stringify(change));
  }
  rmSync(dir, { recursive: true });
});

const cLandsAt3 = since => since >= 3 * minute ? [['c', 3], ...onlyB()] : onlyB();

test('no job of the watch waits in the queue while another one watches', () => {
  assert.doesNotMatch(workflow, /^ +(matrix|strategy):/m);
  assert.deepEqual([...workflow.matchAll(/^ {2}(\w+):\n {4}needs: (\w+)$/gm)].map(([, job, before]) => [job, before]),
    [['watch1', 'start'], ['watch2', 'watch1'], ['watch3', 'watch2'], ['watch4', 'watch3']]);
});

test('a test alarm fails the run like a real one, and says that it is a test', () => {
  const dir = mkdtempSync(`${tmpdir()}/wallet-watch-`);
  const { status, stdout } = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/watch-live.mjs', import.meta.url))], {
    encoding: 'utf8', timeout: 10_000,
    env: { TEST_ALARM: 'true', WATCH_UNTIL: '9999999999', WATCH_ORIGIN: 'http://127.0.0.1:9', GITHUB_STEP_SUMMARY: `${dir}/summary` },
  });
  assert.equal(status, 1);
  assert.match(stdout, /^::error title=wallet\.lotus\.net::TEST ALARM: nothing is wrong/m);
  assert.match(readFileSync(`${dir}/summary`, 'utf8'), /TEST ALARM/);
  rmSync(dir, { recursive: true });
});

test('a normal deploy, one server after the other, raises no alarm', async t => {
  const current = { files: versions.b, versions };
  let turn = 0;
  const result = await run(t, { current, history: cLandsAt3, minutes: 200, during: at => {
    if (at === 14) current.files = () => (turn++ % 2 ? versions.b : versions.c);
    if (at === 17) current.files = versions.c;
  } });
  assert.equal(result.ok, true);
});

test('the replaced build raises the alarm once the new one has been live', async t => {
  const current = { files: versions.b, versions };
  const result = await run(t, { current, history: cLandsAt3, minutes: 60, during: at => {
    if (at === 14) current.files = versions.c;
    if (at === 20) current.files = versions.b;
  } });
  assert.equal(result.minutes, 20);
  assert.equal(result.ok, false);
});

test('an older build raises the alarm at once, and a deploy that never comes after the longest wait', async t => {
  const old = await run(t, { current: { files: versions.a, versions }, history: onlyB });
  assert.equal(old.minutes, 0);
  assert.equal(old.ok, false);
  const stuck = await run(t, { current: { files: versions.b, versions }, history: cLandsAt3, minutes: 300 });
  assert.equal(stuck.ok, false);
  assert.equal(stuck.minutes, 3 + deployWindow / minute + 1);
});

test('while main does not build, a change raises the alarm after ten more minutes of trying', async t => {
  const current = { files: versions.b, versions: { a: versions.a, b: versions.b } };
  const result = await run(t, { current, history: cLandsAt3, minutes: 30, during: at => {
    if (at === 10) current.files = { ...versions.b, '/sw.js': 'x' };
  } });
  assert.equal(result.minutes, 20);
  assert.equal(result.ok, false);
  assert.ok(result.problems.some(problem => /^\/sw\.js/.test(problem)));
});

test('a site that cannot be read raises the alarm after ten minutes, a short outage does not', async t => {
  const current = { files: versions.b, versions };
  const short = await run(t, { current, history: onlyB, minutes: 30, during: at => { current.status = (at > 2 && at < 8) || at === 29 ? 503 : undefined; } });
  assert.equal(short.ok, true);
  const long = await run(t, { current, history: onlyB, minutes: 30, during: at => { current.status = at > 2 ? 503 : undefined; } });
  assert.equal(long.ok, false);
  assert.match(long.message, /could not be read/);
});

test('a file that answers an error does not hide a change in another', async t => {
  const failing = { files: versions.b, versions, failing: '/sw.js' };
  const alone = await run(t, { current: failing, history: onlyB, minutes: 30 });
  assert.equal(alone.ok, false);
  assert.match(alone.problems[0], /^\/sw\.js(\?\w+)?: answered 500$/);
  const result = await run(t, { current: failing, history: onlyB, minutes: 30, during: at => {
    if (at === 3) failing.files = { ...versions.b, '/': 'other' };
  } });
  assert.equal(result.minutes, 3);
  assert.ok(result.problems.some(problem => /^\/: expected sha256/.test(problem)));
});

test('commits that landed together may go live one after the other, never backwards', () => {
  const history = [{ rev: 'd', time: 100 * minute }, { rev: 'c', time: 99 * minute }, { rev: 'b', time: 98 * minute }, { rev: 'a', time: 0 }];
  assert.deepEqual(allowedCommits(history, null, 110 * minute), ['d', 'c', 'b', 'a']);
  assert.deepEqual(allowedCommits(history, 'c', 110 * minute), ['d', 'c']);
  assert.deepEqual(allowedCommits(history, 'c', 100 * minute + deployWindow + 1), ['d']);
  assert.equal(deployWindow, 105 * minute);
});
