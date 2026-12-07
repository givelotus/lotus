<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'global' })

useHead({
  title: () => t('explorerPage.metaTitle'),
  meta: [{
    name: 'description',
    content: () => t('explorerPage.metaDescription'),
  }],
})
const localReview = useLocalReview()
const config = useRuntimeConfig().public

const localExplorerCommands = `git clone https://github.com/givelotus/lotus.git
cd lotus/explorer && npm ci
npm run build
node server.mjs --port 32181 --api http://127.0.0.1:18331`
</script>

<template>
  <main id="content" tabindex="-1" class="article">
    <p><NuxtLink :to="lp('/developers/')">&larr; {{ t('explorerPage.backToDevelopers') }}</NuxtLink></p>
    <h1>{{ t('explorerPage.heading') }}</h1>
    <p class="lead">
      {{ t('explorerPage.leadBefore') }}
      <code>cu</code>{{ t('explorerPage.leadAfter') }}
    </p>

    <div class="review-links">
      <a class="button" :href="config.publicExplorer || 'https://explorer.lotus.net/'" target="_blank" rel="noopener">{{ t('explorerPage.actions.openPublic') }}</a>
      <a class="button-secondary" href="#run-locally">{{ t('explorerPage.actions.runLocally') }}</a>
      <a v-if="localReview && config.reviewGcpExplorer" class="button-secondary" :href="config.reviewGcpExplorer">{{ t('explorerPage.actions.openGcpRegtest') }}</a>
      <a v-if="localReview && config.reviewExplorer" class="button-secondary" :href="config.reviewExplorer">{{ t('explorerPage.actions.openLocalRegtest') }}</a>
    </div>
    <PrivateTestnetLinks />

    <section class="tx-preview" :aria-label="t('explorerPage.preview.aria')">
      <div class="tx-header">
        <div>
          <p class="tx-eyebrow">{{ t('explorerPage.preview.eyebrow') }}</p>
          <p class="tx-id"><code>1dbb9f9d3616b4eb25a0721fc969618289f6898974e432888ba9dfd9d1e151fc</code></p>
        </div>
        <div class="tx-badges">
          <span class="badge-final">{{ t('explorerPage.preview.badgeFinal') }}</span>
          <span class="badge-meta">{{ t('explorerPage.preview.badgeBlock', { height: 103 }) }}</span>
        </div>
      </div>

      <div class="tx-grid">
        <div class="tx-col">
          <h3>{{ t('explorerPage.preview.inputsHeading', { count: 1 }) }}</h3>
          <div class="tx-row">
            <span class="row-tag">{{ t('explorerPage.preview.utxoSpendTag') }}</span>
            <p class="row-main"><code>a84c…91e2 : 0</code> · <code>1.250000 XPI</code></p>
            <p class="row-detail">
              <strong>{{ t('explorerPage.preview.mastPathLabel') }}</strong> <code>path[0]</code> &rarr; <code>spend(sig)</code>
              {{ t('explorerPage.preview.mastPathDetail') }}
            </p>
          </div>
        </div>

        <div class="tx-col">
          <h3>{{ t('explorerPage.preview.outputsHeading', { count: 2 }) }}</h3>
          <div class="tx-row">
            <span class="row-tag">{{ t('explorerPage.preview.output0Tag') }}</span>
            <p class="row-main"><code>txpi1q…9v4k</code> · <strong>1.000000 XPI</strong></p>
            <p class="row-detail">{{ t('explorerPage.preview.output0Detail') }}</p>
          </div>
          <div class="tx-row">
            <span class="row-tag">{{ t('explorerPage.preview.output1Tag') }}</span>
            <p class="row-main"><code>txpi1q…3m8c</code> · <strong>0.249713 XPI</strong></p>
            <p class="row-detail">{{ t('explorerPage.preview.output1Detail') }}</p>
          </div>
        </div>
      </div>

      <div class="tx-footer">
        <div>
          <span class="foot-label">{{ t('explorerPage.preview.conservationLabel') }}</span>
          <strong>{{ t('explorerPage.preview.conservationValue') }}</strong>
        </div>
        <div>
          <span class="foot-label">{{ t('explorerPage.preview.budgetLabel') }}</span>
          <strong>{{ t('explorerPage.preview.budgetValue') }}</strong>
        </div>
        <div>
          <span class="foot-label">{{ t('explorerPage.preview.settlementLabel') }}</span>
          <strong>{{ t('explorerPage.preview.settlementValue') }}</strong>
        </div>
      </div>
    </section>

    <p>
      {{ t('explorerPage.walkthrough.prompt') }}
      <NuxtLink :to="lp('/learn/payment/')">{{ t('explorerPage.walkthrough.link') }}</NuxtLink>.
    </p>

    <h2>{{ t('explorerPage.exposes.heading') }}</h2>
    <dl class="transaction-fields">
      <div>
        <dt>{{ t('explorerPage.exposes.inputsTerm') }}</dt>
        <dd>{{ t('explorerPage.exposes.inputsDesc') }}</dd>
      </div>
      <div>
        <dt>{{ t('explorerPage.exposes.outputsTerm') }}</dt>
        <dd>{{ t('explorerPage.exposes.outputsDescBefore') }} <code>TokenId</code> {{ t('explorerPage.exposes.outputsDescAfter') }}</dd>
      </div>
      <div>
        <dt>{{ t('explorerPage.exposes.witnessesTermBefore') }} <code>cu</code></dt>
        <dd>{{ t('explorerPage.exposes.witnessesDescBefore') }}<code>cu</code>{{ t('explorerPage.exposes.witnessesDescAfter') }}</dd>
      </div>
    </dl>

    <h2 id="run-locally">{{ t('explorerPage.runLocally.heading') }}</h2>
    <p>
      {{ t('explorerPage.runLocally.p1Before') }} <code>lotusd</code> {{ t('explorerPage.runLocally.p1Mid') }}<NuxtLink :to="lp('/developers/#testnet-api')">{{ t('explorerPage.runLocally.startNodeLink') }}</NuxtLink>).
    </p>
    <pre tabindex="0" :aria-label="t('explorerPage.runLocally.preAria')"><code>{{ localExplorerCommands }}</code></pre>
    <p>
      {{ t('explorerPage.runLocally.p2Before') }}
      <a :href="config.publicExplorer || 'https://explorer.lotus.net/'" target="_blank" rel="noopener">explorer.lotus.net ↗</a>{{ t('explorerPage.runLocally.p2Or') }}
      <a href="https://github.com/givelotus/lotus/tree/main/explorer" target="_blank" rel="noopener">{{ t('explorerPage.runLocally.sourceLink') }} &rarr;</a>
    </p>
  </main>
