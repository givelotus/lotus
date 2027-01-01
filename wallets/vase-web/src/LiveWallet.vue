<script setup>
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { coreHashHex, fromHex } from '@givelotus/chronik-client';
import { wireTxidToRpcHex } from '@givelotus/browser-connect/wallet';
import { LotusSnapshotExpired } from '#frank-lotus-wallet/chronik.ts';
import { NativeTransactionRefusedError } from '#frank-lotus-wallet/chain-types.ts';
import { LotusFeeChangedError, LotusInsufficientFundsError, LotusWallet } from '#frank-lotus-wallet/wallet.ts';
import WalletsManager from './WalletsManager.vue';
import {
  decryptCloudWalletSeeds,
  loadMultiWalletPrefs,
  mergeWalletHistories,
  saveMultiWalletPrefs,
  sumWalletBalances,
  sweepWallet,
  zeroSeedMap,
} from './multi-wallet.js';
import { autoLinkAccountWalletAddress } from './account-state-sync.js';
import PaymentDetails from './PaymentDetails.vue';
import BalanceDiffCard from './BalanceDiffCard.vue';
import SnowstormStepper from './SnowstormStepper.vue';
import CompactAddress from './CompactAddress.vue';
import { createReceiptAutoPoller, getSnowstormProgress } from './snowstorm-progress.js';
import ReceiveAddress from './ReceiveAddress.vue';
import ContactEditor from './ContactEditor.vue';
import AmountCalculator from './AmountCalculator.vue';
import ActivityList from './ActivityList.vue';
import { readActivity, trackActivityStatus, withActivityStatus } from './activity.js';
import {
  CONTACT_LABEL_MAX_LENGTH,
  contactInitials,
  filterContacts,
  getContactLabel,
  getContactsMap,
  isPaymentCodeAddress,
  listContacts,
  removeContact,
  saveContact,
  saveContactNotes,
  suggestContactsForRecipient,
  truncateContactAddress,
  updateContact,
} from './contacts.js';
import { mobile, showCamera } from './mobile-camera.js';
import Scanner from './Scanner.vue';
import WalletPairing from './WalletPairing.vue';
import WalletSettingsPanel from './WalletSettingsPanel.vue';
import {
  canRequestWebNotifications,
  dismissWebNotificationPrompt,
  getWebNotificationPermission,
  isFortunesEnabled,
  shouldPromptWebNotifications,
  syncBrowserWebPushSubscription,
} from './push-client.js';
import RainSheet from './RainSheet.vue';
import GiftClaimView from './GiftClaimView.vue';
import PassesDrawer from './PassesDrawer.vue';
import { defaultCouponDropStore } from './coupon-drops.js';
import { UiBanner, UiButton, UiDialog, UiDrawer, UiSelect } from '@givelotus/ui';
import { WALLET_STATE_SYNCED_EVENT } from './state-sync-bus.js';
import { GIFT_CLAIM_UNAVAILABLE, listPendingGifts, supportsGiftClaim, updatePendingGiftStatus } from './gift-claim.js';
import { PAYREQ_KIND_GIFT_CLAIMED } from './rapture-cbor.js';
import { enrichGiftClaimedInboxItem, hasInboxAmount } from './gift-claimed-inbox.js';
import {
  amountExceedsBalance as exceedsBalance,
  describeRecipientValidationError,
  editTypedAmount,
  shownTypedAmount,
  parsePastedAmount,
} from './send-amount.js';
import { handleWebPairingNavigationMessage } from './device-pairing.js';
import { formatVaseServerDisplayHost, getVaseServerOrigin } from './server-config.js';
import { loadEncryptedRecipeVault } from './password-vault.js';
import {
  buildPaymentCallbackRedirectUrl,
  parseLotusPaymentUri,
  parseUniversalLink,
  rememberSubmittedReceipt,
} from './payment-intent.js';
import { formatXpi } from './profile.js';
import { formatGroupedExactXpi, formatWholeXpi, formatWholeXpiParts } from './display-xpi.js';
import { formatPaymentTimestamp, paymentTimestampMs } from './payment-time.js';
import { isTransientSnapshotError, runWithSnapshotRetry } from './sync-retry.js';
import { getPaymentNote, savePaymentNote, NOTE_MAX_LENGTH } from './notes.js';
import { normalizeVaseHandle, resolveVaseHandle } from './handle-resolution.js';
import { deriveLotusPaymentCodeKeys } from '@givelotus/nakamoto/lotus';
import {
  formatAtomsInput,
  parseLiveAmount,
  parseLiveRecipient,
  paymentDetails,
  receiptDetails,
} from './live-payment.js';
import {
  DEFAULT_PAYREQ_SERVER_ORIGIN,
  acknowledgePayreqItem,
  blockSender,
  fetchPayreqInbox,
  getContactAllowlistToken,
  ingestDecryptedInboxItems,
  sendPaymentReceipt,
} from './payreq-inbox.js';
import { openVaseWallet, paymentChain } from './live-wallet.js';
import {
  cacheBalanceSnapshot,
  cachedBalance,
  cachedBalanceSnapshot,
  cachedCheckpointBalanceSnapshot,
  cacheConfirmedCoins,
} from './coin-cache.js';
import { activityCopy, expiryNotices, refreshedLine, rememberExpiry } from './coin-expiry.js';
import { currentNetwork, explorerOrigin, hostedPayments, networkEndpoint, networkLabel, networkName, regtestCapture, snowstormActive, verifiedChainProfile, walletOrigin } from './wallet-profile.js';
import { fetchXpiReferencePrice, formatXpiUsdEstimate } from './price-reference.js';
import { HISTORY_PAGE_SIZE, nextHistoryLimit, paginatePayments } from './history-pagination.js';
import { subscribeChronikBlocks } from './chronik-ws.js';
import { attachImmatureBalanceTracker, formatMaturingStatus } from './immature-balance.js';
import { usePwaInstall } from './pwa-install.js';
import {
  PRIMARY_NAV_TABS,
  SUPPORT_LOTUS_URL,
  backAriaLabelForScreen,
  backTargetForScreen,
  detectExtensionRuntime,
  isMoreTabScreen,
  shouldShowAppInstallation,
  shouldShowBrowserExtensions,
} from './wallet-nav.js';
import {
  clearCustomerProfile,
  loadCustomerProfile,
  saveCustomerProfile,
  validateCustomerInfo,
} from './customer-profile.js';
import { clearConsumedPaymentLocation } from './entry-handoffs.js';
import lotusIconUrl from '../public/lotus-icon.png';

const props = defineProps({
  seed: { type: Uint8Array, required: true },
  checkpoint: { type: String, default: '' },
  paymentRequest: { type: Object, default: null },
  pairEntry: { type: Object, default: null },
  claimEntry: { type: Object, default: null },
  initialScreen: { type: String, default: '' },
  externalBusy: { type: Boolean, default: false },
  // Something is in progress that choosing another network would interrupt.
  networkLocked: { type: Boolean, default: false },
  hasAccountPanel: { type: Boolean, default: false },
  /** What the Account & Security screen holds. Empty when it would hold nothing. */
  securitySummary: { type: String, default: '' },
  accountWallets: { type: Array, default: () => [] },
  accountSession: { type: Object, default: null },
  accountChain: { type: Object, default: null },
  activeWalletId: { type: String, default: '' },
  activeWalletName: { type: String, default: 'Default' },
  canQuickSwitch: { type: Boolean, default: false },
  currentWalletUnbacked: { type: Boolean, default: false },
  walletSwitching: { type: Boolean, default: false },
  walletSwitchError: { type: String, default: '' },
  networkChoices: { type: Array, default: () => [] },
  activeNetworkId: { type: String, default: '' },
  activeNetworkLabel: { type: String, default: '' },
});
const emit = defineEmits(['busy-change', 'leave-settings', 'consume-payment-request', 'consume-pair-entry', 'consume-claim-entry', 'lock-wallet', 'mining-active', 'switch-network', 'switch-wallet', 'working-change', 'connect-intent']);

const walletMenuOpen = ref(false);
const walletMenuWrapRef = ref(null);
const pendingUnbackedSwitch = ref(null);
const visibleAccountWallets = computed(() =>
  (props.accountWallets ?? []).filter((item) => item && !item.deleted && item.scope?.WalletID),
);
function shortAddress(address) {
  const clean = typeof address === 'string' ? address.trim() : '';
  if (!clean) return '';
  if (clean.length <= 20) return clean;
  return `${clean.slice(0, 10)}…${clean.slice(-6)}`;
}
function walletLabel(item) {
  const name = typeof item?.walletName === 'string' ? item.walletName.trim() : '';
  return name || shortAddress(item?.defaultAddress) || 'Default';
}
function walletSubLabel(item) {
  const name = typeof item?.walletName === 'string' ? item.walletName.trim() : '';
  const addr = shortAddress(item?.defaultAddress);
  const parts = [];
  if (name && addr) parts.push(addr);
  else if (!addr && item?.scope?.WalletID) parts.push(item.scope.WalletID.slice(0, 8));
  parts.push(`rev ${item.revision}`);
  return parts.join(' · ');
}
function toggleWalletMenu() {
  walletMenuOpen.value = !walletMenuOpen.value;
  if (!walletMenuOpen.value) pendingUnbackedSwitch.value = null;
}
function closeWalletMenu() {
  walletMenuOpen.value = false;
  pendingUnbackedSwitch.value = null;
}
function selectWalletFromMenu(item) {
  if (!item?.scope?.WalletID || item.scope.WalletID === props.activeWalletId) {
    closeWalletMenu();
    return;
  }
  if (!props.canQuickSwitch) {
    closeWalletMenu();
    void show('more-account');
    return;
  }
  if (props.currentWalletUnbacked && pendingUnbackedSwitch.value?.scope?.WalletID !== item.scope.WalletID) {
    pendingUnbackedSwitch.value = item;
    return;
  }
  closeWalletMenu();
  emit('switch-wallet', item);
}
function openAccountFromWalletMenu() {
  closeWalletMenu();
  void show('more-account');
}
function openWalletsPageFromMenu() {
  closeWalletMenu();
  void openWalletsPage();
}

// --- Multi-wallet (Merged wallet view & default receive wallet) ---
const multiWalletPrefs = ref(loadMultiWalletPrefs(props.checkpoint));
const secondarySeeds = new Map();
const secondaryWallets = new Map();
const secondaryReceiveInfo = ref(new Map());
const secondaryBalanceMap = ref(new Map());
const secondaryHistoryMap = ref(new Map());
const multiWalletLoading = ref(false);
const consolidatingWalletId = ref('');
const multiWalletStatus = ref('');
const multiWalletError = ref('');

const effectiveMergedView = computed(() =>
  Boolean(multiWalletPrefs.value.mergedView && props.canQuickSwitch && visibleAccountWallets.value.length > 1),
);
const effectiveDefaultReceiveWalletId = computed(() => {
  const saved = multiWalletPrefs.value.defaultReceiveWalletId;
  if (saved && visibleAccountWallets.value.some((item) => item.scope.WalletID === saved)) {
    return saved;
  }
  return props.activeWalletId;
});
const walletManagerRows = computed(() =>
  visibleAccountWallets.value.map((item) => {
    const id = item.scope.WalletID;
    const isActive = id === props.activeWalletId;
    const isDefaultReceive = id === effectiveDefaultReceiveWalletId.value;
    const sec = secondaryBalanceMap.value.get(id);
    const spendable = isActive
      ? (typeof balance.value === 'bigint' ? balance.value : 0n)
      : (sec?.spendable ?? 0n);
    const immature = isActive
      ? (typeof immatureBalance.value === 'bigint' ? immatureBalance.value : 0n)
      : (sec?.immature ?? 0n);
    return {
      walletId: id,
      label: walletLabel(item),
      defaultAddress: item.defaultAddress || '',
      shortAddress: shortAddress(item.defaultAddress),
      paymentCode: item.paymentCode || '',
      revision: item.revision,
      isActive,
      isDefaultReceive,
      spendable,
      immature,
      loading: isActive ? balance.value === undefined : Boolean(sec?.loading || (!sec && multiWalletLoading.value)),
      error: isActive ? '' : (sec?.error || ''),
      backup: item,
    };
  }),
);
const combinedWalletBalance = computed(() => sumWalletBalances(walletManagerRows.value));
const displayedSpendableBalance = computed(() =>
  effectiveMergedView.value
    ? (balance.value === undefined ? undefined : combinedWalletBalance.value.spendable)
    : balance.value,
);
const displayedImmatureBalance = computed(() =>
  effectiveMergedView.value ? combinedWalletBalance.value.immature : immatureBalance.value,
);
/** Which wallets the combined balance leaves out, and why. */
const uncountedWalletsNote = computed(() => {
  if (!effectiveMergedView.value) return '';
  const names = rows => rows.map(row => row.label).join(', ');
  const failed = walletManagerRows.value.filter(row => row.error);
  if (failed.length) return `Not counted, because it could not be loaded: ${names(failed)}.`;
  const loading = walletManagerRows.value.filter(row => row.loading);
  return loading.length ? `Still loading: ${names(loading)}.` : '';
});
/** The most one payment from all wallets together can send now, once its fee is paid. */
const mergedSendable = ref();
/** What the Send screen may spend. */
const sendableBalance = computed(() => (effectiveMergedView.value
  ? mergedSendable.value ?? displayedSpendableBalance.value
  : balance.value));
const activeDefaultReceiveLabel = computed(() => {
  const row = walletManagerRows.value.find((w) => w.isDefaultReceive);
  return row ? row.label : props.activeWalletName;
});
const displayedReceiveAddress = computed(() => {
  const targetId = effectiveDefaultReceiveWalletId.value;
  if (targetId && targetId !== props.activeWalletId) {
    const secInfo = secondaryReceiveInfo.value.get(targetId);
    if (secInfo?.address) return secInfo.address;
    const backup = visibleAccountWallets.value.find((w) => w.scope.WalletID === targetId);
    if (backup?.defaultAddress) return backup.defaultAddress;
  }
  return receiveAddress.value;
});
const displayedPaymentCode = computed(() => {
  const targetId = effectiveDefaultReceiveWalletId.value;
  if (targetId && targetId !== props.activeWalletId) {
    const secInfo = secondaryReceiveInfo.value.get(targetId);
    if (secInfo?.paymentCode) return secInfo.paymentCode;
    const backup = visibleAccountWallets.value.find((w) => w.scope.WalletID === targetId);
    if (backup?.paymentCode) return backup.paymentCode;
  }
  return paymentCodeAddress.value;
});
function withOtherWallets(records) {
  if (!effectiveMergedView.value) return records;
  return mergeWalletHistories(walletManagerRows.value.map(row => ({
    walletId: row.walletId,
    walletLabel: row.label,
    items: row.isActive ? records : secondaryHistoryMap.value.get(row.walletId),
  })));
}
const mergedHistoryRecords = computed(() => history.value && withOtherWallets(history.value));
function paymentRecord(txid) {
  return mergedHistoryRecords.value?.find(record => record.txid === txid);
}

function disposeSecondaryWallets() {
  zeroSeedMap(secondarySeeds);
  secondaryWallets.clear();
  secondaryReceiveInfo.value = new Map();
  secondaryBalanceMap.value = new Map();
  secondaryHistoryMap.value = new Map();
}

/** The wallets a payment is made from: every one that is loaded in the merged view, else the active one. */
function payingWallets() {
  if (!effectiveMergedView.value) return [wallet];
  const others = visibleAccountWallets.value
    .filter(item => item.scope.WalletID !== props.activeWalletId)
    .map(item => secondaryWallets.get(item.scope.WalletID))
    .filter(Boolean);
  return [wallet, ...others];
}

function getDefaultReceiveLotusWallet() {
  const targetId = effectiveDefaultReceiveWalletId.value;
  if (targetId && targetId !== props.activeWalletId) {
    const sec = secondaryWallets.get(targetId);
    if (sec) return sec;
  }
  return wallet;
}

const secondaryWalletsNeeded = () => props.canQuickSwitch && visibleAccountWallets.value.length > 1
  && (effectiveMergedView.value || screen.value === 'more-wallets'
    || effectiveDefaultReceiveWalletId.value !== props.activeWalletId);
let secondarySync;
function syncSecondaryWallets() {
  secondarySync ??= readSecondaryWallets().finally(() => { secondarySync = undefined; });
  return secondarySync;
}

async function readSecondaryWallets() {
  // Signing out or leaving drops these wallets; a read that is still running must not bring them back.
  const wanted = () => mounted && props.canQuickSwitch;
  if (!wanted() || !props.accountSession || !props.accountChain) return;
  const backups = visibleAccountWallets.value.filter((item) => item.scope.WalletID !== props.activeWalletId);
  if (!backups.length) return;
  multiWalletLoading.value = true;
  multiWalletError.value = '';
  try {
    const missingBackups = backups.filter((item) => !secondarySeeds.has(item.scope.WalletID));
    if (missingBackups.length) {
      const decrypted = await decryptCloudWalletSeeds({
        authority: props.accountSession.authority,
        auth: props.accountSession.auth,
        chain: props.accountChain,
        credential: props.accountSession.credential,
        backups: missingBackups,
        excludeWalletId: props.activeWalletId,
      });
      if (!wanted()) {
        zeroSeedMap(decrypted);
        return;
      }
      for (const [id, s] of decrypted.entries()) {
        secondarySeeds.set(id, s);
      }
    }
    const nextBalances = new Map(secondaryBalanceMap.value);
    const nextHistories = new Map(secondaryHistoryMap.value);
    const nextReceive = new Map(secondaryReceiveInfo.value);
    await Promise.all(backups.map(async (item) => {
      const id = item.scope.WalletID;
      const secSeed = secondarySeeds.get(id);
      if (!secSeed) {
        nextBalances.set(id, { spendable: 0n, immature: 0n, loading: false, error: 'Locked' });
        return;
      }
      try {
        let secWallet = secondaryWallets.get(id);
        if (!secWallet) {
          secWallet = await runWithSnapshotRetry(() => openVaseWallet(secSeed));
          if (!wanted()) return;
          secondaryWallets.set(id, secWallet);
        }
        const secTracker = attachImmatureBalanceTracker(secWallet);
        const [{ spendable }, transfers] = await Promise.all([
          runWithSnapshotRetry(() => secWallet.balance()),
          // Keep the payments already on show when they cannot be read again.
          secWallet.getNativeTransfers({ recoverConfirmedSends: true }).catch(() => undefined),
        ]);
        if (!wanted()) return;
        nextBalances.set(id, { spendable, immature: secTracker.getImmatureBalance(), loading: false, error: '' });
        if (transfers) nextHistories.set(id, readActivity(transfers));
        nextReceive.set(id, {
          address: secWallet.localReceiveAddress().raw,
          paymentCode: secWallet.getPaymentCodeAddress().raw,
        });
      } catch (err) {
        nextBalances.set(id, { spendable: 0n, immature: 0n, loading: false, error: err?.message || 'Sync failed' });
      }
    }));
    if (!wanted()) return;
    secondaryBalanceMap.value = nextBalances;
    secondaryHistoryMap.value = nextHistories;
    secondaryReceiveInfo.value = nextReceive;
    updateChronikWatches();
  } catch (err) {
    if (mounted) multiWalletError.value = err?.message || 'Could not load other wallets.';
  } finally {
    if (mounted) multiWalletLoading.value = false;
  }
}

function setMergedView(enabled) {
  multiWalletPrefs.value = saveMultiWalletPrefs(props.checkpoint, {
    ...multiWalletPrefs.value,
    mergedView: Boolean(enabled),
  });
  multiWalletStatus.value = '';
  multiWalletError.value = '';
  if (enabled) {
    void syncSecondaryWallets();
  }
}

const autoLinkedKeys = new Set();

function resolveLinkNetworkName() {
  const id = String(props.activeNetworkId || '').toLowerCase();
  if (id === 'mainnet' || id.includes('mainnet')) return 'mainnet';
  if (id === 'testnet' || id.includes('testnet')) return 'testnet';
  const profileId = String(props.accountChain?.ProfileID || '').toLowerCase();
  if (profileId.includes('mainnet')) return 'mainnet';
  if (profileId.includes('testnet')) return 'testnet';
  return '';
}

function maybeAutoLinkCitizensAddress({ force = false } = {}) {
  if (!props.canQuickSwitch || !props.hasAccountPanel) return;
  const net = resolveLinkNetworkName();
  const addr = String(displayedReceiveAddress.value || '').trim();
  if (!net || !addr) return;
  const key = `${props.accountSession?.auth?.accountId || 'session'}:${net}:${addr.toLowerCase()}`;
  if (!force && autoLinkedKeys.has(key)) return;
  autoLinkedKeys.add(key);
  void autoLinkAccountWalletAddress({ network: net, address: addr, force }).catch(() => {
    autoLinkedKeys.delete(key);
  });
}

function setDefaultReceiveWallet(walletId) {
  multiWalletPrefs.value = saveMultiWalletPrefs(props.checkpoint, {
    ...multiWalletPrefs.value,
    defaultReceiveWalletId: walletId || '',
  });
  multiWalletStatus.value = 'Updated default receive wallet.';
  multiWalletError.value = '';
  if (walletId && walletId !== props.activeWalletId && !secondaryWallets.has(walletId)) {
    void syncSecondaryWallets().then(() => {
      maybeAutoLinkCitizensAddress({ force: true });
    });
  } else {
    maybeAutoLinkCitizensAddress({ force: true });
  }
}

async function openWalletsPage() {
  await show('more-wallets');
  void syncSecondaryWallets();
}

async function consolidateWalletToDefault(sourceWalletId) {
  if (!sourceWalletId || consolidatingWalletId.value || busy.value) return;
  const targetId = effectiveDefaultReceiveWalletId.value;
  if (!targetId || sourceWalletId === targetId) return;
  consolidatingWalletId.value = sourceWalletId;
  multiWalletStatus.value = '';
  multiWalletError.value = '';
  try {
    if (!secondaryWallets.has(sourceWalletId) && sourceWalletId !== props.activeWalletId) {
      await syncSecondaryWallets();
    }
    const sourceWallet = sourceWalletId === props.activeWalletId ? wallet : secondaryWallets.get(sourceWalletId);
    const targetWallet = targetId === props.activeWalletId ? wallet : secondaryWallets.get(targetId);
    const targetAddr = targetWallet?.localReceiveAddress().raw ?? displayedReceiveAddress.value;
    if (!sourceWallet || !targetAddr) {
      throw new Error('Could not resolve source wallet or default receive address.');
    }
    const swept = await sweepWallet(sourceWallet, targetAddr, (soFar) => {
      multiWalletStatus.value = `Swept ${formatXpi(soFar)} to ${activeDefaultReceiveLabel.value}.`;
    });
    if (swept === 0n) throw new Error('No spendable balance large enough to cover the network fee.');
  } catch (err) {
    multiWalletError.value = err?.message || 'Could not sweep wallet.';
  } finally {
    consolidatingWalletId.value = '';
    await Promise.all([sync({ background: true }), syncSecondaryWallets()]);
  }
}

function onWalletMenuDocClick(event) {
  if (!walletMenuOpen.value) return;
  if (walletMenuWrapRef.value && !walletMenuWrapRef.value.contains(event.target)) {
    closeWalletMenu();
  }
}
function onWalletMenuKeydown(event) {
  if (walletMenuOpen.value && event.key === 'Escape') {
    closeWalletMenu();
  }
}
watch(walletMenuOpen, (open) => {
  if (typeof document === 'undefined') return;
  if (open) {
    document.addEventListener('pointerdown', onWalletMenuDocClick);
    document.addEventListener('keydown', onWalletMenuKeydown);
  } else {
    document.removeEventListener('pointerdown', onWalletMenuDocClick);
    document.removeEventListener('keydown', onWalletMenuKeydown);
  }
});
// Mining is built in or not, and a network can turn it off. This component is
// created again when the network changes.
const miningEnabled = typeof __VASE_MINING_ENABLED__ !== 'undefined' && __VASE_MINING_ENABLED__
  && currentNetwork()?.features.mining !== false;
const WalletMining = miningEnabled ? defineAsyncComponent(() => import('./WalletMining.vue')) : null;
const miningVisited = ref(false);
const miningActive = ref(false);
const miningPhase = ref('idle');
const miningHashRate = ref('');
const miningSubtitle = computed(() => {
  if (!miningEnabled) return '';
  if (miningActive.value) return miningPhase.value === 'starting' ? 'Starting…' : 'Running in background';
  return 'Browser pool mining';
});
const isExtensionRuntime = detectExtensionRuntime();
const showExtensionsEntry = shouldShowBrowserExtensions({ isExtension: isExtensionRuntime });
function onMiningStatus(status) {
  const nextActive = Boolean(status?.active);
  if (nextActive !== miningActive.value) emit('mining-active', nextActive);
  miningActive.value = nextActive;
  miningPhase.value = status?.phase ?? 'idle';
  miningHashRate.value = status?.hashRate ?? '';
}
const citizensTestXpiUrl = 'https://lotus.net/citizens/#member-mining-heading';
// Free practice coins exist only on a network whose funds are test funds.
const testFunds = currentNetwork()?.features.testFunds !== false;
const handleApiUrl = import.meta.env.VITE_VASE_HANDLE_API ?? '';
const handleDefaultDomain = import.meta.env.VITE_VASE_HANDLE_DOMAIN ?? '';
const title = ref(null);
const shippingName = ref('');
const shippingEmail = ref('');
const shippingPhone = ref('');
const shippingLine1 = ref('');
const shippingLine2 = ref('');
const shippingCity = ref('');
const shippingRegion = ref('');
const shippingPostalCode = ref('');
const shippingCountry = ref('');
const shippingStatus = ref('');
const shippingError = ref('');
const shippingBusy = ref(false);

async function refreshCustomerProfile() {
  if (!props.checkpoint || !(props.seed instanceof Uint8Array)) return;
  try {
    const profile = await loadCustomerProfile(props.seed, props.checkpoint);
    shippingName.value = profile?.name ?? '';
    shippingEmail.value = profile?.email ?? '';
    shippingPhone.value = profile?.phone ?? '';
    shippingLine1.value = profile?.shippingAddress?.line1 ?? '';
    shippingLine2.value = profile?.shippingAddress?.line2 ?? '';
    shippingCity.value = profile?.shippingAddress?.city ?? '';
    shippingRegion.value = profile?.shippingAddress?.region ?? '';
    shippingPostalCode.value = profile?.shippingAddress?.postalCode ?? '';
    shippingCountry.value = profile?.shippingAddress?.country ?? '';
  } catch {
    shippingError.value = 'Could not unlock saved shipping details.';
  }
}

async function saveShippingProfile() {
  shippingError.value = '';
  shippingStatus.value = '';
  const candidate = {
    name: shippingName.value,
    email: shippingEmail.value,
    phone: shippingPhone.value,
    shippingAddress: {
      line1: shippingLine1.value,
      line2: shippingLine2.value,
      city: shippingCity.value,
      region: shippingRegion.value,
      postalCode: shippingPostalCode.value,
      country: shippingCountry.value,
    },
  };
  const check = validateCustomerInfo(candidate);
  if (!check.valid) {
    shippingError.value = Object.values(check.errors)[0] ?? 'Check your shipping and contact details.';
    return;
  }
  shippingBusy.value = true;
  try {
    await saveCustomerProfile(props.seed, props.checkpoint, check.normalized);
    shippingStatus.value = 'Saved encrypted in this browser vault.';
  } catch (error) {
    shippingError.value = error?.message ?? 'Could not save shipping details.';
  } finally {
    shippingBusy.value = false;
  }
}

function clearShippingProfile() {
  shippingError.value = '';
  shippingStatus.value = '';
  if (props.checkpoint) clearCustomerProfile(props.checkpoint);
  shippingName.value = '';
  shippingEmail.value = '';
  shippingPhone.value = '';
  shippingLine1.value = '';
  shippingLine2.value = '';
  shippingCity.value = '';
  shippingRegion.value = '';
  shippingPostalCode.value = '';
  shippingCountry.value = '';
  shippingStatus.value = 'Cleared local shipping and contact details.';
}

