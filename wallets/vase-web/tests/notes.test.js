import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  ANNOTATION_PRESET_TAGS,
  NOTE_MAX_LENGTH,
  TAG_MAX_LENGTH,
  TX_CSV_HEADER,
  buildTransactionsCsv,
  downloadTransactionsCsv,
  escapeCsvField,
  getAllPaymentAnnotations,
  getPaymentAnnotation,
  getPaymentNote,
  savePaymentAnnotation,
  savePaymentNote,
} from '../src/notes.js';

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

test('private payment notes and tags are bounded, normalized, and checkpoint scoped', () => {
  const storage = memoryStorage();
  const txid = 'a'.repeat(64);
  assert.equal(savePaymentNote('checkpoint-a', txid, `  Dinner\n${'x'.repeat(260)}  `, storage), true);
  assert.equal(getPaymentNote('checkpoint-a', txid, storage).length, NOTE_MAX_LENGTH);
  assert.equal(getPaymentNote('checkpoint-b', txid, storage), '');

  assert.equal(
    savePaymentAnnotation('checkpoint-a', txid, {
      note: 'Client invoice',
      tag: `Business ${'z'.repeat(40)}`,
      referenceAvuPerXpi: 0.125,
      referenceAvuPerUsd: 6.25,
    }, storage),
    true,
  );
  const ann = getPaymentAnnotation('checkpoint-a', txid, storage);
  assert.equal(ann.note, 'Client invoice');
  assert.equal(ann.tag.length, TAG_MAX_LENGTH);
  assert.equal(ann.referenceAvuPerXpi, 0.125);
  assert.equal(ann.referenceAvuPerUsd, 6.25);
  assert.equal(ann.effectiveUsdPerXpi, 0.02);

  // Updating note via savePaymentNote preserves tag and reference basis
  assert.equal(savePaymentNote('checkpoint-a', txid, 'Updated invoice', storage), true);
  const updated = getPaymentAnnotation('checkpoint-a', txid, storage);
  assert.equal(updated.note, 'Updated invoice');
  assert.equal(updated.tag.length, TAG_MAX_LENGTH);
  assert.equal(updated.referenceAvuPerXpi, 0.125);

  // Clearing all fields removes entry cleanly
  assert.equal(savePaymentAnnotation('checkpoint-a', txid, { note: '', tag: '' }, storage), true);
  assert.equal(getPaymentAnnotation('checkpoint-a', txid, storage), null);
  assert.deepEqual(getAllPaymentAnnotations('checkpoint-a', storage), {});
});

test('reads legacy plain-string note storage transparently and rejects invalid txids', () => {
  const storage = memoryStorage();
  const txid = 'b'.repeat(64);
  storage.setItem('vase-payment-notes:1:cp', JSON.stringify({ [txid]: 'Legacy coffee note' }));
  assert.equal(getPaymentNote('cp', txid, storage), 'Legacy coffee note');
  assert.deepEqual(getPaymentAnnotation('cp', txid, storage), {
    note: 'Legacy coffee note',
    tag: '',
    referenceAvuPerXpi: null,
    referenceAvuPerUsd: null,
    referenceUsdPerXpi: null,
    effectiveUsdPerXpi: null,
  });

  assert.equal(savePaymentNote('checkpoint', 'not-a-txid', 'Dinner', storage), false);
  assert.equal(savePaymentNote('', 'a'.repeat(64), 'Dinner', storage), false);
  assert.ok(ANNOTATION_PRESET_TAGS.includes('Income'));
  assert.ok(ANNOTATION_PRESET_TAGS.includes('Mining'));
});

test('RFC 4180 Tax CSV escapes formula injection, quotes special chars, and includes AVU/USD basis columns', () => {
  assert.equal(escapeCsvField('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(escapeCsvField('Coffee, "extra hot"'), '"Coffee, ""extra hot"""');
  assert.equal(escapeCsvField('+123', { preventFormulaInjection: false }), '+123');

  const tx1 = '1'.repeat(64);
  const tx2 = '2'.repeat(64);
  const records = [
    {
      txid: tx1,
      direction: 'received',
      value: 500_000_000n, // 500 XPI
      state: 'confirmed',
      recipient: 'xpi1alice',
      timestamp: 1765200000,
    },
    {
      txid: tx2,
      direction: 'sent',
      value: 100_000_000n, // -100 XPI
      state: 'pending',
      recipient: 'xpi1bob',
      timestamp: 1765203600,
    },
  ];

  const csv = buildTransactionsCsv(records, {
    contacts: { xpi1alice: '=Alice, Co.' },
    annotations: {
      [tx1]: {
        tag: 'Income',
        note: 'Design "sprint", Q4',
        referenceAvuPerXpi: 0.125,
        referenceAvuPerUsd: 6.25,
      },
      [tx2]: {
        tag: 'Expense',
        note: '+Tip',
      },
    },
    oracleRate: {
      avuPerUsd: 6.25,
      avuPerXpi: null,
      usdPerXpi: null,
      xpiAvailable: false,
    },
  });

  assert.ok(csv.endsWith('\r\n'));
  const lines = csv.split('\r\n').filter(Boolean);
  assert.equal(lines.length, 3);
  assert.equal(lines[0], TX_CSV_HEADER);
  assert.match(lines[0], /reference_avu_per_xpi,value_avu,reference_avu_per_usd,reference_usd_per_xpi,value_usd$/);

  // Row 1: 500 XPI * 0.125 AVU/XPI = 62.5 AVU; usdPerXpi = 0.02 -> $10.00
  assert.match(lines[1], /,in,500,confirmed,"'=Alice, Co\.",Income,"Design ""sprint"", Q4",1{64},0\.125,62\.5,6\.25,0\.02,10\.00$/);

  // Row 2: xpiAvailable: false -> zero fabricated XPI/USD prices, avuPerUsd still populated
  assert.match(lines[2], /,out,-100,pending,xpi1bob,Expense,'\+Tip,2{64},,,6\.25,,$/);
});

test('downloadTransactionsCsv triggers browser file download and cleans up object URL', () => {
  let clicked = false;
  let revoked = '';
  let createdHref = '';
  const fakeLink = {
    href: '',
    download: '',
    style: {},
    click() { clicked = true; },
    remove() {},
  };
  const doc = {
    createElement: () => fakeLink,
    body: { appendChild() {} },
  };
  const urlApi = {
    createObjectURL: () => { createdHref = 'blob:vase-csv'; return createdHref; },
    revokeObjectURL: (u) => { revoked = u; },
  };

  const ok = downloadTransactionsCsv('a,b\r\n1,2\r\n', {
    filename: 'tax.csv',
    documentRef: doc,
    urlRef: urlApi,
  });
  assert.equal(ok, true);
  assert.equal(clicked, true);
  assert.equal(fakeLink.download, 'tax.csv');
  assert.equal(fakeLink.href, createdHref);
  assert.equal(revoked, createdHref);
});

test('ActivityList.vue includes per-txid note/tag editor and Export Tax CSV action', () => {
  const source = readFileSync(new URL('../src/ActivityList.vue', import.meta.url), 'utf8');
  assert.match(source, /data-testid="export-tax-csv"/);
  assert.match(source, /data-testid="tx-annotate-btn"/);
  assert.match(source, /data-testid="tx-annotation-editor"/);
  assert.match(source, /data-testid="tx-tag-badge"/);
});