</template>

<style scoped>
.lead {
  font-size: 1.12rem;
  max-width: 64ch;
}

.review-links {
  display: flex;
  flex-wrap: wrap;
  gap: .75rem;
  margin: 1.2rem 0;
}

.button-secondary {
  display: inline-flex;
  align-items: center;
  border-radius: 2rem;
  border: 1.5px solid var(--purple);
  color: var(--purple);
  background: var(--paper);
  padding: .68rem 1.4rem;
  text-decoration: none;
  font-weight: 650;
}

.tx-preview {
  margin: 1.75rem 0 1.5rem;
  border: 1px solid #decce2;
  border-radius: .85rem;
  background: #faf6fb;
  overflow: hidden;
}

.tx-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: .75rem 1rem;
  padding: 1rem 1.2rem;
  background: #f6edf8;
  border-bottom: 1px solid #e4d7e7;
}

.tx-eyebrow {
  margin: 0 0 .25rem;
  font-size: .78rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: .06em;
  color: var(--purple);
}

.tx-id {
  margin: 0;
  font-size: .88rem;
  word-break: break-all;
}

.tx-badges {
  display: flex;
  flex-wrap: wrap;
  gap: .4rem;
}

.badge-final {
  padding: .22rem .65rem;
  border-radius: 999px;
  background: var(--purple);
  color: #fff;
  font-size: .8rem;
  font-weight: 700;
}

.badge-meta {
  padding: .22rem .65rem;
  border-radius: 999px;
  background: var(--paper);
  border: 1px solid #decce2;
  color: var(--ink);
  font-size: .8rem;
  font-weight: 650;
}

.tx-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 17rem), 1fr));
  gap: 1rem;
  padding: 1.15rem 1.2rem;
}

.tx-col h3 {
  margin: 0 0 .65rem;
  font-size: 1.05rem;
  color: #5b4660;
}

.tx-row {
  padding: .8rem .9rem;
  border: 1px solid #e4d7e7;
  border-radius: .6rem;
  background: var(--paper);
  margin-bottom: .65rem;
}

.tx-row:last-child {
  margin-bottom: 0;
}

.row-tag {
  display: inline-block;
  font-size: .76rem;
  font-weight: 750;
  color: var(--purple);
  text-transform: uppercase;
  letter-spacing: .04em;
}

.row-main {
  margin: .2rem 0 .25rem;
  font-size: .95rem;
}

.row-detail {
  margin: 0;
  font-size: .86rem;
  color: #4f4153;
}

.tx-footer {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr));
  gap: .75rem 1rem;
  padding: .9rem 1.2rem;
  background: var(--paper);
  border-top: 1px solid #e4d7e7;
  font-size: .88rem;
}

.foot-label {
  display: block;
  font-size: .76rem;
  text-transform: uppercase;
  letter-spacing: .04em;
  color: #5b4660;
}

.transaction-fields {
  margin: 1rem 0 2rem;
  border-bottom: 1px solid var(--line);
}

.transaction-fields > div {
  display: grid;
  grid-template-columns: minmax(0, 11rem) minmax(0, 1fr);
  gap: .35rem 1.4rem;
  padding: .85rem 0;
  border-top: 1px solid var(--line);
}

.transaction-fields dt {
  font-weight: 700;
}

.transaction-fields dd {
  margin: 0;
  max-width: 64ch;
}

@media (max-width: 42rem) {
  .transaction-fields > div {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
