// Legacy recovery for swaps that were ALREADY open when the L2 redesign shipped
// (Owner Decision 2: kept strictly apart, ONLY for finishing pre-existing records,
// NEVER used to create new swaps).
//
// Handles every old kind of record:
//   1. Vase <= 2.8 records: saved redeemScriptHex without keys (`withLockKeys`),
//      script without OP_SIZE 32 (`isEarlierScript`), swapId with `.` or `:`,
//      block-height CLTV locktime (< 500_000_000), or missing `lockTxid` (looked
//      up once by address).
//   2. Pre-redesign Vase 2.8.x initiator records (`role: 'initiator'`), including
//      `claimed` with `ownLockLeft: true`, `refunded` after a reorg, and `moreLocks`.
//   3. Pre-redesign Vase 2.8.x RESPONDER records (`role: 'responder'`,
//      `responder_locked` / `counterparty_claimed`): watches our responder lock
//      for a spend revealing the secret S, then automatically claims the
//      counterparty's initiator lock using fixed fee steps — or refunds our
//      responder lock after TB.

import { meetsHtlcConfirmationDepth } from '@givelotus/browser-connect/wallet';
import {
  compileLotusHtlcContract,
  deriveHtlcContract,
  findClaimableCoins,
  findLotusCoinSpend,
  inspectLotusHtlcLock,
  lotusLockClient,
  readLotusTipInfo,
  watchLotusHtlcSpend,
} from './cross-chain-utxo.js';
import {
  deriveForeignSwapKey,
  deriveSwapSecret,
} from './cross-chain-swap.js';
import {
  SWAP_LEDGER_STORAGE_KEY,
  lockCoinsOf,
  isV2Parcel,
  listLegacySwaps,
  readAllSwapEntries,
  signClaimLadder,
  signRefundLadder,
  takeBackLostLock,
  writeRawMap,
} from './swap-parcel.js';
import { swapPair } from './open-swaps.js';
import { CONTESTED_STEP_BLOCKS, refundStepBlocks } from './swap-policy.js';
import { findLockSpend, isClaimSpend, showUntilMs } from './swap-sender.js';
import { notifyWalletStateDirty } from './state-sync-bus.js';

/** The lock script of Vase until 2.8: SDK script without `OP_SIZE 32 OP_EQUALVERIFY`. */
export const EARLIER_LOCK_RE =
  /^63a820[0-9a-f]{64}8821(0[23][0-9a-f]{64})ac67(?:5[1-9a-f]|60|0[1-5](?:[0-9a-f]{2}){1,5})b17521(0[23][0-9a-f]{64})ac68$/;

/** Extract keys from a Vase <= 2.8 `redeemScriptHex` when keys were not stored separately. */
export function withLegacyLockKeys(swap) {
  if (!swap || typeof swap !== 'object') return swap;
  const keys = swap.recipientPubkeyHex ? null : EARLIER_LOCK_RE.exec(String(swap.redeemScriptHex ?? ''));
  if (!keys) return swap;
  return {
    ...swap,
    lockChain: swap.lockChain ?? swap.foreignChain,
    recipientPubkeyHex: keys[1],
    senderPubkeyHex: keys[2],
    isEarlierScript: true,
  };
}

/** Whether a legacy swap record still needs watching (never stops while lock could still be open). */
export function isLegacySwapOpen(raw) {
  if (!raw || typeof raw !== 'object' || isV2Parcel(raw)) return false;
  if (raw.legacySettledDeep === true) return false;
  if (raw.state === 'failed' || raw.state === 'created') return false;
  return Boolean(
    raw.lockTxid ||
    raw.lockId ||
    raw.lotusHtlcRoot ||
    raw.htlcAddress ||
    raw.redeemScriptHex ||
    raw.counterparty,
  );
}

