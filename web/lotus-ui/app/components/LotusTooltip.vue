<script setup lang="ts">
import {
  TooltipArrow,
  TooltipContent,
  TooltipPortal,
  TooltipProvider,
  TooltipRoot,
  TooltipTrigger,
} from "reka-ui";

withDefaults(
  defineProps<{
    content?: string;
    side?: "top" | "right" | "bottom" | "left";
    sideOffset?: number;
    delayDuration?: number;
  }>(),
  {
    content: undefined,
    side: "top",
    sideOffset: 6,
    delayDuration: 200,
  },
);
</script>

<template>
  <TooltipProvider :delay-duration="delayDuration">
    <TooltipRoot>
      <TooltipTrigger as-child>
        <slot />
      </TooltipTrigger>
      <TooltipPortal>
        <TooltipContent :side="side" :side-offset="sideOffset" class="lotus-tooltip__content">
          <slot name="content">{{ content }}</slot>
          <TooltipArrow class="lotus-tooltip__arrow" :width="10" :height="5" />
        </TooltipContent>
      </TooltipPortal>
    </TooltipRoot>
  </TooltipProvider>
</template>

<style>
.lotus-tooltip__content {
  z-index: var(--lotus-z-tooltip, 80);
  max-width: 18rem;
  padding: 0.4rem 0.7rem;
  border-radius: var(--lotus-radius-sm, 0.375rem);
  background-color: var(--lotus-ink, #221c25);
  color: var(--lotus-surface, #ffffff);
  font-family: var(--lotus-font-sans, sans-serif);
  font-size: var(--lotus-text-xs, 0.75rem);
  font-weight: var(--lotus-weight-medium, 500);
  line-height: 1.4;
  box-shadow: var(--lotus-shadow-md, 0 6px 20px rgba(34, 28, 37, 0.16));
}

.lotus-tooltip__arrow {
  fill: var(--lotus-ink, #221c25);
}
</style>
