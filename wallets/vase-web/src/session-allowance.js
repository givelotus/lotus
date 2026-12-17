import {
  normalizeOrigin,
  validateSessionAllowancePayload,
} from '@givelotus/browser-connect/wallet';

export const SESSION_ALLOWANCE_STORAGE_KEY = 'vase.sessionAllowances.v1';
const CONTRACT_METHOD_RE = /^[A-Za-z_][A-Za-z_0-9]{0,63}$/;
const ATOMS_PER_XPI = 1_000_000n;

/**
 * Pure contract-scope gate shared by the allowance store and callers that need
 * a yes/no answer. Fails closed: a contractCall can only auto-approve when the
 * grant pins contract roots (`allowedContractRoots`, alias `allowedBranchRoots`),
 * every root touched by the call is pinned, the method is allowlisted when the
 * grant lists methods, and the call spend is within `maxPerCallAtoms`.
 */
export function evaluateContractCallScope(scope, call) {
  const roots = scope?.allowedContractRoots ?? scope?.allowedBranchRoots;
  if (!Array.isArray(roots) || roots.length === 0) {
    return { allowed: false, reason: 'contract_scope_required' };
  }
  const allowRoots = new Set(roots.map((r) => String(r).toLowerCase()));
  const callRoots = call?.contractRoots ?? call?.branchRoots;
  if (!Array.isArray(callRoots) || callRoots.length === 0) {
    return { allowed: false, reason: 'branch_root_not_allowed' };
  }
  for (const root of callRoots) {
    if (typeof root !== 'string' || !allowRoots.has(root.toLowerCase())) {
      return { allowed: false, reason: 'branch_root_not_allowed' };
    }
  }
  if (Array.isArray(scope.allowedMethods) && scope.allowedMethods.length > 0) {
    if (typeof call.methodName !== 'string' || !scope.allowedMethods.includes(call.methodName)) {
      return { allowed: false, reason: 'method_not_allowed' };
    }
  }
  if (typeof scope.maxPerCallAtoms === 'bigint') {
    const spend = call.spendAtoms;
    if (typeof spend !== 'bigint' || spend < 0n || spend > scope.maxPerCallAtoms) {
      return { allowed: false, reason: 'per_call_cap_exceeded' };
    }
  }
  return { allowed: true };
}

/**
 * Format an atom amount as a clean decimal XPI string suitable for an <input>.
 */
export function formatAtomsToXpiInput(atoms) {
  const value = typeof atoms === 'bigint' ? atoms : BigInt(atoms);
  if (value < 0n) return '0';
  const whole = value / ATOMS_PER_XPI;
  const frac = (value % ATOMS_PER_XPI).toString().padStart(6, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole.toString();
}

/**
 * Strictly parse a user-entered XPI cap string into positive bigint atoms.
 * Fails closed on empty, negative, zero, non-numeric, or >6 decimal place input.
 */
export function parseXpiInputToAtoms(raw) {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Enter a positive cap in XPI.' };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter a positive cap in XPI.' };
  }
  if (trimmed.startsWith('-')) {
    return { ok: false, error: 'Cap must be greater than 0 XPI.' };
  }
  if (/^(?:\d+\.\d{7,}|\.\d{7,})$/.test(trimmed)) {
    return { ok: false, error: 'Use up to 6 decimal places (0.000001 XPI minimum).' };
  }
  if (!/^(?:\d+(?:\.\d{1,6})?|\.\d{1,6})$/.test(trimmed)) {
    return { ok: false, error: 'Enter a valid number in XPI.' };
  }
  const [wholePart, fracPart = ''] = trimmed.split('.');
  const whole = wholePart ? BigInt(wholePart) : 0n;
  const frac = BigInt(fracPart.padEnd(6, '0'));
  const atoms = whole * ATOMS_PER_XPI + frac;
  if (atoms <= 0n) {
    return { ok: false, error: 'Cap must be greater than 0 XPI.' };
  }
  return { ok: true, atoms };
}

