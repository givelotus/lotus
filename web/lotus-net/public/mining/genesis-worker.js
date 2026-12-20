// Web Worker for the Citizens "Help start Lotus" genesis search.
// Uses WebGPU (genesis-blake3.wgsl) with 3-slot pipelining and adaptive batch
// sizing from wallets/node-pwa/src/mining/worker.js, with automatic fallback
// to the pure-JS BLAKE3 scanner when WebGPU is unavailable.

import {
  bytesToHex,
  createCpuGenesisScanner,
  genesisBlockId,
  genesisWorkPreimages,
  hexToBytes,
  isLowerBlockId,
  meetsTarget,
} from './genesis-blake3.js'

const MIN_BATCH = 64
const INITIAL_GPU_BATCH = 4096
const MAX_GPU_BATCH = 32 * 1024 * 1024
const GPU_TARGET_MS = 30
const MAX_BATCH_HITS = 4096
const HIT_COUNT_OFFSET = 32
const OFFSETS_START = 36
const SEARCH_RESULT_BYTES = OFFSETS_START + MAX_BATCH_HITS * 4
const NUM_SLOTS = 3
const PROGRESS_INTERVAL_MS = 250
const CPU_SLICE_TARGET_MS = 40
const INITIAL_CPU_BATCH = 2048
const MAX_CPU_BATCH = 131072
const isIntensity = (value) => Number.isInteger(value) && value > 0 && value <= 100

let running = false
let stopRequested = false
let paused = false
let intensity = 50
let currentJob = null
let currentShareTarget = null
let currentAssignment = null
let pendingAssignment = null
let wakeResolve = null
let wakeCooldown = null

function wake() {
  if (wakeCooldown) {
    const fn = wakeCooldown
    wakeCooldown = null
    fn()
  }
  if (wakeResolve) {
    const fn = wakeResolve
    wakeResolve = null
    fn()
  }
}

function waitForWake() {
  return new Promise((resolve) => {
    wakeResolve = resolve
  })
}

async function waitForIntensity(activeMs, work) {
  const finished = performance.now()
  while (intensity < 100 && !stopRequested && !paused && (!work || work === currentAssignment)) {
    const remaining = finished + (activeMs * (100 - intensity)) / intensity - performance.now()
    if (remaining <= 0) return
    await new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        if (wakeCooldown === done) wakeCooldown = null
        resolve()
      }
      const timer = setTimeout(done, remaining)
      wakeCooldown = done
    })
  }
}

function yieldTurn() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function safeUnmap(buffer) {
  if (buffer.mapState === 'mapped') {
    try {
      buffer.unmap()
    } catch {}
  }
}

function batchLimitForTarget(fullBatch, targetBytes) {
  const highWord = new DataView(targetBytes.buffer, targetBytes.byteOffset, 32).getUint32(28, true)
  const hitProbability = (highWord + 1) / 0x100000000
  const hitBound = Math.floor((MAX_BATCH_HITS / 4) / hitProbability)
  return Math.max(MIN_BATCH, Math.min(hitBound, Math.floor((fullBatch * intensity) / 100)))
}

function adjustBatch(fullBatch, count, elapsedMs, maxBatch, targetMs) {
  const sample = Math.floor((count * targetMs) / Math.max(0.25, elapsedMs))
  return Math.max(MIN_BATCH, Math.min(sample, fullBatch * 2, maxBatch))
}

const MAX_NONCE_END = (1n << 64n) - 1n

function createRandomRange() {
  const buf = new Uint32Array(2)
  crypto.getRandomValues(buf)
  const start = (BigInt(buf[1]) << 32n) | BigInt(buf[0])
  return {
    assignmentId: null,
    start,
    cursor: start,
    end: MAX_NONCE_END + 1n,
    hashesDone: 0,
    stateless: true,
  }
}

function parseAssignment(raw) {
  if (!raw) {
    return createRandomRange()
  }
  const start = BigInt(raw.nonceStart)
  const end = BigInt(raw.nonceEnd)
  if (start < 0n || end < start) {
    throw new Error('Invalid work range.')
  }
  return {
    assignmentId: raw.assignmentId,
    start,
    cursor: start,
    end: end + 1n,
    hashesDone: 0,
    stateless: false,
  }
}

