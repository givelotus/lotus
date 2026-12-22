// One worker owns the GPU device for the mining session. Pool jobs can replace
// its work at a batch boundary without rebuilding the device or shader.
import { validateMiningDescriptor } from '../lib/chainconfig.js';
import { sha256d, createSha256dMidstateCache, lotusMiningPreimages, v2BlockHash, setHeaderNonce, meetsTarget } from '../lib/mining-hashes.js';

const SOLO_BATCH_HASHES = 1024;
const MIN_POOL_BATCH_HASHES = 64;
const INITIAL_POOL_BATCH_HASHES = 4096;
const MAX_POOL_BATCH_HASHES = 32 * 1024 * 1024;
const POOL_BATCH_TARGET_MS = 30;
const MAX_BATCH_HITS = 4096;
const HIT_COUNT_OFFSET = 32;
const OFFSETS_START = 36;
const SEARCH_RESULT_BYTES = OFFSETS_START + MAX_BATCH_HITS * 4;
const STRIDE = 32;
const NUM_SLOTS = 3;
const PROGRESS_INTERVAL_MS = 100;
const isIntensity = value => Number.isInteger(value) && value > 0 && value <= 100;
const isTarget = value => value instanceof Uint8Array && value.length === 32;
const sha256dMidstate = createSha256dMidstateCache();
const hex8 = bytes => Array.from(bytes.subarray(0, 8), b => b.toString(16).padStart(2, '0')).join('');

let running = false;
let intensity = 100;
let currentWork;
let nextWork;
let wakeWorker;
let wakeCooldown;

function mismatchError(gpu, cpu, gpuError) {
  if (gpuError) return new Error(`GPU WebGPU error: ${gpuError}`);
  const zero = gpu.every(b => b === 0);
  const detail = zero ? 'all-zero readback' : `gpu=${hex8(gpu)} cpu=${hex8(cpu)}`;
  return new Error(`GPU result disagrees with CPU hash verification (${detail}).`);
}

function safeUnmap(buffer) {
  if (buffer.mapState === 'mapped') {
    try { buffer.unmap(); } catch {}
  }
}

async function waitForIntensity(activeMs) {
  const finished = performance.now();
  while (intensity < 100 && !nextWork && !currentWork.paused) {
    const remaining = finished + activeMs * (100 - intensity) / intensity - performance.now();
    if (remaining <= 0) return;
    await new Promise(resolve => {
      const done = () => {
        clearTimeout(timer);
        wakeCooldown = undefined;
        resolve();
      };
      const timer = setTimeout(done, remaining);
      wakeCooldown = done;
    });
  }
}

function poolBatchLimit(fullBatch, target) {
  // Keep the expected result count comfortably below the compact buffer size,
  // including on development chains with very easy share targets.
  const highWord = new DataView(target.buffer, target.byteOffset, target.byteLength).getUint32(28, true);
  const hitProbability = (highWord + 1) / 0x100000000;
  const hitBound = Math.floor((MAX_BATCH_HITS / 4) / hitProbability);
  return Math.max(MIN_POOL_BATCH_HASHES, Math.min(hitBound, Math.floor(fullBatch * intensity / 100)));
}

function adjustPoolBatch(fullBatch, count, elapsedMs) {
  // Shrink promptly on a slow device and grow gradually when there is headroom.
  const sample = Math.floor(count * POOL_BATCH_TARGET_MS / Math.max(0.25, elapsedMs));
  return Math.max(MIN_POOL_BATCH_HASHES, Math.min(sample, fullBatch * 2, MAX_POOL_BATCH_HASHES));
}

function miningWork(raw, previous) {
  const { dispatchId, header, chainid, target, continueOnCandidate, candidateLimit } = raw;
  const descriptor = validateMiningDescriptor(raw.descriptor);
  if (!(header instanceof Uint8Array) || header.length !== descriptor.headerbytes || !isTarget(target) ||
      (descriptor.chainid && (!(chainid instanceof Uint8Array) || chainid.length !== 32))) {
    throw new Error('Invalid mining work buffers.');
  }
  const fullLimit = 1n << BigInt(descriptor.noncebytes * 8);
  const start = raw.nonceStart === undefined ? 0n : BigInt(raw.nonceStart);
  const limit = raw.nonceEnd === undefined ? fullLimit : BigInt(raw.nonceEnd);
  if (start < 0n || start >= limit || limit > fullLimit) throw new Error('Invalid mining nonce range.');
  // A new coinbase changes the header even on the same tip and nonce prefix.
  const continuing = previous?.limit === limit && previous.descriptor.chainid === descriptor.chainid &&
    previous.header.every((byte, i) => byte === header[i]);
  const first = continuing && previous.nonce > start ? previous.nonce : start;
  return { dispatchId, descriptor, header, chainid, target, continueOnCandidate, candidateLimit, first, nonce: first, limit,
    hashes: 0, gpuElapsedMs: 0, largestBatch: 0, longestBatchMs: 0 };
}

