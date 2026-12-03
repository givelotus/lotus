import test from 'node:test';
import assert from 'node:assert/strict';
import { compileContract } from '../dist/generic.js';

// P01 lock word: lock_kind 1 (candidate block height) or 2 (parent MTP), with
// a 56-bit lock_value; heights are u32. P03: CHECKLOCKTIMEVERIFY accepts kind 1
// or 2 and a nonnegative bound, CHECKSEQUENCEVERIFY kind 1 or 2 and a bound in
// 0..65535, and a mint has no consuming input for the relative check.
const one = (body, params = '', bindings = {}, kind = 'contract') => {
  const amount = kind === 'token' ? 'amount: Amount' : '';
  return compileContract(`${kind} A${params ? `<${params}>` : ''} { function s(${amount}) { ${body} } }`,
    { contract: 'A', bindings: { A: bindings } });
};
const rejects = (body, code, pattern, params, bindings, kind) => {
  let error;
  try { one(body, params, bindings, kind); } catch (e) { error = e; }
  assert.ok(error, `compiled: ${body}`);
  assert.equal(error.diagnostics?.[0]?.code, code, error.message);
  assert.match(error.message, pattern);
};

test('check_lock rejects lock kinds other than height (1) and time (2)', () => {
  rejects('require(check_lock(3, 10));', 'E0416', /check_lock kind 3/);
  rejects('require(check_lock(0, 10));', 'E0416', /check_lock kind 0/);
  rejects('require(check_lock(-1, 10));', 'E0416', /check_lock kind -1/);
  rejects('require(check_lock(k, 10));', 'E0416', /check_lock kind 7/, 'k: Int', { k: '7' });
});

test('check_lock and check_sequence need a compile-time constant kind', () => {
  let error;
  try {
    compileContract('contract A { function s(k: Int) { require(check_lock(k, 10)); } }', { contract: 'A', bindings: { A: {} } });
  } catch (e) { error = e; }
  assert.equal(error?.diagnostics?.[0]?.code, 'E0415');
  assert.match(error.message, /kind must be a compile-time constant/);
});

test('check_lock bounds must fit the lock word', () => {
  rejects('require(check_lock(1, -1));', 'E0417', /negative/);
  rejects(`require(check_lock(2, ${1n << 56n}));`, 'E0417', /56-bit lock_value/);
  // A height lock above u32 can never be reached: derived heights are u32 (P01).
  rejects(`require(check_lock(1, ${1n << 32n}));`, 'E0417', /u32 block height/);
  rejects('require(check_lock(1, h));', 'E0417', /u32 block height/, 'h: Int', { h: String(1n << 32n) });
  one(`require(check_lock(1, ${(1n << 32n) - 1n}));`);
  one(`require(check_lock(2, ${(1n << 56n) - 1n}));`);
  one('require(check_lock(1, 0));');
});

test('check_sequence rejects kinds and delays P03 cannot satisfy', () => {
  rejects('require(check_sequence(3, 10));', 'E0416', /check_sequence kind 3/);
  rejects('require(check_sequence(1, 70000));', 'E0417', /0\.\.65535/);
  rejects('require(check_sequence(2, -1));', 'E0417', /0\.\.65535/);
  rejects('require(check_sequence(1, d));', 'E0417', /0\.\.65535/, 'd: Int', { d: '65536' });
  one('require(check_sequence(1, 65535));');
  one('require(check_sequence(2, 0));');
  one('require(check_sequence(1, d));', 'd: Int', { d: '5' });
});

test('check_sequence is rejected in a mint, which has no consuming input', () => {
  rejects('require(check_sequence(1, 5));', 'E0418', /mint/, '', {}, 'token');
  one('require(check_lock(1, 5));', '', {}, 'token');
});

test('helper parameters and constant arithmetic are checked after substitution', () => {
  const source = `function after(h: Int): Bool { return check_lock(1, h + 1); }
    contract A<h: Int> { function s() { require(after(h)); } }`;
  assert.throws(() => compileContract(source, { contract: 'A', bindings: { A: { h: String((1n << 32n) - 1n) } } }), /u32 block height/);
  compileContract(source, { contract: 'A', bindings: { A: { h: '100' } } });
  const kind = `function lock(k: Int): Bool { return check_lock(k, 100); }
    contract A { function s() { require(lock(1 + 2)); } }`;
  assert.throws(() => compileContract(kind, { contract: 'A', bindings: { A: {} } }), /check_lock kind 3/);
});
