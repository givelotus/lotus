<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue"
import { useI18n } from "vue-i18n"
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from "reka-ui"
import LotusAccordion from "../components/ui/LotusAccordion.vue"
import LotusCard from "../components/ui/LotusCard.vue"
import YouTubeEmbed from "../components/YouTubeEmbed.vue"

const lp = useLocalizedHref()
const { t } = useI18n({ useScope: "global" })
const route = useRoute()
const canonicalUrl = computed(() => {
  const path = route.path.endsWith("/") ? route.path : `${route.path}/`
  return `https://lotus.net${path}`
})
const pageTitle = computed(() => t("featuresTour.meta.title"))
const pageDescription = computed(() => t("featuresTour.meta.description"))
const config = useRuntimeConfig().public
const vaseUrl = computed(() => config.publicWallet || "https://wallet.lotus.net/")
const vaseMineUrl = computed(() => `${vaseUrl.value}#mine`)

useHead({
  title: pageTitle,
  titleTemplate: null,
  meta: [{
    name: "description",
    content: pageDescription,
  }],
})
useSeoMeta({
  ogTitle: pageTitle,
  ogDescription: pageDescription,
  ogUrl: canonicalUrl,
  twitterTitle: pageTitle,
  twitterDescription: pageDescription,
})

const SLIDE_IDS = [
  "overview",
  "safety",
  "speed",
  "under-the-hood",
  "compare",
  "next",
] as const

// Preserve every legacy anchor hash from the previous long-form /why-lotus/ page
const LEGACY_HASH_MAP: Record<string, number> = {
  "overview": 0,
  "four-promises": 0,
  "safety": 1,
  "skeptic-comparison": 1,
  "speed": 2,
  "snapblock": 2,
  "censored-internet": 2,
  "coin-expiry": 2,
  "how-lotus-grows": 2,
  "under-the-hood": 3,
  "built-here": 3,
  "research": 3,
  "compare": 4,
  "why-not-bitcoin": 4,
  "chain-matrix": 4,
  "next": 5,
  "try-it-now": 5,
  "try-closing": 5,
}

const currentSlide = ref<number>(0)
const copiedSlideLink = ref<boolean>(false)
const speedTab = ref<"snap" | "net" | "expiry">("snap")
let copyTimer: ReturnType<typeof setTimeout> | null = null
let touchStartX: number | null = null

function syncSlideFromHash() {
  if (typeof window === "undefined") return
  const raw = window.location.hash.replace(/^#/, "").trim().toLowerCase()
  if (!raw) return
  if (raw === "censored-internet") speedTab.value = "net"
  else if (raw === "coin-expiry") speedTab.value = "expiry"
  else if (raw === "snapblock") speedTab.value = "snap"

  const mapped = LEGACY_HASH_MAP[raw]
  if (mapped !== undefined) {
    currentSlide.value = mapped
  }
}

function goToSlide(idx: number) {
  const clamped = Math.max(0, Math.min(SLIDE_IDS.length - 1, idx))
  currentSlide.value = clamped
  if (typeof window !== "undefined") {
    const hash = `#${SLIDE_IDS[clamped]}`
    if (window.location.hash !== hash) {
      window.history.replaceState(null, "", hash)
    }
    requestAnimationFrame(() => {
      window.scrollTo({ top: 0, behavior: "smooth" })
    })
  }
}

function nextSlide() {
  if (currentSlide.value < SLIDE_IDS.length - 1) {
    goToSlide(currentSlide.value + 1)
  }
}

function prevSlide() {
  if (currentSlide.value > 0) {
    goToSlide(currentSlide.value - 1)
  }
}

async function copySlideLink() {
  if (typeof window === "undefined") return
  const url = `${window.location.origin}${window.location.pathname}#${SLIDE_IDS[currentSlide.value]}`
  try {
    await navigator.clipboard.writeText(url)
    copiedSlideLink.value = true
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copiedSlideLink.value = false
    }, 2200)
  } catch {
    copiedSlideLink.value = false
  }
}

function onKeyDown(ev: KeyboardEvent) {
  const tag = (ev.target as HTMLElement | null)?.tagName
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return
  if (ev.key === "ArrowRight") nextSlide()
  else if (ev.key === "ArrowLeft") prevSlide()
}

function onTouchStart(ev: TouchEvent) {
  const target = ev.target as HTMLElement | null
  if (target?.closest("input, button, a, select, textarea, [role='tablist']")) {
    touchStartX = null
    return
  }
  touchStartX = ev.touches[0]?.clientX ?? null
}

function onTouchEnd(ev: TouchEvent) {
  if (touchStartX === null) return
  const endX = ev.changedTouches[0]?.clientX ?? touchStartX
  const dx = endX - touchStartX
  touchStartX = null
  if (Math.abs(dx) > 64) {
    if (dx < 0) nextSlide()
    else prevSlide()
  }
}

watch(currentSlide, () => {
  copiedSlideLink.value = false
})

onMounted(() => {
  syncSlideFromHash()
  window.addEventListener("hashchange", syncSlideFromHash)
  window.addEventListener("keydown", onKeyDown)
})

onBeforeUnmount(() => {
  if (typeof window !== "undefined") {
    window.removeEventListener("hashchange", syncSlideFromHash)
    window.removeEventListener("keydown", onKeyDown)
  }
  if (copyTimer) clearTimeout(copyTimer)
})

interface ChainSpec {
  id: string
  short: string
  name: string
  tps: string
  fee: string
  finality: string
  consensus: string
  walletSafety: string
  monetaryPolicy: string
}

