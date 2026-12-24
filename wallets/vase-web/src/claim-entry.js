import { clearPendingClaimFragment } from './gift-claim.js';

export const CLAIM_UNLOCK_NOTICE = 'Unlock your wallet below — your Lotus Payment Link will open automatically right after.';
export const CLAIM_CREATE_NOTICE = 'Create or sign in to a wallet below — your Lotus Payment Link will open automatically right after.';

/** "Create Wallet & Claim" never opens a vault itself: it points the user at the normal create/unlock form. */
export function claimWalletNotice(vaultState) {
  return vaultState === 'create' ? CLAIM_CREATE_NOTICE : CLAIM_UNLOCK_NOTICE;
}

/** Drop the /claim path (or #claim fragment) so a reload does not reopen a consumed claim link. */
export function clearClaimEntryUrl(win = typeof window === 'undefined' ? undefined : window) {
  clearPendingClaimFragment(win?.sessionStorage);
  if (!win?.location || !win.history) return false;
  const { pathname = '', hash = '' } = win.location;
  if (!pathname.startsWith('/claim') && !pathname.startsWith('/c/') && !hash.startsWith('#claim')) return false;
  win.history.replaceState(null, '', '/');
  return true;
}
