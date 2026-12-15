<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import BalanceDiffCard from './BalanceDiffCard.vue';
import { saveContact } from './contacts.js';
import { DEFAULT_PAYREQ_SERVER_ORIGIN, sendGiftClaimedReceipt } from './payreq-inbox.js';
import { formatGroupedExactXpi } from './display-xpi.js';
import { parseLiveAmount } from './live-amount.js';
import { convertAvuToAtoms, convertUsdToAtoms, formatXpiUsdEstimate } from './price-reference.js';
import {
  GIFT_CLAIM_DEFAULT_EXPIRY_BLOCKS,
  GIFT_CLAIM_DEFAULT_THEME,
  GIFT_CLAIM_NOTE_MAX_LENGTH,
  GIFT_CLAIM_UNAVAILABLE,
  assertGiftClaimNetwork,
  buildGiftClaimArtifact,
  chainNetworkName,
  checkGiftUtxoStatus,
  claimGift,
  createAndFundGift,
  decryptTwoLayerClaimInner,
  decryptTwoLayerClaimOuter,
  discoverPendingGifts,
  fetchClaimBlob,
  formatGiftShareMessage,
  generateRandomGiftPin,
  listPendingGifts,
  normalizeGiftPin,
  quoteGiftFunding,
  redactGiftSecret,
  refundGift,
  supportsGiftClaim,
} from './gift-claim.js';

const THEME_CARDS = Object.freeze([
  { id: 'lotus', label: 'Lotus', badge: '✦' },
  { id: 'red-envelope', label: 'Red Envelope', badge: '福' },
  { id: 'gold-seal', label: 'Gold Seal', badge: '★' },
  { id: 'celebration', label: 'Celebration', badge: '✧' },
]);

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

// Create / Generate Payment Link state
const amountUnit = ref('XPI');
const amountInput = ref('');
const expiryPreset = ref('7d');
const giftNote = ref('');
const recipientLabel = ref('');
const pinEnabled = ref(true);
const giftPin = ref(generateRandomGiftPin());
const selectedTheme = ref(GIFT_CLAIM_DEFAULT_THEME);
const working = ref(false);
const error = ref('');
const createdShareUrl = ref('');
const createdPin = ref('');
const createdAmountAtoms = ref(0n);
const includePinInShare = ref(true);
const copyStatus = ref('');
const pendingGifts = ref([]);
const currentTipHeight = ref(null);
/** The network's current fee rate; null until the node reports one. */
const currentFeeRate = ref(null);

// Claim state
const utxoStatus = ref(null);
const claimResult = ref(null);
const claimPinInput = ref('');
const pairContacts = ref(true);
const envelopePhase = ref('sealed'); // 'sealed' | 'opening' | 'fading'
const shortBlobData = ref('');
const shortOuterPreview = ref(null);
const confirmingRefundGift = ref(null);

const activeNetwork = computed(() => chainNetworkName(props.chain));
const paymentLinksAvailable = computed(() => supportsGiftClaim(props.chain));
const activeTheme = computed(() => shortOuterPreview.value?.theme || props.parsedClaim?.theme || selectedTheme.value || GIFT_CLAIM_DEFAULT_THEME);
const effectiveClaimNote = computed(() => shortOuterPreview.value?.messagePreview || props.parsedClaim?.note || '');
const effectiveSenderName = computed(() => shortOuterPreview.value?.senderName || props.parsedClaim?.senderName || '');
const effectivePinRequired = computed(() => Boolean(shortOuterPreview.value?.pinRequired || props.parsedClaim?.pinProtected));

const claimPreviewAtoms = computed(() => {
  if (shortOuterPreview.value?.amountAtoms) return BigInt(shortOuterPreview.value.amountAtoms);
  if (utxoStatus.value?.status === 'unspent' && utxoStatus.value?.valueAtoms) {
    return BigInt(utxoStatus.value.valueAtoms);
  }
  return null;
});

