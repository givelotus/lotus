<script setup>
const localReview = useLocalReview()
const config = useRuntimeConfig().public
const vaseUrl = computed(() => config.publicWallet || 'https://wallet.lotus.net/live.html')
const explorerUrl = computed(() => config.publicExplorer || 'https://explorer.lotus.net/')
const canTryPayment = computed(() => localReview.value && config.firstFundsPilot)
const canJoin = computed(() => config.publicCitizens || (localReview.value && config.memberPilot))
const homepage = 'https://lotus.net/'
const title = 'Lotus · Money is what we make it.'
const description = 'Digital cash you hold yourself—instant, safe to click, impossible to silently inflate, and started by giving it away.'
const shareImage = homepage + 'assets/lotus-share-card.png'
const shareImageAlt = 'Lotus flower mark beside the words “Money is what we make it.”'
const founderQuotes = [
  { text: 'Why should paying a neighbor require both of us to open an account with the same company?' },
  {
    text: 'When communication is mediated through centralized platforms, censorship is easy. When money is mediated through centralized rails, exclusion is trivial.',
    source: '/writing/what-comes-after-bitcoin/',
    title: 'What Comes After Bitcoin',
  },
]
const activeQuote = ref(0)
const founderQuote = computed(() => founderQuotes[activeQuote.value])

function nextQuote() {
  activeQuote.value = (activeQuote.value + 1) % founderQuotes.length
}

useHead({
  title: 'Home',
  link: [{ rel: 'canonical', href: homepage }],
})
useSeoMeta({
  description,
  ogTitle: title,
  ogDescription: description,
  ogSiteName: 'Lotus',
  ogType: 'website',
  ogUrl: homepage,
  ogImage: shareImage,
  ogImageWidth: 1200,
  ogImageHeight: 630,
  ogImageType: 'image/png',
  ogImageAlt: shareImageAlt,
  twitterCard: 'summary_large_image',
  twitterTitle: title,
  twitterDescription: description,
  twitterImage: shareImage,
  twitterImageAlt: shareImageAlt,
})
</script>

