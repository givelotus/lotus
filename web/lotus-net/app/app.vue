<script setup>
import { useI18n } from "vue-i18n"

const { locale, t } = useI18n({ useScope: "global" })
useHead({ htmlAttrs: { lang: locale } })

const localReview = useLocalReview()
const config = useRuntimeConfig().public
const canJoin = computed(() => config.hostedReview || (localReview.value && config.memberPilot))
const menuOpen = ref(false)
const menuReady = ref(false)
const menuButton = ref(null)
const route = useRoute()

onNuxtReady(() => { menuReady.value = true })

watch(() => route.fullPath, () => { menuOpen.value = false })

function closeMenu(event) {
  if (!menuOpen.value) return
  event.preventDefault()
  menuOpen.value = false
  menuButton.value?.focus()
}
const links = [
  { to: "/why-lotus/", message: "navigation.whyLotus" },
  { to: "/wallets/", message: "navigation.wallets" },
  { to: "/learn/", message: "navigation.learn" },
  { to: "/developers/", message: "navigation.developers" },
  { to: "/developers/explorer/", message: "navigation.explorerStatus" },
  { to: "/downloads/", message: "navigation.downloads" },
  { to: "/get-started/", message: "navigation.getStarted" },
];
</script>

<template>
  <div>
    <NuxtRouteAnnouncer />
    <a class="skip" href="#content">{{ t('navigation.skip') }}</a>
    <header id="site-masthead">
      <div class="bar" @keydown.esc="closeMenu">
        <NuxtLink class="brand" to="/" :aria-label="t('navigation.home')">
          <img alt="Lotus" src="/assets/lotus-primary.png" />
        </NuxtLink>
        <button
          ref="menuButton"
          type="button"
          class="menu-toggle"
          aria-controls="main-navigation"
          :aria-expanded="menuOpen"
          :disabled="!menuReady"
          @click="menuOpen = !menuOpen"
        >{{ t('navigation.menu') }}</button>
        <nav id="main-navigation" :class="{ 'menu-open': menuOpen }" :aria-label="t('navigation.main')">
          <template v-for="link in links" :key="link.to">
            <a v-if="config.publicExplorer && link.to === '/developers/explorer/'" :href="config.publicExplorer">{{ t('navigation.explorer') }}</a>
            <a v-else-if="localReview && !config.reviewPeerExplorer && link.to === '/developers/explorer/'" :href="config.reviewGcpExplorer || config.reviewExplorer">{{ t('navigation.explorer') }}</a>
            <NuxtLink v-else-if="localReview || link.to !== '/developers/explorer/'" :to="link.to">{{ t(link.message) }}</NuxtLink>
          </template>
          <NuxtLink :to="canJoin ? '/citizens/' : '/community/'">{{ t(canJoin ? 'navigation.join' : 'navigation.community') }}</NuxtLink>
        </nav>
      </div>
    </header>
    <NuxtPage />
    <footer>
      <div class="bar">
        <NuxtLink class="brand" to="/"
          ><img alt="Lotus" src="/assets/lotus-primary.png"
        /></NuxtLink>
        <NuxtLink to="/downloads/">{{ t('navigation.downloads') }}</NuxtLink>
        <NuxtLink to="/developers/">{{ t('navigation.build') }}</NuxtLink>
        <NuxtLink to="/rapture/">{{ t('navigation.rapture') }}</NuxtLink>
        <NuxtLink to="/research/">{{ t('navigation.research') }}</NuxtLink>
        <NuxtLink to="/writing/">{{ t('navigation.writing') }}</NuxtLink>
        <NuxtLink to="/history/">{{ t('navigation.history') }}</NuxtLink>
        <NuxtLink to="/gameplan/">{{ t('navigation.gameplan') }}</NuxtLink>
        <NuxtLink to="/community/">{{ t('navigation.community') }}</NuxtLink>
        <NuxtLink to="/updates/">{{ t('navigation.updates') }}</NuxtLink>
        <NuxtLink to="/legacy/">{{ t('navigation.legacy') }}</NuxtLink>
      </div>
    </footer>
  </div>
</template>
