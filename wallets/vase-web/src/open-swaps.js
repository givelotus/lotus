// Plain-English notices and helpers for open cross-chain swaps.
import { computeSwapDeadlines } from '@givelotus/browser-connect/wallet';
import { isSwapOpen } from './cross-chain-swap.js';
import { openLocks, theirLocks } from './swap-locks.js';
import { isSecretHere, isV2Parcel } from './swap-parcel.js';
import { UNCONFIRMED_SWAP_POLICY } from './swap-policy.js';

/** The chains of a swap, sorted so swaps on independent pairs run in parallel. Returns '' for finished swaps. */
export function swapPair(swap) {
  if (!isSwapOpen(swap)) return '';
  if (isV2Parcel(swap)) {
    return [swap.ownChain, swap.theirChain].filter(Boolean).sort().join('|');
  }
  const pair = [swap.lockChain ?? swap.foreignChain, ...theirLocks(swap).map(({ cp }) => cp.chain)];
  return [...new Set(pair.filter(Boolean))].sort().join('|');
}

export function formatUtc(unix) {
  return `${new Date(unix * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** Until when Vase shows the secret of a swap, or null for a swap that only the site can finish. */
export const claimsUntil = (s) =>
  Number.isSafeInteger(s.theirRefundUnix) ? s.theirRefundUnix - UNCONFIRMED_SWAP_POLICY.secretRevealCutoffSeconds : null;

/** The payment whose coins the lock spends is on no chain and in no mempool any more, and without it there is no lock. */
const isLockCoinGone = (s, nowUnix) => Boolean(s.lockCoinGone?.isGone) && !(isV2Parcel(s) ? isClaiming(s, nowUnix) : isLegacyClaiming(s));

/** The other side took every lock back that could pay the user. */
const isTakenBack = (s) => Boolean(s.counterpartyRefundTxid) && openLocks(s).length === 0;

/** The other side has the coins of the user and took its own back too: nothing is left to claim or to take back. */
const isLost = (s) => isTakenBack(s) && Boolean(s.counterpartyClaimTxid);

/** The other side has the coins of the user, and this Vase does not know the lock with the coins for the user. */
const isTaken = (s) =>
  !isV2Parcel(s) && Boolean(s.publicPreimageHex) && !s.counterparty && !s.moreLocks && s.state !== 'claimed' && !s.claimTxid;

/** No server ever had the lock of this swap, or lost it, and Vase does not send it any more: there is nothing of the user in it. */
const neverLocked = (s, nowUnix) => isV2Parcel(s)
  ? (!s.ownLockSeenAtMs || isLockCoinGone(s, nowUnix)) && nowUnix >= (claimsUntil(s) ?? s.ownRefundUnix)
  : isLockCoinGone(s, nowUnix) || isLost(s);

/** When the user of a swap from before the update can take their own coins back. */
const legacyRefundUnix = (s) => (s.role === 'responder' ? s.responderRefundUnix : s.initiatorRefundUnix) ?? s.locktime ?? 0;

const ownRefundUnix = (s) => (isV2Parcel(s) ? s.ownRefundUnix : legacyRefundUnix(s));

/** The secret of a swap from before the update is out, and the other side did not take its coins back: Vase claims. */
const isLegacyClaiming = (s) =>
  !isTakenBack(s) && !isTaken(s) && Boolean(s.state === 'counterparty_claimed' || s.pendingClaimTxid || s.claimMayBeOut || s.publicPreimageHex);

const legacyNeedsVaseNow = (s, nowUnix) => !isTaken(s) && (isLegacyClaiming(s) || Boolean(s.pendingRefundTxid) || legacyRefundUnix(s) <= nowUnix);

/** Until when the user can claim the other coins of a swap from before the update, or null when the site never said it. */
function legacyClaimCloses(s) {
  if (s.role === 'responder') return s.initiatorRefundUnix ?? null;
  try {
    return computeSwapDeadlines({
      initiatorChain: s.initiatorChain,
      responderChain: s.responderChain,
      initiatorRefundTimeUnix: s.initiatorRefundUnix,
      responderRefundTimeUnix: s.responderRefundUnix,
    }).initiatorClaim.closesAt;
  } catch {
    return s.responderRefundUnix ?? null;
  }
}

/** A claim of Vase is on its way, or a server got one and did not take it, and then Vase sends it until their refund time. */
const isClaiming = (s, nowUnix) => Boolean(s.secretShownAtMs || (s.secretLeftAtMs && nowUnix < s.theirRefundUnix));

/** The user has the coins of the other side, deep in the chain, and the other side did not take its own yet. */
const isPaid = (s, nowUnix) => Boolean(s.claimDeepAtMs && nowUnix < ownRefundUnix(s));

/** Whether Vase needs to stay open right now (a signed claim is in flight, a refund is due, or a legacy responder swap is active). */
export function swapNeedsVaseNow(swaps, { now = Date.now } = {}) {
  const nowUnix = Math.floor(now() / 1000);
  for (const s of swaps) {
    if (!isSwapOpen(s)) continue;
    if (isPaid(s, nowUnix)) continue;
    if (isV2Parcel(s)) {
      if (isClaiming(s, nowUnix)) return true;
      if (Number.isSafeInteger(s.ownRefundUnix) && nowUnix >= s.ownRefundUnix && !neverLocked(s, nowUnix)) return true;
      continue;
    }
    if (!neverLocked(s, nowUnix) && legacyNeedsVaseNow(s, nowUnix)) return true;
  }
  return false;
}

/** What a user must know whose lock lost the payment it spends, as long as Vase still tries to send the lock. */
const goneNotice = (count) =>
  `The payment that should pay for ${count === 1 ? 'your swap' : `${count} of your swaps`} has disappeared from the network, for example because its sender replaced it, or Vase itself raised the fee of an earlier swap. Nothing of yours is locked in ${
    count === 1 ? 'it' : 'them'}, and nothing happens unless that payment comes back.`;

/** Vase cannot finish these by itself. */
function takenNotice(taken, nowUnix) {
  const closes = taken.map(legacyClaimCloses);
  return `The other side has taken your coins in ${taken.length === 1 ? 'a swap' : `${taken.length} swaps`}, and this Vase does not know whether you got the other coins. Claim them on the site of the swap, ${
    closes.every((t) => t > nowUnix) ? `before ${formatUtc(Math.min(...closes))}` : 'as soon as you can: the other side may be able to take them back already'}.`;
}

const paidNotice = (paid) =>
  `You have the coins of ${paid.length === 1 ? 'your swap' : `${paid.length} swaps`}. The other side has not taken yours yet, and until ${
    formatUtc(Math.min(...paid.map(ownRefundUnix)))} there is nothing to do. If they are still there then, open Vase and it takes them back too.`;

const stayOpen = (locked, lockMinutes) =>
  `${locked ? 'Unlock Vase now and keep' : 'Keep'} it open until this notice is gone.${
    !locked && lockMinutes
      ? ` Vase locks itself after ${lockMinutes} minutes without activity, so keep it active until the transaction confirms.`
      : ''}`;

/**
 * What a user must know whose swap was open when Vase was updated. Who answered it must open Vase between both refund
 * times, or the other side can have both coins. Who started it claims on the site: Vase knows no lock to claim.
 */
function legacyNotice(swaps, { locked, lockMinutes, nowUnix }) {
  if (swaps.length === 0) return '';
  const needsNow = swaps.some((s) => legacyNeedsVaseNow(s, nowUnix));
  const bySite = swaps.filter((s) => s.role !== 'responder' && !s.counterparty && !isLegacyClaiming(s) && s.state !== 'claimed' && legacyRefundUnix(s) > nowUnix);
  const closes = bySite.map(legacyClaimCloses).filter((t) => t === null || t > nowUnix);
  const ends = swaps
    .filter((s) => !isTakenBack(s) && (s.role === 'responder' || isLegacyClaiming(s)))
    .flatMap((s) => [
      ...(s.role === 'responder' && !s.counterpartyRefundTxid ? [s.initiatorRefundUnix] : []),
      ...openLocks(s).filter(({ key }) => key !== 'primary' || s.role !== 'responder').map(({ cp }) => cp.refundTimeUnix),
    ])
    .filter((t) => Number.isSafeInteger(t));
  const inTime = ends.filter((t) => t > nowUnix);
  const end = ends.length > 0 ? Math.min(...(inTime.length > 0 ? inTime : ends)) : null;
  const from = formatUtc(Math.min(...swaps.map(legacyRefundUnix)));

  const parts = [`You have ${swaps.length === 1 ? 'an open swap' : `${swaps.length} open swaps`} from before the last update of Vase.`];
  if (closes.length > 0) {
    parts.push(`To get the other coins, claim them on the site where you started the swap, ${closes.includes(null)
      ? 'as soon as you can: the site did not tell Vase until when, and the other side can take its coins back before you get yours back'
      : `before ${formatUtc(Math.min(...closes))}`}. Vase does not do that for you.`);
  }
  if (needsNow) {
    parts.push('Vase is finishing it automatically.', stayOpen(locked, lockMinutes));
  } else {
    parts.push(`Open and unlock Vase ${end ? `between ${from} and ${formatUtc(end)}` : `after ${from}`}, and keep it open until this notice is gone: ${
      end ? 'it finishes the swap only while it is open' : 'if the swap did not finish, it takes your own coins back'}.`);
  }
  if (end) parts.push(`After ${formatUtc(end)} the other side can take back its coins, even if it already has yours.`);
  return parts.join(' ');
}

/**
 * Plain-English notice shown while coins are in an open cross-chain swap.
 * For new swaps (user starts): tells the user until when to open Vase again
 * (`TB - 6h`) so Vase can finish the swap automatically, and makes clear that
 * closing Vase too long means they get their own coins back after `TA`, not the swap.
 */
export function openSwapNotice(swaps, { locked = false, lockMinutes = 0, now = Date.now, storage = undefined } = {}) {
  const nowUnix = Math.floor(now() / 1000);
  const open = swaps.filter((s) => isSwapOpen(s) && !neverLocked(s, nowUnix));
  const gone = open.filter((s) => isLockCoinGone(s, nowUnix));
  const paid = open.filter((s) => !gone.includes(s) && isPaid(s, nowUnix));
  const taken = open.filter(isTaken);
  const parcels = open.filter((s) => isV2Parcel(s) && !gone.includes(s) && !paid.includes(s));
  return [
    taken.length > 0 ? takenNotice(taken, nowUnix) : '',
    gone.length > 0 ? goneNotice(gone.length) : '',
    paid.length > 0 ? paidNotice(paid) : '',
    parcelNotice(parcels, { locked, lockMinutes, now, nowUnix, storage }),
    legacyNotice(open.filter((s) => !isV2Parcel(s) && !isTaken(s) && !paid.includes(s)), { locked, lockMinutes, nowUnix }),
  ].filter(Boolean).join(' ');
}

function parcelNotice(open, { locked, lockMinutes, now, nowUnix, storage }) {
  if (open.length === 0) return '';
  const waiting = open.filter((s) => !isClaiming(s, nowUnix));
  const inTime = waiting.filter((s) => (claimsUntil(s) ?? Infinity) > nowUnix);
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