<template>
  <main id="content" tabindex="-1" class="home">
    <section class="hero">
      <div class="hero-stage">
        <div class="hero-text">
          <h1>Money is what <em>we make it.</em></h1>
          <p class="hero-promise">
            Digital cash you hold yourself—instant, safe to click, impossible to silently inflate,
            and started by giving it away.
          </p>
          <div class="actions">
            <a v-if="config.publicWallet" class="button" :href="config.publicWallet">Open Vase Web</a>
            <NuxtLink v-else class="button" to="/wallets/#vase">Open Vase Web</NuxtLink>
            <NuxtLink class="secondary-cta" to="/why-lotus/">Why Lotus?</NuxtLink>
            <NuxtLink class="text-cta" to="/developers/">For Developers</NuxtLink>
          </div>
        </div>
        <div class="hero-brand-art" aria-hidden="true">
          <img src="/assets/lotus-icon.png" alt="" width="192" height="192" fetchpriority="high" />
        </div>
      </div>
      <div class="founder">
        <span class="founder-photo"><img src="/assets/shammah-chancellor.jpg" alt="" width="80" height="80" /></span>
        <div class="founder-copy">
          <div aria-live="polite" aria-atomic="true">
            <blockquote>“{{ founderQuote.text }}”</blockquote>
            <p class="founder-credit">Shammah Chancellor <span>Founder of Lotus</span></p>
            <NuxtLink v-if="founderQuote.source" class="founder-source" :to="founderQuote.source">{{ founderQuote.title }}</NuxtLink>
          </div>
          <button type="button" class="next-quote" @click="nextQuote">Next quote</button>
        </div>
      </div>
    </section>

    <section class="next why-strip" aria-labelledby="why-lotus-heading">
      <div class="section-head">
        <h2 id="why-lotus-heading">Why Lotus?</h2>
        <NuxtLink class="section-more" to="/why-lotus/">Read the full case →</NuxtLink>
      </div>
      <div class="why-grid">
        <article class="why-card">
          <h3>Wallet certainty before you sign</h3>
          <p>
            Every coin’s spending rules, outputs, and maximum fee are verified <strong>before</strong>
            you approve. No blind approvals, no surprise drains, and you never pay fees for a failed transaction.
          </p>
        </article>
        <article class="why-card">
          <h3>Planetary-scale parallel payments</h3>
          <p>
            Independent payments verify in parallel across CPU cores and settle in seconds with fast
            finality polling—so everyday checkout never waits behind someone else’s traffic.
          </p>
        </article>
        <article class="why-card">
          <h3>Open supply anchored to real work</h3>
          <p>
            New XPI follows an open rule tied directly to verifiable mining work, with part of every fee
            permanently burned. No central bank, no monetary committee, and no hidden printer.
          </p>
        </article>
      </div>
    </section>

    <section class="next product-paths" aria-labelledby="wallet-paths">
      <h2 id="wallet-paths">Pay, talk, and check a receipt.</h2>
      <div class="product-links">
        <article>
          <div class="card-head">
            <h3><a :href="vaseUrl" target="_blank" rel="noopener noreferrer">Vase ↗</a></h3>
            <p class="card-subtitle">Everyday payments</p>
          </div>
          <p class="card-body">
            Cash App-level simplicity for everyday consumer payments without bank gatekeepers or public
            social feeds—verifying exactly what leaves your wallet before you click Send.
          </p>
          <a v-if="config.publicWallet" :href="config.publicWallet">Open Vase Web</a>
          <NuxtLink v-else to="/wallets/#vase">Open Vase Web</NuxtLink>
        </article>
        <article>
          <div class="card-head">
            <h3><a href="https://rapture.im/" target="_blank" rel="noopener noreferrer">Rapture ↗</a></h3>
            <p class="card-subtitle">Private chat &amp; money</p>
          </div>
          <p class="card-body">Private encrypted messaging and forums with native XPI payments and anti-spam stamps.</p>
          <NuxtLink to="/rapture/">Explore Rapture</NuxtLink>
        </article>
        <article>
          <div class="card-head">
            <h3><a :href="explorerUrl" target="_blank" rel="noopener noreferrer">Explorer ↗</a></h3>
            <p class="card-subtitle">Follow a payment</p>
          </div>
          <p class="card-body">Inspect live testnet payments—check the exact amount, fee, and block confirmation.</p>
          <a v-if="config.publicExplorer" :href="config.publicExplorer">Open Lotus Explorer</a>
          <NuxtLink v-else to="/learn/payment/">Follow a recorded payment</NuxtLink>
        </article>
      </div>
    </section>

    <section class="next ecosystem-section" aria-labelledby="ecosystem-heading">
      <div class="section-head">
        <h2 id="ecosystem-heading">Built on Lotus</h2>
        <NuxtLink class="section-more" to="/ecosystem/">View full ecosystem →</NuxtLink>
      </div>
      <p class="ecosystem-intro">
        Real applications already building on Lotus payments, native tokens, and covenants—from
        non-custodial exchanges and sealed-bid auctions to spam-free messaging and social apps.
      </p>
      <div class="ecosystem-grid">
        <article class="ecosystem-card">
          <div class="card-head">
            <h3>PadmaSwap</h3>
            <p class="card-subtitle">Tokens &amp; spot · Staging</p>
          </div>
          <p class="card-body">
            Launch native Lotus tokens and trade on non-custodial constant-product pools and limit
            orders—enforced directly by Lotus covenants with zero wrapper contracts.
          </p>
          <a href="https://staging.padmaswap.com" target="_blank" rel="noopener noreferrer">Open staging preview ↗</a>
        </article>
        <article class="ecosystem-card">
          <div class="card-head">
            <h3>ClearForecasts</h3>
            <p class="card-subtitle">Prediction markets · Staging</p>
          </div>
          <p class="card-body">
            Non-custodial binary forecasts and bounded futures settled automatically by on-chain
            spending rules—no operator keys and no middleman holding funds.
          </p>
          <a href="https://staging.clearforecasts.com" target="_blank" rel="noopener noreferrer">Open staging preview ↗</a>
        </article>
        <article class="ecosystem-card">
          <div class="card-head">
            <h3>BidEnvelope</h3>
            <p class="card-subtitle">Sealed-bid auctions · Staging</p>
          </div>
          <p class="card-body">
            Snipe-free, shill-proof sealed-bid online auctions where nobody—not even the host—can
            peek at bids before the clock hits zero.
          </p>
          <a href="https://staging.bidenvelope.com" target="_blank" rel="noopener noreferrer">Open staging preview ↗</a>
        </article>
        <article class="ecosystem-card">
          <div class="card-head">
            <h3>Rapture</h3>
            <p class="card-subtitle">Private messaging &amp; money</p>
          </div>
          <p class="card-body">
            Signal/Telegram-style private encrypted messaging and community forums with native XPI
            payments and anti-spam stamps—eliminating spam without ads or algorithms.
          </p>
          <NuxtLink to="/rapture/">Explore Rapture →</NuxtLink>
        </article>
        <article class="ecosystem-card">
          <div class="card-head">
            <h3>PairAmour</h3>
            <p class="card-subtitle">Dating · Lotus coming soon</p>
          </div>
          <p class="card-body">
            Modern pragmatic dating (“Find your complement”) built for fast, direct connections—adding
            native Lotus payments.
          </p>
          <a href="https://pairamour.com" target="_blank" rel="noopener noreferrer">Visit pairamour.com ↗</a>
        </article>
      </div>
    </section>

    <section class="next bridge-section" aria-labelledby="next-step-heading">
      <h2 id="next-step-heading">Ready to try it—or build on it?</h2>
      <div class="twocol bridge-grid">
        <div class="bridge-card">
          <p class="eyebrow">Start in 30 seconds</p>
          <h3>Send your first payment</h3>
          <p>
            Open Vase Web in any browser, claim free test XPI, and send a payment to a friend or watch
            it settle on-chain—zero install and zero signup.
          </p>
          <div class="bridge-links">
            <NuxtLink class="button" to="/get-started/">Get started</NuxtLink>
            <NuxtLink v-if="canJoin" to="/citizens/">Join Lotusia</NuxtLink>
            <NuxtLink v-else-if="canTryPayment" to="/get-started/#get-xpi">Claim test XPI</NuxtLink>
            <NuxtLink v-else to="/learn/payment/">Follow a recorded payment</NuxtLink>
          </div>
        </div>
        <div class="bridge-card">
          <p class="eyebrow">Built for builders</p>
          <h3>Ship wallets, tokens, and covenants</h3>
          <p>
            Build with the same SDKs, Chronik indexer, and static-cost smart contract language that power
            Vase. Inspect every consensus rule in the open specification.
          </p>
          <div class="bridge-links">
            <NuxtLink class="secondary-cta" to="/developers/">Developer portal</NuxtLink>
            <NuxtLink to="/developers/#quickstart">Run the quickstart</NuxtLink>
          </div>
        </div>
      </div>
      <div class="resources">
        <NuxtLink to="/history/">From Bitcoin to Lotus</NuxtLink>
        <NuxtLink to="/gameplan/">Read the Gameplan</NuxtLink>
        <NuxtLink to="/learn/">Learn how Lotus works</NuxtLink>
        <NuxtLink to="/community/">Meet the community</NuxtLink>
        <NuxtLink to="/downloads/">Downloads &amp; releases</NuxtLink>
      </div>
    </section>
  </main>
