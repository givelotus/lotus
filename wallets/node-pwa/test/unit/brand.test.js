import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { applyBrand, brandFor } from '../../src/lib/brand.js';

const src = new URL('../../src/', import.meta.url);

function fakeDocument() {
  const elements = new Map();
  return {
    documentElement: { dataset: {} }, title: 'Node Wallet', elements,
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, {});
      const attributes = elements.get(selector);
      return { setAttribute: (name, value) => { attributes[name] = value; } };
    },
  };
}

test('each chain has its own name, whatever the node calls itself', () => {
  assert.equal(brandFor('ecash').name, 'eCash Wallet');
  assert.equal(brandFor('lotus').name, 'Lotus Wallet');
  assert.equal(brandFor(undefined), null);
});

test('a brand sets the tab, icon, colours and installable app, and its files exist', () => {
  const css = readFileSync(new URL('app.css', src), 'utf8');
  for (const kind of ['lotus', 'ecash']) {
    const doc = fakeDocument();
    const brand = brandFor(kind);
    applyBrand(brand, doc);
    assert.equal(doc.title, brand.name);
    assert.equal(doc.documentElement.dataset.chain, kind);
    assert.ok(css.includes(`:root[data-chain=${kind}]`));
    const manifestPath = doc.elements.get('link[rel="manifest"]').href;
    const manifest = JSON.parse(readFileSync(new URL(manifestPath, src), 'utf8'));
    assert.equal(manifest.name, brand.name);
    assert.equal(manifest.theme_color, brand.themeColor);
    for (const { src: icon } of manifest.icons) assert.ok(existsSync(new URL(icon, src)), icon);
    assert.ok(existsSync(new URL(doc.elements.get('link[rel="icon"]').href, src)));
  }
});