function estimateGiftFeeAtoms(amountAtoms, refundHeight, field) {
  if (!amountAtoms || currentFeeRate.value === null || !paymentLinksAvailable.value) return null;
  try {
    const height = refundHeight !== undefined && refundHeight !== null
      ? BigInt(refundHeight)
      : (currentTipHeight.value ?? 1000n) + BigInt(GIFT_CLAIM_DEFAULT_EXPIRY_BLOCKS);
    const dummyArtifact = buildGiftClaimArtifact({
      claimKeyHex: 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
      refundKeyHex: 'e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd13',
      refundHeight: height,
    });
    const quote = quoteGiftFunding({
      chain: props.chain,
      artifact: dummyArtifact,
      refundHeight: height,
      giftAtoms: amountAtoms,
      feeRate: currentFeeRate.value,
    });
    return quote[field] ?? null;
  } catch {
    return null;
  }
}

const claimPreviewFeeAtoms = computed(() => {
  if (!claimPreviewAtoms.value) return null;
  return estimateGiftFeeAtoms(claimPreviewAtoms.value, props.parsedClaim?.refundHeight, 'claimFeeAtoms');
});

const refundPreviewFeeAtoms = computed(() => {
  const item = confirmingRefundGift.value;
  if (!item?.giftAtoms) return null;
  return estimateGiftFeeAtoms(BigInt(item.giftAtoms), item.refundHeight, 'refundFeeAtoms');
});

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
  if (currentFeeRate.value === null) {
    return { fee: null, error: 'The network fee is not available right now. Try again in a moment.' };
  }
  if (currentTipHeight.value === null) {
    return { fee: null, error: 'The current block height is unavailable. Try again in a moment.' };
  }
  try {
    const refundHeight = currentTipHeight.value + BigInt(expiryBlocks.value);
    const dummyArtifact = buildGiftClaimArtifact({
      claimKeyHex: 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
      refundKeyHex: 'e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd13',
      refundHeight,
    });
    const { claimFeeAtoms: fee } = quoteGiftFunding({
      chain: props.chain,
      artifact: dummyArtifact,
      refundHeight,
      giftAtoms: resolvedGiftAtoms.value.atoms,
      feeRate: currentFeeRate.value,
    });
    return { fee, error: '' };
  } catch (failure) {
    return { fee: null, error: failure?.message || 'Could not check the gift amount.' };
  }
});

const pinValidationError = computed(() => {
  if (!pinEnabled.value) return '';
  try {
    normalizeGiftPin(giftPin.value);
    return '';
  } catch (failure) {
    return failure?.message || 'Enter a 4-digit PIN.';
  }
});

const canCreateGift = computed(() =>
  Boolean(
    paymentLinksAvailable.value
    && props.wallet
    && props.seed
    && !working.value
    && !props.busy
    && resolvedGiftAtoms.value.atoms
    && estimatedClaimFee.value?.fee !== null
    && !estimatedClaimFee.value?.error
    && !pinValidationError.value,
  ),
);

function regeneratePin() {
  giftPin.value = generateRandomGiftPin();
}

function refreshPendingGifts() {
  if (!props.checkpoint) {
    pendingGifts.value = [];
    return;
  }
  pendingGifts.value = listPendingGifts(props.checkpoint);
}

async function syncDiscoveredGifts() {
  if (!props.wallet || !props.chain || !props.seed || !props.checkpoint) return;
  if (!supportsGiftClaim(props.chain)) return;
  try {
    await discoverPendingGifts({
      wallet: props.wallet,
      chain: props.chain,
      seed: props.seed,
      checkpoint: props.checkpoint,
      indexer: props.wallet.indexer,
    });
    refreshPendingGifts();
  } catch {
    // Non-fatal: keep any already-known pending gifts visible.
  }
}

async function refreshTipHeight() {
  currentTipHeight.value = null;
  if (!props.wallet?.indexer?.tipHeight) return;
  try {
    currentTipHeight.value = BigInt(await props.wallet.indexer.tipHeight());
  } catch {
    // Non-fatal
  }
}

async function refreshFeeRate() {
  currentFeeRate.value = null;
  if (!props.wallet?.currentFeeRate) return;
  try {
    currentFeeRate.value = await props.wallet.currentFeeRate();
  } catch {
    currentFeeRate.value = null;
  }
}

