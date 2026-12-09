/**
 * Offline post-compile attestations (`lotus/contract-attestation/1`) signed with
 * BIP-340 Schnorr over `BLAKE3("lotus/contract-attestation/1" || canonical_body)`.
 */
import { blake3 } from '@noble/hashes/blake3';
import { schnorr } from '@noble/curves/secp256k1';
import { concat, hex, unhex } from './compiler.js';
import type { ContractArtifact } from './ast.js';

export const CONTRACT_ATTESTATION_SCHEMA = 'lotus/contract-attestation/1' as const;
export type AttestationKind = 'lineage' | 'review' | 'vectors';

const ATTESTATION_DOMAIN = new TextEncoder().encode(CONTRACT_ATTESTATION_SCHEMA);
const HEX_32_RE = /^[0-9a-f]{64}$/;
const HEX_64_RE = /^[0-9a-f]{128}$/;

/** Structural view of `lotus/contract-semantics/1` (aligned with `contract-semantics.ts`). */
export interface ContractSemanticsView {
  readonly schema: 'lotus/contract-semantics/1';
  readonly entityId?: string;
  readonly notice?: string;
  readonly lineage?: {
    readonly supersedes?: string;
    readonly intent?: string;
  };
  readonly assumptions?: readonly AssumptionView[];
  readonly invariants?: readonly ClauseSemanticsView[];
  readonly methods?: Readonly<Record<string, MethodSemanticsView>>;
  readonly staticChecks?: {
    readonly warnings?: readonly unknown[];
    readonly maxCu?: number;
    readonly maxScriptBytes?: number;
    readonly maxStackItems?: number;
  };
}

export interface AssumptionView {
  readonly key: string;
  readonly value: string;
  readonly note?: string;
  readonly span?: { readonly start: number; readonly end: number; readonly module?: string };
}

export interface ClauseSemanticsView {
  readonly id: string;
  readonly enforcement: 'consensus' | 'wallet';
  readonly span?: { readonly start: number; readonly end: number; readonly module?: string };
  readonly scriptHex?: string;
  readonly ir: unknown;
  readonly reads: readonly string[];
}

export interface MethodSemanticsView {
  readonly notice?: string;
  readonly params?: Readonly<Record<string, string>>;
  readonly in: readonly ClauseSemanticsView[];
  readonly out: readonly ClauseSemanticsView[];
}

export type ArtifactWithSemantics = ContractArtifact & {
  readonly semantics?: ContractSemanticsView;
};

export interface AttestationVectors {
  readonly hash?: string;
  readonly suite?: string;
  readonly count?: number;
  readonly passed?: number;
  readonly uri?: string;
  readonly [key: string]: unknown;
}

export interface AttestationReview {
  readonly reviewer?: string;
  readonly verdict: 'approved' | 'rejected' | 'comment';
  readonly notes?: string;
  readonly reportHash?: string;
  readonly scope?: string;
  readonly commit?: string;
  readonly [key: string]: unknown;
}

export interface ContractAttestationBody {
  readonly schema: typeof CONTRACT_ATTESTATION_SCHEMA;
  readonly kind: AttestationKind;
  readonly entityId?: string;
  readonly root: string;
  readonly semanticsHash: string;
  readonly previousRoot?: string;
  readonly intent?: string;
  readonly vectors?: AttestationVectors;
  readonly review?: AttestationReview;
  readonly issuedAt?: string;
  readonly signedBy: string;
}

export interface ContractAttestation extends ContractAttestationBody {
  readonly signature: string;
}

export interface CreateContractAttestationInput {
  readonly kind: AttestationKind;
  readonly root: string;
  readonly semanticsHash: string;
  readonly privateKey: string | Uint8Array;
  readonly entityId?: string;
  readonly previousRoot?: string;
  readonly intent?: string;
  readonly vectors?: AttestationVectors;
  readonly review?: AttestationReview;
  readonly issuedAt?: string;
  readonly auxRand?: Uint8Array;
}

export interface VerifyAttestationResult {
  readonly ok: true;
  readonly schema: typeof CONTRACT_ATTESTATION_SCHEMA;
  readonly kind: AttestationKind;
  readonly root: string;
  readonly semanticsHash: string;
  readonly signedBy: string;
  readonly digestHex: string;
  readonly entityId?: string;
  readonly previousRoot?: string;
  readonly artifactMatched: boolean;
}