</template>

<style scoped>
.home {
  container: lotus-home / inline-size;
}

.hero {
  padding-block: clamp(1.15rem, 3.2vw, 3.5rem);
}

.hero-stage {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, .85fr);
  overflow: hidden;
  border: 1px solid #e4d7e7;
  border-radius: clamp(1rem, 2vw, 2rem);
  background: linear-gradient(150deg, #fff 22%, #faf2fc);
  box-shadow: 0 1rem 2.5rem -.9rem #54244e35;
}

.hero-text {
  align-self: center;
  min-inline-size: 0;
  padding: clamp(1.25rem, 4.7vw, 4.5rem);
  overflow-wrap: anywhere;
}

.hero-promise {
  font-size: clamp(1.08rem, 1.55vw, 1.24rem);
  line-height: 1.56;
  max-width: 36rem;
  color: var(--ink);
}

.hero .actions {
  gap: 0.75rem 1.15rem;
}

.hero .actions a {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: 44px;
  padding: .65em 1.25em;
  border-radius: 2em;
  text-align: center;
}

.secondary-cta {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: 44px;
  padding: .65em 1.25em;
  border-radius: 2em;
  border: 1px solid var(--purple);
  background: #fff;
  color: var(--purple);
  font-weight: 650;
  text-decoration: none;
}

