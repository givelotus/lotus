<script setup>
useHead({
  title: "Ecosystem",
  meta: [{
    name: "description",
    content: "Applications, exchanges, markets, auctions, wallets, and social platforms building on Lotus (XPI).",
  }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article ecosystem-page">
    <p class="eyebrow">Built on Lotus</p>
    <h1>The Lotus Ecosystem</h1>
    <p class="lead">
      Money becomes real when people have places to earn it, spend it, trade it, and build with it.
      These are the wallets, non-custodial markets, commerce platforms, and messaging apps growing
      around Lotus (XPI).
    </p>

    <section aria-labelledby="cat-core" class="eco-section">
      <h2 id="cat-core">Wallets &amp; Core Tools</h2>
      <div class="eco-grid eco-grid-three">
        <article class="eco-card">
          <div class="card-head">
            <h3>Vase</h3>
            <p class="card-subtitle">Everyday payments · Browser &amp; mobile wallet</p>
          </div>
          <p class="card-body">
            Cash App-level simplicity for everyday consumer payments without bank gatekeepers or public
            social feeds. Non-custodial, verifying exact inputs, outputs, and maximum fees before you
            sign—zero install required on Vase Web.
          </p>
          <div class="card-links">
            <a href="https://wallet.lotus.net/live.html" target="_blank" rel="noopener noreferrer">Open Vase Web ↗</a>
            <NuxtLink class="secondary-link" to="/wallets/">Compare wallets →</NuxtLink>
          </div>
        </article>
        <article class="eco-card">
          <div class="card-head">
            <h3>Lotus Explorer</h3>
            <p class="card-subtitle">Transactions, blocks &amp; receipts</p>
          </div>
          <p class="card-body">
            Inspect live payments, MAST spending paths, native token transfers, and block confirmations
            backed by Chronik.
          </p>
          <a href="https://explorer.lotus.net/" target="_blank" rel="noopener noreferrer">Open explorer.lotus.net ↗</a>
        </article>
        <article class="eco-card">
          <div class="card-head">
            <h3>Lotus Compiler</h3>
            <p class="card-subtitle">@givelotus/compiler v0.2.0 · Language &amp; VM</p>
          </div>
          <p class="card-body">
            Compile edition 2026.2 covenants with nominal hash types, declarative state, static compute
            bounds, and audited standard templates.
          </p>
          <div class="card-links">
            <a href="https://www.npmjs.com/package/@givelotus/compiler" target="_blank" rel="noopener noreferrer">Install on npm ↗</a>
            <a class="secondary-link" href="/developers/specs/lotus-language/">Language reference</a>
          </div>
        </article>
      </div>
    </section>

    <section aria-labelledby="cat-markets" class="eco-section">
      <h2 id="cat-markets">Markets &amp; Covenants</h2>
      <div class="eco-grid">
        <article class="eco-card">
          <div class="card-head">
            <h3>PadmaSwap</h3>
            <p class="card-subtitle">Tokens &amp; spot exchange · Staging preview</p>
          </div>
          <p class="card-body">
            Launch native Lotus tokens and trade on non-custodial constant-product pools and partial-fill
            limit orders enforced directly by Lotus covenants.
          </p>
          <a href="https://staging.padmaswap.com" target="_blank" rel="noopener noreferrer">Open staging.padmaswap.com ↗</a>
        </article>
        <article class="eco-card">
          <div class="card-head">
            <h3>ClearForecasts</h3>
            <p class="card-subtitle">Prediction markets &amp; futures · Staging preview</p>
          </div>
          <p class="card-body">
            Open-source, non-custodial binary forecasts and bounded futures settled with Schnorr adaptor
            signatures and Lotus covenants—zero operator keys and zero custody.
          </p>
          <a href="https://staging.clearforecasts.com" target="_blank" rel="noopener noreferrer">Open staging.clearforecasts.com ↗</a>
        </article>
      </div>
    </section>

    <section aria-labelledby="cat-commerce" class="eco-section">
      <h2 id="cat-commerce">Everyday Commerce &amp; Learning</h2>
      <div class="eco-grid">
        <article class="eco-card">
          <div class="card-head">
            <h3>LearnGains</h3>
            <p class="card-subtitle">Learn &amp; earn XPI</p>
          </div>
          <p class="card-body">
            Free adaptive learning powered by spaced repetition and procedural math—with an optional
            Earn XPI mode that rewards learners directly in Lotus as they study.
          </p>
          <a href="https://learngains.com" target="_blank" rel="noopener noreferrer">Visit learngains.com ↗</a>
        </article>
        <article class="eco-card">
          <div class="card-head">
            <h3>Lotus Top Up</h3>
            <p class="card-subtitle">Airtime, data &amp; gift cards · Coming soon</p>
          </div>
          <p class="card-body">
            Account-free storefront for prepaid mobile airtime, mobile data, utilities, travel eSIMs,
            and closed-loop gift cards—paid directly in XPI via Vase or any Lotus wallet.
          </p>
          <span class="card-status">Coming soon</span>
        </article>
        <article class="eco-card">
          <div class="card-head">
            <h3>FairClassifieds</h3>
            <p class="card-subtitle">Local &amp; community marketplace · Staging preview</p>
          </div>
          <p class="card-body">
            Built for direct local buying, selling, and community trade with built-in Lotus wallet
            connection and reputation.
          </p>
          <a href="https://staging.fairclassifieds.com" target="_blank" rel="noopener noreferrer">Open staging.fairclassifieds.com ↗</a>
        </article>
      </div>
    </section>

    <section aria-labelledby="cat-social" class="eco-section">
      <h2 id="cat-social">Messaging &amp; Social</h2>
      <div class="eco-grid">
        <article class="eco-card">
          <div class="card-head">
            <h3>Rapture</h3>
            <p class="card-subtitle">Private messaging with built-in money</p>
          </div>
          <p class="card-body">
            Signal/Telegram-style private encrypted messaging and community forums with native XPI
            payments and anti-spam stamps—keeping your inbox clean without ads or algorithms.
          </p>
          <div class="card-links">
            <a href="https://rapture.im/" target="_blank" rel="noopener noreferrer">Visit rapture.im ↗</a>
            <NuxtLink class="secondary-link" to="/rapture/">How it works</NuxtLink>
          </div>
        </article>
      </div>
    </section>

    <section aria-labelledby="build-cta" class="cta-band">
      <h2 id="build-cta">Building on Lotus?</h2>
      <p>
        Start with the Lotus Compiler, standard contracts, and multi-chain wallet connection—everything
        you need to ship a wallet, marketplace, or financial protocol without asking permission.
      </p>
      <div class="cta-actions">
        <NuxtLink class="btn-primary" to="/developers/">Open Developer Portal</NuxtLink>
        <NuxtLink class="btn-secondary" to="/community/">Join the Community</NuxtLink>
      </div>
    </section>
  </main>
</template>

<style scoped>
.ecosystem-page {
  width: min(88%, 58rem);
}

.ecosystem-page .eyebrow {
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 0.82rem;
  font-weight: 800;
  color: var(--purple);
  margin: 0 0 0.45rem;
}

.ecosystem-page .lead {
  font-size: clamp(1.06rem, 1.45vw, 1.2rem);
  line-height: 1.62;
  max-width: 62ch;
}

.eco-section {
  margin: 2.6rem 0;
}

.eco-section h2 {
  margin-bottom: 1.15rem;
}

.eco-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 16.5rem), 1fr));
  gap: 1.15rem;
}

