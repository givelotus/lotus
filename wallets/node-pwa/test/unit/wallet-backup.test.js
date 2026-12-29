import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestBackupPath } from '../../src/views/wallets.js';

test('the suggested backup file is beside the node log, on any system', () => {
  const now = new Date('2026-12-29T10:20:30Z');
  assert.equal(suggestBackupPath('/home/me/.lotus/debug.log', '', now), '/home/me/.lotus/default-backup-2026-12-29-102030.dat');
  assert.equal(suggestBackupPath('C:\\Users\\me\\Lotus\\debug.log', 'a/b c', now), 'C:\\Users\\me\\Lotus\\a_b_c-backup-2026-12-29-102030.dat');
  assert.equal(suggestBackupPath(undefined, 'w', now), '');
});
