<script setup>
import { computed, nextTick, ref } from 'vue';
import Scanner from './Scanner.vue';
import QRCode from 'qrcode';
import PaymentDetails from './PaymentDetails.vue';
import { formatXpi, makeReceipt, preparePayment, profile, receiveAddress, recipientAddress, startingBalance } from './profile.js';

const approvalSurface = location.protocol === 'chrome-extension:' && location.hash === '#approval';
const screen = ref(approvalSurface ? 'loading' : 'home');
const heading = ref(null);
const balance = ref(startingBalance);
const recipient = ref('');
const amount = ref('');
const error = ref('');
const copyStatus = ref('');
const qr = ref('');
const payment = ref(null);
const receipt = ref(null);
const approval = ref(null);
let sequence = 0;

const title = computed(() => ({
  home: 'Your balance', receive: 'Receive', send: 'Send', review: 'Review payment',
  receipt: 'Payment simulated', loading: 'Opening request', unavailable: 'Request unavailable',
})[screen.value]);

async function show(next) {
  error.value = '';
  copyStatus.value = '';
  screen.value = next;
  await nextTick();
  heading.value?.focus();
}

async function openReceive() {
  show('receive');
  try {
    qr.value = await QRCode.toDataURL(receiveAddress, { errorCorrectionLevel: 'M', width: 256 });
  } catch {
    qr.value = '';
  }
}

async function copyAddress() {
  try {
    await navigator.clipboard.writeText(receiveAddress);
    copyStatus.value = 'Address copied.';
  } catch {
    copyStatus.value = 'Select the address below to copy it.';
  }
}

function setExample() {
  recipient.value = recipientAddress;
  amount.value = '1.00';
  error.value = '';
}

function review() {
  try {
    payment.value = preparePayment(recipient.value, amount.value, balance.value);
    show('review');
  } catch (failure) {
    error.value = failure.message;
  }
}

function simulate() {
  if (screen.value !== 'review') return;
  balance.value -= payment.value.totalAtoms;
  receipt.value = makeReceipt(payment.value, ++sequence);
  recipient.value = '';
  amount.value = '';
  show('receipt');
}

function home() {
  recipient.value = '';
  amount.value = '';
  payment.value = null;
  show('home');
}

const port = approvalSurface ? chrome.runtime.connect({ name: 'vase-approval' }) : null;

if (port) {
  port.onMessage.addListener((message) => {
    if (message.type !== 'review' || screen.value !== 'loading') return;
    approval.value = message;
    payment.value = message.payment;
    show('review');
  });
  port.onDisconnect.addListener(() => show('unavailable'));

}

function decide(approved) {
  if (screen.value !== 'review' || !approval.value) return;
  port.postMessage({ approved });
  show('loading');
}
</script>

<template>
  <main class="wallet">
    <section v-if="screen === 'home'" class="scan-home" aria-labelledby="screen-title">
      <div class="balance-bar">
        <h1 id="screen-title" ref="heading" tabindex="-1">Your balance</h1>
        <p class="balance">{{ formatXpi(balance) }}</p>
        <p class="fixture">Simulated balance · No node connected</p>
      </div>
      <Scanner @recipient="address => { recipient = address; amount = ''; show('send'); }" />
      <div class="wallet-actions">
        <button type="button" @click="show('send')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 21 23 12 2 3v7l15 2-15 2z"/></svg>Send
        </button>
        <button type="button" @click="openReceive">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 2h2v10l4-4 1.5 1.5L12 16l-6.5-6.5L7 8l4 4zM3 14h2v6h14v-6h2v8H3z"/></svg>Receive
        </button>
      </div>
    </section>
    <section v-else class="panel" aria-labelledby="screen-title">
      <header class="toolbar">
        <button v-if="!approvalSurface" aria-label="Back to balance" @click="home">‹</button>
        <h1 id="screen-title" ref="heading" tabindex="-1">{{ title }}</h1>
      </header>
      <p class="fixture">Preview · No node connected</p>
      <template v-if="screen === 'receive'">
        <p class="small muted">Balance {{ formatXpi(balance) }}</p>
        <img v-if="qr" :src="qr" alt="QR code for the example regtest address" class="qr" width="192" height="192">
        <label for="receive-address">Example receive address</label>
        <textarea id="receive-address" :value="receiveAddress" readonly rows="2" @focus="$event.target.select()"></textarea>
        <p v-if="copyStatus" role="status" class="small">{{ copyStatus }}</p>
        <div class="actions">
          <button type="button" @click="copyAddress">Copy address</button>
        </div>
      </template>

      <form v-else-if="screen === 'send'" @submit.prevent="review">
        <p class="muted">This preview accepts the pinned 1 XPI example payment.</p>
        <button type="button" class="text-button" @click="setExample">Use example payment</button>
        <label for="amount">Amount in XPI</label>
        <input id="amount" v-model="amount" type="text" inputmode="decimal" maxlength="12" autocomplete="off"
          :aria-invalid="Boolean(error)" aria-describedby="payment-error" @input="error = ''">
        <label for="recipient">Recipient address</label>
        <textarea id="recipient" v-model="recipient" rows="2" spellcheck="false" autocomplete="off"
          autocapitalize="off" maxlength="90" :aria-invalid="Boolean(error)" aria-describedby="payment-error"
          @input="error = ''"></textarea>
        <p id="payment-error" role="alert" class="error">{{ error }}</p>
        <div class="actions">
          <button type="submit">Review payment</button>
          <button type="button" class="secondary" @click="home">Cancel</button>
        </div>
      </form>

      <template v-else-if="screen === 'review'">
        <div v-if="approval" class="request">
          <p><strong>{{ approval.origin }}</strong> requests one simulated payment.</p>
          <p class="small muted">Approval returns a fixture receipt to this site.</p>
        </div>
        <PaymentDetails :payment="payment" />
        <details>
          <summary>Payment details</summary>
          <p class="small">{{ profile.profile }} · {{ profile.observed_payment.bytes }} reference bytes</p>
          <p class="small">The preview records a local receipt. Broadcast is disabled.</p>
        </details>
        <div v-if="approval" class="actions">
          <button type="button" @click="decide(true)">Approve fixture payment</button>
          <button type="button" class="secondary" @click="decide(false)">Decline</button>
        </div>
        <div v-else class="actions">
          <button type="button" @click="simulate">Simulate payment</button>
          <button type="button" class="secondary" @click="show('send')">Edit payment</button>
          <button type="button" class="text-button" @click="home">Cancel</button>
        </div>
      </template>

      <template v-else-if="screen === 'receipt'">
        <p class="muted">Fixture receipt saved for this session. Broadcast was disabled.</p>
        <PaymentDetails :payment="receipt" />
        <p class="receipt-id">{{ receipt.id }}</p>
      </template>
      <p v-else-if="screen === 'unavailable'" class="muted">Return to the requesting site to start again.</p>
    </section>
  </main>
</template>
