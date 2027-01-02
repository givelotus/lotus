<script setup>
import { computed, reactive, ref, watch } from 'vue';
import { UiSelect } from '@givelotus/ui';
import {
  disambiguateTokenLabel,
  formatSignedTokenDeltaPlain,
  formatTokenAmountPlain,
  resolveContractCallApprovalDisplay,
  sanitizeVerifiedTokenMetadata,
  shortTokenIdLabel,
} from '@givelotus/browser-connect/wallet';
import {
  CUSTOMER_INFO_FIELDS,
  normalizeCustomerInfo,
  pickRequestedCustomerInfo,
  validateCustomerInfo,
} from './customer-profile.js';
import { formatGroupedExactXpi } from './display-xpi.js';
import {
  formatAtomsToXpiInput,
  parseXpiInputToAtoms,
  resolveSessionAllowanceCaps,
} from './session-allowance.js';
import NetworkApprovalBadge from './NetworkApprovalBadge.vue';

const props = defineProps({
  kind: { type: String, default: 'payment' },
  origin: { type: String, required: true },
  network: { type: String, default: '' },
  caip2: { type: String, default: '' },
  networkBadge: { type: Object, default: null },
  recipient: { type: String, default: '' },
  amountAtoms: { type: BigInt, required: true },
  feeAtoms: { type: BigInt, default: 0n },
  asset: { type: String, default: '' },
  tokenId: { type: String, default: '' },
  tokenMetadata: { type: Object, default: null },
  commitmentHex: { type: String, default: '' },
  contractCall: { type: Object, default: null },
  sessionAllowance: { type: Object, default: null },
  memo: { type: String, default: '' },
  orderId: { type: String, default: '' },
  broadcast: { type: Boolean, default: true },
  requestedCustomerInfo: { type: Object, default: null },
  savedProfile: { type: Object, default: null },
  matchingCoupons: { type: Array, default: () => [] },
  couponDiscountXpi: { type: String, default: '' },
  busy: { type: Boolean, default: false },
  errorMessage: { type: String, default: '' },
});

const emit = defineEmits(['approve', 'cancel']);

const requestedFields = computed(() => {
  const fields = props.requestedCustomerInfo?.fields;
  if (!Array.isArray(fields)) return [];
  return fields.filter(field => CUSTOMER_INFO_FIELDS.includes(field));
});

const requiredFields = computed(() => {
  const req = props.requestedCustomerInfo?.required;
  if (!Array.isArray(req)) return [];
  return req.filter(field => requestedFields.value.includes(field));
});

const hasRequestedInfo = computed(() => requestedFields.value.length > 0);
const isBurn = computed(() => props.kind === 'burn');
const isContractCall = computed(() => props.kind === 'contractCall' && Boolean(props.contractCall));
const isSessionAllowance = computed(
  () => props.kind === 'sessionAllowance' && Boolean(props.sessionAllowance),
);
const hasCompoundAllowance = computed(
  () => !isSessionAllowance.value && Boolean(props.sessionAllowance),
);
const isToken = computed(() => Boolean(props.tokenId || props.asset));
const totalAtoms = computed(() => (isToken.value ? props.feeAtoms : props.amountAtoms + props.feeAtoms));
const displayTokenLabel = computed(() => {
  const verified = sanitizeVerifiedTokenMetadata(props.tokenMetadata);
  const rawId = props.tokenId || props.asset;
  const shortId = rawId && rawId.length >= 20 ? shortTokenIdLabel(rawId) : rawId;
  if (verified?.name || verified?.symbol) {
    const label = disambiguateTokenLabel(verified.name || verified.symbol, rawId);
    return shortId && !label.includes(shortId) ? `${label} (${shortId})` : label;
  }
  return shortId;
});
const displayCommitment = computed(() => {
  if (!props.commitmentHex) return '';
  return props.commitmentHex.length >= 24
    ? `${props.commitmentHex.slice(0, 12)}…${props.commitmentHex.slice(-8)}`
    : props.commitmentHex;
});
const displayContractRoot = computed(() => {
  const root = props.contractCall?.contractRoot ?? '';
  return root.length >= 24 ? `${root.slice(0, 12)}…${root.slice(-8)}` : root;
});
const contractActionDisplay = computed(() => {
  if (!isContractCall.value) {
    return { actionTitle: '', contractDetailLabel: '', nftTokenIds: [] };
  }
  return resolveContractCallApprovalDisplay(props.contractCall);
});
const isContractFunding = computed(() => {
  if (!isContractCall.value) return false;
  return (
    props.contractCall.mode === 'fund' ||
    ((props.contractCall.contractInputCount ?? 0) === 0 &&
      (props.contractCall.mintInputCount ?? 0) === 0)
  );
});
const contractXpiDeltaText = computed(() => {
  if (!isContractCall.value) return '';
  const delta = props.contractCall.xpiDeltaAtoms ?? 0n;
  if (delta === 0n) return '0 XPI';
  const sign = delta > 0n ? '+' : '-';
  const abs = delta > 0n ? delta : -delta;
  return `${sign}${formatGroupedExactXpi(abs)}`;
});
const contractTokenDeltas = computed(() => {
  if (!isContractCall.value || !Array.isArray(props.contractCall.tokenDeltas)) return [];
  const metaMap = props.contractCall.tokenMetadataById ?? {};
  const nftIds = new Set(
    (contractActionDisplay.value.nftTokenIds ?? []).map((id) => String(id).toLowerCase()),
  );
  return props.contractCall.tokenDeltas.map((entry) => {
    const delta = entry.deltaAtoms ?? 0n;
    const tidLower = typeof entry.tokenId === 'string' ? entry.tokenId.toLowerCase() : '';
    const meta = sanitizeVerifiedTokenMetadata(metaMap[tidLower]);
    const isNftContext = nftIds.has(tidLower);
    const shortId = shortTokenIdLabel(entry.tokenId ?? '');
    const rawRowLabel = meta
      ? (meta.isNft || meta.standard === 'LRC-721'
          ? meta.name || meta.symbol || `Token ${shortId}`
          : meta.symbol || meta.name || `Token ${shortId}`)
      : `Token ${shortId}`;
    const rowLabel = meta ? disambiguateTokenLabel(rawRowLabel, entry.tokenId ?? '') : rawRowLabel;
    return {
      tokenId: entry.tokenId,
      shortId,
      rowLabel,
      showShortIdSubtitle: Boolean(meta) && Boolean(shortId) && !rowLabel.includes(shortId),
      hasVerifiedMeta: Boolean(meta),
      deltaText: formatSignedTokenDeltaPlain(delta, entry.tokenId ?? '', meta, { isNftContext }),
      positive: delta > 0n,
    };
  });
});
const ROUTE_LABELS = { amm: 'AMM', 'limit-book': 'Limit Book', 'cross-chain': 'Cross-Chain' };
const tradePreview = computed(() => {
  const tp = props.contractCall?.tradePreview;
  if (!isContractCall.value || !tp || typeof tp !== 'object') return null;
  if (tp.kind !== 'swap' && tp.kind !== 'prediction') return null;
  return tp;
});
const tradeRouteLabel = computed(() => ROUTE_LABELS[tradePreview.value?.route] ?? '');
const tradeRoi = computed(() => {
  const roi = tradePreview.value?.roiPercent;
  if (typeof roi !== 'number' || !Number.isFinite(roi)) return '';
  return `${roi >= 0 ? '+' : ''}${roi.toFixed(roi % 1 === 0 ? 0 : 1)}%`;
});
const tradeSide = computed(() => {
  const tp = tradePreview.value;
  if (tp?.kind !== 'prediction') return '';
  const verb = tp.side === 'sell' ? 'Sell' : 'Buy';
  const outcome = tp.outcome === 'NO' ? 'NO' : 'YES';
  return `${verb} ${outcome} @ ${tp.priceCents}¢`;
});

