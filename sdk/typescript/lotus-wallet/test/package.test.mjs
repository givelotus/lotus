import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const manifest = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const SOURCES = {
  '@givelotus/compiler': '../../../../tools/lotus-compiler/package.json',
  '@givelotus/nakamoto': '../../nakamoto/package.json',
  '@givelotus/wallet-core': '../../wallet-core/package.json',
};

// The build uses the packages in this repository, so a range that leaves them
// out ships a wallet nobody tested: 0.3.1 asked for a compiler without /fees.
test('published ranges cover the packages the wallet is built with', () => {
  const { peerDependencies } = manifest('../package.json');
  assert.deepEqual(Object.keys(peerDependencies).sort(), Object.keys(SOURCES).sort());
  for (const [name, path] of Object.entries(SOURCES)) {
    const range = /^\^0\.(\d+)\.(\d+)$/.exec(peerDependencies[name]);
    const version = /^0\.(\d+)\.(\d+)$/.exec(manifest(path).version);
    assert.ok(range && version, `${name}: ${peerDependencies[name]}`);
    assert.ok(
      range[1] === version[1] && Number(range[2]) <= Number(version[2]),
      `${name} ${version[0]} is outside ${peerDependencies[name]}`,
    );
  }
});
