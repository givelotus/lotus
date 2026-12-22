<script setup lang="ts">
import {
  AccordionContent,
  AccordionHeader,
  AccordionItem,
  AccordionRoot,
  AccordionTrigger,
} from 'reka-ui'

export interface LotusAccordionItem {
  readonly id: string
  readonly question: string
}

const props = withDefaults(defineProps<{
  items: readonly LotusAccordionItem[]
  defaultOpen?: string[]
  type?: 'single' | 'multiple'
}>(), {
  type: 'multiple',
  defaultOpen: () => [],
})
</script>

<template>
  <AccordionRoot
    class="lotus-accordion"
    :type="props.type"
    :default-value="props.type === 'multiple' ? props.defaultOpen : props.defaultOpen[0]"
    collapsible
  >
    <AccordionItem
      v-for="item in props.items"
      :key="item.id"
      :id="item.id"
      :value="item.id"
      class="lotus-accordion-item"
    >
      <AccordionHeader as="h3" class="lotus-accordion-header">
        <AccordionTrigger class="lotus-accordion-trigger">
          <span>{{ item.question }}</span>
          <svg class="lotus-accordion-chevron" viewBox="0 0 12 8" width="12" height="8" aria-hidden="true">
            <path fill="currentColor" d="M1.41.59 6 5.17 10.59.59 12 2 6 8 0 2z" />
          </svg>
        </AccordionTrigger>
      </AccordionHeader>
      <AccordionContent class="lotus-accordion-content">
        <div class="lotus-accordion-body">
          <slot :name="item.id" :item="item" />
        </div>
      </AccordionContent>
    </AccordionItem>
  </AccordionRoot>
</template>

<style scoped>
.lotus-accordion {
  display: grid;
  gap: 0.75rem;
}

.lotus-accordion-item {
  border: 1px solid #e4d7e7;
  border-radius: 0.9rem;
  background: linear-gradient(160deg, #ffffff 35%, #faf6fb);
  overflow: hidden;
}

.lotus-accordion-header {
  margin: 0;
  font-size: 1.08rem;
  line-height: 1.35;
}

.lotus-accordion-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  inline-size: 100%;
  min-block-size: 3.1rem;
  padding: 0.9rem 1.15rem;
  border: 0;
  background: transparent;
  color: #3b1644;
  font: inherit;
  font-weight: 700;
  text-align: start;
  cursor: pointer;
}

.lotus-accordion-trigger:hover {
  background: #f6eef7;
}

.lotus-accordion-trigger:focus-visible {
  outline: 3px solid #1768a1;
  outline-offset: -3px;
}

.lotus-accordion-chevron {
  flex: none;
  color: #69007f;
  transition: transform 0.18s ease;
}

.lotus-accordion-trigger[data-state='open'] .lotus-accordion-chevron {
  transform: rotate(180deg);
}

.lotus-accordion-content {
  border-top: 1px solid #efe4f2;
}

.lotus-accordion-body {
  padding: 0.9rem 1.15rem 1.15rem;
  color: #271f28;
  font-size: 0.97rem;
  line-height: 1.62;
}

.lotus-accordion-body :deep(p:first-child) {
  margin-top: 0;
}

.lotus-accordion-body :deep(p:last-child),
.lotus-accordion-body :deep(ul:last-child) {
  margin-bottom: 0;
}
</style>