const contractWalletChecks = computed(() => props.contractCall?.walletChecks ?? { total: 0, passed: 0, checks: [] });
// The code was compared with an address on the network only for a contract that this call spends from.
const contractGuarantee = computed(() => {
  const { passed, total } = contractWalletChecks.value;
  if (total > 0) return `✓ ${passed}/${total} wallet checks passed`;
  const { contractRoot, branchRoots = [] } = props.contractCall ?? {};
  return branchRoots.includes(contractRoot) ? '✓ Contract code matches its address' : '';
});
const contractProvenance = computed(() => props.contractCall?.provenance ?? null);
const allowanceAllowedKindsText = computed(() => {
  if (!props.sessionAllowance || !Array.isArray(props.sessionAllowance.allowedKinds)) return '';
  return props.sessionAllowance.allowedKinds.join(', ');
});
const allowanceBranchRoots = computed(() => {
  if (!props.sessionAllowance || !Array.isArray(props.sessionAllowance.allowedBranchRoots)) return [];
  return props.sessionAllowance.allowedBranchRoots.map((root) => ({
    full: root,
    short: root.length >= 24 ? `${root.slice(0, 12)}…${root.slice(-8)}` : root,
  }));
});
const allowanceAllowedMethodsText = computed(() => {
  if (!props.sessionAllowance || !Array.isArray(props.sessionAllowance.allowedMethods)) return '';
  return props.sessionAllowance.allowedMethods.join(', ');
});
const allowanceExpiryText = computed(() => {
  if (!props.sessionAllowance || !props.sessionAllowance.expiresAt) return '';
  try {
    return new Date(props.sessionAllowance.expiresAt).toLocaleString();
  } catch {
    return String(props.sessionAllowance.expiresAt);
  }
});
const formattedAmount = computed(() => {
  if (isToken.value) {
    const verified = sanitizeVerifiedTokenMetadata(props.tokenMetadata);
    if (verified) {
      return formatTokenAmountPlain(props.amountAtoms, props.tokenId || props.asset, verified);
    }
    return `${props.amountAtoms.toLocaleString('en-US')} units`;
  }
  return formatGroupedExactXpi(props.amountAtoms);
});
const approvalHeading = computed(() => {
  if (isSessionAllowance.value) {
    return 'Approve scoped session budget';
  }
  if (isContractCall.value) {
    return contractActionDisplay.value.actionTitle;
  }
  if (isBurn.value) {
    return isToken.value ? 'Approve Lotus token burn' : 'Approve Lotus burn';
  }
  return isToken.value ? 'Approve Lotus token payment' : 'Approve Lotus payment';
});
const primaryButtonLabel = computed(() => {
  if (isSessionAllowance.value) {
    return 'Approve Session Budget';
  }
  if (isContractCall.value) {
    return hasRequestedInfo.value ? 'Approve & Share' : 'Approve';
  }
  if (isBurn.value) {
    return hasRequestedInfo.value ? 'Burn & Share' : 'Burn';
  }
  return hasRequestedInfo.value ? 'Pay & Share' : 'Pay';
});

const draft = reactive({
  name: '',
  email: '',
  phone: '',
  shippingAddress: {
    line1: '',
    line2: '',
    city: '',
    region: '',
    postalCode: '',
    country: '',
  },
});

const editing = ref(false);
const validationError = ref('');
const grantCompoundAllowance = ref(true);
const allowanceMaxPerTxInput = ref('');
const allowanceMaxTotalInput = ref('');
const applyCoupon = ref(false);
const selectedCouponTokenId = ref('');

const availableCoupons = computed(() =>
  props.kind === 'payment' && Array.isArray(props.matchingCoupons)
    ? props.matchingCoupons.filter((c) => c && typeof c.tokenId === 'string')
    : [],
);
const activeCoupon = computed(
  () =>
    availableCoupons.value.find((c) => c.tokenId === selectedCouponTokenId.value) ??
    availableCoupons.value[0] ??
    null,
);

