// Contracts that do not use checksig_with, checkmultisig_with or
// checkdatamultisig keep byte-identical artifacts, and every 2026.2-2026.4
// contract compiles as before (helpers named like the builtins included).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileContract } from '../dist/generic.js';
import { CASES, artifactDigest } from './fixtures/signature-builtins-unchanged.mjs';

const expected = JSON.parse(readFileSync(new URL('./fixtures/signature-builtins-unchanged.json', import.meta.url), 'utf8'));

test('artifacts without the scheme-taking signature builtins are unchanged', () => {
  assert.deepEqual(Object.keys(expected), CASES.map(([name]) => name));
  for (const [name, make] of CASES) {
    const [source, options] = make();
    assert.equal(artifactDigest(compileContract(source, options)), expected[name], name);
  }
});
