// Where the node writes and reads wallet backups.
//
// `backupwallet` overwrites whatever is at its destination, and given a folder
// it picks one fixed file name, so a second wallet replaces the first one's
// backup, or a wallet itself. The page therefore always sends a full path to a
// file that does not exist yet.

import { RpcError } from './rpc.js';

const RPC_INVALID_PARAMETER = -8;
const RPC_METHOD_NOT_FOUND = -32601;
const RPC_IN_WARMUP = -28;

// The node has no call that says whether a path exists, but `restorewallet`
// checks its backup file before anything else and says so. No file system can
// hold a wallet with a name this long, so nothing is ever created. Never use a
// real name here: when the node cannot read the path, `restorewallet` deletes
// the folder of the wallet it was given.
const NO_WALLET = 'path-check-'.padEnd(5000, 'x');

// Files the node keeps beside a wallet while it is open.
const OPEN_WALLET_FILES = ['.walletlock', 'wallet.dat-journal', 'wallet.sqlite-journal'];

/** Nothing was written; `suggestion` is a path that works, if one is known. */
export class PathError extends Error {
  constructor(message, suggestion = '') {
    super(message);
    this.suggestion = suggestion;
  }
}

const isWindows = (path) => /^[A-Za-z]:[\\/]|^\\\\/.test(path ?? '');

/** Path rules of the node's computer, known from any full path it reported. */
export function pathStyle(known) {
  const windows = isWindows(known);
  const separators = windows ? /[\\/]+/ : /\/+/;
  const sep = windows ? '\\' : '/';
  const isAbsolute = (p) => (windows ? isWindows(p) : p.startsWith('/'));
  const rootOf = (p) => (windows ? /^(?:[A-Za-z]:[\\/]?|\\\\)/.exec(p)?.[0] ?? '' : p.startsWith('/') ? '/' : '');
  const trim = (p) => {
    const root = rootOf(p);
    let end = p.length;
    while (end > root.length && (p[end - 1] === '/' || (windows && p[end - 1] === '\\'))) end--;
    return p.slice(0, end);
  };
  const join = (folder, name) => (/[\\/]$/.test(folder) && (windows || folder.endsWith('/')) ? folder + name : folder + sep + name);
  const split = (p) => {
    const at = Math.max(p.lastIndexOf('/'), windows ? p.lastIndexOf('\\') : -1) + 1;
    return { folder: trim(p.slice(0, at)), file: p.slice(at) };
  };
  /** One spelling for comparing: no `.` or `..`, and no letter case on Windows. */
  const normal = (p) => {
    const root = rootOf(p);
    const parts = [];
    for (const part of p.slice(root.length).split(separators)) {
      if (part === '..') parts.pop();
      else if (part && part !== '.') parts.push(part);
    }
    const all = (windows ? root.replaceAll('/', '\\') : root) + parts.join(sep);
    return windows ? all.toLowerCase() : all;
  };
  const inside = (p, folder) => {
    const [a, b] = [normal(p), normal(folder)];
    return a === b || a.startsWith(join(b, ''));
  };
  return { windows, isAbsolute, join, split, trim, normal, inside, endsInSeparator: (p) => p !== trim(p) };
}

/** @returns {Promise<{exists: boolean, message: string}>} `exists` is also true when the node may not look there. */
async function look(rpc, path) {
  try {
    await rpc.call('restorewallet', [NO_WALLET, path]);
  } catch (e) {
    if (!(e instanceof RpcError) || e.code === RPC_IN_WARMUP || e.code === RPC_METHOD_NOT_FOUND) throw e;
    return { exists: !(e.code === RPC_INVALID_PARAMETER && /does not exist/.test(e.message)), message: e.message };
  }
  throw new Error('The node did not answer whether the file exists.');
}

