#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { compileContractWithTrace, lintContract, type SchedulerEvent } from './generic.js';
import { compilePackage, PackageError, packageCompileError } from './packages.js';
import { generateContractPython, generateContractTypeScript } from './bindings.js';
import { compileTargetContract, type TargetCompileOptions, type TargetArtifact } from './target-compiler.js';
import { resolveTarget } from './targets.js';
import { unhex } from './compiler.js';
import { CompileError, DIAGNOSTIC_CODES, DiagnosticBag, SourceManager, errorDiagnostics, renderDiagnostics, shouldColor } from './diagnostics.js';
import { staticInvocationCu } from './fees.js';
import { runDiffCli } from './diff.js';
import { runAttestCli, runVerifyAttestationCli } from './attestation.js';
import { takeCommitmentProfile } from './commitment-profile-args.js';

function present(err: unknown, packageDir?: string): string {
  const color = shouldColor(process.stderr);
  if (err instanceof CompileError) return err.render({ color });
  if (err instanceof PackageError) {
    const sources = new SourceManager();
    if (packageDir && err.file) { try { sources.add(err.file, readFileSync(join(packageDir, err.file), 'utf8')); } catch { /* file-level diagnostic */ } }
    return packageCompileError(err, sources).render({ color });
  }
  return renderDiagnostics(errorDiagnostics(err).diagnostics, new SourceManager(), { color });
}

