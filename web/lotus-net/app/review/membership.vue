<script setup>
useHead({ title: 'Lotusia membership preview' })

const title = ref('')
</script>

<template>
  <main id="content" class="article membership">
    <NuxtLink to="/gameplan/#membership">Back to the Gameplan</NuxtLink>
    <h1>Lotusia membership</h1>
    <p>Private design preview.</p>

    <section class="card" aria-labelledby="card-title">
      <div class="card-top">
        <span>Lotusia</span>
        <span class="specimen">Specimen</span>
      </div>
      <div class="card-body">
        <div class="seal"><img src="/assets/lotus-icon.png" alt="" width="52" height="52" /></div>
        <div>
          <h2 id="card-title">Lotusia Citizen</h2>
          <p>Community membership card · Sample</p>
          <p v-if="title">Recognition · {{ title }}</p>
        </div>
      </div>
      <p class="motto">We decide what counts.</p>
    </section>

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
.card {
  max-width: 30rem;
  padding: clamp(1rem, 4vw, 1.6rem);
  border: 1px solid #5d4262;
  border-radius: .8rem;
  background: radial-gradient(ellipse at right bottom, #552849 0, transparent 67%), #291730;
  color: #fff2da;
  box-shadow: inset 0 0 0 .35rem #291730, inset 0 0 0 .4rem #846383;
}
.card-top, .card-body, .pass-body {
  display: flex;
  flex-wrap: wrap;
  gap: .65rem 1rem;
  align-items: center;
}
.card-top {
  justify-content: space-between;
  padding-bottom: .6rem;
  border-bottom: 1px solid #9c7698;
}
.card-top > span:first-child {
  font-size: 1.1rem;
  letter-spacing: .16em;
  text-transform: uppercase;
}
.specimen {
  color: #e7bedb;
  font-size: .8rem;
  letter-spacing: .06em;
  text-transform: uppercase;
}
.card-body { margin: 1.1rem 0; }
.seal {
  display: grid;
  place-items: center;
  width: 4rem;
  height: 4rem;
  border: 1px solid #ac83a5;
  border-radius: 50%;
  background: #f6e9f1;
}
.card h2 {
  color: #fff8e8;
  font-size: clamp(1.55rem, 5vw, 2rem);
  border: 0;
  padding: 0;
  margin: 0;
}
.card p { margin: .3rem 0 0; }
.motto {
  border-top: 1px solid #9c7698;
  padding-top: .6rem;
  color: #e7bedb;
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