function report(type, work, now, extra) {
  self.postMessage({
    type, ...(work.dispatchId === undefined ? {} : {
      dispatchId: work.dispatchId, nonceStart: work.first.toString(), gpuElapsedMs: work.gpuElapsedMs,
      largestBatch: work.largestBatch, longestBatchMs: work.longestBatchMs,
    }),
    hashes: work.hashes, elapsedMs: now - work.started, measuredAt: performance.timeOrigin + now, ...extra,
  });
}

function describeAdapter(info) {
  if (!info || typeof info !== 'object') return '';
  const primary = String(info.description || '').trim();
  const parts = [info.vendor, info.architecture, info.device]
    .map(value => String(value || '').trim())
    .filter(Boolean);
  const base = primary || parts.filter((value, index) => parts.indexOf(value) === index).join(' ');
  if (!base) return info.isFallbackAdapter ? 'Software WebGPU fallback' : '';
  return info.isFallbackAdapter ? `${base} (software fallback)` : base;
}

async function mine(start) {
  let device;
  const buffers = [];
  try {
    currentWork = miningWork(start);
    const algorithm = currentWork.descriptor.algorithm;
    const isSha256 = algorithm === 'sha256d';
    const search = !isSha256 && currentWork.dispatchId !== undefined;
    if (!self.navigator.gpu) throw new Error('WebGPU is unavailable in this browser worker.');
    const adapter = (await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }))
      ?? (await navigator.gpu.requestAdapter());
    if (!adapter) throw new Error('No WebGPU adapter is available.');
    const adapterInfo = adapter.info ?? (await adapter.requestAdapterInfo?.().catch(() => null));
    const gpuLabel = describeAdapter(adapterInfo);
    if (gpuLabel) self.postMessage({ type: 'adapter', gpu: gpuLabel });
    device = await adapter.requestDevice();
    let lost = false;
    let gpuError = '';
    device.addEventListener?.('uncapturederror', event => {
      if (!gpuError) gpuError = event.error?.message || String(event.error || 'unknown WebGPU error');
    });
    device.lost.then(info => {
      if (info.reason === 'destroyed') return;
      lost = true;
      wakeWorker?.();
      self.postMessage({ type: 'error', message: `GPU device lost: ${info.message || info.reason}` });
    });
    const file = isSha256 ? new URL('./sha256d.wgsl', import.meta.url) : new URL('./blake3.wgsl', import.meta.url);
    const response = await fetch(file);
    if (!response.ok) throw new Error('Could not load the local mining shader.');
    const module = device.createShaderModule({ code: await response.text() });
    const diagnostics = await module.getCompilationInfo();
    const errors = diagnostics.messages.filter(message => message.type === 'error');
    if (errors.length) throw new Error(errors.map(message => message.message).join('; '));
    const pipeline = await device.createComputePipelineAsync({
      layout: 'auto', compute: { module, entryPoint: search ? 'search' : 'main' },
    });
    const make = (size, usage) => {
      const buffer = device.createBuffer({ size, usage });
      buffers.push(buffer);
      return buffer;
    };
    const headerInput = ({ header, chainid }) => isSha256 ? header : lotusMiningPreimages(header, chainid, algorithm);
    const head = make(headerInput(currentWork).byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    const resultBytes = search ? SEARCH_RESULT_BYTES : SOLO_BATCH_HASHES * STRIDE;
    const midstate = isSha256 ? make(32, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST) : null;
    const slotCount = search ? NUM_SLOTS : 1;
    const slots = Array.from({ length: slotCount }, () => {
      const params = make(search ? 48 : 16, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
      const result = make(resultBytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST);
      const readback = make(resultBytes, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
      const entries = [
        { binding: 0, resource: { buffer: head } }, { binding: 1, resource: { buffer: params } },
        { binding: search ? 3 : 2, resource: { buffer: result } },
      ];
      if (midstate) entries.push({ binding: 3, resource: { buffer: midstate } });
      const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries });
      return { params, result, readback, group, parameterBytes: new Uint32Array(search ? 12 : 4) };
    });
    const freeSlots = [...slots];
    const inFlight = [];
    const maxGroups = device.limits.maxComputeWorkgroupsPerDimension;
    let fullBatch = INITIAL_POOL_BATCH_HASHES;
    let overflowLimit = MAX_POOL_BATCH_HASHES;
    let lastCompleted = 0;

    const discardInFlight = async () => {
      const pending = inFlight.splice(0);
      await Promise.all(pending.map(async entry => {
        try { await entry.mapPromise; } catch {}
        safeUnmap(entry.slot.readback);
        freeSlots.push(entry.slot);
      }));
      lastCompleted = 0;
    };

    while (!lost) {
      const work = currentWork;
      const { header, chainid } = work;
      device.queue.writeBuffer(head, 0, headerInput(work));
      if (midstate) device.queue.writeBuffer(midstate, 0, sha256dMidstate(header));
      const cpuHash = nonce => {
        const candidate = setHeaderNonce(header, nonce);
        return isSha256 ? sha256d(candidate) : v2BlockHash(candidate, chainid, algorithm);
      };
      work.started = performance.now();
      let reported = work.started;
      let dispatchNonce = work.nonce;
      lastCompleted = 0;
      const desiredInFlight = () => (
        search && intensity >= 100 && overflowLimit === MAX_POOL_BATCH_HASHES &&
        work.limit - work.nonce > BigInt(MIN_POOL_BATCH_HASHES)
          ? NUM_SLOTS
          : 1
      );
      while (!work.paused && !nextWork && !lost && (dispatchNonce < work.limit || inFlight.length > 0)) {
        const targetDepth = desiredInFlight();
        while (inFlight.length < targetDepth && freeSlots.length > 0 && dispatchNonce < work.limit &&
               !work.paused && !nextWork && !lost) {
          const slot = freeSlots.pop();
          const nonce = dispatchNonce;
          const target = work.target;
          const desired = search ? Math.min(overflowLimit, poolBatchLimit(fullBatch, target)) : SOLO_BATCH_HASHES;
          const remaining = work.limit - nonce;
          const count = Number(remaining < BigInt(desired) ? remaining : BigInt(desired));
          const iters = search && count >= 1024 ? 16 : 1;
          slot.parameterBytes.set([Number(nonce & 0xffffffffn), count, Number(nonce >> 32n), iters]);
          if (search) {
            new Uint8Array(slot.parameterBytes.buffer).set(target, 16);
          }
          device.queue.writeBuffer(slot.params, 0, slot.parameterBytes);
          const encoder = device.createCommandEncoder();
          if (search) encoder.clearBuffer(slot.result, HIT_COUNT_OFFSET, 4);
          const pass = encoder.beginComputePass();
          pass.setPipeline(pipeline);
          pass.setBindGroup(0, slot.group);
          const groups = Math.ceil(Math.ceil(count / iters) / 64);
          const rows = Math.ceil(groups / maxGroups);
          pass.dispatchWorkgroups(Math.ceil(groups / rows), rows);
          pass.end();
          const copyBytes = search ? resultBytes : count * STRIDE;
          encoder.copyBufferToBuffer(slot.result, 0, slot.readback, 0, copyBytes);
          const submitted = performance.now();
          device.queue.submit([encoder.finish()]);
          const mapPromise = slot.readback.mapAsync(GPUMapMode.READ, 0, copyBytes);
          mapPromise.catch(() => {});
          inFlight.push({ slot, nonce, count, copyBytes, target, submitted, depth: inFlight.length + 1, mapPromise });
          dispatchNonce += BigInt(count);
        }
        if (!inFlight.length) break;

        const entry = inFlight.shift();
        try {
          await entry.mapPromise;
        } catch (error) {
          freeSlots.push(entry.slot);
          if (lost) break;
          throw error;
        }
        if (lost) {
          safeUnmap(entry.slot.readback);
          freeSlots.push(entry.slot);
          break;
        }
        const completed = performance.now();
        const elapsed = Math.max(0, completed - Math.max(entry.submitted, lastCompleted));
        const batchMs = Math.max(0, completed - entry.submitted) / entry.depth;
        lastCompleted = completed;
        work.gpuElapsedMs += elapsed;
        work.largestBatch = Math.max(work.largestBatch, entry.count);
        work.longestBatchMs = Math.max(work.longestBatchMs, batchMs);
        const resultBytesCopy = new Uint8Array(entry.slot.readback.getMappedRange(0, entry.copyBytes)).slice();
        safeUnmap(entry.slot.readback);
        freeSlots.push(entry.slot);

        const { nonce, count, target } = entry;
        const firstCpu = cpuHash(nonce);
        if (firstCpu.some((byte, index) => byte !== resultBytesCopy[index])) {
          throw mismatchError(resultBytesCopy.subarray(0, STRIDE), firstCpu, gpuError);
        }
        let offsets;
        if (search) {
          const hits = new DataView(resultBytesCopy.buffer).getUint32(HIT_COUNT_OFFSET, true);
          if (hits > MAX_BATCH_HITS) {
            // Replay this range in smaller batches. A full buffer never silently
            // drops a qualifying nonce, and this attempt doesn't advance the cursor.
            overflowLimit = Math.max(MIN_POOL_BATCH_HASHES, Math.floor(count / 2));
            await discardInFlight();
            dispatchNonce = work.nonce;
            await waitForIntensity(elapsed);
            continue;
          }
          overflowLimit = MAX_POOL_BATCH_HASHES;
          fullBatch = adjustPoolBatch(fullBatch, count, batchMs);
          offsets = new Uint32Array(resultBytesCopy.buffer, OFFSETS_START, hits).sort();
        }
        work.nonce += BigInt(count);
        work.hashes += count;
        const candidates = [];
        for (let hit = 0; hit < (offsets?.length ?? count); ++hit) {
          const index = offsets ? offsets[hit] : hit;
          if (index >= count) throw new Error('GPU result escaped its dispatch.');
          const digest = search ? null : resultBytesCopy.subarray(index * STRIDE, (index + 1) * STRIDE);
          if (digest && !meetsTarget(digest, target)) continue;
          const solvedNonce = nonce + BigInt(index);
          const cpu = index === 0 ? firstCpu : cpuHash(solvedNonce);
          if (digest && cpu.some((byte, offset) => byte !== digest[offset])) throw mismatchError(digest, cpu, gpuError);
          if (!meetsTarget(cpu, target)) throw new Error('GPU share failed CPU proof-of-work verification.');
          const nonceText = solvedNonce.toString();
          if (!work.continueOnCandidate) {
            report('candidate', work, performance.now(), { nonce: nonceText });
            return;
          }
          candidates.push({ nonce: nonceText, digest: cpu });
        }
        if (candidates.length > work.candidateLimit) {
          // At a temporarily easy target, retain the strongest nonces. A
          // winning block is stronger than every share-only result in its job.
          candidates.sort((left, right) => {
            if (!meetsTarget(left.digest, right.digest)) return 1;
            return meetsTarget(right.digest, left.digest) ? 0 : -1;
          });
          candidates.length = work.candidateLimit;
        }
        const nonces = candidates.map(candidate => candidate.nonce);
        if (nonces.length) {
          reported = performance.now();
          if (nonces.length === 1) report('candidate', work, reported, { nonce: nonces[0] });
          else report('candidates', work, reported, { nonces });
        }
        const now = performance.now();
        if (now - reported >= PROGRESS_INTERVAL_MS) {
          reported = now;
          report('progress', work, now);
        }
        await waitForIntensity(elapsed);
      }
      await discardInFlight();
      if (lost) return;
      if (work.dispatchId === undefined) {
        report('exhausted', work, performance.now());
        return;
      }
      report(nextWork || work.paused ? 'retired' : 'exhausted', work, performance.now());
      if (!nextWork) await new Promise(resolve => { wakeWorker = resolve; });
      if (lost) return;
      wakeWorker = undefined;
      currentWork = miningWork(nextWork, work);
      nextWork = undefined;
      if (currentWork.descriptor.algorithm !== algorithm) throw new Error('The mining algorithm changed.');
    }
  } catch (error) {
    self.postMessage({ type: 'error', message: error.message });
  } finally {
    for (const buffer of buffers) buffer.destroy();
    device?.destroy();
    running = false;
    currentWork = undefined;
    nextWork = undefined;
    wakeWorker = undefined;
    wakeCooldown = undefined;
  }
}

self.onmessage = ({ data }) => {
  if (data.type === 'intensity' && isIntensity(data.value)) {
    intensity = data.value;
    wakeCooldown?.();
  } else if (data.type === 'target' && isTarget(data.target)) {
    if (nextWork && nextWork.dispatchId === data.dispatchId) nextWork.target = data.target;
    if (currentWork && currentWork.dispatchId === data.dispatchId) currentWork.target = data.target;
  } else if (data.type === 'pause' && currentWork?.dispatchId === data.dispatchId) {
    currentWork.paused = true;
    wakeCooldown?.();
  } else if (data.type === 'work' && running && data.work?.dispatchId !== undefined) {
    nextWork = data.work;
    wakeCooldown?.();
    wakeWorker?.();
  } else if (data.type === 'start' && !running) {
    if (isIntensity(data.intensity)) intensity = data.intensity;
    running = true;
    void mine(data.work);
  }
};
