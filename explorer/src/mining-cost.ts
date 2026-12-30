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

/**
 * The form's first values: the example miner on the network as it is now. `hashrate`
 * and `minerAtoms` (the latest block's reward to its miner) are the ones in /stats.
 * The payouts follow from that hashrate at the difficulty of the newest block.
 */
export function miningDefaults(bits: number, hashrate: string, minerAtoms: string): MiningInputs | undefined {
  const exponent = bits >>> 24;
  const mantissa = bits & 0x7fffff;
  if (!Number.isInteger(bits) || bits < 0 || bits > 0xffffffff || !mantissa
      || (bits & 0x800000) !== 0 || exponent < 3 || exponent > 32
      || !/^[1-9][0-9]{0,77}$/.test(hashrate) || !/^[1-9][0-9]{0,38}$/.test(minerAtoms)) {
    return undefined;
  }
  const target = BigInt(mantissa) << BigInt(8 * (exponent - 3));
  const work = Number((1n << 256n) / (target + 1n));
  const minerGigahashes = 2.2;
  const measured = Number(hashrate) / 1e9;
  // The example miner can be faster than a whole test network: then it joins it.
  const networkGigahashes = Number((measured < minerGigahashes ? measured + minerGigahashes : measured).toPrecision(4));
  return {
    wallWatts: 100,
    minerGigahashes,
    networkGigahashes,
    networkPayoutPerHour: Number((Number(minerAtoms) / 1e6 * networkGigahashes * 1e9 * 3600 / work).toPrecision(6)),
    electricityDollarsPerKwh: 0.1817,
  };
}

export function miningCostCalculator(defaults?: MiningInputs) {
  const form = document.createElement('form');
  form.className = 'mining-cost-form';
  const ticker = nativeTicker();
  const heading = node('h3', 'Electricity cost per ' + ticker);
  const result = node('div');
  result.setAttribute('role', 'status');
  result.setAttribute('aria-atomic', 'true');

  const fields: [keyof MiningInputs, string][] = [
    ['wallWatts', 'Miner’s power use (W)'],
    ['minerGigahashes', 'Miner hashrate (GH/s)'],
    ['networkGigahashes', 'Network hashrate (GH/s)'],
    ['networkPayoutPerHour', `Paid to all miners (${ticker} per hour)`],
    ['electricityDollarsPerKwh', 'Electricity price (USD per kWh)'],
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
  form.append(node('button', 'Estimate'));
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
      details.className = 'result-tiles';
      for (const [label, value] of [
        ['Expected mining earnings', format.format(estimate.expectedXpiPerHour) + ` ${ticker} per hour`],
        [`Energy per ${ticker}`, format.format(estimate.kwhPerXpi) + ' kWh (AVU)'],
        [`Electricity cost per ${ticker}`, dollars.format(estimate.dollarsPerXpi)],
      ]) {
        const tile = node('div');
        tile.append(node('dt', label), node('dd', value));
        details.append(tile);
      }
      result.replaceChildren(details);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      result.replaceChildren(node('p', error.message));
    }
  });

  const notes = [];
  if (defaults) {
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    const note = node('p', 'Filled in for an example miner, the network’s hashrate over the last day, today’s difficulty and the ');
    note.className = 'mining-cost-note';
    const source = node('a', 'average U.S. home electricity price (EIA, September 2026)');
    source.setAttribute('href', 'https://www.eia.gov/electricity/monthly/epm_table_grapher.php?t=table_5_06_a');
    note.append(source, '.');
    notes.push(note);
  }
  return [heading, form, result, ...notes];
}
