<script setup>
useHead({ title: 'Lotusia membership preview' })

const title = ref('')
</script>

<template>
  <main id="content" class="article">
    <NuxtLink to="/gameplan/#membership">Back to the Gameplan</NuxtLink>
    <h1>Lotusia membership</h1>
    <p>Private design preview. Choose how optional recognition might look on a membership card.</p>

    <label class="title">Recognition
      <select v-model="title">
        <option value="">Membership only</option>
        <option value="Sponsor">Sponsor</option>
        <option value="Patron">Patron</option>
      </select>
    </label>

    <section class="card" aria-labelledby="card-title">
      <img src="/assets/lotus-icon.png" alt="" width="54" height="54" />
      <div>
        <h2 id="card-title">Lotusia Citizen</h2>
        <p>Community membership card · Sample</p>
        <p v-if="title">Recognition · {{ title }}</p>
      </div>
    </section>

    <h2>What sponsorship could support</h2>
    <p>Monthly support could pay for meetup space, printed materials, and tools people use to pay
      one another. Membership would be free, with the same participation for every member.</p>
  </main>
</template>

<style scoped>
.title {
  display: grid;
  gap: .35rem;
  max-width: 18rem;
  margin: 1.5rem 0;
}
select {
  font: inherit;
  min-width: 0;
  min-height: 44px;
  padding: .45rem;
}
.card {
  max-width: 28rem;
  display: flex;
  flex-wrap: wrap;
  gap: .6rem 1rem;
  align-items: center;
  padding: clamp(1rem, 4vw, 1.6rem);
  border-radius: 1rem;
  background: #f1eaf5;
}
.card h2 {
  color: var(--purple);
  font-size: clamp(1.55rem, 5vw, 2.1rem);
  border: 0;
  padding: 0;
  margin: 0;
}
.card p { margin: .3rem 0 0; }
</style>
