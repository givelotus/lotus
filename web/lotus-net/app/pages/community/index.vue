<script setup>
const config = useRuntimeConfig().public
const localReview = useLocalReview()
const canJoin = computed(() => config.publicCitizens || (localReview.value && config.memberPilot))

useHead({
  title: 'Community',
  meta: [{
    name: 'description',
    content: 'Meet Lotusia—the open community building and using Lotus. Join Rapture chat, print stickers, follow updates, or contribute on GitHub.',
  }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article community">
    <p class="eyebrow">Lotusia · Open to everyone</p>
    <h1>{{ canJoin ? 'Join Lotusia' : 'Welcome to the Lotus community' }}</h1>
    <p class="community-lead">
      Honest money starts with people who choose to build, give, and trade together.
    </p>
    <p class="lead">
      Whether you’re here to try your first test XPI payment, talk with neighbors on Rapture, print
      stickers for a local meetup, or write smart contracts, there’s a place for you in Lotusia.
    </p>

    <div v-if="canJoin" class="hero-actions">
      <NuxtLink class="btn-primary" to="/citizens/">Create a Citizens account</NuxtLink>
      <NuxtLink class="btn-secondary" to="/citizens/?signin=1">Sign in</NuxtLink>
      <NuxtLink class="text-link" to="/rapture/">Explore Rapture</NuxtLink>
    </div>
    <div v-else class="hero-actions">
      <NuxtLink class="btn-primary" to="/rapture/">Join the conversation on Rapture</NuxtLink>
      <NuxtLink class="btn-secondary" to="/updates/">Follow Lotus Updates</NuxtLink>
      <a class="text-link" href="/updates/feed.xml">Subscribe via RSS</a>
    </div>

    <p v-if="canJoin" class="citizens-note">
      Citizens membership is free—manage your newsletter preferences, link a Vase receiving address
      when you’re ready, and take part in upcoming community proposals.
    </p>

    <section aria-labelledby="get-involved">
      <h2 id="get-involved">Ways to get involved</h2>
      <div class="hub-grid">
        <article class="hub-card">
          <h3>Chat &amp; forums on Rapture</h3>
          <p>
            Meet the people building and testing Lotus in encrypted direct messages and open forums—with
            a built-in wallet and spam-free XPI stamps.
          </p>
          <NuxtLink to="/rapture/">Visit Rapture</NuxtLink>
        </article>

        <article class="hub-card">
          <h3>Discover Lotusia &amp; the Gameplan</h3>
          <p>
            Read the vision behind Lotusia and how local circles of trade grow from a first gift into
            everyday digital cash.
          </p>
          <NuxtLink to="/gameplan/#lotusia">What is Lotusia?</NuxtLink> ·
          <NuxtLink to="/gameplan/">Read the Gameplan</NuxtLink>
        </article>

        <article class="hub-card">
          <h3>Try a payment in 30 seconds</h3>
          <p>
            Follow a real confirmed testnet payment step by step, or open Vase Web and send free test
            XPI with a friend.
          </p>
          <NuxtLink to="/learn/payment/">Inspect a payment</NuxtLink> ·
          <NuxtLink to="/wallets/#vase">Open Vase Web</NuxtLink>
        </article>

        <article class="hub-card">
          <h3>Print &amp; share Lotus</h3>
          <p>
            Bring Lotus into the real world with a ready-to-print sheet of 24 stickers, or grab the
            official wordmark and icon for your meetup or storefront.
          </p>
          <NuxtLink to="/community/stickers/">Printable sticker sheet</NuxtLink> ·
          <a href="/assets/lotus-primary.png" download>Wordmark PNG</a> ·
          <a href="/assets/lotus-icon.png" download>Icon PNG</a>
        </article>
      </div>
    </section>

    <p v-if="localReview && config.integratedReview">
      <NuxtLink to="/review/merch/">Preview Lotus merchandise</NuxtLink>
    </p>

    <section aria-labelledby="for-developers" class="dev-band">
      <h2 id="for-developers">For builders &amp; developers</h2>
      <p>
        Writing a contract, running a node, integrating Chronik, or reporting a bug? Browse the
        protocol documentation and SDKs, or open a thread on the public GitHub repository.
      </p>
      <div class="dev-links">
        <NuxtLink to="/developers/">Developer portal &amp; specs</NuxtLink>
        <a href="https://github.com/givelotus/lotus/issues">GitHub issue tracker</a>
      </div>
    </section>
  </main>
</template>

<style scoped>
.eyebrow {
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 0.82rem;
  font-weight: 800;
  color: var(--purple);
  margin-bottom: 0.35rem;
}
.community-lead {
  font-size: clamp(1.3rem, 3.2vw, 1.75rem);
  font-weight: 750;
  line-height: 1.24;
  color: var(--purple);
  margin: 0.35rem 0 0.85rem;
}
.community .lead {
  font-size: clamp(1.04rem, 1.45vw, 1.18rem);
  line-height: 1.62;
  max-width: 62ch;
}
.hero-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.85rem 1.2rem;
  margin: 1.4rem 0 1.8rem;
}
.btn-primary,
.btn-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0.7rem 1.35rem;
  border-radius: 2rem;
  font-weight: 700;
  text-decoration: none;
  line-height: 1.2;
}
.btn-primary {
  background: var(--purple);
  color: #fff;
  border: 1px solid var(--purple);
}
.btn-primary:hover {
  filter: brightness(1.12);
}
.btn-secondary {
  background: transparent;
  color: var(--purple);
  border: 1px solid var(--purple);
}
.btn-secondary:hover {
  background: #f6edf8;
}
.text-link {
  font-weight: 650;
}
.citizens-note {
  padding: 0.9rem 1.15rem;
  border-radius: 0.75rem;
  background: #f6edf8;
  border: 1px solid #d9c0e0;
}
.hub-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
  gap: 1.1rem;
  margin: 1.15rem 0 2.2rem;
}
.hub-card {
  padding: 1.2rem 1.3rem;
  border: 1px solid var(--line);
  border-radius: 0.9rem;
  background: #fcf9fd;
}
.hub-card h3 {
  margin: 0 0 0.5rem;
  font-size: 1.12rem;
  color: var(--purple);
}
.hub-card p {
  margin: 0 0 0.75rem;
  font-size: 0.95rem;
  line-height: 1.55;
}
.dev-band {
  margin-top: 2rem;
  padding: clamp(1.2rem, 3vw, 1.75rem);
  border-radius: 1rem;
  border: 1px solid #d9c0e0;
  background: #f6edf8;
}
.dev-band h2 {
  margin: 0 0 0.5rem;
  color: var(--purple);
}
.dev-band p {
  margin: 0 0 0.95rem;
}
.dev-links {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem 1.5rem;
  font-weight: 700;
}
</style>
