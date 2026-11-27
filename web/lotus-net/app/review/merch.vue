<script setup>
useHead({ title: 'Lotus merch preview' })

const items = [
  { name: 'Lotus tee', treatment: 'One-color screen print on a heavyweight cotton tee', line: 'Money is what we make it.' },
  { name: 'Lotus cap', treatment: 'Embroidered Lotus mark on a cotton cap', line: 'We decide what counts.' },
  { name: 'Lotus mug', treatment: 'Ceramic mug with the Lotus wordmark', line: 'Money is what we make it.' },
]
</script>

<template>
  <main id="content" class="article merch">
    <NuxtLink to="/community/">Back to Lotus Community</NuxtLink>
    <h1>Lotus merch</h1>
    <p>Private design preview. The tee, cap, and mug are concepts for review. You can print the stickers today.</p>

    <div class="catalog">
      <article v-for="item in items" :key="item.name" class="item">
        <div class="art">
          <img src="/assets/lotus-icon.png" alt="" width="42" height="42" />
          <p>{{ item.line }}</p>
        </div>
        <h2>{{ item.name }}</h2>
        <p>{{ item.treatment }}</p>
      </article>
    </div>

    <NuxtLink class="button stickers" to="/community/stickers/">Print Lotus stickers</NuxtLink>
  </main>
</template>

<style scoped>
.merch {
  width: min(88%, 65rem);
}
.catalog {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr));
  gap: 1.2rem;
  margin: 2.2rem 0;
}
.item {
  border: 1px solid var(--line);
  border-radius: 0.8rem;
  overflow: hidden;
}
.art {
  min-height: 12rem;
  padding: 1.2rem;
  display: grid;
  align-content: center;
  justify-items: center;
  gap: 0.5rem;
  text-align: center;
  background: #f1eaf5;
  color: var(--purple);
}
.item:nth-child(2) .art {
  background: #eeeaf0;
}
.item:nth-child(3) .art {
  background: #f7ece2;
}
.art p {
  margin: 0;
  max-width: 10ch;
  font-size: clamp(1.8rem, 4vw, 2.4rem);
  line-height: 1.07;
  font-weight: 700;
  letter-spacing: -0.045em;
}
.item h2 {
  border: 0;
  padding: 0;
  margin: 0.8rem 1.15rem 0.25rem;
  font-size: 1.45rem;
  line-height: 1.15;
}
.item > p {
  margin: 0 1.15rem 1.15rem;
}
.stickers {
  display: inline-block;
}
</style>