async function initWebGpu(preimages) {
  if (!self.navigator?.gpu) {
    return { ok: false, reason: 'WebGPU unavailable' }
  }
  const adapter = await navigator.gpu.requestAdapter()
  if (!adapter) {
    return { ok: false, reason: 'No WebGPU adapter' }
  }
  const device = await adapter.requestDevice()
  const shaderUrl = new URL('./genesis-blake3.wgsl', import.meta.url)
  const response = await fetch(shaderUrl)
  if (!response.ok) {
    device.destroy()
    return { ok: false, reason: 'Could not load shader' }
  }
  const module = device.createShaderModule({ code: await response.text() })
  const diagnostics = await module.getCompilationInfo()
  const errors = diagnostics.messages.filter((m) => m.type === 'error')
  if (errors.length) {
    device.destroy()
    return { ok: false, reason: errors.map((e) => e.message).join('; ') }
  }
  const pipeline = await device.createComputePipelineAsync({
    layout: 'auto',
    compute: { module, entryPoint: 'search' },
  })

  const buffers = []
  const make = (size, usage) => {
    const buf = device.createBuffer({ size, usage })
    buffers.push(buf)
    return buf
  }

  const head = make(preimages.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST)
  device.queue.writeBuffer(head, 0, preimages)

  const slots = Array.from({ length: NUM_SLOTS }, () => {
    const params = make(48, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST)
    const result = make(
      SEARCH_RESULT_BYTES,
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    )
    const readback = make(SEARCH_RESULT_BYTES, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST)
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: head } },
        { binding: 1, resource: { buffer: params } },
        { binding: 3, resource: { buffer: result } },
      ],
    })
    return { params, result, readback, group, parameterBytes: new Uint32Array(12) }
  })

  return { ok: true, device, pipeline, buffers, slots }
}

