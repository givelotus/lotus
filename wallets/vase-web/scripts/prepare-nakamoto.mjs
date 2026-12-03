import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const revision = '1633c3996e5b79a2c136cfbf99a67b12e3c1e9aa';
const tree = 'fbe2290a6f6f24b2e13335c3d98d86e673b22dc2';
const sourcePath = 'packages/nakamoto';
const scope = 'node_modules/@frank';
const packageDir = `${scope}/nakamoto`;
const labDir = 'node_modules/.vase-frank-lab';
const includeLab = process.argv.includes('--live');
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

await mkdir(scope, { recursive: true });
const prepared = async (dir, entry) =>
  existsSync(`${dir}/${entry}`) && await readFile(`${dir}/.vase-source`, 'utf8').catch(() => '') === marker;
const sdkReady = await prepared(packageDir, 'dist/lotus-v2.js');
const labReady = !includeLab || await prepared(labDir, 'packages/codex32/src/bip93-codex32.ts');
if (sdkReady && labReady) {
  console.log(`Frank ${revision} is ready.`);
} else {
  const staging = await mkdtemp(`${scope}/.nakamoto-`);
  try {
    const suppliedRepo = process.env.VASE_NAKAMOTO_REPO;
    const siblingRepo = resolve('../../../frank');
    const repo = suppliedRepo || siblingRepo;
    if (!existsSync(repo) || !hasRevision(repo)) {
      throw new Error(`This private SDK preview requires Frank ${revision}. Import the review bundle in a Frank checkout and set VASE_NAKAMOTO_REPO to it.`);
    }
    if (git(repo, 'rev-parse', `${revision}:${sourcePath}`).toString().trim() !== tree) {
      throw new Error('The Nakamoto source tree differs from the pinned tree.');
    }

    if (!sdkReady) {
      const archive = git(repo, 'archive', '--format=tar', revision, sourcePath);
      execFileSync('tar', ['-x', '-C', staging, '--strip-components=2'], { input: archive });
      execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', `${staging}/tsconfig.json`], {
        stdio: 'inherit',
      });
      await writeFile(`${staging}/.vase-source`, marker);
      await rm(packageDir, { recursive: true, force: true });
      await rename(staging, packageDir);
    }
    if (!labReady) {
      const paths = [
        'docs/protocol/chains/v1.json',
        'packages/contracts/deployments',
        'packages/codex32/src',
        'packages/wallet/chain',
        'packages/wallet/lotus-v2',
        'packages/wallet/wallet-failure.ts',
      ];
      const archive = git(repo, 'archive', '--format=tar', revision, ...paths);
      const labStaging = await mkdtemp('node_modules/.vase-frank-lab-');
      try {
        execFileSync('tar', ['-x', '-C', labStaging], { input: archive });
        await writeFile(`${labStaging}/.vase-source`, marker);
        await rm(labDir, { recursive: true, force: true });
        await rename(labStaging, labDir);
      } finally {
        await rm(labStaging, { recursive: true, force: true });
      }
    }
    console.log(`Prepared Frank ${revision} (${tree}).`);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
