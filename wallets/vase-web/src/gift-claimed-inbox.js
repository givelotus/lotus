import { PAYREQ_KIND_GIFT_CLAIMED } from './rapture-cbor.js';

export const DEFAULT_GIFT_CLAIMED_TITLE = 'Claim link claimed';

function positiveAtoms(value) {
  try {
    const atoms = BigInt(value);
    return atoms > 0n ? atoms : null;
  } catch {
    return null;
  }
}

/** Inbox rows only show an amount when there is one (a claim notice carries no amount of its own). */
export function hasInboxAmount(item) {
  try {
    return BigInt(item?.amountSats) > 0n;
  } catch {
    return false;
  }
}

/**
 * Fill in what a gift-claimed Inbox notice cannot carry itself: the claimed amount (from the
 * matching pending payment link, else the funding transaction in history) and a title naming
 * the recipient. Mutates `item` and returns the matched pending link and recipient label.
 */
export function enrichGiftClaimedInboxItem(item, { pending = [], history = [] } = {}) {
  if (item?.kind !== PAYREQ_KIND_GIFT_CLAIMED) return { match: null, label: '' };
  const match = pending.find(
    (g) => (item.fundingTxid && g.txid === item.fundingTxid) || g.txid === item.claimTxid,
  ) ?? null;
  const fromPending = match?.giftAtoms ? positiveAtoms(match.giftAtoms) : null;
  if (match?.giftAtoms) {
    if (fromPending !== null) item.amountSats = fromPending;
  } else if (item.fundingTxid && Array.isArray(history)) {
    const fundingTx = history.find((tx) => tx?.txid === item.fundingTxid);
    const fromHistory = fundingTx?.amountAtoms ? positiveAtoms(fundingTx.amountAtoms) : null;
    if (fromHistory !== null) item.amountSats = fromHistory;
  }
  const label = item.recipientName || match?.recipientLabel || '';
  if (label && (!item.title || item.title === DEFAULT_GIFT_CLAIMED_TITLE)) {
    item.title = `${label} claimed your link`;
  }
  return { match, label };
}
