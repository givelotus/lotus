// Lightweight event bus connecting local Vase state stores (contacts, notes,
// pending payment links) to the encrypted Lotus Account StateCiphertext sync loop.
// Kept dependency-free to avoid circular imports with device-pairing.js.

export const WALLET_STATE_DIRTY_EVENT = 'vase:state-dirty';
export const WALLET_STATE_SYNCED_EVENT = 'vase:state-synced';

let applyingRemoteDepth = 0;

export function isApplyingRemoteState() {
  return applyingRemoteDepth > 0;
}

export async function runWithRemoteStateApply(fn) {
  applyingRemoteDepth += 1;
  try {
    return await fn();
  } finally {
    applyingRemoteDepth = Math.max(0, applyingRemoteDepth - 1);
  }
}

export function notifyWalletStateDirty() {
  if (applyingRemoteDepth > 0) return;
  try {
    globalThis.window?.dispatchEvent?.(new CustomEvent(WALLET_STATE_DIRTY_EVENT));
  } catch {
    // Non-browser test environments without CustomEvent/window ignore UI notifications.
  }
}

export function notifyWalletStateSynced() {
  try {
    globalThis.window?.dispatchEvent?.(new CustomEvent(WALLET_STATE_SYNCED_EVENT));
  } catch {
    // Non-browser test environments ignore UI notifications.
  }
}
