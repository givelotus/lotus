import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const launcher = fileURLToPath(new URL('start-testnet.sh', import.meta.url));

test('single-node launch requires an explicit scratch directory', () => {
  const result = spawnSync('bash', [launcher, '--single-node'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage: start-testnet\.sh --single-node <existing scratch directory>/);
});

test('single-node launch requires the explicit approved binary before creating run data', t => {
  const scratch = mkdtempSync(join(tmpdir(), 'quickstart-launch-test-'));
  t.after(() => rmdirSync(scratch));
  const result = spawnSync('bash', [launcher, '--single-node', scratch], {
    encoding: 'utf8',
    env: { ...process.env, LOTUS_BIN_DIR: '' },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Set LOTUS_BIN_DIR/);
  assert.deepEqual(readdirSync(scratch), []);
});
