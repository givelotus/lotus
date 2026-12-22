import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Block, BlockInfo, BlockMetadata, BroadcastTxResponse, Tx, TxHistoryPage, TxInput } from '../../sdk/typescript/chronik-client/dist/proto/chronik.js';
import {
  encodeLotusOutput,
  encodeLotusTransaction,
  LOTUS_MAX_MONEY,
  LOTUS_NO_LOCK,
  LOTUS_REGTEST,
  LOTUS_SEQUENCE_FINAL,
} from '../../sdk/typescript/nakamoto/dist/lotus.js';
import {
  convertNodeHash,
  inspectBlockHeader,
  inspectBlockTotals,
  inspectNativeBlockTotals,
  inspectNativeOutput,
  inspectNativeTransaction,
  workbenchChronikClient,
} from './workbench-wire.mjs';

test('RPC and core Chronik use reversed order by default and can read native-order fixtures', async () => {
  const digest = '12' + 'ab'.repeat(30) + '00';
  const reversed = '00' + 'ab'.repeat(30) + '12';
  const bytes = Buffer.from(digest, 'hex');
  const blockInfo = {
    ...BlockInfo.decode(new Uint8Array()),
    hash: bytes,
    height: 17,
    sumInputSats: '0',
    sumCoinbaseOutputSats: '0',
    sumNormalOutputSats: '0',
    sumBurnedSats: '0',
  };
  for (const [coreHashOrder, expected] of [[undefined, reversed], ['reverse-native', reversed], ['native', digest]]) {
    const chronik = workbenchChronikClient('http://127.0.0.1:1', {
      coreHashOrder,
      fetch: async (url) => {
        if (String(url) === `http://127.0.0.1:1/block/${expected}`) {
          return new Response(Block.encode({ blockInfo }).finish());
        }
        assert.equal(String(url), 'http://127.0.0.1:1/broadcast-tx');
        return new Response(BroadcastTxResponse.encode({ txid: bytes }).finish());
      },
    });
    assert.equal(convertNodeHash(bytes, coreHashOrder), expected);
    assert.equal(convertNodeHash(expected, coreHashOrder), digest);
    assert.equal(chronik.coreHashFromDigest(digest), expected);
    assert.equal((await chronik.block(chronik.coreHashFromDigest(digest))).blockInfo.hash, expected);
    assert.equal((await chronik.broadcastTx('00')).txid, expected);
  }
  assert.equal(bytes.toString('hex'), digest);
});

function readFeeVectors() {
  const fixture = JSON.parse(readFileSync(
    new URL('../lotus-v2-reference/vectors/fee_vectors.json', import.meta.url), 'utf8',
  ));
  assert.equal(fixture.schema, 'lotus/fee-vectors/11');
  return fixture;
}

test('native totals exclude token amounts and retain explicit native burns', () => {
  const { vectors } = readFeeVectors();
  const transfer = vectors.find(vector => vector.name === 'token-transfer');
  const blockId = 'ab'.repeat(31) + 'cd';
  const height = 117;
  const block = { ...BlockMetadata.decode(new Uint8Array()), hash: Buffer.from(blockId, 'hex'), height };
  const emptyTx = Tx.decode(new Uint8Array());
  const emptyInput = TxInput.decode(new Uint8Array());
  const coinbaseDigest = '01'.repeat(31) + '02';
  const coinbase = encodeLotusTransaction(LOTUS_REGTEST, {
    lock: LOTUS_NO_LOCK,
    inputs: [{ kind: 'coinbase', prevTxid: new Uint8Array(32), prevIndex: height, sequence: LOTUS_SEQUENCE_FINAL }],
    outputs: [{ value: 123n, burn: true, branches: [new Uint8Array(32).fill(1)], paths: [] }],
  });
  const [token, native] = transfer.spent_coins;
  assert.equal(token.is_token, true);
  assert.equal(native.is_token, false);
  const tokenId = inspectNativeOutput(token.coin_output_hex).token_id;
  for (const order of ['reverse-native', 'native']) {
    const transactions = [
      { txid: convertNodeHash(coinbaseDigest, order), isCoinbase: true, v7Details: inspectNativeTransaction(Buffer.from(coinbase).toString('hex')) },
      { txid: convertNodeHash(transfer.txid, order), isCoinbase: false, v7Details: inspectNativeTransaction(transfer.transaction_hex) },
    ];
    const resolved = [token, native].map(coin => ({
      ...emptyInput,
      prevOut: { txid: Buffer.from(coin.outpoint_txid, 'hex'), outIdx: coin.outpoint_index },
      outputScript: Buffer.from(coin.coin_output_hex, 'hex'),
      sats: coin.is_token ? 0n : BigInt(coin.value),
      token: coin.is_token
        ? { tokenId: convertNodeHash(tokenId, order), atoms: BigInt(coin.value), entryIdx: -1, isMintBaton: false }
        : undefined,
    }));
    const page = {
      numPages: 1, numTxs: 2,
      txs: [
        { ...emptyTx, txid: Buffer.from(coinbaseDigest, 'hex'), block },
        { ...emptyTx, txid: Buffer.from(transfer.txid, 'hex'), block, inputs: resolved },
      ],
    };
    const inspect = () => inspectNativeBlockTotals({
      status: 200, buffer: TxHistoryPage.encode(page).finish(),
    }, { blockId, height, transactions }, order);
    assert.deepEqual(inspect(), {
      spent_atoms: native.value,
      reward_atoms: '123',
      sent_atoms: (BigInt(native.value) - BigInt(transfer.fee_paid_atoms)).toString(),
      burned_atoms: '123',
    });
    for (const replacement of [
      { ...resolved[0], sats: BigInt(token.value) },
      { ...resolved[0], token: undefined },
      { ...resolved[0], token: { ...resolved[0].token, tokenId: convertNodeHash(tokenId, order === 'native' ? 'reverse-native' : 'native') } },
      { ...resolved[0], token: { ...resolved[0].token, atoms: BigInt(token.value) + 1n } },
      resolved[1],
    ]) {
      const original = resolved[0];
      resolved[0] = replacement;
      assert.equal(inspect(), null);
      resolved[0] = original;
    }
    resolved.reverse();
    assert.equal(inspect(), null);
  }
});

