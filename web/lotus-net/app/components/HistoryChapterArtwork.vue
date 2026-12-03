<script setup>
defineProps({
  artwork: { type: Object, required: true },
})
</script>

<template>
  <figure class="chapter-art" :data-chapter-art="artwork.kind"
    :role="artwork.kind === 'plate' ? undefined : 'img'"
    :aria-label="artwork.kind === 'plate' ? undefined : artwork.description">
    <template v-if="artwork.kind === 'plate'">
      <img :src="'/assets/history/' + artwork.image + '.webp'" :alt="artwork.description"
        width="1120" :height="artwork.height" loading="lazy" decoding="async" />
      <figcaption>{{ artwork.caption }}</figcaption>
    </template>

    <div v-else-if="artwork.kind === 'flow'" class="flow" aria-hidden="true">
      <template v-for="([label, detail], index) in artwork.steps" :key="label">
        <span v-if="index" class="flow-arrow">→</span>
        <div class="flow-step">
          <strong>{{ label }}</strong>
          <small>{{ detail }}</small>
        </div>
      </template>
    </div>

    <div v-else-if="artwork.kind === 'compare'" class="chart" aria-hidden="true">
      <div v-for="([label, value, width], index) in artwork.bars" :key="label" class="chart-row">
        <span>{{ label }}</span><strong>{{ value }}</strong>
        <span class="bar-track"><i :style="{ '--bar-width': width + '%' }" :class="{ comparison: index > 0 }"></i></span>
      </div>
    </div>

    <div v-else-if="artwork.kind === 'fork'" class="fork" aria-hidden="true">
      <div class="fork-root">{{ artwork.root }}</div>
      <div class="fork-paths">
        <div v-for="[label, detail] in artwork.paths" :key="label" class="fork-option">
          <strong>{{ label }}</strong>
          <small>{{ detail }}</small>
        </div>
      </div>
    </div>

    <div v-else-if="artwork.kind === 'ledger'" class="ledger" aria-hidden="true">
      <div class="ledger-head">{{ artwork.heading }}</div>
      <div v-for="[label, detail] in artwork.rows" :key="label" class="ledger-row">
        <span>{{ label }}</span><strong>{{ detail }}</strong>
      </div>
    </div>

    <div v-else-if="artwork.kind === 'poll'" class="poll" aria-hidden="true">
      <div class="poll-rounds">
        <div v-for="([label, votes], index) in artwork.rounds" :key="label" class="poll-round">
          <span>{{ label }}</span>
          <div class="poll-votes">
            <span v-for="(vote, peer) in votes" :key="peer" :class="{ vote: true, 'vote-agrees': vote }">{{ vote ? '✓' : '−' }}</span>
          </div>
          <span v-if="index < artwork.rounds.length - 1" class="poll-arrow">→</span>
        </div>
      </div>
      <strong>{{ artwork.outcome }}</strong>
    </div>

    <div v-else-if="artwork.kind === 'split'" class="split" aria-hidden="true">
      <strong>{{ artwork.heading }}</strong>
      <div class="split-track">
        <i v-for="([label, share]) in artwork.shares" :key="label" :style="{ flexBasis: share + '%' }"></i>
      </div>
      <div class="split-key">
        <span v-for="[label, share] in artwork.shares" :key="label"><i></i>{{ share }}% {{ label }}</span>
      </div>
    </div>
  </figure>
</template>

