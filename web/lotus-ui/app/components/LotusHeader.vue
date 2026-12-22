<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  useSlots,
  watch,
} from "vue";
import {
  DialogClose,
  DialogContent,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  DialogTrigger,
  NavigationMenuContent,
  NavigationMenuItem,
  NavigationMenuLink,
  NavigationMenuList,
  NavigationMenuRoot,
  NavigationMenuTrigger,
} from "reka-ui";
import type { LotusNavGroup } from "../../src/types";

const props = withDefaults(
  defineProps<{
    brand?: string;
    brandHref?: string;
    navGroups?: LotusNavGroup[];
    sticky?: boolean;
    navLabel?: string;
    menuLabel?: string;
    closeMenuLabel?: string;
    mobileTitle?: string;
  }>(),
  {
    brand: "Lotus",
    brandHref: "/",
    navGroups: () => [],
    sticky: true,
    navLabel: "Main navigation",
    menuLabel: "Open navigation menu",
    closeMenuLabel: "Close navigation menu",
    mobileTitle: "Navigation",
  },
);

const slots = useSlots();
const hasNav = computed(() => props.navGroups.length > 0 || Boolean(slots.nav));

const mobileOpen = ref(false);

function isGroupActive(group: LotusNavGroup): boolean {
  return Boolean(group.active || group.items?.some((item) => item.active));
}

function closeMobile() {
  mobileOpen.value = false;
}

let desktopMediaQuery: MediaQueryList | null = null;

function clearBodyScrollLock() {
  if (typeof document === "undefined") return;
  if (document.body.style.overflow === "hidden") {
    document.body.style.overflow = "";
  }
  if (document.body.style.pointerEvents === "none") {
    document.body.style.pointerEvents = "";
  }
}

function scheduleClearBodyScrollLock() {
  void nextTick(() => {
    clearBodyScrollLock();
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(clearBodyScrollLock);
    }
  });
}

function handleDesktopMediaChange(event: MediaQueryListEvent | MediaQueryList) {
  if (event.matches && mobileOpen.value) {
    mobileOpen.value = false;
    scheduleClearBodyScrollLock();
  }
}

watch(mobileOpen, (isOpen) => {
  if (!isOpen) {
    scheduleClearBodyScrollLock();
  }
});

onMounted(() => {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return;
  }
  desktopMediaQuery = window.matchMedia("(min-width: 1181px)");
  handleDesktopMediaChange(desktopMediaQuery);
  if (typeof desktopMediaQuery.addEventListener === "function") {
    desktopMediaQuery.addEventListener("change", handleDesktopMediaChange);
  } else if (typeof desktopMediaQuery.addListener === "function") {
    desktopMediaQuery.addListener(handleDesktopMediaChange);
  }
});

onBeforeUnmount(() => {
  if (!desktopMediaQuery) return;
  if (typeof desktopMediaQuery.removeEventListener === "function") {
    desktopMediaQuery.removeEventListener("change", handleDesktopMediaChange);
  } else if (typeof desktopMediaQuery.removeListener === "function") {
    desktopMediaQuery.removeListener(handleDesktopMediaChange);
  }
  desktopMediaQuery = null;
});
</script>

