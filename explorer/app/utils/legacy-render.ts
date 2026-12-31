// Input parsing, checks and error texts shared by the record pages, ported from
// the vanilla Explorer shell.
import { ApiError, decimal, hash, type ObjectValue } from '~~/src/client';
import { DEFAULT_NODE_HASH_ORDER, nativeAddress, type NodeHashOrder } from '~~/src/address-codec';
import type { AddressWatches } from '~~/src/address-watches';

export class ValidationError extends Error {}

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
    throw new ValidationError('Enter a Lotus address or a branch ID of 64 hex digits.');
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
    catch { throw new ValidationError('The position must be valid JSON, for example [{"position":"0","roots":["<64-hex>"]}].'); }
  }
  if (!Array.isArray(parsed)) {
    throw new ValidationError('The position must be a JSON list, for example [{"position":"0","roots":["<64-hex>"]}].');
  }
  const positions: ObjectValue[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ValidationError('Each position must be an object with "position" and "roots".');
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
      throw new ValidationError('Each position needs a list of branch IDs ("roots").');
    }
    const roots: string[] = [];
    for (const r of p.roots) {
      try { roots.push(hash(r)); }
      catch { throw new ValidationError('Each branch ID in "roots" must be 64 lowercase hex digits.'); }
    }
    positions.push({ position: posStr, roots });
  }
  if (any_branch.length === 0 && positions.length === 0) throw new ValidationError('Enter an address, a branch ID or a position.');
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
    if (e.status === 409) return { message: 'A new block came in while this was loading. Load it again.', retry: true };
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