function legacyKeyMatches(chain, expectedHex, key) {
  if (!expectedHex) return true;
  const clean = expectedHex.trim().toLowerCase();
  if (chain === 'lotus') {
    const xOnly = clean.length === 66 ? clean.slice(2) : clean;
    return key.xOnlyPubkeyHex === xOnly || key.publicKeyHex === clean;
  }
  return key.publicKeyHex === clean;
}

export function resolveLegacySigningKey(seed, chain, swapId, walletNetwork, expectedPubkeyHex) {
  const defaultKey = deriveForeignSwapKey(seed, chain, 'default-account', walletNetwork);
  if (legacyKeyMatches(chain, expectedPubkeyHex, defaultKey)) return defaultKey;
  const swapKey = deriveForeignSwapKey(seed, chain, swapId, walletNetwork);
  if (legacyKeyMatches(chain, expectedPubkeyHex, swapKey)) return swapKey;
  return defaultKey;
}

function parseOutpoint(lockId) {
  if (typeof lockId !== 'string') return { txid: null, vout: null };
  const m = /^([0-9a-fA-F]{64})(?::(\d+))?$/.exec(lockId.trim());
  return m ? { txid: m[1].toLowerCase(), vout: m[2] !== undefined ? Number(m[2]) : null } : { txid: null, vout: null };
}

function collectLegacyCounterparties(swap) {
  const out = [];
  if (swap.counterparty && typeof swap.counterparty === 'object') {
    out.push({ key: 'primary', cp: swap.counterparty });
  }
  if (swap.moreLocks && typeof swap.moreLocks === 'object') {
    for (const [k, cp] of Object.entries(swap.moreLocks)) {
      if (cp && typeof cp === 'object') out.push({ key: k, cp });
    }
  }
  return out;
}

export function persistLegacyPatch(swapId, patch, storage = undefined) {
  try {
    const entries = readAllSwapEntries({ storage });
    if (!entries[swapId] || isV2Parcel(entries[swapId])) return;
    entries[swapId] = { ...entries[swapId], ...patch, updatedAtMs: Date.now() };
    writeRawMap(storage ?? globalThis.localStorage, SWAP_LEDGER_STORAGE_KEY, entries);
    notifyWalletStateDirty();
  } catch {
    // Full browser storage must never stop a legacy claim or refund!
  }
}

/**
 * The coin of a lock that the record names. A transaction that waits takes its coin out of every list of unspent coins,
 * and its fee has to go up all the same. A lock holds exactly the amount of the swap.
 */
export const namedCoin = (txid, vout, amountAtoms) =>
  (txid && amountAtoms ? { txid, vout, valueAtoms: BigInt(amountAtoms), valueSats: BigInt(amountAtoms) } : null);

/** Only the user's key takes the user's lock back, so a spend that waits without the secret is their own refund. */
const isOwnRefundWaiting = (spend) => !spend.confirmed && spend.spendTxRead !== false && !spend.preimageHex;

/** The transaction in a block with which the other side took the user's lock, or null. */
const claimInBlock = (spend) => (spend.confirmed && spend.preimageHex ? spend.spendTxid : null);

/** The name of a fee ladder of a swap from before the update, the same for the site's request and for the open Vase. */
export const legacyStepKey = (swapId, kind, lockKey = '') => `legacy:${swapId}:${kind}${lockKey && `:${lockKey}`}`;

/**
 * The user who started this swap claims `cp` now: keep that lock, and that the secret may be out, before it is sent.
 * Returns the key of the lock in the record: 'primary', or its own when the record names another lock already.
 */
export function noteLegacyClaim(swapId, cp, storage) {
  const saved = readAllSwapEntries({ storage })[swapId]?.counterparty;
  const outpointOf = (lock) => (lock?.txid ? `${lock.txid}:${lock.vout ?? 0}` : lock?.lockId);
  const key = !saved || [undefined, outpointOf(cp)].includes(outpointOf(saved)) ? 'primary' : outpointOf(cp);
  const moreLocks = { ...readAllSwapEntries({ storage })[swapId]?.moreLocks, [key]: cp };
  persistLegacyPatch(swapId, { claimMayBeOut: true, ...(key === 'primary' ? { counterparty: cp } : { moreLocks }) }, storage);
  return key;
}

