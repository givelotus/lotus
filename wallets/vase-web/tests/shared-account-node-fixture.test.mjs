import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import registry from '../../../docs/lotus-v2/network-profiles/v1.json' with { type: 'json' };
import { startSyntheticWalletReads } from './shared-account-node-fixture.mjs';

test('synthetic wallet fixture returns only bounded empty network reads and never supports mutation', async () => {
  const root = await mkdtemp('/tmp/lotus-test-network-fixture-');
  let fixture;
  const profile = registry.profiles[registry.active_profiles.testnet];
  try {
    fixture = await startSyntheticWalletReads(profile, join(root, 'cookie'));
    assert.equal((await stat(fixture.cookiePath)).mode & 0o777, 0o600);
    const cookie = await readFile(fixture.cookiePath, 'utf8');
    const rpc = (method, params = [], authorization = 'Basic ' + Buffer.from(cookie).toString('base64')) =>
      fetch(`http://127.0.0.1:${fixture.rpcPort}/`, { method: 'POST',
        headers: { authorization, 'content-type': 'application/json' }, body: JSON.stringify({ method, params }) });
    assert.equal((await (await rpc('getblockhash', [1])).json()).result, profile.block_1_rpc_hex);
    assert.equal((await rpc('getblockhash', [1], 'invalid')).status, 403);
    // Unsupported operations are explicit deny-only fixture invariants.
    assert.equal((await rpc('unsupported-fixture-operation')).status, 403);
    const base = `http://127.0.0.1:${fixture.chronikPort}/v2/explorer/v1/`;
    const branch = await (await fetch(base + 'branches/utxos', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ any_branch: ['01'.repeat(32)], page_size: '100' }) })).json();
    assert.deepEqual(branch.data, { items: [], next_cursor: null, exhausted: true });
    assert.equal(branch.snapshot.service_epoch, 'synthetic-only');
    assert.equal((await fetch(base + 'status', { method: 'POST' })).status, 403);
    assert.equal((await fetch(base + 'blocks/by-height/1?snapshot_token=notfixture')).status, 409);
  } finally {
    await Promise.all((fixture?.servers ?? []).map(server => new Promise(resolve => server.close(resolve))));
    await rm(root, { recursive: true, force: true });
  }
});
