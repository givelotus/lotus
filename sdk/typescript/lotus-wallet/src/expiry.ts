/**
 * Coin expiry, and the one plan every Lotus wallet uses to keep its coins.
 *
 * Every coin has an expiry height. Until that height only the coin's own script can spend it;
 * from that height on, anyone may spend it and keep its value. A wallet therefore has to spend
 * each coin back to itself before its expiry height, which makes a new coin with a new life.
 *
 * A coin's life is set by the transaction that creates it: `minBlocks`, plus one block for
 * its indexed rent in atoms per additional block, paid from its fee share (the transaction's fee divided by the number
 * of coins it creates), up to `maxBlocks`. The three numbers and the block interval are the
 * network's; they are read from Chronik `GET /status` (`coin_lifespan`) and never assumed here.
 * A coin's own expiry height is read from Chronik too (`expiry_height` on every unspent coin),
 * which takes it from the node's record of the coin. Nothing here recomputes it.
 *
 * {@link planCoinRenewal} answers, for a set of coins at the current height: which coins need
 * renewing and by when, which transactions renew them, what each costs and how long the new
 * coin will live. Fees are priced by `./fees`, the shared fee function, at the published rate.
 */
import { LOTUS_MAX_INPUTS, lotusMoneyRange } from '@givelotus/nakamoto/lotus';
import { dustMargin, keyhashPaymentFee, type FeeParameters } from './fees.js';

/** The network's coin lifespan rule, with what turns a height into a time. */
export interface CoinLifespan {
  /** Height of the node's tip when this was read. */
  readonly height: number;
  /** Seconds the network aims to leave between blocks. */
  readonly targetBlockIntervalSeconds: number;
  /** Blocks every coin lives, whatever fee its transaction paid. */
  readonly minBlocks: number;
  /** The most blocks a coin can live. */
  readonly maxBlocks: number;
  /** Rent in atoms per block, scaled by 2^32. */
  readonly rentAtomsPerBlockQ32: bigint;
}

/** What the planner needs to know about a coin. */
export interface RenewableCoin {
  readonly txid: string;
  readonly outIdx: number;
  /** Atoms, or token units for a token coin. */
  readonly value: bigint;
  /** From Chronik. A coin without one is unconfirmed or of unknown life, and is left alone. */
  readonly expiryHeight?: number;
  /** Set for a token coin. */
  readonly tokenId?: string;
}

/**
 * The renewal rule. Lengths of time are fractions of the network's minimum lifespan or a
 * number of seconds, so the rule follows the network's parameters when they change.
 */
export interface CoinRenewalPolicy {
  /**
   * A coin is renewed once the blocks it has left are at most the network's minimum lifespan
   * divided by this. With 2, a wallet opened at least once in every half of a minimum lifespan
   * never lets a coin reach its expiry, and a coin renewed at the bare fee, which lives one
   * minimum lifespan, is not due again until half of it has passed.
   */
  readonly renewWithinMinLifespanDivisor: number;
  /** A coin with at most the minimum lifespan divided by this left is urgent. */
  readonly urgentWithinMinLifespanDivisor: number;
  /** How long a renewed coin should live, when the fee bound allows it. */
  readonly targetLifeSeconds: number;
  /**
   * A renewal's fee is never more than the value it renews divided by this. Coins that cannot
   * be renewed within it are reported as too small.
   */
  readonly maxFeeDivisor: bigint;
  /**
   * A renewal's fee is never more than this many times the fee the node asks for it. A node
   * refuses a transaction whose fee is far above what it asks (100 times, by default, on the
   * Chronik broadcast route), to protect people from mistakes; this stays under that with room
   * for the rate to move between planning and sending.
   */
  readonly maxFeeMultipleOfRequired: bigint;
  /** The most coins one renewal spends, capped at the consensus input limit. */
  readonly maxInputs: number;
}

const YEAR_SECONDS = 31_557_600; // 365.25 days

