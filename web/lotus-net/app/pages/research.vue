<script setup>
import { useI18n } from "vue-i18n"

const { t, n } = useI18n({ useScope: "global" })

const SNOWSTORM_PAPER = '/research/papers/snowstorm-0.3.1.pdf'

// Table 1 of the paper: transactions per second, bytes per committed
// transaction, mean seconds to inclusion.
const SNOWSTORM_RESULTS = [
  [7, 4609, 2.44],
  [25, 3372, 2.81],
  [100, 1833, 3.46],
  [250, 1016, 4.15],
]

useHead({
  title: 'Research',
  meta: [{
    name: 'description',
    content: 'Papers, benchmarks, and protocol architecture behind Lotus: Snowstorm pre-consensus, proof-of-work economics, CashWeb, and the Lotus VM.',
  }],
})

const papers = computed(() => [
  {
    category: t('research.snowstorm.category'),
    title: 'Snowball to Snowstorm (v0.3.1)',
    authors: 'Team Twerp',
    thesisLabel: t('research.adaptivePow.thesisLabel'),
    thesis: t('research.snowstorm.thesis'),
    resultLabel: t('research.adaptivePow.resultLabel'),
    result: t('research.snowstorm.result'),
    primaryHref: SNOWSTORM_PAPER,
    primaryLabel: t('research.snowstorm.readPdf'),
    links: [
      { href: 'https://github.com/givelotus/lotus/blob/main/docs/lotus/snowstorm-core.md', label: t('research.snowstorm.specLink') },
      { href: 'https://beige-worrying-unicorn-969.mypinata.cloud/ipfs/bafybeigsbdid4znwtmoqh55yid2etxkujci33dzqt3ia6bt5vwsnllfqym', label: t('research.snowstorm.earlier') },
      { href: 'https://delvingbitcoin.org/t/snowball-to-snowstorm/3014', label: t('research.snowstorm.thread') },
    ],
  },
  {
    category: 'Consensus Economics',
    title: 'Consensus and Energy',
    authors: 'Shammah Chancellor · February 2026',
    thesis: 'Analyzes the true resource cost of securing decentralized money. Proof-of-work makes security expenditure transparent, whereas staked systems shift competition into opaque infrastructure and MEV.',
    result: 'Shows that validator electricity meters capture only a fraction of real consensus competition across stake-based protocols.',
    primaryHref: '/research/papers/consensus-energy-en.pdf',
    primaryLabel: 'Read PDF (EN)',
    links: [
      { href: 'https://givelotus.github.io/', label: '5-language translations' },
    ],
  },
  {
    id: 'adaptive-pow',
    category: t('research.adaptivePow.category'),
    title: t('research.adaptivePow.title'),
    authors: t('research.adaptivePow.authors'),
    thesisLabel: t('research.adaptivePow.thesisLabel'),
    thesis: t('research.adaptivePow.thesis'),
    resultLabel: t('research.adaptivePow.resultLabel'),
    result: t('research.adaptivePow.result'),
    primaryHref: '/research/papers/adaptive-pow-en.pdf',
    primaryLabel: t('research.adaptivePow.readPdf'),
    links: [
      // Language names are endonyms and stay as written.
      ...[['zh', '简体中文'], ['ar', 'العربية'], ['hi', 'हिन्दी'], ['vi', 'Tiếng Việt']].map(([code, language]) => ({
        href: `/research/papers/adaptive-pow-${code}.pdf`,
        label: t('research.adaptivePow.translation', { language }),
        lang: code,
      })),
      { to: '/economic-rapture/', label: t('research.adaptivePow.infographic') },
    ],
  },
  {
    category: 'Protocol Applications',
    title: 'CashWeb: Economic Spam Deterrence',
    authors: 'Give Lotus · February 2026',
    thesis: 'Applies small, verifiable payment stamps to unsolicited messaging so bulk spam becomes economically prohibitive while legitimate first-contact messages remain inexpensive.',
    result: 'Establishes the stamp-pricing and verification model used by Rapture messaging.',
    primaryHref: '/research/papers/cashweb-en.pdf',
    primaryLabel: 'Read PDF (EN)',
    links: [
      { href: 'https://givelotus.github.io/', label: '5-language translations' },
      { to: '/rapture/#message-stamps', label: 'Message stamps in Rapture' },
    ],
  },
])
</script>

