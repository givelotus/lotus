<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { LotusV2SnapshotExpired } from '#frank-lotus-wallet/chronik.ts';
import { LotusV2FeeChangedError } from '#frank-lotus-wallet/wallet.ts';
import PaymentDetails from './PaymentDetails.vue';
import ReceiveAddress from './ReceiveAddress.vue';
import AmountCalculator from './AmountCalculator.vue';
import ActivityList from './ActivityList.vue';
import { readActivity } from './activity.js';
import { mobile, showCamera } from './mobile-camera.js';
import Scanner from './Scanner.vue';
import { formatXpi } from './profile.js';
import { parseLiveAmount, parseLiveRecipient, paymentDetails, receiptDetails } from './live-payment.js';
import { openVaseWallet, paymentChain } from './live-wallet.js';
import { explorerOrigin, hostedPayments, networkLabel, networkName } from './wallet-profile.js';

const props = defineProps({ seed: { type: Uint8Array, required: true } });
const emit = defineEmits(['busy-change', 'leave-settings']);
const title = ref(null);
const entry = window.location.hash;
const reportedPaymentId = /^#payments=([0-9a-f]{64})$/i.exec(entry)?.[1].toLowerCase() ?? '';
const screen = ref(entry === '#payments' || reportedPaymentId ? 'history' : 'home');
const balance = ref();
const receiveAddress = ref('');
const recipient = ref('');
const amount = ref('');
const payment = ref();
const history = ref();
const historyFresh = ref(false);
const recentPayments = computed(() => history.value?.slice(0, 4));
const paymentId = ref(reportedPaymentId);
const hasFilteredPayments = ref(Boolean(reportedPaymentId));
const receipt = ref();
const receiptIdField = ref(null);
const receiptUrl = computed(() => receipt.value?.status === 'confirmed'
  ? explorerOrigin + '/#/transactions/by-id/' + receipt.value.txid : '');
const copyStatus = ref('');
const unresolved = ref('');
const busy = ref(false);
const error = ref('');
let wallet;
let mounted = true;

const screenTitle = computed(() => ({
  receive: 'Receive', send: 'Send', review: 'Review payment', history: 'Payments', settings: 'Settings', receipt: 'Payment receipt',
})[screen.value]);
const normalizedPaymentId = computed(() => paymentId.value.trim().toLowerCase());
const validPaymentId = computed(() => /^[0-9a-f]{64}$/.test(normalizedPaymentId.value));
const visiblePayments = computed(() => {
  if (!normalizedPaymentId.value) return history.value;
  return validPaymentId.value ? history.value?.filter(({ txid }) => txid === normalizedPaymentId.value) : [];
});
const historyStatus = computed(() => {
  if (busy.value) return 'Checking for payments…';
  if (!history.value) return 'Payment history is unavailable. Try refreshing.';
  if (historyFresh.value) return '';
  return history.value.length ? 'Showing the last loaded payments.' : 'Couldn’t refresh. The last check found no payments.';
});
const statusText = {
  pending: 'Pending confirmation', confirmed: 'Confirmed', unknown: 'Submission outcome unknown',
  checking: 'Checking payment…',
};

async function show(next) {
  if (screen.value === 'settings') emit('leave-settings');
  error.value = '';
  copyStatus.value = '';
  screen.value = next;
  await nextTick();
  title.value?.focus();
}

async function update(action) {
  if (busy.value || !mounted) return;
  busy.value = true;
  error.value = '';
  emit('busy-change', true);
  try {
    await action();
  } catch (failure) {
    if (mounted) {
      error.value = failure instanceof LotusV2SnapshotExpired
        ? 'The network changed while Vase was checking the wallet. Try again.'
        : failure.message;
    }
  } finally {
    busy.value = false;
    if (mounted) emit('busy-change', false);
  }
}

async function sync() {
  await update(async () => {
    historyFresh.value = false;
    const client = wallet ?? await openVaseWallet(props.seed);
    if (!mounted) return;
    wallet = client;
    balance.value = await client.getBalance();
    await updateHistory();
  });
}

async function updateHistory() {
  historyFresh.value = false;
  const transfers = await wallet.getNativeTransfers({ recoverConfirmedSends: true });
  history.value = readActivity(transfers);
  unresolved.value = '';
  for (const record of history.value) {
    if (!mounted) return;
    if (record.direction === 'sent' && record.state === 'pending' && await checkStatus(record.txid) === 'unknown') {
      unresolved.value = record.txid;
      break;
    }
  }
  historyFresh.value = true;
}

