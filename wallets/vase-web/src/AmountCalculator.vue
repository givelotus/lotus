<script setup>
import { ref } from 'vue';

const amount = defineModel({ type: String, required: true });
const open = ref(false);
const expression = ref('');
const error = ref('');
const scale = 1_000_000n;
const keys = ['7','8','9','+','4','5','6','−','1','2','3','×','0','.','⌫','÷'];
const operators = { '+': '+', '−': '-', '×': '*', '÷': '/' };

function start() {
  expression.value = amount.value || '0';
  error.value = '';
  open.value = true;
}

function press(key) {
  error.value = '';
  if (key === '⌫') expression.value = expression.value.slice(0, -1) || '0';
  else if (operators[key]) expression.value = expression.value.replace(/[+*/-]$/, '') + operators[key];
  else if (expression.value.length < 80) {
    const last = expression.value.split(/[+*/-]/).at(-1);
    if (key === '.') {
      if (!last.includes('.')) expression.value += last ? '.' : '0.';
    } else if (last === '0') expression.value = expression.value.slice(0, -1) + key;
    else if (!last.includes('.') || last.split('.')[1].length < 6) expression.value += key;
  }
}

function apply() {
  const parts = expression.value.split(/([+*/-])/);
  if (!parts.every((part, i) => i % 2 || /^\d+(?:\.\d{0,6})?$/.test(part))) {
    error.value = 'Complete the expression.';
    return;
  }
  const atoms = value => {
    const [whole, fraction = ''] = value.split('.');
    return BigInt(whole) * scale + BigInt(fraction.padEnd(6, '0'));
  };
  let numerator = atoms(parts[0]);
  let denominator = 1n;
  for (let i = 1; i < parts.length; i += 2) {
    const operand = atoms(parts[i + 1]);
    switch (parts[i]) {
      case '+': numerator += denominator * operand; break;
      case '-': numerator -= denominator * operand; break;
      case '*': numerator *= operand; denominator *= scale; break;
      case '/':
        if (!operand) { error.value = 'Cannot divide by zero.'; return; }
        numerator *= scale; denominator *= operand; break;
    }
  }
  if (numerator <= 0n || numerator % denominator) {
    error.value = 'Use a positive result exact to six decimals.';
    return;
  }
  const units = numerator / denominator;
  const fraction = (units % scale).toString().padStart(6, '0').replace(/0+$/, '');
  amount.value = (units / scale).toString() + (fraction ? '.' + fraction : '');
  open.value = false;
}
</script>

<template>
  <button v-if="!open" type="button" class="text-button" @click="start">Calculator</button>
  <section v-else aria-label="Amount calculator">
    <output aria-label="Expression">{{ expression }}</output>
    <div class="calculator">
      <button v-for="key in keys" :key="key" type="button" :aria-label="key === '⌫' ? 'Backspace' : undefined" @click="press(key)">{{ key }}</button>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <div class="actions">
      <button type="button" @click="apply">Use amount</button>
      <button type="button" class="secondary" @click="open = false">Close calculator</button>
    </div>
  </section>
</template>

<style scoped>
.calculator { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: .3rem; }
output { overflow-wrap: anywhere; }
</style>
