export interface MiningInputs {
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

/** The form's example miner, at the average U.S. home electricity price (EIA, September 2026). */
export const exampleMiner = {wallWatts: 100, minerGigahashes: 2.2, electricityDollarsPerKwh: 0.1817};

export interface NetworkFigures {
  networkGigahashes: number;
  /** What all miners are paid in an hour for each GH/s, at the current difficulty. */
  payoutPerGigahash: number;
}

/**
 * The network as of its newest block, whose header has `bits`. `hashrate` and
 * `minerAtoms` (that block's reward to its miner) are the ones in /stats.
 */
export function networkFigures(bits: number, hashrate: string, minerAtoms: string): NetworkFigures | undefined {
  const exponent = bits >>> 24;
  const mantissa = bits & 0x7fffff;
  if (!Number.isInteger(bits) || bits < 0 || bits > 0xffffffff || !mantissa
      || (bits & 0x800000) !== 0 || exponent < 3 || exponent > 32
      || !/^[1-9][0-9]{0,77}$/.test(hashrate) || !/^[1-9][0-9]{0,38}$/.test(minerAtoms)) {
    return undefined;
  }
  const target = BigInt(mantissa) << BigInt(8 * (exponent - 3));
  const work = Number((1n << 256n) / (target + 1n));
  const measured = Number(hashrate) / 1e9, {minerGigahashes} = exampleMiner;
  return {
    // The example miner can be faster than a whole test network: then it joins it.
    networkGigahashes: Number((measured < minerGigahashes ? measured + minerGigahashes : measured).toPrecision(4)),
    payoutPerGigahash: Number(minerAtoms) / 1e6 * 1e9 * 3600 / work,
  };
}

/** The payouts per hour of a network of this hashrate: the latest miner reward times the blocks it finds. */
export function networkPayout(networkGigahashes: number, {payoutPerGigahash}: NetworkFigures): number {
  return Number((networkGigahashes * payoutPerGigahash).toPrecision(6));
}