watch(() => props.checkpoint, () => { void refreshCustomerProfile(); }, { immediate: true });
const entry = window.location.hash;
const reportedPaymentId = /^#payments=([0-9a-f]{64})$/i.exec(entry)?.[1].toLowerCase() ?? '';
const screen = ref(
  (props.initialScreen === 'mine' || entry === '#mine') && miningEnabled
    ? 'mine'
    : entry === '#payments' || reportedPaymentId
      ? 'history'
      : 'home',
);
if (screen.value === 'mine') {
  miningVisited.value = true;
}
const balance = ref();
const immatureBalance = ref(0n);
const tipHeight = ref(null);
const miningPayouts = ref([]);
const balanceFresh = ref(false);
const priceReference = ref(null);
const receiveAddress = ref('');
const miningAddress = ref('');
const paymentCodeAddress = ref('');
const receiveMode = ref('payment-code');
const recipient = ref('');
const amount = ref('');
const payment = ref();
const history = ref();
const historyFresh = ref(false);
const activityStatus = trackActivityStatus();
const directionFilter = ref('all');
const paymentId = ref(reportedPaymentId);
const ALL_CONTACTS_SENTINEL = '__all_contacts__';
const contactFilter = ref('');
const contactFilterValue = computed({
  get: () => contactFilter.value || ALL_CONTACTS_SENTINEL,
  set: (value) => {
    contactFilter.value = value === ALL_CONTACTS_SENTINEL ? '' : value;
  },
});
const contactFilterOptions = computed(() => [
  { value: ALL_CONTACTS_SENTINEL, label: 'All contacts' },
  ...savedContacts.value.map((contact) => ({ value: contact.address, label: contact.label })),
]);
const headerNetworkOptions = computed(() => [
  ...props.networkChoices.map((item) => ({
    value: item.id,
    label: item.notice ? `${item.name} · ${item.notice}` : item.name,
  })),
]);
const attachContactOptions = computed(() =>
  savedContacts.value.map((contact) => ({
    value: contact.address,
    label: `${contact.label} (${truncateContactAddress(contact.address, 8, 6)})`,
  })),
);
const hasFilteredPayments = ref(Boolean(reportedPaymentId));
const ledgerSentinelRef = ref(null);
let ledgerObserver;
const receipt = ref();
const receiptIdField = ref(null);
function activeRpcHashOrder() {
  try {
    return (hostedPayments ? verifiedChainProfile().rpc_genesis_byte_order
      : (regtestCapture?.profile.rpc_genesis_byte_order ?? verifiedChainProfile().rpc_genesis_byte_order))
      ?? 'reverse-native';
  } catch {
    return regtestCapture?.profile.rpc_genesis_byte_order ?? 'reverse-native';
  }
}
function displayTxid(txid) {
  if (typeof txid !== 'string' || !/^[0-9a-f]{64}$/i.test(txid)) return txid ?? '';
  return activeRpcHashOrder() === 'reverse-native'
    ? wireTxidToRpcHex(txid)
    : coreHashHex(fromHex(txid.toLowerCase()), activeRpcHashOrder());
}
const receiptDisplayTxid = computed(() => displayTxid(receipt.value?.txid));
const receiptUrl = computed(() => {
  const current = receipt.value;
  if (!current?.txid) return '';
  const confirmed = current.status === 'confirmed'
    || (current.status === 'checking' && (current.record?.state === 'confirmed' || current.record?.txStatus === 'confirmed'));
  return confirmed ? explorerOrigin + '/#/transactions/by-id/' + receiptDisplayTxid.value : '';
});
const copyStatus = ref('');
const contactStatus = ref('');
const savedContacts = ref([]);
const contactsByAddress = ref({});
const contactNickname = ref('');
const handleStatus = ref('');
const verifiedHandle = ref('');
const receiptNickname = ref('');
const showReceiptContactForm = ref(false);
const receiptContactInputRef = ref(null);
const inboxOpen = ref(false);
const inboxLoading = ref(false);
const inboxError = ref('');
const inboxItems = ref([]);
const inboxNeedsAction = computed(() => inboxItems.value.filter(item => item.section === 'needsAction'));
const inboxUpdates = computed(() => inboxItems.value.filter(item => item.section === 'updates'));
const inboxUnreadCount = computed(() => inboxItems.value.filter(item => !item.read).length);
const saveContactPrompt = ref(null);
const saveContactPromptStatus = ref('');
const rainOpen = ref(false);
const passesOpen = ref(false);
const activePassesCount = ref(defaultCouponDropStore.listPasses().length);
let unsubscribeCouponDrops = null;
function refreshPassesCount() {
  activePassesCount.value = defaultCouponDropStore.listPasses().length;
}
const giftOpen = ref(Boolean(props.claimEntry));
const giftMode = ref(props.claimEntry ? 'claim' : 'create');
// The address prefix of the network this page is on.
const addressHrp = paymentChain.address.hrp;
const paymentLinksAvailable = supportsGiftClaim(paymentChain);
const pendingOutgoingGifts = ref(props.checkpoint ? listPendingGifts(props.checkpoint) : []);
const pendingOutgoingGiftCount = computed(() =>
  pendingOutgoingGifts.value.filter((item) => item.status === 'pending').length,
);
const receiptIsGiftLink = computed(() => {
  const txid = receipt.value?.txid;
  if (!txid) return false;
  return pendingOutgoingGifts.value.some((item) => item.txid === txid);
});

function refreshPendingOutgoingGifts() {
  pendingOutgoingGifts.value = props.checkpoint ? listPendingGifts(props.checkpoint) : [];
}

function openPendingGifts() {
  refreshPendingOutgoingGifts();
  giftMode.value = 'pending';
  giftOpen.value = true;
}

const payreqServerOrigin = computed(() => walletOrigin || DEFAULT_PAYREQ_SERVER_ORIGIN);

function getWalletPaymentCodeKeys() {
  if (!(props.seed instanceof Uint8Array) || props.seed.length === 0) return null;
  try {
    return deriveLotusPaymentCodeKeys(props.seed);
  } catch {
    return null;
  }
}

async function refreshInbox({ background = false } = {}) {
  const keys = getWalletPaymentCodeKeys();
  if (!keys || !mounted || inboxLoading.value) return;
  inboxLoading.value = true;
  if (!background) inboxError.value = '';
  try {
    const rawItems = await fetchPayreqInbox({
      serverOrigin: payreqServerOrigin.value,
      keys,
    });
    if (!mounted) return;
    const { items } = await ingestDecryptedInboxItems({
      items: rawItems,
      checkpoint: props.checkpoint,
      addressPrefix: addressHrp,
      onRemoteDelete: item => acknowledgePayreqItem({
        serverOrigin: payreqServerOrigin.value,
        keys,
        id: item.id,
      }),
      onSaveNote: (txid, note) => {
        const saved = savePaymentNote(props.checkpoint, txid, note);
        if (saved && txid) {
          notesByTxid.value = { ...notesByTxid.value, [txid.toLowerCase()]: note };
        }
        return saved;
      },
    });
    if (!mounted) return;
    for (const item of items) {
      if (item.kind === PAYREQ_KIND_GIFT_CLAIMED) {
        const { match, label } = enrichGiftClaimedInboxItem(item, {
          pending: listPendingGifts(props.checkpoint),
          history: history.value,
        });
        if (item.senderVerified && item.recipientPaymentCode) {
          if (match) {
            updatePendingGiftStatus(props.checkpoint, match.id, 'claimed');
            refreshPendingOutgoingGifts();
          }
          saveContact(props.checkpoint, item.recipientPaymentCode, label || 'Claim Link Recipient');
          refreshContacts();
        }
      }
    }
    const existingRead = new Map(inboxItems.value.map(item => [item.id, Boolean(item.read)]));
    inboxItems.value = items.map(item => ({
      ...item,
      read: inboxOpen.value || existingRead.get(item.id) || false,
    }));
  } catch (failure) {
    if (mounted && !background) {
      inboxError.value = failure?.message || 'Could not refresh inbox.';
    }
  } finally {
    if (mounted) inboxLoading.value = false;
  }
}

function openInboxDrawer() {
  inboxOpen.value = true;
  inboxError.value = '';
  if (inboxItems.value.some(item => !item.read)) {
    inboxItems.value = inboxItems.value.map(item => (item.read ? item : { ...item, read: true }));
  }
  void refreshInbox({ background: true });
}

function closeInboxDrawer() {
  inboxOpen.value = false;
}

async function dismissInboxItem(item) {
  inboxItems.value = inboxItems.value.filter(entry => entry.id !== item.id);
  const keys = getWalletPaymentCodeKeys();
  if (!keys) return;
  try {
    await acknowledgePayreqItem({
      serverOrigin: payreqServerOrigin.value,
      keys,
      id: item.id,
    });
  } catch {
    // Local dismissal stays immediate even when offline.
  }
}

async function blockInboxSender(item) {
  const senderCode = (item.senderPaymentCode || item.destination || '').trim().toLowerCase();
  if (!senderCode) return;
  blockSender(props.checkpoint, senderCode);
  const removed = inboxItems.value.filter((entry) => {
    const entrySender = (entry.senderPaymentCode || entry.destination || '').trim().toLowerCase();
    return entrySender === senderCode || entry.id === item.id;
  });
  inboxItems.value = inboxItems.value.filter(entry => !removed.includes(entry));
  const keys = getWalletPaymentCodeKeys();
  if (!keys) return;
  for (const entry of removed) {
    try {
      await acknowledgePayreqItem({
        serverOrigin: payreqServerOrigin.value,
        keys,
        id: entry.id,
      });
    } catch {
      // Silent drop stays active locally even when offline.
    }
  }
}

async function payInboxRequest(item) {
  closeInboxDrawer();
  recipient.value = item.destination || '';
  amount.value = item.amountSats ? formatAtomsInput(item.amountSats) : '';
  paymentNote.value = item.memo || '';
  error.value = '';
  await show('send');
  void dismissInboxItem(item);
}

function openSaveContactPrompt({ address, suggestedName = '', source = 'receipt' }) {
  const normalized = typeof address === 'string' ? address.trim().toLowerCase() : '';
  if (!normalized) return;
  saveContactPromptStatus.value = '';
  saveContactPrompt.value = {
    address: normalized,
    suggestedName: suggestedName.trim(),
    mode: 'new',
    newName: suggestedName.trim(),
    attachTargetAddress: savedContacts.value[0]?.address ?? '',
    source,
  };
}

function closeSaveContactPrompt() {
  saveContactPrompt.value = null;
  saveContactPromptStatus.value = '';
}

function submitSaveContactPrompt() {
  const prompt = saveContactPrompt.value;
  if (!prompt) return;
  if (prompt.mode === 'attach') {
    const target = savedContacts.value.find(c => c.address === prompt.attachTargetAddress);
    if (!target) {
      saveContactPromptStatus.value = 'Choose an existing contact to update.';
      return;
    }
    const updated = updateContact(props.checkpoint, target.address, prompt.address, target.label);
    if (!updated) {
      saveContactPromptStatus.value = 'Could not update that contact.';
      return;
    }
    refreshContacts();
    contactStatus.value = `Updated ${updated.label} with this Payment Code.`;
    saveContactPrompt.value = null;
    saveContactPromptStatus.value = '';
    return;
  }
  const saved = saveContact(props.checkpoint, prompt.address, prompt.newName);
  if (!saved) {
    saveContactPromptStatus.value = 'Enter a nickname to save this contact.';
    return;
  }
  refreshContacts();
  contactStatus.value = `Saved ${saved} to Contacts.`;
  saveContactPrompt.value = null;
  saveContactPromptStatus.value = '';
}

function addInboxSenderToContacts(item) {
  const senderCode = (item.senderPaymentCode || item.destination || '').trim();
  if (!senderCode) return;
  closeInboxDrawer();
  openSaveContactPrompt({
    address: senderCode,
    suggestedName: item.senderName || '',
    source: 'inbox',
  });
}

function isKnownContact(address) {
  const normalized = typeof address === 'string' ? address.trim().toLowerCase() : '';
  return Boolean(normalized && contactsByAddress.value[normalized]);
}
const paymentNote = ref('');
const receiptNote = ref('');
const noteStatus = ref('');
const notesByTxid = ref({});
const unresolved = ref('');
const externalRequest = ref(false);
const paymentIntent = ref(null);
const manualCheckoutReturn = ref(null);
const insufficientBalanceHint = ref(false);
/** What the payment needs, fee included, shown with the insufficient-balance notice. */
const insufficientDetail = ref('');
const amountExceedsBalance = computed(() => exceedsBalance(amount.value, sendableBalance.value, parseLiveAmount));
// A payment link is paid from the open wallet alone, also in the merged view.
const linkExceedsBalance = computed(() => exceedsBalance(amount.value, balance.value, parseLiveAmount));
/** What the user types while its comma or dot can be read in two ways. The field groups it when left. */
const typedAmount = ref(null);
const formattedAmount = computed({
  get: () => shownTypedAmount({ typed: typedAmount.value, amount: amount.value }),
  set: (val) => {
    const edited = editTypedAmount({ typed: typedAmount.value, amount: amount.value }, val);
    typedAmount.value = edited.typed;
    amount.value = edited.amount;
  },
});
watch(insufficientBalanceHint, (shown) => {
  if (!shown) insufficientDetail.value = '';
});
const busy = ref(false);
const syncing = ref(false);
const walletReady = ref(false);
const error = ref('');
const syncError = ref('');
const indexerOffline = computed(() => Boolean(syncError.value) && (
  !walletReady.value ||
  !balanceFresh.value ||
  /could not verify|unavailable|fetch|network|timed out|offline|chronik|indexer/i.test(syncError.value)
));
// What the wallet did, or could not do, about funds that expire. Kept until the next result
// that has something to say, so a line shown after a refresh does not vanish on the next block.
const fundsExpiryNotices = ref([]);
const chainBusy = computed(() => busy.value || syncing.value);
// No balance and nothing in progress: the node has not answered.
const disconnected = computed(() => balance.value === undefined && !chainBusy.value);
// A Rain or a gift being sent, which the parent cannot see otherwise.
const rainWorking = ref(false);
const giftWorking = ref(false);
const childWorking = computed(() => rainWorking.value || giftWorking.value);
watch(childWorking, value => emit('working-change', value));
const BLOCK_SYNC_DEBOUNCE_MS = 1_500;
const BACKGROUND_POLL_MS = 12_000;
let wallet;
let immatureTracker;
let blockSubscription;
let blockSyncTimer;
let backgroundPollTimer;
let syncInFlight = false;
let pendingBlockSync = false;
// Refreshes in a row that ended without one complete view of the chain.
let snapshotMisses = 0;
let cacheIdentity;
let mounted = true;
let didMount = false;
let initialSyncStarted = false;
let paymentRequestConsumed = false;
const activePairEntry = ref(null);

const normalizedRecipient = computed(() => recipient.value.trim().toLowerCase());
const recipientNeedsHandleResolution = computed(() => recipient.value.trim().startsWith('@'));
const reviewContactLabel = computed(() => {
  const address = payment.value?.recipient?.toLowerCase();
  return address ? (contactsByAddress.value[address] ?? '') : '';
});
const receiptContactLabel = computed(() => {
  const address = receipt.value?.payment?.recipient?.toLowerCase();
  return address ? (contactsByAddress.value[address] ?? '') : '';
});
const receiptTimestamp = computed(() => paymentTimestampMs(receipt.value?.record));
const receiptTime = computed(() => formatPaymentTimestamp(receiptTimestamp.value));
const receiptShowFullRecipient = ref(false);
const receiptWasLive = ref(false);
watch(() => receipt.value?.txid, () => {
  receiptShowFullRecipient.value = false;
  receiptWasLive.value = false;
});
const receiptSnowstormProgress = computed(() =>
  getSnowstormProgress(receipt.value, {
    wasLive: receiptWasLive.value,
    snowstormEnabled: snowstormActive(props.activeNetworkId || undefined),
  }),
);
const receiptAutoPoller = createReceiptAutoPoller({
  onTick: async (txid) => {
    if (!wallet || !mounted || screen.value !== 'receipt' || receipt.value?.txid !== txid) return;
    await refreshWatchedReceipt(txid);
  },
  canTick: () =>
    mounted
    && screen.value === 'receipt'
    && !busy.value
    && !syncInFlight
    && !props.externalBusy
    && (typeof document === 'undefined' || !document.hidden),
});
watch(
  [screen, () => receipt.value?.txid, () => receiptSnowstormProgress.value.shouldPoll],
  ([activeScreen, txid, shouldPoll]) => {
    if (activeScreen === 'receipt' && shouldPoll && txid) {
      receiptWasLive.value = true;
      receiptAutoPoller.start(txid);
    } else {
      receiptAutoPoller.stop();
    }
  },
);
const receiptStatusLabel = computed(() => {
  const current = receipt.value;
  if (!current) return '';
  if (current.record?.maturing) {
    return formatMaturingStatus(current.record, tipHeight.value);
  }
  const key = current.status === 'pending' ? (current.record?.txStatus ?? 'pending') : current.status;
  return statusText[key] ?? 'Confirmed';
});
const receiptStatusClass = computed(() => {
  const current = receipt.value;
  if (!current) return '';
  if (current.record?.maturing) return 'receipt-status--maturing';
  return `receipt-status--${current.status}`;
});
const receiptHero = computed(() => {
  const current = receipt.value;
  if (!current) return null;
  if (current.payment) {
    return {
      sign: '\u2212',
      amount: formatGroupedExactXpi(current.payment.amountAtoms),
      tone: 'sent',
    };
  }
  const rec = current.record;
  if (!rec) return null;
  if (rec.purpose === 'coin-renewal') {
    return {
      sign: '\u2212',
      amount: formatGroupedExactXpi(rec.fee ?? 0n),
      tone: 'sent',
    };
  }
  if (rec.direction === 'sent') {
    return {
      sign: '\u2212',
      amount: formatGroupedExactXpi(rec.value),
      tone: 'sent',
    };
  }
  if (rec.direction === 'received') {
    return {
      sign: '+',
      amount: formatGroupedExactXpi(rec.value),
      tone: 'received',
    };
  }
  return null;
});
const receiptFeeAtoms = computed(() => {
  const current = receipt.value;
  if (!current) return null;
  if (current.payment && current.payment.feeAtoms !== undefined && current.payment.feeAtoms !== null) {
    return current.payment.feeAtoms;
  }
  if (current.record?.fee !== undefined && current.record?.fee !== null) {
    return current.record.fee;
  }
  return null;
});
function refreshContacts() {
  savedContacts.value = listContacts(props.checkpoint);
  contactsByAddress.value = getContactsMap(props.checkpoint);
}

function refreshNotes() {
  const notes = {};
  for (const record of mergedHistoryRecords.value ?? []) {
    const note = getPaymentNote(props.checkpoint, record.txid);
    if (note) notes[record.txid] = note;
  }
  notesByTxid.value = notes;
}

function saveReceiptNote() {
  if (!receipt.value?.txid) return;
  const saved = savePaymentNote(props.checkpoint, receipt.value.txid, receiptNote.value);
  receiptNote.value = getPaymentNote(props.checkpoint, receipt.value.txid);
  refreshNotes();
  noteStatus.value = saved ? 'Private note saved in this browser.' : 'Could not save this note in browser storage.';
}

function payAgain(record) {
  if (!record?.recipient) return;
  compose(record.recipient);
  amount.value = formatAtomsInput(record.value);
}

let handleLookupTimer;
let handleLookupController;
let handleLookupGeneration = 0;

function cancelHandleLookup() {
  handleLookupGeneration++;
  clearTimeout(handleLookupTimer);
  handleLookupController?.abort();
  handleLookupController = undefined;
}

function onRecipientInput() {
  cancelHandleLookup();
  verifiedHandle.value = '';
  handleStatus.value = '';
  const value = recipient.value.trim();
  if (!value.startsWith('@') && !value.includes('@')) return;
  const stripped = value.startsWith('@') ? value.slice(1) : value;
  const hasExplicitDomain = stripped.includes('@');
  if (!hasExplicitDomain && !handleApiUrl && !handleDefaultDomain) {
    handleStatus.value = 'Handle lookup is not configured.';
    return;
  }

  let handle;
  try {
    handle = normalizeVaseHandle(value, {
      defaultDomain: handleDefaultDomain,
      apiUrl: handleApiUrl,
    });
  } catch {
    handleStatus.value = 'Enter a valid handle (user@domain.com).';
    return;
  }
  const generation = handleLookupGeneration;
  handleStatus.value = `Looking up ${handle}…`;
  handleLookupTimer = setTimeout(async () => {
    const controller = new AbortController();
    handleLookupController = controller;
    try {
      const result = await resolveVaseHandle(handle, {
        apiUrl: handleApiUrl,
        defaultDomain: handleDefaultDomain,
        chain: paymentChain,
        parseRecipient: raw => wallet?.parseRecipient?.(raw),
        signal: controller.signal,
      });
      if (generation !== handleLookupGeneration || !mounted) return;
      recipient.value = result.address;
      contactNickname.value = getContactLabel(props.checkpoint, result.address);
      verifiedHandle.value = result.handle;
      handleStatus.value = `Verified ${result.handle}`;
    } catch (failure) {
      if (generation !== handleLookupGeneration || failure.name === 'AbortError' || !mounted) return;
      handleStatus.value = failure.message;
    }
  }, 250);
}

const recipientFocused = ref(false);
const sendScannerOpen = ref(false);
const activeSuggestionIndex = ref(0);

function selectContact(contact) {
  cancelHandleLookup();
  handleStatus.value = '';
  verifiedHandle.value = '';
  recipient.value = contact.address;
  contactNickname.value = contact.label;
  recipientFocused.value = false;
  activeSuggestionIndex.value = 0;
  error.value = '';
}

function onRecipientKeydown(event) {
  const list = recipientSuggestions.value;
  if (showRecipientSuggestions.value && list.length) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      activeSuggestionIndex.value = (activeSuggestionIndex.value + 1) % list.length;
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      activeSuggestionIndex.value = (activeSuggestionIndex.value - 1 + list.length) % list.length;
      return;
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      const picked = list[activeSuggestionIndex.value] ?? list[0];
      if (picked) {
        event.preventDefault();
        selectContact(picked);
        return;
      }
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      recipientFocused.value = false;
      return;
    }
  } else if (event.key === 'Enter') {
    event.preventDefault();
  }
}

function saveReceiptContact() {
  const address = receipt.value?.payment?.recipient;
  if (!address) return;
  const saved = saveContact(props.checkpoint, address, receiptNickname.value);
  refreshContacts();
  receiptNickname.value = saved;
  showReceiptContactForm.value = false;
  contactStatus.value = saved ? 'Contact saved in this browser.' : 'Contact removed.';
}

function openReceiptContactForm() {
  receiptNickname.value = receiptContactLabel.value;
  contactStatus.value = '';
  showReceiptContactForm.value = true;
  void nextTick(() => {
    receiptContactInputRef.value?.focus();
  });
}

function clearReceiptContact() {
  const address = receipt.value?.payment?.recipient;
  if (!address) return;
  removeContact(props.checkpoint, address);
  refreshContacts();
  receiptNickname.value = '';
  showReceiptContactForm.value = false;
  contactStatus.value = 'Contact removed.';
}

const screenTitle = computed(() => ({
  receive: 'Receive',
  send: 'Send',
  ...(miningEnabled ? { mine: 'Mine' } : {}),
  contacts: 'Contacts',
  'contact-detail': 'Contact',
  plugins: 'Browser extensions',
  intent: 'Checkout payment',
  review: 'Review payment',
  history: 'Payments',
  more: 'More',
  'more-shipping': 'Shipping & Contact',
  'more-wallets': 'Wallets',
  'more-account': 'Account & Security',
  'more-backup': 'Recovery & Backup',
  'more-pairing': 'Pair / Add Device',
  'more-notifications': 'Notifications',
  'more-install': 'App installation',
  'more-network': 'Network & Server',
  'more-help': 'Help & Community',
  receipt: 'Payment details',
})[screen.value]);
const unifiedServerOrigin = ref(getVaseServerOrigin());
const unifiedServerHost = computed(() => formatVaseServerDisplayHost(unifiedServerOrigin.value));
const pwaInstall = usePwaInstall();
const showAppInstallEntry = computed(() => shouldShowAppInstallation({
  isExtension: isExtensionRuntime,
  canInstall: pwaInstall.canInstall.value,
}));
const backAriaLabel = computed(() => backAriaLabelForScreen(screen.value, {
  hasPaymentIntent: Boolean(paymentIntent.value),
}));
function goBack() {
  if (busy.value || props.externalBusy) return;
  const target = backTargetForScreen(screen.value, {
    hasPaymentIntent: Boolean(paymentIntent.value),
  });
  if (target === 'home') {
    home();
    return;
  }
  void show(target);
}
const pluginPackages = [
  {
    id: 'chromium',
    name: 'Chromium (Chrome, Brave, Edge)',
    href: './downloads/vase-chromium.zip',
    filename: 'vase-chromium.zip',
    steps: [
      'Unzip vase-chromium.zip, open chrome://extensions (or brave://extensions), and turn on Developer mode.',
      'Select Load unpacked and choose the extracted folder to pin Vase to your toolbar. Signed store builds will be distributed via the Chrome Web Store.',
    ],
  },
  {
    id: 'firefox',
    name: 'Firefox',
    href: './downloads/vase-firefox.zip',
    filename: 'vase-firefox.zip',
    steps: [
      'Open about:debugging#/runtime/this-firefox in Firefox.',
      'Select Load Temporary Add-on… and pick vase-firefox.zip (or the manifest.json inside it). Signed release builds will be distributed as AMO-signed .xpi packages.',
    ],
  },
  {
    id: 'safari',
    name: 'Safari (macOS)',
    href: './downloads/vase-safari.zip',
    filename: 'vase-safari.zip',
    steps: [
      'Unzip vase-safari.zip. In Safari 17+, enable the Develop menu (Settings → Advanced → Show features for web developers), then choose Develop → Add Temporary Extension… and select the extracted folder.',
      'Turn on Vase in Safari Settings → Extensions. Signed release builds will be distributed via the Apple App Store and notarized macOS .dmg.',
    ],
  },
];
const normalizedPaymentId = computed(() => paymentId.value.trim().toLowerCase());
const visiblePayments = computed(() => {
  const source = mergedHistoryRecords.value;
  if (!source) return undefined;
  const query = normalizedPaymentId.value;
  return source.filter((record) => {
    if (directionFilter.value === 'sent' && record.direction !== 'sent') return false;
    if (directionFilter.value === 'received' && record.direction !== 'received') return false;
    if (contactFilter.value && record.recipient?.toLowerCase() !== contactFilter.value) return false;
    if (!query) return true;
    if (record.txid.toLowerCase().includes(query) || displayTxid(record.txid).includes(query)) return true;
    if (record.recipient?.toLowerCase().includes(query)) return true;
    const contact = record.recipient ? contactsByAddress.value[record.recipient.toLowerCase()] : '';
    if (contact && contact.toLowerCase().includes(query)) return true;
    const note = notesByTxid.value[record.txid];
    if (note && note.toLowerCase().includes(query)) return true;
    return false;
  });
});
const historyLimit = ref(HISTORY_PAGE_SIZE);
const paginatedPayments = computed(() => paginatePayments(visiblePayments.value, historyLimit.value));
watch([paymentId, contactFilter, directionFilter], () => {
  historyLimit.value = HISTORY_PAGE_SIZE;
});
function showMorePayments() {
  if (!paginatedPayments.value.hasMore) return;
  historyLimit.value = nextHistoryLimit(historyLimit.value);
}
function disconnectLedgerObserver() {
  ledgerObserver?.disconnect();
  ledgerObserver = undefined;
}
watch([ledgerSentinelRef, () => paginatedPayments.value.hasMore], ([el, hasMore]) => {
  disconnectLedgerObserver();
  if (!el || !hasMore || typeof IntersectionObserver === 'undefined') return;
  ledgerObserver = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        showMorePayments();
      }
    },
    { rootMargin: '240px 0px' },
  );
  ledgerObserver.observe(el);
});
const historyStatus = computed(() => {
  if (!history.value && !syncing.value) return 'Payment history is unavailable. Try refreshing.';
  return '';
});
const statusText = {
  pending: 'Sent · Waiting for confirmation',
  unconfirmed: 'Unconfirmed',
  frozen: 'Frozen',
  confirmed: 'Confirmed',
  unknown: 'Sending to network… (outcome unverified)',
  unavailable: 'Payment unavailable',
  checking: 'Checking payment…',
};

async function show(next) {
  if (props.externalBusy) return;
  const target = next === 'settings' ? 'more' : next;
  if (['more', 'more-account', 'more-backup'].includes(screen.value)) emit('leave-settings');
  error.value = '';
  copyStatus.value = '';
  contactStatus.value = '';
  if (target === 'history') historyLimit.value = HISTORY_PAGE_SIZE;
  if (target !== 'send') sendScannerOpen.value = false;
  if (target === 'mine') {
    if (!miningEnabled) return;
    miningVisited.value = true;
  }
  screen.value = target;
  await nextTick();
  title.value?.focus();
}

/** What a payment that the balance cannot cover needs: the amount, the network fee, and the balance. */
function shortfallMessage(failure) {
  return `This payment needs ${formatXpi(failure.amount + failure.fee)}: ${formatXpi(failure.amount)} plus a network fee of ${formatXpi(failure.fee)}. You have ${formatXpi(failure.available)} to spend.`;
}

function failureMessage(failure) {
  if (failure instanceof LotusInsufficientFundsError) return `Not enough balance. ${shortfallMessage(failure)}`;
  return failure.message;
}

async function update(action) {
  if (chainBusy.value || props.externalBusy || !mounted) return;
  busy.value = true;
  error.value = '';
  emit('busy-change', true);
  try {
    await action();
  } catch (failure) {
    if (mounted) {
      error.value = failureMessage(failure);
    }
  } finally {
    busy.value = false;
    if (mounted) emit('busy-change', false);
  }
}

function scheduleBlockSync() {
  if (!mounted || !walletReady.value) return;
  if (syncInFlight || busy.value || props.externalBusy) {
    pendingBlockSync = true;
    return;
  }
  if (blockSyncTimer !== undefined) return;
  blockSyncTimer = setTimeout(() => {
    blockSyncTimer = undefined;
    if (!mounted) return;
    if (syncInFlight || busy.value || props.externalBusy) {
      pendingBlockSync = true;
      return;
    }
    pendingBlockSync = false;
    void sync({ background: true });
  }, BLOCK_SYNC_DEBOUNCE_MS);
}

function updateChronikWatches() {
  if (!blockSubscription || !wallet) return;
  const { branchRoots, txids } = wallet.chronikWatchTargets();
  const shown = screen.value === 'receipt' && /^[0-9a-f]{64}$/.test(receipt.value?.txid ?? '')
    ? receipt.value.txid : undefined;
  for (const other of secondaryWallets.values()) {
    const targets = other.chronikWatchTargets();
    branchRoots.push(...targets.branchRoots);
    txids.push(...targets.txids);
  }
  if (shown) txids.push(shown);
  blockSubscription.setWatches({ branchRoots, txids: [...new Set(txids)] });
}

function applyWatchedPaymentStatus(txid, status) {
  if (!mounted) return;
  activityStatus.record(txid, status);
  const mark = records => (records?.some(record => record.txid === txid)
    ? records.map(record => (record.txid === txid ? withActivityStatus(record, status) : record))
    : records);
  history.value = mark(history.value);
  secondaryHistoryMap.value = new Map([...secondaryHistoryMap.value].map(([id, records]) => [id, mark(records)]));
  const record = paymentRecord(txid);
  if (receipt.value?.txid === txid) {
    receipt.value = {
      ...receipt.value,
      status,
      ...(record && { record }),
    };
  }
  if (unresolved.value === txid) unresolved.value = '';
}

watch([screen, () => receipt.value?.txid], updateChronikWatches);
watch([busy, () => props.externalBusy], ([busyNow, externallyBusy]) => {
  if (!busyNow && !externallyBusy && pendingBlockSync) scheduleBlockSync();
});

function startBlockSubscription() {
  if (!mounted) return;
  if (!blockSubscription && walletOrigin) {
    try {
      blockSubscription = subscribeChronikBlocks({
        origin: walletOrigin,
        endpoint: networkEndpoint('chronik'),
        coreHashOrder: activeRpcHashOrder(),
        onBlock: scheduleBlockSync,
        onTransaction: scheduleBlockSync,
        onTransactionStatus: applyWatchedPaymentStatus,
        onConnect: scheduleBlockSync,
        onReconnect: scheduleBlockSync,
      });
      updateChronikWatches();
    } catch {
      // Fail gracefully when WebSocket push is unavailable; periodic poll + manual refresh still work.
    }
  }
}

