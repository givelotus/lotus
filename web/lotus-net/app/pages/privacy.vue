<script setup>
import { useI18n } from 'vue-i18n'
import LotusButton from '../components/ui/LotusButton.vue'
import LotusCard from '../components/ui/LotusCard.vue'

const lp = useLocalizedHref()
const { t } = useI18n({ useScope: 'global' })
const supportEmail = 'support@chancellor.dev'

useHead(() => ({
  title: t('privacyPage.pageTitle'),
  meta: [
    {
      name: 'description',
      content: t('privacyPage.metaDescription'),
    },
  ],
}))
</script>

<template>
  <main id="content" tabindex="-1" class="article privacy-page">
    <p class="eyebrow">{{ t('privacyPage.eyebrow') }}</p>
    <h1>{{ t('privacyPage.heading') }}</h1>
    <p class="lead">
      {{ t('privacyPage.lead') }}
    </p>

    <div class="privacy-sections">
      <LotusCard as="section" class="privacy-section">
        <h2>{{ t('privacyPage.scopeHeading') }}</h2>
        <p>{{ t('privacyPage.scopeBody') }}</p>
      </LotusCard>

      <LotusCard as="section" class="privacy-section">
        <h2>{{ t('privacyPage.nonCustodialHeading') }}</h2>
        <p>{{ t('privacyPage.nonCustodialBody') }}</p>
      </LotusCard>

      <LotusCard as="section" class="privacy-section">
        <h2>{{ t('privacyPage.noSaleHeading') }}</h2>
        <p>{{ t('privacyPage.noSaleBody') }}</p>
      </LotusCard>

      <LotusCard as="section" class="privacy-section">
        <h2>{{ t('privacyPage.permissionsHeading') }}</h2>
        <p>{{ t('privacyPage.permissionsIntro') }}</p>
        <ul class="privacy-list">
          <li>
            <strong>{{ t('privacyPage.cameraLabel') }}</strong>
            {{ t('privacyPage.cameraBody') }}
          </li>
          <li>
            <strong>{{ t('privacyPage.contactsLabel') }}</strong>
            {{ t('privacyPage.contactsBody') }}
          </li>
        </ul>
      </LotusCard>

      <LotusCard as="section" class="privacy-section">
        <h2>{{ t('privacyPage.networkHeading') }}</h2>
        <p>{{ t('privacyPage.networkBody') }}</p>
      </LotusCard>

      <LotusCard as="section" class="privacy-section">
        <h2>{{ t('privacyPage.websiteHeading') }}</h2>
        <p>{{ t('privacyPage.websiteBody') }}</p>
      </LotusCard>

      <LotusCard as="section" class="privacy-section">
        <h2>{{ t('privacyPage.contactHeading') }}</h2>
        <i18n-t keypath="privacyPage.contactBody" tag="p" scope="global">
          <template #email>
            <a :href="`mailto:${supportEmail}`">{{ supportEmail }}</a>
          </template>
          <template #supportLink>
            <NuxtLink :to="lp('/support/')">{{ t('privacyPage.supportLinkLabel') }}</NuxtLink>
          </template>
        </i18n-t>
      </LotusCard>
    </div>

    <LotusCard as="section" tone="tinted" class="privacy-cta">
      <h2>{{ t('privacyPage.ctaHeading') }}</h2>
      <p>{{ t('privacyPage.ctaBody') }}</p>
      <div class="privacy-cta-actions">
        <LotusButton to="/support/" variant="primary">{{ t('privacyPage.ctaSupport') }}</LotusButton>
        <LotusButton to="/faq/" variant="secondary">{{ t('privacyPage.ctaFaq') }}</LotusButton>
      </div>
    </LotusCard>
  </main>
</template>

<style scoped>
.privacy-page {
  width: min(88%, 50rem);
  margin: 0 auto;
  padding-block: clamp(1.5rem, 4vw, 3rem) clamp(3rem, 6vw, 4.5rem);
}

.eyebrow {
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 0.82rem;
  font-weight: 800;
  color: var(--purple);
  margin: 0 0 0.35rem;
}

.lead {
  font-size: clamp(1.04rem, 1.4vw, 1.18rem);
  line-height: 1.55;
  margin-bottom: 1.75rem;
}

.privacy-sections {
  display: grid;
  gap: 1rem;
}

.privacy-section {
  gap: 0.55rem;
}

.privacy-section h2 {
  margin: 0;
  padding: 0;
  border: 0;
  font-size: 1.18rem;
  color: #3b1644;
}

.privacy-section p {
  margin: 0;
  line-height: 1.6;
  max-width: none;
}

.privacy-list {
  margin: 0.25rem 0 0;
  padding-inline-start: 1.25rem;
  display: grid;
  gap: 0.5rem;
  line-height: 1.55;
}

.privacy-list li {
  max-width: none;
}

.privacy-cta {
  margin-top: 2rem;
  gap: 0.75rem;
}

.privacy-cta h2 {
  margin: 0;
  padding: 0;
  border: 0;
  font-size: 1.3rem;
  color: #3b1644;
}

.privacy-cta p {
  margin: 0;
  line-height: 1.55;
}

.privacy-cta-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin-top: 0.25rem;
}
</style>
