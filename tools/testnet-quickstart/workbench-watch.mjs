const paymentStatuses = new Set(['unconfirmed', 'frozen', 'confirmed']);

function withStatus(details, txStatus) {
  return {
    ...details,
    txStatus,
    ...('inMempool' in details ? { inMempool: txStatus !== 'confirmed' } : {}),
  };
}

export function watchTransaction(txid, detailPath, initialDetails, render, {
  connect = path => new EventSource(path),
  fetchDetail = fetch,
} = {}) {
  const events = connect(`/api/v1/workbench/transactions/${txid}/events`);
  let details = initialDetails;
  let revision = 0;
  let reload;
  let closed = false;

  events.addEventListener('status', ({ data }) => {
    if (closed) return;
    let txStatus;
    try {
      ({ txStatus } = JSON.parse(data));
    } catch {
      return;
    }
    if (!paymentStatuses.has(txStatus)) return;
    revision += 1;
    details = withStatus(details, txStatus);
    render(details);
  });

  events.addEventListener('reload', async () => {
    if (closed) return;
    reload?.abort();
    const request = new AbortController();
    reload = request;
    const before = revision;
    try {
      const response = await fetchDetail(detailPath, { signal: request.signal });
      const loaded = await response.json();
      if (closed || reload !== request) return;
      // A status event can reach the browser while the HTTP read is underway.
      details = revision === before ? loaded : withStatus(loaded, details.txStatus);
      render(details);
    } catch {
      // Keep the last observation until the next reload succeeds.
    }
  });

  return () => {
    closed = true;
    reload?.abort();
    events.close();
  };
}
