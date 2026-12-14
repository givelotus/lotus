import { BrowserMiner } from './browser-miner.js';
import { encodeLotusRpcHash } from './lotus-rpc-hash.js';
import { hexToBytes, meetsTarget } from './mining-hashes.js';
import { poolTerms, assertPoolTerms, decodePoolJob, validatePoolCandidate } from './pool-mining.js';
import { RPC_IN_WARMUP, RpcError } from './rpc.js';

const retryDelays = [250, 750, 1500];
const DEFAULT_SHARE_TIMEOUT_MS = 15_000;
const JOB_REFRESH_MS = 5000;
const MAX_PENDING_SHARES = 16;

export class RetryablePoolWorkError extends Error {}

function submitWithTimeout(send, timeout, sessionSignal) {
  const controller = new AbortController();
  const cancel = () => controller.abort(sessionSignal.reason);
  if (sessionSignal.aborted) cancel();
  sessionSignal.addEventListener('abort', cancel, { once: true });
  const timer = timeout > 0 ? setTimeout(() => {
    controller.abort(new RetryablePoolWorkError('Pool share submission timed out.'));
  }, timeout) : null;
  return new Promise((resolve, reject) => {
    const signal = controller.signal;
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    send(signal).then(resolve, reject);
  }).finally(() => {
    clearTimeout(timer);
    sessionSignal.removeEventListener('abort', cancel);
  });
}