// Runs from the first refresh, not from the first success: a wallet the node refused to open
// is tried again by itself.
function startBackgroundPoll() {
  if (backgroundPollTimer === undefined && typeof setInterval === 'function') {
    backgroundPollTimer = setInterval(() => {
      if (!mounted || syncInFlight || busy.value || props.externalBusy) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      void sync({ background: true });
    }, BACKGROUND_POLL_MS);
  }
}

function stopBlockSubscription() {
  if (blockSyncTimer !== undefined) {
    clearTimeout(blockSyncTimer);
    blockSyncTimer = undefined;
  }
  if (backgroundPollTimer !== undefined) {
    clearInterval(backgroundPollTimer);
    backgroundPollTimer = undefined;
  }
  pendingBlockSync = false;
  blockSubscription?.close();
  blockSubscription = undefined;
}

watch(displayedSpendableBalance, (next, prev) => {
  if (typeof next === 'bigint' && (typeof prev !== 'bigint' || next > prev)) {
    insufficientBalanceHint.value = false;
  }
});

async function sync({ background = false } = {}) {
  if (syncInFlight || busy.value || props.externalBusy || !mounted) return;
  initialSyncStarted = true;
  syncInFlight = true;
  startBackgroundPoll();
  const foreground = !background || !balanceFresh.value;
  if (foreground) syncing.value = true;
  if (!background) {
    error.value = '';
    syncError.value = '';
  }
  let refreshed = false;
  try {
    const client = wallet ?? await runWithSnapshotRetry(() => openVaseWallet(props.seed, identity => {
      if (!mounted) return;
      if (identity.checkpoint !== props.checkpoint) throw new Error('Reopen Vase on the verified network.');
      cacheIdentity = identity;
      const snap = cachedBalanceSnapshot(identity);
      if (snap) {
        balance.value = snap.spendable;
        immatureBalance.value = snap.immature;
        if (snap.tipHeight !== null) tipHeight.value = snap.tipHeight;
      } else {
        // Nothing is stored for this wallet; the amounts on show may be another wallet's.
        balance.value = cachedBalance(identity);
        immatureBalance.value = 0n;
      }
    }));
    if (!mounted) return;
    wallet = client;
    immatureTracker = attachImmatureBalanceTracker(client);
    miningAddress.value = wallet.localReceiveAddress().raw;
    walletReady.value = true;
    startBlockSubscription();
    const codeAddress = typeof client.getPaymentCodeAddress === 'function'
      ? client.getPaymentCodeAddress() : undefined;
    paymentCodeAddress.value = typeof codeAddress === 'string' ? codeAddress : codeAddress?.raw ?? '';
    const otherWallets = secondaryWalletsNeeded() ? syncSecondaryWallets() : undefined;
    await runWithSnapshotRetry(async () => {
      const nextBalance = await client.balance();
      if (!mounted) return;
      balance.value = nextBalance.spendable;
      immatureBalance.value = immatureTracker ? immatureTracker.getImmatureBalance() : 0n;
      tipHeight.value = immatureTracker ? immatureTracker.getTipHeight() : null;
      miningPayouts.value = immatureTracker ? immatureTracker.getCoinbasePayouts() : [];
      balanceFresh.value = true;
      if (cacheIdentity) {
        cacheConfirmedCoins(cacheIdentity, client.coins(), nextBalance.confirmed);
        cacheBalanceSnapshot(cacheIdentity, {
          spendable: nextBalance.spendable,
          immature: immatureBalance.value,
          tipHeight: tipHeight.value,
        });
      }
    });
    await otherWallets;
    if (!mounted) return;
    await runWithSnapshotRetry(async () => {
      await updateHistory();
      if (screen.value === 'receipt' && receipt.value?.txid) {
        await refreshWatchedReceipt(receipt.value.txid);
      }
    });
    if (!mounted) return;
    await refreshExpiringFunds(client);
    if (!mounted) return;
    refreshed = true;
    snapshotMisses = 0;
    syncError.value = '';
    if (hostedPayments) void refreshInbox({ background: true });
  } catch (failure) {
    if (mounted) {
      if (isTransientSnapshotError(failure)) {
        // A block that arrives mid-scan is routine: catch up quietly. When the next refresh
        // cannot finish either, or the wallet never opened, the amounts on show are old: say so.
        snapshotMisses += 1;
        if (!walletReady.value || snapshotMisses > 1) {
          syncError.value = 'The Lotus indexer is busy. Your balance may be out of date.';
        }
        if (walletReady.value) scheduleBlockSync();
      } else {
        syncError.value = failure.message;
      }
    }
  } finally {
    syncInFlight = false;
    if (foreground) syncing.value = false;
    if (pendingBlockSync && mounted && walletReady.value) {
      scheduleBlockSync();
    }
  }
  if (refreshed && !paymentRequestConsumed && props.paymentRequest) {
    await update(() => applyPaymentRequest(props.paymentRequest));
  }
}

/**
 * Refresh funds that are getting close to their expiry date. The wallet holds its keys only
 * while it is open and unlocked, so this runs after every successful sync. Nothing here is the
 * person's to decide or confirm; they are told what happened.
 */
async function refreshExpiringFunds(client) {
  if (typeof client.renewCoins !== 'function' || unresolved.value) return;
  let outcome;
  try {
    outcome = await client.renewCoins();
  } catch {
    // A refresh that could not be sent is tried again after the next block.
    return;
  }
  if (!mounted) return;
  rememberExpiry(outcome);
  const notices = expiryNotices(outcome);
  if (notices.length > 0) fundsExpiryNotices.value = notices;
  if (outcome.renewed.length > 0) {
    try {
      balance.value = (await client.balance()).spendable;
      await updateHistory();
    } catch {
      // The next sync shows the refreshed funds.
    }
  }
}

function consumePaymentRequest() {
  if (paymentRequestConsumed || !props.paymentRequest) return;
  paymentRequestConsumed = true;
  if (typeof window !== 'undefined') {
    clearConsumedPaymentLocation(window.location, window.history);
  }
  emit('consume-payment-request');
}

function isRecipientOnlyPaymentRequest(request) {
  if (!request || request.source === 'intent') return false;
  const rawAmount = typeof request.amount === 'string' ? request.amount.trim() : '';
  return !rawAmount;
}

function applyRecipientOnlyPaymentRequest(request) {
  if (!isRecipientOnlyPaymentRequest(request) || paymentRequestConsumed) return false;
  consumePaymentRequest();
  let validRecipient;
  try {
    validRecipient = checkRecipient(request.recipient ?? '');
  } catch (failure) {
    error.value = failure.message;
    return true;
  }
  recipient.value = validRecipient;
  contactNickname.value = getContactLabel(props.checkpoint, validRecipient);
  if (request.memo && !paymentNote.value.trim()) {
    paymentNote.value = request.memo;
  }
  externalRequest.value = true;
  insufficientBalanceHint.value = false;
  payment.value = undefined;
  amount.value = '';
  if (displayedSpendableBalance.value === 0n) insufficientBalanceHint.value = true;
  screen.value = 'send';
  return true;
}

async function applyPaymentRequest(request) {
  if (unresolved.value) return;
  consumePaymentRequest();
  if (request.source === 'intent' || (request.source === 'universal-link' && request.amount)) {
    paymentIntent.value = request;
    if (request.memo && !paymentNote.value.trim()) {
      paymentNote.value = request.memo;
    }
    await preparePaymentIntent();
    return;
  }
  let validRecipient;
  try {
    validRecipient = checkRecipient(request.recipient ?? '');
  } catch (failure) {
    error.value = failure.message;
    return;
  }
  recipient.value = validRecipient;
  contactNickname.value = getContactLabel(props.checkpoint, validRecipient);
  externalRequest.value = true;
  insufficientBalanceHint.value = false;
  payment.value = undefined;

  const rawAmount = typeof request.amount === 'string' ? request.amount.trim() : '';
  if (!rawAmount) {
    amount.value = '';
    if (displayedSpendableBalance.value === 0n) insufficientBalanceHint.value = true;
    await show('send');
    return;
  }

  let amountAtoms;
  try {
    amountAtoms = parseLiveAmount(rawAmount);
  } catch (failure) {
    amount.value = '';
    await show('send');
    error.value = failure.message;
    return;
  }

  amount.value = formatAtomsInput(amountAtoms);
  if (balance.value === undefined) {
    await show('send');
    return;
  }
  await secondarySync;
  if (displayedSpendableBalance.value === 0n || displayedSpendableBalance.value < amountAtoms) {
    insufficientBalanceHint.value = true;
    await show('send');
    return;
  }

  try {
    const fee = await quoteLiveSendFee(validRecipient, amountAtoms);
    if (!mounted) return;
    payment.value = paymentDetails(validRecipient, amountAtoms, fee);
    await show('review');
  } catch (failure) {
    if (!mounted) return;
    await show('send');
    if (failure instanceof LotusInsufficientFundsError) {
      insufficientBalanceHint.value = true;
      insufficientDetail.value = shortfallMessage(failure);
    } else if (/insufficient/i.test(failure.message)) {
      insufficientBalanceHint.value = true;
    } else {
      error.value = failure.message;
    }
  }
}

async function preparePaymentIntent() {
  if (!paymentIntent.value) return;
  const { recipient: address, amount, chainId } = paymentIntent.value;
  await show('intent');
  if (chainId && wallet?.identity?.chainId && chainId !== wallet.identity.chainId) {
    throw new Error(
      `This payment link targets a different Lotus network (${chainId}); active wallet network is ${wallet.identity.chainId}.`,
    );
  }
  const destination = checkRecipient(address);
  const amountAtoms = checkIntentAmount(amount);
  const fee = await runWithSnapshotRetry(() =>
    quoteLiveSendFee(destination, amountAtoms),
  );
  if (!mounted) return;
  payment.value = paymentDetails(destination, amountAtoms, fee);
  await show('review');
}

function checkIntentAmount(raw) {
  const atoms = parseLiveAmount(raw);
  if (atoms <= 0n) throw new Error('Enter a payment amount greater than zero.');
  return atoms;
}

async function updateHistory() {
  await activityStatus.read(async updates => {
    const transfers = await wallet.getNativeTransfers({ recoverConfirmedSends: true });
    if (!mounted) return;
    const activity = readActivity(transfers);
    let unknownPayment = '';
    for (const record of withOtherWallets(activity)) {
      if (record.direction === 'sent' && record.state === 'pending' && record.txStatus === undefined
          && !updates.has(record.txid) && await checkStatus(record.txid) === 'unknown'
          && !updates.has(record.txid)) {
        unknownPayment = record.txid;
        break;
      }
      if (!mounted) return;
    }
    if (!mounted) return;
    history.value = activity.map(record => withActivityStatus(record, updates.get(record.txid)));
    updateChronikWatches();
    refreshNotes();
    unresolved.value = unknownPayment;
    historyFresh.value = true;
  });
}

function checkStatus(txid) {
  return wallet.getNativeTransactionStatus({ txHash: txid });
}

function checkRecipient(raw) {
  if (wallet && typeof wallet.parseRecipient === 'function') {
    const parsed = wallet.parseRecipient(raw);
    if (!parsed?.raw) throw new Error('Enter a valid Lotus address for this network.');
    return parsed.raw;
  }
  return parseLiveRecipient(raw, paymentChain);
}

function decodeScannedPayment(raw) {
  const trimmed = String(raw ?? '').trim();
  if (/^https?:\/\//i.test(trimmed)) {
    const intent = parseUniversalLink(trimmed);
    if (intent.kind === 'send') {
      return {
        recipient: checkRecipient(intent.recipient),
        amount: intent.amount ? formatAtomsInput(checkIntentAmount(intent.amount)) : '',
      };
    }
  }
  const request = parseLotusPaymentUri(trimmed);
  if (!request) return { recipient: checkRecipient(trimmed), amount: '' };
  return {
    recipient: checkRecipient(request.recipient),
    amount: request.amount ? formatAtomsInput(checkIntentAmount(request.amount)) : '',
  };
}

const PAYMENT_LINK_RE = /^(?:lotus:|https:\/\/(?:xpi\.cash\/s|wallet\.lotus\.net\/send)\b)/i;

function applyPastedRecipientText(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return false;
  cancelHandleLookup();
  handleStatus.value = '';
  verifiedHandle.value = '';
  if (PAYMENT_LINK_RE.test(trimmed)) {
    try {
      const request = decodeScannedPayment(trimmed);
      recipient.value = request.recipient;
      amount.value = request.amount;
      contactNickname.value = getContactLabel(props.checkpoint, request.recipient);
      externalRequest.value = Boolean(request.amount);
      insufficientBalanceHint.value = false;
      error.value = '';
      recipientFocused.value = false;
    } catch (failure) {
      recipient.value = amount.value = contactNickname.value = '';
      insufficientBalanceHint.value = false;
      error.value = failure.message;
    }
    return true;
  }
  const normalized = trimmed.replace(/\s+/g, ' ');
  recipient.value = normalized;
  recipientFocused.value = false;
  onRecipientInput();
  error.value = '';
  return true;
}

function pastePaymentUri(event) {
  const raw = event.clipboardData?.getData('text/plain') ?? '';
  const trimmed = raw.trim();
  if (!trimmed) return;
  if (PAYMENT_LINK_RE.test(trimmed)) {
    event.preventDefault();
    applyPastedRecipientText(trimmed);
    return;
  }
  const el = event.target;
  const replacingAll = !recipient.value.trim() || (
    el && typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number'
    && el.selectionStart === 0 && el.selectionEnd === el.value.length
  );
  if (replacingAll && raw !== trimmed) {
    event.preventDefault();
    applyPastedRecipientText(trimmed);
  }
}

async function pasteRecipientFromClipboard() {
  if (busy.value) return;
  try {
    if (!navigator.clipboard?.readText) {
      document.getElementById('live-recipient')?.focus();
      return;
    }
    const raw = await navigator.clipboard.readText();
    if (!applyPastedRecipientText(raw)) {
      document.getElementById('live-recipient')?.focus();
    }
  } catch {
    document.getElementById('live-recipient')?.focus();
  }
}

function focusAmountInput() {
  const el = document.getElementById('live-amount');
  if (!el) return;
  el.focus();
  el.select?.();
}

function pasteAmountInput(event) {
  const raw = event.clipboardData?.getData('text/plain') ?? '';
  const trimmed = raw.trim();
  if (!trimmed) return;
  if (PAYMENT_LINK_RE.test(trimmed)) {
    event.preventDefault();
    applyPastedRecipientText(trimmed);
    return;
  }
  const parsed = parsePastedAmount(trimmed);
  if (parsed) {
    event.preventDefault();
    amount.value = parsed;
    insufficientBalanceHint.value = false;
  }
}

async function receive() {
  if (!walletReady.value || busy.value) return;
  // Reuse the locally derived address while the coin and history reads run.
  consumePaymentRequest();
  receiveAddress.value = wallet.localReceiveAddress().raw;
  receiveMode.value = paymentCodeAddress.value ? 'payment-code' : 'address';
  await show('receive');
}

function selectReceiveMode(mode) {
  if (!wallet) return;
  receiveMode.value = mode;
  if (mode === 'address' || mode === 'standard') receiveAddress.value = wallet.localReceiveAddress().raw;
}

function compose(address = '') {
  if (!walletReady.value || busy.value || unresolved.value) return;
  consumePaymentRequest();
  recipient.value = address;
  cancelHandleLookup();
  handleStatus.value = '';
  verifiedHandle.value = '';
  contactNickname.value = address ? getContactLabel(props.checkpoint, address) : '';
  amount.value = '';
  paymentNote.value = '';
  noteStatus.value = '';
  payment.value = undefined;
  externalRequest.value = false;
  insufficientBalanceHint.value = false;
  void show('send');
}

function composeScanned(request) {
  if (!wallet || busy.value || unresolved.value) return;
  sendScannerOpen.value = false;
  compose(request.recipient);
  amount.value = request.amount;
  externalRequest.value = Boolean(request.amount);
}

function handleScannedIntent(intent) {
  if (!intent || busy.value || unresolved.value) return;
  if (intent.kind === 'connect' || intent.kind === 'auth') {
    sendScannerOpen.value = false;
    emit('connect-intent', intent);
  }
}

function cancelPaymentIntent() {
  if (busy.value) return;
  const intent = paymentIntent.value;
  const allowLoopback =
    typeof location !== 'undefined' &&
    (location.hostname === 'localhost' || location.hostname === '127.0.0.1');
  const cancelRedirect = intent
    ? buildPaymentCallbackRedirectUrl(
        intent,
        { status: 'error', error: 'user_rejected' },
        { allowLoopback },
      )
    : null;
  home();
  if (cancelRedirect) {
    try {
      location.assign(cancelRedirect);
    } catch { /* stay in wallet */ }
  }
}

function home() {
  if (busy.value) return;
  recipient.value = '';
  contactNickname.value = '';
  amount.value = '';
  payment.value = undefined;
  receiveAddress.value = '';
  receiveMode.value = 'payment-code';
  externalRequest.value = false;
  paymentIntent.value = null;
  manualCheckoutReturn.value = null;
  insufficientBalanceHint.value = false;
  void show('home');
}

async function fillMaxAmount() {
  if (!wallet || chainBusy.value || !balanceFresh.value || !displayedSpendableBalance.value) return;
  error.value = '';
  insufficientBalanceHint.value = false;
  let max;
  try {
    // Priced at the network's current fee: the most that can be sent once the fee is paid.
    max = await planMaxLiveSend();
  } catch (failure) {
    if (mounted) error.value = failureMessage(failure);
    return;
  }
  if (!mounted) return;
  if (!max) {
    error.value = 'Balance is too small to cover the network fee.';
    return;
  }
  amount.value = formatAtomsInput(max.value);
}

async function planMaxLiveSend() {
  if (effectiveMergedView.value) await secondarySync;
  const wallets = payingWallets();
  return wallets.length > 1 ? LotusWallet.planMaxMultiSeed(wallets) : wallet.planMaxSend();
}

let sendableRead = 0;
watch(
  () => [effectiveMergedView.value && screen.value === 'send', displayedSpendableBalance.value],
  async ([composing]) => {
    const read = ++sendableRead;
    if (!composing) {
      mergedSendable.value = undefined;
      return;
    }
    // Without a quote the combined balance stays on show; the review step still checks the payment.
    const sendable = await runWithSnapshotRetry(planMaxLiveSend).then(max => max?.value ?? 0n, () => undefined);
    if (mounted && read === sendableRead) mergedSendable.value = sendable;
  },
);

async function quoteLiveSendFee(address, amountAtoms) {
  if (effectiveMergedView.value) await secondarySync;
  const wallets = payingWallets();
  const request = requestFor({ recipient: address, amountAtoms });
  return wallets.length > 1
    ? (await LotusWallet.quoteMultiSeed(wallets, getDefaultReceiveLotusWallet(), request)).fee
    : wallet.estimateFee(request);
}

function requestFor({ recipient: address, amountAtoms }) {
  return { recipient: { raw: address }, value: amountAtoms };
}

async function review() {
  await update(async () => {
    if (unresolved.value) throw new Error('Check the previous payment before starting another.');
    const address = checkRecipient(recipient.value);
    const amountAtoms = parseLiveAmount(amount.value);
    const fee = await runWithSnapshotRetry(() =>
      quoteLiveSendFee(address, amountAtoms),
    );
    if (!mounted) return;
    if (contactNickname.value.trim()) {
      contactNickname.value = saveContact(props.checkpoint, address, contactNickname.value);
      refreshContacts();
    }
    payment.value = paymentDetails(address, amountAtoms, fee);
    await show('review');
  });
}

async function readReceipt(txid) {
  await runWithSnapshotRetry(async () => {
    await updateHistory();
    await refreshWatchedReceipt(txid);
  });
}

async function refreshWatchedReceipt(txid) {
  await activityStatus.read(async updates => {
    const indexedStatus = await wallet.readWatchedTransactionStatus(txid);
    if (!mounted || screen.value !== 'receipt' || receipt.value?.txid !== txid) return;
    const record = paymentRecord(txid);
    const status = updates.get(txid) ?? indexedStatus;
    const currentStatus = status === 'unknown' && !record ? 'unavailable' : status;
    receipt.value = { ...receipt.value, txid, status: currentStatus, record };
    if (record) {
      const details = record.direction === 'sent' && !record.purpose ? receiptDetails(record) : undefined;
      receipt.value = { ...receipt.value, record, payment: details };
      if (details?.recipient && !receiptNickname.value) {
        receiptNickname.value = getContactLabel(props.checkpoint, details.recipient);
      }
    }
  });
}

async function openReceipt(txid) {
  if (busy.value) return;
  const record = paymentRecord(txid);
  const details = record?.direction === 'sent' && !record.purpose ? receiptDetails(record) : undefined;
  receipt.value = { txid, status: 'checking', record, payment: details };
  receiptNote.value = getPaymentNote(props.checkpoint, txid);
  noteStatus.value = '';
  receiptNickname.value = details?.recipient ? getContactLabel(props.checkpoint, details.recipient) : '';
  showReceiptContactForm.value = false;
  await show('receipt');
  if (syncing.value) return;
  await update(() => readReceipt(txid));
}

async function hasOfflineReceiptShell() {
  if (!navigator.serviceWorker) return false;
  try {
    const walletEntry = new URL('/', location.origin).href;
    const registration = await navigator.serviceWorker.getRegistration(walletEntry);
    if (registration?.active?.state !== 'activated') return false;
    const module = document.querySelector('script[type="module"][src]');
    if (!module) return false;
    const cacheOptions = { ignoreVary: true };
    const shell = await caches.match(walletEntry, cacheOptions);
    return Boolean(shell && (await shell.text()).includes(new URL(module.src).pathname)
      && await caches.match(module.src, cacheOptions));
  } catch {
    return false;
  }
}

async function send(event) {
  if (paymentIntent.value && !event?.isTrusted) return;
  await update(async () => {
    if (screen.value !== 'review' || !payment.value || unresolved.value) return;
    const client = wallet;
    const quoted = payment.value;
    const sentNote = paymentNote.value.trim();
    const activeIntent = paymentIntent.value;
    const returnTo = activeIntent?.returnTo;
    const balanceWasFresh = balanceFresh.value;
    let signedId;
    // The network turned the payment down, so nothing left this wallet: take back the receipt
    // shown while it was being sent and return to the review screen.
    const backToReview = async (feeAtoms) => {
      if (signedId) {
        if (sentNote) {
          savePaymentNote(props.checkpoint, signedId, '');
          paymentNote.value = sentNote;
        }
        unresolved.value = '';
        receipt.value = undefined;
        balanceFresh.value = balanceWasFresh;
        paymentIntent.value = activeIntent;
      }
      payment.value = paymentDetails(quoted.recipient, quoted.amountAtoms, feeAtoms);
      await show('review');
    };
    try {
      const sendArgs = {
        ...requestFor(quoted),
        expectedFee: quoted.feeAtoms,
        onSigned: async ({ txHash }) => {
          signedId = txHash;
          if (sentNote && !savePaymentNote(props.checkpoint, txHash, sentNote)) {
            noteStatus.value = 'Payment sent, but the private note could not be saved in browser storage.';
          }
          paymentNote.value = '';
          if (!mounted) return;
          balanceFresh.value = false;
          unresolved.value = txHash;
          receipt.value = { txid: txHash, status: 'unknown' };
          payment.value = undefined;
          paymentIntent.value = null;
          await show('receipt');
        },
      };
      if (effectiveMergedView.value) await secondarySync;
      const wallets = payingWallets();
      let result;
      if (wallets.length > 1) {
        try {
          result = await LotusWallet.sendMultiSeed(wallets, getDefaultReceiveLotusWallet(), sendArgs);
        } finally {
          await syncSecondaryWallets();
          // This wallet's own balance follows as soon as the payment is done.
          pendingBlockSync = true;
        }
      } else {
        result = await client.sendNative(sendArgs);
      }
      if (!mounted) return;
      if (isPaymentCodeAddress(quoted.recipient)) {
        const keys = getWalletPaymentCodeKeys();
        if (keys) {
          void sendPaymentReceipt({
            serverOrigin: payreqServerOrigin.value,
            recipientPaymentCode: quoted.recipient,
            amountSats: quoted.amountAtoms,
            txid: result.txHash,
            note: sentNote,
            senderName: shippingName.value.trim(),
            senderPaymentCode: paymentCodeAddress.value,
            senderSecretKey: keys.scanSecret,
            contactToken: getContactAllowlistToken(props.checkpoint, quoted.recipient),
          }).catch(() => {});
        }
        if (!isKnownContact(quoted.recipient)) {
          openSaveContactPrompt({
            address: quoted.recipient,
            suggestedName: contactNickname.value.trim(),
            source: 'receipt',
          });
        }
      }
      const allowLoopback =
        typeof location !== 'undefined' &&
        (location.hostname === 'localhost' || location.hostname === '127.0.0.1');
      const submittedTxid = displayTxid(result.txHash);
      const callbackRedirect = activeIntent
        ? buildPaymentCallbackRedirectUrl(
            activeIntent,
            { status: 'ok', txid: submittedTxid },
            { allowLoopback },
          )
        : null;
      const returnHref = returnTo?.href ?? callbackRedirect;
      if (returnHref) {
        receipt.value = { txid: result.txHash, status: 'pending', payment: quoted };
        // The checkout capability stays in memory. Keep only the acknowledged public
        // transaction ID available to the wallet shell when Back opens it offline.
        if (rememberSubmittedReceipt(submittedTxid) && await hasOfflineReceiptShell()) {
          if (!mounted) return;
          try {
            window.history.replaceState(null, '', `/#payments=${submittedTxid}`);
          } catch { /* The local receipt remains available. */ }
        }
        if (!mounted) return;
        try {
          location.assign(returnHref);
          return;
        } catch {
          manualCheckoutReturn.value = returnHref;
          return;
        }
      }
      await readReceipt(result.txHash);
    } catch (failure) {
      if (!signedId && mounted && failure instanceof LotusSnapshotExpired) {
        payment.value = undefined;
        await show(paymentIntent.value ? 'intent' : 'send');
        throw new Error('The network changed. Your payment wasn’t sent. Review it again to continue.', { cause: failure });
      }
      if (mounted && failure instanceof LotusFeeChangedError) {
        await backToReview(failure.actualFee);
        throw new Error(failure.refused
          ? 'The network fee went up, so this payment was not sent. Review the new total, then send again.'
          : 'The fee changed. Review the updated total before sending.', { cause: failure });
      }
      if (mounted && failure instanceof NativeTransactionRefusedError) {
        await backToReview(quoted.feeAtoms);
        throw new Error('The network refused this payment, so it was not sent and your balance is unchanged. Review it and try again.', { cause: failure });
      }
      if (signedId && mounted) await readReceipt(signedId).catch(() => {});
      throw failure;
    }
  });
}

