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
  receive: 'Receive', send: 'Send', review: 'Review payment', history: 'Payments', settings: 'Settings', receipt: 'Chronik receipt',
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
  pending: 'Accepted in mempool', confirmed: 'Mined', unknown: 'Submission outcome unknown',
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
      <p class="wallet-network">{{ networkLabel }}</p>
    </header>
    <section v-if="screen === 'home'" class="wallet-overview" aria-labelledby="live-heading">
      <div class="overview-card">
        <div class="balance-bar">
          <h1 id="live-heading" ref="title" tabindex="-1">Spendable balance</h1>
          <p v-if="balance !== undefined" id="live-balance" class="balance">{{ formatXpi(balance) }}</p>
          <p v-else role="status">{{ busy ? 'Checking the network…' : 'The wallet is disconnected.' }}</p>
          <p class="fixture">{{ networkLabel }}</p>
        </div>
        <p v-if="error" role="alert" class="error">{{ error }}</p>
        <p v-if="unresolved" role="status">Check the previous payment before starting another.</p>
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
        <p v-if="historyStatus" role="status">{{ historyStatus }}</p>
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
      <p class="fixture">{{ networkLabel }}</p>
      <p v-if="error" role="alert" class="error">{{ error }}</p>

      <template v-if="screen === 'receive'">
        <ReceiveAddress v-if="receiveAddress" :address="receiveAddress" label="Receiving address"
          :qr-label="hostedPayments ? 'QR code for the testnet receive address' : 'QR code for the regtest receive address'" />
      </template>

      <form v-else-if="screen === 'send'" class="send-form" @submit.prevent="review">
        <label for="live-amount">Amount in XPI</label>
        <input id="live-amount" v-model="amount" type="text" inputmode="decimal" maxlength="20"
          autocomplete="off" :disabled="busy" required>
        <AmountCalculator v-if="mobile" v-model="amount" />
        <label for="live-recipient">Recipient address</label>
        <textarea id="live-recipient" v-model="recipient" rows="2" spellcheck="false" autocomplete="off"
          autocapitalize="off" maxlength="90" :disabled="busy" required></textarea>
        <div class="actions">
          <button type="submit" :disabled="busy || !amount.trim() || !recipient.trim()">Review payment</button>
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
        <p>Incoming payments appear here after the network confirms them.</p>
        <button type="button" class="text-button" :aria-disabled="busy" @click="sync">Refresh payments</button>
        <p role="status">{{ historyStatus || 'Payment history is up to date.' }}</p>
        <label for="payment-id-filter">Find by transaction ID</label>
        <input id="payment-id-filter" v-model="paymentId" type="search" spellcheck="false"
          autocomplete="off" autocapitalize="off" @input="hasFilteredPayments = true">
        <p role="status" class="inline-status">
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
        <p role="status">{{ statusText[receipt.status] }}</p>
        <label for="live-txid">Transaction ID</label>
        <textarea id="live-txid" ref="receiptIdField" readonly rows="2" :value="receipt.txid"></textarea>
        <button type="button" class="text-button" @click="copyTransactionId">Copy transaction ID</button>
        <p role="status" class="inline-status">{{ copyStatus }}</p>
        <PaymentDetails v-if="receipt.payment" :payment="receipt.payment" :network="networkName" />
        <template v-else-if="receipt.record?.valueKind === 'net-wallet-debit'">
          <p>Left this wallet {{ formatXpi(receipt.record.value) }}</p>
          <p>This amount includes any network fee. The original payment details were stored in the sender’s browser.</p>
        </template>
        <p v-else-if="receipt.record?.direction === 'received'">Received {{ formatXpi(receipt.record.value) }}</p>
        <p v-else>Actual fee unavailable. Refresh to check the payment.</p>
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
.live-wallet button:disabled { opacity: .55; cursor: default; }
.wallet-overview { display: grid; gap: 1rem; padding: max(1rem, env(safe-area-inset-top)) 1rem max(1rem, env(safe-area-inset-bottom)); }
.overview-card, .recent-payments { min-width: 0; padding: 1rem; background: #241430; border: 1px solid #573a69; border-radius: 1rem; overflow-wrap: anywhere; }
.overview-card .fixture { text-align: left; }
.wallet-overview .wallet-actions, .home-links { display: flex; flex-wrap: wrap; justify-content: flex-start; gap: .5rem; margin-top: .7rem; }
.wallet-overview .wallet-actions button { display: block; min-width: 0; background: white; color: #540094; }
.wallet-overview .wallet-actions button.secondary { background: #ffffff24; color: white; }
.recent-payments > header { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: .35rem; }
.recent-payments h2 { margin: 0; font-size: 1.05rem; }
.home-links button { font-size: .85rem; }
.desktop-wallet-header { display: none; }
@media (min-width: 52rem) {
  .live-wallet { max-width: 64rem; padding: 1.5rem; }
  .desktop-wallet-header {
    display: flex; align-items: center; justify-content: space-between; gap: 1rem; flex-wrap: wrap;
    padding: 0 .1rem 1rem; border-bottom: 1px solid #ffffff27;
  }
  .wallet-brand { margin: 0; font-size: 1.45rem; font-weight: 800; }
  .wallet-network { margin: 0; color: #decbf4; font-size: .85rem; }
  .wallet-overview {
    grid-template-columns: minmax(15rem, 2fr) minmax(0, 3fr);
    align-items: start; gap: 1.15rem; padding: 1.45rem 0 .7rem;
  }
  .overview-card, .recent-payments {
    padding: 1.45rem; border-color: #d4abff35; background: #20142e;
  }
  .overview-card { background: linear-gradient(155deg, #3c1d57, #231531 72%); }
  .live-wallet .balance { font-size: 2.5rem; line-height: 1.15; margin: .15rem 0 .4rem; }
  .live-wallet .fixture { display: none; }
  .live-wallet .panel {
    min-height: 0; max-width: 41rem; margin: 1.45rem auto 0;
    border: 1px solid #d4abff35; border-radius: .95rem; background: #241634;
    padding: 1.25rem 1.65rem 1.65rem;
  }
  .live-wallet .receive-panel { max-width: 48rem; }
  .live-wallet .toolbar { margin-bottom: .8rem; }
  .live-wallet .toolbar h1 { font-size: 1.6rem; }
  .live-wallet .send-form { max-width: 32rem; margin: 0 auto; }
  .live-wallet .panel :is(input,textarea) {
    border: 1px solid #d4abff69; border-radius: .55rem; background: #170f22; padding: .55rem .7rem;
  }
  .live-wallet .panel :is(input,textarea):focus-visible { outline-offset: 2px; }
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
.send-form { display: grid; gap: .5rem; }
.send-form > label { margin: .35rem 0 0; }
.send-form > textarea { resize: none; }
.send-form > .actions { margin-top: .65rem; }
.send-form :disabled { opacity: .68; }
.send-form button:disabled { cursor: default; }
.inline-status:empty { margin: 0; }
.receipt-links { display: flex; flex-wrap: wrap; align-items: center; gap: .6rem; }
.explorer-link { display: inline-flex; min-height: 44px; align-items: center; color: white; }
</style>
