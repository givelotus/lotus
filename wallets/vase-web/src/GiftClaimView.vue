<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { saveContact } from './contacts.js';
import { DEFAULT_PAYREQ_SERVER_ORIGIN, sendGiftClaimedReceipt } from './payreq-inbox.js';
import { formatGroupedExactXpi } from './display-xpi.js';
import { parseLiveAmount } from './live-amount.js';
import { convertAvuToAtoms, convertUsdToAtoms, formatXpiUsdEstimate } from './price-reference.js';
import {
  GIFT_CLAIM_DEFAULT_EXPIRY_BLOCKS,
  GIFT_CLAIM_DUST_LIMIT_ATOMS,
  GIFT_CLAIM_NOTE_MAX_LENGTH,
  assertGiftClaimNetwork,
  assertGiftFundingAmount,
  buildGiftClaimArtifact,
  chainNetworkName,
  checkGiftUtxoStatus,
  claimGift,
  createAndFundGift,
  estimateGiftClaimFeeAtoms,
  listPendingGifts,
  redactGiftSecret,
  refundGift,
} from './gift-claim.js';

const props = defineProps({
  open: { type: Boolean, default: false },
  mode: { type: String, default: 'create' }, // 'create' | 'claim'
  parsedClaim: { type: Object, default: null },
  claimError: { type: String, default: '' },
  wallet: { type: Object, default: null },
  chain: { type: Object, required: true },
  seed: { type: Uint8Array, default: null },
  checkpoint: { type: String, default: '' },
  spendableAtoms: { type: BigInt, default: 0n },
  priceReference: { type: Object, default: null },
  initialAmount: { type: String, default: '' },
  initialNote: { type: String, default: '' },
  senderPaymentCode: { type: String, default: '' },
  senderName: { type: String, default: '' },
  senderKeys: { type: Object, default: null },
  payreqServerOrigin: { type: String, default: '' },
  busy: { type: Boolean, default: false },
});

const emit = defineEmits(['close', 'complete', 'create-wallet-and-claim']);

// Create Gift state
const amountUnit = ref('XPI');
const amountInput = ref('');
const expiryPreset = ref('7d');
const giftNote = ref('');
const recipientLabel = ref('');
const working = ref(false);
const error = ref('');
const createdShareUrl = ref('');
const copyStatus = ref('');
const pendingGifts = ref([]);
const currentTipHeight = ref(null);

// Claim Gift state
const utxoStatus = ref(null);
const claimResult = ref(null);
const pairContacts = ref(true);

const activeNetwork = computed(() => chainNetworkName(props.chain));

const expiryBlocks = computed(() => {
  if (expiryPreset.value === '1d') return 24 * 30;
  if (expiryPreset.value === '30d') return 30 * 24 * 30;
  return GIFT_CLAIM_DEFAULT_EXPIRY_BLOCKS;
});

const availableUnits = computed(() => {
  const units = ['XPI'];
  if (props.priceReference?.avuPerXpi) units.push('AVU');
  if (props.priceReference?.usdPerXpi) units.push('USD');
  return units;
});

const resolvedGiftAtoms = computed(() => {
  const raw = amountInput.value.trim();
  if (!raw) return { atoms: null, error: '' };
  try {
    if (amountUnit.value === 'XPI') {
      return { atoms: parseLiveAmount(raw), error: '' };
    }
    if (!/^\d+(?:\.\d{1,8})?$/.test(raw)) {
      return { atoms: null, error: `Enter a valid positive ${amountUnit.value} amount.` };
    }
    const num = Number(raw);
    if (!Number.isFinite(num) || num <= 0) {
      return { atoms: null, error: `Enter a valid positive ${amountUnit.value} amount.` };
    }
    const atoms = amountUnit.value === 'AVU'
      ? convertAvuToAtoms(num, props.priceReference)
      : convertUsdToAtoms(num, props.priceReference);
    if (atoms === null || atoms <= 0n) {
      return { atoms: null, error: `${amountUnit.value} reference pricing is unavailable.` };
    }
    return { atoms, error: '' };
  } catch (failure) {
    return { atoms: null, error: failure?.message || 'Invalid gift amount.' };
  }
});