function checkStatus(txid) {
  return wallet.getNativeTransactionStatus({ txHash: txid });
}

const checkRecipient = raw => parseLiveRecipient(raw, paymentChain);

async function receive() {
  if (!wallet || busy.value) return;
  // The wallet has already discovered its keys on this checkpoint. Use its
  // latest local address so Receive remains available if Chronik is slow.
  receiveAddress.value = wallet.localReceiveAddress().raw;
  await show('receive');
}

function compose(address = '') {
  if (!wallet || busy.value || unresolved.value) return;
  recipient.value = address;
  amount.value = '';
  payment.value = undefined;
  show('send');
}

function home() {
  if (busy.value) return;
  recipient.value = '';
  amount.value = '';
  payment.value = undefined;
  receiveAddress.value = '';
  show('home');
}

function requestFor({ recipient: address, amountAtoms }) {
  return { recipient: { raw: address }, value: amountAtoms };
}

async function review() {
  await update(async () => {
    if (unresolved.value) throw new Error('Check the previous payment before starting another.');
    const address = checkRecipient(recipient.value);
    const amountAtoms = parseLiveAmount(amount.value);
    const fee = await wallet.estimateFee(requestFor({ recipient: address, amountAtoms }));
    if (!mounted) return;
    payment.value = paymentDetails(address, amountAtoms, fee);
    await show('review');
  });
}

async function readReceipt(txid) {
  const status = await checkStatus(txid);
  if (!mounted) return;
  receipt.value = { ...receipt.value, txid, status };
  if (status === 'unknown') unresolved.value = txid;
  await updateHistory();
  const record = history.value?.find((item) => item.txid === txid);
  if (record) receipt.value = { ...receipt.value, record, payment: record.direction === 'sent' ? receiptDetails(record) : undefined };
}

async function openReceipt(txid) {
  if (busy.value) return;
  const record = history.value?.find((item) => item.txid === txid);
  receipt.value = { txid, status: 'checking', record, payment: record?.direction === 'sent' ? receiptDetails(record) : undefined };
  await show('receipt');
  await update(() => readReceipt(txid));
}

async function send() {
  await update(async () => {
    if (screen.value !== 'review' || !payment.value || unresolved.value) return;
    const client = wallet;
    const quoted = payment.value;
    let signedId;
    try {
      const result = await client.sendNative({
        ...requestFor(quoted),
        expectedFee: quoted.feeAtoms,
        onSigned: async ({ txHash }) => {
          signedId = txHash;
          if (!mounted) return;
          unresolved.value = txHash;
          receipt.value = { txid: txHash, status: 'unknown' };
          payment.value = undefined;
          await show('receipt');
        },
      });
      if (mounted) await readReceipt(result.txHash);
    } catch (failure) {
      if (!signedId && mounted && failure instanceof LotusV2SnapshotExpired) {
        payment.value = undefined;
        await show('send');
        throw new Error('The network changed. Your payment wasn’t sent. Review it again to continue.');
      }
      if (!signedId && mounted && failure instanceof LotusV2FeeChangedError) {
        payment.value = paymentDetails(quoted.recipient, quoted.amountAtoms, failure.actualFee);
        throw new Error('The fee changed. Review the updated total before sending.');
      }
      if (signedId && mounted) await readReceipt(signedId).catch(() => {});
      throw failure;
    }
  });
}

async function copyTransactionId(event) {
  const control = event.currentTarget;
  const field = receiptIdField.value;
  if (!field) return;
  try {
    await navigator.clipboard.writeText(field.value);
    if (field.isConnected) copyStatus.value = 'Transaction ID copied.';
  } catch {
    if (!field.isConnected) return;
    if (document.activeElement === control || document.activeElement === document.body) {
      field.focus();
      field.select();
      copyStatus.value = 'Transaction ID selected. Copy it to share.';
    } else {
      copyStatus.value = 'Select and copy the transaction ID to share.';
    }
  }
}

async function copyExplorerLink() {
  const url = receiptUrl.value;
  if (!url) return;
  try {
    await navigator.clipboard.writeText(url);
    if (screen.value === 'receipt' && receiptUrl.value === url) copyStatus.value = 'Explorer link copied.';
  } catch {
    if (screen.value === 'receipt' && receiptUrl.value === url) copyStatus.value = 'Open the explorer and copy the link from the address bar.';
  }
}

