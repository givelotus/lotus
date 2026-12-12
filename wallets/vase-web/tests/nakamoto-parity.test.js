import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { privateKeyFromSecretBytes, signingKey } from '@givelotus/nakamoto';
import {
  LOTUS_MAX_MONEY, LOTUS_REGTEST,
  decodeLotusOutput,
  decodeLotusTransaction,
  encodeLotusTransaction,
  lotusKeyhashTemplate,
  verifyLotusSignature,
  lotusTemplatePaymentSize,
  signLotusTransaction,
} from '@givelotus/nakamoto/lotus';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { regtestProfile } from '../src/connect-check.js';
import { profile } from '../src/profile.js';
import { parseLiveAmount } from '../src/live-amount.js';

test('the shared payment amount parser matches the Nakamoto per-amount limit', () => {
  assert.equal(parseLiveAmount('4611686018427.387904'), LOTUS_MAX_MONEY);
  assert.throws(() => parseLiveAmount('4611686018427.387905'), /within the Lotus limit/);
  assert.throws(() => parseLiveAmount('100000000000000.123456'), /up to six decimal places/);
});

const registry = JSON.parse(await readFile(new URL('../../../docs/lotus/network-profiles/v1.json', import.meta.url)));
test('Nakamoto matches the selected Lotus registry byte-for-byte', () => {
  const profileId = registry.active_profiles.regtest;
  const p = registry.profiles[profileId];
  assert.deepEqual(regtestProfile, p);
  assert.equal(LOTUS_REGTEST.genesisHash, p.genesis_chronik_hex);
  const genesisRpcHex = bytesToHex(hexToBytes(LOTUS_REGTEST.genesisHash).reverse());
  assert.equal(genesisRpcHex, p.genesis_rpc_hex);
  assert.equal(`bip122:${genesisRpcHex.slice(0, 32)}`, p.caip2);
  assert.equal(LOTUS_REGTEST.chainId, p.signing_chain_id_hex);
  assert.equal(LOTUS_REGTEST.address.hrp, p.native_address_hrp);
});

test('the archived practice payment vectors match the profile', async () => {
  const file = new URL('../../../sdk/fixtures/vase-v2-regtest/v2_transactions.json', import.meta.url);
  const data = await readFile(file);
  assert.equal(createHash('sha256').update(data).digest('hex'), profile.fixtures.payments.sha256);
});

const feeVectors = JSON.parse(await readFile(
  new URL('../../../tools/lotus-v2-reference/vectors/fee_vectors.json', import.meta.url),
  'utf8',
));
assert.equal(feeVectors.schema, 'lotus/fee-vectors/9');
const chain = { ...LOTUS_REGTEST, chainId: feeVectors.profile.chain_id };

for (const name of ['keyhash-payment-1in-2out', 'keyhash-payment-2in-2out']) {
  test(`Nakamoto signing reproduces the shared vector for ${name}`, () => {
    const vector = feeVectors.vectors.find(row => row.name === name && row.scenario === 'I=1');
    assert.ok(vector);
    const reference = decodeLotusTransaction(chain, hexToBytes(vector.transaction_hex));
    // The reference generator uses public test scalar 1 for these inputs.
    const secret = new Uint8Array(32);
    secret[31] = 1;
    const key = privateKeyFromSecretBytes(secret, true);
    assert.equal(key.ok, true);
    const signer = signingKey('schnorr', { key: key.value, aux: new Uint8Array(32) });
    assert.equal(signer.ok, true);
    const template = lotusKeyhashTemplate(signer.value.publicKey);
    const inputs = vector.spent_coins.map(item => ({
      prevTxid: hexToBytes(item.outpoint_txid),
      prevIndex: item.outpoint_index,
      coin: decodeLotusOutput(hexToBytes(item.coin_output_hex)),
      template,
      signer: signer.value,
    }));
    const signed = signLotusTransaction({
      chain, inputs, outputs: reference.outputs, lock: reference.lock,
    });
    const coins = inputs.map(({ coin }) => coin);
    for (const [inputIndex, input] of reference.inputs.entries()) {
      const arguments_ = input.witnesses[0].arguments;
      assert.ok(verifyLotusSignature(chain, signed.transaction, coins, {
        inputIndex, witnessIndex: 0,
      }, arguments_[0], arguments_[1]));
    }
    assert.equal(bytesToHex(signed.raw), vector.transaction_hex);
    assert.equal(bytesToHex(signed.txid), vector.txid);
    assert.equal(bytesToHex(encodeLotusTransaction(chain, reference)), vector.transaction_hex);
    assert.equal(lotusTemplatePaymentSize(template, inputs.length, reference.outputs.length), vector.size_bytes);
    const valueIn = coins.reduce((sum, coin) => sum + coin.value, 0n);
    const valueOut = reference.outputs.reduce((sum, item) => sum + item.value, 0n);
    assert.equal(valueIn - valueOut, BigInt(vector.relay_fee_atoms));
  });
}
