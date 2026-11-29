<script setup>
const localReview = useLocalReview()
const config = useRuntimeConfig().public
const links = [
  { to: "/why-lotus/", label: "Why Lotus" },
  { to: "/wallets/", label: "Wallets" },
  { to: "/learn/", label: "Learn" },
  { to: "/developers/", label: "Developers" },
  { to: "/developers/explorer/", label: "Explorer status" },
  { to: "/downloads/", label: "Downloads" },
  { to: "/get-started/", label: "Get started" },
];
</script>

<template>
  <div>
    <NuxtRouteAnnouncer />
    <a class="skip" href="#content">Skip to content</a>
    <header id="site-masthead">
      <div class="bar">
        <NuxtLink class="brand" to="/" aria-label="Lotus home">
          <img alt="Lotus" src="/assets/lotus-primary.png" />
        </NuxtLink>
        <nav aria-label="Main">
          <template v-for="link in links" :key="link.to">
            <a v-if="config.publicExplorer && link.to === '/developers/explorer/'" :href="config.publicExplorer">Explorer</a>
            <a v-else-if="localReview && !config.reviewPeerExplorer && link.to === '/developers/explorer/'" :href="config.reviewGcpExplorer || config.reviewExplorer">Explorer</a>
            <NuxtLink v-else-if="localReview || link.to !== '/developers/explorer/'" :to="link.to">{{ link.label }}</NuxtLink>
          </template>
          <NuxtLink :to="localReview && config.memberPilot ? '/review/account/' : '/community/'">Join</NuxtLink>
        </nav>
      </div>
    </header>
    <NuxtPage />
    <footer>
      <div class="bar">
        <NuxtLink class="brand" to="/"
          ><img alt="Lotus" src="/assets/lotus-primary.png"
        /></NuxtLink>
        <NuxtLink to="/downloads/">Downloads</NuxtLink>
        <NuxtLink to="/developers/">Build with Lotus</NuxtLink>
        <NuxtLink to="/rapture/">Rapture</NuxtLink>
        <NuxtLink to="/research/">Research</NuxtLink>
        <NuxtLink to="/writing/">Writing</NuxtLink>
        <NuxtLink to="/history/">History</NuxtLink>
        <NuxtLink to="/gameplan/">Gameplan</NuxtLink>
        <NuxtLink to="/community/">Community</NuxtLink>
        <NuxtLink to="/updates/">Updates</NuxtLink>
        <NuxtLink to="/legacy/">Legacy</NuxtLink>
      </div>
    </footer>
  </div>
</template>