const estimatedClaimFee = computed(() => {
  if (!resolvedGiftAtoms.value.atoms) return null;
  try {
    const dummyArtifact = buildGiftClaimArtifact({
      claimKeyHex: 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
      refundKeyHex: 'e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd13',
      refundHeight: 100n,
    });
    const fee = estimateGiftClaimFeeAtoms({
      chain: props.chain,
      artifact: dummyArtifact,
      giftAtoms: resolvedGiftAtoms.value.atoms,
    });
    assertGiftFundingAmount(resolvedGiftAtoms.value.atoms, fee, GIFT_CLAIM_DUST_LIMIT_ATOMS);
    return { fee, error: '' };
  } catch (failure) {
    return { fee: null, error: failure?.message || 'Gift amount is too small to claim.' };
  }
});

const canCreateGift = computed(() =>
  Boolean(
    props.wallet
    && props.seed
    && !working.value
    && !props.busy
    && resolvedGiftAtoms.value.atoms
    && estimatedClaimFee.value?.fee !== null
    && !estimatedClaimFee.value?.error,
  ),
);

function refreshPendingGifts() {
  if (!props.checkpoint) {
    pendingGifts.value = [];
    return;
  }
  pendingGifts.value = listPendingGifts(props.checkpoint);
}

async function refreshTipHeight() {
  if (!props.wallet?.indexer?.tipHeight) return;
  try {
    currentTipHeight.value = BigInt(await props.wallet.indexer.tipHeight());
  } catch {
    // Non-fatal
  }
}

async function inspectIncomingClaim() {
  error.value = '';
  utxoStatus.value = null;
  claimResult.value = null;
  if (props.claimError) {
    error.value = redactGiftSecret(props.claimError);
    return;
  }
  if (!props.parsedClaim) return;

  try {
    assertGiftClaimNetwork(props.parsedClaim.network, activeNetwork.value);
  } catch (failure) {
    error.value = redactGiftSecret(failure?.message || 'Network mismatch.');
    return;
  }

  if (!props.wallet?.indexer) {
    return;
  }

  working.value = true;
  try {
    const artifact = buildGiftClaimArtifact({
      claimKeyHex: props.parsedClaim.claimPubkeyHex,
      refundKeyHex: props.parsedClaim.refundPubkeyHex,
      refundHeight: props.parsedClaim.refundHeight,
    });
    utxoStatus.value = await checkGiftUtxoStatus({
      indexer: props.wallet.indexer,
      artifact,
      txid: props.parsedClaim.txid,
      vout: props.parsedClaim.vout,
    });
    if (utxoStatus.value.status === 'already_claimed') {
      error.value = 'This gift has already been claimed';
    }
  } catch (failure) {
    error.value = redactGiftSecret(failure?.message || 'Could not verify gift on-chain.');
  } finally {
    working.value = false;
  }
}

async function handleCreateGift() {
  if (!canCreateGift.value) return;
  error.value = '';
  copyStatus.value = '';
  working.value = true;
  try {
    const outcome = await createAndFundGift({
      wallet: props.wallet,
      chain: props.chain,
      seed: props.seed,
      checkpoint: props.checkpoint,
      giftAtoms: resolvedGiftAtoms.value.atoms,
      expiryBlocks: expiryBlocks.value,
      note: giftNote.value,
      recipientLabel: recipientLabel.value.trim(),
      senderPaymentCode: props.senderPaymentCode,
      senderName: props.senderName,
    });
    createdShareUrl.value = outcome.shareUrl;
    amountInput.value = '';
    giftNote.value = '';
    recipientLabel.value = '';
    refreshPendingGifts();
    emit('complete', outcome);
  } catch (failure) {
    error.value = redactGiftSecret(failure?.message || 'Could not create gift link.');
  } finally {
    working.value = false;
  }
}

async function copyShareUrl() {
  if (!createdShareUrl.value) return;
  try {
    await navigator.clipboard.writeText(createdShareUrl.value);
    copyStatus.value = 'Gift link copied.';
  } catch {
    copyStatus.value = 'Copy failed — select and copy the link manually.';
  }
}

async function nativeShareUrl() {
  if (!createdShareUrl.value || !navigator.share) return copyShareUrl();
  try {
    await navigator.share({
      title: 'Lotus (XPI) Gift',
      text: 'Claim your Lotus (XPI) gift:',
      url: createdShareUrl.value,
    });
    copyStatus.value = 'Gift link shared.';
  } catch {
    // User cancelled share sheet; Pending Gift is already saved.
  }
}

