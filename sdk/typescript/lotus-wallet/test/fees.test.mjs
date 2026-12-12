import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  burnOutputBytes,
  feeFor,
  feeForCost,
  keyhashPaymentCost,
  keyhashPaymentFee,
  keyhashPaymentShape,
  linearCost,
  spendableOutputBytes,
  tokenOutputBurn,
  transactionCost,
} from '../dist/fees.js';

const shared = JSON.parse(
  readFileSync(
    new URL('../../../../tools/lotus-v2-reference/vectors/fee_vectors.json', import.meta.url),
    'utf8',
  ),
);

/** Minimal reader of the transaction wire format: enough to recover the shape the fee is priced on. */
function shapeOf(vector) {
  const raw = Buffer.from(vector.transaction_hex, 'hex');
  let at = 0;
  const varint = () => {
    const first = raw[at++];
    if (first < 253) return first;
    const width = first === 253 ? 2 : first === 254 ? 4 : 8;
    const value = Number(raw.readUIntLE(at, Math.min(width, 6)));
    at += width;
    return value;
  };
  at = 12; // version (4) and lock (8)
  const inputCount = raw.readUInt16LE(at);
  const outputCount = raw.readUInt16LE(at + 2);
  at += 4;
  const inputs = [];
  let invocation = 0;
  for (let i = 0; i < inputCount; i++) {
    const start = at;
    at += 40; // outpoint (or mint pseudo-outpoint) and sequence
    const kind = raw[at++];
    assert.ok(kind === 1 || kind === 3, `${vector.name}: input kind ${kind}`);
    let witnessCount = 1;
    if (kind === 1) {
      varint(); // path index
      witnessCount = varint();
    }
    const witnesses = [];
    let argumentBytes = 0;
    for (let j = 0; j < witnessCount; j++) {
      const scriptBytes = varint();
      at += scriptBytes;
      const siblings = varint();
      at += 32 * siblings;
      const argumentsStart = at;
      const count = varint();
      for (let k = 0; k < count; k++) {
        const length = varint();
        at += length;
      }
      argumentBytes += at - argumentsStart;
      witnesses.push({ scriptBytes, siblings, vmCu: BigInt(vector.cost.invocation_charges_cu[invocation++]) });
    }
    const fullBytes = at - start;
    const coin = vector.spent_coins[i];
    inputs.push(
      kind === 1
        ? {
            kind: 'spend',
            coreBytes: fullBytes - argumentBytes,
            fullBytes,
            coinOutputBytes: coin.coin_output_hex.length / 2,
            witnesses,
          }
        : { kind: 'mint', coreBytes: fullBytes - argumentBytes, fullBytes, witnesses },
    );
  }
  const outputs = [];
  let tokenOutputs = 0;
  for (let j = 0; j < outputCount; j++) {
    const start = at;
    const flags = raw[at];
    at += 9 + (flags & 1 ? 32 : 0) + (flags & 4 ? 32 : 0);
    const branches = varint();
    at += 32 * branches;
    const paths = varint();
    for (let k = 0; k < paths; k++) {
      const length = varint();
      for (let m = 0; m < length; m++) varint();
    }
    if (flags & 1) tokenOutputs += 1;
    outputs.push({ bytes: at - start, ...(flags & 2 ? { burn: true } : {}) });
  }
  assert.equal(at, raw.length, `${vector.name}: trailing bytes`);
  assert.equal(invocation, vector.cost.invocation_charges_cu.length, `${vector.name}: invocation count`);
  return { wireBytes: raw.length, inputs, outputs, tokenOutputs };
}

const byName = (name) => shared.vectors.find((vector) => vector.name === name);

