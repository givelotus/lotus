<script setup>
const lp = useLocalizedHref()
import { useI18n } from "vue-i18n"
import releaseData from "~/data/releases.json"
import LotusAccordion from "../../components/ui/LotusAccordion.vue"
import { platformFiles, platformLabel } from "../../utils/downloads"

const { t } = useI18n({ useScope: "global" })
const config = useRuntimeConfig().public
const walletUrl = computed(() => config.publicWallet || "https://wallet.lotus.net/")
const walletMineUrl = computed(() => `${walletUrl.value.replace(/\/$/, "")}/#mine`)

const chromeStoreUrl = "https://chromewebstore.google.com/detail/vase/pmnddhflcfmiagjihjdedlgkioecpmoo"
const downloadsUrl = computed(() => lp("/downloads/") + "#release-vase")
const files = platformFiles(releaseData.products.vase?.files ?? [])
const androidFile = files.find(file => file.platform === "Android")
const desktopFiles = files.filter(file => file.platform !== "Android")

const securityItems = computed(() => [
  { id: "opaque", question: t("vasePage.security.opaqueHeading") },
  { id: "recovery", question: t("vasePage.security.recoveryHeading") },
  { id: "pairing", question: t("vasePage.security.pairingHeading") },
])

const paymentItems = computed(() => [
  { id: "codes", question: t("vasePage.payments.codesHeading") },
  { id: "contacts", question: t("vasePage.payments.contactsHeading") },
  { id: "links", question: t("vasePage.payments.linksHeading") },
  { id: "inbox", question: t("vasePage.payments.inboxHeading") },
])

const appItems = computed(() => [
  { id: "signin", question: t("vasePage.apps.signinHeading") },
  { id: "contracts", question: t("vasePage.apps.contractsHeading") },
  { id: "tools", question: t("vasePage.apps.toolsHeading") },
])

const vaseStructuredData = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: "Vase Wallet",
  applicationCategory: "FinanceApplication",
  operatingSystem: "Web, Android, macOS, Windows, Linux, Chrome, Firefox, Safari",
  url: "https://wallet.lotus.net/",
  description: "Self-custodial Lotus (XPI) wallet with built-in browser PWA mining, OPAQUE passwords, WebAuthn passkeys, LRC-1 Recovery Codes, Payment Codes, Gift Links, and local covenant checks.",
  offers: {
    "@type": "Offer",
    price: "0",
    priceCurrency: "USD",
  },
  publisher: {
    "@type": "Organization",
    name: "Lotus (XPI)",
    url: "https://lotus.net/",
  },
}

