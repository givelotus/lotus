import { decimal, hash, object, type ObjectValue, type PinnedView } from '~~/src/client';
import { legacyInputScript } from '~~/src/coinbase-data';
import { verifyWireDetails } from './legacy-render';

const WIRE_CHUNK = 32768n;

/** Reads `length` wire bytes of a transaction from `offset`, chunk by chunk, in the pinned view. */
export async function readWire(pinned: PinnedView, transaction: ObjectValue, offset: bigint, length: bigint): Promise<string> {
  const total = BigInt(decimal(transaction.wire_size));
  if (offset + length > total) throw new Error('Wire range outside the transaction');
  const route = '/transactions/by-id/' + hash(transaction.txid) + '/wire';
  let hex = '';
  for (let at = offset; at < offset + length;) {
    const want = offset + length - at < WIRE_CHUNK ? offset + length - at : WIRE_CHUNK;
    const wire = await pinned.get(route + '?offset=' + at + '&length=' + want);
    pinned.signal.throwIfAborted();
    verifyWireDetails(transaction, wire.data);
    const bytes = String(wire.data.bytes_hex);
    if (wire.data.offset !== String(at) || BigInt(bytes.length / 2) !== want) throw new Error('Inconsistent transaction wire');
    hex += bytes;
    at += want;
  }
  return hex;
}

/**
 * The coinbase data of a coinbase input, or the input script of a
 * legacy-format coinbase input, as hex; null for any other input.
 */
export async function loadCoinbaseData(pinned: PinnedView, transaction: ObjectValue, input: ObjectValue): Promise<string | null> {
  if (input.kind === 'coinbase') {
    const data = object(input.coinbase_data);
    if (data.present !== true) return null;
    const range = object(data.wire_ref);
    return readWire(pinned, transaction, BigInt(decimal(range.offset)), BigInt(decimal(range.length)));
  }
  if (input.kind === 'legacy_coinbase') {
    const wire = await readWire(pinned, transaction, 0n, BigInt(decimal(transaction.wire_size)));
    return legacyInputScript(wire, Number(decimal(input.input_index, 4294967295n)));
  }
  return null;
}