<template>
  <header
    class="lotus-header"
    :class="{
      'lotus-header--sticky': sticky,
      'lotus-header--no-nav': !hasNav,
    }"
  >
    <div class="lotus-header__inner">
      <!-- Zone 1: Brand (Left) -->
      <div class="lotus-header__brand-zone">
        <slot name="brand">
          <a :href="brandHref" class="lotus-header__brand">
            {{ brand }}
          </a>
        </slot>
      </div>

      <!-- Zone 2: Grouped NavigationMenu (Center) -->
      <div class="lotus-header__nav-zone">
        <slot name="nav">
          <NavigationMenuRoot
            v-if="navGroups.length > 0"
            class="lotus-nav"
            :aria-label="navLabel"
          >
            <NavigationMenuList class="lotus-nav__list">
              <NavigationMenuItem
                v-for="group in navGroups"
                :key="group.label"
                class="lotus-nav__item"
              >
                <template v-if="group.items && group.items.length > 0">
                  <NavigationMenuTrigger
                    class="lotus-nav__trigger"
                    :class="{ 'lotus-nav__trigger--active': isGroupActive(group) }"
                    :data-active="isGroupActive(group) ? '' : undefined"
                  >
                    <span>{{ group.label }}</span>
                    <svg
                      class="lotus-nav__chevron"
                      viewBox="0 0 24 24"
                      width="14"
                      height="14"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                      aria-hidden="true"
                    >
                      <path d="m6 9 6 6 6-6" stroke-linecap="round" stroke-linejoin="round" />
                    </svg>
                  </NavigationMenuTrigger>
                  <NavigationMenuContent class="lotus-nav__content">
                    <ul class="lotus-nav__dropdown">
                      <li v-for="link in group.items" :key="link.href">
                        <NavigationMenuLink
                          :href="link.href"
                          :target="link.external ? '_blank' : undefined"
                          :rel="link.external ? 'noopener noreferrer' : undefined"
                          :active="link.active"
                          class="lotus-nav__dropdown-link"
                        >
                          <span class="lotus-nav__dropdown-label">
                            {{ link.label }}
                            <span v-if="link.badge" class="lotus-nav__badge">
                              {{ link.badge }}
                            </span>
                          </span>
                          <span v-if="link.description" class="lotus-nav__dropdown-desc">
                            {{ link.description }}
                          </span>
                        </NavigationMenuLink>
                      </li>
                    </ul>
                  </NavigationMenuContent>
                </template>
                <NavigationMenuLink
                  v-else
                  :href="group.href ?? '#'"
                  :target="group.external ? '_blank' : undefined"
                  :rel="group.external ? 'noopener noreferrer' : undefined"
                  :active="group.active"
                  class="lotus-nav__link"
                >
                  {{ group.label }}
                </NavigationMenuLink>
              </NavigationMenuItem>
            </NavigationMenuList>
          </NavigationMenuRoot>
        </slot>
      </div>

      <!-- Zone 3: Actions & Mobile Drawer Trigger (Right) -->
      <div class="lotus-header__actions-zone">
        <div class="lotus-header__desktop-actions">
          <slot name="actions" />
        </div>

        <DialogRoot v-if="hasNav" v-model:open="mobileOpen">
          <DialogTrigger
            class="lotus-header__menu-btn"
            :aria-label="menuLabel"
          >
            <svg
              viewBox="0 0 24 24"
              width="22"
              height="22"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              aria-hidden="true"
            >
              <path d="M4 6h16M4 12h16M4 18h16" stroke-linecap="round" />
            </svg>
          </DialogTrigger>

          <DialogPortal>
            <DialogOverlay class="lotus-mobile-drawer__overlay" />
            <DialogContent
              class="lotus-mobile-drawer__content"
              :aria-describedby="undefined"
            >
              <div class="lotus-mobile-drawer__header">
                <DialogTitle class="lotus-mobile-drawer__title">
                  {{ mobileTitle }}
                </DialogTitle>
                <DialogClose
                  class="lotus-mobile-drawer__close"
                  :aria-label="closeMenuLabel"
                >
                  <svg
                    viewBox="0 0 24 24"
                    width="18"
                    height="18"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    aria-hidden="true"
                  >
                    <path d="M18 6 6 18M6 6l12 12" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                </DialogClose>
              </div>

              <nav class="lotus-mobile-drawer__nav" :aria-label="navLabel">
                <template v-for="group in navGroups" :key="group.label">
                  <div
                    v-if="group.items && group.items.length > 0"
                    class="lotus-mobile-drawer__group"
                  >
                    <div
                      class="lotus-mobile-drawer__group-label"
                      :class="{ 'lotus-mobile-drawer__group-label--active': isGroupActive(group) }"
                    >
                      {{ group.label }}
                    </div>
                    <a
                      v-for="link in group.items"
                      :key="link.href"
                      :href="link.href"
                      :target="link.external ? '_blank' : undefined"
                      :rel="link.external ? 'noopener noreferrer' : undefined"
                      :aria-current="link.active ? 'page' : undefined"
                      class="lotus-mobile-drawer__link lotus-mobile-drawer__link--nested"
                      :class="{ 'lotus-mobile-drawer__link--active': link.active }"
                      @click="closeMobile"
                    >
                      {{ link.label }}
                    </a>
                  </div>
                  <a
                    v-else
                    :href="group.href ?? '#'"
                    :target="group.external ? '_blank' : undefined"
                    :rel="group.external ? 'noopener noreferrer' : undefined"
                    :aria-current="group.active ? 'page' : undefined"
                    class="lotus-mobile-drawer__link"
                    :class="{ 'lotus-mobile-drawer__link--active': group.active }"
                    @click="closeMobile"
                  >
                    {{ group.label }}
                  </a>
                </template>
              </nav>

              <div v-if="$slots['mobile-actions'] || $slots.actions" class="lotus-mobile-drawer__actions">
                <slot name="mobile-actions" :close="closeMobile">
                  <slot name="actions" />
                </slot>
              </div>
            </DialogContent>
          </DialogPortal>
        </DialogRoot>
      </div>
    </div>
  </header>
