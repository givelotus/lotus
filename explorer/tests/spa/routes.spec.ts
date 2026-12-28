import { describe, expect, it } from 'vitest';
import { blockApiRoute, isSpaPath, legacyToPath, networkSwitchPath, recordListPath, transactionApiRoute, SPA_ROUTE_PREFIXES } from '~/utils/routes';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const h = 'ab'.repeat(32);

describe('legacy hash routes map onto Nuxt paths', () => {
  it.each([
    ['/network', '/'],
    ['', '/'],
    ['/stats?metric=difficulty&range=7d', '/stats?metric=difficulty&range=7d'],
    ['/price?range=30d', '/economics?range=30d'],
    ['/history', '/history'],
    ['/charts/period-burns?range=30d', '/charts/period-burns?range=30d'],
    ['/blocks', '/blocks'],
    ['/blocks/by-height/12', '/block/12'],
    ['/blocks/' + h, '/block/' + h],
    ['/transactions', '/transactions'],
    ['/transactions/by-id/' + h, '/tx/' + h],
    ['/transactions/by-hash/' + h, '/tx/' + h + '?by=hash'],
    ['/outputs/' + h + '/3', '/output/' + h + '/3'],
    ['/assets', '/tokens'],
    ['/assets/' + h, '/token/' + h],
    ['/address/txpi1qqqq', '/address/txpi1qqqq'],
    ['/watches?address=txpi1x', '/watches?address=txpi1x'],
    ['/status', '/status'],
    ['/live', '/live'],
    ['/mining-cost', '/mining'],
    ['/branches/outputs?root=' + h, '/branches?root=' + h],
    ['/branches/utxos?root=' + h, '/branches?root=' + h + '&unspent=1'],
    ['#/blocks/by-height/1', '/block/1'],
  ])('%s -> %s', (legacy, path) => {
    expect(legacyToPath(legacy)).toBe(path);
  });

  it('rejects unknown and malformed routes', () => {
    expect(legacyToPath('/nope')).toBeNull();
    expect(legacyToPath('/blocks/xyz')).toBeNull();
    expect(legacyToPath('/transactions/by-id/' + h.toUpperCase())).toBeNull();
  });
});

describe('page parameters map to API routes', () => {
  it('accepts heights and 64-hex block IDs only', () => {
    expect(blockApiRoute('007')).toBe('/blocks/by-height/7');
    expect(blockApiRoute(h)).toBe('/blocks/' + h);
    expect(blockApiRoute('../status')).toBeNull();
  });
  it('accepts lowercase 64-hex transaction IDs only', () => {
    expect(transactionApiRoute(h)).toBe('/transactions/by-id/' + h);
    expect(transactionApiRoute(h, true)).toBe('/transactions/by-hash/' + h);
    expect(transactionApiRoute('x')).toBeNull();
  });
});

describe('SPA route list stays in sync with both servers', () => {
  it('classifies client routes', () => {
    for (const path of ['/', '/blocks', '/block/1', '/tx/' + h, '/address/txpi1q', '/mining', '/economics', '/charts/usd', '/branches']) {
      expect(isSpaPath(path), path).toBe(true);
    }
    for (const path of ['/block/', '/api/v1/explorer/status', '/nope', '/_nuxt/x.js']) {
      expect(isSpaPath(path), path).toBe(false);
    }
  });
  it('matches stats/web.go and server.mjs', () => {
    const go = readFileSync(resolve(process.cwd(), 'stats/web.go'), 'utf8');
    const node = readFileSync(resolve(process.cwd(), 'server.mjs'), 'utf8');
    const goList = [...go.match(/var spaRoutePrefixes = \[\]string\{([\s\S]*?)\}/)![1]!.matchAll(/"([^"]+)"/g)].map(m => m[1]);
    const nodeList = [...node.match(/const spaRoutePrefixes = \[([\s\S]*?)\];/)![1]!.matchAll(/'([^']+)'/g)].map(m => m[1]);
    expect(goList).toEqual([...SPA_ROUTE_PREFIXES]);
    expect(nodeList).toEqual([...SPA_ROUTE_PREFIXES]);
  });
});

describe('switching network keeps the visitor on the equivalent view', () => {
  it.each([
    ['/', '/', '/testnet'],
    ['/blocks', '/blocks', '/testnet/blocks'],
    ['/stats', '/stats', '/testnet/stats'],
    ['/economics', '/economics', '/testnet/economics'],
    ['/charts/block-time', '/charts/block-time', '/testnet/charts/block-time'],
    ['/block/12', '/blocks', '/testnet/blocks'],
    ['/block/' + h, '/blocks', '/testnet/blocks'],
    ['/tx/' + h, '/transactions', '/testnet/transactions'],
    ['/output/' + h + '/0', '/transactions', '/testnet/transactions'],
    ['/token/' + h, '/tokens', '/testnet/tokens'],
    ['/address/txpi1q', '/', '/testnet'],
    ['/nope', '/', '/testnet'],
  ])('%s', (path, onDefault, onTestnet) => {
    expect(networkSwitchPath('', path)).toBe(onDefault);
    expect(networkSwitchPath('/testnet', path)).toBe(onTestnet);
  });
  it('knows which pages show one record', () => {
    expect(recordListPath('/tx/' + h)).toBe('/transactions');
    expect(recordListPath('/blocks')).toBeNull();
    expect(recordListPath('/block/')).toBeNull();
  });
});
