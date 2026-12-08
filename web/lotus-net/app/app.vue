<script setup>
import { useI18n } from "vue-i18n"
import {
  SUPPORTED_LOCALES,
  extractLocaleFromPath,
  isLocalizedPath,
  localizePath,
} from "./utils/locales"
import LotusSelect from "./components/ui/LotusSelect.vue"

const localeOptions = SUPPORTED_LOCALES.map((item) => ({
  value: item.code,
  label: item.label,
}))

const { locale, t } = useI18n({ useScope: "global" })
useHead({ htmlAttrs: { lang: locale } })

const localReview = useLocalReview()
const config = useRuntimeConfig().public
const canJoin = computed(() => config.publicCitizens || (localReview.value && config.memberPilot))
const menuOpen = ref(false)
const menuReady = ref(false)
const menuButton = ref(null)
const route = useRoute()
const router = useRouter()
const routePath = computed(() => route.path.endsWith("/") ? route.path : route.path + "/")
const basePath = computed(() => extractLocaleFromPath(routePath.value).basePath)
const privatePage = computed(() => basePath.value.startsWith("/citizens/") || basePath.value.startsWith("/review/"))
const canonicalUrl = computed(() => `https://lotus.net${routePath.value}`)
const hreflangLinks = computed(() => {
  if (privatePage.value || !isLocalizedPath(basePath.value)) return []
  return [
    ...SUPPORTED_LOCALES.map((item) => ({
      rel: "alternate",
      hreflang: item.code,
      href: `https://lotus.net${localizePath(basePath.value, item.code)}`,
    })),
    {
      rel: "alternate",
      hreflang: "x-default",
      href: `https://lotus.net${basePath.value}`,
    },
  ]
})
const breadcrumbStructuredData = computed(() => {
  if (privatePage.value || basePath.value === "/") return null
  const segments = basePath.value.split("/").filter(Boolean)
  const items = [
    {
      "@type": "ListItem",
      position: 1,
      name: "Lotus",
      item: `https://lotus.net${localizePath("/", locale.value)}`,
    },
  ]
  let acc = ""
  segments.forEach((seg, idx) => {
    acc += `/${seg}`
    const path = `${acc}/`
    const label = seg.split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ")
    items.push({
      "@type": "ListItem",
      position: idx + 2,
      name: label,
      item: `https://lotus.net${localizePath(path, locale.value)}`,
    })
  })
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items,
  }
})

function toLocale(path) {
  return localizePath(path, locale.value)
}

function onSelectLocale(next) {
  locale.value = next
  if (isLocalizedPath(basePath.value)) {
    const target = localizePath(basePath.value, next)
    if (target !== routePath.value) {
      router.push({ path: target, hash: route.hash })
    }
  }
}
const shareImage = "https://lotus.net/assets/lotus-share-card.png"
const shareImageAlt = "Lotus flower mark beside the words “Money is what we make it.”"
const defaultTitle = computed(() => t("home.metaTitle"))
const defaultDescription = computed(() => t("home.metaDescription"))
const siteStructuredData = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": "https://lotus.net/#organization",
      name: "Lotus (XPI)",
      alternateName: ["Lotus", "Lotus Crypto", "Lotus Cryptocurrency", "XPI", "Lotusia"],
      url: "https://lotus.net/",
      logo: "https://lotus.net/assets/lotus-icon.png",
      description: "Lotus (XPI) is a peer-to-peer Proof-of-Work cryptocurrency and digital cash network with sub-second Snowstorm finality, native tokens, composable MAST covenants, and difficulty-governed monetary policy.",
      sameAs: [
        "https://github.com/givelotus/lotus",
        "https://www.npmjs.com/package/@givelotus/compiler",
        "https://explorer.lotus.net/",
        "https://wallet.lotus.net/",
        "https://rapture.im/",
        "https://discord.gg/lotusia",
        "https://t.me/TheLotusNetwork",
        "https://www.reddit.com/r/lotusproject/",
      ],
    },
    {
      "@type": "WebSite",
      "@id": "https://lotus.net/#website",
      name: "Lotus (XPI)",
      alternateName: ["Lotus", "Lotus Crypto", "Lotus Cryptocurrency", "XPI", "Lotusia"],
      url: "https://lotus.net/",
      description: "Lotus (XPI) is a peer-to-peer Proof-of-Work cryptocurrency and digital cash network with sub-second Snowstorm finality, native tokens, composable MAST covenants, and difficulty-governed monetary policy.",
      publisher: { "@id": "https://lotus.net/#organization" },
    },
  ],
}
useHead(() => ({
  link: privatePage.value
    ? []
    : [{ rel: "canonical", href: canonicalUrl.value }, ...hreflangLinks.value],
  meta: privatePage.value
    ? [{ name: "robots", content: "noindex,nofollow" }]
    : [{
        name: "keywords",
        content: "Lotus, XPI, Lotus crypto, Lotus cryptocurrency, XPI coin, peer-to-peer digital cash, Proof-of-Work, Snowstorm finality, Vase wallet, Lotusia",
      }],
  script: privatePage.value
    ? []
    : [
        {
          key: "lotus-site-jsonld",
          type: "application/ld+json",
          innerHTML: JSON.stringify(siteStructuredData),
        },
        ...(breadcrumbStructuredData.value
          ? [{
              key: "lotus-breadcrumb-jsonld",
              type: "application/ld+json",
              innerHTML: JSON.stringify(breadcrumbStructuredData.value),
            }]
          : []),
      ],
}))
useSeoMeta({
  ogTitle: defaultTitle,
  ogDescription: defaultDescription,
  ogSiteName: "Lotus",
  ogType: "website",
  ogUrl: canonicalUrl,
  ogImage: shareImage,
  ogImageWidth: 1200,
  ogImageHeight: 630,
  ogImageType: "image/png",
  ogImageAlt: shareImageAlt,
  twitterCard: "summary_large_image",
  twitterTitle: defaultTitle,
  twitterDescription: defaultDescription,
  twitterImage: shareImage,
  twitterImageAlt: shareImageAlt,
})
const citizensApp = computed(() => config.publicCitizens &&
  (route.name === "review-account" || route.name === "review-reset-password"))

