import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compileContract,
  lintContract,
  lintProgram,
  parseModuleSource,
  verifyArtifactSource,
} from '../dist/generic.js';
import { compilePackage, updateLock } from '../dist/packages.js';
import { UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT } from '../dist/std.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DOC_PATH = path.resolve(__dirname, '../../../docs/lotus/lotus-language.md');

// secp256k1 generator G (valid BIP-340 x-only public key).
const SECP256K1_G = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const HASH32_A = '11'.repeat(32);
const HASH32_B = '22'.repeat(32);

function dummyValueForType(type, paramName) {
  if (type === 'PublicKey') return SECP256K1_G;
  if (type === 'Signature') return '00'.repeat(64);
  if (type === 'Bool') return true;
  if (type === 'Int' || type === 'Amount') {
    if (paramName === 'seed_vout') return 0n;
    if (paramName === 'fee_bps') return 30n;
    return 100n;
  }
  if (type === 'ContractRootHash' || type === 'BranchRoot') {
    return paramName === 'transfer_rules' ? UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT : HASH32_A;
  }
  if (
    type === 'Bytes32' ||
    type === 'TokenId' ||
    type === 'TxId' ||
    type === 'StateRoot' ||
    type === 'ChainId' ||
    type === 'SigHash' ||
    type === 'MethodLeafHash'
  ) {
    return paramName === 'token1' ? HASH32_B : HASH32_A;
  }
  if (type.startsWith('Bytes(') && type.endsWith(')')) {
    const n = Number(type.slice(6, -1));
    return 'aa'.repeat(Math.min(n, 32));
  }
  throw new Error(`Unsupported constructor parameter type in docs test: ${type}`);
}

function extractLotusFencedBlocks(markdown) {
  const blocks = [];
  const regex = /^```lotus[ \t]*\r?\n([\s\S]*?)^```[ \t]*$/gm;
  let match;
  let index = 0;
  while ((match = regex.exec(markdown)) !== null) {
    const code = match[1];
    const line = markdown.slice(0, match.index).split('\n').length;
    blocks.push({ index: ++index, line, code });
  }
  return blocks;
}

/** The `lotus.toml` the document shows for a package source file: the last ```toml block before it. */
function manifestBefore(markdown, line) {
  const regex = /^```toml[ \t]*\r?\n([\s\S]*?)^```[ \t]*$/gm;
  let match;
  let manifest;
  while ((match = regex.exec(markdown)) !== null) {
    if (markdown.slice(0, match.index).split('\n').length > line) break;
    if (/^\[package\]/m.test(match[1])) manifest = match[1];
  }
  return manifest;
}

/**
 * A block with an `import` is one module of a package, not a single-file program: build it
 * as the document says to, from the `lotus.toml` shown with it, as `src/main.lotus`.
 */
async function compileDocumentedPackage(markdown, block, name, bindings, fileLabel) {
  const manifest = manifestBefore(markdown, block.line);
  assert.ok(manifest, `${fileLabel} imports a package but no \`\`\`toml [package] manifest precedes it`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotus-docs-pkg-'));
  try {
    fs.mkdirSync(path.join(dir, 'src'));
    fs.writeFileSync(path.join(dir, 'lotus.toml'), manifest);
    fs.writeFileSync(path.join(dir, 'src', 'main.lotus'), block.code);
    updateLock(dir);
    return (await compilePackage(dir, { contract: name, bindings })).artifact;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('every complete ```lotus contract/token block in docs/lotus/lotus-language.md compiles cleanly', async () => {
  const markdown = fs.readFileSync(DOC_PATH, 'utf8');
  const blocks = extractLotusFencedBlocks(markdown);

  assert.ok(blocks.length >= 12, `Expected at least 12 \`\`\`lotus blocks, found ${blocks.length}`);

  const compiledTrees = [];

  for (const block of blocks) {
    const hasTree = /\b(?:contract|token)\s+[A-Za-z_][A-Za-z_0-9]*/.test(block.code);
    assert.ok(
      hasTree,
      `Block #${block.index} at lotus-language.md:${block.line} uses \`\`\`lotus without a contract/token declaration (use \`\`\`lotus-fragment for partial snippets)`,
    );

    const fileLabel = `docs/lotus/lotus-language.md:${block.line}`;
    const program = parseModuleSource(block.code, true, fileLabel);

    const bindings = {};
    for (const [name, decl] of program.contracts) {
      const treeBindings = {};
      for (const param of decl.params) {
        treeBindings[param.name] = dummyValueForType(param.type, param.name);
      }
      bindings[name] = treeBindings;
    }

    const packaged = program.imports.length > 0;
    for (const [name, decl] of program.contracts) {
      const artifact = packaged
        ? await compileDocumentedPackage(markdown, block, name, bindings, fileLabel)
        : compileContract(block.code, { contract: name, bindings }, fileLabel);
      assert.equal(artifact.contract, name);
      assert.equal(artifact.kind, decl.kind);
      // A package artifact carries no single-file source to recompile from.
      if (!packaged) verifyArtifactSource(artifact);

      const warnings = packaged
        ? lintProgram(program, name, fileLabel, artifact)
        : lintContract(block.code, { contract: name, bindings }, fileLabel);
      assert.equal(
        warnings.length,
        0,
        `${name} (${fileLabel}) emitted unexpected lint warnings: ${warnings.map(w => `${w.code}: ${w.message}`).join('; ')}`,
      );

      if (name === 'StandardTransferRules') {
        assert.equal(
          artifact.policy.root,
          UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
          'StandardTransferRules in docs must compile to the canonical universal BranchRoot',
        );
      }

      compiledTrees.push(`${decl.kind} ${name}`);
    }
  }

  assert.ok(
    compiledTrees.length >= 12,
    `Expected at least 12 compiled contracts/tokens from docs, got ${compiledTrees.length}`,
  );
});
