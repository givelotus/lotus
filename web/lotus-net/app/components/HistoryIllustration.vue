<script setup>
defineProps({
  scene: { type: Object, required: true },
})
</script>

<template>
  <figure class="history-illustration" :class="'scene-' + scene.kind">
    <div class="scene-art" :aria-hidden="['artifact', 'exchange', 'fee-split', 'paper', 'overflow-fork', 'redemption-run'].includes(scene.kind) ? undefined : true">
      <img v-if="scene.kind === 'artifact'" :src="'/assets/history/' + scene.image + '.webp'"
        :alt="scene.alt" class="artifact-image" loading="lazy" decoding="async" />
      <div v-else-if="scene.kind === 'motif'" class="motif" :class="'motif-' + scene.motif">
        <div class="motif-drawing"><i></i><i></i><i></i></div>
      </div>
      <div v-else-if="scene.kind === 'portrait'" class="paper-actor">
        <img :src="'/assets/history/' + scene.image + '.webp'" width="220" height="260" alt="" loading="lazy" decoding="async" />
        <div class="actor-body"><i></i><i></i></div>
      </div>
      <div v-else-if="scene.kind === 'paper'" class="scene-paper">
        <span>{{ scene.labels[0] }}</span>
        <strong>{{ scene.labels[1] }}</strong>
        <i></i><i></i><i></i>
      </div>
      <ol v-else-if="scene.kind === 'reward'" class="scene-rewards">
        <li v-for="(label, index) in scene.labels" :key="index" :style="{ '--height': scene.heights[index] }">
          <i></i><span>{{ label }}</span>
        </li>
      </ol>
      <div v-else-if="scene.kind === 'branch'" class="scene-lineage">
        <strong>{{ scene.labels[0] }}</strong>
        <div class="lineage-paths">
          <span v-for="label in scene.labels.slice(1)" :key="label">
            {{ label }}
            <span class="branch-blocks"><i></i><i></i><i></i></span>
          </span>
        </div>
      </div>
      <div v-else-if="scene.kind === 'fee-split'" class="scene-lineage fee-split">
        <strong>{{ scene.label }}</strong>
        <dl class="lineage-paths">
          <div v-for="[part, destination] in scene.paths" :key="part">
            <dt>{{ part }}</dt>
            <dd>{{ destination }}</dd>
          </div>
        </dl>
      </div>
      <div v-else-if="scene.kind === 'overflow-fork'" class="overflow-fork">
        <strong>{{ scene.parent }}</strong>
        <span>{{ scene.split }}</span>
        <ul role="list">
          <li v-for="path in scene.paths" :key="path.label">
            <span>{{ path.label }}</span>
            <strong>{{ path.detail }}</strong>
            <span>{{ path.outcome }}</span>
            <div class="overflow-track" aria-hidden="true"><i></i><i></i><i></i></div>
          </li>
        </ul>
      </div>
      <div v-else-if="scene.kind === 'adoption'" class="adoption-phones"><i v-for="phone in 5" :key="phone"></i></div>
      <ol v-else-if="scene.kind === 'redemption-run'" class="redemption-steps" role="list">
        <li v-for="step in scene.steps" :key="step">{{ step }}</li>
      </ol>
      <div v-else-if="scene.kind === 'pizza'" class="pizza-prop">
        <span class="pizza-price">{{ scene.labels[0] }}</span>
        <div class="pizza-pies"><i></i><i></i></div>
        <strong>{{ scene.labels[1] }}</strong>
      </div>
      <div v-else-if="scene.kind === 'clock'" class="scene-clock">
        <div class="clock-face"></div>
        <strong>{{ scene.labels[0] }}</strong>
        <span>{{ scene.labels[1] }}</span>
      </div>
      <div v-else-if="scene.kind === 'transfer'" class="transfer-path">
        <div class="transfer-track"><strong>{{ scene.labels[1] }}</strong></div>
        <span>{{ scene.labels[0] }}</span>
        <span>{{ scene.labels[2] }}</span>
      </div>
      <div v-else-if="scene.kind === 'pool'" class="pool-diagram">
        <div class="pool-edge"><span>Deposits</span><i></i><i></i><i></i></div>
        <strong>Shared pool</strong>
        <div class="pool-edge"><span>Withdrawals</span><i></i><i></i><i></i></div>
      </div>
      <div v-else-if="scene.kind === 'ballot'" class="ballot-layout">
        <strong>{{ scene.label || 'Industry runoff' }}</strong>
        <span v-for="name in scene.names" :key="name" class="ballot-seat">{{ name }}</span>
      </div>
      <div v-else-if="scene.kind === 'exchange'" class="scene-exchange">
        <span>{{ scene.labels[0] }}</span>
        <strong>{{ scene.labels[1] }}</strong>
        <span>{{ scene.labels[2] }}</span>
      </div>
    </div>
    <figcaption v-if="scene.credit">
      <strong>{{ scene.name }}</strong>
      <small>Photo <a :href="scene.credit[1]">{{ scene.credit[0] }}</a> (cropped),
        <a :href="scene.credit[3]">{{ scene.credit[2] }}</a></small>
    </figcaption>
    <figcaption v-else-if="scene.caption || scene.mark">{{ scene.caption || scene.mark }}</figcaption>
  </figure>
