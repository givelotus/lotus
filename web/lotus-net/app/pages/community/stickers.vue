<script setup>
useHead({ title: 'Printable Lotus stickers' })

function printSheet() {
  window.print()
}
</script>

<template>
  <main id="content" class="article sticker-page">
    <div class="instructions">
      <NuxtLink to="/community/">Back to Lotus meetups</NuxtLink>
      <h1>Printable Lotus stickers</h1>
      <p>Print this sheet at actual size on Letter or A4 sticker paper. Cut along the dotted guides.</p>
      <button class="button" type="button" @click="printSheet">Print sticker sheet</button>
    </div>
    <ul class="sticker-sheet" aria-label="Six Lotus wordmark stickers">
      <li v-for="copy in 6" :key="copy"><img alt="Lotus" src="/assets/lotus-primary.png" /></li>
    </ul>
  </main>
</template>

<style scoped>
button { font: inherit; border: 0; cursor: pointer; }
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
@media print {
  :global(body:has(.sticker-page) header),
  :global(body:has(.sticker-page) footer),
  :global(body:has(.sticker-page) .skip),
  .instructions { display: none; }
  .sticker-page { margin: 0; width: auto; }
  .sticker-sheet { margin: 0; break-inside: avoid; }
}
</style>
