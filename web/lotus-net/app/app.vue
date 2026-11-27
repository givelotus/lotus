<script setup>
const localReview = useLocalReview()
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
          <NuxtLink v-for="link in links" :key="link.to" :to="localReview && link.label === 'Explorer' ? 'http://127.0.0.1:4182/' : link.to">{{
            link.label
          }}</NuxtLink>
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