useHead(() => citizensApp.value && (route.path === "/citizens" || route.path.startsWith("/citizens/")) ? {
  link: [
    { rel: "manifest", href: "/citizens/manifest.webmanifest" },
    { rel: "apple-touch-icon", href: "/assets/lotus-icon.png" },
  ],
  meta: [{ name: "theme-color", content: "#faf6fb" }],
} : {})

onNuxtReady(() => { menuReady.value = true })

watch(() => route.fullPath, () => { menuOpen.value = false })

function closeMenu(event) {
  if (!menuOpen.value) return
  event?.preventDefault()
  menuOpen.value = false
  menuButton.value?.focus()
}
function resetWideMenu() {
  if (menuOpen.value && !menuButton.value?.getClientRects().length) menuOpen.value = false
}
onMounted(() => window.addEventListener('resize', resetWideMenu))
onBeforeUnmount(() => window.removeEventListener('resize', resetWideMenu))

function toggleMenu() {
  menuOpen.value = !menuOpen.value
  menuButton.value?.focus()
}

function trapDrawerFocus(event) {
  if (!menuOpen.value || !menuButton.value?.getClientRects().length) return
  const links = document.querySelectorAll('#main-navigation a[href], #main-navigation select:not(:disabled)')
  const last = links[links.length - 1]
  if (!last) return
  if (event.shiftKey && document.activeElement === menuButton.value) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    menuButton.value.focus()
  }
}
const destinationLinks = computed(() => {
  const explorerUrl = config.publicExplorer ||
    (localReview.value && !config.reviewPeerExplorer && (config.reviewGcpExplorer || config.reviewExplorer))
  const explorer = explorerUrl
    ? [{ to: explorerUrl, label: "explorer", external: true }]
    : localReview.value ? [{ to: "/developers/explorer/", label: "explorerStatus" }] : []
  return [
    { to: "/why-lotus/", label: "whyLotus" },
    { to: "/wallets/", label: "wallets" },
    { to: "/learn/", label: "learn" },
    { to: "/developers/", label: "developers" },
    ...explorer,
    { to: "/downloads/", label: "downloads" },
    { to: "/get-started/", label: "getStarted" },
    { to: "/shop/", label: "shop" },
    ...(!canJoin.value ? [{ to: "/community/", label: "community" }] : []),
  ]
})
const citizensLink = { to: "/citizens/", label: "citizens" }
const siteLinks = computed(() => canJoin.value ? [...destinationLinks.value, citizensLink] : destinationLinks.value)
const activeSection = computed(() => destinationLinks.value.reduce((active, link) => {
  if (link.external || !basePath.value.startsWith(link.to)) return active
  return !active || link.to.length > active.length ? link.to : active
}, ""))

