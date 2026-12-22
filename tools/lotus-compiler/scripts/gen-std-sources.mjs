import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const STD_ROOT = join(ROOT, 'std');
const DIST_ROOT = join(ROOT, 'dist');

const htlcSource = readFileSync(join(STD_ROOT, 'custody/htlc.lotus'), 'utf8');

mkdirSync(DIST_ROOT, { recursive: true });

writeFileSync(
  join(DIST_ROOT, 'std-sources.js'),
  `// Generated at build time from std/*.lotus — do not duplicate contract sources.\n` +
    `export const HTLC_CONTRACT_SOURCE = ${JSON.stringify(htlcSource)};\n` +
    `export const STD_CONTRACT_SOURCES = Object.freeze({\n` +
    `  'std/custody/htlc': HTLC_CONTRACT_SOURCE,\n` +
    `});\n`,
  'utf8',
);

writeFileSync(
  join(DIST_ROOT, 'std-sources.d.ts'),
  `export declare const HTLC_CONTRACT_SOURCE: string;\n` +
    `export declare const STD_CONTRACT_SOURCES: Readonly<{ 'std/custody/htlc': string }>;\n`,
  'utf8',
);