test('renders the shared payment and mint vectors with exact witness slices', () => {
  const { vectors } = readFeeVectors();
  for (const name of ['keyhash-payment-1in-2out', 'token-mint']) {
    const wire = vectors.find(vector => vector.name === name).transaction_hex;
    const transaction = inspectNativeTransaction(wire);
    assert.ok(transaction);
    assert.equal(transaction.wire_size, String(wire.length / 2));
    const slice = ({ offset, length }) =>
      wire.slice(Number(offset) * 2, (Number(offset) + Number(length)) * 2);
    for (const input of transaction.inputs) {
      for (const witness of input.witnesses) {
        assert.equal(slice(witness.script), witness.script_hex);
        assert.deepEqual(witness.arguments.inline.map(slice), witness.arguments.hex_values);
      }
    }
    assert.equal(inspectNativeTransaction(wire + '00'), null);
  }
});

test('shows an expired spend and a state-bearing output with a large amount', () => {
  const state = new Uint8Array(32).fill(2);
  const input = { kind: 'expired_spend', prevTxid: new Uint8Array(32).fill(3), prevIndex: 0 };
  const output = {
    value: LOTUS_MAX_MONEY - 1n,
    stateRoot: state,
    branches: [new Uint8Array(32).fill(4)],
    paths: [[0]],
  };
  const wire = Buffer.from(encodeLotusTransaction(LOTUS_REGTEST, {
    lock: LOTUS_NO_LOCK, inputs: [input], outputs: [output],
  })).toString('hex');
  const inspected = inspectNativeTransaction(wire);
  assert.equal(inspected.inputs[0].kind, 'expired_spend');
  assert.equal(inspected.inputs[0].sequence, String(LOTUS_SEQUENCE_FINAL));
  assert.deepEqual(inspected.inputs[0].witnesses, []);
  const { out_idx, ...record } = inspected.outputs[0];
  assert.equal(out_idx, '0');
  assert.equal(record.value, String(output.value));
  assert.equal(record.flags, '4');
  assert.equal(record.has_state, true);
  assert.equal(record.state_root, Buffer.from(state).toString('hex'));
  const outputWire = Buffer.from(encodeLotusOutput(output)).toString('hex');
  assert.deepEqual(inspectNativeOutput(outputWire), record);
  assert.deepEqual(inspectNativeOutput('6a' + outputWire), record);
});

test('the reset inspector enforces the branch and path bounds', () => {
  const branches = Array.from({ length: 5 }, (_, i) => new Uint8Array(32).fill(i + 1));
  const paths = [[0], [0, 1], [0, 2], [0, 3], [1], [1, 2], [1, 3]];
  const prefix = Buffer.alloc(9);
  prefix.writeBigUInt64LE(1n, 1);
  const inspect = (branchCount, pathCount) => inspectNativeOutput(Buffer.concat([
    prefix, Buffer.of(branchCount), ...branches.slice(0, branchCount), Buffer.of(pathCount),
    ...paths.slice(0, pathCount).map(path => Buffer.of(path.length, ...path)),
  ]).toString('hex'));
  const maximum = inspect(4, 6);
  assert.equal(maximum.branches.length, 4);
  assert.equal(maximum.paths.length, 6);
  assert.equal(inspect(5, 6), null);
  assert.equal(inspect(4, 7), null);
});

test('renders 64-bit header fields as exact decimals', () => {
  const nonce = (1n << 61n) + 7n;
  const header = Buffer.alloc(134);
  header.writeBigUInt64LE(nonce, 42);
  assert.equal(inspectBlockHeader(header.toString('hex')).nonce, String(nonce));
});

test('qualifies exact Chronik totals against the shared vectors', () => {
  const { totals, invalid } = JSON.parse(readFileSync(
    new URL('../../sdk/fixtures/chronik-block-totals.json', import.meta.url),
    'utf8',
  ));
  const blockId = '12' + 'ab'.repeat(30) + '34';
  const height = 117;
  const info = {
    ...BlockInfo.decode(new Uint8Array()),
    hash: Buffer.from(blockId, 'hex'),
    height,
    sumInputSats: totals.spent_atoms,
    sumCoinbaseOutputSats: totals.reward_atoms,
    sumNormalOutputSats: totals.sent_atoms,
    sumBurnedSats: totals.burned_atoms,
  };
  const inspect = blockInfo => inspectBlockTotals({
    status: 200,
    buffer: Block.encode({ blockInfo }).finish(),
  }, { blockId, height });
  assert.equal(inspect({ ...info, hash: Buffer.alloc(32, 0x23) }), null);
  assert.equal(inspect({ ...info, height: height + 1 }), null);
  assert.deepEqual(inspect(info), totals);
  const max = '340282366920938463463374607431768211455';
  assert.deepEqual(inspect({ ...info, sumInputSats: max }), { ...totals, spent_atoms: max });
  for (const amount of invalid) {
    for (const field of ['sumInputSats', 'sumCoinbaseOutputSats', 'sumNormalOutputSats', 'sumBurnedSats']) {
      assert.equal(inspect({ ...info, [field]: amount }), null, field + ' accepted ' + JSON.stringify(amount));
    }
  }
});
