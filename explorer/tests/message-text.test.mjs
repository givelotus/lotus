import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { messageNodes } from '../dist/message-text.js';

globalThis.document = new Window({ url: 'http://127.0.0.1:9000/' }).document;

/** The links of a message, having checked that it reads as written and each link as its target. */
function links(message) {
  const nodes = messageNodes(message);
  assert.equal(nodes.map(node => node.textContent).join(''), message);
  const found = nodes.filter(node => node.nodeType === 1);
  for (const link of found) {
    assert.equal(link.tagName, 'A');
    assert.equal(link.getAttribute('href'), link.textContent);
    assert.equal(link.children.length, 0);
    assert.equal(link.getAttribute('rel'), 'noopener noreferrer nofollow ugc');
    assert.equal(link.getAttribute('target'), '_blank');
  }
  return found.map(link => link.textContent);
}

test('text without an address has no link', () => {
  for (const text of ['', 'Let there be light.', '<img src=x onerror=alert(1)>', 'https://', 'https:// example.com', 'example.com']) {
    assert.deepEqual(links(text), [], text);
  }
});

test('https addresses become links that read as written', () => {
  assert.deepEqual(links('Shop: https://example.com/a\n\thttps://b.example.org\r\nend'), ['https://example.com/a', 'https://b.example.org']);
  const full = 'https://Example.com:8443/a%20b/?q=1&r=(x)&u=https://other.com/#top-2';
  assert.deepEqual(links('see ' + full), [full]);
  assert.deepEqual(links('Site:https://example.com'), ['https://example.com']);
  assert.deepEqual(links('<a href="https://example.com/x">y</a>'), ['https://example.com/x']);
});

test('the punctuation around an address stays outside the link', () => {
  const url = 'https://example.com/shop';
  for (const text of [url + '.', url + '!?', url + ',\nnext', '(' + url + ')', '[' + url + '].', '"' + url + '"', "'" + url + "'", '\u201c' + url + '\u201d', url + '\u2026']) {
    assert.deepEqual(links(text), [url], text);
  }
  assert.deepEqual(links('https://example.org/wiki/Lotus_(plant)'), ['https://example.org/wiki/Lotus_(plant)']);
  assert.deepEqual(links('(https://example.org/wiki/Lotus_(plant)).'), ['https://example.org/wiki/Lotus_(plant)']);
});

test('no other scheme is linked, nor an address inside one', () => {
  for (const text of ['javascript:alert(1)', 'data:text/html,<b>x</b>', 'http://example.com', 'HTTPS://example.com', 'ftp://example.com',
    '//example.com', 'xhttps://example.com', 'http://example.com/?u=https://example.org', 'javascript://https://example.com',
    'blob:null/https://example.com']) {
    assert.deepEqual(links(text), [], text);
  }
});

test('a host that could pass for another is not linked', () => {
  for (const host of ['ex\u0430mple.com', 'example.com\u2215login.example.org', '\u4f8b\u3048.jp', 'xn--exmple-4nf.com', 'www.XN--exmple-4nf.com',
    'example.com@example.org', 'user:pass@example.org', 'example%2ecom', 'localhost', '0x7f.1', '[::1]', 'a..b', 'example.com:99999']) {
    assert.deepEqual(links('https://' + host + '/x'), [], host);
  }
});

test('the longest message is read whole', () => {
  const url = 'https://example.com/';
  const message = (url + '\n').repeat(48) + 'x'.repeat(16);
  assert.equal(message.length, 1024);
  assert.equal(links(message).length, 48);
  const one = url + 'a'.repeat(1024 - url.length);
  assert.deepEqual(links(one), [one]);
  for (const filler of ['.', ')', '(', 'https://']) links((url + filler.repeat(1024)).slice(0, 1024));
});
