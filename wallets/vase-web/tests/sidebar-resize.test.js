import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_KEYBOARD_STEP,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_RIGHT_PANE,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_WIDTH_STORAGE_KEY,
  clampSidebarWidth,
  maxSidebarWidth,
  nextSidebarWidthForKey,
  readStoredSidebarWidth,
  writeStoredSidebarWidth,
} from '../src/sidebar-resize.js';

function createMemoryStorage() {
  const data = new Map();
  return {
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(String(key), String(value));
    },
    removeItem(key) {
      data.delete(String(key));
    },
  };
}

test('clamps sidebar width between 260px and Math.min(520, containerWidth - 320)', () => {
  assert.equal(SIDEBAR_MIN_WIDTH, 260);
  assert.equal(SIDEBAR_MAX_WIDTH, 520);
  assert.equal(SIDEBAR_DEFAULT_WIDTH, 360);
  assert.equal(SIDEBAR_MIN_RIGHT_PANE, 320);

  // Wide desktop (1440px viewport - 76px rail = 1364px container): max is 520px
  assert.equal(maxSidebarWidth(1364), 520);
  assert.equal(clampSidebarWidth(100, 1364), 260);
  assert.equal(clampSidebarWidth(400, 1364), 400);
  assert.equal(clampSidebarWidth(700, 1364), 520);

  // Narrow desktop (840px viewport - 76px rail = 764px container): max is 764 - 320 = 444px
  assert.equal(maxSidebarWidth(764), 444);
  assert.equal(clampSidebarWidth(500, 764), 444);
  assert.equal(clampSidebarWidth(360, 764), 360);
  assert.equal(clampSidebarWidth(200, 764), 260);

  // Very narrow container falls back cleanly to 260px without inverting bounds
  assert.equal(maxSidebarWidth(500), 260);
  assert.equal(clampSidebarWidth(360, 500), 260);
});

test('keyboard resizing adjusts by 16px and supports Home/End bounds', () => {
  assert.equal(SIDEBAR_KEYBOARD_STEP, 16);
  assert.equal(nextSidebarWidthForKey(360, 'ArrowRight', 1364), 376);
  assert.equal(nextSidebarWidthForKey(360, 'ArrowLeft', 1364), 344);
  assert.equal(nextSidebarWidthForKey(265, 'ArrowLeft', 1364), 260);
  assert.equal(nextSidebarWidthForKey(515, 'ArrowRight', 1364), 520);
  assert.equal(nextSidebarWidthForKey(360, 'Home', 1364), 260);
  assert.equal(nextSidebarWidthForKey(360, 'End', 1364), 520);
  assert.equal(nextSidebarWidthForKey(360, 'End', 764), 444);
  assert.equal(nextSidebarWidthForKey(360, 'Enter', 1364), null);
});

test('persists sidebar width in localStorage and resets cleanly to default 360px', () => {
  const storage = createMemoryStorage();
  assert.equal(SIDEBAR_WIDTH_STORAGE_KEY, 'vase.desktopSidebarWidth');
  assert.equal(readStoredSidebarWidth(1364, storage), 360);

  assert.equal(writeStoredSidebarWidth(440, storage), true);
  assert.equal(storage.getItem(SIDEBAR_WIDTH_STORAGE_KEY), '440');
  assert.equal(readStoredSidebarWidth(1364, storage), 440);
  // Clamped when opened on a narrower desktop viewport
  assert.equal(readStoredSidebarWidth(740, storage), 420);

  // Double-click reset writes default width
  const reset = clampSidebarWidth(SIDEBAR_DEFAULT_WIDTH, 1364);
  assert.equal(reset, 360);
  assert.equal(writeStoredSidebarWidth(reset, storage), true);
  assert.equal(readStoredSidebarWidth(1364, storage), 360);
});

test('gracefully ignores corrupted or throwing localStorage', () => {
  const storage = createMemoryStorage();
  storage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, 'not-a-number');
  assert.equal(readStoredSidebarWidth(1364, storage), 360);

  const brokenStorage = {
    getItem() { throw new Error('SecurityError'); },
    setItem() { throw new Error('QuotaExceededError'); },
  };
  assert.equal(readStoredSidebarWidth(1364, brokenStorage), 360);
  assert.equal(writeStoredSidebarWidth(420, brokenStorage), false);
});
