// Plain-English notices and helpers for open cross-chain swaps.
import { isSwapOpen } from './cross-chain-swap.js';
import {
  allTheirLocksDone,
  isPreUpdateSwap,
  isSecretHere,
  parcelTheirLocks,
} from './swap-parcel.js';
import { UNCONFIRMED_SWAP_POLICY } from './swap-policy.js';

/** The chains of an open v2 swap (including every counterparty lock), sorted so independent pairs run in parallel. */
export function swapPair(swap) {
  if (!isSwapOpen(swap)) return '';
  const chains = [swap.ownChain, swap.theirChain, ...parcelTheirLocks(swap).map((lock) => lock.chain)];
  return [...new Set(chains.filter(Boolean))].sort().join('|');
}

export function formatUtc(unix) {
  return `${new Date(unix * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** Until when Vase shows the secret of a swap, or null for a swap that only the site can finish. */
export const claimsUntil = (s) =>
  Number.isSafeInteger(s.theirRefundUnix) ? s.theirRefundUnix - UNCONFIRMED_SWAP_POLICY.secretRevealCutoffSeconds : null;

/** A claim of Vase is on its way, or a server got one and did not take it, while at least one counterparty lock is still open. */
const isClaiming = (s, nowUnix) => {
  if (allTheirLocksDone(s)) return false;
  if (s.secretShownAtMs) return true;
  if (!s.secretLeftAtMs) return false;
  const openRefunds = parcelTheirLocks(s)
    .filter((lock) => !lock.spentDeepAtMs && Number.isSafeInteger(lock.refundTimeUnix))
    .map((lock) => lock.refundTimeUnix);
  const latestRefund = openRefunds.length > 0 ? Math.max(...openRefunds) : (s.theirRefundUnix ?? 0);
  return nowUnix < latestRefund;
};

/** The payment whose coins the lock spends is on no chain and in no mempool any more, and without it there is no lock. */
const isLockCoinGone = (s, nowUnix) => Boolean(s.lockCoinGone?.isGone) && !isClaiming(s, nowUnix);

/** No server ever had the lock of this swap, or lost it, and Vase does not send it any more: there is nothing of the user in it. */
const neverLocked = (s, nowUnix) =>
  (!s.ownLockSeenAtMs || isLockCoinGone(s, nowUnix)) && nowUnix >= (claimsUntil(s) ?? s.ownRefundUnix);

/** The user has the coins of the other side, deep in the chain, and the other side did not take its own yet. */
const isPaid = (s, nowUnix) => Boolean(s.claimDeepAtMs && nowUnix < s.ownRefundUnix);

/** Whether Vase needs to stay open right now (a signed claim is in flight or a refund is due). */
export function swapNeedsVaseNow(swaps, { now = Date.now } = {}) {
  const nowUnix = Math.floor(now() / 1000);
  for (const s of swaps) {
    if (!isSwapOpen(s)) continue;
    if (isPaid(s, nowUnix)) continue;
    if (isClaiming(s, nowUnix)) return true;
    if (Number.isSafeInteger(s.ownRefundUnix) && nowUnix >= s.ownRefundUnix && !neverLocked(s, nowUnix)) return true;
  }
  return false;
}

/** What a user must know whose lock lost the payment it spends, as long as Vase still tries to send the lock. */
const goneNotice = (count) =>
  `The payment that should pay for ${count === 1 ? 'your swap' : `${count} of your swaps`} has disappeared from the network, for example because its sender replaced it, or Vase itself raised the fee of an earlier swap. Nothing of yours is locked in ${
    count === 1 ? 'it' : 'them'}, and nothing happens unless that payment comes back.`;

const paidNotice = (paid) =>
  `You have the coins of ${paid.length === 1 ? 'your swap' : `${paid.length} swaps`}. The other side has not taken yours yet, and until ${
    formatUtc(Math.min(...paid.map((s) => s.ownRefundUnix)))} there is nothing to do. If they are still there then, open Vase and it takes them back too.`;

const stayOpen = (locked, lockMinutes) =>
  `${locked ? 'Unlock Vase now and keep' : 'Keep'} it open until this notice is gone.${
    !locked && lockMinutes
      ? ` Vase locks itself after ${lockMinutes} minutes without activity, so keep it active until the transaction confirms.`
      : ''}`;

/** One plain line for swaps started in released Vase (2.8.11 and older): left stored, not finished, how to recover by hand. */
const preUpdateNotice = (count) =>
  `You have ${count === 1 ? 'a swap' : `${count} swaps`} started in an older version of Vase that Vase does not finish anymore. ${
    count === 1 ? 'Its details are' : 'Their details are'
  } still saved in this browser: to recover any coins in ${
    count === 1 ? 'it' : 'them'
  } by hand, export your Recovery Code and use an older Vase (2.8.11 or earlier) or claim or refund ${
    count === 1 ? 'it' : 'them'
  } on the swap site.`;

/**
 * Plain-English notice shown while coins are in an open cross-chain swap, plus
 * one plain line for any stored pre-update swap records from an older Vase.
 */
export function openSwapNotice(swaps, { locked = false, lockMinutes = 0, now = Date.now, storage = undefined } = {}) {
  const nowUnix = Math.floor(now() / 1000);
  const open = swaps.filter((s) => isSwapOpen(s) && !neverLocked(s, nowUnix));
  const gone = open.filter((s) => isLockCoinGone(s, nowUnix));
  const paid = open.filter((s) => !gone.includes(s) && isPaid(s, nowUnix));
  const active = open.filter((s) => !gone.includes(s) && !paid.includes(s));
  const preUpdate = swaps.filter(isPreUpdateSwap);
  return [
    gone.length > 0 ? goneNotice(gone.length) : '',
    paid.length > 0 ? paidNotice(paid) : '',
    parcelNotice(active, { locked, lockMinutes, now, nowUnix, storage }),
    preUpdate.length > 0 ? preUpdateNotice(preUpdate.length) : '',
  ].filter(Boolean).join(' ');
}

function parcelNotice(open, { locked, lockMinutes, now, nowUnix, storage }) {
  if (open.length === 0) return '';
  const waiting = open.filter((s) => !isClaiming(s, nowUnix));
  const inTime = waiting.filter((s) => !allTheirLocksDone(s) && (claimsUntil(s) ?? Infinity) > nowUnix);
  const until = (list) => {
    const times = list.map(claimsUntil).filter((t) => t !== null);
    return times.length > 0 ? ` before ${formatUtc(Math.min(...times))}` : '';
  };
  // The secret never leaves the device that started the swap, so no other device of the user can finish it.
  const elsewhere = inTime.filter((s) => !isSecretHere(s.hashLockHex, { storage }));
  const here = inTime.filter((s) => !elsewhere.includes(s));
  const byItself = here.filter((s) => s.theirTerms);
  const bySite = here.filter((s) => !s.theirTerms);
  const refundDates = open.map((s) => s.ownRefundUnix).filter((t) => Number.isSafeInteger(t));

  const parts = [`You have ${open.length === 1 ? 'an open swap' : `${open.length} open swaps`}.`];
  const other = elsewhere.length > 0
    ? `Open Vase${until(elsewhere)} on the device where you started the swap: only that device can finish it, and this one cannot.`
    : '';
  const goBack = bySite.length > 0
    ? `Go back to the site${until(bySite)} to finish the swap: it did not give Vase what it needs to do that by itself.`
    : '';
  if (swapNeedsVaseNow(open, { now })) {
    if (goBack) parts.push(goBack);
    if (other) parts.push(other);
    parts.push('Vase is finishing it automatically.', stayOpen(locked, lockMinutes));
  } else if (inTime.length > 0) {
    if (byItself.length > 0) parts.push(`Open Vase again${until(byItself)} so it can finish the swap automatically.`);
    if (goBack) parts.push(goBack);
    if (other) parts.push(other);
    parts.push(`${byItself.length > 0 ? 'If Vase stays closed past that time' : 'If you do not'}, you will get your own coins back after ${formatUtc(Math.min(...refundDates))} instead of the swap.`);
  } else {
    parts.push('It is too late to finish the swap safely, so you get your own coins back.');
    parts.push(`Open Vase after ${formatUtc(Math.min(...refundDates))} and it takes them back automatically.`);
  }
  return parts.join(' ');
}
