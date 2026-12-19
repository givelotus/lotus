import { searchRoute, hash, type SearchKind } from '~~/src/client';
import { DEFAULT_NODE_HASH_ORDER, type NodeHashOrder } from '~~/src/address-codec';
import { decodeAddressForView } from '~~/src/address-view';
import type { AddressWatches } from '~~/src/address-watches';
import { legacyToPath } from './routes';

export type SearchSelection = SearchKind | 'auto';

export const SEARCH_OPTIONS: Readonly<Record<SearchKind, readonly [label: string, hint: string]>> = {
  address: ['Lotus address', 'Paste a Lotus receiving address (xpi1…, txpi1…, or rxpi1…).'],
  txid: ['Find a payment', 'Paste the transaction ID from your wallet.'],
  height: ['Find a block by height', 'Enter a block number, such as 1.'],
  block: ['Find a block by ID', 'Enter the 64-character block ID.'],
  txhash: ['Find a transaction by wire hash', 'Enter the 64-character wire hash.'],
  asset: ['Find a token', 'Enter the 64-character token ID.'],
  branch: ['Find a branch', 'Enter the 64-character branch root.'],
  outpoint: ['Find a transaction output', 'Enter the transaction ID, a colon, and the output number.'],
};

export const SEARCH_KIND_CHOICES: readonly { value: SearchSelection; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'txid', label: 'Transaction ID' },
  { value: 'height', label: 'Block height' },
  { value: 'block', label: 'Block ID' },
  { value: 'txhash', label: 'Transaction wire hash' },
  { value: 'asset', label: 'Token ID' },
  { value: 'branch', label: 'Branch root' },
  { value: 'outpoint', label: 'Output' },
  { value: 'address', label: 'Lotus address' },
];

export const DEFAULT_SEARCH_HINT =
  'Enter a block height, 64-character transaction or block hash, xpi1/txpi1/rxpi1 address, or transaction output.';

export function detectAutoSearchKind(entered: string): { kind: SearchKind; badge: string } | null {
  if (!entered) return null;
  if (/^[0-9a-f]{64}:/i.test(entered) || /^[0-9a-f]{6,64}:[0-9]+$/i.test(entered)) return { kind: 'outpoint', badge: 'Output' };
  if (/^[0-9]{1,20}$/.test(entered)) return { kind: 'height', badge: 'Block height' };
  if (/^(?:t|r)?xpi1/i.test(entered)) return { kind: 'address', badge: 'Address' };
  if (/^[0-9a-f]{64}$/i.test(entered)) return { kind: 'txid', badge: 'Tx / Block' };
  return null;
}

export type SearchOutcome =
  | { ok: true; path: string }
  | { ok: false; message: string };

export interface SearchContext {
  addressWatches?: AddressWatches;
  resetBranch?: boolean;
  hashOrder?: NodeHashOrder;
}

/**
 * Resolves a search box submission to an Explorer path. An auto-detected 64-hex
 * value is tried as a transaction first; the transaction page falls back to the
 * block with the same ID when `?auto=1` is present.
 */
export function resolveSearch(selection: SearchSelection, raw: string, ctx: SearchContext = {}): SearchOutcome {
  const entered = raw.trim();
  const isAuto = selection === 'auto';
  let kind: SearchKind;
  let normalized = entered;
  let autoHash = false;
  if (selection === 'auto') {
    const detected = detectAutoSearchKind(entered);
    kind = detected?.kind ?? 'txid';
    if (detected?.kind === 'txid') {
      normalized = entered.toLowerCase();
      autoHash = true;
    } else if (detected?.kind === 'outpoint') {
      const parts = entered.split(':');
      if (parts.length === 2 && /^[0-9a-f]{64}$/i.test(parts[0] ?? '')) {
        normalized = (parts[0] ?? '').toLowerCase() + ':' + (parts[1] ?? '');
      }
    }
  } else {
    kind = selection;
  }
  try {
    if (kind === 'address') {
      const { address } = decodeAddressForView(
        normalized, ctx.addressWatches, ctx.resetBranch ?? false, ctx.hashOrder ?? DEFAULT_NODE_HASH_ORDER,
      );
      return { ok: true, path: '/address/' + address };
    }
    if (kind === 'branch') {
      return { ok: true, path: '/branches?' + new URLSearchParams({ root: hash(normalized.toLowerCase()) }).toString() };
    }
    const path = legacyToPath(searchRoute(kind, normalized));
    if (!path) throw new Error('Unknown route');
    return { ok: true, path: autoHash ? path + '?auto=1' : path };
  } catch (error) {
    return {
      ok: false,
      message: kind === 'address' && error instanceof Error ? error.message
        : kind === 'txid' && isAuto ? 'Enter a transaction ID, block height, receiving address, or transaction output.'
          : kind === 'txid' ? 'Check the transaction ID. Copy it again from your wallet.' : SEARCH_OPTIONS[kind][1],
    };
  }
}
