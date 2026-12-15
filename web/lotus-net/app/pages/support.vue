<script setup>
import { useI18n } from 'vue-i18n'
import LotusButton from '../components/ui/LotusButton.vue'
import LotusCard from '../components/ui/LotusCard.vue'

const { t } = useI18n({ useScope: 'global' })
const supportEmail = 'support@chancellor.dev'
const githubIssuesUrl = 'https://github.com/givelotus/lotus/issues'
const telegramUrl = 'https://t.me/TheLotusNetwork'

useHead(() => ({
  title: t('supportPage.pageTitle'),
  meta: [
    {
      name: 'description',
      content: t('supportPage.metaDescription'),
    },
  ],
}))
</script>

<template>
  <main id="content" tabindex="-1" class="article support-page">
    <p class="eyebrow">{{ t('supportPage.eyebrow') }}</p>
    <h1>{{ t('supportPage.heading') }}</h1>
    <p class="lead">
      {{ t('supportPage.lead') }}
    </p>

    <div class="support-channels">
      <LotusCard as="section" class="support-card">
        <h2>{{ t('supportPage.emailCardTitle') }}</h2>
        <i18n-t keypath="supportPage.emailCardBody" tag="p" scope="global">
          <template #email>
            <a :href="`mailto:${supportEmail}`">{{ supportEmail }}</a>
          </template>
        </i18n-t>
        <div class="support-card-action">
          <LotusButton :href="`mailto:${supportEmail}`" variant="primary">
            {{ t('supportPage.emailCardAction') }}
          </LotusButton>
        </div>
      </LotusCard>

      <LotusCard as="section" class="support-card">
        <h2>{{ t('supportPage.githubCardTitle') }}</h2>
        <p>{{ t('supportPage.githubCardBody') }}</p>
        <div class="support-card-action">
          <LotusButton :href="githubIssuesUrl" external variant="secondary">
            {{ t('supportPage.githubCardAction') }}
          </LotusButton>
        </div>
      </LotusCard>

      <LotusCard as="section" class="support-card">
        <h2>{{ t('supportPage.communityCardTitle') }}</h2>
        <p>{{ t('supportPage.communityCardBody') }}</p>
        <div class="support-card-action">
          <LotusButton :href="telegramUrl" external variant="secondary">
            {{ t('supportPage.communityCardAction') }}
          </LotusButton>
        </div>
      </LotusCard>
    </div>

    <LotusCard as="section" class="support-security" tone="tinted">
      <h2>{{ t('supportPage.securityHeading') }}</h2>
      <p>{{ t('supportPage.securityBody') }}</p>
    </LotusCard>

    <LotusCard as="section" class="support-resources">
      <h2>{{ t('supportPage.resourcesHeading') }}</h2>
      <p>{{ t('supportPage.resourcesBody') }}</p>
      <div class="support-resource-actions">
        <LotusButton to="/faq/" variant="secondary">
          {{ t('supportPage.faqLink') }}
        </LotusButton>
        <LotusButton to="/help/" variant="secondary">
          {{ t('supportPage.helpLink') }}
        </LotusButton>
        <LotusButton to="/privacy/" variant="secondary">
          {{ t('supportPage.privacyLink') }}
        </LotusButton>
      </div>
    </LotusCard>
  </main>
</template>

<style scoped>
.support-page {
  width: min(88%, 54rem);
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

.support-channels {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1rem;
  margin-bottom: 1.5rem;
}

@media (max-width: 52rem) {
  .support-channels {
    grid-template-columns: 1fr;
  }
}

.support-card {
  gap: 0.65rem;
  grid-template-rows: auto 1fr auto;
}

.support-card h2,
.support-security h2,
.support-resources h2 {
  margin: 0;
  padding: 0;
  border: 0;
  font-size: 1.16rem;
  color: #3b1644;
}

.support-card p,
.support-security p,
.support-resources p {
  margin: 0;
  line-height: 1.55;
  max-width: none;
}

.support-card-action {
  margin-top: 0.35rem;
}

.support-security {
  gap: 0.5rem;
  margin-bottom: 1.5rem;
}

.support-resources {
  gap: 0.75rem;
}

.support-resource-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin-top: 0.25rem;
}
</style>
