import { test } from 'node:test';
import assert from 'node:assert/strict';
import { posix, win32 } from 'node:path';
import { RpcError } from '../../src/lib/rpc.js';
import { nodeFiles, planBackup, planRestore, suggestBackup, writeBackup } from '../../src/lib/backup-path.js';

const now = new Date('2026-12-29T10:20:30Z');
const STAMP = '2026-12-29-102030';

/** A node with a small disk that answers like the real ones on each system. */
function fakeNode({ windows = false, chain = 'ecash', wallets, logpath, folders = [], files = [], links = {}, locked = [] }) {
  const path = windows ? win32 : posix;
  const fold = (p) => (windows ? p.toLowerCase() : p);
  const real = (p) => {
    let full = path.resolve(windows ? 'C:\\cwd' : '/cwd', p);
    for (const [from, to] of Object.entries(links)) if (full === from || full.startsWith(from + path.sep)) full = to + full.slice(from.length);
    return fold(full);
  };
  const dirs = new Set();
  const addDir = (d) => { for (let at = path.resolve(d); ; at = path.dirname(at)) { dirs.add(fold(at)); if (at === path.dirname(at)) break; } };
  const disk = new Map();
  for (const d of [windows ? 'C:\\cwd' : '/cwd', ...folders, wallets, path.dirname(logpath)]) addDir(d);
  for (const f of files) { addDir(path.dirname(f)); disk.set(fold(path.resolve(f)), 'old'); }
  const calls = [];
  const exists = (p) => {
    if (!p) return false;
    // POSIX: nothing is below a file. Windows drops a final `\.`.
    if (!windows && /\/\.$/.test(p) && disk.has(real(p))) return false;
    if (locked.some((d) => real(p).startsWith(fold(d) + path.sep))) throw new Error('locked');
    return dirs.has(real(p)) || disk.has(real(p));
  };
  const rpc = {
    async call(method, params, { wallet } = {}) {
      calls.push([method, ...params]);
      if (method === 'restorewallet') {
        const [name, file] = params;
        const place = path.join(wallets, name);
        let there;
        try { there = exists(file); } catch {
          // The real defect: the named wallet's folder is deleted.
          for (const f of [...disk.keys()]) if (f.startsWith(fold(place) + path.sep)) disk.delete(f);
          there = true;
        }
        if (!there) throw new RpcError(-8, 'Backup file does not exist', method);
        if (name.length > 255) throw new RpcError(-1, `filesystem error: cannot remove all: File name too long [${place}]`, method);
        throw new Error('not modelled');
      }
      assert.equal(method, 'backupwallet');
      let target = real(params[0]);
      if (dirs.has(target)) target = fold(path.join(target, chain === 'lotus' ? 'wallet.sqlite' : 'wallet.dat'));
      if (!dirs.has(path.dirname(target))) throw new RpcError(-4, 'Error: Wallet backup failed!', method);
      disk.set(target, `backup of ${wallet}`);
      return null;
    },
  };
  return { rpc, disk, calls, files: () => nodeFiles({ rpc, logpath }) };
}

const ecash = () => fakeNode({
  wallets: '/data/regtest/wallets', logpath: '/data/regtest/debug.log', folders: ['/safe', '/data/regtest/blocks'],
  files: ['/data/regtest/wallets/wallet.dat', '/data/regtest/wallets/.walletlock', '/data/regtest/wallets/a/wallet.dat',
    '/data/regtest/wallets/a/.walletlock', '/data/regtest/wallets/a/database/log.1', '/safe/old.dat'],
  links: { '/link': '/data/regtest' }, locked: ['/root'],
});
const lotus = () => fakeNode({
  chain: 'lotus', wallets: '/data/regtest/wallets', logpath: '/data/regtest/debug.log', folders: ['/safe'],
  files: ['/data/regtest/wallets/wallet.sqlite', '/data/regtest/wallets/wallet.sqlite-journal', '/data/regtest/wallets/a/wallet.sqlite',
    '/data/regtest/wallets/a/wallet.sqlite-journal', '/safe/old.dat'],
  links: { '/link': '/data/regtest' },
});
const windows = () => fakeNode({
  windows: true, wallets: 'C:\\Users\\Me\\eCash\\wallets', logpath: 'C:\\Users\\Me\\eCash\\debug.log', folders: ['D:\\Safe'],
  files: ['C:\\Users\\Me\\eCash\\wallets\\wallet.dat', 'C:\\Users\\Me\\eCash\\wallets\\.walletlock', 'D:\\Safe\\old.dat'],
});
const backup = async (node, typed, wallet, chain = 'ecash-regtest') => {
  const files = await node.files();
  return writeBackup(files, node.rpc, await planBackup(files, { typed, chain, wallet, now }), { wallet });
};
const refused = (promise, why, suggestion) => assert.rejects(promise, (e) => {
  assert.match(e.message, why);
  if (suggestion) assert.equal(e.suggestion, suggestion);
  return true;
});