const COMPETITOR_CHAINS: readonly ChainSpec[] = [
  {
    id: "btc",
    short: "Bitcoin",
    name: "Bitcoin (BTC)",
    tps: "~7 TPS base layer (4 MWU / 10 min cap)",
    fee: "$1 to $50+ during congestion",
    finality: "~10 min blocks; ~60 min economic finality",
    consensus: "PoW (SHA-256d)",
    walletSafety: "Minimal stack script; no native covenants or tokens",
    monetaryPolicy: "Fixed 21M cap; 4-year halvings drop subsidy to 0",
  },
  {
    id: "fiat",
    short: "Banks & Fiat",
    name: "Banks & Fiat (Cards / ACH / Wire)",
    tps: "~65,000+ (card networks; centralized)",
    fee: "2 to 3% merchant interchange; $15 to $50 wires",
    finality: "Instant auth; 1 to 5 days settlement (reversible up to 120d)",
    consensus: "Central banks & permissioned clearinghouses",
    walletSafety: "Custodial; fraud reversible, accounts freezable",
    monetaryPolicy: "Discretionary central-bank & commercial credit issuance",
  },
  {
    id: "eth",
    short: "Ethereum",
    name: "Ethereum (ETH)",
    tps: "~15 to 30 TPS L1 (higher on fragmented L2 rollups; moving coins between rollups requires bridges)",
    fee: "$0.50 to $20+ L1 (sub-cent on L2s)",
    finality: "12s slots; ~13 min finality",
    consensus: "Proof-of-Stake (Gasper)",
    walletSafety: "EVM global state; unverified approvals & revert gas loss",
    monetaryPolicy: "Staking issuance + EIP-1559 base-fee burn",
  },
  {
    id: "sol",
    short: "Solana",
    name: "Solana (SOL)",
    tps: "~65,000 theoretical (~2,000 to 4,000 sustained non-vote)",
    fee: "<$0.01 (priority spikes on hot accounts)",
    finality: "~400 ms slots; ~12s finalized",
    consensus: "PoS + Proof-of-History",
    walletSafety: "BPF programs; simulation can drift before inclusion",
    monetaryPolicy: "Disinflationary staking schedule + 50% fee burn",
  },
  {
    id: "bch",
    short: "BCH / eCash",
    name: "Bitcoin Cash / eCash (BCH/XEC)",
    tps: "~100 to 250 TPS (32 MB / 10 min; adaptive on BCH)",
    fee: "<$0.01",
    finality: "10 min blocks; eCash ~2 to 3s Avalanche finality",
    consensus: "PoW (SHA-256d); eCash adds Avalanche staking",
    walletSafety: "UTXO covenants (BCH CashTokens); no header UTXO tree or cu burn",
    monetaryPolicy: "Fixed 21M cap (4-year halvings)",
  },
  {
    id: "xmr",
    short: "Monero",
    name: "Monero (XMR)",
    tps: "~30 to 100 TPS (dynamic block size)",
    fee: "~$0.01 to $0.05",
    finality: "2 min blocks; ~20 min (10-block lock)",
    consensus: "PoW (RandomX CPU-oriented)",
    walletSafety: "Default privacy (ring sigs / Stealth / Bulletproofs); no smart contracts",
    monetaryPolicy: "Fixed 0.6 XMR/block tail emission",
  },
  {
    id: "xrp",
    short: "XRP Ledger",
    name: "XRP Ledger (XRP)",
    tps: "~1,500 to 3,400 TPS",
    fee: "<$0.001 (fee burned)",
    finality: "~3 to 5s deterministic ledger close",
    consensus: "Federated Unique Node List (UNL)",
    walletSafety: "Built-in payment primitives; limited programmability",
    monetaryPolicy: "100B pre-mined supply; escrow release + fee burn",
  },
  {
    id: "doge",
    short: "Dogecoin",
    name: "Dogecoin (DOGE)",
    tps: "~33 TPS (1 MB / 1 min cap)",
    fee: "~$0.01 to $0.10",
    finality: "1 min blocks; ~10 to 30 min finality",
    consensus: "PoW (Scrypt AuxPoW merged with Litecoin)",
    walletSafety: "Legacy Bitcoin Script; no covenants or native tokens",
    monetaryPolicy: "Fixed 10,000 DOGE/block tail (no difficulty link)",
  },
  {
    id: "ada",
    short: "Cardano",
    name: "Cardano (ADA)",
    tps: "~250 to 1,000 TPS (eUTXO; L2 Hydra higher)",
    fee: "~$0.10 to $0.30",
    finality: "~20s blocks; ~5 to 15 min settlement",
    consensus: "Proof-of-Stake (Ouroboros)",
    walletSafety: "eUTXO (Plutus); deterministic fees, no header UTXO tree",
    monetaryPolicy: "45B cap with decaying staking reserve",
  },
  {
    id: "bnb",
    short: "BNB Chain",
    name: "BNB Chain (BNB)",
    tps: "~2,000 to 5,000 TPS (high gas-limit EVM)",
    fee: "~$0.01 to $0.10",
    finality: "~0.75 to 3s blocks; ~2 to 8s fast finality",
    consensus: "Proof of Staked Authority (small validator set)",
    walletSafety: "EVM; unverified approvals & revert-gas risks",
    monetaryPolicy: "Pre-mined supply with periodic auto-burn",
  },
  {
    id: "trx",
    short: "TRON",
    name: "TRON (TRX)",
    tps: "~2,000 TPS",
    fee: "Bandwidth/Energy staking or ~$0.10 to $2+",
    finality: "3s blocks; ~57s solidity",
    consensus: "Delegated PoS (27 Super Representatives)",
    walletSafety: "TVM (EVM-derived); unverified approvals & energy drains",
    monetaryPolicy: "Block rewards to 27 delegates + energy fee burn",
  },
]

const selectedChainId = ref<string>("btc")
const selectedChain = computed<ChainSpec>(
  () => COMPETITOR_CHAINS.find((c) => c.id === selectedChainId.value) ?? COMPETITOR_CHAINS[0]!,
)

const btcChangesAccordion = computed(() => [
  { id: "btc-1", question: t("whyLotus.whyNotBitcoin.card1.title", { cu: "cu" }) },
  { id: "btc-2", question: "2. Prefix-compressed UTXO state tree (UtxoRoot)" },
  { id: "btc-3", question: "3. Fixing quadratic sighash hashing & malleability (CoreTxId + BLAKE3)" },
  { id: "btc-4", question: "4. Multi-branch MAST covenants, 8,192-bit math & static cu VM" },
  { id: "btc-5", question: t("whyLotus.whyNotBitcoin.card5.title") },
  { id: "btc-6", question: "6. Difficulty-governed monetary policy & fee burning (no halving cliff)" },
  { id: "btc-7", question: "7. Header history tree (history_root) & fee-backed output expiry" },
  { id: "btc-8", question: "8. First-class native tokens & parallel UTXO verification" },
])
</script>