async function inspectIncomingClaim() {
  error.value = '';
  utxoStatus.value = null;
  claimResult.value = null;
  shortBlobData.value = '';
  shortOuterPreview.value = null;
  envelopePhase.value = 'sealed';
  if (props.claimError) {
    error.value = redactGiftSecret(props.claimError);
    return;
  }
  if (!props.parsedClaim || !paymentLinksAvailable.value) return;

  if (props.parsedClaim.isShortBlob) {
    working.value = true;
    try {
      const fetched = await fetchClaimBlob({
        serverOrigin: props.payreqServerOrigin || undefined,
        id: props.parsedClaim.claimId,
      });
      shortBlobData.value = fetched.blob;
      shortOuterPreview.value = decryptTwoLayerClaimOuter({
        blob: fetched.blob,
        urlSecretBytes: props.parsedClaim.urlSecretBytes,
      });
    } catch (failure) {
      error.value = redactGiftSecret(failure?.message || 'Could not load payment link.');
    } finally {
      working.value = false;
    }
    return;
  }

  try {
    assertGiftClaimNetwork(props.parsedClaim.network, activeNetwork.value);
  } catch (failure) {
    error.value = redactGiftSecret(failure?.message || 'Network mismatch.');
    return;
  }

  if (!props.wallet?.indexer || !props.parsedClaim.claimPubkeyHex) {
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
    const pinToUse = pinEnabled.value ? normalizeGiftPin(giftPin.value) : '';
    const outcome = await createAndFundGift({
      wallet: props.wallet,
      chain: props.chain,
      seed: props.seed,
      checkpoint: props.checkpoint,
      giftAtoms: resolvedGiftAtoms.value.atoms,
      expiryBlocks: expiryBlocks.value,
      note: giftNote.value,
      theme: selectedTheme.value,
      pin: pinToUse,
      recipientLabel: recipientLabel.value.trim(),
      senderPaymentCode: props.senderPaymentCode,
      senderName: props.senderName,
      serverOrigin: props.payreqServerOrigin || undefined,
    });
    createdShareUrl.value = outcome.shareUrl;
    createdPin.value = outcome.pin || '';
    createdAmountAtoms.value = BigInt(outcome.gift.giftAtoms);
    includePinInShare.value = true;
    amountInput.value = '';
    giftNote.value = '';
    recipientLabel.value = '';
    refreshPendingGifts();
    emit('complete', outcome);
  } catch (failure) {
    error.value = redactGiftSecret(failure?.message || 'Could not create payment link.');
  } finally {
    working.value = false;
  }
}

async function copyShareUrl() {
  if (!createdShareUrl.value) return;
  const textToCopy = createdAmountAtoms.value > 0n
    ? formatGiftShareMessage({
      amountAtoms: createdAmountAtoms.value,
      shareUrl: createdShareUrl.value,
      pin: createdPin.value,
      includePinInShare: includePinInShare.value,
    })
    : createdShareUrl.value;
  try {
    await navigator.clipboard.writeText(textToCopy);
    copyStatus.value = createdPin.value && !includePinInShare.value
      ? `Payment link copied. Share PIN ${createdPin.value} separately.`
      : 'Payment link copied.';
  } catch {
    copyStatus.value = 'Copy failed — select and copy the link manually.';
  }
}

async function nativeShareUrl() {
  if (!createdShareUrl.value || !navigator.share) return copyShareUrl();
  const shareText = createdAmountAtoms.value > 0n
    ? formatGiftShareMessage({
      amountAtoms: createdAmountAtoms.value,
      shareUrl: createdShareUrl.value,
      pin: createdPin.value,
      includePinInShare: includePinInShare.value,
    })
    : `Claim your Lotus (XPI) payment: ${createdShareUrl.value}`;
  try {
    await navigator.share({
      title: 'Lotus (XPI) Payment Link',
      text: shareText,
    });
    copyStatus.value = 'Payment link shared.';
  } catch {
    // User cancelled share sheet; Pending Claim is already saved.
  }
}