watch(
  availableCoupons,
  (coupons) => {
    if (coupons.length > 0) {
      applyCoupon.value = true;
      selectedCouponTokenId.value = coupons[0].tokenId;
    } else {
      applyCoupon.value = false;
      selectedCouponTokenId.value = '';
    }
  },
  { immediate: true },
);

watch(
  () => props.sessionAllowance,
  (allowance) => {
    grantCompoundAllowance.value = true;
    if (!allowance) {
      allowanceMaxPerTxInput.value = '';
      allowanceMaxTotalInput.value = '';
      return;
    }
    allowanceMaxPerTxInput.value = formatAtomsToXpiInput(allowance.maxPerTxAtoms);
    allowanceMaxTotalInput.value = formatAtomsToXpiInput(allowance.maxTotalAtoms);
  },
  { immediate: true },
);

const shouldValidateAllowanceCaps = computed(
  () => isSessionAllowance.value || (hasCompoundAllowance.value && grantCompoundAllowance.value),
);

const allowanceCapValidation = computed(() => {
  if (!shouldValidateAllowanceCaps.value) {
    return { valid: true, error: '', maxPerTxAtoms: undefined, maxTotalAtoms: undefined };
  }
  const parsedPerTx = parseXpiInputToAtoms(allowanceMaxPerTxInput.value);
  if (!parsedPerTx.ok) {
    return { valid: false, error: `Per-transaction cap: ${parsedPerTx.error}` };
  }
  const parsedTotal = parseXpiInputToAtoms(allowanceMaxTotalInput.value);
  if (!parsedTotal.ok) {
    return { valid: false, error: `Total session cap: ${parsedTotal.error}` };
  }
  const resolved = resolveSessionAllowanceCaps(
    {
      maxPerTxAtoms: props.sessionAllowance.maxPerTxAtoms,
      maxTotalAtoms: props.sessionAllowance.maxTotalAtoms,
    },
    {
      maxPerTxAtoms: parsedPerTx.atoms,
      maxTotalAtoms: parsedTotal.atoms,
    },
  );
  if (!resolved.valid) {
    return { valid: false, error: resolved.error };
  }
  return {
    valid: true,
    error: '',
    maxPerTxAtoms: resolved.maxPerTxAtoms,
    maxTotalAtoms: resolved.maxTotalAtoms,
    exceedsRequested: Boolean(resolved.exceedsRequested),
  };
});

function syncFromProfile(profile) {
  const normalized = normalizeCustomerInfo(profile);
  draft.name = normalized.name ?? '';
  draft.email = normalized.email ?? '';
  draft.phone = normalized.phone ?? '';
  draft.shippingAddress.line1 = normalized.shippingAddress?.line1 ?? '';
  draft.shippingAddress.line2 = normalized.shippingAddress?.line2 ?? '';
  draft.shippingAddress.city = normalized.shippingAddress?.city ?? '';
  draft.shippingAddress.region = normalized.shippingAddress?.region ?? '';
  draft.shippingAddress.postalCode = normalized.shippingAddress?.postalCode ?? '';
  draft.shippingAddress.country = normalized.shippingAddress?.country ?? '';
}

watch(() => props.savedProfile, (profile) => {
  syncFromProfile(profile);
  if (hasRequestedInfo.value) {
    const check = validateCustomerInfo(draft, requiredFields.value);
    if (!check.valid) editing.value = true;
  }
}, { immediate: true });

