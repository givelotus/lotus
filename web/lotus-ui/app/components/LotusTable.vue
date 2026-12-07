<script setup lang="ts">
import type { LotusTableColumn } from "../../src/types";

const props = withDefaults(
  defineProps<{
    columns: LotusTableColumn[];
    rows: Record<string, unknown>[];
    rowKey?: string;
    caption?: string;
    striped?: boolean;
    hoverable?: boolean;
    emptyText?: string;
  }>(),
  {
    rowKey: undefined,
    caption: undefined,
    striped: false,
    hoverable: true,
    emptyText: "No data available.",
  },
);

function getRowKey(row: Record<string, unknown>, index: number): string | number {
  if (props.rowKey && row[props.rowKey] !== undefined && row[props.rowKey] !== null) {
    return String(row[props.rowKey]);
  }
  return index;
}
</script>

<template>
  <div class="lotus-table-wrap">
    <table
      class="lotus-table"
      :class="{
        'lotus-table--striped': striped,
        'lotus-table--hoverable': hoverable,
      }"
    >
      <caption v-if="caption" class="lotus-table__caption">
        {{ caption }}
      </caption>
      <thead>
        <tr>
          <th
            v-for="col in columns"
            :key="col.key"
            scope="col"
            class="lotus-table__th"
            :style="{
              textAlign: col.align ?? (col.numeric ? 'right' : 'left'),
              width: col.width,
            }"
          >
            {{ col.label }}
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-if="rows.length === 0" class="lotus-table__empty-row">
          <td :colspan="Math.max(1, columns.length)" class="lotus-table__empty-cell">
            <slot name="empty">{{ emptyText }}</slot>
          </td>
        </tr>
        <tr
          v-for="(row, rowIndex) in rows"
          v-else
          :key="getRowKey(row, rowIndex)"
          class="lotus-table__row"
        >
          <td
            v-for="col in columns"
            :key="col.key"
            class="lotus-table__td"
            :class="{ 'lotus-tabular': col.numeric }"
            :style="{ textAlign: col.align ?? (col.numeric ? 'right' : 'left') }"
          >
            <slot :name="`cell-${col.key}`" :row="row" :value="row[col.key]" :index="rowIndex">
              {{ row[col.key] ?? "—" }}
            </slot>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.lotus-table-wrap {
  width: 100%;
  overflow-x: auto;
  border-radius: var(--lotus-radius-lg, 0.875rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background-color: var(--lotus-surface, #ffffff);
}

.lotus-table {
  width: 100%;
  border-collapse: collapse;
  font-family: var(--lotus-font-sans, sans-serif);
  font-size: var(--lotus-text-sm, 0.875rem);
  color: var(--lotus-ink, #221c25);
}

.lotus-table__caption {
  padding: var(--lotus-space-3, 0.75rem) var(--lotus-space-4, 1rem);
  text-align: left;
  font-weight: var(--lotus-weight-semibold, 600);
  color: var(--lotus-ink-muted, #62586a);
  border-bottom: 1px solid var(--lotus-border-subtle, #eae4ed);
}

.lotus-table__th {
  padding: var(--lotus-space-3, 0.75rem) var(--lotus-space-4, 1rem);
  font-size: var(--lotus-text-xs, 0.75rem);
  font-weight: var(--lotus-weight-semibold, 600);
  letter-spacing: 0.03em;
  text-transform: uppercase;
  color: var(--lotus-ink-muted, #62586a);
  background-color: var(--lotus-surface-subtle, #f6f3f8);
  border-bottom: 1px solid var(--lotus-border, #ddd5e0);
  white-space: nowrap;
}

.lotus-table__td {
  padding: var(--lotus-space-3, 0.75rem) var(--lotus-space-4, 1rem);
  border-bottom: 1px solid var(--lotus-border-subtle, #eae4ed);
  vertical-align: middle;
}

.lotus-table__row:last-child .lotus-table__td {
  border-bottom: none;
}

.lotus-table--striped .lotus-table__row:nth-child(even) {
  background-color: var(--lotus-surface-subtle, #f6f3f8);
}

.lotus-table--hoverable .lotus-table__row:hover {
  background-color: var(--lotus-accent-bg, #f7eefa);
}

.lotus-table__empty-cell {
  padding: var(--lotus-space-8, 2rem) var(--lotus-space-4, 1rem);
  text-align: center;
  color: var(--lotus-ink-muted, #62586a);
}
</style>
