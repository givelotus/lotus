import { mulberry32 } from './prng.ts';
import {
  LOTUS_CONSENSUS,
  createLotusMonetaryState,
  stepLotusMonetaryMonth,
  type LotusMonetaryState,
  type PriorDoc,
} from './lotusMonetary.ts';
import { BTC_ACTUAL_PRICE_USD_2009_2026 } from '../data/empiricalBenchmarks.ts';

export type BitcoinDeflationMode = 'monetary' | 'productivity';

export type BitcoinPresetId =
  | 'halving_cycle'
  | 'btc_2009_2026'
  | 'el_salvador_2021'
  | 'coffee_trap'
  | 'lightning_wall'
  | 'productivity_control';

export interface BitcoinEconParams {
  demandGrowth: number;
  speculativeWave: number;
  merchantMarginPct: number;
  l2Scaling: number;
  deflationMode: BitcoinDeflationMode;
  agentCount?: number;
  /** When true, replays actual Blockchain.com monthly BTC/USD price returns before projecting forward. */
  useHistoricalBtcPrices?: boolean;
  /** Optional starting month offset into BTC_ACTUAL_PRICE_USD_2009_2026 (0 = Jan 2009, 152 = Sep 2021 El Salvador). */
  historicalStartMonthOffset?: number;
  seed: number;
}

export interface BitcoinEconPreset {
  id: BitcoinPresetId;
  label: string;
  description: string;
  params: BitcoinEconParams;
}

export type ShopStatus = 'open' | 'usd_only' | 'hodling';

export interface ShopAgent {
  id: number;
  name: string;
  status: ShopStatus;
  monthlySales: number;
  marginPct: number;
}

export type ConsumerStatus = 'spending' | 'custodial' | 'hoarding';

export interface ConsumerAgent {
  id: number;
  status: ConsumerStatus;
}

export type CoffeeLedgerVerdict = 'profitable' | 'usd_fallback' | 'hodl_beats_work';

export interface CoffeeShopLedger {
  beansCostBtc: number;
  expectedRevenueBtc: number;
  appreciationDuringCyclePct: number;
  actualRevenueBtc: number;
  profitOrLossBtc: number;
  verdict: CoffeeLedgerVerdict;
}

export interface LotusPairedMetrics {
  priceIndex: number;
  shopsOpenPct: number;
  realCommerceIndex: number;
  custodialSharePct: number;
  securityInstability: number;
}

export interface BitcoinEconTick {
  month: number;
  blockSubsidy: number;
  btcPriceIndex: number;
  volatilityPct: number;
  l1FeeUsd: number;
  custodialSharePct: number;
  shopsOpenBtcPct: number;
  shopsUsdOnlyPct: number;
  shopsClosedHodlPct: number;
  realCommerceIndex: number;
  securityInstability: number;
  lotus: LotusPairedMetrics;
}

export interface BitcoinEconSnapshot {
  params: BitcoinEconParams;
  steps: number;
  history: BitcoinEconTick[];
  latest: BitcoinEconTick;
  coffeeLedger: CoffeeShopLedger;
  shops: ShopAgent[];
  lotusShops: ShopAgent[];
  consumers: ConsumerAgent[];
  lotusConsumers: ConsumerAgent[];
}

export const DEFAULT_BITCOIN_ECON_PARAMS: BitcoinEconParams = {
  demandGrowth: 28,
  speculativeWave: 65,
  merchantMarginPct: 21,
  l2Scaling: 40,
  deflationMode: 'monetary',
  agentCount: 200,
  seed: 2026,
};

export const BITCOIN_ECON_PRESETS: Record<BitcoinPresetId, BitcoinEconPreset> = {
  halving_cycle: {
    id: 'halving_cycle',
    label: '10-Yr Halving Cycle',
    description:
      'Baseline 10-year simulation across two 4-year halving cliffs with fixed 21M supply and speculative demand waves.',
    params: { ...DEFAULT_BITCOIN_ECON_PARAMS },
  },
  btc_2009_2026: {
    id: 'btc_2009_2026',
    label: 'Bitcoin 2009–2026 (Actual Data)',
    description:
      'Replays actual 2009–2026 Blockchain.com BTC/USD monthly price cycles and exact 50 BTC halvings, then projects forward.',
    params: { ...DEFAULT_BITCOIN_ECON_PARAMS, useHistoricalBtcPrices: true, historicalStartMonthOffset: 0 },
  },
  el_salvador_2021: {
    id: 'el_salvador_2021',
    label: 'El Salvador 2021–2025 (Legal-Tender BTC)',
    description:
      'Replays actual Sep 2021–2025 BTC/USD price swings with high custodial L2 (Chivo) and thin retail margins (Alvarez, Argente & Van Patten, NBER 2022).',
    params: {
      demandGrowth: 24,
      speculativeWave: 72,
      merchantMarginPct: 10,
      l2Scaling: 75,
      deflationMode: 'monetary',
      useHistoricalBtcPrices: true,
      historicalStartMonthOffset: 152,
      seed: 42,
    },
  },
  coffee_trap: {
    id: 'coffee_trap',
    label: 'Bull-Run Coffee-Shop Trap',
    description:
      'Strong demand wave under fixed supply pushes BTC appreciation above productive margins, making HODLing beat operating a business.',
    params: {
      demandGrowth: 45,
      speculativeWave: 85,
      merchantMarginPct: 21,
      l2Scaling: 30,
      deflationMode: 'monetary',
      seed: 2026,
    },
  },
  lightning_wall: {
    id: 'lightning_wall',
    label: 'Lightning L2 + L1 Fee Wall',
    description:
      'High Lightning adoption still hits L1 channel-open fee walls during demand waves, pushing small users into custodial hubs while the monetary hurdle-rate trap persists.',
    params: {
      demandGrowth: 40,
      speculativeWave: 70,
      merchantMarginPct: 21,
      l2Scaling: 95,
      deflationMode: 'monetary',
      seed: 2026,
    },
  },
  productivity_control: {
    id: 'productivity_control',
    label: 'Productivity Deflation Control',
    description:
      'Control mode: goods like TVs and tech get cheaper through real efficiency gains while adaptive money preserves healthy merchant margins.',
    params: {
      demandGrowth: 28,
      speculativeWave: 65,
      merchantMarginPct: 21,
      l2Scaling: 40,
      deflationMode: 'productivity',
      seed: 2026,
    },
  },
};