async function copyTransactionId() {
  const rawTxid = receipt.value?.txid;
  const txid = receiptDisplayTxid.value || receiptIdField.value?.value;
  if (!txid) return;
  try {
    await navigator.clipboard.writeText(txid);
    if (screen.value === 'receipt' && receipt.value?.txid === rawTxid) {
      copyStatus.value = 'Transaction ID copied.';
    }
  } catch {
    if (screen.value === 'receipt' && receipt.value?.txid === rawTxid) {
      copyStatus.value = 'Could not copy automatically. Copy the transaction ID from the explorer.';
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

function maybeInitialSync() {
  if (didMount && mounted && !initialSyncStarted && !chainBusy.value && !props.externalBusy) void sync();
}
watch([() => props.externalBusy, chainBusy], maybeInitialSync);

async function refreshPriceReference() {
  try {
    const price = await fetchXpiReferencePrice(payreqServerOrigin.value);
    if (mounted) priceReference.value = price;
  } catch {
    if (mounted) priceReference.value = null;
  }
}

const newContactLabel = ref('');
const newContactAddress = ref('');
const contactFormError = ref('');
const contactFormStatus = ref('');
const contactSearch = ref('');
const showAddContactForm = ref(false);
const selectedContactAddress = ref('');
const editingContact = ref(false);
const editContactLabel = ref('');
const editContactAddress = ref('');
const editContactError = ref('');
const contactDetailStatus = ref('');
const contactAddressCopied = ref(false);
const confirmRemoveContact = ref(false);
let contactCopyTimer;

const filteredContacts = computed(() => filterContacts(savedContacts.value, contactSearch.value));
const recipientSuggestions = computed(() => {
  const raw = recipient.value.trim();
  if (!raw) {
    return recipientFocused.value ? savedContacts.value.slice(0, 5) : [];
  }
  return suggestContactsForRecipient(savedContacts.value, raw, 6);
});
const showRecipientSuggestions = computed(
  () => recipientFocused.value && recipientSuggestions.value.length > 0,
);
const selectedRecipientContact = computed(
  () => savedContacts.value.find((contact) => contact.address.toLowerCase() === normalizedRecipient.value) ?? null,
);
const activeNetworkDisplayName = computed(() => {
  const active = props.networkChoices.find((item) => item.id === props.activeNetworkId);
  return active?.name || networkName;
});
const networkSelectorOptions = computed(() => {
  if (props.networkChoices.length > 0) {
    const items = props.networkChoices.map((item) => ({
      value: item.id,
      label: item.notice ? `${item.name} · ${item.notice}` : item.name,
      disabled: false,
    }));
    if (!items.some((item) => item.value === 'mainnet')) {
      items.push({ value: 'mainnet', label: 'Lotus mainnet (unavailable)', disabled: true });
    }
    return items;
  }
  const testnetHost = (() => {
    try {
      return new URL(unifiedServerOrigin.value).host;
    } catch {
      return 'wallet.lotus.net';
    }
  })();
  return [
    { value: 'regtest', label: networkLabel, disabled: false },
    { value: 'testnet-origin', label: `Lotus testnet (${testnetHost})`, disabled: false },
    { value: 'mainnet', label: 'Lotus mainnet (unavailable)', disabled: true },
  ];
});
const selectedNetworkOptionValue = computed(() =>
  props.networkChoices.length > 0 ? (props.activeNetworkId || props.networkChoices[0].id) : 'regtest',
);
function onMoreNetworkChange(nextValue) {
  if (!nextValue || nextValue === selectedNetworkOptionValue.value) return;
  if (nextValue === 'testnet-origin') {
    const target = /^https:\/\//i.test(unifiedServerOrigin.value)
      ? unifiedServerOrigin.value
      : 'https://wallet.lotus.net';
    globalThis.location?.assign?.(target);
    return;
  }
  emit('switch-network', nextValue);
}
const activeAddressPrefix = computed(() => {
  const sample = (receiveAddress.value || paymentCodeAddress.value || '').toLowerCase();
  if (sample.startsWith('xpi1')) return 'xpi';
  if (sample.startsWith('txpi1')) return 'txpi';
  if (sample.startsWith('rxpi1')) return 'rxpi';
  return addressHrp;
});
const recipientIsValid = computed(() => {
  const raw = recipient.value.trim();
  if (!raw || recipientNeedsHandleResolution.value) return false;
  try {
    return Boolean(checkRecipient(raw));
  } catch {
    return false;
  }
});
const recipientValidationError = computed(() => {
  if (recipientIsValid.value) return '';
  return describeRecipientValidationError(recipient.value, {
    expectedPrefix: activeAddressPrefix.value,
    networkName,
    focused: recipientFocused.value,
    hasSuggestions: showRecipientSuggestions.value,
    isHandle: recipientNeedsHandleResolution.value,
  });
});
watch(recipientSuggestions, () => {
  activeSuggestionIndex.value = 0;
});
const selectedContact = computed(
  () => savedContacts.value.find((contact) => contact.address === selectedContactAddress.value) ?? null,
);
const selectedContactPayments = computed(() => {
  if (!selectedContactAddress.value) return [];
  return (mergedHistoryRecords.value ?? []).filter(
    (record) => record.recipient?.toLowerCase() === selectedContactAddress.value,
  );
});

const PRIMARY_TABS = PRIMARY_NAV_TABS;
let swipeStartX = 0;
let swipeStartY = 0;
let swipeTracking = false;

function onBodyTouchStart(event) {
  if (!mobile.value || event.touches.length !== 1) { swipeTracking = false; return; }
  const target = event.target;
  if (target instanceof Element && target.closest('input, textarea, select, [data-no-swipe]')) {
    swipeTracking = false;
    return;
  }
  swipeStartX = event.touches[0].clientX;
  swipeStartY = event.touches[0].clientY;
  swipeTracking = true;
}

function onBodyTouchEnd(event) {
  if (!swipeTracking || !event.changedTouches.length) return;
  swipeTracking = false;
  const dx = event.changedTouches[0].clientX - swipeStartX;
  const dy = event.changedTouches[0].clientY - swipeStartY;
  if (Math.abs(dx) < 64 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
  const currentTab = screen.value === 'history'
    ? 'home'
    : screen.value === 'contact-detail'
      ? 'contacts'
      : isMoreTabScreen(screen.value)
        ? 'more'
        : screen.value;
  const index = PRIMARY_TABS.indexOf(currentTab);
  if (index === -1) return;
  const nextTab = PRIMARY_TABS[index + (dx < 0 ? 1 : -1)];
  if (!nextTab) return;
  navigatePrimaryTab(nextTab);
}

function navigatePrimaryTab(tab) {
  if (tab === 'home') { home(); return; }
  if (tab === 'send') { if (walletReady.value && !busy.value && !unresolved.value) compose(); return; }
  if (tab === 'receive') { if (walletReady.value && !busy.value) void receive(); return; }
  if (tab === 'contacts') {
    contactFormError.value = '';
    contactFormStatus.value = '';
    showAddContactForm.value = false;
    void show('contacts');
    return;
  }
  if (tab === 'more' || tab === 'settings') { void show('more'); }
}

function toggleAddContactForm() {
  showAddContactForm.value = !showAddContactForm.value;
  contactFormError.value = '';
  if (!showAddContactForm.value) {
    newContactAddress.value = '';
    newContactLabel.value = '';
  } else {
    contactFormStatus.value = '';
  }
}

function openAddContactForAddress(address) {
  const trimmed = String(address ?? '').trim();
  if (!trimmed) return;
  contactFormError.value = '';
  contactFormStatus.value = '';
  newContactLabel.value = '';
  newContactAddress.value = trimmed;
  showAddContactForm.value = true;
  void show('contacts');
}

function addContactFromTab(draft, { payAfter = false } = {}) {
  contactFormError.value = '';
  contactFormStatus.value = '';
  try {
    const cleanAddr = checkRecipient(draft?.address ?? newContactAddress.value);
    const saved = saveContact(props.checkpoint, cleanAddr, draft?.label ?? newContactLabel.value);
    if (!saved) {
      contactFormError.value = 'Enter a nickname for this contact.';
      return;
    }
    saveContactNotes(props.checkpoint, cleanAddr, draft?.notes ?? '');
    refreshContacts();
    newContactLabel.value = '';
    newContactAddress.value = '';
    showAddContactForm.value = false;
    contactFormStatus.value = `Saved ${saved}.`;
    if (payAfter) payContact({ address: cleanAddr, label: saved });
  } catch (failure) {
    contactFormError.value = failure.message;
  }
}

function openContactDetail(contact) {
  if (!contact?.address) return;
  selectedContactAddress.value = contact.address;
  editingContact.value = false;
  editContactLabel.value = contact.label;
  editContactAddress.value = contact.address;
  editContactError.value = '';
  contactDetailStatus.value = '';
  contactAddressCopied.value = false;
  confirmRemoveContact.value = false;
  void show('contact-detail');
}

function startEditContact() {
  if (!selectedContact.value) return;
  editContactLabel.value = selectedContact.value.label;
  editContactAddress.value = selectedContact.value.address;
  editContactError.value = '';
  contactDetailStatus.value = '';
  confirmRemoveContact.value = false;
  editingContact.value = true;
}

function cancelEditContact() {
  editingContact.value = false;
  editContactError.value = '';
}

function saveEditedContact(draft, { payAfter = false } = {}) {
  if (!selectedContact.value) return;
  editContactError.value = '';
  contactDetailStatus.value = '';
  try {
    const cleanAddr = checkRecipient(draft?.address ?? editContactAddress.value);
    const updated = updateContact(
      props.checkpoint,
      selectedContact.value.address,
      cleanAddr,
      draft?.label ?? editContactLabel.value,
      undefined,
      draft?.notes,
    );
    if (!updated) {
      editContactError.value = 'Enter a nickname for this contact.';
      return;
    }
    refreshContacts();
    selectedContactAddress.value = updated.address;
    editingContact.value = false;
    contactDetailStatus.value = 'Contact updated.';
    if (payAfter) payContact(updated);
  } catch (failure) {
    editContactError.value = failure.message;
  }
}

async function copyContactAddress() {
  const addr = selectedContact.value?.address;
  if (!addr) return;
  try {
    await navigator.clipboard.writeText(addr);
    contactAddressCopied.value = true;
    clearTimeout(contactCopyTimer);
    contactCopyTimer = setTimeout(() => {
      contactAddressCopied.value = false;
    }, 2000);
  } catch {
    contactDetailStatus.value = 'Select and copy the address above.';
  }
}

function confirmDeleteSelectedContact() {
  const target = selectedContact.value;
  if (!target) return;
  removeContact(props.checkpoint, target.address);
  refreshContacts();
  selectedContactAddress.value = '';
  confirmRemoveContact.value = false;
  editingContact.value = false;
  contactFormStatus.value = `Removed ${target.label}.`;
  void show('contacts');
}

function payContact(contact) {
  if (!contact?.address) return;
  compose(contact.address);
}

const pairingPasswordRecipesVault = ref(null);
function refreshPasswordRecipesVault() {
  pairingPasswordRecipesVault.value = props.checkpoint
    ? loadEncryptedRecipeVault(props.checkpoint)
    : null;
}

const pairingShippingProfile = computed(() => ({
  name: shippingName.value,
  email: shippingEmail.value,
  phone: shippingPhone.value,
  shippingAddress: {
    line1: shippingLine1.value,
    line2: shippingLine2.value,
    city: shippingCity.value,
    region: shippingRegion.value,
    postalCode: shippingPostalCode.value,
    country: shippingCountry.value,
  },
}));

function onExtensionPairingHint(event) {
  handleWebPairingNavigationMessage(event, () => {
    void show('more-pairing');
  });
}

const showNotificationPrompt = ref(false);
const notificationPromptBusy = ref(false);
const homeActivityRef = ref(null);

async function syncPushIfGranted() {
  if (getWebNotificationPermission() !== 'granted') return;
  try {
    await syncBrowserWebPushSubscription({
      serverOrigin: unifiedServerOrigin.value,
      fortunesEnabled: isFortunesEnabled(),
    });
  } catch {
    // Best-effort background push sync (e.g. offline or VAPID not configured yet).
  }
}

async function onEnableNotificationsFromBanner() {
  if (!canRequestWebNotifications()) {
    showNotificationPrompt.value = false;
    return;
  }
  notificationPromptBusy.value = true;
  let timeoutId;
  try {
    const result = await Promise.race([
      Promise.resolve(globalThis.Notification.requestPermission()),
      new Promise((resolve) => {
        timeoutId = setTimeout(() => resolve('timeout'), 15_000);
      }),
    ]);
    if (result === 'timeout') {
      return;
    }
    showNotificationPrompt.value = false;
    if (result === 'granted') {
      void syncPushIfGranted();
    } else if (result === 'default') {
      dismissWebNotificationPrompt();
    }
  } catch {
    // Permission request rejected or blocked by browser; restore button state.
  } finally {
    clearTimeout(timeoutId);
    notificationPromptBusy.value = false;
  }
}

function onDismissNotificationBanner() {
  dismissWebNotificationPrompt();
  showNotificationPrompt.value = false;
}

function onRemoteWalletStateSynced() {
  refreshContacts();
  refreshNotes();
  refreshPendingOutgoingGifts();
}

watch(
  () => [props.canQuickSwitch, props.activeNetworkId, displayedReceiveAddress.value],
  ([canSwitch, , addr]) => {
    if (canSwitch && addr) {
      maybeAutoLinkCitizensAddress({ force: false });
    }
  },
  { immediate: true },
);

watch(
  () => [props.canQuickSwitch, visibleAccountWallets.value.length, effectiveMergedView.value],
  ([canSwitch]) => {
    if (!canSwitch) disposeSecondaryWallets();
    else if (secondaryWalletsNeeded()) void syncSecondaryWallets();
  },
  { immediate: true },
);
onMounted(() => {
  didMount=true;
  if (props.checkpoint) {
    const cachedSnap = cachedCheckpointBalanceSnapshot(props.checkpoint);
    if (cachedSnap) {
      balance.value = cachedSnap.spendable;
      immatureBalance.value = cachedSnap.immature;
      if (cachedSnap.tipHeight !== null) tipHeight.value = cachedSnap.tipHeight;
    }
  }
  try { window.scrollTo(0, 0); } catch { /* ignore */ }
  refreshContacts();
  refreshPasswordRecipesVault();
  refreshPendingOutgoingGifts();
  void refreshPriceReference();
  if (getWebNotificationPermission() === 'granted') {
    void syncPushIfGranted();
  } else if (shouldPromptWebNotifications()) {
    showNotificationPrompt.value = true;
  }
  window.addEventListener('message', onExtensionPairingHint);
  window.addEventListener(WALLET_STATE_SYNCED_EVENT, onRemoteWalletStateSynced);
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('pair') === '1') {
      void show('more-pairing');
    }
  } catch {
    // Ignore malformed query string.
  }
  if (props.paymentRequest && isRecipientOnlyPaymentRequest(props.paymentRequest)) {
    applyRecipientOnlyPaymentRequest(props.paymentRequest);
  } else if (props.pairEntry?.session) {
    activePairEntry.value = props.pairEntry;
    if (typeof window !== 'undefined') {
      clearConsumedPaymentLocation(window.location, window.history);
    }
    emit('consume-pair-entry');
    screen.value = 'more-pairing';
  }
  if (screen.value === 'history') title.value?.focus();
  refreshPassesCount();
  unsubscribeCouponDrops = defaultCouponDropStore.subscribe(refreshPassesCount);
  maybeInitialSync();
});
onBeforeUnmount(() => {
  disposeSecondaryWallets();
  unsubscribeCouponDrops?.();
  unsubscribeCouponDrops = null;
  window.removeEventListener('message', onExtensionPairingHint);
  window.removeEventListener(WALLET_STATE_SYNCED_EVENT, onRemoteWalletStateSynced);
  mounted = false;
  disconnectLedgerObserver();
  clearTimeout(contactCopyTimer);
  receiptAutoPoller.stop();
  stopBlockSubscription();
  if (typeof document !== 'undefined') {
    document.removeEventListener('pointerdown', onWalletMenuDocClick);
    document.removeEventListener('keydown', onWalletMenuKeydown);
  }
  cancelHandleLookup();
  wallet = undefined;
  immatureTracker = undefined;
  immatureBalance.value = 0n;
  cacheIdentity = undefined;
  payment.value = undefined;
});
</script>

<template>
  <main class="wallet live-wallet vase-shell">
    <aside class="vase-rail" aria-label="Wallet navigation">
      <div class="vase-rail-brand">
        <button type="button" class="rail-logo-btn" aria-label="Vase Home" @click="home">
          <img :src="lotusIconUrl" alt="Lotus" width="32" height="32">
        </button>
      </div>
      <nav class="vase-nav" aria-label="Primary">
        <button type="button" class="nav-item" :class="{ active: screen === 'home' || screen === 'history' || screen === 'receipt' }" :aria-current="screen === 'home' ? 'page' : undefined" @click="home">
          <span class="nav-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>
          </span>
          <span class="nav-label">History</span>
        </button>
        <button type="button" class="nav-item" :class="{ active: screen === 'send' || screen === 'review' || screen === 'intent' }" :aria-current="screen === 'send' ? 'page' : undefined" :disabled="!walletReady || busy || !!unresolved" @click="compose()">
          <span class="nav-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="M5 12l7-7 7 7"/></svg>
          </span>
          <span class="nav-label">Send</span>
        </button>
        <button type="button" class="nav-item" :class="{ active: screen === 'receive' }" :aria-current="screen === 'receive' ? 'page' : undefined" :disabled="!walletReady || busy" @click="receive">
          <span class="nav-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="M19 12l-7 7-7-7"/></svg>
          </span>
          <span class="nav-label">Receive</span>
        </button>
        <button type="button" class="nav-item" :class="{ active: screen === 'contacts' || screen === 'contact-detail' }" :aria-current="screen === 'contacts' ? 'page' : undefined" @click="navigatePrimaryTab('contacts')">
          <span class="nav-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
          </span>
          <span class="nav-label">Contacts</span>
        </button>
        <button type="button" class="nav-item" :class="{ active: isMoreTabScreen(screen), 'nav-item--mining-active': miningEnabled && miningActive }" :aria-current="screen === 'more' ? 'page' : undefined" @click="show('more')">
          <span class="nav-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="12" r="1.5" fill="currentColor"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/><circle cx="19" cy="12" r="1.5" fill="currentColor"/></svg>
            <span v-if="miningEnabled && miningActive" class="nav-mining-dot"></span>
          </span>
          <span class="nav-label">More</span>
        </button>
      </nav>
      <div class="vase-rail-footer">
        <div
          v-if="hasAccountPanel && activeWalletId"
          ref="walletMenuWrapRef"
          class="rail-wallets-wrap"
        >
          <button
            type="button"
            class="nav-item rail-install-btn rail-wallets-btn"
            :class="{ active: walletMenuOpen }"
            data-testid="rail-wallets-btn"
            :disabled="busy || externalBusy || walletSwitching"
            :aria-expanded="walletMenuOpen"
            aria-haspopup="menu"
            :title="`Switch wallet (${activeWalletName})`"
            @click="toggleWalletMenu"
          >
            <span class="nav-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/></svg>
            </span>
            <span class="nav-label">Wallets</span>
          </button>

          <div
            v-if="walletMenuOpen"
            class="rail-wallets-menu"
            role="menu"
            aria-label="Switch wallet"
            data-testid="rail-wallets-menu"
          >
            <div class="wallet-menu-header">
              <span class="wallet-menu-eyebrow">{{ effectiveMergedView ? 'Merged wallet view' : 'Active wallet' }}</span>
              <strong class="wallet-menu-active-name">{{ effectiveMergedView ? `${visibleAccountWallets.length} wallets` : activeWalletName }}</strong>
            </div>
            <label
              v-if="canQuickSwitch && visibleAccountWallets.length > 1"
              class="wallet-menu-merge-toggle"
              data-testid="rail-merged-view-toggle"
            >
              <input
                type="checkbox"
                :checked="multiWalletPrefs.mergedView"
                @change="setMergedView($event.target.checked)"
              >
              <span>Merged wallet view</span>
            </label>
            <p v-if="walletSwitchError" class="error small wallet-menu-error" role="alert">{{ walletSwitchError }}</p>
            <p v-if="!canQuickSwitch" class="small muted wallet-menu-note">
              Sign in under Account &amp; Security to view and switch cloud wallets.
            </p>
            <ul v-else-if="visibleAccountWallets.length" class="wallet-menu-list">
              <li v-for="item in visibleAccountWallets" :key="item.scope.WalletID">
                <button
                  type="button"
                  role="menuitem"
                  class="wallet-menu-item"
                  :class="{ 'is-current': item.scope.WalletID === activeWalletId }"
                  :data-testid="item.scope.WalletID === activeWalletId ? 'rail-wallet-active' : 'rail-wallet-option'"
                  :disabled="walletSwitching"
                  @click="selectWalletFromMenu(item)"
                >
                  <span class="wallet-menu-item-text" :title="item.defaultAddress || item.scope.WalletID">
                    <span class="wallet-menu-item-name">{{ walletLabel(item) }}</span>
                    <span class="wallet-menu-item-sub">{{ walletSubLabel(item) }}</span>
                  </span>
                  <span v-if="item.scope.WalletID === activeWalletId" class="wallet-menu-badge">Active</span>
                </button>
              </li>
            </ul>
            <p v-else class="small muted wallet-menu-note">
              No cloud backups on this network yet. Back up this wallet in Account &amp; Security to switch across devices.
            </p>
            <div v-if="pendingUnbackedSwitch" class="wallet-menu-confirm">
              <p class="small wallet-menu-warn">Current wallet isn’t backed up yet (it will be archived locally). Switch to <strong>{{ walletLabel(pendingUnbackedSwitch) }}</strong>?</p>
              <div class="wallet-menu-confirm-actions">
                <button type="button" class="secondary" @click="pendingUnbackedSwitch = null">Cancel</button>
                <button type="button" data-testid="rail-wallet-confirm-unbacked" @click="selectWalletFromMenu(pendingUnbackedSwitch)">Switch anyway</button>
              </div>
            </div>
            <div class="wallet-menu-footer">
              <button type="button" class="wallet-menu-manage-btn" data-testid="rail-wallets-page-btn" @click="openWalletsPageFromMenu">
                Wallets &amp; merged view…
              </button>
              <button type="button" class="wallet-menu-manage-btn" data-testid="rail-wallets-manage" @click="openAccountFromWalletMenu">
                Account &amp; backups…
              </button>
            </div>
          </div>
        </div>
        <a
          class="nav-item rail-install-btn"
          :href="SUPPORT_LOTUS_URL"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Support Lotus"
          data-testid="rail-support-lotus"
        >
          <span class="nav-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21.2l7.8-7.8 1-1a5.5 5.5 0 0 0 0-7.8z"/></svg>
          </span>
          <span class="nav-label">Support</span>
        </a>
        <button
          v-if="!isExtensionRuntime && pwaInstall.canNativePrompt.value"
          type="button"
          class="nav-item rail-install-btn"
          @click="pwaInstall.promptInstall()"
        >
          <span class="nav-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/></svg>
          </span>
          <span class="nav-label">Install app</span>
        </button>
        <button
          type="button"
          class="nav-item rail-install-btn rail-lock-btn"
          :disabled="busy || externalBusy"
          aria-label="Lock wallet"
          @click="emit('lock-wallet')"
        >
          <span class="nav-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
          </span>
          <span class="nav-label">Lock</span>
        </button>
      </div>
    </aside>

    <div class="vase-workspace">
    <header class="desktop-wallet-header wallet-header">
      <p v-if="screen === 'home'" class="wallet-brand"><img :src="lotusIconUrl" alt="" width="24" height="24" class="wallet-brand-icon"><span>Lotus</span><span class="brand-sub">Vase</span></p>
      <div v-else class="header-screen-nav">
        <button type="button" class="header-back-btn" :aria-label="backAriaLabel" :disabled="busy || externalBusy" @click="goBack">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M15 18l-6-6 6-6" />
          </svg>
        </button>
        <h1 id="live-heading" ref="title" tabindex="-1" class="header-screen-title">{{ screenTitle }}</h1>
      </div>
      <div class="header-right">
        <button
          v-if="miningEnabled && miningActive"
          type="button"
          class="header-mining-chip"
          :aria-label="miningHashRate ? `Mining active at ${miningHashRate} — open Mine` : 'Mining active — open Mine'"
          :title="miningHashRate ? `Mining at ${miningHashRate}` : 'Mining active'"
          @click="show('mine')"
        >
          <span class="header-mining-dot" aria-hidden="true"></span>
          <span class="header-mining-label">{{ miningHashRate || 'Mining' }}</span>
        </button>
        <button
          v-if="paymentLinksAvailable"
          type="button"
          class="icon-action-btn header-gift-pill"
          data-testid="pending-gifts-btn"
          :aria-label="pendingOutgoingGiftCount > 0 ? `Pending payment links (${pendingOutgoingGiftCount})` : 'Pending payment links'"
          title="Pending payment links"
          @click="openPendingGifts"
        >
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="8" width="18" height="4" rx="1" />
            <path d="M12 8v13" />
            <path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7" />
            <path d="M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5" />
          </svg>
          <span v-if="pendingOutgoingGiftCount > 0" class="inbox-unread-dot" aria-hidden="true"></span>
        </button>
        <button
          type="button"
          class="icon-action-btn header-inbox-pill"
          data-testid="inbox-bell-btn"
          :aria-label="inboxUnreadCount > 0 ? `Inbox (${inboxUnreadCount} unread)` : 'Inbox'"
          title="Inbox"
          @click="openInboxDrawer"
        >
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
            <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
          </svg>
          <span v-if="inboxUnreadCount > 0" class="inbox-unread-dot" aria-hidden="true"></span>
        </button>
        <button
          type="button"
          class="icon-action-btn"
          :aria-label="screen === 'receipt' ? 'Refresh payment status' : 'Refresh balance'"
          :title="screen === 'receipt' ? 'Refresh payment status' : 'Refresh balance'"
          :disabled="screen === 'receipt' ? busy : chainBusy"
          @click="screen === 'receipt' ? refreshReceipt() : sync()"
        >
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" :class="{ spinning: syncing || (screen === 'receipt' && busy) }" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>
        </button>
      </div>
      <UiSelect
        v-if="headerNetworkOptions.length > 1"
        class="wallet-network network-pill network-pill-select"
        :class="{ 'network-pill--offline': disconnected }"
        aria-label="Active Lotus network"
        data-testid="wallet-network-switch"
        :model-value="props.activeNetworkId"
        :options="headerNetworkOptions"
        :disabled="chainBusy || props.networkLocked || childWorking"
        @update:model-value="emit('switch-network', $event)"
      />
      <p v-else class="wallet-network network-pill" :class="{ 'network-pill--offline': disconnected }">{{ props.activeNetworkLabel || networkLabel }}</p>
    </header>
    <UiBanner
      v-if="indexerOffline"
      class="indexer-offline-banner"
      tone="warning"
      dense
      inline-actions
      data-testid="indexer-offline-banner"
    >
      Unable to connect to indexer. Showing cached balances — Recovery Code and settings remain available.
      <template #action>
        <UiButton label="Retry" size="sm" no-caps :disabled="chainBusy" @click="sync()" />
      </template>
    </UiBanner>
    <div class="vase-body" @touchstart.passive="onBodyTouchStart" @touchend.passive="onBodyTouchEnd">
    <section
      v-if="screen === 'home'"
      class="wallet-overview home-screen ledger-layout"
      aria-labelledby="live-heading"
    >
      <div class="overview-card ledger-header-card">
        <div class="ledger-header-top">
          <div class="balance-bar">
            <div class="balance-heading-row">
              <h1 id="live-heading" ref="title" tabindex="-1">{{ effectiveMergedView ? 'Combined balance' : 'Spendable balance' }}</h1>
              <button
                v-if="effectiveMergedView"
                type="button"
                class="merged-view-pill"
                data-testid="merged-view-badge"
                @click="openWalletsPage"
              >
                Merged · {{ visibleAccountWallets.length }} wallets
              </button>
            </div>
            <p v-if="displayedSpendableBalance !== undefined" id="live-balance" class="balance" :title="`Exact on-chain balance: ${formatGroupedExactXpi(displayedSpendableBalance)}`">
              <span class="balance-whole">{{ formatWholeXpiParts(displayedSpendableBalance).amount }}</span>{{ ' ' }}<span class="balance-unit">{{ formatWholeXpiParts(displayedSpendableBalance).unit }}</span>
            </p>
            <p v-if="displayedImmatureBalance > 0n" id="live-immature-balance" class="small balance-immature" :title="`Exact maturing: ${formatGroupedExactXpi(displayedImmatureBalance)}`">
              + {{ formatWholeXpi(displayedImmatureBalance) }} maturing (coinbase, 100 confirmations)
            </p>
            <p v-if="displayedSpendableBalance !== undefined && priceReference" class="small muted balance-fiat" aria-label="Estimated balance in US dollars">
              ≈ {{ formatXpiUsdEstimate(displayedSpendableBalance, priceReference.usdPerXpi) }} USD · Explorer energy-spend reference
            </p>
            <p v-if="uncountedWalletsNote" role="status" class="small muted" data-testid="uncounted-wallets">{{ uncountedWalletsNote }}</p>
            <p v-if="displayedSpendableBalance === undefined" role="status" class="muted">{{ chainBusy ? 'Checking the network…' : 'The wallet is disconnected.' }}</p>
          </div>
          <div class="wallet-actions ledger-header-actions">
            <button type="button" :disabled="!walletReady || busy || !!unresolved" @click="compose()">Send XPI</button>
            <button type="button" class="secondary" :disabled="!walletReady || busy" @click="receive">Receive XPI</button>
            <button type="button" class="secondary" :disabled="!walletReady || busy || !!unresolved" data-testid="open-rain-btn" @click="rainOpen = true">Lotus Rain</button>
            <button
              v-if="activePassesCount > 0"
              type="button"
              class="secondary home-passes-pill"
              data-testid="home-passes-pill"
              @click="passesOpen = true"
            >
              Passes · {{ activePassesCount }}
            </button>
          </div>
        </div>
        <p v-if="error || (syncError && !indexerOffline)" role="alert" class="error">{{ error || syncError }}</p>
        <p v-for="notice in fundsExpiryNotices" :key="notice.id" :role="notice.tone === 'quiet' ? 'status' : 'alert'"
          class="small funds-expiry-notice" :class="`funds-expiry-notice--${notice.tone}`"
          :data-testid="`funds-expiry-${notice.id}`">{{ notice.text }}</p>
        <aside
          v-if="showNotificationPrompt"
          class="notification-prompt-banner"
          aria-label="Enable notifications"
          data-testid="web-notification-prompt"
        >
          <p class="small">
            <strong>Enable notifications</strong> for incoming payment alerts and an occasional Lotus Fortune.
          </p>
          <div class="notification-prompt-actions">
            <button
              type="button"
              class="secondary"
              :disabled="notificationPromptBusy"
              data-testid="web-notification-enable"
              @click="onEnableNotificationsFromBanner"
            >
              {{ notificationPromptBusy ? 'Enabling…' : 'Enable' }}
            </button>
            <button
              type="button"
              class="text-button notification-prompt-dismiss"
              :disabled="notificationPromptBusy"
              data-testid="web-notification-dismiss"
              @click="onDismissNotificationBanner"
            >
              Not now
            </button>
          </div>
        </aside>
        <p v-if="unresolved" role="status" class="small muted">Check the previous payment before starting another.</p>
        <div v-if="unresolved" class="home-links">
          <button type="button" class="text-button" :disabled="chainBusy" @click="openReceipt(unresolved)">Check payment</button>
        </div>
        <aside v-if="balanceFresh && !uncountedWalletsNote && displayedSpendableBalance === 0n && displayedImmatureBalance === 0n" class="empty-onboarding" aria-labelledby="empty-onboarding-heading">
          <h2 id="empty-onboarding-heading">No XPI yet</h2>
          <p v-if="miningEnabled" class="small muted">Share your receiving address to get paid, or mine Lotus (XPI) directly in your browser.</p>
          <p v-else-if="testFunds" class="small muted">Share your receiving address to get paid, or earn free practice coins with a Citizens account.</p>
          <p v-else class="small muted">Share your receiving address to get paid.</p>
          <div class="empty-onboarding-actions">
            <button v-if="miningEnabled" type="button" class="citizens-cta" :disabled="!walletReady || busy" @click="show('mine')">Mine XPI in browser</button>
            <a v-else-if="testFunds" class="citizens-cta" :href="citizensTestXpiUrl" target="_blank" rel="noopener noreferrer">Get test XPI in Citizens ↗</a>
            <button type="button" class="secondary" :disabled="!walletReady || busy" @click="receive">Show receiving address</button>
          </div>
        </aside>
      </div>

      <slot name="home-prompt" />

      <section class="recent-payments ledger-section" aria-labelledby="recent-payments">
        <header class="ledger-toolbar">
          <div class="ledger-toolbar-title">
            <h2 id="recent-payments">Ledger</h2>
            <span v-if="visiblePayments" class="ledger-count">{{ visiblePayments.length }}</span>
          </div>
          <div class="ledger-filters">
            <button
              type="button"
              class="ledger-export-btn"
              data-testid="export-tax-csv"
              :disabled="busy || !history?.length"
              @click="homeActivityRef?.exportCsv()"
            >Export Tax CSV</button>
            <div class="ledger-direction-pills" role="group" aria-label="Filter payments by direction">
              <button type="button" class="ledger-pill" :class="{ active: directionFilter === 'all' }" :aria-pressed="directionFilter === 'all'" @click="directionFilter = 'all'">All</button>
              <button type="button" class="ledger-pill" :class="{ active: directionFilter === 'received' }" :aria-pressed="directionFilter === 'received'" @click="directionFilter = 'received'">Received</button>
              <button type="button" class="ledger-pill" :class="{ active: directionFilter === 'sent' }" :aria-pressed="directionFilter === 'sent'" @click="directionFilter = 'sent'">Sent</button>
            </div>
            <div class="ledger-search-wrap">
              <label for="ledger-search" class="sr-only">Search payments</label>
              <input
                id="ledger-search"
                v-model="paymentId"
                type="search"
                class="ledger-search-input"
                spellcheck="false"
                autocomplete="off"
                autocapitalize="off"
                placeholder="Search txid, contact, or note…"
                @input="hasFilteredPayments = true"
              >
            </div>
            <UiSelect
              v-if="savedContacts.length"
              v-model="contactFilterValue"
              class="ledger-contact-select"
              aria-label="Filter by contact"
              :options="contactFilterOptions"
            />
          </div>
        </header>

        <p v-if="historyStatus" role="status" class="small muted ledger-status-msg">{{ historyStatus }}</p>
        <ActivityList
          v-if="paginatedPayments.items && (paginatedPayments.items.length || historyFresh)"
          ref="homeActivityRef"
          :records="paginatedPayments.items"
          :export-records="mergedHistoryRecords ?? []"
          :tip-height="tipHeight"
          :unresolved-payment="unresolved"
          :contacts="contactsByAddress"
          :notes="notesByTxid"
          :format-txid="displayTxid"
          :show-export="false"
          @open="openReceipt"
          @pay-again="payAgain"
        />
        <div
          v-if="paginatedPayments.hasMore"
          ref="ledgerSentinelRef"
          class="ledger-sentinel"
          aria-hidden="true"
        ></div>
        <div v-if="paginatedPayments.items?.length" class="ledger-footer">
          <p class="small muted">
            Showing {{ paginatedPayments.items.length }} of {{ visiblePayments.length }} {{ visiblePayments.length === 1 ? 'payment' : 'payments' }}
          </p>
          <button v-if="paginatedPayments.hasMore" type="button" class="text-button" @click="showMorePayments">Load more</button>
        </div>
      </section>
    </section>

    <section v-else-if="screen !== 'mine'" class="panel" :class="{ 'receive-panel': screen === 'receive', 'send-panel': screen === 'send', 'more-panel': screen === 'more' }" aria-labelledby="live-heading">
      <p v-if="error || (screen === 'send' && syncError)" role="alert" class="error">
        {{ error || syncError }}
      </p>

      <template v-if="screen === 'receive'">
        <div
          v-if="visibleAccountWallets.length > 1"
          class="receive-wallet-banner"
          data-testid="receive-default-wallet-banner"
        >
          <span>Receiving to <strong>{{ activeDefaultReceiveLabel }}</strong></span>
          <button type="button" class="text-button" @click="openWalletsPage">Change</button>
        </div>
        <ReceiveAddress
          v-if="displayedPaymentCode || displayedReceiveAddress"
          :address="displayedReceiveAddress"
          :payment-code="displayedPaymentCode"
          :mode="receiveMode"
          :qr-label="hostedPayments ? `QR code for receiving XPI on ${activeNetworkDisplayName}` : 'QR code for receiving regtest Lotus XPI'"
          @update:mode="selectReceiveMode"
        />
      </template>

      <form v-else-if="screen === 'send'" class="send-form send-composer-send" @submit.prevent="review">
        <Scanner
          v-if="showCamera && sendScannerOpen && walletReady && !busy && !unresolved"
          :auto-start="true"
          :check-recipient="decodeScannedPayment"
          @recipient="scanned => composeScanned(scanned)"
          @intent="handleScannedIntent"
          @close="sendScannerOpen = false"
        />
        <div class="send-composer-amount-stage">
          <label for="live-amount" class="sr-only">Amount in XPI</label>
          <div class="send-composer-amount-row">
            <input id="live-amount" v-model="formattedAmount" type="text" inputmode="decimal" maxlength="26"
              class="send-composer-amount-input"
              :class="{
                'send-composer-amount-input--medium': (formattedAmount || '').length > 10 && (formattedAmount || '').length <= 15,
                'send-composer-amount-input--compact': (formattedAmount || '').length > 15,
                'send-composer-amount-input--over': amountExceedsBalance,
              }"
              :style="{ width: `${Math.max(3, (formattedAmount || '0').length + 1)}ch` }"
              autocomplete="off" placeholder="0" :disabled="busy" required @input="insufficientBalanceHint = false" @blur="typedAmount = null" @paste="pasteAmountInput">
            <span class="send-composer-amount-unit" :class="{ 'send-composer-amount-unit--over': amountExceedsBalance }" aria-hidden="true">XPI</span>
          </div>
          <p v-if="sendableBalance !== undefined" class="send-composer-spendable-pill send-balance" :title="effectiveMergedView ? `Most one payment can send after its fee: ${formatGroupedExactXpi(sendableBalance)}` : `Exact on-chain balance: ${formatGroupedExactXpi(sendableBalance)}`">
            {{ balanceFresh ? 'Spendable:' : 'Last known:' }} <strong>{{ formatWholeXpi(sendableBalance) }}</strong>
          </p>
          <p v-if="uncountedWalletsNote" role="status" class="small muted">{{ uncountedWalletsNote }}</p>
        </div>
        <p v-if="typedAmount && /^[\d.]+$/.test(amount)" role="status" class="text-center text-sm" data-testid="typed-amount-reading">Read as {{ amount.replace(/\.$/, '') }} XPI</p>
        <p v-if="insufficientBalanceHint" role="status" class="insufficient-callout">
          Insufficient balance. <span v-if="insufficientDetail" data-testid="insufficient-detail">{{ insufficientDetail }}</span>
          <a v-if="testFunds" :href="citizensTestXpiUrl" target="_blank" rel="noopener noreferrer">Get free test XPI in Citizens ↗</a>
        </p>
        <AmountCalculator v-model="amount" :disabled="busy" :over-balance="amountExceedsBalance" :can-max="displayedSpendableBalance > 0n && !chainBusy && balanceFresh" @max="fillMaxAmount" @paste-fallback="focusAmountInput" />
        <div class="send-composer-to-field">
          <label for="live-recipient" class="send-composer-to-label">To</label>
          <span v-if="selectedRecipientContact" class="send-composer-to-contact-badge">{{ selectedRecipientContact.label }}</span>
          <input id="live-recipient" v-model="recipient" type="text" spellcheck="false" autocomplete="off"
            autocapitalize="off" maxlength="140" class="send-composer-to-input" role="combobox"
            aria-autocomplete="list" :aria-expanded="showRecipientSuggestions" aria-label="Recipient contact or address"
            :placeholder="`Contact, ${addressHrp}1…, code, or handle`"
            :disabled="busy" required @focus="recipientFocused = true" @blur="recipientFocused = false"
            @input="recipientFocused = true; onRecipientInput()" @keydown="onRecipientKeydown" @paste="pastePaymentUri">
          <button
            v-if="showCamera && walletReady && !busy && !unresolved"
            type="button"
            class="send-composer-paste-btn"
            :disabled="busy"
            :aria-label="sendScannerOpen ? 'Hide QR scanner' : 'Scan recipient QR code'"
            data-testid="recipient-scan-btn"
            @click="sendScannerOpen = !sendScannerOpen"
          >{{ sendScannerOpen ? 'Close' : 'Scan' }}</button>
          <button
            type="button"
            class="send-composer-paste-btn"
            :disabled="busy"
            aria-label="Paste recipient address or payment link"
            data-testid="recipient-paste-btn"
            @click="pasteRecipientFromClipboard"
          >Paste</button>
        </div>
        <ul v-if="showRecipientSuggestions" class="recipient-suggestions" role="listbox" aria-label="Matching saved contacts">
          <li
            v-for="(contact, idx) in recipientSuggestions"
            :key="contact.address"
            role="option"
            :aria-selected="idx === activeSuggestionIndex"
          >
            <button
              type="button"
              class="recipient-suggestion-btn"
              :class="{ 'is-highlighted': idx === activeSuggestionIndex }"
              :disabled="busy"
              @mousedown.prevent="selectContact(contact)"
              @click="selectContact(contact)"
            >
              <span class="contact-row-avatar recipient-suggestion-avatar" aria-hidden="true">{{ contactInitials(contact.label) }}</span>
              <span class="recipient-suggestion-info">
                <strong>{{ contact.label }}</strong>
                <span class="recipient-suggestion-meta">
                  <span class="contact-type-pill" :class="{ 'contact-type-pill--code': isPaymentCodeAddress(contact.address) }">{{ isPaymentCodeAddress(contact.address) ? 'Payment code' : 'Address' }}</span>
                  <code class="contact-row-addr">{{ truncateContactAddress(contact.address) }}</code>
                </span>
              </span>
            </button>
          </li>
        </ul>
        <p v-if="handleStatus" role="status" :class="verifiedHandle ? 'handle-verified' : 'error small'">{{ handleStatus }}</p>
        <p v-else-if="recipientValidationError" role="alert" class="error small send-recipient-error" data-testid="recipient-error">{{ recipientValidationError }}</p>
        <div class="send-note-row">
          <label for="live-payment-note" class="sr-only">Optional payment note</label>
          <input
            id="live-payment-note"
            v-model="paymentNote"
            type="text"
            class="send-note-input"
            :maxlength="NOTE_MAX_LENGTH"
            autocomplete="off"
            :placeholder="isPaymentCodeAddress(recipient.trim()) ? 'Add an encrypted note for recipient (optional)' : 'Add a private note (optional)'"
            :disabled="busy"
          >
        </div>
        <p v-if="unresolved" role="status" class="small muted">Check the previous payment before starting another.</p>
        <p v-if="!recipient.trim() && linkExceedsBalance && !amountExceedsBalance" role="status" class="small muted">A payment link is paid from {{ activeWalletName }} only, which has {{ formatWholeXpi(balance) }}. Enter a recipient to pay from all your wallets.</p>
        <p v-if="!recipient.trim() && !paymentLinksAvailable" class="small muted">{{ GIFT_CLAIM_UNAVAILABLE }}</p>
        <div class="send-composer-actions">
          <button type="button" class="secondary send-composer-cancel-btn" :disabled="busy" @click="home">Cancel</button>
          <button
            v-if="!recipient.trim()"
            type="button"
            class="send-composer-pay-btn"
            :disabled="!paymentLinksAvailable || !walletReady || busy || !!unresolved || linkExceedsBalance"
            data-testid="send-primary-btn"
            @click="giftMode = 'create'; giftOpen = true"
          >Generate Payment Link</button>
          <button
            v-else
            type="submit"
            class="send-composer-pay-btn"
            :disabled="chainBusy || !!unresolved || !recipientIsValid || !amount.trim() || amountExceedsBalance"
            data-testid="send-primary-btn"
          >{{ busy ? 'Checking fee…' : 'Send' }}</button>
        </div>
      </form>

      <section v-else-if="screen === 'contacts'" class="contacts-screen" aria-label="Contacts">
        <div class="contacts-toolbar">
          <label for="contacts-search-input" class="sr-only">Search contacts</label>
          <input
            id="contacts-search-input"
            v-model="contactSearch"
            type="search"
            class="contacts-search-input"
            autocomplete="off"
            placeholder="Search contacts…"
          >
          <button
            v-if="!showAddContactForm"
            type="button"
            class="contacts-add-toggle"
            :aria-expanded="showAddContactForm"
            @click="toggleAddContactForm"
          >
            + Add contact
          </button>
        </div>

        <ContactEditor
          v-if="showAddContactForm"
          :initial-address="newContactAddress"
          :address-placeholder="`${addressHrp}1… or payment code`"
          :error-message="contactFormError"
          :can-pay="walletReady && !busy && !unresolved"
          @save="draft => addContactFromTab(draft)"
          @save-and-pay="draft => addContactFromTab(draft, { payAfter: true })"
          @cancel="toggleAddContactForm"
        />

        <p v-if="contactFormStatus" role="status" class="small handle-verified contacts-status-msg">{{ contactFormStatus }}</p>

        <ul v-if="filteredContacts.length" class="contacts-list">
          <li v-for="contact in filteredContacts" :key="contact.address" class="contact-card">
            <button type="button" class="contact-card-main" @click="openContactDetail(contact)">
              <span class="contact-row-avatar" aria-hidden="true">{{ contactInitials(contact.label) }}</span>
              <span class="contact-row-info">
                <strong class="contact-row-name">{{ contact.label }}</strong>
                <span class="contact-row-meta">
                  <span class="contact-type-pill" :class="{ 'contact-type-pill--code': isPaymentCodeAddress(contact.address) }">{{ isPaymentCodeAddress(contact.address) ? 'Payment code' : 'Address' }}</span>
                  <code class="contact-row-addr">{{ truncateContactAddress(contact.address) }}</code>
                </span>
              </span>
            </button>
            <button
              type="button"
              class="contact-quick-pay"
              :disabled="!walletReady || busy || !!unresolved"
              @click.stop="payContact(contact)"
            >Pay</button>
            <button
              type="button"
              class="contact-card-chevron"
              :aria-label="`Open ${contact.label}`"
              @click="openContactDetail(contact)"
            >
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
            </button>
          </li>
        </ul>
        <div v-else-if="savedContacts.length" class="contacts-empty">
          <p class="muted small">No contacts match “{{ contactSearch }}”.</p>
          <button type="button" class="text-button" @click="contactSearch = ''">Clear search</button>
        </div>
        <p v-else class="muted small contacts-empty">No saved contacts yet. Select + Add contact or scan someone’s QR code on Send.</p>
      </section>

      <section v-else-if="screen === 'contact-detail'" class="contact-detail-screen" aria-label="Contact details">
        <template v-if="selectedContact">
          <div class="contact-detail-hero">
            <span class="contact-detail-avatar" aria-hidden="true">{{ contactInitials(selectedContact.label) }}</span>
            <div class="contact-detail-identity">
              <h2 class="contact-detail-name">{{ selectedContact.label }}</h2>
              <span class="contact-type-pill contact-type-pill--lg" :class="{ 'contact-type-pill--code': isPaymentCodeAddress(selectedContact.address) }">
                {{ isPaymentCodeAddress(selectedContact.address) ? 'Payment code' : 'Standard address' }}
              </span>
            </div>
          </div>

          <div class="contact-detail-address-card">
            <div class="contact-detail-address-header">
              <span class="small muted">{{ isPaymentCodeAddress(selectedContact.address) ? 'Payment code' : 'Lotus address' }}</span>
              <button type="button" class="text-button contact-copy-btn" @click="copyContactAddress">
                {{ contactAddressCopied ? 'Copied ✓' : 'Copy' }}
              </button>
            </div>
            <code class="contact-detail-full-addr">{{ selectedContact.address }}</code>
          </div>

          <p v-if="contactDetailStatus" role="status" class="small handle-verified contacts-status-msg">{{ contactDetailStatus }}</p>

          <div class="contact-detail-primary-actions">
            <button
              type="button"
              class="contact-detail-pay-cta"
              :disabled="!walletReady || busy || !!unresolved"
              @click="payContact(selectedContact)"
            >Pay {{ selectedContact.label }}</button>
            <button
              v-if="!editingContact"
              type="button"
              class="secondary"
              @click="startEditContact"
            >Edit</button>
          </div>

          <ContactEditor
            v-if="editingContact"
            heading="Edit contact"
            :initial-address="selectedContact.address"
            :initial-name="selectedContact.label"
            :initial-notes="selectedContact.notes || ''"
            :address-placeholder="`${addressHrp}1… or payment code`"
            :error-message="editContactError"
            :can-pay="walletReady && !busy && !unresolved"
            @save="draft => saveEditedContact(draft)"
            @save-and-pay="draft => saveEditedContact(draft, { payAfter: true })"
            @cancel="cancelEditContact"
          />

          <section class="contact-detail-history" aria-labelledby="contact-history-heading">
            <h3 id="contact-history-heading">
              Recent payments
              <span v-if="selectedContactPayments.length" class="muted small">({{ selectedContactPayments.length }})</span>
            </h3>
            <ActivityList
              v-if="selectedContactPayments.length"
              :records="selectedContactPayments"
              :tip-height="tipHeight"
              :unresolved-payment="unresolved"
              :contacts="contactsByAddress"
              :notes="notesByTxid"
              :format-txid="displayTxid"
              @open="openReceipt"
              @pay-again="payAgain"
            />
            <p v-else class="small muted contact-history-empty">No payments with {{ selectedContact.label }} yet.</p>
          </section>

          <div class="contact-detail-danger">
            <div v-if="confirmRemoveContact" class="contact-remove-confirm" role="alertdialog" aria-label="Confirm contact removal">
              <p class="small">Remove <strong>{{ selectedContact.label }}</strong> from Contacts?</p>
              <div class="contact-remove-confirm-actions">
                <button type="button" class="danger-btn" @click="confirmDeleteSelectedContact">Confirm remove</button>
                <button type="button" class="secondary" @click="confirmRemoveContact = false">Cancel</button>
              </div>
            </div>
            <button v-else type="button" class="text-button danger-text-btn" @click="confirmRemoveContact = true">Remove contact</button>
          </div>
        </template>
        <div v-else class="contacts-empty">
          <p class="muted small">Contact not found.</p>
          <button type="button" class="secondary" @click="show('contacts')">Back to Contacts</button>
        </div>
      </section>

      <template v-else-if="screen === 'intent'">
        <p v-if="busy" role="status" class="muted">Checking the payment and network fee…</p>
        <div class="actions">
          <button type="button" :disabled="chainBusy" @click="update(preparePaymentIntent)">Check payment again</button>
          <button type="button" class="secondary" :disabled="busy" @click="cancelPaymentIntent">Cancel</button>
        </div>
      </template>

      <template v-else-if="screen === 'review'">
        <p v-if="externalRequest || paymentIntent" role="note" class="external-request-banner">
          External payment request — verify the recipient and amount carefully
        </p>
        <div v-if="paymentIntent?.origin || paymentIntent?.memo || paymentIntent?.chainId" class="wallet-setting" data-testid="payment-intent-context">
          <p v-if="paymentIntent.origin" class="small">
            <span class="muted">Requested by:</span> <strong dir="ltr">{{ paymentIntent.origin }}</strong>
          </p>
          <p v-if="paymentIntent.memo" class="small">
            <span class="muted">Memo:</span> <strong>{{ paymentIntent.memo }}</strong>
          </p>
          <p v-if="paymentIntent.chainId" class="small muted mono">
            Network: {{ paymentIntent.chainId }}
          </p>
        </div>
        <BalanceDiffCard
          kind="send"
          :amount-atoms="payment.amountAtoms"
          :fee-atoms="payment.feeAtoms"
        />
        <PaymentDetails :payment="payment" :network="networkName" :contact-label="reviewContactLabel" allow-full-address
          :always-show-address="Boolean(paymentIntent)" />
        <p v-if="priceReference" class="small muted" role="note">
          Estimated reference value: {{ formatXpiUsdEstimate(payment.totalAtoms, priceReference.usdPerXpi) }} USD · Explorer energy-spend reference, not a spot price. Your payment amount and fee are fixed in XPI.
        </p>
        <p v-if="paymentNote.trim()" class="small muted">Private note: {{ paymentNote }} · saved only in this browser</p>
        <p v-if="paymentIntent?.returnTo || paymentIntent?.callback" class="review-reassurance return-notice">
          After sending, Vase will return to <strong dir="ltr">{{ paymentIntent.returnTo?.origin || paymentIntent.origin }}</strong>.
          Confirm only if you recognize this site.
        </p>
        <p class="review-reassurance">One-time payment. The fee is locked before you sign. Confirmed payments cannot be reversed.</p>
        <div class="actions">
          <button type="button" :disabled="chainBusy" @click="send">Pay {{ formatXpi(payment.totalAtoms) }}</button>
          <button v-if="!paymentIntent" type="button" class="secondary" :disabled="busy" @click="show('send')">Edit payment</button>
          <button type="button" class="secondary" :disabled="busy" @click="cancelPaymentIntent">Cancel</button>
        </div>
      </template>

      <template v-else-if="screen === 'history'">
        <p class="small muted">Your sent and received payments appear here as the network indexes them. This history is private to this wallet.</p>
        <p v-if="historyStatus" role="status" class="small muted">{{ historyStatus }}</p>
        <label for="payment-id-filter">Find by transaction ID</label>
        <input id="payment-id-filter" v-model="paymentId" type="search" spellcheck="false"
          autocomplete="off" autocapitalize="off" placeholder="Paste 64-character transaction ID…" @input="hasFilteredPayments = true">
        <label v-if="savedContacts.length" for="payment-contact-filter">Filter by contact</label>
        <UiSelect
          v-if="savedContacts.length"
          id="payment-contact-filter"
          v-model="contactFilterValue"
          class="vase-full-select"
          aria-label="Filter by contact"
          :options="contactFilterOptions"
        />
        <ActivityList v-if="paginatedPayments.items && (paginatedPayments.items.length || (historyFresh && !normalizedPaymentId))"
          :records="paginatedPayments.items" :tip-height="tipHeight" :unresolved-payment="unresolved" :contacts="contactsByAddress" :notes="notesByTxid" :format-txid="displayTxid" @open="openReceipt" @pay-again="payAgain" />
        <div
          v-if="paginatedPayments.hasMore"
          ref="ledgerSentinelRef"
          class="ledger-sentinel"
          aria-hidden="true"
        ></div>
        <div v-if="paginatedPayments.items?.length" class="ledger-footer">
          <p class="small muted">Showing {{ paginatedPayments.items.length }} of {{ visiblePayments.length }} payments.</p>
          <button v-if="paginatedPayments.hasMore" type="button" class="text-button" @click="showMorePayments">Load more</button>
        </div>
      </template>

      <section v-else-if="screen === 'plugins'" class="plugins-screen" aria-label="Browser plugins">
        <p class="small muted">Install a lightweight Vase launcher plugin in your desktop browser for one-click access to your Lotus (XPI) wallet.</p>
        <ul class="plugin-cards">
          <li v-for="pkg in pluginPackages" :key="pkg.id" class="plugin-card">
            <div class="plugin-card-header">
              <h2>{{ pkg.name }}</h2>
              <a class="plugin-download-btn" :href="pkg.href" :download="pkg.filename">Download {{ pkg.filename }}</a>
            </div>
            <ol class="plugin-steps">
              <li v-for="(step, idx) in pkg.steps" :key="idx" class="small muted">{{ step }}</li>
            </ol>
          </li>
        </ul>
      </section>

      <section v-else-if="screen === 'more'" class="more-menu" aria-label="More options">
        <template v-if="hasAccountPanel && activeWalletId">
          <p class="more-section-heading">Wallets</p>
          <div class="more-group more-wallets-card" data-testid="more-wallets-section">
            <div class="more-wallets-header">
              <span class="more-row-title">{{ activeWalletName }}</span>
              <span class="wallet-menu-badge">Active</span>
            </div>
            <p v-if="walletSwitchError" class="error small" role="alert">{{ walletSwitchError }}</p>
            <div v-if="canQuickSwitch && visibleAccountWallets.length > 1" class="more-wallets-list">
              <button
                v-for="item in visibleAccountWallets.filter((row) => row.scope.WalletID !== activeWalletId)"
                :key="item.scope.WalletID"
                type="button"
                class="more-wallet-switch-row"
                data-testid="more-wallet-switch-btn"
                :disabled="walletSwitching || busy || externalBusy"
                @click="selectWalletFromMenu(item)"
              >
                <span class="more-row-text" :title="item.defaultAddress || item.scope.WalletID">
                  <span class="more-row-title">{{ walletLabel(item) }}</span>
                  <span class="more-row-subtitle">{{ walletSubLabel(item) }}</span>
                </span>
                <span class="more-status-pill">Switch</span>
              </button>
            </div>
            <div v-if="pendingUnbackedSwitch" class="wallet-menu-confirm">
              <p class="small wallet-menu-warn">Current wallet isn’t backed up yet (it will be archived locally). Switch to <strong>{{ walletLabel(pendingUnbackedSwitch) }}</strong>?</p>
              <div class="wallet-menu-confirm-actions">
                <button type="button" class="secondary" @click="pendingUnbackedSwitch = null">Cancel</button>
                <button type="button" data-testid="more-wallet-confirm-unbacked" @click="selectWalletFromMenu(pendingUnbackedSwitch)">Switch anyway</button>
              </div>
            </div>
          </div>
        </template>
        <p class="more-section-heading">Wallet &amp; Security</p>
        <div class="more-group">
          <button v-if="hasAccountPanel" type="button" class="more-row" data-testid="more-wallets-btn" @click="openWalletsPage">
            <span class="more-row-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/></svg>
            </span>
            <span class="more-row-text">
              <span class="more-row-title">Wallets</span>
              <span class="more-row-subtitle">{{ effectiveMergedView ? `Merged view · ${visibleAccountWallets.length} wallets` : 'Combined balances, merged view & default receive' }}</span>
            </span>
            <span class="more-row-chevron" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>
            </span>
          </button>

          <button v-if="securitySummary" type="button" class="more-row" @click="show('more-account')">
            <span class="more-row-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/></svg>
            </span>
            <span class="more-row-text">
              <span class="more-row-title">Account &amp; Security</span>
              <span class="more-row-subtitle">{{ securitySummary }}</span>
            </span>
            <span class="more-row-chevron" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>
            </span>
          </button>

          <button type="button" class="more-row" @click="show('more-backup')">
            <span class="more-row-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
            </span>
            <span class="more-row-text">
              <span class="more-row-title">Recovery &amp; Backup</span>
              <span class="more-row-subtitle">Encrypted backup &amp; Recovery Code</span>
            </span>
            <span class="more-row-chevron" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>
            </span>
          </button>

          <button type="button" class="more-row" data-testid="more-pair-device" @click="show('more-pairing')">
            <span class="more-row-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect width="7" height="12" x="2" y="6" rx="1.5"/><rect width="7" height="12" x="15" y="6" rx="1.5"/><path d="M9 12h6"/><path d="m12 9 3 3-3 3"/></svg>
            </span>
            <span class="more-row-text">
              <span class="more-row-title">Pair / Add Device</span>
              <span class="more-row-subtitle">QR + 6-digit PIN via {{ unifiedServerHost }}</span>
            </span>
            <span class="more-row-chevron" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>
            </span>
          </button>

          <button type="button" class="more-row" data-testid="more-passes-coupons" @click="passesOpen = true">
            <span class="more-row-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/><path d="M13 5v2"/><path d="M13 17v2"/><path d="M13 11v2"/></svg>
            </span>
            <span class="more-row-text">
              <span class="more-row-title">Passes &amp; Coupons</span>
              <span class="more-row-subtitle">{{ activePassesCount > 0 ? `${activePassesCount} verified ${activePassesCount === 1 ? 'pass' : 'passes'}` : 'Per-origin merchant coupons' }}</span>
            </span>
            <span v-if="activePassesCount > 0" class="more-status-pill">
              {{ activePassesCount }}
            </span>
            <span class="more-row-chevron" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>
            </span>
          </button>

          <button type="button" class="more-row" @click="show('more-shipping')">
            <span class="more-row-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>
            </span>
            <span class="more-row-text">
              <span class="more-row-title">Shipping &amp; Contact</span>
              <span class="more-row-subtitle">{{ shippingName || 'Encrypted checkout details' }}</span>
            </span>
            <span class="more-row-chevron" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>
            </span>
          </button>
        </div>

        <p class="more-section-heading">Notifications</p>
        <div class="more-group">
          <button type="button" class="more-row" data-testid="more-notifications" @click="show('more-notifications')">
            <span class="more-row-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>
            </span>
            <span class="more-row-text">
              <span class="more-row-title">Notifications &amp; Coarse Location</span>
              <span class="more-row-subtitle">Local alerts &amp; teleportation protection</span>
            </span>
            <span class="more-row-chevron" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>
            </span>
          </button>
        </div>

        <p class="more-section-heading">More</p>
        <div v-if="miningEnabled || showExtensionsEntry || showAppInstallEntry" class="more-group">
          <button
            v-if="miningEnabled"
            type="button"
            class="more-row"
            :disabled="!walletReady || busy"
            @click="show('mine')"
          >
            <span class="more-row-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 5.5 18.5 9.5"/><path d="M13 4a7 7 0 0 1 7 7"/><path d="m14.5 9.5-9 9"/><path d="M4 17l3 3"/></svg>
            </span>
            <span class="more-row-text">
              <span class="more-row-title">Mine</span>
              <span class="more-row-subtitle">{{ miningSubtitle }}</span>
            </span>
            <span v-if="miningActive" class="more-status-pill more-status-pill--active">
              <span class="more-status-dot" aria-hidden="true"></span>
              {{ miningHashRate || 'Active' }}
            </span>
            <span class="more-row-chevron" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>
            </span>
          </button>

          <button
            v-if="showExtensionsEntry"
            type="button"
            class="more-row"
            @click="show('plugins')"
          >
            <span class="more-row-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/></svg>
            </span>
            <span class="more-row-text">
              <span class="more-row-title">Browser extensions</span>
              <span class="more-row-subtitle">Chrome, Firefox &amp; Safari</span>
            </span>
            <span class="more-row-chevron" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>
            </span>
          </button>

          <button v-if="showAppInstallEntry" type="button" class="more-row" @click="show('more-install')">
            <span class="more-row-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/></svg>
            </span>
            <span class="more-row-text">
              <span class="more-row-title">App installation</span>
              <span class="more-row-subtitle">Add Vase to your device</span>
            </span>
            <span class="more-row-chevron" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>
            </span>
          </button>
        </div>

        <div class="more-group">
          <button type="button" class="more-row" data-testid="more-network-server" @click="show('more-network')">
            <span class="more-row-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/></svg>
            </span>
            <span class="more-row-text">
              <span class="more-row-title">Network &amp; Server</span>
              <span class="more-row-subtitle">{{ unifiedServerHost }} · {{ networkLabel }}</span>
            </span>
            <span class="more-row-chevron" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>
            </span>
          </button>

          <a class="more-row" :href="SUPPORT_LOTUS_URL" target="_blank" rel="noopener noreferrer" data-testid="more-support-lotus">
            <span class="more-row-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21.2l7.8-7.8 1-1a5.5 5.5 0 0 0 0-7.8z"/></svg>
            </span>
            <span class="more-row-text">
              <span class="more-row-title">Support Lotus</span>
              <span class="more-row-subtitle">Help fund the wallet, node &amp; Explorer</span>
            </span>
            <span class="more-row-chevron" aria-hidden="true">↗</span>
          </a>

          <button type="button" class="more-row" data-testid="more-help-community" @click="show('more-help')">
            <span class="more-row-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></svg>
            </span>
            <span class="more-row-text">
              <span class="more-row-title">Help &amp; Community</span>
              <span class="more-row-subtitle">Help, website &amp; community</span>
            </span>
            <span class="more-row-chevron" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>
            </span>
          </button>

          <button type="button" class="more-row more-row--danger" :disabled="busy || externalBusy" @click="emit('lock-wallet')">
            <span class="more-row-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/></svg>
            </span>
            <span class="more-row-text">
              <span class="more-row-title">Lock wallet</span>
              <span class="more-row-subtitle">Lock this wallet on this device</span>
            </span>
          </button>
        </div>
      </section>

      <section v-else-if="screen === 'more-shipping'" class="exact-balance-card shipping-profile-card" aria-label="Shipping and contact details">
        <p class="small">Stored encrypted in your local Vase vault. Shared only off-chain when you approve a checkout.</p>
        <form class="shipping-profile-form" autocomplete="on" @submit.prevent="saveShippingProfile">
          <div class="shipping-field">
            <label for="settings-shipping-name">Full name</label>
            <input id="settings-shipping-name" v-model="shippingName" type="text" autocomplete="name" placeholder="Jane Doe" :disabled="shippingBusy">
          </div>
          <div class="shipping-row shipping-row-contact">
            <div class="shipping-field">
              <label for="settings-shipping-email">Email</label>
              <input id="settings-shipping-email" v-model="shippingEmail" type="email" autocomplete="email" placeholder="you@example.com" :disabled="shippingBusy">
            </div>
            <div class="shipping-field">
              <label for="settings-shipping-phone">Phone</label>
              <input id="settings-shipping-phone" v-model="shippingPhone" type="tel" autocomplete="tel" placeholder="+1 555 0100" :disabled="shippingBusy">
            </div>
          </div>
          <div class="shipping-row shipping-row-street">
            <div class="shipping-field">
              <label for="settings-shipping-line1">Street address</label>
              <input id="settings-shipping-line1" v-model="shippingLine1" type="text" autocomplete="address-line1" placeholder="123 Main St" :disabled="shippingBusy">
            </div>
            <div class="shipping-field">
              <label for="settings-shipping-line2">Apt / Suite</label>
              <input id="settings-shipping-line2" v-model="shippingLine2" type="text" autocomplete="address-line2" placeholder="Optional" :disabled="shippingBusy">
            </div>
          </div>
          <div class="shipping-row shipping-row-locality">
            <div class="shipping-field">
              <label for="settings-shipping-city">City</label>
              <input id="settings-shipping-city" v-model="shippingCity" type="text" autocomplete="address-level2" :disabled="shippingBusy">
            </div>
            <div class="shipping-field">
              <label for="settings-shipping-region">State / Region</label>
              <input id="settings-shipping-region" v-model="shippingRegion" type="text" autocomplete="address-level1" :disabled="shippingBusy">
            </div>
            <div class="shipping-field">
              <label for="settings-shipping-postal">Postal code</label>
              <input id="settings-shipping-postal" v-model="shippingPostalCode" type="text" autocomplete="postal-code" :disabled="shippingBusy">
            </div>
          </div>
          <div class="shipping-row shipping-row-country">
            <div class="shipping-field">
              <label for="settings-shipping-country">Country</label>
              <input id="settings-shipping-country" v-model="shippingCountry" type="text" maxlength="2" autocomplete="country" placeholder="US" :disabled="shippingBusy">
            </div>
          </div>
          <p v-if="shippingError" role="alert" class="error small">{{ shippingError }}</p>
          <p v-if="shippingStatus" role="status" class="small muted">{{ shippingStatus }}</p>
          <div class="actions">
            <button type="submit" class="secondary" :disabled="shippingBusy">Save details</button>
            <button type="button" class="text-button" :disabled="shippingBusy" @click="clearShippingProfile">Clear</button>
          </div>
        </form>
      </section>

      <WalletsManager
        v-else-if="screen === 'more-wallets'"
        :wallets="walletManagerRows"
        :combined-balance="combinedWalletBalance"
        :merged-view="multiWalletPrefs.mergedView"
        :can-manage="canQuickSwitch"
        :loading="multiWalletLoading"
        :busy="busy || externalBusy || walletSwitching"
        :consolidating-id="consolidatingWalletId"
        :status-message="multiWalletStatus"
        :error-message="multiWalletError"
        :format-xpi="formatWholeXpi"
        @update:merged-view="setMergedView"
        @set-default-receive="setDefaultReceiveWallet"
        @switch-wallet="selectWalletFromMenu"
        @consolidate-wallet="consolidateWalletToDefault"
        @refresh="syncSecondaryWallets"
        @open-account="show('more-account')"
      />

      <template v-else-if="screen === 'more-account'">
        <slot name="settings-account" />
      </template>

      <template v-else-if="screen === 'more-backup'">
        <slot name="settings-backup" />
      </template>

      <section v-else-if="screen === 'more-pairing'" class="exact-balance-card" aria-label="Pair or add device">
        <WalletPairing
          :mode="activePairEntry ? 'receive' : 'send'"
          :seed="seed"
          :checkpoint="checkpoint"
          :initial-pair-entry="activePairEntry"
          :contacts="contactsByAddress"
          :shipping-profile="pairingShippingProfile"
          :password-recipes-vault="pairingPasswordRecipesVault"
          :server-origin="unifiedServerOrigin"
        />
      </section>

      <section v-else-if="screen === 'more-notifications'" class="network-status-screen" aria-label="Notifications">
        <WalletSettingsPanel section="notifications" />
      </section>

      <section v-else-if="screen === 'more-install'" class="exact-balance-card app-install-card" aria-label="Install Vase app">
        <p class="small">Add Vase to your home screen or Dock for quick access to your Lotus (XPI) wallet.</p>
        <div v-if="pwaInstall.canNativePrompt.value" class="mobile-install-actions">
          <button type="button" @click="pwaInstall.promptInstall()">Install app</button>
        </div>
        <p v-else role="status" class="small install-instructions-inline">{{ pwaInstall.instructions }}</p>
      </section>

      <section v-else-if="screen === 'more-network'" class="network-status-screen" aria-label="Network and server">
        <section v-if="balance !== undefined" class="exact-balance-card network-compact-card" aria-label="Exact on-chain balance">
          <p class="small muted">Exact on-chain accounting</p>
          <p class="exact-balance-value"><strong>{{ formatGroupedExactXpi(balance) }}</strong> spendable</p>
          <p v-if="immatureBalance > 0n" class="small muted">+ {{ formatGroupedExactXpi(immatureBalance) }} maturing (coinbase)</p>
        </section>
        <section class="exact-balance-card network-compact-card" aria-label="Network details">
          <div class="network-card-header">
            <label for="vase-network-select" class="small muted network-select-label">Connected network</label>
            <a v-if="explorerOrigin" class="explorer-link small" :href="explorerOrigin" target="_blank" rel="noopener noreferrer">Explorer ↗</a>
          </div>
          <UiSelect
            id="vase-network-select"
            class="network-select"
            aria-label="Connected Lotus network"
            data-testid="more-network-select"
            :model-value="selectedNetworkOptionValue"
            :options="networkSelectorOptions"
            :disabled="chainBusy || props.networkLocked || childWorking"
            @update:model-value="onMoreNetworkChange($event)"
          />
          <p class="sr-only">{{ activeNetworkDisplayName }}</p>
        </section>
        <WalletSettingsPanel section="server" @server-change="unifiedServerOrigin = $event" />
      </section>

      <section v-else-if="screen === 'more-help'" class="network-status-screen" aria-label="Help and community">
        <WalletSettingsPanel section="help" />
      </section>

      <template v-else-if="screen === 'receipt'">
        <header class="receipt-hero">
          <p
            v-if="receiptHero"
            class="receipt-hero-amount"
            :class="`receipt-hero-amount--${receiptHero.tone}`"
            data-testid="receipt-hero-amount"
          >{{ receiptHero.sign }}{{ receiptHero.amount }}</p>
          <p role="status" class="receipt-status" :class="receiptStatusClass">
            <span v-if="!receipt.record?.maturing && (receipt.status === 'pending' || receipt.status === 'confirmed')" :key="receipt.status" class="payment-check" aria-hidden="true">✓</span>
            {{ receiptStatusLabel }}
          </p>
          <a v-if="manualCheckoutReturn" class="receipt-checkout-link" :href="manualCheckoutReturn">Return to merchant</a>
        </header>

        <SnowstormStepper
          :progress="receiptSnowstormProgress"
          :live="receiptSnowstormProgress.shouldPoll"
        />

        <dl class="receipt-card" data-testid="receipt-card">
          <div class="receipt-row">
            <dt>Status</dt>
            <dd>{{ receiptStatusLabel }}</dd>
          </div>
          <div v-if="receiptTime.full" class="receipt-row">
            <dt>Date</dt>
            <dd><time :datetime="receiptTime.iso">{{ receiptTime.full }}</time></dd>
          </div>
          <div v-if="receipt.payment?.recipient" class="receipt-row receipt-row--stack">
            <dt>Recipient</dt>
            <dd class="receipt-recipient-value">
              <span v-if="receiptContactLabel" class="receipt-contact-name">{{ receiptContactLabel }}</span>
              <CompactAddress v-if="!receiptShowFullRecipient" :address="receipt.payment.recipient" />
              <code v-else class="receipt-full-address">{{ receipt.payment.recipient }}</code>
              <button
                type="button"
                class="text-button receipt-address-toggle"
                :aria-expanded="receiptShowFullRecipient"
                @click="receiptShowFullRecipient = !receiptShowFullRecipient"
              >{{ receiptShowFullRecipient ? 'Show shortened address' : 'Show full address' }}</button>
            </dd>
          </div>
          <div v-if="receipt.payment" class="receipt-row">
            <dt>Network</dt>
            <dd>{{ networkName }}</dd>
          </div>
          <div v-if="receiptFeeAtoms !== null" class="receipt-row">
            <dt>Network fee</dt>
            <dd class="receipt-num">{{ formatGroupedExactXpi(receiptFeeAtoms) }}</dd>
          </div>
          <div v-if="receipt.payment" class="receipt-row receipt-row--total">
            <dt>Total debit</dt>
            <dd class="receipt-num">{{ formatGroupedExactXpi(receipt.payment.totalAtoms) }}</dd>
          </div>
          <div class="receipt-row receipt-row--txid">
            <dt>Transaction ID</dt>
            <dd class="receipt-txid-cell">
              <data
                id="live-txid"
                ref="receiptIdField"
                class="receipt-txid-code"
                :value="receiptDisplayTxid"
                :title="receiptDisplayTxid"
              ><span class="receipt-txid-head">{{ receiptDisplayTxid.length > 12 ? receiptDisplayTxid.slice(0, -8) : receiptDisplayTxid }}</span><span v-if="receiptDisplayTxid.length > 12" class="receipt-txid-tail">{{ receiptDisplayTxid.slice(-8) }}</span></data>
              <span class="receipt-txid-actions">
                <button
                  type="button"
                  class="receipt-icon-btn"
                  aria-label="Copy transaction ID"
                  title="Copy transaction ID"
                  @click="copyTransactionId"
                >
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
                  </svg>
                </button>
                <a
                  v-if="receiptUrl"
                  class="receipt-explorer-link"
                  :href="receiptUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                  :title="hostedPayments ? 'Open in explorer' : 'Open in private explorer'"
                >Explorer ↗</a>
                <button
                  v-if="receiptUrl"
                  type="button"
                  class="receipt-icon-btn"
                  aria-label="Copy explorer link"
                  title="Copy explorer link"
                  @click="copyExplorerLink"
                >
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>
                    <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>
                  </svg>
                </button>
              </span>
            </dd>
          </div>
        </dl>
        <p role="status" class="inline-status small muted">{{ copyStatus }}</p>
        <p v-if="receipt.record?.purpose === 'coin-renewal'" class="small muted receipt-note-banner" data-testid="receipt-funds-refreshed">{{ refreshedLine(receipt.record.fee ?? 0n) }}</p>
        <p v-else-if="receipt.record?.purpose === 'wallet-transfer'" class="small muted receipt-note-banner">Moved {{ formatXpi(receipt.record.moved) }} between your wallets. Cost: {{ formatXpi(receipt.record.fee) }}.</p>
        <p v-else-if="receipt.record?.purpose === 'expired-claim'" class="small muted receipt-note-banner">{{ activityCopy.claimedDetail }}</p>
        <p v-else-if="receipt.record?.valueKind === 'net-wallet-debit'" class="small muted receipt-note-banner">This amount includes any network fee. The original payment details were stored in the sender’s browser.</p>
        <p v-else-if="!receipt.payment && receipt.record?.direction === 'sent' && !receipt.record?.purpose" class="small muted receipt-note-banner">Actual fee unavailable. Refresh to check the payment.</p>
        <form v-if="receipt.record?.direction === 'sent' && !receipt.record?.purpose" class="receipt-contact-form" @submit.prevent="saveReceiptNote">
          <label for="receipt-note">Private note <span class="muted">(only in this browser)</span></label>
          <div class="receipt-contact-row"><input id="receipt-note" v-model="receiptNote" type="text" :maxlength="NOTE_MAX_LENGTH" placeholder="Dinner" :disabled="busy">
            <button type="submit" class="secondary" :disabled="busy">Save note</button></div>
          <p v-if="noteStatus" class="small muted" role="status">{{ noteStatus }}</p>
        </form>
        <div v-if="saveContactPrompt && saveContactPrompt.source === 'receipt'" class="save-contact-prompt-card" data-testid="post-send-save-contact">
          <div class="save-contact-prompt-header">
            <div>
              <h3>Save to Contacts?</h3>
              <p class="small muted">Keep this Payment Code handy for future private payments.</p>
            </div>
            <button type="button" class="text-button" @click="closeSaveContactPrompt">Not now</button>
          </div>
          <div v-if="savedContacts.length > 0" class="save-contact-mode-toggle" role="tablist" aria-label="Save contact option">
            <button
              type="button"
              role="tab"
              :aria-selected="saveContactPrompt.mode === 'new'"
              :class="['save-contact-mode-btn', { active: saveContactPrompt.mode === 'new' }]"
              @click="saveContactPrompt.mode = 'new'"
            >Create new contact</button>
            <button
              type="button"
              role="tab"
              :aria-selected="saveContactPrompt.mode === 'attach'"
              :class="['save-contact-mode-btn', { active: saveContactPrompt.mode === 'attach' }]"
              @click="saveContactPrompt.mode = 'attach'"
            >Attach to existing</button>
          </div>
          <form class="save-contact-prompt-form" @submit.prevent="submitSaveContactPrompt">
            <template v-if="saveContactPrompt.mode === 'new'">
              <label for="save-prompt-name">Contact name</label>
              <input
                id="save-prompt-name"
                v-model="saveContactPrompt.newName"
                type="text"
                :maxlength="CONTACT_LABEL_MAX_LENGTH"
                autocomplete="off"
                placeholder="e.g. Alice"
                required
              >
            </template>
            <template v-else>
              <label for="save-prompt-existing">Existing contact</label>
              <UiSelect
                id="save-prompt-existing"
                v-model="saveContactPrompt.attachTargetAddress"
                class="vase-full-select"
                aria-label="Existing contact"
                :options="attachContactOptions"
              />
            </template>
            <p v-if="saveContactPromptStatus" role="alert" class="error small">{{ saveContactPromptStatus }}</p>
            <div class="save-contact-prompt-actions">
              <button type="submit">{{ saveContactPrompt.mode === 'attach' ? 'Attach Payment Code' : 'Save contact' }}</button>
              <button type="button" class="secondary" @click="closeSaveContactPrompt">Cancel</button>
            </div>
          </form>
        </div>
        <div v-if="receipt.payment?.recipient" class="receipt-contact-section">
          <div v-if="!showReceiptContactForm && !receiptContactLabel" class="receipt-save-contact-banner">
            <span class="small muted">Recipient not in Contacts</span>
            <button
              type="button"
              class="secondary receipt-save-contact-btn"
              :disabled="busy"
              @click="openAddContactForAddress(receipt.payment.recipient)"
            >
              Add contact
            </button>
          </div>
          <div v-else-if="!showReceiptContactForm && receiptContactLabel" class="receipt-save-contact-banner">
            <span class="small">Saved contact: <strong>{{ receiptContactLabel }}</strong></span>
            <span class="receipt-saved-contact-actions">
              <button type="button" class="text-button" :disabled="busy" @click="openReceiptContactForm">Edit</button>
              <button type="button" class="text-button" :disabled="busy" @click="clearReceiptContact">Remove</button>
            </span>
          </div>
          <form v-else class="receipt-contact-form" @submit.prevent="saveReceiptContact">
            <label for="receipt-contact-nickname">Save as contact <span class="muted">(private to this browser)</span></label>
            <div class="receipt-contact-row">
              <input id="receipt-contact-nickname" ref="receiptContactInputRef" v-model="receiptNickname" type="text" :maxlength="CONTACT_LABEL_MAX_LENGTH"
                autocomplete="off" placeholder="e.g. Mom, Coffee Shop" :disabled="busy">
              <button type="submit" class="secondary" :disabled="busy || !receiptNickname.trim()">{{ receiptContactLabel ? 'Update' : 'Save' }}</button>
              <button type="button" class="text-button" :disabled="busy" @click="showReceiptContactForm = false">Cancel</button>
            </div>
          </form>
          <p v-if="contactStatus" role="status" class="inline-status small muted">{{ contactStatus }}</p>
        </div>
        <div
          v-if="receipt.record?.direction === 'sent' && receipt.record?.recipient && !receipt.record?.purpose && receipt.record?.valueKind !== 'net-wallet-debit' && !receiptIsGiftLink"
          class="actions receipt-actions"
        >
          <button
            type="button"
            :disabled="busy || !!unresolved"
            @click="payAgain(receipt.record)"
          >Pay again</button>
        </div>
      </template>
    </section>

    <section v-if="miningEnabled && miningVisited && WalletMining" v-show="screen === 'mine'" class="panel mining-panel" aria-labelledby="live-heading">
      <component
        :is="WalletMining"
        :address="miningAddress"
        :checkpoint="props.checkpoint"
        :network-name="networkName"
        :mining-payouts="miningPayouts"
        :tip-height="tipHeight"
        @mining-status="onMiningStatus"
        @pool-block="() => void sync({ background: true })"
      />
    </section>
    </div>
    </div>

    <RainSheet
      :open="rainOpen"
      :wallet="wallet"
      :chain="paymentChain"
      :spendable-atoms="balance ?? 0n"
      :contacts="savedContacts"
      :price-reference="priceReference"
      :sender-name="shippingName"
      :sender-payment-code="paymentCodeAddress"
      :sender-keys="getWalletPaymentCodeKeys()"
      :checkpoint="props.checkpoint"
      :payreq-server-origin="payreqServerOrigin"
      :busy="busy"
      :format-txid="displayTxid"
      @working="rainWorking = $event"
      @close="rainOpen = false"
      @complete="() => void sync()"
    />

    <GiftClaimView
      :open="giftOpen"
      :mode="giftMode"
      :parsed-claim="props.claimEntry?.parsed ?? null"
      :claim-error="props.claimEntry?.error ?? ''"
      :wallet="wallet"
      :chain="paymentChain"
      :seed="props.seed"
      :checkpoint="props.checkpoint"
      :spendable-atoms="balance ?? 0n"
      :price-reference="priceReference"
      :initial-amount="amount"
      :initial-note="paymentNote"
      :sender-payment-code="paymentCodeAddress"
      :sender-name="shippingName"
      :sender-keys="getWalletPaymentCodeKeys()"
      :payreq-server-origin="payreqServerOrigin"
      :busy="busy"
      @working="giftWorking = $event"
      @close="(detail) => { giftOpen = false; refreshPendingOutgoingGifts(); if (giftMode === 'claim') emit('consume-claim-entry'); if (detail?.returnHome) void show('home'); }"
      @switch-mode="(nextMode) => { giftMode = nextMode; }"
      @complete="() => { refreshContacts(); notesByTxid = getNotesMap(props.checkpoint); refreshPendingOutgoingGifts(); if (giftMode === 'claim') emit('consume-claim-entry'); void sync(); }"
    />

    <PassesDrawer
      :open="passesOpen"
      @close="passesOpen = false"
      @change="refreshPassesCount"
    />

    <UiDrawer
      v-if="inboxOpen"
      :open="inboxOpen"
      side="right"
      flush
      teleport
      :width="420"
      title="Inbox"
      aria-label="Inbox"
      close-label="Close inbox"
      data-testid="inbox-drawer"
      @close="closeInboxDrawer"
    >
      <template #header-actions>
        <button
          type="button"
          class="text-button"
          :disabled="inboxLoading"
          @click="refreshInbox({ background: false })"
        >{{ inboxLoading ? 'Refreshing…' : 'Refresh' }}</button>
      </template>

      <p v-if="inboxError" role="alert" class="error small inbox-drawer-error">{{ inboxError }}</p>

      <div class="inbox-drawer-body">
        <section class="inbox-section" aria-label="Needs Action">
          <h3 class="inbox-section-title">Needs Action</h3>
          <p v-if="inboxNeedsAction.length === 0" class="small muted inbox-empty-note">No pending payment requests.</p>
          <ul v-else class="inbox-list">
            <li v-for="item in inboxNeedsAction" :key="item.id" class="inbox-card">
              <div class="inbox-card-top">
                <strong class="inbox-card-title">{{ item.title }}</strong>
                <span v-if="item.senderVerified" class="inbox-verified-badge" title="Verified sender signature">Verified</span>
              </div>
              <p v-if="hasInboxAmount(item)" class="inbox-card-amount">{{ formatXpi(item.amountSats) }}</p>
              <p v-if="item.memo" class="small inbox-card-memo">{{ item.memo }}</p>
              <div class="inbox-card-actions">
                <button type="button" class="inbox-pay-btn" @click="payInboxRequest(item)">Pay</button>
                <button type="button" class="secondary" @click="dismissInboxItem(item)">Decline</button>
                <button type="button" class="text-button danger-text-btn" @click="blockInboxSender(item)">Block</button>
              </div>
            </li>
          </ul>
        </section>

        <section class="inbox-section" aria-label="Updates">
          <h3 class="inbox-section-title">Updates</h3>
          <p v-if="inboxUpdates.length === 0" class="small muted inbox-empty-note">No recent payment updates.</p>
          <ul v-else class="inbox-list">
            <li v-for="item in inboxUpdates" :key="item.id" class="inbox-card">
              <div class="inbox-card-top">
                <strong class="inbox-card-title">{{ item.title }}</strong>
                <span v-if="item.senderVerified" class="inbox-verified-badge" title="Verified sender signature">Verified</span>
              </div>
              <p v-if="hasInboxAmount(item)" class="inbox-card-amount">{{ formatXpi(item.amountSats) }}</p>
              <p v-if="item.memo" class="small inbox-card-memo">{{ item.memo }}</p>
              <div class="inbox-card-actions">
                <button
                  v-if="item.senderPaymentCode && !isKnownContact(item.senderPaymentCode)"
                  type="button"
                  class="secondary"
                  @click="addInboxSenderToContacts(item)"
                >Add to Contacts</button>
                <button type="button" class="text-button" @click="dismissInboxItem(item)">Dismiss</button>
                <button type="button" class="text-button danger-text-btn" @click="blockInboxSender(item)">Block</button>
              </div>
            </li>
          </ul>
        </section>
      </div>
    </UiDrawer>

    <UiDialog
      :open="Boolean(saveContactPrompt && saveContactPrompt.source === 'inbox')"
      title="Save to Contacts"
      size="sm"
      hide-header
      content-class="save-contact-dialog"
      @update:open="(next) => { if (!next) closeSaveContactPrompt(); }"
    >
      <div v-if="saveContactPrompt" class="save-contact-modal save-contact-modal--dialog" data-testid="inbox-save-contact-dialog">
        <div class="save-contact-prompt-header">
          <div>
            <h3>Save to Contacts?</h3>
            <p class="small muted">{{ truncateContactAddress(saveContactPrompt.address, 12, 8) }}</p>
          </div>
          <button type="button" class="text-button" @click="closeSaveContactPrompt">Close</button>
        </div>
        <div v-if="savedContacts.length > 0" class="save-contact-mode-toggle" role="tablist" aria-label="Save contact option">
          <button
            type="button"
            role="tab"
            :aria-selected="saveContactPrompt.mode === 'new'"
            :class="['save-contact-mode-btn', { active: saveContactPrompt.mode === 'new' }]"
            @click="saveContactPrompt.mode = 'new'"
          >Create new contact</button>
          <button
            type="button"
            role="tab"
            :aria-selected="saveContactPrompt.mode === 'attach'"
            :class="['save-contact-mode-btn', { active: saveContactPrompt.mode === 'attach' }]"
            @click="saveContactPrompt.mode = 'attach'"
          >Attach to existing</button>
        </div>
        <form class="save-contact-prompt-form" @submit.prevent="submitSaveContactPrompt">
          <template v-if="saveContactPrompt.mode === 'new'">
            <label for="inbox-save-prompt-name">Contact name</label>
            <input
              id="inbox-save-prompt-name"
              v-model="saveContactPrompt.newName"
              type="text"
              :maxlength="CONTACT_LABEL_MAX_LENGTH"
              autocomplete="off"
              placeholder="e.g. Alice"
              required
            >
          </template>
          <template v-else>
            <label for="inbox-save-prompt-existing">Existing contact</label>
            <UiSelect
              id="inbox-save-prompt-existing"
              v-model="saveContactPrompt.attachTargetAddress"
              class="vase-full-select"
              aria-label="Existing contact"
              :options="attachContactOptions"
            />
          </template>
          <p v-if="saveContactPromptStatus" role="alert" class="error small">{{ saveContactPromptStatus }}</p>
          <div class="save-contact-prompt-actions">
            <button type="submit">{{ saveContactPrompt.mode === 'attach' ? 'Attach Payment Code' : 'Save contact' }}</button>
            <button type="button" class="secondary" @click="closeSaveContactPrompt">Cancel</button>
          </div>
        </form>
      </div>
    </UiDialog>
  </main>
</template>

<style scoped>
/* Full-bleed PairAmour/Rapture-style app shell */
.vase-shell {
  width: 100%;
  max-width: none;
  margin: 0;
  padding: 0;
  min-block-size: calc(100dvh - var(--vase-notice-block, 0px));
  background: #0c1018;
  display: flex;
  flex-direction: column;
}
.vase-workspace {
  flex: 1 1 auto;
  min-inline-size: 0;
  min-block-size: 0;
  display: flex;
  flex-direction: column;
}
.vase-body {
  flex: 1 1 auto;
  min-inline-size: 0;
  min-block-size: 0;
  padding-block-end: calc(7.5rem + env(safe-area-inset-bottom, 0px));
}

/* Mobile fixed bottom tab bar (switches to left icon rail on desktop) */
.vase-rail {
  position: fixed;
  z-index: 30;
  inset-inline: 0;
  inset-block-end: 0;
  background: rgba(15, 20, 31, 0.96);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border-top: 1px solid var(--border-subtle);
  padding: .3rem .4rem calc(.35rem + env(safe-area-inset-bottom));
}
.vase-rail-brand { display: none; }
.vase-rail-footer { display: none; }
.vase-nav {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  justify-items: center;
  align-items: center;
  gap: .2rem;
  max-width: 28rem;
  margin: 0 auto;
}
.nav-item .nav-icon {
  position: relative;
}
.nav-mining-dot {
  position: absolute;
  top: .12rem;
  right: .22rem;
  width: .45rem;
  height: .45rem;
  border-radius: 50%;
  background: #34d399;
  box-shadow: 0 0 0 2px #0f141f;
}
.mobile-install-actions { margin-top: .5rem; }
.install-instructions-inline {
  margin-top: .5rem;
  padding: .65rem .85rem;
  border-radius: .65rem;
  background: rgba(232, 93, 153, 0.12);
  border: 1px solid rgba(244, 114, 182, 0.32);
  color: #fbcfe8;
}
.vase-nav .nav-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: .2rem;
  width: min(100%, 58px);
  height: 52px;
  min-width: 44px;
  min-block-size: 52px;
  padding: .25rem .15rem;
  border: 0;
  border-radius: .75rem;
  background: transparent;
  color: var(--text-secondary);
  font-size: .68rem;
  font-weight: 600;
  letter-spacing: .01em;
  box-shadow: none;
  transition: color 140ms ease, background-color 140ms ease;
}
.vase-nav .nav-item:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.05);
  color: var(--text-primary);
  transform: none;
  box-shadow: none;
}
.vase-nav .nav-item .nav-icon {
  display: inline-grid;
  place-items: center;
  width: 2.15rem;
  height: 1.65rem;
  border-radius: 999px;
  transition: background-color 140ms ease;
}
.vase-nav .nav-item.active {
  color: #f8fafc;
}
.vase-nav .nav-item.active .nav-icon {
  background: rgba(232, 93, 153, 0.22);
  color: #f9a8d4;
}
.vase-nav .nav-label {
  line-height: 1;
  white-space: nowrap;
}