<style scoped>
.chapter-art {
  --art-paper: #fff2e2;
  --art-gold: #ffd798;
  --art-pink: #e0a7cf;
  --art-text: #332238;
  --art-edge: #a97998;
  display: grid;
  place-items: center;
  min-inline-size: 0;
  min-block-size: 7rem;
  margin: 1rem 0;
  padding: clamp(.55rem, 2vw, 1rem);
  border: 1px solid #62425d;
  border-radius: .8rem;
  background:
    radial-gradient(ellipse at 48% 123%, #6c3e5e, transparent 77%),
    repeating-linear-gradient(126deg, transparent 0 16px, #ffffff09 17px 18px),
    #2f2136;
  color: var(--art-paper);
  font: 630 .8rem/1.25 system-ui, sans-serif;
  font-variant-numeric: tabular-nums;
}

.chapter-art[data-chapter-art="plate"] {
  gap: .35rem;
  padding: 0 0 .45rem;
  overflow: clip;
  text-align: center;
}
.chapter-art img { display: block; inline-size: 100%; block-size: auto; }
.chapter-art figcaption { padding-inline: .5rem; }

.flow { display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: .45rem; max-inline-size: 100%; }
.flow-step {
  display: grid;
  gap: .2rem;
  max-inline-size: 9rem;
  min-inline-size: 0;
  padding: .5rem .55rem;
  border: 1px solid var(--art-edge);
  border-radius: .36rem .65rem .36rem .36rem;
  background: #5e3956;
  text-align: center;
}
.flow-step:last-child { border-color: var(--art-gold); background: var(--art-paper); color: var(--art-text); }
.flow-step small, .fork-option small { font: inherit; font-size: .85em; font-weight: 500; }
.flow-arrow, .poll-arrow { color: var(--art-gold); font-size: 1.15rem; line-height: 1; }

.chart { display: grid; gap: .55rem; inline-size: min(100%, 19rem); }
.chart-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: baseline; gap: .22rem .55rem; }
.chart-row strong { color: var(--art-gold); }
.bar-track { grid-column: 1 / -1; block-size: .5rem; border-radius: 1rem; background: #66445f; }
.bar-track i { display: block; inline-size: var(--bar-width); block-size: 100%; border-radius: inherit; background: var(--art-gold); }
.bar-track i.comparison { background: var(--art-pink); }

.fork { display: grid; justify-items: center; gap: .75rem; inline-size: min(100%, 19rem); }
.fork-root { position: relative; padding: .25rem .55rem; border: 1px solid var(--art-edge); border-radius: 1rem; text-align: center; }
.fork-root::after {
  position: absolute;
  inset: 100% auto auto 50%;
  block-size: .4rem;
  border-inline-start: 1px solid var(--art-pink);
  content: '';
}
.fork-paths {
  position: relative;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: .5rem;
  inline-size: 100%;
}
.fork-paths::before {
  position: absolute;
  inset: -.4rem 25% auto;
  block-size: .4rem;
  border: 1px solid var(--art-pink);
  border-block-end: 0;
  content: '';
}
.fork-option { display: grid; place-content: center; gap: .15rem; padding: .34rem; border-radius: .3rem; background: var(--art-paper); color: var(--art-text); text-align: center; }
.fork-option + .fork-option { background: #ecd3e5; }

.ledger {
  inline-size: min(100%, 19rem);
  padding: .42rem .6rem;
  border-inline-start: .22rem solid var(--art-gold);
  border-radius: .25rem .65rem .25rem .25rem;
  background: var(--art-paper);
  color: var(--art-text);
}
.ledger-head { border-block-end: 2px solid #915578; padding-block-end: .2rem; font-weight: 800; }
.ledger-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: .55rem; border-block-end: 1px solid #dfc4cb; padding-block: .22rem; }
.ledger-row:last-child { border-block-end: 0; }

.poll { display: grid; justify-items: center; gap: .55rem; max-inline-size: 100%; text-align: center; }
.poll-rounds { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: .6rem; }
.poll-round { position: relative; display: grid; gap: .25rem; padding-inline-end: .25rem; }
.poll-round:not(:last-child) { padding-inline-end: 1.2rem; }
.poll-round .poll-arrow { position: absolute; inset-inline-end: -.1rem; inset-block-end: .08rem; }
.poll-votes { display: flex; justify-content: center; gap: .15rem; }
.vote { display: grid; place-items: center; inline-size: clamp(.55rem, 4vw, 1rem); aspect-ratio: 1; font-size: .68em; border: 1px solid var(--art-edge); border-radius: 50%; background: #64405c; }
.vote-agrees { background: var(--art-gold); color: var(--art-text); border-color: var(--art-gold); }

.split { display: grid; gap: .55rem; inline-size: min(100%, 19rem); text-align: center; }
.split-track { display: flex; block-size: .8rem; overflow: hidden; border-radius: .3rem; }
.split-track i, .split-key i { background: var(--art-pink); }
.split-track i + i, .split-key span + span i { background: var(--art-gold); }
.split-key { display: flex; flex-wrap: wrap; justify-content: center; gap: .3rem .85rem; }
.split-key i { display: inline-block; inline-size: .6rem; block-size: .6rem; margin-inline-end: .3rem; border-radius: .1rem; }
</style>
