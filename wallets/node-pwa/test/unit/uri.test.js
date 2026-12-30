import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseUri, buildUri } from '../../src/lib/uri.js';

const XPI = 'xpi1q80z6tf5zlwd794z4dpe28fehp3qdt2lg8q3jz3mzacmrqw20vseq37xlywnx';

test('cashaddr addresses keep their prefix', () => {
  const u = parseUri(' ecash:qq123?amount=10.5&label=Coffee%20shop&message=hi+there ');
  assert.equal(u.address, 'ecash:qq123');
  assert.equal(u.amount, '10.5');
  assert.equal(u.label, 'Coffee shop');
  assert.equal(u.message, 'hi there');
  assert.equal(parseUri('ecregtest:qqabc').address, 'ecregtest:qqabc');
  assert.equal(parseUri('qqabc').address, 'qqabc');
});

test('xpi: URIs strip the scheme, both cases', () => {
  assert.equal(parseUri(`xpi:${XPI}?amount=1`).address, XPI);
  assert.equal(parseUri(`XPI:${XPI.toUpperCase()}`).address, XPI.toUpperCase());
  assert.equal(parseUri(`web+xpi:${XPI}`).address, XPI);
  assert.equal(parseUri(`web+xpi:${XPI}`).scheme, 'xpi');
  assert.equal(parseUri('web+ecash:qqx').address, 'ecash:qqx');
  assert.equal(parseUri(XPI).address, XPI);
});

test('rejects bad parameters', () => {
  assert.throws(() => parseUri('ecash:qq?amount=1e5'), /decimal/);
  assert.throws(() => parseUri('ecash:qq?amount=-1'), /decimal/);
  assert.throws(() => parseUri('ecash:qq?amount=1&amount=2'), /duplicate/);
  assert.throws(() => parseUri('ecash:qq?req-foo=1'), /required/);
  assert.deepEqual(parseUri('ecash:qq?other=x').params, { other: 'x' });
});

test('lotus: links work, and a Lotus cashaddr keeps its prefix', () => {
  assert.equal(parseUri(`lotus:${XPI}?amount=1.5`).address, XPI);
  assert.equal(parseUri(`lotus:${XPI}?amount=1.5`).amount, '1.5');
  assert.equal(parseUri(`LOTUS:${XPI.toUpperCase()}`).address, XPI.toUpperCase());
  assert.equal(parseUri('lotus:qqabc?amount=1').address, 'lotus:qqabc');
});

test('eCash requests keep the address prefix', () => {
  assert.equal(buildUri({ address: 'ecash:qq1', amount: '2', message: '&=' }), 'ecash:qq1?amount=2&message=%26%3D');
  assert.equal(buildUri({ address: 'ecash:qq1', label: '' }), 'ecash:qq1');
  const round = parseUri(buildUri({ address: 'ecash:qq1', amount: '3.25', label: 'x&y', message: 'm' }));
  assert.deepEqual([round.address, round.amount, round.label, round.message], ['ecash:qq1', '3.25', 'x&y', 'm']);
});

// The Dart SDK reads the same file with the parser Vase uses
// (sdk/dart/test/v2/node_wallet_payment_uri_test.dart).
test('Lotus requests match the vectors that Vase reads', () => {
  const { requests } = JSON.parse(readFileSync(new URL('../fixtures/payment_uris.json', import.meta.url), 'utf8'));
  for (const { request, uri, qr } of requests) {
    assert.equal(buildUri(request), uri);
    assert.equal(buildUri(request, { qr: true }), qr);
    for (const text of [uri, qr]) {
      const back = parseUri(text);
      assert.equal(back.address.toLowerCase(), request.address);
      assert.equal(back.amount, request.amount);
      assert.equal(back.label, request.label);
      assert.equal(back.message, request.message);
    }
  }
});
