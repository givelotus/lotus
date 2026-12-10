<template>
  <div
    v-if="modelValue && isOverlay"
    class="ui-drawer__backdrop"
    data-ui-drawer-backdrop
    aria-hidden="true"
    @click="closeOverlay"
  />
  <aside
    v-show="modelValue"
    class="ui-drawer"
    :class="[
      `ui-drawer--${side}`,
      isOverlay ? 'ui-drawer--overlay' : 'ui-drawer--standard',
      {
        'ui-drawer--bordered': bordered,
        'ui-drawer--elevated': elevated,
      },
    ]"
    :style="drawerStyle"
    data-ui-drawer
    :data-ui-drawer-side="side"
    :data-ui-drawer-overlay="isOverlay ? 'true' : undefined"
    :data-ui-overlay="isOverlay && modelValue ? 'true' : undefined"
    :data-state="modelValue ? 'open' : 'closed'"
    v-bind="$attrs"
  >
    <div class="ui-drawer__content">
      <slot />
    </div>
  </aside>
</template>

<script lang="ts">
export default {
  inheritAttrs: false,
}
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, watchEffect } from 'vue'
import { useUiLayoutShell } from '../../../src/helpers/UiLayoutShell'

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
  },
)

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'show'): void
  (e: 'hide'): void
}>()

const shell = useUiLayoutShell()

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
  if (props.overlay || props.behavior === 'mobile') return true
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
  if (props.modelValue) {
    emit('update:modelValue', false)
  }
}

function onWindowKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && props.modelValue && isOverlay.value) {
    closeOverlay()
  }
}

watch(
  () => props.modelValue && isOverlay.value,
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
      if (!nextOverlay && !props.modelValue) {
        emit('update:modelValue', true)
      }
      return
    }
    if (nextOverlay && !prevOverlay && props.modelValue) {
      emit('update:modelValue', false)
    } else if (!nextOverlay && prevOverlay && !props.modelValue) {
      emit('update:modelValue', true)
    }
  },
  { immediate: true },
)

watch(
  () => props.modelValue,
  (open, prev) => {
    if (prev === undefined) return
    if (open) emit('show')
    else emit('hide')
  },
)

watchEffect(() => {
  if (!shell) return
  const dockedWidth = !isOverlay.value && props.modelValue ? props.width : 0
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
