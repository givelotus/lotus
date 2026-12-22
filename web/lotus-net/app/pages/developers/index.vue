<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'
import developerSections from '../../data/developer-sections.json'
import catalog from '../../data/tooling.json'
import releaseData from '../../data/releases.json'

const { t } = useI18n({ useScope: 'global' })
const route = useRoute()
const canonicalUrl = computed(() => {
  const path = route.path.endsWith('/') ? route.path : `${route.path}/`
  return `https://lotus.net${path}`
})
const fullPageTitle = computed(() => `${t('developersPage.metaTitle')} · Lotus`)
const metaDescription = computed(() => t('developersPage.metaDescription'))

useHead({
  title: () => t('developersPage.metaTitle'),
  meta: [{
    name: 'description',
    content: metaDescription,
  }],
  link: [{ rel: 'stylesheet', href: '/developer-sections.css' }],
})
useSeoMeta({
  ogTitle: fullPageTitle,
  ogDescription: metaDescription,
  ogUrl: canonicalUrl,
  twitterTitle: fullPageTitle,
  twitterDescription: metaDescription,
})

// The node release the quick start names: the one the Downloads page lists.
const nodeReleaseTag = releaseData.products.node.tag

const config = useRuntimeConfig().public
const integratedReview = config.integratedReview
const specs = '/developers/specs/'

const sectionKeyByHref = {
  '/developers/': 'developersPage.sections.overview',
  '/developers/specs/': 'developersPage.sections.spec',
  '/developers/docs/': 'developersPage.sections.search',
}
const localizedSections = computed(() =>
  developerSections.map((section) => ({
    ...section,
    label: sectionKeyByHref[section.href] ? t(sectionKeyByHref[section.href]) : section.label,
  })),
)

const toolNoteKeyByName = {
  'Lotus Compiler': 'developersPage.tools.items.lotusCompiler',
  Chronik: 'developersPage.tools.items.chronik',
  Rust: 'developersPage.tools.items.rust',
  TypeScript: 'developersPage.tools.items.typescript',
  Dart: 'developersPage.tools.items.dart',
}
const localizedTools = computed(() =>
  catalog.records.map((tool) => ({
    ...tool,
    note: toolNoteKeyByName[tool.name] ? t(toolNoteKeyByName[tool.name]) : tool.note,
  })),
)

const chapters = computed(() => [
  ['/developers/specs/', t('developersPage.specs.chapters.consensus')],
  ['/developers/specs/scripts/', t('developersPage.specs.chapters.lotusVm')],
  ['/developers/specs/lotus-language/', t('developersPage.specs.chapters.lotusLanguage')],
  ['/developers/specs/scripts/#opcode-tables', t('developersPage.specs.chapters.vmSemantics')],
  ['/developers/specs/script-abi/', t('developersPage.specs.chapters.scriptAbi')],
  ['/developers/specs/addresses/', t('developersPage.specs.chapters.addresses')],
  ['/developers/specs/psbt/', t('developersPage.specs.chapters.psbt')],
  ['/developers/specs/browser-connect/', t('developersPage.specs.chapters.browserConnect')],
  ['/developers/specs/message-signing/', t('developersPage.specs.chapters.messageSigning')],
])

const sampleContract = `pragma edition "2026.3";

/// @interface lotus/interface/inline-stateful-transfer-rules/1
interface InlineStatefulTransferRules {
    function transfer(state inline);
}

state inline TokenState { unlock_height: Int }

contract TokenRules implements InlineStatefulTransferRules {
    function transfer(unlock_height: Int) {
        require(check_lock(1, unlock_height));
        require(TokenState.verify(unlock_height));
        for output in tx.outputs {
            if output.token_id == this.coin.token_id {
                require(output.requires_branch(this.root));
                require(!output.exclusive_branch(this.root));
                require(TokenState.matches(output, unlock_height));
            }
        }
    }
}

token StatefulToken<issuer: PublicKey> {
    function issue(amount: Amount, unlock_height: Int, sig: Signature) {
        require(checksig(sig, issuer));
        minted = 0;
        for output in tx.outputs {
            if output.token_id == this.root {
                minted += output.value;
                require(output.requires_branch(contract_root(TokenRules)));
                require(!output.exclusive_branch(contract_root(TokenRules)));
                require(TokenState.matches(output, unlock_height));
            }
        }
        require(minted == amount);
    }
}`

