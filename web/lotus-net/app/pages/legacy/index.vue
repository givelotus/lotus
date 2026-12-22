<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'global' })

useHead({
  title: () => t('legacyPage.metaTitle'),
  meta: [{
    name: 'description',
    content: () => t('legacyPage.metaDescription'),
  }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article">
    <aside class="archive-banner" role="note" :aria-label="t('legacyPage.banner.aria')">
      <strong>{{ t('legacyPage.banner.strong') }}</strong> {{ t('legacyPage.banner.text') }} <NuxtLink :to="lp('/developers/')">/developers/</NuxtLink> {{ t('legacyPage.banner.or') }}
      <NuxtLink :to="lp('/downloads/')">/downloads/</NuxtLink>.
      <NuxtLink :to="lp('/domain-notice/')">{{ t('legacyPage.banner.domainNoticeLink') }}</NuxtLink>
    </aside>

    <h1>{{ t('legacyPage.heading') }}</h1>
    <p class="lead">{{ t('legacyPage.lead') }}</p>

    <h2 id="releases">{{ t('legacyPage.releases.heading') }}</h2>
    <p>
      {{ t('legacyPage.releases.intro') }}
    </p>
    <ul>
      <li>
        <a
          href="https://github.com/givelotus/lotus/releases/download/v11.6.1/lotus-v11.6.1-arm64-apple-darwin.tar.gz"
          >{{ t('legacyPage.releases.macosLink') }}</a
        >
      </li>
      <li>
        <a
          href="https://github.com/givelotus/lotus/releases/download/v11.6.1/lotus-v11.6.1-x86_64-linux-gnu.tar.gz"
          >{{ t('legacyPage.releases.linuxLink') }}</a
        >
      </li>
    </ul>
    <p>
      <a href="https://github.com/givelotus/lotus/releases/tag/v11.6.1"
        >{{ t('legacyPage.releases.releaseNotesLink') }}</a
      >
      ·
      <a
        href="https://github.com/givelotus/lotus/releases/download/v11.6.1/SHA256SUMS"
        >{{ t('legacyPage.releases.checksumsLink') }}</a
      >
    </p>

    <h3>{{ t('legacyPage.releases.verifyHeading') }}</h3>
    <p>
      {{ t('legacyPage.releases.verifyBefore') }}
      <code>SHA256SUMS</code>{{ t('legacyPage.releases.verifyAfter') }}
    </p>
    <pre tabindex="0"><code>shasum -a 256 lotus-v11.6.1-arm64-apple-darwin.tar.gz</code></pre>

    <h2 id="specifications">{{ t('legacyPage.specs.heading') }}</h2>
    <ul>
      <li><a href="/legacy/specs/addresses/">{{ t('legacyPage.specs.addresses') }}</a></li>
      <li><a href="/legacy/specs/blockheader/">{{ t('legacyPage.specs.blockheader') }}</a></li>
      <li><a href="/legacy/specs/txid/">{{ t('legacyPage.specs.txid') }}</a></li>
      <li><a href="/legacy/specs/subsidy/">{{ t('legacyPage.specs.subsidy') }}</a></li>
    </ul>
    <p>
      <a
        href="https://github.com/givelotus/lotus/tree/00505898840826b09be2ecbb4c176f37b4e040c9/docs/lotus-v2/research/legacy-v1/"
        >{{ t('legacyPage.specs.browseAll', { rev: '00505898' }) }}</a
      >
    </p>
    <p><NuxtLink :to="lp('/legacy/sdk/')">{{ t('legacyPage.specs.sdkLink') }} &rarr;</NuxtLink></p>

    <section class="market-note" aria-labelledby="legacy-market-status">
      <h2 id="legacy-market-status">{{ t('legacyPage.marketNote.heading') }}</h2>
      <p>
        {{ t('legacyPage.marketNote.body') }}
      </p>
    </section>
  </main>
</template>

<style scoped>
.archive-banner {
  margin-bottom: 1.5rem;
  padding: .9rem 1.15rem;
  border: 1px solid #d6b8dc;
  border-left: 4px solid var(--purple);
  border-radius: .65rem;
  background: #f6edf8;
  font-size: .96rem;
}

.lead {
  font-size: 1.1rem;
  max-width: 62ch;
}

.market-note {
  margin-top: 2.5rem;
  color: #4f4153;
}
</style>