.desktop-wallet-header {
  position: sticky;
  top: 0;
  z-index: 25;
  flex: 0 0 auto;
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: space-between;
  gap: .5rem .65rem;
  min-block-size: 3.35rem;
  padding: max(.6rem, env(safe-area-inset-top)) 1rem .6rem;
  background: rgba(16, 22, 34, 0.94);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border-bottom: 1px solid var(--border-subtle);
}
.desktop-wallet-header > .wallet-brand,
.desktop-wallet-header > .header-screen-nav {
  margin-inline-end: auto;
  min-inline-size: 0;
}
.desktop-wallet-header > .network-pill {
  flex: 0 0 auto;
}
.header-screen-nav {
  display: inline-flex;
  align-items: center;
  gap: .6rem;
  min-inline-size: 0;
  max-inline-size: 100%;
}
.header-back-btn {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  min-width: 36px;
  min-height: 36px;
  padding: 0;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.05);
  color: var(--text-primary);
  border: 1px solid var(--border-subtle);
  box-shadow: none;
  line-height: 1;
}
.header-back-btn svg { display: block; width: 20px; height: 20px; }
.header-back-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.12);
  border-color: var(--border-strong);
  box-shadow: none;
}
.header-screen-title {
  margin: 0;
  font-size: 1.1rem;
  font-weight: 750;
  letter-spacing: -.015em;
  line-height: 1.2;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-inline-size: 0;
}
.header-right {
  display: inline-flex;
  align-items: center;
  gap: .5rem;
  flex: 0 0 auto;
}
#live-heading {
  scroll-margin-top: 6.5rem;
}
@media (max-width: 520px) {
  .desktop-wallet-header {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: .45rem .5rem;
    min-block-size: 0;
    padding: max(.6rem, env(safe-area-inset-top)) .85rem .6rem;
  }
  .desktop-wallet-header > .header-screen-nav,
  .desktop-wallet-header > .wallet-brand {
    grid-column: 1;
    margin-inline-end: 0;
    min-inline-size: 0;
  }
  .header-right {
    grid-column: 2;
    display: inline-flex;
    align-items: center;
    gap: .4rem;
    flex-shrink: 0;
  }
  .desktop-wallet-header > .network-pill {
    grid-column: 1 / -1;
    width: 100%;
    min-inline-size: 0;
    margin: 0;
    justify-content: center;
    text-align: center;
    font-size: .72rem;
    padding: .22rem .6rem;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
}
:global(html[data-ext-mode="sidebar"]) .vase-shell,
:global(html[data-ext-mode="sidepanel"]) .vase-shell,
:global(html[data-ext-mode="popup"]) .vase-shell {
  block-size: calc(100dvh - var(--vase-notice-block, 0px));
  overflow: hidden;
}
:global(html[data-ext-mode="sidebar"]) .vase-workspace,
:global(html[data-ext-mode="sidepanel"]) .vase-workspace,
:global(html[data-ext-mode="popup"]) .vase-workspace {
  flex: 1 1 auto;
  min-block-size: 0;
  overflow: hidden;
}
:global(html[data-ext-mode="sidebar"]) .desktop-wallet-header,
:global(html[data-ext-mode="sidepanel"]) .desktop-wallet-header,
:global(html[data-ext-mode="popup"]) .desktop-wallet-header {
  position: relative;
  top: auto;
  flex: 0 0 auto;
}
:global(html[data-ext-mode="sidebar"]) .vase-body,
:global(html[data-ext-mode="sidepanel"]) .vase-body,
:global(html[data-ext-mode="popup"]) .vase-body {
  flex: 1 1 auto;
  min-block-size: 0;
  overflow-y: auto;
}
.network-pill-select {
  min-width: auto;
  min-height: auto;
  gap: .35rem;
  cursor: pointer;
  background: rgba(16, 185, 129, .1);
  color: inherit;
  font: inherit;
  border: 1px solid rgba(52, 211, 153, .32);
  border-radius: 999px;
  padding: .26rem .75rem;
}
.network-pill-select:disabled {
  opacity: .6;
  cursor: wait;
}
.header-mining-chip {
  display: inline-flex;
  align-items: center;
  gap: .38rem;
  min-height: 30px;
  padding: .22rem .6rem;
  border-radius: 999px;
  border: 1px solid rgba(52, 211, 153, .38);
  background: rgba(16, 185, 129, .14);
  color: #6ee7b7;
  font-size: .78rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
  transition: background .15s ease, border-color .15s ease;
}
.header-mining-chip:hover {
  background: rgba(16, 185, 129, .24);
  border-color: rgba(52, 211, 153, .62);
}
.header-mining-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #34d399;
  box-shadow: 0 0 0 3px rgba(52, 211, 153, .22);
  flex-shrink: 0;
  pointer-events: none;
}
.header-mining-label {
  line-height: 1;
  pointer-events: none;
  user-select: none;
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
  border: 1px solid var(--border-subtle);
  background: rgba(255, 255, 255, 0.04);
  color: var(--text-secondary);
  box-shadow: none;
}
.icon-action-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.09);
  color: var(--text-primary);
}
@keyframes vase-spin { to { transform: rotate(360deg); } }
.icon-action-btn .spinning { animation: vase-spin .9s linear infinite; }
.wallet-brand {
  margin: 0;
  font-size: 1.05rem;
  font-weight: 750;
  letter-spacing: -.015em;
  color: var(--text-primary);
  display: inline-flex;
  align-items: center;
  gap: .45rem;
}
.wallet-brand-icon { display: block; object-fit: contain; }
.brand-divider { color: var(--text-secondary); font-weight: 500; }
.brand-sub { color: var(--text-secondary); font-weight: 600; }
.wallet-network { margin: 0; }
.quick-amounts { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: .45rem; margin: .35rem 0 .8rem; }
.quick-amounts button { min-height: 44px; padding-inline: .3rem; }
.payment-check { display: inline-grid; place-items: center; width: 1.65rem; height: 1.65rem; margin-right: .35rem; border-radius: 50%; color: #07130f; background: #34d399; animation: payment-check-in .32s cubic-bezier(.2, .8, .25, 1.2) both; }
@keyframes payment-check-in { from { transform: scale(.35); opacity: .2; } to { transform: scale(1); opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .payment-check { animation: none; } }
.handle-verified { margin: .35rem 0; color: #34d399; font-size: .88rem; font-weight: 650; }

/* Unified Ledger layout: top balance+actions card followed by full-width infinite-scroll ledger */
.wallet-overview {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 60rem;
  margin: 0 auto;
  padding: 0;
  gap: 0;
}
.overview-card, .recent-payments {
  min-width: 0;
  padding: 1.25rem 1.1rem;
  background: transparent;
  border: 0;
  border-radius: 0;
  box-shadow: none;
  overflow-wrap: break-word;
}
@media (max-width: 440px) {
  .overview-card, .recent-payments {
    padding: 1rem .75rem;
  }
}
.overview-card {
  background: linear-gradient(180deg, rgba(28, 36, 54, 0.52) 0%, rgba(12, 16, 24, 0) 100%);
  border-bottom: 1px solid var(--border-subtle);
}
.ledger-header-top {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}
.ledger-header-actions {
  margin-top: 0;
  flex-shrink: 0;
}
.ledger-toolbar {
  display: flex;
  flex-direction: column;
  gap: .65rem;
  padding-bottom: .75rem;
  margin-bottom: .2rem;
  border-bottom: 1px solid var(--border-subtle);
}
.ledger-toolbar-title {
  display: flex;
  align-items: center;
  gap: .5rem;
}
.ledger-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 1.5rem;
  padding: .08rem .45rem;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid var(--border-subtle);
  font-size: .74rem;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary);
}
.ledger-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: .5rem;
}
.ledger-search-wrap {
  flex: 1 1 12rem;
  min-inline-size: 0;
}
.ledger-search-input {
  width: 100%;
  min-height: 36px;
  padding: .35rem .75rem;
  border-radius: 999px;
  font-size: .84rem;
}
.ledger-contact-select {
  flex: 0 1 11rem;
  min-width: 9rem;
  min-height: 36px;
  padding: .3rem .75rem;
  border-radius: 999px;
  font-size: .82rem;
}
.vase-full-select {
  width: 100%;
}
.ledger-status-msg {
  margin: .5rem 0;
}
.ledger-sentinel {
  width: 100%;
  height: 1px;
}
.ledger-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: .5rem;
  padding: .85rem .5rem .25rem;
  border-top: 1px solid var(--border-subtle);
  margin-top: .25rem;
}
.ledger-footer p { margin: 0; }
.receipt-time {
  margin: .35rem 0 .25rem;
  font-variant-numeric: tabular-nums;
}
.balance-bar {
  min-width: 0;
  max-width: 100%;
}
.balance-bar h1 {
  margin: 0 0 .35rem;
  font-size: .82rem;
  font-weight: 650;
  text-transform: uppercase;
  letter-spacing: .06em;
  color: var(--text-secondary);
}
.live-wallet .balance {
  margin: 0 0 .3rem;
  font-size: clamp(1.75rem, 6.2vw, 2.35rem);
  font-weight: 800;
  letter-spacing: -.025em;
  line-height: 1.15;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.balance-frac {
  opacity: .72;
  font-weight: 650;
}
.balance-unit {
  margin-left: .3rem;
  font-size: .56em;
  font-weight: 700;
  letter-spacing: .04em;
  color: var(--text-secondary);
  vertical-align: baseline;
}
.exact-balance-card {
  display: grid;
  gap: .25rem;
  margin-bottom: 1rem;
  padding: .85rem 1rem;
  border: 1px solid var(--border-subtle);
  border-radius: .9rem;
  background: rgba(255, 255, 255, 0.025);
}
.exact-balance-card p { margin: 0; }
.exact-balance-value { font-variant-numeric: tabular-nums; font-size: .95rem; }
.balance-immature {
  margin: 0 0 .25rem;
  color: #fde68a;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  white-space: normal;
  overflow-wrap: anywhere;
  line-height: 1.35;
  max-width: 100%;
}
.balance-fiat {
  margin: 0 0 .25rem;
  white-space: normal;
  overflow-wrap: anywhere;
}
.wallet-overview .wallet-actions, .home-links {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-start;
  gap: .55rem;
  margin-top: 1rem;
}
.wallet-overview .wallet-actions button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 6.5rem;
  padding: .65rem 1.15rem;
  border-radius: 999px;
  font-weight: 700;
}
.wallet-overview .wallet-actions button:not(.secondary) {
  background: #f8fafc;
  color: #0b0e14;
  border: 1px solid rgba(255, 255, 255, 0.18);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.24);
}
.wallet-overview .wallet-actions button:not(.secondary):hover:not(:disabled) {
  background: #ffffff;
  color: #0b0e14;
}
.wallet-overview .wallet-actions button.secondary {
  background: rgba(255, 255, 255, 0.06);
  color: #f1f5f9;
  border: 1px solid rgba(255, 255, 255, 0.14);
}
.wallet-overview .wallet-actions button.secondary:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.11);
  border-color: rgba(255, 255, 255, 0.24);
}
.recent-payments > header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: .5rem;
  padding-bottom: .65rem;
  margin-bottom: .15rem;
  border-bottom: 1px solid var(--border-subtle);
}
.recent-payments h2 { margin: 0; font-size: .95rem; font-weight: 700; letter-spacing: .01em; }
.history-preview-hint { margin-block: .75rem 0; }
.history-pagination { display: grid; gap: .5rem; margin-top: .85rem; }
.history-pagination p { margin: 0; text-align: center; }
.home-links button { font-size: .85rem; padding: .4rem .8rem; min-height: 44px; }
.empty-onboarding {
  margin-top: 1.15rem;
  padding: .95rem 1rem;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid var(--border-subtle);
}
.empty-onboarding h2 {
  margin: 0 0 .35rem;
  font-size: .98rem;
  font-weight: 700;
  color: var(--text-primary);
}
.empty-onboarding p { margin: 0 0 .75rem; }
.empty-onboarding-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: .55rem;
}
.citizens-cta {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  padding: .45rem .9rem;
  border-radius: 12px;
  background: rgba(232, 93, 153, 0.16);
  border: 1px solid rgba(244, 114, 182, 0.36);
  color: #fbcfe8;
  font-size: .9rem;
  font-weight: 650;
  text-decoration: none;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}