function waitForRetry(delay, signal) {
  return new Promise(resolve => {
    if (signal.aborted) { resolve(false); return; }
    const complete = () => {
      signal.removeEventListener('abort', cancel);
      resolve(true);
    };
    const cancel = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(complete, delay);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

export class BrowserPoolMiner extends BrowserMiner {
  constructor(options) {
    super(options);
    this.cursors = options.nonceCursors ?? new Map();
    this.beforeJob = options.beforeJob;
    this.onPoolBlock = options.onPoolBlock ?? (() => {});
    this.shareTimeoutMs = options.shareTimeoutMs ?? DEFAULT_SHARE_TIMEOUT_MS;
    this.intensity = 100;
  }
  stop(reason) {
    this.session = null;
    super.stop(reason);
  }
  setIntensity(value) {
    if (!Number.isInteger(value) || value < 1 || value > 100) throw new Error('Invalid mining intensity.');
    this.intensity = value;
    this.worker?.postMessage({ type: 'intensity', value });
  }
  async start(workerId, descriptor, reviewedTerms) {
    this.stop();
    this.workerId = workerId;
    this.descriptor = descriptor;
    this.terms = reviewedTerms;
    this.cursor = null;
    this.totalHashes = 0;
    this.started = performance.now();
    this.poolBlocksFound = null;
    this.controller = new AbortController();
    const session = {
      signal: this.controller.signal, operations: Promise.resolve(), dispatches: new Map(),
      dispatchId: 0, shares: [], shareRevision: 0, shareFailures: 0,
    };
    this.session = session;
    this.onState({ running: true, status: 'Checking reviewed pool terms…', hashes: 0, hashRate: 0,
      acceptedShares: 0, rejectedShares: 0, poolJobPayout: null });
    try {
      const raw = await this.retryWork(session, () => this.call('getpoolinfo'));
      if (session !== this.session) return;
      poolTerms(raw);
      assertPoolTerms(raw, reviewedTerms);
      this.observePoolBlocks(raw);
      await this.next(this.generation);
    } catch (error) {
      if (session === this.session) this.stop(error.message);
    }
  }
  async retryWork(session, action) {
    for (let retries = 0; session === this.session; retries++) {
      try {
        return await action();
      } catch (error) {
        if (session !== this.session) return;
        if (!(error instanceof RetryablePoolWorkError) || retries === retryDelays.length) throw error;
        this.onState({ running: true, status: 'Waiting for fresh pool work…' });
        if (!await waitForRetry(retryDelays[retries], session.signal)) return;
      }
    }
  }
  observePoolBlocks(info) {
    const count = info.blocks_found;
    if (!Number.isSafeInteger(count) || count < 0) return;
    const previous = this.poolBlocksFound;
    this.poolBlocksFound = count;
    if (previous !== null && count > previous) this.onPoolBlock();
  }
  // Both operations can change the pool's target for this worker. Keep their
  // replies ordered while leaving the GPU and statistics reads independent.
  poolAction(session, action) {
    const result = session.operations.then(() => {
      if (session === this.session) return action();
    });
    session.operations = result.catch(() => {});
    return result;
  }
  next(generation) {
    const session = this.session;
    if (!session || generation !== this.generation) return;
    if (session.refresh) return session.refresh;
    clearTimeout(this.timer);
    session.refresh = this.refreshJob(session).finally(() => {
      session.refresh = null;
      if (session !== this.session) return;
      this.timer = setTimeout(() => {
        this.next(generation).catch(error => {
          if (session === this.session) this.stop(error.message);
        });
      }, JOB_REFRESH_MS);
    });
    return session.refresh;
  }
  async refreshJob(session) {
    // The worker has not acknowledged the previous handoff yet.
    if (session.dispatches.size > 1) return;
    if (this.beforeJob) await this.retryWork(session, this.beforeJob);
    if (session !== this.session) return;
    await this.retryWork(session, () => this.poolAction(session, async () => {
      let raw;
      try {
        raw = await this.call('getminingjob', [this.workerId, false]);
      } catch (error) {
        if (error instanceof RpcError && error.code === RPC_IN_WARMUP) throw new RetryablePoolWorkError(error.message);
        throw error;
      }
      if (session !== this.session) return;
      const work = decodePoolJob(raw, this.descriptor, this.workerId, this.terms, this.rpcHashOrder);
      this.dispatchWork(session, work);
    }));
    if (session !== this.session) return;
    const revision = session.shareRevision;
    const [info, stats] = await this.retryWork(session, () => Promise.all([
      this.call('getpoolinfo'), this.call('getpoolworker', [this.workerId]),
    ])) ?? [];
    if (session !== this.session || !info || !stats) return;
    poolTerms(info);
    assertPoolTerms(info, this.terms);
    const { accepted_shares, rejected_shares } = stats;
    this.onState({ poolInfo: info, poolJobPayout: session.dispatch.work.payout, ...(revision === session.shareRevision && {
      workerStats: stats, acceptedShares: accepted_shares, rejectedShares: rejected_shares,
    }) });
    if (revision === session.shareRevision) this.observePoolBlocks(info);
  }
  dispatchWork(session, work) {
    const cursorKey = `${this.descriptor.chainid}:${this.workerId}:${work.raw.nonce_prefix}`;
    const first = this.cursors.get(cursorKey) ?? work.nonceStart;
    if (first >= work.nonceEnd) throw new Error('Assigned pool nonce range exhausted. Stop and use a new worker name.');
    const id = ++session.dispatchId;
    const dispatch = { id, work, first, cursorKey, hashes: 0, target: work.target, loosest: work.target };
    session.dispatch = dispatch;
    session.dispatches.set(id, dispatch);
    session.shares.length = 0;
    const replacing = Boolean(this.worker);
    const worker = this.worker ?? this.createWorker();
    if (!replacing) {
      this.worker = worker;
      worker.onmessage = ({ data }) => this.handleWorkerMessage(session, data);
      worker.onerror = event => {
        if (session === this.session) this.stop(event.message || 'GPU pool worker failed.');
      };
    }
    this.onState({ running: true, status: 'Hashing pool shares with WebGPU', poolJobPayout: work.payout });
    worker.postMessage({
      type: replacing ? 'work' : 'start', intensity: this.intensity,
      work: { dispatchId: id, descriptor: work.descriptor, header: work.header, target: work.target, chainid: work.chainid,
        nonceStart: first.toString(), nonceEnd: work.nonceEnd.toString(), continueOnCandidate: true },
    });
  }
  async handleWorkerMessage(session, data) {
    if (session !== this.session) return;
    try {
      if (data.type === 'error') throw new Error(data.message);
      if (!['progress', 'candidate', 'retired', 'exhausted'].includes(data.type)) throw new Error('Invalid GPU pool response.');
      const dispatch = session.dispatches.get(data.dispatchId);
      if (!dispatch) return;
      const { work } = dispatch;
      const first = BigInt(data.nonceStart);
      if (first < dispatch.first || (dispatch.reportedStart !== undefined && first !== dispatch.reportedStart) ||
          !Number.isSafeInteger(data.hashes) || data.hashes < dispatch.hashes || first + BigInt(data.hashes) > work.nonceEnd) {
        throw new Error('Invalid GPU pool hash counter.');
      }
      dispatch.reportedStart = first;
      this.lastHashes = dispatch.hashes;
      this.updateStats(data);
      dispatch.hashes = data.hashes;
      this.cursor = first + BigInt(data.hashes);
      this.cursors.set(dispatch.cursorKey, this.cursor);
      if (this.cursors.size > 100) this.cursors.delete(this.cursors.keys().next().value);
      if (data.type === 'progress') return;
      if (data.type !== 'candidate') {
        session.dispatches.delete(dispatch.id);
        if (data.type === 'exhausted' && dispatch === session.dispatch) await this.next(this.generation);
        return;
      }
      if (dispatch !== session.dispatch) return;
      const nonce = BigInt(data.nonce);
      if (nonce < first || nonce >= this.cursor) throw new Error('GPU pool candidate is outside its completed dispatch.');
      const candidate = validatePoolCandidate({ ...work, target: dispatch.loosest }, nonce);
      if (!meetsTarget(candidate.digest, dispatch.target)) return;
      if (session.shares.length === MAX_PENDING_SHARES) {
        const ordinaryShare = session.shares.findIndex(share => !share.blockCandidate);
        if (ordinaryShare === -1) return;
        session.shares.splice(ordinaryShare, 1);
      }
      session.shares.push(candidate);
      await this.submitShares(session, dispatch);
    } catch (error) {
      if (session === this.session) this.stop(error.message);
    }
  }
  applyShareTarget(dispatch, hex) {
    if (hex === undefined) return;
    if (typeof hex !== 'string' || !/^[0-9a-f]{64}$/i.test(hex) || /^0+$/.test(hex)) {
      throw new Error('Invalid pool share target.');
    }
    const target = hexToBytes(hex).reverse();
    if (target.every((byte, index) => byte === dispatch.target[index])) return;
    dispatch.target = target;
    if (!meetsTarget(target, dispatch.loosest)) dispatch.loosest = target;
    this.worker.postMessage({ type: 'target', dispatchId: dispatch.id, target });
  }
  async submitShares(session, dispatch) {
    if (session.submitting) return;
    session.submitting = true;
    try {
      while (session.shares.length && session === this.session) {
        dispatch = session.dispatch;
        const candidate = session.shares.shift();
        const { work } = dispatch;
        let result;
        try {
          result = await this.poolAction(session, async () => {
            if (dispatch !== session.dispatch || !meetsTarget(candidate.digest, dispatch.target)) return;
            const reply = await submitWithTimeout(signal => this.rpc.call('submitminingshare',
              [work.jobId, this.workerId, candidate.nonce], { signal }), this.shareTimeoutMs, session.signal);
            if (session !== this.session) return;
            if (typeof reply?.accepted !== 'boolean' || typeof reply.block_found !== 'boolean') throw new Error('Invalid pool share response.');
            if (reply.block_found && (!reply.accepted || !candidate.blockCandidate ||
                reply.block_hash !== encodeLotusRpcHash(candidate.digest, work.descriptor.algorithm, this.rpcHashOrder))) {
              throw new Error('The pool reported a block that does not match this share.');
            }
            this.applyShareTarget(dispatch, reply.share_target);
            session.shareRevision++;
            return reply;
          });
        } catch (error) {
          if (session !== this.session) return;
          if (!(error instanceof RetryablePoolWorkError) || session.shareFailures === retryDelays.length) throw error;
          session.shares.length = 0;
          this.onState({ running: true, status: 'Waiting for fresh pool work…' });
          if (await waitForRetry(retryDelays[session.shareFailures++], session.signal)) await this.next(this.generation);
          continue;
        }
        if (session !== this.session || !result) continue;
        session.shareFailures = 0;
        this.onState({ shareResult: result, acceptedShares: result.accepted_shares, rejectedShares: result.rejected_shares });
        if (result.block_found) {
          if (this.poolBlocksFound !== null) this.poolBlocksFound++;
          await this.retryWork(session, () => this.onBlock(result));
        }
        if (!result.accepted && !['job-not-found', 'high-hash'].includes(result.reason)) {
          throw new Error(`Pool rejected share: ${result.reason}`);
        }
        if ((result.block_found || result.reason === 'job-not-found') && dispatch === session.dispatch) {
          session.shares.length = 0;
          await this.next(this.generation);
        }
      }
    } finally {
      session.submitting = false;
    }
  }
}
