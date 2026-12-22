/** Transaction cost and fees at the rates published for one chain tip. */
export { MAX_MONEY } from './limits.js';
export { staticInvocationCu, type FieldSizes } from './vm-cost.js';

const U64_MAX = (1n << 64n) - 1n;
export const WIRE_BYTE_COST = 2n;
export const DEFAULT_MAX_FEE_MULTIPLE = 100n;
/**
 * Wire bytes of one read input (input kind 05). A read pays for itself by these
 * bytes (2 cu each, 82 cu) and nothing else: it runs no script, so it adds no
 * script charge, and it spends nothing, so it earns no dust discount.
 */
export const READ_INPUT_WIRE_BYTES = 41;

export type FeeParameters = Readonly<{
  relayAtomsPerKcu: bigint;
  floorAtomsPerKcu: bigint;
  dustLimitAtoms: bigint;
}>;

export type FeePolicy = Readonly<{
  parameters: FeeParameters;
  maxFeeAtoms?: bigint;
  /** Known static script charges keyed by input and witness index. */
  invocationCu?: Readonly<Record<string, bigint>>;
}>;

export type CostShapeInput = Readonly<{
  kind: 'spend' | 'mint' | 'expired-spend';
  scriptCosts: readonly bigint[];
}>;

export type CostShape = Readonly<{
  /** The whole wire, read inputs' 41 bytes each included. */
  wireBytes: number;
  /** The consuming inputs. Read inputs have no entry: no script charge, nothing spent. */
  inputs: readonly CostShapeInput[];
  outputs: readonly { readonly burn: boolean }[];
}>;

function nonnegative(value: bigint, name: string): bigint {
  if (typeof value !== 'bigint' || value < 0n) {
    throw new RangeError(`${name} must be a nonnegative bigint`);
  }
  return value;
}

function count(value: number, name: string): bigint {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a nonnegative integer`);
  }
  return BigInt(value);
}

function positive(value: bigint, name: string): bigint {
  if (nonnegative(value, name) === 0n) throw new RangeError(`${name} must be positive`);
  return value;
}

function ceilDivide(numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator - 1n) / denominator;
}

export function transactionCost(wireBytes: number, scriptCosts: Iterable<bigint>): bigint {
  let cost = WIRE_BYTE_COST * count(wireBytes, 'wire byte count');
  for (const charge of scriptCosts) cost += nonnegative(charge, 'script cost');
  if (cost > U64_MAX) throw new RangeError('transaction cost exceeds u64');
  return cost;
}

/** The exact relay fee before any wallet margin for future dust changes. */
export function relayFee(
  cost: bigint,
  tokenOutputs: number,
  coinsSpent: number,
  coinsCreated: number,
  parameters: FeeParameters,
) {
  if (nonnegative(cost, 'transaction cost') > U64_MAX) throw new RangeError('transaction cost exceeds u64');
  const relay = positive(parameters.relayAtomsPerKcu, 'relay rate');
  const floor = positive(parameters.floorAtomsPerKcu, 'floor rate');
  const dust = positive(parameters.dustLimitAtoms, 'dust limit');
  const tokens = count(tokenOutputs, 'token output count');
  const removed = count(coinsSpent, 'coins spent') - count(coinsCreated, 'coins created');
  const tokenOutputBurnAtoms = 2n * dust * tokens;
  const costFeeAtoms = ceilDivide(cost * relay, 1000n);
  const floorFeeAtoms = ceilDivide(cost * floor, 1000n);
  const discounted = costFeeAtoms - dust * (removed > 0n ? removed : 0n);
  const feeAfterDiscount = discounted > floorFeeAtoms ? discounted : floorFeeAtoms;
  return {
    tokenOutputBurnAtoms,
    costFeeAtoms,
    floorFeeAtoms,
    removalDiscountAtoms: costFeeAtoms - feeAfterDiscount,
    minimumFeeAtoms: tokenOutputBurnAtoms + feeAfterDiscount,
  };
}

/** Allows for a one-percent increase in the dust limit, rounded up to a whole atom. */
export function dustMargin(dustLimitAtoms: bigint): bigint {
  return ceilDivide(dustLimitAtoms, 100n);
}

export function feeFloor(blockSizeLimit: bigint, subsidy: bigint, baseRate: bigint, blockCost: bigint) {
  const capacityPower = (2n * positive(blockSizeLimit, 'block size limit')) ** 10n;
  const numerator = nonnegative(baseRate, 'base rate') * capacityPower +
    2000n * nonnegative(subsidy, 'subsidy') * nonnegative(blockCost, 'block cost') ** 9n;
  const denominator = 1000n * capacityPower;
  return {
    numerator,
    denominator,
    ratePerKcu: ceilDivide(1000n * numerator, denominator),
    fee: (cost: bigint) => ceilDivide(nonnegative(cost, 'transaction cost') * numerator, denominator),
  };
}

export type FeeRequirement = ReturnType<typeof relayFee> & {
  wireBytes: number;
  transactionCostCu: bigint;
  requiredFeeAtoms: bigint;
  maxFeeAtoms: bigint;
};

export function feeRequirement(shape: CostShape, tokenOutputs: number, policy: FeePolicy): FeeRequirement {
  const cost = transactionCost(shape.wireBytes, shape.inputs.flatMap(input => input.scriptCosts));
  const coinsSpent = shape.inputs.filter(input => input.kind !== 'mint').length;
  const coinsCreated = shape.outputs.filter(output => !output.burn).length;
  const fee = relayFee(cost, tokenOutputs, coinsSpent, coinsCreated, policy.parameters);
  const margin = 2n * dustMargin(policy.parameters.dustLimitAtoms) * BigInt(tokenOutputs);
  return {
    ...fee,
    wireBytes: shape.wireBytes,
    transactionCostCu: cost,
    requiredFeeAtoms: fee.minimumFeeAtoms + margin,
    maxFeeAtoms: policy.maxFeeAtoms === undefined
      ? DEFAULT_MAX_FEE_MULTIPLE * fee.minimumFeeAtoms
      : nonnegative(policy.maxFeeAtoms, 'maximum fee'),
  };
}
