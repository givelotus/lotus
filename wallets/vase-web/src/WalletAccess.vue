<script setup>
import { computed, defineAsyncComponent, h, onMounted, onBeforeUnmount, ref, shallowRef } from 'vue';
import { WALLET_STATE_DIRTY_EVENT } from './state-sync-bus.js';
import { SWAP_LEDGER_STORAGE_KEY, listAllSwaps, listPendingSwaps } from './cross-chain-swap.js';
import { openSwapNotice, swapNeedsVaseNow } from './open-swaps.js';
import { hostedPayments, isExtensionOrigin, networkLabel, network, networkChoices, networkChoiceVisible, chooseNetwork, networkToReloadFor, refuseSignInForAnotherNetwork, waitingNetworks, watchNetworkOpening, walletCheckpoint, walletCheckpointWithRetry, walletOrigin, sharedAccountWallet, qualifiedAccountWalletChain, extensionAccountWalletChain, lastVerifiedCheckpoint, regtestCapture, verifiedChainProfile, resolveTargetNetworkForRequest } from './wallet-profile.js';
import { networkLabel as formatNetworkLabel, opensAtLaunch } from './networks.js';
import { openNotice, startedFromOneTimeLink } from './network-notice.js';
import NetworkOpenNotice from './NetworkOpenNotice.vue';
import OpenSwaps from './OpenSwaps.vue';
import { WalletConnectError } from '@givelotus/browser-connect/wallet';
import { buildAppSecretApprovalPrompt } from './app-secret-derivation.js';
import { createPendingApprovalController } from './pending-approvals.js';
import { startExtensionApprovalSession, startOpenerAuthSession } from './connect-session.js';
import {
  clearSignInGrants,
  createSeedKeyAccess,
  createSignInGrantStore,
} from './sign-in.js';
import { matchWalletChain } from './account-backup-client.js';
import { belongsToPreviousTestnet, hasPreviousTestnetVault, resetTestnetBackupMessage, resetTestnetWalletMessage } from './account-backup-network.js';
import { archiveAccountWallet, inspectAccountWallet, inspectPreviousAccountWallet } from './account-wallet-local.js';
import { forgetExpiry, lockedExpiryPrompt } from './coin-expiry.js';
import SegmentedToggle from './SegmentedToggle.vue';
import RecoveryVerifyCard from './RecoveryVerifyCard.vue';
import {
  RECOVERY_SHARE_PRESETS,
  encodeRecoveryCode,
  encodeRecoveryShares,
  inspectRecoveryInput,
  nextRecoverySharePresetIndex,
} from './recovery-code.js';
import { verifyRecoveryBackup } from './recovery-verify.js';
import { useTestnetAppUpdate } from './testnet-app-update.js';
import { extractPaymentRequestHash } from './pay-request.js';
import { completeDirectAuthRequest, consumeAccountHashIntent, shouldInvalidateSendOnPageHide } from './entry-handoffs.js';
import { submittedReceipt } from './payment-intent.js';
import { archiveVault, backup, changeVaultPassword, importPairedSeed, openVault, vaultIdentifier, vaultStatus } from './vault.js';
import { detectExtensionRuntime } from './wallet-nav.js';
import {
  clearExtensionAccountSession,
  completeExtensionAccountHandoff,
  consumeExtensionUnlockCredential,
  getExtensionAccountSession,
  onExtensionAccountSessionUpdated,
  readPendingExtAuthNonce,
  startExtensionAccountLogin,
} from './extension-account-handoff.js';
import {
  DEFAULT_VAULT_SESSION_TTL_MS,
  clearExtensionVaultSession,
  hydrateExtensionVaultSessionPayload,
  restoreExtensionVaultSession,
  saveExtensionVaultSession,
  subscribeExtensionVaultSessionCleared,
  touchExtensionVaultSession,
} from './extension-vault-session.js';
import {
  clearLocalPasskeys,
  dismissPasskeyPrompt,
  enrollLocalPasskey,
  isPasskeyPromptDismissed,
  listLocalPasskeys,
  removeLocalPasskey,
  supportsPasskey,
  unlockWithLocalPasskey,
} from './local-passkey.js';
import { PASSWORD_STRENGTH_PROPS } from './password-strength-labels.js';
import { CLAIM_CREATE_NOTICE, CLAIM_UNLOCK_NOTICE, claimWalletNotice, clearClaimEntryUrl } from './claim-entry.js';
import {
  AUTO_LOCK_OPTIONS,
  getAutoLockMinutes,
  setAutoLockMinutes,
  shouldAutoLockOnVisibilityChange,
} from './auto-lock.js';
import { attemptReturnToOpener, safeReturnOrigin } from './connect-return.js';
import { parseRelayPairingFragment } from './relay-pairing.js';
import { createRelayLeader } from './relay-leader.js';
import { defaultRelaySessionManager } from './relay-wallet-session.js';
import { defaultSessionAllowanceStore } from './session-allowance.js';
import lotusIconUrl from '../public/lotus-icon.png';

// Lazy-load heavy secondary views & wallet engine modules so initial extension
// pop-open parses only the lightweight unlock/create shell.
const AuthApproval = defineAsyncComponent(() => import('./AuthApproval.vue'));
const MessageSignApproval = defineAsyncComponent(() => import('./MessageSignApproval.vue'));
const CrossChainApproval = defineAsyncComponent(() => import('./CrossChainApproval.vue'));
const CheckoutApproval = defineAsyncComponent(() => import('./CheckoutApproval.vue'));
const SessionAllowanceBanner = defineAsyncComponent(() => import('./SessionAllowanceBanner.vue'));
const RelaySessionBanner = defineAsyncComponent(() => import('./RelaySessionBanner.vue'));
const RelayPairingApproval = defineAsyncComponent(() => import('./RelayPairingApproval.vue'));
const AccountWalletPanel = defineAsyncComponent(() => import('./AccountWalletPanel.vue'));
const UiPasswordStrength = defineAsyncComponent(() => import('@givelotus/ui').then((m) => m.UiPasswordStrength));
const UiSelect = defineAsyncComponent(() => import('@givelotus/ui').then((m) => m.UiSelect));
const WalletPairing = defineAsyncComponent(() => import('./WalletPairing.vue'));
const GiftClaimView = defineAsyncComponent(() => import('./GiftClaimView.vue'));

const loadLiveWallet = () => import('./live-wallet.js');
const loadAccountWalletFlow = () => import('./account-wallet-flow.js');
const loadDevicePairing = () => import('./device-pairing.js');

// A locked wallet holds no keys and cannot refresh funds that are about to expire; it can
// only say so. The dates were left by the last unlocked session.
const lockedFundsPrompt = lockedExpiryPrompt();
// Vase claims nothing while it is locked, and it locks itself. Read again at each lock.
const swapLedgerVersion = ref(0);
const openSwapPrompt = computed(() => (swapLedgerVersion.value >= 0 && !seed.value ? openSwapNotice(listAllSwaps(), { locked: true }) : ''));
const loadWallet = () => import('./LiveWallet.vue');
const LiveWallet = defineAsyncComponent({
  loader: loadWallet,
  delay: 0,
  loadingComponent: () => h('p', { class: 'wallet wallet-startup', role: 'status' }, 'Opening wallet…'),
  errorComponent: () => h('main', { class: 'wallet wallet-startup' }, [
    h('p', { role: 'alert' }, 'Vase couldn’t load the wallet.'),
    h('a', { href: location.href }, 'Reload Vase'),
  ]),
});

let idlePreloadScheduled = false;
function scheduleIdlePreload() {
  if (idlePreloadScheduled) return;
  idlePreloadScheduled = true;
  const runPreload = () => {
    void loadLiveWallet().catch(() => {});
    void loadWallet().catch(() => {});
  };
  if (typeof globalThis.requestIdleCallback === 'function') {
    globalThis.requestIdleCallback(runPreload, { timeout: 1500 });
  } else {
    setTimeout(runPreload, 0);
  }
}

const props = defineProps({
  registration: Promise,
  paymentEntry: Object,
  pairEntry: Object,
  authEntry: Object,
  claimEntry: Object,
  connectEntry: Boolean,
  relayEntry: Object,
  extApproval: Boolean,
  extSilent: Boolean,
  // The network a link on this load is for, when that network is not open yet.
  linkNetwork: Object,
});
const { updateReady, applying, online, updateError, updated, applyUpdate } =
  useTestnetAppUpdate(props.registration, walletOrigin);

const isAuthFlow = computed(() => Boolean(props.connectEntry || props.extApproval || props.extSilent));
const isOpenerConnectFlow = computed(() => Boolean(props.connectEntry && !props.relayEntry && !props.extApproval && !props.extSilent));
const connectMissingOpener = ref(Boolean(props.connectEntry && !props.relayEntry && !props.extApproval && !window.opener));
const connectOriginInfo = ref(null);
const connectApproval = ref(null);
const connectIntentApproval = ref(null);
const connectSignMessageApproval = ref(null);
const connectCrossChainApproval = ref(null);
const connectCompleted = ref(null);
const relayPairingApproval = ref(null);
const relayHandoffComplete = ref(false);
const relayEntryError = ref(props.relayEntry?.error || '');
const connectBusy = ref(false);
const connectRemember = ref(false);
const connectStatus = ref('');
const accountUnsupportedMessage = ref('');
const signedInSites = ref([]);
let connectSession = null;
let relayLeader = null;
let startScannedRelayPairing = null;
let lastConnectDecision = 'complete';
const pendingApprovals = createPendingApprovalController({
  onSlotChange(slot, payload) {
    if (slot === 'auth') {
      connectApproval.value = payload;
      if (payload) {
        connectRemember.value = false;
        connectBusy.value = false;
      }
    } else if (slot === 'intent') {
      connectIntentApproval.value = payload;
      if (payload) connectBusy.value = false;
    } else if (slot === 'signMessage') {
      connectSignMessageApproval.value = payload;
      if (payload) connectBusy.value = false;
    } else if (slot === 'crossChain') {
      connectCrossChainApproval.value = payload;
      if (payload) connectBusy.value = false;
    } else if (slot === 'relayPairing') {
      relayPairingApproval.value = payload;
      connectBusy.value = false;
    }
  },
  onCancelAll() {
    connectBusy.value = false;
  },
});
function cancelPendingApprovals(reason = 'wallet_switched') {
  pendingApprovals.cancelAll(reason);
  pendingAuthEntry.value = null;
  connectBusy.value = false;
  void defaultRelaySessionManager.revokeAll(reason);
  defaultSessionAllowanceStore.revokeAllRelayedSessions();
}

const checkpoint = ref('');
const walletIdentifier = ref('');
const mode = ref('');
const password = ref('');
const confirmation = ref('');
const file = ref();
const recoveryCode = ref('');
const recoveryTab = ref('code');
const sharePresetIndex = ref(0);
const currentSharePreset = computed(() => RECOVERY_SHARE_PRESETS[sharePresetIndex.value]);
const recoveryShares = ref([]);
const recoveryCopyStatus = ref('');
const settingsRestoreInput = ref('');
const settingsVerifyStatus = ref('');
const settingsVerifyError = ref('');
const activeNetId = ref(network?.id ?? '');
// The networks this browser can use, and the ones still waiting for their
// node to show its first block. Both change when a waiting network opens.
const usableNetworks = ref([...networkChoices]);
const notOpenNetworks = ref(waitingNetworks());
const logoutNetworkOptions = computed(() => [
  ...usableNetworks.value.map((item) => ({ value: item.id, label: item.name })),
  ...notOpenNetworks.value.map((item) => ({ value: item.id, label: `${item.name} · not open yet`, disabled: true })),
]);
let networkOpening = null;
const activeNetworkObj = computed(() =>
  usableNetworks.value.find((item) => item.id === activeNetId.value) ?? network,
);
const activeNetworkLabel = computed(() =>
  activeNetworkObj.value ? formatNetworkLabel(activeNetworkObj.value) : networkLabel,
);

// A waiting network has opened. Its first opening made it the stored choice,
// so the next load of this page opens on it. This page keeps working on the
// network it loaded on and offers a reload; nothing reloads or switches by
// itself. A page that began from a one-time link is not offered one.
const openedNetwork = shallowRef(null);
let notice = null;
function refreshOpenNotice() {
  openedNetwork.value = notice?.current() ?? null;
}
function onNetworkOpened(opened) {
  usableNetworks.value = [...networkChoices];
  notOpenNetworks.value = waitingNetworks();
  notice ??= openNotice({ oneTimeLink: startedFromOneTimeLink(props, accountHashIntent), reloadFor: networkToReloadFor });
  notice.add(opened);
  refreshOpenNotice();
}
// Either network menu, and "Stay on" in the notice. The choice is stored; the
// page loads again only when it is on another network.
const networkChoiceError = ref('');
function pickNetwork(id) {
  networkChoiceError.value = '';
  try {
    chooseNetwork(id);
  } catch (failure) {
    networkChoiceError.value = failure.message;
  }
  refreshOpenNotice();
}
// The link this page was opened with is for a network that is not open yet.
// Once it is, a reload finds the link still in the address and loads there.
const linkNetworkOpen = computed(() => Boolean(props.linkNetwork && usableNetworks.value.includes(props.linkNetwork)));
const linkNetworkTitle = computed(() => (props.linkNetwork?.rpcNetwork === 'main' ? 'Lotus mainnet' : props.linkNetwork?.name ?? ''));
// The page's network opens at launch and cannot be reached now.
const networkUnreachable = ref(false);
const otherNetwork = computed(() => usableNetworks.value.find(item => item.id !== network?.id && !opensAtLaunch(item)) ?? null);

function activeChainId() {
  try {
    return verifiedChainProfile()?.signing_chain_id_hex;
  } catch {
    return undefined;
  }
}
const previousTestnetLocalVault = computed(() =>
  mode.value === 'create' && hasPreviousTestnetVault(activeChainId()),
);
const onboardingRecoveryStatus = computed(() =>
  mode.value === 'recover'
    ? inspectRecoveryInput(recoveryCode.value, checkpoint.value, {
        chainId: activeChainId(),
      })
    : { state: 'empty', message: '' },
);
const settingsRecoveryStatus = computed(() =>
  inspectRecoveryInput(settingsRestoreInput.value, checkpoint.value, {
    chainId: activeChainId(),
  }),
);
const eraseConfirm = ref('');
const pendingPaymentRequest = ref(props.paymentEntry?.request ?? null);
const pendingPairEntry = ref(props.pairEntry?.request ?? null);
const pendingAuthEntry = ref(props.authEntry?.request ?? null);
const directAuthBusy = ref(false);
const directAuthError = ref('');
const paymentLinkError = ref(props.paymentEntry?.error ?? props.pairEntry?.error ?? props.authEntry?.error ?? '');
const pendingClaimEntry = ref(props.claimEntry ?? null);
const claimOverlayOpen = ref(false);
const claimOverlayPrompted = ref(false);
const giftPaymentChain = shallowRef(null);
const hasExistingWallet = computed(() =>
  Boolean(accountRecord.value)
  || ['unlock', 'migrate', 'account-unlock', 'account-recover-previous'].includes(mode.value),
);

const extensionAccountEnabled =
  isExtensionOrigin && hostedPayments && import.meta.env.VITE_VASE_SHARED_ACCOUNT === '1';
const extAccountSession = shallowRef(null);
const extAccountBusy = ref(false);
const extAccountError = ref('');
const extAccountStatus = ref('');
let unsubscribeExtAccountSession = null;

const pendingExtAuthNonce = ref(!isExtensionOrigin && sharedAccountWallet ? readPendingExtAuthNonce() : '');
const extAuthHandoffStatus = ref('');
const extAuthHandoffError = ref('');
const extAuthHandoffDone = ref(false);
let extAuthCompleting = false;

let extAccountRestoreInFlight = false;

async function tryRestoreExtensionAccountWallet() {
  if (
    !extensionAccountEnabled ||
    !extAccountSession.value ||
    seed.value ||
    !checkpoint.value ||
    extAccountRestoreInFlight
  ) {
    return;
  }
  extAccountRestoreInFlight = true;
  try {
    const credential = await consumeExtensionUnlockCredential();
    if (!credential) return;
    extAccountBusy.value = true;
    extAccountError.value = '';
    extAccountStatus.value = 'Restoring your Lotus account wallet…';
    try {
      const chain = extensionAccountWalletChain(checkpoint.value, accountRecord.value);
      const { restoreExtensionAccountWallet } = await loadAccountWalletFlow();
      const opened = await restoreExtensionAccountWallet({
        session: extAccountSession.value,
        credential,
        chain,
        checkpoint: checkpoint.value,
        serverOrigin: walletOrigin,
      });
      accountRecord.value = inspectAccountWallet(checkpoint.value);
      accountPrevious.value = inspectPreviousAccountWallet(checkpoint.value);
      walletIdentifier.value = vaultIdentifier(checkpoint.value);
      seed.value = opened.seed;
      mode.value = '';
      error.value = '';
      extAccountStatus.value = '';
      accountNotice.value = opened.notice || '';
      persistExtensionVaultSession(opened.seed);
      connectSession?.notifyUnlocked();
    } catch (failure) {
      extAccountStatus.value = '';
      extAccountError.value = failure instanceof Error ? failure.message : 'Could not restore Lotus account wallet.';
    } finally {
      extAccountBusy.value = false;
    }
  } finally {
    extAccountRestoreInFlight = false;
  }
}

async function refreshExtensionAccountSession() {
  if (!extensionAccountEnabled) return;
  try {
    extAccountSession.value = await getExtensionAccountSession();
    if (extAccountSession.value && !seed.value && checkpoint.value) {
      await tryRestoreExtensionAccountWallet();
    }
  } catch {
    extAccountSession.value = null;
  }
}

