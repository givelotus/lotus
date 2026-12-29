// DOM helpers ported from the vanilla Explorer shell (`src/app.ts`). The record
// renderers in `src/records.ts` and friends take DOM nodes, so these helpers
// keep that contract while the surrounding page structure is Vue.
// All text goes through `textContent` (via `node`); nothing here parses HTML.
import { ApiError, decimal, hash, type Envelope, type ObjectValue, type RecordView } from '~~/src/client';
import { node } from '~~/src/records';
import { DEFAULT_NODE_HASH_ORDER, nativeAddress, type NodeHashOrder } from '~~/src/address-codec';
import type { AddressWatches } from '~~/src/address-watches';

export class ValidationError extends Error {}

export function domButton(label: string, fn: () => void): HTMLButtonElement {
  const b = node('button', label) as HTMLButtonElement;
  b.type = 'button';
  b.onclick = fn;
  return b;
}

export interface SectionOptions {
  presentation: (data: ObjectValue) => HTMLElement[];
  /** Called on paging failures that are not aborts (shows the shared notice). */
  onError?: (error: unknown) => void;
}

/**
 * Loads one paged record section (the vanilla `section()`), returning the
 * envelope and the `<section>` element. Follow-up pages are appended inside the
 * same container through a "Load next page" button.
 */
export async function loadSection(pinned: RecordView, title: string, route: string, options: SectionOptions,
  container: HTMLElement = node('div')): Promise<{ env: Pick<Envelope, 'data'>; element: HTMLElement }> {
  const env = await pinned.get(route);
  pinned.signal.throwIfAborted();
  const s = node('section');
  s.append(node('h3', title), ...options.presentation(env.data));
  container.append(s);
  const cursor = env.data.next_cursor;
  if (typeof env.data.exhausted !== 'boolean' || !(cursor === null || typeof cursor === 'string') || (!env.data.exhausted && cursor === null)) {
    throw new Error('Invalid page continuation');
  }
  if (cursor !== null) {
    const url = new URL(route, 'http://local');
    if (url.searchParams.get('cursor') === cursor) throw new Error('Nonadvancing cursor');
    url.searchParams.set('cursor', cursor);
    const nextPage = domButton('Load next page', () => {
      if (nextPage.disabled || pinned.signal.aborted) return;
      nextPage.disabled = true;
      nextPage.textContent = 'Loading more…';
      loadSection(pinned, title, url.pathname + url.search, options, container).then(() => nextPage.remove(), (err: unknown) => {
        if (pinned.signal.aborted) return;
        nextPage.disabled = false;
        nextPage.textContent = 'Load next page';
        options.onError?.(err);
      });
    });
    nextPage.dataset.nextPage = '';
    s.append(nextPage);
  }
  return { env, element: s };
}

export function verifyWireDetails(transaction: ObjectValue, chunk: ObjectValue) {
  if (chunk.txid !== transaction.txid || chunk.txhash !== transaction.txhash || chunk.total_bytes !== transaction.wire_size) {
    throw new Error('The node returned conflicting wire details for this transaction.');
  }
}

export function resolveBranchToken(
  raw: string,
  addressWatches?: AddressWatches,
  resetBranch = false,
  hashOrder: NodeHashOrder = DEFAULT_NODE_HASH_ORDER,
): string {
  const trimmed = raw.trim();
  if (/^(?:t|r)?xpi1/i.test(trimmed)) {
    const lower = trimmed.toLowerCase();
    const hrp = lower.startsWith('txpi1') ? 'txpi' : lower.startsWith('rxpi1') ? 'rxpi' : 'xpi';
    try {
      if (addressWatches && addressWatches.hrp === hrp) return addressWatches.decode(trimmed).root;
      return nativeAddress(trimmed, hrp, resetBranch, hashOrder).root;
    } catch (err) {
      throw new ValidationError(err instanceof Error ? err.message : 'Enter a valid Lotus receiving address or 64-character hex branch root.');
    }
  }
  try {
    return hash(trimmed.toLowerCase());
  } catch {
    throw new ValidationError('Enter a 64-character lowercase hex ID for each branch root, or paste a Lotus receiving address.');
  }
}

export interface BranchFormInput {
  roots: string;
  positions: string;
  unspent: boolean;
  includeBurn: boolean;
}

/** Validates the branch inspector form into the branch-index API route and payload. */
export function parseBranchForm(
  input: BranchFormInput,
  addressWatches?: AddressWatches,
  resetBranch = false,
  hashOrder: NodeHashOrder = DEFAULT_NODE_HASH_ORDER,
): { route: string; payload: ObjectValue } {
  const any_branch = input.roots.split(/\s+/).filter(Boolean).map(r => resolveBranchToken(r, addressWatches, resetBranch, hashOrder));
  const rawPositions = input.positions.trim();
  let parsed: unknown = [];
  if (rawPositions) {
    try { parsed = JSON.parse(rawPositions); }
    catch { throw new ValidationError('Position predicates must be valid JSON, e.g. [{"position":"0","roots":["<64-hex>"]}].'); }
  }
  if (!Array.isArray(parsed)) {
    throw new ValidationError('Position predicates must be a JSON array, e.g. [{"position":"0","roots":["<64-hex>"]}].');
  }
  const positions: ObjectValue[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ValidationError('Each position predicate must be an object with "position" and "roots".');
    }
    const p = item as Record<string, unknown>;
    let posStr: string;
    if (typeof p.position === 'number') {
      if (!Number.isInteger(p.position) || p.position < 0 || p.position > 255) throw new ValidationError('Position must be an integer from 0 to 255.');
      posStr = String(p.position);
    } else {
      try { posStr = decimal(p.position, 255n); }
      catch { throw new ValidationError('Position must be an integer from 0 to 255.'); }
    }
    if (!Array.isArray(p.roots) || p.roots.length === 0) {
      throw new ValidationError('Each position predicate must include a non-empty array of 64-character lowercase hex roots.');
    }
    const roots: string[] = [];
    for (const r of p.roots) {
      try { roots.push(hash(r)); }
      catch { throw new ValidationError('Each position predicate root must be a 64-character lowercase hex ID.'); }
    }
    positions.push({ position: posStr, roots });
  }
  if (any_branch.length === 0 && positions.length === 0) throw new ValidationError('Enter at least one branch root or position predicate.');
  const payload: ObjectValue = { any_branch, positions, page_size: '25' };
  if (!input.unspent) payload.include_burn = input.includeBurn;
  return { route: input.unspent ? '/branches/utxos' : '/branches/outputs', payload };
}

/** Human-readable message for a failed load (mirrors the vanilla `error()`). */
export function describeLoadError(e: unknown, context: { route: string; hasPrevious: boolean }): { message: string; retry: boolean } {
  if (e instanceof ValidationError) return { message: e.message, retry: false };
  if (e instanceof ApiError) {
    if (e.status === 503) {
      return {
        message: context.hasPrevious ? 'Showing the previous result. New results are temporarily unavailable.' : 'The explorer is temporarily unavailable.',
        retry: true,
      };
    }
    if (e.status === 409) return { message: 'Snapshot changed. Paging cleared; reload for a fresh observation.', retry: true };
    if (e.status === 404) {
      return {
        message: context.route.startsWith('/tx/')
          ? 'No transaction with this ID is in a block or waiting for one. Check the ID and the network in your wallet.'
          : 'No matching record was found in the indexed blocks.',
        retry: false,
      };
    }
    return { message: e.code + ': ' + e.message, retry: true };
  }
  return { message: 'Invalid or unavailable response: ' + (e instanceof Error ? e.message : String(e)), retry: true };
}
