import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

// Reka UI's SelectViewport renders one fixed inline <style>. Explorer's CSP is
// `style-src 'self'`, so both servers must allow exactly that text by hash.
test('CSP allows exactly the reka-ui SelectViewport inline style', async () => {
  const source = await readFile(new URL('../node_modules/reka-ui/dist/Select/SelectViewport.js', import.meta.url), 'utf8');
  const style = source.match(/createTextVNode\("( \/\* Hide scrollbars[^"]*)"/);
  assert.ok(style, 'reka-ui SelectViewport inline style text not found; update the CSP hash and this test');
  const hash = `'sha256-${createHash('sha256').update(style[1]).digest('base64')}'`;
  for (const file of ['../server.mjs', '../stats/web.go']) {
    assert.ok((await readFile(new URL(file, import.meta.url), 'utf8')).includes(hash), `${file} must allow ${hash}`);
  }
});