</template>

<style scoped>
.history-illustration { margin: 0; color: var(--timeline-ink); }
.scene-art {
  --scene-ink: #fff0e2;
  --scene-accent: #edb784;
  display: grid;
  place-items: center;
  min-height: clamp(9rem, 18vw, 14rem);
  padding: clamp(.6rem, 2.5vw, 1.5rem);
  border-radius: .8rem;
  color: var(--scene-ink);
  background:
    radial-gradient(ellipse at 40% 120%, #743d66, transparent 74%),
    repeating-linear-gradient(126deg, transparent 0 17px, #ffffff0b 18px 19px),
    #28192d;
  text-align: center;
}
.scene-motif .scene-art {
  min-height: auto;
  padding: .8rem;
  background: #ead7e5;
  color: #734261;
}
.artifact-image {
  display: block;
  width: 100%;
  height: 8rem;
  object-fit: contain;
}
.scene-artifact .scene-art { min-height: 0; padding: .25rem; background: #3b2b3a; }
.overflow-fork { width: min(100%, 22rem); text-align: start; overflow-wrap: anywhere; }
.overflow-fork > strong { display: block; color: var(--scene-accent); }
.overflow-fork ul {
  display: grid;
  gap: .55rem;
  padding: 0 0 0 .7rem;
  margin: .4rem 0 0;
  border-inline-start: 1px solid var(--scene-accent);
  list-style: none;
}
.overflow-fork li { position: relative; display: grid; gap: .2rem; margin: 0; font-size: .88rem; }
.overflow-fork li::before {
  content: '';
  position: absolute;
  inset: .7em 100% auto auto;
  width: .7rem;
  border-block-start: 1px solid var(--scene-accent);
}
.overflow-fork li:first-child strong { color: #ffb8cb; }
.overflow-fork li:last-child strong { color: #d2eccf; }
.adoption-phones { display: flex; gap: clamp(.2rem, 2vw, .65rem); }
.adoption-phones i {
  width: clamp(1rem, 5vw, 2.2rem);
  aspect-ratio: 2 / 3;
  border: 2px solid #e5c5dd;
  border-radius: .3rem;
  background: linear-gradient(#e5c5dd, #e5c5dd) center 84% / .4rem 2px no-repeat;
}
.adoption-phones i:first-child {
  border-color: var(--scene-accent);
  background: linear-gradient(#412538, #412538) center 84% / .4rem 2px no-repeat, var(--scene-accent);
}
.overflow-track {
  display: flex;
  align-items: center;
  gap: .3rem;
  margin: .2rem 0;
  transform-origin: left center;
  transform: scaleX(calc(.25 + .75 * var(--prop-progress, 1)));
}
.overflow-track i { width: .55rem; height: .55rem; border: 1px solid currentColor; border-radius: .12rem; }
.overflow-fork li:first-child .overflow-track { color: #ffb8cb; }
.overflow-fork li:first-child .overflow-track i:last-child { display: none; }
.overflow-fork li:last-child .overflow-track { color: #d2eccf; }
.overflow-fork li:last-child .overflow-track i { background: currentColor; }
@media (prefers-reduced-motion: reduce) { .overflow-track { transform: none; } }
.motif {
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 3.8rem;
}
.motif-drawing { position: relative; display: flex; align-items: center; height: 1.7rem; }
.motif i {
  position: relative;
  display: block;
  width: 1.1rem;
  height: 1.1rem;
  border: 1px solid currentColor;
}
.motif-money i { border-radius: 50%; background: #e6b684; box-shadow: inset 0 0 0 .15rem #f7d7a9; }
.motif-money i + i { margin-inline-start: -.28rem; }
.motif-record i:first-child, .motif-case i:first-child {
  width: 1.35rem;
  height: 1.6rem;
  background: repeating-linear-gradient(0deg, #fbf2e6 0 .3rem, #ba8eaa .3rem .36rem);
  transform: rotate(-12deg);
}
.motif-record i:nth-child(2), .motif-case i:nth-child(2) {
  width: 1.35rem;
  height: 1.6rem;
  margin-inline-start: -.65rem;
  background: #fbf2e6;
  transform: rotate(12deg);
}
.motif-record i:last-child, .motif-case i:last-child {
  position: absolute;
  right: .12rem;
  bottom: .13rem;
  width: .65rem;
  height: .65rem;
  border-radius: 50%;
  background: #bc6d86;
}
.motif-case i:last-child { background: #915482; }
.motif-network .motif-drawing::before {
  position: absolute;
  inset: .8rem 0 auto;
  height: 1px;
  background: currentColor;
  content: '';
}
.motif-network i { width: .65rem; height: .65rem; margin-inline: .2rem; border-radius: .12rem; background: #b881a9; }
.motif-network i:nth-child(2) { background: #e6b684; }
.motif-people i {
  margin-inline: .15rem;
  width: .82rem;
  height: .72rem;
  margin-top: .65rem;
  border-radius: .55rem .55rem .2rem .2rem;
  background: #b881a9;
}
.motif-people i::after {
  position: absolute;
  display: block;
  bottom: 100%;
  left: .15rem;
  width: .45rem;
  height: .45rem;
  border: 1px solid currentColor;
  border-radius: 50%;
  background: #f6d4b4;
  content: '';
}
.scene-portrait .scene-art {
  padding: 0;
  background: none;
}
.paper-actor {
  display: grid;
  justify-items: center;
  transform: rotate(-5deg);
}
.paper-actor img {
  position: relative;
  z-index: 1;
  width: clamp(3rem, 10vw, 6.6rem);
  height: auto;
  border: .23rem solid #f7e5cc;
  border-radius: 48% 47% 42% 45%;
  filter: saturate(.72);
  box-shadow: .12rem .2rem .25rem #29162a4a;
}
.actor-body {
  position: relative;
  width: .22rem;
  height: clamp(2rem, 6vw, 4.3rem);
  margin-top: -.3rem;
  background: currentColor;
  color: var(--actor-ink, #512d51);
}
.actor-body::before, .actor-body::after, .actor-body i {
  position: absolute;
  left: 0;
  width: .22rem;
  height: 62%;
  border-radius: .2rem;
  background: currentColor;
  transform-origin: top;
  content: '';
}
.actor-body::before { top: 28%; transform: rotate(58deg); }
.actor-body::after { top: 28%; transform: rotate(-64deg); }
.actor-body i { top: 82%; transform: rotate(26deg); }
.actor-body i:last-child { transform: rotate(-28deg); }
.scene-portrait .scene-art { padding-block-end: 1rem; }
.scene-portrait figcaption strong, .scene-portrait figcaption small { display: block; }
.scene-portrait figcaption small { margin-block-start: .2rem; }
.scene-art strong { color: inherit; }
.scene-art span, .scene-art strong { overflow-wrap: anywhere; }
figcaption {
  max-width: 39ch;
  margin: .55rem auto 0;
  color: #61465b;
  font-size: .92rem;
  line-height: 1.35;
  text-align: center;
}
.scene-art > .scene-paper {
  display: grid;
  gap: .38rem;
  width: min(100%, 12.5rem);
  padding: .75rem;
  border: 1px solid var(--scene-accent);
  background: #3e2540;
  box-shadow: .38rem .38rem #623953;
  transform: rotate(-4deg);
}
.scene-paper span { font: .82rem ui-monospace, monospace; color: var(--scene-accent); }
.scene-paper strong { line-height: 1.1; }
.scene-paper i { height: 1px; background: #d89bb8; opacity: .65; }
.scene-paper i:last-child { width: 64%; }
.scene-art > .scene-exchange {
  display: flex;
  flex-wrap: wrap;
  gap: .35rem .55rem;
  align-items: center;
  justify-content: center;
  width: 100%;
}
.scene-exchange span {
  padding: .25rem .42rem;
  border: 1px solid #d89bb8;
  border-radius: .38rem;
  font-size: .9rem;
}
.scene-exchange strong {
  color: var(--scene-accent);
  border-block-end: 1px solid currentColor;
  font-size: .92rem;
}
.redemption-steps {
  position: relative;
  display: grid;
  gap: .55rem;
  max-inline-size: 100%;
  list-style: none;
  margin: 0;
  padding: .2rem 0 .2rem .85rem;
  text-align: start;
}
.redemption-steps::before {
  position: absolute;
  inset-block: 0;
  inset-inline-start: 0;
  inline-size: 2px;
  background: var(--scene-accent);
  transform: scaleY(var(--prop-progress, 1));
  transform-origin: top;
  content: '';
}
.redemption-steps li { min-inline-size: 0; overflow-wrap: anywhere; }
.redemption-steps li + li { border-block-start: 1px solid #d89bb87a; padding-block-start: .4rem; }
@media (prefers-reduced-motion: reduce) {
  .redemption-steps::before { transform: none; }
}
.transfer-path, .ballot-layout {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: start;
  gap: .45rem;
  width: min(100%, 18rem);
  font-size: .86rem;
}
.transfer-track, .ballot-layout > strong { grid-column: 1 / -1; }
.transfer-track { position: relative; height: 2.5rem; }
.transfer-track::before {
  content: '';
  position: absolute;
  inset: auto 25% .25rem;
  border-block-end: 1px solid var(--scene-accent);
}
.transfer-track::after {
  content: '';
  position: absolute;
  inset: auto 25% .12rem auto;
  width: .24rem;
  height: .24rem;
  border: solid var(--scene-accent);
  border-width: 1px 1px 0 0;
  transform: rotate(45deg);
}
.transfer-track > strong {
  position: absolute;
  inset-block-end: .65rem;
  left: calc(25% + 50% * var(--prop-progress, 1));
  transform: translateX(-50%);
  color: var(--scene-accent);
  white-space: nowrap;
}
.transfer-path > span, .ballot-seat {
  padding: .3rem .25rem;
  border: 1px solid #d89bb8;
  border-radius: .38rem;
}
.pool-diagram {
  display: grid;
  justify-items: center;
  gap: .55rem;
  width: 100%;
}
.pool-edge {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  justify-items: center;
  gap: .35rem;
  width: min(100%, 9rem);
  font-size: .8rem;
}
.pool-edge > span { grid-column: 1 / -1; }
.pool-edge:last-child > span { grid-row: 2; }
.pool-edge > i {
  width: .6rem;
  height: .6rem;
  border: 1px solid var(--scene-accent);
  border-radius: 50%;
  background: var(--scene-accent);
  transform: translateY(calc((1 - var(--prop-progress, 1)) * -1rem));
  opacity: calc(.35 + .65 * var(--prop-progress, 1));
}
.pool-edge:last-child > i {
  background: transparent;
  transform: translateY(calc((1 - var(--prop-progress, 1)) * 1rem));
}
.pool-diagram > strong {
  width: min(100%, 12rem);
  border: 1px dashed var(--scene-accent);
  border-radius: .4rem;
  padding: .35rem .6rem;
  color: var(--scene-accent);
}
.ballot-layout > strong { color: var(--scene-accent); }
.ballot-seat {
  margin-block-start: .75rem;
  transform: translateY(calc((1 - var(--prop-progress, 1)) * .65rem));
}
.ballot-seat + .ballot-seat { transform: translateY(calc((1 - var(--prop-progress, 1)) * 1.15rem)); }
.scene-lineage { width: min(100%, 17rem); }
.scene-lineage > strong { display: block; line-height: 1.15; }
.lineage-paths {
  position: relative;
  display: flex;
  justify-content: center;
  gap: .6rem;
  margin-top: 1.55rem;
}
.lineage-paths::before {
  position: absolute;
  bottom: 100%;
  left: 50%;
  height: .65rem;
  border-inline-start: 1px solid var(--scene-accent);
  content: '';
}
.lineage-paths > span, .fee-split .lineage-paths > div {
  position: relative;
  flex: 1;
  padding: .35rem;
  border: 1px solid var(--scene-accent);
  border-radius: .4rem;
  font-size: .9rem;
  line-height: 1.2;
}
.scene-branch .lineage-paths > span::before, .fee-split .lineage-paths > div::before {
  position: absolute;
  bottom: 100%;
  left: 50%;
  right: -.35rem;
  height: .65rem;
  border: solid var(--scene-accent);
  border-width: 1px 0 0 1px;
  content: '';
}
.scene-branch .lineage-paths > span:last-child::before, .fee-split .lineage-paths > div:last-child::before {
  left: -.4rem;
  right: 50%;
  border-width: 1px 1px 0 0;
}
.fee-split { container: fee-split / inline-size; }
.fee-split .lineage-paths { margin-block-end: 0; }
.fee-split .lineage-paths > div { min-inline-size: 0; overflow-wrap: anywhere; }
.fee-split dt { color: var(--scene-accent); font-weight: 700; }
.fee-split dd { margin: .3em 0 0; }
@container fee-split (max-width: 11rem) {
  .fee-split .lineage-paths {
    display: grid;
    margin-block-start: .65rem;
    padding-inline-start: .55rem;
    border-inline-start: 1px solid var(--scene-accent);
  }
  .fee-split .lineage-paths::before, .fee-split .lineage-paths > div::before { content: none; }
}

.branch-blocks {
  display: flex;
  justify-content: center;
  gap: .2rem;
  margin-top: .35rem;
}
.branch-blocks i {
  width: .65em;
  aspect-ratio: 1;
  background: #c991b9;
}
.lineage-paths > span:nth-child(2) .branch-blocks i { background: var(--scene-accent); }
.pizza-prop { display: grid; justify-items: center; gap: .4rem; }
.pizza-price { color: var(--scene-accent); font-weight: 750; }
.pizza-pies {
  display: flex;
  justify-content: center;
  padding-inline: .75rem;
}
.pizza-pies i {
  width: clamp(2.7rem, 9vw, 4.4rem);
  aspect-ratio: 1;
  border: .24rem solid #b96841;
  border-radius: 50%;
  background:
    radial-gradient(circle at 29% 30%, #b4454c 0 9%, transparent 10%),
    radial-gradient(circle at 72% 35%, #b4454c 0 9%, transparent 10%),
    radial-gradient(circle at 53% 61%, #b4454c 0 9%, transparent 10%),
    radial-gradient(circle at 26% 73%, #b4454c 0 8%, transparent 9%),
    radial-gradient(circle at 77% 73%, #b4454c 0 8%, transparent 9%),
    #f4b454;
  box-shadow: 0 .25rem 0 #7c3f42, 0 .4rem .45rem #20111d77;
}
.pizza-pies i + i { margin-inline-start: -.65rem; margin-block-start: .45rem; }
.scene-art > .scene-clock { display: grid; justify-items: center; gap: .22rem; }
.clock-face {
  position: relative;
  width: 3.3rem;
  aspect-ratio: 1;
  border: .18rem solid var(--scene-accent);
  border-radius: 50%;
}
.clock-face::before, .clock-face::after {
  position: absolute;
  left: 50%;
  bottom: 50%;
  width: 2px;
  height: .9rem;
  background: var(--scene-accent);
  transform-origin: bottom;
  content: '';
}
.clock-face::after { height: 1.12rem; transform: rotate(116deg); }
.scene-clock strong { font-size: 1.35rem; font-variant-numeric: tabular-nums; }
.scene-clock span { font-size: .9rem; }
.scene-rewards {
  display: flex;
  gap: clamp(.16rem, 1vw, .7rem);
  justify-content: space-between;
  width: min(100%, 16rem);
  margin: 0;
  padding: 0;
  list-style: none;
}
.scene-rewards li { display: grid; flex: 1; grid-template-rows: 4.4rem auto; gap: .3rem; }
.scene-rewards i {
  align-self: end;
  height: calc(100% * var(--height));
  border-radius: .24rem .24rem 0 0;
  background: linear-gradient(0deg, #b879ac, var(--scene-accent));
}
.scene-rewards span { font-size: .84rem; }
</style>
