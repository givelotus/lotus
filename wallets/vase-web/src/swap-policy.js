// Swap policy constants and fixed fee-step calculations for cross-chain HTLC swaps.
//
// =============================================================================
// WAITING FOR OWNER CONFIRMATION (listed in proof/L2.json -> ownerMustConfirm)
//
// The three numbers below are the L2 redesign proposals and have NOT yet been
// confirmed by the owner. Keep all three here in one place until confirmed:
//   1. COUNTERPARTY_REFUND_WINDOW_SECONDS (24 hours): how long after start the
//      other side may take its coins back.
//   2. SECRET_REVEAL_CUTOFF_SECONDS (6 hours): Vase stops showing the secret
//      this long before the other side's refund time.
//   3. MAX_FEE_SHARE (1/2 of the coin) and fixed fee ceilings:
//      - Bitcoin: 3, 9, 27, 81, 243, 729, 2,187 sat/vB (max 2,187 sat/vB).
//      - Lotus, Bitcoin Cash, eCash, Dogecoin: 10x and 100x the normal fee
//        (never more than 100x the normal fee, and never more than half of the coin).
// =============================================================================

export const UNCONFIRMED_SWAP_POLICY = Object.freeze({
  /** Proposal awaiting owner confirmation: other side may refund 24 hours after start. */
  counterpartyRefundWindowSeconds: 24 * 3600,
  /** Proposal awaiting owner confirmation: Vase shows the secret until 6 hours before TB. */
  secretRevealCutoffSeconds: 6 * 3600,
  /** Proposal awaiting owner confirmation: at most half of a coin may go to network fees. */
  maxFeeShareNumerator: 1n,
  maxFeeShareDenominator: 2n,
  /** Proposal awaiting owner confirmation: fixed Bitcoin fee steps (sat/vB), capped at 2,187 sat/vB. */
  bitcoinFeeStepsSatPerVbyte: Object.freeze([3n, 9n, 27n, 81n, 243n, 729n, 2187n]),
  /** Proposal awaiting owner confirmation: fixed fee multipliers on Lotus, BCH, eCash, Dogecoin. */
  otherChainFeeMultipliers: Object.freeze([10n, 100n]),
});

/** On these chains a higher fee step replaces the transaction that waits, and with it whatever spends its coins. */
export const REPLACING_CHAINS = Object.freeze(['bitcoin', 'dogecoin']);

/** Approximate blocks per day per chain (used for uncontested initiator refund step-up). */
export const BLOCKS_PER_DAY = Object.freeze({
  lotus: 720,
  bitcoin: 144,
  bitcoincash: 144,
  ecash: 144,
  dogecoin: 1440,
});

/** Blocks to wait before stepping up a contested claim/refund transaction. */
export const CONTESTED_STEP_BLOCKS = 2;

/**
 * Blocks between two fee steps of a refund, whoever asks for it: a site that asks again and again must not make the
 * user pay more. Only when the other side can take the coin too is there a hurry, and otherwise a step waits a day.
 */
export const refundStepBlocks = (chain, isContested) => (isContested ? CONTESTED_STEP_BLOCKS : (BLOCKS_PER_DAY[chain] ?? 144));

/** While one server refuses a step and another one is silent, the fee goes up by one step in this time. */
export const SILENT_SERVER_STEP_MS = 60_000;

/** So old a parcel has to be before the sender drops one that can never end. Never one whose own lock is unspent. */
export const PARCEL_MAX_AGE_MS = 365 * 24 * 3600 * 1000;

/**
 * Exact deterministic transaction sizes (vbytes / bytes) and normal relay fee rates
 * for foreign UTXO chains. Keeping these fixed ensures every device constructs
 * identical fee steps and outputs without asking a fee server.
 */
export const FOREIGN_TX_SPECS = Object.freeze({
  bitcoin: Object.freeze({
    claimVbytes: 144n,
    refundVbytes: 136n,
    normalSatPerByte: 1n,
    minRelaySatPerByte: 1n,
    dustSats: 546n,
  }),
  bitcoincash: Object.freeze({
    claimVbytes: 313n,
    refundVbytes: 280n,
    normalSatPerByte: 1n,
    minRelaySatPerByte: 1n,
    dustSats: 546n,
  }),
  ecash: Object.freeze({
    claimVbytes: 313n,
    refundVbytes: 280n,
    normalSatPerByte: 1n,
    minRelaySatPerByte: 1n,
    dustSats: 546n,
  }),
  dogecoin: Object.freeze({
    claimVbytes: 313n,
    refundVbytes: 280n,
    // Dogecoin Core 1.14.6 recommended fee is 0.01 DOGE/kB (1,000 koinu/B);
    // 10x = 10,000 koinu/B (~0.03 DOGE), 100x = 100,000 koinu/B (~0.31 DOGE).
    normalSatPerByte: 1_000n,
    minRelaySatPerByte: 100n,
    dustSats: 1_000_000n,
  }),
});

