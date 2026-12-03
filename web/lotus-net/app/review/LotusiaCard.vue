<script setup>
defineProps({
  specimen: Boolean,
  recognition: { type: String, default: '' },
})
const titleId = useId()
</script>

<template>
  <section class="card" :aria-labelledby="titleId">
    <div class="card-top">
      <span>Kingdom of Lotus</span>
      <span v-if="specimen" class="specimen">Specimen</span>
    </div>
    <div class="card-body">
      <div class="seal"><img src="/assets/lotus-icon.png" alt="" width="52" height="52" /></div>
      <div>
        <h2 :id="titleId">Lotusia Citizen</h2>
        <p>{{ specimen ? 'Citizenship card · Sample' : 'Citizenship card' }}</p>
        <p v-if="recognition"><template v-if="specimen">Recognition · </template>{{ recognition }}</p>
      </div>
    </div>
    <p class="motto">We decide what counts.</p>
  </section>
</template>

<style scoped>
.card {
  max-width: 30rem;
  padding: clamp(1rem, 4vw, 1.6rem);
  border: 1px solid #997455;
  border-radius: .8rem;
  background:
    repeating-radial-gradient(ellipse at 110% 110%, transparent 0 8px, #f3c78e22 9px 10px, transparent 11px 16px),
    radial-gradient(ellipse at right bottom, #644057 0, transparent 68%), #26192f;
  color: #fff2da;
  box-shadow: inset 0 0 0 .3rem #291730, inset 0 0 0 .36rem #ae845f, 0 .5rem 1.3rem #26192f26;
  overflow-wrap: anywhere;
}
.card-top, .card-body {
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
.card-body { margin: 1.45rem 0; }
.seal {
  display: grid;
  place-items: center;
  width: 4rem;
  height: 4rem;
  border: 2px solid #d3a369;
  border-radius: 50%;
  background: radial-gradient(circle, #fcf1d4, #dac0a0);
  outline: 1px solid #ad7d58;
  outline-offset: .2rem;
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
</style>
