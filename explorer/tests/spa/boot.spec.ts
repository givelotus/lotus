import { describe, expect, it } from 'vitest';
import { nativeHrp, nativeTicker, nativeTickerForHrp } from '~~/src/network-base';
import { readBootConfig, resolveApiBase } from '~/utils/boot-config';
// @ts-expect-error untyped build script
import { BODY_MARKERS, BOOT_MARKERS, finalizeIndexHtml } from '../../scripts/finalize-webui.mjs';

const nuxtShell = '<!DOCTYPE html><html><head><script type="module" src="/_nuxt/e.js" crossorigin></script></head>' +
  '<body><div id="__nuxt"></div><script>window.__NUXT__={};window.__NUXT__.config={}</script>' +
  '<script type="application/json" id="__NUXT_DATA__">[{}]</script></body></html>';

/** The rewrite applied by stats/web.go serveIndexHTML (and server.mjs) in pinned mode. */
function pinnedRewrite(html: string, hashOrder: 'native' | 'reverse-native' = 'reverse-native') {
  return html.replace('LOTUS EXPLORER', 'TESTNET · LOTUS')
    .replace('aria-label="Network" hidden', 'aria-label="Network"')
    .replace('data-watch-hrp=""', 'data-watch-hrp="txpi"')
    .replace('data-watch-branch-domain=""', 'data-watch-branch-domain="reset"')
    .replace('data-hash-order=""', `data-hash-order="${hashOrder}"`)
    .replace('data-daily-stats=""', 'data-daily-stats="true"')
    .replace('data-live-traffic=""', 'data-live-traffic="1"')
    .replace('data-watch-scope=""', 'data-watch-scope="a:b:c"')
    .replace('<form id="connect">', '<form id="connect" hidden>');
}

function load(html: string) {
  document.open();
  // Scripts are irrelevant to marker parsing (and happy-dom refuses to load them).
  document.write(html.replace(/<script[\s\S]*?<\/script>/g, ''));
  document.close();
  return readBootConfig(document);
}

describe('finalized index.html', () => {
  it('externalizes inline scripts and adds server rewrite markers', () => {
    const { html, scripts } = finalizeIndexHtml(nuxtShell);
    expect(scripts).toHaveLength(1);
    expect(scripts[0].body).toContain('window.__NUXT__');
    expect(html).not.toMatch(/<script>(?!<)/);
    expect(html).toContain(`<script src="/_nuxt/${scripts[0].name}"></script>`);
    expect(html).toContain('<script type="application/json" id="__NUXT_DATA__">');
    expect(html).toContain(BODY_MARKERS);
    expect(html).toContain(BOOT_MARKERS);
  });
  it('refuses inline styles that the CSP would block', () => {
    expect(() => finalizeIndexHtml(nuxtShell.replace('</head>', '<style>a{}</style></head>'))).toThrow(/style-src/);
  });
});

describe('runtime configuration from server-injected markers', () => {
  const { html } = finalizeIndexHtml(nuxtShell);

  it('defaults to an unpinned explorer', () => {
    const config = load(html);
    expect(config).toEqual({
      pinned: false, networkLabel: 'LOTUS EXPLORER', testnetReference: false,
      watchScope: '', watchHrp: '', resetBranch: false, hashOrder: 'reverse-native', dailyStats: false, liveTraffic: false,
      networks: [], networkBase: '',
    });
    expect(resolveApiBase(config, 'http://127.0.0.1:9000/?api=http://127.0.0.1:9001')).toBe('http://127.0.0.1:9001');
  });

  it('reads the pinned rewrite from the Go and Node servers in both hash orders', () => {
    for (const hashOrder of ['reverse-native', 'native'] as const) {
      const config = load(pinnedRewrite(html, hashOrder));
      expect(config).toEqual({
        pinned: true, networkLabel: 'TESTNET · LOTUS', testnetReference: true,
        watchScope: 'a:b:c', watchHrp: 'txpi', resetBranch: true, hashOrder, dailyStats: true, liveTraffic: true,
        networks: [], networkBase: '',
      });
      expect(resolveApiBase(config, 'https://explorer.lotus.net/block/1?api=http://evil')).toBe('https://explorer.lotus.net');
    }
  });

  // The rewrite applied by stats/web.go serveIndexHTML when one host serves several networks.
  const networks = [{ id: 'mainnet', name: 'Mainnet', base: '' }, { id: 'testnet', name: 'Testnet', base: '/testnet' }];
  const served = (base: string, list: unknown = networks) => pinnedRewrite(html)
    .replace('data-networks=""', `data-networks="${JSON.stringify(list).replaceAll('"', '&#34;')}"`)
    .replace('data-network-base=""', `data-network-base="${base}"`);

  it('reads the network list and sends each network to its own API path', () => {
    const mainnet = load(served(''));
    expect(mainnet.networks).toEqual(networks);
    expect(mainnet.networkBase).toBe('');
    expect(resolveApiBase(mainnet, 'https://explorer.lotus.net/blocks')).toBe('https://explorer.lotus.net');
    const testnet = load(served('/testnet'));
    expect(testnet.networks).toEqual(networks);
    expect(testnet.networkBase).toBe('/testnet');
    expect(resolveApiBase(testnet, 'https://explorer.lotus.net/testnet/block/1?api=http://evil')).toBe('https://explorer.lotus.net/testnet');
  });

  it('shows no selector and stays on the root for a malformed list or base', () => {
    for (const list of ['nope', [{ id: 'testnet', name: 'Testnet', base: '/elsewhere' }], [{ id: 'Bad', name: 'x', base: '' }], [{ id: 'testnet', base: '' }]]) {
      expect(load(served('', list)).networks).toEqual([]);
    }
    for (const base of ['//evil.example', '/a/b', 'testnet', '/Testnet', 'https://evil.example']) {
      const config = load(served(base));
      expect(config.networkBase).toBe('');
      expect(resolveApiBase(config, 'https://explorer.lotus.net/blocks')).toBe('https://explorer.lotus.net');
    }
  });

  it('derives the native ticker and address HRP from the page network markers', () => {
    load(html);
    expect(nativeHrp(document)).toBe('xpi');
    expect(nativeTicker(document)).toBe('XPI');

    load(pinnedRewrite(html));
    expect(nativeHrp(document)).toBe('txpi');
    expect(nativeTicker(document)).toBe('tXPI');

    load(pinnedRewrite(html).replace('data-watch-hrp="txpi"', 'data-watch-hrp="rxpi"'));
    expect(nativeHrp(document)).toBe('rxpi');
    expect(nativeTicker(document)).toBe('rXPI');

    load(html.replace('data-network-base=""', 'data-network-base="/testnet"'));
    expect(nativeHrp(document)).toBe('txpi');
    expect(nativeTicker(document)).toBe('tXPI');

    expect(nativeTickerForHrp('xpi')).toBe('XPI');
    expect(nativeTickerForHrp('txpi')).toBe('tXPI');
    expect(nativeTickerForHrp('rxpi')).toBe('rXPI');
  });
});
