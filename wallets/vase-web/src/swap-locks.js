// The locks of the other side in the record of a swap from before the update. `counterparty` is the first one that Vase
// knew. `moreLocks` has the others for the same secret: a payment in parts, or a second lock that a site names. No lock
// ever makes Vase forget another one: the other side takes back every lock that Vase does not claim.

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const TERMS = ['chain', 'amountAtoms', 'refundTimeUnix', 'senderPubkeyHex', 'recipientPubkeyHex'];
const termsOf = (lock) => TERMS.map((term) => String(lock[term]).toLowerCase()).join(':');
const coinOf = ({ chain, txid, vout, lockId }) => {
  const [id, n] = txid ? [txid, vout] : String(lockId ?? '').split(':');
  return id ? `${chain}:${id.toLowerCase()}:${Number(n ?? 0)}` : null;
};

/** A site can leave out which coin it is. Then the terms say which lock it is. */
export function isSameLock(a, b) {
  const [one, two] = [coinOf(a), coinOf(b)];
  return one && two ? one === two : termsOf(a) === termsOf(b);
}

/** Every lock of the other side once, as `{ key, cp }`. The key names its claim: 'primary' is `counterparty`. */
export function theirLocks(swap) {
  const locks = [];
  for (const [key, cp] of [['primary', swap.counterparty], ...Object.entries(swap.moreLocks ?? {})]) {
    if (isObject(cp) && !locks.some((known) => isSameLock(known.cp, cp))) locks.push({ key, cp });
  }
  return locks;
}

/** `swap` with `lock` too, and the key of that lock. */
export function withLock(swap, lock) {
  const facts = Object.fromEntries(Object.entries(lock).filter(([, value]) => value !== undefined && value !== null));
  const known = theirLocks(swap).find(({ cp }) => isSameLock(cp, facts))?.key;
  const key = known ?? (isObject(swap.counterparty) ? coinOf(facts) ?? termsOf(facts) : 'primary');
  if (key === 'primary') return { key, swap: { ...swap, counterparty: { ...swap.counterparty, ...facts } } };
  return { key, swap: { ...swap, moreLocks: { ...swap.moreLocks, [key]: { ...swap.moreLocks?.[key], ...facts } } } };
}

/** The locks that the other side did not take back. */
export const openLocks = (swap) =>
  theirLocks(swap).filter(({ key, cp }) => !(key === 'primary' ? swap : cp).counterpartyRefundTxid);

/** A server took a claim of the user, of any lock: the secret is out. */
export const isClaimOut = (swap) =>
  [swap, ...Object.values(swap.moreLocks ?? {})].some((claim) => Boolean(claim?.pendingClaimTxid || claim?.claimTxid));

/** The states of a record that has, or had, a lock. */
const STATES_WITH_COINS = /_locked$|^(counterparty_)?claimed$|^refunded$/;
const hasCoins = (swap) => Boolean((swap.lockTxid || swap.lockId) && STATES_WITH_COINS.test(swap.state));

/**
 * Two copies of one swap, for example of two devices. Each can know a lock of the other side, or that the secret may be
 * out, that the other one does not know, whichever is newer. Nothing of that is ever undone.
 */
export function mergeLegacyPair(local, incoming) {
  const isNewer = Number(incoming.updatedAtMs ?? 0) >= Number(local.updatedAtMs ?? 0);
  const [newer, older] = isNewer ? [incoming, local] : [local, incoming];
  // The first lock of this device stays the first one: the fee of its claim goes up under that name.
  const [first, second] = isObject(local.counterparty) ? [local, incoming] : [incoming, local];
  // A copy from before the lock never makes Vase forget the lock, whatever clock it was made with.
  const isFromBefore = isNewer ? !STATES_WITH_COINS.test(newer.state) : newer.state === 'created';
  let next = {
    ...local, // the order of the fields, by which a copy without news is known
    ...older,
    ...newer,
    counterparty: first.counterparty,
    moreLocks: first.moreLocks,
    lockTxid: newer.lockTxid ?? older.lockTxid,
    state: hasCoins(older) && isFromBefore ? older.state : newer.state,
    createdAtMs: local.createdAtMs ?? (Number(incoming.createdAtMs) || Date.now()),
    updatedAtMs: Number(newer.updatedAtMs) || Date.now(),
  };
  for (const fact of ['claimMayBeOut', 'publicPreimageHex', 'claimTxid', 'pendingClaimTxid']) next[fact] = newer[fact] || older[fact];
  if (isObject(second.counterparty) && !isSameLock(first.counterparty, second.counterparty)) {
    // How far the claim is belongs to the lock. The chain says it again for each one.
    next.counterpartyRefundTxid = first.counterpartyRefundTxid;
    if (next.state === 'claimed') next.state = first.state;
  }
  for (const { cp } of theirLocks(second)) next = withLock(next, cp).swap;
  // A copy that does not know every lock says too early that all is done.
  const knowsAll = (copy) => theirLocks(next).every(({ cp }) => theirLocks(copy).some((known) => isSameLock(known.cp, cp)));
  for (const end of ['legacySettledDeep', 'claimDeepAtMs']) next[end] = [newer, older].find((copy) => copy[end] && knowsAll(copy))?.[end];
  return next;
}
