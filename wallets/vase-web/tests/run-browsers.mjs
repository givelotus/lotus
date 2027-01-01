// Every browser test that needs no node, on one build, several at a time. CI runs this next to
// `npm test`; a new browser test that needs no node belongs in this list.
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('..', import.meta.url));

// The slowest took 87 seconds on a busy machine.
const LIMIT_MINUTES = Number(process.env.VASE_BROWSER_LIMIT_MINUTES ?? 10);
const running = new Set();
let stopping = false;

/** Ends a program and all it started. The first signal lets a test close its browser. */
function end(child, signal) {
  try { process.kill(-child.pid, signal); } catch { /* It has ended. */ }
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    stopping = true;
    for (const child of running) end(child, 'SIGTERM');
    setTimeout(() => {
      for (const child of running) end(child, 'SIGKILL');
      process.exit(1);
    }, 5_000);
  });
}

function run(command, args, env = {}) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    // Its own process group, so that ending it reaches everything it started.
    const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, detached: true });
    running.add(child);
    let output = '';
    let kill;
    const limit = setTimeout(() => {
      output += `\nStopped: ${[command, ...args].join(' ')} did not finish within ${LIMIT_MINUTES} minutes.`;
      end(child, 'SIGTERM');
      kill = setTimeout(end, 10_000, child, 'SIGKILL');
    }, LIMIT_MINUTES * 60_000);
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (text) => { output += text; });
    child.once('error', reject).once('close', code => {
      clearTimeout(limit);
      clearTimeout(kill);
      end(child, 'SIGKILL'); // Whatever it left behind.
      running.delete(child);
      resolve({ passed: code === 0, output, seconds: Math.round((Date.now() - started) / 1000) });
    });
  });
}

function report(name, { passed, seconds, output }) {
  console.log(`${passed ? 'PASS' : 'FAIL'} ${name} (${seconds}s)`);
  if (!passed) {
    console.log(output);
    process.exitCode = 1;
  }
  return passed;
}

for (const script of ['build', 'build:live']) {
  if (!report(script, await run('npm', ['run', script]))) process.exit();
}

const scratch = await mkdtemp(join(tmpdir(), 'vase-browsers-'));
/** A build holds the address of its gateway, so each test that serves its own gets its own build. */
async function withOwnPort(port, file, engine) {
  const env = {
    VITE_VASE_LIVE_PORT: String(port), VASE_LIVE_OUT_DIR: join(scratch, String(port)),
    // The checkout link in the responsive test returns to this shop.
    VITE_VASE_PAYMENT_RETURN_ORIGINS: 'http://localhost:42733', ...(engine && { ENGINE: engine }),
  };
  const built = await run('npx', ['vite', 'build', '--config', 'vite.live.config.js', '--bypass-lock'], env);
  return built.passed ? run('node', [`tests/${file}`], env) : built;
}

// The longest come first. Half as many run at once as there are processors, because each has its own
// browser and server: all at once made pages wait for a processor, and saved no time.
const tests = [
  ['responsive-wallet in WebKit', () => withOwnPort(4187, 'responsive-wallet-browser.mjs', 'webkit')],
  ['responsive-wallet in Chromium', () => withOwnPort(4186, 'responsive-wallet-browser.mjs', 'chromium')],
  ['multi-wallet', () => run('node', ['tests/multi-wallet-browser.mjs'])],
  ['browser', () => run('node', ['tests/browser.mjs'])],
  ['account-opening', () => run('node', ['tests/account-opening-browser.mjs'])],
  ['extension-local', () => run('node', ['tests/extension-local-browser.mjs'])],
  ['account-wallet', () => run('node', ['tests/account-wallet-browser.mjs'])],
  ['missing-file in WebKit', () => withOwnPort(4189, 'missing-file-browser.mjs', 'webkit')],
  ['missing-file in Chromium', () => withOwnPort(4188, 'missing-file-browser.mjs', 'chromium')],
  ['more-nav-polish', () => withOwnPort(4185, 'more-nav-polish-browser.mjs')],
  ['connect', () => run('node', ['tests/connect-browser.mjs', '--fixture-gateway'])],
  ['gift-claim', () => run('node', ['tests/gift-claim-browser.mjs'])],
];
async function worker() {
  for (let test; !stopping && (test = tests.shift());) report(test[0], await test[1]());
}
try {
  await Promise.all(Array.from({ length: Math.max(1, Math.floor(availableParallelism() / 2)) }, worker));
} finally {
  await rm(scratch, { recursive: true, force: true });
}
