/** Sizes and script charges for standard keyhash payments. The compiler prices the shape. */
import { LOTUS_MAX_OUTPUT_BRANCHES } from '@givelotus/nakamoto/lotus';
import {
  feeRequirement,
  transactionCost,
  type CostShape,
  type FeeParameters,
} from '@givelotus/compiler/fees';

export { dustMargin, relayFee, type FeeParameters } from '@givelotus/compiler/fees';

/** Version, lock, input count and output count. */
const TRANSACTION_HEADER_BYTES = 16;
/** Outpoint, sequence, kind, path, witness, signature and public key. */
const KEYHASH_INPUT_BYTES = 181;
export const KEYHASH_WITNESS_CU = 256n;

/**
 * Serialized length of a spendable output with one branch and one path: 45 bytes, or 77 when it
 * carries a token. Keyhash and other one-branch addresses receive this output.
 */
export function spendableOutputBytes(options: { token?: boolean } = {}): number {
  return 1 + 8 + (options.token ? 32 : 0) + 1 + 32 + 3;
}

/** Serialized length of an IS_BURN output committing to `branches` 32-byte values (it has no paths). */
export function burnOutputBytes(branches: number, options: { token?: boolean } = {}): number {
  if (!Number.isSafeInteger(branches) || branches < 1 || branches > LOTUS_MAX_OUTPUT_BRANCHES) {
    throw new RangeError(`a burn output has 1..${LOTUS_MAX_OUTPUT_BRANCHES} branch commitments`);
  }
  return 1 + 8 + (options.token ? 32 : 0) + 1 + 32 * branches + 1;
}

/** An output a keyhash payment creates. */
export interface KeyhashFeeOutput {
  readonly bytes: number;
  readonly burn?: boolean;
  /** Token-bearing outputs each add the token burn to the fee. */
  readonly token?: boolean;
}

const NATIVE_OUTPUT_BYTES = spendableOutputBytes();

function count(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > 256) {
    throw new RangeError('input or output count is out of range');
  }
  return value;
}

/** The shape of a standard keyhash payment, before signing. */
export function keyhashPaymentShape(
  inputs: number,
  outputs: number | readonly KeyhashFeeOutput[],
): CostShape & { readonly tokenOutputs: number } {
  const inputCount = count(inputs);
  const created = typeof outputs === 'number'
    ? Array.from({ length: count(outputs) }, (): KeyhashFeeOutput => ({ bytes: NATIVE_OUTPUT_BYTES }))
    : outputs;
  return {
    wireBytes: TRANSACTION_HEADER_BYTES + inputCount * KEYHASH_INPUT_BYTES +
      created.reduce((bytes, output) => bytes + output.bytes, 0),
    inputs: Array.from({ length: inputCount }, () => ({ kind: 'spend', scriptCosts: [KEYHASH_WITNESS_CU] })),
    outputs: created.map(output => ({ burn: output.burn === true })),
    tokenOutputs: created.filter(output => output.token).length,
  };
}

export function keyhashPaymentCost(inputs: number, outputs: number | readonly KeyhashFeeOutput[]): bigint {
  const shape = keyhashPaymentShape(inputs, outputs);
  return transactionCost(shape.wireBytes, shape.inputs.flatMap(input => input.scriptCosts));
}

export function keyhashPaymentFee(
  inputs: number,
  outputs: number | readonly KeyhashFeeOutput[],
  parameters: FeeParameters,
): bigint {
  const shape = keyhashPaymentShape(inputs, outputs);
  return feeRequirement(shape, shape.tokenOutputs, { parameters }).requiredFeeAtoms;
}
