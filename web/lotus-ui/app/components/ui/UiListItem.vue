<template>
  <component
    :is="rootTag"
    class="ui-list-item"
    :class="[
      {
        'ui-list-item--clickable': isClickable,
        'ui-list-item--active': active,
        'ui-list-item--dense': dense,
        'ui-list-item--disabled': isDisabled,
      },
      active && activeClass ? activeClass : undefined,
    ]"
    :to="isCustomLink ? to : undefined"
    :href="resolvedHref"
    :target="target"
    :rel="computedRel"
    :tabindex="computedTabIndex"
    :role="computedRole"
    :aria-disabled="isDisabled ? 'true' : undefined"
    @click="onClick"
    @keydown.enter="onKeyActivate"
    @keydown.space.prevent="onKeyActivate"
  >
    <div v-if="$slots.avatar" class="ui-list-item__avatar">
      <slot name="avatar" />
    </div>
    <div class="ui-list-item__main">
      <slot />
    </div>
    <div v-if="$slots.side" class="ui-list-item__side">
      <slot name="side" />
    </div>
  </component>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { Component } from 'vue'
import {
  useUiLinkComponent,
  type UiRouteLocation,
} from '../../../src/helpers/ui-context'

const props = withDefaults(
  defineProps<{
    tag?: string
    clickable?: boolean
    active?: boolean
    activeClass?: string
    dense?: boolean
    disable?: boolean
    disabled?: boolean
    to?: UiRouteLocation
    linkComponent?: Component | string
    href?: string
    target?: string
    rel?: string
    tabindex?: number | string
  }>(),
  {
    tag: 'div',
    clickable: false,
    active: false,
    activeClass: undefined,
    dense: false,
    disable: false,
    disabled: false,
    to: undefined,
    linkComponent: undefined,
    href: undefined,
    target: undefined,
    rel: undefined,
    tabindex: undefined,
  },
)

const emit = defineEmits<{
  (e: 'click', event: Event): void
}>()

const resolveLinkComponent = useUiLinkComponent(() => props.linkComponent)

const isDisabled = computed(() => props.disable || props.disabled)
const isClickable = computed(
  () => props.clickable || props.to !== undefined || props.href !== undefined,
)

const resolvedLinkTag = computed(() =>
  props.to !== undefined ? resolveLinkComponent() : null,
)

const isCustomLink = computed(() => resolvedLinkTag.value !== null)

const resolvedHref = computed(() => {
  if (props.href !== undefined) return props.href
  if (!isCustomLink.value && typeof props.to === 'string') return props.to
  return undefined
})

const rootTag = computed<Component | string>(() => {
  if (resolvedLinkTag.value !== null) return resolvedLinkTag.value
  if (resolvedHref.value !== undefined) return 'a'
  return props.tag
})

const computedRel = computed(() => {
  if (props.rel) return props.rel
  if (props.target === '_blank') return 'noopener noreferrer'
  return undefined
})

const computedRole = computed(() => {
  if (isCustomLink.value || rootTag.value === 'a') return undefined
  return isClickable.value ? 'button' : 'listitem'
})

const computedTabIndex = computed(() => {
  if (isDisabled.value) return -1
  if (props.tabindex !== undefined) return props.tabindex
  return isClickable.value && !isCustomLink.value && rootTag.value === 'div'
    ? 0
    : undefined
})

function onClick(event: MouseEvent): void {
  if (isDisabled.value) {
    event.preventDefault()
    event.stopPropagation()
    return
  }
  emit('click', event)
}

function onKeyActivate(event: KeyboardEvent): void {
  if (!isClickable.value || isDisabled.value) return
  if (!isCustomLink.value && rootTag.value === 'div') {
    emit('click', event)
  }
}
</script>