<template>
  <main
    id="content"
    tabindex="-1"
    class="tour-shell"
    @touchstart.passive="onTouchStart"
    @touchend.passive="onTouchEnd"
  >
    <!-- Sticky Progress & Slide Navigation Bar -->
    <nav class="tour-topbar" :aria-label="t('featuresTour.chrome.progressAria')">
      <button
        type="button"
        class="tour-nav-btn tour-nav-btn--back"
        :disabled="currentSlide === 0"
        @click="prevSlide"
      >
        ← {{ t("tourPage.chrome.back") }}
      </button>

      <div class="tour-topbar-center">
        <span class="tour-step-badge">
          {{
            t("tourPage.chrome.stepOf", {
              current: String(currentSlide + 1),
              total: String(SLIDE_IDS.length),
            })
          }}
        </span>
        <div class="tour-dots" role="group" :aria-label="t('featuresTour.chrome.progressAria')">
          <button
            v-for="(sid, idx) in SLIDE_IDS"
            :key="sid"
            type="button"
            class="tour-dot"
            :class="{
              'tour-dot--active': idx === currentSlide,
              'tour-dot--done': idx < currentSlide,
            }"
            :aria-current="idx === currentSlide ? 'step' : undefined"
            :aria-label="t('tourPage.chrome.jumpToStep', { step: String(idx + 1) })"
            @click="goToSlide(idx)"
          >
            {{ idx + 1 }}
          </button>
        </div>
        <button type="button" class="tour-ghost-btn" @click="copySlideLink">
          {{ copiedSlideLink ? t("tourPage.chrome.copied") : t("tourPage.chrome.copySlide") }}
        </button>
      </div>

      <button
        v-if="currentSlide < SLIDE_IDS.length - 1"
        type="button"
        class="tour-nav-btn tour-nav-btn--next"
        @click="nextSlide"
      >
        {{ t("tourPage.chrome.next") }} →
      </button>
      <a
        v-else
        :href="vaseMineUrl"
        target="_blank"
        rel="noopener noreferrer"
        class="tour-nav-btn tour-nav-btn--next"
      >
        {{ t("navigation.mineFree") }} →
      </a>
    </nav>

    <!-- SLIDE 1: What Makes Lotus Different -->
    <section v-if="currentSlide === 0" class="tour-slide">
      <p class="tour-eyebrow">{{ t("featuresTour.s1.eyebrow") }}</p>
      <h1 class="tour-h1">{{ t("whyLotus.promises.heading") }}</h1>
      <p class="tour-lead">
        <strong>{{ t("whyLotus.lead2Strong") }}</strong>{{ t("whyLotus.lead2After") }}
      </p>

      <div class="promise-grid">
        <LotusCard padding="compact" class="promise-card">
          <h3>{{ t("whyLotus.promises.card1.title") }}</h3>
          <p>
            {{ t("whyLotus.promises.card1.bodyBefore") }}<strong>{{ t("whyLotus.promises.card1.bodyStrong") }}</strong>{{ t("whyLotus.promises.card1.bodyAfter") }}
          </p>
        </LotusCard>
        <LotusCard padding="compact" class="promise-card">
          <h3>{{ t("whyLotus.promises.card2.title") }}</h3>
          <p>{{ t("whyLotus.promises.card2.body") }}</p>
        </LotusCard>
        <LotusCard padding="compact" class="promise-card">
          <h3>{{ t("whyLotus.promises.card3.title") }}</h3>
          <p>{{ t("whyLotus.promises.card3.body") }}</p>
        </LotusCard>
        <LotusCard padding="compact" class="promise-card">
          <h3>{{ t("whyLotus.promises.card4.title") }}</h3>
          <p>{{ t("whyLotus.promises.card4.body") }}</p>
        </LotusCard>
        <LotusCard padding="compact" class="promise-card">
          <h3>{{ t("whyLotus.promises.card5.title") }}</h3>
          <p>{{ t("whyLotus.promises.card5.body") }}</p>
        </LotusCard>
        <LotusCard padding="compact" class="promise-card">
          <h3>{{ t("whyLotus.promises.card6.title") }}</h3>
          <p>{{ t("whyLotus.promises.card6.body") }}</p>
        </LotusCard>
      </div>
    </section>

    <!-- SLIDE 2: Safe by Design -->
    <section v-else-if="currentSlide === 1" class="tour-slide">
      <p class="tour-eyebrow">{{ t("featuresTour.s2.eyebrow") }}</p>
      <h1 class="tour-h1">{{ t("featuresTour.s2.title") }}</h1>
      <p class="tour-lead">{{ t("featuresTour.s2.lead") }}</p>

      <div class="compare-wrap">
        <table class="compare-table">
          <thead>
            <tr>
              <th scope="col">{{ t("featuresTour.s2.colQuestion") }}</th>
              <th scope="col">{{ t("featuresTour.s2.colBanks") }}</th>
              <th scope="col">{{ t("featuresTour.s2.colCrypto") }}</th>
              <th scope="col">{{ t("featuresTour.s2.colLotus") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">{{ t("featuresTour.s2.q1") }}</th>
              <td :data-label="t('featuresTour.s2.colBanks')">{{ t("featuresTour.s2.q1Banks") }}</td>
              <td :data-label="t('featuresTour.s2.colCrypto')">{{ t("featuresTour.s2.q1Crypto") }}</td>
              <td :data-label="t('featuresTour.s2.colLotus')">{{ t("featuresTour.s2.q1Lotus") }}</td>
            </tr>
            <tr>
              <th scope="row">{{ t("featuresTour.s2.q2") }}</th>
              <td :data-label="t('featuresTour.s2.colBanks')">{{ t("featuresTour.s2.q2Banks") }}</td>
              <td :data-label="t('featuresTour.s2.colCrypto')">{{ t("featuresTour.s2.q2Crypto") }}</td>
              <td :data-label="t('featuresTour.s2.colLotus')">{{ t("featuresTour.s2.q2Lotus") }}</td>
            </tr>
            <tr>
              <th scope="row">{{ t("featuresTour.s2.q3") }}</th>
              <td :data-label="t('featuresTour.s2.colBanks')">{{ t("featuresTour.s2.q3Banks") }}</td>
              <td :data-label="t('featuresTour.s2.colCrypto')">{{ t("featuresTour.s2.q3Crypto") }}</td>
              <td :data-label="t('featuresTour.s2.colLotus')">{{ t("featuresTour.s2.q3Lotus") }}</td>
            </tr>
            <tr>
              <th scope="row">{{ t("featuresTour.s2.q4") }}</th>
              <td :data-label="t('featuresTour.s2.colBanks')">{{ t("featuresTour.s2.q4Banks") }}</td>
              <td :data-label="t('featuresTour.s2.colCrypto')">{{ t("featuresTour.s2.q4Crypto") }}</td>
              <td :data-label="t('featuresTour.s2.colLotus')">{{ t("whyLotus.skeptic.lotusScale") }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="tour-precedent-box">
        <p>
          <strong>{{ t("whyLotus.builtHere.cost.heading") }}:</strong>
          {{ t("whyLotus.builtHere.cost.body") }}
          <a href="/developers/specs/costs-and-fees/">{{ t("whyLotus.builtHere.cost.link") }} →</a>
        </p>
      </div>
    </section>

    <!-- SLIDE 3: Built for Everyday Speed & Resilience -->
    <section v-else-if="currentSlide === 2" class="tour-slide">
      <p class="tour-eyebrow">{{ t("featuresTour.s3.eyebrow") }}</p>
      <h1 class="tour-h1">{{ t("featuresTour.s3.title") }}</h1>
      <p class="tour-lead">{{ t("featuresTour.s3.lead") }}</p>

      <TabsRoot v-model="speedTab" class="feature-tabs">
        <TabsList class="feature-tabs-list" :aria-label="t('featuresTour.s3.eyebrow')">
          <TabsTrigger value="snap" class="feature-tab">{{ t("featuresTour.s3.tabSnap") }}</TabsTrigger>
          <TabsTrigger value="net" class="feature-tab">{{ t("featuresTour.s3.tabNet") }}</TabsTrigger>
          <TabsTrigger value="expiry" class="feature-tab">{{ t("featuresTour.s3.tabExpiry") }}</TabsTrigger>
        </TabsList>

        <TabsContent value="snap" class="feature-tab-panel">
          <h2>{{ t("whyLotus.builtHere.snap.heading") }}</h2>
          <p>{{ t("whyLotus.builtHere.snap.p1") }}</p>
          <p>{{ t("whyLotus.builtHere.snap.p3") }}</p>
          <blockquote class="built-here-quote">
            <p>{{ t("whyLotus.builtHere.snap.quote") }}</p>
          </blockquote>
          <div class="compare-wrap">
            <table class="compare-table built-here-table">
              <caption>{{ t("whyLotus.builtHere.snap.table.caption") }}</caption>
              <thead>
                <tr>
                  <th scope="col">{{ t("whyLotus.builtHere.snap.table.colPayouts") }}</th>
                  <th scope="col">{{ t("whyLotus.builtHere.snap.table.colHeader") }}</th>
                  <th scope="col">{{ t("whyLotus.builtHere.snap.table.colReward") }}</th>
                  <th scope="col">{{ t("whyLotus.builtHere.snap.table.colTotal") }}</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">{{ t("whyLotus.builtHere.snap.table.rowOne") }}</th>
                  <td :data-label="t('whyLotus.builtHere.snap.table.colHeader')">{{ t("whyLotus.builtHere.snap.table.bytes", { n: 134 }) }}</td>
                  <td :data-label="t('whyLotus.builtHere.snap.table.colReward')">{{ t("whyLotus.builtHere.snap.table.bytes", { n: 107 }) }}</td>
                  <td :data-label="t('whyLotus.builtHere.snap.table.colTotal')">{{ t("whyLotus.builtHere.snap.table.bytes", { n: 241 }) }}</td>
                </tr>
                <tr>
                  <th scope="row">{{ t("whyLotus.builtHere.snap.table.rowFour") }}</th>
                  <td :data-label="t('whyLotus.builtHere.snap.table.colHeader')">{{ t("whyLotus.builtHere.snap.table.bytes", { n: 134 }) }}</td>
                  <td :data-label="t('whyLotus.builtHere.snap.table.colReward')">{{ t("whyLotus.builtHere.snap.table.bytes", { n: 238 }) }}</td>
                  <td :data-label="t('whyLotus.builtHere.snap.table.colTotal')">{{ t("whyLotus.builtHere.snap.table.bytes", { n: 372 }) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p class="built-here-link">
            <a href="/developers/specs/snowstorm/">{{ t("whyLotus.builtHere.snap.link") }} →</a>
          </p>
        </TabsContent>

        <TabsContent value="net" class="feature-tab-panel">
          <h2>{{ t("whyLotus.builtHere.net.heading") }}</h2>
          <p>{{ t("whyLotus.builtHere.net.p1") }}</p>
          <p>{{ t("whyLotus.builtHere.net.p2") }}</p>
          <p>{{ t("whyLotus.builtHere.net.p3") }}</p>
          <p class="built-here-link">
            <a href="/developers/specs/networking/">{{ t("whyLotus.builtHere.net.link") }} →</a>
          </p>
        </TabsContent>

        <TabsContent value="expiry" class="feature-tab-panel">
          <h2>{{ t("whyLotus.builtHere.expiry.heading") }}</h2>
          <p>{{ t("whyLotus.builtHere.expiry.body") }}</p>
          <p>{{ t("whyLotus.builtHere.expiry.why") }}</p>
          <p class="built-here-link">
            <a href="/developers/specs/monetary/#coin-expiry">{{ t("whyLotus.builtHere.expiry.link") }} →</a>
          </p>
        </TabsContent>
      </TabsRoot>
    </section>

    <!-- SLIDE 4: Under the Hood -->
    <section v-else-if="currentSlide === 3" class="tour-slide">
      <p class="tour-eyebrow">{{ t("featuresTour.s4.eyebrow") }}</p>
      <h1 class="tour-h1">{{ t("featuresTour.s4.title") }}</h1>
      <p class="tour-lead">{{ t("featuresTour.s4.lead") }}</p>

      <div class="hood-grid">
        <LotusCard padding="compact" class="hood-card">
          <h3>{{ t("whyLotus.issuance.heading") }}</h3>
          <p>{{ t("whyLotus.issuance.body") }}</p>
          <p class="hood-link">
            <a href="/research/papers/consensus-energy-en.pdf">{{ t("featuresTour.s4.card1Link") }} →</a>
          </p>
        </LotusCard>

        <LotusCard padding="compact" class="hood-card">
          <h3>{{ t("featuresTour.s4.card2Title") }}</h3>
          <p>{{ t("featuresTour.s4.card2Body") }}</p>
          <p class="hood-link">
            <a href="/developers/specs/state/">{{ t("featuresTour.s4.card2Link") }} →</a>
          </p>
        </LotusCard>

        <LotusCard padding="compact" class="hood-card">
          <h3>{{ t("featuresTour.s4.card3Title") }}</h3>
          <p>{{ t("featuresTour.s4.card3Body") }}</p>
          <p class="hood-link">
            <a href="/developers/specs/lotus-language/">{{ t("featuresTour.s4.card3Link") }} →</a>
          </p>
        </LotusCard>

        <LotusCard padding="compact" class="hood-card">
          <h3>{{ t("featuresTour.s4.card4Title") }}</h3>
          <p>{{ t("featuresTour.s4.card4Body") }}</p>
          <p class="hood-link">
            <a href="/developers/specs/mining-pool/">{{ t("featuresTour.s4.card4Link") }} →</a>
          </p>
        </LotusCard>
      </div>

      <div class="tour-precedent-box">
        <p>
          {{ t("whyLotus.builtHere.closing") }}
          <a href="/developers/specs/">{{ t("whyLotus.builtHere.cta") }} →</a>
        </p>
      </div>
    </section>

    <!-- SLIDE 5: Head-to-Head Comparison & Why Not Bitcoin -->
    <section v-else-if="currentSlide === 4" class="tour-slide">
      <p class="tour-eyebrow">{{ t("featuresTour.s5.eyebrow") }}</p>
      <h1 class="tour-h1">{{ t("featuresTour.s5.title") }}</h1>
      <p class="tour-lead">{{ t("featuresTour.s5.lead") }}</p>

      <div class="tour-widget">
        <p class="compare-picker-label">{{ t("featuresTour.s5.comparePrompt") }}</p>
        <div class="chain-picker" role="group" :aria-label="t('featuresTour.s5.comparePrompt')">
          <button
            v-for="chain in COMPETITOR_CHAINS"
            :key="chain.id"
            type="button"
            class="chain-chip"
            :class="{ 'chain-chip--active': selectedChainId === chain.id }"
            @click="selectedChainId = chain.id"
          >
            {{ chain.short }}
          </button>
        </div>

        <div class="h2h-grid">
          <div class="h2h-row">
            <div class="h2h-dim">{{ t("whyLotus.chainMatrix.columns.tps") }}</div>
            <div class="h2h-cell h2h-cell--lotus">
              <span class="h2h-badge">Lotus (XPI)</span>
              <span>~100,000 design load (12M tx / 120s; no fixed cap)</span>
            </div>
            <div class="h2h-cell">
              <span class="h2h-badge h2h-badge--other">{{ selectedChain.name }}</span>
              <span>{{ selectedChain.tps }}</span>
            </div>
          </div>

          <div class="h2h-row">
            <div class="h2h-dim">{{ t("whyLotus.chainMatrix.columns.fee") }}</div>
            <div class="h2h-cell h2h-cell--lotus">
              <span class="h2h-badge">Lotus (XPI)</span>
              <span><i18n-t keypath="whyLotus.chainMatrix.lotusFee" tag="span" scope="global"><template #cu><code>cu</code></template></i18n-t></span>
            </div>
            <div class="h2h-cell">
              <span class="h2h-badge h2h-badge--other">{{ selectedChain.name }}</span>
              <span>{{ selectedChain.fee }}</span>
            </div>
          </div>

          <div class="h2h-row">
            <div class="h2h-dim">{{ t("whyLotus.chainMatrix.columns.finality") }}</div>
            <div class="h2h-cell h2h-cell--lotus">
              <span class="h2h-badge">Lotus (XPI)</span>
              <span>{{ t("whyLotus.chainMatrix.lotusFinality") }}</span>
            </div>
            <div class="h2h-cell">
              <span class="h2h-badge h2h-badge--other">{{ selectedChain.name }}</span>
              <span>{{ selectedChain.finality }}</span>
            </div>
          </div>

          <div class="h2h-row">
            <div class="h2h-dim">{{ t("whyLotus.chainMatrix.columns.consensus") }}</div>
            <div class="h2h-cell h2h-cell--lotus">
              <span class="h2h-badge">Lotus (XPI)</span>
              <span>PoW (BLAKE3) + Snowstorm polling</span>
            </div>
            <div class="h2h-cell">
              <span class="h2h-badge h2h-badge--other">{{ selectedChain.name }}</span>
              <span>{{ selectedChain.consensus }}</span>
            </div>
          </div>

          <div class="h2h-row">
            <div class="h2h-dim">{{ t("whyLotus.chainMatrix.columns.walletSafety") }}</div>
            <div class="h2h-cell h2h-cell--lotus">
              <span class="h2h-badge">Lotus (XPI)</span>
              <span><i18n-t keypath="whyLotus.chainMatrix.lotusWalletSafety" tag="span" scope="global"><template #cu><code>cu</code></template></i18n-t></span>
            </div>
            <div class="h2h-cell">
              <span class="h2h-badge h2h-badge--other">{{ selectedChain.name }}</span>
              <span>{{ selectedChain.walletSafety }}</span>
            </div>
          </div>

          <div class="h2h-row">
            <div class="h2h-dim">{{ t("whyLotus.chainMatrix.columns.monetaryPolicy") }}</div>
            <div class="h2h-cell h2h-cell--lotus">
              <span class="h2h-badge">Lotus (XPI)</span>
              <span>{{ t("whyLotus.chainMatrix.lotusMonetaryPolicy") }}</span>
            </div>
            <div class="h2h-cell">
              <span class="h2h-badge h2h-badge--other">{{ selectedChain.name }}</span>
              <span>{{ selectedChain.monetaryPolicy }}</span>
            </div>
          </div>
        </div>
      </div>

      <div class="btc-deep-dive">
        <h2 class="btc-deep-heading">{{ t("featuresTour.s5.btcChangesHeading") }}</h2>
        <LotusAccordion :items="btcChangesAccordion" type="single">
          <template #btc-1>
            <p>
              <i18n-t keypath="whyLotus.whyNotBitcoin.card1.body" tag="span" scope="global">
                <template #cu><code>cu</code></template>
                <template #tps><strong>{{ t("whyLotus.whyNotBitcoin.card1.tps") }}</strong></template>
              </i18n-t>
            </p>
            <p class="citations">
              <a href="https://arxiv.org/abs/2012.00854" target="_blank" rel="noopener">Roughgarden (2020)</a> ·
              <a href="/developers/specs/snowstorm/#sets-and-epochs">Snowstorm spec</a> ·
              <a href="/developers/specs/costs-and-fees/">Costs &amp; Fees spec</a>
            </p>
          </template>
          <template #btc-2>
            <p>
              Bitcoin block headers commit only to transactions, not to the live set of unspent coins.
              Lotus commits the entire live UTXO set into every 134-byte header via a 16-ary prefix-compressed
              Sparse Merkle / Patricia (Jellyfish) tree, enabling compact stateless coin proofs, faster sync, and safe reverse pruning.
            </p>
            <p class="citations">
              <a href="https://eprint.iacr.org/2016/683" target="_blank" rel="noopener">Dahlberg et al. (2016)</a> ·
              <a href="https://eprint.iacr.org/2019/611" target="_blank" rel="noopener">Dryja, Utreexo (2019)</a> ·
              <a href="/developers/specs/state/">Commitments &amp; State spec</a>
            </p>
          </template>
          <template #btc-3>
            <p>
              Bitcoin’s legacy sighash re-hashed the transaction once per input (O(n²)) and embedded witness signatures in TxIDs.
              Lotus replaces the transaction format from genesis so <code>CoreTxId</code> strips witness bytes,
              <code>SigMessage</code> commits once via BLAKE3 Merkle roots, and BIP-340 Schnorr signatures batch-verify in parallel in O(n).
            </p>
            <p class="citations">
              <a href="https://github.com/bitcoin/bips/blob/master/bip-0143.mediawiki" target="_blank" rel="noopener">BIP 143</a> ·
              <a href="https://github.com/bitcoin/bips/blob/master/bip-0340.mediawiki" target="_blank" rel="noopener">BIP 340</a> ·
              <a href="/developers/specs/serialization/">Encoding &amp; Signatures spec</a>
            </p>
          </template>
          <template #btc-4>
            <p>
              <i18n-t keypath="whyLotus.whyNotBitcoin.card4.body" tag="span" scope="global">
                <template #cu><code>cu</code></template>
                <template #mul><code>MUL</code></template>
                <template #div><code>DIV</code></template>
                <template #mod><code>MOD</code></template>
                <template #sqrt><code>SQRT</code></template>
                <template #log><code>LOG</code></template>
              </i18n-t>
            </p>
            <p class="citations">
              <a href="/developers/specs/scripts/">Lotus VM spec</a> ·
              <a href="/developers/specs/lotus-language/">Lotus Language Reference</a>
            </p>
          </template>
          <template #btc-5>
            <p>{{ t("whyLotus.whyNotBitcoin.card5.body") }}</p>
            <p class="citations">
              <a href="https://arxiv.org/abs/1906.08936" target="_blank" rel="noopener">Snowflake to Avalanche (2019)</a> ·
              <a href="/developers/specs/snowstorm/">Lotus Snowstorm spec</a>
            </p>
          </template>
          <template #btc-6>
            <p>
              <i18n-t keypath="whyLotus.whyNotBitcoin.card6.body" tag="span" scope="global">
                <template #cu><code>cu</code></template>
              </i18n-t>
            </p>
            <p class="citations">
              <a href="https://www.cs.princeton.edu/~arvindn/publications/mining_CCS.pdf" target="_blank" rel="noopener">Carlsten et al. (ACM CCS 2016)</a> ·
              <a href="/research/papers/consensus-energy-en.pdf">Chancellor, Consensus &amp; Energy</a> ·
              <a href="/developers/specs/monetary/">Issuance &amp; Time spec</a>
            </p>
          </template>
          <template #btc-7>
            <p>
              <i18n-t keypath="whyLotus.whyNotBitcoin.card7.body" tag="span" scope="global">
                <template #historyRoot><code>history_root</code></template>
              </i18n-t>
            </p>
            <p class="citations">
              <a href="https://eprint.iacr.org/2019/226" target="_blank" rel="noopener">FlyClient (IEEE S&amp;P 2020)</a> ·
              <a href="/developers/specs/state/#header-history-tree">Header History Tree spec</a>
            </p>
          </template>
          <template #btc-8>
            <p>
              Bitcoin has no consensus-enforced token layer, forcing users onto off-chain indexers.
              Lotus enforces native token balances directly in consensus (<code>TXTOKENBALANCE</code>) alongside XPI
              while verifying independent UTXO transactions in parallel across CPU cores with no global state lock.
            </p>
            <p class="citations">
              <a href="https://cashtokens.org/docs/spec/chip/" target="_blank" rel="noopener">CashTokens (CHIP-2022-02)</a> ·
              <a href="/developers/specs/">Lotus Consensus spec</a>
            </p>
          </template>
        </LotusAccordion>
      </div>
    </section>

    <!-- SLIDE 6: Next Steps / Economic Tour -->
    <section v-else class="tour-slide">
      <p class="tour-eyebrow">{{ t("featuresTour.s6.eyebrow") }}</p>
      <h1 class="tour-h1">{{ t("whyLotus.closingCta.heading") }}</h1>
      <p class="tour-lead">{{ t("featuresTour.s6.lead") }}</p>

      <div class="tour-action-grid">
        <a
          :href="vaseMineUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="tour-action-card tour-action-card--primary"
        >
          <h3>{{ t("whyLotus.closingCta.openVase") }}</h3>
          <p>{{ t("featuresTour.s6.vaseSub") }}</p>
        </a>

        <NuxtLink :to="lp('/tour/')" class="tour-action-card">
          <h3>{{ t("featuresTour.s6.econTourTitle") }}</h3>
          <p>{{ t("featuresTour.s6.econTourSub") }}</p>
        </NuxtLink>

        <NuxtLink :to="lp('/get-started/')" class="tour-action-card">
          <h3>{{ t("whyLotus.closingCta.getStarted") }}</h3>
          <p>{{ t("featuresTour.s6.getStartedSub") }}</p>
        </NuxtLink>

        <a href="/developers/specs/" class="tour-action-card">
          <h3>{{ t("whyLotus.closingCta.readSpecs") }}</h3>
          <p>{{ t("featuresTour.s6.specsSub") }}</p>
        </a>
      </div>

      <div class="tour-deep-link tour-deep-link--split">
        <NuxtLink :to="lp('/vision/')">{{ t("whyLotus.cta.vision") }}</NuxtLink>
        <NuxtLink :to="lp('/history/')">{{ t("whyLotus.cta.history") }}</NuxtLink>
        <NuxtLink :to="lp('/research/')">{{ t("navigation.research") }}</NuxtLink>
        <a href="/why-lotus/why-lotus.pdf">{{ t("featuresTour.s6.downloadPdf") }}</a>
      </div>
    </section>

    <!-- Bottom Slide Navigation Bar -->
    <nav class="tour-bottom-nav" :aria-label="t('featuresTour.chrome.progressAria')">
      <button
        type="button"
        class="tour-nav-btn tour-nav-btn--back"
        :disabled="currentSlide === 0"
        @click="prevSlide"
      >
        ← {{ t("tourPage.chrome.back") }}
      </button>
      <button
        v-if="currentSlide < SLIDE_IDS.length - 1"
        type="button"
        class="tour-nav-btn tour-nav-btn--next"
        @click="nextSlide"
      >
        {{ t("tourPage.chrome.next") }} →
      </button>
      <NuxtLink
        v-else
        :to="lp('/tour/')"
        class="tour-nav-btn tour-nav-btn--next"
      >
        {{ t("navigation.economicTour") }} →
      </NuxtLink>
    </nav>

    <!-- Keyboard / Swipe Hint -->
    <div class="tour-footer-hint">
      <span class="tour-key-hint">{{ t("tourPage.chrome.keyHint") }}</span>
    </div>

    <!-- Further Watching -->
    <section
      id="further-watching"
      class="why-video-section"
      aria-labelledby="why-video-heading"
    >
      <p class="tour-eyebrow">{{ t("whyLotus.video.eyebrow") }}</p>
      <h2 id="why-video-heading" class="why-video-heading">
        {{ t("whyLotus.video.heading") }}
      </h2>
      <p class="why-video-intro">{{ t("whyLotus.video.intro") }}</p>
      <YouTubeEmbed
        video-id="vEU13R5jt1w"
        :title="t('whyLotus.video.title')"
        channel="argusfest"
        thumbnail="/images/videos/vEU13R5jt1w.jpg"
        :play-label="t('video.playLabel', { title: t('whyLotus.video.title') })"
        :watch-external-label="t('video.watchExternal')"
        :privacy-note="t('video.privacyNote')"
      />
    </section>
  </main>
</template>

<style scoped>
.tour-shell {
  width: min(92%, 56rem);
  margin-inline: auto;
  padding-block: 0.9rem clamp(2.5rem, 5vw, 3.5rem);
  display: flex;
  flex-direction: column;
  gap: 1.1rem;
}

.tour-shell:focus,
.tour-shell:focus-visible {
  outline: none;
}

.tour-topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem 0.75rem;
  padding: 0.45rem 0.55rem;
  border-radius: 999px;
  border: 1px solid #dfd5e4;
  background: rgba(255, 255, 255, 0.92);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  box-shadow:
    0 8px 24px rgba(34, 20, 46, 0.08),
    0 1px 3px rgba(34, 20, 46, 0.05);
  position: sticky;
  top: 4.75rem;
  z-index: 30;
}

.tour-topbar-center {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 0.45rem 0.65rem;
}

.tour-step-badge {
  font-size: 0.8rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--purple);
}

.tour-dots {
  display: inline-flex;
  gap: 0.25rem;
}

.tour-dot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 2.75rem;
  min-height: 2.75rem;
  width: 2.75rem;
  height: 2.75rem;
  padding: 0;
  border-radius: 999px;
  border: 1px solid #cfc2d6;
  background: #fff;
  color: #5b4f64;
  font-size: 0.8rem;
  font-weight: 700;
  cursor: pointer;
}

.tour-dot--done {
  background: #f5ebf8;
  border-color: #b78cc7;
  color: var(--purple);
}

.tour-dot--active {
  background: var(--purple);
  border-color: var(--purple);
  color: #fff;
}

.tour-ghost-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 2.75rem;
  min-width: 2.75rem;
  padding: 0.45rem 0.85rem;
  border-radius: 999px;
  border: 1px solid #d7c9de;
  background: #fff;
  color: #42374a;
  font-size: 0.8rem;
  font-weight: 700;
  cursor: pointer;
}

.tour-slide {
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
}

.tour-eyebrow {
  margin: 0;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 0.78rem;
  font-weight: 800;
  color: var(--purple);
}

.tour-h1 {
  margin: 0;
  font-size: clamp(1.65rem, 3.3vw, 2.3rem);
  line-height: 1.1;
  letter-spacing: -0.025em;
}

.tour-h1:lang(hi),
.why-video-heading:lang(hi) {
  letter-spacing: 0;
  line-height: 1.24;
}

.tour-lead {
  margin: 0;
  font-size: clamp(0.98rem, 1.3vw, 1.08rem);
  line-height: 1.52;
  color: #3f3547;
  max-width: 72ch;
}

/* Slide 1: Promises */
.promise-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
  gap: 0.85rem;
  margin-top: 0.25rem;
}

