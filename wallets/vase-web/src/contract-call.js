import { schnorr } from '@noble/curves/secp256k1';
import { randomBytes } from '@noble/hashes/utils';
import {
  LOTUS_MAX_INPUTS,
  LOTUS_REGTEST,
  encodeLotusTransaction,
  lotusBranchLeaf,
  lotusKeyhashProgram,
  lotusKeyhashTemplate,
  lotusSignatureMessage,
  lotusSignatureOperand,
  lotusTransactionIdentities,
} from '@givelotus/nakamoto/lotus';
import {
  assertContractArtifact,
  callSigningMessage,
  encodeCallValue,
  finalizeContractCall,
  prepareContractCall,
} from '@givelotus/compiler/call-runtime';
import { ARG_ENCODING_LENGTHS, checkArgEncoding } from '@givelotus/compiler/client';
import { feeRequirement, staticInvocationCu } from '@givelotus/compiler/fees';
import { evaluateScript } from '@givelotus/compiler/vm';
import { parseLotusTokenAsset } from '@givelotus/browser-connect/wallet';

const ZERO_32 = new Uint8Array(32);
const ZERO_SIG = new Uint8Array(64);
const DUMMY_KEYHASH_PROGRAM = lotusKeyhashProgram(ZERO_32);
const HEX_RE = /^(?:0x)?([0-9a-fA-F]*)$/;
const U32_MAX = 0xffffffff;

/**
 * Known fixed wire byte lengths for artifact signature encodings.
 * `shrincs-signature` is intentionally omitted: SHRINCS signing is not
 * supported in Vase and always fails closed.
 */
export const SIGNATURE_SCHEME_LENGTHS = Object.freeze({
  'bip340-signature': ARG_ENCODING_LENGTHS['bip340-signature'],
  'secp256k1-ecdsa-signature': ARG_ENCODING_LENGTHS['secp256k1-ecdsa-signature'],
  'p256-signature': ARG_ENCODING_LENGTHS['p256-signature'],
  'ed25519-signature': ARG_ENCODING_LENGTHS['ed25519-signature'],
  'ml-dsa-44-signature': ARG_ENCODING_LENGTHS['ml-dsa-44-signature'],
  'ml-dsa-65-signature': ARG_ENCODING_LENGTHS['ml-dsa-65-signature'],
  'ml-dsa-87-signature': ARG_ENCODING_LENGTHS['ml-dsa-87-signature'],
});

/**
 * Contract signature schemes that `LotusWallet` signs natively using installed
 * dependencies (`@noble/curves` + `@noble/hashes`).
 */
export const NATIVE_WALLET_SIGNATURE_SCHEMES = Object.freeze([
  'bip340-signature',
  'secp256k1-ecdsa-signature',
  'p256-signature',
  'ed25519-signature',
]);

function toHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function fromHex(value, expectedLength) {
  if (typeof value !== 'string') {
    throw new Error('Expected hex string.');
  }
  const m = HEX_RE.exec(value.trim());
  if (!m || m[1].length % 2 !== 0) {
    throw new Error('Invalid hex string.');
  }
  const body = m[1];
  if (expectedLength !== undefined && body.length !== expectedLength * 2) {
    throw new Error(`Expected ${expectedLength}-byte hex string.`);
  }
  const out = new Uint8Array(body.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(body.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function parseSighashMode(param) {
  if (param?.signs === undefined) return 0;
  const mode = param.signs.sighash;
  if (mode !== 0 && mode !== 1 && mode !== 2) {
    throw new Error(
      `Unsupported sighash mode "${String(mode)}" for signature argument "${param.name}".`,
    );
  }
  return mode;
}

function resolveSignatureScheme(param) {
  if (param.type === 'Signature') {
    if (param.encoding !== undefined && param.encoding !== 'bip340-signature') {
      throw new Error(
        `Signature argument "${param.name}" declares incompatible encoding "${param.encoding}".`,
      );
    }
    return 'bip340-signature';
  }
  if (param.encoding === 'shrincs-signature') {
    throw new Error(
      `Unsupported signature scheme "shrincs-signature" for argument "${param.name}": SHRINCS signing is not supported by Vase.`,
    );
  }
  if (
    typeof param.encoding !== 'string' ||
    !Object.prototype.hasOwnProperty.call(SIGNATURE_SCHEME_LENGTHS, param.encoding)
  ) {
    throw new Error(
      `Unsupported signature scheme "${String(param.encoding ?? param.type)}" for argument "${param.name}".`,
    );
  }
  return param.encoding;
}

/**
 * Exact wire byte length of a wallet-filled signature placeholder for `param`:
 * - Native `CHECKSIG` / `CHECKMULTISIG` (`param.type === 'Signature'`): 64 bytes
 *   for mode 00 (`FULL`), 65 bytes (`sig || mode`) for modes 01 / 02.
 * - `CHECKDATASIG` / `CHECKDATAMULTISIG` (`Bytes(N)` with `encoding`): exact
 *   raw scheme length (64 B for BIP340/P-256/Ed25519/secp256k1-ecdsa;
 *   2420 / 3309 / 4627 B for ML-DSA-44/65/87), with NO trailing mode byte.
 */
export function signaturePlaceholderLength(param) {
  if (param.type === 'Signature') {
    return parseSighashMode(param) === 0 ? 64 : 65;
  }
  const scheme = resolveSignatureScheme(param);
  return SIGNATURE_SCHEME_LENGTHS[scheme];
}

/** Zero-filled placeholder bytes of the exact wire length for a wallet-filled signature slot. */
export function signaturePlaceholderBytes(param) {
  return new Uint8Array(signaturePlaceholderLength(param));
}

/** Determine the set of artifact signature schemes that `wallet` can sign natively. */
export function resolveWalletSupportedSchemes(wallet) {
  if (Array.isArray(wallet?.supportedSignatureSchemes)) {
    const out = new Set();
    for (const scheme of wallet.supportedSignatureSchemes) {
      if (
        typeof scheme === 'string' &&
        scheme !== 'shrincs-signature' &&
        Object.prototype.hasOwnProperty.call(SIGNATURE_SCHEME_LENGTHS, scheme)
      ) {
        out.add(scheme);
      }
    }
    return out;
  }
  if (typeof wallet?.signContractDigestForScheme === 'function') {
    return new Set(NATIVE_WALLET_SIGNATURE_SCHEMES);
  }
  return new Set(['bip340-signature']);
}

/** Validate and normalize `intent.reads` into `{ prevTxid, prevIndex }[]` (lowercase hex). */
export function normalizeReadInputs(rawReads) {
  if (rawReads === undefined) return [];
  if (!Array.isArray(rawReads)) {
    throw new Error('Contract call reads must be an array.');
  }
  return rawReads.map((entry, idx) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Invalid read input at reads[${idx}].`);
    }
    const prevTxid = toHex(fromHex(entry.prevTxid, 32));
    const prevIndex = entry.prevIndex;
    if (
      typeof prevIndex !== 'number' ||
      !Number.isSafeInteger(prevIndex) ||
      prevIndex < 0 ||
      prevIndex > U32_MAX
    ) {
      throw new Error(`Invalid prevIndex at reads[${idx}]: expected a 32-bit unsigned integer.`);
    }
    return { prevTxid, prevIndex };
  });
}

function assertUniqueOutpoints(spendInputs, reads) {
  const seen = new Set();
  for (let i = 0; i < spendInputs.length; i++) {
    const inp = spendInputs[i];
    const key = `${inp.prevTxid.toLowerCase()}:${inp.prevIndex}`;
    if (seen.has(key)) {
      throw new Error(`Duplicate input outpoint ${key}.`);
    }
    seen.add(key);
  }
  for (let i = 0; i < reads.length; i++) {
    const read = reads[i];
    const key = `${read.prevTxid.toLowerCase()}:${read.prevIndex}`;
    if (seen.has(key)) {
      throw new Error(
        `Duplicate input outpoint ${key} in reads[${i}] (outpoints must be unique across inputs and reads).`,
      );
    }
    seen.add(key);
  }
  return seen;
}

function makeProbeWalletOutpoints(count, usedOutpoints) {
  const outpoints = [];
  const txid = new Uint8Array(32);
  txid[0] = 0xfe;
  txid[31] = 0xfe;
  const txidHex = toHex(txid);
  let idx = 0;
  while (outpoints.length < count) {
    if (!usedOutpoints.has(`${txidHex}:${idx}`)) {
      outpoints.push({ prevTxid: txid, prevIndex: idx });
    }
    idx += 1;
  }
  return outpoints;
}

function toVmOutput(o) {
  const flags = (o.tokenId ? 1 : 0) | (o.burn ? 2 : 0) | (o.stateRoot ? 4 : 0);
  return {
    flags,
    value: o.value,
    ...(o.tokenId ? { tokenId: fromHex(o.tokenId, 32) } : {}),
    ...(o.stateRoot ? { stateRoot: fromHex(o.stateRoot, 32) } : {}),
    branches: o.branches.map((b) => fromHex(b, 32)),
    paths: o.paths.map((p) => [...p]),
  };
}

/**
 * Evaluate a compiled Edition "2026.3"+ `walletCheck` script (`wallet invariant`,
 * `wallet in`, `wallet out`) using the canonical `@givelotus/compiler/vm` P03 VM.
 * Maps optional `txContext.reads` and `txContext.readCoins` (or inline `read.coin`)
 * so `TXREADCOUNT` and `READCOIN` work during wallet-check evaluation.
 * Throws on any script failure or VM error (fail-closed).
 */
export function evaluateP03WalletCheck(scriptHex, initialStack, txContext) {
  const vmInputs = txContext.inputs.map((inp) => ({
    flags: 1,
    coin: toVmOutput(inp.coin),
  }));
  const vmOutputs = txContext.outputs.map(toVmOutput);
  const hasReads = Array.isArray(txContext.reads) && txContext.reads.length > 0;
  const vmReads = hasReads
    ? txContext.reads.map((read) => ({
        prevTxid: fromHex(read.prevTxid, 32),
        prevIndex: read.prevIndex,
      }))
    : undefined;
  const inlineReadCoins =
    hasReads && txContext.reads.every((read) => read && read.coin)
      ? txContext.reads.map((read) => toVmOutput(read.coin))
      : undefined;
  const vmReadCoins =
    hasReads &&
    Array.isArray(txContext.readCoins) &&
    txContext.readCoins.length === txContext.reads.length
      ? txContext.readCoins.map(toVmOutput)
      : inlineReadCoins;

  const vmTx = {
    lock: txContext.lock ?? 0n,
    inputs: txContext.inputs.map((inp) => ({
      prevTxid: fromHex(inp.prevTxid, 32),
      prevIndex: inp.prevIndex,
      sequence: inp.sequence ?? U32_MAX,
      flags: 1,
    })),
    ...(vmReads ? { reads: vmReads } : {}),
    outputs: vmOutputs,
  };
  const invocation = {
    inputs: vmInputs,
    outputs: vmOutputs,
    ...(vmReadCoins ? { reads: vmReadCoins } : {}),
    invocationKind: 'spend',
    inputIndex: txContext.inputIndex ?? 0,
    branchRoot: fromHex(txContext.branchRoot, 32),
    selectedPathIndex: txContext.selectedPathIndex ?? 0,
    selectedBranchIndex: txContext.selectedBranchIndex ?? 0,
    transaction: vmTx,
    chainId: fromHex(txContext.chainId, 32),
    txid: fromHex(txContext.txid, 32),
  };
  evaluateScript(fromHex(scriptHex), initialStack, { invocation });
  return true;
}

/**
 * Coerce and validate method arguments against the artifact ABI.
 * - Allows `null` (wallet-filled signature slot) when `param.type === 'Signature'`
 *   OR when `param.signs !== undefined` and `param.encoding` is a supported signature scheme.
 * - Fails closed on `shrincs-signature`, unknown encodings, or schemes unsupported by the wallet.
 * - Validates non-null pre-signed bytes against `param.encoding` via `checkArgEncoding`.
 */
export function coerceCallArgs(methodSpec, rawArgs = {}, options = {}) {
  const supportedSchemes =
    options.supportedSchemes !== undefined
      ? options.supportedSchemes instanceof Set
        ? options.supportedSchemes
        : new Set(options.supportedSchemes)
      : undefined;
  const result = {};
  for (const param of methodSpec.args) {
    const val = rawArgs[param.name];
    if (param.type === 'Signature') {
      resolveSignatureScheme(param);
      parseSighashMode(param);
      if (val !== undefined && val !== null) {
        throw new Error(`Signature argument "${param.name}" must be null (wallet-filled).`);
      }
      result[param.name] = null;
      continue;
    }
    if (val === null) {
      if (param.signs === undefined) {
        throw new Error(
          `Argument "${param.name}" (${param.encoding ?? param.type}) cannot be null: the artifact does not declare what it signs.`,
        );
      }
      parseSighashMode(param);
      const scheme = resolveSignatureScheme(param);
      if (supportedSchemes && !supportedSchemes.has(scheme)) {
        throw new Error(
          `Unsupported signature scheme "${scheme}" for argument "${param.name}": this wallet cannot sign "${scheme}" natively.`,
        );
      }
      result[param.name] = null;
      continue;
    }
    if (val === undefined) {
      throw new Error(`Missing required contract argument "${param.name}" (${param.type}).`);
    }
    if (param.type === 'Int' || param.type === 'Amount') {
      if (typeof val === 'bigint') result[param.name] = val;
      else if (typeof val === 'number' && Number.isSafeInteger(val)) result[param.name] = BigInt(val);
      else if (typeof val === 'string' && /^-?\d+$/.test(val.trim())) result[param.name] = BigInt(val.trim());
      else throw new Error(`Argument "${param.name}" must be an integer (${param.type}).`);
      continue;
    }
    if (param.type === 'Bool') {
      if (typeof val !== 'boolean') throw new Error(`Argument "${param.name}" must be a boolean.`);
      result[param.name] = val;
      continue;
    }
    let rawBytes;
    if (val instanceof Uint8Array) {
      rawBytes = Uint8Array.from(val);
    } else if (typeof val === 'string') {
      rawBytes = fromHex(val);
    } else {
      throw new Error(`Argument "${param.name}" (${param.type}) must be a Uint8Array or hex string.`);
    }
    if (param.encoding !== undefined) {
      checkArgEncoding(param.encoding, rawBytes, `Argument "${param.name}"`);
    }
    result[param.name] = rawBytes;
  }
  return result;
}

function resolveOutputSpec(out, wallet, caip2) {
  const tokenId = out.asset ? parseLotusTokenAsset(out.asset, caip2).tokenId : undefined;
  let branches;
  if (out.branches && out.branches.length > 0) {
    branches = out.branches.map((b) => b.toLowerCase());
  } else if (out.recipient) {
    if (typeof wallet.resolveRecipientRoot !== 'function') {
      throw new Error('Wallet cannot resolve recipient addresses for contract outputs.');
    }
    branches = [wallet.resolveRecipientRoot(out.recipient)];
  } else {
    throw new Error('Contract output must include branches or recipient.');
  }
  const paths = out.paths
    ? out.paths.map((p) => [...p])
    : out.burn
      ? []
      : [[0]];
  return {
    value: out.value,
    branches,
    paths,
    ...(tokenId ? { tokenId } : {}),
    ...(out.stateRoot ? { stateRoot: out.stateRoot.toLowerCase() } : {}),
    ...(out.burn ? { burn: true } : {}),
  };
}

function extractProvenance(artifact, methodName) {
  const semantics = artifact?.semantics;
  if (!semantics || typeof semantics !== 'object') return undefined;
  const methodSem = semantics.methods?.[methodName];
  const assumptions = Array.isArray(semantics.assumptions)
    ? semantics.assumptions.map((a) => ({
        key: String(a.key ?? ''),
        value: String(a.value ?? ''),
        ...(a.note ? { note: String(a.note) } : {}),
      }))
    : [];
  const intent = semantics.lineage?.intent ? String(semantics.lineage.intent) : undefined;
  const notice = semantics.notice ? String(semantics.notice) : undefined;
  const methodNotice = methodSem?.notice ? String(methodSem.notice) : undefined;
  if (!notice && !methodNotice && !intent && assumptions.length === 0) return undefined;
  return {
    ...(notice ? { notice } : {}),
    ...(methodNotice ? { methodNotice } : {}),
    ...(intent ? { intent } : {}),
    assumptions,
  };
}

function extractWalletChecks(artifact, methodName) {
  const checks = [];
  if (artifact?.semantics) {
    for (const inv of artifact.semantics.invariants ?? []) {
      if (inv.enforcement === 'wallet' && inv.scriptHex) {
        checks.push({ id: inv.id, kind: 'invariant', scriptHex: inv.scriptHex });
      }
    }
    const ms = artifact.semantics.methods?.[methodName];
    if (ms) {
      for (const cl of ms.in ?? []) {
        if (cl.enforcement === 'wallet' && cl.scriptHex) {
          checks.push({ id: cl.id, kind: 'in', scriptHex: cl.scriptHex });
        }
      }
      for (const cl of ms.out ?? []) {
        if (cl.enforcement === 'wallet' && cl.scriptHex) {
          checks.push({ id: cl.id, kind: 'out', scriptHex: cl.scriptHex });
        }
      }
    }
  }
  return checks;
}

function decodeLotusLock(lockBigInt = 0n) {
  const lock = typeof lockBigInt === 'bigint' ? lockBigInt : BigInt(lockBigInt);
  if (lock < 0n || lock > (1n << 64n) - 1n) {
    throw new Error('Invalid P01 lock encoding.');
  }
  const kind = Number(lock & 255n);
  const value = lock >> 8n;
  if (kind > 2 || (kind === 0 && value !== 0n)) {
    throw new Error('Invalid P01 lock encoding.');
  }
  return { kind, value };
}

function toLotusOutput(o) {
  return {
    value: o.value,
    ...(o.tokenId ? { tokenId: fromHex(o.tokenId, 32) } : {}),
    ...(o.burn ? { burn: true } : {}),
    ...(o.stateRoot ? { stateRoot: fromHex(o.stateRoot, 32) } : {}),
    branches: o.branches.map((b) => fromHex(b, 32)),
    paths: o.paths.map((p) => [...p]),
  };
}

function findMatchingWalletBindingPubKey(artifact, wallet, scheme = 'bip340-signature') {
  if (!Array.isArray(artifact?.bindings)) return undefined;
  let primaryHex;
  if (scheme === 'bip340-signature') {
    if (typeof wallet?.primaryPublicKeyHex !== 'string') return undefined;
    primaryHex = wallet.primaryPublicKeyHex.toLowerCase();
  } else if (typeof wallet?.publicKeyForScheme === 'function') {
    try {
      primaryHex = wallet.publicKeyForScheme(scheme, 0).toLowerCase();
    } catch {
      return undefined;
    }
  } else {
    return undefined;
  }
  for (const b of artifact.bindings) {
    if (typeof b?.value !== 'string') continue;
    if (scheme === 'bip340-signature' && b.type !== 'PublicKey' && b.type !== 'Bytes(32)') continue;
    if (b.value.toLowerCase() === primaryHex) {
      return primaryHex;
    }
  }
  return undefined;
}

function lookupBindingHex(artifact, keyName, paramName) {
  const binding = Array.isArray(artifact?.bindings)
    ? artifact.bindings.find((b) => b?.name === keyName)
    : undefined;
  if (!binding || typeof binding.value !== 'string') {
    throw new Error(
      `Contract binding "${keyName}" referenced by signature argument "${paramName}" was not found.`,
    );
  }
  return binding.value.toLowerCase();
}

function resolveTargetPublicKeyForParam(artifact, param, coercedArgs, wallet, scheme) {
  const signs = param.signs;
  if (signs?.key !== undefined) {
    return lookupBindingHex(artifact, signs.key, param.name);
  }
  if (
    Array.isArray(signs?.keys) &&
    typeof signs.bitfield === 'string' &&
    Number.isInteger(signs.index)
  ) {
    const bitfield = coercedArgs[signs.bitfield];
    const n = signs.keys.length;
    const expectedWidth = Math.ceil(n / 8);
    if (!(bitfield instanceof Uint8Array) || bitfield.length !== expectedWidth) {
      throw new Error(
        `Multisig bitfield argument "${signs.bitfield}" must be ${expectedWidth} byte(s) for ${n} key(s).`,
      );
    }
    const selected = [];
    for (let i = 0; i < expectedWidth * 8; i++) {
      const bit = (bitfield[Math.floor(i / 8)] >> (i % 8)) & 1;
      if (bit) {
        if (i >= n) {
          throw new Error(
            `Multisig bitfield argument "${signs.bitfield}" sets out-of-range key bit ${i}.`,
          );
        }
        selected.push(i);
      }
    }
    const keyIdx = selected[signs.index];
    if (keyIdx === undefined) {
      throw new Error(
        `Multisig bitfield "${signs.bitfield}" does not select a key for "${param.name}" at signature index ${signs.index}.`,
      );
    }
    return lookupBindingHex(artifact, signs.keys[keyIdx], param.name);
  }
  return findMatchingWalletBindingPubKey(artifact, wallet, scheme);
}

function matchesOriginSigner(artifact, methodSpec, coercedArgs, originSigner) {
  if (!originSigner || typeof originSigner.pubkey !== 'string' || typeof originSigner.sign !== 'function') {
    return false;
  }
  const target = originSigner.pubkey.toLowerCase();
  if (Array.isArray(artifact?.bindings)) {
    for (const b of artifact.bindings) {
      if (
        (b?.type === 'PublicKey' || b?.type === 'Bytes(32)' || b?.type === 'Bytes32') &&
        typeof b.value === 'string' &&
        b.value.toLowerCase() === target
      ) {
        return true;
      }
    }
  }
  for (const param of methodSpec?.args ?? []) {
    if (param.type !== 'PublicKey' && param.type !== 'Bytes(32)' && param.type !== 'Bytes32') continue;
    const val = coercedArgs?.[param.name];
    const hex = val instanceof Uint8Array ? toHex(val) : typeof val === 'string' ? val.toLowerCase() : '';
    if (hex === target) return true;
  }
  return false;
}

export function signWalletFilledArg({
  artifact,
  methodSpec,
  param,
  coercedArgs,
  digestBytes,
  wallet,
  originSigner,
}) {
  const scheme = resolveSignatureScheme(param);
  const mode = parseSighashMode(param);
  const targetPubKey = resolveTargetPublicKeyForParam(artifact, param, coercedArgs, wallet, scheme);
  const digestHex = toHex(digestBytes);

  let rawSig;
  const hasValidOriginSigner =
    scheme === 'bip340-signature' &&
    originSigner &&
    typeof originSigner.pubkey === 'string' &&
    typeof originSigner.sign === 'function';
  const canUseOriginSigner =
    hasValidOriginSigner &&
    (targetPubKey !== undefined
      ? targetPubKey === originSigner.pubkey.toLowerCase()
      : matchesOriginSigner(artifact, methodSpec, coercedArgs, originSigner) || targetPubKey === undefined);

  if (canUseOriginSigner) {
    rawSig = originSigner.sign(digestBytes);
  } else if (typeof wallet.signContractDigestForScheme === 'function') {
    rawSig = wallet.signContractDigestForScheme(scheme, digestHex, targetPubKey);
  } else if (scheme === 'bip340-signature' && typeof wallet.signContractDigest === 'function') {
    rawSig = wallet.signContractDigest(digestHex, targetPubKey);
  } else {
    throw new Error(
      `Unsupported signature scheme "${scheme}" for argument "${param.name}": active wallet cannot sign this scheme.`,
    );
  }

  const expectedRawLen = SIGNATURE_SCHEME_LENGTHS[scheme];
  if (!(rawSig instanceof Uint8Array) || rawSig.length !== expectedRawLen) {
    throw new Error(
      `Wallet produced invalid ${scheme} signature length (${rawSig?.length ?? 0} !== ${expectedRawLen}) for "${param.name}".`,
    );
  }

  // Wire semantics (docs/lotus/scripts.md):
  // - Native CHECKSIG / CHECKMULTISIG (`param.type === 'Signature'`): 64 bytes for mode 00,
  //   65 bytes (`sig || mode`) for modes 01 / 02.
  // - CHECKDATASIG / CHECKDATAMULTISIG (`Bytes(N)` with `encoding`): raw scheme signature
  //   over the 32-byte sighash message directly, NEVER with a trailing mode suffix byte.
  if (param.type === 'Signature') {
    return lotusSignatureOperand(rawSig, mode);
  }
  return Uint8Array.from(rawSig);
}

async function resolveReadCoinsForWalletChecks(normalizedReads, wallet) {
  if (normalizedReads.length === 0 || typeof wallet?.resolveReadCoin !== 'function') {
    return undefined;
  }
  const resolved = await Promise.all(
    normalizedReads.map((read) => wallet.resolveReadCoin(read.prevTxid, read.prevIndex)),
  );
  return resolved.every((coin) => coin !== undefined) ? resolved : undefined;
}

function resolveMintInputs(rawMintInputs, supportedSchemes) {
  if (rawMintInputs === undefined || rawMintInputs.length === 0) return [];
  if (!Array.isArray(rawMintInputs)) {
    throw new Error('Contract call mintInputs must be an array.');
  }
  return rawMintInputs.map((entry, idx) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Invalid mint input at mintInputs[${idx}].`);
    }
    assertContractArtifact(entry.artifact);
    if (entry.artifact.kind !== 'token') {
      throw new Error(
        `mintInputs[${idx}] artifact "${entry.artifact.contract}" must have kind "token" (got "${String(entry.artifact.kind)}").`,
      );
    }
    const methodSpec = entry.artifact.methods.find((m) => m.name === entry.method);
    if (!methodSpec) {
      throw new Error(
        `Token artifact "${entry.artifact.contract}" has no mint method "${entry.method}".`,
      );
    }
    const coercedArgs = coerceCallArgs(methodSpec, entry.args ?? {}, { supportedSchemes });
    const argStack = methodSpec.args.map((param) =>
      coercedArgs[param.name] === null
        ? signaturePlaceholderBytes(param)
        : encodeCallValue(param.type, coercedArgs[param.name], entry.artifact.types),
    );
    // Consensus pushes the 16-byte minted amount on top of the witness arguments stack.
    const argInitialSizes = [...argStack.map((b) => b.length), 16];
    const unsignedArgs = methodSpec.args.map((param) =>
      coercedArgs[param.name] === null
        ? new Uint8Array(0)
        : encodeCallValue(param.type, coercedArgs[param.name], entry.artifact.types),
    );
    return {
      artifact: entry.artifact,
      methodName: entry.method,
      methodSpec,
      tokenId: entry.artifact.policy.root.toLowerCase(),
      coercedArgs,
      argStack,
      argInitialSizes,
      unsignedArgs,
      scriptBytes: fromHex(methodSpec.scriptHex),
      proofBytes: methodSpec.proof.map((p) => fromHex(p, 32)),
    };
  });
}

