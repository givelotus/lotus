// Portable, key-free cross-chain swap sender (Design part 4).
//
// Holds signed transactions (parcels) and NO private keys. Runs in Vase today
// with zero browser/Vue/storage dependencies so the exact same module could
// also run outside Vase if the owner later decides to host a sender service.
//
// Invariants:
// - Saves NO progress to disk. Escalation step index is kept only in memory;
//   after any restart it begins from step 0 again (nodes refuse steps below a
//   waiting tx and report "already there" at the waiting one).
// - Finds the user's own lock by the coin it spends (`lockInputs[0]`), whatever
//   its txid is (survives Dogecoin / legacy txid malleability).
// - Scans every spend of the user's own lock (blocks and mempool) for any
//   32-byte sequence whose SHA-256 equals H.
// - Offers CLAIM and REFUND transactions from lowest fee step up, stopping at
//   the first step the node accepts or already has. Steps up after 2 blocks
//   unmined (or 1 day of blocks for an uncontested initiator refund where the
//   secret was never revealed). Never steps up when a server is unreachable or
//   independent servers disagree.
// - Signed claims are not a public secret. They are saved before they are sent, so Vase can hold them for a secret that
//   nobody has seen. They are sent only when the secret is out: a server took one of them (`secretShownAtMs`), or the
//   chain shows the secret. Otherwise `claimIsHeld` says that the reveal gate has to decide first.
// - Once the secret is out nothing holds the claims back: one server that answers is enough to send and to raise them.
// - Never reads "claimed" from another party's transaction: only a spend whose
//   txid matches one of Vase's own signed CLAIM transactions counts as claimed.
// - Drops a parcel only when every output it can spend is spent deeply
//   (`HTLC_CHAIN_DEPTHS`) or after 1 year.

