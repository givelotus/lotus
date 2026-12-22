/**
 * Canonical Lotus Token Metadata & Publishing Standard (`lotus/token-metadata/1`).
 *
 * Binds human-readable token metadata (name, symbol, decimals, icon, URI)
 * cryptographically into the token's `token_id` via `BLAKE3(canonical_json)`
 * committed in the mint contract's `metadata_hash` constructor parameter.
 */
import { blake3 } from '@noble/hashes/blake3';
import { hex } from './compiler.js';
import { assertContractArtifact } from './call-runtime.js';
import { verifyArtifactSource, type ContractArtifact } from './generic.js';
import {
  compileStandardContract,
  UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
} from './std.js';

export const TOKEN_METADATA_SCHEMA = 'lotus/token-metadata/1' as const;
export const TOKEN_BUNDLE_SCHEMA = 'lotus/token-bundle/1' as const;

export interface TokenMetadataInput {
  readonly name: string;
  readonly symbol: string;
  readonly decimals: number;
  readonly standard?: 'LRC-20' | 'LRC-721';
  readonly description?: string;
  readonly website?: string;
  readonly iconUri?: string;
  readonly iconBlake3?: string;
  readonly authorityPubkey?: string;
}

export interface TokenMetadata extends TokenMetadataInput {
  readonly schema: typeof TOKEN_METADATA_SCHEMA;
  readonly standard: 'LRC-20' | 'LRC-721';
}

export interface Lrc20TokenBundle {
  readonly schema: typeof TOKEN_BUNDLE_SCHEMA;
  readonly tokenId: string;
  readonly metadataHash: string;
  readonly transferRulesRoot: string;
  readonly metadata: TokenMetadata;
  readonly canonicalMetadataJson: string;
  readonly mintArtifact: ContractArtifact;
}

const HEX_32_RE = /^[0-9a-f]{64}$/;
const SYMBOL_RE = /^[A-Z0-9][A-Z0-9._-]{0,15}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function assertCleanString(value: unknown, field: string, minLen: number, maxLen: number): string {
  if (typeof value !== 'string') throw new Error(`${field} must be a string`);
  if (value !== value.trim()) throw new Error(`${field} must not have leading or trailing whitespace`);
  if (CONTROL_CHAR_RE.test(value)) throw new Error(`${field} must not contain control characters`);
  const len = [...value].length;
  if (len < minLen || len > maxLen) throw new Error(`${field} length must be ${minLen}..${maxLen} characters`);
  return value;
}

export function validateTokenMetadata(input: TokenMetadataInput): TokenMetadata {
  if (!input || typeof input !== 'object') throw new Error('token metadata must be an object');
  const name = assertCleanString(input.name, 'name', 1, 64);
  const symbol = assertCleanString(input.symbol, 'symbol', 1, 16);
  if (!SYMBOL_RE.test(symbol)) {
    throw new Error('symbol must match /^[A-Z0-9][A-Z0-9._-]{0,15}$/');
  }
  if (!Number.isInteger(input.decimals) || input.decimals < 0 || input.decimals > 18) {
    throw new Error('decimals must be an integer between 0 and 18');
  }
  const standard = input.standard ?? 'LRC-20';
  if (standard !== 'LRC-20' && standard !== 'LRC-721') {
    throw new Error('standard must be "LRC-20" or "LRC-721"');
  }
  if (standard === 'LRC-721' && input.decimals !== 0) {
    throw new Error('LRC-721 metadata requires decimals === 0');
  }

  const out: Record<string, unknown> = {
    schema: TOKEN_METADATA_SCHEMA,
    standard,
    name,
    symbol,
    decimals: input.decimals,
  };

  if (input.description !== undefined) {
    out.description = assertCleanString(input.description, 'description', 1, 512);
  }
  if (input.website !== undefined) {
    const uri = assertCleanString(input.website, 'website', 8, 256);
    if (!uri.startsWith('https://')) throw new Error('website must use https://');
    out.website = uri;
  }
  if (input.iconUri !== undefined) {
    const uri = assertCleanString(input.iconUri, 'iconUri', 7, 256);
    if (!uri.startsWith('https://') && !uri.startsWith('ipfs://')) {
      throw new Error('iconUri must use https:// or ipfs://');
    }
    out.iconUri = uri;
  }
  if (input.iconBlake3 !== undefined) {
    if (typeof input.iconBlake3 !== 'string' || !HEX_32_RE.test(input.iconBlake3)) {
      throw new Error('iconBlake3 must be 64 lowercase hex characters');
    }
    out.iconBlake3 = input.iconBlake3;
  }
  if (input.authorityPubkey !== undefined) {
    if (typeof input.authorityPubkey !== 'string' || !HEX_32_RE.test(input.authorityPubkey)) {
      throw new Error('authorityPubkey must be 64 lowercase hex characters (32-byte x-only pubkey)');
    }
    out.authorityPubkey = input.authorityPubkey;
  }

  return out as unknown as TokenMetadata;
}