const ALLOWED_ATTESTATION_KEYS = new Set([
  'schema',
  'kind',
  'entityId',
  'root',
  'semanticsHash',
  'previousRoot',
  'intent',
  'vectors',
  'review',
  'issuedAt',
  'signedBy',
  'signature',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

/**
 * Deterministic canonical JSON serialization:
 * - object keys sorted lexicographically by UTF-16 code unit
 * - `undefined` object properties omitted
 * - no extra whitespace
 */
export function canonicalJson(value: unknown, seen = new Set<object>()): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('canonicalJson cannot serialize non-finite number');
    return JSON.stringify(value);
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value !== 'object') {
    throw new Error(`canonicalJson cannot serialize value of type ${typeof value}`);
  }
  if (seen.has(value)) throw new Error('canonicalJson cannot serialize cyclic object');
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const items = value.map(item => (item === undefined ? 'null' : canonicalJson(item, seen)));
      return `[${items.join(',')}]`;
    }
    if (!isPlainRecord(value)) {
      throw new Error('canonicalJson only supports plain objects and arrays');
    }
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v, seen)}`).join(',')}}`;
  } finally {
    seen.delete(value);
  }
}

/**
 * Compute `BLAKE3(canonical(semantics))` for a `lotus/contract-semantics/1` object
 * (or `BLAKE3("null")` when an artifact carries no `semantics` block).
 */
export function computeSemanticsHash(semantics: ContractSemanticsView | undefined): string {
  const canonical = semantics === undefined ? 'null' : canonicalJson(semantics);
  return hex(blake3(new TextEncoder().encode(canonical)));
}

/**
 * Compute `semanticsHash` for an artifact JSON object.
 */
export function computeArtifactSemanticsHash(artifact: ArtifactWithSemantics): string {
  if (!artifact || typeof artifact !== 'object' || artifact.schema !== 'lotus/contract-artifact/2') {
    throw new Error('expected a lotus/contract-artifact/2 artifact');
  }
  return computeSemanticsHash(artifact.semantics);
}

function assertHex32(value: unknown, field: string): string {
  if (typeof value !== 'string' || !HEX_32_RE.test(value)) {
    throw new Error(`${field} must be 64 lowercase hex characters`);
  }
  return value;
}

function assertHex64(value: unknown, field: string): string {
  if (typeof value !== 'string' || !HEX_64_RE.test(value)) {
    throw new Error(`${field} must be 128 lowercase hex characters`);
  }
  return value;
}

function assertKind(value: unknown): AttestationKind {
  if (value !== 'lineage' && value !== 'review' && value !== 'vectors') {
    throw new Error('attestation kind must be "lineage", "review", or "vectors"');
  }
  return value;
}

function assertBip340Pubkey(pubkeyHex: string, field = 'signedBy'): Uint8Array {
  const clean = assertHex32(pubkeyHex, field);
  try {
    schnorr.utils.lift_x(BigInt(`0x${clean}`));
  } catch {
    throw new Error(`${field} is not a valid BIP-340 x-only curve point`);
  }
  return unhex(clean, 32);
}

function normalizePrivateKey(priv: string | Uint8Array): Uint8Array {
  if (typeof priv === 'string') {
    const clean = priv.trim().toLowerCase();
    if (!HEX_32_RE.test(clean)) {
      throw new Error('privateKey must be 64 hex characters (32 bytes)');
    }
    return unhex(clean, 32);
  }
  if (!(priv instanceof Uint8Array) || priv.length !== 32) {
    throw new Error('privateKey must be a 32-byte Uint8Array or 64-char hex string');
  }
  return priv;
}

