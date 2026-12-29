import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createServer } from 'vite';
import { computed, ref } from 'vue';
import * as sendAmount from '../src/send-amount.js';
import { parseLiveAmount } from '../src/live-amount.js';
import { parseXpiInputToAtoms } from '../src/session-allowance.js';

// "2,5" is how most of the world writes two and a half, and many phone keypads have no dot.
// Send deleted the comma: 25 XPI left the wallet, and a payment cannot be taken back.
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

/** The real amount field of LiveWallet.vue, typed into one key at a time. */
function sendField(locale) {
  const code = /(?:const typedAmount = [^\n]*\n)?const formattedAmount = computed\(\{[\s\S]*?\n\}\);/.exec(read('../src/LiveWallet.vue'))[0];
  const at = Object.fromEntries(Object.entries(sendAmount).map(([name, fn]) => [name, (...args) => (
    ['formatGroupedAmount', 'normalizeTypedAmount', 'editTypedAmount', 'shownTypedAmount'].includes(name) && locale
      ? fn(args[0], ...(name === 'editTypedAmount' ? [args[1]] : []), { locale }) : fn(...args))]));
  const amount = ref('');
  const field = new Function('ref', 'computed', 'amount', ...Object.keys(at), `${code}\nreturn formattedAmount;`)(ref, computed, amount, ...Object.values(at));
  return { amount, field, type(keys) { for (const key of keys) field.value += key; } };
}

const TYPED = [
  ['2,5', '2.5'], ['0,05', '0.05'], ['3,75', '3.75'], ['1234,5', '1234.5'], ['1234567,5', '1234567.5'],
  ['2.5', '2.5'], [',5', '0.5'], ['.5', '0.5'], ['1,234.5', '1234.5'], ['1.234,5', '1234.5'],
  ['1,234,567', '1234567'], ['1.234.567', '1234567'], ['3,', '3'], ['3.', '3'],
];

for (const locale of [undefined, 'en-US', 'de-DE', 'es-ES', 'ru-RU', 'vi-VN', 'de-CH', 'en-IN']) {
  test(`P1 a typed or pasted amount is the amount that is sent (${locale ?? 'this machine'})`, () => {
    for (const [typed, value] of TYPED) {
      const send = sendField(locale);
      send.type(typed);
      let atoms;
      try { atoms = parseLiveAmount(send.amount.value); } catch { atoms = send.amount.value; }
      assert.equal(atoms, parseLiveAmount(value), `P1 FAIL: ${typed} typed key by key is another amount`);
      assert.equal(sendAmount.parsePastedAmount(`${typed} XPI`, { locale }), value, `P1 FAIL: ${typed} pasted`);
    }
    for (const typed of ['2,,5', '2,5,', '1,2.3.4', '1,23,4']) {
      const send = sendField(locale);
      send.type(typed);
      assert.throws(() => parseLiveAmount(send.amount.value), /Enter an amount/, `P1 FAIL: ${typed} is not a number`);
      assert.equal(sendAmount.parsePastedAmount(typed, { locale }), null);
    }
  });
}

test('P1 the mark of the reader groups thousands, the other mark never does', () => {
  for (const [locale, typed, value] of [
    ['en-US', '1,000', '1000'], ['en-US', '1.000', '1.000'], ['de-DE', '1.000', '1000'], ['de-DE', '1,000', '1.000'],
    ['ru-RU', '1,000', '1.000'], ['en-IN', '12,34,567', '1234567'],
  ]) {
    const send = sendField(locale);
    send.type(typed);
    assert.equal(send.amount.value, value, `P1 FAIL: ${typed} in ${locale}`);
  }
});

test('P1 the field can be corrected in the middle, and Max replaces what was typed', () => {
  const send = sendField('en-US');
  send.type('1234567');
  assert.equal(send.field.value, '1,234,567');
  send.field.value = '1,24,567';
  assert.equal(send.amount.value, '124567');
  send.field.value = '124,56'; // the last digit deleted
  assert.equal(send.amount.value, '12456');
  send.field.value = '';
  send.type('2,5');
  assert.equal(send.field.value, '2,5');
  send.amount.value = '99.5';
  assert.equal(send.field.value, '99.5');
});

test('P1 the other amount fields take a comma as the decimal mark and refuse what is not clear', async () => {
  const vite = await createServer({ configFile: 'vite.live.config.js', server: { middlewareMode: true, watch: null, hmr: false }, appType: 'custom' });
  const { resolveRainTotalAtoms } = await vite.ssrLoadModule('/src/rain.js').finally(() => vite.close());
  assert.deepEqual(parseXpiInputToAtoms('2,5'), { ok: true, atoms: 2_500_000n });
  assert.equal(parseXpiInputToAtoms('2,,5').ok, false);
  assert.equal(parseXpiInputToAtoms('1,000').ok, false);
  for (const [typed, atoms] of [['2,5', 2_500_000n], ['3,', 3_000_000n], ['1.234,5', 1_234_500_000n]]) {
    assert.equal(resolveRainTotalAtoms({ mode: 'exact', amountInput: typed }), atoms);
  }
  for (const typed of ['1,000', '2,,5', '2 5']) assert.throws(() => resolveRainTotalAtoms({ mode: 'exact', amountInput: typed }));
  assert.match(read('../src/GiftClaimView.vue'), /const raw = normalizeClearAmount\(amountInput\.value\);/);
  const receive = read('../src/ReceiveAddress.vue');
  assert.match(receive, /const clean = normalizeClearAmount\(requestedAmount\.value\);/);
  assert.match(receive, /const total = normalizeClearAmount\(requestedAmount\.value\);/);
  assert.match(read('../src/AmountCalculator.vue'), /key === '\.' \|\| key === ','/);
  assert.match(read('../src/LiveWallet.vue'), /data-testid="typed-amount-reading">Read as/);
});