test('the standard keyhash payment costs 1,537 and a bare-key one 1,454', () => {
  const keyhash = keyhashPaymentShape(1, 2);
  assert.equal(keyhash.wireBytes, 287);
  assert.equal(linearCost(keyhash), 1_529n);
  assert.equal(transactionCost(keyhash), 1_537n);
  assert.equal(keyhashPaymentCost(1, 2), 1_537n);

  // The bare-key payment of the shared vectors: 251 bytes, a 34-byte script and one signature.
  const bare = shapeOf(byName('payment-1in-2out'));
  assert.equal(bare.wireBytes, 251);
  assert.equal(bare.inputs[0].witnesses[0].scriptBytes, 34);
  assert.equal(linearCost(bare), 1_447n);
  assert.equal(transactionCost(bare), 1_454n);
});

test('the keyhash helper reproduces the signed keyhash transactions of the shared vectors', () => {
  for (const [name, inputs, outputs] of [
    ['keyhash-payment-1in-2out', 1, 2],
    ['keyhash-payment-2in-2out', 2, 2],
    ['keyhash-consolidation-10in-1out', 10, 1],
    ['keyhash-consolidation-100in-1out', 100, 1],
  ]) {
    const vector = byName(name);
    assert.deepEqual(keyhashPaymentShape(inputs, outputs), shapeOf(vector), name);
    assert.equal(keyhashPaymentCost(inputs, outputs), BigInt(vector.cost.transaction_cost_cu), name);
  }
});

for (const vector of shared.vectors) {
  // A legacy-bridge coin is priced differently and is not an ordinary spend a wallet plans.
  if (vector.spent_coins.some((coin) => coin.kind === 'legacy')) continue;
  test(`shared fee vector cost: ${vector.name}`, () => {
    const shape = shapeOf(vector);
    assert.equal(shape.wireBytes, vector.size_bytes);
    assert.equal(shape.tokenOutputs, vector.token_outputs);
    assert.equal(linearCost(shape), BigInt(vector.cost.linear_cost_cu));
    assert.equal(transactionCost(shape), BigInt(vector.cost.transaction_cost_cu));
    assert.equal(tokenOutputBurn(shape.tokenOutputs), BigInt(vector.token_burn_atoms));
  });
}

test('feeFor is the token burn plus ceil(C_tx * rate / 1000)', () => {
  const payment = keyhashPaymentShape(1, 2);
  assert.equal(feeFor(payment, 8_000n), 12_296n); // 1,537 * 8
  assert.equal(feeFor(payment, 1_000n), 1_537n);
  assert.equal(feeFor(payment, 1n), 2n); // ceil(1.537)
  assert.equal(feeFor(payment, 1_001n), 1_539n); // ceil(1538.537)
  assert.equal(keyhashPaymentFee(1, 2, 8_000n), 12_296n);
  assert.equal(feeForCost(101n, 302_584n), 30_561n); // ceil(30560.984)
  assert.equal(feeForCost(1_000n, 1n), 1n);
  assert.equal(feeForCost(1_001n, 1n), 2n);
  assert.equal(feeForCost(0n, 5n), 0n);

  // Token outputs add 2 * 546 atoms each, whatever the rate.
  const transfer = shapeOf(byName('token-transfer'));
  assert.equal(transfer.tokenOutputs, 2);
  assert.equal(transactionCost(transfer), 2_799n);
  assert.equal(feeFor(transfer, 8_000n), 2_184n + 22_392n);
  assert.equal(feeFor({ ...transfer, tokenOutputs: 0 }, 8_000n), 22_392n);
  assert.equal(feeForCost(2_799n, 8_000n, 2), 2_184n + 22_392n);

  for (const rate of [0n, -1n, 8000, undefined]) {
    assert.throws(() => feeFor(payment, rate), RangeError);
  }
});

