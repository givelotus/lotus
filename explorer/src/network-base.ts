// The path prefix that names this page's network when one host serves several
// ("" for the default network, "/testnet" for testnet). The server writes it
// into index.html (stats/networks.go); every same-origin URL the page builds
// goes through here so that it reaches the page's own network.
export function networkBase(doc: Document | undefined = globalThis.document): string {
  const base = doc?.body?.dataset.networkBase ?? '';
  return /^\/[a-z][a-z0-9]{0,15}$/.test(base) ? base : '';
}

export type NativeHrp = 'xpi' | 'txpi' | 'rxpi';
export type NativeTicker = 'XPI' | 'tXPI' | 'rXPI';

export function nativeHrp(doc: Document | undefined = globalThis.document): NativeHrp {
  const hrp = doc?.body?.dataset.watchHrp?.toLowerCase();
  if (hrp === 'txpi' || hrp === 'rxpi' || hrp === 'xpi') return hrp;
  const base = networkBase(doc);
  if (base === '/testnet') return 'txpi';
  if (base === '/regtest') return 'rxpi';
  return 'xpi';
}

export function nativeTickerForHrp(hrp: string | undefined): NativeTicker {
  const lower = hrp?.toLowerCase();
  if (lower === 'txpi') return 'tXPI';
  if (lower === 'rxpi') return 'rXPI';
  return 'XPI';
}

export function nativeTicker(doc: Document | undefined = globalThis.document): NativeTicker {
  return nativeTickerForHrp(nativeHrp(doc));
}