async function startExtensionLotusiaSignIn() {
  if (!extensionAccountEnabled || extAccountBusy.value) return;
  extAccountBusy.value = true;
  extAccountError.value = '';
  extAccountStatus.value = '';
  try {
    await startExtensionAccountLogin();
    extAccountStatus.value = 'Complete sign-in in the wallet.lotus.net tab…';
  } catch (failure) {
    extAccountError.value = failure instanceof Error ? failure.message : 'Could not start Lotusia sign-in.';
  } finally {
    extAccountBusy.value = false;
  }
}

async function signOutExtensionLotusiaAccount() {
  if (!extensionAccountEnabled || extAccountBusy.value) return;
  extAccountBusy.value = true;
  extAccountError.value = '';
  extAccountStatus.value = '';
  try {
    await clearExtensionAccountSession();
    await clearExtensionVaultSession();
    extAccountSession.value = null;
    if (seed.value) {
      lock({ clearExtensionSession: true });
    }
    extAccountStatus.value = 'Signed out of Lotusia in this extension.';
  } catch (failure) {
    extAccountError.value = failure instanceof Error ? failure.message : 'Could not sign out.';
  } finally {
    extAccountBusy.value = false;
  }
}

async function tryCompleteExtAuthHandoff(authority = null, auth = null) {
  if (!pendingExtAuthNonce.value || extAuthHandoffDone.value || extAuthCompleting) return;
  extAuthCompleting = true;
  extAuthHandoffError.value = '';
  try {
    let client = authority;
    if (!client) {
      const { newAccountClient } = await loadAccountWalletFlow();
      client = newAccountClient();
      // Only auto-complete when the browser already has an active Lotusia session.
      await client.account();
    }
    const outcome = await completeExtensionAccountHandoff(client, pendingExtAuthNonce.value, { auth });
    if (outcome.ok) {
      extAuthHandoffDone.value = true;
      pendingExtAuthNonce.value = '';
      extAuthHandoffStatus.value = 'Signed in to Vase extension — you can close this tab.';
    } else if (authority) {
      extAuthHandoffError.value = 'Could not confirm sign-in with the Vase extension. Make sure the extension is installed and try again.';
    }
  } catch (failure) {
    if (authority) {
      extAuthHandoffError.value = failure instanceof Error ? failure.message : 'Could not complete extension sign-in.';
    }
  } finally {
    extAuthCompleting = false;
  }
}

function clearClaimEntryFromUrl() {
  pendingClaimEntry.value = null;
  claimOverlayOpen.value = false;
  clearClaimEntryUrl();
  if (accountNotice.value === CLAIM_UNLOCK_NOTICE || accountNotice.value === CLAIM_CREATE_NOTICE) {
    accountNotice.value = '';
  }
}

// "Create Wallet & Claim" must never open a vault itself: it hands the user to the normal
// create/unlock form, and the claim opens once the wallet is ready.
async function createQuickWalletForClaim() {
  if (!checkpoint.value) return;
  claimOverlayOpen.value = false;
  error.value = '';
  accountNotice.value = claimWalletNotice(vaultStatus(checkpoint.value, { chainId: activeChainId() }));
  if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}
const submittedId = ref(submittedReceipt(location.hash));
const pendingMineIntent = ref(location.hash === '#mine');
const backupError = ref('');
const error = ref('');
const initErrorDetail = ref('');
const offlineNotice = ref('');
const busy = ref(false);
const restoringSession = ref(isExtensionOrigin);
const walletBusy = ref(false);
const miningBusy = ref(false);
const accountBusyOwner = shallowRef(null);
const accountBusy = computed(()=>accountBusyOwner.value!==null);
function setAccountBusy({owner,busy}) {
  if(!owner)return;
  if(busy && accountBusyOwner.value===null)accountBusyOwner.value=owner;
  else if(!busy && accountBusyOwner.value===owner)accountBusyOwner.value=null;
}
const accountRecord = shallowRef(null);
const grantWalletId = computed(() => accountRecord.value?.walletId || walletIdentifier.value);
const canRememberApproval = computed(() => (
  connectApproval.value?.action === 'login'
  && !connectApproval.value?.requestedChains?.length
  && !connectApproval.value?.requestedCustomerInfo?.fields?.length
));
const accountNotice = ref('');
const accountPrevious = ref(false);
const accountChain = shallowRef(null);
const onboardingTab = ref('new');
const newWalletType = ref('lotus');
const initialEnrollToken = ref('');
const accountHashIntent = consumeAccountHashIntent(globalThis.location, globalThis.history);
if (accountHashIntent?.kind === 'enroll') {
  initialEnrollToken.value = accountHashIntent.token;
  onboardingTab.value = 'new';
  newWalletType.value = 'lotus';
} else if (accountHashIntent?.kind === 'signin') {
  onboardingTab.value = 'restore';
  accountNotice.value = 'You already have a Lotus account — sign in below to unlock or restore your wallet.';
}
if (pendingAuthEntry.value) {
  const host = (() => {
    try { return new URL(pendingAuthEntry.value.origin).host; } catch { return pendingAuthEntry.value.origin; }
  })();
  accountNotice.value = `Unlock your wallet to sign in to ${host}.`;
}
const canLocalPasskey = !isExtensionOrigin && supportsPasskey();
const isExtensionRuntime = detectExtensionRuntime();
const localPasskeys = ref([]);
const localPasskeyLabel = ref('');
const localPasskeyBusy = ref(false);
const localPasskeyError = ref('');
const localPasskeyStatus = ref('');
const passkeyBannerDismissed = ref(false);
const showUpdateBanner = computed(() =>
  Boolean(hostedPayments && (updateReady.value || applying.value || updated.value || updateError.value)),
);
const showPasskeyPromptBanner = computed(
  () =>
    Boolean(seed.value) &&
    !accountRecord.value &&
    canLocalPasskey &&
    localPasskeys.value.length === 0 &&
    !passkeyBannerDismissed.value &&
    !showUpdateBanner.value,
);
let accountTask;
const seed = shallowRef();
let silentSeed = null;

function clearSilentSeed() {
  if (silentSeed) {
    silentSeed.fill(0);
    silentSeed = null;
  }
}

function handleSilentSession(silentSession) {
  clearSilentSeed();
  if (!props.extSilent || !isExtensionOrigin || !checkpoint.value) return null;
  if (!['unlock', 'account-unlock'].includes(mode.value)) return null;
  const hydrated = hydrateExtensionVaultSessionPayload(silentSession?.vaultSession, {
    checkpoint: checkpoint.value,
    walletId: grantWalletId.value,
    ttlMs: DEFAULT_VAULT_SESSION_TTL_MS,
  });
  if (!hydrated) return null;
  silentSeed = hydrated.seed;
  return { expiresAt: hydrated.expiresAt };
}
let timer;
let generation = 0;
let deadline = 0;
const autoLockMinutes = ref(getAutoLockMinutes());
const autoLockOptions = AUTO_LOCK_OPTIONS.map((opt) => ({
  value: String(opt.minutes),
  label: opt.label,
  testId: `auto-lock-${opt.minutes}m`,
}));
function activeAutoLockTimeoutMs() {
  return isExtensionOrigin ? DEFAULT_VAULT_SESSION_TTL_MS : autoLockMinutes.value * 60 * 1000;
}
function updateAutoLockMinutes(nextMinutes) {
  autoLockMinutes.value = setAutoLockMinutes(nextMinutes);
  resetTimer();
}
const EXTENSION_SESSION_TOUCH_THROTTLE_MS = 15_000;
let lastExtensionSessionTouchMs = 0;
let unsubscribeExtVaultSession = null;

function persistExtensionVaultSession(activeSeed) {
  if (!isExtensionOrigin || !activeSeed || !checkpoint.value) return;
  lastExtensionSessionTouchMs = Date.now();
  void saveExtensionVaultSession({
    seed: activeSeed,
    checkpoint: checkpoint.value,
    walletId: grantWalletId.value,
    accountWallet: Boolean(accountRecord.value),
    ttlMs: DEFAULT_VAULT_SESSION_TTL_MS,
  });
}

async function tryRestoreExtensionVaultSession() {
  if (!isExtensionOrigin || seed.value || !checkpoint.value) return false;
  if (mode.value === 'create') {
    void clearExtensionVaultSession();
    return false;
  }
  if (!['unlock', 'account-unlock'].includes(mode.value)) return false;
  const opening = generation;
  const restored = await restoreExtensionVaultSession({
    checkpoint: checkpoint.value,
    walletId: grantWalletId.value,
    ttlMs: DEFAULT_VAULT_SESSION_TTL_MS,
  });
  if (!restored) return false;
  if (opening !== generation || seed.value) {
    restored.seed.fill(0);
    return false;
  }
  seed.value = restored.seed;
  lastExtensionSessionTouchMs = Date.now();
  resetTimer();
  connectSession?.notifyUnlocked();
  return true;
}
function onMiningActive(active) {
  miningBusy.value = Boolean(active);
  resetTimer();
}

function refreshLocalPasskeys() {
  localPasskeys.value = checkpoint.value && !accountRecord.value
    ? listLocalPasskeys(checkpoint.value)
    : [];
  passkeyBannerDismissed.value = checkpoint.value
    ? isPasskeyPromptDismissed(checkpoint.value)
    : false;
}
function dismissLocalPasskeyBanner() {
  passkeyBannerDismissed.value = true;
  if (checkpoint.value) dismissPasskeyPrompt(checkpoint.value);
}
function inspectMode() {
  accountPrevious.value=false;
  try {accountRecord.value=inspectAccountWallet(checkpoint.value);}
  catch(failure) {
    // Never treat unreadable storage as an uninitialized wallet. The
    // independently validated previous witness may be explicitly restored.
    accountRecord.value=inspectPreviousAccountWallet(checkpoint.value);
    if(!accountRecord.value)throw failure;
    accountPrevious.value=true;
  }
  if(!accountRecord.value) {
    const previous=inspectPreviousAccountWallet(checkpoint.value);
    if(previous){accountRecord.value=previous;accountPrevious.value=true;}
  }
  mode.value=accountRecord.value?(accountPrevious.value?'account-recover-previous':'account-unlock'):vaultStatus(checkpoint.value, { chainId: network?.value?.chainId ?? activeChainId() });
  if (pendingClaimEntry.value && !claimOverlayPrompted.value) {
    claimOverlayPrompted.value = true;
    if (hasExistingWallet.value) {
      // Wallet already exists in this browser: stay on the unlock screen with a clear banner
      // so the user can unlock immediately (passkey/autofill) and jump straight into claiming.
      claimOverlayOpen.value = false;
      accountNotice.value = CLAIM_UNLOCK_NOTICE;
    } else {
      claimOverlayOpen.value = true;
    }
  }
  refreshLocalPasskeys();
  if (sharedAccountWallet) {
    try {
      accountChain.value = qualifiedAccountWalletChain(checkpoint.value, accountRecord.value);
      if (accountRecord.value && !matchWalletChain(accountRecord.value.scope, accountChain.value)) {
        throw new Error(belongsToPreviousTestnet(accountRecord.value.scope, accountChain.value)
          ? resetTestnetBackupMessage : 'Account wallet network binding differs from this release.');
      }
    } catch (chainError) {
      if (!offlineNotice.value) throw chainError;
      const scope = accountRecord.value?.scope;
      accountChain.value = scope
        ? { ProfileID: scope.ProfileID, ChainID: scope.ChainID, Genesis: scope.Genesis, Checkpoint: scope.Checkpoint }
        : null;
    }
  }
}
async function refreshSignedInSites() {
  if (!checkpoint.value || !grantWalletId.value) {
    signedInSites.value = [];
    return;
  }
  const now = Date.now();
  const store = createSignInGrantStore(checkpoint.value, grantWalletId.value);
  signedInSites.value = (await store.list())
    .filter(grant => Date.parse(grant.expiresAt) > now)
    .sort((a, b) => a.origin.localeCompare(b.origin));
}
function requestAuthApproval(approval, signal) {
  return pendingApprovals.request('auth', approval, signal);
}
async function decideSignIn(approved, extra = {}) {
  if (!pendingApprovals.hasPending('auth')) return;
  lastConnectDecision = approved ? 'approved' : 'rejected';
  connectBusy.value = true;
  let chainAddresses;
  const requestedChains = connectApproval.value?.requestedChains;
  if (approved && Array.isArray(requestedChains) && requestedChains.length > 0 && seed.value) {
    try {
      // An address is given only for the network this page loaded on.
      const liveMod = await loadLiveWallet();
      const wallet = await liveMod.openVaseWallet(seed.value);
      let verifiedCaip2;
      try { verifiedCaip2 = verifiedChainProfile()?.caip2; } catch { /* ignore */ }
      const activeCaip2 = wallet.caip2 || wallet.chain?.caip2 || verifiedCaip2 || liveMod.paymentChain?.caip2;
      if (activeCaip2 && requestedChains.includes(activeCaip2)) {
        const addr = wallet.localReceiveAddress?.()?.raw;
        if (addr) {
          chainAddresses = { [activeCaip2]: addr };
        }
      }
    } catch {
      // Best-effort chain address lookup; sign-in still proceeds without chainAddresses if unavailable.
    }
  }
  pendingApprovals.decide('auth', {
    approved,
    rememberOrigin: approved && canRememberApproval.value && connectRemember.value,
    ...(chainAddresses ? { chainAddresses } : {}),
    ...(extra?.customerInfo ? { customerInfo: extra.customerInfo } : {}),
  });
}
function requestIntentApproval(approval, signal) {
  return pendingApprovals.request('intent', approval, signal);
}
function decideIntent(approved, extra = {}) {
  if (!pendingApprovals.hasPending('intent')) return;
  lastConnectDecision = approved ? 'approved' : 'rejected';
  connectBusy.value = true;
  pendingApprovals.decide('intent', {
    approved,
    ...(extra?.customerInfo ? { customerInfo: extra.customerInfo } : {}),
    ...(extra?.sessionAllowance ? { sessionAllowance: extra.sessionAllowance } : {}),
    ...(extra?.grantSessionAllowance !== undefined
      ? { grantSessionAllowance: extra.grantSessionAllowance }
      : {}),
    ...(extra?.editedSessionAllowance
      ? { editedSessionAllowance: extra.editedSessionAllowance }
      : {}),
    ...(extra?.redeemedCouponTokenId
      ? { redeemedCouponTokenId: extra.redeemedCouponTokenId }
      : {}),
  });
}
function requestSignMessageApproval(approval, signal) {
  return pendingApprovals.request('signMessage', approval, signal);
}
function decideSignMessage(approved) {
  if (!pendingApprovals.hasPending('signMessage')) return;
  lastConnectDecision = approved ? 'approved' : 'rejected';
  connectBusy.value = true;
  pendingApprovals.decide('signMessage', { approved });
}
function requestCrossChainApproval(approval, signal) {
  return pendingApprovals.request('crossChain', approval, signal);
}
function decideCrossChain(approved) {
  if (!pendingApprovals.hasPending('crossChain')) return;
  lastConnectDecision = approved ? 'approved' : 'rejected';
  connectBusy.value = true;
  pendingApprovals.decide('crossChain', { approved });
}
function requestRelayPairingApproval(proposal) {
  return pendingApprovals.request('relayPairing', proposal);
}
function decideRelayPairing(approved) {
  if (!pendingApprovals.hasPending('relayPairing')) return;
  connectBusy.value = true;
  pendingApprovals.decide('relayPairing', { approved });
}
function closeConnectWindow() {
  connectSession?.close();
  attemptReturnToOpener(window, {
    origin: connectCompleted.value?.origin || connectOriginInfo.value?.origin || '',
    navigateFallback: false,
  });
}
async function decideDirectAuth(approved) {
  if (!pendingAuthEntry.value || directAuthBusy.value) return;
  directAuthBusy.value = true;
  directAuthError.value = '';
  const request = pendingAuthEntry.value;
  try {
    const outcome = await completeDirectAuthRequest(request, seed.value, {
      approved,
      navigate: (url) => {
        window.location.assign(url);
      },
    });
    pendingAuthEntry.value = null;
    accountNotice.value = '';
    if (request.responseMode === 'post') {
      connectCompleted.value = {
        status: outcome.status,
        domain: outcome.domain,
        returnUrl: outcome.returnUrl,
        verificationCode: outcome.verificationCode || '',
      };
    }
  } catch (failure) {
    directAuthError.value = failure instanceof Error ? failure.message : 'Could not complete sign-in.';
  } finally {
    directAuthBusy.value = false;
  }
}
function returnToConnectSite() {
  const origin = connectCompleted.value?.origin || connectOriginInfo.value?.origin || '';
  const allowLoopback = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  attemptReturnToOpener(window, {
    origin,
    navigateFallback: true,
    allowLoopback,
  });
}
function handleScannedConnectIntent(intent) {
  if (intent?.kind === 'auth') {
    directAuthError.value = '';
    pendingAuthEntry.value = intent;
    return;
  }
  if (!intent || intent.kind !== 'connect') return;
  relayEntryError.value = '';
  const allowInsecureLocalhost =
    location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  let parsed;
  try {
    parsed = parseRelayPairingFragment(intent.fragment || intent.uri, {
      allowInsecureLocalhost,
    });
  } catch (err) {
    relayEntryError.value =
      err instanceof Error && err.message ? err.message : 'Invalid Vase Connect QR code.';
    return;
  }
  if (!startScannedRelayPairing) {
    startAuthBridge();
  }
  startScannedRelayPairing?.(parsed);
}
function startAuthBridge() {
  if (connectSession || (!checkpoint.value && !props.extSilent)) return;
  const activeSeed = () => (props.extSilent ? silentSeed : seed.value);
  const getOptions = () => {
    const activeGen = generation;
    return {
      grants: createSignInGrantStore(checkpoint.value, grantWalletId.value),
      keys: createSeedKeyAccess(activeSeed),
      approve: (approval, signal) => {
        refuseSignInForAnotherNetwork(approval?.requestedChains);
        return requestAuthApproval(approval, signal);
      },
      assertLive: () => {
        if (activeGen !== generation || !activeSeed()) {
          throw new WalletConnectError('wallet_locked');
        }
      },
      signMessage: {
        getWallet: async (networkContext = {}) => {
          const current = activeSeed();
          if (!current) return null;
          // Refuses a request that names another network than this page's.
          if (networkContext?.network || networkContext?.address) await resolveTargetNetworkForRequest(networkContext);
          return (await loadLiveWallet()).openVaseWallet(current);
        },
        approve: requestSignMessageApproval,
      },
      appSecret: {
        getSeed: () => activeSeed(),
        approve: (approval, signal) => requestSignMessageApproval(
          buildAppSecretApprovalPrompt(approval, {
            network: activeNetworkObj.value?.id ?? network?.id ?? 'testnet',
          }),
          signal,
        ),
      },
      crossChain: {
        getSeed: () => activeSeed(),
        getWallet: async () => {
          const current = activeSeed();
          return current ? (await loadLiveWallet()).openVaseWallet(current) : null;
        },
        getNetwork: () => network?.id,
        getWalletName: () => activeWalletName.value,
        approve: requestCrossChainApproval,
      },
      couponDrops: {
        getSeed: () => activeSeed(),
        getChain: async () => (await loadLiveWallet()).paymentChain,
      },
      ...(!(props.extApproval && regtestCapture) && { fulfillIntent: {
        resolveNetwork: async (routingInput) => {
          const match = await resolveTargetNetworkForRequest(routingInput);
          if (!match) return null;
          return { ...match.resolved, targetNetwork: match.targetNetwork };
        },
        getWallet: async (networkContext = {}) => {
          const current = activeSeed();
          if (!current) return null;
          // Refuses a request that names another network than this page's.
          if (!networkContext?.resolvedNetwork && (networkContext?.caip2 || networkContext?.network)) {
            await resolveTargetNetworkForRequest(networkContext);
          }
          return (await loadLiveWallet()).openVaseWallet(current);
        },
        getOriginSigner: async (origin) => {
          const current = activeSeed();
          if (!current || !origin) return undefined;
          const [{ deriveSlip13Identity }, { schnorr }, { randomBytes }] = await Promise.all([
            import('@givelotus/browser-connect/wallet'),
            import('@noble/curves/secp256k1'),
            import('@noble/hashes/utils'),
          ]);
          const identity = deriveSlip13Identity(current, origin);
          const pubkey = identity.pubkey;
          identity.dispose();
          return {
            pubkey,
            sign(digestBytes) {
              const live = activeSeed();
              if (!live) throw new WalletConnectError('wallet_locked');
              const fresh = deriveSlip13Identity(live, origin);
              try {
                return schnorr.sign(digestBytes, fresh.secret, randomBytes(32));
              } finally {
                fresh.dispose();
              }
            },
          };
        },
        approve: requestIntentApproval,
      } }),
    };
  };
  const handlers = {
    getOptions,
    onOrigin: (info) => { connectOriginInfo.value = info; },
    onState: (state) => { connectStatus.value = state; },
    onAccountUnsupported: (err) => {
      accountUnsupportedMessage.value = err?.message || 'This Vase account does not support browser sign-in yet.';
    },
    beforeClose: sendPendingAccountState,
    onClose: (info) => {
      connectSession = null;
      if (!props.extSilent && !info?.keepWindowOpen && !accountUnsupportedMessage.value && isAuthFlow.value) {
        // A window that closes itself would take a claim or refund with it that is not in a block yet.
        const staysOpen = swapNeedsVaseNow(listAllSwaps());
        if (isOpenerConnectFlow.value) {
          const origin = connectOriginInfo.value?.origin || '';
          const domain = connectOriginInfo.value?.domain || '';
          const allowLoopback = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
          connectCompleted.value = {
            status: lastConnectDecision,
            origin,
            domain,
            returnUrl: safeReturnOrigin(origin, { allowLoopback }),
          };
          if (!staysOpen) attemptReturnToOpener(window, { origin, navigateFallback: false, allowLoopback });
          return;
        }
        if (!staysOpen && typeof window !== 'undefined' && typeof window.close === 'function') {
          window.close();
        }
      }
    },
  };
  if (props.extSilent) {
    connectSession = startExtensionApprovalSession({
      ...handlers,
      portName: 'vase-silent',
      silentOnly: true,
      onSilentSession: handleSilentSession,
      onSilentRequestComplete: clearSilentSeed,
    });
  } else if (props.extApproval) {
    connectSession = startExtensionApprovalSession(handlers);
  } else if (props.connectEntry && !props.relayEntry && !connectMissingOpener.value) {
    connectSession = startOpenerAuthSession({ win: window, ...handlers });
  }

  if (!props.extSilent && !props.extApproval && !relayLeader) {
    const startRelayedPairing = (pairingPayload) => {
      defaultRelaySessionManager.startPairingSession({
        parsedPairing: pairingPayload,
        getOptions,
        onPropose: requestRelayPairingApproval,
        onSecurityViolation: ({ message }) => {
          relayEntryError.value = message || 'Remote connection terminated due to a security violation.';
        },
      });
    };
    startScannedRelayPairing = startRelayedPairing;
    relayLeader = createRelayLeader({
      onPairingHandoff: startRelayedPairing,
      onRevokeSession: (sessionId) => {
        void defaultRelaySessionManager.revokeSession(sessionId, 'peer_tab_revoked');
      },
      onWalletLocked: () => {
        void defaultRelaySessionManager.revokeAll('wallet_locked');
        defaultSessionAllowanceStore.revokeAllRelayedSessions();
      },
    });
    if (props.relayEntry?.parsed) {
      void relayLeader.handoffOrBecomeLeader(props.relayEntry.parsed).then((outcome) => {
        if (outcome.handedOff) {
          relayHandoffComplete.value = true;
          if (typeof window !== 'undefined' && typeof window.close === 'function') {
            window.close();
          }
        }
      });
    } else {
      void relayLeader.tryAcquireLeadership();
    }
  }
}
function describeInitFailure(failure) {
  const name = String(failure?.name ?? '');
  const msg = String(failure?.message ?? '').trim();
  const status = Number(failure?.httpStatus);
  if (name === 'SecurityError' || name === 'QuotaExceededError' || /localStorage|storage|site data|access is denied/i.test(msg)) {
    return 'Reason: Browser storage is blocked. Allow cookies/site data for Vase or exit Private Browsing.';
  }
  if (Number.isInteger(status) && status > 0) {
    if (status === 403) return 'Reason: Wallet node returned HTTP 403 (a browser setting, extension, or proxy may be stripping same-origin headers).';
    if (status === 503) return 'Reason: Wallet node returned HTTP 503 (node may be restarting or syncing).';
    return `Reason: Wallet node returned HTTP ${status}.`;
  }
  if (name === 'AbortError' || name === 'TimeoutError' || /timed out|timeout|aborted/i.test(msg)) {
    return 'Reason: Connection to the wallet node timed out.';
  }
  if (name === 'TypeError' || /failed to fetch|networkerror|load failed|network request failed/i.test(msg)) {
    return 'Reason: Could not reach the wallet server (check your connection, VPN, or content blocker).';
  }
  if (/does not match|genesis|checkpoint|configured address|profile/i.test(msg)) {
    return `Reason: ${msg} Try a hard refresh or updating Vase.`;
  }
  return msg ? `Reason: ${msg.slice(0, 160)}` : '';
}

