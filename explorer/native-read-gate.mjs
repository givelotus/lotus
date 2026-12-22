// The qualified native index admits a single pinned detail read at a time.
// Serialize all reads through this proxy, with bounded waiting and cancellation.
export function createNativeReadGate(maxWaiting = 64) {
  let busy = false;
  const waiting = [];
  function release() {
    const next = waiting.shift();
    if (!next) { busy = false; return; }
    next.signal?.removeEventListener('abort', next.cancel);
    next.resolve();
  }
  async function acquire(signal) {
    signal?.throwIfAborted();
    if (!busy) { busy = true; return; }
    if (waiting.length >= maxWaiting) throw new Error('Native read queue is full');
    await new Promise((resolve, reject) => {
      const entry = {resolve, signal, cancel: () => {
        const index = waiting.indexOf(entry);
        if (index >= 0) waiting.splice(index, 1);
        reject(signal.reason);
      }};
      waiting.push(entry);
      signal?.addEventListener('abort', entry.cancel, {once: true});
    });
  }
  return async function run(signal, operation) {
    await acquire(signal);
    try { signal?.throwIfAborted(); return await operation(); }
    finally { release(); }
  };
}
