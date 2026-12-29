// Internal read API shared by the browser app and its extension. Copy only display fields.
export function readActivity(records) {
  return records.map(({
    txid, direction, value, valueKind, state, txStatus, fee, recipient, height, recordedAt, timestamp, maturing, purpose,
  }) => ({
    txid, direction, value, valueKind, state, txStatus, fee, recipient, height, recordedAt, timestamp, maturing, purpose,
  })).sort(newestFirst);
}

/** Pending payments first, then the newest block. */
export function newestFirst(a, b) {
  if (a.state !== b.state) {
    if (a.state === 'pending') return -1;
    if (b.state === 'pending') return 1;
  }
  return (b.height ?? 0) - (a.height ?? 0)
    || (b.timestamp ?? 0) - (a.timestamp ?? 0)
    || (b.recordedAt ?? 0) - (a.recordedAt ?? 0);
}

export function withActivityStatus(record, txStatus) {
  if (!txStatus) return record;
  const state = txStatus === 'confirmed' ? 'confirmed' : 'pending';
  if (record.state === state && record.txStatus === txStatus) return record;
  return { ...record, state, txStatus };
}

/** Track events that arrive while an HTTP response is still being read. */
export function trackActivityStatus() {
  const reads = new Set();
  return {
    record(txid, status) {
      for (const updates of reads) updates.set(txid, status);
    },
    async read(load) {
      const updates = new Map();
      reads.add(updates);
      try {
        return await load(updates);
      } finally {
        reads.delete(updates);
      }
    },
  };
}
