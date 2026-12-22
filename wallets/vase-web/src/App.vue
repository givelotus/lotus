<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import AmountCalculator from './AmountCalculator.vue';
import ActivityList from './ActivityList.vue';
import { readActivity } from './activity.js';
import { mobile, showCamera } from './mobile-camera.js';
import Scanner from './Scanner.vue';
import ReceiveAddress from './ReceiveAddress.vue';
import PaymentDetails from './PaymentDetails.vue';
import { formatXpi, makeReceipt, preparePayment, profile, receiveAddress, recipientAddress, startingBalance } from './profile.js';

const STORAGE_KEY = 'vase-practice-wallet-v1';

function loadPracticeState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      !parsed || typeof parsed !== 'object'
      || typeof parsed.balance !== 'number' || !Number.isFinite(parsed.balance) || parsed.balance < 0
      || !Array.isArray(parsed.receipts)
      || typeof parsed.sequence !== 'number' || !Number.isInteger(parsed.sequence) || parsed.sequence < 0
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

const extensionSurface = location.protocol === 'chrome-extension:';
const approvalSurface = extensionSurface && location.hash === '#approval';
const savedState = approvalSurface ? null : loadPracticeState();
const screen = ref(approvalSurface ? 'loading' : 'home');
const heading = ref(null);
const panel = ref(null);
const balance = ref(savedState ? savedState.balance : startingBalance);
const recipient = ref('');
const amount = ref('');
const error = ref('');
const payment = ref(null);
const receipt = ref(null);
const receipts = ref(savedState ? savedState.receipts : []);
const confirmingReset = ref(false);
const receiptReturnScreen = ref('home');
const activity = computed(() => readActivity(receipts.value.map(row => ({
  txid: row.id, direction: 'sent', state: row.status, value: row.amountAtoms,
  recipient: row.recipient, recordedAt: row.recordedAt,
}))));
const approval = ref(null);
let sequence = savedState ? savedState.sequence : 0;

function savePracticeState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      balance: balance.value,
      receipts: receipts.value,
      sequence,
    }));
  } catch {
    // Ignore storage failures in restricted contexts.
  }
}

function clearPracticeState() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage failures in restricted contexts.
  }
}

const title = computed(() => ({
  home: 'Your balance', receive: 'Receive', send: 'Send', review: 'Review payment',
  settings: 'Settings', history: 'Activity', receipt: 'Payment simulated', loading: 'Opening request', unavailable: 'Request unavailable',
})[screen.value]);

const backLabel = computed(() => (
  screen.value === 'receipt' && receiptReturnScreen.value === 'history'
    ? 'Back to activity'
    : 'Back to balance'
));

async function show(next) {
  error.value = '';
  confirmingReset.value = false;
  screen.value = next;
  await nextTick();
  if (next === 'home') heading.value?.focus();
  else panel.value?.focus();
}

function setExample() {
  recipient.value = recipientAddress;
  amount.value = '1.00';
  error.value = '';
}

function review() {
  try {
    payment.value = preparePayment(recipient.value, amount.value, balance.value);
    void show('review');
  } catch (failure) {
    error.value = failure.message;
  }
}

function simulate() {
  if (screen.value !== 'review') return;
  balance.value -= payment.value.totalAtoms;
  receipt.value = makeReceipt(payment.value, ++sequence);
  receipts.value.push({ ...receipt.value, recordedAt: sequence });
  savePracticeState();
  recipient.value = '';
  amount.value = '';
  receiptReturnScreen.value = 'home';
  void show('receipt');
}

function openReceipt(id) {
  receipt.value = receipts.value.find(row => row.id === id);
  receiptReturnScreen.value = 'history';
  void show('receipt');
}

function home() {
  recipient.value = '';
  amount.value = '';
  payment.value = null;
  confirmingReset.value = false;
  receiptReturnScreen.value = 'home';
  void show('home');
}

function goBack() {
  if (screen.value === 'receipt' && receiptReturnScreen.value === 'history') {
    void show('history');
    return;
  }
  home();
}

function resetWallet() {
  balance.value = startingBalance;
  receipts.value = [];
  sequence = 0;
  confirmingReset.value = false;
  clearPracticeState();
  home();
}

function onKeydown(event) {
  if (event.key !== 'Escape' || approvalSurface || screen.value === 'home') return;
  event.preventDefault();
  if (screen.value === 'settings' && confirmingReset.value) {
    confirmingReset.value = false;
    return;
  }
  goBack();
}

onMounted(() => window.addEventListener('keydown', onKeydown));
onUnmounted(() => window.removeEventListener('keydown', onKeydown));

const port = approvalSurface ? chrome.runtime.connect({ name: 'vase-approval' }) : null;

if (port) {
  port.onMessage.addListener((message) => {
    if (message.type !== 'review' || screen.value !== 'loading') return;
    approval.value = message;
    payment.value = message.payment;
    void show('review');
  });
  port.onDisconnect.addListener(() => show('unavailable'));

}

function decide(approved) {
  if (screen.value !== 'review' || !approval.value) return;
  port.postMessage({ approved });
  void show('loading');
}
</script>