for (const [name, make, chain] of [['eCash', ecash, 'ecash-regtest'], ['Lotus', lotus, 'lotus-regtest']]) {
  test(`${name}: two wallets backed up into one folder make two files`, async () => {
    const node = make();
    assert.equal(await backup(node, '/safe', '', chain), `/safe/${chain}-default-backup-${STAMP}.dat`);
    assert.equal(await backup(node, '/safe/', 'a', chain), `/safe/${chain}-a-backup-${STAMP}.dat`);
    // Same second, and names that look the same once cleaned.
    assert.equal(await backup(node, '/safe', 'x y', chain), `/safe/${chain}-x_y-backup-${STAMP}.dat`);
    assert.equal(await backup(node, '/safe', 'x/y', chain), `/safe/${chain}-x_y-backup-${STAMP}-2.dat`);
    assert.equal(node.disk.get(`/safe/${chain}-default-backup-${STAMP}.dat`), 'backup of ');
    assert.equal(node.disk.get(`/safe/${chain}-a-backup-${STAMP}.dat`), 'backup of a');
  });

  test(`${name}: nothing is written into the wallets folder or a wallet, under any spelling`, async () => {
    const node = make();
    const before = JSON.stringify([...node.disk]);
    const works = `/data/regtest/${chain}-a-backup-${STAMP}.dat`;
    for (const typed of ['/data/regtest/wallets', '/data/regtest/wallets/', '/data/regtest/./blocks/../wallets', 'wallets', 'wallets/new.dat',
      '/data/regtest/wallets/a', '/data/regtest/wallets/a/wallet.bak', '/link/wallets', '/link/wallets/a']) {
      await refused(backup(node, typed, 'a', chain), /wallets folder|does not exist/, works);
    }
    for (const typed of ['/data/regtest/wallets', '/link/wallets']) await refused(backup(node, typed, '', chain), /wallets folder/);
    assert.equal(JSON.stringify([...node.disk]), before);
    assert.equal(node.calls.some(([method]) => method === 'backupwallet'), false);
  });
}

test('an existing file, a missing folder and a locked folder are refused with a path that works', async () => {
  const node = ecash();
  await refused(backup(node, '/safe/old.dat', 'a'), /old\.dat already exists/, `/safe/ecash-regtest-a-backup-${STAMP}.dat`);
  await refused(backup(node, '/safe/old.dat/x', 'a'), /is a file, not a folder/);
  await refused(backup(node, '/nowhere/x.dat', 'a'), /folder \/nowhere does not exist/, `/data/regtest/ecash-regtest-a-backup-${STAMP}.dat`);
  await refused(backup(node, '/root/mine', 'a'), /may not look inside|does not exist/);
  assert.equal(node.disk.get('/safe/old.dat'), 'old');
  assert.equal(await backup(node, '/safe/new.dat', 'a'), '/safe/new.dat');
  assert.equal(await backup(node, 'mine.dat', 'a'), '/data/regtest/mine.dat');
});

test('Windows paths follow the same rules', async () => {
  const node = windows();
  assert.equal(await backup(node, 'D:\\Safe', ''), `D:\\Safe\\ecash-regtest-default-backup-${STAMP}.dat`);
  assert.equal(await backup(node, 'd:/safe/', 'b'), `d:/safe\\ecash-regtest-b-backup-${STAMP}.dat`);
  assert.equal(await backup(node, 'D:\\', 'b'), `D:\\ecash-regtest-b-backup-${STAMP}.dat`);
  assert.equal(await backup(node, 'mine.dat', 'b'), 'C:\\Users\\Me\\eCash\\mine.dat');
  await refused(backup(node, 'c:\\users\\me\\ecash\\WALLETS', 'b'), /wallets folder/, `C:\\Users\\Me\\eCash\\ecash-regtest-b-backup-${STAMP}.dat`);
  await refused(backup(node, 'C:/Users/Me/eCash/wallets/x.dat', 'b'), /wallets folder/);
  // Typed file names on Windows also pass the folder test; the write then fails safely.
  await refused(backup(node, 'D:\\Safe\\old.dat', 'b'), /could not write|already exists/);
  assert.equal(node.disk.get('d:\\safe\\old.dat'), 'old');
  for (const typed of ['D:x.dat', '\\x.dat', 'D:\\Safe\\a:b']) await refused(backup(node, typed, 'b'), /full path|second colon/);
});

test('the suggestion leaves the wallets folder even when the log is in it', async () => {
  const node = fakeNode({ wallets: '/home/me/.ecash', logpath: '/home/me/.ecash/debug.log', files: ['/home/me/.ecash/wallet.dat'] });
  assert.equal(await suggestBackup(await node.files(), { chain: 'ecash-main', wallet: '', now }), `/home/me/ecash-main-default-backup-${STAMP}.dat`);
});

test('restore needs a file and an unused name, so the node never deletes a wallet', async () => {
  const node = ecash();
  const files = await node.files();
  assert.equal(await planRestore(files, { typed: '/safe/old.dat', name: 'new' }), '/safe/old.dat');
  await refused(planRestore(files, { typed: '/safe', name: 'new' }), /is a folder/);
  await refused(planRestore(files, { typed: '/safe/none', name: 'new' }), /no file/);
  for (const typed of ['/safe/old.dat', '/root/secret']) {
    for (const name of ['a', '.', '..', 'new/..', '/data/regtest/blocks']) await refused(planRestore(files, { typed, name }), /already used/);
  }
  assert.ok(node.disk.has('/data/regtest/wallets/a/wallet.dat'));
});
