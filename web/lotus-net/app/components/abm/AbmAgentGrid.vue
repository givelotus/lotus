<script setup lang="ts">
import { computed, ref } from "vue";

export interface AbmAgentCell {
  id: number;
  color: string;
  label: string;
  pinned?: boolean;
}

export interface AbmAgentLegendItem {
  color: string;
  label: string;
  count: string;
}

const props = defineProps<{
  cells: AbmAgentCell[];
  columns: number;
  ariaLabel: string;
  legend: AbmAgentLegendItem[];
  selectedId?: number | null;
}>();

const emit = defineEmits<{
  select: [id: number];
  "update:selectedId": [id: number];
}>();

const internalSelectedId = ref<number | null>(null);
const effectiveSelectedId = computed(() =>
  props.selectedId !== undefined ? props.selectedId : internalSelectedId.value,
);

const safeColumns = computed(() => Math.max(1, Math.floor(props.columns || 1)));
const rows = computed(() =>
  Math.max(1, Math.ceil(props.cells.length / safeColumns.value)),
);

const isDense = computed(() => props.cells.length >= 300);
const tileSize = computed(() => (isDense.value ? 14 : 24));
const gap = computed(() => (isDense.value ? 3 : 4));
const pad = computed(() => (isDense.value ? 5 : 6));

const viewWidth = computed(
  () => pad.value * 2 + safeColumns.value * tileSize.value + (safeColumns.value - 1) * gap.value,
);
const viewHeight = computed(
  () => pad.value * 2 + rows.value * tileSize.value + (rows.value - 1) * gap.value,
);

const positionedCells = computed(() =>
  props.cells.map((cell, index) => {
    const col = index % safeColumns.value;
    const row = Math.floor(index / safeColumns.value);
    const x = pad.value + col * (tileSize.value + gap.value);
    const y = pad.value + row * (tileSize.value + gap.value);
    return {
      ...cell,
      index,
      x,
      y,
      cx: x + tileSize.value / 2,
      cy: y + tileSize.value / 2,
    };
  }),
);

const pinnedCell = computed(
  () => props.cells.find((cell) => cell.pinned) ?? null,
);

const activeCell = computed(() => {
  if (effectiveSelectedId.value !== null) {
    const found = props.cells.find((cell) => cell.id === effectiveSelectedId.value);
    if (found) return found;
  }
  return pinnedCell.value ?? props.cells[0] ?? null;
});

function selectCell(id: number) {
  internalSelectedId.value = id;
  emit("select", id);
  emit("update:selectedId", id);
}

function handleKeydown(event: KeyboardEvent, index: number) {
  const count = props.cells.length;
  if (count === 0) return;

  let nextIndex: number | null = null;
  if (event.key === "ArrowRight") {
    nextIndex = Math.min(count - 1, index + 1);
  } else if (event.key === "ArrowLeft") {
    nextIndex = Math.max(0, index - 1);
  } else if (event.key === "ArrowDown") {
    nextIndex = Math.min(count - 1, index + safeColumns.value);
  } else if (event.key === "ArrowUp") {
    nextIndex = Math.max(0, index - safeColumns.value);
  } else if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    const cell = props.cells[index];
    if (cell) selectCell(cell.id);
    return;
  }

  if (nextIndex !== null && nextIndex !== index) {
    event.preventDefault();
    const nextCell = props.cells[nextIndex];
    if (nextCell) {
      selectCell(nextCell.id);
      const container = (event.currentTarget as Element | null)?.closest("svg");
      const target = container?.querySelector<SVGGElement>(
        `[data-cell-index="${nextIndex}"]`,
      );
      target?.focus();
    }
  }
}
</script>

<template>
  <div class="abm-grid">
    <div class="abm-grid__canvas">
      <svg
        class="abm-grid__svg"
        :viewBox="`0 0 ${viewWidth} ${viewHeight}`"
        role="group"
        :aria-label="ariaLabel"
      >
        <g
          v-for="cell in positionedCells"
          :key="cell.id"
          :data-cell-index="cell.index"
          class="abm-grid__tile"
          :class="{
            'abm-grid__tile--pinned': cell.pinned,
            'abm-grid__tile--selected': activeCell?.id === cell.id,
          }"
          role="button"
          :tabindex="activeCell?.id === cell.id ? 0 : -1"
          :aria-label="cell.label"
          :aria-pressed="activeCell?.id === cell.id"
          @click="selectCell(cell.id)"
          @keydown="handleKeydown($event, cell.index)"
        >
          <rect
            v-if="cell.pinned"
            class="abm-grid__pulse"
            :x="cell.x - 2.5"
            :y="cell.y - 2.5"
            :width="tileSize + 5"
            :height="tileSize + 5"
            rx="6"
            ry="6"
            fill="none"
          />
          <rect
            class="abm-grid__rect"
            :x="cell.x"
            :y="cell.y"
            :width="tileSize"
            :height="tileSize"
            rx="4.5"
            ry="4.5"
            :fill="cell.color"
          />
          <rect
            v-if="cell.pinned"
            class="abm-grid__pin-ring"
            :x="cell.x - 1.5"
            :y="cell.y - 1.5"
            :width="tileSize + 3"
            :height="tileSize + 3"
            rx="5.5"
            ry="5.5"
            fill="none"
          />
          <circle
            v-if="cell.pinned"
            class="abm-grid__pin-dot"
            :cx="cell.cx"
            :cy="cell.cy"
            r="3.2"
          />
          <rect
            v-if="activeCell?.id === cell.id && !cell.pinned"
            class="abm-grid__select-ring"
            :x="cell.x - 1.5"
            :y="cell.y - 1.5"
            :width="tileSize + 3"
            :height="tileSize + 3"
            rx="5.5"
            ry="5.5"
            fill="none"
          />
        </g>
      </svg>
    </div>

    <div v-if="legend.length > 0" class="abm-grid__legend" role="list">
      <div
        v-for="(item, idx) in legend"
        :key="`${item.label}-${idx}`"
        class="abm-grid__legend-item"
        role="listitem"
      >
        <span
          class="abm-grid__swatch"
          :style="{ backgroundColor: item.color }"
          aria-hidden="true"
        />
        <span class="abm-grid__legend-label">{{ item.label }}</span>
        <span class="abm-grid__legend-count">{{ item.count }}</span>
      </div>
    </div>

    <div
      v-if="activeCell"
      class="abm-grid__ledger"
      :class="{ 'abm-grid__ledger--pinned': activeCell.pinned }"
      aria-live="polite"
    >
      <slot name="detail" :cell="activeCell" :pinned-cell="pinnedCell">
        <span
          class="abm-grid__ledger-swatch"
          :class="{ 'abm-grid__ledger-swatch--pinned': activeCell.pinned }"
          :style="{ backgroundColor: activeCell.color }"
          aria-hidden="true"
        />
        <p class="abm-grid__ledger-text">{{ activeCell.label }}</p>
      </slot>
    </div>
  </div>