.promise-card h3 {
  font-size: 1.04rem;
  color: var(--purple);
  margin: 0 0 0.4rem;
  line-height: 1.25;
}

.promise-card p {
  margin: 0;
  font-size: 0.92rem;
  line-height: 1.5;
}

/* Slide 2 & 3: Tables */
.compare-wrap {
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
}

.compare-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.9rem;
  line-height: 1.45;
  background: #fff;
  border: 1px solid #e4d7e7;
  border-radius: 0.9rem;
  overflow: hidden;
}

.compare-table th,
.compare-table td {
  text-align: left;
  vertical-align: top;
  padding: 0.7rem 0.8rem;
  border-bottom: 1px solid var(--line);
}

.compare-table thead th {
  font-weight: 800;
  background: #faf6fb;
  border-bottom: 2px solid #d9c5e0;
}

.compare-table thead th:last-child,
.compare-table tbody td:last-child {
  background: #f6edf8;
  font-weight: 600;
}

.compare-table tbody th {
  font-weight: 700;
  min-width: 10rem;
}

.built-here-table caption {
  caption-side: top;
  text-align: left;
  font-size: 0.88rem;
  font-weight: 600;
  padding-bottom: 0.45rem;
  color: #4b3a52;
}

/* Slide 3: Reka UI Tabs */
.feature-tabs {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

.feature-tabs-list {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
}

.feature-tab {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid #d7c9de;
  border-radius: 999px;
  padding: 0.5rem 1rem;
  background: #fff;
  color: #3f3349;
  font: inherit;
  font-size: 0.9rem;
  font-weight: 700;
  cursor: pointer;
  min-height: 2.75rem;
  min-width: 2.75rem;
}

.feature-tab[data-state="active"] {
  background: var(--purple);
  border-color: var(--purple);
  color: #fff;
}

.feature-tab-panel {
  padding: clamp(1rem, 2.2vw, 1.35rem);
  border-radius: 1rem;
  border: 1px solid #dccfe3;
  background: #fbf8fc;
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
}

.feature-tab-panel[hidden],
.feature-tab-panel[data-state="inactive"] {
  display: none;
}

.feature-tab-panel h2 {
  margin: 0;
  font-size: 1.25rem;
  color: var(--purple);
  border: 0;
  padding: 0;
}

.feature-tab-panel p {
  margin: 0;
  font-size: 0.95rem;
  line-height: 1.56;
}

.built-here-quote {
  margin: 0.25rem 0;
  padding: 0.25rem 0 0.25rem 1rem;
  border-left: 3px solid var(--purple);
  font-size: 1.05rem;
  font-weight: 600;
  line-height: 1.45;
  color: #2f1137;
}

.built-here-link {
  font-weight: 700;
  font-size: 0.92rem;
}

/* Slide 4: Under the Hood */
.hood-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.9rem;
}