function validateAttestationBodyFields(body: Record<string, unknown>): ContractAttestationBody {
  if (body.schema !== CONTRACT_ATTESTATION_SCHEMA) {
    throw new Error(`attestation schema must be ${CONTRACT_ATTESTATION_SCHEMA}`);
  }
  const kind = assertKind(body.kind);
  const root = assertHex32(body.root, 'root');
  const semanticsHash = assertHex32(body.semanticsHash, 'semanticsHash');
  const signedBy = assertHex32(body.signedBy, 'signedBy');
  assertBip340Pubkey(signedBy, 'signedBy');

  const out: Record<string, unknown> = {
    schema: CONTRACT_ATTESTATION_SCHEMA,
    kind,
    root,
    semanticsHash,
    signedBy,
  };

  if (body.entityId !== undefined) {
    if (typeof body.entityId !== 'string' || !body.entityId.trim()) {
      throw new Error('entityId must be a non-empty string');
    }
    out.entityId = body.entityId;
  }
  if (body.previousRoot !== undefined) {
    out.previousRoot = assertHex32(body.previousRoot, 'previousRoot');
  }
  if (body.intent !== undefined) {
    if (typeof body.intent !== 'string') throw new Error('intent must be a string');
    out.intent = body.intent;
  }
  if (body.vectors !== undefined) {
    if (!isPlainRecord(body.vectors)) throw new Error('vectors must be a plain object');
    if (body.vectors.hash !== undefined) assertHex32(body.vectors.hash, 'vectors.hash');
    canonicalJson(body.vectors);
    out.vectors = body.vectors;
  }
  if (body.review !== undefined) {
    if (!isPlainRecord(body.review)) throw new Error('review must be a plain object');
    const verdict = body.review.verdict;
    if (verdict !== 'approved' && verdict !== 'rejected' && verdict !== 'comment') {
      throw new Error('review.verdict must be "approved", "rejected", or "comment"');
    }
    if (body.review.reportHash !== undefined) assertHex32(body.review.reportHash, 'review.reportHash');
    canonicalJson(body.review);
    out.review = body.review;
  }
  if (body.issuedAt !== undefined) {
    if (typeof body.issuedAt !== 'string' || !body.issuedAt.trim()) {
      throw new Error('issuedAt must be a non-empty ISO timestamp string');
    }
    out.issuedAt = body.issuedAt;
  }

  return out as unknown as ContractAttestationBody;
}

/**
 * Compute the 32-byte digest `BLAKE3("lotus/contract-attestation/1" || canonical_body)`.
 */
export function attestationDigest(body: ContractAttestationBody): Uint8Array {
  const validated = validateAttestationBodyFields(body as unknown as Record<string, unknown>);
  const canonicalBody = canonicalJson(validated);
  return blake3(concat(ATTESTATION_DOMAIN, new TextEncoder().encode(canonicalBody)));
}

/**
 * Create and BIP-340 Schnorr sign a `lotus/contract-attestation/1` envelope.
 */
export function createContractAttestation(input: CreateContractAttestationInput): ContractAttestation {
  if (!input || typeof input !== 'object') throw new Error('attestation input must be an object');
  const privBytes = normalizePrivateKey(input.privateKey);
  const pubBytes = schnorr.getPublicKey(privBytes);
  const signedBy = hex(pubBytes);

  const body = validateAttestationBodyFields({
    schema: CONTRACT_ATTESTATION_SCHEMA,
    kind: input.kind,
    ...(input.entityId !== undefined ? { entityId: input.entityId } : {}),
    root: input.root,
    semanticsHash: input.semanticsHash,
    ...(input.previousRoot !== undefined ? { previousRoot: input.previousRoot } : {}),
    ...(input.intent !== undefined ? { intent: input.intent } : {}),
    ...(input.vectors !== undefined ? { vectors: input.vectors } : {}),
    ...(input.review !== undefined ? { review: input.review } : {}),
    ...(input.issuedAt !== undefined ? { issuedAt: input.issuedAt } : {}),
    signedBy,
  });

  const digest = attestationDigest(body);
  const sig = schnorr.sign(digest, privBytes, input.auxRand);
  return {
    ...body,
    signature: hex(sig),
  };
}

/**
 * Convenience helper to create an attestation directly from a compiled artifact.
 */
export function attestContractArtifact(
  artifact: ArtifactWithSemantics,
  options: Omit<CreateContractAttestationInput, 'root' | 'semanticsHash' | 'entityId'> & {
    readonly entityId?: string;
  },
): ContractAttestation {
  const semanticsHash = computeArtifactSemanticsHash(artifact);
  const entityId = options.entityId ?? artifact.semantics?.entityId;
  const previousRoot =
    options.previousRoot ?? (options.kind === 'lineage' ? artifact.semantics?.lineage?.supersedes : undefined);
  const intent =
    options.intent ?? (options.kind === 'lineage' ? artifact.semantics?.lineage?.intent : undefined);

  return createContractAttestation({
    ...options,
    root: artifact.policy.root,
    semanticsHash,
    ...(entityId !== undefined ? { entityId } : {}),
    ...(previousRoot !== undefined ? { previousRoot } : {}),
    ...(intent !== undefined ? { intent } : {}),
  });
}