</template>

<style scoped>
.abm-grid {
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-3, 0.75rem);
  min-width: 0;
}

.abm-grid__canvas {
  width: 100%;
  padding: var(--lotus-space-2, 0.5rem);
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border-subtle, #eae4ed);
  background-color: var(--lotus-surface-subtle, #f6f3f8);
  min-width: 0;
}

.abm-grid__svg {
  display: block;
  width: 100%;
  height: auto;
  overflow: visible;
}

.abm-grid__tile {
  cursor: pointer;
  outline: none;
}

.abm-grid__rect {
  transition: opacity 120ms ease;
}

.abm-grid__tile:hover .abm-grid__rect {
  opacity: 0.86;
}

.abm-grid__tile:focus-visible .abm-grid__rect {
  stroke: var(--lotus-focus-color, #1768a1);
  stroke-width: 2.5;
}

.abm-grid__pin-ring {
  stroke: var(--lotus-ink, #221c25);
  stroke-width: 2.2;
}

.abm-grid__pin-dot {
  fill: var(--lotus-surface, #ffffff);
  stroke: var(--lotus-ink, #221c25);
  stroke-width: 1.4;
  pointer-events: none;
}

.abm-grid__pulse {
  stroke: var(--lotus-accent, var(--purple, #6b0080));
  stroke-width: 2;
  opacity: 0.75;
  animation: abm-tile-pulse 2s ease-in-out infinite;
  pointer-events: none;
}

.abm-grid__select-ring {
  stroke: var(--lotus-focus-color, #1768a1);
  stroke-width: 2.2;
  pointer-events: none;
}

@keyframes abm-tile-pulse {
  0%,
  100% {
    opacity: 0.85;
    stroke-width: 2;
  }
  50% {
    opacity: 0.25;
    stroke-width: 3.2;
  }
}

@media (prefers-reduced-motion: reduce) {
  .abm-grid__pulse {
    animation: none;
    opacity: 0.7;
  }
}

.abm-grid__legend {
  display: flex;
  flex-wrap: wrap;
  gap: var(--lotus-space-2, 0.5rem) var(--lotus-space-4, 1rem);
  min-width: 0;
}

.abm-grid__legend-item {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  font-size: var(--lotus-text-xs, 0.75rem);
  color: var(--lotus-ink-secondary, #4b4252);
  min-width: 0;
}

.abm-grid__swatch {
  width: 0.75rem;
  height: 0.75rem;
  border-radius: 0.2rem;
  flex-shrink: 0;
  border: 1px solid rgba(34, 28, 37, 0.14);
}

.abm-grid__legend-label {
  overflow-wrap: anywhere;
}

.abm-grid__legend-count {
  font-family: var(--lotus-font-mono, ui-monospace, monospace);
  font-weight: var(--lotus-weight-bold, 700);
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum" 1;
  color: var(--lotus-ink, #221c25);
}

.abm-grid__ledger {
  display: flex;
  align-items: flex-start;
  gap: var(--lotus-space-3, 0.75rem);
  padding: var(--lotus-space-3, 0.75rem) var(--lotus-space-4, 1rem);
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background-color: var(--lotus-surface, #ffffff);
  min-width: 0;
}

.abm-grid__ledger--pinned {
  border-color: var(--lotus-accent-border, #d9b3e3);
  background-color: var(--lotus-accent-bg, #f7eefa);
}

.abm-grid__ledger-swatch {
  width: 0.9rem;
  height: 0.9rem;
  margin-top: 0.2rem;
  border-radius: 0.25rem;
  flex-shrink: 0;
  border: 1px solid rgba(34, 28, 37, 0.18);
}

.abm-grid__ledger-swatch--pinned {
  box-shadow: 0 0 0 2px var(--lotus-surface, #ffffff), 0 0 0 3.5px var(--lotus-accent, var(--purple, #6b0080));
}

.abm-grid__ledger-text {
  margin: 0;
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-medium, 500);
  line-height: 1.5;
  color: var(--lotus-ink, #221c25);
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum" 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
