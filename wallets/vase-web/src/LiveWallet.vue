<script>
import { shallowRef } from 'vue';

// A wallet lock remounts this view without cancelling a browser clipboard write.
const copyPending = shallowRef(false);
</script>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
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
import { explorerOrigin, hostedPayments, networkLabel, networkName, openVaseWallet, paymentChain } from './live-wallet.js';

const props = defineProps({ seed: { type: Uint8Array, required: true } });
const emit = defineEmits(['busy-change', 'leave-settings']);
const brandIcon = `${import.meta.env.BASE_URL}icon-192.png`;
const title = ref(null);
const recentTitle = ref(null);
const paymentList = ref(null);
const entry = window.location.hash;
const reportedPaymentId = /^#payments=([0-9a-f]{64})$/i.exec(entry)?.[1].toLowerCase() ?? '';
const screen = ref(entry === '#payments' || reportedPaymentId ? 'history' : 'home');
const balance = ref();
const balanceDisplay = computed(() => {
  if (balance.value === undefined) return;
  const [amount, unit] = formatXpi(balance.value).split(' ');
  const [whole, fraction] = amount.split('.');
  // Offer breaks at thousands boundaries without adding separators to the formatted amount.
  return { amountParts: [...whole.split(/\B(?=(?:\d{3})+$)/), `.${fraction}`], unit };
});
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
let receiptCopyRevision = 0;

watch([() => receipt.value?.txid, receiptUrl], () => {
  receiptCopyRevision++;
  copyStatus.value = '';
}, { flush: 'sync' });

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