function currentDestination(link) {
  if (activeSection.value === link.to) return basePath.value === link.to ? "page" : "location"
}

const moreLinks = [
  { to: "/vision/", label: "vision" },
  { to: "/rapture/", label: "rapture" },
  { to: "/gameplan/", label: "gameplan" },
  { to: "/community/", label: "community" },
  { to: "/updates/", label: "updates" },
  { to: "/research/", label: "research" },
  { to: "/writing/", label: "writing" },
  { to: "/history/", label: "history" },
  { to: "/legacy/", label: "legacy" },
]
const patreonUrl = "https://www.patreon.com/c/lotusnet"
const socialLinks = [
  { href: patreonUrl, labelKey: "navigation.supportPatreon" },
  { href: "https://discord.gg/KECbh3JEmm", text: "Discord", handle: "(Lotusia)" },
  { href: "https://t.me/TheLotusNetwork", text: "Telegram", handle: "(@TheLotusNetwork)" },
  { href: "https://www.reddit.com/r/lotusproject/", text: "Reddit", handle: "(r/lotusproject)" },
  { href: "https://github.com/givelotus/lotus", text: "GitHub" },
]
const footerMoreLinks = computed(() => moreLinks.filter(link =>
  !siteLinks.value.some(siteLink => siteLink.to === link.to)))
</script>

<template>
  <div :class="{ 'citizens-app-viewport': citizensApp }">
    <NuxtRouteAnnouncer />
    <a class="skip" href="#content">{{ t('navigation.skip') }}</a>
    <div :class="{ 'citizens-app-frame': citizensApp }">
      <header v-if="citizensApp" id="site-masthead" class="citizens-masthead">
        <div class="bar">
          <NuxtLink class="citizens-brand" to="/" :aria-label="t('navigation.home')">
            <img alt="Lotus" src="/assets/lotus-primary.png" width="500" height="151" />
            <span>{{ t('navigation.citizensTitle') }}</span>
          </NuxtLink>
          <NuxtLink class="citizens-back" to="/">{{ t('navigation.backToLotus') }}</NuxtLink>
        </div>
      </header>
      <header v-else id="site-masthead" class="public-masthead">
        <div class="bar" @keydown.esc="closeMenu" @keydown.tab="trapDrawerFocus">
          <NuxtLink class="brand" :to="toLocale('/')" :aria-label="t('navigation.home')">
            <img alt="Lotus" src="/assets/lotus-primary.png" width="500" height="151" />
          </NuxtLink>
          <button
            ref="menuButton"
            type="button"
            class="menu-toggle"
            aria-controls="main-navigation"
            :aria-expanded="menuOpen"
            :aria-label="t(menuOpen ? 'navigation.closeMenu' : 'navigation.menu')"
            :disabled="!menuReady"
            @click="toggleMenu"
          >
            <span class="menu-icon" aria-hidden="true"><span></span><span></span><span></span></span>
          </button>
          <div v-if="menuOpen" class="drawer-backdrop" aria-hidden="true" @click="closeMenu" />
          <nav id="main-navigation" :class="{ 'menu-open': menuOpen }" :aria-label="t('navigation.main')">
            <div class="destination-links">
              <NuxtLink v-for="link in destinationLinks" :key="link.to" :to="link.external ? link.to : toLocale(link.to)"
                :external="link.external" :aria-current="currentDestination(link)">{{ t('navigation.' + link.label) }}</NuxtLink>
            </div>
            <div class="account-links">
              <NuxtLink v-if="canJoin" :to="citizensLink.to" class="citizens-link">{{ t('navigation.citizens') }}</NuxtLink>
              <a :href="patreonUrl" class="support-link" target="_blank" rel="noopener noreferrer">{{ t('navigation.support') }}</a>
            </div>
            <div class="nav-locale">
              <LotusSelect
                :model-value="locale"
                :options="localeOptions"
                :aria-label="t('language.select')"
                tone="light"
                full-width
                @update:model-value="onSelectLocale"
              />
            </div>
          </nav>
        </div>
      </header>
      <NuxtPage />
    </div>
    <footer v-if="!citizensApp" class="site-footer">
      <div class="bar">
        <div class="footer-brand">
          <NuxtLink class="brand" :to="toLocale('/')" :aria-label="t('navigation.home')">
            <img alt="Lotus" src="/assets/lotus-primary.png" width="500" height="151" />
          </NuxtLink>
          <div class="footer-locale">
            <label for="footer-locale-select" class="footer-locale-label">{{ t('language.label') }}</label>
            <LotusSelect
              id="footer-locale-select"
              :model-value="locale"
              :options="localeOptions"
              :aria-label="t('language.select')"
              tone="dark"
              @update:model-value="onSelectLocale"
            />
          </div>
        </div>
        <div class="footer-group">
          <p id="footer-site-links">{{ t('navigation.siteLinks') }}</p>
          <nav :aria-label="t('navigation.siteLinks')" aria-labelledby="footer-site-links">
            <NuxtLink v-for="link in siteLinks" :key="link.to" :to="link.external ? link.to : toLocale(link.to)"
              :external="link.external" :aria-current="currentDestination(link)">{{ t('navigation.' + link.label) }}</NuxtLink>
          </nav>
        </div>
        <div class="footer-group">
          <p id="footer-more-links">{{ t('navigation.moreLinks') }}</p>
          <nav :aria-label="t('navigation.moreLinks')" aria-labelledby="footer-more-links">
            <NuxtLink v-for="link in footerMoreLinks" :key="link.to"
              :to="toLocale(link.to)">{{ t('navigation.' + link.label) }}</NuxtLink>
            <NuxtLink :to="toLocale('/faq/')">{{ t('navigation.faq') }}</NuxtLink>
            <NuxtLink to="/ecosystem/">{{ t('navigation.ecosystem') }}</NuxtLink>
          </nav>
        </div>
        <div class="footer-group">
          <p id="footer-social-links">{{ t('navigation.socialLinks') }}</p>
          <nav class="footer-social-nav" :aria-label="t('navigation.socialLinks')" aria-labelledby="footer-social-links">
            <a v-for="item in socialLinks" :key="item.href" :href="item.href"
              target="_blank" rel="noopener noreferrer">
              <span v-if="item.labelKey">{{ t(item.labelKey) }}</span>
              <span v-else class="social-link-text">
                <span>{{ item.text }}</span>
                <span v-if="item.handle" class="social-handle">{{ item.handle }}</span>
              </span>
            </a>
          </nav>
        </div>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.public-masthead {
  --nav-surface: #faf6fb;
  --nav-tint: #f1e5f2;
  --nav-line: #e4d7e7;
  container: lotus-masthead / inline-size;
  background: var(--nav-surface);
  border-color: var(--nav-line);
}

