// What Vase shows and checks while coins of the user are in an open cross-chain swap.
import { computeSwapDeadlines } from '@givelotus/browser-connect/wallet';
import { hasOwnLock, isClaimOver, isOwnLockOpen, swapClaims } from './swap-locks.js';

/** The chains of a swap, nearly always two. Swaps of one pair are checked one after the other. */
export function swapPair(swap) {
  const pair = [swap.lockChain ?? swap.foreignChain, swap.counterparty?.chain ?? ''];
  const more = swapClaims(swap).map((claim) => claim.counterparty.chain).filter((chain) => !pair.includes(chain));
  return [...pair, ...new Set(more)].sort().join('|');
}

/**
 * Until when the claim of the user who started the swap is taken: earlier than the refund of the other side.
 * Infinity when the site did not say when that is. Our own refund time is no answer: it is hours or days too late.
 */
function claimCloses(swap) {
  try {
    return computeSwapDeadlines({
      initiatorChain: swap.initiatorChain,
      responderChain: swap.responderChain,
      initiatorRefundTimeUnix: swap.initiatorRefundUnix,
      responderRefundTimeUnix: swap.responderRefundUnix,
    }).initiatorClaim.closesAt;
  } catch {
    return swap.responderRefundUnix ?? Infinity; // a record of an older Vase without the two chains
  }
}

/** The other side has the coins of the user, and this Vase does not know the lock with the coins for the user. */
const isTaken = (s) => s.state === 'initiator_locked' && Boolean(s.counterpartyClaimTxid) && !s.counterparty;

/**
 * The other side took their own coins back and has those of the user too: nothing is left to claim or refund. When
 * Vase does not know the lock of the user, it can do nothing either, and says so (see `claimTheirLock`).
 */
const isLost = (s) => Boolean(s.counterpartyRefundTxid) && swapClaims(s).every(isClaimOver) && (s.role === 'responder' ? s.state === 'counterparty_claimed' : Boolean(s.counterpartyClaimTxid) || !(hasOwnLock(s) || s.initiatorRefundUnix || s.locktime));

/** The swaps in which coins of the user wait for Vase, the most urgent one first. */
function waitingSwaps(swaps, now) {
  return swaps
    .filter((s) => isOwnLockOpen(s) || (/_locked$|^counterparty_claimed$/.test(s.state) && !isTaken(s) && !isLost(s)))
    .map((s) => {
      const isResponder = s.role === 'responder';
      const from = (isResponder ? s.responderRefundUnix : s.initiatorRefundUnix) ?? s.locktime ?? 0;
      // Our claim can be out, and nobody took their coins back: Vase has to see it into a block.
      const known = swapClaims(s);
      const claims = (known.length > 0 ? known : [s]).filter((claim) => !isClaimOver(claim));
      const isClaiming = claims.some((claim) => claim.pendingClaimTxid || s.claimMayBeOut);
      const isNow = isClaiming || Boolean(s.pendingRefundTxid) || (isResponder && Boolean(s.publicPreimageHex) && claims.length > 0) || s.state === 'counterparty_claimed' || from * 1000 <= now();
      // From here on the other side can take back the coins that Vase claims for the user.
      const ends = isResponder
        ? [claims.length > 0 && s.initiatorRefundUnix, ...claims.filter((claim) => claim.moreLock).map((claim) => claim.counterparty.refundTimeUnix)]
        : isClaiming ? claims.map((claim) => claim.counterparty?.refundTimeUnix) : [];
      const to = Math.min(...ends.map((end) => end || Infinity), Infinity);
      // The user who started the swap claims on the site. Vase does not know the lock of the other side before that.
      const claimBefore = !isResponder && !isNow && !s.counterparty && s.state !== 'claimed' ? claimCloses(s) : 0;
      return { from, to, isNow, claimBefore: claimBefore * 1000 > now() ? claimBefore : 0 };
    })
    .sort((a, b) => Number(b.isNow) - Number(a.isNow) || (a.isNow ? a.to - b.to : a.from - b.from));
}

/** Vase must not be closed now: a claim or refund of the user is due, or not in a block yet. */
export function swapNeedsVaseNow(swaps, { now = Date.now } = {}) {
  return waitingSwaps(swaps, now)[0]?.isNow === true;
}

/**
 * What the user must know while their coins are in an open swap: Vase finishes it, but only while it
 * runs. Until our claim or refund is in a block the other side can still take both coins, so the
 * notice stays until then. Empty when no swap is open. `locked`: for the lock screen. `lockMinutes`:
 * Vase locks itself after so many minutes without a touch, and then it does nothing.
 */
export function openSwapNotice(swaps, { locked = false, lockMinutes = 0, now = Date.now } = {}) {
  const date = (unix) => `${new Date(unix * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  const taken = swaps.filter(isTaken);
  if (taken.length > 0) {
    // Vase cannot finish these by itself. Its notice for the other swaps comes after this one.
    const times = taken.map(claimCloses);
    const isInTime = times.every((time) => Number.isFinite(time) && time * 1000 > now());
    return [
      `The other side has taken your coins in ${taken.length === 1 ? 'a swap' : `${taken.length} swaps`}, and this Vase does not know whether you got the other coins.`,
      `Claim them on the site where you started the swap, ${isInTime ? `before ${date(Math.min(...times))}` : 'as soon as you can: the other side may be able to take them back already'}.`,
      openSwapNotice(swaps.filter((s) => !isTaken(s)), { locked, lockMinutes, now }),
    ].filter(Boolean).join(' ');
  }
  const open = waitingSwaps(swaps, now);
  if (open.length === 0) return '';
  const [{ from, isNow, claimBefore }] = open;
  // One time for all of them: it ends with the first swap whose other coins can be taken back.
  const ends = open.map((s) => s.to).filter((end) => end * 1000 > now());
  const to = ends.length > 0 ? Math.min(...ends) : open[0].to;
  const [subject, them] = open.length === 1 ? ['an open swap', 'it'] : [`${open.length} open swaps`, 'them'];
  const toClaim = open.map((s) => s.claimBefore).filter(Boolean);
  const claimWhen = toClaim.includes(Infinity)
    ? 'as soon as you can: the site did not tell Vase until when, and the other side can take their coins back before Vase can give you yours'
    : `before ${toClaim.length > 0 ? date(Math.min(...toClaim)) : ''}`;
  return [
    `You have ${subject}.`,
    toClaim.length === 0 ? '' : `To get the other coins, claim them on the site where you started the swap, ${claimWhen}. Vase does not do that for you.`,
    claimBefore
      ? 'If the swap does not finish, Vase gives your coins back, but only while it is open and unlocked here.'
      : `Vase finishes ${them} by itself, but only while it is open and unlocked here.`,
    isNow
      ? `${locked ? 'Unlock Vase now and keep' : 'Keep'} it open until this notice is gone.`
      : `Open and unlock it ${to === Infinity ? `after ${date(from)}` : `between ${date(from)} and ${date(to)}`}, and keep it open until this notice is gone.`,
    isNow && !locked && lockMinutes ? `It locks itself after ${lockMinutes} minutes without a touch and then does nothing, so touch it from time to time.` : '',
    to === Infinity ? '' : `After ${date(to)} the other side can take back their coins, even if they already have yours.`,
  ].filter(Boolean).join(' ');
}