async function show(next, focus = () => title.value?.focus()) {
  if (screen.value === 'settings') emit('leave-settings');
  error.value = '';
  receiptCopyRevision++;
  copyStatus.value = '';
  screen.value = next;
  await nextTick();
  focus();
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
  await show('receive');
  await update(async () => {
    receiveAddress.value = (await wallet.getReceiveAddress()).raw;
  });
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

async function openReceipt(txid, origin) {
  if (busy.value) return;
  const record = history.value?.find((item) => item.txid === txid);
  receipt.value = { txid, origin, status: 'checking', record, payment: record?.direction === 'sent' ? receiptDetails(record) : undefined };
  await show('receipt');
  await update(() => readReceipt(txid));
}

function returnFromReceipt() {
  const { txid, origin } = receipt.value;
  if (!origin) return show('history');
  const recent = origin === 'recent';
  return show(recent ? 'home' : 'history', () => {
    if (!paymentList.value?.focusPayment(txid)) {
      const heading = recent ? recentTitle.value : title.value;
      heading?.focus();
    }
  });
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

async function copyReceiptText(text, success, onFailure) {
  if (!mounted || screen.value !== 'receipt' || copyPending.value) return;
  const revision = receiptCopyRevision;
  const isCurrent = () => mounted && receiptCopyRevision === revision;
  copyPending.value = true;
  copyStatus.value = '';
  try {
    await navigator.clipboard.writeText(text);
    if (isCurrent()) copyStatus.value = success;
  } catch {
    if (isCurrent()) onFailure();
  } finally {
    copyPending.value = false;
  }
}

function copyTransactionId(event) {
  const control = event.currentTarget;
  const field = receiptIdField.value;
  if (!field || field.value !== receipt.value?.txid) return;
  return copyReceiptText(field.value, 'Transaction ID copied.', () => {
    if (!field.isConnected) return;
    if (document.activeElement === control || document.activeElement === document.body) {
      field.focus();
      field.select();
      copyStatus.value = 'Transaction ID selected. Copy it to share.';
    } else {
      copyStatus.value = 'Select and copy the transaction ID to share.';
    }
  });
}

function copyExplorerLink() {
  const url = receiptUrl.value;
  if (!url) return;
  return copyReceiptText(url, 'Explorer link copied.', () => {
    copyStatus.value = 'Open the explorer and copy the link from the address bar.';
  });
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
    <aside class="wallet-rail">
      <div class="wallet-brand">
        <img :src="brandIcon" alt="" width="36" height="36">
        <span>Vase</span>
      </div>
      <p class="network-label">{{ networkLabel }}</p>
      <nav class="wallet-nav" aria-label="Wallet">
        <button type="button" class="nav-button" :aria-current="screen === 'home' ? 'page' : undefined"
          :aria-label="screen === 'home' ? undefined : 'Back to balance'" :disabled="busy"
          @click="screen !== 'home' && home()">Balance</button>
        <button type="button" class="nav-button" :aria-current="screen === 'history' ? 'page' : undefined"
          :disabled="busy && (screen !== 'home' || !history)"
          @click="screen !== 'history' && show('history')">Payments</button>
        <button type="button" class="nav-button" :aria-current="screen === 'settings' ? 'page' : undefined"
          :disabled="busy" @click="screen !== 'settings' && show('settings')">Settings</button>
      </nav>
    </aside>

    <section v-if="screen === 'home'" class="wallet-overview" aria-labelledby="live-heading">
      <div class="overview-card">
        <div class="balance-bar">
          <h1 id="live-heading" ref="title" tabindex="-1">Spendable balance</h1>
          <p v-if="balanceDisplay" id="live-balance" class="balance">
            <template v-for="(part, index) in balanceDisplay.amountParts" :key="index"><wbr v-if="index">{{ part }}</template><span class="balance-unit">{{ ' ' + balanceDisplay.unit }}</span>
          </p>
          <p v-else role="status">{{ busy ? 'Checking the network…' : 'The wallet is disconnected.' }}</p>
        </div>
        <p v-if="error" role="alert" class="error">{{ error }}</p>
        <p v-if="unresolved" role="status">Check the previous payment before starting another.</p>
        <div class="balance-actions">
          <button type="button" :disabled="!wallet || busy || !!unresolved" @click="compose()">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 18 18 6M7 6h11v11" /></svg>
            Send
          </button>
          <button type="button" class="secondary" :disabled="!wallet || busy" @click="receive">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M17 18H6V7" /></svg>
            Receive
          </button>
        </div>
        <div class="home-links">
          <button type="button" class="text-button" :disabled="busy" @click="sync">Refresh balance</button>
          <button v-if="unresolved" type="button" class="text-button" :disabled="busy" @click="openReceipt(unresolved)">Check payment</button>
        </div>
      </div>
      <section class="recent-payments" aria-labelledby="recent-payments">
        <h2 id="recent-payments" ref="recentTitle" tabindex="-1">Recent payments</h2>
        <p v-if="historyStatus" role="status">{{ historyStatus }}</p>
        <ActivityList ref="paymentList" v-if="recentPayments && (recentPayments.length || historyFresh)" :records="recentPayments" :disabled="busy"
          :unresolved-payment="unresolved" show-payment-reference @open="openReceipt($event, 'recent')" />
      </section>
      <Scanner v-if="showCamera && wallet && !busy && !unresolved" class="wallet-scanner"
        :check-recipient="checkRecipient" @recipient="compose" />
    </section>

    <section v-else class="wallet-panel" :class="{ 'history-panel': screen === 'history' }" aria-labelledby="live-heading">
      <h1 id="live-heading" ref="title" tabindex="-1">{{ screenTitle }}</h1>
      <p v-if="error" role="alert" class="error">{{ error }}</p>

      <template v-if="screen === 'receive'">
        <ReceiveAddress v-if="receiveAddress" :address="receiveAddress" label="Disposable funding address"
          :show-qr-by-default="mobile"
          :qr-label="hostedPayments ? 'QR code for the testnet receive address' : 'QR code for the regtest receive address'" />
        <p v-else-if="busy" role="status">Getting a receive address…</p>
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
          <button type="submit" :disabled="busy">Review payment</button>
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
        <div class="history-intro">
          <p>Incoming payments appear here after the network confirms them.</p>
          <button type="button" class="text-button" :aria-disabled="busy" @click="sync">Refresh payments</button>
        </div>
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
        <ActivityList ref="paymentList" v-if="visiblePayments && (visiblePayments.length || (historyFresh && !normalizedPaymentId))"
          :records="visiblePayments" :disabled="busy" :unresolved-payment="unresolved" show-payment-reference
          @open="openReceipt($event, 'history')" />
      </template>

      <div v-else-if="screen === 'settings'" class="wallet-settings"><slot name="settings" /></div>

      <template v-else-if="screen === 'receipt'">
        <p role="status">{{ statusText[receipt.status] }}</p>
        <label for="live-txid">Transaction ID</label>
        <textarea id="live-txid" ref="receiptIdField" readonly rows="2" :value="receipt.txid"></textarea>
        <button type="button" class="text-button" :aria-disabled="copyPending" @click="copyTransactionId">Copy transaction ID</button>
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
          <button type="button" class="text-button" :aria-disabled="copyPending" @click="copyExplorerLink">Copy explorer link</button>
        </div>
        <div class="actions">
          <button type="button" :disabled="busy" @click="refreshReceipt">Refresh receipt</button>
          <button type="button" class="secondary" :disabled="busy" @click="returnFromReceipt">
            {{ receipt.origin === 'recent' ? 'Back to recent payments' : 'Back to payments' }}
          </button>
        </div>
      </template>
    </section>
  </main>
</template>

<style scoped>
.live-wallet {
  --ink: #fbf6ff;
  --muted: #d1bedf;
  --surface: #21152d;
  --border: #523c64;
  --accent: #e9c7ff;
  --focus: #ffd0f0;
  --gutter: clamp(12px, 4vw, 1.5rem);
  max-inline-size: 43rem;
  min-block-size: 100svh;
  margin-inline: auto;
  padding: max(12px, env(safe-area-inset-top)) max(var(--gutter), env(safe-area-inset-right))
    max(var(--gutter), env(safe-area-inset-bottom)) max(var(--gutter), env(safe-area-inset-left));
  color: var(--ink);
}

.wallet-rail {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  align-items: center;
  gap: .5rem;
  padding-block-end: var(--gutter);
}
.wallet-brand {
  display: flex;
  align-items: center;
  gap: .4rem;
  font-size: 1.45rem;
  font-weight: 700;
}
.wallet-brand img { flex: none; }
.network-label {
  margin: 0;
  color: var(--muted);
  font-size: .77rem;
  overflow-wrap: anywhere;
  text-align: right;
}
.wallet-nav {
  grid-column: 1 / -1;
  display: flex;
  flex-wrap: wrap;
  gap: .2rem;
  padding: .2rem;
  background: #1a1024;
  border: 1px solid #382749;
  border-radius: .75rem;
}
.wallet-nav .nav-button {
  flex: 1 1 auto;
  min-width: 0;
  padding: .42rem .3rem;
  color: var(--muted);
  background: transparent;
  border: 1px solid transparent;
  border-radius: .54rem;
  box-shadow: none;
  overflow-wrap: anywhere;
}
.wallet-nav .nav-button[aria-current] {
  color: var(--ink);
  background: #39264c;
  border-color: #654c78;
}
.wallet-nav .nav-button:not(:disabled):hover { color: var(--ink); background: #472f5e; }
.wallet-nav .nav-button:not(:disabled):active { background: #322141; }

.wallet-overview {
  display: grid;
  gap: var(--gutter);
  align-items: start;
}
.overview-card,
.recent-payments,
.wallet-panel {
  min-width: 0;
  padding: clamp(12px, 3.75vw, 1.65rem);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 1rem;
  overflow-wrap: anywhere;
}
.overview-card {
  background: linear-gradient(145deg, #4b2a64, #301d46 74%);
  border-color: #76568c;
  box-shadow: 0 .6rem 1.45rem #0b050f50, inset 0 1px #ffffff17;
}
.balance-bar { container-type: inline-size; }
.balance-bar h1 {
  color: #f2defe;
  font-size: .95rem;
  font-weight: 650;
}
.balance-bar .balance {
  margin: .2rem 0 0;
  font-size: clamp(1.8rem, 11cqi, 3rem);
  line-height: 1.16;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.balance-unit { font-size: .65em; }
.balance-actions {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 5.75rem), 1fr));
  gap: .5rem;
  margin-top: 1rem;
}
.balance-actions button {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: .34em;
  min-width: 0;
  min-height: 50px;
  padding-inline: .36em;
}
.balance-actions svg {
  flex: none;
  inline-size: 1em;
  block-size: 1em;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.home-links {
  display: flex;
  flex-wrap: wrap;
  gap: .25rem .65rem;
  margin-top: .55rem;
}
.recent-payments h2 {
  margin: 0;
  font-size: 1.22rem;
  line-height: 1.25;
}
.recent-payments > p, .history-intro p { color: var(--muted); }
.wallet-scanner { grid-column: 1 / -1; }
.wallet-panel h1 {
  margin: 0 0 .85rem;
  font-size: 1.65rem;
  line-height: 1.15;
}

.live-wallet :deep(button) {
  max-inline-size: 100%;
  border: 1px solid #ebcbff;
  border-radius: .62rem;
  background: var(--accent);
  color: #261138;
  box-shadow: 0 2px 0 #130a1d80;
  line-height: 1.2;
  overflow-wrap: anywhere;
}
.live-wallet :deep(button:not(:disabled, [aria-disabled="true"]):hover) { background: #f3dcff; }
.live-wallet :deep(button:not(:disabled, [aria-disabled="true"]):active) {
  background: #d9abf4;
  box-shadow: none;
}
.live-wallet :deep(.secondary) {
  color: var(--ink);
  background: #ffffff0e;
  border-color: #ac91c1;
}
.live-wallet :deep(.secondary:not(:disabled, [aria-disabled="true"]):hover) { background: #ffffff23; }
.live-wallet :deep(.secondary:not(:disabled, [aria-disabled="true"]):active) { background: #20112d; }
.live-wallet :deep(.text-button) {
  padding-inline: .38rem;
  color: var(--accent);
  background: transparent;
  border-color: transparent;
  box-shadow: none;
  text-underline-offset: .2em;
}
.live-wallet :deep(.text-button:not(:disabled, [aria-disabled="true"]):hover) {
  color: var(--ink);
  background: #ffffff15;
}
.live-wallet :deep(.text-button:not(:disabled, [aria-disabled="true"]):active) { background: #ffffff26; }
.live-wallet :deep(button:is(:disabled, [aria-disabled="true"])) { opacity: .55; cursor: default; }
.live-wallet :deep(:is(button, input, textarea, a, summary):focus-visible) {
  outline: 3px solid var(--focus);
  outline-offset: 2px;
}
.live-wallet :deep(label) { color: #f0dffb; }
.live-wallet :deep(input),
.live-wallet :deep(textarea) {
  padding: .5rem .65rem;
  background: #160d21;
  border: 1px solid #826996;
  border-radius: .5rem;
}
#live-txid {
  field-sizing: content;
  min-block-size: calc(2lh + 1rem + 2px);
}
.live-wallet :deep(.payment-history) { margin: .75rem 0 0; }
.live-wallet :deep(.payment-history li:last-child) { margin-bottom: 0; }
.live-wallet :deep(.payment-history button) {
  padding: .6rem .75rem;
  background: #2a1b38;
  border-color: #634b77;
  box-shadow: none;
  line-height: 1.35;
}
.live-wallet :deep(.payment-history button:not(:disabled):hover) { background: #3b274f; }
.live-wallet :deep(.payment-history button:not(:disabled):active) { background: #29193a; }
.live-wallet :deep(.payment-history button > span) { color: var(--muted); }
.live-wallet :deep(.payment-details > div) {
  flex-wrap: wrap;
  gap: .2rem .85rem;
  border-color: var(--border);
}
.live-wallet :deep(.payment-details dd) { min-width: 0; }
.wallet-settings :deep(.wallet-setting + .wallet-setting) { border-color: var(--border); }
.send-form { display: grid; gap: .5rem; }
.send-form > label { margin: .35rem 0 0; }
.send-form > textarea { resize: none; }
.send-form > .actions { margin-top: .65rem; }
.inline-status:empty { margin: 0; }
.history-intro, .receipt-links {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: .25rem .75rem;
}
.explorer-link {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  color: var(--accent);
  text-underline-offset: .2em;
}

@media (min-width: 52rem) {
  .live-wallet {
    --gutter: clamp(1.2rem, 2.4vw, 2rem);
    display: grid;
    grid-template-columns: clamp(11rem, 18vw, 14rem) minmax(0, 1fr);
    align-items: start;
    gap: var(--gutter);
    max-inline-size: 78rem;
    padding-block: 0;
  }
  .wallet-rail {
    position: sticky;
    top: 0;
    grid-template-columns: minmax(0, 1fr);
    grid-auto-rows: max-content;
    gap: .45rem;
    min-block-size: 100svh;
    padding: calc(var(--gutter) + .25rem) .9rem var(--gutter) 0;
    background: linear-gradient(90deg, #100919, #180e22);
    border-inline-end: 1px solid #3a2948;
  }
  .wallet-brand {
    gap: .6rem;
    padding-inline: .65rem;
    font-size: 1.7rem;
  }
  .network-label { padding-inline: .65rem; text-align: left; }
  .wallet-nav {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    margin-top: 1.15rem;
    padding: 0;
    background: transparent;
    border: 0;
  }
  .wallet-nav .nav-button { padding-inline: .7rem; text-align: left; }
  .wallet-overview, .wallet-panel { margin-block: var(--gutter) max(var(--gutter), env(safe-area-inset-bottom)); }
  .wallet-overview {
    grid-template-columns: minmax(0, 4fr) minmax(0, 5fr);
    gap: clamp(.85rem, 2vw, 1.5rem);
  }
  .overview-card { padding: clamp(1rem, 2.7vw, 2rem); }
  .balance-actions { margin-top: 1.4rem; }
  .recent-payments { min-block-size: 10rem; }
  .wallet-panel { width: 100%; max-inline-size: 37rem; }
  .history-panel { max-inline-size: 48rem; }
  .wallet-panel h1 { font-size: 1.9rem; }
  .wallet-panel :deep(.actions) { display: flex; flex-wrap: wrap; }
  .history-intro { justify-content: space-between; }
  .live-wallet :deep(.payment-history button) {
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: baseline;
    column-gap: .75rem;
  }
  .live-wallet :deep(.payment-history .compact-address) { grid-column: 1 / -1; }
}
</style>
