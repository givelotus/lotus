<script setup>
import { merch } from '~/data/merch.js'

const emit = defineEmits(['preview'])
</script>

<template>
  <ul class="catalog" role="list" aria-label="Merchandise">
    <li v-for="(item, index) in merch" :key="item.id">
      <div class="product-image" :class="'product-image-' + item.id">
        <img :src="item.image" :alt="item.alt" width="880" height="660" :loading="index < 2 ? 'eager' : 'lazy'">
        <img class="product-mark" src="/assets/lotus-icon.png" alt="" width="192" height="192">
      </div>
      <div class="product-details">
        <h2>{{ item.name }}</h2>
        <p>{{ item.description }}</p>
        <p class="price">{{ item.usd }}</p>
        <button type="button" class="checkout-action"
          :aria-label="'Preview card checkout for ' + item.name" @click="emit('preview', item)">Preview checkout</button>
      </div>
    </li>
  </ul>
</template>

<style scoped>
.catalog {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr));
  gap: clamp(.7rem, 2vw, 1.25rem);
  padding: 0;
  margin: 1.5rem 0;
  list-style: none;
}
.catalog li {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid #e4d7e7;
  border-radius: .85rem;
  background: #faf6fb;
}
.product-image { position: relative; }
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
  grid-template-rows: auto 1fr auto auto;
  flex: 1;
  gap: .45rem;
  padding: clamp(.85rem, 2vw, 1.2rem);
}
.product-details :is(h2, p) {
  margin: 0;
  padding: 0;
  border: 0;
}
.product-details h2 {
  font-size: 1.25rem;
  line-height: 1.2;
}
.product-details p {
  color: #5d475e;
}
.checkout-action {
  justify-self: start;
  min-block-size: 44px;
  padding: .25rem 0;
  border: 0;
  background: transparent;
  color: #54244e;
  font: inherit;
  font-weight: 650;
  text-decoration: underline;
}
.product-details .price {
  color: #54244e;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
</style>
