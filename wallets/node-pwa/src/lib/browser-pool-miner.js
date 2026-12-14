import { BrowserMiner } from './browser-miner.js';
import { encodeLotusRpcHash } from './lotus-rpc-hash.js';
import { bytesToHex, meetsTarget } from './mining-hashes.js';
import { poolTerms, assertPoolTerms, decodePoolJob, decodePoolShareTarget, validatePoolCandidate } from './pool-mining.js';
import { RPC_IN_WARMUP, RpcError } from './rpc.js';

const retryDelays = [250, 750, 1500];
const DEFAULT_SHARE_TIMEOUT_MS = 15_000;
const JOB_REFRESH_MS = 5000;
// Shares found while one is in flight wait their turn. Past this many the
// oldest go: during the pool's opening ramp they would miss its target anyway.
const MAX_PENDING_SHARES = 16;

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
    this.pendingShares = [];
  }
  stop(reason) {
    this.pendingShares = []; this.submitGeneration = null; this.dispatch = null;
    super.stop(reason);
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
    this.shareTarget = null; this.targetEpoch = 0; this.issuedJobId = null;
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
  // The pool's target belongs to the worker, not to a job: a reply that
  // changes it re-aims the running dispatch instead of replacing it.
  applyShareTarget(hex) {
    if (typeof hex !== 'string') return;
    const target = decodePoolShareTarget(hex);
    ++this.targetEpoch;
    if (this.shareTarget && bytesToHex(target) === bytesToHex(this.shareTarget)) return;
    this.shareTarget = target;
    const dispatch = this.dispatch;
    if (!dispatch) return;
    if (!meetsTarget(target, dispatch.loosest)) dispatch.loosest = target;
    dispatch.worker.postMessage({ type: 'target', target });
  }
  retire() {
    clearTimeout(this.timer);
    this.worker?.terminate(); this.worker = null; this.dispatch = null;
  }
  async retryAfterShare(generation) {
    if (this.shareRetryCount === retryDelays.length) return false;
    const delay = retryDelays[this.shareRetryCount++];
    this.pendingShares.length = 0;
    this.retire();
    this.onState({ running: true, status: 'Waiting for fresh pool work…' });
    if (await waitForRetry(delay, this.controller.signal)) await this.next(generation);
    return true;
  }
  // One submission at a time, in the order found. The GPU keeps hashing the
  // whole while; a share the pool's newer target no longer admits is dropped
  // here instead of being sent to be refused.
  async submitShares(generation) {
    if (this.submitGeneration === generation) return;
    this.submitGeneration = generation;
    try {
      while (this.pendingShares.length && generation === this.generation) {
        const { work, candidate } = this.pendingShares.shift();
        // A pool adapter may take shares only for the job it issued last.
        if (work.jobId !== this.issuedJobId || !meetsTarget(candidate.digest, this.shareTarget)) continue;
        let result;
        try {
          result = await withTimeout(
            this.call('submitminingshare', [work.jobId, this.workerId, candidate.nonce]),
            this.shareTimeoutMs,
            this.controller?.signal,
          );
        } catch (error) {
          if (generation !== this.generation) return;
          if (!(error instanceof RetryablePoolWorkError)) throw error;
          // Its job was replaced while it was on its way: nothing to recover.
          if (work.jobId !== this.issuedJobId) continue;
          if (!await this.retryAfterShare(generation)) throw error;
          continue;
        }
        if (generation !== this.generation) return;
        // A reply for a job since replaced says nothing about the work in hand.
        const live = this.dispatch?.work.jobId === work.jobId;
        if (live) this.shareRetryCount = 0;
        if (typeof result?.accepted !== 'boolean' || typeof result.block_found !== 'boolean') throw new Error('Invalid pool share response.');
        if (result.block_found && (!result.accepted || !candidate.blockCandidate ||
            result.block_hash !== encodeLotusRpcHash(candidate.digest, work.descriptor.algorithm, this.rpcHashOrder))) {
          throw new Error('The pool reported a block that does not match this share.');
        }
        this.onState({ shareResult: result, acceptedShares: result.accepted_shares, rejectedShares: result.rejected_shares });
        if (result.block_found) {
          if (this.poolBlocksFound !== null) this.poolBlocksFound++;
          if (live) { this.pendingShares.length = 0; this.retire(); }
          await this.retryWork(generation, () => this.onBlock(result));
          if (live) await this.next(generation);
          continue;
        }
        if (!result.accepted && !['job-not-found', 'high-hash'].includes(result.reason)) {
          throw new Error(`Pool rejected share: ${result.reason}`);
        }
        this.applyShareTarget(result.share_target);
        // The pool no longer holds this job: nothing found on it can count.
        if (result.reason === 'job-not-found' && live) await this.next(generation);
      }
    } catch (error) {
      if (generation === this.generation) this.stop(error.message);
    } finally {
      if (this.submitGeneration === generation) this.submitGeneration = null;
    }
  }
  async next(generation) {
    if (generation !== this.generation) return;
    const jobGeneration = ++this.jobGeneration;
    clearTimeout(this.timer);
    const targetEpoch = this.targetEpoch;
    // The dispatch in hand keeps hashing its job until the next one is ready:
    // fetching work costs several round trips and must not idle the GPU.
    if (this.beforeJob) await this.retryWork(generation, this.beforeJob);
    if (generation !== this.generation || jobGeneration !== this.jobGeneration) return;
    const response = await this.retryWork(generation, () => Promise.all([
      this.call('getminingjob', [this.workerId, false]).then(job => {
        if (generation === this.generation) this.issuedJobId = job?.job_id;
        return job;
      }, error => {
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
    const cursorKey = `${this.descriptor.chainid}:${this.workerId}:${raw.nonce_prefix}`;
    if (this.prefix !== raw.nonce_prefix) { this.prefix = raw.nonce_prefix; this.cursor = this.cursors.get(cursorKey) ?? work.nonceStart; }
    if (this.cursor >= work.nonceEnd) throw new Error('Assigned pool nonce range exhausted. Stop and use a new worker name.');
    this.retire();
    const first = this.cursor;
    this.lastHashes = 0;
    // A share answered while this job was on its way carries the newer target.
    if (this.targetEpoch === targetEpoch || !this.shareTarget) this.shareTarget = work.target;
    const target = this.shareTarget;
    const worker = this.createWorker(); this.worker = worker;
    const dispatch = { worker, work, loosest: meetsTarget(target, work.target) ? work.target : target }; this.dispatch = dispatch;
    const current = () => generation === this.generation && worker === this.worker;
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
          this.retire();
          await this.next(generation);
          return;
        }
        // The GPU may have found this before it heard of a harder target, so
        // it is held to the easiest target this dispatch was ever given.
        if (work.jobId !== this.issuedJobId) return;
        const candidate = validatePoolCandidate({ ...work, target: dispatch.loosest }, BigInt(data.nonce));
        if (BigInt(data.nonce) < first || BigInt(data.nonce) >= this.cursor) throw new Error('GPU pool candidate is outside its completed dispatch.');
        if (this.pendingShares.length === MAX_PENDING_SHARES) this.pendingShares.shift();
        this.pendingShares.push({ work, candidate });
        await this.submitShares(generation);
      } catch (error) { if (generation === this.generation) this.stop(error.message); }
    };
    worker.onerror = (event) => { if (current()) this.stop(event.message || 'GPU pool worker failed.'); };
    worker.postMessage({ type: 'start', intensity: this.intensity, work: { descriptor: work.descriptor, header: work.header, target, chainid: work.chainid,
      nonceStart: first.toString(), nonceEnd: work.nonceEnd.toString(), continueOnCandidate: true } });
    this.timer = setTimeout(async () => {
      try { if (current()) await this.next(generation); }
      catch (error) { if (generation === this.generation) this.stop(error.message); }
    }, JOB_REFRESH_MS);
    // The new job is being hashed; what the page shows of the pool follows.
    const stats = await this.retryWork(generation, () => this.call('getpoolworker', [this.workerId]));
    if (generation !== this.generation || !stats) return;
    this.onState({ poolInfo: info, workerStats: stats, acceptedShares: stats.accepted_shares, rejectedShares: stats.rejected_shares });
    this.observePoolBlocks(info);
  }
}
