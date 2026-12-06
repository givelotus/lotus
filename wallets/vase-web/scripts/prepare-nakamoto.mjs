import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

// Pin the retained source of the qualified immutable Vase release, not the
// unreachable 1633c399... predecessor. See README for release provenance.
const revision = 'dbe36fcf0496a24024f34b448fad81bf512e08b6';
const tree = 'fbe2290a6f6f24b2e13335c3d98d86e673b22dc2';
const sourcePath = 'packages/nakamoto';
const archiveSHA256 = 'cf3edcca047c8cf21e38753108eb26ed324037c7a46e4000131eb07fdc868c2f';
const archiveSize = 4812800;
const scope = 'node_modules/@frank';
const packageDir = `${scope}/nakamoto`;
const labDir = 'node_modules/.vase-frank-lab';
const includeLab = process.argv.includes('--live');
// Record the complete live bundle's qualified dependency trees/blobs, not only
// the SDK tree shared by several historical Frank revisions.
const sources = [
  [sourcePath, tree],
  ['docs/protocol/chains/v1.json', '4f20f6c3b097177e301d7697bd714a11565fe01e'],
  ['packages/contracts/deployments', 'd3785e354129ff44894b0f9573369745b8122eec'],
  ['packages/codex32/src', '6c40a99dd61b3846665e6f9f74e857d45535ba1c'],
  ['packages/wallet/chain', '8a583689646dd572dc193cf697f46a4a417ed5fd'],
  ['packages/wallet/lotus-v2', '3162d9bc7e27b35ed4221ba1fadaf0643cb9a74e'],
  ['packages/wallet/wallet-failure.ts', 'a6b5e1016bb9b27b42b5a02bc619d084ccfc900e'],
];
const paths = sources.map(([path]) => path);
const marker = `${revision} ${tree}\n`;

function git(repo, ...args) {
  return execFileSync('git', ['-C', repo, ...args], { maxBuffer: 16 * 1024 * 1024 });
}

function hasRevision(repo) {
  try {
    git(repo, 'cat-file', '-e', `${revision}^{commit}`);
    return true;
  } catch {
    return false;
  }
}

function archiveFromRepo(repo) {
  if (!existsSync(repo) || !hasRevision(repo)) {
    throw new Error(`This build requires Frank ${revision}. Set VASE_NAKAMOTO_REPO to a checkout with the retained commit or VASE_NAKAMOTO_ARCHIVE to the qualified private source archive.`);
  }
  for (const [path, expected] of sources) {
    if (git(repo, 'rev-parse', `${revision}:${path}`).toString().trim() !== expected) {
      throw new Error(`Frank source differs from the pinned object: ${path}`);
    }
  }
  return git(repo, 'archive', '--format=tar', revision, ...paths);
}

async function sourceArchive(archivePath) {
  if (!archivePath) {
    return archiveFromRepo(process.env.VASE_NAKAMOTO_REPO || resolve('../../../frank'));
  }
  if (process.env.VASE_NAKAMOTO_REPO) {
    throw new Error('Choose VASE_NAKAMOTO_ARCHIVE or VASE_NAKAMOTO_REPO, not both.');
  }
  const info = await lstat(archivePath);
  if (!info.isFile() || info.size !== archiveSize) {
    throw new Error('The Frank source archive differs from the qualified file size/type.');
  }
  return readFile(archivePath);
}

