#!/usr/bin/env node
/**
 * `lotus-token` CLI: instantiate and verify LRC-20 token bundles with
 * cryptographically committed `lotus/token-metadata/1` manifests.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import {
  createLrc20TokenBundle,
  verifyTokenMetadataBundle,
  type Lrc20TokenBundle,
  type TokenMetadataInput,
} from './token-metadata.js';

function usage(): never {
  console.error([
    'Usage:',
    '  lotus-token init --name <name> --symbol <SYM> --decimals <0..18> --issuer <64-hex> [--rules <64-hex>] [--description <text>] [--website <https://...>] [--icon-uri <uri>] [--out <file.json>]',
    '  lotus-token verify <bundle.json>',
  ].join('\n'));
  process.exit(1);
}

function flag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx === -1) return undefined;
  const val = args[idx + 1];
  if (val === undefined || val.startsWith('--')) throw new Error(`missing value for ${name}`);
  return val;
}

const [cmd, ...rest] = process.argv.slice(2);
if (!cmd || cmd === '--help' || cmd === '-h') usage();

try {
  if (cmd === 'init') {
    const name = flag(rest, '--name');
    const symbol = flag(rest, '--symbol');
    const decimalsRaw = flag(rest, '--decimals');
    const issuer = flag(rest, '--issuer');
    if (!name || !symbol || decimalsRaw === undefined || !issuer) usage();

    const decimals = Number(decimalsRaw);
    const metadata: TokenMetadataInput = {
      name,
      symbol,
      decimals,
      ...(flag(rest, '--description') ? { description: flag(rest, '--description') } : {}),
      ...(flag(rest, '--website') ? { website: flag(rest, '--website') } : {}),
      ...(flag(rest, '--icon-uri') ? { iconUri: flag(rest, '--icon-uri') } : {}),
      ...(flag(rest, '--icon-blake3') ? { iconBlake3: flag(rest, '--icon-blake3') } : {}),
    };

    const bundle = createLrc20TokenBundle({
      metadata,
      issuer,
      transferRulesRoot: flag(rest, '--rules'),
    });

    const json = `${JSON.stringify(bundle, null, 2)}\n`;
    const outPath = flag(rest, '--out');
    if (outPath) {
      writeFileSync(outPath, json, 'utf8');
      console.log(`Wrote LRC-20 token bundle to ${outPath}`);
      console.log(`token_id:      ${bundle.tokenId}`);
      console.log(`metadata_hash: ${bundle.metadataHash}`);
      console.log(`rules_root:    ${bundle.transferRulesRoot}`);
    } else {
      process.stdout.write(json);
    }
  } else if (cmd === 'verify') {
    const file = rest[0];
    if (!file) usage();
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Lrc20TokenBundle;
    const res = verifyTokenMetadataBundle(raw);
    console.log(`OK ${res.metadata.symbol} (${res.metadata.name}, decimals=${res.metadata.decimals})`);
    console.log(`token_id:      ${res.tokenId}`);
    console.log(`metadata_hash: ${res.metadataHash}`);
    console.log(`rules_root:    ${res.transferRulesRoot}`);
  } else {
    usage();
  }
} catch (err) {
  console.error(`lotus-token error: ${(err as Error).message}`);
  process.exit(1);
}
