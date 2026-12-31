// The locks of the other side in the record of a cross-chain swap, and how far the claim of each one is.

const lockKey = ({ chain, txid, vout }) => `${chain}:${String(txid).toLowerCase()}:${vout ?? 0}`;
/** A page can leave out the txid. Then the terms say which lock it is. */
export const isSameLock = (a, b) => (a.txid && b.txid
  ? lockKey(a) === lockKey(b)
  : ['chain', 'amountAtoms', 'refundTimeUnix', 'senderPubkeyHex', 'recipientPubkeyHex'].every((k) => String(a[k]) === String(b[k])));
/** Whether Vase knows the lock of the user. After lost browser data it can know only that of the other side. */
export const hasOwnLock = (swap) => Boolean(swap.lockTxid || swap.lockId || swap.lotusHtlcRoot || swap.htlcAddress);
const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * Every lock of the other side with coins for the user. `counterparty` is the first one that Vase knew, and
 * `moreLocks` has the others that the user claimed with the same secret: a payment in parts, or a second lock
 * that a page names. Each comes back as the swap with that lock as its `counterparty` and with the progress of
 * its own claim, so no lock ever makes Vase forget another one.
 */
export function swapClaims(swap) {
  const more = isObject(swap.moreLocks) ? Object.entries(swap.moreLocks).filter(([, lock]) => isObject(lock)) : [];
  return [
    ...(isObject(swap.counterparty) ? [swap] : []),
    ...more.map(([moreLock, { claimTxid = null, pendingClaimTxid = null, counterpartyRefundTxid = null, ...counterparty }]) => ({
      ...swap, moreLock, counterparty, claimTxid, pendingClaimTxid, counterpartyRefundTxid,
    })),
  ];
}

/**
 * The user has the other coins, and Vase did not see yet that our own lock is gone: nobody took it, a claim or refund
 * waits for a block, or its server is down. Vase takes the coins back at the refund time, so the user must open it then.
 */
export const isOwnLockOpen = (swap) => swap.state === 'claimed' && swap.ownLockLeft === true;

/** Nothing is left to do for this lock: our claim is in a block, or the other side took it back. */
export const isClaimOver = (claim) => Boolean(claim.counterpartyRefundTxid || (claim.claimTxid && !claim.pendingClaimTxid));

/** `claimed` means that every lock is done. Until then the swap stays open. */
export function withOpenClaims(record) {
  const more = swapClaims(record).filter((claim) => claim.moreLock);
  if (record.state !== 'claimed' || more.every(isClaimOver)) return record;
  return { ...record, state: record.role === 'initiator' ? 'initiator_locked' : 'counterparty_claimed' };
}

/**
 * `record` with what only `other`, a copy of the same swap, knows: locks of the other side, that the secret is
 * public, and that our claim may have shown it. None of that is ever undone, whichever copy is newer.
 */
export function withLocksOf(record, other) {
  let result = record;
  if (other.publicPreimageHex && !record.publicPreimageHex) result = { ...result, publicPreimageHex: other.publicPreimageHex };
  if (other.claimMayBeOut && !record.claimMayBeOut) result = { ...result, claimMayBeOut: true };
  for (const claim of swapClaims(other)) {
    const { counterparty, claimTxid = null, pendingClaimTxid = null, counterpartyRefundTxid = null } = claim;
    if (!counterparty.txid) continue;
    const progress = { claimTxid, pendingClaimTxid, counterpartyRefundTxid };
    if (!isObject(result.counterparty)) {
      const isOpen = result.state !== 'claimed' && result.state !== 'refunded';
      result = { ...result, counterparty, ...(isOpen ? progress : {}) };
    } else if (!swapClaims(result).some((known) => isSameLock(known.counterparty, counterparty))) {
      result = { ...result, moreLocks: { ...result.moreLocks, [lockKey(counterparty)]: { ...counterparty, ...progress } } };
    }
  }
  return result === record ? record : withOpenClaims(result);
}
