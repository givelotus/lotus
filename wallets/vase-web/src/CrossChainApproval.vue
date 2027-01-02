<script setup>
import { computed } from 'vue';
import NetworkApprovalBadge from './NetworkApprovalBadge.vue';

const props = defineProps({
  origin: { type: String, required: true },
  network: { type: String, default: 'mainnet' },
  networkBadge: { type: Object, default: null },
  kind: { type: String, required: true }, // 'lock' | 'claim' | 'refund' | 'adaptor'
  role: { type: String, default: 'initiator' },
  swapId: { type: String, default: '' },
  chain: { type: String, required: true },
  asset: { type: String, required: true },
  amountAtoms: { type: String, required: true },
  amountFormatted: { type: String, required: true },
  feeAtoms: { type: String, default: null },
  feeFormatted: { type: String, default: '' },
  hashLockHex: { type: String, default: '' },
  refundTimeUnix: { type: Number, default: null },
  openVaseBeforeUnix: { type: Number, default: null },
  isTooShort: { type: Boolean, default: false },
  isPaidByWaitingSwap: { type: Boolean, default: false },
  claimsByItself: { type: Boolean, default: true },
  normallyGetsFormatted: { type: String, default: '' },
  leastGetsFormatted: { type: String, default: '' },
  refundNormallyGetsFormatted: { type: String, default: '' },
  refundLeastGetsFormatted: { type: String, default: '' },
  coinSafeUntilUnix: { type: Number, default: null },
  refundCost: { type: Object, default: null },
  initiatorRefundTimeUnix: { type: Number, default: null },
  responderRefundTimeUnix: { type: Number, default: null },
  destinationAddress: { type: String, default: '' },
  ownPayoutAddress: { type: String, default: '' },
  lockDestination: { type: String, default: '' },
  recipientPubkeyHex: { type: String, default: '' },
  counterparty: { type: Object, default: null },
  broadcast: { type: Boolean, default: true },
  responseMode: { type: String, default: 'message-channel' },
  busy: { type: Boolean, default: false },
  errorMessage: { type: String, default: '' },
});

const emit = defineEmits(['approve', 'cancel']);

const actionTitle = computed(() => {
  if (props.kind === 'lock') return `Approve ${props.asset} Swap Lock`;
  if (props.kind === 'claim') return `Approve ${props.asset} Swap Claim`;
  if (props.kind === 'refund') return `Approve ${props.asset} Swap Refund`;
  return `Approve ${props.asset} Swap Signature`;
});

const approveButtonLabel = computed(() => {
  if (props.busy) return 'Signing…';
  if (props.kind === 'lock') return props.broadcast ? 'Approve & start swap' : 'Approve & sign lock';
  if (props.kind === 'claim') return props.broadcast ? 'Approve & claim' : 'Approve & sign claim';
  if (props.kind === 'refund') return props.broadcast ? 'Approve & refund' : 'Approve & sign refund';
  return 'Approve & sign';
});

const transportBadge = computed(() => (
  props.responseMode === 'message-channel' ? 'Extension' : 'Same device'
));

function formatUnixTime(unixSeconds) {
  if (!Number.isSafeInteger(unixSeconds) || unixSeconds <= 0) return '—';
  return `${new Date(unixSeconds * 1000).toISOString().replace('T', ' ').slice(0, 19)} UTC (${unixSeconds})`;
}

function formatPlainEnglishDate(unixSeconds) {
  if (!Number.isSafeInteger(unixSeconds) || unixSeconds <= 0) return '';
  try {
    return new Intl.DateTimeFormat('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZone: 'UTC',
      timeZoneName: 'short',
    }).format(new Date(unixSeconds * 1000));
  } catch {
    return formatUnixTime(unixSeconds);
  }
}