test('token coins, token outputs and burns change the keyhash shape', () => {
  assert.equal(spendableOutputBytes(), 45);
  assert.equal(spendableOutputBytes({ token: true }), 77);
  assert.equal(burnOutputBytes(1), 43);
  assert.equal(burnOutputBytes(2, { token: true }), 107);
  assert.throws(() => burnOutputBytes(0), RangeError);

  // A token send: a token coin and a native coin in, token to the recipient, token change, native change.
  const send = keyhashPaymentShape(
    [{ coinOutputBytes: 77 }, { coinOutputBytes: 45 }],
    [{ bytes: 77, token: true }, { bytes: 77, token: true }, { bytes: 45 }],
  );
  assert.equal(send.wireBytes, 16 + 2 * 181 + 77 + 77 + 45);
  assert.equal(send.tokenOutputs, 2);
  assert.ok(transactionCost(send) > keyhashPaymentCost(2, 3));
  assert.equal(feeFor(send, 1_000n), 2_184n + transactionCost(send));

  // A burn output creates no coin: it costs less than a spendable output of the same size would.
  const burn = keyhashPaymentCost(1, [{ bytes: 45 }, { bytes: 43, burn: true }]);
  const kept = keyhashPaymentCost(1, [{ bytes: 45 }, { bytes: 43 }]);
  assert.ok(burn < kept);
});

test('the SDK and the compiler return the same cost and fee for the same transactions', async () => {
  // The arithmetic lives in @givelotus/compiler/fees; this package only calls it. The two must
  // agree on every shared vector transaction and on the standard payment, at several rates.
  const compiler = await import('@givelotus/compiler/fees');
  const { APPROVED_COST_SCHEDULE: schedule, SPEC_FEE_PARAMETERS: parameters } = compiler;
  const rates = [1n, 999n, 1_000n, 1_001n, 8_000n, 123_456_789_012n];
  const same = (name, shape) => {
    const tokenOutputs = shape.tokenOutputs ?? 0;
    const linear = compiler.linearCost(shape, schedule);
    const cost = compiler.transactionCost(linear, schedule);
    assert.equal(linearCost(shape), linear, `${name}: L`);
    assert.equal(transactionCost(shape), cost, `${name}: C_tx`);
    assert.equal(compiler.relayCost(shape), cost, `${name}: C_tx (shape entry)`);
    assert.equal(tokenOutputBurn(tokenOutputs), compiler.tokenOutputBurn(tokenOutputs, parameters), `${name}: burn`);
    for (const rate of rates) {
      const planned = compiler.feeRequirement(shape, tokenOutputs, { parameters, atomsPerKcu: rate });
      assert.equal(planned.rule, 'published-rate');
      assert.equal(feeFor(shape, rate), planned.requiredFeeAtoms, `${name}: fee at ${rate}`);
      assert.equal(feeFor(shape, rate), compiler.relayFee(shape, rate, tokenOutputs), `${name}: fee at ${rate}`);
      assert.equal(feeForCost(cost, rate, tokenOutputs), planned.requiredFeeAtoms, `${name}: fee from cost at ${rate}`);
    }
    return { linear, cost };
  };

  let priced = 0;
  for (const vector of shared.vectors) {
    if (!vector.transaction_hex || vector.cost?.linear_cost_cu === undefined) continue;
    let shape;
    try {
      shape = shapeOf(vector);
    } catch {
      continue; // a transaction form the minimal reader above does not parse
    }
    const { linear, cost } = same(vector.name, shape);
    assert.equal(linear, BigInt(vector.cost.linear_cost_cu), `${vector.name}: L against the vector`);
    assert.equal(cost, BigInt(vector.cost.transaction_cost_cu), `${vector.name}: C_tx against the vector`);
    priced += 1;
  }
  assert.ok(priced >= 10, `only ${priced} vector transactions were priced`);

  // The pinned standard payment: 287 bytes, L 1,529, C_tx 1,537, 12,296 atoms at rate 8,000.
  const standard = keyhashPaymentShape(1, 2);
  assert.equal(standard.wireBytes, 287);
  assert.deepEqual(same('standard keyhash payment', standard), { linear: 1_529n, cost: 1_537n });
  assert.equal(compiler.relayFee(standard, 8_000n), 12_296n);
  assert.equal(keyhashPaymentFee(1, 2, 8_000n), 12_296n);
});
