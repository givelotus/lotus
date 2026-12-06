import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { localOrigin, fixtureIdentity, outboxLink, waitFor } from './shared-account-e2e-support.mjs';

test('synthetic integration fixture rejects remote, implicit-port, path or userinfo origins', () => {
  assert.equal(localOrigin('fixture', 'https://localhost:4443'), 'https://localhost:4443');
  for (const origin of ['https://lotus.net', 'https://localhost', 'http://localhost:4443',
    'https://localhost:4443/api', 'https://user@localhost:4443', 'https://localhost:4443/?x=1']) {
    assert.throws(() => localOrigin('fixture', origin));
  }
  assert.match(fixtureIdentity().email, /@example\.test$/);
  assert.notEqual(fixtureIdentity().password, fixtureIdentity().password);
});
test('strict fixture outbox selects only the synthetic recipient and new matching message', async () => {
  const root = await mkdtemp('/tmp/lotus-e2e-outbox-');
  try {
    const email = fixtureIdentity().email;
    for (const [name, delivery] of [
      ['a', { to: email, kind: 'verification', url: 'old' }],
      ['b', { to: email, kind: 'reset', url: 'reset' }],
      ['c', { to: 'different@example.test', kind: 'verification', url: 'other' }],
      ['d', { to: email, kind: 'verification', url: 'new' }],
    ]) {
      await writeFile(join(root, name + '.json'), JSON.stringify(delivery), { mode: 0o600 });
    }
    assert.equal(await outboxLink(root, email, ['verification'], ['old']), 'new');
    await assert.rejects(outboxLink(root, 'person@lotus.net', ['verification']), /synthetic/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('waiter never treats timeout as completed state', async () => {
  let count = 0;
  assert.equal(await waitFor(async () => ++count > 1 ? 'ready' : null, 'not ready', 1000), 'ready');
  await assert.rejects(waitFor(async () => false, 'not ready', 20), /not ready/);
});
