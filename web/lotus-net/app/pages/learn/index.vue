<script setup>
useHead({
  title: 'Lotus in 3 Minutes',
  meta: [{
    name: 'description',
    content: 'Understand Lotus (XPI) in three minutes: what it is, why it beats Venmo and first-gen crypto, and how your wallet and keys actually work.',
  }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article learn">
    <p class="eyebrow">Quick guide · 3-minute read</p>
    <h1>Lotus in 3 Minutes</h1>
    <p class="lead">
      No jargon, no wall of whitepapers. Here is everything you need to understand what XPI is,
      why it feels different from both bank apps and older crypto, and how your wallet works.
    </p>

    <section aria-labelledby="what-is-xpi" class="learn-step">
      <span class="step-badge">1</span>
      <div>
        <h2 id="what-is-xpi">What is XPI?</h2>
        <p>
          <strong>XPI</strong> is the native digital cash of the Lotus network. You can send it
          directly to anyone in the world—for a coffee, a used bike, or a freelance job—without a
          bank, payment processor, or platform sitting in the middle.
        </p>
        <p>
          New XPI enters circulation under a public, auditable rule anchored to verifiable mining
          work, and part of every transaction fee is permanently burned. Nobody controls a printing
          press, and nobody can freeze your balance.
        </p>
      </div>
    </section>

    <section aria-labelledby="why-it-beats" class="learn-step">
      <span class="step-badge">2</span>
      <div>
        <h2 id="why-it-beats">Why it beats both Venmo and first-gen crypto</h2>
        <div class="compare-cards">
          <article class="compare-card">
            <h3>Compared to Venmo &amp; payment apps</h3>
            <p>
              Payment apps feel convenient until an automated filter freezes your account, blocks a
              transfer, or takes 2–3% from every merchant sale—all while the underlying currency
              quietly loses purchasing power. With Lotus, payments go straight from your wallet to
              theirs, anywhere on earth, for a fraction of a cent.
            </p>
          </article>
          <article class="compare-card">
            <h3>Compared to first-gen crypto</h3>
            <p>
              Older networks made everyday payments painful: ten-minute waits, unpredictable fee
              spikes, gas lost on failed transactions, and deceptive “blind signatures” that could
              drain an entire wallet. Lotus verifies independent payments in parallel and checks
              every coin’s exact outputs and maximum fee <strong>before</strong> you click Send.
            </p>
          </article>
        </div>
      </div>
    </section>

    <section aria-labelledby="how-wallets-work" class="learn-step">
      <span class="step-badge">3</span>
      <div>
        <h2 id="how-wallets-work">How your wallet &amp; key actually work</h2>
        <p>
          Self-custody sounds intimidating until you break it into three simple pieces:
        </p>
        <ul class="wallet-facts">
          <li>
            <strong>Your receiving address is like an email address.</strong> Share it—or show its
            QR code—whenever someone needs to pay you. Because the Lotus ledger is public, anyone
            who has an address can verify payments to it, so you never have to trust a screenshot.
          </li>
          <li>
            <strong>Your private key is your personal seal.</strong> It stays inside your wallet.
            When you pay a neighbor 10 XPI with a tiny network fee, your wallet shows the exact total
            up front and signs the payment with your key to prove you approved it.
          </li>
          <li>
            <strong>Your recovery backup is your spare house key.</strong> Write it down once and
            keep it somewhere private offline. If you ever lose or replace your phone, install a
            compatible wallet, enter your backup, and your balance and history are right back where
            you left them.
          </li>
        </ul>
      </div>
    </section>

    <section aria-labelledby="inspect-real-payment" class="cta-band">
      <span class="step-badge step-badge-accent">4</span>
      <h2 id="inspect-real-payment">See a real payment on the network</h2>
      <p>
        The fastest way for everything above to click is to look at a real confirmed Vase payment—exact
        amount sent, tiny fee, block confirmation, and change returned cleanly to the sender.
      </p>
      <div class="hero-actions">
        <NuxtLink class="btn-primary" to="/learn/payment/">Inspect a real payment</NuxtLink>
        <NuxtLink class="btn-secondary" to="/get-started/">Try Vase Web</NuxtLink>
      </div>
    </section>

    <section aria-labelledby="keep-reading" class="further-reading">
      <h2 id="keep-reading">Go deeper</h2>
      <ul>
        <li><NuxtLink to="/why-lotus/">Why Lotus? — the full design &amp; honest tradeoffs</NuxtLink></li>
        <li><NuxtLink to="/writing/bitcoins-real-breakthrough/">Read Shammah Chancellor’s essay on Bitcoin and everyday payments</NuxtLink></li>
        <li><NuxtLink to="/research/">Explore the research papers behind Lotus</NuxtLink></li>
        <li><NuxtLink to="/developers/">Browse the Lotus protocol specifications &amp; developer tools</NuxtLink></li>
      </ul>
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
.learn .lead {
  font-size: clamp(1.06rem, 1.5vw, 1.22rem);
  line-height: 1.62;
  max-width: 62ch;
  margin-bottom: 2.2rem;
}
.learn-step {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 1rem 1.25rem;
  align-items: start;
  margin: 0 0 2.2rem;
}
.learn-step h2 {
  margin-top: 0.1rem;
}
.step-badge {
  display: inline-grid;
  place-items: center;
  width: 2.1rem;
  height: 2.1rem;
  border-radius: 50%;
  background: #f6edf8;
  border: 1px solid #d9c0e0;
  color: var(--purple);
  font-weight: 800;
  font-size: 0.95rem;
}
.step-badge-accent {
  background: var(--purple);
  border-color: var(--purple);
  color: #fff;
  margin-bottom: 0.75rem;
}
.compare-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 15.5rem), 1fr));
  gap: 1rem;
  margin-top: 0.9rem;
}
.compare-card {
  padding: 1.15rem 1.25rem;
  border: 1px solid var(--line);
  border-radius: 0.9rem;
  background: #fcf9fd;
}
.compare-card h3 {
  margin: 0 0 0.5rem;
  font-size: 1.08rem;
  color: var(--purple);
}
.compare-card p {
  margin: 0;
  font-size: 0.95rem;
  line-height: 1.55;
}
.wallet-facts {
  padding-inline-start: 1.25rem;
}
.wallet-facts li + li {
  margin-top: 0.7rem;
}
.cta-band {
  margin: 2.2rem 0;
  padding: clamp(1.3rem, 3.5vw, 2rem);
  border-radius: 1rem;
  border: 1px solid #d9c0e0;
  background: #f6edf8;
}
.cta-band h2 {
  margin: 0 0 0.6rem;
  color: var(--purple);
}
.hero-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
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
.btn-primary:hover {
  filter: brightness(1.12);
}
.btn-secondary {
  background: transparent;
  color: var(--purple);
  border: 1px solid var(--purple);
}
.btn-secondary:hover {
  background: #fcf9fd;
}
.further-reading ul {
  padding-inline-start: 1.25rem;
}
@media (max-width: 520px) {
  .learn-step {
    grid-template-columns: minmax(0, 1fr);
    gap: 0.6rem;
  }
}
</style>
