<template>
  <Teleport to="body" :disabled="!shouldTeleport">
    <div
      v-if="isOpen && isOverlay"
      class="ui-drawer__backdrop"
      data-ui-drawer-backdrop
      aria-hidden="true"
      @click="closeOverlay"
    />
    <aside
      v-show="isOpen"
      class="ui-drawer"
      :class="[
        `ui-drawer--${side}`,
        isOverlay ? 'ui-drawer--overlay' : 'ui-drawer--standard',
        {
          'ui-drawer--bordered': bordered,
          'ui-drawer--elevated': elevated,
          'ui-drawer--flush': flush,
        },
      ]"
      :style="drawerStyle"
      data-ui-drawer
      :data-ui-drawer-side="side"
      :data-ui-drawer-overlay="isOverlay ? 'true' : undefined"
      :data-ui-overlay="isOverlay && isOpen ? 'true' : undefined"
      :data-state="isOpen ? 'open' : 'closed'"
      :role="isLabelled && isOverlay ? 'dialog' : undefined"
      :aria-modal="isLabelled && isOverlay ? 'true' : undefined"
      :aria-labelledby="isLabelled && isOverlay && titleId ? titleId : undefined"
      :aria-label="
        isLabelled && isOverlay && !titleId ? ariaLabel || title : undefined
      "
      v-bind="$attrs"
    >
      <div class="ui-drawer__content" :data-testid="contentTestId || undefined">
        <header v-if="title" class="ui-drawer__header" data-ui-drawer-header>
          <div class="ui-drawer__heading">
            <h2 :id="titleId || undefined" class="ui-drawer__title">{{ title }}</h2>
            <p v-if="subtitle" class="ui-drawer__subtitle">{{ subtitle }}</p>
          </div>
          <div class="ui-drawer__header-actions">
            <slot name="header-actions" />
            <button
              type="button"
              class="ui-drawer__close"
              data-ui-drawer-close
              :aria-label="resolvedCloseLabel"
              @click="closeOverlay"
            >
              <svg
                viewBox="0 0 24 24"
                width="18"
                height="18"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M18 6 6 18" />
                <path d="m6 6 12 12" />
              </svg>
            </button>
          </div>
        </header>
        <div v-if="title" class="ui-drawer__body" data-ui-drawer-body>
          <slot />
        </div>
        <slot v-else />
      </div>
    </aside>
  </Teleport>
</template>

<script lang="ts">
export default {
  inheritAttrs: false,
}
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, watchEffect } from 'vue'
import { useUiLayoutShell } from '../../../src/helpers/UiLayoutShell'
import { useUiTranslate } from '../../../src/helpers/ui-context'

const props = withDefaults(
  defineProps<{
    modelValue?: boolean
    side?: 'left' | 'right'
    width?: number
    breakpoint?: number
    /** Optional explicit viewport width override (bypasses `matchMedia` / `window.innerWidth`). */
    viewportWidth?: number
    showIfAbove?: boolean
    bordered?: boolean
    elevated?: boolean
    overlay?: boolean
    behavior?: 'default' | 'desktop' | 'mobile'
    /** Additive: alias for `modelValue` (matches the legacy VaseDrawer `open` prop). `open` wins when both are set. */
    open?: boolean
    /**
     * Additive: flush full-height sheet pinned to the `side` edge. Implies overlay
     * behavior, `overscroll-behavior: contain`, and mobile safe-area padding.
     */
    flush?: boolean
    /** Additive: render into `document.body` (disabled during SSR). Default `false`. */
    teleport?: boolean
    /** Additive: when set, renders a header with title, subtitle, `header-actions` slot, and a close button. */
    title?: string
    subtitle?: string
    titleId?: string
    ariaLabel?: string
    closeLabel?: string
    contentTestId?: string
  }>(),
  {
    modelValue: false,
    side: 'left',
    width: 300,
    breakpoint: 1023,
    viewportWidth: undefined,
    showIfAbove: false,
    bordered: false,
    elevated: false,
    overlay: false,
    behavior: 'default',
    open: undefined,
    flush: false,
    teleport: false,
    title: '',
    subtitle: '',
    titleId: undefined,
    ariaLabel: undefined,
    closeLabel: undefined,
    contentTestId: undefined,
  },
)

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'show'): void
  (e: 'hide'): void
  /** Additive: fires whenever the drawer requests to close (backdrop, Escape, close button). */
  (e: 'close'): void
}>()

const shell = useUiLayoutShell()
const translate = useUiTranslate()

