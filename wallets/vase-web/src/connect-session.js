import {
  BROWSER_CONNECT_PROTOCOL,
  WalletConnectError,
  acceptOpenerHandshake,
  createWalletConnectMessages,
  declinedError,
  errorResponse,
  handleAuthRequest,
  handshakeAck,
  isTrustedPortEvent,
  normalizeOrigin,
  originDomain,
} from '@givelotus/browser-connect/wallet';
import {
  deserializeRuntimePayload,
  getRawExtensionApi,
  serializeRuntimePayload,
} from '../extension/runtime-adapter.js';
import {
  handleFulfillIntentRequest,
  handleGetFundingOutpointRequest,
  handleSessionAllowanceRequest,
} from './intent-fulfillment.js';
import {
  CROSS_CHAIN_RPC_METHODS,
  handleCrossChainRpcRequest,
  isCrossChainRpcMethod,
} from './cross-chain-rpc.js';
import {
  COUPON_DROP_RPC_METHODS,
  handleCouponDropRpcRequest,
  isCouponDropRpcMethod,
} from './coupon-drops.js';
import { handleSignMessageRequest } from './lotus-message-signing.js';
import {
  handleDeriveAppSecretRequest,
  handleSignDataSigRequest,
} from './app-secret-derivation.js';
import { defaultSessionAllowanceStore } from './session-allowance.js';

const SESSION_ALLOWANCE_METHODS = new Set([
  'wallet_requestSessionAllowance',
  'wallet_revokeSessionAllowance',
  'wallet_getSessionAllowanceStatus',
]);

const VASE_MESSAGES = createWalletConnectMessages('Vase');

function extractRequestId(data) {
  return typeof data?.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(data.id) ? data.id : '';
}

/**
 * Coordinates one hosted Web Vase `/connect` popup session for `browser-connect/1`
 * `wallet_authenticate` and `wallet_disconnect` (C5, C6, C8).
 */
