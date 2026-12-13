// Native Chronik is the trusted source of canonical block facts. This reader
// qualifies a bounded, snapshot-pinned window before exposing any metrics.
const ZERO_HASH = '0'.repeat(64);
const U32_MAX = 0xffff_ffffn;
const U64_MAX = 0xffff_ffff_ffff_ffffn;
const MAX_MONEY_ATOMS = 1n << 62n;
const MAX_NATIVE_AMOUNT_SUM = (1n << 63n) - 1n;
const MAX_COINBASE_OUTPUTS = 256n;
// The node's output bounds (C09); a path holds at most MAX_OUTPUT_BRANCHES indices.
const MAX_OUTPUT_BRANCHES = 4;
const MAX_OUTPUT_PATHS = 6;
const COINBASE_PAGE_SIZE = 32;
const MAX_WINDOW = 720;
const PAGE_SIZE = 100;
const MAX_PENDING_WINDOWS = 4;
const BINDING_FIELDS = ['chain_id', 'genesis', 'profile_id'];
const SNAPSHOT_FIELDS = [...BINDING_FIELDS, 'tip', 'height', 'service_epoch', 'generation'];

function requireFact(condition, message) {
  if (!condition) throw new Error(message);
}

function record(value) {
  requireFact(value && typeof value === 'object' && !Array.isArray(value), 'Invalid native record');
  return value;
}

function hash(value) {
  requireFact(typeof value === 'string' && /^[0-9a-f]{64}$/.test(value), 'Invalid native hash');
  return value;
}

function uint(value, limit = U64_MAX) {
  requireFact(typeof value === 'string' && value.length <= 20 && /^(0|[1-9][0-9]*)$/.test(value),
    'Invalid native unsigned integer');
  const amount = BigInt(value);
  requireFact(amount <= limit, 'Native integer exceeds its field limit');
  return amount;
}

function opaque(value) {
  requireFact(typeof value === 'string' && value.trim().length > 0 && value.length <= 2048,
    'Invalid native snapshot or cursor');
  return value;
}

function sameFields(a, b, fields) {
  return fields.every(field => a[field] === b[field]);
}

function readBinding(value) {
  const source = record(value);
  return Object.freeze(Object.fromEntries(BINDING_FIELDS.map(field => [field, hash(source[field])])));
}

function readCoverage(value, height) {
  const coverage = record(value);
  requireFact(
    coverage.complete === true && coverage.scope === 'canonical_confirmed' &&
    coverage.from_height === '0' && coverage.through_height === height,
    'Incomplete canonical native coverage',
  );
  return Object.freeze({
    complete: true, scope: 'canonical_confirmed', from_height: '0', through_height: height,
  });
}

function readStatus(value, expectedBinding) {
  const status = record(value);
  const binding = readBinding(status.binding);
  const indexed = record(status.indexed_anchor);
  const authoritative = record(status.authoritative_anchor);
  const capabilities = record(status.capabilities);
  requireFact(sameFields(binding, expectedBinding, BINDING_FIELDS), 'Native network identity changed');
  requireFact(status.api_version === '1' && status.ready === true && status.reason === 'ready' &&
    capabilities.blocks === true && capabilities.transactions === true && capabilities.outputs === true,
    'Native block, transaction or output index unavailable');
  const height = uint(indexed.height, U64_MAX - 1n);
  const tip = hash(indexed.block_id);
  requireFact(height >= 1n && tip !== ZERO_HASH &&
    authoritative.height === indexed.height && authoritative.block_id === tip,
    'Native indexed and authoritative tips differ');
  readCoverage(status.coverage, indexed.height);
  return Object.freeze({
    ...binding, tip, height: indexed.height, service_epoch: opaque(status.service_epoch),
    generation: uint(status.generation).toString(),
  });
}

function readEnvelope(value, snapshot, token) {
  const envelope = record(value);
  const actual = record(envelope.snapshot);
  requireFact(envelope.api_version === '1' && sameFields(actual, snapshot, SNAPSHOT_FIELDS),
    'Native snapshot changed');
  const actualToken = opaque(envelope.snapshot_token);
  requireFact(token === undefined || actualToken === token, 'Native snapshot token changed');
  return {
    snapshot_token: actualToken,
    coverage: readCoverage(envelope.coverage, snapshot.height),
    data: record(envelope.data),
  };
}

