import {
  BROWSER_CONNECT_AUTH_SCHEME,
  BROWSER_CONNECT_PROTOCOL,
  CROSS_CHAIN_RPC_METHODS,
  CUSTOMER_INFO_FIELDS,
  WalletConnectError,
  createWalletConnectMessages,
  declinedError,
  isWalletConnectProtocolErrorCode,
  normalizeOrigin,
  validateAuthRequest,
  validateCaip2ChainId,
  validateDeriveAppSecretRequest,
  validateFulfillIntentRequest,
  validateGetFundingOutpointRequest,
  validateSessionAllowanceControlRequest,
  validateSessionAllowanceRequest,
  validateSignDataSigRequest,
  validateSignMessageRequest,
} from '@givelotus/browser-connect/wallet';
import { createApprovalWindow } from './approval-window.js';
import {
  deserializeRuntimePayload,
  getRawExtensionApi,
  serializeRuntimePayload,
} from './runtime-adapter.js';
import {
  CANONICAL_SIGNING_CHAIN_IDS,
  inferNetworkFromAddress,
  resolveRequestedNetwork,
} from '../src/network-routing.js';
import { requestChainsHash } from '../src/link-network.js';
import canonicalRegistry from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };

const CANONICAL_PROFILES_BY_CAIP2 = Object.freeze(
  Object.values(canonicalRegistry.profiles ?? {}).filter((p) => p && typeof p.caip2 === 'string'),
);

export const PROTOCOL = BROWSER_CONNECT_PROTOCOL;
export const AUTH_TAG = BROWSER_CONNECT_AUTH_SCHEME;
const localOrigin = typeof __VASE_EXTENSION_LOCAL_ORIGIN__ === 'string' ? __VASE_EXTENSION_LOCAL_ORIGIN__ : null;
const configuredWalletOrigin =
  typeof __VASE_EXTENSION_WALLET_ORIGIN__ === 'string' && __VASE_EXTENSION_WALLET_ORIGIN__
    ? __VASE_EXTENSION_WALLET_ORIGIN__
    : (localOrigin || 'https://wallet.lotus.net');
const CROSS_CHAIN_METHODS = Object.freeze(Object.values(CROSS_CHAIN_RPC_METHODS));
const CROSS_CHAIN_METHOD_SET = new Set(CROSS_CHAIN_METHODS);
export const SUPPORTED_METHODS = Object.freeze([
  ...(!localOrigin ? [
    'wallet_fulfillIntent',
    'wallet_getFundingOutpoint',
    'wallet_requestSessionAllowance',
    'wallet_revokeSessionAllowance',
    'wallet_getSessionAllowanceStatus',
  ] : []),
  'wallet_authenticate',
  'wallet_disconnect',
  'wallet_signMessage',
  'wallet_deriveAppSecret',
  'wallet_signDataSig',
  ...CROSS_CHAIN_METHODS,
]);
export { CUSTOMER_INFO_FIELDS };
export const SESSION_STORAGE_KEY = 'vase.browserConnect.pendingSessions.v1';
export const GRANT_KEY_PREFIX = 'vase.authGrant.v1:';
export const SWEEP_ALARM_NAME = 'vase-session-sweep';
export const DEFAULT_LIFETIME_MS = 90_000;
export const ACCOUNT_HANDOFF_CHANNEL = 'vase-extension-account-handoff/1';
export const ACCOUNT_SESSION_STORAGE_KEY = 'vase.ext.accountSession';
export const ACCOUNT_UNLOCK_CREDENTIAL_STORAGE_KEY = 'vase.ext.accountUnlockCredential';
export const ACCOUNT_NONCE_STORAGE_KEY = 'vase.ext.pendingLoginNonce';
export const ACCOUNT_NONCE_TTL_MS = 5 * 60 * 1000;
export const VAULT_SESSION_STORAGE_KEY = 'vase.ext.unlockedVaultSession.v1';
export const SESSION_ALLOWANCE_STORAGE_KEY = 'vase.sessionAllowances.v1';
export const SILENT_OFFSCREEN_PATH = 'index.html?extMode=silent';
export const NODE_PROFILE_CACHE_PREFIX = 'vase.nodeProfile.v1:';
const VAULT_SEED_HEX_RE = /^[0-9a-f]{64}$/;

/**
 * Fail-closed pre-check in the MV3 Service Worker before routing a
 * `wallet_fulfillIntent` request to an invisible Chromium offscreen document.
 * Requires BOTH (a) an active non-expired unlocked vault session and (b) an
 * active non-expired session allowance matching `(origin, kind, branchRoot, method)`.
 */