export function startOpenerAuthSession({
  win = window,
  getOptions,
  onOrigin,
  onState,
  onAccountUnsupported,
  beforeClose,
  onClose,
}) {
  const controller = new AbortController();
  let closed = false;
  let activePort = null;
  let openerWatch = null;
  let pendingRequest = null;
  let pendingOrigin = '';
  let processing = false;

  const stopHandshake = acceptOpenerHandshake(win, ({ origin, port }) => {
    if (closed) {
      try { port.close(); } catch { /* ignore */ }
      return;
    }
    activePort = port;
    let verifiedOrigin;
    try {
      verifiedOrigin = normalizeOrigin(origin);
    } catch {
      port.postMessage({
        protocol: BROWSER_CONNECT_PROTOCOL,
        type: 'handshake-error',
        error: { code: 'origin_mismatch', message: VASE_MESSAGES.origin_mismatch },
      });
      closeSoon();
      return;
    }

    pendingOrigin = verifiedOrigin;
    onOrigin?.({ origin: verifiedOrigin, domain: originDomain(verifiedOrigin) });

    port.onmessage = async (event) => {
      if (!isTrustedPortEvent(event)) return;
      const { data } = event;
      if (closed) return;
      if (processing || pendingRequest !== null) {
        port.postMessage(
          errorResponse(extractRequestId(data), new WalletConnectError('busy', VASE_MESSAGES.busy), 'Vase'),
        );
        return;
      }
      pendingRequest = data;
      const options = getOptions();
      const isAllowanceControl =
        data?.method === 'wallet_revokeSessionAllowance' ||
        data?.method === 'wallet_getSessionAllowanceStatus';
      if (
        data?.method === 'wallet_disconnect' ||
        isAllowanceControl ||
        isCouponDropRpcMethod(data?.method) ||
        (await options.keys.isUnlocked())
      ) {
        void processPending();
      } else {
        onState?.('locked');
      }
    };
    port.onmessageerror = () => close();
    port.start();
    port.postMessage(
      handshakeAck({
        walletId: 'vase-web',
        name: 'Vase',
        methods: [
          'wallet_authenticate',
          'wallet_disconnect',
          'wallet_signMessage',
          'wallet_deriveAppSecret',
          'wallet_signDataSig',
          'wallet_getFundingOutpoint',
          ...CROSS_CHAIN_RPC_METHODS,
          ...COUPON_DROP_RPC_METHODS,
        ],
      }),
    );
  });

  function closePortOnly() {
    if (openerWatch !== null) {
      clearInterval(openerWatch);
      openerWatch = null;
    }
    stopHandshake();
    if (activePort) {
      try { activePort.close(); } catch { /* ignore */ }
      activePort = null;
    }
  }

  function close(info = { keepWindowOpen: false, reason: 'closed' }) {
    if (closed) return;
    closed = true;
    closePortOnly();
    controller.abort();
    onClose?.(info);
  }

  function closeSoon() {
    if (closed) return;
    setTimeout(() => close({ keepWindowOpen: false, reason: 'complete' }), 40);
  }

  async function processPending() {
    if (closed || processing || pendingRequest === null || !activePort) return;
    processing = true;
    onState?.('processing');
    const request = pendingRequest;
    const port = activePort;
    let keepWindowOpen = false;
    try {
      const options = getOptions();
      const response =
        SESSION_ALLOWANCE_METHODS.has(request?.method) && options.fulfillIntent
          ? await handleSessionAllowanceRequest(
              request,
              { verifiedOrigin: pendingOrigin, signal: controller.signal },
              {
                walletName: 'Vase',
                assertLive: options.assertLive,
                approveAllowance: options.fulfillIntent.approve,
                ...options.fulfillIntent,
              },
            )
          : request?.method === 'wallet_getFundingOutpoint' && options.fulfillIntent
            ? await handleGetFundingOutpointRequest(
                request,
                { verifiedOrigin: pendingOrigin, signal: controller.signal },
                { walletName: 'Vase', assertLive: options.assertLive, ...options.fulfillIntent },
              )
            : request?.method === 'wallet_fulfillIntent' && options.fulfillIntent
            ? await handleFulfillIntentRequest(
                request,
                { verifiedOrigin: pendingOrigin, signal: controller.signal },
                { walletName: 'Vase', assertLive: options.assertLive, ...options.fulfillIntent },
              )
            : request?.method === 'wallet_signMessage' && options.signMessage
              ? await handleSignMessageRequest(
                  request,
                  { verifiedOrigin: pendingOrigin, signal: controller.signal },
                  { walletName: 'Vase', assertLive: options.assertLive, ...options.signMessage },
                )
              : request?.method === 'wallet_deriveAppSecret' && options.appSecret
                ? await handleDeriveAppSecretRequest(
                    request,
                    { verifiedOrigin: pendingOrigin, signal: controller.signal },
                    { walletName: 'Vase', assertLive: options.assertLive, ...options.appSecret },
                  )
                : request?.method === 'wallet_signDataSig' && options.appSecret
                  ? await handleSignDataSigRequest(
                      request,
                      { verifiedOrigin: pendingOrigin, signal: controller.signal },
                      { walletName: 'Vase', assertLive: options.assertLive, ...options.appSecret },
                    )
                  : isCrossChainRpcMethod(request?.method) && options.crossChain
                ? await handleCrossChainRpcRequest(
                    request,
                    { verifiedOrigin: pendingOrigin, signal: controller.signal },
                    {
                      walletName: 'Vase',
                      assertLive: options.assertLive,
                      ...options.crossChain,
                      getWallet: options.crossChain.getWallet ?? options.fulfillIntent?.getWallet,
                    },
                  )
                : isCouponDropRpcMethod(request?.method)
                  ? await handleCouponDropRpcRequest(
                      request,
                      { verifiedOrigin: pendingOrigin, signal: controller.signal },
                      { walletName: 'Vase', assertLive: options.assertLive, ...(options.couponDrops ?? {}) },
                    )
                  : await handleAuthRequest(
                    request,
                    { verifiedOrigin: pendingOrigin, signal: controller.signal },
                    { walletName: 'Vase', ...options },
                  );
      if (!closed) {
        port.postMessage(response);
      }
      if ('error' in response && response.error.code === 'account_unsupported') {
        keepWindowOpen = true;
        onState?.('account_unsupported');
        onAccountUnsupported?.(response.error);
      }
    } finally {
      processing = false;
      if (keepWindowOpen) {
        // C5/C6: resolve RP port immediately while keeping /connect window open
        // until the user explicitly closes it.
        setTimeout(() => close({ keepWindowOpen: true, reason: 'account_unsupported' }), 0);
      } else {
        await beforeClose?.();
        closeSoon();
      }
    }
  }

  if (win.opener) {
    openerWatch = setInterval(() => {
      try {
        if (!win.opener || win.opener.closed) close();
      } catch {
        close();
      }
    }, 300);
  }

  return {
    notifyUnlocked() {
      if (!closed && pendingRequest !== null && !processing) {
        void processPending();
      }
    },
    rejectLocked() {
      if (!closed && pendingRequest !== null && !processing) {
        void processPending();
      } else {
        close();
      }
    },
    close,
  };
}

