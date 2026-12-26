import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coinbaseMessages, decodeMinerMessage } from '../dist/miner-message.js';

const prefix = '6c6f7475733a76616e6974793a763100';
const encode = text => prefix + Buffer.from(text, 'utf8').toString('hex');

test('Miner messages decode the documented payload and preserve exact text', () => {
  const example = '01236c6f7475733a76616e6974793a7631004c6574207468657265206265206c696768742e';
  assert.equal(decodeMinerMessage(example.slice(4)), 'Let there be light.');
  assert.equal(decodeMinerMessage(encode('🌱'.repeat(64))), '🌱'.repeat(64));
  const unicode = '\uFEFF  cafe\u0301 سلام  ';
  assert.equal(decodeMinerMessage(encode(unicode)), unicode);
});

test('Unrecognized versions, invalid UTF-8 and forbidden characters stay opaque', () => {
  for (const hex of [
    prefix, '00'.repeat(40), encode('x').replace('7631', '7632'),
    prefix + 'c080', prefix + 'eda080', prefix + 'f09f', prefix + 'f',
    encode('🌱'.repeat(64) + 'x'), encode('x\u0000'), encode('x\u0085'),
    encode('x\u061c'), encode('x\u200f'), encode('x\u202e'), encode('x\u2067'),
    encode('x\u2028'), encode('x\u2029'),
  ]) assert.equal(decodeMinerMessage(hex), null, hex);
});

test('both forms of a message show its text alone, never the format tag', () => {
  const text = 'Let there be light.\n\thttps://example.com';
  assert.deepEqual(coinbaseMessages(encode(text)), [text]);
  // A pool miner's message: height, OP_0, the job's tag, the text as a push.
  const push = Buffer.from([Buffer.byteLength(text)]).toString('hex') + Buffer.from(text).toString('hex');
  assert.deepEqual(coinbaseMessages('02e8030010' + '11'.repeat(16) + push), [text]);
  // A tagged payload that is not valid stays hex.
  for (const hex of [prefix, encode('long\u0000text'), encode('x'.repeat(257))]) assert.deepEqual(coinbaseMessages(hex), []);
  assert.deepEqual(coinbaseMessages('012100'), []);
});
