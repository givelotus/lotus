// DOM helpers ported from the vanilla Explorer shell (`src/app.ts`). The record
// renderers in `src/records.ts` and friends take DOM nodes, so these helpers
// keep that contract while the surrounding page structure is Vue.
// All text goes through `textContent` (via `node`); nothing here parses HTML.
import { ApiError, decimal, hash, object, type Envelope, type Json, type ObjectValue, type PinnedView } from '~~/src/client';
import { formatFieldLabel, link, node, outputCard, renderInlineTxAccordion } from '~~/src/records';
import { DEFAULT_NODE_HASH_ORDER, nativeAddress, type NodeHashOrder } from '~~/src/address-codec';
import type { AddressWatches } from '~~/src/address-watches';

export class ValidationError extends Error {}

export function domButton(label: string, fn: () => void): HTMLButtonElement {
  const b = node('button', label) as HTMLButtonElement;
  b.type = 'button';
  b.onclick = fn;
  return b;
}

/** Generic record renderer (the vanilla `render()`), producing hash links that the router maps. */
export function renderJson(value: Json, key = '', parent?: ObjectValue): HTMLElement {
  if (value === null) return node('span', 'Unknown / not applicable');
  if (Array.isArray(value)) {
    const list = node('ol');
    if (!value.length) list.append(node('li', 'No records on this page.'));
    for (const v of value) { const li = node('li'); li.append(renderJson(v)); list.append(li); }
    return list;
  }
  if (typeof value === 'object') {
    const dl = node('dl');
    for (const [k, v] of Object.entries(value)) {
      const dd = node('dd');
      dd.append(renderJson(v, k, value));
      dl.append(node('dt', formatFieldLabel(k)), dd);
    }
    return dl;
  }
  if (key === 'reward_basis' && value === 'native_coinbase_payout') return node('span', 'Gross native coinbase payout (testnet reference)');
  if (key === 'reward_basis' && value === 'native_coinbase_payout_share') return node('span', 'Share of native coinbase payout');
  const prefix = jsonLinkPrefix(key, parent);
  if (prefix && typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) && !(prefix === '/blocks/' && /^0{64}$/.test(value))) {
    const a = node('a', value) as HTMLAnchorElement;
    a.href = '#' + prefix + value;
    return a;
  }
  return node(key.includes('wire') || key.includes('hex') ? 'code' : 'span', String(value));
}

export function jsonLinkPrefix(key: string, parent?: ObjectValue): string | null {
  const prevTxidIsTx = parent?.kind === 'spend' || parent?.kind === 'expired_spend'
    || parent?.kind === 'legacy_spend' || parent?.kind === 'read';
  return key === 'prev_txid' && parent?.kind === 'mint' ? '/assets/'
    : key === 'txid' || (key === 'prev_txid' && prevTxidIsTx) ? '/transactions/by-id/'
      : key === 'txhash' ? '/transactions/by-hash/'
        : key === 'block_id' || key === 'prev_id' ? '/blocks/'
          : key === 'token_id' && parent?.has_token !== false ? '/assets/' : null;
}

export interface SectionOptions {
  payload?: ObjectValue;
  presentation?: (data: ObjectValue) => HTMLElement[];
  /** Called on paging failures that are not aborts (shows the shared notice). */
  onError?: (error: unknown) => void;
  /** Append rows into the existing section instead of new sections per page. */
  onAppend?: (existing: HTMLElement, data: ObjectValue) => void;
}

/**
 * Loads one paged record section (the vanilla `section()`), returning the
 * envelope and the `<section>` element. Follow-up pages are appended inside the
 * same container through a "Load next page" button.
 */
export async function loadSection(pinned: PinnedView, title: string, route: string, options: SectionOptions = {},
  container: HTMLElement = node('div'), existingSection?: HTMLElement): Promise<{ env: Envelope; element: HTMLElement }> {
  const { payload, presentation, onAppend, onError } = options;
  const env = await pinned.get(route, payload);
  pinned.signal.throwIfAborted();
  let s: HTMLElement;
  if (existingSection && onAppend) {
    s = existingSection;
    onAppend(s, env.data);
  } else {
    s = node('section');
    s.append(node('h3', title), ...(presentation ? presentation(env.data) : [renderJson(env.data)]));
    container.append(s);
  }
  if (Array.isArray(env.data.items)) {
    const cursor = env.data.next_cursor;
    if (typeof env.data.exhausted !== 'boolean' || !(cursor === null || typeof cursor === 'string') || (!env.data.exhausted && cursor === null)) {
      throw new Error('Invalid page continuation');
    }
    if (cursor !== null) {
      const url = new URL(route, 'http://local');
      if (url.searchParams.get('cursor') === cursor || payload?.cursor === cursor) throw new Error('Nonadvancing cursor');
      let loadingNext = false;
      const nextPage = domButton('Load next page', () => {
        if (loadingNext || pinned.signal.aborted) return;
        loadingNext = true;
        nextPage.disabled = true;
        nextPage.textContent = 'Loading more…';
        const next = payload
          ? loadSection(pinned, title, route, { ...options, payload: { ...payload, cursor } }, container, onAppend ? s : undefined)
          : (url.searchParams.set('cursor', cursor),
            loadSection(pinned, title, url.pathname + url.search, options, container, onAppend ? s : undefined));
        next.then(() => nextPage.remove(), (err: unknown) => {
          if (pinned.signal.aborted) return;
          loadingNext = false;
          nextPage.disabled = false;
          nextPage.textContent = 'Load next page';
          onError?.(err);
        });
      });
      nextPage.dataset.nextPage = '';
      s.append(nextPage);
    }
  }
  return { env, element: s };
}

export function branchOutputs(data: ObjectValue): HTMLElement[] {
  const present = (item: Json, pending: boolean) => {
    const match = object(item), record = object(match.record);
    const id = hash(record.txid), index = decimal(record.out_idx, 4294967295n);
    const destination = pending ? '/transactions/by-id/' + id : '/outputs/' + id + '/' + index;
    return outputCard(record, renderJson(match), link(destination, 'Output ' + index + ' · ' + id));
  };
  const confirmed = (data.items as Json[]).map(item => present(item, false));
  const pending = (data.unconfirmed_items as Json[] | undefined) ?? [];
  const sections = [node('h4', 'Confirmed snapshot'), ...confirmed];
  if (pending.length) {
    sections.push(node('h4', 'Mempool observations'),
      node('p', 'These outputs and pending spends can change while the confirmed snapshot stays the same.'),
      ...pending.map(item => present(item, true)));
  }
  return sections;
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
          ? 'No confirmed transaction found. Check the network in your wallet or try again after confirmation.'
          : 'No matching record was found in the indexed blocks.',
        retry: false,
      };
    }
    return { message: e.code + ': ' + e.message, retry: true };
  }
  return { message: 'Invalid or unavailable response: ' + (e instanceof Error ? e.message : String(e)), retry: true };
}

/** Inline accordion expansion for transaction tables (block and recent transactions). */
export function transactionExpander(pinned: PinnedView) {
  return async (tx: ObjectValue, container: HTMLElement) => {
    const txid = hash(tx.txid);
    const [ins, outs] = await Promise.all([
      pinned.get('/transactions/by-id/' + txid + '/inputs?page_size=25'),
      pinned.get('/transactions/by-id/' + txid + '/outputs?page_size=25'),
    ]);
    pinned.signal.throwIfAborted();
    container.replaceChildren(...renderInlineTxAccordion(
      tx,
      (ins.data.items as Json[]).map(object),
      (outs.data.items as Json[]).map(object),
    ));
  };
}
