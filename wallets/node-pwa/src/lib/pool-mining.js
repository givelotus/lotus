// Built-in Lotus pool RPC contract. Uses the existing authenticated node
// connection; never exposes credentials to a worker or a public pool route.
import { validateMiningDescriptor } from './chainconfig.js';
import { compactTarget } from './mining-work.js';
import { encodeLotusRpcHash } from './lotus-rpc-hash.js';
import { bytesToHex, hexToBytes, LOTUS_MINING_ALGORITHM, setHeaderNonce, v2BlockHash, meetsTarget } from './mining-hashes.js';
import { decodeTyped } from './xpiaddr.js';
import { Decimal } from './json.js';

const POOL_JOB_PROTOCOL = 'v2';

const payoutFields = Object.freeze({
  eligible: 'paid_next_block',
  atoms: 'expected_payment_sats',
});
export const POOL_JOB_RETRY = 'retry';

export function decodePoolWorkerReply(json) {
  return JSON.parse(json, (key, value, context) =>
    key === payoutFields.atoms && typeof value === 'number' ? context.source : value);
}

export function poolUnpaidWeight(stats) {
  const weight = stats?.unpaid_weight;
  if (typeof weight !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(weight)) return null;
  return BigInt(weight) < 2n ** 62n ? weight : null;
}

/** The estimate for the pool's next block, if the node has reported one. */
export function poolWorkerPayout(stats) {
  const eligible = stats?.[payoutFields.eligible];
  const amount = stats?.[payoutFields.atoms];
  const atoms = amount instanceof Decimal || Number.isSafeInteger(amount) ? String(amount) : amount;
  if (typeof eligible !== 'boolean' || typeof atoms !== 'string' || !/^[0-9]+$/.test(atoms)) {
    return null;
  }
  return { eligible, atoms };
}

export function memberPoolInfo(info) {
  return Object.fromEntries(['enabled', 'payout_ready', 'pool_address', 'operator_address',
    'operator_fee_bps', 'unpaid_weight', 'unpaid_recipients', 'payout_round',
    'block_held', 'blocks_found'].map((key) => [key, info[key]]));
}

export function memberPoolWorkerStats(stats) {
  const { accepted_shares, rejected_shares, unpaid_recipients } = stats;
  const unpaidWeight = poolUnpaidWeight(stats);
  const payout = poolWorkerPayout(stats);
  return {
    accepted_shares, rejected_shares, unpaid_recipients,
    ...(unpaidWeight === null ? {} : { unpaid_weight: unpaidWeight }),
    ...(payout ? { [payoutFields.eligible]: payout.eligible, [payoutFields.atoms]: payout.atoms } : {}),
  };
}

function target(hex, label) {
  if (typeof hex !== 'string' || !/^[0-9a-f]{64}$/i.test(hex) || BigInt(`0x${hex}`) === 0n) throw new Error(`Invalid pool ${label}.`);
  return hexToBytes(hex).reverse();
}
/** A share target as the pool writes it, in the byte order the miner compares. */
export function decodePoolShareTarget(hex) { return target(hex, 'share target'); }
export function poolWorkerId(address, label, config) {
  if (!config.features.nativeTransactions) throw new Error('Built-in pooled mining requires a Lotus node.');
  if (!config.address?.nativeHrp || !config.address.acceptedFormats?.includes('xpiaddr')) throw new Error('This node does not advertise a supported native payout address codec.');
  decodeTyped(address, config.address.nativeHrp);
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(label)) throw new Error('Worker name must contain 1–32 letters, numbers, underscores or hyphens.');
  return `${address.toLowerCase()}.${label}`;
}
export function poolTerms(raw) {
  if (!raw || raw.enabled !== true || raw.payout_ready !== true) throw new Error(raw?.payout_error || 'Pool is disabled or its payout destination is unavailable.');
  if (!Number.isInteger(raw.operator_fee_bps) || raw.operator_fee_bps < 0 || raw.operator_fee_bps > 10000 || typeof raw.operator_address !== 'string' || (raw.operator_fee_bps && !raw.operator_address)) throw new Error('Invalid pool operator commission.');
  if (typeof raw.pool_address !== 'string' || !raw.pool_address) throw new Error('Pool payout destination is unavailable.');
  if (poolUnpaidWeight(raw) === null) throw new Error('The pool did not report its unpaid work.');
  return Object.freeze({ poolAddress: raw.pool_address, feeBps: raw.operator_fee_bps, operatorAddress: raw.operator_address });
}
export function assertPoolTerms(raw, terms) {
  if ((Object.hasOwn(raw, 'pool_address') && raw.pool_address !== terms.poolAddress) || raw.operator_fee_bps !== terms.feeBps || raw.operator_address !== terms.operatorAddress) throw new Error('Pool commission changed. Review the pool terms and press Start again.');
}