/**
 * Validate user-edited session allowance caps against the site's requested caps.
 * Users may lower either cap, but may never raise caps above the request, set
 * per-tx above total, or approve zero/negative/malformed values.
 */
export function resolveSessionAllowanceCaps(requested, override = null) {
  if (
    !requested ||
    typeof requested !== 'object' ||
    typeof requested.maxPerTxAtoms !== 'bigint' ||
    typeof requested.maxTotalAtoms !== 'bigint' ||
    requested.maxPerTxAtoms <= 0n ||
    requested.maxTotalAtoms <= 0n ||
    requested.maxPerTxAtoms > requested.maxTotalAtoms
  ) {
    return { valid: false, error: 'Invalid requested session budget.' };
  }
  if (override === undefined || override === null) {
    return {
      valid: true,
      maxPerTxAtoms: requested.maxPerTxAtoms,
      maxTotalAtoms: requested.maxTotalAtoms,
    };
  }
  if (typeof override !== 'object' || Array.isArray(override)) {
    return { valid: false, error: 'Invalid session budget override.' };
  }

  const hasPerTx =
    Object.prototype.hasOwnProperty.call(override, 'maxPerTxAtoms') &&
    override.maxPerTxAtoms !== undefined;
  const hasTotal =
    Object.prototype.hasOwnProperty.call(override, 'maxTotalAtoms') &&
    override.maxTotalAtoms !== undefined;

  if (hasPerTx && typeof override.maxPerTxAtoms !== 'bigint') {
    return { valid: false, error: 'Per-transaction cap must be a valid positive XPI amount.' };
  }
  if (hasTotal && typeof override.maxTotalAtoms !== 'bigint') {
    return { valid: false, error: 'Total session cap must be a valid positive XPI amount.' };
  }

  const maxPerTxAtoms = hasPerTx ? override.maxPerTxAtoms : requested.maxPerTxAtoms;
  const maxTotalAtoms = hasTotal ? override.maxTotalAtoms : requested.maxTotalAtoms;

  if (maxPerTxAtoms <= 0n) {
    return { valid: false, error: 'Per-transaction cap must be greater than 0 XPI.' };
  }
  if (maxTotalAtoms <= 0n) {
    return { valid: false, error: 'Total session cap must be greater than 0 XPI.' };
  }
  if (maxPerTxAtoms > requested.maxPerTxAtoms) {
    return {
      valid: false,
      error: 'Per-transaction cap cannot exceed the site’s requested limit.',
    };
  }
  if (maxTotalAtoms > requested.maxTotalAtoms) {
    return {
      valid: false,
      error: 'Total session cap cannot exceed the site’s requested limit.',
    };
  }
  if (maxPerTxAtoms > maxTotalAtoms) {
    return {
      valid: false,
      error: 'Per-transaction cap cannot exceed the total session cap.',
    };
  }

  return { valid: true, maxPerTxAtoms, maxTotalAtoms };
}

function getDefaultSessionStorage() {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.sessionStorage) {
      return globalThis.sessionStorage;
    }
  } catch {
    // Ignore storage access errors in restricted contexts.
  }
  return null;
}

function serializeRecord(rec) {
  return {
    origin: rec.origin,
    ...(rec.caip2 ? { caip2: rec.caip2 } : {}),
    maxPerTxAtoms: rec.maxPerTxAtoms.toString(),
    maxTotalAtoms: rec.maxTotalAtoms.toString(),
    allowedKinds: [...rec.allowedKinds],
    ...(rec.allowedBranchRoots ? { allowedBranchRoots: [...rec.allowedBranchRoots] } : {}),
    ...(rec.allowedMethods ? { allowedMethods: [...rec.allowedMethods] } : {}),
    grantedAt: rec.grantedAt,
    expiresAt: rec.expiresAt,
    ...(rec.label ? { label: rec.label } : {}),
    spentTotalAtoms: rec.spentTotalAtoms.toString(),
    txCount: rec.txCount,
  };
}

function deserializeRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  try {
    const origin = normalizeOrigin(raw.origin);
    const maxPerTxAtoms = BigInt(raw.maxPerTxAtoms);
    const maxTotalAtoms = BigInt(raw.maxTotalAtoms);
    const spentTotalAtoms = BigInt(raw.spentTotalAtoms ?? '0');
    const txCount = Number(raw.txCount ?? 0);
    const grantedAt = Number(raw.grantedAt ?? 0);
    const expiresAt = Number(raw.expiresAt ?? 0);
    if (
      maxPerTxAtoms <= 0n ||
      maxTotalAtoms <= 0n ||
      maxPerTxAtoms > maxTotalAtoms ||
      spentTotalAtoms < 0n ||
      !Number.isSafeInteger(txCount) ||
      txCount < 0 ||
      !Number.isFinite(expiresAt) ||
      !Array.isArray(raw.allowedKinds) ||
      raw.allowedKinds.length === 0
    ) {
      return null;
    }
    if (
      raw.allowedMethods !== undefined &&
      (!Array.isArray(raw.allowedMethods) ||
        raw.allowedMethods.length === 0 ||
        raw.allowedMethods.some((m) => typeof m !== 'string' || !CONTRACT_METHOD_RE.test(m)))
    ) {
      return null;
    }
    return {
      origin,
      ...(typeof raw.caip2 === 'string' && raw.caip2 ? { caip2: raw.caip2 } : {}),
      maxPerTxAtoms,
      maxTotalAtoms,
      allowedKinds: Object.freeze([...raw.allowedKinds]),
      ...(Array.isArray(raw.allowedBranchRoots) && raw.allowedBranchRoots.length > 0
        ? { allowedBranchRoots: Object.freeze(raw.allowedBranchRoots.map((r) => String(r).toLowerCase())) }
        : {}),
      ...(Array.isArray(raw.allowedMethods) && raw.allowedMethods.length > 0
        ? { allowedMethods: Object.freeze([...new Set(raw.allowedMethods)]) }
        : {}),
      grantedAt,
      expiresAt,
      ...(typeof raw.label === 'string' && raw.label ? { label: raw.label } : {}),
      spentTotalAtoms,
      txCount,
    };
  } catch {
    return null;
  }
}

function toGrant(rec) {
  return Object.freeze({
    origin: rec.origin,
    ...(rec.caip2 ? { caip2: rec.caip2 } : {}),
    maxPerTxAtoms: rec.maxPerTxAtoms,
    maxTotalAtoms: rec.maxTotalAtoms,
    allowedKinds: rec.allowedKinds,
    ...(rec.allowedBranchRoots ? { allowedBranchRoots: rec.allowedBranchRoots } : {}),
    ...(rec.allowedMethods ? { allowedMethods: rec.allowedMethods } : {}),
    grantedAt: rec.grantedAt,
    expiresAt: rec.expiresAt,
    ...(rec.label ? { label: rec.label } : {}),
  });
}

function toStatus(origin, rec, currentNow) {
  if (!rec || currentNow >= rec.expiresAt) {
    return Object.freeze({
      active: false,
      origin,
      spentTotalAtoms: 0n,
      remainingAtoms: 0n,
      txCount: 0,
    });
  }
  const remainingAtoms =
    rec.maxTotalAtoms > rec.spentTotalAtoms ? rec.maxTotalAtoms - rec.spentTotalAtoms : 0n;
  return Object.freeze({
    active: true,
    origin: rec.origin,
    grant: toGrant(rec),
    spentTotalAtoms: rec.spentTotalAtoms,
    remainingAtoms,
    txCount: rec.txCount,
    expiresAt: rec.expiresAt,
  });
}

/**
 * Create a per-origin scoped session allowance store.
 *
 * Defaults to memory + `sessionStorage` so allowances are automatically cleared
 * when the browser tab/session closes and never silently persist across restarts.
 */
function getDefaultExtensionSessionStorage() {
  try {
    const ext =
      (typeof globalThis !== 'undefined' && globalThis.browser?.storage?.session) ||
      (typeof globalThis !== 'undefined' && globalThis.chrome?.storage?.session);
    if (ext && typeof ext.get === 'function' && typeof ext.set === 'function') {
      return ext;
    }
  } catch {
    // Ignore storage access errors outside extension contexts.
  }
  return null;
}