async function init() {
  offlineNotice.value = '';
  initErrorDetail.value = '';
  networkUnreachable.value = false;
  let unreachable = false;
  try {
    try {
      // A network that opens at launch may be answered at first by a gateway
      // that has not seen it open yet: ask a few times before giving up.
      const launched = opensAtLaunch(network) && !lastVerifiedCheckpoint();
      checkpoint.value = (await (launched ? walletCheckpointWithRetry() : walletCheckpoint())).hash;
    } catch (failure) {
      unreachable = opensAtLaunch(network);
      // Allow unlocking any existing wallet in this browser (local or account-backed)
      // using its last verified checkpoint when the network/node is unreachable,
      // so users can always access their Recovery Code or download a backup.
      const known = lastVerifiedCheckpoint() ?? (network?.genesis?.from === 'constant' ? network.genesis.hash : null);
      if (!known) throw failure;
      const hasLocalWallet = ['unlock', 'migrate'].includes(vaultStatus(known, { chainId: network?.value?.chainId ?? activeChainId() }));
      const hasAccountWallet = Boolean(
        (sharedAccountWallet || extensionAccountEnabled) && (inspectAccountWallet(known) || inspectPreviousAccountWallet(known)),
      );
      if (!hasLocalWallet && !hasAccountWallet) throw failure;
      checkpoint.value = known;
      offlineNotice.value = 'Unable to connect to indexer — you can still unlock your wallet to view cached balances, Recovery Code, or backups.';
    }
    walletIdentifier.value = vaultIdentifier(checkpoint.value);
    inspectMode();
    if (isExtensionOrigin && !props.extSilent) {
      await tryRestoreExtensionVaultSession();
      if (!seed.value && extensionAccountEnabled) {
        await refreshExtensionAccountSession();
      }
    }
    if (!props.extSilent && pendingExtAuthNonce.value) {
      if (mode.value === 'create') onboardingTab.value = 'restore';
    }
    if (!props.extSilent && pendingPairEntry.value && mode.value === 'create') {
      mode.value = 'pair';
    }
    if (!props.extSilent) {
      void refreshSignedInSites();
    }
    startAuthBridge();
    if (!props.extSilent) {
      scheduleIdlePreload();
    }
    error.value = '';
    initErrorDetail.value = '';
  } catch (failure) {
    mode.value = '';
    networkUnreachable.value = unreachable && !checkpoint.value;
    error.value = networkUnreachable.value ? '' : 'Cannot reach or verify the wallet or its storage. Nothing has been replaced.';
    initErrorDetail.value = networkUnreachable.value ? '' : describeInitFailure(failure);
    if (props.extSilent) {
      startAuthBridge();
    }
  } finally {
    restoringSession.value = false;
  }
}
let accountStateSyncModule;
const loadAccountStateSync = () => (accountStateSyncModule ??= import('./account-state-sync.js'));
let sessionAccountSync = null;
let stateSyncTimer = null;
let stateSyncInFlight = false;
let stateSyncQueued = false;
const unlockedAccountSession = shallowRef(null);
const cloudWallets = shallowRef([]);
const walletSwitching = ref(false);
const walletSwitchError = ref('');
const walletNameVersion = ref(0);

const activeWalletName = computed(() => {
  void walletNameVersion.value;
  const cp = checkpoint.value;
  if (cp) {
    try {
      const stored = localStorage.getItem(`vase-wallet-name:1:${cp}`);
      if (stored && stored.trim()) return stored.trim();
    } catch { /* ignore storage errors */ }
  }
  const activeId = accountRecord.value?.scope?.WalletID;
  if (activeId) {
    const match = cloudWallets.value.find(row => !row.deleted && row.scope?.WalletID === activeId);
    if (match?.walletName) return match.walletName;
    if (match?.defaultAddress) {
      const addr = match.defaultAddress.trim();
      return addr.length > 20 ? `${addr.slice(0, 10)}…${addr.slice(-6)}` : addr;
    }
  }
  return 'Default';
});

function clearUnlockedAccountSession() {
  const prev = unlockedAccountSession.value;
  if (prev) {
    prev.auth?.exportKey?.fill?.(0);
    prev.auth?.prfKey?.fill?.(0);
    prev.credential?.secret?.fill?.(0);
  }
  unlockedAccountSession.value = null;
  cloudWallets.value = [];
  walletSwitchError.value = '';
}

function captureUnlockedAccountSession(auth, authority, credential) {
  clearUnlockedAccountSession();
  if (!auth || !authority || !credential?.secret || !(credential.secret instanceof Uint8Array)) return;
  const clonedAuth = {
    ...auth,
    ...(auth.exportKey instanceof Uint8Array ? { exportKey: new Uint8Array(auth.exportKey) } : {}),
    ...(auth.prfKey instanceof Uint8Array ? { prfKey: new Uint8Array(auth.prfKey) } : {}),
  };
  const clonedCredential = {
    ...credential,
    secret: new Uint8Array(credential.secret),
  };
  unlockedAccountSession.value = {
    auth: clonedAuth,
    authority,
    credential: clonedCredential,
    freshPassword: clonedCredential.kind !== 'webauthn-prf',
  };
}

async function refreshCloudWallets() {
  const sess = unlockedAccountSession.value;
  const chain = accountChain.value;
  if (!sess || !chain || !seed.value) return;
  try {
    const { inspectCloudWallets } = await loadAccountWalletFlow();
    const found = await inspectCloudWallets(sess.authority, sess.auth, chain, { credential: sess.credential });
    if (unlockedAccountSession.value !== sess || !seed.value) return;
    cloudWallets.value = found.backups.filter(row => !row.deleted);
    walletNameVersion.value += 1;
  } catch (failure) {
    if (failure?.status === 401 || failure?.statusCode === 401 || failure?.status === 403 || failure?.statusCode === 403) {
      clearUnlockedAccountSession();
    }
  }
}

async function quickSwitchWallet(targetBackup) {
  if (!targetBackup || walletSwitching.value || busy.value || walletBusy.value || accountBusy.value || accountTask) return;
  const sess = unlockedAccountSession.value;
  const chain = accountChain.value;
  const original = seed.value;
  if (!sess || !chain || !original) {
    walletSwitchError.value = 'Sign in under Account & Security to switch wallets.';
    return;
  }
  walletSwitching.value = true;
  walletSwitchError.value = '';
  await sendPendingAccountState(); // after the switch it would go to the other wallet's copy
  cancelPendingApprovals('wallet_switched');
  const opening = generation;
  const check = () => {
    if (opening !== generation || seed.value !== original) {
      throw new Error('Wallet was locked during switch.');
    }
  };
  let switched;
  try {
    const { clearUnlocked, openAccountWallet } = await loadAccountWalletFlow();
    try {
      switched = await openAccountWallet({
        action: 'switch-wallet',
        auth: sess.auth,
        authority: sess.authority,
        credential: sess.credential,
        chain,
        checkpoint: checkpoint.value,
        selected: targetBackup,
        confirm: true,
        ensureCurrent: check,
      });
      check();
      if (switched.stateBundle instanceof Uint8Array && switched.stateBundle.byteLength > 0) {
        try {
          const { applyEncryptedStateBundle } = await loadAccountStateSync();
          await applyEncryptedStateBundle(checkpoint.value, switched.seed, switched.stateBundle, { replaceWallet: true });
        } catch {
          // Non-fatal: wallet still switches even if optional StateCiphertext fails to parse.
        }
      }
      clearSessionAccountSync({ keepAccountSession: true });
      if (switched.dek instanceof Uint8Array) {
        sessionAccountSync = {
          auth: sess.auth,
          authority: sess.authority,
          chain,
          checkpoint: checkpoint.value,
          dek: new Uint8Array(switched.dek),
        };
      }
      inspectMode();
      walletNameVersion.value += 1;
      cancelPendingApprovals('wallet_switched');
      generation++;
      seed.value = switched.seed;
      persistExtensionVaultSession(switched.seed);
      original.fill(0);
      switched.dek?.fill(0);
      switched = undefined;
      resetTimer();
      sendOpenSwaps();
      void refreshCloudWallets();
    } finally {
      clearUnlocked(switched);
    }
  } catch (failure) {
    if (failure?.status === 401 || failure?.statusCode === 401 || failure?.status === 403 || failure?.statusCode === 403) {
      clearUnlockedAccountSession();
      walletSwitchError.value = 'Session expired. Sign in under Account & Security to switch wallets.';
    } else {
      walletSwitchError.value = failure instanceof Error ? failure.message : 'Could not switch wallets.';
    }
  } finally {
    walletSwitching.value = false;
  }
}

function clearSessionAccountSync({ keepAccountSession = false } = {}) {
  if (stateSyncTimer !== null) {
    clearTimeout(stateSyncTimer);
    stateSyncTimer = null;
  }
  stateSyncQueued = false;
  sessionAccountSync?.dek?.fill(0);
  sessionAccountSync = null;
  if (!keepAccountSession) {
    clearUnlockedAccountSession();
  }
}

function scheduleAccountStateSync() {
  if (!sessionAccountSync || !seed.value) return;
  if (stateSyncTimer !== null) clearTimeout(stateSyncTimer);
  stateSyncTimer = setTimeout(() => {
    stateSyncTimer = null;
    void flushAccountStateSync();
  }, 1500);
}

