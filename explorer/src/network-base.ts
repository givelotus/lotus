// The path prefix that names this page's network when one host serves several
// ("" for the default network, "/testnet" for testnet). The server writes it
// into index.html (stats/networks.go); every same-origin URL the page builds
// goes through here so that it reaches the page's own network.
export function networkBase(doc: Document | undefined = globalThis.document): string {
  const base = doc?.body?.dataset.networkBase ?? '';
  return /^\/[a-z][a-z0-9]{0,15}$/.test(base) ? base : '';
}
