import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { privateKeyFromSecretBytes, signingKey } from '@frank/nakamoto';
import {
  LOTUS_V2_MAX_MONEY, LOTUS_V2_REGTEST, LOTUS_V2_REGTEST_PROFILE,
  decodeLotusV2Transaction,
  encodeLotusV2Transaction,
  lotusV2KeyhashTemplate,
  lotusV2SignatureMessage,
  lotusV2TemplatePaymentSize,
  signLotusV2Transaction,
} from '@frank/nakamoto/lotus-v2';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { profile } from '../src/profile.js';
import { parseLiveAmount } from '../src/live-amount.js';

test('the shared payment amount parser matches the Nakamoto per-amount limit', () => {
  assert.equal(parseLiveAmount('4611686018427.387904'), LOTUS_V2_MAX_MONEY);
  assert.throws(() => parseLiveAmount('4611686018427.387905'), /within the Lotus limit/);
  assert.throws(() => parseLiveAmount('100000000000000.123456'), /up to six decimal places/);
});

const registry = JSON.parse(await readFile(new URL('../../../docs/lotus-v2/network-profiles/v1.json', import.meta.url)));
test('Nakamoto matches the selected Lotus registry byte-for-byte', () => {
  const profileId = registry.active_profiles.regtest;
  const p = registry.profiles[profileId];
  assert.equal(LOTUS_V2_REGTEST_PROFILE.id, profileId);
  assert.equal(LOTUS_V2_REGTEST_PROFILE.caip2, p.caip2);
  assert.equal(LOTUS_V2_REGTEST_PROFILE.genesisRpcHex, p.genesis_rpc_hex);
  assert.equal(LOTUS_V2_REGTEST_PROFILE.genesisChronikHex, p.genesis_chronik_hex);
  assert.equal(bytesToHex(hexToBytes(p.genesis_chronik_hex).reverse()), p.genesis_rpc_hex);
  assert.equal(LOTUS_V2_REGTEST.chainId, p.signing_chain_id_hex);
  assert.equal(LOTUS_V2_REGTEST.address.hrp, p.native_address_hrp);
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
    const chain = vector.name.endsWith(', regtest') ? LOTUS_V2_REGTEST : { ...LOTUS_V2_REGTEST, chainId: vector.chain_id };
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
        template: lotusV2KeyhashTemplate(signer.value.publicKey),
        signer: signer.value,
      };
    });
    const outputs = vector.outputs.map((item) => output(item.value, item.root));
    const signed = signLotusV2Transaction({
      chain, inputs, outputs, lock: { kind: Number(lockWord & 255n), value: lockWord >> 8n },
    });
    const coins = inputs.map(({ coin }) => coin);
    const digests = inputs.map((_, inputIndex) => bytesToHex(lotusV2SignatureMessage(
      chain, signed.transaction, coins, { inputIndex, witnessIndex: 0, mode: 0 },
    )));
    assert.deepEqual(digests, vector.digests);
    assert.equal(bytesToHex(signed.raw), vector.wire);
    assert.equal(bytesToHex(signed.txid), vector.txid);
    assert.equal(bytesToHex(signed.txhash), vector.txhash);
    assert.equal(bytesToHex(encodeLotusV2Transaction(chain, decodeLotusV2Transaction(chain, signed.raw))), vector.wire);
    assert.equal(lotusV2TemplatePaymentSize(inputs[0].template, inputs.length, outputs.length), signed.raw.length);
    if (chain.chainId === LOTUS_V2_REGTEST.chainId) {
      assert.equal(signed.raw.length, profile.observed_payment.bytes);
    }
    const valueIn = coins.reduce((sum, coin) => sum + coin.value, 0n);
    const valueOut = outputs.reduce((sum, item) => sum + item.value, 0n);
    assert.equal(valueIn - valueOut, BigInt(vector.fee));
  });
}
