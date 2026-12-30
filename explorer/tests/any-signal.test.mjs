import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { observeAddress } from '../dist/address-watches.js';
import { anySignal } from '../dist/client.js';

test('a combined signal ends with the first of its signals, for the same reason', () => {
  const [one, two] = [new AbortController(), new AbortController()];
  const both = anySignal([one.signal, two.signal]);
  assert.equal(both.aborted, false);
  const reason = new Error('second');
  two.abort(reason);
  one.abort(new Error('too late'));
  assert.equal(both.reason, reason);
  assert.equal(anySignal([new AbortController().signal, AbortSignal.abort(reason)]).reason, reason);
});

test('an address is asked for in a browser without AbortSignal.any (Safari before 17.4)', async () => {
  const { any } = AbortSignal;
  AbortSignal.any = undefined;
  let asked = 0;
  try {
    const client = { async request() { asked += 1; throw new Error('offline'); } };
    await observeAddress(client, 'scope', 'aa'.repeat(32), new AbortController().signal).catch(() => {});
  } finally {
    AbortSignal.any = any;
  }
  assert.equal(asked, 1, 'the node was never asked');
  for (const page of ['address-watches', 'analytics', 'history']) {
    assert.doesNotMatch(readFileSync(new URL(`../src/${page}.ts`, import.meta.url), 'utf8'), /AbortSignal\.any/);
  }
});
