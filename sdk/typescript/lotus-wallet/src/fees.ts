/**
 * The relay fee a Lotus node asks for an ordinary payment.
 *
 *   fee = tokenBurn + ceil(C_tx * rate / 1000)
 *
 * - `rate` is the node's published fee rate, in atoms per 1,000 cost units. It follows the chain
 *   and is read from Chronik `GET /status` (`fee_rate.atoms_per_kcu`); nothing here assumes one.
 * - `C_tx = L + ((L * L) >> 18)` is the transaction's cost, and `L` its linear cost: 2 cost units
 *   per wire byte plus the hashing, signature, invocation, storage and state-key charges of
 *   docs/lotus/decisions/resources-and-parameters.md. `L` depends on the outputs the transaction
 *   spends as well as on the transaction, so a fee cannot be computed from wire bytes alone.
 * - `tokenBurn = 2 * 546 * tokenOutputs`, for every token-bearing output the transaction creates.
 *
 * The arithmetic is not implemented here. `@givelotus/compiler/fees` is its one implementation
 * (linear cost, `C_tx`, token burn and the fee at a published rate), and every function below
 * calls it. This module adds the shape of the standard keyhash payment, so a wallet can price a
 * candidate inside its coin-selection loop, and keeps the names wallets already import.
 */
import {
  APPROVED_COST_SCHEDULE,
  FEE_RATE_COST_UNITS,
  SPEC_FEE_PARAMETERS,
  linearCost as compilerLinearCost,
  relayCost,
  relayFee,
  relayFeeForCost,
  tokenOutputBurn as compilerTokenOutputBurn,
  type CostShape,
  type CostShapeInput,
  type CostShapeOutput,
  type CostShapeWitness,
} from '@givelotus/compiler/fees';

/** The published rate is in atoms per this many cost units. */
export { FEE_RATE_COST_UNITS };

/** One branch witness of an input: script length, proof siblings and the invocation's VM charge. */
export type FeeShapeWitness = CostShapeWitness;
/** A spend input (with the stored size of the output it spends) or a mint input. */
export type FeeShapeInput = CostShapeInput;
/** An output's serialized length; an IS_BURN output creates no coin. */
export type FeeShapeOutput = CostShapeOutput;

/** Everything the fee depends on. It is known before signing, because signatures have a fixed length. */
export interface TransactionShape extends CostShape {
  /** Token-bearing outputs created, change and burns included. Defaults to 0. */
  readonly tokenOutputs?: number;
}

/** `L`, the linear cost of an ordinary transaction, in cost units. */
export function linearCost(shape: TransactionShape): bigint {
  return compilerLinearCost(shape, APPROVED_COST_SCHEDULE);
}

/** `C_tx = L + ((L * L) >> 18)`, the cost the fee is charged on, in cost units. */
export function transactionCost(shape: TransactionShape): bigint {
  return relayCost(shape);
}

/** The burn for `tokenOutputs` token-bearing outputs, in atoms. */
export function tokenOutputBurn(tokenOutputs: number): bigint {
  return compilerTokenOutputBurn(tokenOutputs, SPEC_FEE_PARAMETERS);
}

/** Atoms burned for each token-bearing output a transaction creates (2 * DUST_LIMIT). */
export const TOKEN_OUTPUT_BURN_ATOMS = tokenOutputBurn(1);

/** The fee for a transaction of cost `costCu`: `tokenBurn + ceil(costCu * rate / 1000)` atoms. */
export function feeForCost(costCu: bigint, rate: bigint, tokenOutputs = 0): bigint {
  return relayFeeForCost(costCu, rate, tokenOutputs);
}

/**
 * The fee the node asks for `shape` at the published `rate` (atoms per 1,000 cost units):
 * `tokenBurn + ceil(C_tx * rate / 1000)` atoms.
 */
export function feeFor(shape: TransactionShape, rate: bigint): bigint {
  return relayFee(shape, rate, shape.tokenOutputs ?? 0);
}

