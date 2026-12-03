<script setup>
useHead({
  title: 'Printable Lotus stickers',
  meta: [{
    name: 'description',
    content: 'Put Lotus in the real world—download or print a free sheet of 24 Lotus stickers in US Letter or A4.',
  }],
})

function printSheet() {
  window.print()
}
</script>

<template>
  <main id="content" tabindex="-1" class="article sticker-page">
    <div class="instructions">
      <NuxtLink to="/community/">← Back to Community</NuxtLink>
      <h1>Printable Lotus stickers</h1>
      <p class="sticker-lead">
        Put Lotus in the real world—print a sheet of 24 stickers for laptops, storefronts, and local meetups.
      </p>
      <p>Choose your paper size, print at 100% scale on sticker paper, and cut along the dotted lines.</p>
      <ul class="sticker-downloads" aria-label="Sticker sheet downloads">
        <li><a href="/assets/lotus-stickers-letter.pdf" download>US Letter PDF</a></li>
        <li><a href="/assets/lotus-stickers-a4.pdf" download>A4 PDF</a></li>
      </ul>
      <button class="button" type="button" @click="printSheet">Print sticker sheet</button>
    </div>
    <ul class="sticker-sheet" aria-label="Lotus wordmark stickers">
      <li v-for="copy in 24" :key="copy" :class="{ 'more-stickers': copy > 6 }"><img alt="Lotus" src="/assets/lotus-primary.png" /></li>
    </ul>
  </main>
</template>

<style scoped>
button { font: inherit; border: 0; cursor: pointer; }
.sticker-lead {
  font-size: clamp(1.08rem, 1.5vw, 1.24rem);
  font-weight: 600;
  color: var(--purple);
  line-height: 1.45;
  margin-bottom: 0.65rem;
}
.sticker-downloads { display: flex; flex-wrap: wrap; gap: .25rem 1.25rem; list-style: none; padding: 0; }
.sticker-downloads li { margin: 0; }
.sticker-downloads a { display: inline-grid; align-items: center; min-height: 44px; font-weight: 650; }
.sticker-sheet {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 2.2in));
  gap: 0.15in;
  list-style: none;
  padding: 0;
}
.sticker-sheet li {
  display: grid;
  place-items: center;
  border: 1px dotted #777;
  border-radius: 0.15in;
  min-height: 0.85in;
  margin: 0;
}
.sticker-sheet img { width: min(80%, 1.65in); }
@media screen { .sticker-sheet .more-stickers { display: none; } }
@media print {
  :global(body:has(.sticker-page) header),
  :global(body:has(.sticker-page) footer),
  :global(body:has(.sticker-page) .skip),
  .instructions { display: none; }
  .sticker-page { margin: 0; width: auto; }
  .sticker-sheet { grid-template-columns: repeat(3, 2.2in); margin: 0; break-inside: avoid; }
}
</style>
