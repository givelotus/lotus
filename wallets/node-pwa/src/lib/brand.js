// Name, icon and colours of the connected chain. The colours are in app.css
// under :root[data-chain]. Until a node has answered, the app is a neutral
// "Node Wallet"; the last chain is remembered for the login screen.

import { load, save } from './storage.js';

const BRANDS = Object.freeze({
  lotus: Object.freeze({ id: 'lotus', name: 'Lotus Wallet', daemon: 'lotusd', cli: 'lotus-cli', themeColor: '#6b0080' }),
  ecash: Object.freeze({ id: 'ecash', name: 'eCash Wallet', daemon: 'ecashd', cli: 'ecash-cli', themeColor: '#0074c2' }),
});

/** @param {string|undefined|null} kind chain.kind of getchainconfig */
export function brandFor(kind) {
  if (kind === 'ecash') return BRANDS.ecash;
  return kind ? BRANDS.lotus : null;
}

export function rememberedBrand() {
  const id = load('brand', null);
  return typeof id === 'string' && Object.hasOwn(BRANDS, id) ? BRANDS[id] : null;
}

/** Show a brand in the page, the browser tab and the installable app. */
export function applyBrand(brand, doc = globalThis.document) {
  if (!brand || !doc) return;
  save('brand', brand.id);
  doc.documentElement.dataset.chain = brand.id;
  doc.title = brand.name;
  const set = (selector, attribute, value) => doc.querySelector(selector)?.setAttribute(attribute, value);
  set('meta[name="theme-color"]', 'content', brand.themeColor);
  set('link[rel="manifest"]', 'href', `manifest-${brand.id}.webmanifest`);
  set('link[rel="icon"]', 'href', `icons/${brand.id}.svg`);
  set('link[rel="apple-touch-icon"]', 'href', `icons/${brand.id}-192.png`);
}
