import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { coinbaseText, legacyInputScript } from '../dist/coinbase-data.js';
import { decodeMinerMessage } from '../dist/miner-message.js';

// Wire bytes of the two mainnet genesis transactions, as the Explorer API serves them.
const genesisCoinbase = '07000000000000000000000001000100000000000000000000000000000000000000000000000000000000000000000000000000ffffffff02014704ffff001d01041e496e2074686520626567696e6e696e672077617320746865204c6f676f732070f458d989ac4e4bd1d51fdd4a84e683e14d3d9d917eee58de0cbc0a000000000080f0fa020000000001d68229ec459a28fc47d94c42599a40d3696b900b0f7cc50c08a0e7ed9161f46a010100';
const genesisSpend = '01000000013ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a000000003c3b5361746f73686927732067656e6573697320636f696e732c207370656e74206174206c6173742e2052657475726e656420746f2073656e6465722effffffff0180f0fa0200000000434104678afdb0fe5548271967f1a67130b7105cd6a828e03909a67962e0ea1f61deb649f6bc3f4cef38c4f35504e51ec112de5c384df7ba0b8d578a4c702b6bf11d5fac00000000';
// The coinbase input's wire_ref on mainnet: offset 59, length 71.
const genesisData = genesisCoinbase.slice(59 * 2, (59 + 71) * 2);

test('genesis coinbase data reads as its text and the Lotus Legacy genesis id stays hex', () => {
  assert.deepEqual(coinbaseText(genesisData), ['In the beginning was the Logos']);
  assert.ok(genesisData.endsWith('70f458d989ac4e4bd1d51fdd4a84e683e14d3d9d917eee58de0cbc0a00000000'));
});

test('the legacy genesis spend input script is found in its wire and reads as text', () => {
  const script = legacyInputScript(genesisSpend, 0);
  assert.equal(script, '3b' + Buffer.from("Satoshi's genesis coins, spent at last. Returned to sender.").toString('hex'));
  assert.deepEqual(coinbaseText(script), ["Satoshi's genesis coins, spent at last. Returned to sender."]);
  assert.equal(legacyInputScript(genesisSpend, 1), null);
  assert.equal(legacyInputScript(genesisSpend.slice(0, 120), 0), null);
  assert.equal(legacyInputScript('zz', 0), null);
});

// A pool's coinbase data with a miner's message, as lotusd writes it
// (daemon/lotusd src/test/mining_pool_tests.cpp has the same vectors): the
// height, OP_0, the job's 16-byte tag, then the message as a data push.
test('a pool miner message reads as text at any height', () => {
  const tail = '0010' + '11'.repeat(16) + '13' + Buffer.from('Let there be light.').toString('hex');
  assert.deepEqual(coinbaseText('02e803' + tail), ['Let there be light.']);
  // A height up to 16 is OP_1..OP_16.
  assert.deepEqual(coinbaseText('53' + tail), ['Let there be light.']);
  // Heights whose own bytes are text, 33 ("!") and 16706 ("BA").
  assert.deepEqual(coinbaseText('0121' + tail), ['Let there be light.']);
  assert.deepEqual(coinbaseText('024241' + tail), ['Let there be light.']);
  // The longest message the pool takes, 1,024 bytes, in a two-byte-length push.
  const long = 'x'.repeat(1024);
  assert.deepEqual(coinbaseText('02e803' + '0010' + '11'.repeat(16) + '4d0004' + Buffer.from(long).toString('hex')), [long]);
});

// lotusd writes the height as a minimal number, then OP_0; its pool adds a
// 16-byte tag (an 8-byte salt and an 8-byte job number, both little-endian).
const heightPush = height => {
  if (height <= 16) return (0x50 + height).toString(16);
  const bytes = [];
  for (let n = height; n > 0; n = Math.floor(n / 256)) bytes.push(n % 256);
  if (bytes.at(-1) & 0x80) bytes.push(0);
  return Buffer.from([bytes.length, ...bytes]).toString('hex');
};