// ---------------------------------------------------------------------------
// The standard keyhash payment: every input spends a one-branch keyhash (address type 1) coin
// with one full-transaction signature.

/** Version, lock, input count and output count. */
const TRANSACTION_HEADER_BYTES = 16;
/** Keyhash branch script: a 32-byte key hash and its check. */
const KEYHASH_SCRIPT_BYTES = 37;
/** Outpoint, sequence, kind, path index, witness count, script and sibling count. */
const KEYHASH_INPUT_CORE_BYTES = 82;
/** The core plus the argument vector: a 64-byte signature and the 32-byte key. */
const KEYHASH_INPUT_FULL_BYTES = 181;
/** VM charge of one keyhash spend; it does not vary with the transaction. */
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
  if (!Number.isSafeInteger(branches) || branches < 1 || branches > 16) {
    throw new RangeError('a burn output has 1..16 branch commitments');
  }
  return 1 + 8 + (options.token ? 32 : 0) + 1 + 32 * branches + 1;
}

/** A coin a keyhash payment spends: the serialized length of the output that created it. */
export interface KeyhashFeeInput {
  readonly coinOutputBytes: number;
}
/** An output a keyhash payment creates. */
export interface KeyhashFeeOutput {
  readonly bytes: number;
  readonly burn?: boolean;
  /** Token-bearing outputs each add the token burn to the fee. */
  readonly token?: boolean;
}

const NATIVE_OUTPUT_BYTES = spendableOutputBytes();

function count(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer`);
  }
  return value;
}

/**
 * The shape of a keyhash payment before it is signed. `inputs` and `outputs` are either counts
 * of ordinary native coins and outputs (45 bytes each) or explicit lists, for token coins,
 * token outputs and burns.
 */
export function keyhashPaymentShape(
  inputs: number | readonly KeyhashFeeInput[],
  outputs: number | readonly KeyhashFeeOutput[],
): TransactionShape {
  const spent: readonly KeyhashFeeInput[] =
    typeof inputs === 'number'
      ? Array.from({ length: count(inputs, 'input count') }, () => ({ coinOutputBytes: NATIVE_OUTPUT_BYTES }))
      : inputs;
  const created: readonly KeyhashFeeOutput[] =
    typeof outputs === 'number'
      ? Array.from({ length: count(outputs, 'output count') }, () => ({ bytes: NATIVE_OUTPUT_BYTES }))
      : outputs;
  const witness: FeeShapeWitness = { scriptBytes: KEYHASH_SCRIPT_BYTES, siblings: 0, vmCu: KEYHASH_WITNESS_CU };
  return {
    wireBytes:
      TRANSACTION_HEADER_BYTES +
      spent.length * KEYHASH_INPUT_FULL_BYTES +
      created.reduce((sum, output) => sum + count(output.bytes, 'output bytes'), 0),
    inputs: spent.map((coin) => ({
      kind: 'spend' as const,
      coreBytes: KEYHASH_INPUT_CORE_BYTES,
      fullBytes: KEYHASH_INPUT_FULL_BYTES,
      coinOutputBytes: coin.coinOutputBytes,
      witnesses: [witness],
    })),
    outputs: created.map((output) => ({ bytes: output.bytes, ...(output.burn ? { burn: true } : {}) })),
    tokenOutputs: created.reduce((sum, output) => sum + (output.token ? 1 : 0), 0),
  };
}

/** `C_tx` of a keyhash payment, for pricing a candidate inside a coin-selection loop. */
export function keyhashPaymentCost(
  inputs: number | readonly KeyhashFeeInput[],
  outputs: number | readonly KeyhashFeeOutput[],
): bigint {
  return transactionCost(keyhashPaymentShape(inputs, outputs));
}

/** The fee of a keyhash payment at the published `rate`, token burn included. */
export function keyhashPaymentFee(
  inputs: number | readonly KeyhashFeeInput[],
  outputs: number | readonly KeyhashFeeOutput[],
  rate: bigint,
): bigint {
  return feeFor(keyhashPaymentShape(inputs, outputs), rate);
}
