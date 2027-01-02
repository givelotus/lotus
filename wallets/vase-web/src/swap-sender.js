// Portable, key-free cross-chain swap sender (Design part 4).
//
// Holds signed transactions (parcels) and NO private keys. Runs in Vase today
// with zero browser/Vue/storage dependencies so the exact same module could
// also run outside Vase if the owner later decides to host a sender service.
//
// Invariants:
// - Which fee step waits, and since which block, is kept by `steps`, which Vase has on disk: a reload must not start the
//   count again. Without an entry it begins from step 0 (nodes refuse steps below a waiting tx and report "already
//   there" at the waiting one).
// - Finds the user's own lock by the largest coin it spends, whatever
//   its txid is (survives Dogecoin / legacy txid malleability).
// - Scans every spend of the user's own lock (blocks and mempool) for any
//   32-byte sequence whose SHA-256 equals H.
// - Offers CLAIM and REFUND transactions from lowest fee step up, stopping at
//   the first step the node accepts or already has. Steps up after 2 blocks
//   unmined (or 1 day of blocks for an uncontested initiator refund where the
//   secret was never revealed). Never steps up when a server is unreachable or
//   independent servers disagree. A refusal is an answer with an HTTP status, never the words of an error.
// - Signed claims are not a public secret. They are saved before they are sent, so Vase can hold them for a secret that
//   nobody has seen. They are sent only when the secret is out: a server took one of them (`secretShownAtMs`), or the
//   chain shows the secret. Otherwise `claimIsHeld` says that the reveal gate has to decide first.
// - A server that got a claim and did not take it (`secretLeftAtMs`) may have passed the secret on. Until the other
//   side's refund time the claims are sent like those of a public secret; after it only a secret that is surely out counts.
//   The same while nobody knows whether one got it: `sendingKey` is written before the first claim is sent and taken
//   away with the answer, so it is still there when the tab was closed in between.
// - The blocks between two fee steps are those that two servers saw. What only one says counts once the time of so many
//   blocks is over as well: a server that lies about the height must not make the user pay half of the coin.
// - A step that one server refused while another one was silent may be good: the silent one can take it a moment later.
//   Then the fee goes up by one step a minute (`isPartial`), and not through all steps at once.
// - While the secret may still be one, the clock is read again right before each claim leaves (`showUntilMs`).
// - Once the secret is out nothing holds the claims back: one server that answers is enough to send and to raise them.
// - Never reads "claimed" from another party's transaction: only a spend whose
//   txid matches one of Vase's own signed CLAIM transactions counts as claimed.
// - A lock that is on no chain after its refund time is taken back (`takeBackLock`): one of its coins goes to the user, so
//   nobody can mine the lock any more, and the swap is over. Any of them: the first one can be too small to pay a fee.
// - Drops a parcel only when every output it can spend is spent deeply (`HTLC_CHAIN_DEPTHS`), or after 1 year when
//   nothing of the user is in it any more.

import { HTLC_CHAIN_DEPTHS, meetsHtlcConfirmationDepth } from '@givelotus/browser-connect/wallet';
import { isTooManyRequests } from './server-pace.js';
import {
  CONTESTED_STEP_BLOCKS,
  PARCEL_MAX_AGE_MS,
  SILENT_SERVER_STEP_MS,
  UNCONFIRMED_SWAP_POLICY,
  refundStepBlocks,
} from './swap-policy.js';

/**
 * Whether a node / server broadcast rejection means the exact transaction is
 * already in the mempool or already mined in a block (so the sender stops
 * offering higher fee steps on this tick).
 *
 * Verified empirically on real regtest nodes:
 * - bitcoind v27.0: resend in mempool -> 200 OK; resend mined -> code -27 "Transaction already in block chain"
 * - BCHN 29.2.0: resend in mempool -> 200 OK; resend mined -> code -27 "transaction already in block chain"
 * - eCash Chronik protobuf: resend in mempool / mined -> "already in mempool" / "already in block chain" / 200 OK
 * - dogecoind v1.14.6: resend in mempool / mined -> "txn-already-in-mempool" / "txn-already-known" / "already in block chain"
 * - lotusd v20.1.4 Chronik: resend in mempool / mined -> "already in mempool" / "already known" / "already in block chain"
 */