test('the block height in coinbase data is never shown as text', () => {
  assert.equal(heightPush(33), '0121');
  assert.equal(heightPush(16706), '024241');
  const tag = '10' + Buffer.from('ABCDEFGH').toString('hex') + '2100000000000000';
  const message = '13' + Buffer.from('Let there be light.').toString('hex');
  for (const height of [1, 16, 17, 33, 126, 128, 16706, 32768, 4276803, 2 ** 31]) {
    const data = heightPush(height) + '00';
    assert.deepEqual(coinbaseText(data), [], 'solo block ' + height);
    assert.deepEqual(coinbaseText(data + tag), [], 'pool block ' + height);
    assert.deepEqual(coinbaseText(data + tag + message), ['Let there be light.'], 'message at ' + height);
  }
  for (let height = 1; height < 200000; height++) {
    if (coinbaseText(heightPush(height) + '00').length) assert.fail('height ' + height + ' reads as text');
  }
});

test('tabs and line breaks are text; other control characters hide a message', () => {
  const push = text => {
    const bytes = Buffer.from(text);
    const size = bytes.length <= 75 ? [bytes.length] : [0x4d, bytes.length & 255, bytes.length >> 8];
    return '012100' + Buffer.from([...size, ...bytes]).toString('hex');
  };
  const poster = 'Hoodies\n\tblack\r\n\tgold\nhttps://example.com/shop';
  const longest = 'line\n'.repeat(204) + 'last';
  assert.equal(longest.length, 1024);
  for (const text of [poster, longest]) assert.deepEqual(coinbaseText(push(text)), [text]);
  for (const bad of ['\r', '\0', '\x0b', '\x0c', '\x1b', '\x7f', '\x85', '\u200e', '\u202e', '\u2066', '\u2028', '\u2029']) {
    assert.deepEqual(coinbaseText(push('one\n' + bad + 'two')), [], JSON.stringify(bad));
  }
  assert.deepEqual(coinbaseText(push(' \t\r\n')), []);
  assert.deepEqual(coinbaseText('012100' + '04' + '610ac080'), []);
  // The payload that is not a push sequence keeps its line breaks too.
  const vanity = '6c6f7475733a76616e6974793a763100' + Buffer.from(poster).toString('hex');
  assert.deepEqual(coinbaseText(vanity), ['lotus:vanity:v1', poster]);
  assert.equal(decodeMinerMessage(vanity), poster);
});

test('coinbase data that is not a push sequence shows its text runs; binary shows none', () => {
  const vanity = '6c6f7475733a76616e6974793a763100' + Buffer.from('Let there be light.').toString('hex');
  assert.deepEqual(coinbaseText(vanity), ['lotus:vanity:v1', 'Let there be light.']);
  assert.deepEqual(coinbaseText('04ffff001d0104'), []);
  assert.deepEqual(coinbaseText(''), []);
  assert.deepEqual(coinbaseText('03' + Buffer.from('\u202eab').toString('hex').slice(0, 6)), []);
});

test('a coinbase input card shows the text and the exact hex', async t => {
  const win = new Window({ url: 'http://127.0.0.1:9000/' });
  t.after(() => win.happyDOM.abort());
  globalThis.window = win;
  globalThis.document = win.document;
  const { appendCoinbaseData, inputCard, node } = await import('../dist/records.js');
  const input = { input_index: '0', kind: 'coinbase', prev_txid: '00'.repeat(32), prev_index: '0', witness_count: '0', path_index: null };
  const card = inputCard(input, node('pre'), node('span'), '0');
  assert.match(card.querySelector('h4').textContent, /Genesis/);
  const evil = '<img src=x onerror=alert(1)>';
  appendCoinbaseData(card, genesisData + (evil.length.toString(16)) + Buffer.from(evil).toString('hex'));
  const labels = [...card.querySelectorAll('dt')].map(dt => dt.textContent);
  assert.equal(labels.at(-1), 'Coinbase data');
  const texts = [...card.querySelectorAll('.coinbase-data-text')].map(p => p.textContent);
  assert.deepEqual(texts, ['In the beginning was the Logos', evil]);
  assert.equal(card.querySelector('img'), null);
  assert.ok(card.querySelector('.coinbase-data-hex').textContent.startsWith('04ffff001d0104'));
});