async function runGpuLoop(gpu, header, bodyHash, shareTarget, state) {
  const { device, pipeline, buffers, slots } = gpu
  let lost = false
  let gpuError = ''
  device.addEventListener?.('uncapturederror', (event) => {
    if (!gpuError) gpuError = event.error?.message || String(event.error || 'WebGPU error')
  })
  device.lost.then((info) => {
    if (info.reason === 'destroyed') return
    lost = true
    wake()
  })

  const freeSlots = [...slots]
  const inFlight = []
  const maxGroups = device.limits.maxComputeWorkgroupsPerDimension
  let fullBatch = INITIAL_GPU_BATCH
  let overflowLimit = MAX_GPU_BATCH
  let lastCompleted = 0

  const discardInFlight = async () => {
    const pending = inFlight.splice(0)
    await Promise.all(
      pending.map(async (entry) => {
        try {
          await entry.mapPromise
        } catch {}
        safeUnmap(entry.slot.readback)
        freeSlots.push(entry.slot)
      }),
    )
    lastCompleted = 0
  }

  try {
    while (!stopRequested && !lost) {
      if (paused || !currentAssignment) {
        await discardInFlight()
        if (stopRequested || lost) break
        await waitForWake()
        continue
      }

      const work = currentAssignment
      let dispatchNonce = work.cursor
      let windowStarted = performance.now()
      let windowHashes = 0
      let lastReport = windowStarted
      let lastIntensity = intensity
      lastCompleted = 0

      while (!stopRequested && !lost && !paused && work === currentAssignment && (dispatchNonce < work.end || inFlight.length > 0)) {
        if (lastIntensity !== intensity) {
          windowStarted = performance.now()
          windowHashes = 0
          lastReport = 0
          lastIntensity = intensity
        }
        const targetDepth =
          intensity >= 100 && overflowLimit === MAX_GPU_BATCH && work.end - work.cursor > BigInt(MIN_BATCH)
            ? NUM_SLOTS
            : 1
        while (
          inFlight.length < targetDepth &&
          freeSlots.length > 0 &&
          dispatchNonce < work.end &&
          !stopRequested &&
          !lost &&
          !paused &&
          work === currentAssignment
        ) {
          const slot = freeSlots.pop()
          const nonce = dispatchNonce
          const desired = Math.min(overflowLimit, batchLimitForTarget(fullBatch, shareTarget))
          const remaining = work.end - nonce
          const count = Number(remaining < BigInt(desired) ? remaining : BigInt(desired))
          const iters = count >= 1024 ? 16 : 1
          slot.parameterBytes.set([Number(nonce & 0xffffffffn), count, Number(nonce >> 32n), iters])
          new Uint8Array(slot.parameterBytes.buffer).set(shareTarget, 16)
          device.queue.writeBuffer(slot.params, 0, slot.parameterBytes)

          const encoder = device.createCommandEncoder()
          encoder.clearBuffer(slot.result, HIT_COUNT_OFFSET, 4)
          const pass = encoder.beginComputePass()
          pass.setPipeline(pipeline)
          pass.setBindGroup(0, slot.group)
          const groups = Math.ceil(Math.ceil(count / iters) / 64)
          const rows = Math.ceil(groups / maxGroups)
          pass.dispatchWorkgroups(Math.ceil(groups / rows), rows)
          pass.end()
          encoder.copyBufferToBuffer(slot.result, 0, slot.readback, 0, SEARCH_RESULT_BYTES)
          const submitted = performance.now()
          device.queue.submit([encoder.finish()])
          const mapPromise = slot.readback.mapAsync(GPUMapMode.READ, 0, SEARCH_RESULT_BYTES)
          mapPromise.catch(() => {})
          inFlight.push({ slot, nonce, count, submitted, depth: inFlight.length + 1, mapPromise })
          dispatchNonce += BigInt(count)
        }

        if (!inFlight.length) break
        const entry = inFlight.shift()
        try {
          await entry.mapPromise
        } catch (err) {
          freeSlots.push(entry.slot)
          if (lost || stopRequested) break
          throw err
        }
        if (lost || stopRequested) {
          safeUnmap(entry.slot.readback)
          freeSlots.push(entry.slot)
          break
        }

        const completed = performance.now()
        const elapsed = Math.max(0, completed - Math.max(entry.submitted, lastCompleted))
        const batchMs = Math.max(0, completed - entry.submitted) / entry.depth
        lastCompleted = completed
        const copy = new Uint8Array(entry.slot.readback.getMappedRange(0, SEARCH_RESULT_BYTES)).slice()
        safeUnmap(entry.slot.readback)
        freeSlots.push(entry.slot)

        // Verify first nonce on CPU every batch so silent GPU miscompiles are caught immediately.
        const firstCpu = genesisBlockId(header, bodyHash, entry.nonce)
        for (let i = 0; i < 32; i++) {
          if (firstCpu[i] !== copy[i]) {
            throw new Error(gpuError || 'GPU verification mismatch')
          }
        }
        if (!state.bestBytes || isLowerBlockId(firstCpu, state.bestBytes)) {
          state.bestBytes = firstCpu
          state.bestNonce = entry.nonce
        }

        const hits = new DataView(copy.buffer).getUint32(HIT_COUNT_OFFSET, true)
        if (hits > MAX_BATCH_HITS) {
          overflowLimit = Math.max(MIN_BATCH, Math.floor(entry.count / 2))
          await discardInFlight()
          dispatchNonce = work.cursor
          await waitForIntensity(elapsed, work)
          continue
        }

        overflowLimit = MAX_GPU_BATCH
        fullBatch = adjustBatch(fullBatch, entry.count, batchMs, MAX_GPU_BATCH, GPU_TARGET_MS)

        const offsets = new Uint32Array(copy.buffer, OFFSETS_START, hits).sort()
        work.cursor += BigInt(entry.count)
        work.hashesDone += entry.count
        windowHashes += entry.count

        const shares = []
        for (let hIdx = 0; hIdx < offsets.length; hIdx++) {
          const idx = offsets[hIdx]
          if (idx >= entry.count) continue
          const solvedNonce = entry.nonce + BigInt(idx)
          const idBytes = idx === 0 ? firstCpu : genesisBlockId(header, bodyHash, solvedNonce)
          if (!meetsTarget(idBytes, shareTarget)) continue
          if (!state.bestBytes || isLowerBlockId(idBytes, state.bestBytes)) {
            state.bestBytes = idBytes
            state.bestNonce = solvedNonce
          }
          shares.push({
            nonce: solvedNonce.toString(),
            blockIdHex: bytesToHex(idBytes),
          })
        }

        const now = performance.now()
        const cooldownMs = intensity < 100 ? (elapsed * (100 - intensity)) / intensity : 0
        const elapsedSec = Math.max(0.05, (now - windowStarted + cooldownMs) / 1000)
        const speed = Math.round(windowHashes / elapsedSec)
        if (now - windowStarted > 4000) {
          windowStarted = now
          windowHashes = 0
        }

        if (shares.length > 0) {
          lastReport = now
          self.postMessage({
            type: 'shares',
            assignmentId: work.assignmentId,
            shares,
            hashesDone: work.hashesDone,
            bestNonce: state.bestNonce !== null ? state.bestNonce.toString() : null,
            bestBlockIdHex: state.bestBytes ? bytesToHex(state.bestBytes) : null,
            speed,
          })
        } else if (now - lastReport >= PROGRESS_INTERVAL_MS) {
          lastReport = now
          self.postMessage({
            type: 'progress',
            assignmentId: work.assignmentId,
            hashesDone: work.hashesDone,
            bestNonce: state.bestNonce !== null ? state.bestNonce.toString() : null,
            bestBlockIdHex: state.bestBytes ? bytesToHex(state.bestBytes) : null,
            speed,
          })
        }

        await waitForIntensity(elapsed, work)
      }

      await discardInFlight()
      if (stopRequested || lost) break

      if (work === currentAssignment && work.cursor >= work.end) {
        if (work.stateless) {
          const next = createRandomRange()
          next.hashesDone = work.hashesDone
          currentAssignment = next
          continue
        }
        const finished = work
        currentAssignment = pendingAssignment
        pendingAssignment = null
        self.postMessage({
          type: 'exhausted',
          assignmentId: finished.assignmentId,
          hashesDone: finished.hashesDone,
          bestNonce: state.bestNonce !== null ? state.bestNonce.toString() : null,
          bestBlockIdHex: state.bestBytes ? bytesToHex(state.bestBytes) : null,
        })
      }
    }
  } finally {
    await discardInFlight()
    for (const buf of buffers) buf.destroy()
    device.destroy()
  }

  return lost
}