/**
 * Compute the fixed, capped fee steps for a foreign-chain HTLC claim or refund.
 *
 * Rules (Design part 3):
 * - Bitcoin: 7 steps [3, 9, 27, 81, 243, 729, 2187] sat/vB.
 * - BCH, eCash, Dogecoin: 2 steps [10x, 100x] the normal fee.
 * - No step exceeds half of the coin (or leaves less than dust). A step that would
 *   exceed half of the coin is cut to half, and all higher steps are omitted.
 */
export function computeFixedForeignFeeSteps({ chain, txKind = 'claim', coinValueSats }) {
  const spec = FOREIGN_TX_SPECS[chain];
  if (!spec) throw new TypeError(`Unsupported foreign swap chain: ${String(chain)}`);
  const value = typeof coinValueSats === 'bigint' ? coinValueSats : BigInt(coinValueSats);
  const vbytes = txKind === 'refund' ? spec.refundVbytes : spec.claimVbytes;
  const minRelayFee = vbytes * spec.minRelaySatPerByte;

  const rawRates =
    chain === 'bitcoin'
      ? UNCONFIRMED_SWAP_POLICY.bitcoinFeeStepsSatPerVbyte
      : UNCONFIRMED_SWAP_POLICY.otherChainFeeMultipliers.map((m) => spec.normalSatPerByte * m);

  const halfCoin =
    (value * UNCONFIRMED_SWAP_POLICY.maxFeeShareNumerator) /
    UNCONFIRMED_SWAP_POLICY.maxFeeShareDenominator;
  const leavesDust = value > spec.dustSats ? value - spec.dustSats : 0n;
  const cap = halfCoin < leavesDust ? halfCoin : leavesDust;

  const steps = [];
  for (const rate of rawRates) {
    const rawFee = vbytes * rate;
    if (rawFee <= cap) {
      if (steps.length === 0 || rawFee > steps[steps.length - 1].feeAtoms) {
        steps.push({ feeAtoms: rawFee, feeRate: rate });
      }
    } else {
      if (cap > 0n && value - cap >= spec.dustSats && (steps.length === 0 || cap > steps[steps.length - 1].feeAtoms)) {
        steps.push({ feeAtoms: cap, feeRate: (cap + vbytes - 1n) / vbytes, cappedAtHalf: true });
      }
      break;
    }
  }

  const never = value - minRelayFee < spec.dustSats || steps.length === 0;
  const firstFee = steps[0]?.feeAtoms ?? 0n;
  const lastFee = steps[steps.length - 1]?.feeAtoms ?? 0n;
  return {
    steps,
    dustAtoms: spec.dustSats,
    minRelayFeeAtoms: minRelayFee,
    never,
    belowMinRelay: !never && firstFee < minRelayFee,
    normalFeeAtoms: firstFee,
    maxFeeAtoms: lastFee,
    normalPayoutAtoms: value > firstFee ? value - firstFee : 0n,
    minPayoutAtoms: value > lastFee ? value - lastFee : 0n,
  };
}

/**
 * Compute the 2 fixed, capped fee steps (10x and 100x normal fee) for a Lotus HTLC
 * claim or refund, given the normal fee measured by `planLotusHtlcSpend`.
 */
export function computeFixedLotusFeeSteps({ coinValueAtoms, normalFeeAtoms, dustLimitAtoms }) {
  const value = typeof coinValueAtoms === 'bigint' ? coinValueAtoms : BigInt(coinValueAtoms);
  const normal = typeof normalFeeAtoms === 'bigint' ? normalFeeAtoms : BigInt(normalFeeAtoms);
  const dust = typeof dustLimitAtoms === 'bigint' ? dustLimitAtoms : BigInt(dustLimitAtoms);

  const halfCoin =
    (value * UNCONFIRMED_SWAP_POLICY.maxFeeShareNumerator) /
    UNCONFIRMED_SWAP_POLICY.maxFeeShareDenominator;
  const leavesDust = value > dust ? value - dust : 0n;
  const cap = halfCoin < leavesDust ? halfCoin : leavesDust;

  const steps = [];
  for (const mult of UNCONFIRMED_SWAP_POLICY.otherChainFeeMultipliers) {
    const rawFee = normal * mult;
    if (rawFee <= cap) {
      if (steps.length === 0 || rawFee > steps[steps.length - 1].feeAtoms) {
        steps.push({ feeAtoms: rawFee, multiplier: mult });
      }
    } else {
      if (cap > 0n && value - cap >= dust && (steps.length === 0 || cap > steps[steps.length - 1].feeAtoms)) {
        steps.push({ feeAtoms: cap, multiplier: mult, cappedAtHalf: true });
      }
      break;
    }
  }

  const never = value - normal < dust || steps.length === 0;
  const firstFee = steps[0]?.feeAtoms ?? 0n;
  const lastFee = steps[steps.length - 1]?.feeAtoms ?? 0n;
  return {
    steps,
    dustAtoms: dust,
    minRelayFeeAtoms: normal,
    never,
    belowMinRelay: !never && firstFee < normal,
    normalFeeAtoms: firstFee,
    maxFeeAtoms: lastFee,
    normalPayoutAtoms: value > firstFee ? value - firstFee : 0n,
    minPayoutAtoms: value > lastFee ? value - lastFee : 0n,
  };
}