const stack = computed(() => [
  {
    key: 'compiler',
    title: t('developersPage.stack.compiler.title'),
    meta: t('developersPage.stack.compiler.meta', { version: COMPILER_VERSION_TAG }),
    body: t('developersPage.stack.compiler.body'),
    href: '/developers/specs/lotus-language/',
    linkLabel: t('developersPage.stack.compiler.linkLabel'),
  },
  {
    key: 'vm',
    title: t('developersPage.stack.vm.title'),
    meta: t('developersPage.stack.vm.meta'),
    body: t('developersPage.stack.vm.body'),
    href: '/developers/specs/scripts/',
    linkLabel: t('developersPage.stack.vm.linkLabel'),
  },
  {
    key: 'chronik',
    title: t('developersPage.stack.chronik.title'),
    meta: t('developersPage.stack.chronik.meta'),
    body: t('developersPage.stack.chronik.body'),
    href: '#testnet-api',
    linkLabel: t('developersPage.stack.chronik.linkLabel'),
  },
  {
    key: 'walletConnect',
    title: t('developersPage.stack.walletConnect.title'),
    meta: t('developersPage.stack.walletConnect.meta'),
    body: t('developersPage.stack.walletConnect.body'),
    href: '/developers/specs/browser-connect/',
    linkLabel: t('developersPage.stack.walletConnect.linkLabel'),
  },
  {
    key: 'sdks',
    title: t('developersPage.stack.sdks.title'),
    meta: t('developersPage.stack.sdks.meta'),
    body: t('developersPage.stack.sdks.body'),
    href: '#tools',
    linkLabel: t('developersPage.stack.sdks.linkLabel'),
  },
])
</script>

<template>
  <main id="content" tabindex="-1" class="article dev-page">
    <h1>{{ t('developersPage.heading') }}</h1>
    <nav class="developer-sections" :aria-label="t('developersPage.sectionsAria')">
      <a v-for="section in localizedSections" :key="section.href" :href="lp(section.href)"
        :aria-current="section.href === '/developers/' ? 'page' : undefined">{{ section.label }}</a>
    </nav>

    <p class="lead">
      {{ t('developersPage.leadBefore') }} <code>cu</code> {{ t('developersPage.leadAfter') }}
    </p>

    <div class="hero-actions">
      <NuxtLink class="button" :to="lp('/developers/playground/')">{{ t('developersPage.hero.playground') }}</NuxtLink>
      <a class="button-secondary" :href="specs">{{ t('developersPage.sections.spec') }}</a>
      <a class="button-secondary" :href="specs + 'lotus-language/'">{{ t('developersPage.hero.languageRef') }}</a>
    </div>

    <section class="code-showcase" :aria-label="t('developersPage.showcase.aria')">
      <div class="code-header">
        <span class="code-title">stateful-token.lotus</span>
        <span class="code-badges">
          <span>{{ t('developersPage.showcase.badgeEdition') }}</span>
          <span>{{ t('developersPage.showcase.badgeState') }}</span>
          <span>{{ t('developersPage.showcase.badgeStaticCu') }}</span>
        </span>
      </div>
      <pre tabindex="0" :aria-label="t('developersPage.showcase.preAria')"><code>{{ sampleContract }}</code></pre>
      <p class="code-caption">
        {{ t('developersPage.showcase.caption') }}
      </p>
    </section>

    <h2 id="quickstart">{{ t('developersPage.quickstart.heading') }}</h2>
    <p>{{ t('developersPage.quickstart.introBefore') }} <code>cu</code> {{ t('developersPage.quickstart.introAfter') }}</p>

    <h3>{{ t('developersPage.quickstart.step1.headingBefore') }} (<code>@givelotus/compiler</code> {{ COMPILER_VERSION_TAG }})</h3>
    <p>
      {{ t('developersPage.quickstart.step1.p1') }} <a href="https://www.npmjs.com/package/@givelotus/compiler" target="_blank" rel="noopener noreferrer"><code>@givelotus/compiler</code></a>
      (<code>{{ COMPILER_VERSION_TAG }}</code>) {{ t('developersPage.quickstart.step1.p2') }} <code>npx</code>{{ t('developersPage.quickstart.step1.p3') }}
      <code>lotus-contract-compile</code>{{ t('developersPage.quickstart.step1.p4') }} <code>lotus-token</code> {{ t('developersPage.quickstart.step1.p5') }} <code>lotus-token init</code>{{ t('developersPage.quickstart.step1.p6') }}
      <code>std@0.2.0</code> {{ t('developersPage.quickstart.step1.p7') }}
      <a href="https://github.com/givelotus/lotus/blob/main/tools/lotus-compiler/examples/gallery/README.md" target="_blank" rel="noopener noreferrer">{{ t('developersPage.quickstart.step1.galleryLink') }}</a>
      {{ t('developersPage.quickstart.step1.p8') }} <NuxtLink :to="lp('/downloads/#compiler')">{{ t('developersPage.quickstart.step1.downloadsLink') }}</NuxtLink>.
    </p>
    <pre tabindex="0" :aria-label="t('developersPage.quickstart.step1.preAria')"><code>npm install -g @givelotus/compiler