async function handleClaim() {
  if (!props.parsedClaim || !paymentLinksAvailable.value || working.value) return;
  if (!props.wallet) {
    emit('create-wallet-and-claim', props.parsedClaim);
    return;
  }
  error.value = '';
  working.value = true;
  try {
    let activeClaimLink = props.parsedClaim;
    if (props.parsedClaim.isShortBlob) {
      if (!shortBlobData.value) {
        throw new Error('Payment link payload is not loaded.');
      }
      activeClaimLink = await decryptTwoLayerClaimInner({
        blob: shortBlobData.value,
        urlSecretBytes: props.parsedClaim.urlSecretBytes,
        pin: effectivePinRequired.value ? claimPinInput.value : '',
      });
    }
    const dest = props.wallet.localReceiveAddress().raw;
    const result = await claimGift({
      chain: props.chain,
      indexer: props.wallet.indexer,
      parsedLink: activeClaimLink,
      destinationAddress: dest,
      pin: activeClaimLink.pinProtected ? claimPinInput.value : '',
      checkpoint: props.checkpoint,
    });
    if (pairContacts.value && activeClaimLink.senderPaymentCode) {
      if (props.checkpoint) {
        saveContact(
          props.checkpoint,
          activeClaimLink.senderPaymentCode,
          activeClaimLink.senderName || 'Link Sender',
        );
      }
      if (props.senderKeys?.scanSecret && props.senderPaymentCode) {
        void sendGiftClaimedReceipt({
          serverOrigin: props.payreqServerOrigin || DEFAULT_PAYREQ_SERVER_ORIGIN,
          senderPaymentCode: activeClaimLink.senderPaymentCode,
          claimTxid: result.txid,
          fundingTxid: activeClaimLink.txid,
          recipientName: props.senderName,
          recipientPaymentCode: props.senderPaymentCode,
          recipientSecretKey: props.senderKeys.scanSecret,
        }).catch(() => {});
      }
    }
    envelopePhase.value = 'opening';
    claimResult.value = result;
    emit('complete', result);
    setTimeout(() => {
      envelopePhase.value = 'fading';
    }, 550);
  } catch (failure) {
    error.value = redactGiftSecret(failure?.message || 'Could not claim payment.');
  } finally {
    working.value = false;
  }
}

async function handleRefund(giftRecord) {
  if (!paymentLinksAvailable.value || !props.wallet || !props.seed || working.value) return;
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
    confirmingRefundGift.value = null;
    refreshPendingGifts();
    emit('complete', { refunded: giftRecord.id });
  } catch (failure) {
    error.value = redactGiftSecret(failure?.message || 'Could not reclaim link.');
  } finally {
    working.value = false;
  }
}

function closeSheet() {
  createdShareUrl.value = '';
  createdPin.value = '';
  claimPinInput.value = '';
  copyStatus.value = '';
  confirmingRefundGift.value = null;
  envelopePhase.value = 'sealed';
  emit('close');
}

watch(
  () => [props.open, props.mode, props.parsedClaim, props.wallet],
  ([isOpen]) => {
    if (!isOpen) return;
    error.value = '';
    copyStatus.value = '';
    confirmingRefundGift.value = null;
    if (props.mode === 'claim') {
      pairContacts.value = true;
      claimPinInput.value = '';
      void inspectIncomingClaim();
      void refreshFeeRate();
    } else if (paymentLinksAvailable.value) {
      if (props.initialAmount && !amountInput.value) amountInput.value = props.initialAmount;
      if (props.initialNote && !giftNote.value) giftNote.value = props.initialNote;
      giftPin.value = generateRandomGiftPin();
      refreshPendingGifts();
      void syncDiscoveredGifts();
      void refreshTipHeight();
      void refreshFeeRate();
    }
  },
);

onMounted(() => {
  if (props.open && props.mode === 'claim') {
    void inspectIncomingClaim();
    void refreshFeeRate();
  } else if (props.open && paymentLinksAvailable.value) {
    refreshPendingGifts();
    void refreshTipHeight();
    void refreshFeeRate();
  }
});
</script>

