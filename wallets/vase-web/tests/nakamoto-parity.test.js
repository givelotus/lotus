import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { privateKeyFromSecretBytes, signingKey } from '@givelotus/nakamoto';
import {
  LOTUS_MAX_MONEY, LOTUS_REGTEST,
  decodeLotusTransaction,
  encodeLotusTransaction,
  lotusKeyhashTemplate,
  lotusSignatureMessage,
  lotusTemplatePaymentSize,
  signLotusTransaction,
} from '@givelotus/nakamoto/lotus';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { regtestProfile } from '../src/connect-check.js';
import { admittedRegtestPaymentChain } from '../src/payment-chain.js';
import { profile } from '../src/profile.js';
import { parseLiveAmount } from '../src/live-amount.js';

test('the shared payment amount parser matches the Nakamoto per-amount limit', () => {
  assert.equal(parseLiveAmount('4611686018427.387904'), LOTUS_MAX_MONEY);
  assert.throws(() => parseLiveAmount('4611686018427.387905'), /within the Lotus limit/);
  assert.throws(() => parseLiveAmount('100000000000000.123456'), /up to six decimal places/);
});

const registry = JSON.parse(await readFile(new URL('../../../docs/lotus/network-profiles/v1.json', import.meta.url)));
test('Nakamoto matches the selected practice and current regtest profiles byte-for-byte', () => {
  const profileId = registry.active_profiles.regtest;
  const p = registry.profiles[profileId];
  assert.deepEqual(regtestProfile, p);
  assert.equal(admittedRegtestPaymentChain.genesisHash, p.genesis_chronik_hex);
  const genesisRpcHex = bytesToHex(hexToBytes(admittedRegtestPaymentChain.genesisHash).reverse());
  assert.equal(genesisRpcHex, p.genesis_rpc_hex);
  assert.equal(`bip122:${genesisRpcHex.slice(0, 32)}`, p.caip2);
  assert.equal(admittedRegtestPaymentChain.chainId, p.signing_chain_id_hex);
  assert.equal(admittedRegtestPaymentChain.address.hrp, p.native_address_hrp);
  const current = registry.profiles[registry.signing_profiles.regtest];
  assert.equal(LOTUS_REGTEST.chainId, current.signing_chain_id_hex);
  assert.equal(LOTUS_REGTEST.genesisHash, current.genesis_chronik_hex);
});

const file = new URL('../../../sdk/fixtures/vase-v2-regtest/v2_transactions.json', import.meta.url);
const data = await readFile(file);
assert.equal(createHash('sha256').update(data).digest('hex'), profile.fixtures.payments.sha256);

function output(value, root) {
  return { value: BigInt(value), branches: [hexToBytes(root)], paths: [[0]] };
}

for (const vector of JSON.parse(data).scenarios) {
  test(`Nakamoto signing reproduces the Dart fixture for ${vector.name}`, () => {
    // The non-regtest vector overrides the descriptor solely to test domain separation.
    const chain = vector.name.endsWith(', regtest') ? admittedRegtestPaymentChain
      : { ...admittedRegtestPaymentChain, chainId: vector.chain_id };
    assert.equal(chain.chainId, vector.chain_id);
    const lockWord = BigInt(vector.lock);
    const inputs = vector.inputs.map((input) => {
      const key = privateKeyFromSecretBytes(hexToBytes(input.secret), true);
      assert.equal(key.ok, true);
      const signer = signingKey('schnorr', { key: key.value, aux: new Uint8Array(32) });
      assert.equal(signer.ok, true);
      assert.equal(bytesToHex(signer.value.publicKey), input.xonly);
      return {
        prevTxid: hexToBytes(input.prev_txid),
        prevIndex: input.prev_index,
        coin: output(input.value, input.coin_root),
        template: lotusKeyhashTemplate(signer.value.publicKey),
        signer: signer.value,
      };
    });
    const outputs = vector.outputs.map((item) => output(item.value, item.root));
    const signed = signLotusTransaction({
      chain, inputs, outputs, lock: { kind: Number(lockWord & 255n), value: lockWord >> 8n },
    });
    const coins = inputs.map(({ coin }) => coin);
    const digests = inputs.map((_, inputIndex) => bytesToHex(lotusSignatureMessage(
      chain, signed.transaction, coins, { inputIndex, witnessIndex: 0, mode: 0 },
    )));
    assert.deepEqual(digests, vector.digests);
    assert.equal(bytesToHex(signed.raw), vector.wire);
    assert.equal(bytesToHex(signed.txid), vector.txid);
    assert.equal(bytesToHex(signed.txhash), vector.txhash);
    assert.equal(bytesToHex(encodeLotusTransaction(chain, decodeLotusTransaction(chain, signed.raw))), vector.wire);
    assert.equal(lotusTemplatePaymentSize(inputs[0].template, inputs.length, outputs.length), signed.raw.length);
    if (chain.chainId === admittedRegtestPaymentChain.chainId) {
      assert.equal(signed.raw.length, profile.observed_payment.bytes);
    }
    const valueIn = coins.reduce((sum, coin) => sum + coin.value, 0n);
    const valueOut = outputs.reduce((sum, item) => sum + item.value, 0n);
    assert.equal(valueIn - valueOut, BigInt(vector.fee));
  });
}