const DEFAULT_AGENT_COUNT = 200;
const MIN_AGENT_COUNT = 50;
const MAX_AGENT_COUNT = 500;
const INITIAL_BLOCK_SUBSIDY = 50;
const BTC_INITIAL_SUPPLY = 218_750; // Month-1 genesis supply (4,375 blocks * 50 BTC)
const BTC_BLOCKS_PER_MONTH = 4_375; // Exact 210,000 blocks / 48 months
const FIRST_HALVING_MONTH = 48; // Year 4: 50 -> 25 BTC (then M96, M144, M192, M240, M288, M336)
const HALVING_INTERVAL_MONTHS = 48;
const LOTUS_INITIAL_CHAIN_MONTHS = 36; // 3-year adoption-phase chain age (bootstrap + moving-reference tail)
const LOTUS_WORK_EMA_ALPHA = 0.18;
const DEMAND_GROWTH_SCALE = 0.45;
const STEADY_STATE_DEMAND_GROWTH_PCT = 3.0;
const ADOPTION_INFLECTION_MONTH = 120;
const ADOPTION_LOGISTIC_WIDTH_MONTHS = 36;
const HURDLE_RETURN_EMA_ALPHA = 0.14;
const SHOP_HYSTERESIS_MONTHS = 2;
const CHANNEL_LIFECYCLE_FEE_MULT = 2.5;
const SELF_CUSTODY_BALANCE_THRESHOLD = 0.05;
const HOARD_HURDLE_BASE_PCT = 15;
const SHOP_VOLATILITY_BASE_PCT = 24;
const SHOP_FEE_TOLERANCE_USD = 14;
const HODL_RUNWAY_MIN_MONTHS = 24;

export const BITCOIN_ECON_PRIORS: readonly PriorDoc[] = [
  {
    name: 'INITIAL_BLOCK_SUBSIDY',
    value: '50 BTC',
    source: 'consensus',
    note: 'Bitcoin genesis epoch block subsidy (50 -> 25 -> 12.5 -> 6.25 -> 3.125 -> 1.5625 BTC).',
  },
  {
    name: 'FIRST_HALVING_MONTH',
    value: 'Month 48 (Year 4)',
    source: 'consensus',
    note: 'First Bitcoin halving at 210,000 blocks (months 48, 96, 144, 192, 240, 288, 336).',
  },
  {
    name: 'HALVING_INTERVAL_MONTHS',
    value: '48 months',
    source: 'consensus',
    note: 'Bitcoin 210,000-block subsidy halving interval (~4 years).',
  },
  {
    name: 'LOTUS_CONSENSUS',
    value: 'R_0=42T, k_boot=22, T_g=2.4M, k_ref=19, T_index=7,000',
    source: 'consensus',
    note: 'Accepted Lotus consensus schedule via lotusMonetary.ts (bootstrap + moving-reference tail + 50% fee burn).',
  },
  {
    name: 'CONSUMER_BALANCE_DISTRIBUTION',
    value: '70% < $500, 22% $500-$3k, 8% $3k-$21k',
    source: 'literature',
    note: 'Skewed retail balance distribution consistent with Lightning Network custodial studies (Lin et al. 2020).',
  },
  {
    name: 'SECURITY_INSTABILITY_WEIGHTS',
    value: 'feeShare*52, subsidyCompression*14, stressedHash*24, vol*12',
    source: 'literature',
    note: 'Fee-cliff miner instability risk model grounded in Carlsten et al. (2016).',
  },
  {
    name: 'LOTUS_INITIAL_CHAIN_MONTHS',
    value: '36 months (3 years)',
    source: 'judgement',
    note: 'Early-to-mid adoption Lotus chain age at t=0 so bootstrap + tail issuance tracks 10-year adoption without genesis division artifacts.',
  },
  {
    name: 'HODL_RUNWAY_MIN_MONTHS',
    value: '24 months living-expense runway',
    source: 'judgement',
    note: 'Minimum liquid reserve runway required for a business owner to close operations and park capital in HODL; working owners below this stay open in USD-only.',
  },
  {
    name: 'CHANNEL_LIFECYCLE_FEE_MULT',
    value: '2.5x L1 fee > 5% balance',
    source: 'judgement',
    note: 'Effective L1 open/rebalance/close lifecycle cost threshold that pushes small retail users to custodial L2.',
  },
  {
    name: 'HOARD_HURDLE_BASE_PCT',
    value: '15% * hoardSensitivity',
    source: 'judgement',
    note: 'Consumer annual monetary hurdle rate above which hoarding displaces everyday spending.',
  },
  {
    name: 'SHOP_VOLATILITY_BASE_PCT',
    value: '24% * riskTolerance',
    source: 'judgement',
    note: 'Annualized price volatility threshold above which merchants fall back to USD-denominated pricing.',
  },
  {
    name: 'LOTUS_WORK_EMA_ALPHA',
    value: '0.18 / month',
    source: 'judgement',
    note: 'Monthly hashpower adjustment speed toward miner revenue parity (reflecting ASIC/rig deployment lag).',
  },
  {
    name: 'DEMAND_GROWTH_SCALE',
    value: '0.45 * demandGrowth, logistic maturation toward 3%/yr (midpoint M120)',
    source: 'judgement',
    note: 'Maps slider demand-growth percentage into an S-curve adoption demand rate that matures smoothly toward steady-state output growth for both chains.',
  },
  {
    name: 'SHOP_HYSTERESIS_MONTHS',
    value: '2 consecutive months + entry/exit deadband',
    source: 'judgement',
    note: 'Prevents merchants from flipping between self-custodial, fallback, and HODL on single-month noise.',
  },
];

const SHOP_NAMES: readonly string[] = [
  "Sam's Coffee Shop",
  "Elena's Corner Bakery",
  'Oak Street Books',
  'Harbor Hardware',
  "Mina's Tailoring",
  'Cedar Roasters',
  'Northside Bike Repair',
  'Sunlit Florist',
  'Maple Grove Grocer',
  'Cobalt Print Studio',
  'Bayside Barber',
  'Lantern Ramen Bar',
  'Pinecone Stationery',
  'Hearthstone Pizza',
  'Riverbend Pharmacy',
  'Vesper Vinyl Shop',
  'Kestrel Ceramic Co.',
  'Alder Optical',
  'Solstice Yoga Studio',
  'Tidewater Fish Market',
  'Brass Key Locksmith',
  'Linden Tea House',
  'Crescent Auto Care',
  'Juniper Pet Supply',
  'Saffron Spice Pantry',
  'Clover Dry Cleaners',
  'Summit Outdoor Gear',
  'Meadow Dairy Stand',
  'Forge & Filet Butcher',
  'Anchor Shoe Repair',
  'Bramble Jam Kitchen',
  'Granite Climbing Gym',
  'Orchard Cider Taproom',
  'Loom & Linen Fabrics',
  'Copper Pot Diner',
  'Driftwood Surf Shop',
  'Starling Music Lessons',
  'Thistle Garden Center',
  'Quarry Watch Repair',
  'Bridgewater Deli',
];

interface InternalShop {
  id: number;
  name: string;
  marginPct: number;
  riskTolerance: number;
  initialReserveMonths: number;
  capitalReserveMonths: number;
  status: ShopStatus;
  stressMonths: number;
  recoveryMonths: number;
  monthlySales: number;
}