<template>
  <div
    v-if="open"
    class="inbox-drawer-backdrop"
    :class="{ 'envelope-backdrop--fading': mode === 'claim' && envelopePhase === 'fading' }"
    role="dialog"
    aria-modal="true"
    aria-labelledby="gift-claim-title"
    data-testid="gift-claim-view"
    @click.self="closeSheet"
  >
    <!-- CLAIM MODE: FULL-BLEED THEMED ENVELOPE -->
    <div
      v-if="mode === 'claim'"
      class="envelope-card"
      :class="`envelope-theme--${activeTheme} envelope-phase--${envelopePhase}`"
      :data-theme="activeTheme"
      data-testid="claim-envelope-card"
    >
      <div class="envelope-seal" aria-hidden="true">
        {{ THEME_CARDS.find(t => t.id === activeTheme)?.badge || '✦' }}
      </div>
      <header class="gift-sheet-header">
        <div>
          <h2 id="gift-claim-title">
            {{ effectiveSenderName ? `${effectiveSenderName} sent you Lotus` : 'Lotus Payment Link' }}
          </h2>
          <p class="small envelope-subtitle">Server-blind Claim Link (xpi.cash/c)</p>
        </div>
        <button type="button" class="icon-action-btn" aria-label="Close Claim view" @click="closeSheet">✕</button>
      </header>

      <div v-if="claimResult" class="gift-result" data-testid="gift-claimed-result">
        <p class="gift-result-headline">
          Claimed {{ formatGroupedExactXpi(claimResult.sweptAtoms) }}!
        </p>
        <p class="small envelope-subtitle">
          Fee: {{ formatGroupedExactXpi(claimResult.feeAtoms) }} · TxID:
          <code>{{ claimResult.txid.slice(0, 14) }}…{{ claimResult.txid.slice(-8) }}</code>
        </p>
        <div class="gift-sheet-actions">
          <button type="button" @click="closeSheet">Continue to Wallet</button>
        </div>
      </div>

      <div v-else class="gift-claim-body">
        <div v-if="parsedClaim && paymentLinksAvailable" class="gift-claim-summary">
          <p v-if="shortOuterPreview?.amountAtoms" class="gift-amount-display">
            {{ formatGroupedExactXpi(shortOuterPreview.amountAtoms) }}
          </p>
          <p v-else-if="utxoStatus?.status === 'unspent'" class="gift-amount-display">
            {{ formatGroupedExactXpi(utxoStatus.valueAtoms) }}
          </p>
          <p v-if="effectiveClaimNote" class="gift-note-box">“{{ effectiveClaimNote }}”</p>
          <p v-if="!parsedClaim.isShortBlob" class="small envelope-subtitle">
            Network: <strong>{{ parsedClaim.network }}</strong> · Refund after block #{{ parsedClaim.refundHeight }}
          </p>

          <BalanceDiffCard
            v-if="claimPreviewAtoms && utxoStatus?.status !== 'already_claimed'"
            kind="gift-claim"
            :amount-atoms="claimPreviewAtoms"
            :fee-atoms="claimPreviewFeeAtoms"
          />

          <div v-if="effectivePinRequired && wallet" class="gift-field">
            <label for="claim-pin-input" class="small">Enter 4-digit PIN to unlock</label>
            <input
              id="claim-pin-input"
              v-model="claimPinInput"
              type="password"
              inputmode="numeric"
              maxlength="4"
              pattern="\d{4}"
              autocomplete="one-time-code"
              class="gift-pin-input"
              placeholder="••••"
              data-testid="claim-pin-input"
            >
          </div>

          <label v-if="(parsedClaim.senderPaymentCode || parsedClaim.isShortBlob) && wallet" class="gift-pair-toggle small">
            <input v-model="pairContacts" type="checkbox">
            <span>
              Add {{ effectiveSenderName || 'sender' }} to Contacts &amp; share my Payment Code
            </span>
          </label>
        </div>

        <p v-if="error || !paymentLinksAvailable" role="alert" class="error small" data-testid="gift-claim-error">
          {{ error || GIFT_CLAIM_UNAVAILABLE }}
        </p>

        <div class="gift-sheet-actions">
          <button type="button" class="secondary" @click="closeSheet">Close</button>
          <button
            v-if="paymentLinksAvailable && parsedClaim && utxoStatus?.status !== 'already_claimed'"
            type="button"
            :disabled="working || (effectivePinRequired && wallet && !/^\d{4}$/.test(claimPinInput.trim()))"
            data-testid="gift-claim-btn"
            @click="handleClaim"
          >
            <template v-if="!wallet">
              {{ working ? 'Creating wallet…' : 'Create Wallet & Claim' }}
            </template>
            <template v-else>
              {{ working
                ? 'Opening…'
                : utxoStatus?.valueAtoms
                  ? `Open & Claim ${formatGroupedExactXpi(utxoStatus.valueAtoms)}`
                  : 'Open & Claim' }}
            </template>
          </button>
        </div>
      </div>
    </div>

    <!-- CREATE / GENERATE PAYMENT LINK MODE -->
    <div v-else class="gift-sheet-card">
      <header class="gift-sheet-header">
        <div>
          <h2 id="gift-claim-title">Generate Payment Link</h2>
          <p class="small muted">Lock XPI in a Claim Link with an optional 4-digit PIN and envelope theme.</p>
        </div>
        <button type="button" class="icon-action-btn" aria-label="Close Payment Link view" @click="closeSheet">✕</button>
      </header>

      <p v-if="!paymentLinksAvailable" role="alert" class="error small">{{ GIFT_CLAIM_UNAVAILABLE }}</p>
      <div v-else-if="createdShareUrl" class="gift-share-box" data-testid="gift-share-box">
        <p class="gift-result-headline">Payment link ready &amp; saved</p>
        <p v-if="createdPin" class="gift-pin-banner" data-testid="created-pin-display">
          4-digit PIN: <strong>{{ createdPin }}</strong>
        </p>
        <label v-if="createdPin" class="gift-pair-toggle small">
          <input v-model="includePinInShare" type="checkbox" data-testid="include-pin-in-share-toggle">
          <span>Include 4-digit PIN in share message</span>
        </label>
        <input
          :value="createdShareUrl"
          type="text"
          readonly
          aria-label="Shareable payment link"
          class="gift-url-input"
          @focus="$event.target.select()"
        >
        <p v-if="copyStatus" role="status" class="small handle-verified">{{ copyStatus }}</p>
        <div class="gift-sheet-actions">
          <button type="button" class="secondary" @click="copyShareUrl">Copy Link</button>
          <button type="button" @click="nativeShareUrl">Share</button>
          <button type="button" class="secondary" @click="createdShareUrl = ''; createdPin = ''">Done</button>
        </div>
      </div>

      <form v-else class="gift-form" @submit.prevent="handleCreateGift">
        <div class="gift-field">
          <label for="gift-amount-input" class="small">Amount</label>
          <div class="gift-amount-row">
            <input
              id="gift-amount-input"
              v-model="amountInput"
              type="text"
              inputmode="decimal"
              class="gift-input"
              :placeholder="`Amount in ${amountUnit}`"
            >
            <select v-model="amountUnit" class="gift-unit-select" aria-label="Payment link unit">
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
          <span class="small">Envelope theme</span>
          <div class="theme-picker-grid" role="radiogroup" aria-label="Envelope theme">
            <button
              v-for="theme in THEME_CARDS"
              :key="theme.id"
              type="button"
              class="theme-mini-card"
              :class="[`envelope-theme--${theme.id}`, { selected: selectedTheme === theme.id }]"
              :aria-checked="selectedTheme === theme.id"
              role="radio"
              @click="selectedTheme = theme.id"
            >
              <span class="theme-mini-badge">{{ theme.badge }}</span>
              <span class="theme-mini-label">{{ theme.label }}</span>
            </button>
          </div>
        </div>

        <div class="gift-field">
          <label class="gift-pair-toggle small">
            <input v-model="pinEnabled" type="checkbox" data-testid="gift-pin-toggle">
            <span>Protect with 4-digit PIN</span>
          </label>
          <div v-if="pinEnabled" class="gift-amount-row">
            <input
              v-model="giftPin"
              type="text"
              inputmode="numeric"
              maxlength="4"
              pattern="\d{4}"
              class="gift-pin-input"
              aria-label="4-digit PIN"
              data-testid="gift-pin-input"
            >
            <button type="button" class="secondary small" @click="regeneratePin">New PIN</button>
          </div>
          <p v-if="pinValidationError" class="small error">{{ pinValidationError }}</p>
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
          <label for="gift-note-input" class="small">Message (saved to History &amp; link)</label>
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
            {{ working ? 'Locking XPI…' : 'Fund & Generate Link' }}
          </button>
        </div>
      </form>

      <section v-if="pendingGifts.length > 0" class="gift-pending-section" aria-label="Pending Claim Links">
        <h3>Pending Claim Links</h3>
        <div
          v-if="confirmingRefundGift"
          class="gift-refund-confirm"
          data-testid="gift-refund-confirm"
        >
          <p class="small">
            Confirm reclaiming <strong>{{ confirmingRefundGift.recipientLabel || 'Payment Link' }}</strong> back to your wallet:
          </p>
          <BalanceDiffCard
            kind="gift-refund"
            :amount-atoms="BigInt(confirmingRefundGift.giftAtoms)"
            :fee-atoms="refundPreviewFeeAtoms"
          />
          <div class="gift-sheet-actions">
            <button type="button" class="secondary small" :disabled="working" @click="confirmingRefundGift = null">Cancel</button>
            <button
              type="button"
              class="small"
              :disabled="working"
              data-testid="gift-refund-confirm-btn"
              @click="handleRefund(confirmingRefundGift)"
            >{{ working ? 'Reclaiming…' : 'Confirm Reclaim' }}</button>
          </div>
        </div>
        <ul class="gift-pending-list">
          <li v-for="item in pendingGifts" :key="item.id" class="gift-pending-item">
            <div>
              <strong>{{ item.recipientLabel || 'Payment Link' }}</strong>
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
              @click="confirmingRefundGift = item"
            >Reclaim</button>
          </li>
        </ul>
      </section>
    </div>
  </div>
