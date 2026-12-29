import { normalizeClearAmount } from './send-amount.js';
import {
  WalletConnectError,
  isOriginAttestation,
  normalizeOrigin,
  validateSessionAllowancePayload,
} from '@givelotus/browser-connect/wallet';

export const SESSION_ALLOWANCE_STORAGE_KEY = 'vase.sessionAllowances.v1';
export const MAX_ALLOWANCES_PER_ORIGIN = 32;
export const DEFAULT_UNVERIFIED_RELAYED_MAX_TX_PER_MINUTE = 30;
const DAPP_PUB_HEX_RE = /^[0-9a-f]{64}$/i;
const VELOCITY_WINDOW_MS = 60_000;

/**
 * Compute a deterministic storage key for an `unverified-relayed` session
 * allowance bound strictly to `(sessionId, dappPub)` and optional pinned
 * contract roots. NEVER uses `claimedOrigin` so unverified relayed sessions
 * can never collide with or share browser-attested per-origin allowances.
 */
export function makeRelayedAllowanceScopeKey(sessionId, dappPub, allowedBranchRoots) {
  const cleanSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  const cleanDappPub = typeof dappPub === 'string' ? dappPub.trim().toLowerCase() : '';
  if (!cleanSessionId || !DAPP_PUB_HEX_RE.test(cleanDappPub)) {
    throw new WalletConnectError(
      'invalid_request',
      'Unverified relayed session allowance requires valid sessionId and 64-hex dappPub.',
    );
  }
  const base = `relayed:${cleanSessionId}:${cleanDappPub}`;
  if (Array.isArray(allowedBranchRoots) && allowedBranchRoots.length > 0) {
    const roots = [
      ...new Set(allowedBranchRoots.map((r) => String(r).trim().toLowerCase()).filter(Boolean)),
    ].sort();
    if (roots.length > 0) {
      return `${base}#roots:${roots.join(',')}`;
    }
  }
  return base;
}

/**
 * Validate `unverified-relayed` allowance constraints (spec §6.2):
 * - Forbids silent `payment` and `burn` allowances.
 * - Requires contract-scoped (`contractCall`) with pinned `allowedBranchRoots`.
 */
export function assertUnverifiedRelayedAllowanceAllowed(allowedKinds, allowedBranchRoots) {
  if (!Array.isArray(allowedKinds) || allowedKinds.length === 0) {
    throw new WalletConnectError('invalid_request', 'Allowance requires at least one allowed kind.');
  }
  if (allowedKinds.includes('payment') || allowedKinds.includes('burn')) {
    throw new WalletConnectError(
      'invalid_request',
      'Silent payment and burn allowances are forbidden for unverified remote sites.',
    );
  }
  if (!Array.isArray(allowedBranchRoots) || allowedBranchRoots.length === 0) {
    throw new WalletConnectError(
      'invalid_request',
      'Unverified remote sites require pinned contract branch roots for session allowances.',
    );
  }
}

/**
 * Compute a deterministic storage key for a scoped session allowance so
 * multiple contracts/rooms on the same origin (e.g. two simultaneous parlor
 * matches) coexist without overwriting each other.
 */
