<script setup>
import LotusiaCard from './LotusiaCard.vue'

useHead({ title: 'Lotusia membership preview' })

const { localMemberPilot } = useRuntimeConfig().public
const title = ref('')
</script>

<template>
  <main id="content" tabindex="-1" class="article membership">
    <NuxtLink to="/gameplan/#membership">Back to the Gameplan</NuxtLink>
    <h1>Lotusia membership</h1>
    <p>Private design preview.</p>
    <p v-if="localMemberPilot"><NuxtLink to="/review/account/">Open your member account</NuxtLink>
      to see the card you get after verifying your email.</p>

    <LotusiaCard specimen :recognition="title" />

    <label class="title">Recognition
      <select v-model="title">
        <option value="">Membership only</option>
        <option value="Sponsor">Sponsor</option>
        <option value="Patron">Patron</option>
      </select>
    </label>

    <details class="event-pass">
      <summary>Preview event check-in</summary>
      <div class="pass-body">
        <div class="code-space" aria-hidden="true">QR</div>
        <div>
          <h3>Event check-in code</h3>
          <p>A short-lived code would go here. At a meetup, the host could scan it to check
            your admission. This sample has no scannable code.</p>
        </div>
      </div>
    </details>

    <h2>Help build what we can use together</h2>
    <p>Membership would be free. It would include the Lotusia card, local groups, and browser
      mining on supported devices. The same mining payout rules would apply to everyone.</p>
    <p>If you want to help pay for development, you could give once or choose an amount to give
      each month. We’d show what the money helped build. Monthly supporters could display a
      Sponsor or Patron title, depending on their contribution, or keep it private. It would
      give them the same say as every other member.</p>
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
.event-pass {
  max-width: 30rem;
  border: 1px solid var(--line);
  border-radius: .7rem;
  padding-inline: .8rem;
}
.event-pass summary {
  min-height: 44px;
  padding-block: .55rem;
  cursor: pointer;
}
.pass-body {
  display: flex;
  flex-wrap: wrap;
  gap: .65rem 1rem;
  align-items: flex-start;
  padding: .55rem 0 1rem;
}
.pass-body > div:last-child { flex: 1 1 11rem; }
.pass-body h3, .pass-body p { margin: 0; }
.code-space {
  display: grid;
  place-items: center;
  width: 3.5rem;
  height: 3.5rem;
  border: 1px dashed var(--purple);
  color: var(--purple);
  font-size: .85rem;
  font-weight: 700;
}
</style>