async function runCpuLoop(header, bodyHash, shareTarget, state) {
  const scanner = createCpuGenesisScanner(header, bodyHash)
  let batchSize = INITIAL_CPU_BATCH
  let bestWords = null
  if (state.bestBytes) {
    const view = new DataView(state.bestBytes.buffer, state.bestBytes.byteOffset, 32)
    bestWords = new Uint32Array(8)
    for (let i = 0; i < 8; i++) bestWords[i] = view.getUint32(i * 4, true)
  }

  while (!stopRequested) {
    if (paused || !currentAssignment) {
      await waitForWake()
      continue
    }

    const work = currentAssignment
    let windowStarted = performance.now()
    let windowHashes = 0
    let lastReport = windowStarted
    let lastIntensity = intensity

    while (!stopRequested && !paused && work === currentAssignment && work.cursor < work.end) {
      if (lastIntensity !== intensity) {
        windowStarted = performance.now()
        windowHashes = 0
        lastReport = 0
        lastIntensity = intensity
      }
      const remaining = work.end - work.cursor
      const desired = Math.max(MIN_BATCH, Math.floor((batchSize * intensity) / 100))
      const count = Number(remaining < BigInt(desired) ? remaining : BigInt(desired))
      const t0 = performance.now()
      const res = scanner(work.cursor, count, shareTarget, bestWords)
      const elapsedMs = performance.now() - t0

      if (res.bestNonce !== null && res.bestWords) {
        bestWords = res.bestWords
        state.bestNonce = res.bestNonce
        state.bestBytes = hexToBytes(res.bestBlockIdHex)
      }

      work.cursor += BigInt(count)
      work.hashesDone += count
      windowHashes += count
      batchSize = adjustBatch(batchSize, count, elapsedMs, MAX_CPU_BATCH, CPU_SLICE_TARGET_MS)

      const now = performance.now()
      const cooldownMs = intensity < 100 ? (elapsedMs * (100 - intensity)) / intensity : 0
      const elapsedSec = Math.max(0.05, (now - windowStarted + cooldownMs) / 1000)
      const speed = Math.round(windowHashes / elapsedSec)
      if (now - windowStarted > 4000) {
        windowStarted = now
        windowHashes = 0
      }

      if (res.hits.length > 0) {
        lastReport = now
        self.postMessage({
          type: 'shares',
          assignmentId: work.assignmentId,
          shares: res.hits,
          hashesDone: work.hashesDone,
          bestNonce: state.bestNonce !== null ? state.bestNonce.toString() : null,
          bestBlockIdHex: state.bestBytes ? bytesToHex(state.bestBytes) : null,
          speed,
        })
      } else if (now - lastReport >= PROGRESS_INTERVAL_MS) {
        lastReport = now
        self.postMessage({
          type: 'progress',
          assignmentId: work.assignmentId,
          hashesDone: work.hashesDone,
          bestNonce: state.bestNonce !== null ? state.bestNonce.toString() : null,
          bestBlockIdHex: state.bestBytes ? bytesToHex(state.bestBytes) : null,
          speed,
        })
      }

      if (intensity < 100) {
        await waitForIntensity(elapsedMs, work)
      } else {
        await yieldTurn()
      }
    }

    if (stopRequested) break
    if (work === currentAssignment && work.cursor >= work.end) {
      if (work.stateless) {
        const next = createRandomRange()
        next.hashesDone = work.hashesDone
        currentAssignment = next
        continue
      }
      const finished = work
      currentAssignment = pendingAssignment
      pendingAssignment = null
      self.postMessage({
        type: 'exhausted',
        assignmentId: finished.assignmentId,
        hashesDone: finished.hashesDone,
        bestNonce: state.bestNonce !== null ? state.bestNonce.toString() : null,
        bestBlockIdHex: state.bestBytes ? bytesToHex(state.bestBytes) : null,
      })
    }
  }
}

