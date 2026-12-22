<script setup>
const lp = useLocalizedHref()
import { useI18n } from "vue-i18n"
import { merch } from '~/data/merch.js'

const { t } = useI18n({ useScope: "global" })

useHead({
  title: () => t("shopPage.metaTitle"),
  link: [{ rel: 'canonical', href: 'https://lotus.net/shop/' }],
  meta: [{
    name: 'description',
    content: () => t("shopPage.metaDescription"),
  }],
})
useSeoMeta({
  ogTitle: () => t("shopPage.metaTitle"),
  ogDescription: () => t("shopPage.metaDescription"),
  ogUrl: 'https://lotus.net/shop/',
  twitterTitle: () => t("shopPage.metaTitle"),
  twitterDescription: () => t("shopPage.metaDescription"),
})
</script>

<template>
  <main id="content" tabindex="-1" class="shop">
    <p class="eyebrow">{{ t("shopPage.eyebrow") }}</p>
    <h1>{{ t("shopPage.heading") }}</h1>
    <p class="shop-intro">
      {{ t("shopPage.intro") }}
    </p>

    <ul class="catalog" role="list" :aria-label="t('shopPage.catalogAriaLabel')">
      <li v-for="(item, index) in merch" :key="item.id">
        <div class="product-image" :class="'product-image-' + item.id">
          <img :src="item.image" :alt="t(`shopPage.items.${item.id}.alt`)" width="880" height="660" :loading="index < 2 ? 'eager' : 'lazy'">
          <img class="product-mark" src="/assets/lotus-icon.png" alt="" width="192" height="192">
        </div>
        <div class="product-details">
          <div class="product-header">
            <h2>{{ t(`shopPage.items.${item.id}.name`) }}</h2>
            <span class="coming-pill">{{ t("shopPage.comingSoon") }}</span>
          </div>
          <p>{{ t(`shopPage.items.${item.id}.description`) }}</p>
          <p class="price">{{ item.usd }} <span class="price-note">{{ t("shopPage.priceNote") }}</span></p>
        </div>
      </li>
    </ul>

    <section class="notify-band" aria-labelledby="store-launch">
      <h2 id="store-launch">{{ t("shopPage.notify.heading") }}</h2>
      <p>
        {{ t("shopPage.notify.body") }}
      </p>
      <div class="shop-actions">
        <NuxtLink class="btn-primary" :to="lp('/updates/')">{{ t("shopPage.notify.followUpdates") }}</NuxtLink>
        <NuxtLink class="btn-secondary" :to="lp('/community/')">{{ t("shopPage.notify.joinCommunity") }}</NuxtLink>
        <NuxtLink class="text-link" :to="lp('/community/stickers/')">{{ t("shopPage.notify.printStickers") }}</NuxtLink>
      </div>
    </section>
  </main>
</template>

<style scoped>
.shop {
  inline-size: min(92%, 70rem);
  margin: clamp(2rem, 5vw, 4rem) auto;
}
.eyebrow {
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 0.82rem;
  font-weight: 800;
  color: var(--purple);
  margin: 0 0 0.35rem;
}
.shop h1 {
  margin: 0 0 0.65rem;
}
.shop-intro {
  font-size: clamp(1.04rem, 0.95rem + 0.45vw, 1.2rem);
  line-height: 1.6;
  max-width: 60ch;
  margin: 0 0 1.75rem;
}
.catalog {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr));
  gap: clamp(0.85rem, 2vw, 1.35rem);
  padding: 0;
  margin: 1.5rem 0 2.5rem;
  list-style: none;
}
.catalog li {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 0.95rem;
  background: #fcf9fd;
}
.product-image {
  position: relative;
}
.product-image > img:first-child {
  display: block;
  inline-size: 100%;
  block-size: auto;
  background: #ede2ed;
}
.product-mark {
  position: absolute;
  inset-inline-start: var(--mark-x);
  inset-block-start: var(--mark-y);
  inline-size: var(--mark-size);
  block-size: auto;
  transform: translate(-50%, -50%);
}
.product-image-tee { --mark-x: 50%; --mark-y: 56%; --mark-size: 10%; }
.product-image-cap { --mark-x: 44.5%; --mark-y: 30.5%; --mark-size: 7%; }
.product-image-mug { --mark-x: 46.5%; --mark-y: 76%; --mark-size: 8%; }
.product-image-sticker { --mark-x: 49.4%; --mark-y: 74%; --mark-size: 8%; }
.product-image-sticker::before {
  content: "";
  position: absolute;
  inset-inline-start: var(--mark-x);
  inset-block-start: var(--mark-y);
  inline-size: 6%;
  aspect-ratio: 1;
  transform: translate(-50%, -50%);
  border-radius: 50%;
  background: #e9e4d9;
}
.product-details {
  display: grid;
  grid-template-rows: auto 1fr auto;
  flex: 1;
  gap: 0.55rem;
  padding: clamp(0.95rem, 2vw, 1.25rem);
}
.product-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.4rem;
}
.product-details :is(h2, p) {
  margin: 0;
  padding: 0;
  border: 0;
}
.product-details h2 {
  font-size: 1.2rem;
  line-height: 1.2;
}
.coming-pill {
  display: inline-flex;
  align-items: center;
  padding: 0.2rem 0.6rem;
  border-radius: 999px;
  background: #f6edf8;
  color: var(--purple);
  font-size: 0.78rem;
  font-weight: 750;
}
.product-details p {
  color: #5d475e;
  font-size: 0.95rem;
  line-height: 1.5;
}
.product-details .price {
  color: var(--purple);
  font-weight: 750;
  font-variant-numeric: tabular-nums;
  padding-top: 0.35rem;
  border-top: 1px solid var(--line);
}
.price-note {
  font-weight: 500;
  font-size: 0.86rem;
  color: #655a65;
}
.notify-band {
  padding: clamp(1.3rem, 3.5vw, 2rem);
  border-radius: 1rem;
  border: 1px solid #d9c0e0;
  background: #f6edf8;
}
.notify-band h2 {
  margin: 0 0 0.6rem;
  color: var(--purple);
}
.notify-band p {
  margin: 0;
  max-width: 60ch;
  line-height: 1.6;
}
.shop-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.85rem 1.2rem;
  margin-top: 1.25rem;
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
  background: #fcf9fd;
}
.text-link {
  font-weight: 650;
}
</style>
