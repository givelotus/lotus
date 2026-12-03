<script setup>
useHead({
  title: 'Rapture',
  meta: [{
    name: 'description',
    content: 'Send a message. Send something with it. Rapture pairs encrypted messaging and forums with a zero-spam inbox powered by tiny XPI stamps.',
  }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article rapture">
    <p class="eyebrow">Encrypted messaging · Built for Lotus</p>
    <h1>Rapture</h1>
    <p class="rapture-lead">Send a message. Send something with it.</p>
    <p class="lead">
      Rapture brings private chat, community forums, and a built-in Lotus wallet together in one place.
      Agree on a job, pay for the work, and keep the conversation going—without switching apps or handing
      your inbox over to advertisers.
    </p>

    <div class="hero-actions">
      <a class="btn-primary" href="https://rapture.im/">Visit Rapture.im</a>
      <NuxtLink class="btn-secondary" to="/learn/payment/">See a live testnet payment</NuxtLink>
    </div>

    <figure class="message-preview" aria-label="Example of a stamped Rapture message">
      <div class="preview-topbar">
        <span class="preview-lock">End-to-end encrypted</span>
        <span class="preview-stamp-pill">+0.05 XPI stamp</span>
      </div>
      <div class="preview-body">
        <div class="preview-sender">
          <div class="preview-avatar" aria-hidden="true">M</div>
          <div>
            <strong>Maya Chen</strong>
            <span class="preview-meta">New contact · Just now</span>
          </div>
        </div>
        <p class="preview-text">
          Hi! I saw your bike repair post—are you free Thursday afternoon to true a rear wheel?
          Happy to pay in XPI at pickup.
        </p>
      </div>
      <div class="preview-footer">
        <span class="preview-settled">0.05 XPI stamp settled directly to your wallet</span>
        <span class="preview-badge">Spam-free inbox</span>
      </div>
    </figure>

    <section aria-labelledby="message-stamps">
      <h2 id="message-stamps">A zero-spam inbox that pays you back</h2>
      <p>
        No ads, no algorithms, no spam—strangers attach a tiny XPI stamp to reach you, and you keep it.
      </p>
      <p>
        People you already know message you freely. When someone new wants your attention—a customer,
        a collaborator, or a neighbor with a real question—they attach a small, verifiable XPI stamp
        right alongside their note. For a genuine human, a few cents is effortless. For a spammer trying
        to blast ten thousand inboxes, it kills the business model overnight.
      </p>
    </section>

    <section aria-labelledby="privacy-model">
      <h2 id="privacy-model">Private messages, verifiable payments</h2>
      <div class="pillar-grid">
        <article class="pillar-card">
          <h3>Encrypted end to end</h3>
          <p>
            Direct messages are encrypted before they leave your device. The text of your conversation
            never touches the public Lotus ledger.
          </p>
        </article>
        <article class="pillar-card">
          <h3>Cryptographically tied stamps</h3>
          <p>
            Your client can verify that a payment belongs to a specific message without exposing what
            the message says. When a stamp settles on-chain, the XPI is yours immediately.
          </p>
        </article>
      </div>
    </section>

    <details class="history-details">
      <summary>Where this idea came from</summary>
      <div class="details-body">
        <p>
          In 2004, Hal Finney built a prototype for reusable, work-backed tokens designed to circulate
          as digital postage. Bitcoin later made work-backed value reusable without a central server,
          and in 2020 Stamp experimented with using Bitcoin Cash as postage for encrypted messages.
        </p>
        <p>
          CashWeb formalized how a recipient can verify that a payment belongs to a specific message
          without publishing the message text on-chain. Rapture carries that lineage forward on Lotus—where
          tiny fees and parallel transaction verification make everyday inbox postage practical at scale.
        </p>
        <ul class="history-links">
          <li><NuxtLink to="/history/#stamp">See where Stamp fits in Bitcoin’s history</NuxtLink></li>
          <li><NuxtLink to="/writing/taking-back-our-identities/">Read Taking Back Our Identities</NuxtLink></li>
          <li><NuxtLink to="/research/#applications">Read the CashWeb research</NuxtLink></li>
          <li><NuxtLink to="/developers/">Browse the Lotus specifications and developer tools</NuxtLink></li>
        </ul>
      </div>
    </details>

    <section class="cta-band" aria-labelledby="rapture-next">
      <h2 id="rapture-next">See how Lotus payments settle</h2>
      <p>
        Curious what happens under the hood when a payment moves across Lotus? Inspect a real confirmed
        Vase payment on the public testnet—amount, tiny fee, and block confirmation included.
      </p>
      <div class="hero-actions">
        <NuxtLink class="btn-primary" to="/learn/payment/">Follow a recorded Vase payment</NuxtLink>
        <a class="btn-secondary" href="https://rapture.im/">Open Rapture.im</a>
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
.rapture-lead {
  font-weight: 800;
  font-size: clamp(1.55rem, 4vw, 2.3rem);
  line-height: 1.18;
  color: var(--purple);
  margin: 0.35rem 0 1rem;
}
.rapture .lead {
  font-size: clamp(1.06rem, 1.5vw, 1.2rem);
  line-height: 1.62;
  max-width: 62ch;
}
.hero-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.85rem 1.15rem;
  margin: 1.4rem 0 2rem;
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
.message-preview {
  margin: 2rem 0 2.5rem;
  border: 1px solid #d9c0e0;
  border-radius: 1rem;
  background: #fcf9fd;
  overflow: hidden;
  box-shadow: 0 10px 28px rgba(84, 36, 78, 0.08);
}
.preview-topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.75rem 1.2rem;
  background: #f6edf8;
  border-bottom: 1px solid #e4d5e8;
  font-size: 0.86rem;
}
.preview-lock {
  font-weight: 700;
  color: var(--ink);
}
.preview-stamp-pill {
  display: inline-flex;
  align-items: center;
  padding: 0.25rem 0.75rem;
  border-radius: 999px;
  background: var(--purple);
  color: #fff;
  font-weight: 750;
  font-variant-numeric: tabular-nums;
}
.preview-body {
  padding: 1.2rem 1.25rem 1.1rem;
}
.preview-sender {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  margin-bottom: 0.85rem;
}
.preview-avatar {
  display: grid;
  place-items: center;
  width: 2.35rem;
  height: 2.35rem;
  border-radius: 50%;
  background: #e9d7ee;
  color: var(--purple);
  font-weight: 800;
  flex-shrink: 0;
}
.preview-sender strong {
  display: block;
  line-height: 1.2;
}
.preview-meta {
  display: block;
  font-size: 0.86rem;
  color: #655a65;
}
.preview-text {
  margin: 0;
  font-size: 1.02rem;
  line-height: 1.55;
  color: var(--ink);
}
.preview-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem 1rem;
  padding: 0.75rem 1.2rem;
  border-top: 1px solid var(--line);
  background: #fff;
  font-size: 0.86rem;
}
.preview-settled {
  font-weight: 650;
  color: var(--purple);
}
.preview-badge {
  color: #5d475e;
  font-weight: 600;
}
.pillar-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(15.5rem, 1fr));
  gap: 1.1rem;
  margin: 1.15rem 0 2rem;
}
.pillar-card {
  padding: 1.2rem 1.3rem;
  border: 1px solid var(--line);
  border-radius: 0.9rem;
  background: #fcf9fd;
}
.pillar-card h3 {
  margin: 0 0 0.5rem;
  font-size: 1.12rem;
  color: var(--purple);
}
.pillar-card p {
  margin: 0;
  font-size: 0.96rem;
  line-height: 1.55;
}
.history-details {
  margin: 2rem 0;
  border: 1px solid var(--line);
  border-radius: 0.9rem;
  background: #fcf9fd;
}
.history-details summary {
  cursor: pointer;
  padding: 1rem 1.25rem;
  font-weight: 750;
  color: var(--purple);
}
.details-body {
  padding: 0 1.25rem 1.2rem;
  border-top: 1px solid var(--line);
}
.details-body p:first-child {
  margin-top: 1rem;
}
.history-links {
  margin: 0.85rem 0 0;
  padding-inline-start: 1.25rem;
}
.cta-band {
  margin: 2.4rem 0 0;
  padding: clamp(1.25rem, 3.5vw, 1.9rem);
  border-radius: 1rem;
  border: 1px solid #d9c0e0;
  background: #f6edf8;
}
.cta-band h2 {
  color: var(--purple);
  margin: 0 0 0.6rem;
}
.cta-band .hero-actions {
  margin: 1.15rem 0 0;
}
</style>
