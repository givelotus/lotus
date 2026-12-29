<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'global' })

useHead({
  title: () => t('exchangesPage.metaTitle'),
  meta: [{
    name: 'description',
    content: () => t('exchangesPage.metaDescription'),
  }],
})

const networkPins = computed(() => [
  {
    key: 'addressPrefix',
    param: t('exchangesPage.parameters.pins.addressPrefix.param'),
    value: 'xpi / txpi',
    note: t('exchangesPage.parameters.pins.addressPrefix.note'),
  },
  {
    key: 'genesis',
    param: t('exchangesPage.parameters.pins.genesis.param'),
    value: '00000000000079514549e150a0954d6345c16f71b8ce6989332eec5e3601d324',
    note: t('exchangesPage.parameters.pins.genesis.note'),
  },
  {
    key: 'baseUnit',
    param: t('exchangesPage.parameters.pins.baseUnit.param'),
    value: t('exchangesPage.parameters.pins.baseUnit.value'),
    note: t('exchangesPage.parameters.pins.baseUnit.note'),
  },
  {
    key: 'assetSeparation',
    param: t('exchangesPage.parameters.pins.assetSeparation.param'),
    value: t('exchangesPage.parameters.pins.assetSeparation.value'),
    note: t('exchangesPage.parameters.pins.assetSeparation.note'),
  },
  {
    key: 'indexerApi',
    param: t('exchangesPage.parameters.pins.indexerApi.param'),
    value: t('exchangesPage.parameters.pins.indexerApi.value'),
    note: t('exchangesPage.parameters.pins.indexerApi.note'),
  },
  {
    key: 'feeModel',
    param: t('exchangesPage.parameters.pins.feeModel.param'),
    value: t('exchangesPage.parameters.pins.feeModel.value'),
    note: t('exchangesPage.parameters.pins.feeModel.note'),
  },
  {
    key: 'legacyIsolation',
    param: t('exchangesPage.parameters.pins.legacyIsolation.param'),
    value: t('exchangesPage.parameters.pins.legacyIsolation.value'),
    note: t('exchangesPage.parameters.pins.legacyIsolation.note'),
  },
])
</script>