async function refreshReceipt() {
  await update(() => readReceipt(receipt.value.txid));
}

onMounted(() => {
  if (screen.value === 'history') title.value?.focus();
  sync();
});
onBeforeUnmount(() => {
  mounted = false;
  wallet = undefined;
  payment.value = undefined;
});
</script>

<template>
  <main class="wallet live-wallet">
    <header class="desktop-wallet-header">
      <p class="wallet-brand">Vase</p>
      <p class="wallet-network network-pill">{{ networkLabel }}</p>
    </header>
    <section v-if="screen === 'home'" class="wallet-overview" aria-labelledby="live-heading">
      <div class="overview-card">
        <div class="balance-bar">
          <h1 id="live-heading" ref="title" tabindex="-1">Spendable balance</h1>
          <p v-if="balance !== undefined" id="live-balance" class="balance">{{ formatXpi(balance) }}</p>
          <p v-else role="status" class="muted">{{ busy ? 'Checking the network…' : 'The wallet is disconnected.' }}</p>
        </div>
        <p v-if="error" role="alert" class="error">{{ error }}</p>
        <p v-if="unresolved" role="status" class="small muted">Check the previous payment before starting another.</p>
        <div class="wallet-actions">
          <button type="button" :disabled="!wallet || busy || !!unresolved" @click="compose()">Send</button>
          <button type="button" class="secondary" :disabled="!wallet || busy" @click="receive">Receive</button>
        </div>
        <div class="home-links">
          <button type="button" class="text-button" :disabled="busy" @click="sync">Refresh balance</button>
          <button v-if="unresolved" type="button" class="text-button" :disabled="busy" @click="openReceipt(unresolved)">Check payment</button>
          <button type="button" class="text-button" :disabled="busy" @click="show('settings')">Settings</button>
        </div>
      </div>
      <section class="recent-payments" aria-labelledby="recent-payments">
        <header>
          <h2 id="recent-payments">Recent payments</h2>
          <button type="button" class="text-button" :disabled="busy && !history" @click="show('history')">Payments</button>
        </header>
        <p v-if="historyStatus" role="status" class="small muted">{{ historyStatus }}</p>
        <ActivityList v-if="recentPayments && (recentPayments.length || historyFresh)" :records="recentPayments" :disabled="busy"
          :unresolved-payment="unresolved" @open="openReceipt" />
      </section>
      <Scanner v-if="showCamera && wallet && !busy && !unresolved" :check-recipient="checkRecipient" @recipient="compose" />
    </section>

    <section v-else class="panel" :class="{ 'receive-panel': screen === 'receive' }" aria-labelledby="live-heading">
      <header class="toolbar">
        <button type="button" aria-label="Back to balance" :disabled="busy" @click="home">‹</button>
        <h1 id="live-heading" ref="title" tabindex="-1">{{ screenTitle }}</h1>
      </header>
      <p v-if="error" role="alert" class="error">{{ error }}</p>

      <template v-if="screen === 'receive'">
        <ReceiveAddress v-if="receiveAddress" :address="receiveAddress" label="Receiving address"
          :qr-label="hostedPayments ? 'QR code for the testnet receive address' : 'QR code for the regtest receive address'" />
      </template>

      <form v-else-if="screen === 'send'" class="send-form" @submit.prevent="review">
        <p v-if="balance !== undefined" class="send-balance">Spendable balance: <strong>{{ formatXpi(balance) }}</strong></p>
        <label for="live-amount">Amount in XPI</label>
        <input id="live-amount" v-model="amount" type="text" inputmode="decimal" maxlength="20"
          autocomplete="off" placeholder="0.00" :disabled="busy" required>
        <AmountCalculator v-if="mobile" v-model="amount" />
        <label for="live-recipient">Recipient address</label>
        <textarea id="live-recipient" v-model="recipient" rows="2" spellcheck="false" autocomplete="off"
          autocapitalize="off" maxlength="90" placeholder="txpi1…" :disabled="busy" required></textarea>
        <div class="actions">
          <button type="submit" :disabled="busy || !amount.trim() || !recipient.trim()">{{ busy ? 'Checking fee…' : 'Review payment' }}</button>
          <button type="button" class="secondary" :disabled="busy" @click="home">Cancel</button>
        </div>
      </form>

      <template v-else-if="screen === 'review'">
        <PaymentDetails :payment="payment" :network="networkName" />
        <div class="actions">
          <button type="button" :disabled="busy" @click="send">Send payment</button>
          <button type="button" class="secondary" :disabled="busy" @click="show('send')">Edit payment</button>
          <button type="button" class="secondary" :disabled="busy" @click="home">Cancel</button>
        </div>
      </template>

      <template v-else-if="screen === 'history'">
        <p class="small muted">Incoming payments appear here after the network confirms them.</p>
        <button type="button" class="text-button" :aria-disabled="busy" @click="sync">Refresh payments</button>
        <p role="status" class="small muted">{{ historyStatus || 'Payment history is up to date.' }}</p>
        <label for="payment-id-filter">Find by transaction ID</label>
        <input id="payment-id-filter" v-model="paymentId" type="search" spellcheck="false"
          autocomplete="off" autocapitalize="off" placeholder="Paste 64-character transaction ID…" @input="hasFilteredPayments = true">
        <p role="status" class="inline-status small muted">
          <template v-if="normalizedPaymentId">
            <template v-if="!validPaymentId">Enter all 64 characters of the transaction ID.</template>
            <template v-else-if="visiblePayments?.length">One matching payment.</template>
            <template v-else-if="!busy && history">{{ historyFresh ? 'No payment in this wallet matches that ID.' : 'No match in the last loaded history.' }}</template>
          </template>
          <template v-else-if="hasFilteredPayments && history">Showing all payments.</template>
        </p>
        <ActivityList v-if="visiblePayments && (visiblePayments.length || (historyFresh && !normalizedPaymentId))"
          :records="visiblePayments" :disabled="busy" :unresolved-payment="unresolved" @open="openReceipt" />
      </template>

      <slot v-else-if="screen === 'settings'" name="settings" />

      <template v-else-if="screen === 'receipt'">
        <p role="status" class="receipt-status">{{ statusText[receipt.status] }}</p>
        <label for="live-txid">Transaction ID</label>
        <textarea id="live-txid" ref="receiptIdField" readonly rows="2" :value="receipt.txid"></textarea>
        <button type="button" class="text-button copy-btn" @click="copyTransactionId">Copy transaction ID</button>
        <p role="status" class="inline-status small muted">{{ copyStatus }}</p>
        <PaymentDetails v-if="receipt.payment" :payment="receipt.payment" :network="networkName" />
        <template v-else-if="receipt.record?.valueKind === 'net-wallet-debit'">
          <p>Left this wallet {{ formatXpi(receipt.record.value) }}</p>
          <p class="small muted">This amount includes any network fee. The original payment details were stored in the sender’s browser.</p>
        </template>
        <p v-else-if="receipt.record?.direction === 'received'">Received {{ formatXpi(receipt.record.value) }}</p>
        <p v-else class="small muted">Actual fee unavailable. Refresh to check the payment.</p>
        <div v-if="receiptUrl" class="receipt-links">
          <a class="explorer-link" :href="receiptUrl" target="_blank" rel="noopener noreferrer">{{ hostedPayments ? 'Open in explorer' : 'Open in private explorer' }}</a>
          <button type="button" class="text-button" @click="copyExplorerLink">Copy explorer link</button>
        </div>
        <div class="actions">
          <button type="button" :disabled="busy" @click="refreshReceipt">Refresh receipt</button>
          <button type="button" class="secondary" :disabled="busy" @click="show('history')">Back to payments</button>
        </div>
      </template>
    </section>
  </main>