export function makeAllowanceScopeKey(origin, allowedBranchRoots) {
  const normalizedOrigin = normalizeOrigin(origin);
  if (Array.isArray(allowedBranchRoots) && allowedBranchRoots.length > 0) {
    const roots = [...new Set(allowedBranchRoots.map((r) => String(r).trim().toLowerCase()).filter(Boolean))].sort();
    if (roots.length > 0) {
      return `${normalizedOrigin}#roots:${roots.join(',')}`;
    }
  }
  return normalizedOrigin;
}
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
  const trimmed = normalizeClearAmount(raw);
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
 * Users may lower or raise either cap to any positive XPI amount, as long as
 * per-tx does not exceed total and values are valid positive bigints.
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
      exceedsRequested: false,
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
  if (maxPerTxAtoms > maxTotalAtoms) {
    return {
      valid: false,
      error: 'Per-transaction cap cannot exceed the total session cap.',
    };
  }

  const exceedsRequested =
    maxPerTxAtoms > requested.maxPerTxAtoms || maxTotalAtoms > requested.maxTotalAtoms;

  return { valid: true, maxPerTxAtoms, maxTotalAtoms, exceedsRequested };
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
    scopeKey: rec.scopeKey || makeAllowanceScopeKey(rec.origin, rec.allowedBranchRoots),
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
    const allowedBranchRoots =
      Array.isArray(raw.allowedBranchRoots) && raw.allowedBranchRoots.length > 0
        ? Object.freeze([...new Set(raw.allowedBranchRoots.map((r) => String(r).toLowerCase()))])
        : undefined;
    return {
      scopeKey: makeAllowanceScopeKey(origin, allowedBranchRoots),
      origin,
      ...(typeof raw.caip2 === 'string' && raw.caip2 ? { caip2: raw.caip2 } : {}),
      maxPerTxAtoms,
      maxTotalAtoms,
      allowedKinds: Object.freeze([...raw.allowedKinds]),
      ...(allowedBranchRoots ? { allowedBranchRoots } : {}),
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
    ...(rec.attestationKind ? { attestationKind: rec.attestationKind } : {}),
    ...(rec.sessionId ? { sessionId: rec.sessionId } : {}),
    ...(rec.dappPub ? { dappPub: rec.dappPub } : {}),
    ...(rec.maxTxPerMinute ? { maxTxPerMinute: rec.maxTxPerMinute } : {}),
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
    scopeKey: rec.scopeKey || makeAllowanceScopeKey(rec.origin, rec.allowedBranchRoots),
    origin: rec.origin,
    ...(rec.attestationKind ? { attestationKind: rec.attestationKind } : {}),
    ...(rec.sessionId ? { sessionId: rec.sessionId } : {}),
    ...(rec.dappPub ? { dappPub: rec.dappPub } : {}),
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
  // Single-writer FIFO async spend mutex: serializes concurrent spend checks,
  // deductions, and flushes to prevent TOCTOU burst overspends on mobile wake.
  let spendMutexTail = Promise.resolve();

  function withSpendMutex(fn) {
    const run = spendMutexTail.then(() => fn());
    spendMutexTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function applySerializedMap(parsed) {
    if (!parsed || typeof parsed !== 'object') return false;
    const currentNow = now();
    let changed = false;
    for (const value of Object.values(parsed)) {
      const rec = deserializeRecord(value);
      if (rec && currentNow < rec.expiresAt) {
        const key = rec.scopeKey;
        const existing = entries.get(key);
        if (!existing || rec.grantedAt >= existing.grantedAt) {
          entries.set(key, rec);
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
    for (const [scopeKey, rec] of entries.entries()) {
      // Hard invariant (spec §6.2): unverified-relayed allowances are bound strictly
      // to the live (sessionId, dappPub) in memory and NEVER persisted to sessionStorage.
      if (rec.attestationKind === 'unverified-relayed') continue;
      obj[scopeKey] = serializeRecord(rec);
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

  function enforceOriginCap(origin) {
    const forOrigin = [];
    for (const rec of entries.values()) {
      if (rec.origin === origin) forOrigin.push(rec);
    }
    if (forOrigin.length <= MAX_ALLOWANCES_PER_ORIGIN) return;
    forOrigin.sort((a, b) => a.grantedAt - b.grantedAt);
    const excess = forOrigin.length - MAX_ALLOWANCES_PER_ORIGIN;
    for (let i = 0; i < excess; i++) {
      entries.delete(forOrigin[i].scopeKey);
    }
  }

  /**
   * Grant (or replace) a scoped session allowance bound strictly to `verifiedOrigin`
   * (or `(sessionId, dappPub)` for `unverified-relayed` sessions) and (when pinned)
   * its contract branch roots. Multiple rooms/contracts on the same origin coexist
   * independently without overwriting each other.
   */
  function grantAllowance(verifiedOrigin, request, currentNow = now(), options = {}) {
    const attestation = isOriginAttestation(options?.attestation) ? options.attestation : null;
    const isUnverifiedRelayed = attestation?.kind === 'unverified-relayed';
    let scopedRequest = request;
    if (request && typeof request === 'object' && 'allowedContractRoots' in request) {
      const { allowedContractRoots, ...rest } = request;
      scopedRequest = {
        ...rest,
        allowedBranchRoots: [...new Set([...(rest.allowedBranchRoots ?? []), ...allowedContractRoots])],
      };
    }
    const validated = validateSessionAllowancePayload(scopedRequest, currentNow);

    if (isUnverifiedRelayed) {
      assertUnverifiedRelayedAllowanceAllowed(validated.allowedKinds, validated.allowedBranchRoots);
      const sessionId = attestation.sessionId;
      const dappPub = typeof options.dappPub === 'string' ? options.dappPub.trim().toLowerCase() : '';
      const scopeKey = makeRelayedAllowanceScopeKey(sessionId, dappPub, validated.allowedBranchRoots);
      const displayOrigin = attestation.claimedOrigin || `relay:${sessionId.slice(0, 12)}`;
      const maxTxPerMinute =
        Number.isSafeInteger(options.maxTxPerMinute) && options.maxTxPerMinute > 0
          ? options.maxTxPerMinute
          : DEFAULT_UNVERIFIED_RELAYED_MAX_TX_PER_MINUTE;
      const rec = {
        scopeKey,
        origin: displayOrigin,
        attestationKind: 'unverified-relayed',
        sessionId,
        dappPub,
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
        maxTxPerMinute,
        recentTxTimestamps: [],
      };
      entries.set(scopeKey, rec);
      notify();
      return toStatus(displayOrigin, rec, currentNow);
    }

    const origin = normalizeOrigin(
      attestation?.kind === 'domain-attested' || attestation?.kind === 'browser-attested'
        ? attestation.origin
        : verifiedOrigin,
    );
    const scopeKey = makeAllowanceScopeKey(origin, validated.allowedBranchRoots);
    const rec = {
      scopeKey,
      origin,
      ...(attestation ? { attestationKind: attestation.kind } : {}),
      ...(typeof options.sessionId === 'string' && options.sessionId.trim()
        ? { sessionId: options.sessionId.trim() }
        : {}),
      ...(typeof options.dappPub === 'string' && DAPP_PUB_HEX_RE.test(options.dappPub.trim())
        ? { dappPub: options.dappPub.trim().toLowerCase() }
        : {}),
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
      ...(Number.isSafeInteger(options.maxTxPerMinute) && options.maxTxPerMinute > 0
        ? { maxTxPerMinute: options.maxTxPerMinute, recentTxTimestamps: [] }
        : {}),
    };
    entries.set(scopeKey, rec);
    enforceOriginCap(origin);
    persistToStorage();
    notify();
    return toStatus(origin, rec, currentNow);
  }

  function findActiveRecordsForRelayedSession(sessionId, dappPub, currentNow, { branchRoot } = {}) {
    let pruned = false;
    const matches = [];
    const cleanSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    const cleanDappPub = typeof dappPub === 'string' ? dappPub.trim().toLowerCase() : '';
    if (!cleanSessionId || !DAPP_PUB_HEX_RE.test(cleanDappPub)) return [];
    const targetRoot =
      typeof branchRoot === 'string' && branchRoot.trim() ? branchRoot.trim().toLowerCase() : null;
    for (const [key, rec] of entries.entries()) {
      if (rec.attestationKind !== 'unverified-relayed') continue;
      if (rec.sessionId !== cleanSessionId || rec.dappPub !== cleanDappPub) continue;
      if (currentNow >= rec.expiresAt) {
        entries.delete(key);
        pruned = true;
        continue;
      }
      if (targetRoot) {
        if (!rec.allowedBranchRoots || !rec.allowedBranchRoots.includes(targetRoot)) {
          continue;
        }
      }
      matches.push(rec);
    }
    if (pruned) {
      notify();
    }
    matches.sort((a, b) => b.grantedAt - a.grantedAt);
    return matches;
  }

  function findActiveRecordsForOrigin(origin, currentNow, { branchRoot } = {}) {
    let pruned = false;
    const matches = [];
    const targetRoot = typeof branchRoot === 'string' && branchRoot.trim()
      ? branchRoot.trim().toLowerCase()
      : null;
    for (const [key, rec] of entries.entries()) {
      // Never match unverified-relayed records by origin string.
      if (rec.attestationKind === 'unverified-relayed') continue;
      if (rec.origin !== origin) continue;
      if (currentNow >= rec.expiresAt) {
        entries.delete(key);
        pruned = true;
        continue;
      }
      if (targetRoot) {
        if (!rec.allowedBranchRoots || !rec.allowedBranchRoots.includes(targetRoot)) {
          continue;
        }
      }
      matches.push(rec);
    }
    if (pruned) {
      persistToStorage();
      notify();
    }
    // Most recently granted first; contract-scoped grants take precedence over unscoped.
    matches.sort((a, b) => {
      const aScoped = a.allowedBranchRoots?.length ? 1 : 0;
      const bScoped = b.allowedBranchRoots?.length ? 1 : 0;
      if (aScoped !== bScoped) return bScoped - aScoped;
      return b.grantedAt - a.grantedAt;
    });
    return matches;
  }

  function getAllowanceForOrigin(verifiedOrigin, currentNow = now(), options = {}) {
    const attestation = isOriginAttestation(options?.attestation) ? options.attestation : null;
    if (attestation?.kind === 'unverified-relayed') {
      const active = findActiveRecordsForRelayedSession(
        attestation.sessionId,
        options.dappPub,
        currentNow,
        options,
      );
      if (active.length === 0) return null;
      const displayOrigin = attestation.claimedOrigin || `relay:${attestation.sessionId.slice(0, 12)}`;
      return toStatus(displayOrigin, active[0], currentNow);
    }
    let origin;
    try {
      origin = normalizeOrigin(
        attestation?.kind === 'domain-attested' || attestation?.kind === 'browser-attested'
          ? attestation.origin
          : verifiedOrigin,
      );
    } catch {
      return null;
    }
    const active = findActiveRecordsForOrigin(origin, currentNow, options);
    if (active.length === 0) return null;
    return toStatus(origin, active[0], currentNow);
  }

  function getAllowanceStatusForOrigin(verifiedOrigin, currentNow = now(), options = {}) {
    const attestation = isOriginAttestation(options?.attestation) ? options.attestation : null;
    if (attestation?.kind === 'unverified-relayed') {
      const active = findActiveRecordsForRelayedSession(
        attestation.sessionId,
        options.dappPub,
        currentNow,
        options,
      );
      const displayOrigin = attestation.claimedOrigin || `relay:${attestation.sessionId.slice(0, 12)}`;
      return toStatus(displayOrigin, active[0] ?? null, currentNow);
    }
    const origin = normalizeOrigin(
      attestation?.kind === 'domain-attested' || attestation?.kind === 'browser-attested'
        ? attestation.origin
        : verifiedOrigin,
    );
    const active = findActiveRecordsForOrigin(origin, currentNow, options);
    return toStatus(origin, active[0] ?? null, currentNow);
  }

  function listActiveAllowances(currentNow = now()) {
    pruneExpired(currentNow);
    const list = [];
    for (const rec of entries.values()) {
      if (currentNow < rec.expiresAt) {
        list.push(toStatus(rec.origin, rec, currentNow));
      }
    }
    return list;
  }

  function revokeAllowance(verifiedOrigin, scopeKey = undefined) {
    if (typeof scopeKey === 'string' && scopeKey.startsWith('relayed:')) {
      if (!entries.has(scopeKey)) return false;
      entries.delete(scopeKey);
      notify();
      return true;
    }
    let origin;
    try {
      origin = normalizeOrigin(verifiedOrigin);
    } catch {
      return false;
    }
    if (typeof scopeKey === 'string' && scopeKey.length > 0) {
      const rec = entries.get(scopeKey);
      if (!rec || rec.origin !== origin) return false;
      entries.delete(scopeKey);
      persistToStorage();
      notify();
      return true;
    }
    let deleted = false;
    for (const [key, rec] of entries.entries()) {
      if (rec.attestationKind === 'unverified-relayed') continue;
      if (rec.origin === origin) {
        entries.delete(key);
        deleted = true;
      }
    }
    if (deleted) {
      persistToStorage();
      notify();
    }
    return deleted;
  }

  /**
   * Immediately destroy all allowances bound to a relayed session (called on
   * disconnect, 1-tap Revoke, or duplicate-seq security violation).
   */
  function revokeRelayedSession(sessionId, dappPub = undefined) {
    const cleanSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!cleanSessionId) return false;
    const cleanDappPub =
      typeof dappPub === 'string' && dappPub.trim() ? dappPub.trim().toLowerCase() : null;
    let deleted = false;
    let deletedPersistent = false;
    for (const [key, rec] of entries.entries()) {
      if (rec.sessionId !== cleanSessionId) continue;
      if (cleanDappPub && rec.dappPub && rec.dappPub !== cleanDappPub) continue;
      entries.delete(key);
      deleted = true;
      if (rec.attestationKind !== 'unverified-relayed') {
        deletedPersistent = true;
      }
    }
    if (deletedPersistent) persistToStorage();
    if (deleted) notify();
    return deleted;
  }

  /**
   * Immediately destroy all relayed session allowances (called on wallet lock).
   */
  function revokeAllRelayedSessions() {
    let deleted = false;
    let deletedPersistent = false;
    for (const [key, rec] of entries.entries()) {
      if (rec.attestationKind === 'unverified-relayed' || rec.sessionId) {
        entries.delete(key);
        deleted = true;
        if (rec.attestationKind !== 'unverified-relayed') {
          deletedPersistent = true;
        }
      }
    }
    if (deletedPersistent) persistToStorage();
    if (deleted) notify();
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
    attestation = null,
    dappPub = undefined,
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
    const validAttestation = isOriginAttestation(attestation) ? attestation : null;
    const isUnverifiedRelayed = validAttestation?.kind === 'unverified-relayed';

    // Hard invariant (spec §6.2): unverified-relayed origins NEVER allow silent
    // payment or burn allowances, and NEVER consult per-origin browser-attested grants.
    if (isUnverifiedRelayed && (kind === 'payment' || kind === 'burn')) {
      return { allowed: false, reason: 'unverified_origin_kind_forbidden' };
    }

    let origin;
    let candidates;
    if (isUnverifiedRelayed) {
      const sessionId = validAttestation.sessionId;
      const cleanDappPub = typeof dappPub === 'string' ? dappPub.trim().toLowerCase() : '';
      if (!DAPP_PUB_HEX_RE.test(cleanDappPub)) {
        return { allowed: false, reason: 'invalid_relayed_session' };
      }
      origin = validAttestation.claimedOrigin || `relay:${sessionId.slice(0, 12)}`;
      const hadAnyForSession = [...entries.values()].some(
        (r) =>
          r.attestationKind === 'unverified-relayed' &&
          r.sessionId === sessionId &&
          r.dappPub === cleanDappPub,
      );
      if (!hadAnyForSession) {
        return { allowed: false, reason: 'no_allowance' };
      }
      candidates = findActiveRecordsForRelayedSession(sessionId, cleanDappPub, currentNow);
      if (candidates.length === 0) {
        return { allowed: false, reason: 'expired' };
      }
    } else {
      // 1. Exact verified origin match — collect all non-unverified records for this origin
      try {
        origin = normalizeOrigin(
          validAttestation?.kind === 'domain-attested' || validAttestation?.kind === 'browser-attested'
            ? validAttestation.origin
            : verifiedOrigin,
        );
      } catch {
        return { allowed: false, reason: 'invalid_origin' };
      }

      const hadAnyForOrigin = [...entries.values()].some(
        (r) => r.attestationKind !== 'unverified-relayed' && r.origin === origin,
      );
      if (!hadAnyForOrigin) {
        return { allowed: false, reason: 'no_allowance' };
      }

      // 2. Expiry check (prune expired records for this origin)
      candidates = findActiveRecordsForOrigin(origin, currentNow);
      if (candidates.length === 0) {
        return { allowed: false, reason: 'expired' };
      }
    }

    // Never silently share off-chain customer profile data
    if (hasRequestedCustomerInfo) {
      return { allowed: false, reason: 'customer_info_requested' };
    }

    // 7. No unexpected token outflow outside explicit XPI allowance
    if (hasTokenOutflow) {
      return { allowed: false, reason: 'token_outflow_not_allowed' };
    }

    // Validate spend amounts once
    if (
      typeof netOutflowAtoms !== 'bigint' ||
      netOutflowAtoms < 0n ||
      typeof maxFeeAtoms !== 'bigint' ||
      maxFeeAtoms < 0n
    ) {
      return { allowed: false, reason: 'invalid_spend_amount' };
    }
    const txSpendAtoms = netOutflowAtoms + maxFeeAtoms;

    // 4a. Contract call walletChecks invariant applies regardless of grant
    if (kind === 'contractCall' && walletChecksPassed !== true) {
      return { allowed: false, reason: 'wallet_checks_failed' };
    }

    // Evaluate each active allowance for this origin; pick the first that passes all invariants.
    // Track the most specific failure reason if none match.
    const REASON_PRIORITY = {
      velocity_cap_exceeded: 7,
      total_cap_exceeded: 6,
      per_tx_cap_exceeded: 5,
      method_not_allowed: 4,
      branch_root_not_allowed: 3,
      contract_root_not_allowed: 3,
      kind_not_allowed: 2,
      chain_mismatch: 1,
    };
    let bestFailure = null;
    let bestPriority = -1;
    const recordFailure = (res) => {
      const p = REASON_PRIORITY[res.reason] ?? 0;
      if (p > bestPriority) {
        bestPriority = p;
        bestFailure = res;
      }
    };

    let matchedRec = null;
    for (const rec of candidates) {
      if (rec.caip2 && caip2 && rec.caip2 !== caip2) {
        recordFailure({ allowed: false, reason: 'chain_mismatch' });
        continue;
      }
      if (!rec.allowedKinds.includes(kind)) {
        recordFailure({ allowed: false, reason: 'kind_not_allowed' });
        continue;
      }
      if (kind === 'contractCall') {
        const scope = evaluateContractCallScope(
          {
            allowedContractRoots: rec.allowedBranchRoots,
            allowedMethods: rec.allowedMethods,
            maxPerCallAtoms: rec.maxPerTxAtoms,
          },
          {
            contractRoots: branchRoots,
            methodName,
            spendAtoms: txSpendAtoms,
          },
        );
        if (!scope.allowed && scope.reason !== 'per_call_cap_exceeded') {
          recordFailure(scope);
          continue;
        }
      }
      if (txSpendAtoms > rec.maxPerTxAtoms) {
        recordFailure({ allowed: false, reason: 'per_tx_cap_exceeded' });
        continue;
      }
      if (rec.spentTotalAtoms + txSpendAtoms > rec.maxTotalAtoms) {
        recordFailure({ allowed: false, reason: 'total_cap_exceeded' });
        continue;
      }
      if (rec.maxTxPerMinute && Array.isArray(rec.recentTxTimestamps)) {
        const cutoff = currentNow - VELOCITY_WINDOW_MS;
        rec.recentTxTimestamps = rec.recentTxTimestamps.filter((ts) => ts > cutoff);
        if (rec.recentTxTimestamps.length >= rec.maxTxPerMinute) {
          recordFailure({ allowed: false, reason: 'velocity_cap_exceeded' });
          continue;
        }
      }
      matchedRec = rec;
      break;
    }

    if (!matchedRec) {
      return bestFailure ?? { allowed: false, reason: 'no_allowance' };
    }

    // Atomically deduct from the matched scoped record before broadcast
    matchedRec.spentTotalAtoms += txSpendAtoms;
    matchedRec.txCount += 1;
    let recordedTs = null;
    if (matchedRec.maxTxPerMinute && Array.isArray(matchedRec.recentTxTimestamps)) {
      recordedTs = currentNow;
      matchedRec.recentTxTimestamps.push(recordedTs);
    }
    if (matchedRec.attestationKind !== 'unverified-relayed') {
      persistToStorage();
    }
    notify();

    let refunded = false;
    const matchedKey = matchedRec.scopeKey;
    const refund = () => {
      if (refunded) return;
      refunded = true;
      const current = entries.get(matchedKey);
      if (current === matchedRec) {
        matchedRec.spentTotalAtoms =
          matchedRec.spentTotalAtoms >= txSpendAtoms
            ? matchedRec.spentTotalAtoms - txSpendAtoms
            : 0n;
        matchedRec.txCount = matchedRec.txCount > 0 ? matchedRec.txCount - 1 : 0;
        if (recordedTs !== null && Array.isArray(matchedRec.recentTxTimestamps)) {
          const idx = matchedRec.recentTxTimestamps.lastIndexOf(recordedTs);
          if (idx >= 0) matchedRec.recentTxTimestamps.splice(idx, 1);
        }
        if (matchedRec.attestationKind !== 'unverified-relayed') {
          persistToStorage();
        }
        notify();
      }
    };

    return {
      allowed: true,
      consumedAtoms: txSpendAtoms,
      refund,
      status: toStatus(origin, matchedRec, currentNow),
    };
  }

  /**
   * Single-writer mutex-protected async variant of `checkAndConsumeAllowance`.
   * Awaits `ready()`, acquires the FIFO spend mutex, runs the check/deduction,
   * flushes storage, and releases the mutex so concurrent burst requests on
   * mobile wake can NEVER race or overspend `maxTotalAtoms`.
   */
  function checkAndConsumeAllowanceAsync(params) {
    return withSpendMutex(async () => {
      await hydrated;
      const result = checkAndConsumeAllowance(params);
      if (result.allowed) {
        await pendingPersist;
      }
      return result;
    });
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
    for (const [scopeKey, rec] of entries.entries()) {
      if (rec.attestationKind === 'unverified-relayed') continue;
      if (currentNow < rec.expiresAt) {
        obj[scopeKey] = serializeRecord(rec);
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
    withSpendMutex,
    hydrateFromSerializedMap,
    exportSerializedMap,
    grantAllowance,
    checkAndConsumeAllowance,
    checkAndConsumeAllowanceAsync,
    revokeAllowance,
    revokeRelayedSession,
    revokeAllRelayedSessions,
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
