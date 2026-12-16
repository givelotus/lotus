<script setup>
import { useI18n } from "vue-i18n"
import LotusShareButton from "./components/ui/LotusShareButton.vue"
import {
  SUPPORTED_LOCALES,
  extractLocaleFromPath,
  isLocalizedPath,
  localizePath,
} from "./utils/locales"

const localeOptions = SUPPORTED_LOCALES.map((item) => ({
  value: item.code,
  label: item.label,
}))

const { locale, t } = useI18n({ useScope: "global" })
useHead({ htmlAttrs: { lang: locale } })

const localReview = useLocalReview()
const config = useRuntimeConfig().public
const canJoin = computed(() => config.publicCitizens || (localReview.value && config.memberPilot))
const vaseMineUrl = computed(() => config.publicWallet ? `${config.publicWallet}#mine` : "")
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
      description: "Lotus (XPI) is a peer-to-peer Proof-of-Work cryptocurrency and digital cash network with Snowstorm agreement between two-minute blocks, native tokens, composable MAST covenants, and difficulty-governed monetary policy.",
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
      description: "Lotus (XPI) is a peer-to-peer Proof-of-Work cryptocurrency and digital cash network with Snowstorm agreement between two-minute blocks, native tokens, composable MAST covenants, and difficulty-governed monetary policy.",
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
const moreLinks = [
  { to: "/vision/", label: "vision" },
  { to: "/rapture/", label: "rapture" },
  { to: "/gameplan/", label: "gameplan" },
  { to: "/community/", label: "community" },
  { to: "/brand/", label: "brand" },
  { to: "/updates/", label: "updates" },
  { to: "/research/", label: "research" },
  { to: "/writing/", label: "writing" },
  { to: "/guides/", label: "guides" },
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
function onShellClick(event) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null
  if (!anchor || !anchor.closest('.lotus-header, .lotus-mobile-drawer__content, .lotus-footer')) return
  if ((anchor.target && anchor.target !== '_self') || anchor.hasAttribute('download')) return
  const url = new URL(anchor.href, window.location.href)
  if (url.origin !== window.location.origin) return
  const resolved = router.resolve(url.pathname + url.search + url.hash)
  if (!resolved.matched.length) return
  event.preventDefault()
  router.push(resolved.fullPath)
}
onMounted(() => document.addEventListener('click', onShellClick))
onBeforeUnmount(() => document.removeEventListener('click', onShellClick))
const navHref = (link) => link.external ? link.to : toLocale(link.to)
const explorerMenuItems = computed(() => {
  const explorerUrl = config.publicExplorer ||
    (localReview.value && !config.reviewPeerExplorer && (config.reviewGcpExplorer || config.reviewExplorer))
  return explorerUrl
    ? [{ label: t('navigation.explorer'), href: explorerUrl, external: true }]
    : localReview.value
      ? [{ label: t('navigation.explorerStatus'), href: toLocale('/developers/explorer/'), active: basePath.value === '/developers/explorer/' }]
      : []
})
const isSection = (prefix) => basePath.value === prefix || basePath.value.startsWith(prefix)
const navGroups = computed(() => [
  {
    label: t('navigation.toursGroup'),
    items: [
      { label: t('navigation.economicTour'), href: toLocale('/tour/'), active: isSection('/tour/') },
      { label: t('navigation.featuresTour'), href: toLocale('/why-lotus/'), active: isSection('/why-lotus/') },
    ],
  },
  {
    label: t('navigation.learn'),
    items: [
      { label: t('navigation.economicRapture'), href: toLocale('/economic-rapture/'), active: isSection('/economic-rapture/') },
      { label: t('navigation.vision'), href: toLocale('/vision/'), active: isSection('/vision/') },
      { label: t('navigation.learnQuick'), href: toLocale('/learn/'), active: isSection('/learn/') },
      { label: t('navigation.whatIsCrypto'), href: toLocale('/what-is-cryptocurrency/'), active: isSection('/what-is-cryptocurrency/') },
      { label: t('navigation.history'), href: toLocale('/history/'), active: isSection('/history/') },
      { label: t('navigation.writing'), href: toLocale('/writing/'), active: isSection('/writing/') },
      { label: t('navigation.faq'), href: toLocale('/faq/'), active: isSection('/faq/') },
    ],
  },
  {
    label: t('navigation.useGroup'),
    items: [
      { label: t('navigation.getStarted'), href: toLocale('/get-started/'), active: isSection('/get-started/') },
      { label: t('navigation.software'), href: toLocale('/software/'), active: basePath.value === '/software/' },
      { label: t('navigation.vase'), href: toLocale('/software/vase/'), active: isSection('/software/vase/') },
      { label: t('navigation.wallets'), href: toLocale('/wallets/'), active: isSection('/wallets/') },
      { label: t('navigation.gameplan'), href: toLocale('/gameplan/'), active: isSection('/gameplan/') },
      { label: t('navigation.rapture'), href: toLocale('/rapture/'), active: isSection('/rapture/') },
      { label: t('navigation.ecosystem'), href: toLocale('/ecosystem/'), active: isSection('/ecosystem/') },
      { label: t('navigation.community'), href: toLocale('/community/'), active: basePath.value === '/community/' || isSection('/community/stickers/') },
      { label: t('flyersPage.flyersCta'), href: toLocale('/community/flyers/'), active: isSection('/community/flyers/') },
    ],
  },
  {
    label: t('navigation.simulationsGroup'),
    items: [
      { label: t('navigation.economicRapture'), href: toLocale('/economic-rapture/'), active: isSection('/economic-rapture/') },
      { label: t('navigation.creditMoneyLab'), href: toLocale('/credit-money/'), active: isSection('/credit-money/') },
      { label: t('navigation.bitcoinEconLab'), href: toLocale('/bitcoin-economics/'), active: isSection('/bitcoin-economics/') },
      { label: t('navigation.currencyCompLab'), href: toLocale('/currency-competition/'), active: isSection('/currency-competition/') },
      { label: t('navigation.research'), href: toLocale('/research/'), active: isSection('/research/') },
    ],
  },
  {
    label: t('navigation.buildGroup'),
    items: [
      { label: t('navigation.developers'), href: toLocale('/developers/'), active: basePath.value === '/developers/' || (basePath.value.startsWith('/developers/') && basePath.value !== '/developers/explorer/') },
      { label: t('navigation.guides'), href: toLocale('/guides/'), active: isSection('/guides/') },
      { label: t('navigation.downloads'), href: toLocale('/downloads/'), active: isSection('/downloads/') },
      ...explorerMenuItems.value,
      { label: t('navigation.updates'), href: toLocale('/updates/'), active: isSection('/updates/') },
    ],
  },
])
const footerColumns = computed(() => [
  {
    title: t('navigation.learn'),
    links: [
      { label: t('navigation.economicTour'), href: toLocale('/tour/') },
      { label: t('navigation.featuresTour'), href: toLocale('/why-lotus/') },
      { label: t('navigation.economicRapture'), href: toLocale('/economic-rapture/') },
      { label: t('navigation.vision'), href: toLocale('/vision/') },
      { label: t('navigation.learnQuick'), href: toLocale('/learn/') },
      { label: t('navigation.whatIsCrypto'), href: toLocale('/what-is-cryptocurrency/') },
      { label: t('navigation.history'), href: toLocale('/history/') },
      { label: t('navigation.writing'), href: toLocale('/writing/') },
      { label: t('navigation.faq'), href: toLocale('/faq/') },
    ],
  },
  {
    title: t('navigation.useGroup'),
    links: [
      { label: t('navigation.getStarted'), href: toLocale('/get-started/') },
      { label: t('navigation.software'), href: toLocale('/software/') },
      { label: t('navigation.vase'), href: toLocale('/software/vase/') },
      { label: t('navigation.wallets'), href: toLocale('/wallets/') },
      { label: t('navigation.gameplan'), href: toLocale('/gameplan/') },
      { label: t('navigation.rapture'), href: toLocale('/rapture/') },
      { label: t('navigation.ecosystem'), href: toLocale('/ecosystem/') },
      { label: t('navigation.community'), href: toLocale('/community/') },
      { label: t('flyersPage.flyersCta'), href: toLocale('/community/flyers/') },
      { label: t('help.heading'), href: toLocale('/help/') },
      { label: t('navigation.shop'), href: toLocale('/shop/') },
      ...(canJoin.value ? [{ label: t('navigation.citizens'), href: citizensLink.to }] : []),
    ],
  },
  {
    title: t('navigation.simulationsGroup'),
    links: [
      { label: t('navigation.economicRapture'), href: toLocale('/economic-rapture/') },
      { label: t('navigation.creditMoneyLab'), href: toLocale('/credit-money/') },
      { label: t('navigation.bitcoinEconLab'), href: toLocale('/bitcoin-economics/') },
      { label: t('navigation.currencyCompLab'), href: toLocale('/currency-competition/') },
      { label: t('navigation.research'), href: toLocale('/research/') },
    ],
  },
  {
    title: t('navigation.buildGroup'),
    links: [
      { label: t('navigation.developers'), href: toLocale('/developers/') },
      { label: t('navigation.guides'), href: toLocale('/guides/') },
      { label: t('navigation.downloads'), href: toLocale('/downloads/') },
      ...explorerMenuItems.value.map(item => ({ label: item.label, href: item.href, external: item.external })),
      { label: t('navigation.updates'), href: toLocale('/updates/') },
      { label: t('navigation.legacy'), href: toLocale('/legacy/') },
    ],
  },
  {
    title: t('navigation.socialLinks'),
    links: [
      { label: t('navigation.support'), href: toLocale('/support/') },
      { label: t('navigation.privacy'), href: toLocale('/privacy/') },
      ...socialLinks.map(item => ({
        label: item.labelKey ? t(item.labelKey) : `${item.text}${item.handle ? ' ' + item.handle : ''}`,
        href: item.href,
        external: true,
      })),
    ],
  },
])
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
      <LotusHeader
        v-else
        id="site-masthead"
        class="public-masthead"
        :nav-groups="navGroups"
        :nav-label="t('navigation.main')"
        :menu-label="t('navigation.menu')"
        :close-menu-label="t('navigation.closeMenu')"
        :mobile-title="t('navigation.main')"
      >
        <template #brand>
          <NuxtLink class="brand" :to="toLocale('/')" :aria-label="t('navigation.home')">
            <img alt="Lotus" src="/assets/lotus-primary.png" width="500" height="151" />
          </NuxtLink>
        </template>
        <template #mobile-actions="{ close }">
          <div class="account-links account-links--drawer">
            <NuxtLink v-if="canJoin" :to="citizensLink.to" class="citizens-link" @click="close">{{ t('navigation.citizens') }}</NuxtLink>
            <a v-if="vaseMineUrl" :href="vaseMineUrl" class="support-link" target="_blank" rel="noopener noreferrer" @click="close">{{ t('navigation.mineFree') }}</a>
            <NuxtLink v-else :to="toLocale('/get-started/')" class="support-link" @click="close">{{ t('navigation.mineFree') }}</NuxtLink>
          </div>
          <LotusSelect
            :model-value="locale"
            :options="localeOptions"
            :aria-label="t('language.select')"
            @update:model-value="onSelectLocale"
          />
        </template>
        <template #actions>
          <div class="account-links">
            <NuxtLink v-if="canJoin" :to="citizensLink.to" class="citizens-link">{{ t('navigation.citizens') }}</NuxtLink>
            <a v-if="vaseMineUrl" :href="vaseMineUrl" class="support-link" target="_blank" rel="noopener noreferrer">{{ t('navigation.mineFree') }}</a>
            <NuxtLink v-else :to="toLocale('/get-started/')" class="support-link">{{ t('navigation.mineFree') }}</NuxtLink>
          </div>
          <LotusShareButton />
          <LotusSelect
            :model-value="locale"
            :options="localeOptions"
            :aria-label="t('language.select')"
            @update:model-value="onSelectLocale"
          />
        </template>
      </LotusHeader>
      <NuxtPage />
    </div>
    <LotusFooter v-if="!citizensApp" class="site-footer" :columns="footerColumns" :tagline="t('home.closing.line')">
      <template #brand>
        <NuxtLink class="brand" :to="toLocale('/')" :aria-label="t('navigation.home')">
          <img alt="Lotus" src="/assets/lotus-primary.png" width="500" height="151" />
        </NuxtLink>
      </template>
      <div class="footer-locale">
        <span class="footer-locale-label">{{ t('language.label') }}</span>
        <LotusSelect
          :model-value="locale"
          :options="localeOptions"
          :aria-label="t('language.select')"
          @update:model-value="onSelectLocale"
        />
      </div>
    </LotusFooter>
  </div>
</template>

<style scoped>
.public-masthead .brand img,
.site-footer .brand img {
  inline-size: min(7rem, 34vw);
  block-size: auto;
}

.public-masthead .brand,
.site-footer .brand {
  display: inline-flex;
  align-items: center;
  min-block-size: 44px;
}

.account-links {
  display: inline-flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: .25rem;
  white-space: nowrap;
}

.account-links--drawer {
  display: flex;
  white-space: normal;
  flex-direction: column;
  align-items: stretch;
}

.account-links a {
  min-block-size: 44px;
  display: inline-flex;
  align-items: center;
  flex-wrap: nowrap;
  white-space: nowrap;
  padding-inline: .6rem;
  font-weight: 700;
  color: var(--purple, #6a2c7a);
  text-decoration: none;
}

.footer-locale {
  display: grid;
  gap: .35rem;
  margin-block-start: 1rem;
  max-inline-size: 100%;
}

.footer-locale-label {
  font-size: .85rem;
  font-weight: 700;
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