function canonicalJsonValue(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJsonValue).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJsonValue(v)}`).join(',')}}`;
}

export function canonicalizeTokenMetadata(input: TokenMetadataInput): string {
  const validated = validateTokenMetadata(input);
  return canonicalJsonValue(validated);
}

export function hashTokenMetadata(input: TokenMetadataInput): string {
  const canonical = canonicalizeTokenMetadata(input);
  return hex(blake3(new TextEncoder().encode(canonical)));
}

export interface CreateLrc20TokenOptions {
  readonly metadata: TokenMetadataInput;
  readonly issuer: string;
  readonly transferRulesRoot?: string;
}

export function createLrc20TokenBundle(options: CreateLrc20TokenOptions): Lrc20TokenBundle {
  if (typeof options.issuer !== 'string' || !HEX_32_RE.test(options.issuer)) {
    throw new Error('issuer must be 64 lowercase hex characters (32-byte x-only pubkey)');
  }
  const transferRulesRoot = (options.transferRulesRoot ?? UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT).toLowerCase();
  if (!HEX_32_RE.test(transferRulesRoot)) {
    throw new Error('transferRulesRoot must be 64 lowercase hex characters');
  }

  const metadata = validateTokenMetadata({ ...options.metadata, standard: options.metadata.standard ?? 'LRC-20' });
  const canonicalMetadataJson = canonicalizeTokenMetadata(metadata);
  const metadataHash = hex(blake3(new TextEncoder().encode(canonicalMetadataJson)));

  const { artifact: mintArtifact } = compileStandardContract('std/tokens/lrc20', {
    issuer: options.issuer,
    metadata_hash: metadataHash,
    transfer_rules: transferRulesRoot,
  });

  const tokenId = mintArtifact.methods[0]!.root;

  return {
    schema: TOKEN_BUNDLE_SCHEMA,
    tokenId,
    metadataHash,
    transferRulesRoot,
    metadata,
    canonicalMetadataJson,
    mintArtifact,
  };
}

export function verifyTokenMetadataBundle(bundle: Lrc20TokenBundle): {
  readonly ok: true;
  readonly tokenId: string;
  readonly metadataHash: string;
  readonly transferRulesRoot: string;
  readonly metadata: TokenMetadata;
} {
  if (!bundle || typeof bundle !== 'object') throw new Error('bundle must be an object');
  if (bundle.schema !== TOKEN_BUNDLE_SCHEMA) {
    throw new Error(`expected bundle schema ${TOKEN_BUNDLE_SCHEMA}, got ${String((bundle as { schema?: unknown }).schema)}`);
  }

  const metadata = validateTokenMetadata(bundle.metadata);
  const canonical = canonicalizeTokenMetadata(metadata);
  if (bundle.canonicalMetadataJson !== canonical) {
    throw new Error('canonicalMetadataJson does not match canonicalized metadata');
  }

  const computedHash = hex(blake3(new TextEncoder().encode(canonical)));
  if (bundle.metadataHash !== computedHash) {
    throw new Error(`metadataHash mismatch: expected ${computedHash}, got ${bundle.metadataHash}`);
  }

  assertContractArtifact(bundle.mintArtifact);
  verifyArtifactSource(bundle.mintArtifact);

  const mintRoot = bundle.mintArtifact.methods[0]?.root;
  if (!mintRoot || mintRoot !== bundle.tokenId) {
    throw new Error(`tokenId mismatch: artifact root ${String(mintRoot)} !== ${bundle.tokenId}`);
  }

  const boundHash = bundle.mintArtifact.bindings.find((b) => b.name === 'metadata_hash')?.value;
  if (boundHash !== computedHash) {
    throw new Error(`mintArtifact metadata_hash binding (${String(boundHash)}) does not match computed metadataHash (${computedHash})`);
  }

  const boundRules = bundle.mintArtifact.bindings.find((b) => b.name === 'transfer_rules')?.value;
  if (boundRules !== bundle.transferRulesRoot) {
    throw new Error(`mintArtifact transfer_rules binding (${String(boundRules)}) does not match transferRulesRoot (${bundle.transferRulesRoot})`);
  }

  return {
    ok: true,
    tokenId: bundle.tokenId,
    metadataHash: computedHash,
    transferRulesRoot: bundle.transferRulesRoot,
    metadata,
  };
}