.eco-grid-three {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

@media (max-width: 52rem) {
  .eco-grid-three {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
  }
}

.eco-card {
  display: grid;
  grid-template-rows: auto 1fr auto;
  padding: 1.3rem 1.45rem;
  border: 1px solid #e4d7e7;
  border-radius: 1rem;
  background: linear-gradient(160deg, #fff 32%, #faf6fb);
  box-shadow: 0 0.45rem 1rem -0.75rem #54244e38;
}

.card-head {
  margin-bottom: 0.7rem;
}

.eco-card h3 {
  font-size: 1.24rem;
  line-height: 1.15;
  color: #3b1644;
  margin: 0;
  white-space: nowrap;
}

.card-subtitle {
  margin: 0.22rem 0 0;
  font-size: 0.86rem;
  font-weight: 700;
  color: var(--purple);
  line-height: 1.25;
}

.card-body {
  margin: 0 0 1.05rem;
  font-size: 0.95rem;
  line-height: 1.54;
}

.eco-card a {
  font-weight: 700;
  justify-self: start;
}

.card-status {
  font-size: 0.94rem;
  font-weight: 700;
  color: #6b5571;
}

.card-links {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 1rem;
}

.secondary-link {
  font-weight: 600;
  font-size: 0.9rem;
  color: var(--ink);
}

.cta-band {
  margin: 3rem 0 1rem;
  padding: clamp(1.3rem, 3.5vw, 2rem);
  border-radius: 1rem;
  border: 1px solid #d9c0e0;
  background: #f6edf8;
}

.cta-band h2 {
  color: var(--purple);
  margin-bottom: 0.55rem;
}

.cta-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.85rem 1.15rem;
  margin-top: 1.2rem;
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

.btn-secondary {
  background: transparent;
  color: var(--purple);
  border: 1px solid var(--purple);
}

.btn-secondary:hover {
  background: #fff;
}
</style>
