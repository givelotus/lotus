import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const prepareScript = fileURLToPath(new URL('../scripts/prepare-nakamoto.mjs', import.meta.url));
const marker = 'dbe36fcf0496a24024f34b448fad81bf512e08b6 fbe2290a6f6f24b2e13335c3d98d86e673b22dc2\n';

function withFixture(fn) {
  const cwd = mkdtempSync(join(tmpdir(), 'vase-source-pin-'));
  try {
    // This is a synthetic stale/tampered-cache fixture, never a usable SDK.
    const cached = join(cwd, 'node_modules/@frank/nakamoto/dist/lotus-v2.js');
    mkdirSync(dirname(cached), { recursive: true });
    writeFileSync(cached, 'synthetic cache contents');
    writeFileSync(join(dirname(dirname(cached)), '.vase-source'), marker);
    const environment = { ...process.env };
    delete environment.VASE_NAKAMOTO_REPO;
    delete environment.VASE_NAKAMOTO_ARCHIVE;
    const prepare = overrides => execFileSync(process.execPath, [prepareScript], {
      cwd, env: { ...environment, ...overrides }, stdio: 'pipe',
    });
    fn({ cwd, prepare, cached });
    assert.equal(readFileSync(cached, 'utf8'), 'synthetic cache contents', 'invalid source input must not replace a cache');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test('explicit unqualified archive is rejected even with a matching prepared-source marker', () => {
  withFixture(({ cwd, prepare }) => {
    const wrongSize = join(cwd, 'wrong-size.tar');
    writeFileSync(wrongSize, Buffer.alloc(1));
    assert.throws(() => prepare({ VASE_NAKAMOTO_ARCHIVE: wrongSize }), /qualified file size\/type/);

    const wrongDigest = join(cwd, 'wrong-digest.tar');
    writeFileSync(wrongDigest, Buffer.alloc(4812800));
    assert.throws(() => prepare({ VASE_NAKAMOTO_ARCHIVE: wrongDigest }), /pinned SHA-256/);

    const symlink = join(cwd, 'alias.tar');
    symlinkSync(wrongDigest, symlink);
    assert.throws(() => prepare({ VASE_NAKAMOTO_ARCHIVE: symlink }), /qualified file size\/type/);
  });
});

test('source inputs cannot ambiguously select both a Git checkout and an archive', () => {
  withFixture(({ cwd, prepare }) => {
    assert.throws(() => prepare({ VASE_NAKAMOTO_ARCHIVE: join(cwd, 'fake.tar'), VASE_NAKAMOTO_REPO: cwd }),
      /Choose VASE_NAKAMOTO_ARCHIVE or VASE_NAKAMOTO_REPO/);
  });
});
