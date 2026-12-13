import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { keyhashPaymentCost, keyhashPaymentFee, keyhashPaymentShape, relayFee } from '../dist/fees.js';

const shared = JSON.parse(
  readFileSync(
    new URL('../../../../tools/lotus-v2-reference/vectors/fee_vectors.json', import.meta.url),
    'utf8',
  ),
);

const rates = row => ({
  relayAtomsPerKcu: BigInt(row.rate_per_kcu),
  floorAtomsPerKcu: BigInt(row.floor_rate_per_kcu),
  dustLimitAtoms: BigInt(row.dust_limit_atoms),
});

test('the wallet uses the shared schema 11 relay fee rule for every row', () => {
  assert.equal(shared.schema, 'lotus/fee-vectors/11');
  assert.ok(shared.fee_rule_vectors.length);
  for (const row of shared.fee_rule_vectors) {
    const fee = relayFee(BigInt(row.transaction_cost_cu), row.token_outputs,
      row.coins_spent, row.coins_created, rates(row));
    assert.equal(fee.minimumFeeAtoms, BigInt(row.fee_atoms));
  }
});

test('keyhash payment and consolidation quotes match the wire-size and fee vectors', () => {
  const rows = shared.vectors.filter(row => row.template === 'keyhash' && !row.token_outputs);
  assert.ok(rows.length);
  for (const row of rows) {
    assert.equal(keyhashPaymentShape(row.coins_spent, row.coins_created).wireBytes, row.size_bytes, row.name);
    assert.equal(keyhashPaymentCost(row.coins_spent, row.coins_created), BigInt(row.cost.transaction_cost_cu), row.name);
    assert.equal(keyhashPaymentFee(row.coins_spent, row.coins_created, rates(row.inputs)), BigInt(row.relay_fee_atoms), row.name);
  }
});
