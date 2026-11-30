<script setup>
const config = useRuntimeConfig().public
const localReview = useLocalReview()
const canJoin = computed(() => config.hostedReview || (localReview.value && config.memberPilot))

useHead({ title: 'Community' })
</script>

<template>
  <main id="content" tabindex="-1" class="article community">
    <h1>{{ canJoin ? 'Join Lotusia' : 'The Lotus community' }}</h1>
    <p class="community-lead">Help shape a kind of money you’d want to use with people you know.</p>
    <div v-if="canJoin" class="actions">
      <NuxtLink class="button" to="/citizens/">Create a Citizens account</NuxtLink>
      <NuxtLink to="/citizens/?signin=1">Sign in</NuxtLink>
    </div>
    <template v-else>
      <p>Citizens accounts aren’t open yet.</p>
      <div class="actions">
        <NuxtLink class="button" to="/updates/">Read Lotus Updates</NuxtLink>
        <a href="/updates/feed.xml">Follow updates by RSS</a>
      </div>
    </template>

    <p>Citizens is where you can follow the project and choose which updates you receive.
      Membership is free and you can join without a wallet.</p>

    <h2>Get to know Lotus</h2>
    <p><NuxtLink to="/learn/payment/">Follow a recorded payment</NuxtLink> to see what arrived
      in the other person’s wallet. <NuxtLink to="/gameplan/">Read the Gameplan</NuxtLink>
      to see how a few people might start using Lotus together.</p>

    <h2>Print and share</h2>
    <p><NuxtLink to="/community/stickers/">Print a sheet of Lotus stickers</NuxtLink> or download
      the <a href="/assets/lotus-primary.png" download>Lotus wordmark</a> and
      <a href="/assets/lotus-icon.png" download>Lotus icon</a> as PNG files.</p>

    <p v-if="localReview && config.integratedReview">
      <NuxtLink to="/review/merch/">Preview Lotus merchandise</NuxtLink>
    </p>
    <h2>Tell us what would make Lotus useful to you</h2>
    <p>What are you trying to do? Where did you get stuck? Share a suggestion in the
      <a href="https://github.com/givelotus/lotus/issues">Lotus public issue tracker</a>.</p>
  </main>
</template>

<style scoped>
.community-lead {
  font-size: clamp(1.25rem, 3vw, 1.65rem);
  font-weight: 650;
  line-height: 1.25;
}
.community .button { display: inline-block; }
</style>