function resolveContractSpendInput({
  input,
  index,
  wallet,
  caip2,
  topLevelArtifact,
  topLevelMethodName,
  topLevelMethodSpec,
  topLevelCoercedArgs,
  supportedSchemes,
}) {
  if (!input.coin) {
    throw new Error(`contractInputs[${index}].coin must be provided to verify the spent covenant UTXO.`);
  }
  const prevTxid = toHex(fromHex(input.prevTxid, 32));
  const sequence = input.sequence ?? U32_MAX;
  if (sequence !== U32_MAX && (sequence & ~0x40ffff) !== 0) {
    throw new Error(`Invalid P01 sequence bits on contractInputs[${index}].`);
  }
  const coin = resolveOutputSpec(input.coin, wallet, caip2);
  if (coin.burn) {
    throw new Error(`Burn output cannot be spent at contractInputs[${index}].`);
  }

  let path;
  let witnesses;
  if (input.spend) {
    path = input.spend.path;
    if (!Array.isArray(path) || path.length === 0) {
      throw new Error(`contractInputs[${index}].spend.path must be a non-empty array.`);
    }
    if (!Array.isArray(input.spend.witnesses) || input.spend.witnesses.length !== path.length) {
      throw new Error(
        `contractInputs[${index}].spend.witnesses length must match spend.path length.`,
      );
    }
    witnesses = input.spend.witnesses.map((w, wIdx) => {
      assertContractArtifact(w.artifact);
      const wRoot = w.artifact.policy.root.toLowerCase();
      const branchIdx = path[wIdx];
      if (coin.branches[branchIdx] !== wRoot) {
        throw new Error(
          `contractInputs[${index}].spend.witnesses[${wIdx}] policy root does not match coin.branches[${branchIdx}].`,
        );
      }
      const wMethodSpec = w.artifact.methods.find((m) => m.name === w.method);
      if (!wMethodSpec) {
        throw new Error(`Contract "${w.artifact.contract}" has no method "${w.method}".`);
      }
      const wCoercedArgs = coerceCallArgs(wMethodSpec, w.args ?? {}, { supportedSchemes });
      const argStack = wMethodSpec.args.map((param) =>
        wCoercedArgs[param.name] === null
          ? signaturePlaceholderBytes(param)
          : encodeCallValue(param.type, wCoercedArgs[param.name], w.artifact.types),
      );
      const unsignedArgs = wMethodSpec.args.map((param) =>
        wCoercedArgs[param.name] === null
          ? new Uint8Array(0)
          : encodeCallValue(param.type, wCoercedArgs[param.name], w.artifact.types),
      );
      return {
        artifact: w.artifact,
        methodName: w.method,
        methodSpec: wMethodSpec,
        branchRoot: wRoot,
        branchIndex: branchIdx,
        coercedArgs: wCoercedArgs,
        argStack,
        argInitialSizes: argStack.map((b) => b.length),
        unsignedArgs,
        scriptBytes: fromHex(wMethodSpec.scriptHex),
        proofBytes: wMethodSpec.proof.map((p) => fromHex(p, 32)),
      };
    });
  } else {
    const topRoot = topLevelArtifact.policy.root.toLowerCase();
    const branchIdx = coin.branches.indexOf(topRoot);
    if (branchIdx < 0) {
      throw new Error(
        `Resolved coin policy mismatch on contractInputs[${index}]: contract root not in coin branches.`,
      );
    }
    path = [branchIdx];
    const argStack = topLevelMethodSpec.args.map((param) =>
      topLevelCoercedArgs[param.name] === null
        ? signaturePlaceholderBytes(param)
        : encodeCallValue(param.type, topLevelCoercedArgs[param.name], topLevelArtifact.types),
    );
    const unsignedArgs = topLevelMethodSpec.args.map((param) =>
      topLevelCoercedArgs[param.name] === null
        ? new Uint8Array(0)
        : encodeCallValue(param.type, topLevelCoercedArgs[param.name], topLevelArtifact.types),
    );
    witnesses = [
      {
        artifact: topLevelArtifact,
        methodName: topLevelMethodName,
        methodSpec: topLevelMethodSpec,
        branchRoot: topRoot,
        branchIndex: branchIdx,
        coercedArgs: topLevelCoercedArgs,
        argStack,
        argInitialSizes: argStack.map((b) => b.length),
        unsignedArgs,
        scriptBytes: fromHex(topLevelMethodSpec.scriptHex),
        proofBytes: topLevelMethodSpec.proof.map((p) => fromHex(p, 32)),
      },
    ];
  }

  const pathIndex = coin.paths.findIndex(
    (p) => p.length === path.length && p.every((v, idx) => v === path[idx]),
  );
  if (pathIndex < 0) {
    throw new Error(
      `Resolved coin policy mismatch on contractInputs[${index}]: spend path [${path.join(',')}] not in coin.paths.`,
    );
  }

  return {
    prevTxid,
    prevIndex: input.prevIndex,
    sequence,
    coin,
    path,
    pathIndex,
    witnesses,
  };
}