/**
 * The rule wallets use unless they have a reason not to.
 *
 * - Renew at half the minimum lifespan remaining (six months, with a one-year minimum).
 * - Urgent at one twenty-fourth remaining (about fifteen days).
 * - Aim for a five-year life. Beyond the minimum, life costs the published rent per block:
 *   at 1 atom per block and 120-second blocks that is 262,980 atoms (0.26298 XPI) a year, so
 *   five years on a one-year minimum costs 1,051,920 atoms (1.05192 XPI) for one coin.
 * - Never pay more than 2% of the value renewed, so the full five years is bought only when
 *   at least 52.596 XPI is renewed at once; less value buys proportionally less extra life.
 * - Never pay more than 90 times the fee the node asks, because the node refuses fees far above
 *   its own. The maximum depends on the current relay quote.
 * - Spend at most 50 coins in one transaction.
 */
export const COIN_RENEWAL_POLICY: CoinRenewalPolicy = Object.freeze({
  renewWithinMinLifespanDivisor: 2,
  urgentWithinMinLifespanDivisor: 24,
  targetLifeSeconds: 5 * YEAR_SECONDS,
  maxFeeDivisor: 50n,
  maxFeeMultipleOfRequired: 90n,
  maxInputs: 50,
});

/**
 * - `safe`: nothing to do yet.
 * - `due`: inside the renewal margin; renew it now.
 * - `urgent`: close to its expiry height; renew it before anything else.
 * - `expired`: at or past its expiry height. It is still the owner's until someone else
 *   spends it, which anyone now may; renew it at once.
 */
export type CoinExpiryState = 'safe' | 'due' | 'urgent' | 'expired';

export interface CoinExpiry {
  readonly expiryHeight: number;
  /** Blocks until anyone may spend the coin; zero or negative once they may. */
  readonly blocksLeft: number;
  /** `blocksLeft` at the network's block interval; an estimate, as block times vary. */
  readonly secondsLeft: number;
  /** The height from which the wallet renews the coin. */
  readonly renewFromHeight: number;
  readonly state: CoinExpiryState;
}

/** Blocks as seconds, at the network's target block interval. */
export function blocksToSeconds(blocks: number, lifespan: CoinLifespan): number {
  return blocks * lifespan.targetBlockIntervalSeconds;
}

/** The blocks a wallet renews a coin ahead of its expiry height. */
export function renewalMarginBlocks(
  lifespan: CoinLifespan,
  policy: CoinRenewalPolicy = COIN_RENEWAL_POLICY,
): number {
  return Math.floor(lifespan.minBlocks / policy.renewWithinMinLifespanDivisor);
}

/** How long a coin has left at `lifespan.height`, and whether it needs renewing. */
export function coinExpiry(
  expiryHeight: number,
  lifespan: CoinLifespan,
  policy: CoinRenewalPolicy = COIN_RENEWAL_POLICY,
): CoinExpiry {
  // A transaction built now is mined in the next block at the earliest.
  const blocksLeft = expiryHeight - (lifespan.height + 1);
  const margin = renewalMarginBlocks(lifespan, policy);
  const urgent = Math.floor(lifespan.minBlocks / policy.urgentWithinMinLifespanDivisor);
  const state: CoinExpiryState =
    blocksLeft <= 0 ? 'expired' : blocksLeft <= urgent ? 'urgent' : blocksLeft <= margin ? 'due' : 'safe';
  return {
    expiryHeight,
    blocksLeft,
    secondsLeft: blocksToSeconds(blocksLeft, lifespan),
    renewFromHeight: expiryHeight - margin - 1,
    state,
  };
}

/**
 * The blocks a coin lives when its creating transaction pays `fee` and creates `coinCount`
 * coins. A way to show what a fee buys before paying it; a confirmed coin's real expiry height
 * always comes from Chronik.
 */
