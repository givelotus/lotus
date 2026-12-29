// What Vase shows and checks while coins of the user are in an open cross-chain swap.

/** The two chains of a swap. Swaps of one pair are checked one after the other. */
export function swapPair(swap) {
  return [swap.lockChain ?? swap.foreignChain, swap.counterparty?.chain ?? ''].sort().join('|');
}

/**
 * What the user must know while their coins are in an open swap: Vase finishes it, but only while it
 * runs. Until our claim or refund is in a block the other side can still take both coins, so the
 * notice stays until then. Empty when no swap is open. `locked`: for the lock screen.
 */
export function openSwapNotice(swaps, { locked = false, now = Date.now } = {}) {
  const date = (unix) => `${new Date(unix * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  const open = swaps
    .filter((s) => /_locked$|^counterparty_claimed$/.test(s.state) && !s.counterpartyRefundTxid)
    .map((s) => {
      const isResponder = s.role === 'responder';
      const from = (isResponder ? s.responderRefundUnix : s.initiatorRefundUnix) ?? s.locktime ?? 0;
      const isNow = Boolean(s.pendingClaimTxid || s.pendingRefundTxid) || s.state === 'counterparty_claimed' || from * 1000 <= now();
      // From here on the other side can take back the coins that Vase claims for the user.
      const to = (isResponder ? s.initiatorRefundUnix : s.pendingClaimTxid && s.counterparty?.refundTimeUnix) || Infinity;
      return { from, to, isNow };
    })
    .sort((a, b) => Number(b.isNow) - Number(a.isNow) || (a.isNow ? a.to - b.to : a.from - b.from));
  if (open.length === 0) return '';
  const [{ from, to, isNow }] = open;
  const [subject, them] = open.length === 1 ? ['an open swap', 'it'] : [`${open.length} open swaps`, 'them'];
  return [
    `You have ${subject}. Vase finishes ${them} by itself, but only while it is open and unlocked here.`,
    isNow
      ? `${locked ? 'Unlock Vase now and keep' : 'Keep'} it open until this notice is gone.`
      : `Open and unlock it ${to === Infinity ? `after ${date(from)}` : `between ${date(from)} and ${date(to)}`}, and keep it open until this notice is gone.`,
    to === Infinity ? '' : `After ${date(to)} the other side can take back their coins, even if they already have yours.`,
  ].filter(Boolean).join(' ');
}
