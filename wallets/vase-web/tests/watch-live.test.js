import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { allowedCommits, deployWindow, snapshot, watch } from '../scripts/watch-live.mjs';

const minute = 60_000;
const csp = "default-src 'none'; script-src 'self'";

function site(version) {
  return { '/': `<script src="/assets/${version}.js"></script>`, '/sw.js': `shell ${version}`, [`/assets/${version}.js`]: `wallet ${version}` };
}

// Serves `current.files`, and answers like the wallet's own server otherwise.
async function serve(t, current) {
  const server = http.createServer((request, response) => {
    const files = typeof current.files === 'function' ? current.files() : current.files;
    const [path, query] = request.url.split('?');
    const body = (query ? current.behindCache?.[path] : undefined) ?? files[path];
    response.writeHead(current.status ?? (path === current.failing ? 500 : body === undefined ? 404 : 200), { 'content-security-policy': current.csp ?? csp, ...current.headers });
    response.end(body ?? '');
  });
  await new Promise(done => { server.listen(0, '127.0.0.1', done); });
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

/** Watches for `minutes` on a clock of its own; `during(minute)` changes the site or main. */
async function run(t, { current, history, minutes = 5, during = () => {} }) {
  const origin = await serve(t, current);
  const versions = { ...current.versions };
  const reference = { files: {} };
  const referenceOrigin = await serve(t, reference);
  let clock = 1_000 * minute;
  const begun = clock;
  const result = await watch({
    origin, until: begun + minutes * minute, now: () => clock, report: () => {},
    history: () => history(clock - begun).map(([rev, landed]) => ({ rev, time: begun + landed * minute })),
    build: async rev => {
      if (!versions[rev]) throw new Error('broken');
      reference.files = versions[rev];
      return snapshot(referenceOrigin, Object.keys(versions[rev]));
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
    assert.equal(result.minutes, 2);
    assert.match(result.message, /build of main at b/);
    assert.ok(result.problems.some(problem => expected.test(problem)), result.problems.join('\n'));
  });
}

test('a script changed behind the network\'s copy raises the alarm within ten minutes', async t => {
  const current = { files: versions.b, versions, behindCache: { '/assets/b.js': 'wallet B' } };
  const result = await run(t, { current, history: onlyB, minutes: 30 });
  assert.equal(result.ok, false);
  assert.ok(result.minutes <= 10);
});

const cLandsAt3 = since => since >= 3 * minute ? [['c', 3], ...onlyB()] : onlyB();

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

test('an older build raises the alarm at once, and a deploy that never comes after two hours', async t => {
  const old = await run(t, { current: { files: versions.a, versions }, history: onlyB });
  assert.equal(old.minutes, 0);
  assert.equal(old.ok, false);
  const stuck = await run(t, { current: { files: versions.b, versions }, history: cLandsAt3, minutes: 300 });
  assert.equal(stuck.ok, false);
  assert.equal(stuck.minutes, 3 + deployWindow / minute + 1);
});

test('a commit that does not build leaves the build before it guarded', async t => {
  const current = { files: versions.b, versions: { a: versions.a, b: versions.b } };
  const result = await run(t, { current, history: cLandsAt3, minutes: 30, during: at => {
    if (at === 10) current.files = { ...versions.b, '/sw.js': 'x' };
  } });
  assert.equal(result.minutes, 10);
  assert.equal(result.ok, false);
});

test('a site that cannot be read raises the alarm after ten minutes, a short outage does not', async t => {
  const current = { files: versions.b, versions };
  const short = await run(t, { current, history: onlyB, minutes: 30, during: at => { current.status = (at > 2 && at < 8) || at === 29 ? 503 : undefined; } });
  assert.equal(short.ok, true);
  const long = await run(t, { current, history: onlyB, minutes: 30, during: at => { current.status = at > 2 ? 503 : undefined; } });
  assert.equal(long.ok, false);
  assert.match(long.message, /could not be checked/);
});

test('a file that answers an error does not hide a change in another', async t => {
  const failing = { files: versions.b, versions, failing: '/sw.js' };
  const alone = await run(t, { current: failing, history: onlyB, minutes: 30 });
  assert.equal(alone.ok, false);
  assert.match(alone.problems[0], /^\/sw\.js: answered 500$/);
  const result = await run(t, { current: failing, history: onlyB, minutes: 30, during: at => {
    if (at === 3) failing.files = { ...versions.b, '/': 'other' };
  } });
  assert.equal(result.minutes, 3);
  assert.match(result.problems[0], /^\/: expected sha256/);
});

test('commits that landed together may go live one after the other, never backwards', () => {
  const history = [{ rev: 'd', time: 100 * minute }, { rev: 'c', time: 99 * minute }, { rev: 'b', time: 98 * minute }, { rev: 'a', time: 0 }];
  assert.deepEqual(allowedCommits(history, null, 110 * minute), ['d', 'c', 'b', 'a']);
  assert.deepEqual(allowedCommits(history, 'c', 110 * minute), ['d', 'c']);
  assert.deepEqual(allowedCommits(history, 'c', 230 * minute), ['d']);
});
