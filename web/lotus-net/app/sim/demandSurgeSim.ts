/**
 * Deterministic 3-way demand-surge comparison for /tour/ Slide 4.
 *
 * The same 10-year 5x adoption ramp D(t) drives three monetary rules and we
 * report the price of a coffee that costs $5.00 at t = 0 under equation-of-
 * exchange clearing:  P(t) = 5 * (S(t)/S0) / (D(t)/D0).
 *
 *   - Lotus:   exact monthly consensus schedule (stepLotusMonetaryMonth) with
 *              endogenous PoW work: miners chase revenue (purchasing power of XPI
 *              times subsidy per block), so W adjusts toward that equilibrium.
 *   - Bitcoin: fixed 21M cap, 4-year halving issuance, plus a deterministic
 *              halving-cycle speculative value multiplier.
 *   - Fiat:    credit-money CPI path from creditMoneyAbm `current_2026`.
 */
import { runCreditMoneySim, CREDIT_MONEY_PRESETS } from './creditMoneyAbm.ts';
import { createLotusMonetaryState, stepLotusMonetaryMonth } from './lotusMonetary.ts';

export interface DemandSurgeCoffeeSeries {
  /** Annual samples, index 0..10 (years). */
  fiat: number[];
  btc: number[];
  lotus: number[];
}

export const DEMAND_SURGE = {
  YEARS: 10,
  ADOPTION_MULTIPLE: 5,
  START_PRICE_USD: 5,
  LOTUS_START_CHAIN_MONTHS: 480,
  /** Monthly fraction of the gap between current and revenue-equilibrium work closed by miners. */
  LOTUS_WORK_ADJUST_PER_MONTH: 0.15,
  BTC_CYCLE_AMPLITUDE: 0.7,
  BTC_CYCLE_YEARS: 4,
  BTC_START_SUPPLY: 19_700_000,
  BTC_START_SUBSIDY: 3.125,
  BTC_BLOCKS_PER_YEAR: 52_560,
} as const;

/** Adoption/demand multiple D(t)/D0 at fractional year t (exponential 5x ramp). */
export function demandMultiple(tYears: number): number {
  return Math.pow(DEMAND_SURGE.ADOPTION_MULTIPLE, tYears / DEMAND_SURGE.YEARS);
}

const round = (v: number): number => Number(v.toFixed(4));

export function runDemandSurgeCoffeeSim(): DemandSurgeCoffeeSeries {
  const { YEARS, START_PRICE_USD: P0 } = DEMAND_SURGE;
  const months = YEARS * 12;

  // Lotus
  let lotusState = createLotusMonetaryState({
    initialChainMonths: DEMAND_SURGE.LOTUS_START_CHAIN_MONTHS,
  });
  const lotusS0 = lotusState.supplyXpi;
  const lotusRev0 = lotusState.bootstrapPerBlockXpi + lotusState.tailPerBlockXpi;
  let lotusWork = lotusState.workMultiple;
  const lotus: number[] = [P0];

  // Bitcoin (halving at t = 0, 4, 8 relative to the sim start)
  let btcSupply: number = DEMAND_SURGE.BTC_START_SUPPLY;
  const btcS0 = btcSupply;
  const btcCycle = (t: number): number =>
    Math.exp(
      DEMAND_SURGE.BTC_CYCLE_AMPLITUDE *
        Math.sin((2 * Math.PI * (t - 0.25)) / DEMAND_SURGE.BTC_CYCLE_YEARS),
    );
  const btcStartCycle = btcCycle(0);
  const btc: number[] = [P0];

  for (let m = 1; m <= months; m += 1) {
    const t = m / 12;
    const d = demandMultiple(t);

    // Endogenous PoW: miners chase revenue in purchasing-power terms. One XPI is worth
    // v = D/(S/S0) coffees (relative to t = 0); revenue/block = v * subsidy/block.
    const v = d / (lotusState.supplyXpi / lotusS0);
    const lotusSubsidy = lotusState.bootstrapPerBlockXpi + lotusState.tailPerBlockXpi;
    const targetWork = (v * lotusSubsidy) / lotusRev0;
    lotusWork += (targetWork - lotusWork) * DEMAND_SURGE.LOTUS_WORK_ADJUST_PER_MONTH;
    lotusState = stepLotusMonetaryMonth(lotusState, { workMultiple: lotusWork }).state;

    const halvings = Math.floor(t / DEMAND_SURGE.BTC_CYCLE_YEARS);
    const subsidy = DEMAND_SURGE.BTC_START_SUBSIDY / Math.pow(2, halvings);
    btcSupply = Math.min(21_000_000, btcSupply + (subsidy * DEMAND_SURGE.BTC_BLOCKS_PER_YEAR) / 12);

    if (m % 12 === 0) {
      lotus.push(round(P0 * (lotusState.supplyXpi / lotusS0) / d));
      btc.push(round(P0 * (btcSupply / btcS0) / (d * (btcCycle(t) / btcStartCycle))));
    }
  }

  // Fiat: credit-money CPI path (current_2026), index 100 at t = 0
  const credit = runCreditMoneySim(CREDIT_MONEY_PRESETS.current_2026.params, months);
  const cpi0 = credit.history[0]?.cpiReported ?? 100;
  const fiat: number[] = [];
  for (let y = 0; y <= YEARS; y += 1) {
    const tick = credit.history[Math.min(y * 12, credit.history.length - 1)];
    fiat.push(round(P0 * ((tick?.cpiReported ?? cpi0) / cpi0)));
  }
  fiat[0] = P0;

  return { fiat, btc, lotus };
}
