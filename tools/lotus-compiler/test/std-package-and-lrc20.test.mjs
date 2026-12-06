import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  compileStandardContract,
  UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
} from '../dist/std.js';
import {
  canonicalizeTokenMetadata,
  createLrc20TokenBundle,
  hashTokenMetadata,
  validateTokenMetadata,
  verifyTokenMetadataBundle,
} from '../dist/token-metadata.js';
import { compilePackage, generateLock, updateLock } from '../dist/packages.js';

const ISSUER_PK = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const GOV_PK = 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9';

test('UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT stays byte-for-byte invariant', () => {
  const { artifact } = compileStandardContract('std/tokens/standard-transfer-rules');
  assert.equal(artifact.methods[0].root, UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT);
});

test('new std/tokens templates compile cleanly via compileStandardContract', () => {
  const rules = compileStandardContract('std/tokens/stateful-token-rules');
  assert.deepEqual(rules.artifact.methods.map((m) => m.name).sort(), ['merge', 'split', 'transfer']);

  const stMint = compileStandardContract('std/tokens/stateful-token', { issuer: ISSUER_PK });
  assert.equal(stMint.artifact.methods[0].name, 'issue');

  const upgRules = compileStandardContract('std/tokens/upgradable-rules', { governance: GOV_PK });
  assert.deepEqual(upgRules.artifact.methods.map((m) => m.name).sort(), ['transfer', 'upgrade_contract']);

  const upgMint = compileStandardContract('std/tokens/upgradable-token', {
    issuer: ISSUER_PK,
    initial_rules: upgRules.artifact.methods[0].root,
  });
  assert.equal(upgMint.artifact.methods[0].name, 'issue');
});

test('createLrc20TokenBundle and verifyTokenMetadataBundle enforce cryptographic commitment and reject tampering', () => {
  const metaA = {
    name: 'Acme Dollar',
    symbol: 'ACME',
    decimals: 6,
    description: 'USD-pegged example token on Lotus',
    website: 'https://acme.example',
  };
  const metaB = {
    website: 'https://acme.example',
    decimals: 6,
    symbol: 'ACME',
    name: 'Acme Dollar',
    description: 'USD-pegged example token on Lotus',
  };
  assert.equal(canonicalizeTokenMetadata(metaA), canonicalizeTokenMetadata(metaB));
  assert.equal(hashTokenMetadata(metaA), hashTokenMetadata(metaB));

  const bundle = createLrc20TokenBundle({ metadata: metaA, issuer: ISSUER_PK });
  assert.equal(bundle.transferRulesRoot, UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT);
  const verified = verifyTokenMetadataBundle(bundle);
  assert.equal(verified.ok, true);
  assert.equal(verified.tokenId, bundle.tokenId);
  assert.equal(verified.metadataHash, bundle.metadataHash);

  // Tampering with symbol must fail verification.
  assert.throws(
    () => verifyTokenMetadataBundle({
      ...bundle,
      metadata: { ...bundle.metadata, symbol: 'FAKE' },
    }),
    /canonicalMetadataJson|metadataHash/,
  );

  // Tampering with tokenId must fail verification.
  assert.throws(
    () => verifyTokenMetadataBundle({
      ...bundle,
      tokenId: '00'.repeat(32),
    }),
    /tokenId mismatch/,
  );

  // Anti-spoofing schema validation.
  assert.throws(() => validateTokenMetadata({ name: ' Bad ', symbol: 'BAD', decimals: 6 }), /whitespace/);
  assert.throws(() => validateTokenMetadata({ name: 'Bad\u0007', symbol: 'BAD', decimals: 6 }), /control characters/);
  assert.throws(() => validateTokenMetadata({ name: 'Bad', symbol: 'bad', decimals: 6 }), /symbol/);
  assert.throws(() => validateTokenMetadata({ name: 'Bad', symbol: 'BAD', decimals: 19 }), /decimals/);
  assert.throws(() => validateTokenMetadata({ name: 'Bad', symbol: 'BAD', decimals: 6, website: 'http://insecure.test' }), /https:\/\//);
  assert.throws(() => validateTokenMetadata({ name: 'NFT', symbol: 'NFT', decimals: 2, standard: 'LRC-721' }), /decimals === 0/);
});

test('built-in std@0.2.0 package resolves with zero [sources] boilerplate and compiles import std::lrc20', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lotus-std-pkg-test-'));
  try {
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(
      join(dir, 'lotus.toml'),
      [
        '[package]',
        'name = "my_token_app"',
        'version = "0.1.0"',
        'kind = "contract"',
        'source = "src"',
        'entry = "main"',
        'edition = "2026.2"',
        'optimizer = "v2"',
        'modules = ["main"]',
        '',
        '[dependencies]',
        'std = "std@0.2.0"',
        '',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(
      join(dir, 'src', 'main.lotus'),
      [
        'pragma edition "2026.2";',
        'pragma optimizer "v2";',
        '',
        'import std::lrc20::{StandardTransferRules};',
        '',
        'token MyToken<issuer: PublicKey> {',
        '    function issue(amount: Amount, signature: Signature) {',
        '        require(checksig(signature, issuer));',
        '        for output in tx.outputs {',
        '            if output.token_id == this.root {',
        '                require(output.requires_branch(contract_root(StandardTransferRules)));',
        '                require(!output.exclusive_branch(contract_root(StandardTransferRules)));',
        '            }',
        '        }',
        '    }',
        '}',
        '',
      ].join('\n'),
      'utf8',
    );

    updateLock(dir);
    const lockText = generateLock(dir);
    assert.match(lockText, /"builtin:std"/);

    const { artifact } = await compilePackage(dir, {
      contract: 'MyToken',
      bindings: { MyToken: { issuer: ISSUER_PK } },
    });
    assert.equal(artifact.compiler.edition, '2026.2');
    assert.equal(artifact.methods[0].name, 'issue');
    assert.match(artifact.methods[0].root, /^[0-9a-f]{64}$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('lotus-token CLI init and verify round-trip cleanly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lotus-token-cli-test-'));
  try {
    const outFile = join(dir, 'acme-token.json');
    const cli = join(process.cwd(), 'dist', 'token-cli.js');
    const initOut = execFileSync(process.execPath, [
      cli,
      'init',
      '--name', 'Acme Dollar',
      '--symbol', 'ACME',
      '--decimals', '6',
      '--issuer', ISSUER_PK,
      '--out', outFile,
    ], { encoding: 'utf8' });
    assert.match(initOut, /token_id:/);
    assert.match(initOut, /metadata_hash:/);

    const verifyOut = execFileSync(process.execPath, [cli, 'verify', outFile], { encoding: 'utf8' });
    assert.match(verifyOut, /^OK ACME \(Acme Dollar, decimals=6\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
