<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import BalanceDiffCard from './BalanceDiffCard.vue';
import { UiDrawer, UiSelect } from '@givelotus/ui';
import { saveContact } from './contacts.js';
import { DEFAULT_PAYREQ_SERVER_ORIGIN, sendGiftClaimedReceipt } from './payreq-inbox.js';
import { formatGroupedExactXpi } from './display-xpi.js';
import { parseLiveAmount } from './live-amount.js';
import { normalizeClearAmount } from './send-amount.js';
import {
  convertAtomsToAvu,
  convertAtomsToUsd,
  convertAvuToAtoms,
  convertUsdToAtoms,
  fetchXpiReferencePrice,
  formatAvuAmount,
  formatXpiUsdEstimate,
} from './price-reference.js';
import {
  GIFT_CLAIM_DEFAULT_EXPIRY_BLOCKS,
  GIFT_CLAIM_DEFAULT_THEME,
  GIFT_CLAIM_NOTE_MAX_LENGTH,
  GIFT_CLAIM_UNAVAILABLE,
  GIFT_HOLDS_NO_XPI,
  assertGiftClaimNetwork,
  buildGiftClaimArtifact,
  chainNetworkName,
  checkGiftUtxoStatus,
  claimGift,
  clearPendingClaimFragment,
  createAndFundGift,
  decryptTwoLayerClaimInner,
  decryptTwoLayerClaimOuter,
  discoverPendingGifts,
  fetchClaimBlob,
  formatGiftShareMessage,
  generateRandomGiftPin,
  listPendingGifts,
  normalizeGiftPin,
  parseSafeGiftNote,
  quoteGiftFunding,
  reconstructGiftShareUrl,
  redactGiftSecret,
  refundGift,
  supportsGiftClaim,
} from './gift-claim.js';

const isBrowser = typeof document !== 'undefined';

const THEME_CARDS = Object.freeze([
  { id: 'lotus', label: 'Lotus', badge: '✦' },
  { id: 'red-envelope', label: 'Red Envelope', badge: '福' },
  { id: 'gold-seal', label: 'Gold Seal', badge: '★' },
  { id: 'celebration', label: 'Celebration', badge: '✧' },
]);