function formatPlainEnglishDurationFromNow(unixSeconds) {
  if (!Number.isSafeInteger(unixSeconds) || unixSeconds <= 0) return '';
  const diffSec = unixSeconds - Math.floor(Date.now() / 1000);
  if (diffSec <= 0) return 'already refundable';
  const minutes = Math.round(diffSec / 60);
  if (minutes < 60) return `in about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  const hours = Math.round(diffSec / 3600);
  if (hours < 48) return `in about ${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  const days = Math.round(diffSec / 86400);
  return `in about ${days} ${days === 1 ? 'day' : 'days'}`;
}

const claimCost = computed(() => (props.kind === 'lock' ? props.counterparty?.claimCost : null));
const plainRefundDate = computed(() => formatPlainEnglishDate(props.refundTimeUnix));
const plainOpenBeforeDate = computed(() => formatPlainEnglishDate(props.openVaseBeforeUnix));
const plainCoinSafeUntil = computed(() => formatPlainEnglishDate(props.coinSafeUntilUnix));
const plainRefundDuration = computed(() => formatPlainEnglishDurationFromNow(props.refundTimeUnix));
</script>

<template>
  <section class="cc-approval" aria-label="Approve cross-chain swap">
    <header class="cc-approval-header">
      <NetworkApprovalBadge :network="network" :badge="networkBadge" />
      <div class="cc-badge-row">
        <span class="cc-origin-badge" title="Verified site origin">{{ origin }}</span>
        <span class="cc-transport-badge">{{ transportBadge }}</span>
      </div>
      <h2 data-testid="cross-chain-approval-title">{{ actionTitle }}</h2>
    </header>

    <div class="cc-approval-body">
      <div class="cc-card cc-card-primary">
        <h3>{{ kind === 'lock' ? 'Amount you are locking' : kind === 'claim' ? 'Amount you are claiming' : 'Amount you are refunding' }}</h3>
        <div class="cc-amount" data-testid="cross-chain-amount">{{ amountFormatted }}</div>
        <div class="cc-meta-row">
          <span class="muted">Asset</span>
          <span data-testid="cross-chain-asset">{{ asset }} ({{ chain }})</span>
        </div>
        <div class="cc-meta-row">
          <span class="muted">Network fee to lock</span>
          <span data-testid="cross-chain-fee">{{ feeFormatted || (feeAtoms ? `${feeAtoms} units` : 'Computed by Vase') }}</span>
        </div>

        <div v-if="normallyGetsFormatted || leastGetsFormatted" class="cc-payout-box" data-testid="cross-chain-payout-range">
          <div v-if="normallyGetsFormatted" class="cc-meta-row">
            <span class="muted">You normally get</span>
            <strong data-testid="cross-chain-normally-gets">{{ normallyGetsFormatted }}</strong>
          </div>
          <div v-if="leastGetsFormatted" class="cc-meta-row">
            <span class="muted">Least you can get (after max network fee)</span>
            <strong data-testid="cross-chain-least-gets">{{ leastGetsFormatted }}</strong>
          </div>
        </div>

        <div v-if="kind === 'lock' && (plainOpenBeforeDate || plainRefundDate)" class="cc-refund-callout" data-testid="cross-chain-refund-date-plain">
          <div v-if="plainOpenBeforeDate" class="cc-meta-row">
            <span class="muted">Open Vase again before</span>
            <strong data-testid="cross-chain-open-before">{{ plainOpenBeforeDate }}</strong>
          </div>
          <p v-if="isTooShort" role="alert" class="small error" data-testid="cross-chain-too-short">
            There is not enough time for this swap. Most likely you only get your own {{ amountFormatted }} back<template v-if="plainRefundDate">, after <strong>{{ plainRefundDate }}</strong></template>, less the network fee. Ask the site for a swap with more time.
          </p>
          <p v-if="isPaidByWaitingSwap" role="alert" class="small error" data-testid="cross-chain-waiting-coins">
            This swap is paid with {{ asset }} of an earlier swap of yours that no block has yet. If Vase has to raise the network fee of that one, this swap never starts, and you keep your coins. To be sure, start this swap when the earlier payment is confirmed.
          </p>
          <p v-if="plainOpenBeforeDate" class="small cc-notice" data-testid="cross-chain-close-too-long">
            <template v-if="claimsByItself">Keep Vase open or reopen it before <strong>{{ plainOpenBeforeDate }}</strong> so Vase can claim your coins automatically.</template>
            <template v-else>Go back to this site before <strong>{{ plainOpenBeforeDate }}</strong> to claim your coins: it did not give Vase what it needs to do that by itself.</template>
            If you leave Vase closed too long, you get your own {{ amountFormatted }} back instead of the swap<template v-if="plainRefundDate"> (after <strong>{{ plainRefundDate }}</strong>)</template>.
          </p>
          <p v-else-if="plainRefundDate" class="small cc-notice" data-testid="cross-chain-close-too-long">
            If this swap does not finish, or if you leave Vase closed too long, you get your own {{ amountFormatted }} back after <strong>{{ plainRefundDate }}</strong> ({{ plainRefundDuration }}), not the swap.
          </p>
          <div v-if="refundNormallyGetsFormatted && refundLeastGetsFormatted" class="cc-meta-row">
            <span class="muted">If refunded (normal / least)</span>
            <span>{{ refundNormallyGetsFormatted }} / {{ refundLeastGetsFormatted }}</span>
          </div>

          <p v-if="refundCost?.never" role="alert" class="small error" data-testid="cross-chain-refund-never">
            You cannot get these coins back on refund: {{ amountFormatted }} is too small to cover the minimum network fee.
          </p>
          <p v-else-if="refundCost?.belowMinRelay" role="alert" class="small error" data-testid="cross-chain-refund-dear">
            This amount ({{ amountFormatted }}) is very small: half of the coin is below the normal network fee, so a refund may need to be signed again later.
          </p>
          <p v-if="plainCoinSafeUntil" role="alert" class="small error" data-testid="cross-chain-coin-expires">
            Your {{ asset }} coin expires around <strong>{{ plainCoinSafeUntil }}</strong>, before the refund date ({{ plainRefundDate }}). Ask for a swap with an earlier refund date.
          </p>
        </div>
      </div>

      <div v-if="counterparty" class="cc-card" data-testid="cross-chain-counterparty-card">
        <h3>What you receive</h3>
        <div class="cc-meta-row">
          <span class="muted">Swap amount</span>
          <strong data-testid="cross-chain-counterparty-amount">{{ counterparty.amountFormatted }}</strong>
        </div>
        <div class="cc-meta-row">
          <span class="muted">Asset</span>
          <span>{{ counterparty.asset }} ({{ counterparty.chain }})</span>
        </div>
        <p v-if="claimCost?.never" role="alert" class="small error" data-testid="cross-chain-claim-never">
          You cannot claim these coins: {{ counterparty.amountFormatted }} is too small to cover the minimum network fee.
        </p>
        <p v-else-if="claimCost?.belowMinRelay" role="alert" class="small error" data-testid="cross-chain-claim-dear">
          {{ counterparty.amountFormatted }} is very small: half of the coin is below the normal network fee.
        </p>
      </div>

      <div class="cc-card">
        <h3>Payout addresses (your own wallet)</h3>
        <div v-if="destinationAddress" class="cc-field">
          <span class="muted small">Swap payout address</span>
          <code class="cc-address" data-testid="cross-chain-destination">{{ destinationAddress }}</code>
        </div>
        <div v-if="ownPayoutAddress" class="cc-field">
          <span class="muted small">Refund payout address</span>
          <code class="cc-address" data-testid="cross-chain-refund-destination">{{ ownPayoutAddress }}</code>
        </div>
      </div>

      <details class="cc-details">
        <summary class="small muted">Details</summary>
        <div class="cc-card cc-details-body" data-testid="cross-chain-timelocks-card">
          <div v-if="refundTimeUnix" class="cc-meta-row">
            <span class="muted">Refund date</span>
            <code class="cc-mono" data-testid="cross-chain-refund-time">{{ formatUnixTime(refundTimeUnix) }}</code>
          </div>
          <div v-if="responderRefundTimeUnix" class="cc-meta-row">
            <span class="muted">Other side refund date</span>
            <code class="cc-mono">{{ formatUnixTime(responderRefundTimeUnix) }}</code>
          </div>
          <div v-if="lockDestination" class="cc-field">
            <span class="muted small">Lock destination</span>
            <code class="cc-address">{{ lockDestination }}</code>
          </div>
          <div v-if="hashLockHex" class="cc-field">
            <span class="muted small">Swap hash</span>
            <code class="cc-address" data-testid="cross-chain-hashlock">{{ hashLockHex }}</code>
          </div>
          <div v-if="swapId" class="cc-meta-row">
            <span class="muted">Swap ID</span>
            <code class="cc-mono">{{ swapId }}</code>
          </div>
        </div>
      </details>

      <p class="small muted cc-notice">
        Vase pre-signs fixed network fee steps at lock time (never more than half of the coin, and never above 2,187 sat/vB on Bitcoin or 100x normal fee on other chains) and pays only to your own wallet addresses.
      </p>
    </div>

    <footer class="cc-approval-footer">
      <p v-if="errorMessage" role="alert" class="error">{{ errorMessage }}</p>
      <div class="actions cc-actions">
        <button type="button" data-testid="cross-chain-approve" :disabled="busy" @click="emit('approve')">
          {{ approveButtonLabel }}
        </button>
        <button type="button" class="secondary" data-testid="cross-chain-reject" :disabled="busy" @click="emit('cancel')">
          Reject
        </button>
      </div>
    </footer>
  </section>
</template>

<style scoped>
.cc-approval { display: flex; flex-direction: column; flex: 1; min-height: 0; overflow: hidden; }
.cc-approval-header { flex-shrink: 0; display: grid; gap: 0.25rem; padding: var(--approval-pad-top, 0) var(--approval-pad-x, 0) 0.55rem; }
.cc-approval-header h2 { margin: 0; font-size: 1.15rem; line-height: 1.25; }
.cc-badge-row { display: flex; flex-wrap: wrap; align-items: center; gap: 0.4rem; }
.cc-origin-badge, .cc-transport-badge { display: inline-block; width: fit-content; padding: 0.16rem 0.55rem; border-radius: 999px; font-size: 0.78rem; font-weight: 600; background: var(--surface-subtle, rgba(127, 127, 127, 0.14)); }
.cc-transport-badge { font-size: 0.72rem; opacity: 0.88; }
.cc-approval-body { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; display: flex; flex-direction: column; gap: 0.65rem; padding: 0 var(--approval-pad-x, 0) 0.65rem; }
.cc-card { display: grid; gap: 0.4rem; padding: 0.7rem 0.8rem; border-radius: 0.75rem; border: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.24)); }
.cc-card h3 { margin: 0; font-size: 0.85rem; opacity: 0.82; }
.cc-amount { font-size: 1.35rem; font-weight: 700; line-height: 1.2; }
.cc-meta-row { display: flex; justify-content: space-between; align-items: baseline; gap: 0.5rem; font-size: 0.82rem; }
.cc-payout-box { display: grid; gap: 0.25rem; padding: 0.45rem 0.6rem; border-radius: 0.5rem; background: rgba(52, 211, 153, 0.08); border: 1px solid rgba(52, 211, 153, 0.3); }
.cc-field { display: grid; gap: 0.15rem; }
.cc-mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.76rem; overflow-wrap: anywhere; text-align: right; }
.cc-address { display: block; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.75rem; overflow-wrap: anywhere; word-break: break-all; }
.cc-notice { margin: 0; }
.cc-refund-callout { display: grid; gap: 0.3rem; margin-top: 0.25rem; padding: 0.55rem 0.65rem; border-radius: 0.55rem; border: 1px solid rgba(251, 191, 36, 0.45); background: rgba(251, 191, 36, 0.08); }
.cc-details summary { cursor: pointer; }
.cc-details-body { margin-top: 0.4rem; }
.cc-approval-footer { flex-shrink: 0; display: grid; gap: 0.5rem; padding: 0.6rem var(--approval-pad-x, 0) max(var(--approval-pad-bottom, 0px), env(safe-area-inset-bottom)); border-top: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.09)); background: var(--bg-surface, #131822); }
.cc-actions { margin-top: 0; display: flex; gap: 0.65rem; }
.cc-actions > button { flex: 1 1 0; }
</style>