import { meetsHtlcConfirmationDepth } from '@givelotus/browser-connect/wallet';
import { isTooManyRequests } from './server-pace.js';
import {
  BLOCKS_PER_DAY,
  CONTESTED_STEP_BLOCKS,
  PARCEL_MAX_AGE_MS,
  UNCONFIRMED_SWAP_POLICY,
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
 * Whether an error indicates the server is unreachable, timed out, returned 5xx,
 * or independent public servers disagreed (quorum wait). On these errors the
 * sender MUST NOT step up to a higher fee; it reports the wait and retries.
 */
export function isTransientOrQuorumError(err) {
  if (!err) return false;
  if (err.code === 'server_quorum_wait' || err.isQuorumWait === true) return true;
  const status = Number(err.status ?? 0);
  if (status >= 500 || status === 408 || isTooManyRequests(status)) return true;
  const name = String(err.name ?? '');
  if (name === 'AbortError' || name === 'TimeoutError') return true;
  const msg = String(err.message ?? '').toLowerCase();
  return (
    msg.includes('fetch failed') ||
    msg.includes('network') ||
    msg.includes('econnrefused') ||
    msg.includes('etimedout') ||
    msg.includes('enotfound') ||
    msg.includes('timeout') ||
    msg.includes('aborted') ||
    msg.includes('quorum') ||
    msg.includes('servers disagree') ||
    msg.includes('did not answer') ||
    msg.includes('waiting for independent')
  );
}

/**
 * Whether a spend of a lock went through its claim branch, which only the key of the recipient opens. A refund has to
 * name the refund time as its lock time, and a claim names none. A secret in the transaction proves nothing: whoever
 * takes their own coins back can put a public secret in there.
 */
export const isClaimSpend = (spend) => Boolean(spend?.spent) && spend.spendLocktime === 0;

/**
 * Create a portable, key-free swap sender instance.
 *
 * `adapters`: function `(chain) => adapter` returning a chain adapter with:
 *   - `getTipInfo({ anyServer? })`: `{ height, medianTimePast }`; `anyServer` takes the answer of a single server
 *   - `findCoinSpend({ txid, vout, address, root, expectedLockScriptHex, expectedAmountAtoms })`:
 *       `{ spent, confirmed, confirmations, finalized?, spendTxid, lockVout }`, `lockVout: null` when it is no lock
 *   - `watchOutpointSpend({ txid, vout, address, root, expectedAmountAtoms, expectedHashLockHex })`:
 *       `{ spent, confirmed, confirmations, finalized?, spendTxid, preimageHex, spendTxRead, spendLocktime }`
 *   - `broadcastTx(rawTxHex, { mayBurnToken? })`: `{ txid }`
 */
export function createSwapSender({
  getAdapter,
  now = Date.now,
  onSecretObserved = null,
  onLockTxidChanged = null,
  onParcelSettled = null,
  onSecretShown = null,
  onOwnLockSeen = null,
} = {}) {
  if (typeof getAdapter !== 'function') {
    throw new TypeError('createSwapSender requires getAdapter(chain).');
  }

  /** In-memory only: Map<`${hashLockHex}:${kind}`, { stepIndex, sentAtHeight, txid }> */
  const stepMemory = new Map();

  /**
   * Offer a signed fee ladder (`txs` ordered lowest fee to highest) to `chain`.
   * Stops at the first step the node accepts or already has. Bumps `startIndex`
   * by 1 if the previously accepted step has waited at least `stepUpBlocks`
   * blocks without being mined. Never bumps on transient/quorum failure.
   */
  async function offerLadder({ key, chain, txs, tipHeight, stepUpBlocks, mayBurnToken = true }) {
    if (!Array.isArray(txs) || txs.length === 0) {
      return { offered: false, acceptedTxid: null, stepIndex: -1 };
    }
    const adapter = await getAdapter(chain);
    const mem = stepMemory.get(key) ?? { stepIndex: 0, sentAtHeight: null, txid: null };

    // Check whether it is time to step up because enough blocks passed without confirmation.
    let startIndex = Math.min(mem.stepIndex, txs.length - 1);
    if (
      mem.sentAtHeight !== null &&
      Number.isFinite(tipHeight) &&
      tipHeight - mem.sentAtHeight >= stepUpBlocks &&
      startIndex + 1 < txs.length
    ) {
      startIndex += 1;
    }

    for (let i = startIndex; i < txs.length; i += 1) {
      const candidate = txs[i];
      if (!candidate?.rawTxHex) continue;
      // Always send it, also when a server says that it knows this transaction: that server can be wrong or lie, and a
      // node that has it says so. The blocks count from the first time that this step was taken.
      const isTaken = () =>
        stepMemory.set(key, { stepIndex: i, sentAtHeight: (mem.txid === candidate.txid ? mem.sentAtHeight : null) ?? tipHeight, txid: candidate.txid });
      try {
        await adapter.broadcastTx(candidate.rawTxHex, { mayBurnToken });
        isTaken();
        return { offered: true, acceptedTxid: candidate.txid, stepIndex: i };
      } catch (err) {
        if (isAlreadyKnownBroadcastError(err)) {
          isTaken();
          return { offered: false, acceptedTxid: candidate.txid, stepIndex: i, alreadyWaiting: true };
        }
        if (isTransientOrQuorumError(err)) {
          // Server silent / quorum wait: DO NOT step up!
          throw err;
        }
        // Any node refusal ("spent", "not yet", "too low", "too high", "conflict"):
        // try next step without parsing why.
      }
    }

    return { offered: false, acceptedTxid: null, stepIndex: startIndex };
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

    const ageMs = now() - (parcel.createdAtMs ?? 0);
    if (parcel.createdAtMs && ageMs >= PARCEL_MAX_AGE_MS) {
      result.settled = true;
      await onParcelSettled?.(parcel, 'expired_one_year');
      return result;
    }

    const ownAdapter = await getAdapter(parcel.ownChain);
    let ownTip = null;
    try {
      ownTip = await ownAdapter.getTipInfo();
    } catch (err) {
      result.errors.push({ chain: parcel.ownChain, action: 'tip', error: err, message: err?.message ?? String(err) });
    }

    // (1) Find the user's own lock via the coin that LOCK spends (`lockInputs[0]`),
    //     whatever txid it has on chain.
    const firstInput = Array.isArray(parcel.lockInputs) ? parcel.lockInputs[0] : null;
    if (firstInput?.txid) {
      try {
        const inputSpend = await ownAdapter.findCoinSpend({
          txid: firstInput.txid,
          vout: Number(firstInput.vout ?? 0),
          address: parcel.ownPayoutAddress,
          root: parcel.ownInputRoot,
          expectedLockAddress: parcel.ownLockAddress,
          expectedLockRoot: parcel.ownLockRoot,
          expectedAmountAtoms: parcel.ownAmountAtoms,
        });
        if (inputSpend?.spent && inputSpend.lockVout === null) {
          // The coin of the lock went into another transaction: this lock can never come, and nothing of it is open.
          if (inputSpend.confirmed && isDeep(parcel.ownChain, inputSpend)) {
            result.settled = true;
            await onParcelSettled?.(parcel, 'never_locked');
            return result;
          }
          result.ownLockTxid = null;
        } else if (inputSpend?.spent && inputSpend.spendTxid) {
          result.ownLockOnChain = true;
          result.ownLockTxid = inputSpend.spendTxid;
          if (Number.isInteger(inputSpend.lockVout)) {
            result.ownLockVout = inputSpend.lockVout;
          }
          if (result.ownLockTxid !== parcel.lockTxid && typeof onLockTxidChanged === 'function') {
            const refreshed = await onLockTxidChanged(parcel, result.ownLockTxid, result.ownLockVout);
            if (refreshed && typeof refreshed === 'object') {
              parcel = refreshed;
            }
          }
        } else {
          // Coin not spent yet: check if lockTxid itself is known; if not and still safe to lock, resend LOCK.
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
        result.errors.push({ chain: parcel.ownChain, action: 'watch_own_lock', error: err, message: err?.message ?? String(err) });
      }
    }

    if (result.ownLockOnChain && !parcel.ownLockSeenAtMs) await onOwnLockSeen?.(parcel);

    // (3a) Offer signed CLAIM transactions (if present) from lowest step up, when the secret is out.
    if (Array.isArray(parcel.claimTxs) && parcel.claimTxs.length > 0) {
      const theirAdapter = await getAdapter(parcel.theirChain);
      const report = (err) =>
        result.errors.push({ chain: parcel.theirChain, action: 'claim', error: err, message: err?.message ?? String(err) });
      if (parcel.theirLockOutpoint?.txid) {
        try {
          const theirSpend = await theirAdapter.watchOutpointSpend({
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
            if (theirSpend.preimageHex) result.secretIsOut = true;
          }
        } catch (err) {
          report(err); // not knowing who spends their lock is no reason to hold a claim back
        }
      }
      if (!result.secretIsOut) {
        result.claimIsHeld = true;
      } else if (result.theirLockIsGone) {
        const own = parcel.claimTxs.find((tx) => tx.txid === result.theirLockSpendTxid);
        if (own) result.claimOffered = { offered: false, acceptedTxid: own.txid, confirmed: true };
      } else {
        try {
          const theirTip = await theirAdapter.getTipInfo({ anyServer: true }).catch((err) => {
            report(err); // without the height the fee waits, and the claim does not
            return null;
          });
          result.claimOffered = await offerLadder({
            key: `${hash}:claim`,
            chain: parcel.theirChain,
            txs: parcel.claimTxs,
            tipHeight: theirTip?.height ?? null,
            stepUpBlocks: CONTESTED_STEP_BLOCKS,
            mayBurnToken: true,
          });
        } catch (err) {
          report(err);
        }
      }
      if (result.secretIsOut && !parcel.secretShownAtMs) await onSecretShown?.(parcel);
    }

    // (3b) Offer signed REFUND transactions from lowest step up, from TA on: before it every node refuses them, and
    //      each try counts against the free limit of a server. Not while a block has a spend of the lock.
    //      An uncontested initiator refund (secret never revealed) waits 1 day of
    //      blocks between fee steps instead of 2 blocks (Design part 4(3)).
    if (Array.isArray(parcel.refundTxs) && parcel.refundTxs.length > 0 && !ownLockIsGone && ownTip && ownTip.medianTimePast >= parcel.ownRefundUnix) {
      const activeRefundTxs = parcel.refundTxs.filter(
        (tx) => !tx.lockTxid || tx.lockTxid === result.ownLockTxid,
      );
      const refundLadder = activeRefundTxs.length > 0 ? activeRefundTxs : parcel.refundTxs;
      const stepUpBlocks = result.secretIsOut
        ? CONTESTED_STEP_BLOCKS
        : (BLOCKS_PER_DAY[parcel.ownChain] ?? 144);
      try {
        result.refundOffered = await offerLadder({
          key: `${hash}:refund`,
          chain: parcel.ownChain,
          txs: refundLadder,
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
    if (allDeeplySpent) {
      result.settled = true;
      stepMemory.delete(`${hash}:claim`);
      stepMemory.delete(`${hash}:refund`);
      await onParcelSettled?.(parcel, 'deeply_spent');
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
    deriveChainStatus,
    resetStepMemory() { stepMemory.clear(); },
    _stepMemory: stepMemory,
  };
}
