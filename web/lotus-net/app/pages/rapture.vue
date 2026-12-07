<script setup>
const lp = useLocalizedHref()
import { useI18n } from "vue-i18n"

const { t } = useI18n({ useScope: "global" })

useHead({
  title: () => t("rapturePage.metaTitle"),
  meta: [{
    name: "description",
    content: () => t("rapturePage.metaDescription"),
  }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article rapture">
    <p class="eyebrow">{{ t("rapturePage.eyebrow") }}</p>
    <h1>{{ t("rapturePage.heading") }}</h1>
    <p class="rapture-lead">{{ t("rapturePage.tagline") }}</p>
    <p class="lead">
      {{ t("rapturePage.lead") }}
    </p>

    <div class="hero-actions">
      <a class="btn-primary" href="https://rapture.im/">{{ t("rapturePage.heroVisit") }}</a>
      <NuxtLink class="btn-secondary" :to="lp('/learn/payment/')">{{ t("rapturePage.heroPayment") }}</NuxtLink>
    </div>

    <figure class="message-preview" :aria-label="t('rapturePage.preview.ariaLabel')">
      <div class="preview-topbar">
        <span class="preview-lock">{{ t("rapturePage.preview.lock") }}</span>
        <span class="preview-stamp-pill">{{ t("rapturePage.preview.stampPill") }}</span>
      </div>
      <div class="preview-body">
        <div class="preview-sender">
          <div class="preview-avatar" aria-hidden="true">M</div>
          <div>
            <strong>{{ t("rapturePage.preview.senderName") }}</strong>
            <span class="preview-meta">{{ t("rapturePage.preview.senderMeta") }}</span>
          </div>
        </div>
        <p class="preview-text">
          {{ t("rapturePage.preview.text") }}
        </p>
      </div>
      <div class="preview-footer">
        <span class="preview-settled">{{ t("rapturePage.preview.settled") }}</span>
        <span class="preview-badge">{{ t("rapturePage.preview.badge") }}</span>
      </div>
    </figure>

    <section aria-labelledby="message-stamps">
      <h2 id="message-stamps">{{ t("rapturePage.stamps.heading") }}</h2>
      <p>
        {{ t("rapturePage.stamps.p1") }}
      </p>
      <p>
        {{ t("rapturePage.stamps.p2") }}
      </p>
    </section>

    <section aria-labelledby="privacy-model">
      <h2 id="privacy-model">{{ t("rapturePage.privacy.heading") }}</h2>
      <div class="pillar-grid">
        <article class="pillar-card">
          <h3>{{ t("rapturePage.privacy.e2eHeading") }}</h3>
          <p>
            {{ t("rapturePage.privacy.e2eBody") }}
          </p>
        </article>
        <article class="pillar-card">
          <h3>{{ t("rapturePage.privacy.stampsHeading") }}</h3>
          <p>
            {{ t("rapturePage.privacy.stampsBody") }}
          </p>
        </article>
      </div>
    </section>

    <details class="history-details">
      <summary>{{ t("rapturePage.history.summary") }}</summary>
      <div class="details-body">
        <p>
          {{ t("rapturePage.history.p1") }}
        </p>
        <p>
          {{ t("rapturePage.history.p2") }}
        </p>
        <ul class="history-links">
          <li><NuxtLink :to="lp('/history/#stamp')">{{ t("rapturePage.history.linkStamp") }}</NuxtLink></li>
          <li><NuxtLink to="/writing/taking-back-our-identities/">{{ t("rapturePage.history.linkIdentities") }}</NuxtLink></li>
          <li><NuxtLink :to="lp('/research/#applications')">{{ t("rapturePage.history.linkResearch") }}</NuxtLink></li>
          <li><NuxtLink :to="lp('/developers/')">{{ t("rapturePage.history.linkDevelopers") }}</NuxtLink></li>
        </ul>
      </div>
    </details>

    <section class="cta-band" aria-labelledby="rapture-next">
      <h2 id="rapture-next">{{ t("rapturePage.cta.heading") }}</h2>
      <p>
        {{ t("rapturePage.cta.body") }}
      </p>
      <div class="hero-actions">
        <NuxtLink class="btn-primary" :to="lp('/learn/payment/')">{{ t("rapturePage.cta.followPayment") }}</NuxtLink>
        <a class="btn-secondary" href="https://rapture.im/">{{ t("rapturePage.cta.openRapture") }}</a>
      </div>
    </section>
  </main>
</template>

<style scoped>
.eyebrow {
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 0.82rem;
  font-weight: 800;
  color: var(--purple);
  margin-bottom: 0.35rem;
}
.rapture-lead {
  font-weight: 800;
  font-size: clamp(1.55rem, 4vw, 2.3rem);
  line-height: 1.18;
  color: var(--purple);
  margin: 0.35rem 0 1rem;
}
.rapture .lead {
  font-size: clamp(1.06rem, 1.5vw, 1.2rem);
  line-height: 1.62;
  max-width: 62ch;
}
.hero-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.85rem 1.15rem;
  margin: 1.4rem 0 2rem;
}
.btn-primary,
.btn-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0.7rem 1.35rem;
  border-radius: 2rem;
  font-weight: 700;
  text-decoration: none;
  line-height: 1.2;
}
.btn-primary {
  background: var(--purple);
  color: #fff;
  border: 1px solid var(--purple);
}
.btn-primary:hover {
  filter: brightness(1.12);
}
.btn-secondary {
  background: transparent;
  color: var(--purple);
  border: 1px solid var(--purple);
}
.btn-secondary:hover {
  background: #f6edf8;
}
.message-preview {
  margin: 2rem 0 2.5rem;
  border: 1px solid #d9c0e0;
  border-radius: 1rem;
  background: #fcf9fd;
  overflow: hidden;
  box-shadow: 0 10px 28px rgba(84, 36, 78, 0.08);
}
.preview-topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.75rem 1.2rem;
  background: #f6edf8;
  border-bottom: 1px solid #e4d5e8;
  font-size: 0.86rem;
}
.preview-lock {
  font-weight: 700;
  color: var(--ink);
}
.preview-stamp-pill {
  display: inline-flex;
  align-items: center;
  padding: 0.25rem 0.75rem;
  border-radius: 999px;
  background: var(--purple);
  color: #fff;
  font-weight: 750;
  font-variant-numeric: tabular-nums;
}
.preview-body {
  padding: 1.2rem 1.25rem 1.1rem;
}
.preview-sender {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  margin-bottom: 0.85rem;
}
.preview-avatar {
  display: grid;
  place-items: center;
  width: 2.35rem;
  height: 2.35rem;
  border-radius: 50%;
  background: #e9d7ee;
  color: var(--purple);
  font-weight: 800;
  flex-shrink: 0;
}
.preview-sender strong {
  display: block;
  line-height: 1.2;
}
.preview-meta {
  display: block;
  font-size: 0.86rem;
  color: #655a65;
}
.preview-text {
  margin: 0;
  font-size: 1.02rem;
  line-height: 1.55;
  color: var(--ink);
}
.preview-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem 1rem;
  padding: 0.75rem 1.2rem;
  border-top: 1px solid var(--line);
  background: #fff;
  font-size: 0.86rem;
}
.preview-settled {
  font-weight: 650;
  color: var(--purple);
}
.preview-badge {
  color: #5d475e;
  font-weight: 600;
}
.pillar-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(15.5rem, 1fr));
  gap: 1.1rem;
  margin: 1.15rem 0 2rem;
}
.pillar-card {
  padding: 1.2rem 1.3rem;
  border: 1px solid var(--line);
  border-radius: 0.9rem;
  background: #fcf9fd;
}
.pillar-card h3 {
  margin: 0 0 0.5rem;
  font-size: 1.12rem;
  color: var(--purple);
}
.pillar-card p {
  margin: 0;
  font-size: 0.96rem;
  line-height: 1.55;
}
.history-details {
  margin: 2rem 0;
  border: 1px solid var(--line);
  border-radius: 0.9rem;
  background: #fcf9fd;
}
.history-details summary {
  cursor: pointer;
  padding: 1rem 1.25rem;
  font-weight: 750;
  color: var(--purple);
}
.details-body {
  padding: 0 1.25rem 1.2rem;
  border-top: 1px solid var(--line);
}
.details-body p:first-child {
  margin-top: 1rem;
}
.history-links {
  margin: 0.85rem 0 0;
  padding-inline-start: 1.25rem;
}
.cta-band {
  margin: 2.4rem 0 0;
  padding: clamp(1.25rem, 3.5vw, 1.9rem);
  border-radius: 1rem;
  border: 1px solid #d9c0e0;
  background: #f6edf8;
}
.cta-band h2 {
  color: var(--purple);
  margin: 0 0 0.6rem;
}
.cta-band .hero-actions {
  margin: 1.15rem 0 0;
}
</style>
