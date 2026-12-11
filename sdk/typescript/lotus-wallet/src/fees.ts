/**
 * The relay fee a Lotus node asks for an ordinary transaction, and the cost it is priced on.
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
 * This module has no imports, so a wallet can price a payment without the contract compiler.
 * The compiler's `fees.ts` implements the same cost schedule; both are checked against
 * tools/lotus-v2-reference/vectors/fee_vectors.json.
 */

/** The published rate is in atoms per this many cost units. */
export const FEE_RATE_COST_UNITS = 1000n;
/** Atoms burned for each token-bearing output a transaction creates (2 * DUST_LIMIT). */
export const TOKEN_OUTPUT_BURN_ATOMS = 2n * 546n;

const U64 = (1n << 64n) - 1n;
const WIRE_BYTE_CU = 2n;
const TX_KNEE_SHIFT = 18n;
// Outer (non-VM) weights of the approved cost schedule.
const HASH_BLOCK = 1n;
const INVOCATION_BASE = 6n;
const COIN_READ = 64n;
const COIN_BYTE = 1n;
const KEY_READ = 64n;
const KEY_LEVELS = 27n;
const PATH_MATCH = 2n;
const ASSET_RECORD = 1n;
const MINT_LOOKUP = 2n;

/** One branch witness of an input. */
export interface FeeShapeWitness {
  /** Length of the revealed branch script. */
  readonly scriptBytes: number;
  /** Number of 32-byte proof siblings. */
  readonly siblings: number;
  /** The witness charge: the invocation's VM cost in cost units, including 1 per script byte. */
  readonly vmCu: bigint;
}

export type FeeShapeInput =
  | {
      readonly kind: 'spend';
      /** Serialized input without witness argument vectors. */
      readonly coreBytes: number;
      /** Serialized input as it appears on the wire. */
      readonly fullBytes: number;
      /** Stored size of the spent output: the length of its serialized output. */
      readonly coinOutputBytes: number;
      readonly witnesses: readonly FeeShapeWitness[];
    }
  | {
      readonly kind: 'mint';
      readonly coreBytes: number;
      readonly fullBytes: number;
      readonly witnesses: readonly FeeShapeWitness[];
    };

export interface FeeShapeOutput {
  /** Length of the serialized output. */
  readonly bytes: number;
  /** An IS_BURN output creates no coin, so it carries no state-key charge. */
  readonly burn?: boolean;
}

/** Everything the fee depends on. It is known before signing, because signatures have a fixed length. */
export interface TransactionShape {
  /** Length of the complete serialized transaction, witnesses included. */
  readonly wireBytes: number;
  readonly inputs: readonly FeeShapeInput[];
  readonly outputs: readonly FeeShapeOutput[];
  /** Token-bearing outputs created, change and burns included. Defaults to 0. */
  readonly tokenOutputs?: number;
}

function count(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer`);
  }
  return value;
}
function compactSize(n: number): number {
  return n < 253 ? 1 : n <= 0xffff ? 3 : n <= 0xffffffff ? 5 : 9;
}
/** Hash charge for `n` bytes of input. */
function hashCost(n: number): bigint {
  return HASH_BLOCK * BigInt(Math.ceil((n + 64) / 64));
}
/** Length of the stored coin record for an output of `n` bytes. */
function coinRecordBytes(n: number): number {
  return 32 + 4 + compactSize(n) + n + 8 + 8 + 1 + 1 + 8 + 8;
}
function stateKeyCost(coinBytes: number): bigint {
  return hashCost(36) + hashCost(33 + compactSize(coinBytes) + coinBytes) + KEY_LEVELS * hashCost(67) + KEY_READ;
}

/** `L`, the linear cost of an ordinary transaction, in cost units. */
export function linearCost(shape: TransactionShape): bigint {
  let total = WIRE_BYTE_CU * BigInt(count(shape.wireBytes, 'wireBytes')) + 2n * hashCost(112);
  let spends = 0;
  for (const input of shape.inputs) {
    const core = count(input.coreBytes, 'coreBytes');
    total += hashCost(core) + hashCost(count(input.fullBytes, 'fullBytes'));
    for (const witness of input.witnesses) {
      if (typeof witness.vmCu !== 'bigint' || witness.vmCu < 0n) {
        throw new RangeError('vmCu must be a non-negative bigint');
      }
      const script = count(witness.scriptBytes, 'scriptBytes');
      total +=
        witness.vmCu +
        INVOCATION_BASE +
        hashCost(1 + compactSize(script) + script) +
        BigInt(count(witness.siblings, 'siblings')) * hashCost(65);
    }
    if (input.kind === 'spend') {
      spends += 1;
      const n = count(input.coinOutputBytes, 'coinOutputBytes');
      const coin = coinRecordBytes(n);
      total += COIN_READ + COIN_BYTE * BigInt(coin);
      total += hashCost(compactSize(n) + n) + hashCost(core + compactSize(n) + n);
      total += PATH_MATCH + stateKeyCost(coin);
    } else {
      total += hashCost(0) + MINT_LOOKUP;
    }
  }
  total +=
    (6n * BigInt(Math.max(shape.inputs.length, 1)) + 2n * BigInt(Math.max(shape.outputs.length, 1))) *
    hashCost(66);
  for (const output of shape.outputs) {
    const n = count(output.bytes, 'output bytes');
    total += hashCost(compactSize(n) + n);
    if (!output.burn) total += stateKeyCost(coinRecordBytes(n));
  }
  total += ASSET_RECORD * BigInt(shape.inputs.length + shape.outputs.length + spends);
  if (total > U64) throw new RangeError('transaction linear cost exceeds u64');
  return total;
}

/** `C_tx = L + ((L * L) >> 18)`, the cost the fee is charged on, in cost units. */
export function transactionCost(shape: TransactionShape): bigint {
  const linear = linearCost(shape);
  const cost = linear + ((linear * linear) >> TX_KNEE_SHIFT);
  if (cost > U64) throw new RangeError('transaction cost exceeds u64');
  return cost;
}

/** The burn for `tokenOutputs` token-bearing outputs, in atoms. */
export function tokenOutputBurn(tokenOutputs: number): bigint {
  return TOKEN_OUTPUT_BURN_ATOMS * BigInt(count(tokenOutputs, 'tokenOutputs'));
}

function checkedRate(rate: bigint): bigint {
  if (typeof rate !== 'bigint' || rate <= 0n) {
    throw new RangeError('fee rate must be a positive bigint (atoms per 1,000 cost units)');
  }
  return rate;
}

/** The fee for a transaction of cost `costCu`: `tokenBurn + ceil(costCu * rate / 1000)` atoms. */
export function feeForCost(costCu: bigint, rate: bigint, tokenOutputs = 0): bigint {
  if (typeof costCu !== 'bigint' || costCu < 0n) throw new RangeError('cost must be a non-negative bigint');
  return (
    tokenOutputBurn(tokenOutputs) +
    (costCu * checkedRate(rate) + FEE_RATE_COST_UNITS - 1n) / FEE_RATE_COST_UNITS
  );
}

/**
 * The fee the node asks for `shape` at the published `rate` (atoms per 1,000 cost units):
 * `tokenBurn + ceil(C_tx * rate / 1000)` atoms.
 */
export function feeFor(shape: TransactionShape, rate: bigint): bigint {
  return feeForCost(transactionCost(shape), rate, shape.tokenOutputs ?? 0);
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