</template>

<style scoped>
.desktop-wallet-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .75rem;
  flex-wrap: wrap;
  padding: max(.85rem, env(safe-area-inset-top)) 1rem .75rem;
  border-bottom: 1px solid var(--border-subtle);
}
.wallet-brand {
  margin: 0;
  font-size: 1.3rem;
  font-weight: 800;
  letter-spacing: -.02em;
  color: var(--text-primary);
}
.wallet-network { margin: 0; }

.wallet-overview {
  display: grid;
  gap: 1rem;
  padding: 1rem 1rem max(1.25rem, env(safe-area-inset-bottom));
}
.overview-card, .recent-payments {
  min-width: 0;
  padding: 1.25rem;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: 1rem;
  box-shadow: var(--shadow-card);
  overflow-wrap: anywhere;
}
.overview-card {
  background: linear-gradient(155deg, #1b2232 0%, #121722 72%);
  border-color: rgba(255, 255, 255, 0.12);
}
.wallet-overview .wallet-actions, .home-links {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-start;
  gap: .55rem;
  margin-top: .85rem;
}
.wallet-overview .wallet-actions button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 5.5rem;
}
.wallet-overview .wallet-actions button:not(.secondary) {
  background: #f8fafc;
  color: #0b0e14;
  border: 1px solid rgba(255, 255, 255, 0.18);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.65), 0 4px 12px rgba(0, 0, 0, 0.28);
}
.wallet-overview .wallet-actions button:not(.secondary):hover:not(:disabled) {
  background: #ffffff;
  color: #0b0e14;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.8), 0 6px 16px rgba(0, 0, 0, 0.36);
}
.wallet-overview .wallet-actions button.secondary {
  background: var(--bg-secondary);
  color: #f1f5f9;
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 2px 8px rgba(0, 0, 0, 0.22);
}
.wallet-overview .wallet-actions button.secondary:hover:not(:disabled) {
  background: var(--bg-secondary-hover);
  border-color: rgba(255, 255, 255, 0.24);
}
.recent-payments > header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: .5rem;
  margin-bottom: .35rem;
}
.recent-payments h2 { margin: 0; font-size: 1.05rem; font-weight: 700; }
.home-links button { font-size: .85rem; padding: .4rem .8rem; min-height: 44px; }