function formatAddress(addr) {
  if (!addr) return 'Not set';
  const parts = [
    addr.line1,
    addr.line2,
    [addr.city, addr.region, addr.postalCode].filter(Boolean).join(', '),
    addr.country,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Not set';
}

const fieldLabels = {
  name: 'Full name',
  email: 'Email',
  phone: 'Phone',
  shippingAddress: 'Shipping address',
};

function submitApproval() {
  validationError.value = '';
  let sessionAllowanceOverride;
  let compoundExtra = {};
  if (isSessionAllowance.value) {
    if (!allowanceCapValidation.value.valid) {
      validationError.value = allowanceCapValidation.value.error;
      return;
    }
    sessionAllowanceOverride = {
      maxPerTxAtoms: allowanceCapValidation.value.maxPerTxAtoms,
      maxTotalAtoms: allowanceCapValidation.value.maxTotalAtoms,
    };
  } else if (hasCompoundAllowance.value) {
    if (grantCompoundAllowance.value) {
      if (!allowanceCapValidation.value.valid) {
        validationError.value = allowanceCapValidation.value.error;
        return;
      }
      compoundExtra = {
        grantSessionAllowance: true,
        editedSessionAllowance: {
          maxPerTxAtoms: allowanceCapValidation.value.maxPerTxAtoms,
          maxTotalAtoms: allowanceCapValidation.value.maxTotalAtoms,
        },
      };
    } else {
      compoundExtra = { grantSessionAllowance: false };
    }
  }
  const couponExtra =
    applyCoupon.value && activeCoupon.value
      ? { redeemedCouponTokenId: activeCoupon.value.tokenId }
      : {};
  if (!hasRequestedInfo.value) {
    emit('approve', {
      customerInfo: undefined,
      ...(sessionAllowanceOverride ? { sessionAllowance: sessionAllowanceOverride } : {}),
      ...compoundExtra,
      ...couponExtra,
    });
    return;
  }
  const picked = pickRequestedCustomerInfo(draft, requestedFields.value);
  const check = validateCustomerInfo(picked, requiredFields.value);
  if (!check.valid) {
    editing.value = true;
    validationError.value = Object.values(check.errors)[0] ?? 'Complete the required checkout fields.';
    return;
  }
  emit('approve', {
    customerInfo: pickRequestedCustomerInfo(check.normalized, requestedFields.value),
    ...(sessionAllowanceOverride ? { sessionAllowance: sessionAllowanceOverride } : {}),
    ...compoundExtra,
    ...couponExtra,
  });
}
</script>

<template>
  <section class="checkout-approval" :aria-label="approvalHeading">
    <header class="checkout-approval-header">
      <NetworkApprovalBadge :network="network" :caip2="caip2" :badge="networkBadge" />
      <span class="checkout-origin-badge" title="Verified requesting origin">{{ origin }}</span>
      <h2>{{ approvalHeading }}</h2>
    </header>

    <div class="checkout-approval-body">
    <div v-if="isSessionAllowance" class="checkout-summary-card">
      <div v-if="sessionAllowance.label" class="checkout-row">
        <span class="muted">Name from the site</span>
        <strong>{{ sessionAllowance.label }}</strong>
      </div>
      <div class="checkout-row">
        <span class="muted">Allowed actions</span>
        <strong class="mono">{{ allowanceAllowedKindsText }}</strong>
      </div>
      <div class="checkout-row checkout-row--editable">
        <label for="session-per-tx-cap" class="muted">Per-transaction cap</label>
        <div class="checkout-cap-input-wrap">
          <input
            id="session-per-tx-cap"
            v-model="allowanceMaxPerTxInput"
            type="text"
            inputmode="decimal"
            autocomplete="off"
            spellcheck="false"
            class="checkout-cap-input mono"
            data-testid="session-per-tx-cap-input"
            :aria-invalid="!allowanceCapValidation.valid"
            :disabled="busy"
          >
          <span class="checkout-cap-unit">XPI</span>
        </div>
      </div>
      <div class="checkout-row checkout-row--editable checkout-row--total">
        <label for="session-total-cap">Total session cap</label>
        <div class="checkout-cap-input-wrap">
          <input
            id="session-total-cap"
            v-model="allowanceMaxTotalInput"
            type="text"
            inputmode="decimal"
            autocomplete="off"
            spellcheck="false"
            class="checkout-cap-input mono"
            data-testid="session-total-cap-input"
            :aria-invalid="!allowanceCapValidation.valid"
            :disabled="busy"
          >
          <span class="checkout-cap-unit">XPI</span>
        </div>
      </div>
      <p class="small muted checkout-cap-hint">
        Site requested: {{ formatGroupedExactXpi(sessionAllowance.maxPerTxAtoms) }} / tx · {{ formatGroupedExactXpi(sessionAllowance.maxTotalAtoms) }} total. Adjust either cap to whatever you want.
      </p>
      <p
        v-if="allowanceCapValidation.valid && allowanceCapValidation.exceedsRequested"
        role="status"
        class="small checkout-cap-warn"
        data-testid="session-cap-above-requested"
      >
        Above the site’s requested budget — you are granting a higher spending limit.
      </p>
      <p
        v-if="!allowanceCapValidation.valid"
        role="alert"
        class="error checkout-cap-error"
        data-testid="session-cap-error"
      >
        {{ allowanceCapValidation.error }}
      </p>
      <div class="checkout-row">
        <span class="muted">Expires</span>
        <span>{{ allowanceExpiryText }}</span>
      </div>
      <div v-if="allowanceBranchRoots.length > 0" class="checkout-row">
        <span class="muted">Allowed contracts</span>
        <div class="checkout-root-list">
          <span
            v-for="root in allowanceBranchRoots"
            :key="root.full"
            class="mono checkout-recipient"
            :title="root.full"
          >{{ root.short }}</span>
        </div>
      </div>
      <div v-if="allowanceAllowedMethodsText" class="checkout-row">
        <span class="muted">Allowed methods</span>
        <strong class="mono">{{ allowanceAllowedMethodsText }}</strong>
      </div>
      <p class="small muted checkout-broadcast-note">
        Vase automatically signs matching requests within this budget during this browser session. Any request outside these limits, with token transfers, or failing contract checks will prompt you for approval.
      </p>
    </div>

    <div v-else-if="isContractCall" class="checkout-summary-card">
      <div v-if="tradePreview?.kind === 'swap'" class="trade-preview" data-testid="trade-preview-swap">
        <div class="trade-preview-badges">
          <span v-if="tradeRouteLabel" class="trade-pill" data-testid="trade-route">{{ tradeRouteLabel }}</span>
          <span v-if="tradePreview.verifiedToken" class="trade-pill trade-pill--verified" data-testid="trade-verified">
            ✓ Verified Token · StandardTransferRules
          </span>
        </div>
        <div class="trade-legs">
          <div class="trade-leg">
            <span class="muted">You pay</span>
            <strong>{{ tradePreview.pay?.amountText }} {{ tradePreview.pay?.symbol }}</strong>
          </div>
          <span class="trade-arrow" aria-hidden="true">→</span>
          <div class="trade-leg">
            <span class="muted">You receive (min after slippage)</span>
            <strong class="checkout-delta-pos">{{ tradePreview.receive?.minAmountText }} {{ tradePreview.receive?.symbol }}</strong>
          </div>
        </div>
        <div v-if="tradePreview.lpFeeText" class="checkout-row">
          <span class="muted">Liquidity provider fee</span>
          <span>{{ tradePreview.lpFeeText }}</span>
        </div>
        <div v-if="tradePreview.networkFeeText" class="checkout-row">
          <span class="muted">Network fee</span>
          <span>{{ tradePreview.networkFeeText }}</span>
        </div>
      </div>
      <div v-else-if="tradePreview?.kind === 'prediction'" class="trade-preview" data-testid="trade-preview-prediction">
        <div class="trade-preview-badges">
          <span class="trade-pill" :class="tradePreview.outcome === 'NO' ? 'trade-pill--no' : 'trade-pill--yes'">{{ tradeSide }}</span>
        </div>
        <div class="trade-legs">
          <div class="trade-leg">
            <span class="muted">Cost</span>
            <strong>{{ tradePreview.costText }}</strong>
          </div>
          <span class="trade-arrow" aria-hidden="true">→</span>
          <div class="trade-leg">
            <span class="muted">Potential payout</span>
            <strong class="checkout-delta-pos">{{ tradePreview.payoutText }}<template v-if="tradeRoi"> ({{ tradeRoi }})</template></strong>
          </div>
        </div>
        <div v-if="tradePreview.resolutionDate" class="checkout-row">
          <span class="muted">Resolves</span>
          <span>{{ tradePreview.resolutionDate }}</span>
        </div>
        <div v-if="tradePreview.oracle" class="checkout-row">
          <span class="muted">Oracle</span>
          <span>{{ tradePreview.oracle }}</span>
        </div>
        <div v-if="tradePreview.refundDate" class="checkout-row">
          <span class="muted">Automatic refund if unresolved</span>
          <span>{{ tradePreview.refundDate }}</span>
        </div>
      </div>
      <div
        v-for="term in contractCall.terms ?? []"
        :key="`${term.label}:${term.value}`"
        class="checkout-row"
        data-testid="contract-term"
      >
        <span :class="term.warning ? 'checkout-term-warning' : 'muted'">{{ term.label }}</span>
        <strong :class="term.warning ? 'checkout-term-warning' : ''">{{ term.value }}</strong>
      </div>
      <div class="checkout-row">
        <span class="muted">Your XPI change</span>
        <strong :class="contractCall.xpiDeltaAtoms > 0n ? 'checkout-delta-pos' : ''">
          {{ contractXpiDeltaText }}
        </strong>
      </div>
      <div v-for="td in contractTokenDeltas" :key="td.tokenId" class="checkout-row">
        <span class="checkout-token-label" :title="td.tokenId">
          <span :class="td.hasVerifiedMeta ? 'muted' : 'muted mono'">{{ td.rowLabel }}</span>
          <span v-if="td.showShortIdSubtitle" class="checkout-token-id mono muted">{{ td.shortId }}</span>
        </span>
        <strong :class="td.positive ? 'checkout-delta-pos' : ''">{{ td.deltaText }}</strong>
      </div>
      <div v-if="contractCall.contractSpendAtoms > 0n" class="checkout-row">
        <span class="muted">From contract</span>
        <span>{{ formatGroupedExactXpi(contractCall.contractSpendAtoms) }}</span>
      </div>
      <div v-if="contractCall.contractContinuationAtoms > 0n" class="checkout-row">
        <span class="muted">{{ isContractFunding ? 'Locked in contract' : 'Kept in contract' }}</span>
        <span>{{ formatGroupedExactXpi(contractCall.contractContinuationAtoms) }}</span>
      </div>
      <div v-if="contractCall.readCount > 0" class="checkout-row" data-testid="contract-read-count">
        <span class="muted">Referenced records</span>
        <span>{{ contractCall.readCount }} (read-only)</span>
      </div>
      <div class="checkout-row">
        <span class="muted">Network fee</span>
        <span>{{ formatGroupedExactXpi(contractCall.feeAtoms) }}</span>
      </div>
      <div class="checkout-row">
        <span class="muted">Max fee</span>
        <span>{{ formatGroupedExactXpi(contractCall.maxFeeAtoms) }}</span>
      </div>
      <div v-if="contractGuarantee" class="checkout-row checkout-row--total">
        <span class="muted">Contract guarantees</span>
        <strong class="checkout-checks-badge">{{ contractGuarantee }}</strong>
      </div>
      <details
        class="checkout-contract-details"
        data-testid="contract-details"
      >
        <summary class="small muted">Details</summary>
        <div class="checkout-row small">
          <span class="muted">Contract</span>
          <strong class="mono">{{ contractActionDisplay.contractDetailLabel }}</strong>
        </div>
        <div v-if="displayContractRoot" class="checkout-row small">
          <span class="muted">Branch root</span>
          <span class="mono checkout-recipient" :title="contractCall.contractRoot">{{ displayContractRoot }}</span>
        </div>
        <div v-for="td in contractTokenDeltas" :key="`detail-${td.tokenId}`" class="checkout-row small">
          <span class="muted">Token ID</span>
          <span class="mono checkout-recipient" :title="td.tokenId">{{ td.shortId }}</span>
        </div>
        <ul v-if="contractWalletChecks.checks.length > 0" class="checkout-check-list small">
          <li v-for="chk in contractWalletChecks.checks" :key="chk.id">
            <span>✓</span>
            <span class="mono">{{ chk.id }}</span>
            <span class="muted">({{ chk.kind }})</span>
          </li>
        </ul>
        <p v-if="contractProvenance" class="small muted">
          Written by the author of the contract, not checked by Vase:
        </p>
        <p v-if="contractProvenance?.intent" class="small">
          <strong>Intent:</strong> {{ contractProvenance.intent }}
        </p>
        <p v-if="contractProvenance?.methodNotice || contractProvenance?.notice" class="small muted">
          {{ contractProvenance.methodNotice || contractProvenance.notice }}
        </p>
        <ul v-if="contractProvenance?.assumptions?.length" class="checkout-check-list small">
          <li v-for="a in contractProvenance.assumptions" :key="`${a.key}:${a.value}`">
            <span class="mono">@assumption {{ a.key }}={{ a.value }}</span>
            <span v-if="a.note" class="muted"> — {{ a.note }}</span>
          </li>
        </ul>
      </details>
      <div v-if="memo" class="checkout-row">
        <span class="muted">Note from the site</span>
        <span>{{ memo }}</span>
      </div>
      <div v-if="orderId" class="checkout-row">
        <span class="muted">Order number from the site</span>
        <span class="mono">{{ orderId }}</span>
      </div>
      <p class="small muted checkout-broadcast-note">
        {{ broadcast ? 'Vase signs and broadcasts this Lotus contract transaction.' : 'Vase signs this Lotus contract transaction and returns it to the requesting site to broadcast.' }}
      </p>
    </div>

    <div v-else class="checkout-summary-card">
      <p v-if="isBurn" class="small checkout-burn-note">
        {{
          amountAtoms > 0n
            ? 'Burned funds are permanently destroyed on the Lotus blockchain.'
            : 'Creates an immutable zero-value Lotus burn commitment on-chain.'
        }}
      </p>
      <div class="checkout-row">
        <span class="muted">{{ isBurn ? 'Burn amount' : 'Amount' }}</span>
        <strong>{{ formattedAmount }}</strong>
      </div>
      <div v-if="isToken" class="checkout-row">
        <span class="muted">Token</span>
        <span class="mono checkout-recipient" :title="tokenId || asset">{{ displayTokenLabel }}</span>
      </div>
      <div v-if="isBurn && commitmentHex" class="checkout-row">
        <span class="muted">Commitment</span>
        <span class="mono checkout-recipient" :title="commitmentHex">{{ displayCommitment }}</span>
      </div>
      <div class="checkout-row">
        <span class="muted">Network fee</span>
        <span>{{ formatGroupedExactXpi(feeAtoms) }}</span>
      </div>
      <div v-if="!isToken" class="checkout-row checkout-row--total">
        <span>Total</span>
        <strong>{{ formatGroupedExactXpi(totalAtoms) }}</strong>
      </div>
      <div v-if="memo" class="checkout-row">
        <span class="muted">Note from the site</span>
        <span>{{ memo }}</span>
      </div>
      <div v-if="orderId" class="checkout-row">
        <span class="muted">Order number from the site</span>
        <span class="mono">{{ orderId }}</span>
      </div>
      <div v-if="!isBurn && recipient" class="checkout-row">
        <span class="muted">Recipient</span>
        <span class="mono checkout-recipient">{{ recipient }}</span>
      </div>
      <p class="small muted checkout-broadcast-note">
        {{ broadcast ? 'Vase signs and broadcasts this Lotus transaction.' : 'Vase signs this Lotus transaction and returns it to the requesting site to broadcast.' }}
      </p>
    </div>

    <div
      v-if="activeCoupon"
      class="checkout-summary-card checkout-coupon-card"
      data-testid="checkout-coupon-card"
    >
      <label class="checkout-coupon-toggle">
        <input
          v-model="applyCoupon"
          type="checkbox"
          :disabled="busy"
          data-testid="apply-coupon-checkbox"
        >
        <span class="checkout-coupon-label">
          <strong>Apply {{ activeCoupon.metadata?.name || 'Coupon' }}</strong>
          <span
            v-if="activeCoupon.discountLabel || couponDiscountXpi"
            class="checkout-coupon-badge"
          >
            {{ activeCoupon.discountLabel || couponDiscountXpi }}
          </span>
        </span>
      </label>
      <p v-if="activeCoupon.metadata?.description" class="small muted checkout-coupon-desc">
        {{ activeCoupon.metadata.description }}
      </p>
      <div v-if="availableCoupons.length > 1" class="checkout-field small">
        <span class="muted">Choose coupon</span>
        <UiSelect
          v-model="selectedCouponTokenId"
          class="checkout-coupon-select"
          aria-label="Choose coupon"
          :options="availableCoupons.map((coupon) => ({
            value: coupon.tokenId,
            label: `${coupon.metadata?.name || coupon.tokenId.slice(0, 10)}${coupon.discountLabel ? ` · ${coupon.discountLabel}` : ''}`,
          }))"
          :disabled="busy || !applyCoupon"
        />
      </div>
    </div>

    <div
      v-if="hasCompoundAllowance"
      class="checkout-summary-card checkout-compound-allowance"
      data-testid="compound-session-allowance"
    >
      <label class="checkout-compound-toggle">
        <input
          v-model="grantCompoundAllowance"
          type="checkbox"
          :disabled="busy"
          data-testid="compound-allowance-checkbox"
        >
        <span>
          Also enable zero-popup calls for this contract
        </span>
      </label>
      <template v-if="grantCompoundAllowance">
        <div v-if="sessionAllowance.label" class="checkout-row">
          <span class="muted">Name from the site</span>
          <strong>{{ sessionAllowance.label }}</strong>
        </div>
        <div v-if="allowanceAllowedMethodsText" class="checkout-row">
          <span class="muted">Allowed methods</span>
          <strong class="mono">{{ allowanceAllowedMethodsText }}</strong>
        </div>
        <div v-if="allowanceBranchRoots.length > 0" class="checkout-row">
          <span class="muted">Contract root</span>
          <div class="checkout-root-list">
            <span
              v-for="root in allowanceBranchRoots"
              :key="root.full"
              class="mono checkout-recipient"
              :title="root.full"
            >{{ root.short }}</span>
          </div>
        </div>
        <div v-if="allowanceExpiryText" class="checkout-row">
          <span class="muted">Expires</span>
          <span>{{ allowanceExpiryText }}</span>
        </div>
        <div class="checkout-row checkout-row--editable">
          <label for="compound-session-per-tx-cap" class="muted">Per-transaction cap</label>
          <div class="checkout-cap-input-wrap">
            <input
              id="compound-session-per-tx-cap"
              v-model="allowanceMaxPerTxInput"
              type="text"
              inputmode="decimal"
              autocomplete="off"
              spellcheck="false"
              class="checkout-cap-input mono"
              data-testid="compound-per-tx-cap-input"
              :aria-invalid="!allowanceCapValidation.valid"
              :disabled="busy"
            >
            <span class="checkout-cap-unit">XPI</span>
          </div>
        </div>
        <div class="checkout-row checkout-row--editable checkout-row--total">
          <label for="compound-session-total-cap">Total session cap</label>
          <div class="checkout-cap-input-wrap">
            <input
              id="compound-session-total-cap"
              v-model="allowanceMaxTotalInput"
              type="text"
              inputmode="decimal"
              autocomplete="off"
              spellcheck="false"
              class="checkout-cap-input mono"
              data-testid="compound-total-cap-input"
              :aria-invalid="!allowanceCapValidation.valid"
              :disabled="busy"
            >
            <span class="checkout-cap-unit">XPI</span>
          </div>
        </div>
        <p class="small muted checkout-cap-hint">
          Site requested {{ formatGroupedExactXpi(sessionAllowance.maxPerTxAtoms) }} / tx · {{ formatGroupedExactXpi(sessionAllowance.maxTotalAtoms) }} total. Adjust either cap or uncheck to fund only.
        </p>
        <p
          v-if="allowanceCapValidation.valid && allowanceCapValidation.exceedsRequested"
          role="status"
          class="small checkout-cap-warn"
          data-testid="compound-cap-above-requested"
        >
          Above the site’s requested budget — you are granting a higher spending limit.
        </p>
        <p
          v-if="!allowanceCapValidation.valid"
          role="alert"
          class="error checkout-cap-error"
          data-testid="compound-cap-error"
        >
          {{ allowanceCapValidation.error }}
        </p>
      </template>
      <p v-else class="small muted checkout-cap-hint">
        Unchecked — Vase will only execute this transaction without granting a session budget.
      </p>
    </div>

    <div v-if="hasRequestedInfo" class="checkout-customer-card">
      <div class="checkout-customer-header">
        <div>
          <h3>Shared with this merchant only (off-chain)</h3>
          <p class="small muted">Never written to the Lotus blockchain.</p>
        </div>
        <button type="button" class="text-button" :disabled="busy" @click="editing = !editing">
          {{ editing ? 'Done' : 'Edit' }}
        </button>
      </div>

      <div v-if="!editing" class="checkout-customer-preview">
        <div v-for="field in requestedFields" :key="field" class="checkout-row">
          <span class="muted">
            {{ fieldLabels[field] }}<span v-if="requiredFields.includes(field)"> *</span>
          </span>
          <span>
            {{ field === 'shippingAddress' ? formatAddress(draft.shippingAddress) : (draft[field] || 'Not set') }}
          </span>
        </div>
      </div>

      <div v-else class="checkout-customer-form">
        <div v-if="requestedFields.includes('name')" class="checkout-field">
          <label for="checkout-name">Full name</label>
          <input id="checkout-name" v-model="draft.name" type="text" autocomplete="name" :disabled="busy">
        </div>
        <div v-if="requestedFields.includes('email')" class="checkout-field">
          <label for="checkout-email">Email</label>
          <input id="checkout-email" v-model="draft.email" type="email" autocomplete="email" :disabled="busy">
        </div>
        <div v-if="requestedFields.includes('phone')" class="checkout-field">
          <label for="checkout-phone">Phone</label>
          <input id="checkout-phone" v-model="draft.phone" type="tel" autocomplete="tel" :disabled="busy">
        </div>
        <fieldset v-if="requestedFields.includes('shippingAddress')" class="checkout-address-fieldset">
          <legend>Shipping address</legend>
          <input v-model="draft.shippingAddress.line1" type="text" placeholder="Street address" autocomplete="address-line1" :disabled="busy">
          <input v-model="draft.shippingAddress.line2" type="text" placeholder="Apt, suite (optional)" autocomplete="address-line2" :disabled="busy">
          <div class="checkout-address-grid">
            <input v-model="draft.shippingAddress.city" type="text" placeholder="City" autocomplete="address-level2" :disabled="busy">
            <input v-model="draft.shippingAddress.region" type="text" placeholder="State / Region" autocomplete="address-level1" :disabled="busy">
          </div>
          <div class="checkout-address-grid">
            <input v-model="draft.shippingAddress.postalCode" type="text" placeholder="Postal code" autocomplete="postal-code" :disabled="busy">
            <input v-model="draft.shippingAddress.country" type="text" maxlength="2" placeholder="Country (US)" autocomplete="country" :disabled="busy">
          </div>
        </fieldset>
      </div>
    </div>
    </div>

    <footer class="checkout-approval-footer">
      <p v-if="validationError || errorMessage" role="alert" class="error">
        {{ validationError || errorMessage }}
      </p>

      <div class="actions checkout-actions">
        <button
          type="button"
          :disabled="busy || (shouldValidateAllowanceCaps && !allowanceCapValidation.valid)"
          @click="submitApproval"
        >
          {{ primaryButtonLabel }}
        </button>
        <button type="button" class="secondary" :disabled="busy" @click="emit('cancel')">
          Cancel
        </button>
      </div>
    </footer>
  </section>