.hood-card {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}

.hood-card h3 {
  margin: 0;
  font-size: 1.06rem;
  color: var(--purple);
  line-height: 1.28;
}

.hood-card p {
  margin: 0;
  font-size: 0.92rem;
  line-height: 1.52;
}

.hood-link {
  margin-top: auto !important;
  padding-top: 0.35rem;
  font-weight: 700;
  font-size: 0.88rem !important;
}

/* Slide 5: Interactive Head-to-Head Chain Comparator */
.tour-widget {
  padding: clamp(0.95rem, 2vw, 1.25rem);
  border-radius: 1rem;
  border: 1px solid #dccfe3;
  background: #fbf8fc;
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

.compare-picker-label {
  margin: 0;
  font-size: 0.88rem;
  font-weight: 800;
  color: #3f3349;
}

.chain-picker {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}

.chain-chip {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 2.75rem;
  min-width: 2.75rem;
  border: 1px solid #d7c9de;
  border-radius: 999px;
  padding: 0.45rem 0.85rem;
  background: #fff;
  color: #3f3349;
  font: inherit;
  font-size: 0.84rem;
  font-weight: 700;
  cursor: pointer;
}

.chain-chip--active {
  background: var(--purple);
  border-color: var(--purple);
  color: #fff;
}

.h2h-grid {
  display: grid;
  gap: 0.65rem;
}

.h2h-row {
  display: grid;
  grid-template-columns: 9.5rem minmax(0, 1fr) minmax(0, 1fr);
  gap: 0.55rem;
  align-items: stretch;
}

.h2h-dim {
  display: flex;
  align-items: center;
  font-size: 0.82rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: #5b4660;
}

.h2h-cell {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  padding: 0.65rem 0.8rem;
  border-radius: 0.7rem;
  border: 1px solid #e4d7e7;
  background: #fff;
  font-size: 0.88rem;
  line-height: 1.42;
}

.h2h-cell--lotus {
  background: #f5ebf8;
  border-color: #d2b2de;
  font-weight: 600;
}

.h2h-badge {
  font-size: 0.72rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--purple);
}