export function isAlreadyKnownBroadcastError(err) {
  const msg = String(err?.message ?? err ?? '').toLowerCase();
  return (
    msg.includes('already in block chain') ||
    msg.includes('already in blockchain') ||
    msg.includes('already in mempool') ||
    msg.includes('already-in-mempool') ||
    msg.includes('already-known') ||
    msg.includes('already known') ||
    msg.includes('already exists') ||
    msg.includes('transaction already exists')
  );
}

/**
 * Whether no server said what it thinks of the transaction: the connection broke, the time ran out, the server is busy, or
 * independent servers disagree. Then the sender MUST NOT step up to a higher fee; it reports the wait and retries.
 * What a server answers keeps its HTTP status (`request` in `cross-chain-utxo.js`, `ChronikHttpError`). Without a status
 * there was no answer. The words are not read: each browser has its own for a broken connection ("Failed to fetch",
 * "Load failed"), and Node, where the tests run, has others.
 */
export function isTransientOrQuorumError(err) {
  if (!err) return false;
  const status = Number(err.status ?? 0);
  return !(status > 0) || status >= 500 || status === 408 || isTooManyRequests(status);
}

/**
 * Whether a server may have the transaction that it did not take. Without an answer nobody knows, and a claim has the
 * secret in it, so the answer is yes, unless `sendTx` knows better.
 */
export const hadTransaction = (err) => err?.hadTransaction ?? true;

export const TOO_LATE = 'Too close to counterparty refund deadline to safely reveal the secret.';

/**
 * Until when a claim may show a secret that nobody has seen yet, in milliseconds of this computer's clock. A computer that
 * sleeps or a phone that freezes the page can lie between the questions to the servers and the claim, so the clock is
 * read again right before each transaction leaves. `askedAtMs`: the clock from before the first question. The time that
 * passes from there counts for the clock of the chain (`medianTimePast`) too: this computer's clock can be wrong.
 */
export const showUntilMs = ({ refundUnix, cutoffSeconds = 0, medianTimePast = 0, askedAtMs }) =>
  askedAtMs + (Number(refundUnix) - cutoffSeconds - Math.max(Number(medianTimePast), Math.floor(askedAtMs / 1000))) * 1000;

/** What `broadcastTx` runs at the very moment in which a transaction leaves: too late is an error of which no server heard. */
export const assertInTime = (untilMs, now = Date.now) => {
  if (now() > untilMs) throw Object.assign(new Error(TOO_LATE), { hadTransaction: false });
};

/** Runs `send`. When it fails, `hadTransaction` is false if the computer had no network before and after it. */
export async function sendTx(send) {
  const isOffline = () => globalThis.navigator?.onLine === false;
  const wasOffline = isOffline();
  try {
    return await send();
  } catch (err) {
    if (wasOffline && isOffline() && !err.status) err.hadTransaction = false;
    throw err;
  }
}

/**
 * Whether a spend of a lock went through its claim branch, which only the key of the recipient opens. A refund has to
 * name the refund time as its lock time, and a claim names none. A secret in the transaction proves nothing: whoever
 * takes their own coins back can put a public secret in there.
 */
export const isClaimSpend = (spend) => Boolean(spend?.spent) && spend.spendLocktime === 0;

/** So many coins that the list of the address does not show are asked for one by one in a look. */
const COINS_PER_LOOK = 10;

/**
 * What became of the coins of a lock. One spent coin is enough to know: by the lock, or by another transaction, and then
 * the lock can never come. `free` are the coins that nothing spends. `isGone`: a coin is on no chain and in no mempool
 * any more, so the lock cannot come either, unless that coin comes back.
 * The largest coin is asked first: it is the one that `takeBackLostLock` spends. `listUnspent` gives the ids
 * (`txid:vout`) of all unspent coins of the address with one question: public servers answer some 100 an hour, and a lock
 * can spend more coins than that.
 */
