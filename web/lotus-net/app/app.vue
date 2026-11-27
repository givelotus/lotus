<script setup>
const localReview = useLocalReview()
const config = useRuntimeConfig().public
const links = [
  { to: "/v2/", label: "Lotus V2" },
  { to: "/wallets/", label: "Wallets" },
  { to: "/learn/", label: "Learn" },
  { to: "/developers/", label: "Developers" },
  { to: "/developers/explorer/", label: "Explorer" },
  { to: "/downloads/", label: "Downloads" },
  { to: "/get-started/", label: "Get started" },
];
</script>

<template>
  <div>
    <NuxtRouteAnnouncer />
    <a class="skip" href="#content">Skip to content</a>
    <header>
      <div class="bar">
        <NuxtLink class="brand" to="/" aria-label="Lotus home">
          <img alt="Lotus" src="/assets/lotus-primary.png" />
        </NuxtLink>
        <nav aria-label="Main">
          <template v-for="link in links" :key="link.to">
            <a v-if="localReview && link.label === 'Explorer'" :href="config.reviewExplorer">{{ link.label }}</a>
            <NuxtLink v-else :to="link.to">{{ link.label }}</NuxtLink>
          </template>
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
      </div>
    </footer>
  </div>
</template>