.public-masthead .bar {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: .5rem .75rem;
  min-block-size: 0;
  padding-block: .65rem;
}

.public-masthead .brand {
  justify-self: start;
  min-block-size: 44px;
  padding: 0;
}

.public-masthead .brand img {
  inline-size: min(7rem, 34vw);
}

.public-masthead .menu-toggle {
  display: inline-flex;
  align-items: center;
  min-block-size: 44px;
  justify-content: center;
  inline-size: 44px;
  padding: 0;
  position: relative;
  z-index: 32;
  border: 1px solid var(--purple);
  border-radius: .65rem;
  background: var(--paper);
  color: var(--purple);
  font: inherit;
  font-weight: 700;
}

.public-masthead .menu-toggle:is(:hover, [aria-expanded="true"]) {
  background: var(--nav-tint);
}

.public-masthead .menu-toggle:focus-visible {
  outline: 3px solid #1768a1;
  outline-offset: 3px;
}

.public-masthead .menu-toggle:disabled {
  color: var(--ink);
  border-color: var(--nav-line);
}

.menu-icon {
  display: grid;
  gap: 5px;
  inline-size: 20px;
}
.menu-icon span {
  display: block;
  block-size: 2px;
  border-radius: 2px;
  background: currentColor;
}
.menu-toggle[aria-expanded="true"] .menu-icon span:first-child { transform: translateY(7px) rotate(45deg); }
.menu-toggle[aria-expanded="true"] .menu-icon span:nth-child(2) { opacity: 0; }
.menu-toggle[aria-expanded="true"] .menu-icon span:last-child { transform: translateY(-7px) rotate(-45deg); }
:global(html:has(.drawer-backdrop)) { overflow: hidden; }
.drawer-backdrop {
  touch-action: none;
  position: fixed;
  inset: 0;
  background: rgb(37 21 46 / .45);
  z-index: 30;
}
#main-navigation {
  display: none;
  position: fixed;
  inset-block: 0;
  inset-inline-end: 0;
  inline-size: min(24rem, 92vw);
  box-sizing: border-box;
  overflow-y: auto;
  overscroll-behavior: contain;
  align-content: start;
  z-index: 31;
  gap: .65rem;
  margin: 0;
  padding: 4.5rem 1rem 1.25rem;
  background: var(--nav-surface);
  box-shadow: 0 0 2rem rgb(37 21 46 / .2);
}

