import { decimal, hash, object, type Envelope, type Json, type PinnedView } from '~~/src/client';
import { decodeMinerMessage, MAX_MINER_MESSAGE_BYTES, MIN_MINER_MESSAGE_BYTES } from '~~/src/miner-message';
import { readWire } from './coinbase-data-loader';

/**
 * Reads the coinbase miner message for a block's transaction page. Returns the
 * decoded text (untrusted: render with text interpolation only) or null.
 */
export async function loadMinerMessage(transactions: Envelope, pinned: PinnedView): Promise<string | null> {
  const coinbase = (transactions.data.items as Json[]).map(object).find(tx => object(tx.location).tx_index === '0');
  if (!coinbase) return null;
  const route = '/transactions/by-id/' + hash(coinbase.txid);
  const inputPage = await pinned.get(route + '/inputs?page_size=1');
  const first = (inputPage.data.items as Json[])[0];
  if (!first) return null;
  const input = object(first);
  if (input.kind !== 'coinbase' || input.input_index !== '0') return null;
  const data = object(input.coinbase_data);
  if (data.present !== true) return null;
  const range = object(data.wire_ref);
  const length = BigInt(decimal(range.length));
  if (length < MIN_MINER_MESSAGE_BYTES || length > MAX_MINER_MESSAGE_BYTES) return null;
  return decodeMinerMessage(await readWire(pinned, coinbase, BigInt(decimal(range.offset)), length));
}