.h2h-badge--other {
  color: #6b5f75;
}

.btc-deep-dive {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  margin-top: 0.25rem;
}

.btc-deep-heading {
  margin: 0;
  font-size: 1.15rem;
  border: 0;
  padding: 0;
  color: #2f1137;
}

.citations {
  font-size: 0.85rem;
  color: #5b4660;
  margin-top: 0.5rem;
}

/* Slide 6: Action Cards */
.tour-action-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.85rem;
  margin-top: 0.25rem;
}

.tour-action-card {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  padding: 1.1rem 1.2rem;
  border-radius: 1rem;
  border: 1px solid #dccfe3;
  background: #fff;
  text-decoration: none;
  color: inherit;
  transition: transform 0.14s ease, box-shadow 0.14s ease, border-color 0.14s ease;
}

.tour-action-card:hover {
  transform: translateY(-2px);
  border-color: var(--purple);
  box-shadow: 0 10px 24px -12px rgba(107, 0, 128, 0.25);
}

.tour-action-card--primary {
  background: linear-gradient(150deg, #6b0080 0%, #8b1ca1 100%);
  border-color: #6b0080;
  color: #fff;
}

.tour-action-card h3 {
  margin: 0;
  font-size: 1.08rem;
  line-height: 1.25;
}

.tour-action-card p {
  margin: 0;
  font-size: 0.9rem;
  line-height: 1.48;
  opacity: 0.9;
}

/* Shared Tour Chrome */
.tour-precedent-box {
  padding: 0.75rem 1rem;
  border-radius: 0.75rem;
  border-left: 3px solid var(--purple);
  background: #f8f2fa;
}

.tour-precedent-box p {
  margin: 0;
  font-size: 0.88rem;
  line-height: 1.5;
  color: #362940;
}

.tour-precedent-box a {
  font-weight: 700;
  white-space: nowrap;
}

.tour-deep-link {
  margin: 0.25rem 0 0;
  font-size: 0.92rem;
  font-weight: 700;
}

.tour-deep-link--split {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 0.55rem 1.1rem;
}

.tour-bottom-nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding-top: 0.85rem;
  border-top: 1px solid #ece3f0;
}

