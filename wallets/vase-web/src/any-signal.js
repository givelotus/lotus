/**
 * One signal that ends as soon as one of `signals` does, for the same reason. `AbortSignal.any` does this too,
 * but only from Safari 17.4, Chrome 116 and Firefox 124, and Vase also runs in older ones.
 *
 * @param {AbortSignal[]} signals
 * @returns {AbortSignal}
 */
export function anySignal(signals) {
  const controller = new AbortController();
  const listening = { once: true, signal: controller.signal };
  for (const signal of signals) {
    if (signal.aborted) controller.abort(signal.reason);
    if (controller.signal.aborted) break;
    signal.addEventListener('abort', () => controller.abort(signal.reason), listening);
  }
  return controller.signal;
}