/**
 * Offline verification of a `lotus/contract-attestation/1` envelope and optional
 * binding check against a `lotus/contract-artifact/2` JSON artifact.
 */
export function verifyContractAttestation(
  attestation: unknown,
  artifact?: ArtifactWithSemantics,
): VerifyAttestationResult {
  if (!isPlainRecord(attestation)) {
    throw new Error('attestation must be a plain JSON object');
  }
  for (const key of Object.keys(attestation)) {
    if (!ALLOWED_ATTESTATION_KEYS.has(key)) {
      throw new Error(`unsupported attestation field ${JSON.stringify(key)}`);
    }
  }
  const signatureHex = assertHex64(attestation.signature, 'signature');
  const bodyRecord: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(attestation)) {
    if (k !== 'signature' && v !== undefined) bodyRecord[k] = v;
  }
  const body = validateAttestationBodyFields(bodyRecord);
  const pubBytes = assertBip340Pubkey(body.signedBy, 'signedBy');
  const sigBytes = unhex(signatureHex, 64);
  const digest = attestationDigest(body);

  if (!schnorr.verify(sigBytes, digest, pubBytes)) {
    throw new Error('attestation Schnorr signature verification failed');
  }

  let artifactMatched = false;
  if (artifact !== undefined) {
    const artSemanticsHash = computeArtifactSemanticsHash(artifact);
    if (body.root !== artifact.policy.root) {
      throw new Error(
        `attestation root mismatch: attestation has ${body.root}, artifact has ${artifact.policy.root}`,
      );
    }
    if (body.semanticsHash !== artSemanticsHash) {
      throw new Error(
        `attestation semanticsHash mismatch: attestation has ${body.semanticsHash}, artifact has ${artSemanticsHash}`,
      );
    }
    if (
      body.entityId !== undefined &&
      artifact.semantics?.entityId !== undefined &&
      body.entityId !== artifact.semantics.entityId
    ) {
      throw new Error(
        `attestation entityId mismatch: attestation has ${JSON.stringify(body.entityId)}, artifact has ${JSON.stringify(artifact.semantics.entityId)}`,
      );
    }
    artifactMatched = true;
  }

  return {
    ok: true,
    schema: CONTRACT_ATTESTATION_SCHEMA,
    kind: body.kind,
    root: body.root,
    semanticsHash: body.semanticsHash,
    signedBy: body.signedBy,
    digestHex: hex(digest),
    ...(body.entityId !== undefined ? { entityId: body.entityId } : {}),
    ...(body.previousRoot !== undefined ? { previousRoot: body.previousRoot } : {}),
    artifactMatched,
  };
}

export interface AttestationCliIo {
  readText: (path: string) => string;
  writeText: (path: string, content: string) => void;
  writeStdout: (text: string) => void;
  binName?: string;
}

function parseFlagValue(args: readonly string[], index: number, flagName: string): string {
  const value = args[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`missing value for ${flagName}`);
  }
  return value;
}

function parseJsonOrFile(raw: string, readText: (path: string) => string): Record<string, unknown> {
  const trimmed = raw.trim();
  const text = trimmed.startsWith('{') ? trimmed : readText(raw);
  const parsed = JSON.parse(text) as unknown;
  if (!isPlainRecord(parsed)) throw new Error(`expected JSON object for ${raw}`);
  return parsed;
}

