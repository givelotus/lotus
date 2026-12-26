import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import {
  MAX_CLOUD_PARTICLES,
  buildCloudScene,
  mempoolCloudElement,
  mountMempoolCloud,
} from '../dist/mempool-cloud.js';
import { mempoolOverviewCard, mempoolStripCard } from '../dist/records.js';

function setupDom() {
  const win = new Window({ url: 'http://127.0.0.1:9090/#/network' });
  globalThis.window = win;
  globalThis.document = win.document;
  globalThis.location = win.location;
  return win;
}

function createMockContext2D() {
  const calls = [];
  const gradient = { addColorStop() {} };
  return {
    calls,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    setTransform() {},
    clearRect(...args) { calls.push(['clearRect', ...args]); },
    fillRect(...args) { calls.push(['fillRect', ...args]); },
    beginPath() {},
    closePath() {},
    arc(...args) { calls.push(['arc', ...args]); },
    moveTo(...args) { calls.push(['moveTo', ...args]); },
    lineTo(...args) { calls.push(['lineTo', ...args]); },
    fill() { calls.push(['fill']); },
    stroke() { calls.push(['stroke']); },
    createLinearGradient() { return gradient; },
    createRadialGradient() { return gradient; },
  };
}

test('buildCloudScene clamps aggregate txCount (0, small, large) and is deterministic', () => {
  const empty = buildCloudScene({ txCount: 0, bytes: 0, minFeePerKbAtoms: '1000' });
  assert.equal(empty.mode, 'empty');
  assert.equal(empty.particles.length, 0);
  assert.equal(empty.edges.length, 0);

  const negative = buildCloudScene({ txCount: -5, bytes: 0 });
  assert.equal(negative.mode, 'empty');
  assert.equal(negative.particles.length, 0);

  const smallA = buildCloudScene({ txCount: 7, bytes: 18500, minFeePerKbAtoms: '1000' });
  const smallB = buildCloudScene({ txCount: 7, bytes: 18500, minFeePerKbAtoms: '1000' });
  assert.equal(smallA.mode, 'aggregate');
  assert.equal(smallA.particles.length, 7);
  assert.deepEqual(smallA, smallB);

  for (const p of smallA.particles) {
    assert.ok(p.x >= 0 && p.x <= 1);
    assert.ok(p.y >= 0 && p.y <= 1);
    assert.ok(p.radius > 0);
    assert.ok(['pink', 'rose'].includes(p.tone));
    assert.equal(p.frozen, false);
  }

  const large = buildCloudScene({ txCount: 420, bytes: 950000, minFeePerKbAtoms: '2500' });
  assert.equal(large.mode, 'aggregate');
  assert.equal(large.particles.length, MAX_CLOUD_PARTICLES);
  assert.equal(large.particles.length, 48);
});

test('buildCloudScene resolves explicit nodes and directed parent->child edges cleanly', () => {
  const scene = buildCloudScene({
    txCount: 4,
    bytes: 1600,
    nodes: [
      { id: 'tx-parent', size: 320, frozen: false },
      { id: 'tx-child-a', size: 280, frozen: true },
      { id: 'tx-child-b', size: 512, frozen: false },
      { id: 'tx-grandchild', size: 220, frozen: true },
    ],
    edges: [
      ['tx-parent', 'tx-child-a'],
      ['tx-parent', 'tx-child-b'],
      ['tx-child-a', 'tx-grandchild'],
      // Duplicates, self-loops, and missing IDs must be filtered out safely
      ['tx-parent', 'tx-child-a'],
      ['tx-parent', 'tx-parent'],
      ['tx-missing', 'tx-child-a'],
      ['tx-child-a', 'tx-missing'],
    ],
  });

  assert.equal(scene.mode, 'graph');
  assert.equal(scene.particles.length, 4);
  assert.deepEqual(scene.edges, [
    { from: 0, to: 1 },
    { from: 0, to: 2 },
    { from: 1, to: 3 },
  ]);

  // Frozen nodes render in Snowstorm emerald
  assert.equal(scene.particles[1].frozen, true);
  assert.equal(scene.particles[1].tone, 'emerald');
  assert.equal(scene.particles[3].frozen, true);
  assert.equal(scene.particles[3].tone, 'emerald');

  // Parent sits left of grandchild in topological flow
  assert.ok(scene.particles[0].x < scene.particles[3].x);

  // Deterministic across repeated calls
  const repeat = buildCloudScene({
    txCount: 4,
    bytes: 1600,
    nodes: [
      { id: 'tx-parent', size: 320, frozen: false },
      { id: 'tx-child-a', size: 280, frozen: true },
      { id: 'tx-child-b', size: 512, frozen: false },
      { id: 'tx-grandchild', size: 220, frozen: true },
    ],
    edges: [
      ['tx-parent', 'tx-child-a'],
      ['tx-parent', 'tx-child-b'],
      ['tx-child-a', 'tx-grandchild'],
    ],
  });
  assert.deepEqual(scene, repeat);
});