.citizens-cta:hover {
  background: rgba(232, 93, 153, 0.25);
  border-color: rgba(244, 114, 182, 0.55);
  color: #ffffff;
}
.empty-onboarding-actions button { font-size: .88rem; padding: .45rem .85rem; }

.live-wallet .panel {
  min-height: 0;
  background: transparent;
  padding: 1rem clamp(1rem, 4vw, 1.75rem) 1.5rem;
}
.live-wallet .panel.send-panel {
  padding-top: .5rem;
}
.live-wallet .panel.receive-panel {
  padding-top: .75rem;
}
.more-menu {
  display: grid;
  gap: .9rem;
  min-inline-size: 0;
}
.more-section-heading {
  margin: 0.25rem 0 0.1rem 0.35rem;
  font-size: 0.75rem;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--accent, #ff69b4);
}
.more-group {
  display: grid;
  background: var(--bg-surface-elevated);
  border: 1px solid var(--border-subtle);
  border-radius: 14px;
  overflow: hidden;
}
.more-row {
  display: grid;
  text-decoration: none;
  grid-template-columns: 2rem minmax(0, 1fr) auto auto;
  align-items: center;
  gap: .75rem;
  width: 100%;
  min-height: 54px;
  padding: .7rem .95rem;
  border: 0;
  border-bottom: 1px solid var(--border-subtle);
  border-radius: 0;
  background: transparent;
  color: var(--text-primary);
  text-align: left;
  font-weight: 500;
  box-shadow: none;
  transition: background-color 140ms ease;
}
.more-row:last-child {
  border-bottom: 0;
}
.more-row:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.05);
  color: var(--text-primary);
  transform: none;
  box-shadow: none;
}
.more-row:active:not(:disabled) {
  background: rgba(255, 255, 255, 0.08);
  transform: none;
  box-shadow: none;
}
.more-row-icon {
  display: inline-grid;
  place-items: center;
  width: 2rem;
  height: 2rem;
  border-radius: 9px;
  background: rgba(232, 93, 153, 0.12);
  color: var(--accent-soft);
}
.more-row--danger .more-row-icon {
  background: rgba(239, 68, 68, 0.14);
  color: #fca5a5;
}
.more-row-text {
  display: grid;
  gap: .1rem;
  min-inline-size: 0;
}
.more-row-title {
  font-size: .95rem;
  font-weight: 650;
  line-height: 1.25;
  color: var(--text-primary);
}
.more-row-subtitle {
  font-size: .78rem;
  font-weight: 450;
  line-height: 1.25;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.more-status-pill {
  display: inline-flex;
  align-items: center;
  gap: .35rem;
  padding: .2rem .55rem;
  border-radius: 999px;
  font-size: .74rem;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.more-status-pill--active {
  background: rgba(52, 211, 153, 0.14);
  border: 1px solid rgba(52, 211, 153, 0.35);
  color: #a7f3d0;
}
.more-status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #34d399;
  box-shadow: 0 0 6px rgba(52, 211, 153, 0.75);
}
.more-row-chevron {
  display: inline-grid;
  place-items: center;
  color: var(--text-secondary);
  opacity: .72;
}
.network-status-screen {
  display: grid;
  gap: .5rem;
}
.network-status-screen > .exact-balance-card,
.network-status-screen > .settings-panel-card {
  margin-bottom: 0;
}
.network-compact-card {
  gap: .25rem;
  padding: .6rem .85rem;
}
.network-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .5rem;
}
.network-select-label {
  margin: 0;
}
.network-select {
  width: 100%;
  min-height: 38px;
  padding: .35rem .65rem;
  border-radius: 10px;
  border: 1px solid var(--border-strong);
  background: var(--bg-input);
  color: var(--text-primary);
  font: inherit;
  font-size: .88rem;
  font-weight: 600;
}
.network-select:focus-visible {
  outline: none;
  border-color: var(--accent-soft);
}