export async function findLockSpend(coins, readSpend, listUnspent = null) {
  const idOf = ({ txid, vout }) => `${txid}:${Number(vout ?? 0)}`;
  const [largest, ...others] = [...coins].sort((a, b) => Number(BigInt(b.valueAtoms ?? 0) - BigInt(a.valueAtoms ?? 0)));
  const first = await readSpend(largest);
  if (first?.spent) return { spend: first, free: [largest] };
  const free = first?.isGone ? [] : [largest];
  let isGone = Boolean(first?.isGone);
  const listed = listUnspent && others.length > 0 ? await listUnspent().catch(() => new Set()) : new Set();
  free.push(...others.filter((coin) => listed.has(idOf(coin))));
  const unlisted = others.filter((coin) => !listed.has(idOf(coin)));
  for (const coin of listUnspent ? unlisted.slice(0, COINS_PER_LOOK) : unlisted) {
    const spend = await readSpend(coin).catch(() => null); // a server may not know it any more
    if (spend?.spent) return { spend, free: [coin] };
    if (spend?.isGone) isGone = true;
    else free.push(coin);
  }
  return { spend: first, free, isGone };
}

/** The transactions of a fee ladder that spend this very lock: a record can have those of another coin as well. */
const forLock = (txs, lockTxid) => {
  const own = txs.filter((tx) => !tx.lockTxid || tx.lockTxid === lockTxid);
  return own.length > 0 ? own : txs;
};

/** In `steps` while the first claim of this swap is on its way to the servers and none has answered yet. */
export const sendingKey = (hashLockHex) => `${hashLockHex}:sending`;

/**
 * Create a portable, key-free swap sender instance.
 *
 * `adapters`: function `(chain) => adapter` returning a chain adapter with:
 *   - `getTipInfo({ anyServer? })`: `{ height, medianTimePast }`; `anyServer` takes the answer of a single server and
 *       adds `agreedHeight`, the height that two servers confirm, or null
 *   - `findCoinSpend({ txid, vout, address, root, expectedLockScriptHex, expectedAmountAtoms })`:
 *       `{ spent, confirmed, confirmations, finalized?, spendTxid, lockVout, isGone? }`, `lockVout: null` when it is no lock
 *   - `listUnspent(address)`: the ids `txid:vout` of its unspent coins, for a chain whose servers count the questions
 *   - `inspectLock({ address, root, expectedAmountAtoms, txid, vout })`: `{ found }`
 *   - `watchOutpointSpend({ txid, vout, address, root, expectedAmountAtoms, expectedHashLockHex })`:
 *       `{ spent, confirmed, confirmations, finalized?, spendTxid, preimageHex, spendTxRead, spendLocktime }`
 *   - `broadcastTx(rawTxHex, { mayBurnToken?, beforeSend? })`: `{ txid }`; `beforeSend` throws when it is too late
 */
