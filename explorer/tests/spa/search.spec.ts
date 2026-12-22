import { describe, expect, it } from 'vitest';
import { encodeTyped } from '../../../wallets/node-pwa/src/lib/xpiaddr.js';
import { detectAutoSearchKind, resolveSearch } from '~/utils/search';

const h = 'ee'.repeat(32);
const address = encodeTyped('txpi', new Uint8Array(32).fill(0x2a), 1);

describe('search auto-detection', () => {
  it('labels inputs like the vanilla search bar', () => {
    expect(detectAutoSearchKind('1234')?.badge).toBe('Block height');
    expect(detectAutoSearchKind(address)?.badge).toBe('Address');
    expect(detectAutoSearchKind(h.toUpperCase())?.badge).toBe('Tx / Block');
    expect(detectAutoSearchKind(h + ':1')?.badge).toBe('Output');
    expect(detectAutoSearchKind(h + ':')?.badge).toBe('Output');
    expect(detectAutoSearchKind("' OR '1'='1:1")).toBeNull();
    expect(detectAutoSearchKind('https://lotus.net')).toBeNull();
    expect(detectAutoSearchKind('hello')).toBeNull();
  });
});

describe('search resolution', () => {
  it('routes heights, hashes, outputs, tokens and branches', () => {
    expect(resolveSearch('auto', ' 12 ')).toEqual({ ok: true, path: '/block/12' });
    expect(resolveSearch('auto', h.toUpperCase())).toEqual({ ok: true, path: '/tx/' + h + '?auto=1' });
    expect(resolveSearch('auto', h.toUpperCase() + ':2')).toEqual({ ok: true, path: '/output/' + h + '/2' });
    expect(resolveSearch('block', h)).toEqual({ ok: true, path: '/block/' + h });
    expect(resolveSearch('txhash', h)).toEqual({ ok: true, path: '/tx/' + h + '?by=hash' });
    expect(resolveSearch('asset', h)).toEqual({ ok: true, path: '/token/' + h });
    expect(resolveSearch('branch', h.toUpperCase())).toEqual({ ok: true, path: '/branches?root=' + h });
  });

  it('decodes Lotus addresses to their canonical form', () => {
    const outcome = resolveSearch('auto', address.toUpperCase());
    expect(outcome).toEqual({ ok: true, path: '/address/' + address });
  });

  it('explains invalid input', () => {
    expect(resolveSearch('auto', 'nope')).toEqual({ ok: false, message: 'Enter a transaction ID, block height, receiving address, or transaction output.' });
    expect(resolveSearch('txid', 'nope')).toEqual({ ok: false, message: 'Check the transaction ID. Copy it again from your wallet.' });
    expect(resolveSearch('height', 'x')).toEqual({ ok: false, message: 'Enter a block number, such as 1.' });
    const bad = resolveSearch('address', 'txpi1invalid');
    expect(bad.ok).toBe(false);
  });
});
