import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChainConfig, validateMiningDescriptor } from '../../src/lib/chainconfig.js';
import { chainDiscovery } from '../helpers/chain-discovery.mjs';

test('mining algorithm descriptor uses exact compiled layout and cannot inject an RPC or scheme', () => {
  const pow = chainDiscovery().mining.pow;
  assert.equal(validateMiningDescriptor(pow).algorithm, 'sha256d');
  assert.throws(() => validateMiningDescriptor({ ...pow, algorithm: 'constructor' }), /unsupported proof/);
  assert.throws(() => validateMiningDescriptor({ ...pow, algorithm: 'sha256' }), /unsupported proof/);
  assert.throws(() => validateMiningDescriptor({ ...pow, algorithm: ['sha256d'] }), /unsupported proof/);
  assert.throws(() => validateMiningDescriptor({ ...pow, nonceoffset: 42 }), /layout/);
  assert.throws(() => validateMiningDescriptor({ ...pow, hashbyteorder: 'big' }), /byte order/);
  assert.throws(() => validateMiningDescriptor({ ...pow, template_rpc: 'evalcode' }), /RPC contract/);
  assert.throws(() => validateMiningDescriptor({ ...pow, algorithm: 'lotus-v2-blockid', headerbytes: 134, nonceoffset: 42, noncebytes: 8 }), /chain identifier/);
});

test('chain discovery binds the hash algorithm to the advertised chain kind', () => {
  const established = chainDiscovery({ native: true });
  const reset = chainDiscovery({ native: true, reset: true, nativeMessageSigning: true });
  assert.equal(new ChainConfig(established).network.kind, established.chain.kind);
  const config = new ChainConfig(reset);
  assert.equal(config.network.kind, 'lotus');
  assert.equal(config.mining.descriptor.algorithm, 'lotus-blockid');
  assert.equal(config.mining.descriptor.hashbyteorder, 'little');
  assert.throws(() => new ChainConfig({ ...reset, mining: established.mining }), /disagrees with chain identity/);
  assert.throws(() => new ChainConfig({ ...established, mining: reset.mining }), /disagrees with chain identity/);
  assert.throws(() => new ChainConfig({ ...reset, chain: { ...reset.chain, kind: ['lotus'] } }), /Invalid chain kind/);
});

test('native wallet receiving is explicit, validated and immutable', async () => {
  const { ChainConfig } = await import('../../src/lib/chainconfig.js');
  const { chainDiscovery } = await import('../helpers/chain-discovery.mjs');
  const raw = chainDiscovery({ native: true });
  assert.equal(new ChainConfig(raw).wallet.nativeReceiving, false);
  raw.wallet = { native_receiving: { available: true, address_type: 'native', format: 'xpiaddr', template: 'keyhash' } };
  const config = new ChainConfig(raw);
  assert.equal(config.wallet.nativeReceiving, true); assert.ok(Object.isFrozen(config.wallet));
  raw.wallet.native_receiving.template = 'arbitrary';
  assert.throws(() => new ChainConfig(raw), /Unsupported native wallet receiving/);
  const legacy = chainDiscovery(); legacy.wallet = { native_receiving: { available: true, address_type: 'native', format: 'xpiaddr', template: 'keyhash' } };
  assert.throws(() => new ChainConfig(legacy), /Unsupported native wallet receiving/);
});

test('native payout codec requires the explicit discovered prefix on every supported network', async () => {
  const { ChainConfig } = await import('../../src/lib/chainconfig.js');
  const { chainDiscovery } = await import('../helpers/chain-discovery.mjs');
  for (const [network, hrp] of [['main', 'xpi'], ['test', 'txpi'], ['regtest', 'rxpi']]) {
    const raw = chainDiscovery({ native: true, network });
    const config = new ChainConfig(raw);
    assert.equal(config.address.nativeHrp, hrp);
    assert.equal(config.wallet.nativeReceiving, false); // manual native payout remains available without wallet support
    assert.equal(config.address.format, 'cashaddr');
    assert.ok(config.address.acceptedFormats.includes('xpiaddr'));
    delete raw.address.nativehrp;
    assert.throws(() => new ChainConfig(raw), /codec and prefix disagree/);
    raw.address.acceptedformats = ['cashaddr', 'base58check'];
    assert.equal(new ChainConfig(raw).address.nativeHrp, null); // no inferred native prefix
    raw.wallet = { native_receiving: { available: true, address_type: 'native', format: 'xpiaddr', template: 'keyhash' } };
    assert.throws(() => new ChainConfig(raw), /Unsupported native wallet receiving/);
  }
  const wrong = chainDiscovery({ native: true }); wrong.address.nativehrp = 'xpi';
  assert.throws(() => new ChainConfig(wrong), /disagrees with network/);
  const legacy = chainDiscovery(); legacy.address.acceptedformats.push('xpiaddr'); legacy.address.nativehrp = 'rxpi';
  assert.throws(() => new ChainConfig(legacy), /Unsupported address codec/);
});


test('receiving address requests distinguish native Lotus and legacy eCash', async () => {
  const { ChainConfig, receivingAddressParams } = await import('../../src/lib/chainconfig.js');
  const raw = chainDiscovery({ native: true });
  assert.throws(() => receivingAddressParams(new ChainConfig(raw), 'new'), /does not advertise/);
  raw.wallet = { native_receiving: { available: true, address_type: 'native', format: 'xpiaddr', template: 'keyhash' } };
  assert.deepEqual(receivingAddressParams(new ChainConfig(raw), 'new'), ['new', 'native']);
  assert.deepEqual(receivingAddressParams(new ChainConfig(chainDiscovery()), 'new'), ['new']);
});


test('native sending must be explicitly advertised by a native receiving node', async () => {
  const { ChainConfig } = await import('../../src/lib/chainconfig.js');
  const raw = chainDiscovery({ native: true });
  assert.equal(new ChainConfig(raw).wallet.nativeSending, false);
  raw.wallet = { native_receiving: { available: true, address_type: 'native', format: 'xpiaddr', template: 'keyhash' }, native_sending: { available: true, method: 'walletcreatefundednativepsbt' } };
  assert.equal(new ChainConfig(raw).wallet.nativeSending, true);
  raw.wallet.native_sending.method = 'sendmany';
  assert.throws(() => new ChainConfig(raw), /Unsupported native wallet sending/);
  raw.wallet.native_sending.method = 'walletcreatefundednativepsbt';
  raw.wallet.native_receiving.available = false;
  assert.throws(() => new ChainConfig(raw), /Unsupported native wallet sending/);
});