function validateArchive(archive) {
  if (archive.length !== archiveSize || createHash('sha256').update(archive).digest('hex') !== archiveSHA256) {
    throw new Error('The Frank source archive differs from the pinned SHA-256.');
  }
  const commit = execFileSync('git', ['get-tar-commit-id'], { input: archive.subarray(0, 1024) }).toString().trim();
  if (commit !== revision) throw new Error('The Frank source archive commit differs from the pinned revision.');

  // Only the required source paths and ancestor directories may be extracted.
  // The independently pinned SHA-256 above is checked before invoking tar.
  const entries = execFileSync('tar', ['-tf', '-'], { input: archive }).toString().trimEnd().split('\n');
  const details = execFileSync('tar', ['-tvf', '-'], { input: archive }).toString().trimEnd().split('\n');
  const seen = new Set();
  if (entries.length !== details.length || entries.some((entry, i) => {
    const path = entry.replace(/\/$/, '');
    const type = details[i][0];
    const inPaths = paths.some(root => path === root || path.startsWith(root + '/'));
    const ancestor = type === 'd' && paths.some(root => root.startsWith(path + '/'));
    if (!/^[A-Za-z0-9._/-]+$/.test(path) || path.split('/').some(part => !part || part === '.' || part === '..') ||
        !['d', '-'].includes(type) || (!inPaths && !ancestor) || seen.has(path)) {
      return true;
    }
    seen.add(path);
    return false;
  })) throw new Error('The Frank source archive contains an unqualified path or entry type.');
}

// Reconstruct Git object IDs from the exact extracted bytes and executable bit.
// SHA-1 here is Git's object format, not a replacement for the archive SHA-256.
function gitObjectHash(type, bytes) {
  return createHash('sha1').update(`${type} ${bytes.length}\0`).update(bytes).digest('hex');
}

async function sourceObject(path) {
  const info = await lstat(path);
  if (info.isFile()) return { mode: info.mode & 0o111 ? '100755' : '100644', hash: gitObjectHash('blob', await readFile(path)) };
  if (!info.isDirectory()) throw new Error('The extracted Frank source contains an unsupported entry.');
  const items = await Promise.all((await readdir(path)).map(async name => ({
    name, ...await sourceObject(join(path, name)),
  })));
  items.sort((a, b) => Buffer.compare(Buffer.from(a.name + (a.mode === '40000' ? '/' : '')), Buffer.from(b.name + (b.mode === '40000' ? '/' : ''))));
  const bytes = Buffer.concat(items.map(item => Buffer.concat([
    Buffer.from(`${item.mode} ${item.name}\0`), Buffer.from(item.hash, 'hex'),
  ])));
  return { mode: '40000', hash: gitObjectHash('tree', bytes) };
}

async function validateSources(root) {
  for (const [path, expected] of sources) {
    if ((await sourceObject(join(root, path))).hash !== expected) {
      throw new Error(`Extracted Frank source differs from the pinned object: ${path}`);
    }
  }
}

await mkdir(scope, { recursive: true });
const prepared = async (dir, entry) =>
  existsSync(`${dir}/${entry}`) && await readFile(`${dir}/.vase-source`, 'utf8').catch(() => '') === marker;
const archivePath = process.env.VASE_NAKAMOTO_ARCHIVE;
// Explicit archival input is checked and rebuilt even if a cache exists.
const sdkReady = !archivePath && await prepared(packageDir, 'dist/lotus-v2.js');
const labReady = !includeLab || (!archivePath && await prepared(labDir, 'packages/codex32/src/bip93-codex32.ts'));
if (sdkReady && labReady) {
  console.log(`Frank ${revision} is ready.`);
} else {
  const staging = await mkdtemp(`${scope}/.nakamoto-`);
  const labStaging = await mkdtemp('node_modules/.vase-frank-lab-');
  try {
    const archive = await sourceArchive(archivePath);
    validateArchive(archive);
    execFileSync('tar', ['-x', '-C', labStaging], { input: archive });
    await validateSources(labStaging);
    if (!sdkReady) {
      await rm(staging, { recursive: true, force: true });
      await rename(join(labStaging, sourcePath), staging);
      execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', `${staging}/tsconfig.json`], {
        stdio: 'inherit',
      });
      await writeFile(`${staging}/.vase-source`, marker);
      await rm(packageDir, { recursive: true, force: true });
      await rename(staging, packageDir);
    }
    if (!labReady) {
      await rm(join(labStaging, sourcePath), { recursive: true, force: true });
      await writeFile(`${labStaging}/.vase-source`, marker);
      await rm(labDir, { recursive: true, force: true });
      await rename(labStaging, labDir);
    }
    console.log(`Prepared Frank ${revision} (${tree}).`);
  } finally {
    await rm(staging, { recursive: true, force: true });
    await rm(labStaging, { recursive: true, force: true });
  }
}