lotus-contract-compile --explain W0701
lotus-token init --name "My Token" --symbol MYT --decimals 2 --issuer "Example" --out my-token.json

# Or run without a global install:
npx -p @givelotus/compiler lotus-contract-compile --explain W0701</code></pre>

    <h3>{{ t('developersPage.quickstart.step2.headingBefore') }} <code>cu</code> {{ t('developersPage.quickstart.step2.headingAfter') }}</h3>
    <p>
      {{ t('developersPage.quickstart.step2.p1') }}
      <code>staticInvocationCu</code> {{ t('developersPage.quickstart.step2.p2') }} <code>std/</code> {{ t('developersPage.quickstart.step2.p3') }}
    </p>
    <pre tabindex="0" :aria-label="t('developersPage.quickstart.step2.preAria')"><code>git clone https://github.com/givelotus/lotus.git
cd lotus/tools/lotus-compiler
npm ci &amp;&amp; npm test
ls std/</code></pre>

    <h3 id="testnet-api" tabindex="-1">{{ t('developersPage.quickstart.step3.heading') }}</h3>
    <p>
      {{ t('developersPage.quickstart.step3.p1') }} <code>{{ nodeReleaseTag }}</code>
      {{ t('developersPage.quickstart.step3.p2') }}<NuxtLink :to="lp('/downloads/')">{{ t('developersPage.quickstart.step3.downloadVerifyLink') }}</NuxtLink>{{ t('developersPage.quickstart.step3.p3') }}
    </p>
    <pre tabindex="0" :aria-label="t('developersPage.quickstart.step3.preAria1')"><code>mkdir -p api-testnet-data
./bin/lotusd -testnet -datadir="$PWD/api-testnet-data" \
  -rpcbind=127.0.0.1 -rpcallowip=127.0.0.1 \
  -chronik=1 -chronikbind=127.0.0.1:18331 -chronikpubliconrpcport=0</code></pre>
    <p>{{ t('developersPage.quickstart.step3.secondTerminal') }}</p>
    <pre tabindex="0" :aria-label="t('developersPage.quickstart.step3.preAria2')"><code>./bin/lotus-cli -testnet -datadir="$PWD/api-testnet-data" getblockchaininfo