export function canAttemptSilentFulfill(request, verifiedOrigin, sessionData, currentNow = Date.now()) {
  if (!request || typeof request !== 'object' || request.method !== 'wallet_fulfillIntent') {
    return false;
  }
  const intent = request.intent;
  if (!intent || typeof intent !== 'object') {
    return false;
  }
  if (Array.isArray(request.requestedCustomerInfo?.fields) && request.requestedCustomerInfo.fields.length > 0) {
    return false;
  }
  if (request.sessionAllowance !== undefined) {
    return false;
  }

  const vault = sessionData?.[VAULT_SESSION_STORAGE_KEY];
  if (
    !vault ||
    typeof vault !== 'object' ||
    Array.isArray(vault) ||
    vault.version !== 1 ||
    typeof vault.seedHex !== 'string' ||
    !VAULT_SEED_HEX_RE.test(vault.seedHex) ||
    typeof vault.checkpoint !== 'string' ||
    vault.checkpoint.length === 0 ||
    typeof vault.expiresAt !== 'number' ||
    !Number.isFinite(vault.expiresAt) ||
    currentNow >= vault.expiresAt
  ) {
    return false;
  }

  let origin;
  try {
    origin = normalizeOrigin(verifiedOrigin);
  } catch {
    return false;
  }

  const allowances = sessionData?.[SESSION_ALLOWANCE_STORAGE_KEY];
  if (!allowances || typeof allowances !== 'object' || Array.isArray(allowances)) {
    return false;
  }

  // Collect all allowance records belonging to this verified origin (supports both
  // legacy `{ [origin]: rec }` and multi-allowance `{ [origin#roots:...]: rec }` maps).
  const originRecords = [];
  for (const [key, value] of Object.entries(allowances)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    let recOrigin;
    if (typeof value.origin === 'string' && value.origin) {
      try {
        recOrigin = normalizeOrigin(value.origin);
      } catch {
        continue;
      }
    } else {
      try {
        recOrigin = normalizeOrigin(key);
      } catch {
        continue;
      }
    }
    if (recOrigin === origin) {
      originRecords.push(value);
    }
  }
  if (originRecords.length === 0) {
    return false;
  }

  const matchesRecord = (rec) => {
    if (typeof rec.expiresAt !== 'number' || !Number.isFinite(rec.expiresAt) || currentNow >= rec.expiresAt) {
      return false;
    }
    if (rec.caip2 && request.caip2 && rec.caip2 !== request.caip2) {
      return false;
    }
    if (!Array.isArray(rec.allowedKinds) || !rec.allowedKinds.includes(intent.kind)) {
      return false;
    }

    let maxPerTxAtoms;
    let maxTotalAtoms;
    let spentTotalAtoms;
    try {
      maxPerTxAtoms = BigInt(rec.maxPerTxAtoms);
      maxTotalAtoms = BigInt(rec.maxTotalAtoms);
      spentTotalAtoms = BigInt(rec.spentTotalAtoms ?? '0');
    } catch {
      return false;
    }
    if (
      maxPerTxAtoms <= 0n ||
      maxTotalAtoms <= 0n ||
      maxPerTxAtoms > maxTotalAtoms ||
      spentTotalAtoms < 0n ||
      spentTotalAtoms >= maxTotalAtoms
    ) {
      return false;
    }

    if (intent.kind === 'payment' || intent.kind === 'burn') {
      if (intent.asset || intent.tokenId) {
        return false;
      }
      if (intent.amountAtoms !== undefined) {
        try {
          const amt = BigInt(intent.amountAtoms);
          if (amt < 0n || amt > maxPerTxAtoms || spentTotalAtoms + amt > maxTotalAtoms) {
            return false;
          }
        } catch {
          return false;
        }
      }
      return true;
    }

    if (intent.kind === 'contractCall') {
      if (Array.isArray(intent.outputs) && intent.outputs.some((o) => Boolean(o?.asset || o?.tokenId))) {
        return false;
      }
      const methods = new Set();
      if (typeof intent.method === 'string' && intent.method) {
        methods.add(intent.method);
      } else {
        return false;
      }
      const roots = new Set();
      if (typeof intent.artifact?.policy?.root === 'string' && intent.artifact.policy.root) {
        roots.add(intent.artifact.policy.root.toLowerCase());
      }
      if (Array.isArray(intent.contractInputs)) {
        for (const ci of intent.contractInputs) {
          if (ci?.spend !== undefined) {
            if (!ci.spend || typeof ci.spend !== 'object' || !Array.isArray(ci.spend.witnesses) || ci.spend.witnesses.length === 0) {
              return false;
            }
            for (const witness of ci.spend.witnesses) {
              if (
                !witness ||
                typeof witness !== 'object' ||
                typeof witness.method !== 'string' ||
                !witness.method ||
                typeof witness.artifact?.policy?.root !== 'string' ||
                !witness.artifact.policy.root
              ) {
                return false;
              }
              methods.add(witness.method);
              roots.add(witness.artifact.policy.root.toLowerCase());
            }
          }
          if (Array.isArray(ci?.coin?.branches)) {
            for (const b of ci.coin.branches) {
              if (typeof b === 'string' && b) roots.add(b.toLowerCase());
            }
          }
        }
      }
      if (Array.isArray(rec.allowedMethods) && rec.allowedMethods.length > 0) {
        for (const m of methods) {
          if (!rec.allowedMethods.includes(m)) {
            return false;
          }
        }
      }
      if (Array.isArray(rec.allowedBranchRoots) && rec.allowedBranchRoots.length > 0) {
        if (roots.size === 0) {
          return false;
        }
        const allowSet = new Set(rec.allowedBranchRoots.map((r) => String(r).toLowerCase()));
        for (const root of roots) {
          if (!allowSet.has(root)) {
            return false;
          }
        }
      }
      if (intent.maxFeeAtoms !== undefined) {
        try {
          const maxFee = BigInt(intent.maxFeeAtoms);
          if (maxFee < 0n || maxFee > maxPerTxAtoms || spentTotalAtoms + maxFee > maxTotalAtoms) {
            return false;
          }
        } catch {
          return false;
        }
      }
      return true;
    }

    return false;
  };

  return originRecords.some(matchesRecord);
}

const VASE_MESSAGES = createWalletConnectMessages('Vase');

export function isAllowedOrigin(origin) {
  if (typeof origin !== 'string' || !origin || (localOrigin && origin !== localOrigin)) return false;
  try {
    normalizeOrigin(origin);
    return true;
  } catch {
    return false;
  }
}

/**
 * Derive browser-attested origin from extension `sender.origin` with `sender.url`
 * fallback for Safari/Firefox where `sender.origin` may be omitted (C5/C8).
 */
