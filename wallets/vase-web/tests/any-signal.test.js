import assert from 'node:assert/strict';
import test from 'node:test';
import { LOTUS_REGTEST } from '@givelotus/nakamoto/lotus';
import { anySignal } from '../src/any-signal.js';
import { resolveVaseHandle } from '../src/handle-resolution.js';
import { withoutAnySignal } from './older-browser.mjs';

test('a combined signal ends with the first of its signals, for the same reason', () => withoutAnySignal(async () => {
  const [one, two] = [new AbortController(), new AbortController()];
  const both = anySignal([one.signal, two.signal]);
  assert.equal(both.aborted, false);
  const reason = new Error('second');
  two.abort(reason);
  one.abort(new Error('too late'));
  assert.equal(both.aborted, true);
  assert.equal(both.reason, reason);

  const over = anySignal([new AbortController().signal, AbortSignal.abort(reason), one.signal]);
  assert.equal(over.aborted, true);
  assert.equal(over.reason, reason);

  assert.equal(anySignal([]).aborted, false);
  const inTime = anySignal([AbortSignal.timeout(5), new AbortController().signal]);
  // AbortSignal.timeout() timers are unref'd in Node, so keep the event loop alive until it fires.
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    await new Promise((done) => { inTime.addEventListener('abort', done, { once: true }); });
  } finally {
    clearTimeout(keepAlive);
  }
  assert.equal(inTime.reason.name, 'TimeoutError');
}));

test('a handle lookup that can be cancelled reaches the directory in a browser without AbortSignal.any', () => withoutAnySignal(async () => {
  let asked = 0;
  await assert.rejects(resolveVaseHandle('alice', {
    apiUrl: 'https://handles.example',
    chain: LOTUS_REGTEST,
    signal: new AbortController().signal,
    fetchImpl: async () => { asked += 1; return new Response('{}', { status: 404 }); },
  }));
  assert.ok(asked > 0, 'the directory was never asked');
}));