./bin/lotus-cli -testnet -datadir="$PWD/api-testnet-data" getblockhash 0
curl -fsS http://127.0.0.1:18331/blockchain-info -o chain-tip.pb
curl -fsS http://127.0.0.1:18331/block/0 -o genesis.pb</code></pre>
    <p class="note">
      {{ t('developersPage.quickstart.step3.noteBefore') }}<code>chain: test</code>{{ t('developersPage.quickstart.step3.noteMid') }}
      <NuxtLink :to="lp('/downloads/')">{{ t('developersPage.quickstart.step3.peeringLink') }}</NuxtLink>.
    </p>

    <h2 id="stack">{{ t('developersPage.stack.heading') }}</h2>
    <div class="stack-grid">
      <article v-for="item in stack" :key="item.key" class="stack-card">
        <p class="stack-meta">{{ item.meta }}</p>
        <h3>{{ item.title }}</h3>
        <p>{{ item.body }}</p>
        <p class="stack-link">
          <a :href="item.href">{{ item.linkLabel }} &rarr;</a>
        </p>
      </article>
    </div>

    <h2 id="wallet-connection">{{ t('developersPage.walletConnection.heading') }}</h2>
    <p>
      {{ t('developersPage.walletConnection.p1Before') }} <a :href="specs + 'browser-connect/'">{{ t('developersPage.walletConnection.specLink') }}</a> {{ t('developersPage.walletConnection.p1Mid') }}
      <code>browser-connect/1</code>{{ t('developersPage.walletConnection.p1After') }}
    </p>
    <p>
      {{ t('developersPage.walletConnection.p2Before') }} <NuxtLink :to="lp('/wallets/#vase')">{{ t('developersPage.walletConnection.vaseWeb') }}</NuxtLink>.
    </p>

    <h2 id="tools">{{ t('developersPage.tools.heading') }}</h2>
    <p>{{ t('developersPage.tools.introBefore') }} <a href="/developers/tooling-v1.json">{{ t('developersPage.tools.directoryLink') }}</a>.</p>
    <div class="tool-list">
      <section v-for="tool in localizedTools" :key="tool.name" class="tool-item">
        <div class="tool-head">
          <h3>{{ tool.name }}</h3>
          <a class="rev-pill" :href="tool.source">{{ t('developersPage.tools.sourceAt', { rev: tool.revision.slice(0, 8) }) }}</a>
        </div>
        <p>{{ tool.note }}</p>
      </section>
    </div>

    <h2 id="specifications">{{ t('developersPage.specs.heading') }}</h2>
    <ul class="spec-grid">
      <li v-for="[href, label] in chapters" :key="href">
        <a :href="href">{{ label }}</a>
      </li>
    </ul>
    <p>
      {{ t('developersPage.specs.conformanceLabel') }}
      <a :href="specs + 'addresses/#test-vectors'">{{ t('developersPage.specs.addressVectors') }}</a> ·
      <a href="/developers/docs/opcodes/">{{ t('developersPage.specs.opcodeIndex') }}</a> ·
      <a :href="specs + 'vectors/index.json'">{{ t('developersPage.specs.vectorDirectory') }}</a>.
    </p>

    <section v-if="integratedReview" class="review-box">
      <h2>{{ t('developersPage.review.heading') }}</h2>
      <p>
        {{ t('developersPage.review.p1') }} <a href="/review/network-profiles/v1.json">{{ t('developersPage.review.registryLink') }}</a> {{ t('developersPage.review.p2') }}
        <a href="/review/network-profiles/v1-vectors.json">{{ t('developersPage.review.vectorsLink') }}</a> {{ t('developersPage.review.p3') }}
      </p>
    </section>

    <section class="explore-strip">
      <div>
        <h2>{{ t('developersPage.explore.heading') }}</h2>
        <p>
          {{ t('developersPage.explore.p1') }} <a href="https://explorer.lotus.net/" target="_blank" rel="noopener noreferrer">{{ t('developersPage.explore.explorerLink') }}</a>{{ t('developersPage.explore.p2') }}
          <NuxtLink :to="lp('/developers/exchanges/')">{{ t('developersPage.explore.exchangesLink') }}</NuxtLink>{{ t('developersPage.explore.p3') }}
          <NuxtLink :to="lp('/downloads/')">{{ t('developersPage.explore.downloadsLink') }}</NuxtLink>.
        </p>
      </div>
      <p class="source-rev">{{ t('developersPage.explore.sourceRev') }} <code>8d4359de</code>.</p>
    </section>
  </main>
</template>

<style scoped>
.lead {
  font-size: 1.15rem;
  line-height: 1.55;
  max-width: 62ch;
}

.hero-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: .85rem 1.2rem;
  margin: 1.4rem 0 1.8rem;
}