async function handleClaim() {
  if (!props.parsedClaim || working.value) return;
  if (!props.wallet) {
    emit('create-wallet-and-claim', props.parsedClaim);
    return;
  }
  error.value = '';
  working.value = true;
  try {
    const dest = props.wallet.localReceiveAddress().raw;
    const result = await claimGift({
      chain: props.chain,
      indexer: props.wallet.indexer,
      parsedLink: props.parsedClaim,
      destinationAddress: dest,
    });
    if (pairContacts.value && props.parsedClaim.senderPaymentCode) {
      if (props.checkpoint) {
        saveContact(
          props.checkpoint,
          props.parsedClaim.senderPaymentCode,
          props.parsedClaim.senderName || 'Link Sender',
        );
      }
      if (props.senderKeys?.scanSecret && props.senderPaymentCode) {
        void sendGiftClaimedReceipt({
          serverOrigin: props.payreqServerOrigin || DEFAULT_PAYREQ_SERVER_ORIGIN,
          senderPaymentCode: props.parsedClaim.senderPaymentCode,
          claimTxid: result.txid,
          fundingTxid: props.parsedClaim.txid,
          recipientName: props.senderName,
          recipientPaymentCode: props.senderPaymentCode,
          recipientSecretKey: props.senderKeys.scanSecret,
        }).catch(() => {});
      }
    }
    claimResult.value = result;
    emit('complete', result);
  } catch (failure) {
    error.value = redactGiftSecret(failure?.message || 'Could not claim gift.');
  } finally {
    working.value = false;
  }
}

async function handleRefund(giftRecord) {
  if (!props.wallet || !props.seed || working.value) return;
  error.value = '';
  working.value = true;
  try {
    const dest = props.wallet.localReceiveAddress().raw;
    await refundGift({
      chain: props.chain,
      indexer: props.wallet.indexer,
      seed: props.seed,
      giftRecord,
      destinationAddress: dest,
      checkpoint: props.checkpoint,
    });
    refreshPendingGifts();
    emit('complete', { refunded: giftRecord.id });
  } catch (failure) {
    error.value = redactGiftSecret(failure?.message || 'Could not reclaim gift.');
  } finally {
    working.value = false;
  }
}

function closeSheet() {
  // Discard sender's in-memory copy of #k on close.
  createdShareUrl.value = '';
  copyStatus.value = '';
  emit('close');
}

watch(
  () => [props.open, props.mode, props.parsedClaim, props.wallet],
  ([isOpen]) => {
    if (!isOpen) return;
    error.value = '';
    copyStatus.value = '';
    if (props.mode === 'claim') {
      pairContacts.value = true;
      void inspectIncomingClaim();
    } else {
      if (props.initialAmount && !amountInput.value) amountInput.value = props.initialAmount;
      if (props.initialNote && !giftNote.value) giftNote.value = props.initialNote;
      refreshPendingGifts();
      void refreshTipHeight();
    }
  },
);

onMounted(() => {
  if (props.open && props.mode === 'claim') {
    void inspectIncomingClaim();
  } else if (props.open) {
    refreshPendingGifts();
    void refreshTipHeight();
  }
});
</script>