useHead({
  title: () => t("vasePage.metaTitle"),
  meta: [{
    name: "description",
    content: () => t("vasePage.metaDescription"),
  }],
  script: [{
    key: "lotus-vase-software-jsonld",
    type: "application/ld+json",
    innerHTML: JSON.stringify(vaseStructuredData),
  }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article vase-page">
    <p class="eyebrow">{{ t("vasePage.eyebrow") }}</p>
    <h1>{{ t("vasePage.heading") }}</h1>
    <p class="vase-tagline">{{ t("vasePage.tagline") }}</p>
    <p class="lead">{{ t("vasePage.lead") }}</p>

    <ul class="platform-pills" :aria-label="t('vasePage.platformsLabel')">
      <li>{{ t("vasePage.platforms.pwa") }}</li>
      <li>{{ t("vasePage.platforms.extension") }}</li>
      <li>{{ t("vasePage.platforms.mobile") }}</li>
    </ul>

    <div class="hero-actions">
      <a class="btn-primary" :href="walletUrl" target="_blank" rel="noopener noreferrer">{{ t("vasePage.ctaOpen") }}</a>
      <a class="btn-secondary" href="#get">{{ t("vasePage.ctaGet") }}</a>
      <NuxtLink class="btn-secondary" :to="lp('/help/')">{{ t("vasePage.ctaHelp") }}</NuxtLink>
    </div>

    <section id="get" class="feature-section" aria-labelledby="vase-get-heading">
      <h2 id="vase-get-heading">{{ t("vasePage.get.heading") }}</h2>
      <p class="section-intro">{{ t("vasePage.get.intro") }}</p>
      <div class="get-grid">
        <article class="get-card">
          <h3>Android</h3>
          <p>{{ t("vasePage.get.androidBody") }}</p>
          <p class="get-actions">
            <a class="btn-secondary" :href="androidFile?.url ?? downloadsUrl">{{ androidFile ? t("downloads.ctaPlatform", { platform: "Android" }) : t("vasePage.ctaGet") }}</a>
          </p>
        </article>
        <article class="get-card">
          <h3>{{ t("vasePage.get.iphoneHeading") }}</h3>
          <p>{{ t("vasePage.get.iphoneBody", { add: t("wallets.vase.pwaAddToHome") }) }}</p>
          <p class="get-actions">
            <a class="btn-secondary" :href="walletUrl" target="_blank" rel="noopener noreferrer">{{ t("vasePage.ctaOpen") }}</a>
          </p>
        </article>
        <article class="get-card">
          <h3>{{ t("vasePage.get.computerHeading") }}</h3>
          <p>{{ t("vasePage.get.computerBody") }}</p>
          <p class="get-actions">
            <a v-for="file in desktopFiles" :key="file.name" class="btn-secondary" :href="file.url" :aria-label="t('downloads.ctaPlatform', { platform: platformLabel(file.platform) })">{{ platformLabel(file.platform) }}</a>
            <NuxtLink v-if="!desktopFiles.length" class="btn-secondary" :to="downloadsUrl">{{ t("vasePage.ctaGet") }}</NuxtLink>
          </p>
        </article>
        <article class="get-card">
          <h3>{{ t("vasePage.get.extensionHeading") }}</h3>
          <p>{{ t("vasePage.get.extensionBody") }}</p>
          <p class="get-actions">
            <a class="btn-secondary" :href="chromeStoreUrl" target="_blank" rel="noopener noreferrer">Chrome Web Store ↗</a>
          </p>
        </article>
      </div>
    </section>

    <section class="mining-band" aria-labelledby="vase-mining-heading">
      <p class="badge">{{ t("vasePage.mining.badge") }}</p>
      <h2 id="vase-mining-heading">{{ t("vasePage.mining.heading") }}</h2>
      <p class="mining-body">{{ t("vasePage.mining.body") }}</p>
      <div class="band-actions">
        <a class="btn-primary" :href="walletMineUrl" target="_blank" rel="noopener noreferrer">{{ t("vasePage.mining.cta") }}</a>
      </div>
    </section>

    <section class="feature-section" aria-labelledby="vase-security-heading">
      <h2 id="vase-security-heading">{{ t("vasePage.security.heading") }}</h2>
      <p class="section-intro">{{ t("vasePage.security.intro") }}</p>
      <div class="feature-accordion">
        <LotusAccordion :items="securityItems" :default-open="['opaque']" type="multiple">
          <template #opaque>
            <p>{{ t("vasePage.security.opaqueBody") }}</p>
          </template>
          <template #recovery>
            <p>{{ t("vasePage.security.recoveryBody") }}</p>
          </template>
          <template #pairing>
            <p>{{ t("vasePage.security.pairingBody") }}</p>
          </template>
        </LotusAccordion>
      </div>
    </section>

    <section class="feature-section" aria-labelledby="vase-payments-heading">
      <h2 id="vase-payments-heading">{{ t("vasePage.payments.heading") }}</h2>
      <p class="section-intro">{{ t("vasePage.payments.intro") }}</p>
      <div class="feature-accordion">
        <LotusAccordion :items="paymentItems" :default-open="['codes']" type="multiple">
          <template #codes>
            <p>{{ t("vasePage.payments.codesBody") }}</p>
          </template>
          <template #contacts>
            <p>{{ t("vasePage.payments.contactsBody") }}</p>
          </template>
          <template #links>
            <p>{{ t("vasePage.payments.linksBody") }}</p>
          </template>
          <template #inbox>
            <p>{{ t("vasePage.payments.inboxBody") }}</p>
          </template>
        </LotusAccordion>
      </div>
    </section>

    <section class="feature-section" aria-labelledby="vase-apps-heading">
      <h2 id="vase-apps-heading">{{ t("vasePage.apps.heading") }}</h2>
      <p class="section-intro">{{ t("vasePage.apps.intro") }}</p>
      <div class="feature-accordion">
        <LotusAccordion :items="appItems" :default-open="['signin']" type="multiple">
          <template #signin>
            <p>{{ t("vasePage.apps.signinBody") }}</p>
          </template>
          <template #contracts>
            <p>{{ t("vasePage.apps.contractsBody") }}</p>
          </template>
          <template #tools>
            <p>{{ t("vasePage.apps.toolsBody") }}</p>
          </template>
        </LotusAccordion>
      </div>
    </section>

    <section class="cta-band" aria-labelledby="vase-cta-heading">
      <h2 id="vase-cta-heading">{{ t("vasePage.cta.heading") }}</h2>
      <p>{{ t("vasePage.cta.body") }}</p>
      <div class="hero-actions">
        <a class="btn-primary" :href="walletUrl" target="_blank" rel="noopener noreferrer">{{ t("vasePage.ctaOpen") }}</a>
        <NuxtLink class="btn-secondary" :to="lp('/help/')">{{ t("vasePage.ctaHelp") }}</NuxtLink>
        <NuxtLink class="btn-secondary" :to="lp('/wallets/')">{{ t("vasePage.ctaWallets") }}</NuxtLink>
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

.vase-tagline {
  font-weight: 800;
  font-size: clamp(1.45rem, 3.6vw, 2.1rem);
  line-height: 1.2;
  color: var(--purple);
  margin: 0.35rem 0 0.9rem;
}

.vase-page .lead {
  font-size: clamp(1.05rem, 1.45vw, 1.18rem);
  line-height: 1.62;
  max-width: 62ch;
}

.platform-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  list-style: none;
  padding: 0;
  margin: 1.1rem 0 0;
}

.platform-pills li {
  display: inline-flex;
  align-items: center;
  padding: 0.3rem 0.8rem;
  border-radius: 999px;
  border: 1px solid #d9c0e0;
  background: #f6edf8;
  color: var(--purple);
  font-size: 0.84rem;
  font-weight: 700;
}

.hero-actions,
.band-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.8rem 1.05rem;
  margin: 1.35rem 0 0;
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
  background: #f6edf8;
}

.mining-band {
  margin: 2rem 0 2.25rem;
  padding: clamp(1.25rem, 2.8vw, 1.9rem);
  border: 1px solid #d9c0e0;
  border-radius: 1rem;
  background: #f6edf8;
}

.badge {
  text-transform: uppercase;
  letter-spacing: 0.07em;
  font-size: 0.78rem;
  font-weight: 800;
  color: var(--purple);
  margin: 0 0 0.4rem;
}

.mining-band h2 {
  border-top: 0;
  padding-top: 0;
  margin: 0 0 0.55rem;
  color: var(--purple);
  font-size: clamp(1.4rem, 2.5vw, 1.85rem);
}

.mining-body {
  margin: 0;
  max-width: 62ch;
  line-height: 1.58;
}

.feature-section {
  margin-top: 2.25rem;
}

.section-intro {
  margin-top: 0.35rem;
  max-width: 60ch;
  color: #4f4650;
}

.feature-accordion {
  margin-top: 1.1rem;
}

.feature-accordion :deep(.lotus-accordion-body p) {
  margin: 0;
  max-width: 64ch;
  line-height: 1.62;
}

#get {
  scroll-margin-top: 6rem;
}

.get-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 17rem), 1fr));
  gap: 1rem;
}

.get-card {
  display: flex;
  flex-direction: column;
  padding: 1.25rem;
  border: 1px solid var(--line);
  border-radius: 14px;
}

.get-card h3 {
  margin: 0 0 0.5rem;
}

.get-card p {
  margin: 0;
}

.get-card .get-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.6rem;
  margin-top: auto;
  padding-top: 1rem;
}

.cta-band {
  margin-top: 2.5rem;
  padding: clamp(1.3rem, 2.8vw, 1.9rem);
  border: 1px solid #d9c0e0;
  border-radius: 1rem;
  background: #fcf9fd;
}

.cta-band h2 {
  border-top: 0;
  padding-top: 0;
  margin: 0 0 0.5rem;
}

.cta-band p {
  margin: 0;
  max-width: 58ch;
}
</style>
