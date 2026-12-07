export type BitcoinDeflationMode = 'monetary' | 'productivity';

export type BitcoinPresetId =
  | 'halving_cycle'
  | 'coffee_trap'
  | 'lightning_wall'
  | 'productivity_control';

export interface BitcoinEconParams {
  demandGrowth: number;
  speculativeWave: number;
  merchantMarginPct: number;
  l2Scaling: number;
  deflationMode: BitcoinDeflationMode;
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
}

export const DEFAULT_BITCOIN_ECON_PARAMS: BitcoinEconParams = {
  demandGrowth: 28,
  speculativeWave: 65,
  merchantMarginPct: 21,
  l2Scaling: 40,
  deflationMode: 'monetary',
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
      'Control mode: goods like TVs and tech get cheaper through real efficiency gains while elastic money preserves healthy merchant margins.',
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

const CONSUMER_COUNT = 100;
const SHOP_COUNT = 40;
const MINER_COUNT = 24;
const INITIAL_BLOCK_SUBSIDY = 3.125;
const HALVING_INTERVAL_MONTHS = 48;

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
  status: ShopStatus;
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

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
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
    seed: Math.trunc(Number.isFinite(merged.seed) ? merged.seed : DEFAULT_BITCOIN_ECON_PARAMS.seed),
  };
}

function createShops(params: BitcoinEconParams, rng: () => number): InternalShop[] {
  const shops: InternalShop[] = [];
  for (let i = 0; i < SHOP_COUNT; i++) {
    const name = SHOP_NAMES[i] ?? `Local Merchant #${i + 1}`;
    const marginPct =
      i === 0
        ? params.merchantMarginPct
        : round2(clamp(params.merchantMarginPct + (rng() - 0.5) * 14, 5, 42));
    const riskTolerance = i === 0 ? 1.0 : 0.72 + rng() * 0.56;
    shops.push({
      id: i,
      name,
      marginPct,
      riskTolerance,
      status: 'open',
      monthlySales: 100,
    });
  }
  return shops;
}