.live-wallet .panel {
  min-height: calc(100svh - 3.6rem);
  background: var(--bg-surface);
  padding: 1rem clamp(1rem, 4vw, 1.5rem) max(1.5rem, env(safe-area-inset-bottom));
}

@media (min-width: 52rem) {
  .live-wallet { max-width: 64rem; padding: 1.5rem; }
  .desktop-wallet-header { padding: 0 .1rem 1rem; }
  .wallet-brand { font-size: 1.45rem; }
  .wallet-overview {
    grid-template-columns: minmax(15rem, 2fr) minmax(0, 3fr);
    align-items: start;
    gap: 1.25rem;
    padding: 1.45rem 0 .75rem;
  }
  .overview-card, .recent-payments { padding: 1.5rem; }
  .live-wallet .balance { font-size: 2.5rem; line-height: 1.15; margin: .15rem 0 .4rem; }
  .live-wallet .panel {
    min-height: 0;
    max-width: 41rem;
    margin: 1.45rem auto 0;
    border: 1px solid var(--border-subtle);
    border-radius: 1rem;
    background: var(--bg-surface);
    box-shadow: var(--shadow-card);
    padding: 1.35rem 1.75rem 1.75rem;
  }
  .live-wallet .receive-panel { max-width: 48rem; }
  .live-wallet .toolbar { margin-bottom: .8rem; }
  .live-wallet .toolbar h1 { font-size: 1.55rem; }
  .live-wallet .send-form { max-width: 32rem; margin: 0 auto; }
  .live-wallet .panel .actions { display: flex; flex-wrap: wrap; }
}

.live-wallet .toolbar {
  grid-template-columns: 44px minmax(0, 1fr) 44px;
  gap: .35rem;
}
.live-wallet .toolbar button {
  position: static;
  width: 44px;
  padding: 0;
}
.live-wallet .toolbar h1 { text-align: center; overflow-wrap: anywhere; }
.send-balance {
  margin: 0 0 .35rem;
  padding: .6rem .85rem;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid var(--border-subtle);
  font-size: .9rem;
  color: var(--text-secondary);
}
.send-balance strong { color: var(--text-primary); font-weight: 700; }
.send-form { display: grid; gap: .5rem; }
.send-form > label { margin: .35rem 0 0; }
.send-form > textarea { resize: none; }
.send-form > .actions { margin-top: .75rem; }
.send-form :disabled { opacity: .68; }
.receipt-status {
  display: inline-block;
  margin: .25rem 0 .5rem;
  padding: .3rem .75rem;
  border-radius: 999px;
  background: rgba(52, 211, 153, 0.12);
  border: 1px solid rgba(52, 211, 153, 0.3);
  color: #a7f3d0;
  font-size: .88rem;
  font-weight: 600;
}
.copy-btn { margin-top: .5rem; }
.inline-status:empty { margin: 0; }
.receipt-links { display: flex; flex-wrap: wrap; align-items: center; gap: .6rem; margin-top: .5rem; }
.explorer-link {
  display: inline-flex;
  min-height: 44px;
  align-items: center;
  color: var(--accent-soft);
  font-weight: 600;
  text-decoration: none;
}
.explorer-link:hover { text-decoration: underline; }
</style>
