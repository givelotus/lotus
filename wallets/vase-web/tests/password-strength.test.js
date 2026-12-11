import test from 'node:test';
import assert from 'node:assert/strict';
import { estimatePasswordStrength } from '../src/password-strength.js';

test('empty and short passwords report clear minimum-length guidance', () => {
  const empty = estimatePasswordStrength('');
  assert.equal(empty.tier, 'empty');
  assert.equal(empty.level, 0);
  assert.match(empty.label, /12 characters/);

  const short = estimatePasswordStrength('Ab1!xy');
  assert.equal(short.tier, 'short');
  assert.equal(short.level, 1);
  assert.match(short.label, /6\/12 chars/);
});

test('repetitive and sequential 12-char passwords are penalized as weak', () => {
  const repeated = estimatePasswordStrength('aaaaaaaaaaaa');
  assert.equal(repeated.tier, 'weak');
  assert.equal(repeated.level, 1);

  const sequential = estimatePasswordStrength('123456789012');
  assert.equal(sequential.tier, 'weak');
  assert.equal(sequential.level, 1);
});

test('long varied passphrases reach good and strong tiers', () => {
  const good = estimatePasswordStrength('correct-horse-92');
  assert.ok(['good', 'strong'].includes(good.tier), `expected good/strong, got ${good.tier} (${good.bits} bits)`);
  assert.ok(good.bits >= 70);

  const strong = estimatePasswordStrength('K9#vP2!mQ8@rL4$wX7&nZ');
  assert.equal(strong.tier, 'strong');
  assert.equal(strong.level, 4);
  assert.ok(strong.bits >= 90);
});
