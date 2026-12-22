#!/usr/bin/env node
/** Rewrite or check `lotus.lock` from local files only. No network or registry access. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateLock, LOCK_FILE, updateLock } from './packages.js';

try {
  const args = process.argv.slice(2);
  const [dir, flag] = args;
  if (!dir || dir.startsWith('--') || args.length > 2 || (flag !== undefined && flag !== '--check')) throw new Error('usage: lotus-package-lock DIR [--check]');
  if (flag === '--check') {
    let current = '';
    try { current = readFileSync(join(dir, LOCK_FILE), 'utf8'); } catch { /* missing lock is stale */ }
    if (current !== generateLock(dir)) {
      throw new Error(`${LOCK_FILE} is stale; review the dependency changes and run lotus-package-lock ${dir}`);
    }
    process.stdout.write(`${LOCK_FILE} is up to date\n`);
  } else {
    updateLock(dir);
    process.stdout.write(`wrote ${join(dir, LOCK_FILE)}\n`);
  }
} catch (err) { process.stderr.write(`${(err as Error).message}\n`); process.exitCode = 1; }
