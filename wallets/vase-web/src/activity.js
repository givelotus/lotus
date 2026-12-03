// Internal read API shared by the browser app and its extension. Copy only display fields.
export function readActivity(records) {
  return records.map(({ txid, direction, value, valueKind, state, fee, recipient, height, recordedAt }) => ({
    txid, direction, value, valueKind, state, fee, recipient, height, recordedAt,
  })).sort((a, b) => {
    if (a.state !== b.state) {
      if (a.state === 'pending') return -1;
      if (b.state === 'pending') return 1;
    }
    return (b.height ?? 0) - (a.height ?? 0) || (b.recordedAt ?? 0) - (a.recordedAt ?? 0);
  });
}