</template>

<style scoped>
.trade-preview { display: flex; flex-direction: column; gap: 0.5rem; padding-bottom: 0.5rem; border-bottom: 1px solid var(--ui-border, rgba(255,255,255,0.12)); margin-bottom: 0.5rem; }
.trade-preview-badges { display: flex; flex-wrap: wrap; gap: 0.4rem; }
.trade-pill { font-size: 0.75rem; font-weight: 600; padding: 0.15rem 0.6rem; border-radius: 999px; background: rgba(255,255,255,0.1); }
.trade-pill--verified, .trade-pill--yes { background: rgba(34,197,94,0.18); color: #4ade80; }
.trade-pill--no { background: rgba(239,68,68,0.18); color: #f87171; }
.trade-legs { display: flex; align-items: center; gap: 0.75rem; }
.trade-leg { display: flex; flex-direction: column; gap: 0.15rem; flex: 1; min-width: 0; }
.trade-arrow { font-size: 1.25rem; opacity: 0.7; }

.checkout-approval {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.checkout-approval-header {
  flex-shrink: 0;
  display: grid;
  gap: 0.25rem;
  padding: var(--approval-pad-top, 0) var(--approval-pad-x, 0) 0.55rem;
}
.checkout-approval-header h2 {
  margin: 0;
  font-size: 1.15rem;
  line-height: 1.25;
}
.checkout-origin-badge {
  display: inline-block;
  width: fit-content;
  padding: 0.16rem 0.55rem;
  border-radius: 999px;
  font-size: 0.78rem;
  font-weight: 600;
  background: var(--surface-subtle, rgba(127, 127, 127, 0.14));
}
.checkout-approval-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  padding: 0 var(--approval-pad-x, 0) 0.65rem;
}
.checkout-summary-card,
.checkout-customer-card {
  display: grid;
  gap: 0.42rem;
  padding: 0.7rem 0.8rem;
  border-radius: 0.75rem;
  border: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.24));
}
.checkout-row {
  display: flex;
  justify-content: space-between;
  gap: 0.75rem;
  align-items: baseline;
  font-size: 0.86rem;
  line-height: 1.35;
}
.checkout-row--total {
  padding-top: 0.35rem;
  border-top: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.24));
}
.checkout-row--editable {
  align-items: center;
}
.checkout-row--editable label {
  margin: 0;
  font-size: 0.86rem;
  font-weight: 500;
}
.checkout-row--total label {
  font-weight: 600;
}
.checkout-cap-input-wrap {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  flex-shrink: 0;
}
input.checkout-cap-input:not([type="checkbox"]):not([type="radio"]) {
  width: 7.25rem;
  min-height: 0;
  padding: 0.24rem 0.45rem;
  font-size: 0.86rem;
  line-height: 1.25;
  text-align: right;
  border-radius: 0.45rem;
}
.checkout-cap-unit {
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-muted, #94a3b8);
}
.checkout-cap-hint {
  margin: 0;
  font-size: 0.75rem;
  line-height: 1.3;
}
.checkout-cap-warn {
  margin: 0.35rem 0 0;
  padding: 0.45rem 0.65rem;
  border-radius: 8px;
  border: 1px solid rgba(245, 158, 11, 0.45);
  background: rgba(245, 158, 11, 0.12);
  color: #fde68a;
  font-size: 0.78rem;
  line-height: 1.35;
}
.checkout-cap-error {
  margin: 0;
  font-size: 0.8rem;
  line-height: 1.3;
}
.checkout-compound-allowance {
  gap: 0.36rem;
}
.checkout-compound-toggle {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  margin: 0;
  font-size: 0.86rem;
  font-weight: 600;
  line-height: 1.3;
  cursor: pointer;
}
.checkout-compound-toggle input[type="checkbox"] {
  margin-top: 0.14rem;
  flex-shrink: 0;
}
.checkout-recipient {
  overflow-wrap: anywhere;
  text-align: right;
  max-width: 65%;
}
.checkout-broadcast-note {
  margin: 0.1rem 0 0;
  font-size: 0.8rem;
  line-height: 1.35;
}
.checkout-burn-note {
  margin: 0;
  padding: 0.45rem 0.6rem;
  border-radius: 0.5rem;
  background: rgba(217, 119, 6, 0.14);
  color: inherit;
}
.checkout-delta-pos {
  color: var(--status-success, #15803d);
}
.checkout-term-warning {
  color: var(--ui-danger, #b91c1c);
}
.checkout-token-label {
  display: inline-flex;
  flex-direction: column;
  gap: 0.08rem;
  min-width: 0;
}
.checkout-token-id {
  font-size: 0.72rem;
  opacity: 0.78;
}
.checkout-checks-badge {
  color: var(--status-success, #15803d);
  font-size: 0.84rem;
}
.checkout-contract-details {
  display: grid;
  gap: 0.3rem;
  padding-top: 0.15rem;
}
.checkout-contract-details summary {
  cursor: pointer;
  min-height: 32px;
  padding: 0.2rem 0;
  font-size: 0.82rem;
}
.checkout-check-list {
  margin: 0.2rem 0 0;
  padding-left: 1rem;
  display: grid;
  gap: 0.2rem;
}
.checkout-root-list {
  display: grid;
  gap: 0.2rem;
  justify-items: end;
}
.checkout-customer-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 0.5rem;
}
.checkout-customer-header h3 {
  margin: 0;
  font-size: 0.9rem;
}
.checkout-customer-form,
.checkout-field,
.checkout-address-fieldset {
  display: grid;
  gap: 0.45rem;
}
.checkout-address-fieldset {
  border: 0;
  padding: 0;
  margin: 0;
}
.checkout-address-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.45rem;
}
.checkout-approval-footer {
  flex-shrink: 0;
  display: grid;
  gap: 0.5rem;
  padding: 0.6rem var(--approval-pad-x, 0) max(var(--approval-pad-bottom, 0px), env(safe-area-inset-bottom));
  border-top: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.09));
  background: var(--bg-surface, #131822);
}
.checkout-actions {
  margin-top: 0;
  display: flex;
  gap: 0.65rem;
}
.checkout-actions > button {
  flex: 1 1 0;
}
.checkout-coupon-card {
  border: 1px solid rgba(244, 114, 182, 0.35);
  background: linear-gradient(135deg, rgba(244, 114, 182, 0.12), rgba(19, 24, 34, 0.92));
  gap: 0.4rem;
}
.checkout-coupon-toggle {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  cursor: pointer;
}
.checkout-coupon-label {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
}
.checkout-coupon-badge {
  display: inline-flex;
  align-items: center;
  padding: 0.12rem 0.5rem;
  border-radius: 999px;
  font-size: 0.74rem;
  font-weight: 600;
  color: #fce7f3;
  background: rgba(244, 114, 182, 0.24);
  border: 1px solid rgba(244, 114, 182, 0.4);
}
.checkout-coupon-desc {
  margin: 0;
  padding-left: 1.55rem;
}
.checkout-coupon-select {
  width: 100%;
}
</style>