function readSummary(value, height, tipHeight) {
  const item = record(value);
  const blockId = hash(item.block_id);
  const prevId = hash(item.prev_id);
  requireFact(uint(item.height) === height && item.status === 'confirmed' &&
    uint(item.confirmations) === tipHeight - height + 1n, 'Unexpected canonical block');
  requireFact(blockId !== ZERO_HASH && prevId !== blockId, 'Invalid native block ancestry');
  const txCount = uint(item.tx_count, U32_MAX);
  const size = uint(item.size);
  requireFact(txCount >= 1n && size >= 134n, 'Native block lacks required body facts');
  return Object.freeze({
    blockId, prevId, height, time: Number(uint(item.time, (1n << 48n) - 1n)), size, txCount,
  });
}

const SUMMARY_FIELDS = ['blockId', 'prevId', 'height', 'time', 'size', 'txCount'];
const METRIC_FIELDS = ['blockId', 'prevId', 'height', 'time', 'bits', 'nonCoinbaseTxCount',
  'coinbasePayoutAtoms', 'singleNativeCoinbasePayout', 'grossNativeCoinbasePayoutAtoms'];

function sameSummary(a, b) {
  requireFact(sameFields(a, b, SUMMARY_FIELDS), 'Native block facts disagree');
}

function readHeader(detail, summary, tipHeight) {
  sameSummary(readSummary(detail, summary.height, tipHeight), summary);
  requireFact(detail.body_availability === 'complete', 'Native block body unavailable');
  const header = record(detail.header);
  requireFact(typeof detail.header_wire === 'string' && /^[0-9a-f]{268}$/.test(detail.header_wire),
    'Missing exact native header');
  const wire = Buffer.from(detail.header_wire, 'hex');
  const bits = uint(header.bits, U32_MAX);
  const exponent = Number(bits >> 24n);
  const mantissa = bits & 0x007f_ffffn;
  const target = exponent <= 3
    ? mantissa >> BigInt(8 * (3 - exponent))
    : mantissa << BigInt(8 * (exponent - 3));
  requireFact((bits & 0x0080_0000n) === 0n && target > 0n && target < (1n << 256n),
    'Invalid native compact target');
  requireFact(
    header.prev_id === summary.prevId && wire.subarray(0, 32).toString('hex') === summary.prevId &&
    bits === BigInt(wire.readUInt32LE(32)) &&
    uint(header.time) === BigInt(summary.time) && wire.readUIntLE(36, 6) === summary.time &&
    uint(header.nonce) === wire.readBigUInt64LE(42) &&
    header.version === '2' && wire.readUInt32LE(50) === 2 &&
    uint(header.size) === summary.size && wire.readBigUInt64LE(54) === summary.size &&
    uint(header.height) === summary.height && wire.readBigUInt64LE(62) === summary.height &&
    hash(header.tx_root) === wire.subarray(70, 102).toString('hex') &&
    hash(header.state_root) === wire.subarray(102, 134).toString('hex'),
    'Native header fields disagree with wire bytes',
  );
  return bits;
}

function exactPage(data, count, terminal) {
  requireFact(Array.isArray(data.items) && data.items.length === count && data.exhausted === terminal,
    'Incomplete or contradictory native page');
  if (terminal) requireFact(data.next_cursor === null, 'Terminal native page has a cursor');
  else opaque(data.next_cursor);
  return data.items;
}

function pinnedRoute(path, token, query = {}) {
  return path + '?' + new URLSearchParams({...query, snapshot_token: token});
}

function coinbaseSummary(item, block, tipHeight) {
  const tx = record(item);
  const location = record(tx.location);
  requireFact(tx.status === 'confirmed' && uint(tx.confirmations) === tipHeight - block.height + 1n &&
    location.block_id === block.blockId && uint(location.height) === block.height &&
    location.tx_index === '0' && tx.input_count === '1', 'Invalid native coinbase location or input count');
  const txid = hash(tx.txid);
  const txhash = hash(tx.txhash);
  const outputCount = uint(tx.output_count, U32_MAX);
  requireFact(txid !== ZERO_HASH && txhash !== ZERO_HASH && outputCount > 0n,
    'Invalid native coinbase transaction');
  return {txid, txhash, outputCount};
}

