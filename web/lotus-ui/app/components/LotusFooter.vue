<script setup lang="ts">
import type { LotusFooterColumn } from "../../src/types";

withDefaults(
  defineProps<{
    brand?: string;
    tagline?: string;
    columns?: LotusFooterColumn[];
    copyright?: string;
  }>(),
  {
    brand: "Lotus",
    tagline: undefined,
    columns: () => [],
    copyright: undefined,
  },
);
</script>

<template>
  <footer class="lotus-footer">
    <div class="lotus-footer__inner">
      <div class="lotus-footer__top">
        <div class="lotus-footer__brand-row">
          <slot name="brand">
            <div class="lotus-footer__brand">{{ brand }}</div>
          </slot>
          <p v-if="tagline" class="lotus-footer__tagline">{{ tagline }}</p>
          <div v-if="$slots.default" class="lotus-footer__extra">
            <slot />
          </div>
        </div>

        <div v-if="columns.length > 0" class="lotus-footer__columns">
          <div
            v-for="col in columns"
            :key="col.title"
            class="lotus-footer__column"
          >
            <h3 class="lotus-footer__col-title">{{ col.title }}</h3>
            <ul class="lotus-footer__links">
              <li v-for="link in col.links" :key="link.href">
                <a
                  :href="link.href"
                  :target="link.external ? '_blank' : undefined"
                  :rel="link.external ? 'noopener noreferrer' : undefined"
                  class="lotus-footer__link"
                >
                  {{ link.label }}
                </a>
              </li>
            </ul>
          </div>
        </div>
      </div>

      <div v-if="copyright || $slots.bottom" class="lotus-footer__bottom">
        <slot name="bottom">
          <p v-if="copyright" class="lotus-footer__copyright">{{ copyright }}</p>
        </slot>
      </div>
    </div>
  </footer>
</template>

<style scoped>
.lotus-footer {
  width: 100%;
  border-top: 1px solid var(--lotus-border, #ddd5e0);
  background-color: var(--lotus-surface-subtle, #f6f3f8);
  color: var(--lotus-ink-secondary, #4b4252);
  font-family: var(--lotus-font-sans, sans-serif);
}

.lotus-footer__inner {
  width: min(92%, 78rem);
  margin: 0 auto;
  padding: var(--lotus-space-5, 1.25rem) 0;
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-4, 1rem);
}

.lotus-footer__top {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--lotus-space-4, 1rem);
}

/* One line above the links, so the links get the full width. */
.lotus-footer__brand-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--lotus-space-2, 0.5rem) var(--lotus-space-5, 1.25rem);
}

.lotus-footer__extra {
  margin-inline-start: auto;
}

.lotus-footer__brand {
  font-family: var(--lotus-font-display, sans-serif);
  font-size: var(--lotus-text-xl, 1.25rem);
  font-weight: var(--lotus-weight-black, 900);
  color: var(--lotus-ink, #221c25);
}

.lotus-footer__tagline {
  margin: 0;
  flex: 1 1 18rem;
  font-size: var(--lotus-text-sm, 0.875rem);
  color: var(--lotus-ink-muted, #62586a);
}

.lotus-footer__columns {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
  gap: var(--lotus-space-4, 1rem) var(--lotus-space-5, 1.25rem);
}

.lotus-footer__col-title {
  margin: 0 0 var(--lotus-space-2, 0.5rem);
  font-size: var(--lotus-text-xs, 0.75rem);
  font-weight: var(--lotus-weight-bold, 700);
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--lotus-ink, #221c25);
}

.lotus-footer__links {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}

.lotus-footer__link {
  display: inline-block;
  padding-block: 0.15rem;
  color: var(--lotus-ink-secondary, #4b4252);
  text-decoration: none;
  font-size: var(--lotus-text-sm, 0.875rem);
  transition: color 140ms ease;
}

.lotus-footer__link:hover {
  color: var(--lotus-accent-text, var(--ui-accent-text));
  text-decoration: underline;
}

.lotus-footer__link:focus-visible {
  outline: var(--lotus-focus-ring, 2px solid #1768a1);
  outline-offset: var(--lotus-focus-offset, 2px);
}

.lotus-footer__bottom {
  padding-top: var(--lotus-space-3, 0.75rem);
  border-top: 1px solid var(--lotus-border, #ddd5e0);
  font-size: var(--lotus-text-xs, 0.75rem);
  color: var(--lotus-ink-muted, #62586a);
}

.lotus-footer__copyright {
  margin: 0;
}

@media (max-width: 720px) {
  /* On a phone each group is a line of links that wraps, not a tall column. */
  .lotus-footer__columns {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--lotus-space-3, 0.75rem);
  }

  .lotus-footer__col-title {
    margin-bottom: 0;
  }

  .lotus-footer__links {
    flex-flow: row wrap;
    column-gap: var(--lotus-space-4, 1rem);
  }

  .lotus-footer__link {
    padding-block: 0.25rem;
  }

  .lotus-footer__extra {
    margin-inline-start: 0;
  }
}
</style>
