import { BrowserMiner } from './browser-miner.js';
import { encodeLotusRpcHash } from './lotus-rpc-hash.js';
import { poolTerms, assertPoolTerms, decodePoolJob, validatePoolCandidate } from './pool-mining.js';
import { RPC_IN_WARMUP, RpcError } from './rpc.js';

const retryDelays = [250, 750, 1500];
const DEFAULT_SHARE_TIMEOUT_MS = 15_000;

export class RetryablePoolWorkError extends Error {}

function withTimeout(promise, ms, signal) {
  if (!ms || ms <= 0) return promise;
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn(val);
    };
    const onAbort = () => done(reject, new RetryablePoolWorkError('Pool share submission aborted.'));
    const timer = setTimeout(() => done(reject, new RetryablePoolWorkError('Pool share submission timed out.')), ms);
    signal?.addEventListener('abort', onAbort, { once: true });
    promise.then(
      val => done(resolve, val),
      err => done(reject, err),
    );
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

// Same worker/session/stats ownership as solo mining. Every new dispatch uses
// fresh pool work, including the current VarDiff target after each submission.
export class BrowserPoolMiner extends BrowserMiner {
  constructor(options) {
    super(options);
    this.cursors = options.nonceCursors ?? new Map();
    this.beforeJob = options.beforeJob;
    this.onPoolBlock = options.onPoolBlock ?? (() => {});
    this.shareTimeoutMs = options.shareTimeoutMs ?? DEFAULT_SHARE_TIMEOUT_MS;
    this.intensity = 100;
  }
  setIntensity(value) {
    if (!Number.isInteger(value) || value < 1 || value > 100) throw new Error('Invalid mining intensity.');
    this.intensity = value;
    this.worker?.postMessage({ type: 'intensity', value });
  }
  async start(workerId, descriptor, reviewedTerms) {
    this.stop();
    this.workerId = workerId; this.descriptor = descriptor; this.terms = reviewedTerms;
    this.cursor = null; this.prefix = null; this.jobGeneration = 0;
    this.totalHashes = 0; this.started = performance.now();
    this.shareRetryCount = 0;
    this.poolBlocksFound = null;
    this.controller = new AbortController();
    const generation = this.generation;
    this.onState({ running: true, status: 'Checking reviewed pool terms…', hashes: 0, hashRate: 0, acceptedShares: 0, rejectedShares: 0, poolJobPayout: null });
    try {
      const raw = await this.retryWork(generation, () => this.call('getpoolinfo'));
      if (generation !== this.generation) return;
      poolTerms(raw);
      assertPoolTerms(raw, reviewedTerms);
      this.observePoolBlocks(raw);
      if (generation === this.generation) await this.next(generation);
    } catch (error) { if (generation === this.generation) this.stop(error.message); }
  }
  async retryWork(generation, action) {
    const signal = this.controller.signal;
    for (let retries = 0; generation === this.generation; retries++) {
      try {
        return await action();
      } catch (error) {
        if (generation !== this.generation) return;
        if (!(error instanceof RetryablePoolWorkError) || retries === retryDelays.length) throw error;
        this.onState({ running: true, status: 'Waiting for fresh pool work…' });
        if (!await waitForRetry(retryDelays[retries], signal)) return;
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
  async next(generation) {
    if (generation !== this.generation) return;
    const jobGeneration = ++this.jobGeneration;
    this.worker?.terminate(); this.worker = null; clearTimeout(this.timer);
    if (this.beforeJob) await this.retryWork(generation, this.beforeJob);
    if (generation !== this.generation || jobGeneration !== this.jobGeneration) return;
    const response = await this.retryWork(generation, () => Promise.all([
      this.call('getminingjob', [this.workerId, false]).catch(error => {
        if (error instanceof RpcError && error.code === RPC_IN_WARMUP) {
          throw new RetryablePoolWorkError(error.message);
        }
        throw error;
      }),
      this.call('getpoolinfo'),
    ]));
    if (generation !== this.generation || jobGeneration !== this.jobGeneration) return;
    const [raw, info] = response;
    poolTerms(info);
    assertPoolTerms(info, this.terms);
    const work = decodePoolJob(raw, this.descriptor, this.workerId, this.terms, this.rpcHashOrder);
    const stats = await this.retryWork(generation, () => this.call('getpoolworker', [this.workerId]));
    if (generation !== this.generation || jobGeneration !== this.jobGeneration) return;
    this.onState({ poolInfo: info, workerStats: stats, acceptedShares: stats.accepted_shares, rejectedShares: stats.rejected_shares });
    this.observePoolBlocks(info);
    if (generation !== this.generation || jobGeneration !== this.jobGeneration) return;
    const cursorKey = `${this.descriptor.chainid}:${this.workerId}:${raw.nonce_prefix}`;
    if (this.prefix !== raw.nonce_prefix) { this.prefix = raw.nonce_prefix; this.cursor = this.cursors.get(cursorKey) ?? work.nonceStart; }
    if (this.cursor >= work.nonceEnd) throw new Error('Assigned pool nonce range exhausted. Stop and use a new worker name.');
    const first = this.cursor;
    this.lastHashes = 0;
    const worker = this.createWorker(); this.worker = worker;
    const current = () => generation === this.generation && jobGeneration === this.jobGeneration && worker === this.worker;
    this.onState({ running: true, status: 'Hashing pool shares with WebGPU', poolJobPayout: work.payout });
    worker.onmessage = async ({ data }) => {
      if (!current()) return;
      try {
        if (data.type === 'error') throw new Error(data.message);
        if (!['progress', 'candidate', 'exhausted'].includes(data.type)) throw new Error('Invalid GPU pool response.');
        this.updateStats(data);
        if (first + BigInt(data.hashes) > work.nonceEnd) throw new Error('Invalid GPU pool hash counter.');
        this.cursor = first + BigInt(data.hashes);
        this.cursors.set(cursorKey, this.cursor);
        if (this.cursors.size > 100) this.cursors.delete(this.cursors.keys().next().value);
        if (data.type === 'progress') return;
        if (data.type === 'exhausted') {
          clearTimeout(this.timer); worker.terminate(); this.worker = null;
          await this.next(generation);
          return;
        }
        if (data.type === 'candidate') {
          const candidate = validatePoolCandidate(work, BigInt(data.nonce));
          if (BigInt(data.nonce) < first || BigInt(data.nonce) >= this.cursor) throw new Error('GPU pool candidate is outside its completed dispatch.');
          let result;
          try {
            result = await withTimeout(
              this.call('submitminingshare', [work.jobId, this.workerId, candidate.nonce]),
              this.shareTimeoutMs,
              this.controller?.signal,
            );
          } catch (error) {
            if (!current()) return;
            if (!(error instanceof RetryablePoolWorkError) || this.shareRetryCount === retryDelays.length) throw error;
            this.shareRetryCount++;
            clearTimeout(this.timer); worker.terminate(); this.worker = null;
            this.onState({ running: true, status: 'Waiting for fresh pool work…' });
            if (await waitForRetry(retryDelays[this.shareRetryCount - 1], this.controller.signal) && jobGeneration === this.jobGeneration) {
              await this.next(generation);
            }
            return;
          }
          if (generation !== this.generation) return;
          if (jobGeneration === this.jobGeneration) this.shareRetryCount = 0;
          if (typeof result?.accepted !== 'boolean' || typeof result.block_found !== 'boolean') throw new Error('Invalid pool share response.');
          if (result.block_found && (!result.accepted || !candidate.blockCandidate ||
              result.block_hash !== encodeLotusRpcHash(candidate.digest, work.descriptor.algorithm, this.rpcHashOrder))) {
            throw new Error('The pool reported a block that does not match this share.');
          }
          this.onState({ shareResult: result, acceptedShares: result.accepted_shares, rejectedShares: result.rejected_shares });
          if (result.block_found) {
            if (this.poolBlocksFound !== null) this.poolBlocksFound++;
            if (jobGeneration === this.jobGeneration) {
              clearTimeout(this.timer); worker.terminate(); this.worker = null;
            }
            await this.retryWork(generation, () => this.onBlock(result));
            if (generation === this.generation && jobGeneration === this.jobGeneration) await this.next(generation);
            return;
          }
          if (!result.accepted && !['job-not-found', 'high-hash'].includes(result.reason)) {
            throw new Error(`Pool rejected share: ${result.reason}`);
          }
          const targetChanged = typeof result.share_target === 'string' &&
            result.share_target.toLowerCase() !== String(raw.share_target ?? '').toLowerCase();
          const staleJob = !result.accepted && ['job-not-found', 'high-hash'].includes(result.reason);
          if ((targetChanged || staleJob) && jobGeneration === this.jobGeneration) {
            clearTimeout(this.timer); worker.terminate(); this.worker = null;
            await this.next(generation);
          }
        }
      } catch (error) { if (generation === this.generation && jobGeneration === this.jobGeneration) this.stop(error.message); }
    };
    worker.onerror = (event) => { if (current()) this.stop(event.message || 'GPU pool worker failed.'); };
    worker.postMessage({ type: 'start', intensity: this.intensity, work: { descriptor: work.descriptor, header: work.header, target: work.target, chainid: work.chainid,
      nonceStart: first.toString(), nonceEnd: work.nonceEnd.toString(), continueOnCandidate: true } });
    this.timer = setTimeout(async () => {
      try { if (current()) await this.next(generation); }
      catch (error) { if (generation === this.generation) this.stop(error.message); }
    }, 5000);
  }
}
