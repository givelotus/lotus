// One worker owns the GPU device for the mining session. Pool jobs can replace
// its work at a batch boundary without rebuilding the device or shader.
import { validateMiningDescriptor } from '../lib/chainconfig.js';
import { sha256d, createSha256dMidstateCache, lotusMiningPreimages, v2BlockHash, setHeaderNonce, meetsTarget } from '../lib/mining-hashes.js';

const COUNT = 1024;
const STRIDE = 32;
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

function mismatchError(gpu, cpu, gpuError) {
  if (gpuError) return new Error(`GPU WebGPU error: ${gpuError}`);
  const zero = gpu.every(b => b === 0);
  const detail = zero ? 'all-zero readback' : `gpu=${hex8(gpu)} cpu=${hex8(cpu)}`;
  return new Error(`GPU result disagrees with CPU hash verification (${detail}).`);
}

function waitForIntensity(batchStarted) {
  if (intensity === 100) return;
  const activeMs = performance.now() - batchStarted;
  return new Promise(resolve => setTimeout(resolve, activeMs * (100 - intensity) / intensity));
}

function miningWork(raw, previous) {
  const { dispatchId, header, chainid, target, continueOnCandidate } = raw;
  const descriptor = validateMiningDescriptor(raw.descriptor);
  if (!(header instanceof Uint8Array) || header.length !== descriptor.headerbytes || !isTarget(target) ||
      (descriptor.chainid && (!(chainid instanceof Uint8Array) || chainid.length !== 32))) {
    throw new Error('Invalid mining work buffers.');
  }
  const fullLimit = 1n << BigInt(descriptor.noncebytes * 8);
  const start = raw.nonceStart === undefined ? 0n : BigInt(raw.nonceStart);
  const limit = raw.nonceEnd === undefined ? fullLimit : BigInt(raw.nonceEnd);
  if (start < 0n || start >= limit || limit > fullLimit) throw new Error('Invalid mining nonce range.');
  const first = previous?.limit === limit && previous.nonce > start ? previous.nonce : start;
  return { dispatchId, descriptor, header, chainid, target, continueOnCandidate, first, nonce: first, limit, hashes: 0 };
}

function report(type, work, now, extra) {
  self.postMessage({
    type, ...(work.dispatchId === undefined ? {} : { dispatchId: work.dispatchId, nonceStart: work.first.toString() }),
    hashes: work.hashes, elapsedMs: now - work.started, ...extra,
  });
}

async function mine(start) {
  let device;
  const buffers = [];
  try {
    currentWork = miningWork(start);
    const algorithm = currentWork.descriptor.algorithm;
    const isSha256 = algorithm === 'sha256d';
    if (!self.navigator.gpu) throw new Error('WebGPU is unavailable in this browser worker.');
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw new Error('No WebGPU adapter is available.');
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
    const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'main' } });
    const make = (size, usage) => {
      const buffer = device.createBuffer({ size, usage });
      buffers.push(buffer);
      return buffer;
    };
    const headerInput = ({ header, chainid }) => isSha256 ? header : lotusMiningPreimages(header, chainid, algorithm);
    const head = make(headerInput(currentWork).byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    const params = make(16, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    const result = make(COUNT * STRIDE, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
    const readback = make(COUNT * STRIDE, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
    const entries = [head, params, result].map((buffer, binding) => ({ binding, resource: { buffer } }));
    const midstate = isSha256 ? make(32, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST) : null;
    if (midstate) entries.push({ binding: 3, resource: { buffer: midstate } });
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries });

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
      while (work.nonce < work.limit && !nextWork && !lost) {
        const batchStarted = performance.now();
        const nonce = work.nonce;
        const count = Number(work.limit - nonce < BigInt(COUNT) ? work.limit - nonce : BigInt(COUNT));
        device.queue.writeBuffer(params, 0, new Uint32Array([Number(nonce & 0xffffffffn), count, Number(nonce >> 32n), 0]));
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.dispatchWorkgroups(Math.ceil(count / 64));
        pass.end();
        encoder.copyBufferToBuffer(result, 0, readback, 0, count * STRIDE);
        device.queue.submit([encoder.finish()]);
        await readback.mapAsync(GPUMapMode.READ, 0, count * STRIDE);
        const digests = new Uint8Array(readback.getMappedRange(0, count * STRIDE)).slice();
        readback.unmap();
        if (lost) break;
        const firstCpu = cpuHash(nonce);
        if (firstCpu.some((byte, index) => byte !== digests[index])) {
          throw mismatchError(digests.subarray(0, STRIDE), firstCpu, gpuError);
        }
        work.nonce += BigInt(count);
        work.hashes += count;
        for (let index = 0; index < count; ++index) {
          const digest = digests.subarray(index * STRIDE, (index + 1) * STRIDE);
          if (!meetsTarget(digest, work.target)) continue;
          const solvedNonce = nonce + BigInt(index);
          const cpu = index === 0 ? firstCpu : cpuHash(solvedNonce);
          if (cpu.some((byte, offset) => byte !== digest[offset])) throw mismatchError(digest, cpu, gpuError);
          reported = performance.now();
          report('candidate', work, reported, { nonce: solvedNonce.toString() });
          if (!work.continueOnCandidate) return;
        }
        const now = performance.now();
        if (now - reported >= PROGRESS_INTERVAL_MS) {
          reported = now;
          report('progress', work, now);
        }
        await waitForIntensity(batchStarted);
      }
      if (lost) return;
      if (work.dispatchId === undefined) {
        report('exhausted', work, performance.now());
        return;
      }
      report(nextWork ? 'retired' : 'exhausted', work, performance.now());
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
  }
}

self.onmessage = ({ data }) => {
  if (data.type === 'intensity' && isIntensity(data.value)) {
    intensity = data.value;
  } else if (data.type === 'target' && isTarget(data.target)) {
    if (nextWork && nextWork.dispatchId === data.dispatchId) nextWork.target = data.target;
    if (currentWork && currentWork.dispatchId === data.dispatchId) currentWork.target = data.target;
  } else if (data.type === 'work' && running && data.work?.dispatchId !== undefined) {
    nextWork = data.work;
    wakeWorker?.();
  } else if (data.type === 'start' && !running) {
    if (isIntensity(data.intensity)) intensity = data.intensity;
    running = true;
    void mine(data.work);
  }
};
