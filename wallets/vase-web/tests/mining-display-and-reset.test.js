import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMiningPayoutRows,
  estimatePendingPayoutAtoms,
  estimateSecondsToBlock,
  formatDurationEstimate,
  formatExpectedHashesFromWeight,
  formatHashRate,
} from '../src/mining-display.js';
import {
  hasPreviousTestnetVault,
  previousTestnetCheckpoints,
  resetTestnetBackupMessage,
  resetTestnetRecoveryCodeMessage,
  resetTestnetWalletMessage,
} from '../src/account-backup-network.js';
import { encodeRecoveryCode, decodeRecoveryCode, inspectRecoveryInput } from '../src/recovery-code.js';
import registry from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };

test('formatExpectedHashesFromWeight converts share weight x 2 into readable hash units', () => {
  assert.equal(formatExpectedHashesFromWeight('0'), '0 hashes');
  assert.equal(formatExpectedHashesFromWeight('250'), '500 hashes');
  assert.equal(formatExpectedHashesFromWeight('5000'), '10.0 kH');
  assert.equal(formatExpectedHashesFromWeight('750000'), '1.50 MH');
  assert.equal(formatExpectedHashesFromWeight('1500000000'), '3.00 GH');
  assert.equal(formatExpectedHashesFromWeight(null), null);
});

test('estimateSecondsToBlock and formatDurationEstimate produce readable ETAs', () => {
  assert.equal(formatHashRate(26_970), '27.0 kH/s');
  assert.equal(formatHashRate(1_500_000), '1.50 MH/s');
  // target = 2^252 -> expected hashes = floor(2^256 / (2^252 + 1)) = 15
  const easyTarget = '10' + '00'.repeat(31);
  const secs = estimateSecondsToBlock(1, easyTarget);
  assert.ok(secs >= 15 && secs <= 16);
  assert.equal(formatDurationEstimate(45), '~45s');
  assert.equal(formatDurationEstimate(600), '~10 min');
  assert.equal(formatDurationEstimate(5400), '~1h 30m');
});

test('estimatePendingPayoutAtoms values unpaid work at one pool block for an eighth of the pool', () => {
  // A block pays 1,000 atoms for 800 / 8 = 100 weight: 10 atoms per weight.
  assert.equal(estimatePendingPayoutAtoms('50', '800', '1000'), 500n);
  assert.equal(estimatePendingPayoutAtoms('800', '800', '1000'), 8000n);
  // 801 / 8 rounds up to 101, and 50 * 1,000 / 101 = 495.04 rounds down.
  assert.equal(estimatePendingPayoutAtoms('50', '801', '1000'), 495n);
  // Past 2^53: 10^18 * 9,000,000,000,000 / (4 * 10^18 / 8) = 18,000,000,000,000.
  assert.equal(estimatePendingPayoutAtoms(String(10n ** 18n), String(4n * 10n ** 18n), '9000000000000'), 18_000_000_000_000n);
  assert.equal(estimatePendingPayoutAtoms('0', null, null), 0n);
  assert.equal(estimatePendingPayoutAtoms('50', '0', '1000'), null);
  assert.equal(estimatePendingPayoutAtoms(null, '800', '1000'), null);
  assert.equal(estimatePendingPayoutAtoms('50', null, '1000'), null);
  assert.equal(estimatePendingPayoutAtoms('50', '800', null), null);
});

test('buildMiningPayoutRows computes exact spendable height (height + 100) and remaining blocks', () => {
  const rows = buildMiningPayoutRows(
    [
      { txid: 'aa'.repeat(32), height: 34, value: 8011261598968n },
      { txid: 'bb'.repeat(32), height: 1, value: 12413580322265n },
    ],
    36,
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].height, 34);
  assert.equal(rows[0].spendableHeight, 134);
  assert.equal(rows[0].blocksRemaining, 97);
  assert.equal(rows[0].spendable, false);

  assert.equal(rows[1].height, 1);
  assert.equal(rows[1].spendableHeight, 101);
  assert.equal(rows[1].blocksRemaining, 64);
  assert.equal(rows[1].spendable, false);

  const matured = buildMiningPayoutRows([{ txid: 'bb'.repeat(32), height: 1, value: 1000n }], 100);
  assert.equal(matured[0].blocksRemaining, 0);
  assert.equal(matured[0].spendable, true);
});

test('old testnet local vault and recovery code surface plain reset messages on the new chain', () => {
  const resetProfile = registry.profiles[registry.signing_profiles.testnet];
  const resetChainId = resetProfile.signing_chain_id_hex;
  const resetCheckpoint = resetProfile.block_1_rpc_hex;
  const oldCheckpoints = previousTestnetCheckpoints(resetChainId);
  assert.ok(oldCheckpoints.length > 0, 'expected at least one previous testnet checkpoint in registry');

  const store = new Map();
  const fakeStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
  };
  assert.equal(hasPreviousTestnetVault(resetChainId, fakeStorage), false);
  store.set(`vase-vault:1:${oldCheckpoints[0]}`, '{"sealed":true}');
  assert.equal(hasPreviousTestnetVault(resetChainId, fakeStorage), true);

  // Old testnet recovery code should report the plain reset message
  const seed = new Uint8Array(32).fill(7);
  const oldCode = encodeRecoveryCode(seed, oldCheckpoints[0]);
  assert.throws(
    () => decodeRecoveryCode(oldCode, resetCheckpoint, { chainId: resetChainId }),
    (err) => err.message === resetTestnetRecoveryCodeMessage,
  );
  const inspected = inspectRecoveryInput(oldCode, resetCheckpoint, { chainId: resetChainId });
  assert.equal(inspected.state, 'invalid');
  assert.equal(inspected.message, resetTestnetRecoveryCodeMessage);

  assert.match(resetTestnetWalletMessage, /December 14, 2026/);
  assert.match(resetTestnetBackupMessage, /signing chain ID/);
});
