import test from 'node:test';
import assert from 'node:assert/strict';
import {createNativeReadGate} from '../native-read-gate.mjs';

test('native proxy serializes normal reads and lets an aborted waiter leave the bounded queue', async () => {
  const read = createNativeReadGate(2);
  const hold = Promise.withResolvers();
  const events = [];
  const first = read(null, async () => { events.push('first'); await hold.promise; return 'first'; });
  const cancelled = new AbortController();
  const second = read(cancelled.signal, async () => { events.push('cancelled'); });
  const third = read(null, async () => { events.push('third'); return 'third'; });
  await assert.rejects(read(null, async () => 'unreachable'), /queue is full/);
  cancelled.abort();
  await assert.rejects(second, {name: 'AbortError'});
  const fourth = read(null, async () => { events.push('fourth'); throw Error('source error'); });
  assert.deepEqual(events, ['first']);
  hold.resolve();
  assert.equal(await first, 'first');
  assert.equal(await third, 'third');
  await assert.rejects(fourth, /source error/);
  assert.equal(await read(null, async () => 'next'), 'next');
  assert.deepEqual(events, ['first', 'third', 'fourth']);
});
