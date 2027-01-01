// Plain-English notices and helpers for open cross-chain swaps.
import { isSwapOpen } from './cross-chain-swap.js';
import { isV2Parcel } from './swap-parcel.js';
import { UNCONFIRMED_SWAP_POLICY } from './swap-policy.js';

/** The chains of a swap, sorted so swaps on independent pairs run in parallel. Returns '' for finished swaps. */
export function swapPair(swap) {
  if (!isSwapOpen(swap)) return '';
  if (isV2Parcel(swap)) {
    return [swap.ownChain, swap.theirChain].filter(Boolean).sort().join('|');
  }
  const pair = [swap.lockChain ?? swap.foreignChain, swap.counterparty?.chain ?? ''];
  return [...new Set(pair.filter(Boolean))].sort().join('|');
}

function formatUtc(unix) {
  return `${new Date(unix * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** Whether Vase needs to stay open right now (a signed claim is in flight, a refund is due, or a legacy responder swap is active). */
export function swapNeedsVaseNow(swaps, { now = Date.now } = {}) {
  const nowUnix = Math.floor(now() / 1000);
  for (const s of swaps) {
    if (!isSwapOpen(s)) continue;
    if (isV2Parcel(s)) {
      if (Array.isArray(s.claimTxs) && s.claimTxs.length > 0) return true;
      if (Number.isSafeInteger(s.ownRefundUnix) && nowUnix >= s.ownRefundUnix) return true;
      continue;
    }
    // Pre-update legacy swap (including legacy responder)
    const from = (s.role === 'responder' ? s.responderRefundUnix : s.initiatorRefundUnix) ?? s.locktime ?? 0;
    if (s.state === 'counterparty_claimed' || s.pendingClaimTxid || s.pendingRefundTxid || s.publicPreimageHex || from <= nowUnix) {
      return true;
    }
  }
  return false;
}

/**
 * Plain-English notice shown while coins are in an open cross-chain swap.
 * For new swaps (user starts): tells the user until when to open Vase again
 * (`TB - 6h`) so Vase can finish the swap automatically, and makes clear that
 * closing Vase too long means they get their own coins back after `TA`, not the swap.
 */
export function openSwapNotice(swaps, { locked = false, lockMinutes = 0, now = Date.now } = {}) {
  const open = swaps.filter(isSwapOpen);
  if (open.length === 0) return '';
  const nowUnix = Math.floor(now() / 1000);
  const needsNow = swapNeedsVaseNow(open, { now });

  const subject = open.length === 1 ? 'an open swap' : `${open.length} open swaps`;
  const v2Open = open.filter(isV2Parcel);
  const claiming = v2Open.some((s) => Array.isArray(s.claimTxs) && s.claimTxs.length > 0);
  const openBeforeList = v2Open
    .filter((s) => !(Array.isArray(s.claimTxs) && s.claimTxs.length > 0) && Number.isSafeInteger(s.theirRefundUnix))
    .map((s) => s.theirRefundUnix - UNCONFIRMED_SWAP_POLICY.secretRevealCutoffSeconds)
    .filter((t) => t > nowUnix);
  const refundDates = open
    .map((s) => (isV2Parcel(s) ? s.ownRefundUnix : (s.role === 'responder' ? s.responderRefundUnix : s.initiatorRefundUnix) ?? s.locktime))
    .filter((t) => Number.isSafeInteger(t) && t >= 500_000_000);

  const parts = [`You have ${subject}.`];
  if (claiming || needsNow) {
    parts.push('Vase is finishing it automatically.');
    parts.push(`${locked ? 'Unlock Vase now and keep' : 'Keep'} it open until this notice is gone.`);
    if (!locked && lockMinutes) {
      parts.push(`Vase locks itself after ${lockMinutes} minutes without activity, so keep it active until the transaction confirms.`);
    }
  } else if (openBeforeList.length > 0) {
    const earliest = Math.min(...openBeforeList);
    parts.push(`Open Vase again before ${formatUtc(earliest)} so it can finish the swap automatically.`);
    if (refundDates.length > 0) {
      parts.push(`If Vase stays closed past that time, you will get your own coins back after ${formatUtc(Math.min(...refundDates))} instead of the swap.`);
    } else {
      parts.push('If Vase stays closed too long, you will get your own coins back instead of the swap.');
    }
  } else {
    parts.push('Vase finishes open swaps automatically while it is open and unlocked.');
    if (refundDates.length > 0) {
      parts.push(`If a swap does not finish, your coins can be refunded after ${formatUtc(Math.min(...refundDates))}.`);
    }
  }
  return parts.join(' ');
}
