<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'global' })

useHead({
  title: () => t('legacySdkPage.metaTitle'),
  meta: [{
    name: 'description',
    content: () => t('legacySdkPage.metaDescription'),
  }],
})

const getSource = `git clone https://github.com/givelotus/lotus.git
cd lotus
git checkout --detach 00505898840826b09be2ecbb4c176f37b4e040c9`

const dartCommands = `cd sdk/dart
dart pub get
dart test test/lotus_test/xaddress_test.dart`

const rustCommands = `cd sdk/rust
cargo test -p bitcoinsuite-core --test test_lotus_mainnet --locked`
</script>

<template>
  <main id="content" tabindex="-1" class="article">
    <aside class="archive-banner" role="note" :aria-label="t('legacySdkPage.banner.aria')">
      <strong>{{ t('legacySdkPage.banner.strong') }}</strong> {{ t('legacySdkPage.banner.text') }} <NuxtLink :to="lp('/developers/')">/developers/</NuxtLink> {{ t('legacySdkPage.banner.or') }}
      <NuxtLink :to="lp('/downloads/')">/downloads/</NuxtLink>.
    </aside>

    <p><NuxtLink :to="lp('/legacy/')">&larr; {{ t('legacySdkPage.backToLegacy') }}</NuxtLink></p>
    <h1>{{ t('legacySdkPage.heading') }}</h1>
    <p>
      {{ t('legacySdkPage.intro') }}
    </p>

    <h2>{{ t('legacySdkPage.getSourceHeading') }}</h2>
    <pre tabindex="0"><code>{{ getSource }}</code></pre>

    <h2 id="dart">{{ t('legacySdkPage.dart.heading') }}</h2>
    <p>
      {{ t('legacySdkPage.dart.body') }}
    </p>
    <pre tabindex="0"><code>{{ dartCommands }}</code></pre>
    <p>
      <a
        href="https://github.com/givelotus/lotus/tree/00505898840826b09be2ecbb4c176f37b4e040c9/sdk/dart"
        >{{ t('legacySdkPage.dart.link') }}</a
      >
    </p>

    <h2 id="rust">{{ t('legacySdkPage.rust.heading') }}</h2>
    <p>
      {{ t('legacySdkPage.rust.body') }}
    </p>
    <pre tabindex="0"><code>{{ rustCommands }}</code></pre>
    <p>
      <a
        href="https://github.com/givelotus/lotus/tree/00505898840826b09be2ecbb4c176f37b4e040c9/sdk/rust"
        >{{ t('legacySdkPage.rust.link') }}</a
      >
    </p>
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
</style>
