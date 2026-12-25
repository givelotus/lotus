import { test } from 'node:test';
import assert from 'node:assert/strict';
import { difficultyFromBits } from '../dist/block-header.js';

// The stats server's difficulty for the same bits (TestDifficultyVectors in stats/block_header_test.go).
test('difficulty agrees with the stats server for mainnet headers', () => {
  assert.ok(difficultyFromBits('441396081', 24).startsWith('211911.393940211604010049'));
  assert.equal(difficultyFromBits('486604799'), '1');
  assert.equal(difficultyFromBits('438831152'), '419088.913039');
});

test('malformed compact targets have no difficulty', () => {
  for (const bits of ['', '-1', '4294967296', '8388608', String(0x1d800000), '0x1d00ffff', String(0x21010000)]) {
    assert.equal(difficultyFromBits(bits), null, bits);
  }
});