export function resolveSenderOrigin(sender) {
  if (!sender || typeof sender !== 'object') return null;
  if (typeof sender.origin === 'string' && sender.origin.length > 0) {
    return isAllowedOrigin(sender.origin) ? sender.origin : null;
  }
  if (typeof sender.url === 'string' && sender.url.length > 0) {
    try {
      const origin = new URL(sender.url).origin;
      return isAllowedOrigin(origin) ? origin : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Per-origin keyed `chrome.storage.local` grant store for MV3 Service Workers (C6/C8).
 * Each origin is stored under its own key (`vase.authGrant.v1:<origin>`) rather
 * than a shared array to prevent read-modify-write races across tabs/SW restarts.
 */
export function createExtensionGrantStore(api) {
  const local = api?.storage?.local;
  const keyFor = (origin) => `${GRANT_KEY_PREFIX}${normalizeOrigin(origin)}`;
  return {
    async get(origin) {
      if (!local?.get) return undefined;
      const key = keyFor(origin);
      const data = await local.get(key);
      const grant = data?.[key];
      return grant && typeof grant === 'object' ? grant : undefined;
    },
    async put(grant) {
      if (!local?.set) return;
      const key = keyFor(grant.origin);
      await local.set({ [key]: grant });
    },
    async delete(origin) {
      if (!local?.remove) return;
      const key = keyFor(origin);
      await local.remove(key);
    },
    async list() {
      if (!local?.get) return [];
      const all = await local.get(null);
      if (!all || typeof all !== 'object') return [];
      const grants = [];
      for (const [k, v] of Object.entries(all)) {
        if (k.startsWith(GRANT_KEY_PREFIX) && v && typeof v === 'object') {
          grants.push(v);
        }
      }
      return grants;
    },
  };
}

function toStructuredError(error, fallbackCode = 'invalid_request') {
  if (error instanceof WalletConnectError) {
    return { code: error.code, message: error.message };
  }
  if (error && typeof error === 'object') {
    const code = isWalletConnectProtocolErrorCode(error.code) ? error.code : fallbackCode;
    const message =
      typeof error.message === 'string' && error.message.trim()
        ? error.message
        : VASE_MESSAGES[code] ?? VASE_MESSAGES.invalid_request;
    return { code, message };
  }
  if (typeof error === 'string' && error.trim()) {
    return { code: fallbackCode, message: error };
  }
  return { code: fallbackCode, message: VASE_MESSAGES[fallbackCode] ?? VASE_MESSAGES.invalid_request };
}

export function validateBrowserConnectRequest(request, now = Date.now()) {
  if (
    !request ||
    typeof request !== 'object' ||
    Array.isArray(request) ||
    request.protocol !== PROTOCOL ||
    typeof request.id !== 'string' ||
    !/^[A-Za-z0-9_-]{1,80}$/.test(request.id)
  ) {
    throw new WalletConnectError('invalid_request', 'Invalid request envelope.');
  }
  if (!SUPPORTED_METHODS.includes(request.method)) {
    throw new WalletConnectError('unsupported_method', VASE_MESSAGES.unsupported_method);
  }

  if (request.method === 'wallet_authenticate' || request.method === 'wallet_disconnect') {
    return validateAuthRequest(request, now);
  }

  if (request.method === 'wallet_signMessage') {
    return validateSignMessageRequest(request);
  }

  if (request.method === 'wallet_deriveAppSecret') {
    return validateDeriveAppSecretRequest(request);
  }

  if (request.method === 'wallet_signDataSig') {
    return validateSignDataSigRequest(request);
  }

  if (request.method === 'wallet_getFundingOutpoint') {
    return validateGetFundingOutpointRequest(request);
  }

  if (request.method === 'wallet_fulfillIntent') {
    const validated = validateFulfillIntentRequest(request, now);
    const rawIntentChainId = request.intent?.chainId;
    if (rawIntentChainId !== undefined) {
      if (typeof rawIntentChainId !== 'string' || !/^[0-9a-f]{64}$/i.test(rawIntentChainId.trim())) {
        throw new WalletConnectError('invalid_request', 'Invalid intent.chainId format.');
      }
      const normalizedChainId = rawIntentChainId.trim().toLowerCase();
      // If caip2 matches a canonical Lotus profile, enforce strict caip2 <-> intent.chainId binding immediately.
      const canonicalMatch = CANONICAL_PROFILES_BY_CAIP2.find((p) => p.caip2 === validated.caip2);
      if (canonicalMatch && canonicalMatch.signing_chain_id_hex?.toLowerCase() !== normalizedChainId) {
        throw new WalletConnectError(
          'invalid_request',
          `Mismatched network: intent.chainId does not match ${validated.caip2}.`,
        );
      }
      // If intent.chainId matches a known canonical network (mainnet/testnet/regtest), ensure recipient HRP does not conflict.
      const chainNet = Object.entries(CANONICAL_SIGNING_CHAIN_IDS).find(
        ([, cid]) => cid?.toLowerCase() === normalizedChainId,
      )?.[0];
      const recipientNet = inferNetworkFromAddress(validated.intent?.recipient);
      if (chainNet && recipientNet && chainNet !== recipientNet) {
        throw new WalletConnectError(
          'invalid_request',
          `Address prefix (${recipientNet}) does not match intent.chainId network (${chainNet}).`,
        );
      }
      return Object.freeze({
        ...validated,
        intent: Object.freeze({
          ...validated.intent,
          chainId: normalizedChainId,
        }),
      });
    }
    // Even without intent.chainId, reject obvious canonical caip2 vs recipient prefix mismatches.
    const canonicalMatch = CANONICAL_PROFILES_BY_CAIP2.find((p) => p.caip2 === validated.caip2);
    if (canonicalMatch && typeof validated.intent?.recipient === 'string') {
      resolveRequestedNetwork(
        { caip2: validated.caip2, address: validated.intent.recipient },
        [canonicalMatch],
      );
    }
    return validated;
  }

  if (request.method === 'wallet_requestSessionAllowance') {
    return validateSessionAllowanceRequest(request, now);
  }

  if (
    request.method === 'wallet_revokeSessionAllowance' ||
    request.method === 'wallet_getSessionAllowanceStatus'
  ) {
    return validateSessionAllowanceControlRequest(request);
  }

  if (CROSS_CHAIN_METHOD_SET.has(request.method)) {
    for (const key of Object.keys(request)) {
      if (
        key !== 'protocol' &&
        key !== 'id' &&
        key !== 'method' &&
        key !== 'params' &&
        key !== 'caip2'
      ) {
        throw new WalletConnectError(
          'invalid_request',
          `Unexpected field "${key}" in ${request.method} request.`,
        );
      }
    }
    let caip2;
    if (request.caip2 !== undefined) {
      caip2 = validateCaip2ChainId(request.caip2);
    }
    let params = {};
    if (request.params !== undefined) {
      if (request.params && typeof request.params === 'object' && !Array.isArray(request.params)) {
        params = request.params;
      } else if (Array.isArray(request.params)) {
        if (request.params.length === 0) {
          params = {};
        } else if (
          request.params.length === 1 &&
          request.params[0] &&
          typeof request.params[0] === 'object' &&
          !Array.isArray(request.params[0])
        ) {
          params = request.params[0];
        } else {
          throw new WalletConnectError('invalid_request', `Invalid params for ${request.method}.`);
        }
      } else {
        throw new WalletConnectError('invalid_request', `Invalid params for ${request.method}.`);
      }
    }
    return Object.freeze({
      protocol: PROTOCOL,
      id: request.id,
      method: request.method,
      ...(caip2 !== undefined ? { caip2 } : {}),
      params,
    });
  }

  throw new WalletConnectError('unsupported_method', VASE_MESSAGES.unsupported_method);
}

export function createBackgroundController(api, options = {}) {
  const lifetimeMs = options.lifetimeMs ?? DEFAULT_LIFETIME_MS;
  const now = options.now ?? (() => Date.now());
  const expectedWalletOrigin = options.walletOrigin ?? configuredWalletOrigin;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const randomBytes =
    options.randomBytes ?? ((len) => globalThis.crypto.getRandomValues(new Uint8Array(len)));
  const grants = options.grants ?? createExtensionGrantStore(api);
  const activeByTab = new Map();
  const pendingById = new Map();
  let approvalPort = null;
  let silentPort = null;
  let offscreenOpen = false;
  let pendingLoginNonce = null;

  function enforceTrustedSessionStorageAccess() {
    try {
      const result = api?.storage?.session?.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });
      if (result && typeof result.catch === 'function') {
        result.catch(() => {});
      }
    } catch {
      // Ignore browsers where storage.session.setAccessLevel is unsupported.
    }
  }

  enforceTrustedSessionStorageAccess();

  async function sweepExpiredVaultSession() {
    if (!api?.storage?.session?.get || !api?.storage?.session?.remove) return false;
    try {
      const stored = await api.storage.session.get(VAULT_SESSION_STORAGE_KEY);
      const entry = stored?.[VAULT_SESSION_STORAGE_KEY];
      if (entry === undefined || entry === null) return false;
      const expired =
        typeof entry !== 'object' ||
        Array.isArray(entry) ||
        typeof entry.expiresAt !== 'number' ||
        !Number.isFinite(entry.expiresAt) ||
        now() >= entry.expiresAt;
      if (expired) {
        await api.storage.session.remove(VAULT_SESSION_STORAGE_KEY);
        return true;
      }
    } catch {
      // Ignore transient storage errors during background sweep.
    }
    return false;
  }

  async function persistPending() {
    if (!api?.storage?.session?.set) return;
    const summary = [...pendingById.values()].map((item) => ({
      id: item.id,
      origin: item.origin,
      method: item.request.method,
      createdAt: item.createdAt,
    }));
    try {
      await api.storage.session.set({ [SESSION_STORAGE_KEY]: summary });
    } catch {
      // Ignore storage quota or transient SW errors.
    }
  }

  const restored = (async () => {
    if (!api?.storage?.session?.get) return;
    try {
      const stored = await api.storage.session.get(SESSION_STORAGE_KEY);
      const list = Array.isArray(stored?.[SESSION_STORAGE_KEY]) ? stored[SESSION_STORAGE_KEY] : [];
      const cutoff = now() - lifetimeMs;
      const fresh = list.filter((entry) => typeof entry?.createdAt === 'number' && entry.createdAt > cutoff);
      if (fresh.length !== list.length && api.storage.session.set) {
        await api.storage.session.set({ [SESSION_STORAGE_KEY]: fresh });
      }
    } catch {
      // Ignore restore errors on fresh install.
    }
    await sweepExpiredVaultSession();
  })();

  function finishSession(session, error, result, { keepWindowOpen = false } = {}) {
    if (session.finished) return;
    session.finished = true;
    if (activeByTab.get(session.tabId) === session) {
      activeByTab.delete(session.tabId);
    }
    if (session.id) {
      pendingById.delete(session.id);
    }
    if (session.timer) clearTimeout(session.timer);
    if (!session.disconnected && session.id) {
      try {
        session.port.postMessage(
          serializeRuntimePayload({
            protocol: PROTOCOL,
            id: session.id,
            ...(error ? { error: toStructuredError(error) } : { result }),
          }),
        );
      } catch {
        // Port already closed.
      }
    }
    if (!session.disconnected) {
      try {
        session.port.disconnect();
      } catch {
        // Ignore.
      }
    }
    void persistPending();
    // C5/C6/C8: on 'account_unsupported' (keepWindowOpen: true), resolve the RP port
    // immediately while leaving the approval window open until the user closes it.
    if (pendingById.size === 0) {
      void closeSilentOffscreen();
      if (!keepWindowOpen) {
        void approvalWindow.close();
      }
    }
  }

  function cancelTabSession(tabId, reason = { code: 'disconnected', message: VASE_MESSAGES.disconnected }) {
    const session = activeByTab.get(tabId);
    if (session && !session.finished) {
      finishSession(session, reason);
    }
  }

  // Set once the approval page starts to send. From then on only that page knows how the request
  // ended: "declined" or "expired" would make the user pay a second time.
  const mayBeSent = {
    code: 'disconnected',
    message: 'Vase closed before it could answer. The transaction may already be sent, or may still be sent. Look at your balance in Vase before you try again: if the money left it, the transaction was sent.',
  };

  function declineAllPending() {
    for (const item of [...pendingById.values()]) {
      finishSession(item.session, item.session.sending ? mayBeSent : declinedError(item.request, 'Vase'));
    }
  }

  /** The page that was sending `mode` requests is gone. Asking again could pay twice. */
  function endSending(mode) {
    for (const item of [...pendingById.values()]) {
      if (item.mode === mode && item.session.sending) finishSession(item.session, mayBeSent);
    }
  }

  const isExpired = ({ session, createdAt }) => !session.sending && now() - createdAt >= lifetimeMs;

  const approvalWindow = createApprovalWindow({
    api,
    onClosedByUser: declineAllPending,
  });

  // Cancel any in-flight request if the originating tab navigates, closes, or is replaced (C5/C8).
  api?.tabs?.onRemoved?.addListener?.((tabId) => cancelTabSession(tabId));
  api?.tabs?.onReplaced?.addListener?.((_addedTabId, removedTabId) => cancelTabSession(removedTabId));
  api?.tabs?.onUpdated?.addListener?.((tabId, changeInfo) => {
    if (changeInfo?.url || changeInfo?.status === 'loading') {
      cancelTabSession(tabId);
    }
  });

  function sweepExpired() {
    for (const item of [...pendingById.values()]) {
      if (isExpired(item)) {
        finishSession(item.session, { code: 'expired', message: VASE_MESSAGES.expired });
      }
    }
    void sweepExpiredVaultSession();
  }

  async function closeSilentOffscreen() {
    if (!offscreenOpen) return;
    offscreenOpen = false;
    try {
      await api?.offscreen?.closeDocument?.();
    } catch {
      // Offscreen document already closed or unsupported.
    }
  }

  function notifyApprovalPort() {
    if (!approvalPort) return;
    const requests = [...pendingById.values()]
      .filter((item) => item.mode === 'interactive')
      .map((item) => ({
        id: item.id,
        origin: item.origin,
        request: item.request,
        createdAt: item.createdAt,
      }));
    try {
      approvalPort.postMessage(serializeRuntimePayload({ type: 'pending-requests', requests }));
    } catch {
      approvalPort = null;
    }
  }

  async function notifySilentPort(preloadedSessionData) {
    if (!silentPort) return;
    const silentItems = [...pendingById.values()].filter((item) => item.mode === 'silent');
    const requests = silentItems.map((item) => ({
      id: item.id,
      origin: item.origin,
      request: item.request,
      createdAt: item.createdAt,
    }));
    if (requests.length === 0) return;

    let sessionData = preloadedSessionData;
    if (!sessionData) {
      if (typeof api?.storage?.session?.get !== 'function') {
        for (const item of silentItems) {
          void fallbackToInteractive(item);
        }
        return;
      }
      try {
        sessionData = await api.storage.session.get([
          VAULT_SESSION_STORAGE_KEY,
          SESSION_ALLOWANCE_STORAGE_KEY,
        ]);
      } catch {
        for (const item of silentItems) {
          void fallbackToInteractive(item);
        }
        return;
      }
    }

    if (!silentPort) return;
    try {
      silentPort.postMessage(
        serializeRuntimePayload({
          type: 'pending-requests',
          requests,
          silentSession: {
            vaultSession: sessionData?.[VAULT_SESSION_STORAGE_KEY] ?? null,
            sessionAllowances: sessionData?.[SESSION_ALLOWANCE_STORAGE_KEY] ?? {},
          },
        }),
      );
    } catch {
      silentPort = null;
    }
  }

  async function persistSilentSessionSync(sessionSync, verifiedOrigin) {
    if (!sessionSync || typeof sessionSync !== 'object' || Array.isArray(sessionSync)) return;
    if (!api?.storage?.session?.get || !api?.storage?.session?.set) return;
    try {
      const current = await api.storage.session.get([
        VAULT_SESSION_STORAGE_KEY,
        SESSION_ALLOWANCE_STORAGE_KEY,
      ]);
      const updates = {};
      const currentNow = now();

      let origin = '';
      try {
        origin = normalizeOrigin(verifiedOrigin);
      } catch {
        origin = '';
      }
      const incomingAllowances = sessionSync.sessionAllowances;
      const currentAllowances = current?.[SESSION_ALLOWANCE_STORAGE_KEY];
      if (
        origin &&
        incomingAllowances &&
        typeof incomingAllowances === 'object' &&
        !Array.isArray(incomingAllowances) &&
        currentAllowances &&
        typeof currentAllowances === 'object' &&
        !Array.isArray(currentAllowances) &&
        currentAllowances[origin]
      ) {
        const existingRec = currentAllowances[origin];
        const nextRec = incomingAllowances[origin];
        if (
          nextRec &&
          typeof nextRec === 'object' &&
          !Array.isArray(nextRec) &&
          nextRec.origin === origin &&
          nextRec.grantedAt === existingRec.grantedAt &&
          typeof nextRec.expiresAt === 'number' &&
          Number.isFinite(nextRec.expiresAt)
        ) {
          try {
            const prevSpent = BigInt(existingRec.spentTotalAtoms ?? '0');
            const nextSpent = BigInt(nextRec.spentTotalAtoms ?? '0');
            const prevTxCount = Number(existingRec.txCount ?? 0);
            const nextTxCount = Number(nextRec.txCount ?? 0);
            if (
              nextSpent >= prevSpent &&
              Number.isSafeInteger(nextTxCount) &&
              nextTxCount >= prevTxCount
            ) {
              updates[SESSION_ALLOWANCE_STORAGE_KEY] = {
                ...currentAllowances,
                [origin]: {
                  ...existingRec,
                  spentTotalAtoms: nextSpent.toString(),
                  txCount: nextTxCount,
                },
              };
            }
          } catch {
            // Ignore malformed numeric accounting fields.
          }
        }
      }

      const nextVaultExpiresAt = sessionSync.vaultSessionExpiresAt;
      const currentVault = current?.[VAULT_SESSION_STORAGE_KEY];
      if (
        typeof nextVaultExpiresAt === 'number' &&
        Number.isFinite(nextVaultExpiresAt) &&
        currentVault &&
        typeof currentVault === 'object' &&
        !Array.isArray(currentVault) &&
        currentVault.version === 1 &&
        typeof currentVault.expiresAt === 'number' &&
        Number.isFinite(currentVault.expiresAt) &&
        currentNow < currentVault.expiresAt &&
        nextVaultExpiresAt > currentVault.expiresAt
      ) {
        updates[VAULT_SESSION_STORAGE_KEY] = {
          ...currentVault,
          expiresAt: nextVaultExpiresAt,
        };
      }

      if (Object.keys(updates).length > 0) {
        await api.storage.session.set(updates);
      }
    } catch {
      // Best-effort persistence; do not fail an already-broadcast transaction.
    }
  }

  function openInteractiveApproval(item) {
    if (!item || item.session.finished) return;
    item.mode = 'interactive';
    notifyApprovalPort();
    // The page that answers loads on the network the request names.
    // Cross-chain RPCs ignore page-supplied `params.network` (only top-level `caip2` applies).
    const chainsHash = CROSS_CHAIN_METHOD_SET.has(item.request.method)
      ? (item.request.caip2 ? `#chains=${encodeURIComponent(item.request.caip2)}` : '')
      : requestChainsHash(item.request);
    approvalWindow.show(chainsHash).catch(() =>
      finishSession(item.session, { code: 'unavailable', message: 'Could not open the approval window.' }),
    );
  }

  async function fallbackToInteractive(item) {
    if (!item || item.session.finished) return;
    item.mode = 'interactive';
    await closeSilentOffscreen();
    if (item.session.finished) return;
    openInteractiveApproval(item);
  }

  async function dispatchPendingRequest(item) {
    if (
      item.request.method === 'wallet_fulfillIntent' &&
      typeof api?.offscreen?.createDocument === 'function' &&
      typeof api?.storage?.session?.get === 'function'
    ) {
      try {
        const sessionData = await api.storage.session.get([
          VAULT_SESSION_STORAGE_KEY,
          SESSION_ALLOWANCE_STORAGE_KEY,
        ]);
        if (item.session.finished) return;
        if (canAttemptSilentFulfill(item.request, item.origin, sessionData, now())) {
          item.mode = 'silent';
          if (silentPort) {
            await notifySilentPort(sessionData);
            return;
          }
          const alreadyExists =
            typeof api.offscreen.hasDocument === 'function'
              ? await api.offscreen.hasDocument().catch(() => false)
              : false;
          if (!alreadyExists) {
            await api.offscreen.createDocument({
              url: SILENT_OFFSCREEN_PATH + requestChainsHash(item.request),
              reasons: ['LOCAL_STORAGE'],
              justification:
                'Execute pre-authorized scoped session allowance transactions without opening a visible popup window.',
            });
          }
          offscreenOpen = true;
          if (item.session.finished) {
            if (pendingById.size === 0) void closeSilentOffscreen();
            return;
          }
          await notifySilentPort(sessionData);
          return;
        }
      } catch {
        // Fail closed: any offscreen or storage.session error falls back to interactive popup.
        await closeSilentOffscreen();
      }
    }
    openInteractiveApproval(item);
  }

  function bindPagePort(port) {
    // Attach port listeners synchronously in onConnect so messages sent right
    // after MV3 Service Worker cold-wake (like handshake-init) are never lost
    // while `restored` awaits chrome.storage.session.
    const queuedMessages = [];
    let portDisconnected = false;
    let handler = null;

    port.onDisconnect.addListener(() => {
      portDisconnected = true;
      queuedMessages.length = 0;
      if (handler?.onDisconnect) {
        handler.onDisconnect();
      }
    });

    port.onMessage.addListener((rawMessage) => {
      if (portDisconnected) return;
      if (handler?.onMessage) {
        handler.onMessage(rawMessage);
      } else {
        queuedMessages.push(rawMessage);
      }
    });

    void (async () => {
      await restored;
      if (portDisconnected) return;

      const sender = port?.sender;
      const runtimeId = api?.runtime?.id;
      const verifiedOrigin = resolveSenderOrigin(sender);
      const lifecycleOk =
        sender?.documentLifecycle === undefined || sender.documentLifecycle === 'active';
      if (
        !sender ||
        (runtimeId && sender.id !== runtimeId) ||
        !verifiedOrigin ||
        sender.frameId !== 0 ||
        !lifecycleOk ||
        typeof sender.tab?.id !== 'number'
      ) {
        try {
          port.disconnect();
        } catch { /* ignore */ }
        return;
      }

      const existing = activeByTab.get(sender.tab.id);
      if (existing && !existing.finished) {
        if (!existing.id) {
          // Idle/abandoned handshake with no in-flight request: replace cleanly.
          finishSession(existing, { code: 'disconnected', message: VASE_MESSAGES.disconnected });
        } else {
          // Active in-flight approval on this tab: return structured busy error
          // instead of silently dropping the port during handshake.
          try {
            port.postMessage({
              protocol: PROTOCOL,
              type: 'handshake-error',
              error: { code: 'busy', message: VASE_MESSAGES.busy },
            });
          } catch { /* ignore */ }
          try {
            port.disconnect();
          } catch { /* ignore */ }
          return;
        }
      }

      const session = {
        port,
        tabId: sender.tab.id,
        origin: verifiedOrigin,
        createdAt: now(),
        ready: false,
        finished: false,
        disconnected: false,
      };
      session.timer = setTimeout(
        () => {
          if (!session.sending) finishSession(session, { code: 'expired', message: VASE_MESSAGES.expired });
        },
        lifetimeMs,
      );
      activeByTab.set(session.tabId, session);

      const handlePortMessage = (rawMessage) => {
        const message = deserializeRuntimePayload(rawMessage);
        if (session.finished) return;
        if (!session.ready) {
          if (
            message?.type !== 'handshake-init' ||
            message.protocol !== PROTOCOL ||
            message.origin !== verifiedOrigin ||
            message.isTopFrame !== true
          ) {
            finishSession(session);
            return;
          }
          session.ready = true;
          port.postMessage({
            protocol: PROTOCOL,
            type: 'handshake-ack',
            methods: [...SUPPORTED_METHODS],
            authTag: AUTH_TAG,
            walletId: 'vase-extension',
            name: 'Vase',
          });
          return;
        }

        if (message?.type !== 'request') return;
        if (session.id) {
          const dupId = typeof message.request?.id === 'string' ? message.request.id.slice(0, 80) : '';
          try {
            port.postMessage({
              protocol: PROTOCOL,
              id: dupId,
              error: { code: 'busy', message: VASE_MESSAGES.busy },
            });
          } catch { /* ignore */ }
          return;
        }

        let validated;
        try {
          if (now() - session.createdAt >= lifetimeMs) {
            throw new WalletConnectError('expired', VASE_MESSAGES.expired);
          }
          validated = validateBrowserConnectRequest(message.request, now());
        } catch (err) {
          session.id = typeof message.request?.id === 'string' ? message.request.id.slice(0, 80) : '';
          finishSession(session, toStructuredError(err, 'invalid_request'));
          return;
        }

        session.id = validated.id;

        // Handle wallet_disconnect directly against per-origin chrome.storage.local grants.
        if (validated.method === 'wallet_disconnect') {
          void grants
            .delete(verifiedOrigin)
            .then(() => finishSession(session, undefined, { disconnected: true }))
            .catch(() => finishSession(session, { code: 'invalid_request', message: VASE_MESSAGES.invalid_request }));
          return;
        }

        // Global single-pending-approval mutex across all tabs (C5/C8).
        if (pendingById.size > 0) {
          finishSession(session, { code: 'busy', message: VASE_MESSAGES.busy });
          return;
        }

        const pendingItem = {
          id: validated.id,
          origin: verifiedOrigin,
          request: validated,
          createdAt: now(),
          session,
          mode: 'pending',
        };
        pendingById.set(validated.id, pendingItem);
        void persistPending();
        void dispatchPendingRequest(pendingItem);
      };

      handler = {
        onMessage: handlePortMessage,
        onDisconnect: () => {
          session.disconnected = true;
          finishSession(session);
        },
      };

      // Flush any messages that arrived while awaiting `restored`.
      while (queuedMessages.length > 0 && !session.finished && !portDisconnected) {
        handlePortMessage(queuedMessages.shift());
      }
    })();
  }

  function bindApprovalPort(port) {
    const queuedDecisions = [];
    let portDisconnected = false;
    let handler = null;

    port.onDisconnect.addListener(() => {
      portDisconnected = true;
      queuedDecisions.length = 0;
      if (handler?.onDisconnect) {
        handler.onDisconnect();
      }
    });

    port.onMessage.addListener((rawDecision) => {
      if (portDisconnected) return;
      if (handler?.onMessage) {
        handler.onMessage(rawDecision);
      } else {
        queuedDecisions.push(rawDecision);
      }
    });

    void (async () => {
      await restored;
      if (portDisconnected) return;
      const sender = port?.sender;
      const runtimeId = api?.runtime?.id;
      if (
        !sender ||
        (runtimeId && sender.id !== runtimeId) ||
        sender.frameId !== 0 ||
        !approvalWindow.owns(sender.tab)
      ) {
        try {
          port.disconnect();
        } catch { /* ignore */ }
        return;
      }
      approvalPort = port;
      notifyApprovalPort();

      const handleDecision = (rawDecision) => {
        const decision = deserializeRuntimePayload(rawDecision);
        const item = pendingById.get(decision?.sending ?? decision?.id);
        if (!item || item.session.finished) return;
        if (isExpired(item)) {
          finishSession(item.session, { code: 'expired', message: VASE_MESSAGES.expired });
          return;
        }
        if (decision.sending) {
          item.session.sending = true;
          return;
        }
        if (decision.approved !== true) {
          const structured = toStructuredError(decision.error ?? declinedError(item.request, 'Vase'), 'user_rejected');
          const keepWindowOpen =
            decision.keepWindowOpen === true || structured.code === 'account_unsupported';
          finishSession(item.session, structured, undefined, { keepWindowOpen });
          return;
        }
        finishSession(item.session, undefined, decision.result);
      };

      handler = {
        onMessage: handleDecision,
        onDisconnect: () => {
          if (approvalPort !== port) return;
          approvalPort = null;
          endSending('interactive');
        },
      };

      while (queuedDecisions.length > 0 && !portDisconnected) {
        handleDecision(queuedDecisions.shift());
      }
    })();
  }

  function bindSilentPort(port) {
    const queuedDecisions = [];
    let portDisconnected = false;
    let handler = null;

    port.onDisconnect.addListener(() => {
      portDisconnected = true;
      queuedDecisions.length = 0;
      if (handler?.onDisconnect) {
        handler.onDisconnect();
      }
    });

    port.onMessage.addListener((rawDecision) => {
      if (portDisconnected) return;
      if (handler?.onMessage) {
        handler.onMessage(rawDecision);
      } else {
        queuedDecisions.push(rawDecision);
      }
    });

    void (async () => {
      await restored;
      if (portDisconnected) return;
      const sender = port?.sender;
      const runtimeId = api?.runtime?.id;
      const expectedSilentUrl =
        typeof api?.runtime?.getURL === 'function'
          ? String(api.runtime.getURL(SILENT_OFFSCREEN_PATH))
          : '';
      const urlOk =
        !expectedSilentUrl ||
        typeof sender?.url !== 'string' ||
        sender.url.split('#')[0] === expectedSilentUrl;
      if (
        !sender ||
        (runtimeId && sender.id !== runtimeId) ||
        sender.tab !== undefined ||
        !urlOk
      ) {
        try {
          port.disconnect();
        } catch { /* ignore */ }
        return;
      }
      silentPort = port;
      await notifySilentPort();

      const handleDecision = async (rawDecision) => {
        const decision = deserializeRuntimePayload(rawDecision);
        const item = pendingById.get(decision?.sending ?? decision?.id);
        if (!item || item.session.finished || item.mode !== 'silent' || item.finalizing) return;
        if (isExpired(item)) {
          finishSession(item.session, { code: 'expired', message: VASE_MESSAGES.expired });
          return;
        }
        if (decision.sending) {
          item.session.sending = true;
          return;
        }
        if (decision.requiresInteractive === true) {
          item.session.sending = false;
          void fallbackToInteractive(item);
          return;
        }
        if (decision.approved !== true) {
          const structured = toStructuredError(decision.error ?? declinedError(item.request, 'Vase'), 'user_rejected');
          finishSession(item.session, structured);
          return;
        }
        item.finalizing = true;
        try {
          await persistSilentSessionSync(decision.sessionSync, item.origin);
        } finally {
          item.finalizing = false;
        }
        if (item.session.finished) return;
        finishSession(item.session, undefined, decision.result);
      };

      handler = {
        onMessage: (rawDecision) => {
          void handleDecision(rawDecision);
        },
        onDisconnect: () => {
          if (silentPort === port) silentPort = null;
          endSending('silent');
          // Fail closed: any silent item still pending when offscreen closes falls back to interactive popup.
          for (const item of [...pendingById.values()]) {
            if (item.mode === 'silent' && !item.session.finished && !item.finalizing) {
              void fallbackToInteractive(item);
            }
          }
        },
      };

      while (queuedDecisions.length > 0 && !portDisconnected) {
        await handleDecision(queuedDecisions.shift());
      }
    })();
  }

  api?.runtime?.onConnect?.addListener?.((port) => {
    if (port.name === 'vase-browser-connect') {
      void bindPagePort(port);
    } else if (port.name === 'vase-approval') {
      void bindApprovalPort(port);
    } else if (port.name === 'vase-silent') {
      void bindSilentPort(port);
    } else {
      port.disconnect();
    }
  });

  function isExtensionPageSender(sender) {
    const runtimeId = api?.runtime?.id;
    if (!sender || (runtimeId && sender.id !== runtimeId)) return false;
    if (!sender.tab) return true;
    const runtimeBase = typeof api?.runtime?.getURL === 'function' ? String(api.runtime.getURL('')) : '';
    if (runtimeBase && typeof sender.url === 'string' && sender.url.startsWith(runtimeBase)) {
      return true;
    }
    return typeof sender.url === 'string' && /^(?:chrome-extension|moz-extension|safari-web-extension):\/\//i.test(sender.url);
  }

  function normalizeAccountAssertion(assertion, currentMs) {
    if (!assertion || typeof assertion !== 'object' || Array.isArray(assertion)) return null;
    const { accountId, sessionId, credentialEpoch, token, expiresAt } = assertion;
    if (
      typeof accountId !== 'string' || !accountId.trim() ||
      typeof sessionId !== 'string' || !sessionId.trim() ||
      !Number.isSafeInteger(credentialEpoch) || credentialEpoch < 1 ||
      typeof token !== 'string' || !/^[A-Za-z0-9._~-]{1,4096}$/.test(token)
    ) {
      return null;
    }
    const expiresMs = typeof expiresAt === 'number' ? expiresAt : Date.parse(String(expiresAt ?? ''));
    if (!Number.isFinite(expiresMs) || expiresMs <= currentMs) return null;
    return {
      accountId,
      sessionId,
      credentialEpoch,
      token,
      expiresAt: typeof expiresAt === 'string' ? expiresAt : new Date(expiresMs).toISOString(),
    };
  }

  function normalizeUnlockCredential(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const { kind, credentialId, keyEpoch, secretB64 } = raw;
    if (
      (kind !== 'opaque-export' && kind !== 'webauthn-prf') ||
      typeof credentialId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(credentialId) ||
      !Number.isSafeInteger(keyEpoch) ||
      keyEpoch < 1 ||
      typeof secretB64 !== 'string' ||
      !/^[A-Za-z0-9+/=]{40,120}$/.test(secretB64)
    ) {
      return null;
    }
    return { kind, credentialId, keyEpoch, secretB64 };
  }

  function broadcastAccountSessionUpdated() {
    try {
      const result = api?.runtime?.sendMessage?.({
        channel: ACCOUNT_HANDOFF_CHANNEL,
        type: 'session-updated',
      });
      if (result && typeof result.catch === 'function') {
        result.catch(() => {});
      }
    } catch {
      // No open extension views listening.
    }
  }

  const nodeProfileEndpoints =
    Array.isArray(options.nodeProfileEndpoints) && options.nodeProfileEndpoints.length > 0
      ? options.nodeProfileEndpoints
      : ['/node-profile'];

  async function prefetchNodeProfile(endpoints = nodeProfileEndpoints) {
    if (!expectedWalletOrigin || !api?.storage?.session?.set || typeof fetchImpl !== 'function') {
      return false;
    }
    let anyCached = false;
    for (const endpoint of endpoints) {
      const url = `${expectedWalletOrigin}${endpoint}`;
      try {
        const response = await fetchImpl(url, { cache: 'no-store' });
        if (!response?.ok) continue;
        const identity = await response.json();
        if (!identity || typeof identity !== 'object') continue;
        await api.storage.session.set({
          [`${NODE_PROFILE_CACHE_PREFIX}${url}`]: { identity, cachedAt: now() },
        });
        anyCached = true;
      } catch {
        // Best-effort prefetch per offered network endpoint.
      }
    }
    return anyCached;
  }

  // Origin-locked, nonce-bound Web-Tab login handoff (`vase-extension-account-handoff/1`)
  // and navigation-only pairing hint (`vase-extension-pair/1`).
  api?.runtime?.onMessage?.addListener?.((message, sender, sendResponse) => {
    if (message?.channel === ACCOUNT_HANDOFF_CHANNEL) {
      const runtimeId = api?.runtime?.id;
      if (runtimeId && sender?.id !== runtimeId) {
        sendResponse?.({ ok: false, error: 'unauthorized' });
        return false;
      }

      if (message.type === 'start-login') {
        if (!isExtensionPageSender(sender)) {
          sendResponse?.({ ok: false, error: 'unauthorized' });
          return false;
        }
        (async () => {
          try {
            const bytes = randomBytes(32);
            const nonce = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
            const entry = { nonce, createdAt: now() };
            pendingLoginNonce = entry;
            if (api?.storage?.session?.set) {
              try {
                await api.storage.session.set({ [ACCOUNT_NONCE_STORAGE_KEY]: entry });
              } catch {
                // In-memory nonce still active.
              }
            }
            if (typeof api?.tabs?.create !== 'function') {
              sendResponse?.({ ok: false, error: 'tabs_unavailable' });
              return;
            }
            await api.tabs.create({
              url: `${expectedWalletOrigin}/?extAuth=${nonce}`,
              active: true,
            });
            sendResponse?.({ ok: true, nonce });
          } catch {
            sendResponse?.({ ok: false, error: 'start_failed' });
          }
        })();
        return true;
      }

      if (message.type === 'complete-login') {
        const senderOrigin = resolveSenderOrigin(sender);
        if (
          sender?.frameId !== 0 ||
          senderOrigin !== expectedWalletOrigin ||
          typeof message.nonce !== 'string' ||
          !/^[0-9a-f]{64}$/.test(message.nonce)
        ) {
          sendResponse?.({ ok: false, error: 'invalid_origin_or_nonce' });
          return false;
        }
        (async () => {
          try {
            let pending = pendingLoginNonce;
            if (!pending && api?.storage?.session?.get) {
              try {
                const stored = await api.storage.session.get(ACCOUNT_NONCE_STORAGE_KEY);
                pending = stored?.[ACCOUNT_NONCE_STORAGE_KEY] ?? null;
              } catch {
                pending = null;
              }
            }
            const current = now();
            if (
              !pending ||
              typeof pending.nonce !== 'string' ||
              typeof pending.createdAt !== 'number' ||
              pending.nonce !== message.nonce ||
              current - pending.createdAt < 0 ||
              current - pending.createdAt >= ACCOUNT_NONCE_TTL_MS
            ) {
              if (pending && current - pending.createdAt >= ACCOUNT_NONCE_TTL_MS) {
                pendingLoginNonce = null;
                await api?.storage?.session?.remove?.(ACCOUNT_NONCE_STORAGE_KEY).catch?.(() => {});
              }
              sendResponse?.({ ok: false, error: 'invalid_or_expired_nonce' });
              return;
            }
            // Consume immediately so the nonce is strictly single-use.
            pendingLoginNonce = null;
            if (api?.storage?.session?.remove) {
              try {
                await api.storage.session.remove(ACCOUNT_NONCE_STORAGE_KEY);
              } catch { /* ignore */ }
            }
            const assertion = normalizeAccountAssertion(message.assertion, current);
            if (!assertion) {
              sendResponse?.({ ok: false, error: 'invalid_assertion' });
              return;
            }
            if (!api?.storage?.session?.set) {
              sendResponse?.({ ok: false, error: 'session_storage_unavailable' });
              return;
            }
            const unlockCredential = normalizeUnlockCredential(message.unlockCredential);
            const updates = { [ACCOUNT_SESSION_STORAGE_KEY]: assertion };
            if (unlockCredential) {
              updates[ACCOUNT_UNLOCK_CREDENTIAL_STORAGE_KEY] = unlockCredential;
            } else if (api?.storage?.session?.remove) {
              await api.storage.session.remove(ACCOUNT_UNLOCK_CREDENTIAL_STORAGE_KEY).catch(() => {});
            }
            await api.storage.session.set(updates);
            broadcastAccountSessionUpdated();
            sendResponse?.({ ok: true });
          } catch {
            sendResponse?.({ ok: false, error: 'complete_failed' });
          }
        })();
        return true;
      }

      if (message.type === 'get-session') {
        if (!isExtensionPageSender(sender)) {
          sendResponse?.({ ok: false, error: 'unauthorized' });
          return false;
        }
        (async () => {
          try {
            const stored = await api?.storage?.session?.get?.(ACCOUNT_SESSION_STORAGE_KEY);
            const raw = stored?.[ACCOUNT_SESSION_STORAGE_KEY] ?? null;
            const session = normalizeAccountAssertion(raw, now());
            if (raw && !session) {
              await api?.storage?.session?.remove?.(ACCOUNT_SESSION_STORAGE_KEY).catch?.(() => {});
            }
            sendResponse?.({ ok: true, session });
          } catch {
            sendResponse?.({ ok: true, session: null });
          }
        })();
        return true;
      }

      if (message.type === 'consume-unlock-credential') {
        if (!isExtensionPageSender(sender)) {
          sendResponse?.({ ok: false, error: 'unauthorized' });
          return false;
        }
        (async () => {
          try {
            const stored = await api?.storage?.session?.get?.(ACCOUNT_UNLOCK_CREDENTIAL_STORAGE_KEY);
            const raw = stored?.[ACCOUNT_UNLOCK_CREDENTIAL_STORAGE_KEY] ?? null;
            if (api?.storage?.session?.remove) {
              await api.storage.session.remove(ACCOUNT_UNLOCK_CREDENTIAL_STORAGE_KEY).catch(() => {});
            }
            const credential = normalizeUnlockCredential(raw);
            sendResponse?.({ ok: true, credential });
          } catch {
            sendResponse?.({ ok: true, credential: null });
          }
        })();
        return true;
      }

      if (message.type === 'clear-session') {
        if (!isExtensionPageSender(sender)) {
          sendResponse?.({ ok: false, error: 'unauthorized' });
          return false;
        }
        (async () => {
          try {
            pendingLoginNonce = null;
            if (api?.storage?.session?.remove) {
              await api.storage.session.remove([
                ACCOUNT_SESSION_STORAGE_KEY,
                ACCOUNT_UNLOCK_CREDENTIAL_STORAGE_KEY,
                ACCOUNT_NONCE_STORAGE_KEY,
              ]);
            }
            broadcastAccountSessionUpdated();
            sendResponse?.({ ok: true });
          } catch {
            sendResponse?.({ ok: false });
          }
        })();
        return true;
      }

      return undefined;
    }

    if (
      message?.channel !== 'vase-extension-pair/1' ||
      message.type !== 'open-web-pairing' ||
      sender?.id !== api.runtime?.id
    ) {
      return undefined;
    }
    (async () => {
      try {
        const tabs =
          typeof api.tabs?.query === 'function'
            ? await api.tabs.query({ url: `${expectedWalletOrigin}/*` })
            : [];
        const existing = Array.isArray(tabs) ? tabs.find((t) => typeof t?.id === 'number') : null;
        if (existing) {
          if (typeof api.tabs?.update === 'function') {
            await api.tabs.update(existing.id, { active: true }).catch(() => {});
          }
          if (typeof existing.windowId === 'number' && typeof api.windows?.update === 'function') {
            await api.windows.update(existing.windowId, { focused: true }).catch(() => {});
          }
          if (typeof api.tabs?.sendMessage === 'function') {
            await api.tabs
              .sendMessage(existing.id, {
                channel: 'vase-extension-pair/1',
                type: 'open-pairing-ui',
              })
              .catch(() => {});
          }
          sendResponse?.({ ok: true, reusedTab: true });
          return;
        }
        if (typeof api.tabs?.create === 'function') {
          await api.tabs.create({ url: `${expectedWalletOrigin}/?pair=1`, active: true });
          sendResponse?.({ ok: true, reusedTab: false });
          return;
        }
        sendResponse?.({ ok: false });
      } catch {
        sendResponse?.({ ok: false });
      }
    })();
    return true;
  });

  api?.runtime?.onInstalled?.addListener?.(() => {
    enforceTrustedSessionStorageAccess();
    void prefetchNodeProfile();
  });
  api?.runtime?.onStartup?.addListener?.(() => {
    enforceTrustedSessionStorageAccess();
    void prefetchNodeProfile();
  });

  api?.alarms?.create?.(SWEEP_ALARM_NAME, { periodInMinutes: 1 });
  api?.alarms?.onAlarm?.addListener?.((alarm) => {
    if (alarm?.name === SWEEP_ALARM_NAME) {
      void restored.then(() => sweepExpired());
      void prefetchNodeProfile();
    }
  });

  return {
    restored,
    grants,
    sweepExpired,
    sweepExpiredVaultSession,
    prefetchNodeProfile,
    getPendingRequests: () => [...pendingById.values()].map(({ id, origin, request, createdAt }) => ({
      id,
      origin,
      request,
      createdAt,
    })),
  };
}

const runtimeApi = getRawExtensionApi();
if (runtimeApi) {
  createBackgroundController(runtimeApi);
}
