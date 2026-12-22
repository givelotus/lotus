import { currentMiningTarget, decodeMiningWork, validateCandidate } from './mining-work.js';
import { encodeLotusRpcHash } from './lotus-rpc-hash.js';
import { meetsTarget } from './mining-hashes.js';
import { RpcError } from './rpc.js';

const RPC_VERIFY_ERROR = -25;
const HASH_RATE_WINDOW_MS = 5000;

// Lifecycle owner for one explicitly started mining session. No persistence,
// automatic start, or automatic resume after hidden tabs/device failures.
export class BrowserMiner {
  constructor({ rpc, rpcHashOrder, createWorker, onState = () => {}, onBlock = () => {} }) {
    this.rpc = rpc;
    this.rpcHashOrder = rpcHashOrder;
    this.createWorker = createWorker ?? (() => new Worker(new URL('../mining/worker.js', import.meta.url), { type: 'module' }));
    this.onState = onState; this.onBlock = onBlock;
    this.generation = 0; this.totalHashes = 0; this.lastHashes = 0;
  }
  stop(reason = 'Stopped') {
    ++this.generation;
    clearTimeout(this.timer); this.timer = null;
    this.controller?.abort(); this.worker?.terminate(); this.worker = null;
    this.onState({ running: false, status: reason, hashes: this.totalHashes, hashRate: 0 });
  }
  async start(address, descriptor) {
    this.stop();
    this.address = address; this.descriptor = descriptor;
    this.resetHashStats();
    this.controller = new AbortController();
    const generation = this.generation;
    this.onState({ running: true, status: 'Requesting a candidate from the node…', hashes: 0, hashRate: 0 });
    try { await this.next(generation); }
    catch (error) { if (generation === this.generation) this.stop(error.message); }
  }
  call(method, params = []) { return this.rpc.call(method, params, { signal: this.controller.signal }); }
  resetHashStats() {
    this.totalHashes = 0;
    this.lastHashes = 0;
    this.hashSamples = [];
    this.started = performance.timeOrigin + performance.now();
  }
  updateStats(message) {
    if (!Number.isSafeInteger(message.hashes) || message.hashes < this.lastHashes) throw new Error('Invalid GPU hash counter.');
    const previous = this.totalHashes;
    this.totalHashes += message.hashes - this.lastHashes;
    this.lastHashes = message.hashes;
    const at = Number.isFinite(message.measuredAt) ? message.measuredAt : performance.timeOrigin + performance.now();
    const samples = this.hashSamples;
    if (!samples.length) {
      const started = Number.isFinite(message.elapsedMs) ? at - message.elapsedMs : this.started;
      samples.push({ at: started, hashes: previous });
    }
    if (samples.at(-1).at === at) samples.pop();
    samples.push({ at, hashes: this.totalHashes });
    while (samples.length > 2 && samples[1].at <= at - HASH_RATE_WINDOW_MS) samples.shift();
    const oldest = samples[0];
    const elapsedSeconds = (at - oldest.at) / 1000;
    const hashRate = elapsedSeconds > 0 ? (this.totalHashes - oldest.hashes) / elapsedSeconds : 0;
    this.onState({ running: true, status: 'Hashing with WebGPU', hashes: this.totalHashes, hashRate });
  }
  async submitCandidate(work, candidate, generation) {
    if (generation !== this.generation) return;
    const current = await this.call('getbestblockhash');
    if (generation !== this.generation) return;
    if (current !== work.parent) return this.next(generation);

    // A child of genesis cannot have the ancestor history required by the policy.
    // A fresh node also refuses block-template requests while its tip is genesis.
    if (work.chainid && work.height !== 1n) {
      let template;
      try {
        template = await this.call('getblocktemplate', [{ mode: 'compact_template' }]);
      } catch (error) {
        // Some nodes report a changed parent as a verification error.
        if (error instanceof RpcError && error.code === RPC_VERIFY_ERROR &&
            error.message === 'Template parent changed during assembly; retry') return this.next(generation);
        throw error;
      }
      if (generation !== this.generation) return;
      const target = currentMiningTarget(work, template);
      if (!target) return this.next(generation);
      if (!meetsTarget(candidate.digest, target)) {
        this.onState({ running: true, status: 'Holding a block until the network can accept it…' });
        this.timer = setTimeout(() => this.submitCandidate(work, candidate, generation).catch(error => {
          if (generation === this.generation) this.stop(error.message);
        }), 1000);
        return;
      }
    }

    this.onState({ running: true, status: 'Submitting CPU-verified candidate…' });
    const result = await this.call(this.descriptor.submit_rpc, [candidate.blockhex]);
    if (generation !== this.generation) return;
    if (result !== null) throw new Error(`Node rejected candidate: ${String(result)}`);
    if (work.chainid) {
      const hash = encodeLotusRpcHash(candidate.digest, work.descriptor.algorithm, this.rpcHashOrder);
      const block = await this.call('getblockheader', [hash]);
      if (generation !== this.generation) return;
      if (block?.hash === hash && Number.isSafeInteger(block.confirmations) && block.confirmations > 0) this.onBlock();
    } else {
      this.onBlock();
    }
    await this.next(generation);
  }
  async next(generation) {
    if (generation !== this.generation) return;
    this.worker?.terminate(); clearTimeout(this.timer);
    const parent = await this.call('getbestblockhash');
    if (generation !== this.generation) return;
    const raw = await this.call(this.descriptor.template_rpc, [this.address]);
    const work = decodeMiningWork(raw, this.descriptor, parent, this.rpcHashOrder);
    if (generation !== this.generation) return;
    this.lastHashes = 0;
    const workStarted = performance.now();
    const worker = this.createWorker(); this.worker = worker;
    worker.onmessage = async ({ data }) => {
      if (generation !== this.generation || worker !== this.worker) return;
      try {
        if (data.type === 'error') throw new Error(data.message);
        if (data.type === 'adapter') return;
        this.updateStats(data);
        if (data.type === 'progress') return;
        worker.terminate(); this.worker = null;
        if (data.type === 'candidate') {
          clearTimeout(this.timer);
          await this.submitCandidate(work, validateCandidate(work, BigInt(data.nonce)), generation);
          return;
        }
        await this.next(generation);
      } catch (error) { if (generation === this.generation) this.stop(error.message); }
    };
    worker.onerror = (event) => { if (generation === this.generation && worker === this.worker) this.stop(event.message || 'GPU worker failed.'); };
    worker.postMessage({ type: 'start', work: { descriptor: work.descriptor, header: work.header, target: work.miningTarget, chainid: work.chainid } });
    const poll = async () => {
      try {
        const current = await this.call('getbestblockhash');
        if (generation !== this.generation || worker !== this.worker) return;
        if (current !== work.parent || performance.now() - workStarted >= 15000) await this.next(generation);
        else this.timer = setTimeout(poll, 5000);
      } catch (error) { if (generation === this.generation) this.stop(error.message); }
    };
    this.timer = setTimeout(poll, 5000);
  }
}
