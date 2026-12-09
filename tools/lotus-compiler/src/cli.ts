#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { compilePayment } from './compiler.js';
import { generatePython, generateTypeScript } from './bindings.js';
import { runDiffCli } from './diff.js';
import { runAttestCli, runVerifyAttestationCli } from './attestation.js';

function main(args: string[]): void {
  if (args[0] === 'diff') {
    runDiffCli(args.slice(1), {
      readText: path => readFileSync(path, 'utf8'),
      writeStdout: text => process.stdout.write(text),
      binName: 'lotus-compile',
    });
    return;
  }
  if (args[0] === 'attest') {
    runAttestCli(args.slice(1), {
      readText: path => readFileSync(path, 'utf8'),
      writeText: (path, content) => writeFileSync(path, content, 'utf8'),
      writeStdout: text => process.stdout.write(text),
      binName: 'lotus-compile',
    });
    return;
  }
  if (args[0] === 'verify-attestation') {
    runVerifyAttestationCli(args.slice(1), {
      readText: path => readFileSync(path, 'utf8'),
      writeStdout: text => process.stdout.write(text),
      binName: 'lotus-compile',
    });
    return;
  }
  if (args.length !== 3) throw new Error('usage: lotus-compile SOURCE OWNER_XONLY_HEX OUTPUT_DIR | lotus-compile diff <old.json> <new.json> [--json] | lotus-compile attest ... | lotus-compile verify-attestation <attestation.json> [artifact.json]');
  const [sourceFile, owner, out] = args as [string, string, string];
  const artifact = compilePayment(readFileSync(sourceFile, 'utf8'), owner);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'artifact.json'), JSON.stringify(artifact, null, 2) + '\n');
  writeFileSync(join(out, `${artifact.contract}.ts`), generateTypeScript(artifact));
  writeFileSync(join(out, `${artifact.contract}.py`), generatePython(artifact));
}
try { main(process.argv.slice(2)); } catch (err) { process.stderr.write(`${(err as Error).message}\n`); process.exitCode = 1; }