<template>
  <main id="content" tabindex="-1" class="article">
    <p><NuxtLink :to="lp('/developers/')">&larr; {{ t('exchangesPage.backToDevelopers') }}</NuxtLink></p>
    <h1>{{ t('exchangesPage.heading') }}</h1>
    <p class="lead">
      {{ t('exchangesPage.leadBefore') }} <code>lotusd</code> {{ t('exchangesPage.leadAfter') }}
    </p>

    <h2 id="parameters">{{ t('exchangesPage.parameters.heading') }}</h2>
    <p>
      {{ t('exchangesPage.parameters.introBefore') }}
      <code>ChainID</code> {{ t('exchangesPage.parameters.introAfter') }}
    </p>
    <div class="table-scroll">
      <table class="pins-table">
        <thead>
          <tr>
            <th scope="col">{{ t('exchangesPage.parameters.colParam') }}</th>
            <th scope="col">{{ t('exchangesPage.parameters.colSpec') }}</th>
            <th scope="col">{{ t('exchangesPage.parameters.colRequirement') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in networkPins" :key="row.key">
            <th scope="row">{{ row.param }}</th>
            <td><code>{{ row.value }}</code></td>
            <td>{{ row.note }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <h2 id="flow">{{ t('exchangesPage.flow.heading') }}</h2>
    <ol class="flow-steps">
      <li>
        <strong>{{ t('exchangesPage.flow.step1.title') }}</strong>
        <p>
          {{ t('exchangesPage.flow.step1.p1') }} <code>lotusd</code> {{ t('exchangesPage.flow.step1.p2') }} <code>ChainID</code>{{ t('exchangesPage.flow.step1.p3') }}
        </p>
      </li>
      <li>
        <strong>{{ t('exchangesPage.flow.step2.title') }}</strong>
        <p>
          {{ t('exchangesPage.flow.step2.p1') }} <code>(txid, output_index)</code> {{ t('exchangesPage.flow.step2.p2') }} <code>TokenId</code>{{ t('exchangesPage.flow.step2.p3') }}
        </p>
      </li>
      <li>
        <strong>{{ t('exchangesPage.flow.step3.title') }}</strong>
        <p>
          {{ t('exchangesPage.flow.step3.p1') }} <code>lotusd</code> {{ t('exchangesPage.flow.step3.p2') }}
        </p>
      </li>
      <li>
        <strong>{{ t('exchangesPage.flow.step4.title') }}</strong>
        <p>
          {{ t('exchangesPage.flow.step4.p1') }} <code>cu</code> {{ t('exchangesPage.flow.step4.p2') }} <code>txid</code>{{ t('exchangesPage.flow.step4.p3') }}
        </p>
      </li>
    </ol>

    <section class="callout">
      <h3>{{ t('exchangesPage.callout.heading') }}</h3>
      <p>
        <NuxtLink :to="lp('/downloads/')">{{ t('exchangesPage.callout.downloadLink') }}</NuxtLink>{{ t('exchangesPage.callout.then') }}
        <NuxtLink :to="lp('/developers/#testnet-api')">{{ t('exchangesPage.callout.rpcLink') }}</NuxtLink>{{ t('exchangesPage.callout.after') }}
      </p>
      <p class="callout-links">
        <a href="/developers/specs/addresses/#test-vectors">{{ t('exchangesPage.callout.addressVectors') }}</a> ·
        <a href="/developers/specs/psbt/">{{ t('exchangesPage.callout.signingFormat') }}</a> ·
        <a href="/developers/docs/">{{ t('exchangesPage.callout.protocolDocs') }}</a>
      </p>
    </section>

    <h2 id="readiness">{{ t('exchangesPage.readiness.heading') }}</h2>
    <ul>
      <li>{{ t('exchangesPage.readiness.item1Before') }} <NuxtLink :to="lp('/legacy/')">{{ t('exchangesPage.readiness.item1Link') }}</NuxtLink> {{ t('exchangesPage.readiness.item1After') }}</li>
      <li>{{ t('exchangesPage.readiness.item2') }}</li>
      <li>{{ t('exchangesPage.readiness.item3') }}</li>
      <li>{{ t('exchangesPage.readiness.item4') }}</li>
      <li>{{ t('exchangesPage.readiness.item5') }} <a href="/developers/specs/monetary/#coin-expiry">{{ t('whyLotus.builtHere.expiry.link') }}</a></li>
    </ul>
  </main>
</template>

<style scoped>
.lead {
  font-size: 1.12rem;
  max-width: 64ch;
}

.table-scroll {
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  max-width: 100%;
  margin: 1.25rem 0 2rem;
  border: 1px solid #e4d7e7;
  border-radius: .75rem;
}

.pins-table {
  width: 100%;
  min-width: 34rem;
  border-collapse: collapse;
  font-size: .95rem;
  background: var(--paper);
}

.pins-table th,
.pins-table td {
  text-align: left;
  padding: .75rem .95rem;
  border-bottom: 1px solid #ece3ee;
  vertical-align: top;
}

.pins-table thead th {
  background: #f6edf8;
  color: var(--ink);
  font-weight: 800;
  border-bottom: 1px solid #decce2;
}

.pins-table tbody tr:last-child th,
.pins-table tbody tr:last-child td {
  border-bottom: 0;
}

.pins-table tbody th {
  font-weight: 700;
  white-space: nowrap;
}

.pins-table td code {
  overflow-wrap: anywhere;
}

.flow-steps {
  padding-left: 1.35rem;
  margin: 1.25rem 0 2rem;
}

.flow-steps li {
  margin-bottom: 1.15rem;
}

.flow-steps li p {
  margin: .3rem 0 0;
}

.callout {
  padding: 1.15rem 1.25rem;
  border-radius: .75rem;
  border: 1px solid #decce2;
  border-left: 4px solid var(--purple);
  background: #f6edf8;
  margin: 1.75rem 0;
}

.callout h3 {
  margin: 0 0 .45rem;
  font-size: 1.25rem;
}

.callout p {
  margin: .4rem 0;
}

.callout-links {
  font-weight: 650;
}
</style>