function validateCoinbaseInput(value, block) {
  const input = record(value);
  // Chronik serves coinbase inputs as mined: prev_txid is the parent block ID
  // (zero hash for genesis) and prev_index is the block height.
  const matchesBlock = input.prev_txid === block.prevId && uint(input.prev_index, U32_MAX) === block.height;
  requireFact(input.input_index === '0' && input.kind === 'coinbase' && input.flags === '2' &&
    matchesBlock && input.sequence === U32_MAX.toString() && input.path_index === null &&
    input.witness_count === '0' && record(input.resolved_coin).availability === 'not_applicable',
    'First native transaction is not a qualified coinbase');
}

function validateCoinbaseOutput(value, tx, block, index) {
  const output = record(value);
  const creation = record(output.creation);
  requireFact(output.txid === tx.txid && output.out_idx === String(index) &&
    creation.txid === tx.txid && creation.txhash === tx.txhash &&
    creation.block_id === block.blockId && uint(creation.height) === block.height && creation.tx_index === '0',
    'Native coinbase output identity mismatch');
  const amount = uint(output.value, MAX_MONEY_ATOMS);
  const flags = Number(uint(output.flags, 5n));
  const token = (flags & 1) !== 0;
  const burned = (flags & 2) !== 0;
  const state = (flags & 4) !== 0;
  requireFact(output.has_token === token && output.is_burn === burned && output.has_state === state &&
    (hash(output.token_id) !== ZERO_HASH) === token && (hash(output.state_root) !== ZERO_HASH) === state,
    'Native coinbase output flags disagree with record');
  requireFact(Array.isArray(output.branches) && output.branches.length >= 1 && output.branches.length <= MAX_OUTPUT_BRANCHES,
    'Invalid native coinbase output branches');
  output.branches.forEach(hash);
  requireFact(Array.isArray(output.paths) && output.paths.length <= MAX_OUTPUT_PATHS &&
    (burned ? output.paths.length === 0 : output.paths.length >= 1), 'Invalid native coinbase output paths');
  for (const path of output.paths) {
    requireFact(Array.isArray(path) && path.length >= 1 && path.length <= MAX_OUTPUT_BRANCHES,
      'Invalid native coinbase branch path');
    let previous = -1n;
    for (const index of path) {
      const position = uint(index, BigInt(output.branches.length - 1));
      requireFact(position > previous, 'Unordered native coinbase branch path');
      previous = position;
    }
  }
  // This amount identifies an ordinary native output only. It does not
  // establish its recipient's role, the subsidy, or a fee allocation.
  return flags === 0 ? amount : null;
}

async function collectCoinbasePayout(get, txPath, tx, block) {
  // Bound native output reads independently of untrusted transaction counts.
  // An unsupported shape leaves the gross payout unknown, never partially summed.
  if (tx.outputCount > MAX_COINBASE_OUTPUTS) return null;
  const totalOutputs = Number(tx.outputCount);
  const pageSize = Math.min(COINBASE_PAGE_SIZE, totalOutputs);
  const cursors = new Set();
  let index = 0;
  let cursor;
  let total = 0n;
  let qualified = true;
  while (index < totalOutputs) {
    const query = {page_size: String(pageSize)};
    if (cursor !== undefined) query.cursor = cursor;
    const page = await get(txPath + '/outputs', query);
    const count = Math.min(pageSize, totalOutputs - index);
    const terminal = index + count === totalOutputs;
    for (const output of exactPage(page, count, terminal)) {
      const amount = validateCoinbaseOutput(output, tx, block, index++);
      if (amount === null) qualified = false;
      else total += amount;
    }
    if (!terminal) {
      cursor = page.next_cursor;
      requireFact(!cursors.has(cursor), 'Native coinbase output cursor repeats');
      cursors.add(cursor);
    }
  }
  if (!qualified) return null;
  requireFact(total <= MAX_NATIVE_AMOUNT_SUM, 'Native coinbase payout sum exceeds its arithmetic range');
  return total;
}

function waitWithSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, {once: true});
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/**
 * read(route, signal) must resolve parsed successful native JSON from one
 * caller-pinned origin/prefix, imposing its own bounded HTTP response size.
 * Each collect opens a fresh observation. Concurrent callers may join the
 * same pinned work while each retains its independent cancellation.
 */
export function createOracleSource({read, binding, blockOne, maxCacheEntries = 2048,
  concurrency = 1, timeoutMs = 45000} = {}) {
  requireFact(typeof read === 'function', 'Missing native read callback');
  const expectedBinding = readBinding(binding);
  const expectedBlockOne = hash(blockOne);
  requireFact(expectedBlockOne !== ZERO_HASH && expectedBlockOne !== expectedBinding.genesis,
    'Missing independent native block-one checkpoint');
  requireFact(Number.isInteger(maxCacheEntries) && maxCacheEntries >= 1 && maxCacheEntries <= 4096 &&
    Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= 16 &&
    Number.isInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= 120000, 'Invalid oracle source limits');

  const cache = new Map();
  const inFlight = new Map();
  let opening;

  function remember(value) {
    const key = value.summary.blockId;
    const previous = cache.get(key);
    if (previous) {
      sameSummary(previous.summary, value.summary);
      requireFact(sameFields(previous.metric, value.metric, METRIC_FIELDS),
        'Immutable native oracle block metrics changed');
    }
    cache.delete(key);
    cache.set(key, value);
    while (cache.size > maxCacheEntries) cache.delete(cache.keys().next().value);
  }

  // Bound native callback concurrency across all windows and the initial
  // observation. A waiting caller must not acquire a slot after its deadline.
  let reads = 0;
  const queue = [];
  async function callRead(route, signal) {
    signal.throwIfAborted();
    if (reads < concurrency) reads++;
    else {
      await new Promise((resolve, reject) => {
        const abort = () => {
          const index = queue.indexOf(next);
          if (index >= 0) queue.splice(index, 1);
          reject(signal.reason);
        };
        const next = () => {
          signal.removeEventListener('abort', abort);
          resolve();
        };
        queue.push(next);
        signal.addEventListener('abort', abort, {once: true});
      });
    }
    try {
      signal.throwIfAborted();
      return await read(route, signal);
    } finally {
      const next = queue.shift();
      if (next) next(); // Transfer the occupied slot.
      else reads--;
    }
  }

  async function open(signal) {
    const snapshot = readStatus(await callRead('/status', signal), expectedBinding);
    const anchor = readEnvelope(await callRead('/blocks/by-height/1', signal), snapshot);
    const summary = readSummary(anchor.data, 1n, BigInt(snapshot.height));
    requireFact(summary.blockId === expectedBlockOne && summary.prevId === expectedBinding.genesis &&
      (snapshot.height !== '1' || snapshot.tip === expectedBlockOne), 'Native block-one checkpoint mismatch');
    return Object.freeze({snapshot, snapshot_token: anchor.snapshot_token, coverage: anchor.coverage});
  }

  function openShared() {
    if (!opening) {
      const promise = open(AbortSignal.timeout(timeoutMs));
      opening = promise;
      const clear = () => { if (opening === promise) opening = undefined; };
      promise.then(clear, clear);
    }
    return opening;
  }

  async function collectPinned(observation, windowBlocks, signal) {
    const {snapshot, snapshot_token: token} = observation;
    const tipHeight = BigInt(snapshot.height);
    const count = Number(tipHeight >= BigInt(windowBlocks - 1) ? BigInt(windowBlocks) : tipHeight + 1n);
    const get = async (path, query) => readEnvelope(
      await callRead(pinnedRoute(path, token, query), signal), snapshot, token,
    ).data;

    const summaries = [];
    const hashes = new Set();
    let top = tipHeight;
    let expectedHash = snapshot.tip;
    while (summaries.length < count) {
      const pageSize = Math.min(PAGE_SIZE, count - summaries.length);
      const lower = top - BigInt(pageSize - 1);
      const page = await get('/blocks', {before_height: (top + 1n).toString(), page_size: String(pageSize)});
      for (const item of exactPage(page, pageSize, lower === 0n)) {
        const summary = readSummary(item, top, tipHeight);
        requireFact(summary.blockId === expectedHash && !hashes.has(summary.blockId),
          'Native block window ancestry breaks');
        if (top === 0n) requireFact(summary.blockId === expectedBinding.genesis && summary.prevId === ZERO_HASH,
          'Native genesis mismatch');
        else if (top === 1n) requireFact(summary.blockId === expectedBlockOne && summary.prevId === expectedBinding.genesis,
          'Native block-one checkpoint mismatch');
        else requireFact(summary.prevId !== ZERO_HASH, 'Invalid non-genesis native parent');
        summaries.push(summary);
        hashes.add(summary.blockId);
        expectedHash = summary.prevId;
        top--;
      }
    }

    const results = new Array(summaries.length);
    let nextIndex = 0;
    async function worker() {
      while (nextIndex < summaries.length) {
        signal.throwIfAborted();
        const index = nextIndex++;
        const summary = summaries[index];
        const prior = cache.get(summary.blockId);
        if (prior) {
          sameSummary(prior.summary, summary);
          remember(prior);
          results[index] = prior;
          continue;
        }
        const blockPath = '/blocks/' + summary.blockId;
        const bits = readHeader(await get(blockPath), summary, tipHeight);
        const firstTx = exactPage(await get(blockPath + '/transactions', {page_size: '1'}), 1, summary.txCount === 1n)[0];
        const tx = coinbaseSummary(firstTx, summary, tipHeight);
        const txPath = '/transactions/by-id/' + tx.txid;
        validateCoinbaseInput(exactPage(await get(txPath + '/inputs', {page_size: '1'}), 1, true)[0], summary);
        const grossNativeCoinbasePayoutAtoms = await collectCoinbasePayout(get, txPath, tx, summary);
        const coinbasePayoutAtoms = tx.outputCount === 1n ? grossNativeCoinbasePayoutAtoms : null;
        const metric = Object.freeze({
          blockId: summary.blockId, prevId: summary.prevId, height: summary.height, bits, time: summary.time,
          nonCoinbaseTxCount: Number(summary.txCount - 1n), coinbasePayoutAtoms,
          singleNativeCoinbasePayout: coinbasePayoutAtoms !== null, grossNativeCoinbasePayoutAtoms,
        });
        const verified = Object.freeze({summary, metric});
        signal.throwIfAborted();
        // Immutable facts may warm the cache across interrupted windows.
        // A later collection still has to prove current canonical ancestry.
        remember(verified);
        results[index] = verified;
      }
    }
    await Promise.all(Array.from({length: Math.min(concurrency, summaries.length)}, worker));

    // An otherwise immutable cache cannot qualify stale chain membership.
    // Check the exact pinned tip again, then the unpinned source status.
    const tip = await get('/blocks/by-height/' + snapshot.height);
    sameSummary(readSummary(tip, tipHeight, tipHeight), summaries[0]);
    const current = readStatus(await callRead('/status', signal), expectedBinding);
    requireFact(sameFields(current, snapshot, SNAPSHOT_FIELDS), 'Native source changed before publication');
    signal.throwIfAborted();

    // Keep the most recent blocks when a configured cache is smaller than
    // the verified window.
    for (let i = results.length - 1; i >= 0; i--) remember(results[i]);

    return Object.freeze({
      ...observation, blocksAsc: Object.freeze(results.map(value => value.metric).reverse()),
    });
  }

  async function collect({windowBlocks, signal} = {}) {
    requireFact(Number.isInteger(windowBlocks) && windowBlocks >= 1 && windowBlocks <= MAX_WINDOW,
      'windowBlocks must be in 1..720');
    signal?.throwIfAborted();
    const observation = await waitWithSignal(openShared(), signal);
    const key = JSON.stringify([observation.snapshot_token, observation.snapshot, windowBlocks]);
    let pending = inFlight.get(key);
    if (!pending) {
      requireFact(inFlight.size < MAX_PENDING_WINDOWS, 'Native oracle reader is busy');
      const controller = new AbortController();
      const combined = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]);
      pending = collectPinned(observation, windowBlocks, combined);
      inFlight.set(key, pending);
      const clear = () => {
        controller.abort(); // Stop any remaining sibling reads after failure.
        if (inFlight.get(key) === pending) inFlight.delete(key);
      };
      pending.then(clear, clear);
    }
    return waitWithSignal(pending, signal);
  }

  return Object.freeze({collect});
}