</template>

<style>
.lotus-header {
  width: 100%;
  border-bottom: 1px solid var(--lotus-border, #ddd5e0);
  background-color: var(--lotus-surface, #ffffff);
  color: var(--lotus-ink, #221c25);
  font-family: var(--lotus-font-sans, sans-serif);
  z-index: var(--lotus-z-header, 40);
}

.lotus-header--sticky {
  position: sticky;
  top: 0;
}

.lotus-header__inner {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--lotus-space-4, 1rem);
  width: min(92%, 78rem);
  min-height: 4.25rem;
  margin: 0 auto;
}

.lotus-header__brand-zone {
  display: inline-flex;
  align-items: center;
}

.lotus-header__brand {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  color: var(--lotus-ink, #221c25);
  text-decoration: none;
  font-family: var(--lotus-font-display, sans-serif);
  font-size: var(--lotus-text-xl, 1.25rem);
  font-weight: var(--lotus-weight-black, 900);
  letter-spacing: -0.02em;
}

.lotus-header__brand:focus-visible {
  outline: var(--lotus-focus-ring, 2px solid #1768a1);
  outline-offset: var(--lotus-focus-offset, 2px);
}

.lotus-header__nav-zone {
  display: flex;
  justify-content: center;
  min-width: 0;
}

.lotus-nav {
  position: relative;
  display: flex;
  justify-content: center;
}

.lotus-nav__list {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: var(--lotus-space-1, 0.25rem);
  list-style: none;
  margin: 0;
  padding: 0;
}

.lotus-nav__trigger,
.lotus-nav__link {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.45rem 0.85rem;
  white-space: nowrap;
  border: none;
  border-radius: var(--lotus-radius-pill, 9999px);
  background: transparent;
  color: var(--lotus-ink, #221c25);
  font-family: var(--lotus-font-sans, sans-serif);
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-semibold, 600);
  text-decoration: none;
  cursor: pointer;
  transition: background-color 150ms ease, color 150ms ease;
}

.lotus-nav__trigger:hover,
.lotus-nav__trigger--active,
.lotus-nav__link:hover,
.lotus-nav__link[data-active] {
  background-color: var(--lotus-accent-bg, #f7eefa);
  color: var(--lotus-accent-text, var(--ui-accent-text));
}

.lotus-nav__trigger--active,
.lotus-nav__link[data-active] {
  font-weight: var(--lotus-weight-bold, 700);
  box-shadow: inset 0 0 0 1px rgba(107, 0, 128, 0.16);
}

.lotus-nav__trigger:focus-visible,
.lotus-nav__link:focus-visible {
  outline: var(--lotus-focus-ring, 2px solid #1768a1);
  outline-offset: var(--lotus-focus-offset, 2px);
}

.lotus-nav__chevron {
  transition: transform 180ms ease;
}

.lotus-nav__trigger[data-state="open"] .lotus-nav__chevron {
  transform: rotate(180deg);
}

.lotus-nav__item {
  position: relative;
}

.lotus-nav__content {
  position: absolute;
  top: calc(100% + 0.5rem);
  left: 0;
  z-index: var(--lotus-z-dropdown, 50);
  border-radius: var(--lotus-radius-lg, 0.875rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background-color: var(--lotus-surface-elevated, #ffffff);
  box-shadow: var(--lotus-shadow-lg, 0 16px 40px rgba(34, 28, 37, 0.16));
  overflow: hidden;
}

.lotus-nav__dropdown {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  min-width: 17rem;
  max-width: min(22rem, 90vw);
  list-style: none;
  margin: 0;
  padding: 0.5rem;
}

.lotus-nav__dropdown-link {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  padding: 0.55rem 0.75rem;
  border-radius: var(--lotus-radius-md, 0.625rem);
  color: var(--lotus-ink, #221c25);
  text-decoration: none;
  transition: background-color 140ms ease, color 140ms ease;
}

.lotus-nav__dropdown-link:hover,
.lotus-nav__dropdown-link[data-active] {
  background-color: var(--lotus-accent-bg, #f7eefa);
  color: var(--lotus-accent-text, var(--ui-accent-text));
}

.lotus-nav__dropdown-link[data-active] {
  box-shadow: inset 3px 0 0 var(--lotus-accent-text, var(--ui-accent-text));
}

.lotus-nav__dropdown-link[data-active] .lotus-nav__dropdown-label {
  font-weight: var(--lotus-weight-bold, 700);
}

.lotus-nav__dropdown-label {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-semibold, 600);
}

.lotus-nav__dropdown-desc {
  font-size: var(--lotus-text-xs, 0.75rem);
  color: var(--lotus-ink-muted, #62586a);
}

.lotus-nav__badge {
  font-size: 0.6875rem;
  padding: 0.1rem 0.4rem;
  border-radius: var(--lotus-radius-pill, 9999px);
  background-color: var(--lotus-accent-bg, #f7eefa);
  color: var(--lotus-accent-text, var(--ui-accent-text));
}

.lotus-header__actions-zone {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--lotus-space-2, 0.5rem);
}

.lotus-header__desktop-actions {
  display: inline-flex;
  align-items: center;
  flex-wrap: nowrap;
  white-space: nowrap;
  gap: var(--lotus-space-2, 0.5rem);
}

.lotus-header__desktop-actions .lotus-select__trigger {
  min-width: 0;
  max-width: 11rem;
}

.lotus-header__menu-btn {
  display: none;
  align-items: center;
  justify-content: center;
  min-width: 2.75rem;
  min-height: 2.75rem;
  width: 2.75rem;
  height: 2.75rem;
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background: transparent;
  color: var(--lotus-ink, #221c25);
  cursor: pointer;
}

.lotus-header__menu-btn:focus-visible {
  outline: var(--lotus-focus-ring, 2px solid #1768a1);
  outline-offset: var(--lotus-focus-offset, 2px);
}

/* Mobile Drawer (Reka Dialog) */
.lotus-mobile-drawer__overlay {
  position: fixed;
  inset: 0;
  z-index: var(--lotus-z-modal, 60);
  background-color: var(--lotus-surface-overlay, rgba(24, 20, 29, 0.56));
}

.lotus-mobile-drawer__content {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: var(--lotus-z-modal, 60);
  display: flex;
  flex-direction: column;
  width: min(86vw, 21rem);
  background-color: var(--lotus-surface-elevated, #ffffff);
  color: var(--lotus-ink, #221c25);
  border-left: 1px solid var(--lotus-border, #ddd5e0);
  box-shadow: var(--lotus-shadow-lg, 0 16px 40px rgba(34, 28, 37, 0.16));
  font-family: var(--lotus-font-sans, sans-serif);
}

.lotus-mobile-drawer__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--lotus-space-4, 1rem) var(--lotus-space-5, 1.25rem);
  border-bottom: 1px solid var(--lotus-border-subtle, #eae4ed);
}

.lotus-mobile-drawer__title {
  margin: 0;
  font-size: var(--lotus-text-base, 1rem);
  font-weight: var(--lotus-weight-bold, 700);
}

.lotus-mobile-drawer__close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 2.75rem;
  min-height: 2.75rem;
  width: 2.75rem;
  height: 2.75rem;
  border-radius: var(--lotus-radius-pill, 9999px);
  border: 1px solid transparent;
  background: transparent;
  color: var(--lotus-ink-muted, #62586a);
  cursor: pointer;
}

.lotus-mobile-drawer__nav {
  flex: 1 1 auto;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  padding: var(--lotus-space-4, 1rem);
}

.lotus-mobile-drawer__group {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  margin-bottom: 0.5rem;
}

.lotus-mobile-drawer__group-label {
  padding: 0.35rem 0.65rem;
  font-size: var(--lotus-text-xs, 0.75rem);
  font-weight: var(--lotus-weight-bold, 700);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--lotus-ink-muted, #62586a);
}

.lotus-mobile-drawer__link {
  display: flex;
  align-items: center;
  min-height: 2.75rem;
  padding: 0.55rem 0.75rem;
  border-radius: var(--lotus-radius-md, 0.625rem);
  color: var(--lotus-ink, #221c25);
  text-decoration: none;
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-semibold, 600);
}

.lotus-mobile-drawer__link--nested {
  padding-left: 1.25rem;
}

.lotus-mobile-drawer__group-label--active {
  color: var(--lotus-accent-text, var(--ui-accent-text));
}

.lotus-mobile-drawer__link:hover,
.lotus-mobile-drawer__link--active {
  background-color: var(--lotus-accent-bg, #f7eefa);
  color: var(--lotus-accent-text, var(--ui-accent-text));
}

.lotus-mobile-drawer__link--active {
  font-weight: var(--lotus-weight-bold, 700);
  box-shadow: inset 3px 0 0 var(--lotus-accent-text, var(--ui-accent-text));
}

.lotus-mobile-drawer__actions {
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-2, 0.5rem);
  padding: var(--lotus-space-4, 1rem);
  border-top: 1px solid var(--lotus-border-subtle, #eae4ed);
}

@media (max-width: 1360px) {
  .lotus-header__inner {
    width: min(95%, 78rem);
    gap: var(--lotus-space-2, 0.5rem);
  }
  .lotus-nav__list {
    gap: 0;
  }
  .lotus-nav__trigger,
  .lotus-nav__link {
    padding-inline: 0.5rem;
    font-size: 0.84375rem;
    gap: 0.2rem;
  }
  .lotus-header__desktop-actions {
    gap: 0.375rem;
  }
  .lotus-header__desktop-actions .lotus-select__trigger {
    padding-inline: 0.65rem;
    gap: 0.45rem;
  }
}

@media (min-width: 1181px) {
  .lotus-mobile-drawer__overlay,
  .lotus-mobile-drawer__content {
    display: none;
  }
}

@media (max-width: 1180px) {
  .lotus-header__inner {
    grid-template-columns: auto auto;
    justify-content: space-between;
    width: min(92%, 78rem);
  }

  .lotus-header__nav-zone {
    display: none;
  }

  .lotus-header:not(.lotus-header--no-nav) .lotus-header__desktop-actions {
    display: none;
  }

  .lotus-header:not(.lotus-header--no-nav) .lotus-header__menu-btn {
    display: inline-flex;
  }

  .lotus-header--no-nav .lotus-header__desktop-actions {
    flex-wrap: wrap;
    justify-content: flex-end;
  }
}
</style>
