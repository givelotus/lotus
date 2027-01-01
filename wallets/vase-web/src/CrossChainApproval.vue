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
  // Set only when a Lotus coin can expire before `refundTimeUnix`: from here on anyone may be able to take it.
  coinSafeUntilUnix: { type: Number, default: null },
  // What it costs now to take these coins back: see `costOf` in cross-chain-rpc.js. `counterparty.claimCost` is the same for the other coins.
  refundCost: { type: Object, default: null },
  // What the user locked for the same secret in other swaps: see `lockWhenAgreed` in cross-chain-rpc.js.
  alreadyLocked: { type: String, default: '' },
  // How far the clock of our chain is behind that of the other one, when that is too much for this swap: see `checkTheirLock` there.
  clockLagSeconds: { type: Number, default: null },
  initiatorRefundTimeUnix: { type: Number, default: null },
  responderRefundTimeUnix: { type: Number, default: null },
  destinationAddress: { type: String, default: '' },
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
  if (props.kind === 'lock') {
    return props.role === 'responder'
      ? `Approve ${props.asset} Responder Lock`
      : `Approve ${props.asset} Swap Lock`;
  }
  if (props.kind === 'claim') return `Approve ${props.asset} Swap Claim`;
  if (props.kind === 'refund') return `Approve ${props.asset} Swap Refund`;
  return `Approve ${props.asset} Swap Signature`;
});

