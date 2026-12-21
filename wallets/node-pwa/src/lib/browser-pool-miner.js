import { BrowserMiner } from './browser-miner.js';
import { encodeLotusRpcHash } from './lotus-rpc-hash.js';
import { hexToBytes, meetsTarget } from './mining-hashes.js';
import { POOL_JOB_RETRY, poolTerms, assertPoolTerms, decodePoolJob, validatePoolCandidate } from './pool-mining.js';
import { HttpError, NetworkError, RPC_IN_WARMUP, RpcError } from './rpc.js';

const retryDelays = [250, 750, 1500, 3000, 6000, 15_000];
const DEFAULT_SHARE_TIMEOUT_MS = 15_000;
const JOB_REFRESH_MS = 5000;
const MAX_PENDING_SHARES = 16;

export class RetryablePoolWorkError extends Error {
  constructor(message, retryAfterMs = 0) {
    super(message);
    this.retryAfterMs = retryAfterMs;
  }
}

function transientPoolError(error) {
  if (error instanceof RetryablePoolWorkError) return error;
  if (error instanceof NetworkError || (error instanceof HttpError && [429, 502, 503, 504].includes(error.status))
      || (error instanceof RpcError && error.code === RPC_IN_WARMUP)) {
    return new RetryablePoolWorkError(error.message, error.retryAfterMs);
  }
  return null;
}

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
    this.jobRefreshMs = options.jobRefreshMs ?? JOB_REFRESH_MS;
    this.intensity = 100;
  }
  stop(reason) {
    const unsubscribe = this.session?.unsubscribeJobs;
    this.session = null;
    unsubscribe?.();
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
    this.resetHashStats();
    this.poolBlocksFound = null;
    this.controller = new AbortController();
    const session = {
      signal: this.controller.signal, operations: Promise.resolve(), dispatches: new Map(),
      dispatchId: 0, shares: [], shareRevision: 0, shareFailures: 0, pausedUntil: 0,
      sseActive: false, unsubscribeJobs: null,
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
      this.startJobSubscription(session, this.generation);
      await this.next(this.generation);
    } catch (error) {
      if (session === this.session) this.stop(error.message);
    }
  }
  deferPool(session, error, failures) {
    const retryDelay = retryDelays[Math.min(failures, retryDelays.length - 1)];
    const delay = Math.min(2 ** 31 - 1, Math.max(retryDelay, error.retryAfterMs));
    session.pausedUntil = Math.max(session.pausedUntil, performance.now() + delay);
    this.onState({ running: true, status: 'Waiting for fresh pool work…' });
  }
  async waitForPool(session) {
    while (session === this.session && performance.now() < session.pausedUntil) {
      if (!await waitForRetry(session.pausedUntil - performance.now(), session.signal)) return false;
    }
    return session === this.session;
  }
  async retryWork(session, action) {
    for (let failures = 0; await this.waitForPool(session); failures++) {
      try {
        return await action();
      } catch (error) {
        if (session !== this.session) return;
        const retry = transientPoolError(error);
        if (!retry) throw error;
        this.deferPool(session, retry, failures);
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
    const result = session.operations.then(async () => {
      if (await this.waitForPool(session)) return action();
    });
    session.operations = result.catch(() => {});
    return result;
  }
  schedulePoll(session, generation) {
    if (session !== this.session || session.sseActive || session.refresh) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.next(generation).catch(error => {
        if (session === this.session) this.stop(error.message);
      });
    }, this.jobRefreshMs);
  }
  startJobSubscription(session, generation) {
    if (typeof this.rpc.subscribeJobs !== 'function') return;
    session.sseActive = true;
    const unsubscribe = this.rpc.subscribeJobs({
      signal: session.signal,
      onJob: raw => {
        if (session !== this.session || generation !== this.generation) return;
        this.applyPushedJob(session, raw).catch(error => {
          if (session === this.session) this.stop(error.message);
        });
      },
      onTipChanged: () => {
        if (session !== this.session || generation !== this.generation) return;
        this.next(generation).catch(error => {
          if (session === this.session) this.stop(error.message);
        });
      },
      onFallback: () => {
        if (session !== this.session || generation !== this.generation) return;
        session.sseActive = false;
        session.unsubscribeJobs = null;
        this.schedulePoll(session, generation);
      },
      onError: error => {
        if (session === this.session) this.stop(error.message);
      },
    });
    if (session === this.session && session.sseActive && typeof unsubscribe === 'function') {
      session.unsubscribeJobs = unsubscribe;
    }
  }
  async applyPushedJob(session, raw) {
    if (session !== this.session || session.dispatches.size > 1) return;
    if (this.beforeJob) await this.retryWork(session, this.beforeJob);
    if (session !== this.session) return;
    const issued = await this.poolAction(session, async () => {
      if (session !== this.session || session.dispatches.size > 1) return false;
      const dispatch = session.dispatch;
      const isWinningShare = share => share?.blockCandidate && meetsTarget(share.digest, dispatch.target);
      if (dispatch && !dispatch.paused &&
          (isWinningShare(session.queuedSubmission) || session.shares.some(isWinningShare))) return false;
      if (raw?.code === POOL_JOB_RETRY) return false;
      const work = decodePoolJob(raw, this.descriptor, this.workerId, this.terms, this.rpcHashOrder);
      if (dispatch && !dispatch.paused &&
          dispatch.work.jobId === work.jobId &&
          dispatch.work.raw.header_hex === work.raw.header_hex &&
          work.target.every((byte, index) => byte === dispatch.target[index])) {
        return false;
      }
      this.dispatchWork(session, work);
      return true;
    });
    if (!issued || session !== this.session) return;
    if (!session.stats) {
      const dispatch = session.dispatch;
      session.stats = this.updatePoolStats(session, dispatch).catch(error => {
        if (session === this.session) this.stop(error.message);
      }).finally(() => { session.stats = null; });
    }
  }
  next(generation) {
    const session = this.session;
    if (!session || generation !== this.generation) return;
    if (session.refresh) return session.refresh;
    clearTimeout(this.timer);
    session.refresh = this.refreshJob(session).finally(() => {
      session.refresh = null;
      if (session !== this.session) return;
      this.schedulePoll(session, generation);
    });
    return session.refresh;
  }
  async refreshJob(session) {
    // The worker has not acknowledged the previous handoff yet.
    if (session.dispatches.size > 1) return;
    if (this.beforeJob) await this.retryWork(session, this.beforeJob);
    if (session !== this.session) return;
    const issued = await this.retryWork(session, () => this.poolAction(session, async () => {
      const dispatch = session.dispatch;
      const isWinningShare = share => share?.blockCandidate && meetsTarget(share.digest, dispatch.target);
      // Do not replace a job while a possible block from it is waiting for
      // the one submission slot. Ordinary queued shares can expire on refresh.
      if (dispatch && !dispatch.paused &&
          (isWinningShare(session.queuedSubmission) || session.shares.some(isWinningShare))) return false;
      const raw = await this.call('getminingjob', [this.workerId, false]);
      if (session !== this.session) return;
      if (raw?.code === POOL_JOB_RETRY) throw new RetryablePoolWorkError('Waiting for fresh pool work…');
      const work = decodePoolJob(raw, this.descriptor, this.workerId, this.terms, this.rpcHashOrder);
      this.dispatchWork(session, work);
      return true;
    }));
    if (!issued || session !== this.session) return;
    if (!session.stats) {
      const dispatch = session.dispatch;
      session.stats = this.updatePoolStats(session, dispatch).catch(error => {
        if (session === this.session) this.stop(error.message);
      }).finally(() => { session.stats = null; });
    }
  }
  async updatePoolStats(session, dispatch) {
    const revision = session.shareRevision;
    let info, stats;
    try {
      if (!await this.waitForPool(session)) return;
      [info, stats] = await Promise.all([this.call('getpoolinfo'), this.call('getpoolworker', [this.workerId])]);
    } catch (error) {
      if (session !== this.session) return;
      const retry = transientPoolError(error);
      if (!retry) throw error;
      this.deferPool(session, retry, 0);
      return;
    }
    if (session !== this.session || dispatch !== session.dispatch) return;
    poolTerms(info);
    assertPoolTerms(info, this.terms);
    const { accepted_shares, rejected_shares } = stats;
    this.onState({ poolInfo: info, poolJobPayout: dispatch.work.payout, ...(revision === session.shareRevision && {
      workerStats: stats, acceptedShares: accepted_shares, rejectedShares: rejected_shares,
    }) });
    if (revision === session.shareRevision) this.observePoolBlocks(info);
  }
  dispatchWork(session, work) {
    const cursorKey = `${this.descriptor.chainid}:${this.workerId}:${work.raw.header_hex.toLowerCase()}`;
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
        nonceStart: first.toString(), nonceEnd: work.nonceEnd.toString(), continueOnCandidate: true, candidateLimit: MAX_PENDING_SHARES },
    });
  }
  async handleWorkerMessage(session, data) {
    if (session !== this.session) return;
    try {
      if (data.type === 'error') throw new Error(data.message);
      if (data.type === 'adapter') {
        if (typeof data.gpu === 'string' && data.gpu) this.onState({ gpuAdapter: data.gpu });
        return;
      }
      if (!['progress', 'candidate', 'candidates', 'retired', 'exhausted'].includes(data.type)) throw new Error('Invalid GPU pool response.');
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
      if (data.type === 'retired' || data.type === 'exhausted') {
        session.dispatches.delete(dispatch.id);
        if (dispatch === session.dispatch && dispatch.paused) this.onState({ hashRate: 0 });
        if (data.type === 'exhausted' && dispatch === session.dispatch) await this.next(this.generation);
        return;
      }
      if (dispatch !== session.dispatch || dispatch.paused) return;
      const nonces = data.type === 'candidate' ? [data.nonce] : data.nonces;
      for (const value of nonces) {
        const nonce = BigInt(value);
        if (nonce < first || nonce >= this.cursor) throw new Error('GPU pool candidate is outside its completed dispatch.');
        const candidate = validatePoolCandidate({ ...work, target: dispatch.loosest }, nonce);
        if (!meetsTarget(candidate.digest, dispatch.target)) continue;
        if (session.shares.length === MAX_PENDING_SHARES) {
          let weakest = 0;
          for (let index = 1; index < session.shares.length; index++) {
            if (!meetsTarget(session.shares[index].digest, session.shares[weakest].digest)) weakest = index;
          }
          if (!meetsTarget(candidate.digest, session.shares[weakest].digest)) continue;
          session.shares.splice(weakest, 1);
        }
        session.shares.push(candidate);
      }
      await this.submitShares(session);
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
  retireDispatch(session, dispatch) {
    if (dispatch !== session.dispatch) return;
    session.shares.length = 0;
    dispatch.paused = true;
    this.onState({ hashRate: 0 });
    this.worker.postMessage({ type: 'pause', dispatchId: dispatch.id });
  }
  async submitShares(session) {
    if (session.submitting) return;
    session.submitting = true;
    try {
      while (session.shares.length && session === this.session) {
        const dispatch = session.dispatch;
        const winner = session.shares.findIndex(share => share.blockCandidate);
        const [candidate] = session.shares.splice(Math.max(0, winner), 1);
        const { work } = dispatch;
        session.queuedSubmission = candidate;
        let result;
        try {
          result = await this.poolAction(session, async () => {
            session.queuedSubmission = null;
            if (dispatch !== session.dispatch || dispatch.paused || !meetsTarget(candidate.digest, dispatch.target)) return;
            let reply;
            try {
              reply = await submitWithTimeout(signal => this.rpc.call('submitminingshare',
                [work.jobId, this.workerId, candidate.nonce], { signal }), this.shareTimeoutMs, session.signal);
            } catch (error) {
              const retry = transientPoolError(error);
              if (retry && session === this.session) {
                this.retireDispatch(session, dispatch);
                this.deferPool(session, retry, session.shareFailures++);
              }
              throw error;
            }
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
          if (!transientPoolError(error)) throw error;
          // An ambiguous submission is never sent again. Start from a new job
          // after the pause, keeping the same GPU device and nonce cursor.
          await this.next(this.generation);
          continue;
        }
        if (session !== this.session || !result) continue;
        session.shareFailures = 0;
        this.onState({ shareResult: result, acceptedShares: result.accepted_shares, rejectedShares: result.rejected_shares });
        if (result.block_found) {
          if (this.poolBlocksFound !== null) this.poolBlocksFound++;
          // The wallet can check confirmation while the miner switches to fresh work.
          void Promise.resolve().then(() => {
            if (session === this.session) return this.onBlock(result);
          }).catch(() => {
            // A failed wallet refresh must not stop mining.
          });
        }
        if (!result.accepted && !['job-not-found', 'high-hash'].includes(result.reason)) {
          throw new Error(`Pool rejected share: ${result.reason}`);
        }
        const staleTarget = !result.accepted && result.reason === 'high-hash' && !result.share_target;
        if ((result.block_found || result.reason === 'job-not-found' || staleTarget) && dispatch === session.dispatch) {
          this.retireDispatch(session, dispatch);
          await this.next(this.generation);
        }
      }
    } finally {
      session.submitting = false;
    }
  }
}
