import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewNativePayment, verifyFinalNativePayment } from '../../src/lib/native-payment.js';
import { bytesToHex, hexToBytes } from '../../src/lib/mining-hashes.js';
import { encode } from '../../src/lib/xpiaddr.js';

const CHAIN_ID = '11'.repeat(32);
const TXID = '9a'.repeat(32);
const RECIPIENT_RAW_ROOT = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
const CHANGE_RAW_ROOT = 'f0e1d2c3b4a5968778695a4b3c2d1e0f0102030405060708090a0b0c0d0e0f10';

function reverseHex(hex) {
  return bytesToHex(hexToBytes(hex).reverse());
}

function rawOutputPolicy(atoms, rawRoot) {
  const value = new Uint8Array(8);
  new DataView(value.buffer).setBigUint64(0, atoms, true);
  return `00${bytesToHex(value)}01${rawRoot}010100`;
}

function makeFixture(rpcGenesisByteOrder) {
  const reversed = rpcGenesisByteOrder !== 'native';
  const recipientRpcRoot = reversed ? reverseHex(RECIPIENT_RAW_ROOT) : RECIPIENT_RAW_ROOT;
  const changeRpcRoot = reversed ? reverseHex(CHANGE_RAW_ROOT) : CHANGE_RAW_ROOT;
  const expectedChangeAddress = encode('rxpi', hexToBytes(CHANGE_RAW_ROOT));
  const profile = {
    network: {
      chainid: CHAIN_ID,
      ...(rpcGenesisByteOrder ? { rpcGenesisByteOrder } : {}),
    },
    address: { nativeHrp: 'rxpi' },
  };
  const recipients = [{
    netUnits: 1_000_000n,
    nativePolicy: `00000000000000000001${RECIPIENT_RAW_ROOT}010100`,
  }];
  const calls = [];
  const rpc = {
    async call(method, params, opts) {
      calls.push({ method, params, opts });
      if (method === 'decodepsbt') {
        return {
          chain_id: CHAIN_ID,
          tx: {
            version: 7,
            txid: TXID,
            vout: [
              { flags: 0, branches: [recipientRpcRoot], paths: [[0]], value_atoms: '1000000' },
              { flags: 0, branches: [changeRpcRoot], paths: [[0]], value_atoms: '2500000' },
            ],
          },
        };
      }
      if (method === 'getaddressinfo') {
        assert.equal(params[0], expectedChangeAddress);
        assert.deepEqual(opts, { wallet: 'release-proof' });
        return { native: true, root: changeRpcRoot, known_policy: true, ismine: true };
      }
      if (method === 'decoderawtransaction') {
        return {
          version: 7,
          txid: TXID,
          vout: [
            { n: 0, value: '1.000000', scriptPubKey: { hex: rawOutputPolicy(1_000_000n, RECIPIENT_RAW_ROOT) } },
            { n: 1, value: '2.500000', scriptPubKey: { hex: rawOutputPolicy(2_500_000n, CHANGE_RAW_ROOT) } },
          ],
        };
      }
      throw new Error(`unexpected RPC ${method}`);
    },
  };
  return { profile, recipients, rpc, calls, expectedChangeAddress, recipientRpcRoot, changeRpcRoot };
}

for (const order of [undefined, 'reverse-native', 'native']) {
  test(`reviewNativePayment and verifyFinalNativePayment support ${order ?? 'default (reversed)'} RPC root order`, async () => {
    const { profile, recipients, rpc, changeRpcRoot } = makeFixture(order);
    const review = await reviewNativePayment(rpc, profile, 'release-proof', { psbt: 'cHNidA==', changepos: 1 }, recipients);
    assert.equal(review.txid, TXID);
    assert.deepEqual(review.outputs, [
      {
        atoms: 1_000_000n,
        root: RECIPIENT_RAW_ROOT,
        rpcRoot: order === 'native' ? RECIPIENT_RAW_ROOT : reverseHex(RECIPIENT_RAW_ROOT),
      },
      {
        atoms: 2_500_000n,
        root: CHANGE_RAW_ROOT,
        rpcRoot: changeRpcRoot,
      },
    ]);
    await verifyFinalNativePayment(rpc, '0700', 6, review);
  });
}

test('reviewNativePayment rejects unreversed branch roots when reversed order is active', async () => {
  const { profile, recipients } = makeFixture('reverse-native');
  const rpc = {
    async call(method) {
      assert.equal(method, 'decodepsbt');
      return {
        chain_id: CHAIN_ID,
        tx: {
          version: 7,
          txid: TXID,
          vout: [
            { flags: 0, branches: [RECIPIENT_RAW_ROOT], paths: [[0]], value_atoms: '1000000' },
          ],
        },
      };
    },
  };
  await assert.rejects(
    reviewNativePayment(rpc, profile, 'release-proof', { psbt: 'cHNidA==', changepos: -1 }, recipients),
    /different recipient or amount/,
  );
});

test('reviewNativePayment rejects change when getaddressinfo returns raw root instead of RPC root', async () => {
  const { profile, recipients, rpc: baseRpc } = makeFixture('reverse-native');
  const rpc = {
    async call(method, params, opts) {
      if (method === 'getaddressinfo') {
        return { native: true, root: CHANGE_RAW_ROOT, known_policy: true, ismine: true };
      }
      return baseRpc.call(method, params, opts);
    },
  };
  await assert.rejects(
    reviewNativePayment(rpc, profile, 'release-proof', { psbt: 'cHNidA==', changepos: 1 }, recipients),
    /change belongs to it/,
  );
});

test('verifyFinalNativePayment rejects a final scriptPubKey using a reversed branch root', async () => {
  const { profile, recipients, rpc: baseRpc } = makeFixture('reverse-native');
  const review = await reviewNativePayment(baseRpc, profile, 'release-proof', { psbt: 'cHNidA==', changepos: 1 }, recipients);
  const badRpc = {
    async call(method) {
      assert.equal(method, 'decoderawtransaction');
      return {
        version: 7,
        txid: TXID,
        vout: [
          { n: 0, value: '1.000000', scriptPubKey: { hex: rawOutputPolicy(1_000_000n, reverseHex(RECIPIENT_RAW_ROOT)) } },
          { n: 1, value: '2.500000', scriptPubKey: { hex: rawOutputPolicy(2_500_000n, CHANGE_RAW_ROOT) } },
        ],
      };
    },
  };
  await assert.rejects(
    verifyFinalNativePayment(badRpc, '0700', 6, review),
    /does not match the reviewed payment/,
  );
});