const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined'
const isOpen = computed(() => props.open ?? props.modelValue)
const shouldTeleport = computed(() => props.teleport && isBrowser)
const isLabelled = computed(() => Boolean(props.title || props.ariaLabel))
const resolvedCloseLabel = computed(() => translate('close', props.closeLabel, 'Close'))

function evaluateBelowBreakpoint(bp: number): boolean {
  if (typeof window === 'undefined') return false
  if (typeof window.matchMedia === 'function') {
    const mql = window.matchMedia(`(max-width: ${bp}px)`)
    if (mql && typeof mql.matches === 'boolean') {
      // In synthetic DOM test environments (happy-dom/jsdom) where matchMedia
      // defaults to false unless mocked, also respect window.innerWidth if modified.
      if (mql.matches) return true
      if (typeof window.innerWidth === 'number' && window.innerWidth > 0) {
        return window.innerWidth <= bp
      }
      return false
    }
  }
  return typeof window.innerWidth === 'number' ? window.innerWidth <= bp : false
}

const belowBreakpoint = ref(evaluateBelowBreakpoint(props.breakpoint))

let mediaQueryList: MediaQueryList | null = null

function onMediaChange() {
  belowBreakpoint.value = evaluateBelowBreakpoint(props.breakpoint)
}

function teardownBreakpointListeners() {
  if (mediaQueryList) {
    if (typeof mediaQueryList.removeEventListener === 'function') {
      mediaQueryList.removeEventListener('change', onMediaChange)
    }
    mediaQueryList = null
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('resize', onMediaChange)
  }
}

function setupBreakpointListeners(bp: number) {
  teardownBreakpointListeners()
  belowBreakpoint.value = evaluateBelowBreakpoint(bp)
  if (typeof window === 'undefined') return
  if (typeof window.matchMedia === 'function') {
    mediaQueryList = window.matchMedia(`(max-width: ${bp}px)`)
    if (mediaQueryList && typeof mediaQueryList.addEventListener === 'function') {
      mediaQueryList.addEventListener('change', onMediaChange)
    }
  }
  window.addEventListener('resize', onMediaChange, { passive: true })
}

onMounted(() => {
  setupBreakpointListeners(props.breakpoint)
})

watch(
  () => props.breakpoint,
  bp => {
    setupBreakpointListeners(bp)
  },
)

const isOverlay = computed(() => {
  if (props.overlay || props.flush || props.behavior === 'mobile') return true
  if (props.behavior === 'desktop') return false
  if (props.viewportWidth !== undefined) {
    return props.viewportWidth <= props.breakpoint
  }
  return belowBreakpoint.value
})

const drawerStyle = computed(() => ({
  width: `${props.width}px`,
}))

function closeOverlay() {
  if (isOpen.value) {
    emit('update:modelValue', false)
    emit('close')
  }
}

function onWindowKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && isOpen.value && isOverlay.value) {
    closeOverlay()
  }
}

watch(
  () => isOpen.value && isOverlay.value,
  active => {
    if (typeof window === 'undefined') return
    if (active) {
      window.addEventListener('keydown', onWindowKeydown)
    } else {
      window.removeEventListener('keydown', onWindowKeydown)
    }
  },
  { immediate: true },
)

watch(
  isOverlay,
  (nextOverlay, prevOverlay) => {
    if (!props.showIfAbove) return
    if (prevOverlay === undefined) {
      if (!nextOverlay && !isOpen.value) {
        emit('update:modelValue', true)
      }
      return
    }
    if (nextOverlay && !prevOverlay && isOpen.value) {
      emit('update:modelValue', false)
    } else if (!nextOverlay && prevOverlay && !isOpen.value) {
      emit('update:modelValue', true)
    }
  },
  { immediate: true },
)

watch(
  () => isOpen.value,
  (open, prev) => {
    if (prev === undefined) return
    if (open) emit('show')
    else emit('hide')
  },
)

watchEffect(() => {
  if (!shell) return
  const dockedWidth = !isOverlay.value && isOpen.value ? props.width : 0
  if (props.side === 'left') {
    shell.setLeftDrawerWidth?.(dockedWidth)
  } else {
    shell.setRightDrawerWidth?.(dockedWidth)
  }
})

onBeforeUnmount(() => {
  teardownBreakpointListeners()
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', onWindowKeydown)
  }
  if (!shell) return
  if (props.side === 'left') {
    shell.setLeftDrawerWidth?.(0)
  } else {
    shell.setRightDrawerWidth?.(0)
  }
})
</script>
