// Every browser test that needs no node, on one build, side by side. CI runs this next to
// `npm test`; a new browser test that needs no node belongs in this list.
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('..', import.meta.url));

function run(command, args, env = {}) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, ...env } });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (text) => { output += text; });
    child.once('error', reject).once('close', code => resolve({
      passed: code === 0, output, seconds: Math.round((Date.now() - started) / 1000),
    }));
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

try {
  await Promise.all(Object.entries({
    'account-opening': run('node', ['tests/account-opening-browser.mjs']),
    'account-wallet': run('node', ['tests/account-wallet-browser.mjs']),
    browser: run('node', ['tests/browser.mjs']),
    connect: run('node', ['tests/connect-browser.mjs', '--fixture-gateway']),
    'extension-local': run('node', ['tests/extension-local-browser.mjs']),
    'multi-wallet': run('node', ['tests/multi-wallet-browser.mjs']),
    'more-nav-polish': withOwnPort(4185, 'more-nav-polish-browser.mjs'),
    'responsive-wallet in Chromium': withOwnPort(4186, 'responsive-wallet-browser.mjs', 'chromium'),
    'responsive-wallet in WebKit': withOwnPort(4187, 'responsive-wallet-browser.mjs', 'webkit'),
  }).map(async ([name, result]) => report(name, await result)));
} finally {
  await rm(scratch, { recursive: true, force: true });
}