<template>
  <main class="wallet" :class="{ 'extension-wallet': extensionSurface }">
    <section v-if="screen === 'home'" class="scan-home" aria-labelledby="screen-title">
      <div class="balance-bar">
        <h1 id="screen-title" ref="heading" tabindex="-1">Your balance</h1>
        <p class="balance">{{ formatXpi(balance) }}</p>
        <p class="fixture">Practice balance · No real money</p>
      </div>
      <Scanner v-if="showCamera" @recipient="address => { recipient = address; amount = ''; show('send'); }" />
      <div v-else></div>
      <div class="wallet-actions practice-actions">
        <button type="button" @click="show('send')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 21 23 12 2 3v7l15 2-15 2z"/></svg>Send
        </button>
        <button type="button" @click="show('receive')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 2h2v10l4-4 1.5 1.5L12 16l-6.5-6.5L7 8l4 4zM3 14h2v6h14v-6h2v8H3z"/></svg>Receive
        </button>
        <button type="button" @click="show('history')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 3a9 9 0 1 0 8.95 10h-2.02A7 7 0 1 1 13 5c1.93 0 3.68.79 4.95 2.05L15 10h7V3l-2.64 2.64A8.96 8.96 0 0 0 13 3zm-1 5v5l4.25 2.52.75-1.23-3.5-2.04V8H12z"/></svg>Activity
        </button>
        <button type="button" @click="show('settings')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19.14 12.94c.04-.31.06-.63.06-.94s-.02-.63-.06-.94l2.03-1.58a.5.5 0 0 0 .12-.64l-1.92-3.32a.5.5 0 0 0-.6-.22l-2.39.96a7.1 7.1 0 0 0-1.63-.94l-.36-2.54a.49.49 0 0 0-.49-.42h-3.84a.49.49 0 0 0-.49.42l-.36 2.54c-.58.23-1.12.55-1.63.94l-2.39-.96a.5.5 0 0 0-.6.22L2.71 8.84a.5.5 0 0 0 .12.64l2.03 1.58c-.04.31-.06.63-.06.94s.02.63.06.94l-2.03 1.58a.5.5 0 0 0-.12.64l1.92 3.32c.13.22.39.3.6.22l2.39-.96c.51.39 1.05.71 1.63.94l.36 2.54c.04.24.25.42.49.42h3.84c.24 0 .45-.18.49-.42l.36-2.54c.58-.23 1.12-.55 1.63-.94l2.39.96c.22.09.47 0 .6-.22l1.92-3.32a.5.5 0 0 0-.12-.64l-2.03-1.58zM12 15.6a3.6 3.6 0 1 1 0-7.2 3.6 3.6 0 0 1 0 7.2z"/></svg>Settings
        </button>
      </div>
    </section>
    <section v-else ref="panel" class="panel" tabindex="-1" aria-labelledby="screen-title">
      <header class="toolbar">
        <button v-if="!approvalSurface" type="button" :aria-label="backLabel" @click="goBack">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M15 18l-6-6 6-6" />
          </svg>
        </button>
        <h1 id="screen-title" ref="heading" tabindex="-1">{{ title }}</h1>
      </header>
      <p class="fixture">Preview · No node connected</p>
      <template v-if="screen === 'receive'">
        <ReceiveAddress :address="receiveAddress" label="Practice address · Do not send funds"
          qr-label="QR code for the practice address" />
      </template>

      <form v-else-if="screen === 'send'" @submit.prevent="review">
        <p class="muted">Choose “Use example payment” to fill in the recipient and 1 XPI amount.</p>
        <button type="button" class="text-button" @click="setExample">Use example payment</button>
        <label for="amount">Amount in XPI</label>
        <input id="amount" v-model="amount" type="text" inputmode="decimal" maxlength="12" autocomplete="off"
          placeholder="1.00" :aria-invalid="Boolean(error)" aria-describedby="payment-error" @input="error = ''">
        <AmountCalculator v-if="mobile" v-model="amount" />
        <label for="recipient">Recipient address</label>
        <textarea id="recipient" v-model="recipient" rows="2" spellcheck="false" autocomplete="off"
          autocapitalize="off" maxlength="90" placeholder="rxpi1..." :aria-invalid="Boolean(error)"
          aria-describedby="payment-error" @input="error = ''"></textarea>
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
        <PaymentDetails :payment="payment" network="Practice wallet · Simulated XPI" allow-full-address />
        <details>
          <summary>Payment details</summary>
          <p class="small">Lotus practice wallet · {{ profile.observed_payment.bytes }} reference bytes</p>
          <p class="small">Practice mode records a local receipt. No transaction is broadcast.</p>
        </details>
        <div v-if="approval" class="actions">
          <button type="button" @click="decide(true)">Approve fixture payment</button>
          <button type="button" class="secondary" @click="decide(false)">Decline</button>
        </div>
        <div v-else class="actions">
          <button type="button" @click="simulate">Simulate payment</button>
          <button type="button" class="secondary" @click="show('send')">Edit payment</button>
          <button type="button" class="secondary" @click="home">Cancel</button>
        </div>
      </template>

      <div v-else-if="screen === 'settings'">
        <p>Practice wallet · Simulated XPI</p>
        <div v-if="confirmingReset" class="reset-confirm">
          <p class="muted">Reset balance to {{ formatXpi(startingBalance) }} and clear practice activity?</p>
          <div class="actions">
            <button type="button" @click="resetWallet">Confirm reset</button>
            <button type="button" class="secondary" @click="confirmingReset = false">Cancel</button>
          </div>
        </div>
        <button v-else type="button" @click="confirmingReset = true">Reset practice wallet</button>
      </div>
      <ActivityList v-else-if="screen === 'history'" :records="activity" @open="openReceipt" />
      <template v-else-if="screen === 'receipt'">
        <p class="muted">Practice payment complete. Return to your balance to see the updated balance, or reset in Settings to start over.</p>
        <PaymentDetails :payment="receipt" network="Practice wallet · Simulated XPI" allow-full-address />
        <p class="receipt-id">{{ receipt.id }}</p>
      </template>
      <p v-else-if="screen === 'unavailable'" class="muted">Return to the requesting site to start again.</p>
    </section>
  </main>
</template>