#main-navigation.menu-open {
  display: grid;
}

.destination-links,
.account-links {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: .35rem;
}

.account-links {
  padding-block-start: .65rem;
  border-block-start: 1px solid var(--nav-line);
}

#main-navigation a {
  display: flex;
  align-items: center;
  min-block-size: 44px;
  padding: .35em .55em;
  border: 0;
  border-radius: .65rem;
  color: var(--ink);
  line-height: 1.35;
  overflow-wrap: anywhere;
  text-underline-offset: .24em;
}

#main-navigation a:hover {
  background: var(--nav-tint);
  color: var(--purple);
}

#main-navigation a[aria-current] {
  background: var(--nav-tint);
  color: var(--purple);
  font-weight: 750;
  text-decoration: underline;
  text-decoration-thickness: 2px;
}

#main-navigation .account-links a {
  justify-content: center;
  padding-inline: .85em;
  font-weight: 700;
  text-align: center;
}

#main-navigation .citizens-link {
  background: var(--purple);
  color: #fff;
}

#main-navigation .citizens-link:hover {
  background: #4c005d;
  color: #fff;
}

#main-navigation .support-link {
  border: 1px solid var(--purple);
  background: transparent;
  color: var(--purple);
}

#main-navigation .support-link:hover {
  background: var(--purple);
  color: #fff;
}

.nav-locale {
  display: flex;
  align-items: center;
  padding-block-start: .5rem;
  border-block-start: 1px solid var(--nav-line);
}

.locale-select {
  appearance: none;
  -webkit-appearance: none;
  display: block;
  inline-size: 100%;
  block-size: 2.75rem;
  max-inline-size: 100%;
  padding: 0 2.25rem 0 .85rem;
  border: 1px solid var(--nav-line);
  border-radius: .65rem;
  background-color: var(--paper);
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8'%3E%3Cpath fill='%23271f28' d='M1.41.59 6 5.17 10.59.59 12 2 6 8 0 2z'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right .85rem center;
  background-size: .7rem auto;
  color: var(--ink);
  font: inherit;
  font-size: .92rem;
  font-weight: 600;
  line-height: 1.2;
  cursor: pointer;
}

.locale-select:hover {
  border-color: var(--purple);
  background-color: var(--nav-tint);
}

.locale-select:focus-visible {
  outline: 3px solid #1768a1;
  outline-offset: 2px;
}

@container lotus-masthead (min-width: 60rem) {
  .public-masthead .bar {
    width: min(96%, 78rem);
    gap: 0 .65rem;
    grid-template-columns: max-content minmax(0, 1fr);
    padding-block: .75rem;
  }

  .public-masthead .menu-toggle, .drawer-backdrop {
    display: none;
  }

  #main-navigation,
  #main-navigation.menu-open {
    display: flex;
    position: static;
    inline-size: auto;
    overflow: visible;
    box-shadow: none;
    grid-column: auto;
    justify-content: flex-end;
    align-items: center;
    gap: .8rem;
    padding: 0;
    border: 0;
  }

  #main-navigation a { font-size: .9rem; padding-inline: .4em; }

  .destination-links,
  .account-links {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: .2rem;
  }

  .account-links {
    flex: none;
    gap: .45rem;
    padding: 0 0 0 .8rem;
    border: 0;
    border-inline-start: 1px solid var(--nav-line);
  }

  .nav-locale {
    flex: none;
    padding: 0 0 0 .6rem;
    border: 0;
    border-inline-start: 1px solid var(--nav-line);
  }

  .nav-locale :deep(.lotus-select-trigger) {
    display: inline-flex;
    inline-size: auto;
  }
}

.site-footer {
  --footer-text: #f8edf9;
  --footer-muted: #e2c7ea;
  --footer-line: #674775;
  background: #25152e;
  border-block-start: 1px solid var(--footer-line);
}