export function createSessionAllowanceStore({
  storage = getDefaultSessionStorage(),
  extensionSessionStorage = getDefaultExtensionSessionStorage(),
  now = () => Date.now(),
} = {}) {
  const entries = new Map();
  const listeners = new Set();
  let pendingPersist = Promise.resolve();

  function applySerializedMap(parsed) {
    if (!parsed || typeof parsed !== 'object') return false;
    const currentNow = now();
    let changed = false;
    for (const value of Object.values(parsed)) {
      const rec = deserializeRecord(value);
      if (rec && currentNow < rec.expiresAt) {
        const existing = entries.get(rec.origin);
        if (!existing || rec.grantedAt >= existing.grantedAt) {
          entries.set(rec.origin, rec);
          changed = true;
        }
      }
    }
    return changed;
  }

  function loadFromStorage() {
    if (!storage?.getItem) return;
    try {
      const raw = storage.getItem(SESSION_ALLOWANCE_STORAGE_KEY);
      if (!raw) return;
      applySerializedMap(JSON.parse(raw));
    } catch {
      // Ignore corrupt sessionStorage entries; fail closed with empty store.
    }
  }

  const hydrated = (async () => {
    if (!extensionSessionStorage?.get) return;
    try {
      const stored = await extensionSessionStorage.get(SESSION_ALLOWANCE_STORAGE_KEY);
      const raw = stored?.[SESSION_ALLOWANCE_STORAGE_KEY];
      if (raw && applySerializedMap(raw)) {
        notify();
      }
    } catch {
      // Ignore transient extension storage errors.
    }
  })();

  function persistToStorage() {
    const obj = {};
    for (const [origin, rec] of entries.entries()) {
      obj[origin] = serializeRecord(rec);
    }
    if (storage?.setItem) {
      try {
        storage.setItem(SESSION_ALLOWANCE_STORAGE_KEY, JSON.stringify(obj));
      } catch {
        // Ignore quota / restricted storage errors.
      }
    }
    if (extensionSessionStorage?.set) {
      pendingPersist = pendingPersist
        .then(() => extensionSessionStorage.set({ [SESSION_ALLOWANCE_STORAGE_KEY]: obj }))
        .catch(() => {
          // Ignore transient extension storage errors.
        });
    }
  }

  function notify() {
    const snapshot = listActiveAllowances();
    for (const fn of listeners) {
      try {
        fn(snapshot);
      } catch {
        // Ignore listener errors.
      }
    }
  }

  function pruneExpired(currentNow) {
    let changed = false;
    for (const [origin, rec] of entries.entries()) {
      if (currentNow >= rec.expiresAt) {
        entries.delete(origin);
        changed = true;
      }
    }
    if (changed) persistToStorage();
    return changed;
  }

  loadFromStorage();

  /**
   * Grant (or replace) a scoped session allowance bound strictly to `verifiedOrigin`.
   */
  function grantAllowance(verifiedOrigin, request, currentNow = now()) {
    const origin = normalizeOrigin(verifiedOrigin);
    let scopedRequest = request;
    if (request && typeof request === 'object' && 'allowedContractRoots' in request) {
      const { allowedContractRoots, ...rest } = request;
      scopedRequest = {
        ...rest,
        allowedBranchRoots: [...new Set([...(rest.allowedBranchRoots ?? []), ...allowedContractRoots])],
      };
    }
    const validated = validateSessionAllowancePayload(scopedRequest, currentNow);
    const rec = {
      origin,
      ...(validated.caip2 ? { caip2: validated.caip2 } : {}),
      maxPerTxAtoms: validated.maxPerTxAtoms,
      maxTotalAtoms: validated.maxTotalAtoms,
      allowedKinds: validated.allowedKinds,
      ...(validated.allowedBranchRoots ? { allowedBranchRoots: validated.allowedBranchRoots } : {}),
      ...(validated.allowedMethods ? { allowedMethods: validated.allowedMethods } : {}),
      grantedAt: Math.floor(currentNow),
      expiresAt: validated.expiresAt,
      ...(validated.label ? { label: validated.label } : {}),
      spentTotalAtoms: 0n,
      txCount: 0,
    };
    entries.set(origin, rec);
    persistToStorage();
    notify();
    return toStatus(origin, rec, currentNow);
  }

  function getAllowanceForOrigin(verifiedOrigin, currentNow = now()) {
    let origin;
    try {
      origin = normalizeOrigin(verifiedOrigin);
    } catch {
      return null;
    }
    const rec = entries.get(origin);
    if (!rec) return null;
    if (currentNow >= rec.expiresAt) {
      entries.delete(origin);
      persistToStorage();
      notify();
      return null;
    }
    return toStatus(origin, rec, currentNow);
  }

  function getAllowanceStatusForOrigin(verifiedOrigin, currentNow = now()) {
    const origin = normalizeOrigin(verifiedOrigin);
    const rec = entries.get(origin);
    if (rec && currentNow >= rec.expiresAt) {
      entries.delete(origin);
      persistToStorage();
      notify();
      return toStatus(origin, null, currentNow);
    }
    return toStatus(origin, rec ?? null, currentNow);
  }

  function listActiveAllowances(currentNow = now()) {
    pruneExpired(currentNow);
    const list = [];
    for (const [origin, rec] of entries.entries()) {
      if (currentNow < rec.expiresAt) {
        list.push(toStatus(origin, rec, currentNow));
      }
    }
    return list;
  }

  function revokeAllowance(verifiedOrigin) {
    let origin;
    try {
      origin = normalizeOrigin(verifiedOrigin);
    } catch {
      return false;
    }
    const deleted = entries.delete(origin);
    if (deleted) {
      persistToStorage();
      notify();
    }
    return deleted;
  }

  function clearAll() {
    if (entries.size === 0) return;
    entries.clear();
    persistToStorage();
    notify();
  }

  /**
   * Atomically check all 7 fail-closed security invariants and, if ALL pass,
   * reserve/deduct `txSpendAtoms = netOutflowAtoms + maxFeeAtoms` from the
   * origin's session budget before signing/broadcasting.
   *
   * Returns `{ allowed: true, consumedAtoms, refund, status }` on success,
   * or `{ allowed: false, reason }` (signaling fallback to interactive approval).
   */
  function checkAndConsumeAllowance({
    origin: verifiedOrigin,
    caip2,
    kind,
    netOutflowAtoms = 0n,
    maxFeeAtoms = 0n,
    branchRoots = [],
    methodName,
    walletChecksPassed = true,
    hasTokenOutflow = false,
    hasRequestedCustomerInfo = false,
    currentNow = now(),
  }) {
    // 1. Exact verified origin match
    let origin;
    try {
      origin = normalizeOrigin(verifiedOrigin);
    } catch {
      return { allowed: false, reason: 'invalid_origin' };
    }
    const rec = entries.get(origin);
    if (!rec) {
      return { allowed: false, reason: 'no_allowance' };
    }

    // 2. Expiry check
    if (currentNow >= rec.expiresAt) {
      entries.delete(origin);
      persistToStorage();
      notify();
      return { allowed: false, reason: 'expired' };
    }

    // Chain scope check (when grant pinned a CAIP-2 chain)
    if (rec.caip2 && caip2 && rec.caip2 !== caip2) {
      return { allowed: false, reason: 'chain_mismatch' };
    }

    // Never silently share off-chain customer profile data
    if (hasRequestedCustomerInfo) {
      return { allowed: false, reason: 'customer_info_requested' };
    }

    // 3. Allowed intent kind check
    if (!rec.allowedKinds.includes(kind)) {
      return { allowed: false, reason: 'kind_not_allowed' };
    }

    // 7. No unexpected token outflow outside explicit XPI allowance
    if (hasTokenOutflow) {
      return { allowed: false, reason: 'token_outflow_not_allowed' };
    }

    // 4. Contract call checks: all walletChecks passed + branch root allowlist
    if (kind === 'contractCall') {
      if (walletChecksPassed !== true) {
        return { allowed: false, reason: 'wallet_checks_failed' };
      }
      const scope = evaluateContractCallScope(
        {
          allowedContractRoots: rec.allowedBranchRoots,
          allowedMethods: rec.allowedMethods,
          maxPerCallAtoms: rec.maxPerTxAtoms,
        },
        {
          contractRoots: branchRoots,
          methodName,
          spendAtoms:
            typeof netOutflowAtoms === 'bigint' && typeof maxFeeAtoms === 'bigint'
              ? netOutflowAtoms + maxFeeAtoms
              : undefined,
        },
      );
      if (!scope.allowed && scope.reason !== 'per_call_cap_exceeded') {
        return scope;
      }
    }

    // 5 & 6. Per-tx cap and cumulative session cap
    if (
      typeof netOutflowAtoms !== 'bigint' ||
      netOutflowAtoms < 0n ||
      typeof maxFeeAtoms !== 'bigint' ||
      maxFeeAtoms < 0n
    ) {
      return { allowed: false, reason: 'invalid_spend_amount' };
    }
    const txSpendAtoms = netOutflowAtoms + maxFeeAtoms;
    if (txSpendAtoms > rec.maxPerTxAtoms) {
      return { allowed: false, reason: 'per_tx_cap_exceeded' };
    }
    if (rec.spentTotalAtoms + txSpendAtoms > rec.maxTotalAtoms) {
      return { allowed: false, reason: 'total_cap_exceeded' };
    }

    // Atomically deduct before broadcast
    rec.spentTotalAtoms += txSpendAtoms;
    rec.txCount += 1;
    persistToStorage();
    notify();

    let refunded = false;
    const refund = () => {
      if (refunded) return;
      refunded = true;
      const current = entries.get(origin);
      if (current === rec) {
        rec.spentTotalAtoms =
          rec.spentTotalAtoms >= txSpendAtoms ? rec.spentTotalAtoms - txSpendAtoms : 0n;
        rec.txCount = rec.txCount > 0 ? rec.txCount - 1 : 0;
        persistToStorage();
        notify();
      }
    };

    return {
      allowed: true,
      consumedAtoms: txSpendAtoms,
      refund,
      status: toStatus(origin, rec, currentNow),
    };
  }

  function hydrateFromSerializedMap(parsed, { replace = false } = {}) {
    let changed = false;
    if (replace && entries.size > 0) {
      entries.clear();
      changed = true;
    }
    if (applySerializedMap(parsed)) {
      changed = true;
    }
    if (changed) {
      notify();
    }
    return changed;
  }

  function exportSerializedMap(currentNow = now()) {
    const obj = {};
    for (const [origin, rec] of entries.entries()) {
      if (currentNow < rec.expiresAt) {
        obj[origin] = serializeRecord(rec);
      }
    }
    return obj;
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return {
    ready: () => hydrated,
    flush: () => pendingPersist,
    hydrateFromSerializedMap,
    exportSerializedMap,
    grantAllowance,
    checkAndConsumeAllowance,
    revokeAllowance,
    listActiveAllowances,
    getAllowanceForOrigin,
    getAllowanceStatusForOrigin,
    clearAll,
    subscribe,
  };
}

export const defaultSessionAllowanceStore = createSessionAllowanceStore();

export const grantAllowance = (...args) => defaultSessionAllowanceStore.grantAllowance(...args);
export const checkAndConsumeAllowance = (...args) =>
  defaultSessionAllowanceStore.checkAndConsumeAllowance(...args);
export const revokeAllowance = (...args) => defaultSessionAllowanceStore.revokeAllowance(...args);
export const listActiveAllowances = (...args) =>
  defaultSessionAllowanceStore.listActiveAllowances(...args);
export const getAllowanceForOrigin = (...args) =>
  defaultSessionAllowanceStore.getAllowanceForOrigin(...args);
export const getAllowanceStatusForOrigin = (...args) =>
  defaultSessionAllowanceStore.getAllowanceStatusForOrigin(...args);
