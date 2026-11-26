import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

const revision = 'cca381de0e3f9900f7a0afe641783b4e42ecc7b2';
const tree = '82824fe402600b3eef54bcc33d4f8bb7fb233b20';
const sourcePath = 'packages/nakamoto';
const remote = 'https://github.com/schancel/frank.git';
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
const labReady = !includeLab || await prepared(labDir, 'packages/wallet/lotus-v2/wallet.ts');
if (sdkReady && labReady) {
  console.log(`Frank ${revision} is ready.`);
} else {
  const staging = await mkdtemp(`${scope}/.nakamoto-`);
  let temporaryRepo;
  try {
    const suppliedRepo = process.env.VASE_NAKAMOTO_REPO;
    const siblingRepo = resolve('../../../frank');
    let repo = suppliedRepo || siblingRepo;
    if (!existsSync(repo) || !hasRevision(repo)) {
      if (suppliedRepo) throw new Error(`VASE_NAKAMOTO_REPO must contain commit ${revision}.`);
      temporaryRepo = await mkdtemp(resolve(tmpdir(), 'vase-nakamoto-'));
      repo = temporaryRepo;
      git(repo, 'init', '--quiet');
      try {
        execFileSync('git', ['-C', repo, 'fetch', '--depth=1', '--no-tags', remote, revision], {
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
          stdio: 'inherit',
        });
      } catch (error) {
        throw new Error('Supply a Frank checkout via VASE_NAKAMOTO_REPO.', { cause: error });
      }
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
    if (temporaryRepo) await rm(temporaryRepo, { recursive: true, force: true });
  }
}