.site-footer .bar {
  display: grid;
  grid-template-columns: max-content repeat(3, minmax(0, 1fr));
  align-items: start;
  gap: 1.45rem clamp(1.5rem, 4vw, 3rem);
  padding-block: clamp(1.75rem, 4vw, 3rem);
}

.footer-brand {
  display: grid;
  justify-items: start;
  gap: 1rem;
  min-inline-size: 0;
}

.site-footer .brand {
  justify-self: start;
  padding: 0;
}

.footer-locale {
  display: grid;
  gap: .35rem;
  min-inline-size: 0;
  max-inline-size: 100%;
}

.footer-locale-label {
  color: var(--footer-muted);
  font-size: .85rem;
  font-weight: 700;
}

.locale-select-footer {
  inline-size: auto;
  background-color: #331e40;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8'%3E%3Cpath fill='%23f8edf9' d='M1.41.59 6 5.17 10.59.59 12 2 6 8 0 2z'/%3E%3C/svg%3E");
  border-color: var(--footer-line);
  color: var(--footer-text);
}

.locale-select-footer:hover {
  background-color: #422752;
  border-color: var(--footer-muted);
}

.locale-select-footer:focus-visible {
  outline-color: #f2aefa;
}

.footer-group p {
  margin: 0 0 .35rem;
  padding-block-end: .55rem;
  border-block-end: 1px solid var(--footer-line);
  color: var(--footer-muted);
  font-weight: 750;
}

.footer-group nav {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 9em), 1fr));
  align-items: start;
  gap: .1rem 1rem;
  margin: 0;
}

.footer-group nav.footer-social-nav {
  grid-template-columns: minmax(0, 1fr);
}

.footer-group nav a {
  display: flex;
  align-items: center;
  min-block-size: 44px;
  border: 0;
  padding: 0;
  color: var(--footer-text);
  overflow-wrap: break-word;
}

.footer-social-nav .social-link-text {
  display: inline-flex;
  flex-wrap: wrap;
  column-gap: 0.3rem;
  max-inline-size: 100%;
}

.social-handle {
  white-space: nowrap;
}

.footer-group nav a[aria-current] {
  color: #fff;
  font-weight: 750;
  text-decoration: underline;
  text-decoration-thickness: 2px;
}

.footer-group nav a:hover {
  color: var(--footer-muted);
  text-decoration: underline;
}

.footer-group nav a:focus-visible {
  outline-color: #f2aefa;
}

@media (max-width: 42rem) {
  .site-footer .bar {
    grid-template-columns: minmax(0, 1fr);
    gap: 1.15rem;
  }
}

.citizens-masthead {
  background: linear-gradient(110deg, #f1e5f2, #faf6fb 52%, #fff);
  border-color: #e4d7e7;
}

.citizens-app-viewport {
  container: citizens-app-viewport / inline-size;
}

@container citizens-app-viewport (width > 48rem) {
  .citizens-app-frame:has(.citizens-dashboard) {
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
    block-size: 100dvh;
    overflow: clip;
  }

  .citizens-app-frame :deep(.citizens-console:has(.citizens-dashboard)) {
    display: flex;
    flex-direction: column;
  }
}

.citizens-masthead .bar {
  width: auto;
  min-block-size: 3.5rem;
  justify-content: space-between;
  gap: .25rem 1rem;
  padding: .45rem clamp(.75rem, 3vw, 2rem);
}

.citizens-brand {
  display: inline-flex;
  align-items: center;
  gap: .55em;
  min-inline-size: 0;
  min-block-size: 44px;
  color: #54244e;
  font-family: var(--sans);
  font-size: .92rem;
  font-weight: 900;
  letter-spacing: .14em;
  text-transform: uppercase;
  text-decoration: none;
  overflow-wrap: anywhere;
}

.citizens-brand:hover {
  text-decoration: none;
  opacity: .88;
}

.citizens-masthead img {
  flex: none;
  inline-size: min(7rem, 30vw);
  block-size: auto;
}

.citizens-back {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: 44px;
  padding: .35em .85em;
  border: 1px solid #8f6193;
  border-radius: .65rem;
  background: #fff8ff;
  color: #54244e;
  font-weight: 650;
  text-decoration: none;
  text-align: center;
}

.citizens-back:hover {
  background: #f1e5f2;
  text-decoration: underline;
}
</style>