export function createSwapSender({
  getAdapter,
  now = Date.now,
  onSecretObserved = null,
  onLockTxidChanged = null,
  onParcelSettled = null,
  onSecretShown = null,
  onOwnLockSeen = null,
  onLockCoinGone = null,
  onClaimDeep = null,
  takeBackLock = null,
  steps = new Map(),
} = {}) {
  if (typeof getAdapter !== 'function') {
    throw new TypeError('createSwapSender requires getAdapter(chain).');
  }

  /**
   * Offer a signed fee ladder (`txs` ordered lowest fee to highest) to `chain`.
   * Stops at the first step the node accepts or already has. Goes one step up when the step that waits was not mined
   * for `stepUpBlocks` blocks. Never goes up on transient/quorum failure. `agreedHeight`: see `getTipInfo`.
   * `sendUntilMs`: see `showUntilMs`.
   */
  async function offerLadder({ key, chain, txs, tipHeight, agreedHeight = tipHeight, stepUpBlocks, mayBurnToken = true, sendUntilMs = Infinity }) {
    if (!Array.isArray(txs) || txs.length === 0) {
      return { offered: false, acceptedTxid: null, stepIndex: -1 };
    }
    const adapter = await getAdapter(chain);
    const height = agreedHeight ?? tipHeight;
    const waiting = steps.get(key) ?? null;
    // After a reorg, a wrong server or a wrong clock the count starts at what is true now.
    const sentAtHeight = Number.isFinite(waiting?.sentAtHeight) && Number.isFinite(height) ? Math.min(waiting.sentAtHeight, height) : (waiting?.sentAtHeight ?? height);
    const sentAtMs = Math.min(waiting?.sentAtMs ?? now(), now());

    let startIndex = 0;
    if (waiting) {
      const at = txs.findIndex((tx) => tx.txid === waiting.txid);
      startIndex = at >= 0 ? at : Math.min(waiting.stepIndex ?? 0, txs.length - 1);
      const isLongEnough = (h) => Number.isFinite(h) && Number.isFinite(sentAtHeight) && h - sentAtHeight >= stepUpBlocks;
      const isTimeOver = now() - sentAtMs >= stepUpBlocks * (HTLC_CHAIN_DEPTHS[chain]?.blockIntervalSeconds ?? 0) * 1000;
      if (startIndex + 1 < txs.length && (isLongEnough(agreedHeight) || (isLongEnough(tipHeight) && isTimeOver))) startIndex += 1;
    }

    const silentKey = `${key}:silent`; // since when a server is silent while another one refuses
    let isHad = false; // a server got a step and did not take it
    for (let i = startIndex; i < txs.length; i += 1) {
      const candidate = txs[i];
      if (!candidate?.rawTxHex) continue;
      // Always send it, also when a server says that it knows this transaction: that server can be wrong or lie, and a
      // node that has it says so. The blocks count from the first time that this step was taken.
      const isTaken = () => {
        const step = { txid: candidate.txid, stepIndex: i, ...(waiting?.txid === candidate.txid ? { sentAtHeight, sentAtMs } : { sentAtHeight: height, sentAtMs: now() }) };
        if (JSON.stringify(step) !== JSON.stringify(waiting)) steps.set(key, step);
        if (steps.get(silentKey)) steps.delete(silentKey);
      };
      try {
        const beforeSend = () => assertInTime(sendUntilMs, now);
        beforeSend();
        await adapter.broadcastTx(candidate.rawTxHex, { mayBurnToken, beforeSend });
        isTaken();
        return { offered: true, acceptedTxid: candidate.txid, stepIndex: i };
      } catch (err) {
        if (isAlreadyKnownBroadcastError(err)) {
          isTaken();
          return { offered: false, acceptedTxid: candidate.txid, stepIndex: i, alreadyWaiting: true };
        }
        if (isTransientOrQuorumError(err)) {
          // Server silent / quorum wait: DO NOT step up!
          throw isHad ? Object.assign(err, { hadTransaction: true }) : err;
        }
        isHad ||= hadTransaction(err);
        if (err?.isPartial && i + 1 < txs.length) {
          const silent = steps.get(silentKey) ?? { sinceMs: now() };
          if (!steps.get(silentKey)) steps.set(silentKey, silent);
          if (i - startIndex >= Math.floor((now() - silent.sinceMs) / SILENT_SERVER_STEP_MS)) throw Object.assign(err, { hadTransaction: isHad });
        }
        // Any node refusal ("spent", "not yet", "too low", "too high", "conflict"):
        // try next step without parsing why.
      }
    }

    return { offered: false, acceptedTxid: null, stepIndex: startIndex, hadTransaction: isHad };
  }

  /**
   * The claims of their lock with a public secret, for each coin that it can be: `ladders` are `{ coin, txs }`. Each coin
   * has its own fee steps while nobody is sure. A server that lies can name another coin every time, so those that
   * nobody names any more are forgotten when they are many.
   */
  async function offerEveryClaim({ key, ladders, isSure = false, ...rest }) {
    const keyOf = ({ txid, vout }) => `${key}:${txid}:${vout}`;
    const offer = (stepKey, txs) => offerLadder({ ...rest, key: stepKey, txs, stepUpBlocks: CONTESTED_STEP_BLOCKS, mayBurnToken: true });
    if (isSure) {
      const [{ coin, txs }] = ladders;
      const waiting = steps.get(keyOf(coin));
      if (waiting && !steps.get(key)) steps.set(key, waiting);
      return offer(key, txs);
    }
    const known = [...steps.keys()].filter((k) => k.startsWith(`${key}:`) && k !== `${key}:silent`);
    if (known.length > 20) known.filter((k) => !ladders.some(({ coin }) => k.startsWith(keyOf(coin)))).forEach((k) => steps.delete(k));
    const answers = await Promise.allSettled(ladders.map(({ coin, txs }) => offer(keyOf(coin), txs)));
    const offered = answers.find(({ value }) => value?.acceptedTxid) ?? answers.find(({ status }) => status === 'rejected') ?? answers[0];
    if (offered.status === 'rejected') throw offered.reason;
    return offered.value;
  }

  const isDeep = (chain, spend) =>
    Boolean(spend.confirmed && meetsHtlcConfirmationDepth(chain, Number(spend.confirmations ?? 0), { finalized: Boolean(spend.finalized) }));

  /**
   * Run one tick of the sender rule (Design part 4) for a single parcel.
   * Returns a live status summary derived solely from the chains.
   */
  async function tickParcel(parcel) {
    const hash = parcel.hashLockHex;
    const result = {
      hashLockHex: hash,
      ownLockTxid: parcel.actualLockTxid || parcel.lockTxid,
      ownLockVout: parcel.actualLockVout ?? parcel.lockVout ?? 0,
      ownLockOnChain: false,
      ownLockSpent: false,
      ownLockSpentDeep: false,
      ownLockSpendTxid: null,
      secretIsOut: Boolean(parcel.secretShownAtMs),
      claimIsHeld: false,
      theirLockSpent: false,
      theirLockIsGone: false,
      theirLockSpentDeep: false,
      theirLockSpendTxid: null,
      observedPreimageHex: null,
      claimOffered: null,
      refundOffered: null,
      lockResent: false,
      settled: false,
      errors: [],
    };

    const ownAdapter = await getAdapter(parcel.ownChain);
    let ownTip = null;
    try {
      ownTip = await ownAdapter.getTipInfo();
    } catch (err) {
      result.errors.push({ chain: parcel.ownChain, action: 'tip', error: err, message: err?.message ?? String(err) });
    }

    // (1) Find the user's own lock via the largest coin that LOCK spends,
    //     whatever txid it has on chain.
    const lockCoins = Array.isArray(parcel.lockInputs) ? parcel.lockInputs : [];
    const firstInput = lockCoins[0];
    let lostLock = null;
    let isNeverSent = false; // its coin is unspent: no server can know the lock, and some answer that with an error
    if (firstInput?.txid) {
      try {
        const { spend: inputSpend, free, isGone } = await findLockSpend(lockCoins, (coin) => ownAdapter.findCoinSpend({
          txid: coin.txid,
          vout: Number(coin.vout ?? 0),
          address: parcel.ownPayoutAddress,
          root: parcel.ownInputRoot,
          expectedLockAddress: parcel.ownLockAddress,
          expectedLockRoot: parcel.ownLockRoot,
          expectedAmountAtoms: parcel.ownAmountAtoms,
        }), ownAdapter.listUnspent && (() => ownAdapter.listUnspent(parcel.ownPayoutAddress)));
        // Two servers that lost the payment of this coin do not count against a lock that is there.
        const isCoinGone = isGone && !inputSpend?.spent && !(await ownAdapter.inspectLock({
          address: parcel.ownLockAddress, root: parcel.ownLockRoot, expectedAmountAtoms: parcel.ownAmountAtoms, txid: result.ownLockTxid, vout: result.ownLockVout,
        }))?.found;
        if (isCoinGone !== Boolean(parcel.lockCoinGone?.isGone)) await onLockCoinGone?.(parcel, isCoinGone);
        if (inputSpend?.spent && inputSpend.lockVout === null) {
          // The coin of the lock went into another transaction: this lock can never come, and nothing of it is open.
          if (inputSpend.confirmed && isDeep(parcel.ownChain, inputSpend)) {
            result.settled = true;
            steps.delete(`${hash}:takeBack`);
            await onParcelSettled?.(parcel, 'never_locked');
            return result;
          }
          lostLock = { coins: free, waitingTxid: inputSpend.confirmed ? null : inputSpend.spendTxid, isOver: inputSpend.confirmed };
          result.ownLockTxid = null;
        } else if (inputSpend?.spent && inputSpend.spendTxid) {
          result.ownLockOnChain = true;
          result.ownLockTxid = inputSpend.spendTxid;
          if (Number.isInteger(inputSpend.lockVout)) {
            result.ownLockVout = inputSpend.lockVout;
          }
          if (result.ownLockTxid !== (parcel.actualLockTxid || parcel.lockTxid) && typeof onLockTxidChanged === 'function') {
            const refreshed = await onLockTxidChanged(parcel, result.ownLockTxid, result.ownLockVout);
            if (refreshed && typeof refreshed === 'object') {
              parcel = refreshed;
            }
          }
        } else {
          // Coin not spent yet: check if lockTxid itself is known; if not and still safe to lock, resend LOCK.
          isNeverSent = true;
          lostLock = { coins: free, waitingTxid: null, isOver: false };
          const nowUnix = Math.floor(now() / 1000);
          const worseClock = Math.max(ownTip?.medianTimePast ?? 0, nowUnix);
          const resendCutoff = Number.isSafeInteger(parcel.theirRefundUnix)
            ? parcel.theirRefundUnix - UNCONFIRMED_SWAP_POLICY.secretRevealCutoffSeconds
            : parcel.ownRefundUnix;
          if (parcel.lockTxHex && worseClock < resendCutoff && worseClock < parcel.ownRefundUnix) {
            try {
              await ownAdapter.broadcastTx(parcel.lockTxHex, { mayBurnToken: false });
              result.lockResent = true;
              result.ownLockOnChain = true;
            } catch (err) {
              if (isAlreadyKnownBroadcastError(err)) {
                result.ownLockOnChain = true;
              } else if (isTransientOrQuorumError(err)) {
                result.errors.push({ chain: parcel.ownChain, action: 'lock', error: err, message: err?.message ?? String(err) });
              }
            }
          }
        }
      } catch (err) {
        result.errors.push({ chain: parcel.ownChain, action: 'find_own_lock', error: err, message: err?.message ?? String(err) });
      }
    }

    const isRefundTime = Boolean(ownTip) && ownTip.medianTimePast >= parcel.ownRefundUnix;
    if (lostLock && !lostLock.isOver && lostLock.coins.length > 0 && isRefundTime) {
      try {
        const txid = await takeBackLock?.(parcel, { coins: lostLock.coins, waitingTxid: lostLock.waitingTxid, tipHeight: ownTip.height });
        if (txid) result.takenBackTxid = txid;
      } catch (err) {
        result.errors.push({ chain: parcel.ownChain, action: 'refund', error: err, message: err?.message ?? String(err) });
      }
    }

    // (2) Ask who spends the user's own lock (in blocks AND mempool) to catch
    //     any 32-byte secret S whose SHA-256 equals H.
    let ownSpendIsRead = false;
    let ownLockIsGone = false;
    if (result.ownLockTxid) {
      try {
        const ownSpend = await ownAdapter.watchOutpointSpend({
          txid: result.ownLockTxid,
          vout: result.ownLockVout,
          address: parcel.ownLockAddress,
          root: parcel.ownLockRoot,
          expectedAmountAtoms: parcel.ownAmountAtoms,
          expectedHashLockHex: hash,
        });
        if (ownSpend?.spent) {
          result.ownLockOnChain = true;
          result.ownLockSpent = true;
          result.ownLockSpendTxid = ownSpend.spendTxid ?? null;
          ownLockIsGone = Boolean(ownSpend.confirmed);
          if (ownLockIsGone && parcel.refundTxs?.some((tx) => tx.txid === ownSpend.spendTxid)) {
            result.refundOffered = { offered: false, acceptedTxid: ownSpend.spendTxid, confirmed: true };
          }
          result.ownLockSpentDeep = isDeep(parcel.ownChain, ownSpend);
          ownSpendIsRead = ownSpend.spendTxRead !== false;
          if (ownSpend.preimageHex) {
            result.secretIsOut = true;
            result.observedPreimageHex = ownSpend.preimageHex;
            if (typeof onSecretObserved === 'function') {
              await onSecretObserved(parcel, ownSpend.preimageHex);
            }
          }
        }
      } catch (err) {
        if (!isNeverSent) result.errors.push({ chain: parcel.ownChain, action: 'watch_own_lock', error: err, message: err?.message ?? String(err) });
      }
    }

    if (result.ownLockOnChain && !parcel.ownLockSeenAtMs) await onOwnLockSeen?.(parcel);

    // (3a) Who spends their lock: also on a device that has no claim of its own, and found the one of another device.
    const report = (err) =>
      result.errors.push({ chain: parcel.theirChain, action: 'claim', error: err, message: err?.message ?? String(err) });
    if (parcel.theirLockOutpoint?.txid) {
      try {
        const theirSpend = await (await getAdapter(parcel.theirChain)).watchOutpointSpend({
          txid: parcel.theirLockOutpoint.txid,
          vout: Number(parcel.theirLockOutpoint.vout ?? 0),
          address: parcel.theirLockAddress,
          root: parcel.theirLockRoot,
          expectedAmountAtoms: parcel.theirTerms?.amountAtoms ?? parcel.theirAmountAtoms,
          expectedHashLockHex: hash,
        });
        if (theirSpend?.spent) {
          result.theirLockSpent = true;
          result.theirLockSpendTxid = theirSpend.spendTxid ?? null;
          result.theirLockIsGone = Boolean(theirSpend.confirmed);
          result.theirLockSpentDeep = isDeep(parcel.theirChain, theirSpend);
          if (theirSpend.preimageHex) {
            result.secretIsOut = true;
            result.observedPreimageHex ??= theirSpend.preimageHex;
          }
          const isPaid = result.theirLockSpentDeep && isClaimSpend(theirSpend);
          if (isPaid && !parcel.claimDeepAtMs) await onClaimDeep?.(parcel);
        }
      } catch (err) {
        report(err); // not knowing who spends their lock is no reason to hold a claim back
      }
    }

    // (3b) Offer signed CLAIM transactions (if present) from lowest step up, when the secret is out.
    if (Array.isArray(parcel.claimTxs) && parcel.claimTxs.length > 0) {
      const theirAdapter = await getAdapter(parcel.theirChain);
      const mayBeOut = !result.secretIsOut && Boolean(parcel.secretLeftAtMs || steps.get(sendingKey(hash))) && now() / 1000 < (parcel.theirRefundUnix ?? 0);
      if (!result.secretIsOut && !mayBeOut) {
        result.claimIsHeld = true;
      } else if (result.theirLockIsGone) {
        const own = parcel.claimTxs.find((tx) => tx.txid === result.theirLockSpendTxid);
        if (own) result.claimOffered = { offered: false, acceptedTxid: own.txid, confirmed: true };
      } else {
        try {
          const askedAtMs = now();
          const theirTip = await theirAdapter.getTipInfo({ anyServer: true }).catch((err) => {
            report(err); // without the height the fee waits, and the claim does not
            return null;
          });
          const sendUntilMs = mayBeOut
            ? showUntilMs({ refundUnix: parcel.theirRefundUnix, medianTimePast: theirTip?.minMedianTimePast ?? theirTip?.medianTimePast, askedAtMs })
            : Infinity;
          if (now() > sendUntilMs) {
            result.claimIsHeld = true;
          } else {
            result.claimOffered = await offerLadder({
              key: `${hash}:claim`,
              chain: parcel.theirChain,
              txs: forLock(parcel.claimTxs, parcel.theirLockOutpoint?.txid),
              tipHeight: theirTip?.height ?? null,
              agreedHeight: theirTip?.agreedHeight,
              stepUpBlocks: CONTESTED_STEP_BLOCKS,
              mayBurnToken: true,
              sendUntilMs,
            });
            if (result.claimOffered.acceptedTxid) result.secretIsOut = true;
          }
        } catch (err) {
          report(err);
        }
      }
      if (result.secretIsOut && !parcel.secretShownAtMs) await onSecretShown?.(parcel);
    }

    // (3c) Offer signed REFUND transactions from lowest step up, from TA on: before it every node refuses them, and
    //      each try counts against the free limit of a server. Not while a block has a spend of the lock.
    //      An uncontested initiator refund (secret never revealed) waits 1 day of
    //      blocks between fee steps instead of 2 blocks (Design part 4(3)).
    if (Array.isArray(parcel.refundTxs) && parcel.refundTxs.length > 0 && !ownLockIsGone && isRefundTime) {
      const stepUpBlocks = refundStepBlocks(parcel.ownChain, result.secretIsOut);
      try {
        result.refundOffered = await offerLadder({
          key: `${hash}:refund`,
          chain: parcel.ownChain,
          txs: forLock(parcel.refundTxs, result.ownLockTxid),
          tipHeight: ownTip.height,
          stepUpBlocks,
          mayBurnToken: true,
        });
      } catch (err) {
        result.errors.push({ chain: parcel.ownChain, action: 'refund', error: err, message: err?.message ?? String(err) });
      }
    }

    // (4) The swap is over when the user's lock is deeply spent and, if the secret is out, their lock too. Whoever took
    //     the user's lock with the secret leaves a claim open, also on a device that has not signed one.
    const allDeeplySpent =
      result.ownLockSpentDeep && ownSpendIsRead && (!result.secretIsOut || result.theirLockSpentDeep);
    const isOld = parcel.createdAtMs && now() - parcel.createdAtMs >= PARCEL_MAX_AGE_MS;
    const isLockGone = result.ownLockSpentDeep || (Boolean(firstInput?.txid) && !result.ownLockOnChain);
    const hasNothingLeft = result.errors.length === 0 && isLockGone && !result.claimOffered?.acceptedTxid;
    if (allDeeplySpent || (isOld && hasNothingLeft)) {
      result.settled = true;
      for (const key of [...steps.keys()]) if (key.startsWith(`${hash}:`)) steps.delete(key);
      await onParcelSettled?.(parcel, allDeeplySpent ? 'deeply_spent' : 'nothing_left_after_one_year');
    }

    return result;
  }

  /** Derive truthful status for `lotus_htlcGetStatus` strictly from live chain state and our signed txids. */
  async function deriveChainStatus({ parcel, hashLockHex = parcel?.hashLockHex, chain, lockTxid, lockVout = 0, address, root, expectedAmountAtoms }) {
    const adapter = await getAdapter(chain);
    const signedClaimTxids = new Set((parcel?.claimTxs ?? []).map((t) => String(t.txid).toLowerCase()));
    const signedRefundTxids = new Set((parcel?.refundTxs ?? []).map((t) => String(t.txid).toLowerCase()));
    const isOwnLeg = parcel && chain === parcel.ownChain;
    const targetTxid = lockTxid || (isOwnLeg ? (parcel.actualLockTxid || parcel.lockTxid) : parcel?.theirLockOutpoint?.txid);
    const targetVout = lockTxid ? lockVout : (isOwnLeg ? (parcel.actualLockVout ?? parcel.lockVout ?? 0) : (parcel?.theirLockOutpoint?.vout ?? 0));

    let state = 'none';
    let confirmations = 0;
    let spendConfirmed = false;
    let claimTxid;
    let refundTxid;
    let revealedPreimageHex;

    if (targetTxid) {
      const spend = await adapter.watchOutpointSpend({
        txid: targetTxid,
        vout: targetVout,
        address,
        root,
        expectedAmountAtoms,
        expectedHashLockHex: hashLockHex ?? null,
      });
      if (spend?.spent) {
        spendConfirmed = Boolean(spend.confirmed);
        const sTxid = spend.spendTxid?.toLowerCase();
        // Their lock: our claim is the only one there can be. A secret in their own refund is not one (attack 10-11).
        const isOurs = signedClaimTxids.has(sTxid) || signedRefundTxids.has(sTxid);
        if (!isOurs && spend.spendTxRead === false) {
          throw new Error(`Vase could not read the ${chain} transaction that spends this lock yet. It tries again.`);
        }
        if (signedClaimTxids.has(sTxid) || (!isOurs && (isClaimSpend(spend) || (isOwnLeg && spend.preimageHex)))) {
          state = 'claimed';
          claimTxid = sTxid;
          revealedPreimageHex = spend.preimageHex ?? undefined;
        } else {
          state = 'refunded';
          refundTxid = sTxid;
        }
        return { state, confirmations: Number(spend.confirmations ?? 0), spendConfirmed, txid: targetTxid, claimTxid, refundTxid, revealedPreimageHex };
      }
    }

    if (typeof adapter.inspectLock === 'function') {
      const inspected = await adapter.inspectLock({
        address,
        root,
        expectedAmountAtoms,
        txid: targetTxid,
        vout: targetTxid ? targetVout : null,
      });
      if (inspected?.found && inspected.utxo) {
        const refundUnix = isOwnLeg ? parcel?.ownRefundUnix : parcel?.theirRefundUnix;
        const expired = Number.isSafeInteger(refundUnix) && Number(inspected.medianTimePast ?? 0) >= refundUnix;
        return {
          state: expired ? 'expired' : 'open',
          confirmations: Number(inspected.utxo.confirmations ?? 0),
          spendConfirmed: false,
          txid: inspected.utxo.txid,
        };
      }
    }

    return { state, confirmations, spendConfirmed, txid: targetTxid ?? undefined };
  }

  return {
    tickParcel,
    offerLadder,
    offerEveryClaim,
    deriveChainStatus,
  };
}
