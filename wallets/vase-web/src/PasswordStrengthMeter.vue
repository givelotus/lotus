<script setup>
import { computed } from 'vue';
import { estimatePasswordStrength } from './password-strength.js';

const props = defineProps({
  password: { type: String, default: '' },
  minLength: { type: Number, default: 12 },
});

const strength = computed(() => estimatePasswordStrength(props.password, props.minLength));
</script>

<template>
  <div class="pw-meter" :class="'is-' + strength.tier" data-testid="password-strength-meter">
    <div class="pw-meter-bars" aria-hidden="true">
      <span v-for="step in 4" :key="step" class="pw-meter-bar" :class="{ filled: strength.level >= step }"></span>
    </div>
    <p class="pw-meter-label" role="status" aria-live="polite">{{ strength.label }}</p>
  </div>
</template>

<style scoped>
.pw-meter {
  display: grid;
  gap: .3rem;
  margin: -.15rem 0 .25rem;
}
.pw-meter-bars {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: .3rem;
  height: 4px;
}
.pw-meter-bar {
  border-radius: 999px;
  background: var(--border-subtle);
  transition: background-color 180ms ease;
}
.pw-meter.is-short .pw-meter-bar.filled,
.pw-meter.is-weak .pw-meter-bar.filled {
  background: #f87171;
}
.pw-meter.is-fair .pw-meter-bar.filled {
  background: #fbbf24;
}
.pw-meter.is-good .pw-meter-bar.filled {
  background: #38bdf8;
}
.pw-meter.is-strong .pw-meter-bar.filled {
  background: var(--status-ok, #34d399);
}
.pw-meter-label {
  margin: 0;
  min-height: 1.15rem;
  font-size: .8rem;
  font-weight: 500;
  color: var(--text-secondary);
}
.pw-meter.is-short .pw-meter-label,
.pw-meter.is-weak .pw-meter-label {
  color: #fca5a5;
}
.pw-meter.is-fair .pw-meter-label {
  color: #fcd34d;
}
.pw-meter.is-good .pw-meter-label {
  color: #7dd3fc;
}
.pw-meter.is-strong .pw-meter-label {
  color: var(--status-ok, #34d399);
}
</style>