/** The wallets folder as the node names it, or '' when its reply does not say. */
export function walletsFolderFrom(message) {
  const full = /\["?((?:[A-Za-z]:[\\/]|[\\/]).*)path-check-x/.exec(message)?.[1];
  return full ? pathStyle(full).trim(full) : '';
}

/** @param {{rpc: any, logpath?: string}} cfg */
export async function nodeFiles({ rpc, logpath = '' }) {
  const wallets = walletsFolderFrom((await look(rpc, '.')).message);
  const style = pathStyle(logpath || wallets);
  const exists = async (path) => (await look(rpc, path)).exists;
  return {
    style,
    wallets,
    home: style.split(logpath || wallets).folder,
    exists,
    // Windows drops the final `.`, so there a file passes this test too.
    isFolder: (path) => exists(style.join(path, '.')),
  };
}

export function backupName(chain, wallet, now = new Date()) {
  const stamp = now.toISOString().slice(0, 19).replace('T', '-').replaceAll(':', '');
  const name = (wallet || 'default').replace(/[^\w.-]+/g, '_').slice(0, 100);
  return `${chain}-${name}-backup-${stamp}.dat`;
}

/** Is this folder the wallets folder, a wallet, or anywhere inside them? */
async function holdsWallets(files, folder, wallet) {
  const { style, wallets, exists } = files;
  if (wallets && style.inside(folder, wallets)) return true;
  // The same folder can have another name (a link, or letter case), so also look
  // for the files of the wallet that is open now, here and in the folders above.
  const places = wallet && !style.isAbsolute(wallet) ? ['', wallet] : [''];
  let at = folder;
  for (let up = 0; up < 4; up++) {
    for (const place of places) {
      for (const file of OPEN_WALLET_FILES) {
        if (await exists(style.join(place ? style.join(at, place) : at, file))) return true;
      }
    }
    at = style.join(at, '..');
  }
  return false;
}

/** A new file in this folder, or '' when the node cannot look inside it. */
async function freeFile(files, folder, name) {
  for (const candidate of [name, name.replace(/\.dat$/, '-2.dat'), name.replace(/\.dat$/, '-3.dat')]) {
    const path = files.style.join(folder, candidate);
    if (!(await files.exists(path))) return path;
  }
  return '';
}

/** A new file beside the node's log, or above the wallets folder if the log is inside it. */
export async function suggestBackup(files, { chain, wallet, now }) {
  let folder = files.home;
  while (folder && await holdsWallets(files, folder, wallet)) {
    const above = files.style.split(folder).folder;
    if (above === folder) return '';
    folder = above;
  }
  return folder ? freeFile(files, folder, backupName(chain, wallet, now)) : '';
}

function fullPath(files, typed) {
  const { style, home } = files;
  if (style.isAbsolute(typed)) {
    if (style.windows && typed.slice(2).includes(':')) throw new PathError(`"${typed}" is not a file name on Windows: it has a second colon.`);
    return typed;
  }
  if (!home || (style.windows && /^[\\/]|:/.test(typed))) {
    throw new PathError(`Type the full path, for example ${style.windows ? 'C:\\Backups\\wallet.dat' : '/backups/wallet.dat'}.`);
  }
  return style.join(home, typed);
}

/** Turn what was typed into a new file the node can safely write, or say why not. */
export async function planBackup(files, { typed, chain, wallet, now }) {
  const { style } = files;
  const refuse = async (why, better) => {
    throw new PathError(`${why} Nothing was written.`, better ?? await suggestBackup(files, { chain, wallet, now }));
  };
  let path;
  try {
    path = fullPath(files, typed);
  } catch (e) {
    return refuse(e.message);
  }
  const taken = await files.exists(path);
  const isFolder = taken ? await files.isFolder(path) : style.endsInSeparator(path);
  const { folder, file } = isFolder ? { folder: style.trim(path), file: '' } : style.split(path);
  if (!(await files.exists(folder))) return refuse(`The folder ${folder} does not exist on the node's computer.`);
  if (!(await files.isFolder(folder))) return refuse(`${folder} is a file, not a folder.`);
  const fresh = await freeFile(files, folder, backupName(chain, wallet, now));
  if (!fresh) return refuse(`The node may not look inside ${folder}.`);
  if (await holdsWallets(files, folder, wallet)) {
    return refuse(`${folder} is the node's wallets folder or part of a wallet. A backup there could damage a wallet and would be lost with it.`);
  }
  if (!file) return fresh;
  return taken ? refuse(`${path} already exists and would be replaced.`, fresh) : path;
}

/** Back up to a planned file and check that the node really wrote it. */
export async function writeBackup(files, rpc, target, options) {
  try {
    await rpc.call('backupwallet', [target], options);
  } catch (e) {
    if (!(e instanceof RpcError)) throw e;
    throw new PathError(`The node could not write ${target}: ${e.message} Check that ${files.style.split(target).folder} is a folder the node may write to.`);
  }
  if (!(await files.exists(target))) throw new PathError(`The node reported success, but ${target} is not there.`);
  return target;
}

/** Full path of a backup to restore. Checks the name first: see NO_WALLET. */
export async function planRestore(files, { typed, name, known = [] }) {
  const { style, wallets, exists } = files;
  const path = fullPath(files, typed);
  if (!(await exists(path))) throw new PathError(`There is no file ${path} on the node's computer.`);
  const place = style.isAbsolute(name) ? name : wallets && style.join(wallets, name);
  const taken = known.includes(name) || (place ? await exists(style.normal(place)) : /[\\/]|^\.+$/.test(name));
  if (taken) throw new PathError(`The name "${name}" is already used in the node's wallets folder. Choose another name.`);
  if (style.endsInSeparator(path) || (!style.windows && await files.isFolder(path))) {
    throw new PathError(`${path} is a folder, or the node may not read it. Type the path of the backup file in it.`);
  }
  return path;
}
