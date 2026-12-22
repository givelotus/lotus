<template>
  <DialogRoot
    :open="isControlled ? open : internalOpen"
    :modal="modal"
    @update:open="handleOpenChange"
  >
    <DialogTrigger v-if="$slots.trigger" as-child>
      <slot name="trigger" />
    </DialogTrigger>

    <DialogPortal>
      <DialogOverlay class="ui-dialog__overlay" />
      <DialogContent
        ref="contentRef"
        data-ui-overlay="dialog"
        :data-persistent="!dismissible ? 'true' : undefined"
        class="ui-dialog__content"
        :class="[`ui-dialog__content--${size}`, contentClass]"
        @escape-key-down="onEscapeKeyDown"
        @pointer-down-outside="onOutsideInteract"
        @interact-outside="onOutsideInteract"
      >
        <div
          v-if="
            !hideHeader &&
            (title || description || $slots.title || (showClose && dismissible))
          "
          class="ui-dialog__header"
        >
          <div class="ui-dialog__headings">
            <DialogTitle v-if="title || $slots.title" class="ui-dialog__title">
              <slot name="title">{{ title }}</slot>
            </DialogTitle>
            <DialogDescription
              v-if="description || $slots.description"
              class="ui-dialog__description"
            >
              <slot name="description">{{ description }}</slot>
            </DialogDescription>
          </div>
          <DialogClose
            v-if="showClose && dismissible"
            class="ui-dialog__close"
            :aria-label="resolvedCloseLabel"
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
              <path
                d="M18 6 6 18M6 6l12 12"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </DialogClose>
        </div>
        <template v-else>
          <DialogTitle v-if="title" class="ui-sr-only">
            {{ title }}
          </DialogTitle>
          <DialogDescription v-if="description" class="ui-sr-only">
            {{ description }}
          </DialogDescription>
        </template>

        <div class="ui-dialog__body">
          <slot :close="closeDialog" />
        </div>

        <div v-if="$slots.footer" class="ui-dialog__footer">
          <slot name="footer" :close="closeDialog" />
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  DialogTrigger,
} from 'reka-ui'
import {
  coordinateOverlayEscape,
  providePopupClose,
  resolveOverlayElement,
} from '../../../src/helpers/popup-close'
import { useUiTranslate } from '../../../src/helpers/ui-context'

export type UiDialogSize = 'sm' | 'md' | 'lg' | 'drawer'

const props = withDefaults(
  defineProps<{
    open?: boolean
    defaultOpen?: boolean
    title?: string
    description?: string
    size?: UiDialogSize
    closeLabel?: string
    showClose?: boolean
    hideHeader?: boolean
    modal?: boolean
    dismissible?: boolean
    contentClass?: string
  }>(),
  {
    open: undefined,
    defaultOpen: false,
    title: undefined,
    description: undefined,
    size: 'md',
    closeLabel: undefined,
    showClose: true,
    hideHeader: false,
    modal: true,
    dismissible: true,
    contentClass: undefined,
  },
)

const emit = defineEmits<{
  'update:open': [open: boolean]
}>()

const translate = useUiTranslate()
const internalOpen = ref(props.defaultOpen)
const contentRef = ref<unknown>(null)
const isControlled = computed(() => props.open !== undefined)

const resolvedCloseLabel = computed(() =>
  translate('close', props.closeLabel, 'Close'),
)

function handleOpenChange(nextOpen: boolean) {
  if (!isControlled.value) {
    internalOpen.value = nextOpen
  }
  emit('update:open', nextOpen)
}

function closeDialog() {
  if (!props.dismissible) return
  handleOpenChange(false)
}

providePopupClose(closeDialog)

function onEscapeKeyDown(event: KeyboardEvent) {
  coordinateOverlayEscape(event, resolveOverlayElement(contentRef.value), {
    persistent: !props.dismissible,
  })
}

function onOutsideInteract(event: Event) {
  if (!props.dismissible) {
    event.preventDefault()
  }
}

defineExpose({
  close: closeDialog,
})
</script>
