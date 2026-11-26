<script setup>
import { onMounted, ref } from 'vue';
import PaymentDetails from './PaymentDetails.vue';
import { formatXpi } from './profile.js';
import { labAmount, labRecipient, openLabWallet } from './live-wallet.js';

const balance = ref();
const fundingAddress = ref();
const payment = ref();
const receipt = ref();
const busy = ref(false);
const error = ref('');
let wallet;

async function update(action) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    await action();
  } catch (failure) {
    error.value = failure.message;
  } finally {
    busy.value = false;
  }
}

async function sync() {
  await update(async () => {
    wallet ??= await openLabWallet();
    balance.value = await wallet.getBalance();
    fundingAddress.value = wallet.identity.address.raw;
    const transfers = await wallet.getNativeTransfers();
    const sent = transfers.filter((item) => item.direction === 'sent')
      .reduce((latest, item) => !latest || item.recordedAt > latest.recordedAt ? item : latest, null);
    if (sent) {
      const status = await wallet.getNativeTransactionStatus({ txHash: sent.txid });
      receipt.value = { txid: sent.txid, status, payment: details(sent.fee) };
    }
  });
}

const request = { recipient: { raw: labRecipient }, value: labAmount };

function details(feeAtoms) {
  return { recipient: labRecipient, amountAtoms: labAmount, totalAtoms: labAmount + feeAtoms, feeAtoms };
}

async function review() {
  await update(async () => {
    payment.value = details(await wallet.estimateFee(request));
  });
}

async function readReceipt(txid) {
  const status = await wallet.getNativeTransactionStatus({ txHash: txid });
  receipt.value = { ...receipt.value, status };
  const transfers = await wallet.getNativeTransfers();
  const sent = transfers.find((transfer) => transfer.direction === 'sent' && transfer.txid === txid);
  if (sent) receipt.value = { ...receipt.value, payment: details(sent.fee) };
}

async function send() {
  await update(async () => {
    const fee = await wallet.estimateFee(request);
    if (fee !== payment.value.feeAtoms) {
      payment.value = details(fee);
      throw new Error('The fee changed. Review the updated total before sending.');
    }
    try {
      const result = await wallet.sendNative({
        ...request,
        maxFee: fee,
        onSigned: async ({ txHash }) => {
          receipt.value = { txid: txHash, status: 'unknown' };
          payment.value = undefined;
        },
      });
      await readReceipt(result.txHash);
    } catch (failure) {
      if (receipt.value) await readReceipt(receipt.value.txid).catch(() => {});
      throw failure;
    }
  });
}

async function refreshReceipt() {
  await update(() => readReceipt(receipt.value.txid));
}

async function copyFundingAddress() {
  await update(() => navigator.clipboard.writeText(fundingAddress.value));
}

onMounted(sync);
</script>

<template>
  <main class="wallet live-lab">
    <section class="sheet" aria-labelledby="live-heading">
      <p class="fixture">Private lab · Lotus V2 regtest · Disposable funds</p>
      <h1 id="live-heading">Vase live regtest</h1>

      <template v-if="receipt">
        <h2>Chronik receipt</h2>
        <p role="status">
          {{ { pending: 'Accepted in mempool', confirmed: 'Mined', unknown: 'Submission outcome unknown' }[receipt.status] }}
        </p>
        <label for="live-txid">Transaction ID</label>
        <textarea id="live-txid" readonly rows="2" :value="receipt.txid"></textarea>
        <PaymentDetails v-if="receipt.payment" :payment="receipt.payment" />
        <p v-else>Actual fee unavailable. Refresh to check the payment.</p>
        <button type="button" :disabled="busy" @click="refreshReceipt">Refresh receipt</button>
      </template>

      <template v-else-if="payment">
        <h2>Review payment</h2>
        <PaymentDetails :payment="payment" />
        <div class="actions">
          <button type="button" :disabled="busy" @click="send">Send 1 XPI on regtest</button>
          <button class="secondary" type="button" :disabled="busy" @click="payment = undefined">Cancel</button>
        </div>
      </template>

      <template v-else>
        <p v-if="balance !== undefined" id="live-balance">Spendable balance {{ formatXpi(balance) }}</p>
        <p v-else role="status">{{ busy ? 'Checking the isolated node…' : 'The wallet is disconnected.' }}</p>
        <template v-if="fundingAddress">
          <label for="funding-address">Disposable funding address</label>
          <textarea id="funding-address" readonly rows="2" :value="fundingAddress"></textarea>
          <p class="small">Use the isolated node to fund this browser, then refresh the balance.</p>
        </template>
        <div class="actions">
          <button v-if="balance > 0n" type="button" :disabled="busy" @click="review">Review 1 XPI payment</button>
          <button class="secondary" type="button" :disabled="busy" @click="sync">Refresh balance</button>
          <button v-if="fundingAddress" class="secondary" type="button" :disabled="busy" @click="copyFundingAddress">Copy funding address</button>
        </div>
      </template>
      <p v-if="error" role="alert">{{ error }}</p>
    </section>
  </main>
</template>

<style scoped>
.live-lab { padding: 16px; }
.live-lab .sheet { min-height: 0; border-radius: 20px; }
.live-lab h2 { font-size: 1.15rem; }
.live-lab button:disabled { opacity: .55; cursor: wait; }
</style>