</template>

<style scoped>
.gift-sheet-card,
.envelope-card {
  width: min(100%, 520px);
  max-height: 92vh;
  overflow-y: auto;
  border-radius: 18px;
  padding: 1.35rem;
  display: grid;
  gap: 1rem;
  position: relative;
  transition: transform 0.45s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.45s ease;
}
.gift-sheet-card {
  background: var(--surface, #141820);
  border: 1px solid var(--border, rgba(255, 255, 255, 0.12));
}
.envelope-card {
  color: #f8fafc;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
}
.envelope-phase--opening {
  transform: scale(1.03) translateY(-6px);
}
.envelope-phase--fading,
.envelope-backdrop--fading {
  opacity: 0;
  transition: opacity 0.45s ease;
}
.envelope-theme--lotus {
  background: linear-gradient(155deg, #0f2922 0%, #091815 100%);
  border: 1px solid rgba(52, 211, 153, 0.4);
}
.envelope-theme--red-envelope {
  background: linear-gradient(155deg, #991b1b 0%, #5c0b0b 100%);
  border: 1.5px solid #fbbf24;
}
.envelope-theme--gold-seal {
  background: linear-gradient(155deg, #422006 0%, #1c1003 100%);
  border: 1.5px solid #f59e0b;
}
.envelope-theme--celebration {
  background: linear-gradient(155deg, #312e81 0%, #1e1b4b 100%);
  border: 1px solid #a78bfa;
}
.envelope-seal {
  width: 48px;
  height: 48px;
  border-radius: 999px;
  display: grid;
  place-items: center;
  font-size: 1.35rem;
  font-weight: 700;
  background: rgba(251, 191, 36, 0.2);
  border: 1.5px solid rgba(251, 191, 36, 0.75);
  color: #fde68a;
  margin-bottom: -0.25rem;
}
.envelope-subtitle {
  opacity: 0.82;
  margin: 0;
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
.gift-pin-input {
  width: 110px;
  letter-spacing: 0.25em;
  text-align: center;
  font-weight: 700;
}
.gift-pin-banner {
  margin: 0;
  padding: 0.55rem 0.75rem;
  border-radius: 10px;
  background: rgba(251, 191, 36, 0.14);
  border: 1px solid rgba(251, 191, 36, 0.35);
}
.theme-picker-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 0.45rem;
}
.theme-mini-card {
  display: grid;
  justify-items: center;
  gap: 0.25rem;
  padding: 0.55rem 0.35rem;
  border-radius: 10px;
  color: #f8fafc;
  font-size: 0.75rem;
  cursor: pointer;
}
.theme-mini-card.selected {
  outline: 2px solid #fbbf24;
  outline-offset: 1px;
}
.theme-mini-badge {
  font-size: 1.05rem;
}
.gift-pair-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  cursor: pointer;
}
.gift-amount-display {
  font-size: 1.75rem;
  font-weight: 700;
  margin: 0.25rem 0;
}
.gift-note-box {
  padding: 0.6rem 0.8rem;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.08);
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