/** The window of an approval closes at once: what it changed goes to the account first. */
async function sendPendingAccountState() {
  const until = Date.now() + 10_000;
  while ((stateSyncTimer !== null || stateSyncInFlight) && Date.now() < until) {
    if (stateSyncTimer !== null && !stateSyncInFlight) {
      clearTimeout(stateSyncTimer);
      stateSyncTimer = null;
      void flushAccountStateSync();
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

// A swap that another window of this browser locked, or whose copy never left it, is not in the
// account yet. Without it no other device can claim.
function sendOpenSwaps() {
  if (listPendingSwaps().some((swap) => swap.state !== 'created')) scheduleAccountStateSync();
}
function onLedgerChanged(event) {
  if (event.key !== SWAP_LEDGER_STORAGE_KEY) return;
  swapLedgerVersion.value += 1;
  sendOpenSwaps();
}

let lastCloudReconcileAt = 0;
let cloudReconcileInFlight = false;

async function reconcileCloudAccountState({ force = false } = {}) {
  const snap = sessionAccountSync;
  const sess = unlockedAccountSession.value;
  const activeSeed = seed.value;
  const rec = accountRecord.value;
  if (!snap || !sess?.credential || !activeSeed || !rec || rec.deleted) return null;
  const now = Date.now();
  if (!force && (cloudReconcileInFlight || Math.abs(now - lastCloudReconcileAt) < 30_000)) return null;
  cloudReconcileInFlight = true;
  lastCloudReconcileAt = now;
  try {
    const { ensureInitialAccountBackup, pullAccountStateFromCloud } = await loadAccountStateSync();
    const res = rec.revision === 0
      ? await ensureInitialAccountBackup({
          auth: snap.auth,
          authority: snap.authority,
          chain: snap.chain,
          checkpoint: snap.checkpoint,
          seed: activeSeed,
          dek: snap.dek,
          credential: sess.credential,
        })
      : await pullAccountStateFromCloud({
          auth: snap.auth,
          authority: snap.authority,
          chain: snap.chain,
          checkpoint: snap.checkpoint,
          seed: activeSeed,
          credential: sess.credential,
        });
    if (seed.value === activeSeed && (res?.synced || res?.pulled)) {
      try { inspectMode(); } catch { /* ignore */ }
      walletNameVersion.value += 1;
      if (res.synced) void refreshCloudWallets();
    }
    return res;
  } catch {
    return null;
  } finally {
    cloudReconcileInFlight = false;
  }
}

async function flushAccountStateSync() {
  if (!sessionAccountSync || !seed.value) return;
  if (stateSyncInFlight) {
    stateSyncQueued = true;
    return;
  }
  stateSyncInFlight = true;
  const snap = sessionAccountSync;
  const activeSeed = seed.value;
  try {
    const { syncAccountStateToCloud, pullAccountStateFromCloud } = await loadAccountStateSync();
    const result = await syncAccountStateToCloud({
      auth: snap.auth,
      authority: snap.authority,
      chain: snap.chain,
      checkpoint: snap.checkpoint,
      seed: activeSeed,
      dek: snap.dek,
    });
    if (result?.reason === 'conflict' && unlockedAccountSession.value?.credential && seed.value === activeSeed) {
      const pulled = await pullAccountStateFromCloud({
        auth: snap.auth,
        authority: snap.authority,
        chain: snap.chain,
        checkpoint: snap.checkpoint,
        seed: activeSeed,
        credential: unlockedAccountSession.value.credential,
      });
      if (pulled?.pulled && seed.value === activeSeed) {
        try { inspectMode(); } catch { /* ignore */ }
        walletNameVersion.value += 1;
        await syncAccountStateToCloud({
          auth: snap.auth,
          authority: snap.authority,
          chain: snap.chain,
          checkpoint: snap.checkpoint,
          seed: activeSeed,
          dek: snap.dek,
        });
      }
    }
  } catch {
    // Non-fatal: local storage retains all edits; next edit or unlock retries.
  } finally {
    stateSyncInFlight = false;
    if (stateSyncQueued && sessionAccountSync && seed.value) {
      stateSyncQueued = false;
      scheduleAccountStateSync();
    }
  }
}

const localPwCurrent = ref('');
const localPwNext = ref('');
const localPwConfirm = ref('');
const localPwBusy = ref(false);
const localPwStatus = ref('');
const localPwError = ref('');

function clearLocalPasswordForm() {
  localPwCurrent.value = '';
  localPwNext.value = '';
  localPwConfirm.value = '';
  localPwStatus.value = '';
  localPwError.value = '';
}

async function submitLocalPasswordChange() {
  if (localPwBusy.value || walletBusy.value || accountBusy.value || accountRecord.value) return;
  localPwStatus.value = '';
  localPwError.value = '';
  if (!localPwCurrent.value) {
    localPwError.value = 'Enter your current wallet password.';
    return;
  }
  if (localPwNext.value.length < 12) {
    localPwError.value = 'Use at least 12 characters for your new password.';
    return;
  }
  if (localPwNext.value !== localPwConfirm.value) {
    localPwError.value = 'New passwords do not match.';
    return;
  }
  localPwBusy.value = true;
  try {
    await changeVaultPassword(checkpoint.value, localPwCurrent.value, localPwNext.value, {
      chainId: activeChainId(),
    });
    localPwCurrent.value = '';
    localPwNext.value = '';
    localPwConfirm.value = '';
    localPwStatus.value = 'Wallet password updated for this browser.';
  } catch (failure) {
    localPwError.value = failure?.message || 'Could not update the wallet password.';
  } finally {
    localPwBusy.value = false;
  }
}

function lock(options) {
  const clearExtensionSession = options?.clearExtensionSession !== false;
  clearSessionAccountSync();
  clearLocalPasswordForm();
  if (clearExtensionSession) {
    void clearExtensionVaultSession();
  }
  cancelPendingApprovals('wallet_locked');
  relayLeader?.broadcastWalletLocked();
  accountNotice.value='';
  generation++;
  accountBusyOwner.value=null;
  clearTimeout(timer);
  clearSilentSeed();
  seed.value?.fill(0);
  seed.value = undefined;
  walletBusy.value = false;
  if (checkpoint.value) {try {inspectMode();}catch{mode.value='';error.value='Cannot verify wallet storage.';}}
  password.value = confirmation.value = '';
  eraseConfirm.value = '';
  file.value = undefined;
  clearSettings();
}
function resetTimer() {
  clearTimeout(timer);
  if (seed.value) {
    const currentMs = Date.now();
    const currentTimeout = activeAutoLockTimeoutMs();
    deadline = currentMs + currentTimeout;
    if (isExtensionOrigin && Math.abs(currentMs - lastExtensionSessionTouchMs) >= EXTENSION_SESSION_TOUCH_THROTTLE_MS) {
      lastExtensionSessionTouchMs = currentMs;
      void touchExtensionVaultSession({
        checkpoint: checkpoint.value,
        walletId: grantWalletId.value,
        ttlMs: DEFAULT_VAULT_SESSION_TTL_MS,
      });
    }
    timer = setTimeout(() => (walletBusy.value || accountBusy.value || miningBusy.value || localPasskeyBusy.value) ? resetTimer() : lock(), currentTimeout);
  }
}
async function unlockWithPasskey() {
  if (busy.value || localPasskeyBusy.value || accountBusy.value || applying.value || accountRecord.value || mode.value !== 'unlock') return;
  error.value = '';
  const opening = generation;
  busy.value = true;
  localPasskeyBusy.value = true;
  void loadWallet().catch(() => {});
  try {
    if (!isExtensionOrigin && inspectAccountWallet(checkpoint.value)) throw new Error('An account wallet exists. Reload Vase before continuing.');
    if (vaultStatus(checkpoint.value, { chainId: network?.value?.chainId ?? activeChainId() }) !== 'unlock') throw new Error('Wallet storage changed. Reload before continuing.');
    const opened = await unlockWithLocalPasskey(checkpoint.value);
    if (opening !== generation) { opened.fill(0); return; }
    password.value = confirmation.value = '';
    file.value = undefined;
    recoveryCode.value = '';
    seed.value = opened;
    persistExtensionVaultSession(opened);
    resetTimer();
    connectSession?.notifyUnlocked();
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : 'Could not unlock wallet with passkey.';
  } finally {
    busy.value = false;
    localPasskeyBusy.value = false;
  }
}
async function setupLocalPasskey() {
  if (!seed.value || accountRecord.value || walletBusy.value || accountBusy.value || localPasskeyBusy.value) return;
  localPasskeyError.value = '';
  localPasskeyStatus.value = '';
  localPasskeyBusy.value = true;
  try {
    const enrolled = await enrollLocalPasskey(checkpoint.value, seed.value, {
      label: localPasskeyLabel.value,
      walletName: walletIdentifier.value || 'Vase local wallet',
    });
    localPasskeyLabel.value = '';
    refreshLocalPasskeys();
    localPasskeyStatus.value = `Passkey “${enrolled.label}” is ready for one-tap unlock on this device.`;
  } catch (failure) {
    localPasskeyError.value = failure instanceof Error ? failure.message : 'Could not set up passkey unlock.';
  } finally {
    localPasskeyBusy.value = false;
  }
}
function deleteLocalPasskey(credentialId) {
  if (localPasskeyBusy.value || walletBusy.value || accountBusy.value) return;
  localPasskeyError.value = '';
  localPasskeyStatus.value = '';
  removeLocalPasskey(checkpoint.value, credentialId);
  refreshLocalPasskeys();
  localPasskeyStatus.value = 'Local passkey removed. Your wallet password still unlocks this wallet.';
}
async function submit() {
  if (busy.value || accountBusy.value || applying.value || accountRecord.value) return;
  error.value = '';
  const opening = generation;
  const selected = mode.value;
  if (['create', 'migrate', 'recover'].includes(selected) && password.value !== confirmation.value) {
    error.value = 'The passwords must match.';
    return;
  }
  busy.value = true;
  void loadWallet().catch(() => {});
  try {
    if(!isExtensionOrigin && inspectAccountWallet(checkpoint.value))throw new Error('An account wallet exists. Reload Vase before continuing.');
    if (selected === 'restore' && (!file.value || file.value.size > 8192)) throw new Error('Choose a Vase backup file.');
    const bytes = selected === 'restore' ? await file.value.text() : recoveryCode.value;
    const { paymentChain } = await loadLiveWallet();
    const opened = await openVault(checkpoint.value, password.value, selected, bytes, { chainId: paymentChain.chainId });
    if (opening !== generation) { opened.fill(0); return; }
    password.value = confirmation.value = '';
    file.value = undefined;
    recoveryCode.value = '';
    seed.value = opened;
    persistExtensionVaultSession(opened);
    resetTimer();
    connectSession?.notifyUnlocked();
  } catch (failure) { error.value = failure.message; }
  finally { busy.value = false; }
}
function selectOnboardingMode(nextMode) {
  mode.value = nextMode;
  error.value = '';
  password.value = '';
  confirmation.value = '';
  recoveryCode.value = '';
  file.value = undefined;
}
function returnToCreate() {
  const fromRestoreSub = ['restore', 'recover', 'pair'].includes(mode.value);
  selectOnboardingMode('create');
  if (fromRestoreSub) onboardingTab.value = 'restore';
}
async function completePairedImport(payload) {
  if (busy.value || accountBusy.value || applying.value || accountRecord.value) return;
  error.value = '';
  const opening = generation;
  busy.value = true;
  void loadWallet().catch(() => {});
  try {
    if (inspectAccountWallet(checkpoint.value)) throw new Error('An account wallet exists. Reload Vase before continuing.');
    const opened = await importPairedSeed(checkpoint.value, payload.password, payload.seed);
    payload.seed.fill(0);
    if (opening !== generation) { opened.fill(0); return; }
    const { applyVasePairingBundleData } = await loadDevicePairing();
    await applyVasePairingBundleData(checkpoint.value, opened, {
      contacts: payload.contacts,
      contactRecords: payload.contactRecords,
      txNotes: payload.txNotes,
      shippingProfile: payload.shippingProfile,
      pendingGifts: payload.pendingGifts,
      blockedSenders: payload.blockedSenders,
      preferences: payload.preferences,
      exportedAtUnixMs: payload.exportedAtUnixMs,
      passwordRecipesVault: payload.passwordRecipesVault,
      replaceWallet: payload.replaceWallet,
    }).catch(() => {});
    password.value = confirmation.value = '';
    file.value = undefined;
    recoveryCode.value = '';
    seed.value = opened;
    persistExtensionVaultSession(opened);
    resetTimer();
    connectSession?.notifyUnlocked();
  } catch (failure) {
    payload?.seed?.fill?.(0);
    error.value = failure instanceof Error ? failure.message : 'Could not import paired wallet.';
  } finally {
    busy.value = false;
  }
}
// Account actions share the same exclusive Web Lock as existing password
// wallets; neither path may persist an active wallet while another tab owns it.
async function performAccount(action,args) {
  if(!args.busyOwner || accountBusyOwner.value!==args.busyOwner || !sharedAccountWallet || !accountChain.value || busy.value || walletBusy.value || accountTask) throw new Error('Wallet is busy. Try again.');
  const { clearUnlocked, openAccountWallet, manageAccountWallet, openLocalPasskeyWallet } = await loadAccountWalletFlow();
  const opening=generation;
  const check=()=>{args.check();if(opening!==generation || accountBusyOwner.value!==args.busyOwner)throw new Error('Wallet was locked during the account action.');};
  const base={...args,chain:accountChain.value,checkpoint:checkpoint.value,ensureCurrent:check};
  if(seed.value) {
    const original=seed.value;
    const task=(async()=>{
      if(action==='migrate') {
        const opened=await openAccountWallet({...base,action,legacySeed:original});
        try {
          check();
          clearSessionAccountSync({ keepAccountSession: true });
          if (args.auth && args.authority && args.credential) {
            captureUnlockedAccountSession(args.auth, args.authority, args.credential);
          }
          if (args.auth && args.authority && accountChain.value && opened.dek instanceof Uint8Array) {
            const retained = unlockedAccountSession.value;
            sessionAccountSync = {
              auth: retained?.auth ?? args.auth,
              authority: retained?.authority ?? args.authority,
              chain: accountChain.value,
              checkpoint: checkpoint.value,
              dek: new Uint8Array(opened.dek),
            };
          }
          inspectMode();
          walletNameVersion.value += 1;
          void refreshCloudWallets();
          return 'This wallet is now connected to your Lotus account.';
        } finally {
          clearUnlocked(opened);
        }
      }
      if(action==='switch-wallet' || action==='create-named') {
        await sendPendingAccountState();
        check();
        cancelPendingApprovals('wallet_switched');
        let switched;
        try {
          switched=await openAccountWallet({...base,action});
          check();
          if (switched.stateBundle instanceof Uint8Array && switched.stateBundle.byteLength > 0) {
            try {
              const { applyEncryptedStateBundle } = await loadAccountStateSync();
              await applyEncryptedStateBundle(checkpoint.value, switched.seed, switched.stateBundle, { replaceWallet: true });
            } catch {
              // Non-fatal: wallet still switches even if optional StateCiphertext fails to parse.
            }
          }
          clearSessionAccountSync({ keepAccountSession: true });
          if (args.auth && args.authority && args.credential) {
            captureUnlockedAccountSession(args.auth, args.authority, args.credential);
          }
          if (args.auth && args.authority && accountChain.value && switched.dek instanceof Uint8Array) {
            const retained = unlockedAccountSession.value;
            sessionAccountSync = {
              auth: retained?.auth ?? args.auth,
              authority: retained?.authority ?? args.authority,
              chain: accountChain.value,
              checkpoint: checkpoint.value,
              dek: new Uint8Array(switched.dek),
            };
          }
          inspectMode();
          walletNameVersion.value += 1;
          cancelPendingApprovals('wallet_switched');
          generation++;
          seed.value=switched.seed;
          persistExtensionVaultSession(switched.seed);
          original.fill(0);
          switched.dek?.fill(0);
          switched=undefined;
          resetTimer();
          sendOpenSwaps();
          void refreshCloudWallets();
          return action === 'create-named'
            ? 'Created and opened your new wallet.'
            : 'Switched to the selected encrypted wallet.';
        } finally {
          clearUnlocked(switched);
        }
      }
      const result=await manageAccountWallet({...base,action,seed:original});
      check();
      inspectMode();
      if (action === 'backup') {
        walletNameVersion.value += 1;
        if (args.auth && args.authority && args.credential && !unlockedAccountSession.value) {
          captureUnlockedAccountSession(args.auth, args.authority, args.credential);
        }
        void refreshCloudWallets();
      } else if (action === 'status' && args.auth && args.authority && args.credential) {
        if (!unlockedAccountSession.value) {
          captureUnlockedAccountSession(args.auth, args.authority, args.credential);
        }
        if (!sessionAccountSync && accountRecord.value && !accountRecord.value.deleted && accountChain.value) {
          try {
            const unlockedLocal = await openAccountWallet({ ...base, action: 'unlock' });
            try {
              if (unlockedLocal.dek instanceof Uint8Array) {
                const retained = unlockedAccountSession.value;
                sessionAccountSync = {
                  auth: retained?.auth ?? args.auth,
                  authority: retained?.authority ?? args.authority,
                  chain: accountChain.value,
                  checkpoint: checkpoint.value,
                  dek: new Uint8Array(unlockedLocal.dek),
                };
              }
            } finally {
              clearUnlocked(unlockedLocal);
            }
          } catch {
            // Non-fatal: status check still succeeds even if local envelope unlock fails.
          }
        }
        void reconcileCloudAccountState({ force: true });
      } else if (action === 'change-password' || action === 'delete-backup') {
        clearUnlockedAccountSession();
      }
      return result;
    })();
    accountTask=task;
    try{return await task;}finally{if(accountTask===task)accountTask=undefined;}
  }
  if(!['unlock','offline-passkey','restore-current','recover-previous'].includes(action) && !(['recover-account','recover-account-server'].includes(action)&&accountRecord.value) && mode.value!=='create') throw new Error('This browser already has a wallet. Open it first; account restore never replaces it.');
  let opened;
  try {
    check();
    if(!['unlock','offline-passkey','restore-current','recover-previous'].includes(action) && !(['recover-account','recover-account-server'].includes(action)&&accountRecord.value) && vaultStatus(checkpoint.value, { chainId: network?.value?.chainId ?? activeChainId() })!=='create')throw new Error('Wallet storage changed. Reload Vase.');
    if(action==='offline-passkey'){
      const current=inspectAccountWallet(checkpoint.value);
      if(!current||!accountRecord.value||JSON.stringify(current)!==JSON.stringify(accountRecord.value))throw new Error('Wallet storage changed. Reload Vase.');
      opened=await openLocalPasskeyWallet(args.authority,current,args.mapping,checkpoint.value);
    }else opened=await openAccountWallet({...base,action});
    check();
    // Capture a private copy of the unlocked Lotus session BEFORE inspectMode()
    // or any await can unmount the locked AccountWalletPanel (whose unmount
    // disposes and zeroes its own auth/credential buffers).
    clearSessionAccountSync();
    if (args.auth && args.authority && args.credential) {
      captureUnlockedAccountSession(args.auth, args.authority, args.credential);
    }
    inspectMode();
    accountNotice.value=opened.notice||'';
    // Transfer ownership before publishing the seed/mounting the live wallet.
    // A late completion from the unmounted panel cannot clear another owner.
    setAccountBusy({owner:args.busyOwner,busy:false});
    if (opened.stateBundle instanceof Uint8Array && opened.stateBundle.byteLength > 0) {
      try {
        const { applyEncryptedStateBundle } = await loadAccountStateSync();
        await applyEncryptedStateBundle(checkpoint.value, opened.seed, opened.stateBundle);
      } catch {
        // Non-fatal: wallet still opens even if optional StateCiphertext fails to parse.
      }
    }
    if (args.auth && args.authority && accountChain.value && opened.dek instanceof Uint8Array) {
      const retained = unlockedAccountSession.value;
      sessionAccountSync = {
        auth: retained?.auth ?? args.auth,
        authority: retained?.authority ?? args.authority,
        chain: accountChain.value,
        checkpoint: checkpoint.value,
        dek: new Uint8Array(opened.dek),
      };
      if (action === 'unlock' && retained?.credential && accountRecord.value && !accountRecord.value.deleted) {
        const pullSnap = sessionAccountSync;
        const pullSeed = opened.seed;
        const pullCred = retained.credential;
        const needsInitialBackup = accountRecord.value.revision === 0;
        void loadAccountStateSync()
          .then(({ ensureInitialAccountBackup, pullAccountStateFromCloud }) => (
            needsInitialBackup
              ? ensureInitialAccountBackup({
                  auth: pullSnap.auth,
                  authority: pullSnap.authority,
                  chain: pullSnap.chain,
                  checkpoint: pullSnap.checkpoint,
                  seed: pullSeed,
                  dek: pullSnap.dek,
                  credential: pullCred,
                })
              : pullAccountStateFromCloud({
                  auth: pullSnap.auth,
                  authority: pullSnap.authority,
                  chain: pullSnap.chain,
                  checkpoint: pullSnap.checkpoint,
                  seed: pullSeed,
                  credential: pullCred,
                })
          ))
          .then((res) => {
            if (res?.synced || res?.pulled) {
              try { inspectMode(); } catch { /* ignore */ }
              walletNameVersion.value += 1;
              if (res.synced) void refreshCloudWallets();
            }
          })
          .catch(() => {})
          .finally(sendOpenSwaps);
      }
    }
    walletNameVersion.value += 1;
    seed.value=opened.seed;
    persistExtensionVaultSession(opened.seed);
    opened.dek?.fill(0);
    opened=undefined;
    resetTimer();
    connectSession?.notifyUnlocked();
    void refreshCloudWallets();
  }catch(failure){
    // A failed server CAS may occur after verified local recovery. Refresh
    // the active mode from storage so that local wallet remains available
    // rather than leaving a stale create/restore screen.
    try{inspectMode();}catch{mode.value='';error.value='Cannot verify wallet storage. Nothing has been replaced automatically.';}
    throw failure;
  }finally{clearUnlocked(opened);}
}
function updateWhenLocked() {
  if (busy.value || walletBusy.value || accountBusy.value) return;
  if (seed.value) lock();
  return applyUpdate();
}
const recoveryVerifyCardRef = ref(null);
function clearRecoverySecrets() {
  recoveryShares.value = [];
  recoveryCode.value = '';
  recoveryCopyStatus.value = '';
  settingsRestoreInput.value = '';
  settingsVerifyStatus.value = '';
  settingsVerifyError.value = '';
  backupError.value = '';
  recoveryVerifyCardRef.value?.clear?.();
}
function clearSettings() {
  recoveryTab.value = 'code';
  clearRecoverySecrets();
  localPasskeyLabel.value = '';
  localPasskeyError.value = '';
  localPasskeyStatus.value = '';
}
function setRecoveryTab(nextTab) {
  if (recoveryTab.value === nextTab) return;
  recoveryTab.value = nextTab;
  clearRecoverySecrets();
}
function cycleSharePreset() {
  sharePresetIndex.value = nextRecoverySharePresetIndex(sharePresetIndex.value);
  recoveryShares.value = [];
  recoveryCopyStatus.value = '';
  backupError.value = '';
}
function toggleRecoveryCode() {
  recoveryCopyStatus.value = '';
  recoveryCode.value = recoveryCode.value ? '' : encodeRecoveryCode(seed.value, checkpoint.value);
}
function generateRecoveryShares() {
  recoveryShares.value = [];
  recoveryCopyStatus.value = '';
  backupError.value = '';
  try {
    const { threshold, count } = currentSharePreset.value;
    recoveryShares.value = encodeRecoveryShares(seed.value, checkpoint.value, threshold, count);
  } catch {
    backupError.value = 'Vase could not generate recovery shares. Check the selected scheme.';
  }
}
async function copyRecoveryText(value, label) {
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    recoveryCopyStatus.value = `${label} copied.`;
  } catch {
    recoveryCopyStatus.value = `Select and copy the ${label.toLowerCase()}.`;
  }
}
function verifySettingsRecoveryBackup() {
  settingsVerifyStatus.value = '';
  settingsVerifyError.value = '';
  const result = verifyRecoveryBackup({
    input: settingsRestoreInput.value,
    checkpoint: checkpoint.value,
    expectedSeed: seed.value,
    chainId: activeChainId(),
  });
  if (result.matched) {
    settingsVerifyStatus.value = result.message;
  } else if (result.status !== 'empty') {
    settingsVerifyError.value = result.message;
  }
}
function download() {
  backupError.value = '';
  try {
    const sealed = backup(checkpoint.value, {
      chainId: network?.value?.chainId ?? activeChainId(),
    });
    const url = URL.createObjectURL(new Blob([sealed], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `vase-${hostedPayments ? network?.id ?? 'testnet' : 'regtest'}-backup.json`;
    try { a.click(); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
  } catch {
    backupError.value = 'Vase couldn’t download the backup. Check browser storage and try again.';
  }
}
async function resetActiveWallet() {
  if (busy.value || accountBusy.value || eraseConfirm.value !== 'ERASE') return;
  const resettingAccount = Boolean(accountRecord.value);
  error.value = '';
  backupError.value = '';
  try {
    const chainId = network?.value?.chainId ?? activeChainId();
    const doReset = async () => {
      if (resettingAccount) {
        archiveAccountWallet(checkpoint.value, accountRecord.value);
      } else {
        if (inspectAccountWallet(checkpoint.value)) throw new Error('Wallet storage changed. Lock other devices and reload.');
        while (archiveVault(checkpoint.value, { chainId }) !== null) {
          // Archive every active or cross-network vault record that vaultStatus() would otherwise surface.
        }
      }
      forgetExpiry();
      clearLocalPasskeys(checkpoint.value);
      await clearSignInGrants(checkpoint.value, grantWalletId.value);
      await clearExtensionVaultSession();
    };
    if (navigator.locks) {
      await navigator.locks.request('vase-vault-mutation', doReset);
    } else {
      await doReset();
    }
    inspectMode();
    if (resettingAccount && mode.value === 'create') {
      onboardingTab.value = 'restore';
    }
    password.value = confirmation.value = '';
    file.value = undefined;
    recoveryCode.value = '';
    eraseConfirm.value = '';
  } catch (failure) {
    error.value = failure.message;
  }
}
// Another tab may have seen the network open, or this one may have slept
// through it.
function reloadPage() {
  location.reload();
}
// A send, an account action, a site request or a gift in progress: nothing
// that would load the page again is offered until it is done.
const walletWorking = ref(false);
const claimWorking = ref(false);
const inProgress = computed(() => busy.value || walletBusy.value || accountBusy.value || connectBusy.value
  || walletWorking.value || claimWorking.value);
// Another tab may have seen the network open, changed the choice, or this one
// may have slept through it. The two stored values can arrive in either order,
// so every change asks again and re-reads the choice.
function askNetworkOpening() {
  refreshOpenNotice();
  if (!document.hidden && notOpenNetworks.value.length) void networkOpening?.ask();
}

function onVisible() {
  if (!seed.value) return;
  const isBusy = walletBusy.value || accountBusy.value || miningBusy.value || localPasskeyBusy.value;
  if (document.hidden) {
    // Do not lock immediately on brief tab switches (e.g. mobile switching between
    // requesting site and wallet.lotus.net); the configured idle deadline governs locking.
    return;
  }
  if (isBusy) {
    resetTimer();
  } else if (shouldAutoLockOnVisibilityChange({ hidden: false, now: Date.now(), deadline, busy: false })) {
    lock();
  } else {
    void reconcileCloudAccountState({ force: false });
  }
}
function onPageHide() {
  submittedId.value = submittedReceipt(location.hash);
  if (shouldInvalidateSendOnPageHide(props.paymentEntry?.request, location.pathname)) {
    pendingPaymentRequest.value = null;
    paymentLinkError.value = 'Open the payment link again from checkout.';
  }
  lock({ clearExtensionSession: !isExtensionOrigin });
}
// The wallet under the notices is sized to the viewport. It is told how much of the viewport they
// take, so that they all still fit.
const notices = ref(null);
let noticeSizes;
onMounted(() => {
  if (!notices.value || typeof ResizeObserver !== 'function') return;
  noticeSizes = new ResizeObserver(() => {
    document.documentElement.style.setProperty('--vase-notice-block', `${notices.value?.offsetHeight ?? 0}px`);
  });
  noticeSizes.observe(notices.value);
});
onBeforeUnmount(() => {
  noticeSizes?.disconnect();
  document.documentElement.style.removeProperty('--vase-notice-block');
});
onMounted(() => {
  if (paymentLinkError.value) {
    restoringSession.value = false;
    return;
  }
  if (pendingClaimEntry.value) {
    void loadLiveWallet().then((m) => { giftPaymentChain.value = m.paymentChain; }).catch(() => {});
  }
  if (isExtensionOrigin && !props.extSilent) {
    unsubscribeExtVaultSession = subscribeExtensionVaultSessionCleared(() => {
      if (seed.value) {
        lock({ clearExtensionSession: false });
      }
    });
  }
  if (extensionAccountEnabled && !props.extSilent) {
    void refreshExtensionAccountSession();
    unsubscribeExtAccountSession = onExtensionAccountSessionUpdated(() => {
      void refreshExtensionAccountSession();
    });
  }
  const payRequest = !props.paymentEntry && extractPaymentRequestHash(window.location.hash);
  if (payRequest) {
    pendingPaymentRequest.value = payRequest;
  }
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener(WALLET_STATE_DIRTY_EVENT, scheduleAccountStateSync);
  window.addEventListener('storage', onLedgerChanged);
  document.addEventListener('visibilitychange', onVisible);
  if (!props.extSilent && !props.extApproval) {
    networkOpening = watchNetworkOpening(onNetworkOpened);
    window.addEventListener('storage', askNetworkOpening);
    document.addEventListener('visibilitychange', askNetworkOpening);
  }
  // A link for a network that is not open yet: the page only waits for it.
  if (props.linkNetwork) {
    restoringSession.value = false;
    return;
  }
  void init();
});
onBeforeUnmount(() => {
  networkOpening?.stop();
  networkOpening = null;
  window.removeEventListener('storage', askNetworkOpening);
  document.removeEventListener('visibilitychange', askNetworkOpening);
  unsubscribeExtVaultSession?.();
  unsubscribeExtVaultSession = null;
  unsubscribeExtAccountSession?.();
  unsubscribeExtAccountSession = null;
  window.removeEventListener('pagehide', onPageHide);
  window.removeEventListener(WALLET_STATE_DIRTY_EVENT, scheduleAccountStateSync);
  window.removeEventListener('storage', onLedgerChanged);
  document.removeEventListener('visibilitychange', onVisible);
  connectSession?.close({ keepWindowOpen: true, reason: 'closed' });
  connectSession = null;
  relayLeader?.close();
  relayLeader = null;
  lock({ clearExtensionSession: !isExtensionOrigin });
});
</script>

<template>
  <aside v-if="showUpdateBanner" class="update-notice">
    <p role="status">{{ updateError || (applying ? 'Updating Vase…' : updateReady ? 'A Vase update is ready.' : 'Vase is up to date.') }}</p>
    <button v-if="updateReady" type="button" :disabled="applying || !online || busy || walletBusy || accountBusy"
      @click="updateWhenLocked">Update Vase</button>
  </aside>
  <div ref="notices">
    <NetworkOpenNotice v-if="openedNetwork && !props.linkNetwork" :opened="openedNetwork" :current="network" :locked="inProgress"
      @reload="reloadPage" @stay="pickNetwork(network.id)" />
    <OpenSwaps v-if="seed && checkpoint" :key="`${activeNetId}:${checkpoint}:${accountRecord?.scope?.WalletID || 'local'}`"
      :seed="seed" :checkpoint="checkpoint" :lock-minutes="isExtensionOrigin ? 0 : autoLockMinutes" />
  </div>
  <p v-if="networkChoiceError" class="error" role="alert" data-testid="network-choice-error">{{ networkChoiceError }}</p>
  <main v-if="props.linkNetwork" class="wallet panel wallet-access" data-testid="link-network-waiting">
    <h1>This link is for {{ linkNetworkTitle }}</h1>
    <p v-if="linkNetworkOpen" role="status">{{ linkNetworkTitle }} is open. Continue to use this link there.</p>
    <p v-else role="status">{{ linkNetworkTitle }} is not open yet. Keep this page open: you can continue as soon as it opens.</p>
    <div class="actions link-network-actions">
      <button type="button" data-testid="link-network-continue" :disabled="!linkNetworkOpen" @click="reloadPage">Continue on {{ linkNetworkTitle }}</button>
      <a href="/">Open Vase wallet</a>
    </div>
  </main>
  <main v-else-if="networkUnreachable" class="wallet panel wallet-access" data-testid="network-unreachable">
    <h1>{{ network.rpcNetwork === 'main' ? 'Lotus mainnet' : network.name }} can't be reached right now.</h1>
    <p role="status">Nothing in your wallet has changed. Try again in a moment.</p>
    <p v-if="openSwapPrompt" role="alert" class="locked-funds-expiry" data-testid="unreachable-open-swap">{{ openSwapPrompt }}</p>
    <button type="button" data-testid="network-retry" :disabled="busy" @click="init">Retry</button>
    <button v-if="otherNetwork" type="button" class="secondary" data-testid="network-use-other" :disabled="busy"
      @click="pickNetwork(otherNetwork.id)">Use {{ otherNetwork.name.replace(/^Lotus /, '') }}</button>
  </main>
  <main v-else-if="paymentLinkError" class="wallet panel wallet-access">
    <h1>Payment link unavailable</h1>
    <p role="alert" class="error">{{ paymentLinkError }}</p>
    <a href="/">Open Vase wallet</a>
  </main>
  <main v-else-if="relayHandoffComplete" class="wallet panel wallet-access" data-testid="relay-handoff-complete">
    <h1>Sent to your open Vase tab</h1>
    <p role="status">Your pairing request was forwarded to your already-open Vase wallet tab. You can close this tab.</p>
    <a href="/">Open Vase wallet</a>
  </main>
  <main v-else-if="relayEntryError" class="wallet panel wallet-access" data-testid="relay-entry-error">
    <h1>Connection link unavailable</h1>
    <p role="alert" class="error">{{ relayEntryError }}</p>
    <a href="/">Open Vase wallet</a>
  </main>
  <main v-else-if="connectMissingOpener" class="wallet panel wallet-access">
    <h1>Sign-in request expired</h1>
    <p role="alert" class="error">Return to the website you were signing in to and start the sign-in request again.</p>
    <a href="/">Open Vase wallet</a>
  </main>
  <main v-else-if="accountUnsupportedMessage" class="wallet panel wallet-access" data-testid="account-unsupported-panel">
    <h1>Account recovery required</h1>
    <p role="alert" class="error">{{ accountUnsupportedMessage }}</p>
    <p class="small muted">Recover or upgrade this Vase wallet with your recovery code to enable browser sign-in.</p>
    <div class="actions">
      <button type="button" data-testid="account-unsupported-close" @click="closeConnectWindow">Close</button>
    </div>
  </main>
  <main v-else-if="seed && relayPairingApproval" class="wallet panel wallet-access">
    <RelaySessionBanner @revoke="(id) => relayLeader?.broadcastRevoke(id)" />
    <SessionAllowanceBanner />
    <RelayPairingApproval
      :proposal="relayPairingApproval"
      :busy="connectBusy"
      @approve="decideRelayPairing(true)"
      @cancel="decideRelayPairing(false)"
    />
  </main>
  <main v-else-if="seed && connectIntentApproval" class="wallet panel wallet-access" :class="{ 'approval-sheet-host': extApproval }">
    <RelaySessionBanner @revoke="(id) => relayLeader?.broadcastRevoke(id)" />
    <SessionAllowanceBanner />
    <CheckoutApproval
      :kind="connectIntentApproval.kind"
      :origin="connectIntentApproval.origin"
      :network="connectIntentApproval.network || ''"
      :caip2="connectIntentApproval.caip2 || ''"
      :network-badge="connectIntentApproval.networkBadge || null"
      :recipient="connectIntentApproval.recipient || ''"
      :amount-atoms="connectIntentApproval.amountAtoms"
      :fee-atoms="connectIntentApproval.feeAtoms"
      :asset="connectIntentApproval.asset || ''"
      :token-id="connectIntentApproval.tokenId || ''"
      :token-metadata="connectIntentApproval.tokenMetadata || null"
      :commitment-hex="connectIntentApproval.commitmentHex || ''"
      :contract-call="connectIntentApproval.contractCall || null"
      :session-allowance="connectIntentApproval.sessionAllowancePreview || connectIntentApproval.sessionAllowance || null"
      :memo="connectIntentApproval.memo || ''"
      :order-id="connectIntentApproval.orderId || ''"
      :broadcast="connectIntentApproval.broadcast !== false"
      :requested-customer-info="connectIntentApproval.requestedCustomerInfo || null"
      :matching-coupons="connectIntentApproval.matchingCoupons || []"
      :coupon-discount-xpi="connectIntentApproval.couponDiscountXpi || ''"
      :busy="connectBusy"
      @approve="decideIntent(true, $event)"
      @cancel="decideIntent(false)"
    />
  </main>
  <main v-else-if="seed && pendingAuthEntry" class="wallet panel wallet-access">
    <AuthApproval
      :origin="pendingAuthEntry.origin"
      :action="pendingAuthEntry.action"
      :response-mode="pendingAuthEntry.responseMode || 'fragment'"
      :statement="pendingAuthEntry.statement || ''"
      :requested-chains="[]"
      :requested-customer-info="null"
      :busy="directAuthBusy"
      @approve="decideDirectAuth(true)"
      @cancel="decideDirectAuth(false)"
    />
    <p v-if="directAuthError" role="alert" class="error">{{ directAuthError }}</p>
  </main>
  <main v-else-if="seed && connectApproval" class="wallet panel wallet-access" :class="{ 'approval-sheet-host': extApproval }">
    <AuthApproval
      :origin="connectApproval.origin"
      :action="connectApproval.action"
      :response-mode="extApproval ? 'message-channel' : 'fragment'"
      :statement="connectApproval.statement || ''"
      :requested-chains="connectApproval.requestedChains || []"
      :requested-customer-info="connectApproval.requestedCustomerInfo || null"
      :busy="connectBusy"
      @approve="decideSignIn(true, $event)"
      @cancel="decideSignIn(false)"
    >
      <label v-if="canRememberApproval" class="remember-origin-toggle">
        <input v-model="connectRemember" type="checkbox" :disabled="connectBusy">
        <span>Remember {{ connectApproval.domain }} for 30 days (identity-only sign-in)</span>
      </label>
    </AuthApproval>
  </main>
  <main v-else-if="seed && connectSignMessageApproval" class="wallet panel wallet-access" :class="{ 'approval-sheet-host': extApproval }">
    <MessageSignApproval
      :origin="connectSignMessageApproval.origin"
      :unverified-origin="Boolean(connectSignMessageApproval.unverifiedOrigin)"
      :title="connectSignMessageApproval.title || 'Sign message with Vase'"
      :subject-label="connectSignMessageApproval.subjectLabel || 'Signing address'"
      :notice="connectSignMessageApproval.notice || ''"
      :address="connectSignMessageApproval.address"
      :network="connectSignMessageApproval.network"
      :network-badge="connectSignMessageApproval.networkBadge || null"
      :message="connectSignMessageApproval.message"
      :response-mode="extApproval ? 'message-channel' : 'fragment'"
      :busy="connectBusy"
      @approve="decideSignMessage(true)"
      @cancel="decideSignMessage(false)"
    />
  </main>
  <main v-else-if="seed && connectCrossChainApproval" class="wallet panel wallet-access" :class="{ 'approval-sheet-host': extApproval }">
    <CrossChainApproval
      :origin="connectCrossChainApproval.origin"
      :network="connectCrossChainApproval.network || ''"
      :network-badge="connectCrossChainApproval.networkBadge || null"
      :kind="connectCrossChainApproval.kind"
      :role="connectCrossChainApproval.role || 'initiator'"
      :swap-id="connectCrossChainApproval.swapId || ''"
      :chain="connectCrossChainApproval.chain"
      :asset="connectCrossChainApproval.asset"
      :amount-atoms="connectCrossChainApproval.amountAtoms"
      :amount-formatted="connectCrossChainApproval.amountFormatted"
      :fee-atoms="connectCrossChainApproval.feeAtoms ?? null"
      :fee-formatted="connectCrossChainApproval.feeFormatted || ''"
      :hash-lock-hex="connectCrossChainApproval.hashLockHex || ''"
      :refund-time-unix="connectCrossChainApproval.refundTimeUnix ?? null"
      :coin-safe-until-unix="connectCrossChainApproval.coinSafeUntilUnix ?? null"
      :refund-cost="connectCrossChainApproval.refundCost ?? null"
      :already-locked="connectCrossChainApproval.alreadyLocked || ''"
      :clock-lag-seconds="connectCrossChainApproval.clockLagSeconds ?? null"
      :initiator-refund-time-unix="connectCrossChainApproval.initiatorRefundTimeUnix ?? null"
      :responder-refund-time-unix="connectCrossChainApproval.responderRefundTimeUnix ?? null"
      :destination-address="connectCrossChainApproval.destinationAddress || ''"
      :lock-destination="connectCrossChainApproval.lockDestination || ''"
      :recipient-pubkey-hex="connectCrossChainApproval.recipientPubkeyHex || ''"
      :counterparty="connectCrossChainApproval.counterparty || null"
      :broadcast="connectCrossChainApproval.broadcast !== false"
      :response-mode="extApproval ? 'message-channel' : 'fragment'"
      :busy="connectBusy"
      @approve="decideCrossChain(true)"
      @cancel="decideCrossChain(false)"
    />
  </main>
  <main v-else-if="connectCompleted" class="wallet panel wallet-access" data-testid="connect-complete-panel">
    <h1>
      {{ connectCompleted.status === 'rejected'
        ? 'Request cancelled'
        : connectCompleted.domain
          ? `Approved for ${connectCompleted.domain}`
          : 'Request approved' }}
    </h1>
    <p role="status" class="muted">
      {{ connectCompleted.status === 'rejected'
        ? `You cancelled the request${connectCompleted.domain ? ` from ${connectCompleted.domain}` : ''}. You can return to the site now.`
        : connectCompleted.verificationCode
          ? `Enter this 6-digit code in the browser you opened at ${connectCompleted.domain || 'the requesting site'} to finish signing in.`
          : `Your approval was sent${connectCompleted.domain ? ` to ${connectCompleted.domain}` : ''}. Return to ${connectCompleted.domain || 'the requesting site'} to continue.` }}
    </p>
    <div
      v-if="connectCompleted.status === 'approved' && connectCompleted.verificationCode"
      class="connect-verification-card"
      data-testid="connect-verification-code-card"
    >
      <p
        class="connect-verification-code"
        data-testid="connect-verification-code"
        style="font-size: 2rem; font-weight: 700; letter-spacing: 0.25em; font-variant-numeric: tabular-nums; margin: 0.75rem 0;"
      >
        {{ connectCompleted.verificationCode.slice(0, 3) }} {{ connectCompleted.verificationCode.slice(3) }}
      </p>
      <p class="small muted">
        Only enter this code in a browser you opened directly at
        <strong>{{ connectCompleted.domain || 'the requesting site' }}</strong>.
        Never share it with anyone else.
      </p>
    </div>
    <div class="actions">
      <button
        v-if="connectCompleted.returnUrl"
        type="button"
        data-testid="connect-return-btn"
        @click="returnToConnectSite"
      >
        Return to {{ connectCompleted.domain || connectCompleted.returnUrl }}
      </button>
      <button
        v-else
        type="button"
        data-testid="connect-close-btn"
        @click="closeConnectWindow"
      >
        Close tab
      </button>
      <a href="/" data-testid="connect-open-wallet-link">Open Vase wallet</a>
    </div>
  </main>
  <main v-else-if="seed && isOpenerConnectFlow && !connectApproval && !connectIntentApproval && !connectSignMessageApproval && !connectCrossChainApproval" class="wallet panel wallet-access" data-testid="connect-waiting-panel">
    <h1>{{ connectStatus === 'processing' ? 'Completing request…' : 'Connecting…' }}</h1>
    <p role="status" class="muted">
      {{ connectOriginInfo?.domain
        ? `Finishing connection with ${connectOriginInfo.domain}.`
        : 'Waiting for the requesting site.' }}
    </p>
  </main>
  <div v-else-if="seed" @pointerdown="resetTimer" @keydown="resetTimer">
    <RelaySessionBanner @revoke="(id) => relayLeader?.broadcastRevoke(id)" />
    <SessionAllowanceBanner />
    <p v-if="accountNotice && accountNotice !== CLAIM_UNLOCK_NOTICE && accountNotice !== CLAIM_CREATE_NOTICE" class="wallet-setting" role="status" data-testid="lotus-wallet-recovery-notice">{{ accountNotice }}</p>
    <LiveWallet :key="`${activeNetId}:${checkpoint}:${accountRecord?.scope?.WalletID || 'local'}`" :seed="seed" :checkpoint="checkpoint" :payment-request="pendingPaymentRequest" :pair-entry="pendingPairEntry" :claim-entry="pendingClaimEntry" :initial-screen="pendingMineIntent ? 'mine' : ''" :external-busy="accountBusy || walletSwitching"
      :has-account-panel="Boolean(sharedAccountWallet && accountChain)"
      :account-wallets="cloudWallets"
      :active-wallet-id="accountRecord?.scope?.WalletID || ''"
      :active-wallet-name="activeWalletName"
      :can-quick-switch="Boolean(unlockedAccountSession && accountRecord)"
      :current-wallet-unbacked="Boolean(accountRecord && accountRecord.revision === 0)"
      :wallet-switching="walletSwitching"
      :wallet-switch-error="walletSwitchError"
      :network-choices="usableNetworks"
      :waiting-networks="notOpenNetworks"
      :active-network-id="activeNetId"
      :active-network-label="activeNetworkLabel"
      @busy-change="walletBusy = $event"
      @mining-active="onMiningActive"
      @switch-network="pickNetwork"
      @switch-wallet="quickSwitchWallet"
      :network-locked="inProgress"
      @working-change="walletWorking = $event"
      @connect-intent="handleScannedConnectIntent"
      @leave-settings="clearSettings" @consume-payment-request="pendingPaymentRequest = null" @consume-pair-entry="pendingPairEntry = null" @consume-claim-entry="clearClaimEntryFromUrl" @lock-wallet="lock">
      <template #home-prompt>
        <aside v-if="showPasskeyPromptBanner" class="passkey-prompt-card passkey-prompt-banner" data-testid="passkey-prompt-banner">
          <p role="status" class="passkey-prompt-copy">{{ localPasskeyError || 'Unlock Vase faster with a passkey on this device.' }}</p>
          <div class="passkey-banner-actions">
            <button type="button" class="passkey-prompt-btn" data-testid="passkey-banner-setup"
              :disabled="walletBusy || accountBusy || localPasskeyBusy" @click="setupLocalPasskey">
              {{ localPasskeyBusy ? 'Setting up passkey…' : 'Set up passkey' }}
            </button>
            <button type="button" class="secondary passkey-prompt-btn" data-testid="passkey-banner-dismiss"
              :disabled="localPasskeyBusy" @click="dismissLocalPasskeyBanner">Dismiss</button>
          </div>
        </aside>
      </template>
      <template #settings-backup>
        <section v-if="!isExtensionOrigin" class="wallet-setting" aria-labelledby="wallet-auto-lock">
          <h2 id="wallet-auto-lock">Auto-lock</h2>
          <p class="small muted">Lock this wallet automatically after inactivity. Switching tabs briefly will not lock your wallet.</p>
          <SegmentedToggle
            :model-value="String(autoLockMinutes)"
            :options="autoLockOptions"
            aria-label="Auto-lock timeout"
            data-testid="auto-lock-timeout-toggle"
            @update:model-value="updateAutoLockMinutes"
          />
        </section>

        <section v-if="!accountRecord && canLocalPasskey" class="wallet-setting local-passkey-section" aria-labelledby="wallet-local-passkey">
          <h2 id="wallet-local-passkey">Passkey unlock</h2>
          <p>Unlock this wallet on this device with Touch ID, Face ID, or a security key. Your wallet password stays active as a fallback.</p>
          <ul v-if="localPasskeys.length" class="local-passkey-list" data-testid="local-passkey-list">
            <li v-for="item in localPasskeys" :key="item.credentialId" class="local-passkey-item">
              <div class="local-passkey-meta">
                <strong>{{ item.label }}</strong>
                <span class="small muted">Added {{ new Date(item.createdAt).toLocaleDateString() }}</span>
              </div>
              <button type="button" class="secondary local-passkey-remove" data-testid="local-passkey-remove"
                :disabled="walletBusy || accountBusy || localPasskeyBusy"
                @click="deleteLocalPasskey(item.credentialId)">Remove</button>
            </li>
          </ul>
          <div class="local-passkey-enroll">
            <label for="vase-local-passkey-label">Passkey label (optional)</label>
            <input id="vase-local-passkey-label" v-model="localPasskeyLabel" type="text" maxlength="60" data-lpignore="true" data-1p-ignore="true"
              autocomplete="off" placeholder="e.g. MacBook Touch ID"
              :disabled="walletBusy || accountBusy || localPasskeyBusy">
            <button type="button" class="secondary" data-testid="local-passkey-enroll"
              :disabled="walletBusy || accountBusy || localPasskeyBusy" @click="setupLocalPasskey">
              {{ localPasskeyBusy ? 'Setting up passkey…' : 'Set up passkey unlock' }}
            </button>
          </div>
          <p v-if="localPasskeyStatus" role="status" class="small muted" data-testid="local-passkey-status">{{ localPasskeyStatus }}</p>
          <p v-if="localPasskeyError" role="alert" class="error" data-testid="local-passkey-error">{{ localPasskeyError }}</p>
        </section>

        <section class="wallet-setting" aria-labelledby="wallet-backup">
          <h2 id="wallet-backup">Back up this wallet</h2>
          <template v-if="!accountRecord">
            <p>Keep the encrypted file and the password you use to unlock this wallet. You’ll need both to restore it.</p>
            <button type="button" @click="download">Download encrypted backup</button>
          </template>
          <p v-else>Use your Lotus account backup or keep an independent recovery code.</p>
          <p v-if="backupError" role="alert" class="error">{{ backupError }}</p>

          <details class="recovery-options" @toggle="!$event.target.open && clearSettings()">
            <summary>Recovery code</summary>
            <SegmentedToggle
              :model-value="recoveryTab"
              aria-label="Recovery mode"
              data-testid="recovery-mode-pill"
              :options="[
                { value: 'code', label: 'Recovery Code', testId: 'recovery-tab-code' },
                { value: 'restore', label: 'Restore', testId: 'recovery-tab-restore' },
              ]"
              @update:model-value="setRecoveryTab"
            />

            <div v-if="recoveryTab === 'code'" class="recovery-panel" role="tabpanel">
              <div class="recovery-card">
                <p>This single Recovery Code restores your wallet without its old password. Anyone with the code can spend your funds. Keep it private.</p>
                <div class="actions">
                  <button type="button" class="secondary" :disabled="walletBusy" :aria-expanded="Boolean(recoveryCode)"
                    aria-controls="wallet-recovery-code" @click="toggleRecoveryCode">
                    {{ recoveryCode ? 'Hide recovery code' : 'Show recovery code' }}
                  </button>
                  <button v-if="recoveryCode" type="button" class="secondary" data-testid="copy-recovery-code"
                    @click="copyRecoveryText(recoveryCode, 'Recovery Code')">Copy recovery code</button>
                </div>
                <div id="wallet-recovery-code">
                  <label v-if="recoveryCode" class="recovery-code">Vase recovery code
                    <textarea readonly rows="4" autocomplete="off" spellcheck="false" :value="recoveryCode"></textarea>
                  </label>
                </div>
              </div>

              <div class="recovery-card">
                <h3>Recovery Shares (Optional)</h3>
                <p>Split your wallet into k-of-n Recovery Shares stored in separate places. Any required threshold of shares recovers your wallet; fewer shares cannot.</p>
                <div class="recovery-scheme-row">
                  <span class="recovery-scheme-label">Recovery scheme</span>
                  <button
                    type="button"
                    class="scheme-cycle-pill"
                    data-testid="scheme-cycle-pill"
                    :disabled="walletBusy || accountBusy"
                    :aria-label="`Recovery scheme ${currentSharePreset.label}. Tap to cycle preset.`"
                    @click="cycleSharePreset"
                  >
                    <span>{{ currentSharePreset.label }}</span>
                    <span class="scheme-cycle-hint" aria-hidden="true">↻</span>
                  </button>
                </div>
                <div class="actions">
                  <button type="button" class="secondary" data-testid="generate-recovery-shares"
                    :disabled="walletBusy || accountBusy"
                    @click="generateRecoveryShares">Generate private recovery shares</button>
                  <button v-if="recoveryShares.length" type="button" class="secondary" @click="recoveryShares = []">Hide recovery shares</button>
                </div>
                <div v-for="(share, index) in recoveryShares" :key="index" class="recovery-share-item">
                  <label>Recovery share {{ index + 1 }}
                    <textarea readonly rows="3" autocomplete="off" spellcheck="false" :value="share"></textarea>
                  </label>
                  <button type="button" class="text-button" @click="copyRecoveryText(share, `Share ${index + 1}`)">
                    Copy share {{ index + 1 }} of {{ recoveryShares.length }}
                  </button>
                </div>
              </div>

              <p v-if="recoveryCopyStatus" role="status" class="small muted" data-testid="recovery-copy-status">{{ recoveryCopyStatus }}</p>
            </div>

            <div v-else class="recovery-panel" role="tabpanel">
              <div class="recovery-card">
                <p>Paste a single Recovery Code or your required Recovery Shares (one per line). Vase verifies every checksum and automatically detects the threshold.</p>
                <label for="settings-restore-input">Recovery Code or Recovery Shares
                  <textarea
                    id="settings-restore-input"
                    v-model="settingsRestoreInput"
                    data-testid="settings-restore-input"
                    rows="4"
                    maxlength="1629"
                    autocomplete="off"
                    autocapitalize="off"
                    spellcheck="false"
                    placeholder="ms10vases… or one Recovery Share per line"
                    @input="settingsVerifyStatus = ''; settingsVerifyError = ''"
                  ></textarea>
                </label>
                <p
                  v-if="settingsRecoveryStatus.state !== 'empty'"
                  role="status"
                  data-testid="settings-recovery-status"
                  class="recovery-status"
                  :class="'is-' + settingsRecoveryStatus.state"
                >{{ settingsRecoveryStatus.message }}</p>
                <button
                  type="button"
                  class="secondary"
                  data-testid="verify-recovery-backup"
                  :disabled="walletBusy || accountBusy || settingsRecoveryStatus.state !== 'valid'"
                  @click="verifySettingsRecoveryBackup"
                >Verify backup matches this wallet</button>
                <p v-if="settingsVerifyStatus" role="status" class="recovery-status is-valid" data-testid="settings-verify-status">{{ settingsVerifyStatus }}</p>
                <p v-if="settingsVerifyError" role="alert" class="recovery-status is-invalid" data-testid="settings-verify-error">{{ settingsVerifyError }}</p>
                <p class="small muted">To restore a different wallet on this device, lock this wallet and use “Switch or reset wallet”, or open Vase in a separate browser profile.</p>
              </div>
            </div>
          </details>
        </section>

        <RecoveryVerifyCard
          ref="recoveryVerifyCardRef"
          :checkpoint="checkpoint"
          :expected-seed="seed"
          :chain-id="activeChainId()"
          :disabled="walletBusy || accountBusy"
        />

        <section v-if="!accountRecord" class="wallet-setting" aria-labelledby="wallet-change-password">
          <h2 id="wallet-change-password">Wallet password</h2>
          <p class="small muted">Changing your password re-encrypts this browser’s local wallet in place. If you forget your password later, your wallet can only be recovered with your Recovery Code.</p>
          <details>
            <summary>Change local wallet password</summary>
            <form method="post" name="vase-local-password-change" class="local-pw-form" autocomplete="on" @submit.prevent="submitLocalPasswordChange">
              <label for="vase-local-pw-username" class="sr-only">Wallet identifier</label>
              <input id="vase-local-pw-username" type="text" name="username" :value="vaultIdentifier(checkpoint)" autocomplete="username" readonly class="sr-only">
              <div class="field">
                <label for="vase-local-pw-current">Current wallet password</label>
                <input
                  id="vase-local-pw-current"
                  v-model="localPwCurrent"
                  name="current-password"
                  type="password"
                  required
                  autocomplete="current-password"
                  :disabled="localPwBusy || walletBusy || accountBusy"
                >
              </div>
              <div class="field">
                <label for="vase-local-pw-next">New wallet password (at least 12 characters)</label>
                <input
                  id="vase-local-pw-next"
                  v-model="localPwNext"
                  name="new-password"
                  type="password"
                  minlength="12"
                  passwordrules="minlength: 12; required: lower; required: upper; required: digit;"
                  required
                  autocomplete="new-password"
                  :disabled="localPwBusy || walletBusy || accountBusy"
                  @change="localPwNext = $event.target.value"
                >
                <UiPasswordStrength v-bind="PASSWORD_STRENGTH_PROPS" :password="localPwNext" data-testid="password-strength-meter" />
              </div>
              <div class="field">
                <div class="field-label-row">
                  <label for="vase-local-pw-confirm">Confirm new wallet password</label>
                  <span
                    v-if="localPwConfirm.length > 0"
                    class="pw-match"
                    :class="localPwNext === localPwConfirm ? 'is-match' : 'is-mismatch'"
                  >{{ localPwNext === localPwConfirm ? '✓ Passwords match' : 'Passwords don’t match' }}</span>
                </div>
                <input
                  id="vase-local-pw-confirm"
                  v-model="localPwConfirm"
                  name="confirm-new-password"
                  type="password"
                  minlength="12"
                  passwordrules="minlength: 12; required: lower; required: upper; required: digit;"
                  required
                  autocomplete="new-password"
                  :disabled="localPwBusy || walletBusy || accountBusy"
                  @change="localPwConfirm = $event.target.value"
                >
              </div>
              <p v-if="localPwStatus" role="status" class="recovery-status is-valid" data-testid="local-pw-status">{{ localPwStatus }}</p>
              <p v-if="localPwError" role="alert" class="recovery-status is-invalid" data-testid="local-pw-error">{{ localPwError }}</p>
              <button
                type="submit"
                data-testid="local-pw-submit"
                :disabled="localPwBusy || walletBusy || accountBusy || !localPwCurrent || localPwNext.length < 12 || localPwNext !== localPwConfirm"
              >{{ localPwBusy ? 'Updating password…' : 'Change wallet password' }}</button>
            </form>
          </details>
        </section>

        <section class="wallet-setting" aria-labelledby="wallet-restore">
          <h2 id="wallet-restore">Restore a wallet</h2>
          <p v-if="accountRecord">On another device, open Vase and use your Lotus account to restore an encrypted server backup. You can also use your private Recovery Code.</p>
          <p v-else>Open this Vase address in a separate browser profile or on another device. On the setup screen, choose
            <strong>Use a backup</strong> or <strong>Use a recovery code</strong> before creating a wallet in that browser profile.</p>
          <p>A backup restores the key. Confirmed payments load from the network. Keep the original wallet until pending payments settle.</p>
        </section>
      </template>

      <template #settings-account>
        <AccountWalletPanel v-if="sharedAccountWallet && accountChain" :record="accountRecord" :chain="accountChain" :checkpoint="checkpoint" :unlocked="true"
          :session="unlockedAccountSession" :initial-backups="cloudWallets"
          :busy="walletBusy || walletSwitching" :perform="performAccount" @busy-change="setAccountBusy" @signout="lock"
          @backups-updated="cloudWallets = $event"
          @authenticated="({ authority, auth }) => tryCompleteExtAuthHandoff(authority, auth)" />
      </template>
    </LiveWallet>
  </div>
  <main
    v-else-if="restoringSession"
    class="wallet panel wallet-startup wallet-restoring"
    role="status"
    aria-live="polite"
    data-testid="extension-session-restoring"
  >
    <span class="restoring-spinner" aria-hidden="true"></span>
    <span class="sr-only">Opening wallet…</span>
  </main>
  <main v-else class="wallet panel wallet-access">
    <section v-if="submittedId" aria-labelledby="submitted-payment">
      <h2 id="submitted-payment">Payment submitted</h2>
      <p>Vase received the network’s acceptance. Confirm delivery on your checkout receipt.</p>
      <label for="submitted-txid">Submitted transaction ID</label>
      <textarea id="submitted-txid" readonly rows="2" :value="submittedId"></textarea>
    </section>
    <header class="access-header">
      <p class="access-brand"><img :src="lotusIconUrl" alt="" width="28" height="28"><span>Lotus</span><span class="brand-sub">Vase</span></p>
      <UiSelect
        v-if="networkChoiceVisible"
        class="network-pill network-pill-select"
        :class="{ 'network-pill--offline': !checkpoint && !busy }"
        aria-label="Network"
        :model-value="network.id"
        :options="logoutNetworkOptions"
        :disabled="busy || accountBusy"
        @update:model-value="pickNetwork($event)"
      />
      <p v-else class="network-pill" :class="{ 'network-pill--offline': !checkpoint && !busy }">{{ networkLabel }}</p>
    </header>
    <aside v-if="extAuthHandoffDone || pendingExtAuthNonce || extAuthHandoffError" class="ext-auth-banner" data-testid="ext-auth-handoff-banner" role="status">
      <p v-if="extAuthHandoffDone" class="ext-auth-banner-ok">{{ extAuthHandoffStatus }}</p>
      <p v-else-if="extAuthHandoffError" role="alert" class="error">{{ extAuthHandoffError }}</p>
      <p v-else class="small muted">Sign in with your Lotus account below to connect the Vase browser extension.</p>
    </aside>
    <aside v-if="pendingClaimEntry && !claimOverlayOpen && mode" class="ext-auth-banner" data-testid="claim-pending-banner" role="status">
      <p class="small"><strong>Lotus Payment Link ready.</strong> {{ accountNotice || claimWalletNotice(hasExistingWallet ? 'unlock' : 'create') }}</p>
    </aside>
    <section v-if="extensionAccountEnabled" class="ext-lotusia-card" data-testid="ext-lotusia-card" aria-label="Lotus account">
      <template v-if="extAccountSession">
        <div class="ext-lotusia-meta">
          <strong>Signed in with Lotus account</strong>
          <span class="small muted">Account {{ extAccountSession.accountId.slice(0, 8) }}…</span>
        </div>
        <div class="ext-lotusia-actions">
          <button type="button" class="secondary ext-lotusia-btn" data-testid="ext-lotusia-refresh"
            :disabled="extAccountBusy" @click="startExtensionLotusiaSignIn">Restore / Unlock wallet</button>
          <button type="button" class="secondary ext-lotusia-btn" data-testid="ext-lotusia-signout"
            :disabled="extAccountBusy" @click="signOutExtensionLotusiaAccount">Sign out</button>
        </div>
      </template>
      <template v-else>
        <button type="button" class="secondary ext-lotusia-signin-btn" data-testid="ext-lotusia-signin"
          :disabled="extAccountBusy" @click="startExtensionLotusiaSignIn">
          {{ extAccountBusy ? 'Opening Lotus sign-in…' : 'Sign in with Lotus account' }}
        </button>
      </template>
      <p v-if="extAccountStatus" role="status" class="small muted">{{ extAccountStatus }}</p>
      <p v-if="extAccountError" role="alert" class="error">{{ extAccountError }}</p>
    </section>
    <button
      v-if="['restore', 'recover', 'pair', 'account'].includes(mode)"
      type="button"
      class="access-back-btn"
      data-testid="onboarding-back"
      :disabled="busy || applying || accountBusy"
      @click="returnToCreate"
    >
      <span aria-hidden="true">←</span> Back
    </button>
    <h1>{{ mode === 'create' ? (onboardingTab === 'new' ? 'Create your wallet' : 'Restore your wallet') : ({ unlock: 'Unlock your wallet', migrate: 'Protect your existing wallet', restore: 'Restore from backup', recover: 'Import recovery code', pair: 'Pair with another device', account: 'Lotus account', 'account-unlock': 'Unlock your account wallet', 'account-recover-previous': 'Recover your encrypted wallet' }[mode] || 'Opening wallet') }}</h1>
    <div v-if="mode === 'create'" class="onboarding-sliders">
      <SegmentedToggle
        :model-value="onboardingTab"
        aria-label="Wallet setup mode"
        :disabled="busy || applying || accountBusy"
        :options="[
          { value: 'new', label: 'New wallet', testId: 'onboarding-tab-new' },
          { value: 'restore', label: 'Sign in / Restore', testId: 'onboarding-tab-restore' },
        ]"
        @update:model-value="(val) => { onboardingTab = val; error = ''; }"
      />
      <SegmentedToggle
        v-if="onboardingTab === 'new' && sharedAccountWallet && accountChain"
        :model-value="newWalletType"
        variant="sub"
        aria-label="New wallet storage"
        :disabled="busy || applying || accountBusy"
        :options="[
          { value: 'lotus', label: 'Lotus account', testId: 'onboarding-new-lotus' },
          { value: 'local', label: 'Local only', testId: 'onboarding-new-local' },
        ]"
        @update:model-value="(val) => { newWalletType = val; error = ''; }"
      />
    </div>
    <p v-if="(pendingPaymentRequest?.source === 'intent' || pendingPaymentRequest?.source === 'universal-link') && mode !== 'pair'" class="muted">
      Open your wallet to review this payment<template v-if="pendingPaymentRequest.memo"> ({{ pendingPaymentRequest.memo }})</template><template v-if="pendingPaymentRequest.origin"> from <strong dir="ltr">{{ pendingPaymentRequest.origin }}</strong></template>.
    </p>
    <div v-if="!mode && !error" class="access-loading-status" role="status" aria-live="polite">
      <span class="restoring-spinner" aria-hidden="true"></span>
      <span class="small muted">Connecting to Lotus network…</span>
    </div>
    <p v-else-if="pendingMineIntent && mode === 'create'" class="muted" data-testid="mine-intent-notice">Create your wallet first—the browser miner opens automatically on the next screen so every XPI you mine goes straight to your own keys.</p>
    <p v-else-if="pendingMineIntent && mode === 'unlock'" class="muted" data-testid="mine-intent-notice">Unlock your wallet to jump straight into the browser miner.</p>
    <p v-if="(mode === 'unlock' || mode === 'account-unlock') && lockedFundsPrompt" role="alert" class="locked-funds-expiry" data-testid="locked-funds-expiry">{{ lockedFundsPrompt }}</p>
    <p v-if="(mode === 'unlock' || mode === 'account-unlock') && openSwapPrompt" role="alert" class="locked-funds-expiry" data-testid="locked-open-swap">{{ openSwapPrompt }}</p>
    <div v-if="mode === 'unlock' && canLocalPasskey && localPasskeys.length" class="local-passkey-unlock">
      <button type="button" class="passkey-unlock-btn" data-testid="local-passkey-unlock"
        :disabled="busy || applying || accountBusy" @click="unlockWithPasskey">
        {{ localPasskeyBusy ? 'Waiting for passkey…' : 'Unlock with passkey' }}
      </button>
      <p class="passkey-divider" aria-hidden="true"><span>or use your password</span></p>
    </div>
    <WalletPairing
      v-if="mode === 'pair'"
      mode="receive"
      :checkpoint="checkpoint"
      :initial-pair-entry="pendingPairEntry"
      :is-extension="isExtensionRuntime"
      :busy="busy || applying || accountBusy"
      @paired="completePairedImport"
      @cancel="returnToCreate"
    />
    <AccountWalletPanel
      v-else-if="mode === 'create' && onboardingTab === 'new' && sharedAccountWallet && accountChain && newWalletType === 'lotus'"
      :signup-only="true"
      :initial-enroll-token="initialEnrollToken"
      :record="accountRecord"
      :chain="accountChain" :checkpoint="checkpoint"
      :busy="busy || applying"
      :perform="performAccount"
      @busy-change="setAccountBusy"
      @signout="lock"
      @switch-signin="onboardingTab = 'restore'; error = ''"
      @authenticated="({ authority, auth }) => tryCompleteExtAuthHandoff(authority, auth)"
    />
    <div v-else-if="mode === 'create' && onboardingTab === 'restore'" class="onboarding-restore-hub">
      <AccountWalletPanel
        v-if="sharedAccountWallet && accountChain"
        :record="accountRecord"
        :chain="accountChain" :checkpoint="checkpoint"
        :previous="accountPrevious"
        :start-expanded="true"
        :hide-heading="true"
        :busy="busy || applying"
        :perform="performAccount"
        @busy-change="setAccountBusy"
        @signout="lock"
        @authenticated="({ authority, auth }) => tryCompleteExtAuthHandoff(authority, auth)"
      />
      <div class="onboarding-alt">
        <p v-if="sharedAccountWallet && accountChain" class="passkey-divider" aria-hidden="true"><span>or restore another way</span></p>
        <div class="onboarding-options is-three">
          <button
            type="button"
            class="secondary onboarding-option"
            data-testid="onboarding-pair-device"
            :disabled="busy || applying || accountBusy"
            @click="selectOnboardingMode('pair')"
          >{{ isExtensionRuntime ? 'Pair with Vase web app / device' : 'Pair with another device' }}</button>
          <button
            type="button"
            class="secondary onboarding-option"
            :disabled="busy || applying || accountBusy"
            @click="selectOnboardingMode('recover')"
          >Use a recovery code</button>
          <button
            type="button"
            class="secondary onboarding-option"
            :disabled="busy || applying || accountBusy"
            @click="selectOnboardingMode('restore')"
          >Use a backup</button>
        </div>
      </div>
    </div>
    <form v-else-if="mode && mode !== 'account' && !mode.startsWith('account-')" :key="mode" :name="`vase-local-${mode}`" method="post" autocomplete="on" @submit.prevent="submit">
      <p v-if="mode === 'restore'" class="muted">Choose your encrypted Vase backup and enter the wallet password used at the time of the backup.</p>
      <p v-else-if="mode === 'recover'" class="muted">Enter your Vase recovery code or the required number of shares for this network, then choose a new password to protect the wallet on this device.</p>
      <p v-else-if="mode === 'create'" class="muted">Keys stay encrypted only in this browser. No email or server backup — save your Recovery Code.</p>
      <p v-if="previousTestnetLocalVault" role="status" class="offline-notice small" data-testid="previous-testnet-vault-notice">{{ resetTestnetWalletMessage }}</p>
      <p v-else-if="mode === 'migrate'" class="muted">Vase keeps your Lotus keys encrypted on this device. Choose a password to protect your wallet.</p>
      <p v-if="['restore', 'recover'].includes(mode)" class="small muted">Restoring brings back your balance and confirmed payments. For a sent payment, Vase can show how much left your wallet. The original recipient and fee breakdown are kept in the browser you sent it from.</p>
      <label v-if="mode === 'restore'">Backup file<input type="file" required accept=".json,application/json" @change="file = $event.target.files[0]"></label>
      <label v-if="mode === 'recover'">Vase recovery code<textarea v-model="recoveryCode" required rows="4" maxlength="1629" autocomplete="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" placeholder="ms10vases… or one Recovery Share per line"></textarea></label>
      <p
        v-if="mode === 'recover' && onboardingRecoveryStatus.state !== 'empty'"
        role="status"
        data-testid="onboarding-recovery-status"
        class="recovery-status"
        :class="'is-' + onboardingRecoveryStatus.state"
      >{{ onboardingRecoveryStatus.message }}</p>
      <input type="text" name="username" autocomplete="username" value="Vase Wallet" readonly tabindex="-1" aria-hidden="true" class="sr-only">
      <div class="field">
        <label for="vase-password">Wallet password</label>
        <input
          id="vase-password"
          v-model="password"
          :name="['create','migrate','recover'].includes(mode) ? 'new-password' : 'current-password'"
          type="password"
          required
          :minlength="['create','migrate','recover'].includes(mode) ? 12 : undefined"
          :passwordrules="['create','migrate','recover'].includes(mode) ? 'minlength: 12; required: lower; required: upper; required: digit;' : undefined"
          :autocomplete="['create','migrate','recover'].includes(mode) ? 'new-password' : 'current-password'"
          @change="password = $event.target.value"
        >
        <UiPasswordStrength v-if="['create','migrate','recover'].includes(mode)" v-bind="PASSWORD_STRENGTH_PROPS" :password="password" data-testid="password-strength-meter" />
      </div>
      <div v-if="['create','migrate','recover'].includes(mode)" class="field">
        <div class="field-label-row">
          <label for="vase-password-confirmation">Confirm password</label>
          <span
            v-if="confirmation.length > 0"
            class="pw-match"
            :class="password === confirmation ? 'is-match' : 'is-mismatch'"
            data-testid="password-match-status"
          >{{ password === confirmation ? '✓ Passwords match' : 'Passwords don’t match' }}</span>
        </div>
        <input
          id="vase-password-confirmation"
          v-model="confirmation"
          name="confirm-new-password"
          type="password"
          required
          minlength="12"
          passwordrules="minlength: 12; required: lower; required: upper; required: digit;"
          autocomplete="new-password"
          @change="confirmation = $event.target.value"
        >
      </div>
      <div class="actions access-primary-actions" :class="{ 'unlock-actions': mode === 'unlock' }">
        <button type="submit" :disabled="busy || applying || accountBusy || (['create','migrate','recover'].includes(mode) ? (password.length < 12 || password !== confirmation) : !password.length)">{{ pendingMineIntent && mode === 'create' ? 'Create wallet & open miner' : pendingMineIntent && mode === 'unlock' ? 'Unlock & open miner' : { unlock:'Unlock wallet', create: sharedAccountWallet && accountChain ? 'Create local wallet' : 'Create wallet', migrate:'Protect wallet', restore:'Restore wallet', recover:'Restore from code' }[mode] }}</button>
      </div>
    </form>
    <AccountWalletPanel
      v-if="sharedAccountWallet && accountChain && ['account','account-unlock','account-recover-previous'].includes(mode)"
      :record="accountRecord"
      :chain="accountChain" :checkpoint="checkpoint"
      :previous="accountPrevious"
      :start-expanded="mode === 'account'"
      :hide-heading="true"
      :busy="busy || applying"
      :perform="performAccount"
      @busy-change="setAccountBusy"
      @signout="lock"
      @close="returnToCreate"
      @authenticated="({ authority, auth }) => tryCompleteExtAuthHandoff(authority, auth)"
    />
    <p v-if="offlineNotice" role="status" class="offline-notice small">
      <span>{{ offlineNotice }}</span>
      <button type="button" class="text-button offline-retry-btn" :disabled="busy" @click="init">Retry</button>
    </p>
    <p v-if="mode.startsWith('account-')&&!sharedAccountWallet" role="alert">This wallet requires an account-capable Vase release. Nothing has been replaced.</p>
    <p role="alert" class="error">{{ error }}</p>
    <p v-if="initErrorDetail && !mode" class="small muted init-error-detail" data-testid="init-error-detail">{{ initErrorDetail }}</p>
    <div v-if="!mode && error" class="actions">
      <button type="button" @click="init">Retry</button>
    </div>
    <details v-if="mode === 'unlock' || mode === 'account-unlock' || mode === 'account-recover-previous'" class="unlock-help" data-testid="unlock-switch-reset" @toggle="!$event.target.open && (eraseConfirm = '', backupError = '')">
      <summary>Switch or reset wallet in this browser</summary>
      <div class="unlock-help-body">
        <template v-if="mode === 'unlock'">
          <p class="small muted">Vase cannot reset or recover a forgotten password.</p>
          <p class="small muted">Forgot your password? Only your Recovery Code restores without the old password. An encrypted backup file still requires your old password.</p>
          <p class="small muted">Download your locked encrypted backup first. Resetting archives this wallet out of the active slot and lets you create or restore another wallet in this browser.</p>
          <button type="button" class="secondary unlock-backup-btn" :disabled="busy" @click="download">Download locked encrypted backup</button>
          <p v-if="backupError" role="alert" class="error">{{ backupError }}</p>
        </template>
        <template v-else>
          <p class="small muted">Signing in with a different Lotus account? Resetting archives this browser’s encrypted local wallet out of the active slot so you can sign in with another account or restore from cloud backup.</p>
          <p class="small muted">Your encrypted cloud backup on Lotus (if you created one) is not deleted.</p>
        </template>
        <div class="unlock-reset">
          <label for="vase-erase-confirm">Type ERASE to confirm</label>
          <input id="vase-erase-confirm" v-model="eraseConfirm" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" data-lpignore="true" data-1p-ignore="true" placeholder="ERASE" :disabled="busy || accountBusy">
          <button type="button" class="danger" data-testid="reset-active-wallet-btn" :disabled="busy || accountBusy || eraseConfirm !== 'ERASE'" @click="resetActiveWallet">{{ mode === 'unlock' ? 'Reset active wallet' : 'Switch account / reset browser wallet' }}</button>
        </div>
      </div>
    </details>
  </main>
  <GiftClaimView
    v-if="!seed && claimOverlayOpen && pendingClaimEntry && (giftPaymentChain || pendingClaimEntry.error)"
    :open="true"
    mode="claim"
    :parsed-claim="pendingClaimEntry.parsed ?? null"
    :claim-error="pendingClaimEntry.error ?? ''"
    :chain="giftPaymentChain"
    :wallet="null"
    :has-existing-wallet="hasExistingWallet"
    :busy="busy"
    @working="claimWorking = $event"
    @create-wallet-and-claim="createQuickWalletForClaim"
    @close="clearClaimEntryFromUrl"
  />
</template>
<style scoped>
.update-notice {
  position: relative;
  z-index: 10;
  display: flex;
  justify-content: center;
  align-items: center;
  flex-wrap: wrap;
  gap: .5rem;
  padding: .6rem 1rem;
  background: var(--bg-surface-elevated);
  border-bottom: 1px solid var(--border-subtle);
}
.update-notice p { margin: 0; font-size: .9rem; color: var(--text-label); }
.passkey-prompt-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: .65rem .85rem;
  padding: .75rem 1rem;
  border-radius: 14px;
  background: var(--bg-surface-elevated);
  border: 1px solid var(--border-subtle);
}
.passkey-prompt-copy {
  margin: 0;
  font-size: .88rem;
  color: var(--text-label);
}
.passkey-banner-actions { display: inline-flex; align-items: center; gap: .45rem; flex-wrap: wrap; }
.passkey-prompt-btn {
  min-height: 36px;
  padding: .35rem .8rem;
  font-size: .84rem;
}
.access-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .75rem;
  flex-wrap: wrap;
  margin-bottom: 1rem;
  padding-bottom: .85rem;
  border-bottom: 1px solid var(--border-subtle);
}
.access-brand {
  margin: 0;
  font-size: 1.3rem;
  font-weight: 800;
  letter-spacing: -.02em;
  color: var(--text-primary);
  display: inline-flex;
  align-items: center;
  gap: .4rem;
}
.access-brand img { display: block; object-fit: contain; }
.brand-divider { color: var(--text-secondary); font-weight: 500; }
.wallet-setting { padding: 1rem 0; overflow-wrap: anywhere; }
.wallet-setting + .wallet-setting { border-top: 1px solid var(--border-subtle); }
.wallet-setting h2 { margin: 0 0 .55rem; font-size: 1.12rem; }
.local-passkey-unlock { display: grid; gap: .75rem; margin-bottom: .75rem; }
.passkey-unlock-btn { width: 100%; }
.passkey-divider {
  display: flex;
  align-items: center;
  gap: .65rem;
  margin: 0;
  font-size: .82rem;
  color: var(--text-secondary);
}
.passkey-divider::before,
.passkey-divider::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--border-subtle);
}
.access-back-btn {
  display: inline-flex;
  align-items: center;
  gap: .35rem;
  justify-self: start;
  width: auto;
  min-height: 32px;
  padding: .25rem .65rem .25rem .45rem;
  margin: 0 0 .6rem;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: var(--text-secondary);
  font-size: .88rem;
  font-weight: 600;
  box-shadow: none;
}
.access-back-btn:hover:not(:disabled) {
  background: var(--bg-surface-elevated);
  border-color: var(--border-subtle);
  color: var(--text-primary);
  transform: none;
  box-shadow: none;
}
.access-primary-actions {
  display: grid;
}
.access-primary-actions > button {
  width: 100%;
}
.wallet-access > .error {
  margin: .75rem 0 0;
}
.offline-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .65rem;
  margin: .65rem 0 0;
  padding: .55rem .8rem;
  border-radius: 10px;
  border: 1px solid rgba(245, 158, 11, 0.35);
  background: rgba(245, 158, 11, 0.1);
  color: #fde68a;
  line-height: 1.35;
}
.offline-retry-btn {
  flex: none;
  min-height: 32px;
  padding: .2rem .65rem;
  font-size: .82rem;
}
.onboarding-sliders {
  display: grid;
  gap: .5rem;
  margin: .75rem 0 .5rem;
}
.onboarding-restore-hub {
  display: grid;
  gap: .65rem;
}
.wallet-access form {
  gap: .6rem;
}
.wallet-access .field {
  display: grid;
  gap: .25rem;
}
.wallet-access .field label {
  margin: 0;
  font-size: .9rem;
  font-weight: 600;
}
.wallet-access .field-label-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: .5rem;
}
.wallet-access .pw-match {
  font-size: .8rem;
  font-weight: 600;
}
.wallet-access .pw-match.is-match {
  color: var(--status-ok, #34d399);
}
.wallet-access .pw-match.is-mismatch {
  color: #fca5a5;
}
.wallet-access input:not([type=checkbox]):not([type=file]) {
  font-size: 1rem;
  padding: .6rem .75rem;
}
@media (max-width: 520px) {
  .wallet-access {
    padding: 1.15rem 1rem;
    gap: .65rem;
  }
  .wallet-access h1 {
    font-size: 1.35rem;
  }
}
.onboarding-alt {
  display: grid;
  gap: .75rem;
  margin-top: .35rem;
}
.onboarding-options {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: .55rem;
}
.onboarding-options.is-three > :last-child {
  grid-column: 1 / -1;
}
.onboarding-option {
  width: 100%;
  min-height: 42px;
  padding: .55rem .75rem;
  font-size: .88rem;
  font-weight: 600;
  line-height: 1.25;
  text-align: center;
}
@media (max-width: 420px) {
  .onboarding-options {
    grid-template-columns: 1fr;
  }
}
.local-passkey-section { display: grid; gap: .65rem; }
.local-passkey-section p { margin: 0; }
.local-passkey-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: .5rem;
}
.local-passkey-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .75rem;
  padding: .65rem .75rem;
  border: 1px solid var(--border-subtle);
  border-radius: .65rem;
  background: var(--bg-surface-elevated);
}
.local-passkey-meta { display: grid; gap: .15rem; min-width: 0; }
.local-passkey-remove { flex: none; width: auto; }
.local-passkey-enroll { display: grid; gap: .5rem; }
.local-passkey-enroll label { margin: 0; }
.recovery-options { margin-top: .75rem; display: grid; gap: .75rem; }
.recovery-code textarea { resize: none; }
.recovery-panel { display: grid; gap: .75rem; }
.recovery-card {
  display: grid;
  gap: .6rem;
  padding: .85rem;
  border: 1px solid var(--border-subtle);
  border-radius: .8rem;
  background: var(--bg-surface-elevated);
}
.recovery-card h3 { margin: 0; font-size: .98rem; color: var(--text-primary); }
.recovery-card p { margin: 0; }
.recovery-scheme-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .75rem;
  flex-wrap: wrap;
}
.recovery-scheme-label { font-size: .9rem; font-weight: 600; color: var(--text-label); }
.scheme-cycle-pill {
  display: inline-flex;
  align-items: center;
  gap: .45rem;
  min-height: 38px;
  padding: .35rem .9rem;
  border-radius: 999px;
  background: rgba(232, 93, 153, 0.14);
  color: var(--accent-soft);
  border: 1px solid rgba(232, 93, 153, 0.45);
  font-weight: 700;
  font-size: .9rem;
  box-shadow: none;
}
.scheme-cycle-pill:hover:not(:disabled) {
  background: rgba(232, 93, 153, 0.24);
  color: #ffffff;
  border-color: var(--accent);
  box-shadow: none;
}
.scheme-cycle-hint { font-size: .85rem; opacity: .85; }
.recovery-share-item { display: grid; gap: .25rem; }
.recovery-share-item .text-button { justify-self: start; min-height: 34px; padding: .2rem .4rem; font-size: .84rem; }
.recovery-status {
  margin: 0;
  padding: .5rem .7rem;
  border-radius: .6rem;
  font-size: .85rem;
  font-weight: 600;
  border: 1px solid transparent;
}
.recovery-status.is-valid {
  background: rgba(52, 211, 153, 0.12);
  border-color: rgba(52, 211, 153, 0.35);
  color: var(--status-ok);
}
.recovery-status.is-incomplete {
  background: rgba(56, 189, 248, 0.12);
  border-color: rgba(56, 189, 248, 0.35);
  color: #7dd3fc;
}
.recovery-status.is-invalid {
  background: rgba(239, 68, 68, 0.14);
  border-color: rgba(239, 68, 68, 0.4);
  color: #fca5a5;
}
.unlock-help {
  margin-top: 1.1rem;
  padding-top: .75rem;
  border-top: 1px solid var(--border-subtle);
}
.unlock-help summary { font-size: .88rem; color: var(--text-secondary); }
.unlock-help-body { display: grid; gap: .6rem; padding-top: .4rem; }
.unlock-help-body p { margin: 0; }
.unlock-backup-btn { width: 100%; }
.unlock-reset {
  display: grid;
  gap: .55rem;
  margin-top: .35rem;
  padding-top: .75rem;
  border-top: 1px solid var(--border-subtle);
}
.unlock-reset label { margin: 0; }
.danger {
  width: 100%;
  background: rgba(239, 68, 68, 0.16);
  color: #fecaca;
  border: 1px solid rgba(239, 68, 68, 0.42);
  box-shadow: none;
}
.danger:hover:not(:disabled) {
  background: rgba(239, 68, 68, 0.28);
  color: #ffffff;
  border-color: rgba(248, 113, 113, 0.65);
  box-shadow: none;
}
.wallet-access .actions.unlock-actions button { width: 100%; }
.link-network-actions { align-items: center; justify-items: start; }
.link-network-actions a { white-space: nowrap; }
@media (min-width: 36rem) {
  .wallet-access .actions { display: flex; flex-wrap: wrap; }
  .wallet-access .actions.unlock-actions button { width: 100%; }
}
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
.locked-funds-expiry {
  padding: 0.6rem 0.75rem;
  border-radius: 8px;
  border: 1px solid currentColor;
  color: var(--warning, #92400e);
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
.ext-auth-banner {
  margin: 0 0 0.85rem;
  padding: .6rem .8rem;
  border-radius: 10px;
  border: 1px solid rgba(52, 211, 153, 0.35);
  background: rgba(52, 211, 153, 0.1);
}
.ext-auth-banner p { margin: 0; }
.ext-auth-banner-ok {
  font-size: .9rem;
  font-weight: 600;
  color: var(--status-ok, #34d399);
}
.ext-lotusia-card {
  display: grid;
  gap: .5rem;
  margin: 0 0 .85rem;
  padding: .7rem .85rem;
  border-radius: 12px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface-elevated);
}
.ext-lotusia-card p { margin: 0; }
.ext-lotusia-meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: .5rem;
  flex-wrap: wrap;
}
.ext-lotusia-actions {
  display: flex;
  gap: .5rem;
  flex-wrap: wrap;
}
.ext-lotusia-btn {
  flex: 1 1 auto;
  min-height: 36px;
  padding: .35rem .7rem;
  font-size: .84rem;
}
.ext-lotusia-signin-btn {
  width: 100%;
  min-height: 40px;
}
.wallet-restoring {
  display: grid;
  place-items: center;
}
.access-loading-status {
  display: inline-flex;
  align-items: center;
  gap: .6rem;
  margin: .35rem 0;
}
.wallet.panel.wallet-access.approval-sheet-host {
  --approval-pad-x: 0.9rem;
  --approval-pad-top: 0.7rem;
  --approval-pad-bottom: 0.7rem;
  display: flex;
  flex-direction: column;
  height: 100vh;
  height: 100dvh;
  max-height: 100vh;
  max-height: 100dvh;
  min-height: 0;
  max-width: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  box-shadow: none;
  overflow: hidden;
}
.wallet.panel.wallet-access.approval-sheet-host :deep(.session-allowance-banner) {
  flex-shrink: 0;
  margin: 0;
  padding: 0.6rem var(--approval-pad-x, 0.9rem) 0;
}
.remember-origin-toggle {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin: 0;
  font-size: 0.84rem;
  line-height: 1.35;
  cursor: pointer;
}
.restoring-spinner {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 2px solid var(--border-subtle);
  border-top-color: var(--accent-soft, #e85d99);
  animation: restoring-spin .75s linear infinite;
}
@keyframes restoring-spin {
  to { transform: rotate(360deg); }
}
@media (prefers-reduced-motion: reduce) {
  .restoring-spinner { animation: none; }
}
</style>
