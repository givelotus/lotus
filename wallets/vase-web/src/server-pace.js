// Asks the public servers that publish a free limit no more often than that limit allows.
//
// Vase looks at every open swap once a minute, which is 4 to 12 questions to each server. BlockCypher answers 100
// an hour (3 a second) without a key, and Blockchair shuts out an address that asks too much. Without a pace they
// stop answering in the middle of a swap. So an answer is used again until it is this server's turn for that
// question: with more questions open, each one is asked less often. Nothing is refused here: a question without an
// answer yet is always asked.

const FREE_PLANS = Object.freeze({
  blockcypher: Object.freeze({ perHour: 80, gapMs: 400 }),
  blockchair: Object.freeze({ perHour: 80, gapMs: 400 }),
});
const MINUTE_MS = 60_000;
/** An answer is never used for longer than this. */
const MAX_AGE_MS = 30 * MINUTE_MS;
/** A server that said "too many" is left alone for this long: asking on can turn an hour into a permanent ban. */
const REST_MS = 10 * MINUTE_MS;

/** Whether a server says that this address asked too much. Not an answer about the transaction or the coin. */
export const isTooManyRequests = (status) => [402, 429, 430].includes(Number(status));

const bodyOf = async (res) => (typeof res.text === 'function' ? res.text() : JSON.stringify(await res.json()));

export function createServerPace({ now = Date.now, wait = (ms) => new Promise((done) => { setTimeout(done, ms); }) } = {}) {
  /** Per `fetch` and server: the answers, the line of waiting questions, and until when the server is left alone. */
  const states = new WeakMap();
  const stateOf = (fetchImpl, server) => {
    if (!states.has(fetchImpl)) states.set(fetchImpl, new Map());
    const servers = states.get(fetchImpl);
    if (!servers.has(server)) servers.set(server, { answers: new Map(), line: Promise.resolve(), restUntil: 0 });
    return servers.get(server);
  };

  /**
   * `isFresh`: for what the user is doing right now, such as choosing the coins of a lock. `beforeSend` runs after the
   * wait in the line, at the moment in which the question leaves, and can stop it.
   */
  return async function pacedFetch(server, url, init, fetchImpl, { isFresh = false, beforeSend } = {}) {
    const plan = FREE_PLANS[server];
    if (!plan) {
      beforeSend?.();
      return fetchImpl(url, init);
    }
    const state = stateOf(fetchImpl, server);
    for (const [key, { at }] of state.answers) if (now() - at >= MAX_AGE_MS) state.answers.delete(key);
    const key = `${init?.method ?? 'GET'} ${url} ${init?.body ?? ''}`;
    const saved = state.answers.get(key);
    const again = () => new Response(saved.body, { status: saved.status });
    const isResting = now() < state.restUntil;
    const turnMs = (state.answers.size * 60 * MINUTE_MS) / plan.perHour;
    if (saved && !isFresh && (isResting || now() - saved.at < turnMs)) return again();
    // While the server rests only a transaction that it has not seen yet is worth a try.
    if (isResting && init?.method !== 'POST') return new Response('Too many requests. Vase asks again in a few minutes.', { status: 429 });

    const turn = state.line;
    let leave;
    state.line = new Promise((done) => { leave = done; });
    await turn;
    void wait(plan.gapMs).then(leave);
    beforeSend?.();
    const res = await fetchImpl(url, init);
    if (!res) return res;
    if (isTooManyRequests(res.status)) {
      state.restUntil = now() + REST_MS;
      return saved ? again() : res;
    }
    if (res.status >= 500) return res;
    const body = await bodyOf(res);
    const status = res.status ?? 200;
    state.answers.set(key, { at: now(), status, body });
    return new Response(body, { status });
  };
}

/** The one pace of this page: all swaps, and what a site asks about them, share the limits of the servers. */
export const sharedServerPace = createServerPace();
