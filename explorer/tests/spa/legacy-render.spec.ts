import { describe, expect, it } from 'vitest';
import { encodeTyped } from '../../../wallets/node-pwa/src/lib/xpiaddr.js';
import { nativeAddress } from '~~/src/address-codec';
import { ApiError } from '~~/src/client';
import { describeLoadError, parseBranchForm, renderJson, ValidationError } from '~/utils/legacy-render';

const root = '78'.repeat(32);

describe('branch inspector form', () => {
  it('decodes Lotus addresses to branch roots in both hash orders and keeps hex roots', () => {
    const address = encodeTyped('txpi', new Uint8Array(32).fill(0x2a), 1);
    const reversed = nativeAddress(address, 'txpi', false, 'reverse-native').root;
    const native = nativeAddress(address, 'txpi', false, 'native').root;
    expect(reversed).not.toBe(native);
    expect(parseBranchForm({ roots: address + '\n' + root.toUpperCase(), positions: '[]', unspent: false, includeBurn: true }))
      .toEqual({ route: '/branches/outputs', payload: { any_branch: [reversed, root], positions: [], page_size: '25', include_burn: true } });
    expect(parseBranchForm({ roots: address + '\n' + root.toUpperCase(), positions: '[]', unspent: false, includeBurn: true }, undefined, false, 'native'))
      .toEqual({ route: '/branches/outputs', payload: { any_branch: [native, root], positions: [], page_size: '25', include_burn: true } });
  });
  it('validates position predicates', () => {
    expect(parseBranchForm({ roots: '', positions: '[{"position":1,"roots":["' + root + '"]}]', unspent: true, includeBurn: true }))
      .toEqual({ route: '/branches/utxos', payload: { any_branch: [], positions: [{ position: '1', roots: [root] }], page_size: '25' } });
    expect(() => parseBranchForm({ roots: '', positions: '{', unspent: false, includeBurn: true })).toThrow(ValidationError);
    expect(() => parseBranchForm({ roots: '', positions: '[]', unspent: false, includeBurn: true })).toThrow(/at least one/);
  });
});

describe('generic record renderer', () => {
  it('never parses chain text as HTML and links known identities', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const el = renderJson({ memo: evil, txid: root, block_id: '00'.repeat(32) });
    expect(el.querySelector('img')).toBeNull();
    expect(el.textContent).toContain(evil);
    expect(el.querySelector('a')?.getAttribute('href')).toBe('#/transactions/by-id/' + root);
    expect(el.querySelectorAll('a')).toHaveLength(1);
  });

  it('links prev_txid according to input kind including read and expired_spend', () => {
    const readEl = renderJson({ kind: 'read', prev_txid: root, prev_index: '0' });
    expect(readEl.querySelector('a')?.getAttribute('href')).toBe('#/transactions/by-id/' + root);
    const expiredEl = renderJson({ kind: 'expired_spend', prev_txid: root, prev_index: '0' });
    expect(expiredEl.querySelector('a')?.getAttribute('href')).toBe('#/transactions/by-id/' + root);
    const mintEl = renderJson({ kind: 'mint', prev_txid: root, prev_index: '0' });
    expect(mintEl.querySelector('a')?.getAttribute('href')).toBe('#/assets/' + root);
    const coinbaseEl = renderJson({ kind: 'coinbase', prev_txid: root, prev_index: '0' });
    expect(coinbaseEl.querySelector('a')).toBeNull();
  });
});

describe('load errors', () => {
  it('matches the vanilla notice copy', () => {
    expect(describeLoadError(new ApiError(404, 'not_found', 'x'), { route: '/tx/a', hasPrevious: false }).message)
      .toMatch(/No confirmed transaction found/);
    expect(describeLoadError(new ApiError(404, 'not_found', 'x'), { route: '/block/1', hasPrevious: false }))
      .toEqual({ message: 'No matching record was found in the indexed blocks.', retry: false });
    expect(describeLoadError(new ApiError(503, 'index_unavailable', 'x'), { route: '/', hasPrevious: true }).message)
      .toBe('Showing the previous result. New results are temporarily unavailable.');
    expect(describeLoadError(new Error('boom'), { route: '/', hasPrevious: false }))
      .toEqual({ message: 'Invalid or unavailable response: boom', retry: true });
  });
});