export function coinLifeBlocks(fee: bigint, coinCount: number, lifespan: CoinLifespan): number {
  if (coinCount < 1) return 0;
  const extra = ((fee / BigInt(coinCount)) << 32n) / lifespan.rentAtomsPerBlockQ32;
  const room = BigInt(lifespan.maxBlocks - lifespan.minBlocks);
  return lifespan.minBlocks + Number(extra > room ? room : extra);
}

/** One transaction that spends `inputs` into a single new coin of the wallet's own. */
export interface CoinRenewalTransaction<C extends RenewableCoin> {
  readonly inputs: readonly C[];
  /** Total atoms of the coins spent. */
  readonly value: bigint;
  /** The fee the node asks for this transaction at the published rate. */
  readonly requiredFee: bigint;
  /** The fee to pay: the required fee, plus what buys the new coin a longer life. */
  readonly fee: bigint;
  /** Atoms of the new coin: `value - fee`. */
  readonly outputValue: bigint;
  /** Blocks the new coin will live, counted from the block that confirms it. */
  readonly lifeBlocks: number;
  /** `lifeBlocks` at the network's block interval. */
  readonly lifeSeconds: number;
  /** The most pressing state among the coins spent. */
  readonly state: Exclude<CoinExpiryState, 'safe'>;
  /** The earliest expiry height among the coins spent. */
  readonly earliestExpiryHeight: number;
}

export interface CoinRenewalPlan<C extends RenewableCoin> {
  /** Every coin that needs renewing now, soonest expiry first, with how long it has. */
  readonly due: readonly { readonly coin: C; readonly expiry: CoinExpiry }[];
  /** The transactions that renew them, most pressing first. Empty when nothing is due. */
  readonly transactions: readonly CoinRenewalTransaction<C>[];
  /**
   * Coins that need renewing but whose renewal would cost more than the fee bound allows.
   * They are left alone; the wallet tells the user.
   */
  readonly tooSmall: readonly { readonly coin: C; readonly expiry: CoinExpiry }[];
  /**
   * Token coins that need renewing. They are never renewed automatically: a token coin holds
   * no XPI, so its renewal would be paid from the user's XPI for something a wallet cannot
   * value, and anyone can send a wallet tokens.
   */
  readonly tokens: readonly { readonly coin: C; readonly expiry: CoinExpiry }[];
  /**
   * The height from which the next coin that is safe today will need renewing; `undefined`
   * when no coin is waiting.
   */
  readonly nextRenewalHeight: number | undefined;
}

/**
 * Which coins need renewing and by when, and the transactions that renew them.
 *
 * `coins` are the wallet's spendable confirmed coins; coins without an expiry height or of
 * value 0 are ignored. `rates` holds the node's fee parameters from the same tip. Each
 * transaction spends up to `policy.maxInputs` due coins into one new coin, within the
 * transaction amount limit. The coins are assumed to be ordinary keyhash coins, which is what
 * every wallet address receives.
 */