let packageDir: string | undefined;
try {
  const rawArgs = process.argv.slice(2);
  if (rawArgs[0] === 'diff') {
    runDiffCli(rawArgs.slice(1), {
      readText: path => readFileSync(path, 'utf8'),
      writeStdout: text => process.stdout.write(text),
      binName: 'lotus-contract-compile',
    });
    process.exit(0);
  }
  if (rawArgs[0] === 'attest') {
    runAttestCli(rawArgs.slice(1), {
      readText: path => readFileSync(path, 'utf8'),
      writeText: (path, content) => writeFileSync(path, content, 'utf8'),
      writeStdout: text => process.stdout.write(text),
      binName: 'lotus-contract-compile',
    });
    process.exit(0);
  }
  if (rawArgs[0] === 'verify-attestation') {
    runVerifyAttestationCli(rawArgs.slice(1), {
      readText: path => readFileSync(path, 'utf8'),
      writeStdout: text => process.stdout.write(text),
      binName: 'lotus-contract-compile',
    });
    process.exit(0);
  }
  if (rawArgs[0] === '--explain') {
    const code = rawArgs[1];
    if (!code || !Object.hasOwn(DIAGNOSTIC_CODES, code)) {
      throw new Error(`unknown diagnostic code ${JSON.stringify(code ?? '')}; usage: lotus-contract-compile --explain <E|W-CODE>`);
    }
    process.stdout.write(`${code}: ${DIAGNOSTIC_CODES[code]}\n`);
    process.exit(0);
  }
  const flags = new Set<string>();
  const positional: string[] = [];
  const { args, commitmentProfile } = takeCommitmentProfile(rawArgs);
  let packageMode = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--package' && i === 0) { packageMode = true; continue; }
    if (['--trace', '--check', '--emit-ir', '--cost'].includes(arg)) { flags.add(arg); continue; }
    if (arg.startsWith('--')) throw new Error(`unknown option ${arg}`);
    positional.push(arg);
  }
  if (packageMode) packageDir = positional[0];
  const checkOnly = flags.has('--check');
  const expectedPositional = checkOnly ? 2 : 3;
  if (positional.length !== expectedPositional) {
    throw new Error('usage: lotus-contract-compile (SOURCE | --package DIR) OPTIONS.json [OUTPUT_DIR] [--commitment-profile commissioned|reset] [--check] [--trace] [--emit-ir] [--cost] | --explain <CODE>');
  }
  const inputPath = positional[0]!;
  const optionsPath = positional[1]!;
  const outDir = positional[2];
  const fileOptions = JSON.parse(readFileSync(optionsPath, 'utf8')) as TargetCompileOptions;
  function fail(code: string, message: string): never { return new DiagnosticBag(new SourceManager()).raise(code, message); }
  if (!fileOptions || typeof fileOptions !== 'object' || Array.isArray(fileOptions)) fail('E0601', 'compile options must be an object with contract and bindings');
  const options = commitmentProfile === undefined ? fileOptions : { ...fileOptions, commitmentProfile };
  let selected;
  try { selected = resolveTarget(options.target === undefined ? 'lotus-v2' : options.target); } catch (error) { fail('E1200', (error as Error).message); }
  let artifact: TargetArtifact, trace: SchedulerEvent[] = [];
  if (packageMode) {
    if (selected!.id !== 'lotus-v2') fail('E1203', 'eCash package linking is not implemented; compile a single selected source method.');
    if (options.method !== undefined) fail('E1202', 'Lotus package compilation commits the complete policy; selected-method output is not supported.');
    ({ artifact, trace } = await compilePackage(inputPath, { ...options, target: 'lotus-v2' }));
  } else if (selected!.id === 'ecash') {
    if (flags.has('--trace')) fail('E1203', 'eCash source compilation does not produce a Lotus scheduler trace.');
    artifact = compileTargetContract(readFileSync(inputPath, 'utf8'), options, inputPath);
  } else {
    if (options.method !== undefined) fail('E1202', 'Lotus compilation commits the complete policy; selected-method output is not supported.');
    const source = readFileSync(inputPath, 'utf8');
    ({ artifact, trace } = await compileContractWithTrace(source, { ...options, target: 'lotus-v2' }, inputPath));
    // Advisory lints go to stderr; they never change the artifact or the exit status.
    const warnings = lintContract(source, { ...options, target: 'lotus-v2' }, inputPath);
    if (warnings.length) {
      const sources = new SourceManager(); sources.add(inputPath, source);
      process.stderr.write(renderDiagnostics(warnings, sources, { color: shouldColor(process.stderr) }));
    }
  }
  if (artifact.schema !== 'ecash/script-artifact/1') {
    if (flags.has('--emit-ir')) {
      for (const m of artifact.methods) {
        process.stdout.write(`method ${artifact.contract}.${m.name} (${m.staticResources.scriptBytes}B, ${m.staticResources.opcodes} ops, maxStack=${m.staticResources.maxStackItems}):\n`);
        for (const entry of m.sourceMap) {
          const optNote = entry.optimizedFrom ? `  ; folded from [${entry.optimizedFrom.map(o => o.op).join(', ')}]` : '';
          process.stdout.write(`  ${String(entry.byteStart).padStart(4, '0')}..${String(entry.byteEnd).padStart(4, '0')}  ${entry.op}${optNote}\n`);
        }
      }
    }
    if (flags.has('--cost')) {
      for (const m of artifact.methods) {
        const cu = staticInvocationCu(unhex(m.scriptHex), m.args.map(() => 32), 1, 1);
        process.stdout.write(`cost ${artifact.contract}.${m.name}: bytes=${m.staticResources.scriptBytes} ops=${m.staticResources.opcodes} maxStack=${m.staticResources.maxStackItems} sigs=${m.staticResources.dynamicSignatureChecks} staticCu=${cu}\n`);
      }
    }
  }
  if (checkOnly) {
    const label = artifact.schema === 'ecash/script-artifact/1' ? artifact.entrypoint : artifact.contract;
    const root = artifact.schema === 'ecash/script-artifact/1' ? artifact.scriptHex.slice(0, 16) : artifact.policy.root;
    process.stdout.write(`OK ${label} root=${root}\n`);
  } else {
    const out = outDir!; mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'artifact.json'), JSON.stringify(artifact, null, 2) + '\n');
    if (artifact.schema === 'ecash/script-artifact/1') {
      writeFileSync(join(out, 'script.hex'), artifact.scriptHex + '\n');
    } else {
      writeFileSync(join(out, `${artifact.contract}.ts`), generateContractTypeScript(artifact));
      writeFileSync(join(out, `${artifact.contract}.py`), generateContractPython(artifact));
    }
    if (flags.has('--trace')) writeFileSync(join(out, 'scheduler-trace.json'), JSON.stringify(trace, null, 2) + '\n');
  }
} catch (err) {
  const text = present(err, packageDir);
  process.stderr.write(text.endsWith('\n') ? text : `${text}\n`);
  process.exitCode = 1;
}