<template>
  <div
    v-if="open"
    class="inbox-drawer-backdrop"
    role="dialog"
    aria-modal="true"
    aria-labelledby="gift-claim-title"
    data-testid="gift-claim-view"
    @click.self="closeSheet"
  >
    <div class="gift-sheet-card">
      <header class="gift-sheet-header">
        <div>
          <h2 id="gift-claim-title">{{ mode === 'claim' ? 'Claim Lotus Payment' : 'Send via Link' }}</h2>
          <p class="small muted">
            {{ mode === 'claim'
              ? 'Server-blind Claim Link (xpi.cash/c)'
              : 'Lock XPI in a Claim Link and share it via any messaging app.' }}
          </p>
        </div>
        <button type="button" class="icon-action-btn" aria-label="Close Gift view" @click="closeSheet">✕</button>
      </header>

      <!-- CLAIM MODE -->
      <template v-if="mode === 'claim'">
        <div v-if="claimResult" class="gift-result" data-testid="gift-claimed-result">
          <p class="gift-result-headline">
            Claimed {{ formatGroupedExactXpi(claimResult.sweptAtoms) }}!
          </p>
          <p class="small muted">
            Fee: {{ formatGroupedExactXpi(claimResult.feeAtoms) }} · TxID:
            <code>{{ claimResult.txid.slice(0, 14) }}…{{ claimResult.txid.slice(-8) }}</code>
          </p>
          <div class="gift-sheet-actions">
            <button type="button" @click="closeSheet">Done</button>
          </div>
        </div>

        <div v-else class="gift-claim-body">
          <div v-if="parsedClaim" class="gift-claim-summary">
            <p class="small muted">
              Network: <strong>{{ parsedClaim.network }}</strong> · Refund after block #{{ parsedClaim.refundHeight }}
            </p>
            <p v-if="utxoStatus?.status === 'unspent'" class="gift-amount-display">
              {{ formatGroupedExactXpi(utxoStatus.valueAtoms) }}
            </p>
            <p v-if="parsedClaim.note" class="gift-note-box">“{{ parsedClaim.note }}”</p>
            <label v-if="parsedClaim.senderPaymentCode && wallet" class="gift-pair-toggle small">
              <input v-model="pairContacts" type="checkbox">
              <span>
                Add {{ parsedClaim.senderName || 'sender' }} to Contacts &amp; share my Payment Code
              </span>
            </label>
          </div>

          <p v-if="error" role="alert" class="error small" data-testid="gift-claim-error">{{ error }}</p>

          <div class="gift-sheet-actions">
            <button type="button" class="secondary" @click="closeSheet">Close</button>
            <button
              v-if="parsedClaim && !error && utxoStatus?.status !== 'already_claimed'"
              type="button"
              :disabled="working"
              data-testid="gift-claim-btn"
              @click="handleClaim"
            >
              <template v-if="!wallet">
                {{ working ? 'Creating wallet…' : 'Create Wallet & Claim Gift' }}
              </template>
              <template v-else>
                {{ working
                  ? 'Claiming…'
                  : utxoStatus?.valueAtoms
                    ? `Claim ${formatGroupedExactXpi(utxoStatus.valueAtoms)}`
                    : 'Claim Gift' }}
              </template>
            </button>
          </div>
        </div>
      </template>

      <!-- CREATE & PENDING GIFTS MODE -->
      <template v-else>
        <div v-if="createdShareUrl" class="gift-share-box" data-testid="gift-share-box">
          <p class="gift-result-headline">Gift funded & saved to Pending Gifts</p>
          <p class="small muted">Share this link privately. The claim secret is discarded when you close this sheet.</p>
          <input
            :value="createdShareUrl"
            type="text"
            readonly
            aria-label="Shareable gift claim link"
            class="gift-url-input"
            @focus="$event.target.select()"
          >
          <p v-if="copyStatus" role="status" class="small handle-verified">{{ copyStatus }}</p>
          <div class="gift-sheet-actions">
            <button type="button" class="secondary" @click="copyShareUrl">Copy Link</button>
            <button type="button" @click="nativeShareUrl">Share</button>
            <button type="button" class="secondary" @click="createdShareUrl = ''">Done</button>
          </div>
        </div>

        <form v-else class="gift-form" @submit.prevent="handleCreateGift">
          <div class="gift-field">
            <label for="gift-amount-input" class="small">Gift amount</label>
            <div class="gift-amount-row">
              <input
                id="gift-amount-input"
                v-model="amountInput"
                type="text"
                inputmode="decimal"
                class="gift-input"
                :placeholder="`Amount in ${amountUnit}`"
              >
              <select v-model="amountUnit" class="gift-unit-select" aria-label="Gift amount unit">
                <option v-for="unit in availableUnits" :key="unit" :value="unit">{{ unit }}</option>
              </select>
            </div>
            <p v-if="resolvedGiftAtoms.atoms" class="small muted">
              {{ formatGroupedExactXpi(resolvedGiftAtoms.atoms) }}
              <template v-if="priceReference">
                (≈ {{ formatXpiUsdEstimate(resolvedGiftAtoms.atoms, priceReference.usdPerXpi) }} USD)
              </template>
              <template v-if="estimatedClaimFee?.fee !== null">
                · Claim fee: {{ formatGroupedExactXpi(estimatedClaimFee.fee) }}
              </template>
            </p>
            <p v-if="resolvedGiftAtoms.error" class="small error">{{ resolvedGiftAtoms.error }}</p>
            <p v-else-if="estimatedClaimFee?.error" class="small error">{{ estimatedClaimFee.error }}</p>
          </div>

          <div class="gift-field">
            <label for="gift-expiry-select" class="small">Expiry (reclaimable if unclaimed)</label>
            <select id="gift-expiry-select" v-model="expiryPreset" class="gift-input">
              <option value="1d">24 hours (~720 blocks)</option>
              <option value="7d">7 days (~5,040 blocks, default)</option>
              <option value="30d">30 days (~21,600 blocks)</option>
            </select>
          </div>

          <div class="gift-field">
            <label for="gift-recipient-label" class="small">Recipient name (optional, local only)</label>
            <input
              id="gift-recipient-label"
              v-model="recipientLabel"
              type="text"
              class="gift-input"
              placeholder="e.g. Alex"
            >
          </div>

          <div class="gift-field">
            <label for="gift-note-input" class="small">Gift note (optional, included in link)</label>
            <input
              id="gift-note-input"
              v-model="giftNote"
              type="text"
              class="gift-input"
              :maxlength="GIFT_CLAIM_NOTE_MAX_LENGTH"
              placeholder="Enjoy some Lotus!"
            >
          </div>

          <p v-if="error" role="alert" class="error small">{{ error }}</p>

          <div class="gift-sheet-actions">
            <button type="button" class="secondary" @click="closeSheet">Cancel</button>
            <button type="submit" :disabled="!canCreateGift" data-testid="gift-create-btn">
              {{ working ? 'Funding Gift…' : 'Fund & Create Link' }}
            </button>
          </div>
        </form>

        <section v-if="pendingGifts.length > 0" class="gift-pending-section" aria-label="Pending Claim Links">
          <h3>Pending Claim Links</h3>
          <ul class="gift-pending-list">
            <li v-for="item in pendingGifts" :key="item.id" class="gift-pending-item">
              <div>
                <strong>{{ item.recipientLabel || 'Gift Link' }}</strong>
                <span class="small muted"> · {{ formatGroupedExactXpi(BigInt(item.giftAtoms)) }}</span>
                <p class="small muted">
                  Status: {{ item.status }} · Reclaim after #{{ item.refundHeight }}
                </p>
              </div>
              <button
                v-if="item.status === 'pending'"
                type="button"
                class="secondary small"
                :disabled="working || (currentTipHeight !== null && currentTipHeight < BigInt(item.refundHeight))"
                @click="handleRefund(item)"
              >Reclaim</button>
            </li>
          </ul>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.gift-sheet-card {
  width: min(100%, 520px);
  max-height: 90vh;
  overflow-y: auto;
  background: var(--surface, #141820);
  border: 1px solid var(--border, rgba(255, 255, 255, 0.12));
  border-radius: 16px;
  padding: 1.25rem;
  display: grid;
  gap: 1rem;
}
.gift-sheet-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 1rem;
}
.gift-sheet-header h2,
.gift-sheet-header p {
  margin: 0;
}
.gift-form,
.gift-field,
.gift-claim-body,
.gift-share-box {
  display: grid;
  gap: 0.6rem;
}
.gift-amount-row,
.gift-sheet-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: center;
}
.gift-input,
.gift-url-input {
  flex: 1 1 200px;
  min-width: 0;
}
.gift-amount-display {
  font-size: 1.75rem;
  font-weight: 700;
  margin: 0.25rem 0;
}
.gift-note-box {
  padding: 0.6rem 0.8rem;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.05);
  margin: 0;
}
.gift-pending-section {
  border-top: 1px solid var(--border, rgba(255, 255, 255, 0.1));
  padding-top: 0.85rem;
  display: grid;
  gap: 0.5rem;
}
.gift-pending-section h3 {
  margin: 0;
  font-size: 0.95rem;
}
.gift-pending-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: grid;
  gap: 0.5rem;
}
.gift-pending-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.75rem;
  padding: 0.5rem 0.75rem;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.04);
}
.gift-pending-item p {
  margin: 0.15rem 0 0;
}
.gift-result-headline {
  font-weight: 600;
  margin: 0;
}
</style>
