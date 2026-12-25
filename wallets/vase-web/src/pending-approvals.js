/**
 * Coordinates pending interactive wallet approval promises (sign-in, intent,
 * message/data-sig signing, relay pairing) so that wallet lock or wallet switch
 * immediately cancels every pending prompt and rejects its promise cleanly.
 */
export function createPendingApprovalController({ onSlotChange, onCancelAll } = {}) {
  const pending = new Map();

  function clearSlot(slot) {
    const entry = pending.get(slot);
    if (!entry) return null;
    pending.delete(slot);
    entry.cleanup?.();
    onSlotChange?.(slot, null);
    return entry;
  }

  function request(slot, payload, signal) {
    // Cancel any stale prompt already occupying this slot before replacing it.
    const previous = clearSlot(slot);
    previous?.resolve({ approved: false, reason: 'superseded' });

    if (signal?.aborted) {
      return Promise.resolve({ approved: false, reason: 'aborted' });
    }

    return new Promise((resolve) => {
      const finish = (decision) => {
        if (pending.get(slot)?.finish !== finish) return;
        pending.delete(slot);
        signal?.removeEventListener('abort', onAbort);
        onSlotChange?.(slot, null);
        resolve(decision);
      };
      const onAbort = () => finish({ approved: false, reason: 'aborted' });
      pending.set(slot, {
        payload,
        finish,
        resolve,
        cleanup: () => signal?.removeEventListener('abort', onAbort),
      });
      onSlotChange?.(slot, payload);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  function decide(slot, decision) {
    const entry = pending.get(slot);
    if (!entry) return false;
    entry.finish(decision);
    return true;
  }

  function cancelAll(reason = 'cancelled') {
    const entries = Array.from(pending.entries());
    pending.clear();
    for (const [slot, entry] of entries) {
      entry.cleanup?.();
      onSlotChange?.(slot, null);
      entry.resolve({ approved: false, reason });
    }
    onCancelAll?.(reason);
    return entries.length;
  }

  function hasPending(slot) {
    return slot ? pending.has(slot) : pending.size > 0;
  }

  return {
    request,
    decide,
    cancelAll,
    hasPending,
  };
}