@media (min-width: 52rem) {
  .vase-shell {
    display: grid;
    grid-template-columns: 76px minmax(0, 1fr);
    block-size: calc(100dvh - var(--vase-notice-block, 0px));
    overflow: hidden;
  }
  .vase-rail {
    position: static;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1rem;
    padding: .9rem .45rem;
    background: #101622;
    border-top: 0;
    border-right: 1px solid var(--border-subtle);
    backdrop-filter: none;
  }
  .vase-rail-brand {
    display: flex;
    justify-content: center;
    padding-bottom: .35rem;
  }
  .rail-logo-btn {
    display: inline-grid;
    place-items: center;
    width: 44px;
    height: 44px;
    min-height: 44px;
    padding: 0;
    border: 0;
    border-radius: 12px;
    background: transparent;
    box-shadow: none;
  }
  .rail-logo-btn:hover { background: rgba(255, 255, 255, 0.06); }
  .wallet-brand .wallet-brand-icon { display: none; }
  .vase-nav {
    display: flex;
    flex-direction: column;
    width: 100%;
    max-width: none;
    gap: .35rem;
  }
  .vase-rail-footer {
    display: flex;
    flex-direction: column;
    gap: .25rem;
    width: 100%;
    margin-top: auto;
    padding-top: .65rem;
    border-top: 1px solid var(--border-subtle);
  }
  .vase-rail-footer .rail-install-btn {
    display: flex;
    text-decoration: none;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: .2rem;
    width: 100%;
    min-block-size: 48px;
    padding: .4rem .2rem;
    border: 0;
    border-radius: .65rem;
    background: transparent;
    color: var(--text-secondary);
    font-size: .72rem;
    font-weight: 600;
    letter-spacing: .01em;
    box-shadow: none;
    transition: color 140ms ease, background-color 140ms ease;
  }
  .vase-rail-footer .rail-install-btn:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.05);
    color: var(--text-primary);
    transform: none;
    box-shadow: none;
  }
  .vase-rail-footer .rail-lock-btn:hover:not(:disabled) {
    background: rgba(239, 68, 68, 0.12);
    color: #fca5a5;
  }
  .vase-rail-footer .rail-install-btn .nav-icon {
    display: inline-grid;
    place-items: center;
    width: 2.25rem;
    height: 1.65rem;
    border-radius: 999px;
  }
  .vase-nav .nav-item {
    width: 100%;
    height: auto;
    min-block-size: 50px;
    padding: .4rem .2rem;
    font-size: .72rem;
  }
  .vase-workspace {
    block-size: calc(100dvh - var(--vase-notice-block, 0px));
    overflow: hidden;
  }
  .desktop-wallet-header {
    padding: .75rem 1.5rem;
  }
  .vase-body {
    flex: 1 1 auto;
    overflow-y: auto;
    padding-block-end: 0;
  }
  .wallet-overview {
    padding: 1.25rem clamp(1.25rem, 3vw, 2rem) 2rem;
    gap: 1.25rem;
  }
  .overview-card {
    padding: 1.5rem 1.65rem;
    border: 1px solid var(--border-subtle);
    border-radius: 16px;
    background: linear-gradient(180deg, rgba(28, 36, 54, 0.62) 0%, rgba(16, 22, 34, 0.45) 100%);
  }
  .ledger-header-top {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    gap: 1.5rem;
  }
  .recent-payments {
    padding: 0;
  }
  .ledger-toolbar {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    gap: .85rem;
  }
  .ledger-filters {
    flex: 1 1 auto;
    justify-content: flex-end;
  }
  .ledger-search-wrap {
    flex: 0 1 16rem;
  }
  .live-wallet .balance {
    font-size: clamp(1.85rem, 2.8vw, 2.5rem);
  }
  .live-wallet .panel {
    max-width: 44rem;
    margin: 0 auto;
    padding: 1.5rem 2rem 2.25rem;
  }
  .live-wallet .receive-panel { max-width: 50rem; }
  .live-wallet .send-form { max-width: 34rem; }
  .live-wallet .panel .actions { display: flex; flex-wrap: wrap; }
}
.contacts-screen { display: grid; gap: .9rem; min-inline-size: 0; }
.plugins-screen { display: grid; gap: 1rem; min-inline-size: 0; }
.plugins-screen > p { margin: 0; }
.plugin-cards {
  display: grid;
  gap: .85rem;
  margin: 0;
  padding: 0;
  list-style: none;
}
.plugin-card {
  display: grid;
  gap: .65rem;
  padding: 1rem 1.1rem;
  border: 1px solid var(--border-subtle);
  border-radius: .9rem;
  background: rgba(255, 255, 255, 0.025);
}
.plugin-card-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: .6rem;
}
.plugin-card-header h2 {
  margin: 0;
  font-size: 1rem;
  font-weight: 700;
  color: var(--text-primary);
}
.plugin-download-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 40px;
  padding: .4rem .9rem;
  border-radius: 10px;
  background: rgba(232, 93, 153, 0.16);
  border: 1px solid rgba(244, 114, 182, 0.36);
  color: #fbcfe8;
  font-size: .86rem;
  font-weight: 650;
  text-decoration: none;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}
.plugin-download-btn:hover {
  background: rgba(232, 93, 153, 0.25);
  border-color: rgba(244, 114, 182, 0.55);
  color: #ffffff;
}
.plugin-steps {
  margin: 0;
  padding-left: 1.25rem;
  display: grid;
  gap: .3rem;
}
.contacts-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: .55rem;
}
.contacts-search-input {
  flex: 1 1 12rem;
  min-inline-size: 0;
  min-height: 42px;
}
.contacts-add-toggle {
  flex: 0 0 auto;
  min-height: 42px;
  padding: .45rem .95rem;
  border-radius: 10px;
  font-size: .88rem;
  font-weight: 650;
  white-space: nowrap;
}
.contacts-status-msg { margin: 0; }
.contacts-empty {
  display: grid;
  justify-items: start;
  gap: .35rem;
  padding: 1rem .25rem;
  margin: 0;
}
.contacts-empty p { margin: 0; }
.contact-add-form {
  display: grid;
  gap: .5rem;
  padding: 1rem;
  border-radius: 14px;
  background: var(--bg-surface-elevated);
  border: 1px solid var(--border-subtle);
}
.contact-add-form-actions {
  display: flex;
  flex-wrap: wrap;
  gap: .5rem;
  margin-top: .25rem;
}
.contacts-list {
  display: grid;
  gap: .5rem;
  margin: 0;
  padding: 0;
  list-style: none;
}
.contact-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: center;
  gap: .35rem;
  padding: .25rem .45rem .25rem .25rem;
  border-radius: 14px;
  background: var(--bg-surface-elevated);
  border: 1px solid var(--border-subtle);
  transition: border-color 140ms ease, background-color 140ms ease;
}
.contact-card:hover {
  border-color: var(--border-strong);
  background: rgba(255, 255, 255, 0.045);
}
.contact-card-main {
  display: grid;
  grid-template-columns: 2.35rem minmax(0, 1fr);
  align-items: center;
  gap: .75rem;
  width: 100%;
  min-inline-size: 0;
  padding: .55rem .45rem;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--text-primary);
  text-align: left;
  box-shadow: none;
}
.contact-card-main:hover:not(:disabled) {
  background: transparent;
  box-shadow: none;
  transform: none;
}
.contact-row-avatar {
  display: grid;
  place-items: center;
  width: 2.35rem;
  height: 2.35rem;
  border-radius: 50%;
  background: rgba(232, 93, 153, 0.2);
  color: #f9a8d4;
  font-size: .82rem;
  font-weight: 750;
  flex: none;
}
.contact-row-info { display: grid; min-inline-size: 0; gap: .2rem; }
.contact-row-name {
  font-size: .95rem;
  font-weight: 680;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.contact-row-meta {
  display: flex;
  align-items: center;
  gap: .4rem;
  min-inline-size: 0;
}
.contact-type-pill {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  padding: .08rem .45rem;
  border-radius: 999px;
  font-size: .68rem;
  font-weight: 700;
  letter-spacing: .01em;
  background: rgba(148, 163, 184, 0.14);
  color: var(--text-secondary);
  border: 1px solid rgba(148, 163, 184, 0.22);
  white-space: nowrap;
}
.contact-type-pill--code {
  background: rgba(232, 93, 153, 0.15);
  color: #fbcfe8;
  border-color: rgba(244, 114, 182, 0.34);
}
.contact-type-pill--lg {
  padding: .18rem .6rem;
  font-size: .74rem;
}
.contact-row-addr {
  font: .76rem/1.4 ui-monospace, monospace;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-inline-size: 0;
}
.contact-quick-pay {
  min-height: 36px;
  padding: .35rem .8rem;
  border-radius: 999px;
  font-size: .82rem;
  font-weight: 680;
}
.contact-card-chevron {
  display: inline-grid;
  place-items: center;
  width: 32px;
  height: 36px;
  min-width: 32px;
  min-height: 36px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary);
  box-shadow: none;
}
.contact-card-chevron:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.08);
  color: var(--text-primary);
  box-shadow: none;
  transform: none;
}

/* Contact Detail sub-screen */
.contact-detail-screen {
  display: grid;
  gap: 1rem;
  min-inline-size: 0;
}
.contact-detail-hero {
  display: flex;
  align-items: center;
  gap: .95rem;
  padding: 1rem 1.1rem;
  border-radius: 14px;
  background: var(--bg-surface-elevated);
  border: 1px solid var(--border-subtle);
}
.contact-detail-avatar {
  display: grid;
  place-items: center;
  width: 3.25rem;
  height: 3.25rem;
  border-radius: 50%;
  background: rgba(232, 93, 153, 0.22);
  color: #f9a8d4;
  font-size: 1.1rem;
  font-weight: 800;
  flex: none;
}
.contact-detail-identity {
  display: grid;
  justify-items: start;
  gap: .3rem;
  min-inline-size: 0;
}
.contact-detail-name {
  margin: 0;
  font-size: 1.2rem;
  font-weight: 780;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}