.secondary-cta:hover {
  background: #f6edf8;
  text-decoration: underline;
}

.hero .text-cta {
  padding-inline: 0.35em;
  font-weight: 650;
}

.hero-brand-art {
  isolation: isolate;
  display: grid;
  position: relative;
  place-items: center;
  min-block-size: clamp(17rem, 34vw, 29rem);
  overflow: hidden;
  background: radial-gradient(ellipse at 58% 45%, #6b0080 0%, #411651 50%, #25152e 100%);
}

.hero-brand-art::before {
  content: "";
  position: absolute;
  inset: 0;
  background:
    repeating-radial-gradient(ellipse at 55% 58%, transparent 0 2.2rem, #f2aefa33 2.25rem 2.3rem),
    radial-gradient(ellipse at 53% 65%, #25152e 10%, transparent 47%);
  mask-image: radial-gradient(ellipse at 50% 52%, #000 38%, transparent 90%);
}

.hero-brand-art img {
  z-index: 1;
  display: block;
  inline-size: min(55%, 13.5rem);
  block-size: auto;
  filter: drop-shadow(0 .9rem 1.2rem #180d25aa);
}

.hero .founder {
  min-inline-size: 0;
  max-width: none;
  align-items: center;
  padding: .9rem clamp(.9rem, 2vw, 1.5rem);
  border: 1px solid #e4d7e7;
  border-radius: 1rem;
  background: #faf6fb;
  overflow-wrap: anywhere;
}

.hero .founder-photo {
  flex-basis: clamp(2.6rem, 5vw, 3.75rem);
}

.founder-copy {
  min-inline-size: 0;
  display: grid;
  justify-items: start;
  gap: 0.5rem;
}

.founder-source {
  display: inline-block;
  margin-top: 0.4rem;
}

.next-quote {
  min-block-size: 2.75rem;
  margin-top: 0.15rem;
  padding: .45rem 0;
  border: 0;
  background: transparent;
  color: var(--purple);
  font: inherit;
  font-weight: 650;
  text-decoration: underline;
  cursor: pointer;
}

.section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.75rem 1.5rem;
}

.section-more {
  font-weight: 700;
  font-size: 1.02rem;
}

.why-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
  gap: 1.15rem;
  margin-block-start: 1.5rem;
}

.why-card {
  padding: clamp(1.1rem, 2.2vw, 1.6rem);
  border: 1px solid var(--line);
  border-radius: 1rem;
  background: #fcf9fd;
}

.why-card h3 {
  font-size: 1.22rem;
  color: var(--purple);
  margin-bottom: 0.6rem;
}

.why-card p {
  margin: 0;
  font-size: 0.97rem;
  line-height: 1.56;
}

.product-links {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1rem;
  margin-block-start: 1.5rem;
}

.product-links article {
  display: grid;
  grid-template-rows: auto 1fr auto;
  padding: clamp(1rem, 2vw, 1.5rem);
  border: 1px solid #e4d7e7;
  border-radius: 1rem;
  background: linear-gradient(160deg, #fff 32%, #faf6fb);
  box-shadow: 0 .55rem 1rem -.7rem #54244e45;
}

.card-head {
  margin-bottom: 0.7rem;
}

.product-links h3 {
  font-size: 1.28rem;
  line-height: 1.15;
  color: #3b1644;
  margin: 0;
  white-space: nowrap;
}

.product-links h3 a {
  color: inherit;
  text-decoration: underline;
  text-decoration-color: #c5aac9;
  text-underline-offset: 0.16em;
  text-decoration-thickness: 1.5px;
}

.product-links h3 a:hover,
.product-links h3 a:focus-visible {
  color: var(--purple);
  text-decoration-color: currentColor;
}

.card-subtitle {
  margin: 0.2rem 0 0;
  font-size: 0.88rem;
  font-weight: 700;
  color: var(--purple);
  line-height: 1.25;
  white-space: nowrap;
}

.card-body {
  margin: 0 0 1rem;
  font-size: 0.96rem;
  line-height: 1.52;
}

.bridge-grid {
  gap: 1.25rem;
  padding: 1.75rem 0 2.25rem;
}

.bridge-card {
  display: grid;
  align-content: start;
  padding: clamp(1.2rem, 2.6vw, 1.9rem);
  border: 1px solid #d9c0e0;
  border-radius: 1rem;
  background: #f6edf8;
}

.bridge-card:last-child {
  border-color: var(--line);
  background: #fcf9fd;
}

.eyebrow {
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 0.8rem;
  font-weight: 800;
  color: var(--purple);
  margin: 0 0 0.4rem;
}

.bridge-card h3 {
  margin: 0 0 0.6rem;
}

.bridge-card p {
  margin: 0 0 1.2rem;
}

.bridge-links {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem 1.2rem;
}

.ecosystem-intro {
  max-width: 62ch;
  margin: 0.5rem 0 1.4rem;
}

.ecosystem-grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 1.1rem;
}

.ecosystem-card {
  grid-column: span 2;
  display: flex;
  flex-direction: column;
  padding: 1.3rem 1.4rem;
  border: 1px solid var(--line);
  border-radius: 0.9rem;
  background: #fcf9fd;
}

.ecosystem-card:nth-child(4) {
  grid-column: 2 / span 2;
}

.ecosystem-card:nth-child(5) {
  grid-column: 4 / span 2;
}

.ecosystem-card .eyebrow {
  margin: 0 0 0.35rem;
}

.ecosystem-card h3 {
  margin: 0;
  font-size: 1.24rem;
  line-height: 1.15;
  color: #3b1644;
  white-space: nowrap;
}

.ecosystem-card .card-body {
  margin: 0 0 1rem;
  font-size: 0.95rem;
  line-height: 1.5;
  flex: 1;
}

.ecosystem-card a {
  font-weight: 700;
  align-self: flex-start;
}

@container lotus-home (max-width: 56rem) {
  .ecosystem-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .ecosystem-card,
  .ecosystem-card:nth-child(4),
  .ecosystem-card:nth-child(5) {
    grid-column: auto;
  }
}

@container lotus-home (max-width: 46rem) {
  .hero-stage,
  .product-links,
  .ecosystem-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .hero-brand-art {
    min-block-size: clamp(6rem, 28vw, 13rem);
  }

  .hero-brand-art img {
    inline-size: min(38%, 8.75rem);
  }

  .hero .actions {
    gap: .55rem;
  }
}
</style>
