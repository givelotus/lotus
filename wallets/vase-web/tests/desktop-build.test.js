import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_DESKTOP_TESTNET_PROFILE,
  DEFAULT_DESKTOP_WALLET_ORIGIN,
  DESKTOP_STORE_FORBIDDEN_MINING_PATTERNS,
  REQUIRED_DESKTOP_PUBLIC_ASSETS,
  auditNoMiningInDirectory,
  auditNoMiningInEntries,
  buildDesktopWeb,
  resolveDesktopBuildEnv,
  resolveDesktopProfile,
} from '../scripts/build-desktop.mjs';

test('resolveDesktopProfile enforces store/direct profiles and fails closed on store mining override', () => {
  assert.deepEqual(resolveDesktopProfile('store', {}), {
    profile: 'store',
    miningEnabled: false,
    defaultOutDir: 'dist-desktop-store',
  });
  assert.deepEqual(resolveDesktopProfile('direct', {}), {
    profile: 'direct',
    miningEnabled: true,
    defaultOutDir: 'dist-desktop-direct',
  });
  assert.throws(
    () => resolveDesktopProfile('store', { VITE_VASE_ENABLE_MINING: '1' }),
    /Refusing to build the "store" desktop profile with VITE_VASE_ENABLE_MINING=1/,
  );
  assert.throws(
    () => resolveDesktopProfile('unknown', {}),
    /Invalid desktop build profile/,
  );
});

test('resolveDesktopBuildEnv defaults to hosted wallet.lotus.net lotus-testnet profile and honors overrides', () => {
  const storeConfig = resolveDesktopProfile('store', {});
  const defaultEnv = resolveDesktopBuildEnv(storeConfig, '/tmp/out', {});
  assert.equal(defaultEnv.VASE_DESKTOP_BUILD, '1');
  assert.equal(defaultEnv.VITE_VASE_ENABLE_MINING, '0');
  assert.equal(defaultEnv.VITE_VASE_WALLET_ORIGIN, DEFAULT_DESKTOP_WALLET_ORIGIN);
  assert.equal(defaultEnv.VITE_VASE_WALLET_ORIGIN, 'https://wallet.lotus.net');
  assert.equal(defaultEnv.VITE_VASE_HOSTED_PAYMENTS, '1');
  assert.equal(defaultEnv.VITE_VASE_HOSTED_TESTNET, '1');
  assert.equal(defaultEnv.VITE_VASE_TESTNET_REVIEW_PROFILE, DEFAULT_DESKTOP_TESTNET_PROFILE);
  assert.equal(defaultEnv.VITE_VASE_TESTNET_REVIEW_PROFILE, 'lotus-testnet');

  const overrideEnv = resolveDesktopBuildEnv(storeConfig, '/tmp/out', {
    VITE_VASE_WALLET_ORIGIN: 'http://127.0.0.1:4181',
    VITE_VASE_TESTNET_REVIEW_PROFILE: 'custom-profile',
  });
  assert.equal(overrideEnv.VITE_VASE_WALLET_ORIGIN, 'http://127.0.0.1:4181');
  assert.equal(overrideEnv.VITE_VASE_HOSTED_PAYMENTS, '1');
  assert.equal(overrideEnv.VITE_VASE_HOSTED_TESTNET, '1');
  assert.equal(overrideEnv.VITE_VASE_TESTNET_REVIEW_PROFILE, 'custom-profile');

  const regtestOverrideEnv = resolveDesktopBuildEnv(storeConfig, '/tmp/out', {
    VITE_VASE_WALLET_ORIGIN: 'http://127.0.0.1:4181',
    VITE_VASE_HOSTED_PAYMENTS: '0',
  });
  assert.equal(regtestOverrideEnv.VITE_VASE_WALLET_ORIGIN, 'http://127.0.0.1:4181');
  assert.equal(regtestOverrideEnv.VITE_VASE_HOSTED_PAYMENTS, '0');
  assert.equal(regtestOverrideEnv.VITE_VASE_HOSTED_TESTNET, undefined);
  assert.equal(regtestOverrideEnv.VITE_VASE_TESTNET_REVIEW_PROFILE, undefined);
});

test('auditNoMiningInEntries rejects every forbidden mining pattern in content and filenames', () => {
  assert.deepEqual(
    auditNoMiningInEntries([
      { name: 'index.html', data: Buffer.from('<!doctype html><title>Vase</title>') },
      { name: 'assets/app.js', data: Buffer.from('export const wallet = "Lotus XPI";') },
    ]),
    { checkedFiles: 2 },
  );

  for (const pattern of DESKTOP_STORE_FORBIDDEN_MINING_PATTERNS) {
    assert.throws(
      () =>
        auditNoMiningInEntries([
          { name: 'assets/chunk.js', data: Buffer.from(`const x = ${JSON.stringify(pattern)};`) },
        ]),
      new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    );
  }

  assert.throws(
    () =>
      auditNoMiningInEntries([
        { name: 'assets/blake3.wgsl', data: Buffer.from('// empty') },
      ]),
    /blake3\.wgsl/,
  );
});

test('desktop store build passes mining-strip gate, includes required assets, and fails when a pattern is injected', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'vase-desktop-store-test-'));
  try {
    const built = await buildDesktopWeb({
      profile: 'store',
      outDir,
      env: { ...process.env, VITE_VASE_ENABLE_MINING: undefined },
    });
    assert.equal(built.profile, 'store');
    assert.equal(built.miningEnabled, false);
    assert.equal(built.outDir, outDir);

    // Re-running audit directly on the built store dist passes.
    const audit = await auditNoMiningInDirectory(outDir, 'Test store dist');
    assert.ok(audit.checkedFiles > REQUIRED_DESKTOP_PUBLIC_ASSETS.length);

    // Injecting a forbidden mining pattern into the store dist causes the gate to fail.
    await mkdir(join(outDir, 'assets'), { recursive: true });
    await writeFile(
      join(outDir, 'assets', 'injected-test.js'),
      'export const leak = "native-mining-pool";\n',
      'utf8',
    );
    await assert.rejects(
      () => auditNoMiningInDirectory(outDir, 'Test store dist'),
      /contains forbidden mining pattern "native-mining-pool"/,
    );
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
