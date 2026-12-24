import { decimal, hash, object, type Envelope, type Json, type PinnedView } from '~~/src/client';
import { coinbaseText } from '~~/src/coinbase-data';
import { decodeMinerMessage } from '~~/src/miner-message';
import { readWire } from './coinbase-data-loader';

/**
 * Reads the coinbase message for a block's page: a recognized
 * `lotus:vanity:v1` payload, or else the readable text of the coinbase data
 * as a transaction page shows it (a pool writes a miner's message as a data
 * push). Returns the texts (untrusted: render with text interpolation only),
 * none when there is no readable text.
 */
export async function loadMinerMessage(transactions: Envelope, pinned: PinnedView): Promise<string[]> {
  const coinbase = (transactions.data.items as Json[]).map(object).find(tx => object(tx.location).tx_index === '0');
  if (!coinbase) return [];
  const route = '/transactions/by-id/' + hash(coinbase.txid);
  const inputPage = await pinned.get(route + '/inputs?page_size=1');
  const first = (inputPage.data.items as Json[])[0];
  if (!first) return [];
  const input = object(first);
  if (input.kind !== 'coinbase' || input.input_index !== '0') return [];
  const data = object(input.coinbase_data);
  if (data.present !== true) return [];
  const range = object(data.wire_ref);
  const hex = await readWire(pinned, coinbase, BigInt(decimal(range.offset)), BigInt(decimal(range.length)));
  const vanity = decodeMinerMessage(hex);
  return vanity === null ? coinbaseText(hex) : [vanity];
}
