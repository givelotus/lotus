import { decimal, hash, object, type Envelope, type Json, type PinnedView } from '~~/src/client';
import { coinbaseMessages } from '~~/src/miner-message';
import { readWire } from './coinbase-data-loader';

/**
 * Reads the coinbase messages for a block's page, as its transaction page
 * shows them (untrusted: render with CoinbaseMessage). None when there is no
 * readable text.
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
  return coinbaseMessages(await readWire(pinned, coinbase, BigInt(decimal(range.offset)), BigInt(decimal(range.length))));
}
