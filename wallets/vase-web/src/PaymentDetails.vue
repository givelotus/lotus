<script setup>
import CompactAddress from './CompactAddress.vue';
import { formatXpi } from './profile.js';

defineProps({
  payment: { type: Object, required: true },
  network: { type: String, required: true },
});
</script>

<template>
  <dl class="payment-details">
    <div><dt>Network</dt><dd>{{ network }}</dd></div>
    <div class="recipient"><dt>Recipient</dt><dd><CompactAddress :address="payment.recipient" /></dd></div>
    <div><dt>Amount</dt><dd>{{ formatXpi(payment.amountAtoms) }}</dd></div>
    <div><dt>Fee</dt><dd>{{ formatXpi(payment.feeAtoms) }}</dd></div>
    <div class="total"><dt>Total debit</dt><dd>{{ formatXpi(payment.totalAtoms) }}</dd></div>
  </dl>
</template>
