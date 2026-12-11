import test from 'node:test';
import assert from 'node:assert/strict';
import { estimatePasswordStrength } from '../src/password-strength.js';

test('empty and short passwords report clear length and entropy', () => {
  const empty = estimatePasswordStrength('');
  assert.equal(empty.tier, 'empty');
  assert.equal(empty.level, 0);
  assert.match(empty.label, /12 characters/);

  const short = estimatePasswordStrength('Ab1!xy');
  assert.equal(short.tier, 'short');
  assert.equal(short.level, 1);
  assert.match(short.label, /^6\/12 chars · ~\d+ bits$/);
});

test('repetitive, sequential, and dictionary passwords report low entropy without qualitative words', () => {
  const repeated = estimatePasswordStrength('aaaaaaaaaaaa');
  assert.equal(repeated.level, 1);
  assert.ok(repeated.bits < 30, `expected <30 bits, got ${repeated.bits}`);
  assert.doesNotMatch(repeated.label, /weak|fair|good|strong/i);

  const sequential = estimatePasswordStrength('123456789012');
  assert.equal(sequential.level, 1);
  assert.ok(sequential.bits < 30, `expected <30 bits, got ${sequential.bits}`);

  const dict = estimatePasswordStrength('lotuswallet2026');
  assert.ok(dict.bits < 48, `expected <48 bits for lotuswallet2026, got ${dict.bits}`);
});

test('word-separated passphrases are bounded by realistic per-word entropy', () => {
  const passphrase = estimatePasswordStrength('correct-horse-battery-staple-river-cloud');
  assert.ok(passphrase.bits >= 50 && passphrase.bits <= 85, `expected 50..85 bits for 6-word passphrase, got ${passphrase.bits}`);
  assert.match(passphrase.label, /^~\d+ bits$/);
});

test('long high-entropy random passwords cap display at 128+ bits', () => {
  const strong = estimatePasswordStrength('K9#vP2!mQ8@rL4$wX7&nZ3*bC6^fG1%hJ5+tY0=qW8~uE');
  assert.equal(strong.level, 4);
  assert.equal(strong.label, '128+ bits');
});