/**
 * Finish all pre-update legacy swap records (Vase <= 2.8, old initiator, and old
 * responder records) using fixed fee steps through `sender`.
 */
export async function syncLegacySwaps({
  seed,
  storage,
  walletNetwork = 'mainnet',
  getWallet,
  getLotusChronik,
  makeForeignClient,
  sender,
  resolveLotusDestination,
  onlyPair = null,
  needsAnother = () => null,
  now = Date.now,
}) {
  const legacyList = listLegacySwaps({ storage })
    .filter((swap) => !onlyPair || swapPair(swap) === onlyPair)
    .map(withLegacyLockKeys)
    .filter(isLegacySwapOpen);
  const refunded = [];
  const claimed = [];
  const errors = [];

  for (const swap of legacyList) {
    const swapId = swap.swapId;
    const role = swap.role ?? 'initiator';
    const lockChain = swap.lockChain ?? swap.foreignChain;
    const other = needsAnother(swap);
    if (other) {
      // Of a swap that was over before the update there is nothing to say: who opens that wallet sees it off.
      const isOver = swap.state === 'claimed' || swap.state === 'refunded';
      errors.push({ swapId, chain: lockChain, role, action: 'open', message: isOver ? '' : other.message });
      continue;
    }
    const hashLockHex = String(swap.hashLockHex ?? '').toLowerCase();
    const parsedLock = parseOutpoint(swap.lockId);
    let lockTxid = swap.lockTxid ?? parsedLock.txid ?? null;
    let lockVout = swap.lockVout ?? parsedLock.vout ?? 0;
    const refundLocktime =
      (role === 'responder' ? swap.responderRefundUnix : swap.initiatorRefundUnix) ??
      swap.locktime ??
      null;
    const isEarlierScript = Boolean(
      swap.isEarlierScript || (typeof swap.redeemScriptHex === 'string' && EARLIER_LOCK_RE.test(swap.redeemScriptHex)),
    );

    let ownLockSpentDeep = false;
    let isOwnSpendRead = false;
    let publicPreimageHex = swap.publicPreimageHex ?? null;
    let counterpartyClaimTxid = swap.counterpartyClaimTxid ?? null;
    /** Keeps which coin is claimed: while the claim waits no list of unspent coins has it. */
    const keepOutpoint = (cpKey, cp, { txid, vout }) => {
      if (cp.txid === txid && cp.vout === vout) return;
      const named = { ...cp, txid, vout };
      persistLegacyPatch(swapId, cpKey === 'primary' ? { counterparty: named } : { moreLocks: { ...readAllSwapEntries({ storage })[swapId]?.moreLocks, [cpKey]: named } }, storage);
    };

    /** The own lock is on no chain after its refund time: see `takeBackLostLock`. True once it can never be mined. */
    const takeBack = async ({ readSpend, listUnspent, tipHeight }) => {
      const lockCoins = lockCoinsOf(swap.lockInputs);
      if (lockCoins.length === 0) return false;
      const { spend, free: coins, isGone = false } = await findLockSpend(lockCoins, readSpend, listUnspent);
      if (isGone !== Boolean(swap.lockCoinGone?.isGone)) persistLegacyPatch(swapId, { lockCoinGone: { isGone, atMs: now() } }, storage);
      if (coins.length === 0) return false;
      if (spend.spent && spend.lockVout !== null) return false;
      if (spend.confirmed) return meetsHtlcConfirmationDepth(lockChain, spend.confirmations, { finalized: Boolean(spend.finalized) });
      const { secretKey, address } = resolveLegacySigningKey(seed, lockChain, swapId, walletNetwork, swap.senderPubkeyHex);
      const txid = await takeBackLostLock({
        key: legacyStepKey(swapId, 'takeBack'), chain: lockChain, network: walletNetwork, lockTxid, coins, amountAtoms: swap.amountAtoms,
        waitingTxid: spend.spendTxid, secretKey, address, getWallet, sender, tipHeight, stepUpBlocks: CONTESTED_STEP_BLOCKS,
      });
      if (txid) refunded.push({ swapId, chain: lockChain, txid, role, legacy: true });
      return false;
    };

    // ---------------------------------------------------------------------
    // Step 1: Inspect own lock (lookup by txid:vout, or address if missing
    //         as in Vase <= 2.8), extract any revealed preimage, and refund
    //         if expired (supporting both Unix timestamp and block-height CLTV).
    // ---------------------------------------------------------------------
    if (lockChain && (lockTxid || swap.htlcAddress || swap.lotusHtlcRoot || swap.redeemScriptHex)) {
      try {
        if (lockChain === 'lotus') {
          const chronik = await getLotusChronik();
          const wallet = await getWallet?.().catch(() => null);
          const compiled =
            swap.recipientPubkeyHex && swap.senderPubkeyHex && hashLockHex && refundLocktime
              ? compileLotusHtlcContract({
                  recipientPubkeyHex: swap.recipientPubkeyHex,
                  senderPubkeyHex: swap.senderPubkeyHex,
                  hashLockHex,
                  refundTimeUnix: refundLocktime,
                })
              : null;
          const root = swap.lotusHtlcRoot ?? compiled?.root ?? null;
          if (root && chronik) {
            const spend = await watchLotusHtlcSpend({
              chronik,
              root,
              txid: lockTxid,
              vout: lockVout,
              expectedHashLockHex: hashLockHex || null,
              expectedAmountAtoms: swap.amountAtoms,
            });
            counterpartyClaimTxid = claimInBlock(spend);
            if (spend.spent) {
              if (spend.preimageHex) publicPreimageHex = spend.preimageHex;
              isOwnSpendRead = spend.spendTxRead !== false;
              ownLockSpentDeep = Boolean(
                spend.confirmed &&
                  meetsHtlcConfirmationDepth('lotus', Number(spend.confirmations ?? 0), {
                    finalized: Boolean(spend.finalized),
                  }),
              );
              if (spend.confirmed && isOwnSpendRead && !spend.preimageHex) {
                persistLegacyPatch(swapId, { state: 'refunded', refundTxid: spend.spendTxid }, storage);
              }
            }
            if (!spend.spent || isOwnRefundWaiting(spend)) {
              const inspected = await inspectLotusHtlcLock({
                chronik,
                root,
                expectedAmountAtoms: swap.amountAtoms,
                txid: lockTxid,
                vout: lockTxid ? lockVout : null,
                includeTipInfo: true,
              });
              const coin = inspected.utxo ?? namedCoin(lockTxid, lockVout, swap.amountAtoms);
              if (coin) {
                lockTxid = coin.txid;
                lockVout = coin.vout;
                if (!swap.lockTxid) persistLegacyPatch(swapId, { lockTxid, lockVout }, storage);
                const tip = await readLotusTipInfo(chronik);
                const isExpired = Number.isSafeInteger(refundLocktime) && tip.medianTimePast >= refundLocktime;
                if (isExpired && !spend.spent && !inspected.utxo) {
                  ownLockSpentDeep = isOwnSpendRead = await takeBack({
                    readSpend: (input) => findLotusCoinSpend(chronik, { ...input, expectedLockRoot: root, expectedAmountAtoms: swap.amountAtoms }),
                    tipHeight: tip.height,
                  });
                } else if (isExpired && compiled) {
                  const key = resolveLegacySigningKey(seed, 'lotus', swapId, walletNetwork, swap.senderPubkeyHex);
                  const { destinationRoot } = resolveLotusDestination(wallet, walletNetwork);
                  const { txs } = signRefundLadder({
                    chain: 'lotus',
                    network: walletNetwork,
                    lockTxid,
                    lockVout,
                    amountAtoms: coin.valueAtoms,
                    refundTimeUnix: refundLocktime,
                    compiled,
                    status: tip.status,
                    secretKey: key.secretKey,
                    destinationRoot,
                  });
                  const offered = await sender.offerLadder({
                    key: legacyStepKey(swapId, 'refund'),
                    chain: 'lotus',
                    txs,
                    tipHeight: tip.height,
                    stepUpBlocks: refundStepBlocks('lotus', role === 'responder'),
                    mayBurnToken: true,
                  });
                  if (offered.acceptedTxid) {
                    refunded.push({ swapId, chain: 'lotus', txid: offered.acceptedTxid, role, legacy: true });
                  }
                }
              }
            }
          }
        } else {
          const client = makeForeignClient(lockChain);
          const htlc =
            swap.recipientPubkeyHex && swap.senderPubkeyHex && hashLockHex && refundLocktime
              ? deriveHtlcContract({
                  chain: lockChain,
                  network: walletNetwork,
                  hashLockHex,
                  recipientPubkeyHex: swap.recipientPubkeyHex,
                  senderPubkeyHex: swap.senderPubkeyHex,
                  refundTimeUnix: refundLocktime,
                  isEarlierScript,
                })
              : null;
          const address = swap.htlcAddress ?? htlc?.address ?? null;
          const redeemScript = swap.redeemScriptHex ?? htlc?.redeemScriptHex ?? null;

          // If Vase <= 2.8 record had no lockTxid, look it up by address first. Only a coin in a block that can be spent is
          // written down: anyone can send one of the same amount, and it would hide who took the lock.
          if (!lockTxid && address) {
            const found = await client.watchHtlcLock({
              address,
              expectedAmountSats: swap.amountAtoms,
              includeTipInfo: true,
            });
            if (found.utxo?.confirmed && found.isGood) {
              lockTxid = found.utxo.txid;
              lockVout = found.utxo.vout;
              persistLegacyPatch(swapId, { lockTxid, lockVout, amountAtoms: found.utxo.valueSats }, storage);
            }
          }

          const spend = await client.watchHtlcSpend({
            txid: lockTxid,
            vout: lockVout,
            address,
            expectedAmountSats: swap.amountAtoms,
            expectedHashLockHex: hashLockHex || null,
          });
          counterpartyClaimTxid = claimInBlock(spend);
          if (spend.spent) {
            if (spend.preimageHex) publicPreimageHex = spend.preimageHex;
            isOwnSpendRead = spend.spendTxRead !== false;
            ownLockSpentDeep = Boolean(
              spend.confirmed &&
                meetsHtlcConfirmationDepth(lockChain, Number(spend.confirmations ?? 0)),
            );
            if (spend.confirmed && isOwnSpendRead && !spend.preimageHex) {
              persistLegacyPatch(swapId, { state: 'refunded', refundTxid: spend.spendTxid }, storage);
            }
          }
          if (address && redeemScript && (!spend.spent || isOwnRefundWaiting(spend))) {
            const lockCheck = await client.watchHtlcLock({
              address,
              expectedAmountSats: swap.amountAtoms,
              txid: lockTxid,
              vout: lockTxid ? lockVout : null,
              includeTipInfo: true,
            });
            const coin = lockCheck.utxo ?? namedCoin(lockTxid, lockVout, swap.amountAtoms);
            if (coin) {
              lockTxid = coin.txid;
              lockVout = coin.vout;
              // Support BOTH Unix-timestamp CLTV (>= 500_000_000) and Vase <= 2.8 block-height CLTV!
              const isBlockHeightLock = Number.isSafeInteger(refundLocktime) && refundLocktime > 0 && refundLocktime < 500_000_000;
              const isExpired = isBlockHeightLock
                ? lockCheck.tipHeight >= refundLocktime
                : Number.isSafeInteger(refundLocktime) && lockCheck.medianTimePast >= refundLocktime;
              if (isExpired && !spend.spent && !lockCheck.utxo) {
                ownLockSpentDeep = isOwnSpendRead = await takeBack({
                  readSpend: (input) => client.findCoinSpend({ ...input, expectedLockAddress: address, expectedAmountAtoms: swap.amountAtoms }),
                  listUnspent: client.listUnspent && (() => client.listUnspent(resolveLegacySigningKey(seed, lockChain, swapId, walletNetwork, swap.senderPubkeyHex).address)),
                  tipHeight: lockCheck.tipHeight,
                });
              } else if (isExpired) {
                const key = resolveLegacySigningKey(seed, lockChain, swapId, walletNetwork, swap.senderPubkeyHex);
                const utxoWithToken = await client.withToken(coin);
                const { txs } = signRefundLadder({
                  chain: lockChain,
                  network: walletNetwork,
                  lockTxid,
                  lockVout,
                  amountAtoms: utxoWithToken.valueSats,
                  refundTimeUnix: refundLocktime,
                  htlcScript: redeemScript,
                  secretKey: key.secretKey,
                  destinationAddress: key.address,
                  tokenPrefix: utxoWithToken.tokenPrefix,
                });
                const offered = await sender.offerLadder({
                  key: legacyStepKey(swapId, 'refund'),
                  chain: lockChain,
                  txs,
                  tipHeight: lockCheck.tipHeight,
                  stepUpBlocks: refundStepBlocks(lockChain, role === 'responder'),
                  mayBurnToken: true,
                });
                if (offered.acceptedTxid) {
                  refunded.push({ swapId, chain: lockChain, txid: offered.acceptedTxid, role, legacy: true });
                }
              }
            }
          }
        }
      } catch (err) {
        errors.push({ swapId, chain: lockChain, role, action: 'refund', message: err?.message ?? String(err) });
      }
    }

    // ---------------------------------------------------------------------
    // Step 2: Claim counterparty locks for legacy responder records (once
    //         secret is public on chain or saved) and legacy initiator records
    //         whose claim was already started or whose secret is public.
    // ---------------------------------------------------------------------
    const counterparties = collectLegacyCounterparties(swap);
    let allCounterpartiesDeep;
    const initiatorDerivedSecret =
      role === 'initiator' && hashLockHex
        ? (() => {
            try {
              const d = deriveSwapSecret(seed, swapId);
              return d.hashLockHex === hashLockHex ? d.preimageHex : null;
            } catch {
              return null;
            }
          })()
        : null;
    // A server took the claim: the secret is out. Without its answer it may be out, and that counts only until their
    // refund time or when the chain shows it: after that time a secret that nobody has seen must stay one.
    const isSurelyOut = Boolean(publicPreimageHex || swap.pendingClaimTxid || swap.claimTxid);
    const claimSecret = publicPreimageHex || (isSurelyOut || swap.claimMayBeOut ? initiatorDerivedSecret : null);
    const claimUntilMs = (cp, spend, { askedAtMs, tip }) => (isSurelyOut || spend.preimageHex
      ? Infinity
      : showUntilMs({ refundUnix: cp.refundTimeUnix, medianTimePast: tip?.minMedianTimePast ?? tip?.medianTimePast, askedAtMs }));

    if (counterpartyClaimTxid !== (swap.counterpartyClaimTxid ?? null)) persistLegacyPatch(swapId, { counterpartyClaimTxid }, storage);
    if (publicPreimageHex && !swap.publicPreimageHex) {
      persistLegacyPatch(
        swapId,
        { publicPreimageHex, ...(role === 'responder' && swap.state === 'responder_locked' ? { state: 'counterparty_claimed' } : {}) },
        storage,
      );
    }
    if (counterparties.length > 0 && claimSecret) {
      allCounterpartiesDeep = true;
      for (const { key: cpKey, cp } of counterparties) {
        const cpChain = cp.chain;
        const cpParsed = parseOutpoint(cp.lockId);
        const cpTxid = cp.txid ?? cpParsed.txid ?? null;
        const cpVout = cp.vout ?? cpParsed.vout ?? 0;
        const cpEarlier = Boolean(cp.isEarlierScript);
        const askedAtMs = now();
        const findCoins = (client, address) => findClaimableCoins(client, {
          address, expectedAmountSats: cp.amountAtoms, expectedHashLockHex: hashLockHex, named: [{ txid: cpTxid, vout: cpVout }],
        });
        try {
          if (cpChain === 'lotus') {
            const chronik = await getLotusChronik();
            const wallet = await getWallet?.().catch(() => null);
            const compiled = compileLotusHtlcContract({
              recipientPubkeyHex: cp.recipientPubkeyHex,
              senderPubkeyHex: cp.senderPubkeyHex,
              hashLockHex: cp.hashLockHex ?? hashLockHex,
              refundTimeUnix: Number(cp.refundTimeUnix),
            });
            const spend = await watchLotusHtlcSpend({
              chronik,
              root: compiled.root,
              txid: cpTxid,
              vout: cpVout,
              expectedHashLockHex: hashLockHex,
              expectedAmountAtoms: cp.amountAtoms,
            });
            if (spend.spent && spend.confirmed) {
              const deep = meetsHtlcConfirmationDepth('lotus', Number(spend.confirmations ?? 0), {
                finalized: Boolean(spend.finalized),
              });
              if (!deep) allCounterpartiesDeep = false;
              if (isClaimSpend(spend) && cpKey === 'primary') {
                persistLegacyPatch(swapId, { state: 'claimed', claimTxid: spend.spendTxid, pendingClaimTxid: null }, storage);
              } else if (spend.spendTxRead !== false && cpKey === 'primary') {
                persistLegacyPatch(swapId, { counterpartyRefundTxid: spend.spendTxid }, storage);
              }
            } else {
              allCounterpartiesDeep = false;
              if (now() > claimUntilMs(cp, spend, { askedAtMs })) continue;
              if (swap.counterpartyRefundTxid && cpKey === 'primary') persistLegacyPatch(swapId, { counterpartyRefundTxid: null }, storage); // a reorg
              const { coins, isSure } = await findCoins(lotusLockClient({ chronik, root: compiled.root }));
              if (coins.length > 0) {
                const tip = await readLotusTipInfo(chronik);
                if (isSure) keepOutpoint(cpKey, cp, coins[0]);
                const key = resolveLegacySigningKey(seed, 'lotus', swapId, walletNetwork, cp.recipientPubkeyHex);
                const { destinationRoot } = resolveLotusDestination(wallet, walletNetwork);
                const ladders = coins.map((coin) => ({ coin, txs: signClaimLadder({
                  chain: 'lotus',
                  network: walletNetwork,
                  utxo: coin,
                  compiled,
                  status: tip.status,
                  preimageHex: claimSecret,
                  secretKey: key.secretKey,
                  destinationRoot,
                }).txs }));
                const sendUntilMs = claimUntilMs(cp, spend, { askedAtMs, tip });
                if (now() > sendUntilMs) continue;
                const offered = await sender.offerEveryClaim({ key: legacyStepKey(swapId, 'claim', cpKey), chain: 'lotus', ladders, isSure, tipHeight: tip.height, sendUntilMs });
                if (offered.acceptedTxid) {
                  claimed.push({ swapId, chain: 'lotus', txid: offered.acceptedTxid, role, legacy: true });
                }
              }
            }
          } else {
            const client = makeForeignClient(cpChain);
            const htlc = deriveHtlcContract({
              chain: cpChain,
              network: walletNetwork,
              hashLockHex: cp.hashLockHex ?? hashLockHex,
              recipientPubkeyHex: cp.recipientPubkeyHex,
              senderPubkeyHex: cp.senderPubkeyHex,
              refundTimeUnix: Number(cp.refundTimeUnix),
              isEarlierScript: cpEarlier,
            });
            const spend = await client
              .watchHtlcSpend({
                txid: cpTxid,
                vout: cpVout,
                address: htlc.address,
                expectedAmountSats: cp.amountAtoms,
                expectedHashLockHex: hashLockHex,
              })
              .catch(() => ({ spent: false })); // not knowing who spends their lock holds no claim back
            if (spend.spent && spend.confirmed) {
              const deep = meetsHtlcConfirmationDepth(cpChain, Number(spend.confirmations ?? 0));
              if (!deep) allCounterpartiesDeep = false;
              if (isClaimSpend(spend) && cpKey === 'primary') {
                persistLegacyPatch(swapId, { state: 'claimed', claimTxid: spend.spendTxid, pendingClaimTxid: null }, storage);
              } else if (spend.spendTxRead !== false && cpKey === 'primary') {
                persistLegacyPatch(swapId, { counterpartyRefundTxid: spend.spendTxid }, storage);
              }
            } else {
              allCounterpartiesDeep = false;
              if (now() > claimUntilMs(cp, spend, { askedAtMs })) continue;
              if (swap.counterpartyRefundTxid && cpKey === 'primary') persistLegacyPatch(swapId, { counterpartyRefundTxid: null }, storage); // a reorg
              const { coins, isSure } = await findCoins(client, htlc.address);
              if (coins.length > 0) {
                if (isSure) keepOutpoint(cpKey, cp, coins[0]);
                const key = resolveLegacySigningKey(seed, cpChain, swapId, walletNetwork, cp.recipientPubkeyHex);
                const ladders = await Promise.all(coins.map(async (coin) => ({ coin, txs: signClaimLadder({
                  chain: cpChain,
                  network: walletNetwork,
                  utxo: await client.withToken(coin),
                  htlcScript: htlc.redeemScript,
                  preimageHex: claimSecret,
                  secretKey: key.secretKey,
                  destinationAddress: key.address,
                }).txs })));
                // The secret is public: one server that answers is enough. Without the height the fee waits, and the claim does not.
                const tip = await (client.anyServer ?? client).getTipInfo().catch(() => null);
                const sendUntilMs = claimUntilMs(cp, spend, { askedAtMs, tip });
                if (now() > sendUntilMs) continue;
                const offered = await sender.offerEveryClaim({
                  key: legacyStepKey(swapId, 'claim', cpKey), chain: cpChain, ladders, isSure, tipHeight: tip?.height ?? null, agreedHeight: tip?.agreedHeight, sendUntilMs,
                });
                if (offered.acceptedTxid) {
                  claimed.push({ swapId, chain: cpChain, txid: offered.acceptedTxid, role, legacy: true });
                }
              }
            }
          }
        } catch (err) {
          allCounterpartiesDeep = false;
          errors.push({ swapId, chain: cpChain, role, action: 'claim', message: err?.message ?? String(err) });
        }
      }
    } else {
      // Nobody showed the secret: there is nothing to claim. If somebody did, the other side has the coins of the user, and
      // only the site knows the lock with the coins for the user (`isTaken` in open-swaps.js).
      allCounterpartiesDeep = !publicPreimageHex || swap.state === 'claimed' || Boolean(swap.claimTxid);
    }

    if (ownLockSpentDeep && isOwnSpendRead && allCounterpartiesDeep) {
      persistLegacyPatch(swapId, { legacySettledDeep: true }, storage);
    }
  }

  return { refunded, claimed, errors, now: now() };
}
