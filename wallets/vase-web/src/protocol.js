import { preparePayment, profile } from './profile.js';
import { regtestProfile } from './connect-check.js';

export const protocol = 'browser-connect/1';
export const origin = 'http://127.0.0.1:4180';
export const merchantUrl = `${origin}/merchant.html`;
export const caip2 = regtestProfile.caip2;
export const chainId = regtestProfile.signing_chain_id_hex;
export const method = 'wallet_fulfillIntent';
export const intentKind = 'vase-regtest-fixture-payment';
export const lifetimeMs = 90_000;

export function supportedHandshake(message) {
  return Array.isArray(message?.requestedChains)
    && message.requestedChains.length === 1 && message.requestedChains[0] === caip2;
}

export function validateRequest(request) {
  if (request?.protocol !== protocol || typeof request.id !== 'string'
      || !/^[A-Za-z0-9_-]{1,80}$/.test(request.id)) {
    throw new Error('Invalid request envelope.');
  }
  if (request.method !== method) throw new Error('Unsupported method.');
  if (request.caip2 !== caip2 || request.intent?.chainId !== chainId) {
    throw new Error('Unsupported network.');
  }
  if (request.broadcast !== false || request.intent.kind !== intentKind
      || request.intent.profile !== profile.profile) {
    throw new Error('Only the pinned fixture payment with broadcast disabled is supported.');
  }
  return preparePayment(request.intent.recipient, request.intent.amount);
}