/**
 * Prepare and locally verify a `kind: 'contractCall'` intent:
 * 1. Authenticates the compiled `lotus/contract-artifact/2` artifact via `@givelotus/compiler/call-runtime`.
 * 2. Runs `prepareContractCall()` (for single-input covenant spends), co-funded multi-input
 *    construction (including multi-contract spends and `kind: 'mint'` inputs), or
 *    `wallet.planOutputs()` (for simple funding calls), carrying any read-only inputs
 *    (`intent.reads`) and scheme-sized signature placeholders.
 * 3. Evaluates every compiled `walletCheck` (`wallet invariant`, `wallet in`, `wallet out`)
 *    locally in the P03 VM evaluator (with `TXREADCOUNT` / `READCOIN` context), failing closed
 *    if any check fails.
 * 4. Computes exact XPI/token deltas, fee, max fee, read count, and provenance metadata for
 *    `CheckoutApproval.vue`.
 */
export async function prepareVerifiedContractCall({ intent, caip2, wallet, originSigner }) {
  const { artifact, method: methodName } = intent;

  // Always authenticate the artifact against its embedded source & policy root.
  assertContractArtifact(artifact);

  const methodSpec = artifact.methods.find((m) => m.name === methodName);
  if (!methodSpec) {
    throw new Error(`Contract "${artifact.contract}" has no method "${methodName}".`);
  }

  const contractRoot = artifact.policy.root.toLowerCase();
  const provenance = extractProvenance(artifact, methodName);
  const ownsRoot = (root) =>
    typeof wallet.ownsBranchRoot === 'function' ? wallet.ownsBranchRoot(root) : false;

  const contractInputs = intent.contractInputs ?? [];
  const normalizedReads = normalizeReadInputs(intent.reads);
  const normalizedRequiredWalletOutpoints = normalizeReadInputs(intent.requiredWalletOutpoints).map(
    (r) => ({ txid: r.prevTxid, outIdx: r.prevIndex }),
  );
  const supportedSchemes = resolveWalletSupportedSchemes(wallet);
  const resolvedMintInputs = resolveMintInputs(intent.mintInputs, supportedSchemes);

  // Path A: Deploy / fund contract call (no existing covenant UTXO spent; funded from wallet UTXOs)
  if (contractInputs.length === 0) {
    if (normalizedReads.length > 0 && resolvedMintInputs.length === 0) {
      throw new Error('Read-only inputs require spending a contract input or minting a token.');
    }
    const resolvedOutputs = (intent.outputs ?? []).map((o) => resolveOutputSpec(o, wallet, caip2));
    if (resolvedOutputs.length === 0) {
      throw new Error('Contract call without contractInputs must specify at least one output to fund.');
    }

    const needsCoFundedFundPath =
      resolvedMintInputs.length > 0 ||
      normalizedRequiredWalletOutpoints.length > 0 ||
      resolvedOutputs.some((o) => Boolean(o.stateRoot) || o.branches.length > 1 || o.paths.length > 1);

    if (needsCoFundedFundPath) {
      if (
        typeof wallet.planCoFundedInputs !== 'function' ||
        typeof wallet.signAndBroadcastCoFundedTransaction !== 'function'
      ) {
        throw new Error('Active wallet does not support co-funded mint or stateful fund calls.');
      }
      const chainId = wallet.chainId;
      if (typeof chainId !== 'string' || !/^[0-9a-f]{64}$/.test(chainId)) {
        throw new Error('Active wallet is missing a valid 32-byte Lotus chainId.');
      }
      const maxWalletInputs =
        LOTUS_MAX_INPUTS - resolvedMintInputs.length - normalizedReads.length;
      if (maxWalletInputs <= 0) {
        throw new Error(
          `Mint inputs (${resolvedMintInputs.length}) plus read inputs (${normalizedReads.length}) leaves no room for wallet funding inputs under C06 cap of ${LOTUS_MAX_INPUTS}.`,
        );
      }
      const lotusReads = normalizedReads.map((r) => ({
        txid: fromHex(r.prevTxid, 32),
        index: r.prevIndex,
      }));
      const lotusLock = decodeLotusLock(intent.lock ?? 0n);
      const tokenOutputCount = resolvedOutputs.filter((o) => Boolean(o.tokenId)).length;
      const totalOutNative = resolvedOutputs
        .filter((o) => !o.tokenId)
        .reduce((sum, o) => sum + o.value, 0n);
      const readOutpoints = assertUniqueOutpoints([], normalizedReads);

      const feeForShape = (walletInputCount, hasChange, rate) => {
        const numInputs = walletInputCount + resolvedMintInputs.length;
        if (numInputs + normalizedReads.length > LOTUS_MAX_INPUTS) {
          throw new Error(
            `Total inputs (${numInputs}) plus read inputs (${normalizedReads.length}) exceeds the C06 cap of ${LOTUS_MAX_INPUTS}.`,
          );
        }
        const numOutputs = resolvedOutputs.length + (hasChange ? 1 : 0);
        const probeOutputs = [
          ...resolvedOutputs.map(toLotusOutput),
          ...(hasChange ? [{ value: 0n, branches: [ZERO_32], paths: [[0]] }] : []),
        ];
        const probeWalletOutpoints = makeProbeWalletOutpoints(walletInputCount, readOutpoints);
        const probeInputs = [
          ...probeWalletOutpoints.map((op) => ({
            kind: 'spend',
            prevTxid: op.prevTxid,
            prevIndex: op.prevIndex,
            sequence: U32_MAX,
            pathIndex: 0,
            witnesses: [
              {
                script: DUMMY_KEYHASH_PROGRAM,
                siblings: [],
                arguments: [ZERO_SIG, ZERO_32],
              },
            ],
          })),
          ...resolvedMintInputs.map((m) => ({
            kind: 'mint',
            tokenId: fromHex(m.tokenId, 32),
            witness: {
              script: m.scriptBytes,
              siblings: m.proofBytes,
              arguments: m.argStack,
            },
          })),
        ];
        const wireBytes = encodeLotusTransaction(LOTUS_REGTEST, {
          lock: lotusLock,
          inputs: probeInputs,
          ...(lotusReads.length > 0 ? { reads: lotusReads } : {}),
          outputs: probeOutputs,
        }).length;
        const walletCu = staticInvocationCu(
          DUMMY_KEYHASH_PROGRAM,
          [64, 32],
          numInputs,
          numOutputs,
        );
        return feeRequirement(
          {
            wireBytes,
            inputs: [
              ...Array.from({ length: walletInputCount }, () => ({
                kind: 'spend',
                scriptCosts: [walletCu],
              })),
              ...resolvedMintInputs.map((m) => ({
                kind: 'mint',
                scriptCosts: [
                  staticInvocationCu(m.scriptBytes, m.argInitialSizes, numInputs, numOutputs),
                ],
              })),
            ],
            outputs: probeOutputs.map((o) => ({ burn: Boolean(o.burn) })),
          },
          tokenOutputCount,
          { parameters: rate },
        ).requiredFeeAtoms;
      };

      const coFundPlan = await wallet.planCoFundedInputs({
        deficitAtoms: totalOutNative,
        feeForShape,
        maxInputs: maxWalletInputs,
        excludedOutpoints: readOutpoints,
        ...(normalizedRequiredWalletOutpoints.length > 0
          ? { requiredOutpoints: normalizedRequiredWalletOutpoints }
          : {}),
      });
      const { selectedCoins, walletInTotal, changeRoot, changeAtoms, feeAtoms } = coFundPlan;
      assertUniqueOutpoints(
        selectedCoins.map((c) => ({ prevTxid: c.txid, prevIndex: c.outIdx })),
        normalizedReads,
      );
      const maxFeeAtoms = intent.maxFeeAtoms ?? feeAtoms;
      if (intent.maxFeeAtoms !== undefined && feeAtoms > intent.maxFeeAtoms) {
        throw new Error(
          `Contract call fee (${feeAtoms} atoms) exceeds maxFeeAtoms (${intent.maxFeeAtoms} atoms).`,
        );
      }

      const allResolvedOutputs =
        changeAtoms > 0n
          ? [...resolvedOutputs, { value: changeAtoms, branches: [changeRoot], paths: [[0]] }]
          : resolvedOutputs;
      const txOutputs = allResolvedOutputs.map(toLotusOutput);

      let walletReceiveNative = changeAtoms;
      let contractContinuationAtoms = 0n;
      const tokenDeltaMap = new Map();
      for (const o of resolvedOutputs) {
        const toWallet = !o.burn && o.branches.length === 1 && ownsRoot(o.branches[0]);
        const toContract = !o.burn && o.branches.includes(contractRoot);
        if (o.tokenId) {
          if (toWallet) {
            tokenDeltaMap.set(o.tokenId, (tokenDeltaMap.get(o.tokenId) ?? 0n) + o.value);
          }
        } else {
          if (toWallet) walletReceiveNative += o.value;
          if (toContract) contractContinuationAtoms += o.value;
        }
      }
      const xpiDeltaAtoms = walletReceiveNative - walletInTotal;
      const tokenDeltas = [...tokenDeltaMap.entries()]
        .filter(([, delta]) => delta !== 0n)
        .map(([tokenId, deltaAtoms]) => ({ tokenId, deltaAtoms }));

      return {
        summary: {
          contractName: artifact.contract,
          methodName,
          contractRoot,
          mode: 'fund',
          feeAtoms,
          maxFeeAtoms,
          xpiDeltaAtoms,
          contractSpendAtoms: 0n,
          contractContinuationAtoms,
          readCount: normalizedReads.length,
          tokenDeltas,
          walletChecks: { total: 0, passed: 0, checks: [] },
          ...(provenance ? { provenance } : {}),
        },
        async execute({ broadcast }) {
          const nativeOutflowAtoms = xpiDeltaAtoms < 0n ? -xpiDeltaAtoms : 0n;
          return wallet.signAndBroadcastCoFundedTransaction({
            selectedCoins,
            changeAtoms,
            nativeOutflowAtoms,
            feeAtoms,
            broadcast,
            memoLabel: `contract:${artifact.contract}.${methodName}`,
            buildAndSign(resolvedInputs, activeChain) {
              const templates = resolvedInputs.map((ri, idx) => {
                const pubKey = schnorr.getPublicKey(ri.secret);
                const template = lotusKeyhashTemplate(pubKey);
                const leafHex = toHex(lotusBranchLeaf(activeChain, template.script));
                if (leafHex !== selectedCoins[idx].root.toLowerCase()) {
                  throw new Error('Wallet funding coin key does not match its UTXO branch root.');
                }
                return { ri, template };
              });

              const resolvedCoins = [
                ...selectedCoins.map((c) => ({
                  value: c.value,
                  branches: [fromHex(c.root, 32)],
                  paths: [[0]],
                })),
                ...resolvedMintInputs.map(() => undefined),
              ];

              const signingTx = {
                lock: lotusLock,
                inputs: [
                  ...templates.map(({ ri, template }) => ({
                    kind: 'spend',
                    prevTxid: fromHex(ri.txid, 32),
                    prevIndex: ri.outIdx,
                    sequence: U32_MAX,
                    pathIndex: 0,
                    witnesses: [
                      {
                        script: template.script,
                        siblings: [],
                        arguments: [new Uint8Array(0), template.publicKey],
                      },
                    ],
                  })),
                  ...resolvedMintInputs.map((m) => ({
                    kind: 'mint',
                    tokenId: fromHex(m.tokenId, 32),
                    witness: {
                      script: m.scriptBytes,
                      siblings: m.proofBytes,
                      arguments: m.unsignedArgs,
                    },
                  })),
                ],
                ...(lotusReads.length > 0 ? { reads: lotusReads } : {}),
                outputs: txOutputs,
              };

              const signedWalletInputs = templates.map(({ ri, template }, idx) => {
                const digest = lotusSignatureMessage(activeChain, signingTx, resolvedCoins, {
                  inputIndex: idx,
                  witnessIndex: 0,
                  mode: 0,
                });
                const sig = schnorr.sign(digest, ri.secret, randomBytes(32));
                return {
                  kind: 'spend',
                  prevTxid: fromHex(ri.txid, 32),
                  prevIndex: ri.outIdx,
                  sequence: U32_MAX,
                  pathIndex: 0,
                  witnesses: [
                    {
                      script: template.script,
                      siblings: [],
                      arguments: [...template.arguments(sig)],
                    },
                  ],
                };
              });

              const signedMintInputs = resolvedMintInputs.map((m, mIdx) => {
                const inputIndex = templates.length + mIdx;
                const digestByMode = new Map();
                const digestForMode = (mode) => {
                  if (!digestByMode.has(mode)) {
                    digestByMode.set(
                      mode,
                      lotusSignatureMessage(activeChain, signingTx, resolvedCoins, {
                        inputIndex,
                        witnessIndex: 0,
                        mode,
                      }),
                    );
                  }
                  return digestByMode.get(mode);
                };
                const signedArgs = m.methodSpec.args.map((param) => {
                  if (m.coercedArgs[param.name] === null) {
                    return signWalletFilledArg({
                      artifact: m.artifact,
                      methodSpec: m.methodSpec,
                      param,
                      coercedArgs: m.coercedArgs,
                      digestBytes: digestForMode(parseSighashMode(param)),
                      wallet,
                      originSigner,
                    });
                  }
                  return encodeCallValue(param.type, m.coercedArgs[param.name], m.artifact.types);
                });
                return {
                  kind: 'mint',
                  tokenId: fromHex(m.tokenId, 32),
                  witness: {
                    script: m.scriptBytes,
                    siblings: m.proofBytes,
                    arguments: signedArgs,
                  },
                };
              });

              const finalTx = {
                lock: lotusLock,
                inputs: [...signedWalletInputs, ...signedMintInputs],
                ...(lotusReads.length > 0 ? { reads: lotusReads } : {}),
                outputs: txOutputs,
              };
              const rawTx = encodeLotusTransaction(activeChain, finalTx);
              const ids = lotusTransactionIdentities(activeChain, finalTx);
              return {
                txid: toHex(ids.txid),
                txHash: toHex(ids.txhash ?? ids.txHash),
                rawHex: toHex(rawTx),
                rawTx,
              };
            },
          });
        },
      };
    }

    const walletOutputSpecs = resolvedOutputs.map((o) =>
      o.burn
        ? { kind: 'burn', value: o.value, branches: o.branches, ...(o.tokenId ? { tokenId: o.tokenId } : {}) }
        : {
            kind: 'spendable',
            value: o.value,
            root: o.branches[0],
            ...(o.tokenId ? { tokenId: o.tokenId } : {}),
          },
    );
    const fundPlan = await wallet.planOutputs(walletOutputSpecs);
    const maxFeeAtoms = intent.maxFeeAtoms ?? fundPlan.fee;
    if (intent.maxFeeAtoms !== undefined && fundPlan.fee > intent.maxFeeAtoms) {
      throw new Error(
        `Contract call fee (${fundPlan.fee} atoms) exceeds maxFeeAtoms (${intent.maxFeeAtoms} atoms).`,
      );
    }

    let xpiOutAtoms = 0n;
    const tokenOutMap = new Map();
    for (const o of resolvedOutputs) {
      const toWallet = !o.burn && o.branches.length === 1 && ownsRoot(o.branches[0]);
      if (o.tokenId) {
        if (!toWallet) {
          tokenOutMap.set(o.tokenId, (tokenOutMap.get(o.tokenId) ?? 0n) - o.value);
        }
      } else if (!toWallet) {
        xpiOutAtoms += o.value;
      }
    }
    const xpiDeltaAtoms = -(xpiOutAtoms + fundPlan.fee);
    const tokenDeltas = [...tokenOutMap.entries()]
      .filter(([, delta]) => delta !== 0n)
      .map(([tokenId, deltaAtoms]) => ({ tokenId, deltaAtoms }));

    return {
      summary: {
        contractName: artifact.contract,
        methodName,
        contractRoot,
        mode: 'fund',
        feeAtoms: fundPlan.fee,
        maxFeeAtoms,
        xpiDeltaAtoms,
        contractSpendAtoms: 0n,
        contractContinuationAtoms: resolvedOutputs
          .filter((o) => !o.tokenId && o.branches.includes(contractRoot))
          .reduce((sum, o) => sum + o.value, 0n),
        readCount: 0,
        tokenDeltas,
        walletChecks: { total: 0, passed: 0, checks: [] },
        ...(provenance ? { provenance } : {}),
      },
      async execute({ broadcast }) {
        return wallet.sendOutputs({
          outputs: walletOutputSpecs,
          expectedFee: fundPlan.fee,
          ...(intent.maxFeeAtoms !== undefined ? { maxFee: intent.maxFeeAtoms } : {}),
          broadcast,
          memoLabel: `contract:${artifact.contract}.${methodName}`,
        });
      },
    };
  }

  // Path B: Covenant spend (single-input via prepareContractCall, or multi-contract /
  // co-funded / mint-carrying transaction via generalized Path B2).
  if (contractInputs.length + resolvedMintInputs.length + normalizedReads.length > LOTUS_MAX_INPUTS) {
    throw new Error(
      `Total inputs (${contractInputs.length + resolvedMintInputs.length}) plus read inputs (${normalizedReads.length}) exceeds the C06 cap of ${LOTUS_MAX_INPUTS}.`,
    );
  }
  const coercedArgs = coerceCallArgs(methodSpec, intent.args ?? {}, { supportedSchemes });
  const resolvedContractInputs = contractInputs.map((ci, idx) =>
    resolveContractSpendInput({
      input: ci,
      index: idx,
      wallet,
      caip2,
      topLevelArtifact: artifact,
      topLevelMethodName: methodName,
      topLevelMethodSpec: methodSpec,
      topLevelCoercedArgs: coercedArgs,
      supportedSchemes,
    }),
  );
  const baseOutpoints = assertUniqueOutpoints(
    resolvedContractInputs.map((ci) => ({ prevTxid: ci.prevTxid, prevIndex: ci.prevIndex })),
    normalizedReads,
  );
  const lotusReads = normalizedReads.map((r) => ({
    txid: fromHex(r.prevTxid, 32),
    index: r.prevIndex,
  }));

  const resolvedOutputs = (intent.outputs ?? []).map((o) => resolveOutputSpec(o, wallet, caip2));
  if (resolvedOutputs.length === 0) {
    throw new Error('Contract call must specify at least one output.');
  }

  const chainId = wallet.chainId;
  if (typeof chainId !== 'string' || !/^[0-9a-f]{64}$/.test(chainId)) {
    throw new Error('Active wallet is missing a valid 32-byte Lotus chainId.');
  }

  const totalContractInNative = resolvedContractInputs
    .filter((ci) => !ci.coin.tokenId)
    .reduce((sum, ci) => sum + ci.coin.value, 0n);
  const totalOutNative = resolvedOutputs
    .filter((o) => !o.tokenId)
    .reduce((sum, o) => sum + o.value, 0n);

  const isSimpleSingleSpend =
    resolvedContractInputs.length === 1 &&
    resolvedMintInputs.length === 0 &&
    normalizedRequiredWalletOutpoints.length === 0 &&
    !contractInputs[0].spend &&
    totalOutNative < totalContractInNative;

  // Path B2: Co-funded, multi-contract, multi-witness, or mint-carrying covenant spend.
  if (!isSimpleSingleSpend) {
    const lotusLock = decodeLotusLock(intent.lock ?? 0n);
    const tokenOutputCount = resolvedOutputs.filter((o) => Boolean(o.tokenId)).length;
    const deficitAtoms = totalOutNative > totalContractInNative ? totalOutNative - totalContractInNative : 0n;
    const surplusAtoms = totalContractInNative > totalOutNative ? totalContractInNative - totalOutNative : 0n;

    const feeForShape = (walletInputCount, hasChange, rate) => {
      const numInputs = resolvedContractInputs.length + resolvedMintInputs.length + walletInputCount;
      if (numInputs + normalizedReads.length > LOTUS_MAX_INPUTS) {
        throw new Error(
          `Total inputs (${numInputs}) plus read inputs (${normalizedReads.length}) exceeds the C06 cap of ${LOTUS_MAX_INPUTS}.`,
        );
      }
      const numOutputs = resolvedOutputs.length + (hasChange ? 1 : 0);
      const probeOutputs = [
        ...resolvedOutputs.map(toLotusOutput),
        ...(hasChange ? [{ value: 0n, branches: [ZERO_32], paths: [[0]] }] : []),
      ];
      const probeWalletOutpoints = makeProbeWalletOutpoints(walletInputCount, baseOutpoints);
      const probeInputs = [
        ...resolvedContractInputs.map((ci) => ({
          kind: 'spend',
          prevTxid: fromHex(ci.prevTxid, 32),
          prevIndex: ci.prevIndex,
          sequence: ci.sequence,
          pathIndex: ci.pathIndex,
          witnesses: ci.witnesses.map((w) => ({
            script: w.scriptBytes,
            siblings: w.proofBytes,
            arguments: w.argStack,
          })),
        })),
        ...resolvedMintInputs.map((m) => ({
          kind: 'mint',
          tokenId: fromHex(m.tokenId, 32),
          witness: {
            script: m.scriptBytes,
            siblings: m.proofBytes,
            arguments: m.argStack,
          },
        })),
        ...probeWalletOutpoints.map((op) => ({
          kind: 'spend',
          prevTxid: op.prevTxid,
          prevIndex: op.prevIndex,
          sequence: U32_MAX,
          pathIndex: 0,
          witnesses: [
            {
              script: DUMMY_KEYHASH_PROGRAM,
              siblings: [],
              arguments: [ZERO_SIG, ZERO_32],
            },
          ],
        })),
      ];
      const wireBytes = encodeLotusTransaction(LOTUS_REGTEST, {
        lock: lotusLock,
        inputs: probeInputs,
        ...(lotusReads.length > 0 ? { reads: lotusReads } : {}),
        outputs: probeOutputs,
      }).length;
      const walletCu = staticInvocationCu(
        DUMMY_KEYHASH_PROGRAM,
        [64, 32],
        numInputs,
        numOutputs,
      );
      return feeRequirement(
        {
          wireBytes,
          inputs: [
            ...resolvedContractInputs.map((ci) => ({
              kind: 'spend',
              scriptCosts: ci.witnesses.map((w) =>
                staticInvocationCu(w.scriptBytes, w.argInitialSizes, numInputs, numOutputs),
              ),
            })),
            ...resolvedMintInputs.map((m) => ({
              kind: 'mint',
              scriptCosts: [
                staticInvocationCu(m.scriptBytes, m.argInitialSizes, numInputs, numOutputs),
              ],
            })),
            ...Array.from({ length: walletInputCount }, () => ({
              kind: 'spend',
              scriptCosts: [walletCu],
            })),
          ],
          outputs: probeOutputs.map((o) => ({ burn: Boolean(o.burn) })),
        },
        tokenOutputCount,
        { parameters: rate },
      ).requiredFeeAtoms;
    };

    const needsWalletFunding =
      normalizedRequiredWalletOutpoints.length > 0 || totalOutNative >= totalContractInNative;

    let selectedCoins = [];
    let walletInTotal = 0n;
    let changeRoot = '';
    let changeAtoms = 0n;
    let feeAtoms = surplusAtoms;
    let chain = wallet.chainDescriptor ?? { ...LOTUS_REGTEST, chainId };

    if (needsWalletFunding) {
      if (
        typeof wallet.planCoFundedInputs !== 'function' ||
        typeof wallet.signAndBroadcastCoFundedTransaction !== 'function'
      ) {
        throw new Error('Active wallet does not support co-funded contract calls.');
      }
      const maxWalletInputs =
        LOTUS_MAX_INPUTS -
        resolvedContractInputs.length -
        resolvedMintInputs.length -
        normalizedReads.length;
      if (maxWalletInputs <= 0) {
        throw new Error(
          `Total inputs (${resolvedContractInputs.length + resolvedMintInputs.length} contract/mint + wallet funding) plus read inputs (${normalizedReads.length}) exceeds the C06 cap of ${LOTUS_MAX_INPUTS}.`,
        );
      }
      const coFundPlan = await wallet.planCoFundedInputs({
        deficitAtoms,
        feeForShape,
        maxInputs: maxWalletInputs,
        excludedOutpoints: baseOutpoints,
        ...(normalizedRequiredWalletOutpoints.length > 0
          ? { requiredOutpoints: normalizedRequiredWalletOutpoints }
          : {}),
      });
      selectedCoins = coFundPlan.selectedCoins;
      walletInTotal = coFundPlan.walletInTotal;
      changeRoot = coFundPlan.changeRoot;
      changeAtoms = coFundPlan.changeAtoms;
      feeAtoms = coFundPlan.feeAtoms;
      chain = coFundPlan.chain;
    } else if (typeof wallet.planCoFundedInputs === 'function') {
      // Multi-contract spend where contract inputs have a native surplus over outputs:
      // verify surplus covers minimum fee (or fail closed).
      const minFeeNoWallet = feeForShape(0, false, undefined);
      if (surplusAtoms < minFeeNoWallet) {
        throw new Error(
          `Contract native surplus (${surplusAtoms} atoms) is below required relay fee (${minFeeNoWallet} atoms).`,
        );
      }
    }

    if (
      resolvedContractInputs.length +
        resolvedMintInputs.length +
        selectedCoins.length +
        normalizedReads.length >
      LOTUS_MAX_INPUTS
    ) {
      throw new Error(
        `Total inputs (${resolvedContractInputs.length + resolvedMintInputs.length + selectedCoins.length}) plus read inputs (${normalizedReads.length}) exceeds the C06 cap of ${LOTUS_MAX_INPUTS}.`,
      );
    }
    assertUniqueOutpoints(
      [
        ...resolvedContractInputs.map((ci) => ({ prevTxid: ci.prevTxid, prevIndex: ci.prevIndex })),
        ...selectedCoins.map((c) => ({ prevTxid: c.txid, prevIndex: c.outIdx })),
      ],
      normalizedReads,
    );

    const maxFeeAtoms = intent.maxFeeAtoms ?? feeAtoms;
    if (intent.maxFeeAtoms !== undefined && feeAtoms > intent.maxFeeAtoms) {
      throw new Error(
        `Contract call fee (${feeAtoms} atoms) exceeds maxFeeAtoms (${intent.maxFeeAtoms} atoms).`,
      );
    }

    const allResolvedOutputs =
      changeAtoms > 0n
        ? [...resolvedOutputs, { value: changeAtoms, branches: [changeRoot], paths: [[0]] }]
        : resolvedOutputs;
    const txOutputs = allResolvedOutputs.map(toLotusOutput);

    // Compute final txid & readsRoot (InputCore does not commit to witness arguments).
    const unsignedTx = {
      lock: lotusLock,
      inputs: [
        ...resolvedContractInputs.map((ci) => ({
          kind: 'spend',
          prevTxid: fromHex(ci.prevTxid, 32),
          prevIndex: ci.prevIndex,
          sequence: ci.sequence,
          pathIndex: ci.pathIndex,
          witnesses: ci.witnesses.map((w) => ({
            script: w.scriptBytes,
            siblings: w.proofBytes,
            arguments: w.unsignedArgs,
          })),
        })),
        ...resolvedMintInputs.map((m) => ({
          kind: 'mint',
          tokenId: fromHex(m.tokenId, 32),
          witness: {
            script: m.scriptBytes,
            siblings: m.proofBytes,
            arguments: m.unsignedArgs,
          },
        })),
        ...selectedCoins.map((c) => ({
          kind: 'spend',
          prevTxid: fromHex(c.txid, 32),
          prevIndex: c.outIdx,
          sequence: U32_MAX,
          pathIndex: 0,
          witnesses: [
            {
              script: c.script ?? DUMMY_KEYHASH_PROGRAM,
              siblings: [],
              arguments: [new Uint8Array(0), ZERO_32],
            },
          ],
        })),
      ],
      ...(lotusReads.length > 0 ? { reads: lotusReads } : {}),
      outputs: txOutputs,
    };
    const unsignedIds = lotusTransactionIdentities(chain, unsignedTx);
    const txidHex = toHex(unsignedIds.txid);
    const readsRootHex = unsignedIds.readsRoot ? toHex(unsignedIds.readsRoot) : undefined;

    // Evaluate EVERY compiled walletCheck across EVERY contract input witness locally in P03 VM.
    const checkTargets = [];
    for (let ciIdx = 0; ciIdx < resolvedContractInputs.length; ciIdx++) {
      const ci = resolvedContractInputs[ciIdx];
      for (const w of ci.witnesses) {
        const checks = extractWalletChecks(w.artifact, w.methodName);
        if (checks.length > 0) {
          checkTargets.push({ ciIdx, ci, w, checks });
        }
      }
    }
    const resolvedReadCoins =
      checkTargets.length > 0
        ? await resolveReadCoinsForWalletChecks(normalizedReads, wallet)
        : undefined;
    const vmBaseInputs = [
      ...resolvedContractInputs.map((ci) => ({
        prevTxid: ci.prevTxid,
        prevIndex: ci.prevIndex,
        sequence: ci.sequence,
        coin: ci.coin,
      })),
      ...selectedCoins.map((c) => ({
        prevTxid: c.txid,
        prevIndex: c.outIdx,
        sequence: U32_MAX,
        coin: { value: c.value, branches: [c.root], paths: [[0]] },
      })),
    ];

    const verifiedChecks = [];
    for (const { ciIdx, ci, w, checks } of checkTargets) {
      const vmTxContext = {
        chainId,
        txid: txidHex,
        lock: intent.lock ?? 0n,
        branchRoot: w.branchRoot,
        inputIndex: ciIdx,
        selectedPathIndex: ci.pathIndex,
        selectedBranchIndex: w.branchIndex,
        inputs: vmBaseInputs,
        ...(normalizedReads.length > 0 ? { reads: normalizedReads } : {}),
        ...(resolvedReadCoins ? { readCoins: resolvedReadCoins } : {}),
        outputs: allResolvedOutputs,
      };
      for (const check of checks) {
        const initialStack = check.kind === 'invariant' ? [] : w.argStack;
        try {
          evaluateP03WalletCheck(check.scriptHex, initialStack, vmTxContext);
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          throw new Error(`Contract wallet check "${check.id}" (${check.kind}) failed: ${detail}`, {
            cause: err,
          });
        }
        verifiedChecks.push({ id: check.id, kind: check.kind, passed: true });
      }
    }

    const totalInputsCount =
      resolvedContractInputs.length + resolvedMintInputs.length + selectedCoins.length;
    let estimatedCu;
    try {
      estimatedCu =
        resolvedContractInputs.reduce(
          (sum, ci) =>
            sum +
            ci.witnesses.reduce(
              (ws, w) =>
                ws +
                staticInvocationCu(
                  w.scriptBytes,
                  w.argInitialSizes,
                  totalInputsCount,
                  allResolvedOutputs.length,
                ),
              0,
            ),
          0,
        ) +
        resolvedMintInputs.reduce(
          (sum, m) =>
            sum +
            staticInvocationCu(
              m.scriptBytes,
              m.argInitialSizes,
              totalInputsCount,
              allResolvedOutputs.length,
            ),
          0,
        );
    } catch {
      estimatedCu = undefined;
    }

    // Strict net wallet delta accounting (SEC-03):
    // xpiDeltaAtoms = (wallet outputs + change) - wallet inputs
    let walletReceiveNative = changeAtoms;
    let contractContinuationAtoms = 0n;
    const tokenDeltaMap = new Map();

    for (const o of resolvedOutputs) {
      const toWallet = !o.burn && o.branches.length === 1 && ownsRoot(o.branches[0]);
      const toContract = !o.burn && o.branches.includes(contractRoot);
      if (o.tokenId) {
        if (toWallet) {
          tokenDeltaMap.set(o.tokenId, (tokenDeltaMap.get(o.tokenId) ?? 0n) + o.value);
        }
      } else {
        if (toWallet) walletReceiveNative += o.value;
        if (toContract) contractContinuationAtoms += o.value;
      }
    }
    let ownedContractInNative = 0n;
    for (const ci of resolvedContractInputs) {
      const coinOwnedByWallet =
        ci.coin.branches.length === 1 && ownsRoot(ci.coin.branches[0]);
      if (coinOwnedByWallet) {
        if (ci.coin.tokenId) {
          tokenDeltaMap.set(
            ci.coin.tokenId,
            (tokenDeltaMap.get(ci.coin.tokenId) ?? 0n) - ci.coin.value,
          );
        } else {
          ownedContractInNative += ci.coin.value;
        }
      }
    }
    const walletInputsNative = walletInTotal + ownedContractInNative;
    const xpiDeltaAtoms = walletReceiveNative - walletInputsNative;
    const tokenDeltas = [...tokenDeltaMap.entries()]
      .filter(([, delta]) => delta !== 0n)
      .map(([tokenId, deltaAtoms]) => ({ tokenId, deltaAtoms }));

    const buildSignedTransaction = (resolvedWalletInputs, activeChain) => {
      const templates = resolvedWalletInputs.map((ri, idx) => {
        const pubKey = schnorr.getPublicKey(ri.secret);
        const template = lotusKeyhashTemplate(pubKey);
        const leafHex = toHex(lotusBranchLeaf(activeChain, template.script));
        if (leafHex !== selectedCoins[idx].root.toLowerCase()) {
          throw new Error('Wallet funding coin key does not match its UTXO branch root.');
        }
        return { ri, template };
      });

      const resolvedCoins = [
        ...resolvedContractInputs.map((ci) => toLotusOutput(ci.coin)),
        ...resolvedMintInputs.map(() => undefined),
        ...selectedCoins.map((c) => ({
          value: c.value,
          branches: [fromHex(c.root, 32)],
          paths: [[0]],
        })),
      ];

      const signingTx = {
        lock: lotusLock,
        inputs: [
          ...resolvedContractInputs.map((ci) => ({
            kind: 'spend',
            prevTxid: fromHex(ci.prevTxid, 32),
            prevIndex: ci.prevIndex,
            sequence: ci.sequence,
            pathIndex: ci.pathIndex,
            witnesses: ci.witnesses.map((w) => ({
              script: w.scriptBytes,
              siblings: w.proofBytes,
              arguments: w.unsignedArgs,
            })),
          })),
          ...resolvedMintInputs.map((m) => ({
            kind: 'mint',
            tokenId: fromHex(m.tokenId, 32),
            witness: {
              script: m.scriptBytes,
              siblings: m.proofBytes,
              arguments: m.unsignedArgs,
            },
          })),
          ...templates.map(({ ri, template }) => ({
            kind: 'spend',
            prevTxid: fromHex(ri.txid, 32),
            prevIndex: ri.outIdx,
            sequence: U32_MAX,
            pathIndex: 0,
            witnesses: [
              {
                script: template.script,
                siblings: [],
                arguments: [new Uint8Array(0), template.publicKey],
              },
            ],
          })),
        ],
        ...(lotusReads.length > 0 ? { reads: lotusReads } : {}),
        outputs: txOutputs,
      };

      const signedContractInputs = resolvedContractInputs.map((ci, inputIndex) => ({
        kind: 'spend',
        prevTxid: fromHex(ci.prevTxid, 32),
        prevIndex: ci.prevIndex,
        sequence: ci.sequence,
        pathIndex: ci.pathIndex,
        witnesses: ci.witnesses.map((w, witnessIndex) => {
          const digestByMode = new Map();
          const digestForMode = (mode) => {
            if (!digestByMode.has(mode)) {
              digestByMode.set(
                mode,
                lotusSignatureMessage(activeChain, signingTx, resolvedCoins, {
                  inputIndex,
                  witnessIndex,
                  mode,
                }),
              );
            }
            return digestByMode.get(mode);
          };
          const signedArgs = w.methodSpec.args.map((param) => {
            if (w.coercedArgs[param.name] === null) {
              return signWalletFilledArg({
                artifact: w.artifact,
                methodSpec: w.methodSpec,
                param,
                coercedArgs: w.coercedArgs,
                digestBytes: digestForMode(parseSighashMode(param)),
                wallet,
                originSigner,
              });
            }
            return encodeCallValue(param.type, w.coercedArgs[param.name], w.artifact.types);
          });
          return {
            script: w.scriptBytes,
            siblings: w.proofBytes,
            arguments: signedArgs,
          };
        }),
      }));

      const signedMintInputs = resolvedMintInputs.map((m, mIdx) => {
        const inputIndex = resolvedContractInputs.length + mIdx;
        const digestByMode = new Map();
        const digestForMode = (mode) => {
          if (!digestByMode.has(mode)) {
            digestByMode.set(
              mode,
              lotusSignatureMessage(activeChain, signingTx, resolvedCoins, {
                inputIndex,
                witnessIndex: 0,
                mode,
              }),
            );
          }
          return digestByMode.get(mode);
        };
        const signedArgs = m.methodSpec.args.map((param) => {
          if (m.coercedArgs[param.name] === null) {
            return signWalletFilledArg({
              artifact: m.artifact,
              methodSpec: m.methodSpec,
              param,
              coercedArgs: m.coercedArgs,
              digestBytes: digestForMode(parseSighashMode(param)),
              wallet,
              originSigner,
            });
          }
          return encodeCallValue(param.type, m.coercedArgs[param.name], m.artifact.types);
        });
        return {
          kind: 'mint',
          tokenId: fromHex(m.tokenId, 32),
          witness: {
            script: m.scriptBytes,
            siblings: m.proofBytes,
            arguments: signedArgs,
          },
        };
      });

      const walletInputOffset = resolvedContractInputs.length + resolvedMintInputs.length;
      const signedWalletInputs = templates.map(({ ri, template }, idx) => {
        const digest = lotusSignatureMessage(activeChain, signingTx, resolvedCoins, {
          inputIndex: walletInputOffset + idx,
          witnessIndex: 0,
          mode: 0,
        });
        const sig = schnorr.sign(digest, ri.secret, randomBytes(32));
        return {
          kind: 'spend',
          prevTxid: fromHex(ri.txid, 32),
          prevIndex: ri.outIdx,
          sequence: U32_MAX,
          pathIndex: 0,
          witnesses: [
            {
              script: template.script,
              siblings: [],
              arguments: [...template.arguments(sig)],
            },
          ],
        };
      });

      const finalTx = {
        lock: lotusLock,
        inputs: [...signedContractInputs, ...signedMintInputs, ...signedWalletInputs],
        ...(lotusReads.length > 0 ? { reads: lotusReads } : {}),
        outputs: txOutputs,
      };
      const rawTx = encodeLotusTransaction(activeChain, finalTx);
      const ids = lotusTransactionIdentities(activeChain, finalTx);
      return {
        txid: toHex(ids.txid),
        txHash: toHex(ids.txhash ?? ids.txHash),
        rawHex: toHex(rawTx),
        rawTx,
      };
    };

    return {
      summary: {
        contractName: artifact.contract,
        methodName,
        contractRoot,
        mode: needsWalletFunding ? 'cofund' : 'spend',
        feeAtoms,
        maxFeeAtoms,
        xpiDeltaAtoms,
        contractSpendAtoms: totalContractInNative,
        contractContinuationAtoms,
        readCount: normalizedReads.length,
        ...(readsRootHex ? { readsRoot: readsRootHex } : {}),
        tokenDeltas,
        ...(estimatedCu !== undefined ? { estimatedCu } : {}),
        walletChecks: {
          total: verifiedChecks.length,
          passed: verifiedChecks.length,
          checks: verifiedChecks,
        },
        ...(provenance ? { provenance } : {}),
      },
      async execute({ broadcast }) {
        if (needsWalletFunding) {
          const nativeOutflowAtoms = xpiDeltaAtoms < 0n ? -xpiDeltaAtoms : 0n;
          return wallet.signAndBroadcastCoFundedTransaction({
            selectedCoins,
            changeAtoms,
            nativeOutflowAtoms,
            feeAtoms,
            broadcast,
            memoLabel: `contract:${artifact.contract}.${methodName}`,
            buildAndSign(resolvedInputs, activeChain) {
              return buildSignedTransaction(resolvedInputs, activeChain);
            },
          });
        }
        const built = buildSignedTransaction([], chain);
        const tx = await wallet.broadcastRawTransaction({
          txid: built.txid,
          rawHex: built.rawHex,
          broadcast,
        });
        return {
          ...tx,
          txid: built.txid,
          txHash: built.txHash,
          rawTx: built.rawTx,
        };
      },
    };
  }

  // Path B1: Single-input covenant spend via `@givelotus/compiler/call-runtime`.
  const input = contractInputs[0];
  const normalizedInputTxid = resolvedContractInputs[0].prevTxid;
  const resolvedCoin = resolvedContractInputs[0].coin;
  const argStack = resolvedContractInputs[0].witnesses[0].argStack;
  const argInitialSizes = resolvedContractInputs[0].witnesses[0].argInitialSizes;
  const callContext = {
    profile: artifact.target,
    chainId,
    prevTxid: normalizedInputTxid,
    prevIndex: input.prevIndex,
    sequence: input.sequence ?? U32_MAX,
    coin: resolvedCoin,
    ...(normalizedReads.length > 0 ? { reads: normalizedReads } : {}),
    outputs: resolvedOutputs,
    ...(intent.lock !== undefined ? { lock: intent.lock } : {}),
  };

  // For non-BIP340 wallet-filled slots (`Bytes(N)` with `signs`), supply exact-length
  // placeholders when calling `prepareContractCall` (which only accepts `null` for `Signature`).
  const runtimePrepareArgs = {};
  for (const param of methodSpec.args) {
    if (coercedArgs[param.name] === null && param.type !== 'Signature') {
      runtimePrepareArgs[param.name] = signaturePlaceholderBytes(param);
    } else {
      runtimePrepareArgs[param.name] = coercedArgs[param.name];
    }
  }

  // Run @givelotus/compiler's prepareContractCall(): verifies artifact source,
  // coin policy root match, reads uniqueness & cap, MoneyRange, non-negative fee,
  // and derives P01 digests & walletChecks.
  const callPlan = prepareContractCall(artifact, methodName, callContext, runtimePrepareArgs);

  const feeAtoms = resolvedCoin.value - totalOutNative;
  const maxFeeAtoms = intent.maxFeeAtoms ?? feeAtoms;
  if (intent.maxFeeAtoms !== undefined && feeAtoms > intent.maxFeeAtoms) {
    throw new Error(
      `Contract call fee (${feeAtoms} atoms) exceeds maxFeeAtoms (${intent.maxFeeAtoms} atoms).`,
    );
  }

  // Evaluate EVERY compiled walletCheck locally in P03 VM. Fail closed on any failure!
  const rawChecks = callPlan.walletChecks ?? [];
  const resolvedReadCoins =
    rawChecks.length > 0
      ? await resolveReadCoinsForWalletChecks(normalizedReads, wallet)
      : undefined;
  const vmTxContext = {
    chainId,
    txid: callPlan.txid,
    lock: intent.lock ?? 0n,
    branchRoot: contractRoot,
    inputIndex: 0,
    inputs: [
      {
        prevTxid: normalizedInputTxid,
        prevIndex: input.prevIndex,
        sequence: input.sequence ?? U32_MAX,
        coin: resolvedCoin,
      },
    ],
    ...(normalizedReads.length > 0 ? { reads: normalizedReads } : {}),
    ...(resolvedReadCoins ? { readCoins: resolvedReadCoins } : {}),
    outputs: resolvedOutputs,
  };

  const verifiedChecks = [];
  for (const check of rawChecks) {
    const initialStack = check.kind === 'invariant' ? [] : argStack;
    try {
      evaluateP03WalletCheck(check.scriptHex, initialStack, vmTxContext);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`Contract wallet check "${check.id}" (${check.kind}) failed: ${detail}`, { cause: err });
    }
    verifiedChecks.push({ id: check.id, kind: check.kind, passed: true });
  }

  // Estimate static compute units (cu) for transparency.
  let estimatedCu;
  try {
    estimatedCu = staticInvocationCu(
      fromHex(methodSpec.scriptHex),
      argInitialSizes,
      1,
      resolvedOutputs.length,
    );
  } catch {
    estimatedCu = undefined;
  }

  // Compute deterministic XPI & token deltas for the user's wallet.
  let walletReceiveNative = 0n;
  let contractContinuationAtoms = 0n;
  const tokenDeltaMap = new Map();

  for (const o of resolvedOutputs) {
    const toWallet = !o.burn && o.branches.length === 1 && ownsRoot(o.branches[0]);
    const toContract = !o.burn && o.branches.includes(contractRoot);
    if (o.tokenId) {
      if (toWallet) {
        tokenDeltaMap.set(o.tokenId, (tokenDeltaMap.get(o.tokenId) ?? 0n) + o.value);
      }
    } else {
      if (toWallet) walletReceiveNative += o.value;
      if (toContract) contractContinuationAtoms += o.value;
    }
  }
  const coinOwnedByWallet = resolvedCoin.branches.length === 1 && ownsRoot(resolvedCoin.branches[0]);
  const xpiDeltaAtoms = coinOwnedByWallet
    ? walletReceiveNative - resolvedCoin.value
    : walletReceiveNative;
  const tokenDeltas = [...tokenDeltaMap.entries()]
    .filter(([, delta]) => delta !== 0n)
    .map(([tokenId, deltaAtoms]) => ({ tokenId, deltaAtoms }));

  return {
    summary: {
      contractName: artifact.contract,
      methodName,
      contractRoot,
      mode: 'spend',
      feeAtoms,
      maxFeeAtoms,
      xpiDeltaAtoms,
      contractSpendAtoms: resolvedCoin.value,
      contractContinuationAtoms,
      readCount: normalizedReads.length,
      ...(callPlan.readsRoot ? { readsRoot: callPlan.readsRoot } : {}),
      tokenDeltas,
      ...(estimatedCu !== undefined ? { estimatedCu } : {}),
      walletChecks: {
        total: verifiedChecks.length,
        passed: verifiedChecks.length,
        checks: verifiedChecks,
      },
      ...(provenance ? { provenance } : {}),
    },
    async execute({ broadcast }) {
      const digestByMode = new Map();
      const digestForMode = (mode) => {
        if (!digestByMode.has(mode)) {
          digestByMode.set(mode, fromHex(callSigningMessage(artifact, methodName, callContext, mode), 32));
        }
        return digestByMode.get(mode);
      };

      const hasNonZeroNativeChecksig = methodSpec.args.some(
        (param) =>
          param.type === 'Signature' &&
          coercedArgs[param.name] === null &&
          parseSighashMode(param) !== 0,
      );
      const hasWalletFilledDataSig = methodSpec.args.some(
        (param) => param.type !== 'Signature' && coercedArgs[param.name] === null,
      );

      let finalizedWire;
      let finalizedTxid;
      let finalizedTxhash;

      if (hasNonZeroNativeChecksig) {
        // Native CHECKSIG mode 01/02 produces 65-byte operands (`sig || mode`),
        // which `@givelotus/nakamoto/lotus` encodes directly.
        const signedArgs = methodSpec.args.map((param) => {
          if (coercedArgs[param.name] === null) {
            return signWalletFilledArg({
              artifact,
              methodSpec,
              param,
              coercedArgs,
              digestBytes: digestForMode(parseSighashMode(param)),
              wallet,
              originSigner,
            });
          }
          return encodeCallValue(param.type, coercedArgs[param.name], artifact.types);
        });
        const activeChain = wallet.chainDescriptor ?? { ...LOTUS_REGTEST, chainId };
        const finalTx = {
          lock: decodeLotusLock(intent.lock ?? 0n),
          inputs: [
            {
              kind: 'spend',
              prevTxid: fromHex(normalizedInputTxid, 32),
              prevIndex: input.prevIndex,
              sequence: input.sequence ?? U32_MAX,
              pathIndex: 0,
              witnesses: [
                {
                  script: fromHex(methodSpec.scriptHex),
                  siblings: methodSpec.proof.map((p) => fromHex(p, 32)),
                  arguments: signedArgs,
                },
              ],
            },
          ],
          ...(lotusReads.length > 0 ? { reads: lotusReads } : {}),
          outputs: resolvedOutputs.map(toLotusOutput),
        };
        finalizedWire = encodeLotusTransaction(activeChain, finalTx);
        const ids = lotusTransactionIdentities(activeChain, finalTx);
        finalizedTxid = toHex(ids.txid);
        finalizedTxhash = toHex(ids.txhash ?? ids.txHash);
        if (finalizedTxid !== callPlan.txid) {
          throw new Error('Finalized contract transaction txid mismatch.');
        }
      } else {
        const bip340Signatures = {};
        const finalArgs = { ...coercedArgs };
        for (const param of methodSpec.args) {
          if (coercedArgs[param.name] !== null) continue;
          const sigBytes = signWalletFilledArg({
            artifact,
            methodSpec,
            param,
            coercedArgs,
            digestBytes: digestForMode(parseSighashMode(param)),
            wallet,
            originSigner,
          });
          if (param.type === 'Signature') {
            bip340Signatures[param.name] = sigBytes;
          } else {
            finalArgs[param.name] = sigBytes;
          }
        }
        const planToFinalize = hasWalletFilledDataSig
          ? prepareContractCall(artifact, methodName, callContext, finalArgs)
          : callPlan;
        if (
          planToFinalize.txid !== callPlan.txid ||
          planToFinalize.readsRoot !== callPlan.readsRoot
        ) {
          throw new Error('Finalized contract call plan mismatch.');
        }
        const finalized = finalizeContractCall(planToFinalize, bip340Signatures);
        finalizedWire = finalized.wire;
        finalizedTxid = finalized.txid;
        finalizedTxhash = finalized.txhash;
      }

      const rawHex = toHex(finalizedWire);
      const tx = await wallet.broadcastRawTransaction({
        txid: finalizedTxid,
        rawHex,
        broadcast,
      });
      return {
        ...tx,
        txid: finalizedTxid,
        txHash: finalizedTxhash,
        rawTx: finalizedWire,
      };
    },
  };
}