test('mempoolCloudElement degrades safely in happy-dom when getContext("2d") is null and wires into cards', async (t) => {
  const win = setupDom();
  t.after(() => win.happyDOM.close());

  const wrap = mempoolCloudElement({ txCount: 12, bytes: 42000, minFeePerKbAtoms: '1000' }, { variant: 'overview' });
  const canvas = wrap.querySelector('canvas');
  assert.ok(canvas);
  assert.equal(canvas.getAttribute('aria-hidden'), 'true');
  assert.equal(canvas.dataset.mempoolCloud, 'overview');
  assert.equal(canvas.dataset.mempoolCloudMode, 'aggregate');
  assert.equal(canvas.dataset.mempoolCloudParticles, '12');

  const overview = mempoolOverviewCard({ tx_count: '18', bytes: '180000', min_fee_per_kb_atoms: '1000' });
  const overviewCanvas = overview.querySelector('canvas.mempool-cloud-canvas');
  assert.ok(overviewCanvas);
  assert.equal(overviewCanvas.getAttribute('aria-hidden'), 'true');
  assert.equal(overviewCanvas.dataset.mempoolCloud, 'overview');
  assert.equal(overviewCanvas.style.height, '96px');

  const strip = mempoolStripCard({ tx_count: '0', bytes: '0', min_fee_per_kb_atoms: '1000' });
  assert.equal(strip.querySelector('canvas, [role="progressbar"]'), null);
  const emptyOverview = mempoolOverviewCard({ tx_count: '0', bytes: '0', min_fee_per_kb_atoms: null });
  assert.equal(emptyOverview.querySelector('canvas, [role="progressbar"]'), null);
  assert.match(emptyOverview.textContent, /No transactions waiting/);
  const busyStrip = mempoolStripCard({ tx_count: '3', bytes: '900', min_fee_per_kb_atoms: '1000' });
  assert.equal(busyStrip.querySelector('canvas').style.height, '42px');
});

test('mountMempoolCloud tears down cleanly when canvas is removed from DOM and respects reduced motion', async (t) => {
  const win = setupDom();
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancel = globalThis.cancelAnimationFrame;

  const scheduled = new Map();
  let nextId = 1;
  let cancelledCount = 0;

  globalThis.requestAnimationFrame = (cb) => {
    const id = nextId++;
    scheduled.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    if (scheduled.delete(id)) cancelledCount++;
  };

  t.after(() => {
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancel;
    win.happyDOM.close();
  });

  // Case 1: Normal motion -> animates while connected, auto-tears down on DOM removal
  win.matchMedia = () => ({ matches: false });
  const canvas = win.document.createElement('canvas');
  const mockCtx = createMockContext2D();
  canvas.getContext = () => mockCtx;
  win.document.body.append(canvas);

  const ctrl = mountMempoolCloud(canvas, { txCount: 9, bytes: 12000 }, { variant: 'overview' });
  assert.equal(ctrl.isRunning(), true);
  assert.equal(ctrl.isDestroyed(), false);
  assert.equal(scheduled.size, 1);
  assert.ok(mockCtx.calls.length > 0);

  // Advance one frame while connected -> stays running
  const [[firstId, firstCb]] = [...scheduled.entries()];
  scheduled.delete(firstId);
  firstCb(16);
  assert.equal(ctrl.isRunning(), true);
  assert.equal(scheduled.size, 1);

  // Disconnect canvas from DOM -> next RAF tick cleanly stops and destroys without rescheduling
  canvas.remove();
  const [[secondId, secondCb]] = [...scheduled.entries()];
  scheduled.delete(secondId);
  secondCb(32);
  assert.equal(ctrl.isRunning(), false);
  assert.equal(ctrl.isDestroyed(), true);
  assert.equal(scheduled.size, 0);

  // Case 2: prefers-reduced-motion: reduce -> renders static frame with zero RAF scheduled
  win.matchMedia = (q) => ({ matches: q === '(prefers-reduced-motion: reduce)' });
  const staticCanvas = win.document.createElement('canvas');
  const staticCtx = createMockContext2D();
  staticCanvas.getContext = () => staticCtx;
  win.document.body.append(staticCanvas);

  const staticCtrl = mountMempoolCloud(staticCanvas, { txCount: 5, bytes: 4000 }, { variant: 'strip' });
  assert.equal(staticCtrl.isRunning(), false);
  assert.equal(scheduled.size, 0);
  assert.ok(staticCtx.calls.length > 0);
  staticCtrl.destroy();
  assert.equal(cancelledCount, 0);
});
