import { LOTUS_COINBASE_MATURITY } from './immature-balance.js';

/**
 * Formats an expected hash count (`shareWeight * 2`) into a human-readable
 * unit so miners never see a bare unitless share-weight integer.
 */
export function formatExpectedHashesFromWeight(weight) {
  if (weight === null || weight === undefined || weight === '') return null;
  let w;
  try {
    w = typeof weight === 'bigint' ? weight : BigInt(String(weight).trim());
  } catch {
    return null;
  }
  if (w < 0n) return null;
  const hashes = w * 2n;
  if (hashes === 0n) return '0 hashes';
  const n = Number(hashes);
  if (!Number.isFinite(n)) return `${hashes.toString()} hashes`;
  if (n >= 1e12) return `${(n / 1e12).toFixed(2)} TH`;
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GH`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)} MH`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)} kH`;
  return `${Math.round(n).toLocaleString('en-US')} hashes`;
}

export function formatHashRate(rate) {
  if (!Number.isFinite(rate) || rate <= 0) return '0 H/s';
  if (rate >= 1e12) return `${(rate / 1e12).toFixed(2)} TH/s`;
  if (rate >= 1e9) return `${(rate / 1e9).toFixed(2)} GH/s`;
  if (rate >= 1e6) return `${(rate / 1e6).toFixed(2)} MH/s`;
  if (rate >= 1e3) return `${(rate / 1e3).toFixed(1)} kH/s`;
  return `${Math.round(rate)} H/s`;
}

/**
 * Estimates expected seconds to find a block from a 32-byte big-endian or
 * 64-hex-char network target and pool hash rate (H/s).
 * Expected hashes per block = 2^256 / (target + 1).
 */
export function estimateSecondsToBlock(poolHashRate, networkTargetHex) {
  if (!Number.isFinite(poolHashRate) || poolHashRate <= 0) return null;
  if (typeof networkTargetHex !== 'string' || !/^[0-9a-f]{64}$/i.test(networkTargetHex)) return null;
  const target = BigInt(`0x${networkTargetHex}`);
  if (target <= 0n) return null;
  const expectedHashes = (1n << 256n) / (target + 1n);
  const seconds = Number(expectedHashes) / poolHashRate;
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

export function formatDurationEstimate(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  if (seconds < 60) return `~${Math.max(1, Math.round(seconds))}s`;
  if (seconds < 3600) return `~${Math.round(seconds / 60)} min`;
  if (seconds < 86400) {
    const hours = Math.floor(seconds / 3600);
    const mins = Math.round((seconds % 3600) / 60);
    return mins > 0 ? `~${hours}h ${mins}m` : `~${hours}h`;
  }
  const days = seconds / 86400;
  return days >= 10 ? `~${Math.round(days)} days` : `~${days.toFixed(1)} days`;
}

/**
 * Estimates what an address's unpaid pool work pays in total, in atoms. Each
 * pool block pays its worker reward for an eighth of all unpaid weight, rounded
 * up (`ComputePoolSettlement` in the node's src/node/pool_payout.cpp), so this
 * values all of the address's weight at that block's rate.
 */
export function estimatePendingPayoutAtoms(weight, poolWeight, workerRewardAtoms) {
  if (weight === null) return null;
  const own = BigInt(weight);
  if (own === 0n) return 0n;
  if (poolWeight === null || workerRewardAtoms === null) return null;
  const paidPerBlock = (BigInt(poolWeight) + 7n) / 8n;
  return paidPerBlock === 0n ? null : own * BigInt(workerRewardAtoms) / paidPerBlock;
}

/**
 * Normalizes coinbase/mining payout records for display on the Mine page,
 * showing reward block height and exact spendable height (`height + 100`).
 */
export function buildMiningPayoutRows(payouts, tipHeight, maturity = LOTUS_COINBASE_MATURITY) {
  if (!Array.isArray(payouts)) return [];
  const validTip = Number.isSafeInteger(tipHeight) && tipHeight >= 0 ? tipHeight : null;
  return payouts
    .filter((row) => row && Number.isSafeInteger(row.height) && row.height >= 0 && BigInt(row.value ?? 0) > 0n)
    .map((row) => {
      const value = typeof row.value === 'bigint' ? row.value : BigInt(row.value);
      const spendableHeight = row.height + maturity;
      const blocksRemaining = validTip === null ? null : Math.max(0, spendableHeight - (validTip + 1));
      const spendable = blocksRemaining !== null ? blocksRemaining === 0 : false;
      return {
        txid: row.txid ?? '',
        height: row.height,
        value,
        spendableHeight,
        blocksRemaining,
        spendable,
      };
    })
    .sort((a, b) => b.height - a.height);
}
