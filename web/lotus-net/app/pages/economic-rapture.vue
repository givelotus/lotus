<script setup>
import { useI18n } from "vue-i18n"
import LotusButton from "../components/ui/LotusButton.vue"

// The full-viewport view of the economic-rapture infographic. It is an ordinary
// route, not an overlay: the site masthead and footer step aside and the bar
// below carries the way back.
const { t } = useI18n({ useScope: "global" })
const config = useRuntimeConfig().public
const vaseUrl = computed(() => config.publicWallet || "https://wallet.lotus.net/live.html")

useHead({
  title: () => t("raptureInfographic.page.title"),
  meta: [{ name: "description", content: () => t("raptureInfographic.page.description") }],
  bodyAttrs: { class: "rapture-fullview" },
})

const stage = ref(null)
const nativeFullscreen = ref(false)
const isExpanded = ref(false)
const isFullscreen = computed(() => nativeFullscreen.value || isExpanded.value)
const sync = () => {
  nativeFullscreen.value = document.fullscreenElement === stage.value
  if (nativeFullscreen.value) isExpanded.value = false
}

function onKeydown(event) {
  if (event.key === "Escape" && isExpanded.value && !document.fullscreenElement) {
    isExpanded.value = false
  }
}

onMounted(() => {
  document.addEventListener("fullscreenchange", sync)
  window.addEventListener("keydown", onKeydown)
})
onBeforeUnmount(() => {
  document.removeEventListener("fullscreenchange", sync)
  window.removeEventListener("keydown", onKeydown)
})

async function toggleFullscreen() {
  if (document.fullscreenElement) {
    try {
      await document.exitFullscreen()
      return
    } catch {
      // Fall through to CSS expanded toggle.
    }
  }
  if (isExpanded.value) {
    isExpanded.value = false
    return
  }
  if (document.fullscreenEnabled && stage.value?.requestFullscreen) {
    try {
      await Promise.race([stage.value.requestFullscreen(), new Promise((resolve) => setTimeout(resolve, 200))])
      if (document.fullscreenElement === stage.value) return
    } catch {
      // Headless or embedded browsers may reject requestFullscreen(); use CSS expanded mode.
    }
  }
  isExpanded.value = true
}
</script>

<template>
  <main id="content" ref="stage" tabindex="-1" class="rapture-stage" :class="{ 'rapture-stage-expanded': isExpanded }">
    <div class="rapture-bar">
      <NuxtLink class="rapture-back" to="/why-lotus/#how-lotus-grows">
        <span aria-hidden="true">←</span> {{ t("raptureInfographic.page.back") }}
      </NuxtLink>
      <button type="button" class="rapture-toggle" :aria-pressed="isFullscreen ? 'true' : 'false'" @click="toggleFullscreen">
        {{ t(isFullscreen ? "raptureInfographic.page.exitFullscreen" : "raptureInfographic.page.enterFullscreen") }}
      </button>
    </div>
    <EconomicRaptureInfographic />
    <div class="rapture-more">
      <div class="rapture-more-actions">
        <LotusButton :href="vaseUrl" external variant="primary">Open Vase Web ↗</LotusButton>
        <LotusButton to="/get-started/" variant="secondary">Get started</LotusButton>
      </div>
      <NuxtLink class="rapture-paper-link" to="/research/#money">{{ t("raptureInfographic.page.paper") }}</NuxtLink>
    </div>
  </main>
</template>

<style>
body.rapture-fullview #site-masthead,
body.rapture-fullview .site-footer {
  display: none;
}
</style>

<style scoped>
.rapture-stage {
  min-height: 100vh;
  min-height: 100dvh;
  padding: clamp(0.9rem, 2.2vw, 2rem) clamp(0.9rem, 2.6vw, 2.6rem) 2rem;
  background: var(--paper);
  outline: none;
}
.rapture-stage:fullscreen,
.rapture-stage.rapture-stage-expanded {
  overflow: auto;
}
.rapture-stage.rapture-stage-expanded {
  position: fixed;
  inset: 0;
  z-index: 40;
}
.rapture-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem 1rem;
  margin: 0 auto clamp(1rem, 2vw, 1.6rem);
  max-width: 118rem;
}
.rapture-back,
.rapture-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  min-height: 2.75rem;
  padding: 0.5rem 1.1rem;
  border: 1.5px solid var(--purple);
  border-radius: 2rem;
  font: inherit;
  font-weight: 800;
  text-decoration: none;
  cursor: pointer;
}
.rapture-back {
  background: var(--purple);
  color: #fff;
}
.rapture-toggle {
  background: #fff;
  color: var(--purple);
}
.rapture-toggle:focus-visible {
  outline: 3px solid #1768a1;
  outline-offset: 4px;
}
.rapture-stage > :deep(.ri) {
  max-width: 118rem;
  margin: 0 auto;
}
.rapture-more {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.9rem 1.4rem;
  max-width: 118rem;
  margin: 1.8rem auto 0;
  padding-top: 1.25rem;
  border-top: 1px solid #e3dae6;
}
.rapture-more-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem;
}
.rapture-paper-link {
  font-weight: 700;
}
</style>
