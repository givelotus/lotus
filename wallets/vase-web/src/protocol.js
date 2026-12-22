import { preparePayment, profile } from './profile.js';
import { regtestProfile } from './connect-check.js';
import { normalizeProfileEntry, resolveRequestedNetwork } from './network-routing.js';

export const protocol = 'browser-connect/1';
export const origin = 'http://127.0.0.1:4180';
export const merchantUrl = `${origin}/merchant.html`;
export const caip2 = regtestProfile.caip2;
export const chainId = regtestProfile.signing_chain_id_hex;
export const method = 'wallet_fulfillIntent';
export const intentKind = 'vase-regtest-fixture-payment';
export const lifetimeMs = 90_000;

export function supportedHandshake(message, availableProfiles = [regtestProfile]) {
  if (!Array.isArray(message?.requestedChains) || message.requestedChains.length === 0) {
    return false;
  }
  const list = Array.isArray(availableProfiles) ? availableProfiles : Object.values(availableProfiles ?? {});
  const allowedCaip2 = new Set(
    list
      .map((entry) => normalizeProfileEntry(entry)?.caip2)
      .filter(Boolean),
  );
  if (allowedCaip2.size === 0) return false;
  return message.requestedChains.every((chain) => typeof chain === 'string' && allowedCaip2.has(chain));
}

export function resolveProtocolNetwork(request, availableProfiles = [regtestProfile]) {
  if (!request?.caip2 || typeof request.caip2 !== 'string') {
    throw new Error('Unsupported network.');
  }
  try {
    const resolved = resolveRequestedNetwork(request, availableProfiles);
    if (!resolved) throw new Error('Unsupported network.');
    if (request.intent?.chainId !== undefined && resolved.chainId !== String(request.intent.chainId).toLowerCase()) {
      throw new Error('Unsupported network.');
    }
    return resolved;
  } catch {
    throw new Error('Unsupported network.');
  }
}

export function validateRequest(request, { profiles = [regtestProfile] } = {}) {
  if (request?.protocol !== protocol || typeof request.id !== 'string'
      || !/^[A-Za-z0-9_-]{1,80}$/.test(request.id)) {
    throw new Error('Invalid request envelope.');
  }
  if (request.method !== method) throw new Error('Unsupported method.');
  const resolved = resolveProtocolNetwork(request, profiles);
  if (!request.intent?.chainId || resolved.chainId !== String(request.intent.chainId).toLowerCase()) {
    throw new Error('Unsupported network.');
  }
  if (request.broadcast !== false || request.intent.kind !== intentKind
      || request.intent.profile !== profile.profile) {
    throw new Error('Only the pinned fixture payment with broadcast disabled is supported.');
  }
  return preparePayment(request.intent.recipient, request.intent.amount);
}
