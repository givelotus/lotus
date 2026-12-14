import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localAddressError } from '../../src/ui/address.js';
import { decodeTyped, encodeTyped } from '../../src/lib/xpiaddr.js';
import { ChainConfig } from '../../src/lib/chainconfig.js';
import { chainDiscovery } from '../helpers/chain-discovery.mjs';
import vectors from '../../../../sdk/fixtures/vase-v2-regtest/lotus_v2_address.json' with { type: 'json' };

test('native encoding matches the shared address vectors', () => {
  for (const { address, hrp, root } of vectors.valid) {
    const decoded = decodeTyped(address, hrp);
    assert.equal(decoded.type, 0);
    assert.equal(Buffer.from(decoded.payload).toString('hex'), root);
    assert.equal(encodeTyped(hrp, decoded.payload, decoded.type), address.toLowerCase());
  }
  for (const { address } of vectors.invalid) {
    assert.throws(() => decodeTyped(address));
  }
});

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