const props = defineProps({
  open: { type: Boolean, default: false },
  mode: { type: String, default: 'create' }, // 'create' | 'claim' | 'pending'
  parsedClaim: { type: Object, default: null },
  claimError: { type: String, default: '' },
  wallet: { type: Object, default: null },
  hasExistingWallet: { type: Boolean, default: false },
  chain: { type: Object, default: null },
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

const emit = defineEmits(['close', 'complete', 'create-wallet-and-claim', 'switch-mode', 'working']);

// Create / Generate Payment Link state
const amountUnit = ref('XPI');
const amountInput = ref('');
const expiryPreset = ref('7d');
const giftNote = ref('');
const recipientLabel = ref('');
const pinEnabled = ref(false);
const giftPin = ref(generateRandomGiftPin());
const selectedTheme = ref(GIFT_CLAIM_DEFAULT_THEME);
const working = ref(false);
// Lets the wallet hold back anything that would reload the page meanwhile.
watch(working, value => emit('working', value));
const error = ref('');
const createdShareUrl = ref('');
const createdPin = ref('');
const createdAmountAtoms = ref(0n);
const includePinInShare = ref(true);
const copyStatus = ref('');
const linkCopied = ref(false);
let copyResetTimer = null;
const fetchedPriceReference = ref(null);
const pendingGifts = ref([]);
const sessionShareUrls = ref({});
const pendingCopiedId = ref('');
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
const effectiveClaimNoteSegments = computed(() => parseSafeGiftNote(effectiveClaimNote.value));
const effectiveSenderName = computed(() => shortOuterPreview.value?.senderName || props.parsedClaim?.senderName || '');
const effectivePinRequired = computed(() => Boolean(shortOuterPreview.value?.pinRequired || props.parsedClaim?.pinProtected));

// What the coin of the link holds. The sender typed the amount in a short link, so that number only
// stands in, with a warning, until the coin itself is read.
const claimAmountChecked = computed(() => utxoStatus.value?.status === 'unspent');
const claimPreviewAtoms = computed(() => {
  if (claimAmountChecked.value) return BigInt(utxoStatus.value.valueAtoms);
  if (utxoStatus.value?.status === 'no_xpi' || !shortOuterPreview.value?.amountAtoms) return null;
  return BigInt(shortOuterPreview.value.amountAtoms);
});
const canClaim = computed(() => !['already_claimed', 'no_xpi'].includes(utxoStatus.value?.status));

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

const activePriceReference = computed(() => props.priceReference ?? fetchedPriceReference.value);

const availableUnits = computed(() => {
  const units = ['XPI'];
  if (activePriceReference.value?.usdPerXpi) units.push('USD');
  if (activePriceReference.value?.avuPerXpi) units.push('AVU');
  return units;
});

watch(availableUnits, (units) => {
  if (!units.includes(amountUnit.value)) {
    amountUnit.value = 'XPI';
  }
});

function formatAtomsForInput(atoms) {
  const whole = atoms / 1_000_000n;
  const frac = (atoms % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole.toString();
}

function formatConvertedForInput(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '';
  return value.toFixed(6).replace(/\.?0+$/, '') || '';
}

function onUnitChange(nextUnit) {
  const prevUnit = amountUnit.value;
  if (nextUnit === prevUnit || !availableUnits.value.includes(nextUnit)) return;
  const currentAtoms = resolvedGiftAtoms.value.atoms;
  amountUnit.value = nextUnit;
  if (currentAtoms && currentAtoms > 0n) {
    if (nextUnit === 'XPI') {
      amountInput.value = formatAtomsForInput(currentAtoms);
    } else if (nextUnit === 'USD') {
      const usd = convertAtomsToUsd(currentAtoms, activePriceReference.value);
      if (usd !== null) amountInput.value = formatConvertedForInput(usd);
    } else if (nextUnit === 'AVU') {
      const avu = convertAtomsToAvu(currentAtoms, activePriceReference.value);
      if (avu !== null) amountInput.value = formatConvertedForInput(avu);
    }
  }
}

async function refreshLocalPriceReference() {
  if (props.priceReference) return;
  try {
    const rate = await fetchXpiReferencePrice(props.payreqServerOrigin || undefined);
    if (rate) fetchedPriceReference.value = rate;
  } catch {
    // Non-fatal: XPI mode remains available without oracle pricing.
  }
}

const resolvedGiftAtoms = computed(() => {
  const raw = normalizeClearAmount(amountInput.value);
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
      ? convertAvuToAtoms(num, activePriceReference.value)
      : convertUsdToAtoms(num, activePriceReference.value);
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

let discoveringGifts = false;
let lastGiftDiscoveryKey = '';

async function syncDiscoveredGifts() {
  if (discoveringGifts) return;
  if (!props.wallet || !props.chain || !props.seed || !props.checkpoint) return;
  if (!supportsGiftClaim(props.chain)) return;
  const discoveryKey = `${props.checkpoint}:${props.wallet.state?.changeIndex ?? 0}:${props.wallet.state?.sends?.length ?? 0}`;
  if (discoveryKey === lastGiftDiscoveryKey) return;
  discoveringGifts = true;
  try {
    const { complete } = await discoverPendingGifts({
      wallet: props.wallet,
      chain: props.chain,
      seed: props.seed,
      checkpoint: props.checkpoint,
      indexer: props.wallet.indexer,
      // Vase only creates payment links with standard expiry presets; skip the
      // 25,000-block brute-force scan on normal drawer open so large histories
      // never freeze the UI thread.
      maxExpiryScan: 0,
    });
    if (complete) lastGiftDiscoveryKey = discoveryKey;
    refreshPendingGifts();
  } catch {
    // Non-fatal: keep any already-known pending gifts visible.
  } finally {
    discoveringGifts = false;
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
      // For PIN-free short links, check on-chain UTXO status up front so already-claimed
      // links show the claimed state immediately instead of an active Claim button.
      if (!shortOuterPreview.value?.pinRequired && props.wallet?.indexer) {
        const inner = await decryptTwoLayerClaimInner({
          blob: fetched.blob,
          urlSecretBytes: props.parsedClaim.urlSecretBytes,
          pin: '',
        });
        assertGiftClaimNetwork(inner.network, activeNetwork.value);
        const artifact = buildGiftClaimArtifact({
          claimKeyHex: inner.claimPubkeyHex,
          refundKeyHex: inner.refundPubkeyHex,
          refundHeight: inner.refundHeight,
        });
        utxoStatus.value = await checkGiftUtxoStatus({
          indexer: props.wallet.indexer,
          artifact,
          txid: inner.txid,
          vout: inner.vout,
        });
        if (utxoStatus.value.status === 'already_claimed') {
          error.value = 'This gift has already been claimed';
        } else if (utxoStatus.value.status === 'no_xpi') {
          error.value = utxoStatus.value.message;
        }
      }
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
    } else if (utxoStatus.value.status === 'no_xpi') {
      error.value = utxoStatus.value.message;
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
    if (outcome.gift?.id && outcome.shareUrl) {
      sessionShareUrls.value = { ...sessionShareUrls.value, [outcome.gift.id]: outcome.shareUrl };
    }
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

function markLinkCopied() {
  linkCopied.value = true;
  if (copyResetTimer) clearTimeout(copyResetTimer);
  copyResetTimer = setTimeout(() => {
    linkCopied.value = false;
    copyResetTimer = null;
  }, 2000);
}

function canCopyPendingGift(item) {
  if (!item || item.status !== 'pending') return false;
  if (sessionShareUrls.value[item.id]) return true;
  return Boolean(
    props.seed instanceof Uint8Array
    && Number.isInteger(item.refundIndex)
    && item.claimPubkeyHex
    && item.refundPubkeyHex
    && item.refundHeight
    && item.txid,
  );
}

async function copyPendingGiftUrl(item) {
  let url = sessionShareUrls.value[item.id] || '';
  if (!url && props.seed instanceof Uint8Array) {
    url = reconstructGiftShareUrl({
      seed: props.seed,
      giftRecord: item,
      senderPaymentCode: props.senderPaymentCode,
      senderName: props.senderName,
    });
    if (url) {
      sessionShareUrls.value = { ...sessionShareUrls.value, [item.id]: url };
    }
  }
  if (!url) {
    copyStatus.value = 'This older link cannot be reconstructed — reclaim it after expiry.';
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    pendingCopiedId.value = item.id;
    copyStatus.value = 'Payment link copied.';
    setTimeout(() => {
      if (pendingCopiedId.value === item.id) pendingCopiedId.value = '';
    }, 2000);
  } catch {
    copyStatus.value = 'Copy failed — try again.';
  }
}

async function copyShareUrl() {
  if (!createdShareUrl.value) return;
  try {
    await navigator.clipboard.writeText(createdShareUrl.value);
    markLinkCopied();
    copyStatus.value = createdPin.value
      ? `Payment link copied. Share PIN ${createdPin.value} separately.`
      : 'Payment link copied.';
  } catch {
    copyStatus.value = 'Copy failed — select and copy the link manually.';
  }
}

async function nativeShareUrl() {
  if (!createdShareUrl.value) return;
  if (typeof navigator?.share !== 'function') return copyShareUrl();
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
      url: createdShareUrl.value,
    });
    copyStatus.value = 'Payment link shared.';
  } catch (err) {
    if (err?.name === 'AbortError') return;
    // Fallback to clipboard copy if native share is unsupported or blocked in this context.
    return copyShareUrl();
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
    clearPendingClaimFragment();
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
    const msg = redactGiftSecret(failure?.message || 'Could not claim payment.');
    if (msg === 'This gift has already been claimed') {
      utxoStatus.value = { status: 'already_claimed', spent: true, message: msg };
    } else if (msg === GIFT_HOLDS_NO_XPI) {
      utxoStatus.value = { status: 'no_xpi', spent: false, message: msg };
    }
    error.value = msg;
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
  const returnHome = Boolean(createdShareUrl.value);
  createdShareUrl.value = '';
  createdPin.value = '';
  claimPinInput.value = '';
  copyStatus.value = '';
  linkCopied.value = false;
  if (copyResetTimer) {
    clearTimeout(copyResetTimer);
    copyResetTimer = null;
  }
  confirmingRefundGift.value = null;
  envelopePhase.value = 'sealed';
  emit('close', { returnHome });
}

watch(
  () => [props.open, props.mode, props.parsedClaim, props.wallet],
  ([isOpen]) => {
    if (!isOpen) return;
    error.value = '';
    copyStatus.value = '';
    linkCopied.value = false;
    confirmingRefundGift.value = null;
    if (props.mode === 'claim') {
      pairContacts.value = true;
      claimPinInput.value = '';
      void inspectIncomingClaim();
      void refreshFeeRate();
    } else if (paymentLinksAvailable.value) {
      if (props.initialAmount) {
        amountUnit.value = 'XPI';
        amountInput.value = props.initialAmount;
      }
      if (props.initialNote) giftNote.value = props.initialNote;
      giftPin.value = generateRandomGiftPin();
      refreshPendingGifts();
      void syncDiscoveredGifts();
      void refreshTipHeight();
      void refreshFeeRate();
      void refreshLocalPriceReference();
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
    void refreshLocalPriceReference();
  }
});

onBeforeUnmount(() => {
  if (copyResetTimer) {
    clearTimeout(copyResetTimer);
    copyResetTimer = null;
  }
});
</script>

<template>
  <Teleport to="body" :disabled="!isBrowser">
    <div
      v-if="open && mode === 'claim'"
      class="envelope-claim-backdrop"
    :class="{ 'envelope-backdrop--fading': envelopePhase === 'fading' }"
    role="dialog"
    aria-modal="true"
    aria-labelledby="gift-claim-title"
    data-testid="gift-claim-view"
    @click.self="closeSheet"
  >
    <!-- CLAIM MODE: FULL-BLEED THEMED ENVELOPE -->
    <div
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
          <p v-if="claimPreviewAtoms" class="gift-amount-display">
            {{ formatGroupedExactXpi(claimPreviewAtoms) }}
          </p>
          <p v-if="claimPreviewAtoms && !claimAmountChecked" class="small envelope-subtitle">
            {{ effectiveSenderName || 'The sender' }} wrote this amount. Vase has not checked it{{ canClaim ? ' yet' : '' }}.
          </p>
          <p v-if="effectiveClaimNoteSegments.length" class="gift-note-box" data-testid="gift-claim-note">“<template v-for="(seg, idx) in effectiveClaimNoteSegments" :key="idx"><a
            v-if="seg.type === 'link'"
            :href="seg.href"
            target="_blank"
            rel="noopener noreferrer"
            class="gift-note-link"
          >{{ seg.label }}</a><span v-else>{{ seg.text }}</span></template>”</p>
          <p v-if="!parsedClaim.isShortBlob" class="small envelope-subtitle">
            Network: <strong>{{ parsedClaim.network }}</strong> · Refund after block #{{ parsedClaim.refundHeight }}
          </p>

          <BalanceDiffCard
            v-if="claimPreviewAtoms && canClaim"
            kind="gift-claim"
            :heading="claimAmountChecked ? '' : 'If the amount is right'"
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

          <label v-if="(parsedClaim.senderPaymentCode || parsedClaim.isShortBlob) && wallet && canClaim" class="gift-pair-toggle small">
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
            v-if="paymentLinksAvailable && parsedClaim && canClaim"
            type="button"
            :disabled="working || (effectivePinRequired && wallet && !/^\d{4}$/.test(claimPinInput.trim()))"
            data-testid="gift-claim-btn"
            @click="handleClaim"
          >
            <template v-if="!wallet">
              {{ working
                ? (hasExistingWallet ? 'Opening…' : 'Creating wallet…')
                : (hasExistingWallet ? 'Unlock Wallet & Claim' : 'Create Wallet & Claim') }}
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
  </div>
  </Teleport>

  <!-- PENDING OUTGOING PAYMENT LINKS MODE -->
  <UiDrawer
    v-if="open && mode === 'pending'"
    :open="open"
    side="right"
    flush
    teleport
    :width="420"
    title="Pending Payment Links"
    subtitle="Track unclaimed links and reclaim expired funds back to your wallet."
    title-id="gift-claim-title"
    close-label="Close Pending Payment Links"
    data-testid="gift-claim-view"
    content-test-id="gift-pending-sheet"
    @close="closeSheet"
  >

      <p v-if="!paymentLinksAvailable" role="alert" class="error small">{{ GIFT_CLAIM_UNAVAILABLE }}</p>
      <template v-else>
        <p v-if="error" role="alert" class="error small">{{ error }}</p>
        <p v-if="copyStatus" role="status" class="small handle-verified gift-copy-status">{{ copyStatus }}</p>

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

        <p v-if="pendingGifts.length === 0" class="small muted gift-empty-pending">
          No pending payment links yet.
        </p>
        <ul v-else class="gift-pending-list">
          <li v-for="item in pendingGifts" :key="item.id" class="gift-pending-item">
            <div class="gift-pending-meta">
              <strong>{{ item.recipientLabel || 'Payment Link' }}</strong>
              <span class="small muted"> · {{ formatGroupedExactXpi(BigInt(item.giftAtoms)) }}</span>
              <p class="small muted">
                Status: {{ item.status }} · Reclaim after #{{ item.refundHeight }}
              </p>
            </div>
            <div class="gift-pending-actions">
              <button
                v-if="canCopyPendingGift(item)"
                type="button"
                class="gift-copy-icon-btn gift-pending-copy-btn"
                :class="{ copied: pendingCopiedId === item.id }"
                :aria-label="pendingCopiedId === item.id ? 'Copied link' : 'Copy link'"
                :title="pendingCopiedId === item.id ? 'Copied' : 'Copy link'"
                data-testid="gift-pending-copy-btn"
                @click="copyPendingGiftUrl(item)"
              >
                <svg v-if="pendingCopiedId === item.id" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
                <svg v-else viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                </svg>
              </button>
              <button
                v-if="item.status === 'pending'"
                type="button"
                class="secondary small gift-pending-reclaim-btn"
                :disabled="working || (currentTipHeight !== null && currentTipHeight < BigInt(item.refundHeight))"
                @click="confirmingRefundGift = item"
              >Reclaim</button>
            </div>
          </li>
        </ul>

        <div class="gift-sheet-actions">
          <button type="button" class="secondary" @click="closeSheet">Close</button>
          <button type="button" data-testid="gift-new-link-btn" @click="emit('switch-mode', 'create')">New Payment Link</button>
        </div>
      </template>
  </UiDrawer>

  <!-- CREATE / GENERATE PAYMENT LINK MODE -->
  <UiDrawer
    v-else-if="open && mode !== 'claim'"
    :open="open"
    side="right"
    flush
    teleport
    :width="420"
    title="Generate Payment Link"
    subtitle="Lock XPI in a Claim Link with an optional 4-digit PIN and envelope theme."
    title-id="gift-claim-title"
    close-label="Close Payment Link view"
    data-testid="gift-claim-view"
    @close="closeSheet"
  >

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
        <div class="gift-url-row">
          <input
            :value="createdShareUrl"
            type="text"
            readonly
            aria-label="Shareable payment link"
            class="gift-url-input"
            @focus="$event.target.select()"
          >
          <button
            type="button"
            class="gift-copy-icon-btn"
            :class="{ copied: linkCopied }"
            :aria-label="linkCopied ? 'Copied payment link' : 'Copy payment link'"
            :title="linkCopied ? 'Copied' : 'Copy payment link'"
            data-testid="gift-copy-url-icon-btn"
            @click="copyShareUrl"
          >
            <svg v-if="linkCopied" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polyline points="20 6 9 17 4 12" />
            </svg>
            <svg v-else viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
            </svg>
          </button>
        </div>
        <p v-if="copyStatus" role="status" class="small handle-verified gift-copy-status">{{ copyStatus }}</p>
        <div class="gift-sheet-actions">
          <button type="button" class="secondary gift-action-with-icon" data-testid="gift-copy-link-btn" @click="copyShareUrl">
            <svg v-if="linkCopied" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polyline points="20 6 9 17 4 12" />
            </svg>
            <svg v-else viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
            </svg>
            <span>{{ linkCopied ? 'Copied' : 'Copy Link' }}</span>
          </button>
          <button type="button" class="gift-action-with-icon" data-testid="gift-share-btn" @click="nativeShareUrl">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
              <polyline points="16 6 12 2 8 6" />
              <line x1="12" y1="2" x2="12" y2="15" />
            </svg>
            <span>Share</span>
          </button>
          <button type="button" class="secondary" data-testid="gift-done-btn" @click="closeSheet">Done</button>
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
            <UiSelect
              :model-value="amountUnit"
              class="gift-select gift-unit-select"
              aria-label="Payment link unit"
              data-testid="gift-unit-select"
              :options="availableUnits.map((unit) => ({ value: unit, label: unit }))"
              @update:model-value="onUnitChange($event)"
            />
          </div>
          <p v-if="resolvedGiftAtoms.atoms" class="small muted gift-amount-meta" data-testid="gift-amount-summary">
            <template v-if="amountUnit !== 'XPI'">≈ </template>{{ formatGroupedExactXpi(resolvedGiftAtoms.atoms) }}
            <template v-if="activePriceReference?.usdPerXpi && amountUnit !== 'USD'">
              (≈ {{ formatXpiUsdEstimate(resolvedGiftAtoms.atoms, activePriceReference.usdPerXpi) }} USD)
            </template>
            <template v-else-if="activePriceReference?.avuPerXpi && amountUnit === 'USD'">
              (≈ {{ formatAvuAmount(convertAtomsToAvu(resolvedGiftAtoms.atoms, activePriceReference)) }})
            </template>
            <template v-if="estimatedClaimFee?.fee !== null">
              · Claim fee: {{ formatGroupedExactXpi(estimatedClaimFee.fee) }}
            </template>
          </p>
          <p v-if="resolvedGiftAtoms.error" class="small error">{{ resolvedGiftAtoms.error }}</p>
          <p v-else-if="estimatedClaimFee?.error" class="small error">{{ estimatedClaimFee.error }}</p>
        </div>

        <div class="gift-field">
          <span class="small gift-field-label">Envelope theme</span>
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

        <div class="gift-field gift-pin-field">
          <div class="gift-pin-row">
            <label class="gift-pair-toggle small">
              <input v-model="pinEnabled" type="checkbox" data-testid="gift-pin-toggle">
              <span>Protect with 4-digit PIN</span>
            </label>
            <div v-if="pinEnabled" class="gift-pin-controls">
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
              <button
                type="button"
                class="icon-action-btn gift-pin-refresh-btn"
                aria-label="New PIN"
                title="New PIN"
                data-testid="gift-pin-refresh-btn"
                @click="regeneratePin"
              >
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                  <path d="M21 3v6h-6" />
                </svg>
              </button>
            </div>
          </div>
          <p v-if="pinValidationError" class="small error">{{ pinValidationError }}</p>
        </div>

        <div class="gift-field">
          <label for="gift-expiry-select" class="small">Expiry (reclaimable if unclaimed)</label>
          <UiSelect
            id="gift-expiry-select"
            v-model="expiryPreset"
            class="gift-select"
            aria-label="Expiry (reclaimable if unclaimed)"
            :options="[
              { value: '1d', label: '24 hours (~720 blocks)' },
              { value: '7d', label: '7 days (~5,040 blocks, default)' },
              { value: '30d', label: '30 days (~21,600 blocks)' },
            ]"
          />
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
            <div class="gift-pending-meta">
              <strong>{{ item.recipientLabel || 'Payment Link' }}</strong>
              <span class="small muted"> · {{ formatGroupedExactXpi(BigInt(item.giftAtoms)) }}</span>
              <p class="small muted">
                Status: {{ item.status }} · Reclaim after #{{ item.refundHeight }}
              </p>
            </div>
            <div class="gift-pending-actions">
              <button
                v-if="canCopyPendingGift(item)"
                type="button"
                class="gift-copy-icon-btn gift-pending-copy-btn"
                :class="{ copied: pendingCopiedId === item.id }"
                :aria-label="pendingCopiedId === item.id ? 'Copied link' : 'Copy link'"
                :title="pendingCopiedId === item.id ? 'Copied' : 'Copy link'"
                data-testid="gift-pending-copy-btn"
                @click="copyPendingGiftUrl(item)"
              >
                <svg v-if="pendingCopiedId === item.id" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
                <svg v-else viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                </svg>
              </button>
              <button
                v-if="item.status === 'pending'"
                type="button"
                class="secondary small gift-pending-reclaim-btn"
                :disabled="working || (currentTipHeight !== null && currentTipHeight < BigInt(item.refundHeight))"
                @click="confirmingRefundGift = item"
              >Reclaim</button>
            </div>
          </li>
        </ul>
      </section>
  </UiDrawer>
</template>

<style scoped>
.envelope-claim-backdrop {
  position: fixed;
  inset: 0;
  z-index: 900;
  background: rgba(6, 8, 12, 0.72);
  display: grid;
  place-items: center;
  padding: 1rem;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.gift-sheet-card,
.envelope-card {
  width: min(100%, 480px);
  max-height: 92vh;
  overflow-y: auto;
  border-radius: 16px;
  padding: 1rem 1.1rem;
  display: grid;
  gap: 0.7rem;
  position: relative;
  transition: transform 0.45s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.45s ease;
}
.gift-sheet-card {
  background: var(--surface, var(--bg-surface, #141820));
  border: 1px solid var(--border, rgba(255, 255, 255, 0.12));
}
.envelope-card {
  color: #f8fafc;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
}
.icon-action-btn {
  display: inline-grid;
  place-items: center;
  width: 36px;
  height: 36px;
  min-width: 36px;
  min-height: 36px;
  padding: 0;
  border-radius: 999px;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.12));
  background: rgba(255, 255, 255, 0.05);
  color: var(--text-secondary, #94a3b8);
  box-shadow: none;
  flex: 0 0 auto;
}
.icon-action-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.12);
  border-color: var(--border-strong, rgba(255, 255, 255, 0.22));
  color: var(--text-primary, #f8fafc);
  transform: none;
  box-shadow: none;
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
  width: 44px;
  height: 44px;
  border-radius: 999px;
  display: grid;
  place-items: center;
  font-size: 1.25rem;
  font-weight: 700;
  background: rgba(251, 191, 36, 0.2);
  border: 1.5px solid rgba(251, 191, 36, 0.75);
  color: #fde68a;
  margin-bottom: -0.2rem;
}
.envelope-subtitle {
  opacity: 0.82;
  margin: 0;
}
.gift-sheet-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 0.75rem;
}
.gift-sheet-header h2 {
  margin: 0;
  font-size: 1.1rem;
  line-height: 1.25;
}
.gift-sheet-header p {
  margin: 0.15rem 0 0;
  font-size: 0.82rem;
  line-height: 1.3;
}
.gift-form,
.gift-claim-body,
.gift-share-box {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.55rem;
}
.gift-field {
  display: grid;
  gap: 0.28rem;
}
.gift-field > label,
.gift-field-label,
.gift-pin-row label,
.gift-share-box > label {
  margin: 0;
  font-size: 0.82rem;
  line-height: 1.25;
  color: var(--text-label, #cbd5e1);
}
.gift-amount-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 0.45rem;
  align-items: stretch;
}
.gift-sheet-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 0.45rem;
  align-items: center;
  margin-top: 0.15rem;
}
.gift-input,
.gift-select,
.gift-url-input {
  width: 100%;
  min-width: 0;
  min-height: 40px;
  height: 40px;
  color: var(--text-primary, #f8fafc);
  background-color: var(--bg-input, #0d1118);
  border: 1px solid var(--border-strong, rgba(255, 255, 255, 0.16));
  border-radius: 10px;
  padding: 0.4rem 0.65rem;
  font: inherit;
  font-size: 0.92rem;
  line-height: 1.25;
  transition: border-color 140ms ease, box-shadow 140ms ease, background-color 140ms ease;
}
.gift-select {
  cursor: pointer;
}
.gift-select:hover:not(:disabled) {
  border-color: rgba(255, 255, 255, 0.28);
}
.gift-select:focus-visible {
  outline: none;
  border-color: var(--accent-soft, #f472b6);
  box-shadow: 0 0 0 3px rgba(244, 114, 182, 0.28);
}
.gift-unit-select {
  width: auto;
  min-width: 5.25rem;
  font-weight: 600;
}
.gift-amount-meta,
.gift-copy-status {
  margin: 0;
  font-size: 0.8rem;
  line-height: 1.3;
}
.gift-pin-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.5rem;
}
.gift-pin-controls {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  flex: 0 0 auto;
}
.gift-pin-input {
  width: 7.5rem;
  flex: 0 0 auto;
  min-height: 36px;
  height: 36px;
  padding: 0.25rem 0.5rem;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.95rem;
  letter-spacing: 0.25em;
  text-align: center;
  font-weight: 700;
}
.gift-pin-banner {
  margin: 0;
  padding: 0.45rem 0.7rem;
  border-radius: 10px;
  background: rgba(251, 191, 36, 0.14);
  border: 1px solid rgba(251, 191, 36, 0.35);
  font-size: 0.9rem;
}
.gift-url-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 0.4rem;
  align-items: center;
}
.gift-url-input {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.82rem;
}
.gift-copy-icon-btn {
  display: inline-grid;
  place-items: center;
  width: 40px;
  height: 40px;
  min-width: 40px;
  min-height: 40px;
  padding: 0;
  border-radius: 10px;
  border: 1px solid var(--border-strong, rgba(255, 255, 255, 0.16));
  background: rgba(255, 255, 255, 0.06);
  color: var(--text-label, #cbd5e1);
  box-shadow: none;
  flex: 0 0 auto;
}
.gift-copy-icon-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.13);
  border-color: rgba(255, 255, 255, 0.28);
  color: var(--text-primary, #f8fafc);
  transform: none;
  box-shadow: none;
}
.gift-copy-icon-btn.copied {
  color: var(--status-ok, #34d399);
  border-color: rgba(52, 211, 153, 0.45);
  background: rgba(52, 211, 153, 0.12);
}
.gift-action-with-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
}
.theme-picker-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 0.35rem;
}
.theme-mini-card {
  display: grid;
  justify-items: center;
  align-content: center;
  gap: 0.15rem;
  min-height: 44px;
  padding: 0.32rem 0.25rem;
  border-radius: 9px;
  color: #f8fafc;
  font-size: 0.72rem;
  line-height: 1.15;
  cursor: pointer;
  box-shadow: none;
}
.theme-mini-card.selected {
  outline: 2px solid #fbbf24;
  outline-offset: 1px;
}
.theme-mini-badge {
  font-size: 0.95rem;
  line-height: 1;
}
.gift-pair-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  cursor: pointer;
}
.gift-amount-display {
  font-size: 1.65rem;
  font-weight: 700;
  margin: 0.15rem 0;
}
.gift-note-box {
  padding: 0.5rem 0.75rem;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.08);
  margin: 0;
  white-space: pre-line;
  overflow-wrap: anywhere;
}
.gift-note-link {
  color: #93c5fd;
  text-decoration: underline;
  text-underline-offset: 2px;
}
.gift-note-link:hover {
  color: #bfdbfe;
}
.gift-pending-section {
  border-top: 1px solid var(--border, rgba(255, 255, 255, 0.1));
  padding-top: 0.65rem;
  display: grid;
  gap: 0.45rem;
}
.gift-pending-section h3 {
  margin: 0;
  font-size: 0.9rem;
}
.gift-pending-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: grid;
  gap: 0.4rem;
}
.gift-pending-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
  padding: 0.45rem 0.65rem;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.04);
}
.gift-pending-meta {
  min-width: 0;
  flex: 1;
}
.gift-pending-actions {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  flex-shrink: 0;
}
.gift-pending-copy-btn {
  width: 34px;
  height: 34px;
  min-width: 34px;
  min-height: 34px;
  padding: 0;
  border-radius: 8px;
  flex-shrink: 0;
}
.gift-pending-reclaim-btn {
  min-height: 34px;
  height: 34px;
  padding: 0 0.65rem;
  border-radius: 8px;
  flex-shrink: 0;
}
.gift-empty-pending {
  margin: 0.25rem 0;
}
.gift-pending-item p {
  margin: 0.15rem 0 0;
}
.gift-result-headline {
  font-weight: 600;
  margin: 0;
}
@media (max-width: 480px) {
  .gift-sheet-card,
  .envelope-card {
    padding: 0.85rem 0.9rem;
    gap: 0.6rem;
  }
}
</style>
