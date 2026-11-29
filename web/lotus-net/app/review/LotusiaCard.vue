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
      <span>Lotusia</span>
      <span v-if="specimen" class="specimen">Specimen</span>
    </div>
    <div class="card-body">
      <div class="seal"><img src="/assets/lotus-icon.png" alt="" width="52" height="52" /></div>
      <div>
        <h2 :id="titleId">{{ specimen ? 'Lotusia Citizen' : 'Lotusia member' }}</h2>
        <p>{{ specimen ? 'Community membership card · Sample' : 'Community membership card' }}</p>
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
  border: 1px solid #5d4262;
  border-radius: .8rem;
  background: radial-gradient(ellipse at right bottom, #552849 0, transparent 67%), #291730;
  color: #fff2da;
  box-shadow: inset 0 0 0 .35rem #291730, inset 0 0 0 .4rem #846383;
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
</style>