export function planCoinRenewal<C extends RenewableCoin>(params: {
  readonly coins: readonly C[];
  readonly lifespan: CoinLifespan;
  readonly rates: FeeParameters;
  readonly policy?: CoinRenewalPolicy;
}): CoinRenewalPlan<C> {
  const { coins, lifespan, rates } = params;
  const policy = params.policy ?? COIN_RENEWAL_POLICY;
  if (policy.maxInputs < 1) throw new RangeError('A renewal spends at least one coin');
  const maxInputs = Math.min(policy.maxInputs, LOTUS_MAX_INPUTS);
  if (lifespan.minBlocks < 1 || lifespan.maxBlocks < lifespan.minBlocks || lifespan.rentAtomsPerBlockQ32 < 1n)
    throw new RangeError('Coin lifespan parameters are out of range');

  const due: { coin: C; expiry: CoinExpiry }[] = [];
  const tokens: { coin: C; expiry: CoinExpiry }[] = [];
  let nextRenewalHeight: number | undefined;
  for (const coin of coins) {
    // A coin of value 0 is a copy of a token that anyone can send: nothing in it can be lost or renewed.
    if (coin.expiryHeight === undefined || coin.value === 0n) continue;
    const expiry = coinExpiry(coin.expiryHeight, lifespan, policy);
    if (expiry.state === 'safe') {
      if (nextRenewalHeight === undefined || expiry.renewFromHeight < nextRenewalHeight)
        nextRenewalHeight = expiry.renewFromHeight;
      continue;
    }
    (coin.tokenId ? tokens : due).push({ coin, expiry });
  }
  const soonest = (a: { expiry: CoinExpiry }, b: { expiry: CoinExpiry }) =>
    a.expiry.expiryHeight - b.expiry.expiryHeight;
  due.sort(soonest);
  tokens.sort(soonest);

  // Largest first, so that small coins can ride with large ones.
  const byValue = [...due].sort((a, b) => (a.coin.value === b.coin.value ? 0 : a.coin.value > b.coin.value ? -1 : 1));
  if (byValue.some(({ coin }) => !lotusMoneyRange(coin.value))) {
    throw new RangeError('A renewal input is outside the consensus amount range');
  }
  const targetBlocks = Math.min(
    lifespan.maxBlocks,
    Math.max(lifespan.minBlocks, Math.floor(policy.targetLifeSeconds / lifespan.targetBlockIntervalSeconds)),
  );
  const targetFee = (BigInt(targetBlocks - lifespan.minBlocks) * lifespan.rentAtomsPerBlockQ32 + (1n << 32n) - 1n) >> 32n;
  const minimumOutput = rates.dustLimitAtoms + dustMargin(rates.dustLimitAtoms);
  const rank = { expired: 0, urgent: 1, due: 2 } as const;
  const transactions: CoinRenewalTransaction<C>[] = [];
  const tooSmall: { coin: C; expiry: CoinExpiry }[] = [];
  for (let at = 0; at < byValue.length;) {
    let end = at + 1;
    let value = byValue[at]!.coin.value;
    while (end < byValue.length && end - at < maxInputs) {
      const extendedValue = value + byValue[end]!.coin.value;
      if (!lotusMoneyRange(extendedValue)) break;
      value = extendedValue;
      end += 1;
    }
    const group = byValue.slice(at, end);
    at = end;
    const requiredFee = keyhashPaymentFee(group.length, 1, rates);
    const policyLimit = value / policy.maxFeeDivisor;
    const outputLimit = value - minimumOutput;
    const maxFee = policyLimit < outputLimit ? policyLimit : outputLimit;
    if (requiredFee > maxFee) {
      tooSmall.push(...group);
      continue;
    }
    // One new coin, so the whole fee is its fee share.
    const wanted = targetFee > requiredFee ? targetFee : requiredFee;
    const nodeLimit = requiredFee * policy.maxFeeMultipleOfRequired;
    const bounded = wanted > maxFee ? maxFee : wanted;
    const fee = bounded > nodeLimit ? nodeLimit : bounded;
    const lifeBlocks = coinLifeBlocks(fee, 1, lifespan);
    transactions.push({
      inputs: group.map((row) => row.coin),
      value,
      requiredFee,
      fee,
      outputValue: value - fee,
      lifeBlocks,
      lifeSeconds: blocksToSeconds(lifeBlocks, lifespan),
      state: group
        .map((row) => row.expiry.state as Exclude<CoinExpiryState, 'safe'>)
        .reduce((a, b) => (rank[a] <= rank[b] ? a : b)),
      earliestExpiryHeight: Math.min(...group.map((row) => row.expiry.expiryHeight)),
    });
  }
  transactions.sort((a, b) => a.earliestExpiryHeight - b.earliestExpiryHeight);
  tooSmall.sort(soonest);
  return { due, transactions, tooSmall, tokens, nextRenewalHeight };
}