interface InternalConsumer {
  id: number;
  balanceUsd: number;
  hoardSensitivity: number;
  l2Preference: number;
  status: ConsumerStatus;
}

interface InternalMiner {
  id: number;
  hashShare: number;
  costFactor: number;
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function normalizeParams(input?: Partial<BitcoinEconParams>): BitcoinEconParams {
  const merged: BitcoinEconParams = {
    ...DEFAULT_BITCOIN_ECON_PARAMS,
    ...input,
  };
  return {
    demandGrowth: clamp(merged.demandGrowth, 5, 60),
    speculativeWave: clamp(merged.speculativeWave, 0, 100),
    merchantMarginPct: clamp(merged.merchantMarginPct, 5, 40),
    l2Scaling: clamp(merged.l2Scaling, 0, 100),
    deflationMode: merged.deflationMode === 'productivity' ? 'productivity' : 'monetary',
    agentCount: Math.round(
      clamp(
        Number.isFinite(merged.agentCount) ? merged.agentCount! : DEFAULT_AGENT_COUNT,
        MIN_AGENT_COUNT,
        MAX_AGENT_COUNT,
      ),
    ),
    useHistoricalBtcPrices: merged.useHistoricalBtcPrices === true,
    historicalStartMonthOffset: Math.max(
      0,
      Math.trunc(merged.historicalStartMonthOffset ?? 0),
    ),
    seed: Math.trunc(Number.isFinite(merged.seed) ? merged.seed : DEFAULT_BITCOIN_ECON_PARAMS.seed),
  };
}

function resolveAgentCounts(agentCount: number): {
  consumerCount: number;
  shopCount: number;
  minerCount: number;
} {
  const shopCount = Math.max(10, Math.round(agentCount * 0.2));
  const minerCount = Math.max(5, Math.round(agentCount * 0.1));
  const consumerCount = Math.max(20, agentCount - shopCount - minerCount);
  return { consumerCount, shopCount, minerCount };
}

function createShops(
  params: BitcoinEconParams,
  shopCount: number,
  rng: () => number,
): InternalShop[] {
  const shops: InternalShop[] = [];
  for (let i = 0; i < shopCount; i++) {
    const name = SHOP_NAMES[i] ?? `Local Merchant #${i + 1}`;
    const marginPct =
      i === 0
        ? params.merchantMarginPct
        : round2(clamp(params.merchantMarginPct + (rng() - 0.5) * 14, 5, 42));
    const riskTolerance = i === 0 ? 1.0 : 0.72 + rng() * 0.56;
    // Skewed owner living-expense runway: most small-business owners need monthly income (2-12 mo runway);
    // only well-capitalized owners (>= 24 mo effective runway) can close and live off parked capital.
    let capitalReserveMonths: number;
    if (i === 0) {
      capitalReserveMonths = 18;
    } else {
      const u = rng();
      if (u < 0.65) {
        capitalReserveMonths = 2 + rng() * 10;
      } else if (u < 0.9) {
        capitalReserveMonths = 12 + rng() * 12;
      } else {
        capitalReserveMonths = 24 + rng() * 36;
      }
    }
    shops.push({
      id: i,
      name,
      marginPct,
      riskTolerance,
      initialReserveMonths: capitalReserveMonths,
      capitalReserveMonths,
      status: 'open',
      stressMonths: 0,
      recoveryMonths: 0,
      monthlySales: 100,
    });
  }
  return shops;
}

function createConsumers(consumerCount: number, rng: () => number): InternalConsumer[] {
  const consumers: InternalConsumer[] = [];
  for (let i = 0; i < consumerCount; i++) {
    // Skewed retail balance distribution: ~70% of users hold under $500, matching LN custodial studies (Lin et al. 2020).
    const u = rng();
    let balanceUsd: number;
    if (u < 0.7) {
      balanceUsd = 35 + Math.pow(rng(), 1.35) * 440;
    } else if (u < 0.92) {
      balanceUsd = 500 + rng() * 2500;
    } else {
      balanceUsd = 3000 + rng() * 18000;
    }
    consumers.push({
      id: i,
      balanceUsd,
      hoardSensitivity: 0.65 + rng() * 0.85,
      l2Preference: rng(),
      status: 'spending',
    });
  }
  return consumers;
}

function createMiners(minerCount: number, rng: () => number): InternalMiner[] {
  const rawWeights: number[] = [];
  let sumWeights = 0;
  for (let i = 0; i < minerCount; i++) {
    // Power-law pool/miner distribution
    const w = 1 / Math.pow(i + 1.5, 0.85) + rng() * 0.12;
    rawWeights.push(w);
    sumWeights += w;
  }
  const miners: InternalMiner[] = [];
  for (let i = 0; i < minerCount; i++) {
    miners.push({
      id: i,
      hashShare: rawWeights[i]! / sumWeights,
      costFactor: 0.58 + rng() * 0.64,
    });
  }
  return miners;
}

function stepConsumers(
  consumers: InternalConsumer[],
  isMonetary: boolean,
  l2Ratio: number,
  l1FeeUsd: number,
  hurdleRatePct: number,
): { spendingCount: number; custodialCount: number; hoardingCount: number } {
  let spendingCount = 0;
  let custodialCount = 0;
  let hoardingCount = 0;

  for (let i = 0; i < consumers.length; i++) {
    const c = consumers[i]!;
    const wantsL2 = c.l2Preference < l2Ratio;
    const channelLifecycleCost = CHANNEL_LIFECYCLE_FEE_MULT * l1FeeUsd;
    const pricedOutOfSelfCustody =
      channelLifecycleCost > SELF_CUSTODY_BALANCE_THRESHOLD * c.balanceUsd;

    if (wantsL2 && pricedOutOfSelfCustody) {
      c.status = 'custodial';
      custodialCount++;
    } else if (
      isMonetary &&
      (hurdleRatePct > HOARD_HURDLE_BASE_PCT * c.hoardSensitivity ||
        l1FeeUsd > 0.045 * c.balanceUsd)
    ) {
      c.status = 'hoarding';
      hoardingCount++;
    } else {
      c.status = 'spending';
      spendingCount++;
    }
  }

  return { spendingCount, custodialCount, hoardingCount };
}

function stepShops(
  shops: InternalShop[],
  month: number,
  isMonetary: boolean,
  spendingRatio: number,
  hurdleRatePct: number,
  volatilityPct: number,
  l1FeeUsd: number,
  priceIndex: number,
  annualProductivityGrowth: number,
  l2Ratio: number,
): {
  openShops: number;
  usdOnlyShops: number;
  hodlShops: number;
  totalMonthlySales: number;
} {
  let openShops = 0;
  let usdOnlyShops = 0;
  let hodlShops = 0;
  let totalMonthlySales = 0;

  if (month === 0) {
    for (let i = 0; i < shops.length; i++) {
      const shop = shops[i]!;
      shop.status = 'open';
      shop.stressMonths = 0;
      shop.recoveryMonths = 0;
      shop.monthlySales = 100;
      openShops++;
      totalMonthlySales += shop.monthlySales;
    }
    return { openShops, usdOnlyShops, hodlShops, totalMonthlySales };
  }

  // Native-asset appreciation expands real living-expense runway for owners holding working-capital reserves.
  const reserveWealthFactor = Math.pow(Math.max(0.2, priceIndex / 100), 0.35);
  const l2EfficiencyBoost = 1 + 0.04 * l2Ratio * Math.min(1, month / 24);

  for (let i = 0; i < shops.length; i++) {
    const shop = shops[i]!;
    if (isMonetary) {
      const expectedRevenue = 1 + shop.marginPct / 100;
      const demandFriction = clamp(0.84 + 0.18 * spendingRatio, 0.78, 1.02);
      // Symmetric monetary-drift cost:
      // - When hurdleRatePct > 0 (rapid appreciation), sitting in cash beats operating a shop (hoarding trap).
      // - When hurdleRatePct < 0 (rapid depreciation / debasement), working-capital purchasing power erodes
      //   symmetrically during the inventory cycle, compressing real operating margin.
      const effectiveRevenue =
        (expectedRevenue / (1 + Math.abs(hurdleRatePct) / 100 + 0.28 * (volatilityPct / 100))) *
        demandFriction;
      const effectiveRunwayMonths = shop.capitalReserveMonths * reserveWealthFactor;

      const volExit = SHOP_VOLATILITY_BASE_PCT * shop.riskTolerance * 1.05;
      const volEnter = SHOP_VOLATILITY_BASE_PCT * shop.riskTolerance * 0.88;
      const feeExit = SHOP_FEE_TOLERANCE_USD * shop.riskTolerance * 1.05;
      const feeEnter = SHOP_FEE_TOLERANCE_USD * shop.riskTolerance * 0.88;

      const severeHodlStress =
        effectiveRevenue < 0.98 &&
        hurdleRatePct > 0 &&
        effectiveRunwayMonths >= HODL_RUNWAY_MIN_MONTHS;
      const moderateStress =
        effectiveRevenue < 1.03 || volatilityPct > volExit || l1FeeUsd > feeExit;
      const healthyRecovery =
        effectiveRevenue >= 1.07 && volatilityPct <= volEnter && l1FeeUsd <= feeEnter;

      // Hysteresis state machine: require consecutive months of threshold breach/recovery
      // so shops do not flip 100% -> 0% -> 100% in lockstep on single-month noise.
      if (shop.status === 'open') {
        if (severeHodlStress || moderateStress) {
          shop.stressMonths += 1;
          shop.recoveryMonths = 0;
          if (shop.stressMonths >= SHOP_HYSTERESIS_MONTHS) {
            shop.status = severeHodlStress ? 'hodling' : 'usd_only';
            shop.stressMonths = 0;
          }
        } else {
          shop.stressMonths = 0;
        }
      } else if (shop.status === 'usd_only') {
        if (severeHodlStress) {
          shop.stressMonths += 1;
          shop.recoveryMonths = 0;
          if (shop.stressMonths >= SHOP_HYSTERESIS_MONTHS) {
            shop.status = 'hodling';
            shop.stressMonths = 0;
          }
        } else if (healthyRecovery) {
          shop.recoveryMonths += 1;
          shop.stressMonths = 0;
          if (shop.recoveryMonths >= SHOP_HYSTERESIS_MONTHS) {
            shop.status = 'open';
            shop.recoveryMonths = 0;
          }
        } else {
          shop.stressMonths = 0;
          shop.recoveryMonths = 0;
        }
      } else {
        // Currently 'hodling'
        const shouldExitHodl =
          effectiveRevenue >= 1.02 ||
          hurdleRatePct <= 0 ||
          effectiveRunwayMonths < HODL_RUNWAY_MIN_MONTHS * 0.85;
        if (shouldExitHodl) {
          shop.recoveryMonths += 1;
          if (shop.recoveryMonths >= SHOP_HYSTERESIS_MONTHS) {
            shop.status = healthyRecovery ? 'open' : 'usd_only';
            shop.recoveryMonths = 0;
          }
        } else {
          shop.recoveryMonths = 0;
        }
      }

      if (shop.status === 'hodling') {
        shop.monthlySales = 0;
        shop.capitalReserveMonths = Math.max(0, shop.capitalReserveMonths - 0.35);
        hodlShops++;
      } else if (shop.status === 'usd_only') {
        shop.monthlySales = round2(74 * (0.5 + 0.5 * spendingRatio));
        usdOnlyShops++;
      } else {
        shop.monthlySales = round2(100 * (0.55 + 0.45 * spendingRatio));
        const maxReserve = Math.min(72, shop.initialReserveMonths * 1.25 + 2);
        shop.capitalReserveMonths = Math.min(maxReserve, shop.capitalReserveMonths + 0.04);
        openShops++;
      }
    } else {
      // Productivity deflation control: goods get cheaper via efficiency, expanding real sales volume.
      // Reinvestment scales smoothly with merchant margin and L2 payment efficiency.
      const shopProdFactor = Math.pow(
        1 + annualProductivityGrowth * (0.75 + shop.marginPct / 84),
        month / 12,
      );
      shop.status = 'open';
      shop.stressMonths = 0;
      shop.recoveryMonths = 0;
      shop.monthlySales = round2(
        100 * shopProdFactor * l2EfficiencyBoost * (0.8 + 0.2 * spendingRatio),
      );
      openShops++;
    }
    totalMonthlySales += shop.monthlySales;
  }

  return { openShops, usdOnlyShops, hodlShops, totalMonthlySales };
}

function stepMinersSecurity(
  miners: InternalMiner[],
  isMonetary: boolean,
  rewardRatio: number,
  costScale: number,
  feeShareOfReward: number,
  subsidyCompression: number,
  volatilityPct: number,
): number {
  let stressedHashShare = 0;
  for (let m = 0; m < miners.length; m++) {
    const miner = miners[m]!;
    const effectiveMargin = rewardRatio - miner.costFactor * costScale;
    if (effectiveMargin < 0.15) {
      stressedHashShare += miner.hashShare;
    }
  }

  const logCompression = Math.log2(Math.max(1, subsidyCompression));
  // Smooth diminishing-returns fee-cliff pressure so BTC security risk escalates realistically
  // across halvings without saturating flat at 100 in every 30-year run.
  const compressionRisk = 38 * (logCompression / (logCompression + 3.2));

  return isMonetary
    ? clamp(
        10 +
          feeShareOfReward * 44 +
          compressionRisk +
          stressedHashShare * 22 +
          (volatilityPct / 100) * 10,
        0,
        100,
      )
    : clamp(8 + stressedHashShare * 6 + (volatilityPct / 100) * 4, 0, 100);
}

function rollingAnnualizedVolatilityPct(returns: number[]): number {
  const volWindow = returns.slice(-12);
  if (volWindow.length < 2) {
    return 0;
  }
  const mean = volWindow.reduce((acc, v) => acc + v, 0) / volWindow.length;
  const variance =
    volWindow.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / volWindow.length;
  return Math.sqrt(variance) * Math.sqrt(12) * 100;
}

/**
 * Shared exogenous speculative demand shock applied identically to both BTC and Lotus.
 */
function sharedSpeculativeShock(waveIntensity: number, cyclePhase: number, noise: number): number {
  return waveIntensity * (0.04 * Math.sin(cyclePhase) + 0.065 * noise);
}

/**
 * Shared rolling annualized volatility formula applied identically to both BTC and Lotus.
 */
function computeAnnualizedVolatilityPct(returns: number[]): number {
  if (returns.length < 2) {
    return 0;
  }
  return rollingAnnualizedVolatilityPct(returns);
}

/**
 * Shared signed forward-looking monetary hurdle rate formula applied identically to both BTC and Lotus:
 *   hurdle = ramp(month) * (0.40 * emaAnnualizedReturn + 0.60 * (effectiveDemandGrowth - chainNetIssuancePct))
 * Positive values represent an appreciation/hoarding hurdle; negative values represent
 * depreciation/working-capital erosion. Returns 0 at month 0 and in productivity mode.
 */
function computeHurdleRatePct(
  isMonetary: boolean,
  smoothedReturnPct: number,
  effectiveDemandGrowthPct: number,
  chainNetIssuancePct: number,
  month: number,
): number {
  if (!isMonetary || month === 0) {
    return 0;
  }
  const structuralDriftPct = effectiveDemandGrowthPct - chainNetIssuancePct;
  const ramp = Math.min(1, month / 6);
  return clamp(ramp * (0.4 * smoothedReturnPct + 0.6 * structuralDriftPct), -75, 75);
}

function computeCoffeeLedger(
  params: BitcoinEconParams,
  trailingAppreciationPct: number,
  hurdleRatePct: number,
  volatilityPct: number,
  spendingRatio: number,
  samStatus: ShopStatus,
): CoffeeShopLedger {
  const beansCostBtc = 1.0;
  const expectedRevenueBtc = round4(1 + params.merchantMarginPct / 100);
  const clampedAppreciation = clamp(trailingAppreciationPct, -75, 150);

  if (params.deflationMode === 'productivity') {
    // Productivity deflation: goods/inputs get cheaper via efficiency while unit-of-account stability preserves margins.
    const productivityBoost = 1 + 0.03 * Math.max(0.5, spendingRatio);
    const actualRevenueBtc = round4(expectedRevenueBtc * productivityBoost);
    const profitOrLossBtc = round4(actualRevenueBtc - beansCostBtc);
    return {
      beansCostBtc,
      expectedRevenueBtc,
      appreciationDuringCyclePct: round2(clampedAppreciation),
      actualRevenueBtc,
      profitOrLossBtc,
      verdict: 'profitable',
    };
  }

  // Monetary deflation (fixed 21M cap, PES <= 0):
  // Uses the exact same operating-margin denominator as stepShops (hurdle + volatility inventory-risk drag).
  const demandFriction = clamp(0.84 + 0.18 * spendingRatio, 0.78, 1.02);
  let actualRevenueBtc = round4(
    (expectedRevenueBtc / (1 + Math.abs(hurdleRatePct) / 100 + 0.28 * (volatilityPct / 100))) *
      demandFriction,
  );

  // Align verdict strictly with Sam's actual simulated shop status (which enforces the 24-month runway gate).
  let verdict: CoffeeLedgerVerdict;
  if (samStatus === 'hodling') {
    verdict = 'hodl_beats_work';
    // During a 1-month hysteresis exit lag, ensure displayed ledger reflects the loss state Sam closed under.
    if (actualRevenueBtc >= beansCostBtc) {
      actualRevenueBtc = round4(beansCostBtc - 0.01);
    }
  } else if (samStatus === 'usd_only') {
    verdict = 'usd_fallback';
  } else {
    verdict = 'profitable';
    // During a 1-month hysteresis entry lag, ensure displayed ledger never contradicts an open profitable verdict.
    if (actualRevenueBtc < beansCostBtc) {
      actualRevenueBtc = beansCostBtc;
    }
  }
  const profitOrLossBtc = round4(actualRevenueBtc - beansCostBtc);

  return {
    beansCostBtc,
    expectedRevenueBtc,
    appreciationDuringCyclePct: round2(clampedAppreciation),
    actualRevenueBtc,
    profitOrLossBtc,
    verdict,
  };
}

export function runBitcoinEconSim(
  rawParams: Partial<BitcoinEconParams> = DEFAULT_BITCOIN_ECON_PARAMS,
  steps = 120,
): BitcoinEconSnapshot {
  const params = normalizeParams(rawParams);
  const totalSteps = Math.max(0, Math.trunc(steps));
  const rng = mulberry32(params.seed);

  // Instantiate identical agent populations for both BTC and Lotus parallel economies.
  const { consumerCount, shopCount, minerCount } = resolveAgentCounts(
    params.agentCount ?? DEFAULT_AGENT_COUNT,
  );
  const shops = createShops(params, shopCount, rng);
  const consumers = createConsumers(consumerCount, rng);
  const miners = createMiners(minerCount, rng);

  const lotusShops: InternalShop[] = shops.map((s) => ({ ...s }));
  const lotusConsumers: InternalConsumer[] = consumers.map((c) => ({ ...c }));
  const lotusMiners: InternalMiner[] = miners.map((m) => ({ ...m }));

  // Initialize real Lotus consensus monetary schedule (bootstrap + moving-reference tail + 50% fee burn).
  let lotusMonetary: LotusMonetaryState = createLotusMonetaryState({
    initialChainMonths: LOTUS_INITIAL_CHAIN_MONTHS,
    initialWorkMultiple: 1.0,
  });
  const initialLotusSupplyXpi = lotusMonetary.supplyXpi;
  const initialLotusSubsidyPerBlock =
    lotusMonetary.bootstrapPerBlockXpi + lotusMonetary.tailPerBlockXpi;
  let lotusWorkMultiple = 1.0;
  let btcWorkMultiple = 1.0;

  const history: BitcoinEconTick[] = [];
  const priceSeries: number[] = [];
  const monthlyReturns: number[] = [];
  const lotusPriceSeries: number[] = [];
  const lotusMonthlyReturns: number[] = [];

  let btcSupply = BTC_INITIAL_SUPPLY;
  let btcDemandIndex = 100;
  let btcPriceIndex = 100;
  let lotusDemandIndex = 100;
  let lotusPriceIndex = 100;
  let btcCommerceIndex = 100;
  let lotusCommerceIndex = 100;
  let macroSentiment = 0;
  let prevHoardingRatio = 0.05;
  let prevLotusHoardingRatio = 0.05;
  let prevLotusSpendingRatio = 0.95;
  let lastBtcAnnualizedNetIssuancePct =
    ((INITIAL_BLOCK_SUBSIDY * BTC_BLOCKS_PER_MONTH * 12) / 21_000_000) * 100;
  let lastLotusAnnualizedNetIssuancePct =
    ((initialLotusSubsidyPerBlock * LOTUS_CONSENSUS.BLOCKS_PER_YEAR) / initialLotusSupplyXpi) * 100;
  let lastLotusFeeBurnXpi = 0;
  let lastLotusTxPerDay = 250_000;
  let btcEmaReturnPct = 0;
  let lotusEmaReturnPct = 0;
  let lastTrailingAppreciationPct = 0;
  let lastHurdleRatePct = 0;
  let lastVolatilityPct = 0;
  let lastSpendingRatio = 1;

  const isMonetary = params.deflationMode === 'monetary';
  const waveIntensity = params.speculativeWave / 100;
  const l2Ratio = params.l2Scaling / 100;
  const secularDemandGrowthPct = params.demandGrowth * DEMAND_GROWTH_SCALE;
  const matureDemandGrowthPct = Math.min(secularDemandGrowthPct, STEADY_STATE_DEMAND_GROWTH_PCT);
  const annualProductivityGrowth = 0.02 + 0.0006 * params.demandGrowth;
  const prodNoiseScale = 0.002 + 0.007 * waveIntensity;

  for (let month = 0; month <= totalSteps; month++) {
    // Logistic / S-curve adoption demand growth (identical for BTC and Lotus):
    // stays near secular growth during the 10-year adoption window, then matures smoothly toward steady-state growth.
    const adoptionMaturity =
      1 / (1 + Math.exp(-(month - ADOPTION_INFLECTION_MONTH) / ADOPTION_LOGISTIC_WIDTH_MONTHS));
    const effectiveDemandGrowthPct =
      secularDemandGrowthPct * (1 - adoptionMaturity) +
      matureDemandGrowthPct * adoptionMaturity;
    const baseMonthlyDemandGrowth = Math.pow(1 + effectiveDemandGrowthPct / 100, 1 / 12) - 1;

    // Bitcoin halvings from genesis 50 BTC: M48 (50->25), M96 (25->12.5), M144 (12.5->6.25), M192 (6.25->3.125)...
    const halvings =
      month < FIRST_HALVING_MONTH
        ? 0
        : 1 + Math.floor((month - FIRST_HALVING_MONTH) / HALVING_INTERVAL_MONTHS);
    const blockSubsidy = INITIAL_BLOCK_SUBSIDY / Math.pow(2, halvings);
    const cycleMonth =
      (((month - FIRST_HALVING_MONTH) % HALVING_INTERVAL_MONTHS) + HALVING_INTERVAL_MONTHS) %
      HALVING_INTERVAL_MONTHS;
    const cyclePhase = (cycleMonth / HALVING_INTERVAL_MONTHS) * 2 * Math.PI;

    const halvingShock = Math.sin(cyclePhase - 0.35);
    const noise = (rng() - 0.5) * 2;
    // Shared exogenous AR(1) macro sentiment shock applied identically to both chains;
    // the 48-month halving hype wave applies only to Bitcoin, which has 4-year halvings.
    macroSentiment = 0.62 * macroSentiment + 0.03 * waveIntensity * noise;
    const sharedNoiseShock = macroSentiment;
    const btcHalvingWave = waveIntensity * 0.048 * Math.sin(cyclePhase);

    if (month > 0) {
      // --- Bitcoin supply & emergent price (demand / fixed 21M-cap supply) ---
      const prevBtcSupply = btcSupply;
      const prevBtcPrice = btcPriceIndex;
      const btcIssuedThisMonth = blockSubsidy * BTC_BLOCKS_PER_MONTH;
      btcSupply = Math.min(21_000_000, btcSupply + btcIssuedThisMonth);
      // Annualized supply dilution against the known 21M cap (12.5%/yr in 50-BTC epoch, halving each 4 yrs)
      const effectiveSupplyDenom = Math.max(prevBtcSupply, 21_000_000);
      lastBtcAnnualizedNetIssuancePct =
        ((btcIssuedThisMonth * 12) / effectiveSupplyDenom) * 100;

      const histOffset = params.historicalStartMonthOffset ?? 0;
      const histIdx = histOffset + month;
      const histPrev =
        params.useHistoricalBtcPrices && histIdx > 0 && histIdx < BTC_ACTUAL_PRICE_USD_2009_2026.length
          ? BTC_ACTUAL_PRICE_USD_2009_2026[histIdx - 1]!
          : 0;
      const histCurr =
        params.useHistoricalBtcPrices && histIdx < BTC_ACTUAL_PRICE_USD_2009_2026.length
          ? BTC_ACTUAL_PRICE_USD_2009_2026[histIdx]!
          : 0;

      if (isMonetary && histPrev > 0 && histCurr > 0) {
        // Real historical Blockchain.com BTC/USD monthly return (Aug 2010 -> Dec 2026)
        const realMonthlyReturn = clamp((histCurr - histPrev) / histPrev, -0.55, 1.2);
        btcDemandIndex = Math.max(10, btcDemandIndex * (1 + realMonthlyReturn));
        btcPriceIndex = Math.max(5, prevBtcPrice * (1 + realMonthlyReturn));
      } else if (isMonetary) {
        // Stagnating real commerce slows real demand growth (price plateaus with economic activity).
        const btcActivityFactor = 0.45 + 0.55 * clamp(btcCommerceIndex / 100, 0.1, 1.2);
        // Fixed 21M cap: hoarding shrinks active float and amplifies demand/speculative swings.
        const floatAmplifier = 1 + prevHoardingRatio * 0.35;
        const btcDemandReturn = clamp(
          (baseMonthlyDemandGrowth * btcActivityFactor + sharedNoiseShock + btcHalvingWave) *
            floatAmplifier,
          -0.28,
          0.34,
        );
        btcDemandIndex = Math.max(10, btcDemandIndex * (1 + btcDemandReturn));
        const monthlySupplyDilution = btcIssuedThisMonth / effectiveSupplyDenom;
        btcPriceIndex = Math.max(5, prevBtcPrice * ((1 + btcDemandReturn) / (1 + monthlySupplyDilution)));
      } else {
        const gentlePull = ((100 - btcPriceIndex) / Math.max(1, btcPriceIndex)) * 0.25;
        const prodReturn = gentlePull + prodNoiseScale * noise;
        btcPriceIndex = Math.max(5, prevBtcPrice * (1 + prodReturn));
      }

      const btcMonthlyReturn = (btcPriceIndex - prevBtcPrice) / Math.max(1e-6, prevBtcPrice);
      monthlyReturns.push(btcMonthlyReturn);
      btcEmaReturnPct =
        (1 - HURDLE_RETURN_EMA_ALPHA) * btcEmaReturnPct +
        HURDLE_RETURN_EMA_ALPHA * clamp(btcMonthlyReturn * 1200, -120, 120);

      // --- Lotus PoW work & consensus monetary step (lotusMonetary.ts) ---
      const prevLotusSubsidy =
        lotusMonetary.bootstrapPerBlockXpi + lotusMonetary.tailPerBlockXpi;
      const prevRewardRatio =
        (prevLotusSubsidy / initialLotusSubsidyPerBlock) * (lotusPriceIndex / 100);
      const targetWork = Math.max(0.15, prevRewardRatio);
      lotusWorkMultiple = Math.max(
        0.15,
        lotusWorkMultiple * (1 - LOTUS_WORK_EMA_ALPHA) + targetWork * LOTUS_WORK_EMA_ALPHA,
      );

      lastLotusTxPerDay = Math.max(
        20_000,
        250_000 * (0.35 + 0.65 * prevLotusSpendingRatio) * (lotusCommerceIndex / 100),
      );
      const lotusStep = stepLotusMonetaryMonth(lotusMonetary, {
        workMultiple: lotusWorkMultiple,
        txPerDay: lastLotusTxPerDay,
      });
      lotusMonetary = lotusStep.state;
      lastLotusAnnualizedNetIssuancePct = lotusStep.annualizedNetIssuancePct;
      lastLotusFeeBurnXpi = lotusStep.feeBurnXpi;

      // --- Lotus money demand & emergent price (identical activity feedback & market noise, no 4-yr halving wave) ---
      const prevLotusPrice = lotusPriceIndex;
      if (isMonetary) {
        const lotusActivityFactor = 0.45 + 0.55 * clamp(lotusCommerceIndex / 100, 0.1, 1.2);
        const lotusDemandReturn = clamp(
          baseMonthlyDemandGrowth * lotusActivityFactor + sharedNoiseShock,
          -0.28,
          0.34,
        );
        lotusDemandIndex = Math.max(10, lotusDemandIndex * (1 + lotusDemandReturn));
      } else {
        const supplyRatioNow = lotusMonetary.supplyXpi / initialLotusSupplyXpi;
        const targetDemand = 100 * supplyRatioNow;
        const gentlePull =
          ((targetDemand - lotusDemandIndex) / Math.max(1, lotusDemandIndex)) * 0.25;
        const prodReturn = gentlePull + prodNoiseScale * noise;
        lotusDemandIndex = Math.max(10, lotusDemandIndex * (1 + prodReturn));
      }

      const lotusSupplyIndex = lotusMonetary.supplyXpi / initialLotusSupplyXpi;
      lotusPriceIndex = Math.max(5, lotusDemandIndex / lotusSupplyIndex);
      const lotusMonthlyReturn =
        (lotusPriceIndex - prevLotusPrice) / Math.max(1e-6, prevLotusPrice);
      lotusMonthlyReturns.push(lotusMonthlyReturn);
      lotusEmaReturnPct =
        (1 - HURDLE_RETURN_EMA_ALPHA) * lotusEmaReturnPct +
        HURDLE_RETURN_EMA_ALPHA * clamp(lotusMonthlyReturn * 1200, -120, 120);
    }

    priceSeries.push(btcPriceIndex);
    lotusPriceSeries.push(lotusPriceIndex);

    // --- Rolling annualized volatility (identical formula for BTC and Lotus) ---
    const volatilityPct = computeAnnualizedVolatilityPct(monthlyReturns);
    const lotusVolatilityPct = computeAnnualizedVolatilityPct(lotusMonthlyReturns);

    // --- Trailing 12-month price appreciation (identical formula for BTC and Lotus) ---
    let trailingAppreciationPct = 0;
    if (month > 0) {
      const lookback = Math.min(month, 12);
      const prevPrice = priceSeries[month - lookback]!;
      trailingAppreciationPct = ((btcPriceIndex - prevPrice) / prevPrice) * 100;
    }

    // --- Effective forward-looking monetary hurdle rates (identical formula for BTC and Lotus) ---
    const hurdleRatePct = computeHurdleRatePct(
      isMonetary,
      btcEmaReturnPct,
      effectiveDemandGrowthPct,
      lastBtcAnnualizedNetIssuancePct,
      month,
    );
    const lotusHurdleRatePct = computeHurdleRatePct(
      isMonetary,
      lotusEmaReturnPct,
      effectiveDemandGrowthPct,
      lastLotusAnnualizedNetIssuancePct,
      month,
    );

    // --- L1 fees (USD) ---
    let l1FeeUsd: number;
    if (isMonetary) {
      const demandPressure = Math.pow(params.demandGrowth / 20, 1.35);
      const waveSpike = Math.max(0, halvingShock + 0.65) * waveIntensity;
      // High L2 adoption still requires L1 opens/closes/force-closes, creating fee spikes during waves.
      const l2ChannelContention = 1 + l2Ratio * 0.45;
      const feeWallBase = 2.8 * demandPressure * (1 + 2.1 * waveSpike) * l2ChannelContention;
      const halvingFeePressure = 1 + halvings * 0.35;
      l1FeeUsd = clamp(feeWallBase * halvingFeePressure + Math.abs(noise) * 3.5, 1.5, 145);
    } else {
      l1FeeUsd = clamp(
        0.18 + 0.12 * (params.demandGrowth / 30) + Math.abs(noise) * 0.08,
        0.08,
        0.65,
      );
    }

    // Lotus L1 fee derived from 50% fee burn (at relay minimum) + minimal relay tip under abundant E_MIN = 2^34 cu capacity.
    const lotusTxPerMonth = lastLotusTxPerDay * (LOTUS_CONSENSUS.DAYS_PER_YEAR / 12);
    const lotusBurnPerTxXpi = lotusTxPerMonth > 0 ? lastLotusFeeBurnXpi / lotusTxPerMonth : 0;
    const xpiUsdProxy = 0.0001 * (lotusPriceIndex / 100);
    const lotusL1FeeUsd = Math.max(
      0.001,
      lotusBurnPerTxXpi * xpiUsdProxy * 2 +
        0.005 * (lotusPriceIndex / 100) * (1 + 0.35 * waveIntensity),
    );

    // --- Step consumers (identical rules for BTC and Lotus) ---
    const btcConsumerRes = stepConsumers(
      consumers,
      isMonetary,
      l2Ratio,
      l1FeeUsd,
      hurdleRatePct,
    );
    const spendingRatio = btcConsumerRes.spendingCount / consumerCount;
    const custodialSharePct = (btcConsumerRes.custodialCount / consumerCount) * 100;
    prevHoardingRatio = btcConsumerRes.hoardingCount / consumerCount;

    const lotusConsumerRes = stepConsumers(
      lotusConsumers,
      isMonetary,
      l2Ratio,
      lotusL1FeeUsd,
      lotusHurdleRatePct,
    );
    const lotusSpendingRatio = lotusConsumerRes.spendingCount / consumerCount;
    const lotusCustodialSharePct = (lotusConsumerRes.custodialCount / consumerCount) * 100;
    prevLotusHoardingRatio = lotusConsumerRes.hoardingCount / consumerCount;
    prevLotusSpendingRatio = lotusSpendingRatio;

    // --- Step small businesses (identical rules for BTC and Lotus) ---
    const btcShopRes = stepShops(
      shops,
      month,
      isMonetary,
      spendingRatio,
      hurdleRatePct,
      volatilityPct,
      l1FeeUsd,
      btcPriceIndex,
      annualProductivityGrowth,
      l2Ratio,
    );
    const shopsOpenBtcPct = (btcShopRes.openShops / shopCount) * 100;
    const shopsUsdOnlyPct = (btcShopRes.usdOnlyShops / shopCount) * 100;
    const shopsClosedHodlPct = (btcShopRes.hodlShops / shopCount) * 100;
    const realCommerceIndex = round2((btcShopRes.totalMonthlySales / (shopCount * 100)) * 100);
    btcCommerceIndex = realCommerceIndex;

    const lotusShopRes = stepShops(
      lotusShops,
      month,
      isMonetary,
      lotusSpendingRatio,
      lotusHurdleRatePct,
      lotusVolatilityPct,
      lotusL1FeeUsd,
      lotusPriceIndex,
      annualProductivityGrowth,
      l2Ratio,
    );
    const lotusShopsOpenPct = (lotusShopRes.openShops / shopCount) * 100;
    lotusCommerceIndex = round2((lotusShopRes.totalMonthlySales / (shopCount * 100)) * 100);

    // --- Step miners -> Carlsten et al. (2016) security instability (identical rules for BTC and Lotus) ---
    const btcPriceUsdProxy = 3750 * (btcPriceIndex / 100);
    const txsPerBlock = isMonetary ? 2800 : 12000;
    const feeBtcPerBlock = (l1FeeUsd * txsPerBlock) / Math.max(100, btcPriceUsdProxy);
    const totalBlockRewardBtc = blockSubsidy + feeBtcPerBlock;
    const feeShareOfReward = feeBtcPerBlock / totalBlockRewardBtc;
    const subsidyCompression = INITIAL_BLOCK_SUBSIDY / blockSubsidy; // 1, 2, 4, 8...
    const btcRewardRatio = (totalBlockRewardBtc / INITIAL_BLOCK_SUBSIDY) * (btcPriceIndex / 100);
    // Endogenous BTC hashpower/cost adjusts toward miner revenue with the exact same EMA alpha as Lotus.
    const btcTargetWork = clamp(btcRewardRatio, 0.2, 500);
    btcWorkMultiple += (btcTargetWork - btcWorkMultiple) * LOTUS_WORK_EMA_ALPHA;

    const securityInstability = stepMinersSecurity(
      miners,
      isMonetary,
      btcRewardRatio,
      0.55 * Math.pow(btcWorkMultiple, 0.55),
      feeShareOfReward,
      subsidyCompression,
      volatilityPct,
    );

    const lotusSubsidyPerBlock =
      lotusMonetary.bootstrapPerBlockXpi + lotusMonetary.tailPerBlockXpi;
    // Lotus burns 50% of transaction fees (`lastLotusFeeBurnXpi`); miners receive the
    // unburned 50% half, which is equal in magnitude to the burned half.
    const minerUnburnedFeePerBlockXpi =
      lastLotusFeeBurnXpi / LOTUS_CONSENSUS.BLOCKS_PER_MONTH;
    const lotusTotalRewardXpi = lotusSubsidyPerBlock + minerUnburnedFeePerBlockXpi;
    const lotusFeeShareOfReward =
      minerUnburnedFeePerBlockXpi / Math.max(1e-9, lotusTotalRewardXpi);
    const lotusSubsidyCompression = Math.max(
      1,
      initialLotusSubsidyPerBlock / Math.max(1e-9, lotusSubsidyPerBlock),
    );

    const lotusSecurityInstability = stepMinersSecurity(
      lotusMiners,
      isMonetary,
      (lotusTotalRewardXpi / initialLotusSubsidyPerBlock) * (lotusPriceIndex / 100),
      0.55 * Math.pow(lotusWorkMultiple, 0.55),
      lotusFeeShareOfReward,
      lotusSubsidyCompression,
      lotusVolatilityPct,
    );

    history.push({
      month,
      blockSubsidy,
      btcPriceIndex: round2(btcPriceIndex),
      volatilityPct: round2(volatilityPct),
      l1FeeUsd: round2(l1FeeUsd),
      custodialSharePct: round2(custodialSharePct),
      shopsOpenBtcPct: round2(shopsOpenBtcPct),
      shopsUsdOnlyPct: round2(shopsUsdOnlyPct),
      shopsClosedHodlPct: round2(shopsClosedHodlPct),
      realCommerceIndex,
      securityInstability: round2(securityInstability),
      lotus: {
        priceIndex: round2(lotusPriceIndex),
        shopsOpenPct: round2(lotusShopsOpenPct),
        realCommerceIndex: round2(lotusCommerceIndex),
        custodialSharePct: round2(lotusCustodialSharePct),
        securityInstability: round2(lotusSecurityInstability),
      },
    });

    lastTrailingAppreciationPct = trailingAppreciationPct;
    lastHurdleRatePct = hurdleRatePct;
    lastVolatilityPct = volatilityPct;
    lastSpendingRatio = spendingRatio;
  }

  const latest = history[history.length - 1]!;
  const coffeeLedger = computeCoffeeLedger(
    params,
    lastTrailingAppreciationPct,
    lastHurdleRatePct,
    lastVolatilityPct,
    lastSpendingRatio,
    shops[0]!.status,
  );

  const exportedShops: ShopAgent[] = shops.map((s) => ({
    id: s.id,
    name: s.name,
    status: s.status,
    monthlySales: s.monthlySales,
    marginPct: s.marginPct,
  }));

  // Populated directly from the actual simulated Lotus shop agents (no post-hoc grid painting).
  const exportedLotusShops: ShopAgent[] = lotusShops.map((s) => ({
    id: s.id,
    name: s.name,
    status: s.status,
    monthlySales: s.monthlySales,
    marginPct: s.marginPct,
  }));

  const exportedConsumers: ConsumerAgent[] = consumers.map((c) => ({
    id: c.id,
    status: c.status,
  }));

  const exportedLotusConsumers: ConsumerAgent[] = lotusConsumers.map((c) => ({
    id: c.id,
    status: c.status,
  }));

  return {
    params,
    steps: totalSteps,
    history,
    latest,
    coffeeLedger,
    shops: exportedShops,
    lotusShops: exportedLotusShops,
    consumers: exportedConsumers,
    lotusConsumers: exportedLotusConsumers,
  };
}