/**
 * Coordinates the extension `extMode=approval` runtime port (`'vase-approval'`)
 * for `browser-connect/1` `wallet_authenticate` and `wallet_disconnect` (C6, C8).
 */
export function startExtensionApprovalSession({
  api = getRawExtensionApi(),
  portName = 'vase-approval',
  silentOnly = false,
  getOptions,
  onOrigin,
  onState,
  onAccountUnsupported,
  onClose,
  onSilentSession,
  onSilentRequestComplete,
}) {
  if (!api?.runtime?.connect) {
    return {
      notifyUnlocked() {},
      rejectLocked() {},
      close() {},
    };
  }
  const controller = new AbortController();
  const runtimePort = api.runtime.connect({ name: portName });
  let closed = false;
  let pendingItem = null;
  let processing = false;
  let activeSilentVaultExpiresAt = null;

  function cleanupSilentRequest() {
    activeSilentVaultExpiresAt = null;
    if (silentOnly) {
      try {
        onSilentRequestComplete?.();
      } catch {
        // Ignore cleanup errors.
      }
    }
  }

  function close(info = { keepWindowOpen: false, reason: 'closed' }) {
    if (closed) return;
    closed = true;
    cleanupSilentRequest();
    controller.abort();
    try { runtimePort.disconnect(); } catch { /* ignore */ }
    onClose?.(info);
  }

  async function processPending() {
    if (closed || processing || !pendingItem) return;
    processing = true;
    onState?.('processing');
    const item = pendingItem;
    let keepWindowOpen = false;
    try {
      const options = getOptions();
      let interactiveRequired = false;
      // The background must not answer "declined" or "expired" once the money may be on its way.
      // It has no `id`: that is for the one answer.
      const onSending = () => {
        if (!closed) runtimePort.postMessage(serializeRuntimePayload({ sending: item.id }));
      };
      const fulfillOptions = options.fulfillIntent && {
        ...options.fulfillIntent,
        onSending,
        ...(silentOnly && {
          approve: async () => {
            interactiveRequired = true;
            return { approved: false };
          },
        }),
      };
      const response =
        isCouponDropRpcMethod(item.request?.method)
          ? await handleCouponDropRpcRequest(
              item.request,
              { verifiedOrigin: item.origin, signal: controller.signal },
              { walletName: 'Vase', assertLive: options.assertLive, ...(options.couponDrops ?? {}) },
            )
          : silentOnly &&
            item.request?.method !== 'wallet_getFundingOutpoint' &&
            (item.request?.method !== 'wallet_fulfillIntent' ||
              item.request?.sessionAllowance !== undefined ||
              !fulfillOptions)
          ? ((interactiveRequired = true), errorResponse(item.id, declinedError(item.request, 'Vase'), 'Vase'))
          : SESSION_ALLOWANCE_METHODS.has(item.request?.method) && fulfillOptions
            ? await handleSessionAllowanceRequest(
                item.request,
                { verifiedOrigin: item.origin, signal: controller.signal },
                {
                  walletName: 'Vase',
                  assertLive: options.assertLive,
                  approveAllowance: fulfillOptions.approve,
                  ...fulfillOptions,
                },
              )
            : item.request?.method === 'wallet_getFundingOutpoint' && fulfillOptions
              ? await handleGetFundingOutpointRequest(
                  item.request,
                  { verifiedOrigin: item.origin, signal: controller.signal },
                  { walletName: 'Vase', assertLive: options.assertLive, ...fulfillOptions },
                )
              : item.request?.method === 'wallet_fulfillIntent' && fulfillOptions
              ? await handleFulfillIntentRequest(
                  item.request,
                  { verifiedOrigin: item.origin, signal: controller.signal },
                  { walletName: 'Vase', assertLive: options.assertLive, ...fulfillOptions },
                )
              : item.request?.method === 'wallet_signMessage' && options.signMessage
                ? await handleSignMessageRequest(
                    item.request,
                    { verifiedOrigin: item.origin, signal: controller.signal },
                    { walletName: 'Vase', assertLive: options.assertLive, ...options.signMessage },
                  )
                : item.request?.method === 'wallet_deriveAppSecret' && options.appSecret
                  ? await handleDeriveAppSecretRequest(
                      item.request,
                      { verifiedOrigin: item.origin, signal: controller.signal },
                      { walletName: 'Vase', assertLive: options.assertLive, ...options.appSecret },
                    )
                  : item.request?.method === 'wallet_signDataSig' && options.appSecret
                    ? await handleSignDataSigRequest(
                        item.request,
                        { verifiedOrigin: item.origin, signal: controller.signal },
                        { walletName: 'Vase', assertLive: options.assertLive, ...options.appSecret },
                      )
                    : isCrossChainRpcMethod(item.request?.method) && options.crossChain
                  ? await handleCrossChainRpcRequest(
                      item.request,
                      { verifiedOrigin: item.origin, signal: controller.signal },
                      {
                        walletName: 'Vase',
                        assertLive: options.assertLive,
                        ...options.crossChain,
                        approve: async (...asked) => {
                          const decision = await options.crossChain.approve?.(...asked);
                          if (decision?.approved === true) onSending();
                          return decision;
                        },
                        getWallet: options.crossChain.getWallet ?? options.fulfillIntent?.getWallet,
                      },
                    )
                  : await handleAuthRequest(
                      item.request,
                      { verifiedOrigin: item.origin, signal: controller.signal },
                      { walletName: 'Vase', ...options },
                    );
      if (!closed) {
        if ('result' in response) {
          let sessionSync;
          if (silentOnly) {
            const allowanceStore = fulfillOptions?.allowanceStore ?? defaultSessionAllowanceStore;
            const sessionAllowances =
              typeof allowanceStore?.exportSerializedMap === 'function'
                ? allowanceStore.exportSerializedMap()
                : undefined;
            if (sessionAllowances !== undefined || activeSilentVaultExpiresAt !== null) {
              sessionSync = {
                ...(sessionAllowances !== undefined ? { sessionAllowances } : {}),
                ...(activeSilentVaultExpiresAt !== null
                  ? { vaultSessionExpiresAt: activeSilentVaultExpiresAt }
                  : {}),
              };
            }
          }
          runtimePort.postMessage(
            serializeRuntimePayload({
              id: item.id,
              approved: true,
              result: response.result,
              ...(sessionSync ? { sessionSync } : {}),
            }),
          );
        } else if (
          silentOnly &&
          (interactiveRequired || response.error.code === 'wallet_locked')
        ) {
          runtimePort.postMessage(
            serializeRuntimePayload({
              id: item.id,
              approved: false,
              requiresInteractive: true,
            }),
          );
        } else {
          const isUnsupported = response.error.code === 'account_unsupported';
          keepWindowOpen = isUnsupported;
          runtimePort.postMessage(
            serializeRuntimePayload({
              id: item.id,
              approved: false,
              error: response.error,
              keepWindowOpen: isUnsupported,
            }),
          );
          if (isUnsupported) {
            onState?.('account_unsupported');
            onAccountUnsupported?.(response.error);
          }
        }
      }
    } finally {
      pendingItem = null;
      processing = false;
      cleanupSilentRequest();
      if (keepWindowOpen) {
        onClose?.({ keepWindowOpen: true, reason: 'account_unsupported' });
      }
    }
  }

  runtimePort.onMessage.addListener(async (rawMessage) => {
    const message = deserializeRuntimePayload(rawMessage);
    if (closed || message?.type !== 'pending-requests' || !Array.isArray(message.requests)) return;
    if (processing || pendingItem) return;
    const next = message.requests.find(
      (req) =>
        req?.request?.method === 'wallet_authenticate' ||
        req?.request?.method === 'wallet_disconnect' ||
        req?.request?.method === 'wallet_signMessage' ||
        req?.request?.method === 'wallet_deriveAppSecret' ||
        req?.request?.method === 'wallet_signDataSig' ||
        req?.request?.method === 'wallet_fulfillIntent' ||
        req?.request?.method === 'wallet_getFundingOutpoint' ||
        isCrossChainRpcMethod(req?.request?.method) ||
        isCouponDropRpcMethod(req?.request?.method) ||
        SESSION_ALLOWANCE_METHODS.has(req?.request?.method),
    );
    if (!next) return;
    pendingItem = next;
    let verifiedOrigin;
    try {
      verifiedOrigin = normalizeOrigin(next.origin);
    } catch {
      runtimePort.postMessage({
        id: next.id,
        approved: false,
        error: { code: 'origin_mismatch', message: VASE_MESSAGES.origin_mismatch },
      });
      pendingItem = null;
      return;
    }
    onOrigin?.({ origin: verifiedOrigin, domain: originDomain(verifiedOrigin) });
    if (silentOnly && message.silentSession && typeof message.silentSession === 'object') {
      try {
        const hydrated = await onSilentSession?.(message.silentSession);
        if (hydrated && typeof hydrated.expiresAt === 'number' && Number.isFinite(hydrated.expiresAt)) {
          activeSilentVaultExpiresAt = hydrated.expiresAt;
        }
      } catch {
        activeSilentVaultExpiresAt = null;
      }
      const silentOptions = getOptions();
      const allowanceStore = silentOptions.fulfillIntent?.allowanceStore ?? defaultSessionAllowanceStore;
      if (
        message.silentSession.sessionAllowances !== undefined &&
        typeof allowanceStore?.hydrateFromSerializedMap === 'function'
      ) {
        allowanceStore.hydrateFromSerializedMap(message.silentSession.sessionAllowances, {
          replace: true,
        });
      }
    }
    const options = getOptions();
    const isAllowanceControl =
      next.request?.method === 'wallet_revokeSessionAllowance' ||
      next.request?.method === 'wallet_getSessionAllowanceStatus';
    if (silentOnly) {
      if (
        isCouponDropRpcMethod(next.request?.method) ||
        (next.request?.method === 'wallet_getFundingOutpoint' &&
          (await options.keys.isUnlocked())) ||
        (next.request?.method === 'wallet_fulfillIntent' &&
          next.request?.sessionAllowance === undefined &&
          (await options.keys.isUnlocked()))
      ) {
        void processPending();
      } else {
        cleanupSilentRequest();
        runtimePort.postMessage(
          serializeRuntimePayload({
            id: next.id,
            approved: false,
            requiresInteractive: true,
          }),
        );
        pendingItem = null;
      }
      return;
    }
    if (
      next.request?.method === 'wallet_disconnect' ||
      isAllowanceControl ||
      isCouponDropRpcMethod(next.request?.method) ||
      (await options.keys.isUnlocked())
    ) {
      void processPending();
    } else {
      onState?.('locked');
    }
  });

  runtimePort.onDisconnect.addListener(() => {
    if (!closed) {
      closed = true;
      cleanupSilentRequest();
      controller.abort();
    }
  });

  return {
    notifyUnlocked() {
      if (!closed && pendingItem && !processing) {
        void processPending();
      }
    },
    rejectLocked() {
      if (!closed && pendingItem && !processing) {
        void processPending();
      } else {
        close();
      }
    },
    close,
  };
}