export function runAttestCli(args: readonly string[], io: AttestationCliIo): void {
  const bin = io.binName ?? 'lotus-contract-compile';
  const usage = [
    `usage: ${bin} attest --kind <lineage|review|vectors> (--artifact <artifact.json> | --root <64-hex> --semantics-hash <64-hex>) (--key <64-hex> | --key-file <path>) [options]`,
    'options:',
    '  --entity-id <id>',
    '  --previous-root <64-hex>',
    '  --intent <text>',
    '  --review <json|file.json> | --verdict <approved|rejected|comment> [--reviewer <name>] [--notes <text>] [--report-hash <64-hex>] [--scope <text>] [--commit <text>]',
    '  --vectors <json|file.json> | [--vectors-hash <64-hex>] [--vectors-suite <name>] [--vectors-count <n>] [--vectors-passed <n>] [--vectors-uri <uri>]',
    '  --issued-at <iso8601>',
    '  --out <attestation.json>',
  ].join('\n');

  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    io.writeStdout(`${usage}\n`);
    return;
  }

  let artifactPath: string | undefined;
  let root: string | undefined;
  let semanticsHash: string | undefined;
  let kind: string | undefined;
  let privateKey: string | undefined;
  let entityId: string | undefined;
  let previousRoot: string | undefined;
  let intent: string | undefined;
  let reviewRaw: string | undefined;
  let verdict: string | undefined;
  let reviewer: string | undefined;
  let notes: string | undefined;
  let reportHash: string | undefined;
  let scope: string | undefined;
  let commit: string | undefined;
  let vectorsRaw: string | undefined;
  let vectorsHash: string | undefined;
  let vectorsSuite: string | undefined;
  let vectorsCount: number | undefined;
  let vectorsPassed: number | undefined;
  let vectorsUri: string | undefined;
  let issuedAt: string | undefined;
  let outPath: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    switch (arg) {
      case '--artifact': artifactPath = parseFlagValue(args, i++, arg); break;
      case '--root': root = parseFlagValue(args, i++, arg); break;
      case '--semantics-hash': semanticsHash = parseFlagValue(args, i++, arg); break;
      case '--kind': kind = parseFlagValue(args, i++, arg); break;
      case '--key':
      case '--secret-key': privateKey = parseFlagValue(args, i++, arg); break;
      case '--key-file': privateKey = io.readText(parseFlagValue(args, i++, arg)).trim(); break;
      case '--entity-id': entityId = parseFlagValue(args, i++, arg); break;
      case '--previous-root': previousRoot = parseFlagValue(args, i++, arg); break;
      case '--intent': intent = parseFlagValue(args, i++, arg); break;
      case '--review': reviewRaw = parseFlagValue(args, i++, arg); break;
      case '--verdict': verdict = parseFlagValue(args, i++, arg); break;
      case '--reviewer': reviewer = parseFlagValue(args, i++, arg); break;
      case '--notes': notes = parseFlagValue(args, i++, arg); break;
      case '--report-hash': reportHash = parseFlagValue(args, i++, arg); break;
      case '--scope': scope = parseFlagValue(args, i++, arg); break;
      case '--commit': commit = parseFlagValue(args, i++, arg); break;
      case '--vectors': vectorsRaw = parseFlagValue(args, i++, arg); break;
      case '--vectors-hash': vectorsHash = parseFlagValue(args, i++, arg); break;
      case '--vectors-suite': vectorsSuite = parseFlagValue(args, i++, arg); break;
      case '--vectors-count': vectorsCount = Number(parseFlagValue(args, i++, arg)); break;
      case '--vectors-passed': vectorsPassed = Number(parseFlagValue(args, i++, arg)); break;
      case '--vectors-uri': vectorsUri = parseFlagValue(args, i++, arg); break;
      case '--issued-at': issuedAt = parseFlagValue(args, i++, arg); break;
      case '--out': outPath = parseFlagValue(args, i++, arg); break;
      default:
        throw new Error(`unknown option ${arg}\n${usage}`);
    }
  }

  if (!kind) throw new Error(`--kind is required\n${usage}`);
  if (!privateKey) throw new Error(`--key or --key-file is required\n${usage}`);
  const parsedKind = assertKind(kind);

  let review: AttestationReview | undefined;
  if (reviewRaw !== undefined) {
    review = parseJsonOrFile(reviewRaw, io.readText) as AttestationReview;
  } else if (
    verdict !== undefined ||
    reviewer !== undefined ||
    notes !== undefined ||
    reportHash !== undefined ||
    scope !== undefined ||
    commit !== undefined
  ) {
    if (!verdict) throw new Error('--verdict is required when specifying inline review fields');
    review = {
      verdict: verdict as AttestationReview['verdict'],
      ...(reviewer !== undefined ? { reviewer } : {}),
      ...(notes !== undefined ? { notes } : {}),
      ...(reportHash !== undefined ? { reportHash } : {}),
      ...(scope !== undefined ? { scope } : {}),
      ...(commit !== undefined ? { commit } : {}),
    };
  }

  let vectors: AttestationVectors | undefined;
  if (vectorsRaw !== undefined) {
    vectors = parseJsonOrFile(vectorsRaw, io.readText) as AttestationVectors;
  } else if (
    vectorsHash !== undefined ||
    vectorsSuite !== undefined ||
    vectorsCount !== undefined ||
    vectorsPassed !== undefined ||
    vectorsUri !== undefined
  ) {
    vectors = {
      ...(vectorsHash !== undefined ? { hash: vectorsHash } : {}),
      ...(vectorsSuite !== undefined ? { suite: vectorsSuite } : {}),
      ...(vectorsCount !== undefined ? { count: vectorsCount } : {}),
      ...(vectorsPassed !== undefined ? { passed: vectorsPassed } : {}),
      ...(vectorsUri !== undefined ? { uri: vectorsUri } : {}),
    };
  }

  let attestation: ContractAttestation;
  if (artifactPath !== undefined) {
    const artifact = JSON.parse(io.readText(artifactPath)) as ArtifactWithSemantics;
    attestation = attestContractArtifact(artifact, {
      kind: parsedKind,
      privateKey,
      ...(entityId !== undefined ? { entityId } : {}),
      ...(previousRoot !== undefined ? { previousRoot } : {}),
      ...(intent !== undefined ? { intent } : {}),
      ...(review !== undefined ? { review } : {}),
      ...(vectors !== undefined ? { vectors } : {}),
      ...(issuedAt !== undefined ? { issuedAt } : {}),
    });
  } else {
    if (!root || !semanticsHash) {
      throw new Error(`either --artifact or both --root and --semantics-hash are required\n${usage}`);
    }
    attestation = createContractAttestation({
      kind: parsedKind,
      root,
      semanticsHash,
      privateKey,
      ...(entityId !== undefined ? { entityId } : {}),
      ...(previousRoot !== undefined ? { previousRoot } : {}),
      ...(intent !== undefined ? { intent } : {}),
      ...(review !== undefined ? { review } : {}),
      ...(vectors !== undefined ? { vectors } : {}),
      ...(issuedAt !== undefined ? { issuedAt } : {}),
    });
  }

  const json = `${JSON.stringify(attestation, null, 2)}\n`;
  if (outPath) {
    io.writeText(outPath, json);
    io.writeStdout(
      `Wrote ${CONTRACT_ATTESTATION_SCHEMA} (${attestation.kind}) to ${outPath} signedBy=${attestation.signedBy}\n`,
    );
  } else {
    io.writeStdout(json);
  }
}

