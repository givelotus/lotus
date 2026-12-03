<script setup>
const localReview = useLocalReview()
const config = useRuntimeConfig().public
const canTryPayment = computed(() => localReview.value && config.firstFundsPilot)

useHead({
  title: 'Wallets',
  meta: [{
    name: 'description',
    content: 'Use Vase Web right in your browser to send and receive Lotus (XPI), or follow Vase Mobile and Rapture development.',
  }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article wallets-page">
    <p class="status">Public testnet · test XPI has no cash value</p>
    <h1>Lotus wallets</h1>
    <p class="lead">
      Your wallet holds your keys and verifies every spending rule, output, and maximum fee before you
      click Send—no custodian, no blind approvals.
    </p>

    <section id="vase" class="vase-hero" aria-labelledby="vase-heading">
      <p class="eyebrow">Recommended · Zero install</p>
      <h2 id="vase-heading">Use Vase Web right now</h2>
      <p>
        Vase Web is the official browser wallet for Lotus. It works in any modern desktop or mobile
        browser with nothing to download—open it, back up your recovery code, and send or receive
        <template v-if="config.publicWallet || (config.hostedReview && canTryPayment)">test XPI in seconds.</template>
        <template v-else>on the Lotus public testnet.</template>
      </p>
      <div class="hero-actions">
        <a v-if="config.publicWallet" class="btn-primary" :href="config.publicWallet">Open Vase Web</a>
        <NuxtLink v-else class="btn-primary" to="/get-started/">Get started with Vase Web</NuxtLink>
        <NuxtLink class="btn-secondary" to="/get-started/#get-xpi">Claim free test XPI</NuxtLink>
        <NuxtLink class="text-link" to="/learn/payment/">Follow a recorded payment</NuxtLink>
      </div>
      <p v-if="localReview && config.reviewGcpWallet" class="preview-link">
        <a :href="config.reviewGcpWallet">Open Vase Web cloud preview</a>
      </p>
      <p v-else-if="localReview && config.reviewWallet" class="preview-link">
        <a :href="config.reviewWallet">Open Vase Web local preview</a>
      </p>

      <details v-if="config.publicWallet" id="vase-launchers" class="launcher-details">
        <summary>Developer preview: browser toolbar launcher</summary>
        <div class="launcher-body">
          <p>
            Prefer a toolbar shortcut? These lightweight launchers open Vase Web in its own tab where
            your keys stay isolated and every transaction is signed locally.
          </p>
          <ul>
            <li>
              <a href="/downloads/vase/vase-chromium-hosted-launcher.zip" download>Chrome or Brave launcher (ZIP)</a>
              — unzip, enable <strong>Developer mode</strong> on your browser’s Extensions page, and choose <strong>Load unpacked</strong>.
            </li>
            <li>
              <a href="/downloads/vase/vase-firefox-hosted-launcher.zip" download>Firefox temporary launcher (ZIP)</a>
              — open <code>about:debugging#/runtime/this-firefox</code>, choose <strong>Load Temporary Add-on</strong>, and select the ZIP (Firefox unloads temporary add-ons on restart).
            </li>
          </ul>
          <p class="checksum-note">
            Verify your download with <a href="/downloads/vase/SHA256SUMS" download>SHA256SUMS</a>.
          </p>
        </div>
      </details>
    </section>

    <PrivateTestnetLinks />

    <section class="other-wallets" aria-label="Additional wallets in development">
      <article id="vase-native" class="wallet-card">
        <p class="badge">In active development</p>
        <h2>Vase Mobile (iOS &amp; Android)</h2>
        <p>
          The native Lotus mobile wallet is being built with Dart and Flutter for iOS and Android,
          bringing the same self-custody and transaction verification to native phone hardware ahead
          of App Store and Google Play release.
        </p>
        <p class="card-links">
          <a href="https://github.com/givelotus/lotus">Follow progress on GitHub →</a>
        </p>
      </article>

      <article id="rapture" class="wallet-card">
        <p class="badge">Chat, forums &amp; payments</p>
        <h2>Rapture</h2>
        <p>
          Private encrypted messaging, community forums, and built-in Lotus payments—using small
          on-chain stamps to keep conversations spam-free without a central moderator.
        </p>
        <p class="card-links">
          <NuxtLink to="/rapture/">Explore Rapture</NuxtLink> ·
          <a href="https://rapture.im/">Visit Rapture.im</a>
        </p>
      </article>
    </section>
  </main>
</template>

<style scoped>
.wallets-page .lead {
  font-size: clamp(1.06rem, 1.45vw, 1.2rem);
  line-height: 1.6;
  max-width: 60ch;
}

.vase-hero {
  margin: 1.75rem 0 2.5rem;
  padding: clamp(1.35rem, 3.2vw, 2.15rem);
  border: 1px solid #d9c0e0;
  border-radius: 1rem;
  background: #f6edf8;
}

.eyebrow {
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 0.8rem;
  font-weight: 800;
  color: var(--purple);
  margin: 0 0 0.4rem;
}

.vase-hero h2 {
  border-top: 0;
  padding-top: 0;
  margin: 0 0 0.65rem;
  color: var(--purple);
  font-size: clamp(1.65rem, 2.8vw, 2.25rem);
}

.hero-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.8rem 1.15rem;
  margin-top: 1.25rem;
}

.btn-primary,
.btn-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: 44px;
  padding: 0.65rem 1.35rem;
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
  background: #fff;
  color: var(--purple);
  border: 1px solid var(--purple);
}

.btn-secondary:hover {
  background: #fcf9fd;
}

.text-link {
  font-weight: 650;
}

.preview-link {
  margin: 0.85rem 0 0;
  font-size: 0.94rem;
}

.launcher-details {
  margin-top: 1.5rem;
  padding-top: 1.1rem;
  border-top: 1px solid #d9c0e0;
}

.launcher-details summary {
  cursor: pointer;
  font-weight: 700;
  color: var(--purple);
}

.launcher-body {
  margin-top: 0.85rem;
  font-size: 0.95rem;
}

.launcher-body ul {
  padding-inline-start: 1.25rem;
}

.checksum-note {
  margin-bottom: 0;
  font-size: 0.9rem;
}

.other-wallets {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 17rem), 1fr));
  gap: 1.25rem;
  margin-top: 2rem;
}

.wallet-card {
  display: grid;
  align-content: start;
  padding: clamp(1.15rem, 2.4vw, 1.6rem);
  border: 1px solid var(--line);
  border-radius: 1rem;
  background: #fcf9fd;
}

.badge {
  text-transform: uppercase;
  letter-spacing: 0.07em;
  font-size: 0.78rem;
  font-weight: 800;
  color: var(--purple);
  margin: 0 0 0.45rem;
}

.wallet-card h2 {
  border-top: 0;
  padding-top: 0;
  margin: 0 0 0.55rem;
  font-size: 1.35rem;
}

.wallet-card p {
  margin-top: 0;
  font-size: 0.96rem;
}

.card-links {
  margin-bottom: 0;
  font-weight: 650;
}
</style>