.button-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: 2.75rem;
  min-inline-size: 2.75rem;
  border-radius: 2rem;
  border: 1.5px solid var(--purple);
  color: var(--purple);
  background: var(--paper);
  padding: .68rem 1.4rem;
  text-decoration: none;
  font-weight: 650;
}

.developer-sections a {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: 2.75rem;
  min-inline-size: 2.75rem;
}

.button-secondary:hover {
  background: #f6edf8;
}

.text-link {
  font-weight: 650;
}

.code-showcase {
  margin: 1.5rem 0 2.4rem;
  border: 1px solid #e4d7e7;
  border-radius: .75rem;
  background: #faf6fb;
  overflow: hidden;
}

.code-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: .5rem 1rem;
  padding: .65rem 1rem;
  background: #f6edf8;
  border-bottom: 1px solid #e4d7e7;
  font-size: .9rem;
}

.code-title {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-weight: 700;
  color: var(--ink);
}

.code-badges {
  display: flex;
  flex-wrap: wrap;
  gap: .4rem;
}

.code-badges span {
  padding: .15rem .55rem;
  border-radius: 999px;
  background: var(--paper);
  border: 1px solid #decce2;
  color: var(--purple);
  font-size: .8rem;
  font-weight: 650;
}

.code-showcase pre {
  margin: 0;
  max-width: 100%;
  border-left: 0;
  border-radius: 0;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  background: #221c25;
  color: #f8f2fa;
  padding: 1.15rem 1.25rem;
  font-size: .92rem;
  line-height: 1.5;
}

.code-caption {
  margin: 0;
  padding: .75rem 1rem;
  font-size: .92rem;
  max-width: none;
  color: #463a49;
}

.note {
  font-size: .95rem;
  color: #463a49;
}

.stack-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 14.5rem), 1fr));
  gap: 1rem;
  margin: 1.25rem 0 2rem;
}

.stack-card {
  display: flex;
  flex-direction: column;
  padding: 1.15rem 1.2rem;
  border: 1px solid #e4d7e7;
  border-radius: .75rem;
  background: #faf6fb;
}

.stack-meta {
  margin: 0 0 .35rem;
  font-size: .82rem;
  font-weight: 700;
  color: var(--purple);
  letter-spacing: .01em;
}

.stack-card h3 {
  margin: 0 0 .5rem;
  font-size: 1.25rem;
  line-height: 1.2;
}

.stack-card p {
  margin: 0 0 .75rem;
  font-size: .95rem;
}

.stack-link {
  margin-top: auto !important;
  margin-bottom: 0 !important;
  font-weight: 650;
}

.tool-list {
  display: grid;
  gap: .85rem;
  margin: 1.25rem 0 2rem;
}

.tool-item {
  padding: 1rem 1.15rem;
  border: 1px solid var(--line);
  border-radius: .65rem;
  background: var(--paper);
}

.tool-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: .4rem 1rem;
  margin-bottom: .35rem;
}

.tool-head h3 {
  margin: 0;
  font-size: 1.25rem;
}

.rev-pill {
  display: inline-flex;
  align-items: center;
  min-block-size: 2.75rem;
  min-inline-size: 2.75rem;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: .84rem;
  font-weight: 600;
}

.tool-item p {
  margin: 0;
  font-size: .96rem;
}

.spec-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
  gap: .4rem 1.4rem;
  padding-left: 1.2rem;
  margin: 1rem 0 1.25rem;
}

.review-box {
  margin-top: 2rem;
  padding: 1.1rem 1.25rem;
  border: 1px solid #decce2;
  border-radius: .75rem;
  background: #f6edf8;
}

.review-box h2 {
  border-top: 0;
  padding-top: 0;
  margin-top: 0;
  font-size: 1.5rem;
}

.explore-strip {
  margin-top: 2.5rem;
  padding-top: 1.5rem;
  border-top: 1px solid var(--line);
}

.explore-strip h2 {
  border-top: 0;
  padding-top: 0;
  margin-top: 0;
}

.source-rev {
  margin-top: 1.25rem;
  font-size: .88rem;
  color: #5b4660;
}
</style>
