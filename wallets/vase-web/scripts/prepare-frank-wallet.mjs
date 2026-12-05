// Prepares the Frank wallet modules the extension vault uses, from a pinned Frank commit:
//
// - packages/wallet/lotus/commitment.ts: the x402 lotus-xpi commitment output (zero-value
//   IS_BURN whose only branch is the quote commitment) and the payment output order. It is on
//   Frank branch `wallet-commitment-output` and has no runtime imports.
// - packages/codex32/src: the BIP-93 codec behind Vase's `ms10vases…` recovery code (byte-identical
//   to the copy the live wallet's lab snapshot carries).
//
// Each file is transpiled from TypeScript (types erased, nothing else changes) into
// node_modules/@vase/frank-wallet (an ES module package), which package.json "imports" maps as #frank-lotus-commitment
// and #frank-codex32 for Node tests and the extension build. The live wallet build keeps its own
// #frank-codex32 alias to the lab snapshot.
//
// Source: VASE_FRANK_REPO, or ../../../frank. That checkout must contain the pinned commit; until
// the branch is merged, fetch it from the Frank checkout that has it, for example:
//   git -C <frank> fetch /path/to/frank-wallet-commitment-output wallet-commitment-output
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';

const revision = 'e2307465ab8fa51078ad4b4bbb3b6667321487ee';
const pinned = {
  'packages/wallet/lotus/commitment.ts': '18ad56f47c8080f24c95e8ba40f82315d3d72669',
  'packages/codex32/src': '6c40a99dd61b3846665e6f9f74e857d45535ba1c',
};
const outDir = 'node_modules/@vase/frank-wallet';
const marker = `${revision} ${Object.values(pinned).join(' ')}\n`;

const git = (repo, ...args) => execFileSync('git', ['-C', repo, ...args], { maxBuffer: 16 * 1024 * 1024 });

if (await readFile(`${outDir}/.vase-source`, 'utf8').catch(() => '') === marker) {
  console.log(`Frank wallet modules ${revision.slice(0, 9)} are ready.`);
  process.exit(0);
}

const repo = process.env.VASE_FRANK_REPO || resolve('../../../frank');
const hasRevision = () => {
  try { git(repo, 'cat-file', '-e', `${revision}^{commit}`); return true; } catch { return false; }
};
if (!existsSync(repo) || !hasRevision()) {
  throw new Error(`The extension vault needs Frank ${revision} (branch wallet-commitment-output). `
    + 'Set VASE_FRANK_REPO to a Frank checkout that contains it.');
}
for (const [path, object] of Object.entries(pinned)) {
  if (git(repo, 'rev-parse', `${revision}:${path}`).toString().trim() !== object) {
    throw new Error(`Frank ${path} differs from the pinned object.`);
  }
}

await mkdir('node_modules/@vase', { recursive: true });
const staging = await mkdtemp('node_modules/@vase/.frank-wallet-');
try {
  const archive = git(repo, 'archive', '--format=tar', revision, ...Object.keys(pinned));
  const sources = join(staging, 'src');
  await mkdir(sources);
  execFileSync('tar', ['-x', '-C', sources], { input: archive });
  const out = join(staging, 'out');
  const walk = async dir => (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.includes('.test.'))
    .map(entry => join(entry.parentPath, entry.name));
  for (const file of await walk(sources)) {
    const { outputText, diagnostics } = ts.transpileModule(await readFile(file, 'utf8'), {
      fileName: file,
      reportDiagnostics: true,
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: false },
    });
    if (diagnostics?.length) throw new Error(`Could not transpile ${file}`);
    const target = join(out, file.slice(sources.length + 1)).replace(/\.ts$/, '.js');
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, outputText);
  }
  await writeFile(join(out, 'package.json'), JSON.stringify({ name: '@vase/frank-wallet', private: true, type: 'module' }, null, 2) + '\n');
  await writeFile(join(out, '.vase-source'), marker);
  await rm(outDir, { recursive: true, force: true });
  await rename(out, outDir);
  console.log(`Prepared Frank wallet modules ${revision.slice(0, 9)}.`);
} finally {
  await rm(staging, { recursive: true, force: true });
}