export function runVerifyAttestationCli(
  args: readonly string[],
  io: Pick<AttestationCliIo, 'readText' | 'writeStdout' | 'binName'>,
): void {
  const bin = io.binName ?? 'lotus-contract-compile';
  const usage = `usage: ${bin} verify-attestation <attestation.json> [artifact.json] [--json]`;
  if (args.includes('--help') || args.includes('-h')) {
    io.writeStdout(`${usage}\n`);
    return;
  }
  let jsonMode = false;
  const positional: string[] = [];
  for (const arg of args) {
    if (arg === '--json') {
      jsonMode = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`unknown option ${arg}; ${usage}`);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length < 1 || positional.length > 2) {
    throw new Error(usage);
  }
  const attestation = JSON.parse(io.readText(positional[0]!)) as unknown;
  const artifact =
    positional[1] !== undefined ? (JSON.parse(io.readText(positional[1]!)) as ArtifactWithSemantics) : undefined;
  const res = verifyContractAttestation(attestation, artifact);
  if (jsonMode) {
    io.writeStdout(`${JSON.stringify(res, null, 2)}\n`);
  } else {
    io.writeStdout(
      `OK ${res.schema} kind=${res.kind} root=${res.root} semanticsHash=${res.semanticsHash} signedBy=${res.signedBy}${res.artifactMatched ? ' artifact=matched' : ''}\n`,
    );
  }
}