const approveButtonLabel = computed(() => {
  if (props.busy) return 'Signing…';
  if (props.kind === 'lock') return props.broadcast ? 'Approve & lock' : 'Approve & sign lock';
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
  return diffSec <= 0 ? 'already refundable' : `in ${formatPlainEnglishDuration(diffSec)}`;
}

function formatPlainEnglishDuration(diffSec) {
  const minutes = Math.round(diffSec / 60);
  if (minutes < 60) return `about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  const hours = Math.round(diffSec / 3600);
  if (hours < 48) return `about ${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  const days = Math.round(diffSec / 86400);
  if (days < 60) return `about ${days} ${days === 1 ? 'day' : 'days'}`;
  const months = Math.round(days / 30.4375);
  if (months < 24) return `about ${months} ${months === 1 ? 'month' : 'months'}`;
  const years = (days / 365.25).toFixed(1).replace(/\.0$/, '');
  return `about ${years} ${years === '1' ? 'year' : 'years'}`;
}

const claimCost = computed(() => (props.kind === 'lock' ? props.counterparty?.claimCost : null));

const plainRefundDate = computed(() => formatPlainEnglishDate(props.refundTimeUnix));
const plainCoinSafeUntil = computed(() => formatPlainEnglishDate(props.coinSafeUntilUnix));
const plainResponderRefundDate = computed(() => formatPlainEnglishDate(props.responderRefundTimeUnix));
const plainRefundDuration = computed(() => formatPlainEnglishDurationFromNow(props.refundTimeUnix));

const here = computed(() => (props.responseMode === 'message-channel' ? 'in this extension' : 'in this browser'));

// From our refund time on it is settled who gets our coins; from the other side's refund time on they
// can take theirs back. Vase must have been open once in between.
const openVaseWindow = computed(() => {
  const from = formatPlainEnglishDate(props.responderRefundTimeUnix);
  const to = formatPlainEnglishDate(props.initiatorRefundTimeUnix);
  return from && to ? { from, to } : null;
});

const timelockMarginText = computed(() => {
  if (
    Number.isSafeInteger(props.initiatorRefundTimeUnix) &&
    Number.isSafeInteger(props.responderRefundTimeUnix) &&
    props.initiatorRefundTimeUnix > props.responderRefundTimeUnix
  ) {
    const diffSec = props.initiatorRefundTimeUnix - props.responderRefundTimeUnix;
    const hours = (diffSec / 3600).toFixed(1).replace(/\.0$/, '');
    return `${hours}h (${diffSec}s)`;
  }
  return '';
});
</script>

<template>
  <section class="cc-approval" aria-label="Approve cross-chain atomic swap transaction">
    <header class="cc-approval-header">
      <NetworkApprovalBadge :network="network" :badge="networkBadge" />
      <div class="cc-badge-row">
        <span class="cc-origin-badge" title="Verified site origin">{{ origin }}</span>
        <span class="cc-transport-badge">{{ transportBadge }}</span>
        <span class="cc-role-badge">{{ role === 'responder' ? 'Responder' : 'Initiator' }}</span>
      </div>
      <h2 data-testid="cross-chain-approval-title">{{ actionTitle }}</h2>
    </header>

    <div class="cc-approval-body">
      <div class="cc-card cc-card-primary">
        <h3>{{ kind === 'lock' ? 'Amount you are locking' : kind === 'claim' ? 'Amount you are claiming' : 'Amount you are refunding' }}</h3>
        <div class="cc-amount" data-testid="cross-chain-amount">{{ amountFormatted }}</div>
        <div class="cc-meta-row">
          <span class="muted">Asset / Chain</span>
          <span data-testid="cross-chain-asset">{{ asset }} ({{ chain }})</span>
        </div>
        <div class="cc-meta-row">
          <span class="muted">Exact base units</span>
          <code class="cc-mono">{{ amountAtoms }}</code>
        </div>
        <div class="cc-meta-row">
          <span class="muted">Network fee now</span>
          <span data-testid="cross-chain-fee">{{ feeFormatted || (feeAtoms ? `${feeAtoms} units` : 'Wallet-computed') }}</span>
        </div>
        <div v-if="kind === 'lock' && plainRefundDate" class="cc-refund-callout" data-testid="cross-chain-refund-date-plain">
          <div class="cc-meta-row">
            <span class="muted">Refundable date</span>
            <strong>{{ plainRefundDate }}</strong>
          </div>
          <p class="small cc-notice">
            If this swap does not finish, your {{ amountFormatted }} stays locked until <strong>{{ plainRefundDate }}</strong> ({{ plainRefundDuration }}).
          </p>
          <p v-if="refundCost?.never" role="alert" class="small error" data-testid="cross-chain-refund-never">
            You cannot take these coins back: {{ amountFormatted }} is too little. The network takes no payment that is so small after its fee.
            If this swap does not finish, they stay in the lock for ever.
          </p>
          <p v-else-if="refundCost?.isDear" role="alert" class="small error" data-testid="cross-chain-refund-dear">
            To take these coins back costs {{ refundCost.feeFormatted }} at the network fee of now, and they are {{ amountFormatted }}.
            If this swap does not finish and fees stay so high, you get little or nothing back.
          </p>
          <p v-if="plainCoinSafeUntil" role="alert" class="small error" data-testid="cross-chain-coin-expires">
            You can lose these coins: {{ asset }} coins expire. Your {{ amountFormatted }} is safe in this lock only until about <strong>{{ plainCoinSafeUntil }}</strong>.
            After that anyone can take it, and you cannot take it back before {{ plainRefundDate }}. Ask for a swap with an earlier refund date.
          </p>
          <p v-if="clockLagSeconds" role="alert" class="small error" data-testid="cross-chain-slow-chain">
            You can lose these coins: {{ asset }} blocks are slow, and the clock of that chain is {{ formatPlainEnglishDuration(clockLagSeconds) }} behind the clock of {{ counterparty?.asset }}.
            The other side can get their {{ counterparty?.amountFormatted }} back before you can take back your {{ amountFormatted }}, and then take yours too.
            Your refund also comes later than the date above. Ask for a swap with more time between the two refund times.
          </p>
          <p v-if="role === 'responder' && openVaseWindow && !claimCost?.never" class="small cc-notice" data-testid="cross-chain-open-vase">
            Vase takes your {{ counterparty?.amountFormatted }} for you, but only while Vase is open and unlocked {{ here }},
            with this same wallet and on this same network. Open it and unlock it between <strong>{{ openVaseWindow.from }}</strong> and <strong>{{ openVaseWindow.to }}</strong>,
            and leave it open until it no longer shows this swap.
            After that time the other side can take back their coins, even if they already have yours.
            Vase locks itself when you do not use it. Vase on a phone cannot finish this swap. Vase in another browser can, but only if you are signed in to the same Vase account in both.
          </p>
        </div>
      </div>

      <div class="cc-card" data-testid="cross-chain-counterparty-card">
        <h3>Counterparty leg</h3>
        <p v-if="alreadyLocked" role="alert" class="small error" data-testid="cross-chain-already-locked">
          You locked {{ alreadyLocked }} with the same secret already, in another swap.
          The other side can take that and your {{ amountFormatted }}, and you may be paid only once.
          If you took it back only now, wait an hour: until then the network can still undo that.
        </p>
        <template v-if="counterparty">
          <div class="cc-meta-row">
            <span class="muted">Status</span>
            <strong :class="counterparty.verified ? 'cc-verified' : 'cc-unverified'">
              {{ counterparty.verified ? `Verified on-chain (${counterparty.confirmations ?? 0} conf)` : 'Not yet locked on-chain' }}
            </strong>
          </div>
          <div class="cc-meta-row">
            <span class="muted">Counterparty amount</span>
            <strong data-testid="cross-chain-counterparty-amount">{{ counterparty.amountFormatted }}</strong>
          </div>
          <div v-if="claimCost" class="cc-meta-row">
            <span class="muted">Network fee to get them, now</span>
            <span data-testid="cross-chain-claim-cost">{{ claimCost.feeFormatted }}</span>
          </div>
          <p v-if="claimCost?.never" role="alert" class="small error" data-testid="cross-chain-claim-never">
            You will not get these coins: {{ counterparty.amountFormatted }} is too little. The network takes no payment that is so small after its fee.
            The other side can take your {{ amountFormatted }}, and you get nothing.
          </p>
          <p v-else-if="claimCost?.isDear" role="alert" class="small error" data-testid="cross-chain-claim-dear">
            To get these coins costs {{ claimCost.feeFormatted }} at the network fee of now, and they are {{ counterparty.amountFormatted }}.
            If fees stay so high, you get little or nothing for your {{ amountFormatted }}.
          </p>
          <div class="cc-meta-row">
            <span class="muted">Counterparty chain</span>
            <span>{{ counterparty.asset }} ({{ counterparty.chain }})</span>
          </div>
          <div v-if="counterparty.refundTimeUnix" class="cc-meta-row">
            <span class="muted">Counterparty refund time</span>
            <code class="cc-mono">{{ formatUnixTime(counterparty.refundTimeUnix) }}</code>
          </div>
        </template>
        <p v-else class="small muted cc-notice" data-testid="cross-chain-counterparty-warning">
          Counterparty has not locked yet. Your {{ amountFormatted }} will remain locked in this HTLC until your refund timelock passes unless claimed with the swap secret.
        </p>
      </div>

      <div class="cc-card" data-testid="cross-chain-timelocks-card">
        <h3>Timelocks &amp; Hash Lock</h3>
        <div v-if="refundTimeUnix" class="cc-meta-row">
          <span class="muted">This leg refund time</span>
          <code class="cc-mono" data-testid="cross-chain-refund-time">{{ formatUnixTime(refundTimeUnix) }}</code>
        </div>
        <div v-if="initiatorRefundTimeUnix" class="cc-meta-row">
          <span class="muted">Initiator refund (T_A)</span>
          <code class="cc-mono">{{ formatUnixTime(initiatorRefundTimeUnix) }}</code>
        </div>
        <div v-if="responderRefundTimeUnix" class="cc-meta-row">
          <span class="muted">Responder refund (T_B)</span>
          <code class="cc-mono">{{ formatUnixTime(responderRefundTimeUnix) }}</code>
        </div>
        <div v-if="timelockMarginText" class="cc-meta-row">
          <span class="muted">Safety margin (T_A − T_B)</span>
          <span>{{ timelockMarginText }}</span>
        </div>
        <div v-if="hashLockHex" class="cc-field">
          <span class="muted small">SHA-256 hash lock</span>
          <code class="cc-address" data-testid="cross-chain-hashlock">{{ hashLockHex }}</code>
        </div>
      </div>

      <div class="cc-card">
        <h3>{{ kind === 'lock' ? 'HTLC lock &amp; counterparty key' : 'Payout destination (your Vase wallet)' }}</h3>
        <div v-if="destinationAddress" class="cc-field">
          <span class="muted small">Wallet-derived destination</span>
          <code class="cc-address" data-testid="cross-chain-destination">{{ destinationAddress }}</code>
        </div>
        <div v-if="lockDestination" class="cc-field">
          <span class="muted small">HTLC lock address / root</span>
          <code class="cc-address">{{ lockDestination }}</code>
        </div>
        <div v-if="recipientPubkeyHex && kind === 'lock'" class="cc-field">
          <span class="muted small">Claim recipient public key</span>
          <code class="cc-address">{{ recipientPubkeyHex }}</code>
        </div>
        <div v-if="swapId" class="cc-meta-row">
          <span class="muted">Swap ID</span>
          <code class="cc-mono">{{ swapId }}</code>
        </div>
      </div>

      <p class="small muted cc-notice">
        Vase verifies on-chain swap terms, pays claims and refunds only to your own wallet-derived addresses, and computes every fee itself.
        On Bitcoin and some other chains the other side can put their transaction in the place of a claim or refund that waits.
        There Vase raises the fee of yours without asking again: up to half of the coins, and more when the other side tries to take them, or can do that within a day.
      </p>
    </div>

    <footer class="cc-approval-footer">
      <p v-if="kind === 'claim' && role === 'initiator' && broadcast && plainResponderRefundDate" class="small cc-notice" data-testid="cross-chain-claim-keep-open">
        This claim makes the secret of the swap public. Open Vase {{ here }} right after it, and leave it open until it no longer shows this swap.
        If the claim is not in a block by <strong>{{ plainResponderRefundDate }}</strong>, the other side can take both coins.
      </p>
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
.cc-approval {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.cc-approval-header {
  flex-shrink: 0;
  display: grid;
  gap: 0.25rem;
  padding: var(--approval-pad-top, 0) var(--approval-pad-x, 0) 0.55rem;
}
.cc-approval-header h2 {
  margin: 0;
  font-size: 1.15rem;
  line-height: 1.25;
}
.cc-badge-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
}
.cc-origin-badge,
.cc-transport-badge,
.cc-role-badge {
  display: inline-block;
  width: fit-content;
  padding: 0.16rem 0.55rem;
  border-radius: 999px;
  font-size: 0.78rem;
  font-weight: 600;
  background: var(--surface-subtle, rgba(127, 127, 127, 0.14));
}
.cc-transport-badge,
.cc-role-badge {
  font-size: 0.72rem;
  opacity: 0.88;
}
.cc-approval-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  padding: 0 var(--approval-pad-x, 0) 0.65rem;
}
.cc-card {
  display: grid;
  gap: 0.4rem;
  padding: 0.7rem 0.8rem;
  border-radius: 0.75rem;
  border: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.24));
}
.cc-card h3 {
  margin: 0;
  font-size: 0.85rem;
  opacity: 0.82;
}
.cc-amount {
  font-size: 1.35rem;
  font-weight: 700;
  line-height: 1.2;
}
.cc-meta-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 0.5rem;
  font-size: 0.82rem;
}
.cc-field {
  display: grid;
  gap: 0.15rem;
}
.cc-mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.76rem;
  overflow-wrap: anywhere;
  text-align: right;
}
.cc-address {
  display: block;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.75rem;
  overflow-wrap: anywhere;
  word-break: break-all;
}
.cc-verified {
  color: var(--status-success, #34d399);
}
.cc-unverified {
  color: var(--status-warning, #fbbf24);
}
.cc-notice {
  margin: 0;
}
.cc-refund-callout {
  display: grid;
  gap: 0.3rem;
  margin-top: 0.25rem;
  padding: 0.55rem 0.65rem;
  border-radius: 0.55rem;
  border: 1px solid rgba(251, 191, 36, 0.45);
  background: rgba(251, 191, 36, 0.08);
}
.cc-approval-footer {
  flex-shrink: 0;
  display: grid;
  gap: 0.5rem;
  padding: 0.6rem var(--approval-pad-x, 0) max(var(--approval-pad-bottom, 0px), env(safe-area-inset-bottom));
  border-top: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.09));
  background: var(--bg-surface, #131822);
}
.cc-actions {
  margin-top: 0;
  display: flex;
  gap: 0.65rem;
}
.cc-actions > button {
  flex: 1 1 0;
}
</style>
