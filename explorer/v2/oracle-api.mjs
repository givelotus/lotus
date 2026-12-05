import {createHash} from 'node:crypto';
import {
  DEFAULT_WINDOW_BLOCKS, MAX_WINDOW_BLOCKS, computeEnergyPriceSnapshot,
  computeEnergyPriceHistory, computeNetworkStatsSnapshot, computeNetworkStatsHistory,
} from './dist/oracle.js';

const oracleRoutes = new Set(['/stats', '/stats/history', '/price', '/price/history']);
export const isOracleRoute = route => oracleRoutes.has(route);
const digits = /^(0|[1-9][0-9]*)$/;

function result(status, data, observation) {
  const json = status === 200
    ? {api_version: '1', snapshot_token: observation.snapshot_token,
        snapshot: observation.snapshot, coverage: observation.coverage, data}
    : {api_version: '1', error: data, snapshot: observation?.snapshot ?? null,
        coverage: observation?.coverage ?? null};
  return {status, bytes: Buffer.from(JSON.stringify(json))};
}

function invalid(meaning) {
  return result(400, {code: 'invalid_request', meaning});
}

function queryValue(search, key, fallback, max) {
  const raw = search.get(key);
  if (raw === null) return fallback;
  if (!digits.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 1 && value <= max ? value : null;
}

function tokenDigest(token) {
  return createHash('sha256').update(token).digest('hex');
}

function cursorValue(cursor, token, route, interval) {
  if (!cursor || cursor.length > 2048 || !token) return null;
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (value.route !== route || value.interval !== interval || value.snapshot !== tokenDigest(token) ||
        !Number.isSafeInteger(value.offset) || value.offset < 1 ||
        value.offset >= MAX_WINDOW_BLOCKS) return null;
    return value.offset;
  } catch { return null; }
}

export async function oracleRead(source, route, search, verified, signal, testnetReference) {
  const history = route.endsWith('/history');
  const allowed = new Set(history ? ['interval', 'page_size', 'cursor', 'snapshot_token'] : ['window_blocks', 'snapshot_token']);
  for (const key of search.keys()) {
    if (!allowed.has(key) || search.getAll(key).length !== 1) return invalid('Unsupported or repeated oracle query parameter.');
  }
  const token = search.get('snapshot_token');
  if (token !== null && (!token || token.length > 2048)) return invalid('Invalid snapshot token.');
  const windowBlocks = history ? MAX_WINDOW_BLOCKS : queryValue(search, 'window_blocks', DEFAULT_WINDOW_BLOCKS, MAX_WINDOW_BLOCKS);
  if (windowBlocks === null) return invalid('window_blocks must be in 1..720.');
  const interval = search.get('interval') ?? '1d';
  const pageSize = history ? queryValue(search, 'page_size', 100, 100) : 100;
  if ((interval !== '1h' && interval !== '1d') || pageSize === null) return invalid('Use 1h or 1d and a page_size in 1..100.');
  const cursor = search.get('cursor');
  const offset = cursor === null ? 0 : cursorValue(cursor, token, route, interval);
  if (offset === null) return invalid('Invalid history cursor.');

  const observation = await source.collect({windowBlocks, signal});
  const {snapshot, coverage, blocksAsc} = observation;
  if (snapshot.service_epoch !== verified.service_epoch || snapshot.generation !== verified.generation ||
      snapshot.tip !== verified.indexed_anchor?.block_id || snapshot.height !== verified.indexed_anchor?.height ||
      snapshot.tip !== verified.authoritative_anchor?.block_id || !coverage.complete) {
    return result(503, {code: 'index_unavailable', meaning: 'Chronik changed publication while calculating statistics.'});
  }
  if (token !== null && token !== observation.snapshot_token) {
    return result(409, {code: 'stale_snapshot', meaning: 'The oracle snapshot changed.'}, observation);
  }

  // Native Chronik exposes exact outputs, but not full subsidy/fee allocation,
  // monetary-state issuance or protocol burns. These values remain unknown.
  const metrics = blocksAsc.map(block => ({
    height: block.height, time: block.time, bits: block.bits,
    nonCoinbaseTxCount: block.nonCoinbaseTxCount,
    coinbasePayoutAtoms: block.height > 0n ? block.grossNativeCoinbasePayoutAtoms : null,
    totalSubsidyAtoms: null, minerRewardAtoms: null, stakerRewardAtoms: null,
    treasuryRewardAtoms: null, burnedAtoms: null,
  }));
  const observedAt = new Date().toISOString();
  const rewardBasis = testnetReference ? 'native_coinbase_payout' : 'verified_miner_reward';
  let data;
  if (route === '/stats') data = computeNetworkStatsSnapshot(metrics, {windowBlocks, observedAt});
  else if (route === '/price') data = computeEnergyPriceSnapshot(metrics, {windowBlocks, observedAt, rewardBasis});
  else {
    const items = route === '/stats/history' ? computeNetworkStatsHistory(metrics, {interval})
      : computeEnergyPriceHistory(metrics, {interval, rewardBasis});
    if (offset >= items.length && offset !== 0) return invalid('History cursor exceeds the observation.');
    const next = offset + pageSize;
    const exhausted = next >= items.length;
    data = {
      items: items.slice(offset, next), exhausted,
      next_cursor: exhausted ? null : Buffer.from(JSON.stringify({route, interval, offset: next, snapshot: tokenDigest(observation.snapshot_token)})).toString('base64url'),
    };
  }
  return result(200, data, observation);
}