function poolJobAmount(value) {
  const atoms = Number.isSafeInteger(value) || value instanceof Decimal ? String(value) : value;
  if (typeof atoms !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(atoms) || BigInt(atoms) >= (1n << 63n)) {
    throw new Error('Invalid amount in the pool job.');
  }
  return atoms;
}

function poolJobPayout(raw) {
  if (!Array.isArray(raw.coinbase_outputs) || raw.coinbase_outputs.length === 0 || raw.coinbase_outputs.length > 256) {
    throw new Error('Invalid payout list in the pool job.');
  }
  const coinbase_outputs = raw.coinbase_outputs.map(output => {
    if (typeof output?.script_hex !== 'string' || !/^(?:[0-9a-f]{2}){0,10000}$/.test(output.script_hex) ||
        typeof output.branch_root !== 'string' || !/^[0-9a-f]{64}$/.test(output.branch_root)) {
      throw new Error('Invalid payout destination in the pool job.');
    }
    return { value_sats: poolJobAmount(output.value_sats), script_hex: output.script_hex, branch_root: output.branch_root };
  });
  const worker_reward_sats = poolJobAmount(raw.worker_reward_sats);
  const operator_commission_sats = poolJobAmount(raw.operator_commission_sats);
  const total = coinbase_outputs.reduce((sum, output) => sum + BigInt(output.value_sats), 0n);
  if (BigInt(worker_reward_sats) + BigInt(operator_commission_sats) > total) {
    throw new Error('The pool job lists more rewards than it pays.');
  }
  return { coinbase_outputs, worker_reward_sats, operator_commission_sats };
}

export function decodePoolJob(raw, descriptor, workerId, terms, rpcHashOrder) {
  const pow = validateMiningDescriptor(descriptor);
  const protocol = pow.algorithm === LOTUS_MINING_ALGORITHM ? 1 : POOL_JOB_PROTOCOL;
  if (!pow.chainid || raw?.protocol !== protocol) throw new Error('Unsupported pool proof-of-work protocol.');
  if (raw.worker_id !== workerId || typeof raw.job_id !== 'string' || !/^[1-9][0-9]*$/.test(raw.job_id) || BigInt(raw.job_id) >= 1n << 64n) throw new Error('Invalid pool worker or job identifier.');
  if (typeof raw.header_hex !== 'string' || !/^[0-9a-f]{268}$/i.test(raw.header_hex) || raw.chain_id?.toLowerCase() !== pow.chainid) throw new Error('Invalid pool header or chain identifier.');
  if (!Number.isInteger(raw.nonce_prefix) || raw.nonce_prefix <= 0 || raw.nonce_prefix > 0xffffff) throw new Error('Invalid pool nonce prefix.');
  assertPoolTerms(raw, terms);
  const payout = poolJobPayout(raw);
  const header = hexToBytes(raw.header_hex);
  const networkTarget = target(raw.network_target, 'network target');
  if (bytesToHex(networkTarget) !== bytesToHex(compactTarget(new DataView(header.buffer).getUint32(32, true)))) throw new Error('Pool network target differs from header.');
  const parent = encodeLotusRpcHash(header.subarray(0, 32), pow.algorithm, rpcHashOrder);
  if (raw.prev_block_hash !== parent) throw new Error('Pool header parent differs from job.');
  const nonceStart = BigInt(raw.nonce_prefix) << 40n;
  const nonceEnd = nonceStart + (1n << 40n);
  const headerNonce = new DataView(header.buffer).getBigUint64(42, true);
  if (headerNonce >> 40n !== BigInt(raw.nonce_prefix)) throw new Error('Pool header nonce prefix differs from job.');
  return { descriptor: pow, header, chainid: hexToBytes(pow.chainid), target: target(raw.share_target, 'share target'), networkTarget,
    parent, jobId: raw.job_id, workerId, nonceStart, nonceEnd, payout, raw };
}
export function validatePoolCandidate(work, nonce) {
  if (typeof nonce !== 'bigint' || nonce < work.nonceStart || nonce >= work.nonceEnd) throw new Error('GPU candidate escaped the assigned pool nonce range.');
  const header = setHeaderNonce(work.header, nonce);
  const digest = v2BlockHash(header, work.chainid, work.descriptor.algorithm);
  if (!meetsTarget(digest, work.target)) throw new Error('GPU share failed CPU proof-of-work verification.');
  return { nonce: nonce.toString(), digest, blockCandidate: meetsTarget(digest, work.networkTarget) };
}
