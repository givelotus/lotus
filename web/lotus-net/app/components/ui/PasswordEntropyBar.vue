<script setup>
import { computed } from 'vue'

const props = defineProps({
  password: { type: String, default: '' },
})

const metrics = computed(() => {
  const pw = props.password || ''
  if (!pw.length) return { bits: 0, score: 0, label: '', tone: 'empty' }
  let pool = 0
  if (/[a-z]/.test(pw)) pool += 26
  if (/[A-Z]/.test(pw)) pool += 26
  if (/\d/.test(pw)) pool += 10
  if (/[^a-zA-Z0-9\s]/.test(pw)) pool += 32
  if (/\s/.test(pw)) pool += 1
  if (pool === 0) pool = 26
  const uniqueChars = new Set(pw).size
  const repetitionPenalty = uniqueChars <= 3 ? 0.35 : uniqueChars < pw.length * 0.5 ? 0.65 : 1
  const bits = Math.round(pw.length * Math.log2(pool) * repetitionPenalty)
  if (pw.length < 12 || bits < 40) return { bits, score: 1, label: 'Weak', tone: 'weak' }
  if (bits < 60) return { bits, score: 2, label: 'Fair', tone: 'fair' }
  if (bits < 80) return { bits, score: 3, label: 'Good', tone: 'good' }
  return { bits, score: 4, label: 'Strong', tone: 'strong' }
})
</script>

<template>
  <div v-if="password.length > 0" class="pw-entropy" aria-live="polite">
    <div class="pw-entropy-bars" aria-hidden="true">
      <span
        v-for="idx in 4"
        :key="idx"
        class="pw-entropy-seg"
        :class="idx <= metrics.score ? `is-${metrics.tone}` : ''"
      />
    </div>
    <div class="pw-entropy-meta">
      <span class="pw-entropy-label" :class="`is-${metrics.tone}`">{{ metrics.label }}</span>
      <span class="pw-entropy-bits">~{{ metrics.bits }} bits</span>
    </div>
  </div>
</template>

<style scoped>
.pw-entropy {
  display: grid;
  gap: 0.3rem;
  margin-top: 0.25rem;
}
.pw-entropy-bars {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 0.3rem;
}
.pw-entropy-seg {
  height: 4px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.12);
  transition: background-color 140ms ease;
}
.pw-entropy-seg.is-weak { background: #dc2626; }
.pw-entropy-seg.is-fair { background: #d97706; }
.pw-entropy-seg.is-good { background: #2563eb; }
.pw-entropy-seg.is-strong { background: #059669; }
.pw-entropy-meta {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 0.8rem;
  color: var(--ink-muted, #52525b);
}
.pw-entropy-label { font-weight: 600; }
.pw-entropy-label.is-weak { color: #b91c1c; }
.pw-entropy-label.is-fair { color: #b45309; }
.pw-entropy-label.is-good { color: #1d4ed8; }
.pw-entropy-label.is-strong { color: #047857; }
</style>