async function startSession(job, assignment) {
  running = true
  stopRequested = false
  paused = false
  currentJob = job
  currentAssignment = parseAssignment(assignment)
  pendingAssignment = null

  const state = {
    bestBytes: null,
    bestNonce: null,
  }

  try {
    const header = hexToBytes(job.headerHex)
    const bodyHash = hexToBytes(job.bodyHashHex)
    const shareTarget = hexToBytes(job.shareTargetHex)
    currentShareTarget = shareTarget
    const preimages = genesisWorkPreimages(header, bodyHash)

    let gpu = null
    let fallbackReason = ''
    try {
      const attempt = await initWebGpu(preimages)
      if (attempt.ok) {
        gpu = attempt
      } else {
        fallbackReason = attempt.reason
      }
    } catch (err) {
      fallbackReason = err?.message || 'WebGPU initialization failed'
    }

    if (gpu) {
      self.postMessage({ type: 'ready', mode: 'gpu' })
      try {
        const lost = await runGpuLoop(gpu, header, bodyHash, shareTarget, state)
        if (lost && !stopRequested) {
          self.postMessage({ type: 'ready', mode: 'cpu', fallbackReason: 'GPU device lost' })
          await runCpuLoop(header, bodyHash, shareTarget, state)
        }
      } catch (err) {
        if (!stopRequested) {
          self.postMessage({
            type: 'ready',
            mode: 'cpu',
            fallbackReason: err?.message || 'GPU fallback',
          })
          await runCpuLoop(header, bodyHash, shareTarget, state)
        }
      }
    } else {
      self.postMessage({ type: 'ready', mode: 'cpu', fallbackReason })
      await runCpuLoop(header, bodyHash, shareTarget, state)
    }
  } catch (err) {
    self.postMessage({ type: 'error', message: err?.message || 'Mining worker error' })
  } finally {
    running = false
    currentJob = null
    currentShareTarget = null
    currentAssignment = null
    pendingAssignment = null
    wakeResolve = null
    wakeCooldown = null
  }
}

self.onmessage = ({ data }) => {
  if (!data || typeof data !== 'object') return
  if (data.type === 'intensity' && isIntensity(data.value)) {
    intensity = data.value
    wakeCooldown?.()
  } else if (data.type === 'target' && typeof data.shareTargetHex === 'string' && currentShareTarget) {
    try {
      const next = hexToBytes(data.shareTargetHex)
      if (next.length === 32) {
        currentShareTarget.set(next)
      }
    } catch {}
  } else if (data.type === 'start' && !running) {
    if (isIntensity(data.intensity)) intensity = data.intensity
    void startSession(data.job, data.assignment)
  } else if (data.type === 'assignment' && running) {
    const parsed = parseAssignment(data.assignment)
    if (data.replace || !currentAssignment) {
      currentAssignment = parsed
      if (data.replace) pendingAssignment = null
    } else {
      pendingAssignment = parsed
    }
    wake()
  } else if (data.type === 'pause') {
    paused = true
    wake()
  } else if (data.type === 'resume') {
    paused = false
    wake()
  } else if (data.type === 'stop') {
    stopRequested = true
    paused = false
    wake()
  }
}