function createConsumers(rng: () => number): InternalConsumer[] {
  const consumers: InternalConsumer[] = [];
  for (let i = 0; i < CONSUMER_COUNT; i++) {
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

function createMiners(rng: () => number): InternalMiner[] {
  const rawWeights: number[] = [];
  let sumWeights = 0;
  for (let i = 0; i < MINER_COUNT; i++) {
    // Power-law pool/miner distribution
    const w = 1 / Math.pow(i + 1.5, 0.85) + rng() * 0.12;
    rawWeights.push(w);
    sumWeights += w;
  }
  const miners: InternalMiner[] = [];
  for (let i = 0; i < MINER_COUNT; i++) {
    miners.push({
      id: i,
      hashShare: rawWeights[i]! / sumWeights,
      costFactor: 0.58 + rng() * 0.64,
    });
  }
  return miners;
}

function computeCoffeeLedger(
  params: BitcoinEconParams,
  appreciationDuringCyclePct: number,
  volatilityPct: number,
  spendingRatio: number,
): CoffeeShopLedger {
  const beansCostBtc = 1.0;
  const expectedRevenueBtc = round4(1 + params.merchantMarginPct / 100);

  if (params.deflationMode === 'productivity') {
    // Productivity deflation: goods/inputs get cheaper while elastic money keeps margins intact.
    const productivityBoost = 1 + 0.03 * Math.max(0.5, spendingRatio);
    const actualRevenueBtc = round4(expectedRevenueBtc * productivityBoost);
    const profitOrLossBtc = round4(actualRevenueBtc - beansCostBtc);
    return {
      beansCostBtc,
      expectedRevenueBtc,
      appreciationDuringCyclePct: round2(appreciationDuringCyclePct),
      actualRevenueBtc,
      profitOrLossBtc,
      verdict: 'profitable',
    };
  }

  // Monetary deflation (fixed 21M cap, PES <= 0):
  // BTC appreciates during the business inventory cycle and customers hoard rather than spend.
  const clampedAppreciation = Math.max(-15, appreciationDuringCyclePct);
  const demandFriction = clamp(0.84 + 0.18 * spendingRatio, 0.78, 1.02);
  const actualRevenueBtc = round4(
    (expectedRevenueBtc / (1 + Math.max(0, clampedAppreciation) / 100)) * demandFriction,
  );
  const profitOrLossBtc = round4(actualRevenueBtc - beansCostBtc);

  let verdict: CoffeeLedgerVerdict;
  if (actualRevenueBtc < beansCostBtc) {
    verdict = 'hodl_beats_work';
  } else if (volatilityPct > 28 || profitOrLossBtc < 0.05) {
    verdict = 'usd_fallback';
  } else {
    verdict = 'profitable';
  }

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

  const shops = createShops(params, rng);
  const consumers = createConsumers(rng);
  const miners = createMiners(rng);

  const history: BitcoinEconTick[] = [];
  const priceSeries: number[] = [];
  const monthlyReturns: number[] = [];

  let btcPriceIndex = 100;
  let lotusPriceIndex = 100;
  let lotusCommerceIndex = 100;
  let prevHoardingRatio = 0.05;
  let lastAppreciationDuringCyclePct = 0;
  let lastVolatilityPct = 6;
  let lastSpendingRatio = 1;

  const isMonetary = params.deflationMode === 'monetary';
  const waveIntensity = params.speculativeWave / 100;
  const l2Ratio = params.l2Scaling / 100;

  for (let month = 0; month <= totalSteps; month++) {
    const halvings = Math.floor(month / HALVING_INTERVAL_MONTHS);
    const blockSubsidy = INITIAL_BLOCK_SUBSIDY / Math.pow(2, halvings);
    const cycleMonth = month % HALVING_INTERVAL_MONTHS;
    const cyclePhase = (cycleMonth / HALVING_INTERVAL_MONTHS) * 2 * Math.PI;

    // Post-halving boom-bust impulse: peaks ~12-24 months after each halving cliff.
    const halvingShock = Math.sin(cyclePhase - 0.35);
    const postHalvingBoost = cycleMonth >= 2 && cycleMonth <= 26 ? 0.55 : -0.25;
    const noise = (rng() - 0.5) * 2;

    if (month > 0) {
      if (isMonetary) {
        // Secular demand growth scaled into a realistic 10-yr adoption curve + strong halving boom-bust waves
        const baseMonthlyGrowth = Math.pow(1 + (params.demandGrowth * 0.45) / 100, 1 / 12) - 1;
        // Negative/zero PES: hoarding reduces active float and amplifies price swings.
        const floatAmplifier = 1 + prevHoardingRatio * 0.35;
        const specComponent =
          waveIntensity * (0.095 * halvingShock + 0.028 * postHalvingBoost + 0.085 * noise);
        const monthlyReturn = clamp(
          baseMonthlyGrowth * floatAmplifier + specComponent,
          -0.28,
          0.34,
        );
        btcPriceIndex = Math.max(20, btcPriceIndex * (1 + monthlyReturn));
        monthlyReturns.push(monthlyReturn);
      } else {
        // Productivity control: elastic monetary supply absorbs demand waves;
        // real goods become cheaper via efficiency, while the unit of account stays steady around 100.
        const gentleDrift =
          ((100 - btcPriceIndex) / 100) * 0.18 +
          0.004 * Math.sin(cyclePhase) +
          0.006 * noise;
        btcPriceIndex = clamp(btcPriceIndex * (1 + gentleDrift), 95, 105);
        monthlyReturns.push(gentleDrift);
      }

      // Paired Lotus price stability (difficulty-linked elastic issuance absorbs demand surges).
      const lotusReturn =
        ((100 - lotusPriceIndex) / 100) * 0.28 +
        0.005 * Math.sin(cyclePhase) +
        0.006 * (rng() - 0.5);
      lotusPriceIndex = clamp(lotusPriceIndex * (1 + lotusReturn), 96, 104);
    }

    priceSeries.push(btcPriceIndex);

    // Rolling annualized volatility from trailing 12 months of returns
    const volWindow = monthlyReturns.slice(-12);
    let volatilityPct: number;
    if (volWindow.length < 2) {
      volatilityPct = isMonetary ? 18 + waveIntensity * 22 : 5;
    } else {
      const mean = volWindow.reduce((acc, v) => acc + v, 0) / volWindow.length;
      const variance =
        volWindow.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / volWindow.length;
      const annualized = Math.sqrt(variance) * Math.sqrt(12) * 100;
      volatilityPct = isMonetary
        ? clamp(annualized + waveIntensity * 14, 12, 130)
        : clamp(annualized + 2.5, 3, 12);
    }

    // Trailing 12-month price appreciation (or projected from demandGrowth at t=0)
    let trailingAppreciationPct: number;
    if (month === 0) {
      trailingAppreciationPct = isMonetary ? params.demandGrowth * 0.65 : 1.0;
    } else {
      const lookback = Math.min(month, 12);
      const prevPrice = priceSeries[month - lookback]!;
      const rawGrowth = ((btcPriceIndex - prevPrice) / prevPrice) * (12 / lookback) * 100;
      trailingAppreciationPct = isMonetary ? rawGrowth : clamp(rawGrowth, -2, 4);
    }

    // Effective monetary hurdle rate facing businesses & consumers (capped to realistic cycle range)
    const hurdleRatePct = isMonetary
      ? clamp(
          0.35 * Math.max(0, trailingAppreciationPct) +
            0.55 * params.demandGrowth * (0.65 + 0.45 * waveIntensity),
          0,
          75,
        )
      : 1.2;

    // L1 fee wall dynamics (in USD)
    // Demand waves + speculative spikes + L2 channel open/rebalance contention create L1 fee walls.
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
      l1FeeUsd = clamp(0.18 + 0.12 * (params.demandGrowth / 30) + Math.abs(noise) * 0.08, 0.08, 0.65);
    }

    // Update 100 consumers
    let spendingCount = 0;
    let custodialCount = 0;
    let hoardingCount = 0;

    for (let i = 0; i < CONSUMER_COUNT; i++) {
      const c = consumers[i]!;
      const wantsL2 = c.l2Preference < l2Ratio;
      // Opening + closing/rebalancing a self-custodial LN channel costs ~2.5x L1 fee.
      const channelLifecycleCost = 2.5 * l1FeeUsd;
      const pricedOutOfSelfCustody = channelLifecycleCost > 0.05 * c.balanceUsd;

      if (wantsL2 && pricedOutOfSelfCustody) {
        c.status = 'custodial';
        custodialCount++;
      } else if (
        isMonetary &&
        (hurdleRatePct > 15 * c.hoardSensitivity || l1FeeUsd > 0.045 * c.balanceUsd)
      ) {
        c.status = 'hoarding';
        hoardingCount++;
      } else {
        c.status = 'spending';
        spendingCount++;
      }
    }

    const spendingRatio = spendingCount / CONSUMER_COUNT;
    const custodialSharePct = (custodialCount / CONSUMER_COUNT) * 100;
    prevHoardingRatio = hoardingCount / CONSUMER_COUNT;

    // Update 40 small businesses (index 0 is Sam's Coffee Shop)
    let openShops = 0;
    let usdOnlyShops = 0;
    let hodlShops = 0;
    let totalMonthlySales = 0;

    const productivityFactor = isMonetary ? 1 : Math.pow(1.036, month / 12);

    for (let i = 0; i < SHOP_COUNT; i++) {
      const shop = shops[i]!;
      if (isMonetary) {
        const expectedBtc = 1 + shop.marginPct / 100;
        const demandFriction = clamp(0.84 + 0.18 * spendingRatio, 0.78, 1.02);
        const effectiveRevenueBtc = (expectedBtc / (1 + hurdleRatePct / 100)) * demandFriction;

        // Businesses priced out of BTC returns either stop taking risk to HODL or fall back to USD pricing.
        if (effectiveRevenueBtc < 1.0) {
          if (i === 0 || shop.riskTolerance < 1.04) {
            shop.status = 'hodling';
            shop.monthlySales = 0;
            hodlShops++;
          } else {
            shop.status = 'usd_only';
            shop.monthlySales = round2(68 * (0.45 + 0.55 * spendingRatio));
            usdOnlyShops++;
          }
        } else if (
          volatilityPct > 24 * shop.riskTolerance ||
          l1FeeUsd > 14 * shop.riskTolerance ||
          effectiveRevenueBtc < 1.05
        ) {
          shop.status = 'usd_only';
          shop.monthlySales = round2(74 * (0.5 + 0.5 * spendingRatio));
          usdOnlyShops++;
        } else {
          shop.status = 'open';
          shop.monthlySales = round2(100 * (0.55 + 0.45 * spendingRatio));
          openShops++;
        }
      } else {
        // Productivity deflation control: elastic money keeps margins profitable;
        // goods get cheaper via efficiency, expanding real sales volume.
        shop.status = 'open';
        shop.monthlySales = round2(100 * productivityFactor * (0.85 + 0.2 * spendingRatio));
        openShops++;
      }
      totalMonthlySales += shop.monthlySales;
    }

    const shopsOpenBtcPct = (openShops / SHOP_COUNT) * 100;
    const shopsUsdOnlyPct = (usdOnlyShops / SHOP_COUNT) * 100;
    const shopsClosedHodlPct = (hodlShops / SHOP_COUNT) * 100;

    const realCommerceIndex =
      month === 0 ? 100 : round2((totalMonthlySales / (SHOP_COUNT * 100)) * 100);

    // Update 24 miners -> Carlsten et al. (2016) fee-cliff security instability
    const btcPriceUsdProxy = 60000 * (btcPriceIndex / 100);
    const txsPerBlock = isMonetary ? 2800 : 12000;
    const feeBtcPerBlock = (l1FeeUsd * txsPerBlock) / Math.max(1000, btcPriceUsdProxy);
    const totalBlockRewardBtc = blockSubsidy + feeBtcPerBlock;
    const feeShareOfReward = feeBtcPerBlock / totalBlockRewardBtc;

    let stressedHashShare = 0;
    const subsidyCompression = INITIAL_BLOCK_SUBSIDY / blockSubsidy; // 1, 2, 4...
    for (let m = 0; m < MINER_COUNT; m++) {
      const miner = miners[m]!;
      const effectiveMargin =
        (totalBlockRewardBtc / INITIAL_BLOCK_SUBSIDY) * (btcPriceIndex / 100) -
        miner.costFactor * (0.55 + 0.12 * halvings);
      if (effectiveMargin < 0.15) {
        stressedHashShare += miner.hashShare;
      }
    }

    const securityInstability = isMonetary
      ? clamp(
          10 +
            feeShareOfReward * 52 +
            (subsidyCompression - 1) * 14 +
            stressedHashShare * 24 +
            (volatilityPct / 100) * 12,
          5,
          98,
        )
      : clamp(8 + stressedHashShare * 6 + (volatilityPct / 100) * 4, 4, 20);

    // Paired Lotus metrics:
    // Elastic difficulty-linked issuance avoids halving cliffs and hoarding deflation;
    // abundant L1 capacity prevents channel-open fee walls.
    const lotusShopsOpenPct = clamp(
      94.5 - Math.abs(lotusPriceIndex - 100) * 0.45 + (params.merchantMarginPct - 20) * 0.12,
      88,
      98.5,
    );
    if (month > 0) {
      const lotusMonthlyRealGrowth =
        Math.pow(1 + (params.demandGrowth * 0.18) / 100, 1 / 12) - 1;
      lotusCommerceIndex = round2(
        lotusCommerceIndex * (1 + lotusMonthlyRealGrowth + 0.0012 * (lotusShopsOpenPct / 100)),
      );
    }
    const lotusCustodialSharePct = clamp(1.8 + l2Ratio * 2.4 + Math.abs(noise) * 0.4, 1.0, 6.5);
    const lotusSecurityInstability = clamp(
      7.5 + Math.abs(lotusPriceIndex - 100) * 0.55 + Math.abs(noise) * 0.9,
      5,
      15,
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

    lastAppreciationDuringCyclePct = hurdleRatePct;
    lastVolatilityPct = volatilityPct;
    lastSpendingRatio = spendingRatio;
  }

  const latest = history[history.length - 1]!;
  const coffeeLedger = computeCoffeeLedger(
    params,
    lastAppreciationDuringCyclePct,
    lastVolatilityPct,
    lastSpendingRatio,
  );

  const exportedShops: ShopAgent[] = shops.map((s) => ({
    id: s.id,
    name: s.name,
    status: s.status,
    monthlySales: s.monthlySales,
    marginPct: s.marginPct,
  }));

  // Paired Lotus parallel universe: exact same 40 shops (Sam's Coffee Shop at index 0 always stays open).
  // Match latest.lotus.shopsOpenPct deterministically without perturbing the primary RNG stream.
  const targetLotusOpen = clamp(
    Math.round((latest.lotus.shopsOpenPct / 100) * SHOP_COUNT),
    1,
    SHOP_COUNT,
  );
  const lotusUsdFallbackCount = Math.max(0, SHOP_COUNT - targetLotusOpen);
  const nonSamRanked = shops
    .slice(1)
    .map((s) => ({ id: s.id, resilience: s.marginPct * s.riskTolerance }))
    .sort((a, b) => a.resilience - b.resilience || a.id - b.id);
  const lotusUsdOnlyIds = new Set<number>(
    nonSamRanked.slice(0, lotusUsdFallbackCount).map((entry) => entry.id),
  );

  const exportedLotusShops: ShopAgent[] = shops.map((s) => {
    const isSam = s.id === 0;
    const status: ShopStatus = !isSam && lotusUsdOnlyIds.has(s.id) ? 'usd_only' : 'open';
    const monthlySales =
      status === 'open'
        ? round2(
            latest.lotus.realCommerceIndex *
              (isSam ? 1.02 : 0.94 + 0.12 * clamp(s.riskTolerance / 1.28, 0, 1)),
          )
        : round2(latest.lotus.realCommerceIndex * 0.78);
    return {
      id: s.id,
      name: s.name,
      status,
      monthlySales,
      marginPct: s.marginPct,
    };
  });

  const exportedConsumers: ConsumerAgent[] = consumers.map((c) => ({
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
  };
}
