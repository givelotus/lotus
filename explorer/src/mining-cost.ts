import { node } from './records.js';
import { nativeTicker } from './network-base.js';

interface MiningInputs {
  wallWatts: number;
  minerGigahashes: number;
  networkGigahashes: number;
  networkPayoutPerHour: number;
  electricityDollarsPerKwh: number;
}

export function estimateMiningCost(inputs: MiningInputs) {
  const {wallWatts, minerGigahashes, networkGigahashes, networkPayoutPerHour, electricityDollarsPerKwh} = inputs;
  if (![wallWatts, minerGigahashes, networkGigahashes, networkPayoutPerHour].every(value => Number.isFinite(value) && value > 0)
      || !Number.isFinite(electricityDollarsPerKwh) || electricityDollarsPerKwh < 0) {
    throw new Error('Enter positive power, hashrates and payout, and an electricity rate of zero or more.');
  }
  if (minerGigahashes > networkGigahashes) {
    throw new Error('The miner’s hashrate must be included in the network total.');
  }

  const expectedXpiPerHour = minerGigahashes / networkGigahashes * networkPayoutPerHour;
  const kwhPerXpi = wallWatts / 1000 / expectedXpiPerHour;
  const dollarsPerXpi = kwhPerXpi * electricityDollarsPerKwh;
  if (![expectedXpiPerHour, kwhPerXpi, dollarsPerXpi].every(Number.isFinite)
      || expectedXpiPerHour === 0 || kwhPerXpi === 0 || (electricityDollarsPerKwh > 0 && dollarsPerXpi === 0)) {
    throw new Error('These figures are outside the calculator’s range.');
  }
  return {expectedXpiPerHour, kwhPerXpi, dollarsPerXpi};
}

export function recentMiningDefaults(bits: number, intervals: number, spanSeconds: number) {
  const exponent = bits >>> 24;
  const mantissa = bits & 0x7fffff;
  if (!Number.isInteger(bits) || bits < 0 || bits > 0xffffffff || !mantissa
      || (bits & 0x800000) !== 0 || exponent < 3 || exponent > 32
      || !Number.isInteger(intervals) || intervals < 1 || !Number.isFinite(spanSeconds) || spanSeconds <= 0) {
    return undefined;
  }
  const target = BigInt(mantissa) << BigInt(8 * (exponent - 3));
  const work = Number((1n << 256n) / (target + 1n));
  const observedNetworkGigahashes = work * intervals / spanSeconds / 1e9;
  const minerGigahashes = 2.2;
  return {
    wallWatts: 100,
    minerGigahashes,
    networkGigahashes: Number((minerGigahashes + observedNetworkGigahashes).toPrecision(9)),
    networkPayoutPerHour: Number((5000 * intervals * 3600 / spanSeconds).toPrecision(6)),
    electricityDollarsPerKwh: 0.1817,
  };
}

export function miningCostCalculator(defaults?: MiningInputs) {
  const form = document.createElement('form');
  form.className = 'mining-cost-form';
  const ticker = nativeTicker();
  const heading = node('h2', 'Mining electricity cost');
  const description = node('p', `Estimate the electricity needed to earn one ${ticker}. Use Lotus mining hashrates and miner payouts from the same period. Figures entered here are a scenario.`);
  const assumptions = node('p', defaults
    ? `Defaults use recent block timing and the latest difficulty. The example adds a 2.2 GH/s miner at an assumed 100 W and assumes 5,000 ${ticker} per block before pool fees. Replace these values with your own measurements.`
    : 'Recent network figures are unavailable. Fill in your own hashrate and payout estimates.');
  if (defaults) {
    const source = node('a', 'U.S. residential electricity average (EIA, September 2026)');
    source.setAttribute('href', 'https://www.eia.gov/electricity/monthly/epm_table_grapher.php?t=table_5_06_a');
    assumptions.append(' Electricity uses the ', source, '.');
  }
  const result = node('div');
  result.setAttribute('role', 'status');
  result.setAttribute('aria-atomic', 'true');

  const fields: [keyof MiningInputs, string][] = [
    ['wallWatts', 'Miner power at the wall (W)'],
    ['minerGigahashes', 'Miner hashrate (GH/s)'],
    ['networkGigahashes', 'Network hashrate, including this miner (GH/s)'],
    ['networkPayoutPerHour', `Network payouts to miners (${ticker} per hour)`],
    ['electricityDollarsPerKwh', 'Your electricity rate (USD per kWh)'],
  ];
  const controls = new Map(fields.map(([key, title]) => {
    const label = node('label', title);
    const input = document.createElement('input');
    input.type = 'number';
    input.min = '0';
    input.step = 'any';
    input.name = key;
    input.required = true;
    if (defaults) input.value = String(defaults[key]);
    label.append(input);
    form.append(label);
    return [key, input] as const;
  }));
  const payoutNote = node('p', 'Count the reward kept by miners, including their fee share if known. Use only their subsidy share when fee data is unavailable.');
  payoutNote.id = 'mining-payout-note';
  controls.get('networkPayoutPerHour')?.setAttribute('aria-describedby', payoutNote.id);
  controls.get('networkPayoutPerHour')?.closest('label')?.after(payoutNote);
  form.append(node('button', 'Estimate'));
  const caveat = node('p', 'One AVU is one kWh. This is an electricity-only break-even estimate. Hardware, other operating costs and market price are outside the calculation.');
  form.addEventListener('input', () => result.replaceChildren());
  form.addEventListener('submit', event => {
    event.preventDefault();
    const value = (key: keyof MiningInputs) => controls.get(key)?.valueAsNumber ?? NaN;
    try {
      const estimate = estimateMiningCost({
        wallWatts: value('wallWatts'),
        minerGigahashes: value('minerGigahashes'),
        networkGigahashes: value('networkGigahashes'),
        networkPayoutPerHour: value('networkPayoutPerHour'),
        electricityDollarsPerKwh: value('electricityDollarsPerKwh'),
      });
      const format = new Intl.NumberFormat(undefined, {maximumSignificantDigits: 6});
      const dollars = new Intl.NumberFormat(undefined, {
        style: 'currency', currency: 'USD', maximumSignificantDigits: 6,
      });
      const details = node('dl');
      for (const [label, value] of [
        ['Expected mining earnings', format.format(estimate.expectedXpiPerHour) + ` ${ticker} per hour`],
        [`Energy per ${ticker}`, format.format(estimate.kwhPerXpi) + ' kWh (AVU)'],
        [`Electricity cost per ${ticker}`, dollars.format(estimate.dollarsPerXpi)],
      ]) {
        details.append(node('dt', label), node('dd', value));
      }
      result.replaceChildren(details);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      result.replaceChildren(node('p', error.message));
    }
  });

  if (defaults) form.dispatchEvent(new Event('submit', { cancelable: true }));
  return [heading, description, assumptions, form, result, caveat];
}
