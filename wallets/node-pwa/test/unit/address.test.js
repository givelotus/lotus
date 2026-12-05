import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localAddressError } from '../../src/ui/address.js';
import { encodeTyped } from '../../src/lib/xpiaddr.js';
import { ChainConfig } from '../../src/lib/chainconfig.js';
import { chainDiscovery } from '../helpers/chain-discovery.mjs';

test('native validation accepts keyhash and branch root, enforces discovered network', () => {
  const profile = new ChainConfig(chainDiscovery({ native: true, network: 'regtest' }));
  const root = new Uint8Array(32).fill(11);
  for (const type of [0, 1]) {
    const address = encodeTyped('rxpi', root, type);
    assert.equal(localAddressError(address, profile), null);
    assert.match(localAddressError(encodeTyped('txpi', root, type), profile), /wrong network/);
    assert.match(localAddressError(address, new ChainConfig(chainDiscovery())), /not supported/);
  }
});