.tour-footer-hint {
  display: flex;
  justify-content: center;
}

.tour-nav-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.35rem;
  min-height: 2.75rem;
  min-width: 2.75rem;
  padding: 0.48rem 1rem;
  border-radius: 999px;
  font-weight: 700;
  font-size: 0.86rem;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
}

.tour-nav-btn--back {
  border: 1px solid #cfc1d8;
  background: #fff;
  color: #3f3349;
}

.tour-nav-btn--back:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.tour-nav-btn--next {
  border: 1px solid var(--purple);
  background: var(--purple);
  color: #fff;
}

.tour-key-hint {
  font-size: 0.8rem;
  color: #70647a;
}

.why-video-section {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  margin-top: 1.25rem;
  padding-top: 1.5rem;
  border-top: 1px solid #ece3f0;
}

.why-video-heading {
  margin: 0;
  font-size: clamp(1.35rem, 2.5vw, 1.75rem);
  line-height: 1.15;
  letter-spacing: -0.02em;
  color: var(--ink);
}

.why-video-intro {
  margin: 0 0 0.25rem;
  font-size: 0.96rem;
  line-height: 1.55;
  color: #3f3547;
  max-width: 72ch;
}

@media (max-width: 48rem) {
  .tour-topbar {
    border-radius: 1rem;
    padding: 0.45rem 0.6rem;
    gap: 0.4rem 0.55rem;
    background: #ffffff;
  }

  .tour-topbar-center {
    order: 3;
    width: 100%;
    padding-top: 0.3rem;
    gap: 0.35rem 0.5rem;
    border-top: 1px solid #eee6f2;
  }

  .hood-grid,
  .tour-action-grid {
    grid-template-columns: 1fr;
  }

  .h2h-row {
    grid-template-columns: 1fr;
    gap: 0.35rem;
    padding-bottom: 0.55rem;
    border-bottom: 1px solid #e7dbe9;
  }

  .h2h-row:last-child {
    border-bottom: 0;
    padding-bottom: 0;
  }

  .compare-wrap {
    overflow-x: visible;
  }

  .compare-table {
    border: 0;
    background: transparent;
  }

  .compare-table thead {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }

  .compare-table,
  .compare-table tbody {
    display: grid;
    gap: 0.85rem;
  }

  .compare-table tbody tr {
    display: grid;
    border: 1px solid var(--line);
    border-radius: 0.9rem;
    overflow: hidden;
    background: var(--paper);
  }

  .compare-table tbody th {
    display: block;
    min-width: 0;
    padding: 0.8rem 0.95rem;
    background: #faf6fb;
    border-bottom: 1px solid var(--line);
    font-size: 0.98rem;
    color: var(--ink);
  }

  .compare-table tbody td {
    display: block;
    padding: 0.7rem 0.95rem;
    border-bottom: 1px solid var(--line);
  }

  .compare-table tbody td:last-child {
    border-bottom: 0;
  }

  .compare-table tbody td::before {
    content: attr(data-label);
    display: block;
    margin-bottom: 0.18rem;
    font-size: 0.75rem;
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: #5b4660;
  }

  .compare-table tbody td:last-child::before {
    color: var(--purple);
  }
}

@media (max-width: 640px) {
  .tour-key-hint {
    display: none;
  }
}
</style>
