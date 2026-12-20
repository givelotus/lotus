<script setup>
defineProps({
  progress: { type: Object, required: true },
  live: { type: Boolean, default: false },
});
</script>

<template>
  <section
    v-if="progress?.visible"
    class="snowstorm-stepper"
    :class="{ 'snowstorm-stepper--complete': progress.effectiveStatus === 'confirmed' }"
    aria-label="Payment finality progress"
    data-testid="snowstorm-stepper"
  >
    <div class="snowstorm-stepper-head">
      <span class="snowstorm-live-pill" :class="{ 'is-live': live && progress.shouldPoll }">
        <span class="snowstorm-live-dot" aria-hidden="true"></span>
        {{ progress.shouldPoll ? 'Live status' : 'Finalized' }}
      </span>
      <span class="snowstorm-stepper-summary">{{ progress.summary }}</span>
    </div>

    <ol class="snowstorm-steps" :style="{ '--step-count': progress.steps.length }">
      <li
        v-for="(step, index) in progress.steps"
        :key="step.id"
        class="snowstorm-step"
        :class="`snowstorm-step--${step.state}`"
        :aria-current="step.state === 'active' ? 'step' : undefined"
        :data-step-id="step.id"
        :data-step-state="step.state"
      >
        <div class="snowstorm-step-track" aria-hidden="true">
          <span class="snowstorm-node">
            <svg
              v-if="step.state === 'done'"
              viewBox="0 0 16 16"
              width="12"
              height="12"
              fill="none"
              stroke="currentColor"
              stroke-width="2.4"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M3.5 8.5l3 3 6-6.5" />
            </svg>
            <span v-else-if="step.state === 'active'" class="snowstorm-pulse-core"></span>
            <span v-else class="snowstorm-dot-core"></span>
          </span>
          <span
            v-if="index < progress.steps.length - 1"
            class="snowstorm-connector"
            :class="{
              'is-done': step.state === 'done' && progress.steps[index + 1]?.state !== 'upcoming',
              'is-active': step.state === 'done' && progress.steps[index + 1]?.state === 'active',
            }"
          ></span>
        </div>
        <span class="snowstorm-step-label">{{ step.label }}</span>
      </li>
    </ol>
  </section>
</template>

<style scoped>
.snowstorm-stepper {
  margin: 0 0 .85rem;
  padding: .85rem .95rem;
  border-radius: 14px;
  background: linear-gradient(180deg, rgba(15, 23, 42, 0.72) 0%, rgba(19, 24, 35, 0.92) 100%);
  border: 1px solid rgba(96, 165, 250, 0.28);
  display: grid;
  gap: .75rem;
}
.snowstorm-stepper--complete {
  border-color: rgba(52, 211, 153, 0.35);
  background: linear-gradient(180deg, rgba(6, 78, 59, 0.22) 0%, rgba(19, 24, 35, 0.92) 100%);
}
.snowstorm-stepper-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: .4rem .75rem;
}
.snowstorm-live-pill {
  display: inline-flex;
  align-items: center;
  gap: .38rem;
  padding: .16rem .55rem;
  border-radius: 999px;
  font-size: .72rem;
  font-weight: 700;
  letter-spacing: .02em;
  text-transform: uppercase;
  background: rgba(52, 211, 153, 0.14);
  color: #a7f3d0;
  border: 1px solid rgba(52, 211, 153, 0.3);
}
.snowstorm-live-pill.is-live {
  background: rgba(96, 165, 250, 0.14);
  color: #bfdbfe;
  border-color: rgba(96, 165, 250, 0.34);
}
.snowstorm-live-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
}
.snowstorm-live-pill.is-live .snowstorm-live-dot {
  animation: snowstorm-pulse 1.5s ease-in-out infinite;
}
.snowstorm-stepper-summary {
  font-size: .8rem;
  color: var(--text-secondary);
}
.snowstorm-steps {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(var(--step-count, 3), minmax(0, 1fr));
  gap: .35rem;
}
.snowstorm-step {
  display: grid;
  gap: .42rem;
  min-inline-size: 0;
}
.snowstorm-step-track {
  display: flex;
  align-items: center;
  min-height: 22px;
}
.snowstorm-node {
  flex: 0 0 auto;
  width: 22px;
  height: 22px;
  border-radius: 999px;
  display: inline-grid;
  place-items: center;
  box-sizing: border-box;
  border: 1.5px solid rgba(148, 163, 184, 0.35);
  background: rgba(15, 23, 42, 0.85);
  color: var(--text-secondary);
}
.snowstorm-step--done .snowstorm-node {
  border-color: #34d399;
  background: rgba(52, 211, 153, 0.2);
  color: #34d399;
}
.snowstorm-step--active .snowstorm-node {
  border-color: #60a5fa;
  background: rgba(96, 165, 250, 0.2);
  box-shadow: 0 0 0 4px rgba(96, 165, 250, 0.14);
}
.snowstorm-pulse-core {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #93c5fd;
  animation: snowstorm-pulse 1.5s ease-in-out infinite;
}
.snowstorm-dot-core {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: rgba(148, 163, 184, 0.45);
}
.snowstorm-connector {
  flex: 1 1 auto;
  height: 2px;
  margin-left: .35rem;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.24);
}
.snowstorm-connector.is-done {
  background: linear-gradient(90deg, #34d399, rgba(52, 211, 153, 0.65));
}
.snowstorm-connector.is-active {
  background: linear-gradient(90deg, #34d399, #60a5fa);
}
.snowstorm-step-label {
  font-size: .78rem;
  font-weight: 600;
  line-height: 1.25;
  color: var(--text-secondary);
}
.snowstorm-step--done .snowstorm-step-label {
  color: #d1fae5;
}
.snowstorm-step--active .snowstorm-step-label {
  color: #e0f2fe;
}
@keyframes snowstorm-pulse {
  0%, 100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: .45;
    transform: scale(.82);
  }
}
@media (prefers-reduced-motion: reduce) {
  .snowstorm-live-pill.is-live .snowstorm-live-dot,
  .snowstorm-pulse-core {
    animation: none;
  }
}
</style>