.contact-detail-address-card {
  display: grid;
  gap: .45rem;
  padding: .85rem 1rem;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.025);
  border: 1px solid var(--border-subtle);
}
.contact-detail-address-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .5rem;
}
.contact-copy-btn {
  min-height: 34px;
  padding: .2rem .65rem;
  font-size: .82rem;
  font-weight: 650;
}
.contact-detail-full-addr {
  display: block;
  direction: ltr;
  font: .8rem/1.55 ui-monospace, monospace;
  color: var(--text-primary);
  overflow-wrap: anywhere;
  word-break: break-all;
  user-select: all;
}
.contact-detail-primary-actions {
  display: flex;
  flex-wrap: wrap;
  gap: .55rem;
}
.contact-detail-pay-cta {
  flex: 1 1 12rem;
  min-height: 44px;
  border-radius: 999px;
  font-weight: 750;
}
.contact-edit-form {
  display: grid;
  gap: .5rem;
  padding: 1rem;
  border-radius: 14px;
  background: var(--bg-surface-elevated);
  border: 1px solid var(--border-subtle);
}
.contact-edit-form h3 {
  margin: 0 0 .2rem;
  font-size: .95rem;
  font-weight: 700;
}
.contact-detail-history {
  display: grid;
  gap: .45rem;
  padding-top: .4rem;
  border-top: 1px solid var(--border-subtle);
}
.contact-detail-history h3 {
  margin: 0;
  font-size: .94rem;
  font-weight: 700;
}
.contact-history-empty { margin: .35rem 0; }
.contact-detail-danger {
  padding-top: .75rem;
  border-top: 1px solid var(--border-subtle);
}
.contact-remove-confirm {
  display: grid;
  gap: .6rem;
  padding: .85rem 1rem;
  border-radius: 12px;
  background: rgba(239, 68, 68, 0.1);
  border: 1px solid rgba(239, 68, 68, 0.32);
}
.contact-remove-confirm p { margin: 0; color: #fecaca; }
.contact-remove-confirm-actions {
  display: flex;
  flex-wrap: wrap;
  gap: .5rem;
}
.danger-btn {
  background: #dc2626;
  color: #ffffff;
  border: 1px solid rgba(248, 113, 113, 0.45);
  min-height: 40px;
  padding: .4rem .9rem;
  border-radius: 10px;
  font-weight: 650;
}
.danger-btn:hover:not(:disabled) {
  background: #ef4444;
  color: #ffffff;
}
.danger-text-btn {
  color: #fca5a5;
}
.danger-text-btn:hover:not(:disabled) {
  color: #fecaca;
}

/* Inline Send recipient contact suggestions */
.recipient-suggestions {
  display: grid;
  gap: 0;
  margin: -.15rem 0 .2rem;
  padding: .2rem;
  list-style: none;
  border-radius: 12px;
  background: var(--bg-surface-elevated);
  border: 1px solid var(--border-strong);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.35);
}
.recipient-suggestion-btn {
  display: grid;
  grid-template-columns: 2rem minmax(0, 1fr);
  align-items: center;
  gap: .65rem;
  width: 100%;
  padding: .5rem .6rem;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--text-primary);
  text-align: left;
  box-shadow: none;
}
.send-composer-to-contact-badge {
  flex: none;
  padding: .14rem .55rem;
  border-radius: 999px;
  background: rgba(232, 93, 153, 0.18);
  border: 1px solid rgba(244, 114, 182, 0.45);
  color: #fbcfe8;
  font-size: .78rem;
  font-weight: 650;
  white-space: nowrap;
}
.recipient-suggestion-btn:hover:not(:disabled),
.recipient-suggestion-btn.is-highlighted {
  background: rgba(255, 255, 255, 0.08);
  box-shadow: none;
  transform: none;
}
.recipient-suggestion-avatar {
  width: 2rem;
  height: 2rem;
  font-size: .74rem;
}
.recipient-suggestion-info {
  display: grid;
  gap: .1rem;
  min-inline-size: 0;
}
.recipient-suggestion-info strong {
  font-size: .9rem;
  font-weight: 680;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.recipient-suggestion-meta {
  display: flex;
  align-items: center;
  gap: .35rem;
  min-inline-size: 0;
}

/* Receipt inline Save as contact */
.receipt-contact-section {
  display: grid;
  gap: .4rem;
  margin-top: .75rem;
  padding-top: .75rem;
  border-top: 1px solid var(--border-subtle);
}
.receipt-contact-section .receipt-contact-form {
  margin-top: 0;
  padding-top: 0;
  border-top: 0;
}
.receipt-save-contact-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: .5rem;
  padding: .65rem .85rem;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid var(--border-subtle);
}
.receipt-save-contact-btn {
  min-height: 36px;
  padding: .35rem .85rem;
  font-size: .85rem;
}
.receipt-saved-contact-actions {
  display: inline-flex;
  align-items: center;
  gap: .35rem;
}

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
.amount-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .5rem;
  margin-top: .35rem;
}
.amount-header label { margin: 0; }
.max-btn {
  min-height: 36px;
  min-width: 44px;
  padding: .25rem .7rem;
  font-size: .82rem;
  font-weight: 650;
  border-radius: 999px;
}
.insufficient-callout, .external-request-banner {
  margin: .1rem 0 .4rem;
  padding: .65rem .85rem;
  border-radius: 10px;
  background: rgba(251, 191, 36, 0.12);
  border: 1px solid rgba(251, 191, 36, 0.35);
  color: #fde68a;
  font-size: .9rem;
  font-weight: 500;
}
.insufficient-callout a {
  color: #fbcfe8;
  font-weight: 650;
  text-decoration: none;
  white-space: nowrap;
}
.insufficient-callout a:hover { text-decoration: underline; }
.send-form { display: grid; gap: .5rem; }
.receive-modes {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: .45rem;
  margin-bottom: .7rem;
}
.receive-modes button[aria-pressed="true"] {
  border-color: rgba(232, 93, 153, .55);
  color: #fbcfe8;
}
.send-form > label { margin: .35rem 0 0; }
.send-form > textarea { resize: none; }
.send-form > .actions { margin-top: .75rem; }
.send-form :disabled { opacity: .68; }
.saved-contacts {
  display: grid;
  gap: .35rem;
  min-width: 0;
  margin-top: .35rem;
}
.saved-contacts-label {
  margin: 0;
  font-size: .82rem;
  font-weight: 500;
  color: var(--text-label);
}
.contact-chips {
  display: flex;
  gap: .45rem;
  overflow-x: auto;
  padding: .1rem 0 .25rem;
  scrollbar-width: thin;
}
.contact-chip {
  flex: 0 0 auto;
  min-height: 36px;
  min-width: 0;
  padding: .3rem .8rem;
  border-radius: 999px;
  background: var(--bg-secondary);
  color: var(--text-label);
  border: 1px solid var(--border-subtle);
  font-size: .86rem;
  font-weight: 600;
  box-shadow: none;
}
.contact-chip:hover:not(:disabled) {
  background: var(--bg-secondary-hover);
  color: var(--text-primary);
  border-color: var(--border-strong);
  box-shadow: none;
}
.contact-chip--active {
  background: rgba(232, 93, 153, 0.18);
  border-color: rgba(244, 114, 182, 0.52);
  color: #fbcfe8;
}
.review-reassurance {
  margin: .35rem 0 .1rem;
  padding: .65rem .85rem;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid var(--border-subtle);
  font-size: .86rem;
  color: var(--text-secondary);
}
.return-notice { overflow-wrap: anywhere; }
.receipt-contact-form {
  display: grid;
  gap: .45rem;
  margin-top: .75rem;
  padding-top: .75rem;
  border-top: 1px solid var(--border-subtle);
}
.receipt-contact-form label { margin: 0; }
.receipt-contact-row {
  display: flex;
  flex-wrap: wrap;
  gap: .5rem;
}
.receipt-contact-row input {
  flex: 1 1 11rem;
  min-width: 0;
}
.receipt-contact-row button {
  flex: 0 0 auto;
}
.receipt-hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: .55rem;
  padding: .65rem 0 1.15rem;
}
.receipt-hero-amount {
  margin: 0;
  font-size: clamp(1.85rem, 6vw, 2.35rem);
  font-weight: 750;
  letter-spacing: -.02em;
  line-height: 1.12;
  font-variant-numeric: tabular-nums;
}
.receipt-hero-amount--received {
  color: #34d399;
}
.receipt-hero-amount--sent {
  color: #f8fafc;
}
.receipt-status {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: .35rem;
  height: 2rem;
  min-height: 2rem;
  margin: 0;
  padding: 0 .85rem;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.14);
  border: 1px solid rgba(148, 163, 184, 0.32);
  color: var(--text-label);
  font-size: .84rem;
  font-weight: 600;
  line-height: 1;
  box-sizing: border-box;
}
.receipt-status--confirmed {
  background: rgba(52, 211, 153, 0.12);
  border-color: rgba(52, 211, 153, 0.3);
  color: #a7f3d0;
}
.receipt-status--pending {
  background: rgba(96, 165, 250, 0.14);
  border-color: rgba(96, 165, 250, 0.32);
  color: #bfdbfe;
}
.receipt-status--maturing,
.receipt-status--unknown {
  background: rgba(251, 191, 36, 0.14);
  border-color: rgba(251, 191, 36, 0.36);
  color: #fde68a;
}
.receipt-checkout-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  padding: 0 1.25rem;
  border-radius: 12px;
  background: var(--accent, #2563eb);
  color: #fff;
  font-weight: 600;
  font-size: 0.95rem;
  text-decoration: none;
}
.receipt-card {
  margin: 0 0 .5rem;
  padding: .2rem 1rem;
  border-radius: 14px;
  background: var(--bg-surface-elevated);
  border: 1px solid var(--border-subtle);
}
.receipt-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .85rem;
  padding: .75rem 0;
  border-bottom: 1px solid var(--border-subtle);
}
.receipt-row:last-child {
  border-bottom: 0;
}
.receipt-row dt {
  flex: 0 0 auto;
  font-size: .86rem;
  font-weight: 500;
  color: var(--text-secondary);
}
.receipt-row dd {
  margin: 0;
  min-inline-size: 0;
  font-size: .92rem;
  font-weight: 600;
  color: var(--text-primary);
  text-align: right;
}
.receipt-row--stack {
  flex-direction: column;
  align-items: stretch;
  gap: .35rem;
}
.receipt-row--stack dd {
  text-align: left;
}
.receipt-row--total {
  border-top: 1px solid rgba(255, 255, 255, 0.12);
}
.receipt-num {
  font-variant-numeric: tabular-nums;
}
.receipt-recipient-value {
  display: grid;
  gap: .3rem;
}
.receipt-contact-name {
  display: block;
  font-size: .96rem;
  font-weight: 700;
  color: var(--text-primary);
}
.receipt-full-address {
  display: block;
  direction: ltr;
  font: .8rem/1.55 ui-monospace, SFMono-Regular, Menlo, monospace;
  overflow-wrap: anywhere;
  word-break: break-all;
}
.receipt-address-toggle {
  justify-self: start;
  min-height: 32px;
  padding: .2rem .6rem;
  font-size: .78rem;
}
.receipt-row--txid {
  flex-wrap: wrap;
}
.receipt-txid-cell {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .5rem;
  flex-wrap: nowrap;
  inline-size: 100%;
  min-inline-size: 0;
  max-inline-size: 100%;
}
.receipt-txid-code {
  display: inline-flex;
  align-items: baseline;
  flex: 1 1 0;
  min-inline-size: 0;
  font: .84rem/1.3 ui-monospace, SFMono-Regular, Menlo, monospace;
  color: var(--text-primary);
}
.receipt-txid-head {
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.receipt-txid-tail {
  flex: 0 0 auto;
  white-space: nowrap;
}
.receipt-txid-actions {
  display: inline-flex;
  align-items: center;
  gap: .25rem;
  flex: 0 0 auto;
  margin-inline-start: auto;
}
.receipt-icon-btn {
  display: inline-grid;
  place-items: center;
  width: 32px;
  height: 32px;
  min-width: 32px;
  min-height: 32px;
  padding: 0;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: rgba(255, 255, 255, 0.05);
  color: var(--text-label);
  box-shadow: none;
}
.receipt-icon-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.12);
  border-color: var(--border-strong);
  color: var(--text-primary);
  transform: none;
  box-shadow: none;
}
.receipt-explorer-link {
  display: inline-flex;
  align-items: center;
  height: 32px;
  padding: 0 .55rem;
  border-radius: 8px;
  border: 1px solid rgba(244, 114, 182, 0.28);
  background: rgba(232, 93, 153, 0.12);
  color: var(--accent-soft);
  font-size: .8rem;
  font-weight: 650;
  text-decoration: none;
  white-space: nowrap;
}
.receipt-explorer-link:hover {
  background: rgba(232, 93, 153, 0.2);
  text-decoration: none;
}
.receipt-note-banner {
  margin: .35rem 0 .6rem;
}
.receipt-actions {
  margin-top: 1rem;
}
.receipt-refresh-btn {
  justify-self: start;
  min-height: 38px;
  padding: .4rem .9rem;
  font-size: .86rem;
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
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
.send-composer-send {
  display: grid;
  gap: .5rem;
  max-width: 28rem;
  margin: 0 auto;
}
.send-composer-sync {
  margin: 0;
  line-height: 1.25rem;
  text-align: center;
}
.send-composer-amount-stage {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  justify-items: center;
  gap: .25rem;
  min-width: 0;
  padding: .15rem 0 0;
}
.send-composer-amount-row {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: .35rem;
  width: 100%;
  max-width: 100%;
  height: 3.5rem;
  min-height: 3.5rem;
}
.send-composer-send input.send-composer-amount-input:not([type="checkbox"]):not([type="radio"]) {
  width: auto;
  min-width: 2.5ch;
  max-width: calc(100% - 3.5rem);
  min-height: 0;
  padding: .1rem .2rem;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-primary);
  font-size: clamp(2rem, 7.5vw, 2.85rem);
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  letter-spacing: -.03em;
  line-height: 1.1;
  text-align: center;
  box-shadow: none;
}
.send-composer-send input.send-composer-amount-input.send-composer-amount-input--medium:not([type="checkbox"]):not([type="radio"]) {
  font-size: clamp(1.35rem, 5vw, 1.95rem);
}
.send-composer-send input.send-composer-amount-input.send-composer-amount-input--compact:not([type="checkbox"]):not([type="radio"]) {
  font-size: clamp(1.05rem, 3.8vw, 1.45rem);
}
.send-composer-send input.send-composer-amount-input.send-composer-amount-input--over:not([type="checkbox"]):not([type="radio"]) {
  color: #f87171;
}
.send-composer-amount-unit--over {
  color: #f87171;
}
.send-composer-send input.send-composer-amount-input:not([type="checkbox"]):not([type="radio"]):hover:not(:disabled),
.send-composer-send input.send-composer-amount-input:not([type="checkbox"]):not([type="radio"]):focus-visible {
  background: rgba(255, 255, 255, 0.04);
  border-color: transparent;
  box-shadow: none;
}
.send-composer-amount-unit {
  font-size: 1.05rem;
  font-weight: 700;
  color: var(--text-secondary);
  letter-spacing: .04em;
}
.send-composer-spendable-pill {
  margin: 0;
  padding: .2rem .7rem;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: rgba(255, 255, 255, 0.03);
  font-size: .78rem;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}
.send-composer-spendable-pill strong { color: var(--text-primary); }
.send-composer-to-field {
  display: flex;
  align-items: center;
  gap: .45rem;
  min-width: 0;
  padding: .3rem .5rem .3rem .75rem;
  border-radius: 12px;
  border: 1px solid var(--border-strong);
  background: var(--bg-input);
}
.send-composer-to-label {
  flex: 0 0 auto;
  margin: 0;
  font-size: .86rem;
  font-weight: 700;
  color: var(--text-secondary);
}
.send-composer-send input.send-composer-to-input:not([type="checkbox"]):not([type="radio"]) {
  flex: 1 1 0;
  width: auto;
  min-width: 0;
  min-height: 30px;
  padding: .15rem 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  font-size: .9rem;
  line-height: 1.35;
  text-overflow: ellipsis;
  box-shadow: none;
}
.send-composer-send input.send-composer-to-input:not([type="checkbox"]):not([type="radio"]):focus-visible {
  border-color: transparent;
  box-shadow: none;
}
.send-composer-paste-btn {
  flex: 0 0 auto;
  min-height: 32px;
  min-width: 0;
  padding: .2rem .65rem;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: rgba(255, 255, 255, 0.06);
  color: var(--text-label);
  font-size: .78rem;
  font-weight: 650;
  box-shadow: none;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}
.send-composer-paste-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.12);
  color: var(--text-primary);
  border-color: var(--border-strong);
  transform: none;
  box-shadow: none;
}
.send-recipient-error {
  margin: 0;
  padding: 0 .25rem;
}
.send-optional {
  border: 1px solid var(--border-subtle);
  border-radius: 12px;
  padding: .3rem .75rem;
  background: rgba(255, 255, 255, 0.02);
}
.send-optional summary {
  cursor: pointer;
  min-height: 36px;
  padding: .25rem 0;
  font-size: .84rem;
  font-weight: 600;
  color: var(--text-secondary);
  list-style: none;
}
.send-optional summary::-webkit-details-marker { display: none; }
.send-optional-fields {
  display: grid;
  gap: .25rem;
  margin-top: .4rem;
  padding-bottom: .35rem;
}
.send-composer-actions {
  display: flex;
  align-items: center;
  gap: .6rem;
  margin-top: .2rem;
}
.send-composer-pay-btn {
  flex: 1 1 auto;
  min-height: 44px;
  border-radius: 999px;
  font-size: .96rem;
  font-weight: 750;
}
.send-composer-cancel-btn {
  flex: 0 0 auto;
  min-height: 44px;
  padding: 0 1.25rem;
  border-radius: 999px;
}
@media (max-height: 860px), (max-width: 640px) {
  .live-wallet .panel.send-panel {
    padding: .35rem .75rem 1.25rem;
  }
  .send-composer-send {
    gap: .32rem;
  }
  .send-composer-amount-stage {
    gap: .12rem;
    padding: 0;
  }
  .send-composer-amount-row {
    height: 2.45rem;
    min-height: 2.45rem;
  }
  .send-composer-send input.send-composer-amount-input:not([type="checkbox"]):not([type="radio"]) {
    font-size: clamp(1.5rem, 6vw, 2rem);
    padding: 0 .15rem;
  }
  .send-composer-amount-unit {
    font-size: .9rem;
  }
  .send-composer-spendable-pill {
    padding: .12rem .55rem;
    font-size: .72rem;
  }
  .send-composer-to-field {
    padding: .22rem .4rem .22rem .6rem;
    gap: .4rem;
    border-radius: 10px;
  }
  .send-composer-send input.send-composer-to-input:not([type="checkbox"]):not([type="radio"]) {
    min-height: 28px;
    font-size: .84rem;
  }
  .send-composer-paste-btn {
    min-height: 28px;
    padding: .15rem .55rem;
    font-size: .74rem;
  }
  input.send-note-input:not([type="checkbox"]):not([type="radio"]) {
    min-height: 36px;
    padding: .3rem .65rem;
    font-size: .84rem;
  }
  .send-composer-actions {
    gap: .45rem;
    margin-top: .1rem;
  }
  .send-composer-pay-btn,
  .send-composer-cancel-btn {
    min-height: 40px;
    font-size: .88rem;
    padding-block: .3rem;
  }
  .send-composer-cancel-btn {
    padding-inline: .9rem;
  }
  .send-composer-pay-btn {
    padding-inline: .75rem;
  }
}
:global(html[data-ext-mode="sidebar"]) .live-wallet .panel.send-panel,
:global(html[data-ext-mode="sidepanel"]) .live-wallet .panel.send-panel,
:global(html[data-ext-mode="popup"]) .live-wallet .panel.send-panel {
  padding: .35rem .75rem 1.25rem;
}
:global(html[data-ext-mode="sidebar"]) .send-composer-send,
:global(html[data-ext-mode="sidepanel"]) .send-composer-send,
:global(html[data-ext-mode="popup"]) .send-composer-send {
  gap: .3rem;
}
:global(html[data-ext-mode="sidebar"]) .send-composer-amount-stage,
:global(html[data-ext-mode="sidepanel"]) .send-composer-amount-stage,
:global(html[data-ext-mode="popup"]) .send-composer-amount-stage {
  gap: .12rem;
  padding: 0;
}
:global(html[data-ext-mode="sidebar"]) .send-composer-amount-row,
:global(html[data-ext-mode="sidepanel"]) .send-composer-amount-row,
:global(html[data-ext-mode="popup"]) .send-composer-amount-row {
  height: 2.4rem;
  min-height: 2.4rem;
}
:global(html[data-ext-mode="sidebar"]) .send-composer-send input.send-composer-amount-input:not([type="checkbox"]):not([type="radio"]),
:global(html[data-ext-mode="sidepanel"]) .send-composer-send input.send-composer-amount-input:not([type="checkbox"]):not([type="radio"]),
:global(html[data-ext-mode="popup"]) .send-composer-send input.send-composer-amount-input:not([type="checkbox"]):not([type="radio"]) {
  font-size: clamp(1.5rem, 6vw, 2rem);
  padding: 0 .15rem;
}
:global(html[data-ext-mode="sidebar"]) .send-composer-amount-unit,
:global(html[data-ext-mode="sidepanel"]) .send-composer-amount-unit,
:global(html[data-ext-mode="popup"]) .send-composer-amount-unit {
  font-size: .9rem;
}
:global(html[data-ext-mode="sidebar"]) .send-composer-spendable-pill,
:global(html[data-ext-mode="sidepanel"]) .send-composer-spendable-pill,
:global(html[data-ext-mode="popup"]) .send-composer-spendable-pill {
  padding: .12rem .55rem;
  font-size: .72rem;
}
:global(html[data-ext-mode="sidebar"]) .send-composer-to-field,
:global(html[data-ext-mode="sidepanel"]) .send-composer-to-field,
:global(html[data-ext-mode="popup"]) .send-composer-to-field {
  padding: .22rem .6rem;
  gap: .45rem;
  border-radius: 10px;
}
:global(html[data-ext-mode="sidebar"]) .send-composer-send input.send-composer-to-input:not([type="checkbox"]):not([type="radio"]),
:global(html[data-ext-mode="sidepanel"]) .send-composer-send input.send-composer-to-input:not([type="checkbox"]):not([type="radio"]),
:global(html[data-ext-mode="popup"]) .send-composer-send input.send-composer-to-input:not([type="checkbox"]):not([type="radio"]) {
  min-height: 26px;
  font-size: .84rem;
}
:global(html[data-ext-mode="sidebar"]) input.send-note-input:not([type="checkbox"]):not([type="radio"]),
:global(html[data-ext-mode="sidepanel"]) input.send-note-input:not([type="checkbox"]):not([type="radio"]),
:global(html[data-ext-mode="popup"]) input.send-note-input:not([type="checkbox"]):not([type="radio"]) {
  min-height: 36px;
  padding: .3rem .65rem;
  font-size: .84rem;
}
:global(html[data-ext-mode="sidebar"]) .send-composer-actions,
:global(html[data-ext-mode="sidepanel"]) .send-composer-actions,
:global(html[data-ext-mode="popup"]) .send-composer-actions {
  gap: .45rem;
  margin-top: .1rem;
}
:global(html[data-ext-mode="sidebar"]) .send-composer-pay-btn,
:global(html[data-ext-mode="sidepanel"]) .send-composer-pay-btn,
:global(html[data-ext-mode="popup"]) .send-composer-pay-btn,
:global(html[data-ext-mode="sidebar"]) .send-composer-cancel-btn,
:global(html[data-ext-mode="sidepanel"]) .send-composer-cancel-btn,
:global(html[data-ext-mode="popup"]) .send-composer-cancel-btn {
  min-height: 38px;
  font-size: .86rem;
  padding-block: .3rem;
}
:global(html[data-ext-mode="sidebar"]) .send-composer-cancel-btn,
:global(html[data-ext-mode="sidepanel"]) .send-composer-cancel-btn,
:global(html[data-ext-mode="popup"]) .send-composer-cancel-btn {
  padding-inline: .85rem;
}
:global(html[data-ext-mode="sidebar"]) .send-composer-pay-btn,
:global(html[data-ext-mode="sidepanel"]) .send-composer-pay-btn,
:global(html[data-ext-mode="popup"]) .send-composer-pay-btn {
  padding-inline: .75rem;
}
.header-inbox-pill,
.header-gift-pill {
  position: relative;
}
.inbox-unread-dot {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: var(--lotus-magenta, #e6398f);
  box-shadow: 0 0 0 2px var(--bg-canvas, #0d0f14);
}
.inbox-drawer-backdrop {
  position: fixed;
  inset: 0;
  z-index: 900;
  background: rgba(6, 8, 12, 0.62);
  display: flex;
  justify-content: flex-end;
  align-items: stretch;
}
.inbox-drawer {
  position: relative;
  z-index: 910;
  width: min(400px, 100vw);
  height: 100%;
  background: var(--bg-surface, #151821);
  border-left: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
  display: flex;
  flex-direction: column;
  padding: 1rem 1.1rem;
  gap: .85rem;
  overflow-y: auto;
}
.inbox-drawer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .5rem;
}
.inbox-drawer-header h2 {
  margin: 0;
  font-size: 1.1rem;
}
.inbox-drawer-header-actions {
  display: flex;
  align-items: center;
  gap: .35rem;
}
.inbox-drawer-body {
  display: grid;
  gap: 1.1rem;
}
.inbox-section {
  display: grid;
  gap: .55rem;
}
.inbox-section-title {
  margin: 0;
  font-size: .78rem;
  text-transform: uppercase;
  letter-spacing: .06em;
  color: var(--text-secondary);
}
.inbox-empty-note {
  margin: 0;
}
.inbox-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: .65rem;
}
.inbox-card {
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
  border-radius: 14px;
  padding: .75rem .85rem;
  background: rgba(255, 255, 255, 0.03);
  display: grid;
  gap: .4rem;
}
.inbox-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .5rem;
}
.inbox-card-title {
  font-size: .92rem;
}
.inbox-verified-badge {
  font-size: .72rem;
  font-weight: 700;
  padding: .15rem .45rem;
  border-radius: 999px;
  color: #34d399;
  background: rgba(52, 211, 153, 0.14);
  border: 1px solid rgba(52, 211, 153, 0.35);
}
.inbox-card-amount {
  margin: 0;
  font-size: 1rem;
  font-weight: 700;
}
.inbox-card-memo {
  margin: 0;
  color: var(--text-secondary);
}
.inbox-card-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: .45rem;
  margin-top: .25rem;
}
.inbox-pay-btn {
  padding: .4rem .85rem;
  border-radius: 999px;
}
.save-contact-prompt-card,
.save-contact-modal {
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.12));
  border-radius: 16px;
  padding: .9rem 1rem;
  background: var(--bg-surface, #151821);
  display: grid;
  gap: .7rem;
}
.save-contact-modal {
  margin: auto;
  width: min(400px, calc(100vw - 2rem));
}
/* UiDialog already supplies the card chrome, so drop the standalone card styling. */
.save-contact-modal.save-contact-modal--dialog {
  width: auto;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}
.save-contact-prompt-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: .75rem;
}
.save-contact-prompt-header h3 {
  margin: 0 0 .2rem;
  font-size: .98rem;
}
.save-contact-prompt-header p {
  margin: 0;
}
.save-contact-mode-toggle {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: .35rem;
  padding: .25rem;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.04);
}
.save-contact-mode-btn {
  border: 0;
  border-radius: 8px;
  padding: .45rem .6rem;
  background: transparent;
  color: var(--text-secondary);
  font-size: .84rem;
  font-weight: 600;
}
.save-contact-mode-btn.active {
  background: rgba(255, 255, 255, 0.1);
  color: var(--text-primary);
}
.save-contact-prompt-form {
  display: grid;
  gap: .5rem;
}
.save-contact-prompt-actions {
  display: flex;
  gap: .5rem;
  margin-top: .2rem;
}
.shipping-profile-form {
  display: grid;
  gap: .65rem;
}
.shipping-field {
  display: grid;
  gap: .25rem;
  min-width: 0;
}
.shipping-field label {
  margin: 0;
  font-size: .86rem;
  font-weight: 600;
  color: var(--text-label, var(--text-primary));
}
.shipping-field input {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  font-size: 1rem;
  padding: .5rem .7rem;
}
.shipping-row {
  display: grid;
  gap: .6rem;
}
.shipping-row-contact {
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
}
.shipping-row-street {
  grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
}
.shipping-row-locality {
  grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr) minmax(0, .9fr);
}
.shipping-row-country {
  grid-template-columns: minmax(0, 12rem);
}
@media (max-width: 520px) {
  .shipping-row-contact,
  .shipping-row-street,
  .shipping-row-locality,
  .shipping-row-country {
    grid-template-columns: 1fr;
  }
}
.funds-expiry-notice { margin: 0.5rem 0 0; }
.funds-expiry-notice--quiet { color: var(--muted, #6b7280); }
.funds-expiry-notice--warning {
  padding: 0.6rem 0.75rem;
  border-radius: 8px;
  border: 1px solid currentColor;
  color: var(--warning, #92400e);
}
.notification-prompt-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: .6rem 1rem;
  margin-top: .75rem;
  padding: .65rem .85rem;
  border-radius: .75rem;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.14));
  background: var(--bg-surface-elevated, rgba(255, 255, 255, 0.04));
}
.notification-prompt-banner p {
  margin: 0;
  flex: 1 1 14rem;
}
.notification-prompt-actions {
  display: inline-flex;
  align-items: center;
  gap: .5rem;
}
.notification-prompt-dismiss {
  background: transparent;
  border: 0;
  box-shadow: none;
  color: var(--text-secondary);
  padding: .4rem .6rem;
}
.notification-prompt-dismiss:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.06);
  color: var(--text-primary);
  box-shadow: none;
}
.ledger-export-btn {
  display: inline-flex;
  align-items: center;
  min-block-size: 36px;
  padding: .35rem .8rem;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: rgba(255, 255, 255, 0.04);
  color: var(--text-secondary);
  font-size: .82rem;
  font-weight: 600;
  white-space: nowrap;
  box-shadow: none;
  cursor: pointer;
  transition: color 140ms ease, background-color 140ms ease, border-color 140ms ease;
}
.ledger-export-btn:hover:not(:disabled) {
  color: var(--text-primary);
  background: rgba(255, 255, 255, 0.08);
  border-color: var(--border-strong);
  box-shadow: none;
  transform: none;
}
.rail-wallets-wrap {
  position: relative;
  width: 100%;
  display: flex;
  justify-content: center;
}
.rail-wallets-menu {
  position: absolute;
  left: calc(100% + 10px);
  bottom: 0;
  z-index: 60;
  width: 268px;
  padding: .75rem;
  border-radius: 14px;
  border: 1px solid var(--border-strong, rgba(255, 255, 255, 0.16));
  background: var(--bg-elevated, #121722);
  box-shadow: 0 18px 40px rgba(0, 0, 0, 0.48);
  display: grid;
  gap: .55rem;
}
.wallet-menu-header {
  display: grid;
  gap: .1rem;
  padding-bottom: .45rem;
  border-bottom: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
}
.wallet-menu-eyebrow {
  font-size: .72rem;
  text-transform: uppercase;
  letter-spacing: .06em;
  color: var(--text-secondary);
}
.wallet-menu-active-name {
  font-size: .95rem;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}
.wallet-menu-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: .3rem;
  max-height: 240px;
  overflow-y: auto;
}
.wallet-menu-item {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .5rem;
  padding: .5rem .6rem;
  border-radius: 10px;
  border: 1px solid transparent;
  background: rgba(255, 255, 255, 0.03);
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
}
.wallet-menu-item:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.08);
  border-color: var(--border-subtle, rgba(255, 255, 255, 0.14));
  transform: none;
  box-shadow: none;
}
.wallet-menu-item.is-current {
  border-color: rgba(52, 211, 153, 0.4);
  background: rgba(52, 211, 153, 0.09);
}
.wallet-menu-item-text {
  display: grid;
  gap: .1rem;
  min-width: 0;
}
.wallet-menu-item-name {
  font-size: .88rem;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.wallet-menu-item-sub {
  font-size: .74rem;
  color: var(--text-secondary);
}
.wallet-menu-badge {
  font-size: .72rem;
  font-weight: 600;
  padding: .15rem .5rem;
  border-radius: 999px;
  background: rgba(52, 211, 153, 0.18);
  color: var(--status-ok, #34d399);
  flex: none;
}
.wallet-menu-note,
.wallet-menu-error {
  margin: 0;
  line-height: 1.35;
}
.wallet-menu-confirm {
  display: grid;
  gap: .45rem;
  padding: .55rem;
  border-radius: 10px;
  background: rgba(239, 68, 68, 0.12);
  border: 1px solid rgba(239, 68, 68, 0.35);
}
.wallet-menu-warn {
  margin: 0;
  color: #fca5a5;
  line-height: 1.35;
}
.wallet-menu-confirm-actions {
  display: flex;
  gap: .4rem;
}
.wallet-menu-confirm-actions button {
  flex: 1;
  padding: .4rem .55rem;
  font-size: .8rem;
}
.wallet-menu-footer {
  padding-top: .4rem;
  border-top: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
}
.wallet-menu-manage-btn {
  width: 100%;
  padding: .45rem .6rem;
  font-size: .82rem;
  font-weight: 600;
  border-radius: 8px;
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  text-align: left;
  cursor: pointer;
}
.wallet-menu-manage-btn:hover {
  background: rgba(255, 255, 255, 0.06);
  color: var(--text-primary);
  transform: none;
  box-shadow: none;
}
.more-wallets-card {
  padding: .65rem .8rem;
  display: grid;
  gap: .5rem;
}
.more-wallets-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .5rem;
}
.more-wallets-list {
  display: grid;
  gap: .35rem;
}
.more-wallet-switch-row {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .5rem;
  padding: .5rem .6rem;
  border-radius: 10px;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
  background: rgba(255, 255, 255, 0.03);
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
}
.more-wallet-switch-row:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.08);
  transform: none;
  box-shadow: none;
}
.wallet-menu-merge-toggle {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.45rem 0.55rem;
  border-radius: 9px;
  background: rgba(232, 93, 153, 0.08);
  border: 1px solid rgba(232, 93, 153, 0.22);
  font-size: 0.82rem;
  font-weight: 600;
  cursor: pointer;
}
.wallet-menu-merge-toggle input {
  width: auto;
  margin: 0;
}
.balance-heading-row {
  display: flex;
  align-items: center;
  gap: 0.55rem;
  flex-wrap: wrap;
}
.merged-view-pill {
  width: auto;
  padding: 0.18rem 0.58rem;
  border-radius: 999px;
  font-size: 0.72rem;
  font-weight: 700;
  background: rgba(232, 93, 153, 0.18);
  border: 1px solid rgba(232, 93, 153, 0.35);
  color: #f472b6;
  cursor: pointer;
}
.receive-wallet-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem;
  margin-bottom: 0.75rem;
  padding: 0.55rem 0.75rem;
  border-radius: 10px;
  background: rgba(232, 93, 153, 0.08);
  border: 1px solid rgba(232, 93, 153, 0.22);
  font-size: 0.84rem;
}
.receive-wallet-banner .text-button {
  width: auto;
  padding: 0.2rem 0.5rem;
}
</style>
