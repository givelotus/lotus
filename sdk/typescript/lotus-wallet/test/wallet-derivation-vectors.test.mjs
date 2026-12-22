import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deriveHdPath, hdPrivateFromSeed } from '@givelotus/nakamoto';
import {
  deriveLotusPaymentCodeKeys,
  encodeLotusKeyhashAddress,
  encodeLotusPaymentCodeAddress,
  LOTUS_REGTEST as NAKAMOTO_REGTEST,
  LOTUS_TESTNET as NAKAMOTO_TESTNET,
  lotusKeyhash,
} from '@givelotus/nakamoto/lotus';
import {
  deriveLotusKey,
  LOTUS_ACCOUNT_PATH,
  LOTUS_REGTEST,
  LOTUS_TESTNET,
} from '../dist/index.js';

const fixture = JSON.parse(
  readFileSync(new URL('../../../fixtures/wallet-derivation/vectors.json', import.meta.url), 'utf8'),
);
const hex = (bytes) => Buffer.from(bytes).toString('hex');
const fromHex = (text) => Uint8Array.from(Buffer.from(text, 'hex'));
const chains = {
  testnet: { wallet: LOTUS_TESTNET, nakamoto: NAKAMOTO_TESTNET },
  regtest: { wallet: LOTUS_REGTEST, nakamoto: NAKAMOTO_REGTEST },
};

test('shared wallet derivation vectors use the account path', () => {
  assert.equal(fixture.schema, 'lotus/wallet-derivation-vectors/1');
  assert.equal(fixture.account_path, LOTUS_ACCOUNT_PATH);
});

for (const vector of fixture.vectors) {
  test(`shared wallet derivation: ${vector.name}`, () => {
    const root = fromHex(vector.root);
    const master = hdPrivateFromSeed(root);
    assert.ok(master.ok);
    assert.equal(hex(master.value.privateKey.bytes), vector.master.private_key);
    assert.equal(hex(master.value.chainCode), vector.master.chain_code);
    const receive = deriveHdPath(master.value, vector.receive_0.path);
    assert.ok(receive.ok);
    assert.equal(hex(receive.value.privateKey.bytes), vector.receive_0.secret);

    for (const [network, chain] of Object.entries(chains)) {
      const first = deriveLotusKey(chain.wallet, root, 0, 0);
      assert.equal(hex(first.secret), vector.receive_0.secret);
      assert.equal(hex(first.xOnlyPubkey), vector.receive_0.xonly);
      assert.equal(first.address, vector.receive_0.address[network]);
      assert.equal(
        encodeLotusKeyhashAddress(chain.nakamoto, lotusKeyhash(first.xOnlyPubkey)),
        vector.receive_0.address[network],
      );
      assert.equal(deriveLotusKey(chain.wallet, root, 1, 0).address, vector.change_0.address[network]);

      const keys = deriveLotusPaymentCodeKeys(root);
      assert.equal(hex(keys.code.scanPublicKey), vector.payment_code.scan_xonly);
      assert.equal(hex(keys.code.spendPublicKey), vector.payment_code.spend_xonly);
      assert.equal(
        encodeLotusPaymentCodeAddress(chain.nakamoto, keys.code),
        vector.payment_code.address[network],
      );
    }
  });
}