<template>
  <main id="content" tabindex="-1" class="article">
    <h1>Research</h1>
    <p class="lead">
      What does it cost to keep money secure? How do peers reconcile thousands of concurrent
      payments before a block arrives? Explore the papers, benchmarks, and VM architecture behind Lotus.
    </p>

    <h2 id="scaling">Scaling &amp; Snowstorm pre-consensus</h2>
    <p>
      Lotus builds on a decade of UTXO scaling research—from Bitcoin’s
      <a href="https://bips.dev/152/">compact blocks</a> and Shammah Chancellor’s 2018 essay
      <a href="https://www.bitcoinabc.org/2018-09-06-sharding-bitcoin-cash/">Sharding Bitcoin Cash</a>
      to eCash’s <a href="https://e.cash/blog/avalanche-faq">Avalanche polling</a>.
      With <strong>Snowstorm</strong>, peers reconcile candidate transaction sets continuously while
      miners search for the next block, allowing nodes to reuse validated work the instant a block lands.
    </p>

    <h3 id="snowstorm">{{ t('research.snowstorm.heading') }}</h3>
    <div class="table-wrap">
      <table class="bench-table">
        <thead>
          <tr>
            <th scope="col">{{ t('research.snowstorm.colRate') }}</th>
            <th scope="col">{{ t('research.snowstorm.colTraffic') }}</th>
            <th scope="col">{{ t('research.snowstorm.colTime') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="[rate, bytes, seconds] in SNOWSTORM_RESULTS" :key="rate">
            <th scope="row">{{ n(rate) }}</th>
            <td>{{ t('research.snowstorm.bytes', { n: n(bytes) }) }}</td>
            <td>{{ t('research.snowstorm.seconds', { n: n(seconds) }) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <details class="methodology">
      <summary>{{ t('research.snowstorm.summary') }}</summary>
      <p>
        {{ t('research.snowstorm.method') }}
        <a :href="SNOWSTORM_PAPER">{{ t('research.snowstorm.paperLink') }}</a>
      </p>
    </details>

    <h2 id="papers">Published papers &amp; preprints</h2>
    <p>
      The February 2026 preprints are published in five languages on
      <a href="https://givelotus.github.io/">givelotus.github.io</a>.
    </p>
    <div class="paper-grid" id="money">
      <article v-for="paper in papers" :key="paper.primaryHref" class="paper-card" :id="paper.category === 'Protocol Applications' ? 'applications' : paper.id">
        <p class="paper-cat">{{ paper.category }}</p>
        <h3>{{ paper.title }}</h3>
        <p class="paper-authors">{{ paper.authors }}</p>
        <p><strong>{{ paper.thesisLabel ?? 'Core thesis:' }}</strong> {{ paper.thesis }}</p>
        <p><strong>{{ paper.resultLabel ?? 'Key result:' }}</strong> {{ paper.result }}</p>
        <div class="paper-actions">
          <a class="button-secondary" :href="paper.primaryHref">{{ paper.primaryLabel }}</a>
          <template v-for="link in paper.links" :key="link.label">
            <NuxtLink v-if="link.to" :to="link.to">{{ link.label }}</NuxtLink>
            <a v-else :href="link.href" :hreflang="link.lang">{{ link.label }}</a>
          </template>
        </div>
      </article>
    </div>

    <section class="arch-card" id="vm-architecture" aria-labelledby="vm-arch-heading">
      <p class="paper-cat">Protocol Architecture</p>
      <h2 id="vm-arch-heading">Lotus VM &amp; Language Architecture</h2>
      <p>
        Lotus pairs a deterministic UTXO virtual machine with a statically
        typed contract language (<strong>edition &quot;2026.2&quot;</strong>). Coins commit to up to
        16 independent MAST spending branches, validity is monotone so mempool validation scales in
        parallel with Snowstorm, nominal 32-byte hash types prevent domain mix-ups at zero runtime
        cost, and bounded loops yield exact worst-case <code>cu</code> costs at compile time.
      </p>
      <div class="arch-actions">
        <a class="button" href="/developers/specs/scripts/">Read Lotus VM Spec</a>
        <a class="button-secondary" href="/developers/specs/lotus-language/">Read Lotus Language Reference</a>
      </div>
    </section>
  </main>
</template>

<style scoped>
.lead {
  font-size: 1.12rem;
  max-width: 64ch;
}

.table-wrap {
  overflow-x: auto;
  margin: 1rem 0 .75rem;
  border: 1px solid #e4d7e7;
  border-radius: .75rem;
}

.bench-table {
  width: 100%;
  border-collapse: collapse;
  font-size: .94rem;
  background: var(--paper);
}

.bench-table th,
.bench-table td {
  text-align: left;
  padding: .75rem .9rem;
  border-bottom: 1px solid #ece3ee;
  vertical-align: top;
}

.bench-table thead th {
  background: #f6edf8;
  font-weight: 800;
  border-bottom: 1px solid #decce2;
}

.bench-table tbody tr:last-child th,
.bench-table tbody tr:last-child td {
  border-bottom: 0;
}

.bench-table tbody th {
  font-weight: 700;
}

.methodology {
  margin: .5rem 0 2rem;
  padding: .75rem 1rem;
  border: 1px solid var(--line);
  border-radius: .65rem;
  background: #faf6fb;
  font-size: .92rem;
}

.methodology summary {
  cursor: pointer;
  font-weight: 700;
  color: #4f4153;
}

.methodology p {
  margin: .65rem 0 0;
}

.paper-grid {
  display: grid;
  gap: 1.1rem;
  margin: 1.25rem 0 2.4rem;
}

.paper-card {
  padding: 1.25rem 1.35rem;
  border: 1px solid #e4d7e7;
  border-radius: .8rem;
  background: var(--paper);
}

.paper-cat {
  margin: 0 0 .3rem;
  font-size: .8rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: .05em;
  color: var(--purple);
}

.paper-card h3 {
  margin: 0 0 .25rem;
  font-size: 1.45rem;
}

.paper-authors {
  margin: 0 0 .85rem;
  font-size: .9rem;
  color: #5b4660;
}

.paper-card p {
  margin: .45rem 0;
}

.paper-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: .65rem 1.1rem;
  margin-top: 1rem;
  font-weight: 650;
}

.button-secondary {
  display: inline-flex;
  align-items: center;
  border-radius: 2rem;
  border: 1.5px solid var(--purple);
  color: var(--purple);
  background: var(--paper);
  padding: .5rem 1.15rem;
  text-decoration: none;
  font-weight: 650;
}

.button-secondary:hover {
  background: #f6edf8;
}

.arch-card {
  margin-top: 2.5rem;
  padding: 1.5rem 1.6rem;
  border: 1px solid #d6b8dc;
  border-left: 4px solid var(--purple);
  border-radius: .85rem;
  background: #f6edf8;
}

.arch-card h2 {
  border-top: 0;
  padding-top: 0;
  margin: 0 0 .65rem;
  font-size: clamp(1.55rem, 2.6vw, 2.1rem);
}

.arch-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: .8rem 1rem;
  margin-top: 1.2rem;
}
</style>
