import { schnorr } from '@noble/curves/secp256k1';
import { randomBytes } from '@noble/hashes/utils';
import {
  LOTUS_MAX_INPUTS,
  LOTUS_REGTEST,
  encodeLotusTransaction,
  lotusBranchLeaf,
  lotusKeyhash,
  lotusKeyhashProgram,
  lotusKeyhashTemplate,
  lotusSignatureMessage,
  lotusSignatureOperand,
  lotusTransactionIdentities,
} from '@givelotus/nakamoto/lotus';
import {
  assertContractArtifact,
  encodeCallValue,
} from '@givelotus/compiler/call-runtime';
import { compileContract, verifyArtifactSource } from '@givelotus/compiler/browser';
import { ARG_ENCODING_LENGTHS, checkArgEncoding } from '@givelotus/compiler/client';
import { feeRequirement, staticInvocationCu } from '@givelotus/compiler/fees';
import {
  UnsupportedFeature,
  authenticatedContext,
  branchLeafHash,
  branchRootHash,
  checkDeferred,
  evaluateScript,
} from '@givelotus/compiler/vm';
import {
  collectContinuationBackingContractRoots,
  collectExecutedSpentContractRoots,
  deriveContractCallActionSummary,
  deriveContractCallTerms,
  drawContinuationBudget,
  inferTokenTransferRulesRoot,
  isContractContinuationOutput,
  parseLotusTokenAsset,
  rpcTxidToWireHex,
  sanitizeVerifiedTokenMetadata,
  verifyCryptographicTokenMetadataBundle,
} from '@givelotus/browser-connect/wallet';
import {
  UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
  lotusHolderWalletProgram,
  lotusHolderWalletTemplate,
} from './lotus-wallet/transfer-rules.js';

const ZERO_32 = new Uint8Array(32);
const ZERO_SIG = new Uint8Array(64);
const DUMMY_KEYHASH_PROGRAM = lotusKeyhashProgram(ZERO_32);
const HEX_RE = /^(?:0x)?([0-9a-fA-F]*)$/;
const U32_MAX = 0xffffffff;
const MAX_CONTRACT_INPUTS = 16;

const STANDARD_TRANSFER_RULES_SOURCE = `pragma edition "2026.2";
pragma optimizer "v1";
contract StandardTransferRules {
  function transfer() {
    for output in tx.outputs {
      if output.token_id == this.coin.token_id {
        require(output.requires_branch(this.root));
        require(!output.exclusive_branch(this.root));
      }
    }
  }
}`;

let cachedStandardTransferRulesWitness = null;

function getStandardTransferRulesWitness() {
  if (cachedStandardTransferRulesWitness) return cachedStandardTransferRulesWitness;
  const artifact = compileContract(STANDARD_TRANSFER_RULES_SOURCE, {
    contract: 'StandardTransferRules',
    bindings: { StandardTransferRules: {} },
  });
  const root = artifact.policy.root.toLowerCase();
  if (root !== UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT) {
    throw new Error(
      `Compiled StandardTransferRules root mismatch (${root} !== ${UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT}).`,
    );
  }
  const methodSpec = artifact.methods.find((m) => m.name === 'transfer');
  if (!methodSpec) {
    throw new Error('Compiled StandardTransferRules artifact is missing transfer().');
  }
  cachedStandardTransferRulesWitness = Object.freeze({
    root,
    artifact,
    methodSpec,
    scriptBytes: fromHex(methodSpec.scriptHex),
    proofBytes: methodSpec.proof.map((p) => fromHex(p, 32)),
  });
  return cachedStandardTransferRulesWitness;
}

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

/** Validate and normalize `intent.reads` from canonical display/node RPC txid order into internal digest order. */
export function normalizeReadInputs(rawReads) {
  if (rawReads === undefined) return [];
  if (!Array.isArray(rawReads)) {
    throw new Error('Contract call reads must be an array.');
  }
  return rawReads.map((entry, idx) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Invalid read input at reads[${idx}].`);
    }
    const displayTxid = toHex(fromHex(entry.prevTxid, 32));
    const prevTxid = rpcTxidToWireHex(displayTxid);
    const prevIndex = entry.prevIndex;
    if (
      typeof prevIndex !== 'number' ||
      !Number.isSafeInteger(prevIndex) ||
      prevIndex < 0 ||
      prevIndex > U32_MAX
    ) {
      throw new Error(`Invalid prevIndex at reads[${idx}]: expected a 32-bit unsigned integer.`);
    }
    return { prevTxid, displayTxid, prevIndex };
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

function normalizeCoinOutput(coin) {
  return {
    value: typeof coin.value === 'bigint' ? coin.value : BigInt(coin.value),
    branches: coin.branches.map((b) => b.toLowerCase()),
    paths: coin.paths.map((p) => [...p]),
    ...(coin.tokenId ? { tokenId: coin.tokenId.toLowerCase() } : {}),
    ...(coin.stateRoot ? { stateRoot: coin.stateRoot.toLowerCase() } : {}),
    ...(coin.burn ? { burn: true } : {}),
  };
}

function resolveOutputSpec(out, wallet, caip2, tokenRulesByTokenId) {
  const rawAsset = out.asset ?? out.tokenId;
  const tokenId = rawAsset ? parseLotusTokenAsset(rawAsset, caip2).tokenId : undefined;
  let branches;
  let paths;
  if (out.branches && out.branches.length > 0) {
    branches = out.branches.map((b) => b.toLowerCase());
    paths = out.paths
      ? out.paths.map((p) => [...p])
      : out.burn
        ? []
        : branches.length === 2
          ? [[0, 1]]
          : [[0]];
  } else if (out.recipient) {
    if (typeof wallet.resolveRecipientRoot !== 'function') {
      throw new Error('Wallet cannot resolve recipient addresses for contract outputs.');
    }
    const recipientRoot = wallet.resolveRecipientRoot(out.recipient).toLowerCase();
    const rulesRoot =
      tokenId && !out.burn ? tokenRulesByTokenId?.get(tokenId) : undefined;
    if (rulesRoot) {
      // Token-output rule: [R, X] with R first and single path [0, 1].
      branches = [rulesRoot, recipientRoot];
      paths = [[0, 1]];
    } else {
      branches = [recipientRoot];
      paths = out.burn ? [] : [[0]];
    }
  } else {
    throw new Error('Contract output must include branches or recipient.');
  }
  return {
    value: typeof out.value === 'bigint' ? out.value : BigInt(out.value),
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
  requestingOrigin,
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
    rawSig = wallet.signContractDigestForScheme(scheme, digestHex, targetPubKey, requestingOrigin);
  } else if (scheme === 'bip340-signature' && typeof wallet.signContractDigest === 'function') {
    rawSig = wallet.signContractDigest(digestHex, targetPubKey, requestingOrigin);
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

function isWalletOwnedCoin(coin, ownsRoot, tokenRulesByTokenId) {
  if (coin.burn) return false;
  if (
    coin.branches.length === 1 &&
    coin.paths.length === 1 &&
    coin.paths[0].length === 1 &&
    coin.paths[0][0] === 0 &&
    ownsRoot(coin.branches[0])
  ) {
    return true;
  }
  if (
    coin.tokenId &&
    coin.branches.length === 2 &&
    coin.paths.length === 1 &&
    coin.paths[0].length === 2 &&
    coin.paths[0][0] === 0 &&
    coin.paths[0][1] === 1
  ) {
    const knownRules = tokenRulesByTokenId?.get(coin.tokenId.toLowerCase())?.toLowerCase();
    if (!knownRules) return false;
    const b0 = coin.branches[0]?.toLowerCase();
    const b1 = coin.branches[1]?.toLowerCase();
    return (ownsRoot(b0) && b1 === knownRules) || (ownsRoot(b1) && b0 === knownRules);
  }
  return false;
}

function computeTransactionAccounting({
  preparedInputs,
  walletCoins,
  allOutputs,
  walletTokenChange,
  spentContractRoots,
  tokenRulesByTokenId,
  listedTokenRules,
  mintedTokenRulesByTokenId,
  ownsRoot,
}) {
  let walletInNative = 0n;
  let walletOutNative = 0n;
  let contractSpendAtoms = 0n;
  let contractContinuationAtoms = 0n;
  let thirdPartyNativeOut = 0n;
  const tokenDeltaMap = new Map();
  const thirdPartyTokenOut = new Map();
  // For the approval screen: no burns, and no coins that go into a contract of this call.
  let toOthersNative = 0n;
  const toOthersTokens = new Map();
  let signedContractInputCount = 0;
  const remainingNativeBudget = [];
  const remainingTokenBudget = new Map();
  const unsignedNativeEntries = [];
  const unsignedTokenEntries = new Map();
  let unsignedUnbudgetedNative = 0n;
  const unsignedUnbudgetedToken = new Map();
  const ruledInputTokenIds = new Set();
  const unruledTokenIds = new Set();

  for (const pi of preparedInputs) {
    const coin = pi.coin;
    if (!coin.tokenId) {
      contractSpendAtoms += coin.value;
    }
    const walletOwned =
      isWalletOwnedCoin(coin, ownsRoot, tokenRulesByTokenId) || isWalletOwnedCoin(coin, ownsRoot, listedTokenRules);
    if (walletOwned) {
      if (coin.tokenId) {
        tokenDeltaMap.set(coin.tokenId, (tokenDeltaMap.get(coin.tokenId) ?? 0n) - coin.value);
      } else {
        walletInNative += coin.value;
      }
    }
    const hasWalletSig =
      walletOwned || (Array.isArray(pi.witnesses) && pi.witnesses.some((w) => w.hasWalletFilledSig));
    if (hasWalletSig) {
      signedContractInputCount += 1;
    }
    const isUnsignedContractInput = !hasWalletSig;
    const coinRules = coin.tokenId
      ? tokenRulesByTokenId?.get(coin.tokenId.toLowerCase())?.toLowerCase()
      : undefined;
    if (coin.tokenId) {
      const tid = coin.tokenId.toLowerCase();
      const hasKnownRules =
        Boolean(coinRules) &&
        Array.isArray(pi.path) &&
        pi.path.some((idx) => coin.branches?.[idx]?.toLowerCase() === coinRules);
      if (hasKnownRules) {
        ruledInputTokenIds.add(tid);
      } else {
        unruledTokenIds.add(tid);
      }
    }
    // Keep transfer-rules roots inside executedInputRoots so a continuation output
    // carrying a transfer-rules branch can ONLY draw budget from inputs that themselves
    // carried that rules branch (prevents a 1-atom ruled input from poisoning an unruled
    // token's continuation budget).
    const inputExclusions = [];
    for (const idx of pi.path ?? []) {
      const b = coin.branches?.[idx];
      if (typeof b === 'string' && ownsRoot(b)) inputExclusions.push(b);
    }
    const executedInputRoots = collectExecutedSpentContractRoots(
      [{ branches: coin.branches, spendPath: pi.path }],
      inputExclusions,
    );
    const hasNonRulesContractRoot = [...executedInputRoots].some((r) => r !== coinRules);
    if (hasNonRulesContractRoot && coin.value > 0n) {
      const entry = { executedRoots: executedInputRoots, remainingAtoms: coin.value };
      if (coin.tokenId) {
        let tokenEntries = remainingTokenBudget.get(coin.tokenId);
        if (!tokenEntries) {
          tokenEntries = [];
          remainingTokenBudget.set(coin.tokenId, tokenEntries);
        }
        tokenEntries.push(entry);
        if (isUnsignedContractInput) {
          let uEntries = unsignedTokenEntries.get(coin.tokenId);
          if (!uEntries) {
            uEntries = [];
            unsignedTokenEntries.set(coin.tokenId, uEntries);
          }
          uEntries.push(entry);
        }
      } else {
        remainingNativeBudget.push(entry);
        if (isUnsignedContractInput) {
          unsignedNativeEntries.push(entry);
        }
      }
    } else if (isUnsignedContractInput && coin.value > 0n) {
      if (coin.tokenId) {
        unsignedUnbudgetedToken.set(
          coin.tokenId,
          (unsignedUnbudgetedToken.get(coin.tokenId) ?? 0n) + coin.value,
        );
      } else {
        unsignedUnbudgetedNative += coin.value;
      }
    }
  }

  for (const coin of walletCoins) {
    if (coin.tokenId) {
      const tid = coin.tokenId.toLowerCase();
      const knownRules = tokenRulesByTokenId?.get(tid)?.toLowerCase();
      if (knownRules && coin.transferRulesRoot?.toLowerCase() === knownRules) {
        ruledInputTokenIds.add(tid);
      } else {
        unruledTokenIds.add(tid);
      }
      tokenDeltaMap.set(coin.tokenId, (tokenDeltaMap.get(coin.tokenId) ?? 0n) - coin.value);
    } else {
      walletInNative += coin.value;
    }
  }

  // Only treat a 2-branch [rulesRoot, walletRoot] token output as wallet-owned when
  // ALL spent inputs of that tokenId were verified to carry rulesRoot (never when any
  // spent input of that tokenId was unruled).
  const verifiedOutputTokenRules = new Map();
  if (tokenRulesByTokenId) {
    for (const [tid, rules] of tokenRulesByTokenId.entries()) {
      const lowerTid = tid.toLowerCase();
      if (!unruledTokenIds.has(lowerTid) && ruledInputTokenIds.has(lowerTid)) {
        verifiedOutputTokenRules.set(lowerTid, rules.toLowerCase());
      }
    }
  }
  if (mintedTokenRulesByTokenId) {
    for (const [tid, rules] of mintedTokenRulesByTokenId.entries()) {
      const lowerTid = tid.toLowerCase();
      if (!unruledTokenIds.has(lowerTid) && !verifiedOutputTokenRules.has(lowerTid)) {
        verifiedOutputTokenRules.set(lowerTid, rules.toLowerCase());
      }
    }
  }

  for (const out of allOutputs) {
    // The page does not write the wallet's own token change. Under the standard rules it stays the
    // user's, also when a coin without rules paid part of it.
    const ownChangeRules =
      walletTokenChange.includes(out) && out.branches[0] === UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT
        ? new Map([[out.tokenId.toLowerCase(), UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT]])
        : undefined;
    const toWallet = isWalletOwnedCoin(out, ownsRoot, ownChangeRules ?? verifiedOutputTokenRules);
    const excludedContractRoots = [];
    const tokenRules = out.tokenId
      ? tokenRulesByTokenId?.get(out.tokenId.toLowerCase())?.toLowerCase()
      : undefined;
    if (tokenRules) {
      excludedContractRoots.push(tokenRules);
    }
    for (const b of out.branches ?? []) {
      if (typeof b === 'string' && ownsRoot(b)) {
        excludedContractRoots.push(b);
      }
    }
    const outContractRoots =
      !out.burn && !toWallet
        ? collectContinuationBackingContractRoots(
            out,
            spentContractRoots,
            excludedContractRoots,
          )
        : new Set();
    const toContract = outContractRoots.size > 0;
    let unbackedContinuation = 0n;
    if (toContract) {
      const budgetBackingRoots = new Set(outContractRoots);
      if (out.tokenId && tokenRules) {
        const carriesTokenRules =
          Array.isArray(out.paths) &&
          out.paths.some(
            (p) =>
              Array.isArray(p) &&
              p.some((idx) => out.branches?.[idx]?.toLowerCase() === tokenRules),
          );
        if (carriesTokenRules) {
          budgetBackingRoots.add(tokenRules);
        }
      }
      const budgetEntries = out.tokenId
        ? (remainingTokenBudget.get(out.tokenId) ?? [])
        : remainingNativeBudget;
      unbackedContinuation = drawContinuationBudget(budgetBackingRoots, out.value, budgetEntries);
    }
    if (!toWallet && !toContract && !out.burn) {
      if (out.tokenId) toOthersTokens.set(out.tokenId, (toOthersTokens.get(out.tokenId) ?? 0n) + out.value);
      else toOthersNative += out.value;
    }
    if (out.tokenId) {
      if (toWallet) {
        tokenDeltaMap.set(out.tokenId, (tokenDeltaMap.get(out.tokenId) ?? 0n) + out.value);
      } else if (!toContract) {
        thirdPartyTokenOut.set(out.tokenId, (thirdPartyTokenOut.get(out.tokenId) ?? 0n) + out.value);
      } else if (unbackedContinuation > 0n) {
        thirdPartyTokenOut.set(
          out.tokenId,
          (thirdPartyTokenOut.get(out.tokenId) ?? 0n) + unbackedContinuation,
        );
      }
    } else {
      if (toWallet) {
        walletOutNative += out.value;
      } else if (toContract) {
        contractContinuationAtoms += out.value;
        if (unbackedContinuation > 0n) {
          thirdPartyNativeOut += unbackedContinuation;
        }
      } else {
        thirdPartyNativeOut += out.value;
      }
    }
  }

  // Compute remaining unallocated value from permissionless (unsigned) contract
  // inputs AFTER continuation budgets have been drawn so an unsigned input can
  // never be double-counted for both a continuation output and a third-party payment.
  let unsignedContractNativeIn = unsignedUnbudgetedNative;
  for (const entry of unsignedNativeEntries) {
    if (entry.remainingAtoms > 0n) unsignedContractNativeIn += entry.remainingAtoms;
  }
  const unsignedContractTokenIn = new Map(unsignedUnbudgetedToken);
  for (const [tokenId, entries] of unsignedTokenEntries.entries()) {
    let rem = unsignedContractTokenIn.get(tokenId) ?? 0n;
    for (const entry of entries) {
      if (entry.remainingAtoms > 0n) rem += entry.remainingAtoms;
    }
    if (rem > 0n) unsignedContractTokenIn.set(tokenId, rem);
  }

  const xpiDeltaAtoms = walletOutNative - walletInNative;
  const tokenDeltas = [...tokenDeltaMap.entries()]
    .filter(([, delta]) => delta !== 0n)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([tokenId, deltaAtoms]) => ({ tokenId, deltaAtoms }));

  return {
    xpiDeltaAtoms,
    tokenDeltas,
    tokenDeltaMap,
    contractSpendAtoms,
    contractContinuationAtoms,
    thirdPartyNativeOut,
    thirdPartyTokenOut,
    toOthersNative,
    toOthersTokens,
    signedContractInputCount,
    unsignedContractNativeIn,
    unsignedContractTokenIn,
  };
}

function resolvePreviewAsset(rawAsset, caip2) {
  if (typeof rawAsset !== 'string') return { kind: 'unknown' };
  const trimmed = rawAsset.trim();
  if (/^(?:xpi|lotus|native)$/i.test(trimmed) || trimmed === `${caip2}/slip44:10605`) {
    return { kind: 'native' };
  }
  try {
    return { kind: 'token', tokenId: parseLotusTokenAsset(trimmed, caip2).tokenId };
  } catch {
    return { kind: 'unknown' };
  }
}

function assertTradePreviewMatchesBuiltTx({
  tradePreview,
  caip2,
  xpiDeltaAtoms,
  feeAtoms,
  tokenDeltaMap,
}) {
  if (!tradePreview || typeof tradePreview !== 'object') return;
  const nonFeeXpiOutflow =
    xpiDeltaAtoms < 0n ? (-xpiDeltaAtoms > feeAtoms ? -xpiDeltaAtoms - feeAtoms : 0n) : 0n;
  const netXpiExclFee = xpiDeltaAtoms + feeAtoms;

  if (tradePreview.kind === 'swap') {
    const pay = resolvePreviewAsset(tradePreview.payAsset, caip2);
    const receive = resolvePreviewAsset(tradePreview.receiveAsset, caip2);
    const maxPay = BigInt(tradePreview.payAmountAtoms);
    const minReceive = BigInt(tradePreview.receiveMinAtoms);

    if (pay.kind === 'native') {
      if (nonFeeXpiOutflow > maxPay) {
        throw new Error(
          `Refusing contract call: actual XPI outflow (${nonFeeXpiOutflow} atoms) exceeds preview pay amount (${maxPay} atoms).`,
        );
      }
    } else if (pay.kind === 'token') {
      const actualPay = -(tokenDeltaMap.get(pay.tokenId) ?? 0n);
      if (actualPay > maxPay) {
        throw new Error(
          `Refusing contract call: actual token outflow (${actualPay} atoms of ${pay.tokenId}) exceeds preview pay amount (${maxPay} atoms).`,
        );
      }
    }

    if (receive.kind === 'native') {
      if (netXpiExclFee < minReceive) {
        throw new Error(
          `Refusing contract call: actual XPI receive (${netXpiExclFee} atoms) is below preview minimum (${minReceive} atoms).`,
        );
      }
    } else if (receive.kind === 'token') {
      const actualReceive = tokenDeltaMap.get(receive.tokenId) ?? 0n;
      if (actualReceive < minReceive) {
        throw new Error(
          `Refusing contract call: actual token receive (${actualReceive} atoms of ${receive.tokenId}) is below preview minimum (${minReceive} atoms).`,
        );
      }
    }

    // Refuse unexpected unpreviewed outflow in another asset (besides XPI network fee).
    if (pay.kind !== 'native' && nonFeeXpiOutflow > 0n) {
      throw new Error(
        `Refusing contract call: unexpected XPI outflow (${nonFeeXpiOutflow} atoms) not declared by tradePreview.`,
      );
    }
    for (const [tokenId, delta] of tokenDeltaMap.entries()) {
      if (delta < 0n && (pay.kind !== 'token' || pay.tokenId !== tokenId)) {
        throw new Error(
          `Refusing contract call: unexpected token outflow (${-delta} atoms of ${tokenId}) not declared by tradePreview.`,
        );
      }
    }
  } else if (tradePreview.kind === 'prediction') {
    const maxCost = BigInt(tradePreview.costAtoms);
    if (nonFeeXpiOutflow > maxCost) {
      throw new Error(
        `Refusing contract call: actual XPI outflow (${nonFeeXpiOutflow} atoms) exceeds preview cost (${maxCost} atoms).`,
      );
    }
  }
}

function effectiveThirdPartyOutputs({ accounting, feeAtoms }) {
  const shownXpiNonFeeOutflow =
    accounting.xpiDeltaAtoms < 0n
      ? -accounting.xpiDeltaAtoms > feeAtoms
        ? -accounting.xpiDeltaAtoms - feeAtoms
        : 0n
      : 0n;
  const hasWalletTokenOutflow = [...accounting.tokenDeltaMap.values()].some((d) => d < 0n);
  // Only a pure permissionless call (ZERO wallet signatures on contract inputs AND ZERO
  // non-fee wallet outflows — caller only pays network fee, e.g. NftAuctionLc2.settle)
  // may offset third-party outputs by remaining unallocated unsigned contract inputs.
  // Any wallet-signed contract input (e.g. IndexedLimitOrder.cancel) or wallet-funded
  // trade (e.g. order fill) retains 100% strict third-party output accounting.
  const isPurePermissionless =
    accounting.signedContractInputCount === 0 &&
    shownXpiNonFeeOutflow === 0n &&
    !hasWalletTokenOutflow;

  const effectiveNativeOut = isPurePermissionless
    ? accounting.thirdPartyNativeOut > accounting.unsignedContractNativeIn
      ? accounting.thirdPartyNativeOut - accounting.unsignedContractNativeIn
      : 0n
    : accounting.thirdPartyNativeOut;

  const effectiveTokenOut = new Map();
  for (const [tokenId, thirdPartyAtoms] of accounting.thirdPartyTokenOut.entries()) {
    const unsignedAtoms = isPurePermissionless
      ? (accounting.unsignedContractTokenIn.get(tokenId) ?? 0n)
      : 0n;
    if (thirdPartyAtoms > unsignedAtoms) {
      effectiveTokenOut.set(tokenId, thirdPartyAtoms - unsignedAtoms);
    }
  }

  return { shownXpiNonFeeOutflow, effectiveNativeOut, effectiveTokenOut };
}

function assertThirdPartyOutputsWithinShownChange({
  accounting,
  feeAtoms,
  enforceStrict,
  mintedTokenIds,
}) {
  if (!enforceStrict) return;
  const { shownXpiNonFeeOutflow, effectiveNativeOut, effectiveTokenOut } =
    effectiveThirdPartyOutputs({ accounting, feeAtoms });
  if (effectiveNativeOut > shownXpiNonFeeOutflow) {
    throw new Error(
      `Refusing contract call: outputs pay a third party ${effectiveNativeOut} XPI atoms, which exceeds the shown net XPI outflow (${shownXpiNonFeeOutflow} atoms).`,
    );
  }
  for (const [tokenId, thirdPartyAtoms] of effectiveTokenOut.entries()) {
    if (mintedTokenIds?.has(tokenId)) continue;
    const delta = accounting.tokenDeltaMap.get(tokenId) ?? 0n;
    const shownTokenOutflow = delta < 0n ? -delta : 0n;
    if (thirdPartyAtoms > shownTokenOutflow) {
      throw new Error(
        `Refusing contract call: outputs pay a third party ${thirdPartyAtoms} token atoms (${tokenId}), which exceeds the shown net token outflow (${shownTokenOutflow} atoms).`,
      );
    }
  }
}

function prepareWitnessEntry(rawWitness, supportedSchemes, label) {
  const { artifact, method: methodName, args: rawArgs = {} } = rawWitness;
  assertContractArtifact(artifact);
  const methodSpec = artifact.methods.find((m) => m.name === methodName);
  if (!methodSpec) {
    throw new Error(`${label}: Contract "${artifact.contract}" has no method "${methodName}".`);
  }
  if (artifact.kind === 'token' || methodSpec.invocation === 'mint') {
    throw new Error(`${label}: Mint artifact cannot be invoked as a spend witness.`);
  }
  const coercedArgs = coerceCallArgs(methodSpec, rawArgs, { supportedSchemes });
  const argStack = methodSpec.args.map((param) =>
    coercedArgs[param.name] === null
      ? signaturePlaceholderBytes(param)
      : encodeCallValue(param.type, coercedArgs[param.name], artifact.types),
  );
  const argInitialSizes = argStack.map((b) => b.length);
  const unsignedArgs = methodSpec.args.map((param) =>
    coercedArgs[param.name] === null
      ? new Uint8Array(0)
      : encodeCallValue(param.type, coercedArgs[param.name], artifact.types),
  );
  const scriptBytes = fromHex(methodSpec.scriptHex);
  const proofBytes = methodSpec.proof.map((p) => fromHex(p, 32));
  const root = artifact.policy.root.toLowerCase();
  const hasWalletFilledSig = methodSpec.args.some((param) => coercedArgs[param.name] === null);

  return {
    artifact,
    methodName,
    methodSpec,
    coercedArgs,
    argStack,
    argInitialSizes,
    unsignedArgs,
    scriptBytes,
    proofBytes,
    root,
    hasWalletFilledSig,
  };
}

function buildWalletFundingInput({ coin, script, sigArgs, transferRulesByRoot }) {
  if (coin.transferRulesRoot) {
    const rules = transferRulesByRoot.get(coin.transferRulesRoot);
    if (!rules) {
      throw new Error(
        `Unsupported transfer rules root ${coin.transferRulesRoot} on wallet token coin.`,
      );
    }
    return {
      kind: 'spend',
      prevTxid: fromHex(coin.txid, 32),
      prevIndex: coin.outIdx,
      sequence: U32_MAX,
      pathIndex: 0,
      witnesses: [
        {
          script: rules.scriptBytes,
          siblings: rules.proofBytes,
          arguments: [],
        },
        {
          script,
          siblings: [],
          arguments: sigArgs,
        },
      ],
    };
  }
  return {
    kind: 'spend',
    prevTxid: fromHex(coin.txid, 32),
    prevIndex: coin.outIdx,
    sequence: U32_MAX,
    pathIndex: 0,
    witnesses: [
      {
        script,
        siblings: [],
        arguments: sigArgs,
      },
    ],
  };
}

function walletCoinToResolvedCoin(coin) {
  const branches = coin.transferRulesRoot
    ? [coin.transferRulesRoot, coin.root.toLowerCase()]
    : [coin.root.toLowerCase()];
  const paths = coin.transferRulesRoot ? [[0, 1]] : [[0]];
  return {
    value: coin.value,
    branches,
    paths,
    ...(coin.tokenId ? { tokenId: coin.tokenId.toLowerCase() } : {}),
    ...(coin.stateRoot ? { stateRoot: coin.stateRoot.toLowerCase() } : {}),
  };
}

function artifactDescriptor(artifact) {
  const bindings = {};
  for (const b of artifact?.bindings ?? []) {
    if (b && typeof b.name === 'string' && (typeof b.value === 'string' || typeof b.value === 'boolean')) {
      bindings[b.name] = b.value;
    }
  }
  const methodScripts = {};
  for (const m of artifact?.methods ?? []) {
    if (m && typeof m.name === 'string' && typeof m.scriptHex === 'string') {
      methodScripts[m.name] = m.scriptHex.toLowerCase();
    }
  }
  return {
    contract: artifact.contract,
    ...(typeof artifact?.policy?.root === 'string'
      ? { root: artifact.policy.root.toLowerCase() }
      : {}),
    methods: (artifact.methods ?? []).map((m) => m.name),
    methodScripts,
    bindings,
  };
}

function serializeWitnessArgs(methodSpec, coercedArgs) {
  const out = {};
  for (const param of methodSpec?.args ?? []) {
    const val = coercedArgs?.[param.name];
    if (val === null || val === undefined) {
      out[param.name] = null;
    } else if (typeof val === 'bigint') {
      out[param.name] = val.toString();
    } else if (typeof val === 'boolean') {
      out[param.name] = val;
    } else if (val instanceof Uint8Array) {
      out[param.name] = toHex(val);
    } else if (typeof val === 'string') {
      out[param.name] = val;
    }
  }
  return out;
}

function toOutputSummaries(outputs) {
  return outputs.map((out, index) => ({
    index,
    value: out.value,
    ...(out.tokenId ? { tokenId: out.tokenId.toLowerCase() } : {}),
    ...(out.stateRoot ? { stateRoot: out.stateRoot.toLowerCase() } : {}),
    branches: (out.branches ?? []).map((b) => b.toLowerCase()),
    paths: (out.paths ?? []).map((p) => [...p]),
    ...(out.burn ? { burn: true } : {}),
  }));
}

async function resolveVerifiedTokenMetadataMap({
  intent,
  wallet,
  tokenIds,
  mintArtifactsByTokenId = new Map(),
}) {
  const result = {};
  const referencedIds = new Set();
  for (const rawTid of tokenIds) {
    const tid = typeof rawTid === 'string' ? rawTid.toLowerCase() : '';
    if (tid && /^[0-9a-f]{64}$/.test(tid) && tid !== '00'.repeat(32)) {
      referencedIds.add(tid);
    }
  }

  // 1. Always consult the wallet's own Chronik/node connection FIRST so page-supplied
  //    bundles can never override or shadow node-verified token metadata.
  if (typeof wallet?.resolveTokenMetadata === 'function') {
    for (const tid of referencedIds) {
      try {
        const resolved = await wallet.resolveTokenMetadata(tid);
        const sanitized = sanitizeVerifiedTokenMetadata(resolved);
        if (sanitized) {
          result[tid] = sanitized;
        }
      } catch {
        // Ignore unavailable metadata lookups; never fail a valid tx.
      }
    }
  }

  // 2. Fall back to cryptographically verified page-supplied token metadata bundles
  //    only for referenced tokens not already resolved from the wallet's own node.
  const verifyMintArtifact = (a) => {
    assertContractArtifact(a);
    if (a.source) {
      verifyArtifactSource(a);
    }
  };
  if (Array.isArray(intent.tokenMetadata)) {
    for (const rawBundle of intent.tokenMetadata) {
      const bundleTid =
        typeof rawBundle?.tokenId === 'string' ? rawBundle.tokenId.toLowerCase() : undefined;
      if (!bundleTid || result[bundleTid]) continue;
      if (referencedIds.size > 0 && !referencedIds.has(bundleTid)) continue;
      const verified = verifyCryptographicTokenMetadataBundle(rawBundle, {
        fallbackMintArtifact: mintArtifactsByTokenId.get(bundleTid),
        verifyArtifact: verifyMintArtifact,
      });
      if (verified) {
        result[verified.tokenId] = verified.metadata;
      }
    }
  }

  return result;
}

function collectContractFundingFlow({
  outputs,
  contractRoot,
  ownsRoot,
  tokenRulesByTokenId,
}) {
  let lockedInContractXpiAtoms = 0n;
  const lockedTokenMap = new Map();
  const lockedOutputs = [];
  let thirdPartyNativeOutAtoms = 0n;
  const thirdPartyTokenMap = new Map();

  for (let index = 0; index < outputs.length; index++) {
    const out = outputs[index];
    if (out.burn) continue;
    if (isWalletOwnedCoin(out, ownsRoot, tokenRulesByTokenId)) continue;
    const excluded = [];
    const rules = out.tokenId
      ? tokenRulesByTokenId?.get(out.tokenId.toLowerCase())?.toLowerCase()
      : undefined;
    if (rules) excluded.push(rules);
    if (out.tokenId && !rules) {
      // StandardTransferRules is also excluded when checking whether a newly funded
      // token output locks into contractRoot under [StandardTransferRules, contractRoot].
      excluded.push(UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT);
    }
    for (const b of out.branches ?? []) {
      if (typeof b === 'string' && ownsRoot(b)) excluded.push(b);
    }
    const lockedInContract = isContractContinuationOutput(out, [contractRoot], excluded);
    if (lockedInContract) {
      lockedOutputs.push({
        index,
        value: out.value,
        ...(out.tokenId ? { tokenId: out.tokenId.toLowerCase() } : {}),
        ...(out.stateRoot ? { stateRoot: out.stateRoot.toLowerCase() } : {}),
        branches: (out.branches ?? []).map((b) => b.toLowerCase()),
        paths: (out.paths ?? []).map((p) => [...p]),
      });
    }
    if (out.tokenId) {
      const tid = out.tokenId.toLowerCase();
      if (lockedInContract) {
        lockedTokenMap.set(tid, (lockedTokenMap.get(tid) ?? 0n) + out.value);
      } else if (out.value > 0n) {
        thirdPartyTokenMap.set(tid, (thirdPartyTokenMap.get(tid) ?? 0n) + out.value);
      }
    } else if (lockedInContract) {
      lockedInContractXpiAtoms += out.value;
    } else if (out.value > 0n) {
      thirdPartyNativeOutAtoms += out.value;
    }
  }

  const lockedInContractTokens = [...lockedTokenMap.entries()]
    .filter(([, v]) => v > 0n)
    .map(([tokenId, value]) => ({ tokenId, value }));
  return {
    lockedInContractXpiAtoms,
    lockedInContractTokens,
    lockedOutputs,
    thirdPartyNativeOutAtoms,
    thirdPartyTokenOutCount: thirdPartyTokenMap.size,
    thirdPartyTokensOut: [...thirdPartyTokenMap].map(([tokenId, value]) => ({ tokenId, value })),
  };
}

function collectReferencedTokenIds({
  artifact,
  preparedInputs = [],
  mintInputs = [],
  outputs = [],
  tokenDeltas = [],
}) {
  const ids = new Set();
  const addHex32 = (v) => {
    if (typeof v === 'string' && /^[0-9a-f]{64}$/i.test(v)) {
      const lower = v.toLowerCase();
      if (lower !== '00'.repeat(32)) ids.add(lower);
    }
  };
  for (const d of tokenDeltas) addHex32(d.tokenId);
  for (const o of outputs) addHex32(o.tokenId);
  for (const m of mintInputs) addHex32(m.tokenId);
  const addArtifactBindings = (art) => {
    for (const b of art?.bindings ?? []) {
      if (b?.type === 'TokenId' || b?.name === 'nft_token' || b?.name === 'quote_token') {
        addHex32(b.value);
      }
    }
  };
  addArtifactBindings(artifact);
  for (const pi of preparedInputs) {
    addHex32(pi.coin?.tokenId);
    for (const w of pi.witnesses ?? []) {
      addArtifactBindings(w.artifact);
    }
  }
  return ids;
}

/**
 * Prepare and locally verify a `kind: 'contractCall'` intent:
 * 1. Authenticates every `lotus/contract-artifact/2` artifact (top-level, per-input witness, and mintInput).
 * 2. Fetches EVERY contract input coin directly from Vase's own node/Chronik connection,
 *    ignoring any `coin` object supplied by the requesting page.
 * 3. Plans unified multi-input covenant spends, token mints (`mintInputs`), required wallet funding
 *    outpoints (`requiredWalletOutpoints`), wallet token funding + token change
 *    (by the token-output rule `[R, X]` / `[[0, 1]]`), native XPI funding, state outputs,
 *    and read-only inputs (`intent.reads`).
 * 4. Runs every compiled `walletCheck` AND executes EVERY spent branch (plus any spent
 *    token transfer-rules branch) in the P03 compiler VM + C12a deferred checks; fails closed
 *    before approval if any check or VM run fails.
 * 5. Computes exact net XPI and token deltas from the built transaction and refuses any
 *    request whose outputs would pay a third party more than the shown net change.
 *
 * A token without rules can also be held under the standard rules, and anybody can send the user
 * such coins. Which of the two forms a payment takes is this wallet's choice, but a contract may accept
 * only one of them. So when a contract refuses the call, the tokens are tried in the other form: one of
 * them, then two, and so on. What gets the call further is kept.
 *
 * Other transfer rules can keep the tokens from the user: a stranger's, or the vesting of the token's
 * team. So the first attempt never puts them on the user's tokens. They are the other form of a token
 * only when they cannot take anything: the user's own coins under these rules pay alone, or the rules
 * themselves (or the mint) refuse the call without them and all coins of the token are under them.
 */
export async function prepareVerifiedContractCall(call) {
  let wantedTokenRules = new Map();
  let combinationsLeft = MAX_TOKEN_COMBINATIONS;
  const proofs = new Map();
  const tokenHasRules = (tokenId, rules) => {
    const key = `${tokenId}:${rules}`.toLowerCase();
    if (!proofs.has(key)) {
      proofs.set(
        key,
        rules.toLowerCase() === UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT ||
          (call.wallet.tokenHasTransferRules?.(tokenId, rules) ?? false),
      );
    }
    return proofs.get(key);
  };
  const attempt = async (wanted) => {
    const chosenTokenRules = new Map();
    try {
      const prepared = await prepareContractCall({ ...call, wantedTokenRules: wanted, chosenTokenRules, tokenHasRules });
      return { prepared };
    } catch (error) {
      const otherForms = [];
      for (const [tokenId, { rules, own }] of error?.refusedAt ? chosenTokenRules : []) {
        const useOwn = own && (own.alone || (own.demanded && (await tokenHasRules(tokenId, own.rules))));
        otherForms.push([tokenId, rules ? undefined : useOwn ? own.rules : UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT]);
      }
      return { error, otherForms, refusedAt: error?.refusedAt };
    }
  };
  const first = await attempt(wantedTokenRules);
  let last = first;
  let progress = true;
  while (last.refusedAt && progress) {
    progress = false;
    for (const tokens of subsetsBySize(last.otherForms)) {
      if (tokens.length > 1 && combinationsLeft-- <= 0) break;
      const wanted = new Map([...wantedTokenRules, ...tokens]);
      const next = await attempt(wanted);
      if (next.prepared || (next.refusedAt && isFurther(next.refusedAt, last.refusedAt))) {
        wantedTokenRules = wanted;
        last = next;
        progress = true;
        break;
      }
    }
  }
  if (last.prepared) return last.prepared;
  throw first.error;
}

/** Every combination of six tokens. A page whose contract always refuses must not hang the wallet. */
const MAX_TOKEN_COMBINATIONS = 64;

function* subsetsBySize(items) {
  const pick = function* (from, size) {
    if (size === 0) yield [];
    for (let i = from; i <= items.length - size && size > 0; i++) {
      for (const rest of pick(i + 1, size - 1)) yield [items[i], ...rest];
    }
  };
  for (let size = 1; size <= items.length; size++) yield* pick(0, size);
}

/**
 * The outputs with one coin of the token without rules: each coin in turn, and one more coin. Real rules
 * refuse all of them. A script can demand a branch for some coins only.
 */
function outputsWithAFreeCoin(outputs, tokenId) {
  const free = { branches: ['01'.repeat(32)], paths: [[0]] };
  const coins = outputs.flatMap((out, k) => (out.tokenId?.toLowerCase() === tokenId && !out.burn && out.value > 0n ? [k] : []));
  const divisible = coins.find((k) => outputs[k].value > 1n);
  const oneMore = outputs.map((out, k) => (k === divisible ? { ...out, value: out.value - 1n } : out));
  return [
    ...coins.map((k) => outputs.map((out, i) => (i === k ? { ...out, ...free } : out))),
    ...(coins.length > 0 ? [[...oneMore, { ...outputs[coins[0]], ...free, value: 1n }]] : []),
  ];
}

/** Compares two `refusedAt`: [contract run, input, witness, byte of the script]. */
function isFurther(a, b) {
  const i = a.findIndex((n, k) => n !== b[k]);
  return i >= 0 && a[i] > b[i];
}

/**
 * One attempt of `prepareVerifiedContractCall`. `wantedTokenRules` holds the form to use for a token
 * (`undefined`: without rules). `chosenTokenRules` returns the form used for every token whose
 * outputs this wallet writes, as `rules`. `own` holds other rules that the user's coins carry: `alone`
 * when no other coins of the token are in the call, `demanded` when a script refuses the call without them.
 * An error of a contract that refused has `refusedAt`: how far the call got.
 */
async function prepareContractCall({
  intent,
  caip2,
  wallet,
  originSigner,
  requestingOrigin,
  wantedTokenRules,
  chosenTokenRules,
  tokenHasRules,
}) {
  const { artifact, method: methodName } = intent;

  // Always authenticate the top-level artifact against its embedded source & policy root.
  assertContractArtifact(artifact);

  const methodSpec = artifact.methods.find((m) => m.name === methodName);
  if (!methodSpec) {
    throw new Error(`Contract "${artifact.contract}" has no method "${methodName}".`);
  }

  const contractRoot = artifact.policy.root.toLowerCase();
  const provenance = extractProvenance(artifact, methodName);
  const originIdentityRoots = new Set();
  if (
    originSigner &&
    typeof originSigner.pubkey === 'string' &&
    /^[0-9a-f]{64}$/i.test(originSigner.pubkey)
  ) {
    const idPubBytes = fromHex(originSigner.pubkey.toLowerCase(), 32);
    const idChain = wallet.chain ?? LOTUS_REGTEST;
    originIdentityRoots.add(toHex(lotusBranchLeaf(idChain, lotusHolderWalletProgram(idPubBytes))));
    originIdentityRoots.add(
      toHex(lotusBranchLeaf(idChain, lotusKeyhashProgram(lotusKeyhash(idPubBytes)))),
    );
  }
  const ownsRoot = (root) => {
    const normalized = typeof root === 'string' ? root.toLowerCase() : '';
    if (!normalized) return false;
    if (originIdentityRoots.has(normalized)) return true;
    return typeof wallet.ownsBranchRoot === 'function' ? wallet.ownsBranchRoot(normalized) : false;
  };
  const originSignerPubHex =
    originSigner &&
    typeof originSigner.pubkey === 'string' &&
    /^[0-9a-f]{64}$/i.test(originSigner.pubkey)
      ? originSigner.pubkey.toLowerCase()
      : undefined;
  const ownsPubKey = (pubkeyHex) => {
    const normalized = typeof pubkeyHex === 'string' ? pubkeyHex.toLowerCase() : '';
    if (!normalized || !/^[0-9a-f]{64}$/.test(normalized)) return false;
    if (originSignerPubHex && normalized === originSignerPubHex) return true;
    if (typeof wallet.ownsSigningPublicKey === 'function') {
      return wallet.ownsSigningPublicKey(normalized, requestingOrigin);
    }
    return (
      typeof wallet.primaryPublicKeyHex === 'string' &&
      wallet.primaryPublicKeyHex.toLowerCase() === normalized
    );
  };

  const contractInputs = intent.contractInputs ?? [];
  const normalizedReads = normalizeReadInputs(intent.reads);
  const normalizedRequiredWalletOutpoints = normalizeReadInputs(intent.requiredWalletOutpoints).map(
    (r) => ({ txid: r.prevTxid, outIdx: r.prevIndex }),
  );
  const supportedSchemes = resolveWalletSupportedSchemes(wallet);
  const resolvedMintInputs = resolveMintInputs(intent.mintInputs, supportedSchemes);

  if (contractInputs.length === 0 && normalizedReads.length > 0 && resolvedMintInputs.length === 0) {
    throw new Error('Read-only inputs require spending a contract input or minting a token.');
  }

  // Legacy mock fallback: when a wallet lacks co-funding support, use planOutputs/sendOutputs.
  // Real LotusWallet instances flow through the unified pipeline below so no-input contractCalls
  // select/sign StandardTransferRules token coins, support mintInputs/requiredWalletOutpoints,
  // preserve multi-branch outputs ([R, orderRoot]), and run full P03 VM verification before user approval.
  const canUseUnifiedFunding =
    typeof wallet.planCoFundedInputs === 'function' &&
    typeof wallet.signAndBroadcastCoFundedTransaction === 'function';

  // Path A (legacy fallback): Deploy / fund contract call without co-funding support
  if (contractInputs.length === 0 && !canUseUnifiedFunding) {
    const resolvedOutputs = (intent.outputs ?? []).map((o) => resolveOutputSpec(o, wallet, caip2));
    if (resolvedOutputs.length === 0) {
      throw new Error('Contract call without contractInputs must specify at least one output to fund.');
    }

    const needsCoFundedFundPath =
      resolvedMintInputs.length > 0 ||
      normalizedRequiredWalletOutpoints.length > 0 ||
      resolvedOutputs.some((o) => Boolean(o.stateRoot) || o.branches.length > 1 || o.paths.length > 1);

    if (needsCoFundedFundPath) {
      throw new Error('Active wallet does not support co-funded mint or stateful fund calls.');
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
    const tokenDeltaMap = new Map();
    for (const o of resolvedOutputs) {
      const toWallet = isWalletOwnedCoin(o, ownsRoot);
      if (o.tokenId) {
        if (!toWallet) {
          tokenDeltaMap.set(o.tokenId, (tokenDeltaMap.get(o.tokenId) ?? 0n) - o.value);
        }
      } else if (!toWallet) {
        xpiOutAtoms += o.value;
      }
    }
    const xpiDeltaAtoms = -(xpiOutAtoms + fundPlan.fee);
    const tokenDeltas = [...tokenDeltaMap.entries()]
      .filter(([, delta]) => delta !== 0n)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([tokenId, deltaAtoms]) => ({ tokenId, deltaAtoms }));

    assertTradePreviewMatchesBuiltTx({
      tradePreview: intent.tradePreview,
      caip2,
      xpiDeltaAtoms,
      feeAtoms: fundPlan.fee,
      tokenDeltaMap,
    });

    const fundFlow = collectContractFundingFlow({
      outputs: resolvedOutputs,
      contractRoot,
      ownsRoot,
      tokenRulesByTokenId: new Map(),
    });
    const referencedTokenIds = collectReferencedTokenIds({
      artifact,
      outputs: resolvedOutputs,
      tokenDeltas,
    });
    const tokenMetadataById = await resolveVerifiedTokenMetadataMap({
      intent,
      wallet,
      tokenIds: referencedTokenIds,
    });
    const derivationInput = {
      contractName: artifact.contract,
      methodName,
      contractRoot,
      artifact: artifactDescriptor(artifact),
      executedWitnesses: [],
      mintInputs: [],
      contractInputCount: 0,
      mode: 'fund',
      xpiDeltaAtoms,
      feeAtoms: fundPlan.fee,
      contractContinuationAtoms: fundFlow.lockedInContractXpiAtoms,
      tokenDeltas,
      lockedInContractXpiAtoms: fundFlow.lockedInContractXpiAtoms,
      lockedInContractTokens: fundFlow.lockedInContractTokens,
      txOutputs: toOutputSummaries(resolvedOutputs),
      lockedOutputs: fundFlow.lockedOutputs,
      ownsRoot,
      ownsPubKey,
      thirdPartyNativeOutAtoms: fundFlow.thirdPartyNativeOutAtoms,
      thirdPartyTokenOutCount: fundFlow.thirdPartyTokenOutCount,
      thirdPartyTokensOut: fundFlow.thirdPartyTokensOut,
      tokenMetadataById,
    };
    const actionSummary = deriveContractCallActionSummary(derivationInput);

    return {
      summary: {
        contractName: artifact.contract,
        methodName,
        contractRoot,
        branchRoots: [contractRoot],
        methods: [methodName],
        contractInputCount: 0,
        mintInputCount: 0,
        mode: 'fund',
        feeAtoms: fundPlan.fee,
        maxFeeAtoms,
        xpiDeltaAtoms,
        contractSpendAtoms: 0n,
        contractContinuationAtoms: fundFlow.lockedInContractXpiAtoms,
        readCount: 0,
        tokenDeltas,
        tokenMetadataById,
        actionTitle: actionSummary.actionTitle,
        contractDetailLabel: actionSummary.contractDetailLabel,
        nftTokenIds: [...actionSummary.nftTokenIds],
        terms: deriveContractCallTerms(derivationInput, actionSummary.actionTitle),
        walletChecks: { total: 0, passed: 0, checks: [] },
        vmVerified: true,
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

  // Path B: Unified single-input, multi-input, mint-carrying & no-input covenant spend
  if (contractInputs.length > MAX_CONTRACT_INPUTS) {
    throw new Error(`Contract call supports at most ${MAX_CONTRACT_INPUTS} contractInputs.`);
  }
  if (contractInputs.length + resolvedMintInputs.length + normalizedReads.length > LOTUS_MAX_INPUTS) {
    throw new Error(
      `Total inputs (${contractInputs.length + resolvedMintInputs.length}) plus read inputs (${normalizedReads.length}) exceeds the C06 cap of ${LOTUS_MAX_INPUTS}.`,
    );
  }

  const chainId = wallet.chainId;
  if (typeof chainId !== 'string' || !/^[0-9a-f]{64}$/.test(chainId)) {
    throw new Error('Active wallet is missing a valid 32-byte Lotus chainId.');
  }
  const chainIdBytes = fromHex(chainId, 32);
  const lotusLock = decodeLotusLock(intent.lock ?? 0n);
  const lotusReads = normalizedReads.map((r) => ({
    txid: fromHex(r.prevTxid, 32),
    index: r.prevIndex,
  }));

  const hasPerInputSpend = contractInputs.some((ci) => ci.spend !== undefined);
  const mustResolveFromChain =
    wallet.canResolveChainCoins !== false && typeof wallet.resolveInputCoin === 'function';
  if (!mustResolveFromChain && (contractInputs.length > 1 || hasPerInputSpend)) {
    throw new Error('Active wallet cannot fetch input coins from its own node connection.');
  }

  // Build known transfer rules witnesses (StandardTransferRules + any zero-arg witness artifact in this call).
  const transferRulesByRoot = new Map();
  const stdRules = getStandardTransferRulesWitness();
  transferRulesByRoot.set(stdRules.root, stdRules);

  // Step 1: Validate & authenticate every contract input's witnesses, and fetch every coin from chain.
  const preparedInputs = [];
  const allMethodNames = new Set();
  const tokenRulesByTokenId = new Map();
  // Other rules on coins that the user owns and the page listed, by token.
  const listedTokenRules = new Map();

  for (let i = 0; i < contractInputs.length; i++) {
    const rawInput = contractInputs[i];
    // Canonical browser-connect/1 outpoints use display/node RPC txid byte order;
    // convert to internal wire/digest byte order for Chronik lookup and wire encoding.
    const displayInputTxid = toHex(fromHex(rawInput.prevTxid, 32));
    const normalizedInputTxid = rpcTxidToWireHex(displayInputTxid);
    const prevIndex = rawInput.prevIndex;
    if (
      typeof prevIndex !== 'number' ||
      !Number.isSafeInteger(prevIndex) ||
      prevIndex < 0 ||
      prevIndex > U32_MAX
    ) {
      throw new Error(`Invalid prevIndex at contractInputs[${i}].`);
    }
    const sequence = rawInput.sequence ?? U32_MAX;
    if (sequence !== U32_MAX && (sequence & ~0x40ffff) !== 0) {
      throw new Error(`Invalid P01 sequence bits at contractInputs[${i}].`);
    }

    let spendPath;
    let witnesses;
    if (rawInput.spend !== undefined) {
      const rawPath = rawInput.spend.path;
      const rawWitnesses = rawInput.spend.witnesses;
      if (
        !Array.isArray(rawPath) ||
        rawPath.length === 0 ||
        !Array.isArray(rawWitnesses) ||
        rawWitnesses.length !== rawPath.length
      ) {
        throw new Error(
          `Invalid spend specification at contractInputs[${i}]: path and witnesses must have matching non-empty lengths.`,
        );
      }
      spendPath = [...rawPath];
      witnesses = rawWitnesses.map((w, j) =>
        prepareWitnessEntry(w, supportedSchemes, `contractInputs[${i}].spend.witnesses[${j}]`),
      );
    } else {
      witnesses = [
        prepareWitnessEntry(
          { artifact, method: methodName, args: intent.args ?? {} },
          supportedSchemes,
          `contractInputs[${i}]`,
        ),
      ];
      spendPath = null;
    }

    for (const w of witnesses) {
      allMethodNames.add(w.methodName);
      if (w.methodSpec.args.length === 0 && !transferRulesByRoot.has(w.root)) {
        transferRulesByRoot.set(w.root, {
          root: w.root,
          artifact: w.artifact,
          methodSpec: w.methodSpec,
          scriptBytes: w.scriptBytes,
          proofBytes: w.proofBytes,
        });
      }
    }

    // Fetch coin from Vase's own node/Chronik connection; NEVER trust rawInput.coin when node connection exists!
    let resolvedCoin;
    if (mustResolveFromChain) {
      const hintRoots = witnesses.map((w) => w.root);
      const chainCoin = await wallet.resolveInputCoin(normalizedInputTxid, prevIndex, hintRoots);
      if (!chainCoin) {
        throw new Error(
          `Contract input ${displayInputTxid}:${prevIndex} was not found on chain.`,
        );
      }
      resolvedCoin = normalizeCoinOutput(chainCoin);
      // The site made its outputs from the value it states. What the coin holds beyond that is in no
      // output, so the user would lose it: XPI as part of the fee, tokens for good.
      const statedValue = rawInput.coin?.value;
      if (statedValue !== undefined && resolvedCoin.value > BigInt(statedValue)) {
        throw new Error(
          `The coin at contractInputs[${i}] holds ${resolvedCoin.value} units, and the site says ${statedValue}. The difference would be lost.`,
        );
      }
    } else {
      if (!rawInput.coin) {
        throw new Error(
          `contractInputs[${i}].coin must be provided when no node coin resolver is configured.`,
        );
      }
      resolvedCoin = resolveOutputSpec(rawInput.coin, wallet, caip2);
    }

    if (resolvedCoin.burn) {
      throw new Error(`Burn output at contractInputs[${i}] cannot be spent as a contract input.`);
    }

    // Verify selected path and every witness root + MAST proof against the chain-fetched coin!
    let pathIndex;
    let resolvedPath;
    if (spendPath !== null) {
      pathIndex = resolvedCoin.paths.findIndex(
        (p) => p.length === spendPath.length && p.every((val, k) => val === spendPath[k]),
      );
      if (pathIndex < 0) {
        throw new Error(
          `Resolved coin policy mismatch at contractInputs[${i}]: spend path [${spendPath.join(',')}] is not present on the chain coin.`,
        );
      }
      resolvedPath = spendPath;
    } else {
      const branchIndex = resolvedCoin.branches.indexOf(witnesses[0].root);
      if (branchIndex < 0) {
        throw new Error('Resolved coin policy mismatch: contract root not in coin branches.');
      }
      pathIndex = resolvedCoin.paths.findIndex((p) => p.length === 1 && p[0] === branchIndex);
      if (pathIndex < 0) {
        throw new Error('Resolved coin policy mismatch: missing single-branch spend path.');
      }
      resolvedPath = [branchIndex];
    }

    for (let j = 0; j < witnesses.length; j++) {
      const branchIdx = resolvedPath[j];
      const expectedRoot = resolvedCoin.branches[branchIdx];
      if (!expectedRoot) {
        throw new Error(
          `Resolved coin policy mismatch at contractInputs[${i}]: branch index ${branchIdx} out of range.`,
        );
      }
      if (witnesses[j].root !== expectedRoot) {
        throw new Error(
          `Resolved coin policy mismatch at contractInputs[${i}].spend.witnesses[${j}]: artifact root ${witnesses[j].root} does not match chain coin branch[${branchIdx}] (${expectedRoot}).`,
        );
      }
      const computedRoot = toHex(
        branchRootHash(branchLeafHash(witnesses[j].scriptBytes), witnesses[j].proofBytes),
      );
      if (computedRoot !== expectedRoot) {
        throw new Error(
          `MAST proof mismatch at contractInputs[${i}].spend.witnesses[${j}].`,
        );
      }
    }

    // Track token transfer rules root only when wallet owns the other branch or one
    // branch is UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT (shared B9 rule). Other rules are kept apart: the
    // page can send the user a coin under rules of its own and list it here.
    const inferredTokenRules = inferTokenTransferRulesRoot(
      resolvedCoin,
      ownsRoot,
      UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
    );
    if (inferredTokenRules) {
      const standard = inferredTokenRules === UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT;
      (standard ? tokenRulesByTokenId : listedTokenRules).set(resolvedCoin.tokenId, inferredTokenRules);
    }

    preparedInputs.push({
      prevTxid: normalizedInputTxid,
      prevIndex,
      sequence,
      coin: resolvedCoin,
      pathIndex,
      path: resolvedPath,
      witnesses,
    });
  }

  const baseOutpoints = assertUniqueOutpoints(
    preparedInputs.map((p) => ({ prevTxid: p.prevTxid, prevIndex: p.prevIndex })),
    normalizedReads,
  );

  // Build spentContractRoots ONLY from branches whose code actually executes on each
  // chain-verified spent input's chosen spendPath (excluding transfer-rules and wallet-owned roots).
  const spentRootExclusions = new Set([
    UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
    ...tokenRulesByTokenId.values(),
  ]);
  for (const pi of preparedInputs) {
    for (const idx of pi.path) {
      const b = pi.coin.branches[idx];
      if (typeof b === 'string' && ownsRoot(b)) {
        spentRootExclusions.add(b.toLowerCase());
      }
    }
  }
  const allSpentContractRoots = collectExecutedSpentContractRoots(
    preparedInputs.map((pi) => ({
      branches: pi.coin.branches,
      spendPath: pi.path,
    })),
    spentRootExclusions,
  );
  if (allMethodNames.size === 0) {
    allMethodNames.add(methodName);
  }

  // Also check wallet's known token coins for transferRulesRoot so outputs with `{ recipient, asset }`
  // obey the token-output rule even when the token comes solely from wallet funding coins.
  // NEVER infer transfer rules from attacker-supplied intent.outputs[].branches.
  // The wallet's coins may all come from a stranger, so this call can prove them wrong: real rules are
  // on every path of every contract coin of the token that has a value, and in the mint script that
  // demands them.
  const contractCoinsOf = (tid) =>
    preparedInputs.map(({ coin }) => coin).filter((coin) => coin.tokenId?.toLowerCase() === tid && coin.value > 0n);
  const mintsOf = (tid) => resolvedMintInputs.filter((m) => m.tokenId.toLowerCase() === tid);
  const contradictedByThisCall = (tid, rules) =>
    contractCoinsOf(tid).some(
      ({ branches, paths }) => !paths.every((path) => path.some((i) => branches[i]?.toLowerCase() === rules)),
    ) || mintsOf(tid).some((m) => !toHex(m.scriptBytes).includes(rules));
  const requestedTokenOutputs = (intent.outputs ?? []).flatMap((out) => {
    const rawAsset = out?.asset ?? out?.tokenId;
    return rawAsset ? [{ out, tid: parseLotusTokenAsset(rawAsset, caip2).tokenId }] : [];
  });
  // Coins under transfer rules can pay only when every output of the token may carry those rules.
  const tokenRulesFit = (tid, rules) =>
    (!wantedTokenRules.has(tid) || wantedTokenRules.get(tid) === rules) &&
    (!rules ||
      (!contradictedByThisCall(tid, rules) &&
        requestedTokenOutputs.every(
          (o) => o.tid !== tid || !o.out.branches || o.out.branches.some((b) => b.toLowerCase() === rules),
        )));
  for (const { out: rawOut, tid } of requestedTokenOutputs) {
    if (rawOut.branches || !rawOut.recipient || tokenRulesByTokenId.has(tid) || chosenTokenRules.has(tid)) continue;
    const requested = requestedTokenOutputs.reduce((sum, o) => (o.tid === tid ? sum + BigInt(o.out.value) : sum), 0n);
    const supplied = contractCoinsOf(tid).reduce((sum, coin) => sum + coin.value, 0n);
    const missing = mintsOf(tid).length > 0 ? 0n : requested - supplied;
    const carried = (
      await wallet.resolveTokenTransferRulesRoot?.(tid, missing, (rules) => tokenRulesFit(tid, rules))
    )?.toLowerCase();
    let rules = carried === UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT ? carried : undefined;
    let own;
    if (!rules) {
      // Coins without rules that pay a part would come under these rules too.
      const other = missing > 0n ? carried : (listedTokenRules.get(tid) ?? carried);
      if (other && !contradictedByThisCall(tid, other)) {
        const asUsers = new Map([[tid, other]]);
        const alone =
          mintsOf(tid).length === 0 && contractCoinsOf(tid).every((coin) => isWalletOwnedCoin(coin, ownsRoot, asUsers));
        own = { rules: other, alone, demanded: false };
        if (wantedTokenRules.get(tid) === other) rules = other;
      }
    }
    if (rules && !contradictedByThisCall(tid, rules)) tokenRulesByTokenId.set(tid, rules);
    chosenTokenRules.set(tid, { rules: tokenRulesByTokenId.get(tid), own });
  }

  // Step 2: Resolve requested outputs (applying token-output rule for recipient token outputs).
  const resolvedOutputs = (intent.outputs ?? []).map((o) =>
    resolveOutputSpec(o, wallet, caip2, tokenRulesByTokenId),
  );
  if (resolvedOutputs.length === 0) {
    throw new Error(
      contractInputs.length === 0
        ? 'Contract call without contractInputs must specify at least one output to fund.'
        : 'Contract call must specify at least one output.',
    );
  }

  // Step 3: Compute native & token input/output balances and deficits.
  let contractInNative = 0n;
  const contractInTokens = new Map();
  for (const pi of preparedInputs) {
    if (pi.coin.tokenId) {
      contractInTokens.set(
        pi.coin.tokenId,
        (contractInTokens.get(pi.coin.tokenId) ?? 0n) + pi.coin.value,
      );
    } else {
      contractInNative += pi.coin.value;
    }
  }

  let requestedOutNative = 0n;
  const requestedOutTokens = new Map();
  for (const out of resolvedOutputs) {
    if (out.tokenId) {
      requestedOutTokens.set(out.tokenId, (requestedOutTokens.get(out.tokenId) ?? 0n) + out.value);
    } else {
      requestedOutNative += out.value;
    }
  }

  const mintedTokenIds = new Set(resolvedMintInputs.map((m) => m.tokenId));
  const tokenDeficits = new Map();
  for (const [tokenId, needed] of requestedOutTokens.entries()) {
    if (mintedTokenIds.has(tokenId)) continue;
    const suppliedByContracts = contractInTokens.get(tokenId) ?? 0n;
    if (needed > suppliedByContracts) {
      tokenDeficits.set(tokenId, needed - suppliedByContracts);
    }
  }

  const nativeDeficitAtoms =
    requestedOutNative > contractInNative ? requestedOutNative - contractInNative : 0n;
  const nativeSurplusAtoms =
    contractInNative > requestedOutNative ? contractInNative - requestedOutNative : 0n;

  // The fee and the final transaction must use the same rules for token change.
  const tokenChangeRules = (tc) => tc.transferRulesRoot ?? tokenRulesByTokenId.get(tc.tokenId);

  // Step 4: Exact fee calculation function for any wallet funding shape.
  const feeForFundingShape = ({
    walletTokenCoins = [],
    walletNativeCount = 0,
    hasNativeChange = false,
    tokenChanges = [],
    rate,
  }) => {
    const numInputs =
      preparedInputs.length + resolvedMintInputs.length + walletTokenCoins.length + walletNativeCount;
    if (numInputs + normalizedReads.length > LOTUS_MAX_INPUTS) {
      throw new Error(
        `Total inputs (${numInputs}) plus read inputs (${normalizedReads.length}) exceeds the C06 cap of ${LOTUS_MAX_INPUTS}.`,
      );
    }

    const probeTokenChangeOutputs = tokenChanges.map((tc) => {
      const rulesRoot = tokenChangeRules(tc);
      return {
        value: tc.value,
        tokenId: fromHex(tc.tokenId, 32),
        branches: rulesRoot ? [fromHex(rulesRoot, 32), ZERO_32] : [ZERO_32],
        paths: rulesRoot ? [[0, 1]] : [[0]],
      };
    });
    const probeOutputs = [
      ...resolvedOutputs.map(toLotusOutput),
      ...probeTokenChangeOutputs,
      ...(hasNativeChange ? [{ value: 0n, branches: [ZERO_32], paths: [[0]] }] : []),
    ];
    const numOutputs = probeOutputs.length;
    const totalTokenOutputCount =
      resolvedOutputs.filter((o) => Boolean(o.tokenId)).length + tokenChanges.length;

    const probeWalletOutpoints = makeProbeWalletOutpoints(
      walletTokenCoins.length + walletNativeCount,
      baseOutpoints,
    );
    const probeContractInputs = preparedInputs.map((pi) => ({
      kind: 'spend',
      prevTxid: fromHex(pi.prevTxid, 32),
      prevIndex: pi.prevIndex,
      sequence: pi.sequence,
      pathIndex: pi.pathIndex,
      witnesses: pi.witnesses.map((w) => ({
        script: w.scriptBytes,
        siblings: w.proofBytes,
        arguments: w.argStack,
      })),
    }));
    const probeTokenInputs = walletTokenCoins.map((tc, idx) =>
      buildWalletFundingInput({
        coin: {
          txid: toHex(probeWalletOutpoints[idx].prevTxid),
          outIdx: probeWalletOutpoints[idx].prevIndex,
          transferRulesRoot: tc.transferRulesRoot,
        },
        script: DUMMY_KEYHASH_PROGRAM,
        sigArgs: [ZERO_SIG, ZERO_32],
        transferRulesByRoot,
      }),
    );
    const probeNativeInputs = Array.from({ length: walletNativeCount }, (_, idx) => {
      const op = probeWalletOutpoints[walletTokenCoins.length + idx];
      return {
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
      };
    });

    const probeMintInputs = resolvedMintInputs.map((m) => ({
      kind: 'mint',
      tokenId: fromHex(m.tokenId, 32),
      witness: {
        script: m.scriptBytes,
        siblings: m.proofBytes,
        arguments: m.argStack,
      },
    }));

    const wireBytes = encodeLotusTransaction(LOTUS_REGTEST, {
      lock: lotusLock,
      inputs: [...probeContractInputs, ...probeTokenInputs, ...probeNativeInputs, ...probeMintInputs],
      ...(lotusReads.length > 0 ? { reads: lotusReads } : {}),
      outputs: probeOutputs,
    }).length;

    const walletKeyhashCu = staticInvocationCu(
      DUMMY_KEYHASH_PROGRAM,
      [64, 32],
      numInputs,
      numOutputs,
    );
    const costInputs = [
      ...preparedInputs.map((pi) => ({
        kind: 'spend',
        scriptCosts: pi.witnesses.map((w) =>
          staticInvocationCu(w.scriptBytes, w.argInitialSizes, numInputs, numOutputs),
        ),
      })),
      ...walletTokenCoins.map((tc) => {
        if (tc.transferRulesRoot) {
          const rules = transferRulesByRoot.get(tc.transferRulesRoot);
          const rulesCu = staticInvocationCu(rules.scriptBytes, [], numInputs, numOutputs);
          return { kind: 'spend', scriptCosts: [rulesCu, walletKeyhashCu] };
        }
        return { kind: 'spend', scriptCosts: [walletKeyhashCu] };
      }),
      ...Array.from({ length: walletNativeCount }, () => ({
        kind: 'spend',
        scriptCosts: [walletKeyhashCu],
      })),
      ...resolvedMintInputs.map((m) => ({
        kind: 'mint',
        scriptCosts: [
          staticInvocationCu(m.scriptBytes, m.argInitialSizes, numInputs, numOutputs),
        ],
      })),
    ];

    return feeRequirement(
      {
        wireBytes,
        inputs: costInputs,
        outputs: probeOutputs.map((o) => ({ burn: Boolean(o.burn) })),
      },
      totalTokenOutputCount,
      { parameters: rate },
    ).requiredFeeAtoms;
  };

  // Step 5: Plan wallet funding (token coins + native XPI coins) or pure contract spend.
  const isSingleInputSurplusSpend =
    preparedInputs.length === 1 &&
    resolvedMintInputs.length === 0 &&
    normalizedRequiredWalletOutpoints.length === 0 &&
    !hasPerInputSpend &&
    tokenDeficits.size === 0 &&
    nativeSurplusAtoms > 0n;

  let selectedCoins = [];
  let tokenChanges = [];
  let changeRoot = '';
  let changeAtoms = 0n;
  let feeAtoms = 0n;
  let activeChain = wallet.chainDescriptor ?? { ...LOTUS_REGTEST, chainId };
  let mode;

  if (isSingleInputSurplusSpend) {
    feeAtoms = nativeSurplusAtoms;
    mode = 'spend';
  } else {
    const needsFundingPlan =
      tokenDeficits.size > 0 ||
      nativeDeficitAtoms > 0n ||
      nativeSurplusAtoms === 0n ||
      normalizedRequiredWalletOutpoints.length > 0 ||
      typeof wallet.planCoFundedInputs === 'function';

    if (needsFundingPlan && typeof wallet.planCoFundedInputs === 'function') {
      const maxWalletInputs =
        LOTUS_MAX_INPUTS - preparedInputs.length - resolvedMintInputs.length - normalizedReads.length;
      if (
        maxWalletInputs <= 0 &&
        (tokenDeficits.size > 0 ||
          nativeDeficitAtoms > 0n ||
          nativeSurplusAtoms === 0n ||
          normalizedRequiredWalletOutpoints.length > 0)
      ) {
        throw new Error(
          `Total inputs (${preparedInputs.length + resolvedMintInputs.length} contract/mint + wallet funding) plus read inputs (${normalizedReads.length}) exceeds the C06 cap of ${LOTUS_MAX_INPUTS}.`,
        );
      }
      const allowedTransferRulesRoots = new Set(transferRulesByRoot.keys());
      const coFundPlan = await wallet.planCoFundedInputs({
        deficitAtoms: nativeDeficitAtoms,
        nativeSurplusAtoms,
        tokenDeficits,
        allowedTransferRulesRoots,
        tokenRulesFit,
        feeForFundingShape,
        feeForShape: (walletInputCount, hasChange, rate) =>
          feeForFundingShape({
            walletTokenCoins: [],
            walletNativeCount: walletInputCount,
            hasNativeChange: hasChange,
            tokenChanges: [],
            rate,
          }),
        maxInputs: maxWalletInputs,
        excludedOutpoints: baseOutpoints,
        ...(normalizedRequiredWalletOutpoints.length > 0
          ? { requiredOutpoints: normalizedRequiredWalletOutpoints }
          : {}),
      });
      selectedCoins = [...coFundPlan.selectedCoins];
      tokenChanges = [...(coFundPlan.tokenChanges ?? [])];
      changeRoot = coFundPlan.changeRoot;
      changeAtoms = coFundPlan.changeAtoms;
      feeAtoms = coFundPlan.feeAtoms;
      activeChain = coFundPlan.chain ?? activeChain;
      mode = preparedInputs.length === 0 ? 'fund' : selectedCoins.length > 0 ? 'cofund' : 'spend';
    } else if (tokenDeficits.size > 0 || nativeDeficitAtoms > 0n || nativeSurplusAtoms === 0n) {
      throw new Error('Active wallet does not support co-funded contract calls.');
    } else {
      feeAtoms = nativeSurplusAtoms;
      mode = 'spend';
    }
  }

  if (selectedCoins.length > 0 && typeof wallet.signAndBroadcastCoFundedTransaction !== 'function') {
    throw new Error('Active wallet does not support co-funded contract calls.');
  }

  if (
    preparedInputs.length + resolvedMintInputs.length + selectedCoins.length + normalizedReads.length >
    LOTUS_MAX_INPUTS
  ) {
    throw new Error(
      `Total inputs (${preparedInputs.length + resolvedMintInputs.length + selectedCoins.length}) plus read inputs (${normalizedReads.length}) exceeds the C06 cap of ${LOTUS_MAX_INPUTS}.`,
    );
  }
  assertUniqueOutpoints(
    [
      ...preparedInputs.map((p) => ({ prevTxid: p.prevTxid, prevIndex: p.prevIndex })),
      ...selectedCoins.map((c) => ({ prevTxid: c.txid, prevIndex: c.outIdx })),
    ],
    normalizedReads,
  );

  // Record any transfer rules roots discovered on selected wallet token coins.
  for (const sc of selectedCoins) {
    if (
      sc.tokenId &&
      sc.transferRulesRoot &&
      !tokenRulesByTokenId.has(sc.tokenId) &&
      (chosenTokenRules.get(sc.tokenId)?.own?.alone || (await tokenHasRules(sc.tokenId, sc.transferRulesRoot)))
    ) {
      tokenRulesByTokenId.set(sc.tokenId, sc.transferRulesRoot.toLowerCase());
    }
  }

  const maxFeeAtoms = intent.maxFeeAtoms ?? feeAtoms;
  if (intent.maxFeeAtoms !== undefined && feeAtoms > intent.maxFeeAtoms) {
    throw new Error(
      `Contract call fee (${feeAtoms} atoms) exceeds maxFeeAtoms (${intent.maxFeeAtoms} atoms).`,
    );
  }

  // Step 6: Build token change outputs (by token-output rule!) + native change output.
  const tokenChangeOutputs = tokenChanges.map((tc) => {
    const rulesRoot = tokenChangeRules(tc);
    return {
      value: tc.value,
      tokenId: tc.tokenId,
      branches: rulesRoot ? [rulesRoot, changeRoot.toLowerCase()] : [changeRoot.toLowerCase()],
      paths: rulesRoot ? [[0, 1]] : [[0]],
    };
  });
  const allResolvedOutputs = [
    ...resolvedOutputs,
    ...tokenChangeOutputs,
    ...(changeAtoms > 0n
      ? [{ value: changeAtoms, branches: [changeRoot.toLowerCase()], paths: [[0]] }]
      : []),
  ];
  const txOutputs = allResolvedOutputs.map(toLotusOutput);

  // Build unsigned transaction (InputCore does not commit to witness arguments).
  const unsignedTx = {
    lock: lotusLock,
    inputs: [
      ...preparedInputs.map((pi) => ({
        kind: 'spend',
        prevTxid: fromHex(pi.prevTxid, 32),
        prevIndex: pi.prevIndex,
        sequence: pi.sequence,
        pathIndex: pi.pathIndex,
        witnesses: pi.witnesses.map((w) => ({
          script: w.scriptBytes,
          siblings: w.proofBytes,
          arguments: w.unsignedArgs,
        })),
      })),
      ...selectedCoins.map((c) =>
        buildWalletFundingInput({
          coin: c,
          script: c.script ?? DUMMY_KEYHASH_PROGRAM,
          sigArgs: c.spendTemplate === 'holder-wallet' ? [new Uint8Array(0)] : [new Uint8Array(0), ZERO_32],
          transferRulesByRoot,
        }),
      ),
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
  const unsignedIds = lotusTransactionIdentities(activeChain, unsignedTx);
  const txidHex = toHex(unsignedIds.txid);
  const readsRootHex = unsignedIds.readsRoot ? toHex(unsignedIds.readsRoot) : undefined;

  const allResolvedInputCoins = [
    ...preparedInputs.map((pi) => pi.coin),
    ...selectedCoins.map(walletCoinToResolvedCoin),
  ];
  const allLotusResolvedCoins = [
    ...allResolvedInputCoins.map(toLotusOutput),
    ...resolvedMintInputs.map(() => undefined),
  ];

  const signMintInputs = (signingTx, resolvedCoinsForSigning, signChain, offset) =>
    resolvedMintInputs.map((m, mIdx) => {
      const inputIndex = offset + mIdx;
      const digestByMode = new Map();
      const digestForMode = (modeVal) => {
        if (!digestByMode.has(modeVal)) {
          digestByMode.set(
            modeVal,
            lotusSignatureMessage(signChain, signingTx, resolvedCoinsForSigning, {
              inputIndex,
              witnessIndex: 0,
              mode: modeVal,
            }),
          );
        }
        return digestByMode.get(modeVal);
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
            requestingOrigin,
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

  // Step 7: Resolve read-only input coins for walletChecks & full VM execution.
  const resolvedReadCoins =
    normalizedReads.length > 0
      ? await resolveReadCoinsForWalletChecks(normalizedReads, wallet)
      : undefined;

  // Step 8: Prepare to run EVERY spent branch in the compiler VM BEFORE approval!
  // Ephemerally sign contract witness signature slots solely for local VM verification,
  // wiping those temporary buffers immediately afterward (never exported before approval).
  // A mint has no coin, and the VM wants one entry for every input.
  const vmResolvedCoins = [...allResolvedInputCoins.map(toVmOutput), ...resolvedMintInputs.map(() => null)];
  const vmReadCoins = resolvedReadCoins ? resolvedReadCoins.map(toVmOutput) : undefined;
  const vmTx = {
    lock: intent.lock ?? 0n,
    inputs: unsignedTx.inputs.map((inp) =>
      inp.kind === 'mint'
        ? {
            prevTxid: inp.tokenId,
            prevIndex: 0,
            sequence: U32_MAX,
            flags: 3,
            witnesses: [{ script: inp.witness.script, siblings: inp.witness.siblings, arguments: inp.witness.arguments }],
          }
        : {
            prevTxid: inp.prevTxid,
            prevIndex: inp.prevIndex,
            sequence: inp.sequence,
            flags: 1,
            pathIndex: inp.pathIndex,
            witnesses: inp.witnesses.map((w) => ({
              script: w.script,
              siblings: w.siblings,
              arguments: w.arguments,
            })),
          },
    ),
    ...(lotusReads.length > 0
      ? {
          reads: lotusReads.map((r) => ({
            prevTxid: r.txid,
            prevIndex: r.index,
          })),
        }
      : {}),
    outputs: allResolvedOutputs.map(toVmOutput),
  };

  const vmContext = (tx, inputIndex, witnessIndex) => {
    const { invocation, signing } = authenticatedContext(tx, chainIdBytes, vmResolvedCoins, inputIndex, witnessIndex);
    return { invocation: vmReadCoins ? { ...invocation, reads: vmReadCoins } : invocation, signing };
  };
  const runContractWitness = (i, j) => {
    const w = preparedInputs[i].witnesses[j];
    const ephemeralSigs = [];
    try {
      let evalArgs;
      if (w.hasWalletFilledSig) {
        const digestByMode = new Map();
        const digestForMode = (modeVal) => {
          if (!digestByMode.has(modeVal)) {
            digestByMode.set(
              modeVal,
              lotusSignatureMessage(activeChain, unsignedTx, allLotusResolvedCoins, {
                inputIndex: i,
                witnessIndex: j,
                mode: modeVal,
              }),
            );
          }
          return digestByMode.get(modeVal);
        };
        evalArgs = w.methodSpec.args.map((param) => {
          if (w.coercedArgs[param.name] === null) {
            const sigBytes = signWalletFilledArg({
              artifact: w.artifact,
              methodSpec: w.methodSpec,
              param,
              coercedArgs: w.coercedArgs,
              digestBytes: digestForMode(parseSighashMode(param)),
              wallet,
              originSigner,
              requestingOrigin,
            });
            ephemeralSigs.push(sigBytes);
            return sigBytes;
          }
          return encodeCallValue(param.type, w.coercedArgs[param.name], w.artifact.types);
        });
      } else {
        evalArgs = w.argStack;
      }
      return evaluateScript(w.scriptBytes, evalArgs, vmContext(vmTx, i, j));
    } finally {
      for (const sig of ephemeralSigs) sig.fill(0);
    }
  };
  const runFundingRules = (idx) =>
    evaluateScript(
      transferRulesByRoot.get(selectedCoins[idx].transferRulesRoot).scriptBytes,
      [],
      vmContext(vmTx, preparedInputs.length + idx, 0),
    );
  // `outputs` can differ from the signed ones: only what the script demands of them is asked.
  const runMint = (mIdx, outputs) => {
    const offset = preparedInputs.length + selectedCoins.length;
    const { script, arguments: args } = signMintInputs(unsignedTx, allLotusResolvedCoins, activeChain, offset)[mIdx].witness;
    try {
      const { invocation, signing } = vmContext(vmTx, offset + mIdx, 0);
      return evaluateScript(script, args, {
        invocation: { ...invocation, outputs },
        signing: { ...signing, outputCount: outputs.length },
      });
    } finally {
      for (const arg of args) arg.fill(0);
    }
  };
  const refuses = (run) => {
    try {
      run();
      return false;
    } catch (err) {
      return !(err instanceof UnsupportedFeature);
    }
  };

  // Does a script refuse the call because an output does not carry the other rules of the user's coins?
  let mintRefusal;
  for (const [tid, { rules, own }] of chosenTokenRules) {
    if (!own || own.alone || rules === own.rules) continue;
    own.demanded =
      preparedInputs.some(
        ({ coin, witnesses }, i) =>
          coin.tokenId?.toLowerCase() === tid &&
          witnesses.some((w, j) => w.root === own.rules && refuses(() => runContractWitness(i, j))),
      ) ||
      selectedCoins.some(
        (coin, idx) =>
          coin.tokenId?.toLowerCase() === tid &&
          coin.transferRulesRoot?.toLowerCase() === own.rules &&
          refuses(() => runFundingRules(idx)),
      );
    const underRules = allResolvedOutputs.map((out, k) => {
      const spec = intent.outputs?.[k];
      const ours = out.tokenId?.toLowerCase() === tid && spec && !spec.branches && out.branches.length === 1;
      return toVmOutput(ours ? { ...out, branches: [own.rules, ...out.branches], paths: [[0, 1]] } : out);
    });
    resolvedMintInputs.forEach((m, mIdx) => {
      if (m.tokenId.toLowerCase() !== tid || refuses(() => runMint(mIdx, underRules))) return;
      if (refuses(() => runMint(mIdx, vmTx.outputs))) {
        own.demanded = true;
        mintRefusal = { refusedAt: [2, mIdx, 0, 0], mint: m };
      }
    });
  }

  // Step 9: Evaluate EVERY compiled walletCheck locally in P03 VM. Fail closed on any failure!
  const vmCheckInputs = [
    ...preparedInputs.map((pi) => ({
      prevTxid: pi.prevTxid,
      prevIndex: pi.prevIndex,
      sequence: pi.sequence,
      coin: pi.coin,
    })),
    ...selectedCoins.map((c) => ({
      prevTxid: c.txid,
      prevIndex: c.outIdx,
      sequence: U32_MAX,
      coin: walletCoinToResolvedCoin(c),
    })),
  ];

  const verifiedChecks = [];
  for (let i = 0; i < preparedInputs.length; i++) {
    const pi = preparedInputs[i];
    for (let j = 0; j < pi.witnesses.length; j++) {
      const w = pi.witnesses[j];
      const rawChecks = extractWalletChecks(w.artifact, w.methodName);
      if (rawChecks.length === 0) continue;
      const vmTxContext = {
        chainId,
        txid: txidHex,
        lock: intent.lock ?? 0n,
        branchRoot: w.root,
        inputIndex: i,
        selectedPathIndex: pi.pathIndex,
        selectedBranchIndex: pi.path[j],
        inputs: vmCheckInputs,
        ...(normalizedReads.length > 0 ? { reads: normalizedReads } : {}),
        ...(resolvedReadCoins ? { readCoins: resolvedReadCoins } : {}),
        outputs: allResolvedOutputs,
      };
      for (const check of rawChecks) {
        const initialStack = check.kind === 'invariant' ? [] : w.argStack;
        try {
          evaluateP03WalletCheck(check.scriptHex, initialStack, vmTxContext);
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          throw Object.assign(
            new Error(`Contract wallet check "${check.id}" (${check.kind}) failed: ${detail}`, { cause: err }),
            { refusedAt: [0, i, j, err?.byteOffset ?? 0] },
          );
        }
        verifiedChecks.push({ id: check.id, kind: check.kind, passed: true });
      }
    }
  }

  const allDeferredRecords = [];
  for (let i = 0; i < preparedInputs.length; i++) {
    for (let j = 0; j < preparedInputs[i].witnesses.length; j++) {
      const w = preparedInputs[i].witnesses[j];
      try {
        allDeferredRecords.push(...runContractWitness(i, j).records);
      } catch (err) {
        // ML-DSA verification requires an optional post-quantum verifier not bundled in browser.
        if (
          err instanceof UnsupportedFeature &&
          /CHECKDATASIG ML-DSA.*verifier/i.test(err.message)
        ) {
          continue;
        }
        const detail = err instanceof Error ? err.message : String(err);
        throw Object.assign(
          new Error(
            `Contract VM execution failed at input ${i} witness ${j} (${w.artifact.contract}.${w.methodName}): ${detail}`,
            { cause: err },
          ),
          // Every wallet check runs before the first contract.
          { refusedAt: [1, i, j, err?.byteOffset ?? 0] },
        );
      }
    }
  }

  // Also run EVERY wallet token funding input's transfer-rules branch in the compiler VM!
  for (let idx = 0; idx < selectedCoins.length; idx++) {
    if (!selectedCoins[idx].transferRulesRoot) continue;
    const inputIndex = preparedInputs.length + idx;
    try {
      allDeferredRecords.push(...runFundingRules(idx).records);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw Object.assign(
        new Error(`Token transfer rules VM check failed at funding input ${inputIndex}: ${detail}`, { cause: err }),
        { refusedAt: [1, inputIndex, 0, err?.byteOffset ?? 0] },
      );
    }
  }
  if (mintRefusal) {
    const { mint, refusedAt } = mintRefusal;
    throw Object.assign(
      new Error(`The mint of token ${mint.tokenId} (${mint.artifact.contract}.${mint.methodName}) demands other transfer rules.`),
      { refusedAt },
    );
  }

  // Enforce C12a transaction-wide deferred checks (state authorization + joint output claims).
  // Offline single-input legacy mocks without chain coin resolution may attach synthetic stateRoot
  // without ENFORCEOUTPUT; all real chain / multi-input calls enforce full checkDeferred.
  if (
    allDeferredRecords.length > 0 ||
    (resolvedMintInputs.length === 0 &&
      (mustResolveFromChain || preparedInputs.length > 1 || hasPerInputSpend))
  ) {
    try {
      checkDeferred(allDeferredRecords, vmTx.outputs);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`Contract VM deferred check failed: ${detail}`, { cause: err });
    }
  }

  // Step 10: Estimate static compute units (cu) across all spent contract witnesses.
  let estimatedCu;
  try {
    let cu = 0n;
    const totalInputsCount = preparedInputs.length + selectedCoins.length;
    for (const pi of preparedInputs) {
      for (const w of pi.witnesses) {
        cu += staticInvocationCu(
          w.scriptBytes,
          w.argInitialSizes,
          totalInputsCount,
          allResolvedOutputs.length,
        );
      }
    }
    estimatedCu = cu;
  } catch {
    estimatedCu = undefined;
  }

  // Step 11: Compute exact net XPI & token changes from the built transaction and enforce
  // third-party output & tradePreview bounds BEFORE showing the approval sheet!
  // The page writes the outputs of a mint and names the constructor parameters, and names are not part of
  // the token id. So a page can call the team's vesting `transfer_rules`. A coin under these rules counts
  // as the user's only when this mint refuses every coin without them and all earlier mints carried them.
  const mintedTokenRulesByTokenId = new Map();
  for (const [mIdx, m] of resolvedMintInputs.entries()) {
    const tid = m.tokenId.toLowerCase();
    const rules = (m.artifact?.bindings ?? []).find((b) => b?.name === 'transfer_rules')?.value;
    if (typeof rules !== 'string' || !/^[0-9a-f]{64}$/i.test(rules) || rules === '00'.repeat(32)) continue;
    const root = rules.toLowerCase();
    if (
      root === UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT ||
      (outputsWithAFreeCoin(allResolvedOutputs, tid).every((outputs) => refuses(() => runMint(mIdx, outputs.map(toVmOutput)))) &&
        (await wallet.tokenHasTransferRules?.(tid, root, true)))
    ) {
      mintedTokenRulesByTokenId.set(tid, root);
    }
  }

  const accounting = computeTransactionAccounting({
    preparedInputs,
    walletCoins: selectedCoins,
    allOutputs: allResolvedOutputs,
    walletTokenChange: tokenChangeOutputs,
    spentContractRoots: allSpentContractRoots,
    tokenRulesByTokenId,
    listedTokenRules,
    mintedTokenRulesByTokenId,
    ownsRoot,
  });

  const enforceThirdPartyBound =
    mustResolveFromChain ||
    preparedInputs.length > 1 ||
    hasPerInputSpend ||
    Boolean(intent.tradePreview);

  assertThirdPartyOutputsWithinShownChange({
    accounting,
    feeAtoms,
    enforceStrict: enforceThirdPartyBound,
    mintedTokenIds,
  });

  assertTradePreviewMatchesBuiltTx({
    tradePreview: intent.tradePreview,
    caip2,
    xpiDeltaAtoms: accounting.xpiDeltaAtoms,
    feeAtoms,
    tokenDeltaMap: accounting.tokenDeltaMap,
  });

  const { effectiveNativeOut, effectiveTokenOut } = effectiveThirdPartyOutputs({
    accounting,
    feeAtoms,
  });

  const verifiedSpentTokenRules = new Set([
    UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
    ...[...tokenRulesByTokenId.values()].map((r) => r.toLowerCase()),
  ]);
  const executedWitnesses = [];
  for (let piIdx = 0; piIdx < preparedInputs.length; piIdx++) {
    const pi = preparedInputs[piIdx];
    for (const w of pi.witnesses) {
      const lowerRoot = typeof w.root === 'string' ? w.root.toLowerCase() : '';
      if (
        (pi.coin.tokenId && verifiedSpentTokenRules.has(lowerRoot)) ||
        ownsRoot(lowerRoot)
      ) {
        continue;
      }
      executedWitnesses.push({
        ...artifactDescriptor(w.artifact),
        methodName: w.methodName,
        root: w.root,
        args: serializeWitnessArgs(w.methodSpec, w.coercedArgs),
        inputIndex: piIdx,
        prevTxid: pi.prevTxid,
        prevIndex: pi.prevIndex,
        ...(pi.coin.tokenId ? { coinTokenId: pi.coin.tokenId.toLowerCase() } : {}),
        coinValue: pi.coin.value,
        ...(pi.coin.stateRoot ? { coinStateRoot: pi.coin.stateRoot.toLowerCase() } : {}),
        hasWalletFilledSig: Boolean(w.hasWalletFilledSig),
      });
    }
  }
  const mintDescriptors = resolvedMintInputs.map((m) => ({
    contract: m.artifact.contract,
    methodName: m.methodName,
    tokenId: m.tokenId,
  }));
  const mintArtifactsByTokenId = new Map(
    resolvedMintInputs.map((m) => [m.tokenId.toLowerCase(), m.artifact]),
  );
  // `assertThirdPartyOutputsWithinShownChange` lets a minted token pass, so the screen has to say what
  // others get of it beyond what the user pays: first the new tokens, then those of the contracts.
  const mintedNotToUser = [];
  const takenBesideMint = [];
  for (const tokenId of mintArtifactsByTokenId.keys()) {
    const atoms = (list) =>
      list.reduce((sum, o) => (o.tokenId?.toLowerCase() === tokenId && !o.burn ? sum + o.value : sum), 0n);
    const minted = atoms(allResolvedOutputs) - atoms(preparedInputs.map((pi) => pi.coin)) - atoms(selectedCoins);
    const delta = accounting.tokenDeltaMap.get(tokenId) ?? 0n;
    const beyondShown = (effectiveTokenOut.get(tokenId) ?? 0n) + (delta < 0n ? delta : 0n);
    const fresh = beyondShown < minted ? beyondShown : minted;
    mintedNotToUser.push({ tokenId, value: fresh });
    takenBesideMint.push({ tokenId, value: beyondShown - fresh });
  }
  // Mode 02 covers one coin and the output at the same place, nothing else. A contract can demand it.
  const notFixedBySignature = preparedInputs.flatMap(({ coin, witnesses }, i) => {
    const modes = witnesses.flatMap(({ methodSpec: spec, coercedArgs }) =>
      spec.args.filter((param) => coercedArgs[param.name] === null).map(parseSighashMode),
    );
    if (modes.length === 0 || modes.some((signedMode) => signedMode !== 2)) return [];
    const out = allResolvedOutputs[i];
    const value = out && out.tokenId === coin.tokenId ? coin.value - out.value : coin.value;
    return value > 0n ? [{ ...(coin.tokenId ? { tokenId: coin.tokenId.toLowerCase() } : {}), value }] : [];
  });
  const fundingTokenRulesByTokenId = new Map(tokenRulesByTokenId);
  for (const [tid, rules] of mintedTokenRulesByTokenId.entries()) {
    if (!fundingTokenRulesByTokenId.has(tid)) {
      fundingTokenRulesByTokenId.set(tid, rules);
    }
  }
  for (const coin of selectedCoins) {
    if (coin.tokenId && coin.transferRulesRoot) {
      const tid = coin.tokenId.toLowerCase();
      if (!fundingTokenRulesByTokenId.has(tid)) {
        fundingTokenRulesByTokenId.set(tid, coin.transferRulesRoot.toLowerCase());
      }
    }
  }
  const fundFlow = collectContractFundingFlow({
    outputs: allResolvedOutputs,
    contractRoot,
    ownsRoot,
    tokenRulesByTokenId: fundingTokenRulesByTokenId,
  });
  const toOthers =
    executedWitnesses.length === 0
      ? {
          thirdPartyNativeOutAtoms: fundFlow.thirdPartyNativeOutAtoms,
          thirdPartyTokenOutCount: fundFlow.thirdPartyTokenOutCount,
          thirdPartyTokensOut: fundFlow.thirdPartyTokensOut,
        }
      : {
          thirdPartyNativeOutAtoms: accounting.toOthersNative,
          thirdPartyTokenOutCount: accounting.toOthersTokens.size,
          thirdPartyTokensOut: [...accounting.toOthersTokens].map(([tokenId, value]) => ({ tokenId, value })),
        };
  const summaryContractContinuationAtoms =
    executedWitnesses.length === 0
      ? fundFlow.lockedInContractXpiAtoms
      : accounting.contractContinuationAtoms;
  const effectiveMode =
    executedWitnesses.length === 0 && resolvedMintInputs.length === 0 ? 'fund' : mode;
  const referencedTokenIds = collectReferencedTokenIds({
    artifact,
    preparedInputs,
    mintInputs: resolvedMintInputs,
    outputs: allResolvedOutputs,
    tokenDeltas: accounting.tokenDeltas,
  });
  const tokenMetadataById = await resolveVerifiedTokenMetadataMap({
    intent,
    wallet,
    tokenIds: referencedTokenIds,
    mintArtifactsByTokenId,
  });
  const derivationInput = {
    contractName: artifact.contract,
    methodName,
    contractRoot,
    artifact: artifactDescriptor(artifact),
    executedWitnesses,
    mintInputs: mintDescriptors,
    contractInputCount: preparedInputs.length,
    mode: effectiveMode,
    xpiDeltaAtoms: accounting.xpiDeltaAtoms,
    feeAtoms,
    contractContinuationAtoms: summaryContractContinuationAtoms,
    tokenDeltas: accounting.tokenDeltas,
    lockedInContractXpiAtoms: fundFlow.lockedInContractXpiAtoms,
    lockedInContractTokens: fundFlow.lockedInContractTokens,
    txOutputs: toOutputSummaries(allResolvedOutputs),
    tokensIn: [...preparedInputs.map((pi) => pi.coin), ...selectedCoins],
    lockedOutputs: fundFlow.lockedOutputs,
    ownsRoot,
    ownsPubKey,
    ...toOthers,
    mintedNotToUser,
    takenBesideMint,
    notFixedBySignature,
    tokenMetadataById,
  };
  const actionSummary = deriveContractCallActionSummary(derivationInput);

  const summary = {
    contractName: artifact.contract,
    methodName,
    contractRoot,
    branchRoots: [...allSpentContractRoots],
    methods: [...allMethodNames],
    contractInputCount: preparedInputs.length,
    mintInputCount: resolvedMintInputs.length,
    mode: effectiveMode,
    feeAtoms,
    maxFeeAtoms,
    xpiDeltaAtoms: accounting.xpiDeltaAtoms,
    contractSpendAtoms: accounting.contractSpendAtoms,
    contractContinuationAtoms: summaryContractContinuationAtoms,
    thirdPartyNativeOutAtoms: effectiveNativeOut,
    thirdPartyTokenOut: Object.fromEntries(effectiveTokenOut),
    notFixedBySignature,
    readCount: normalizedReads.length,
    ...(readsRootHex ? { readsRoot: readsRootHex } : {}),
    tokenDeltas: accounting.tokenDeltas,
    tokenMetadataById,
    actionTitle: actionSummary.actionTitle,
    contractDetailLabel: actionSummary.contractDetailLabel,
    nftTokenIds: [...actionSummary.nftTokenIds],
    terms: deriveContractCallTerms(derivationInput, actionSummary.actionTitle),
    ...(estimatedCu !== undefined ? { estimatedCu } : {}),
    walletChecks: {
      total: verifiedChecks.length,
      passed: verifiedChecks.length,
      checks: verifiedChecks,
    },
    vmVerified: true,
    ...(provenance ? { provenance } : {}),
  };

  const signContractInputs = (signingTx, resolvedCoinsForSigning, signChain) =>
    preparedInputs.map((pi, i) => ({
      ...signingTx.inputs[i],
      witnesses: pi.witnesses.map((w, j) => {
        const digestByMode = new Map();
        const digestForMode = (modeVal) => {
          if (!digestByMode.has(modeVal)) {
            digestByMode.set(
              modeVal,
              lotusSignatureMessage(signChain, signingTx, resolvedCoinsForSigning, {
                inputIndex: i,
                witnessIndex: j,
                mode: modeVal,
              }),
            );
          }
          return digestByMode.get(modeVal);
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
              requestingOrigin,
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

  return {
    summary,
    async execute({ broadcast }) {
      if (selectedCoins.length > 0) {
        const nativeOutflowAtoms =
          accounting.xpiDeltaAtoms < 0n ? -accounting.xpiDeltaAtoms : 0n;
        return wallet.signAndBroadcastCoFundedTransaction({
          selectedCoins,
          changeAtoms,
          usedChange: changeAtoms > 0n || tokenChanges.length > 0,
          nativeOutflowAtoms,
          feeAtoms,
          broadcast,
          memoLabel: `contract:${artifact.contract}.${methodName}`,
          buildAndSign(resolvedInputs, signChain) {
            const templates = resolvedInputs.map((ri, idx) => {
              const pubKey = schnorr.getPublicKey(ri.secret);
              const spendTemplate = ri.spendTemplate ?? selectedCoins[idx].spendTemplate;
              const template =
                spendTemplate === 'holder-wallet'
                  ? lotusHolderWalletTemplate(pubKey)
                  : lotusKeyhashTemplate(pubKey);
              const leafHex = toHex(lotusBranchLeaf(signChain, template.script));
              if (leafHex !== selectedCoins[idx].root.toLowerCase()) {
                throw new Error('Wallet funding coin key does not match its UTXO branch root.');
              }
              return { ri, template, coin: selectedCoins[idx] };
            });

            const resolvedCoinsForSigning = [
              ...preparedInputs.map((pi) => toLotusOutput(pi.coin)),
              ...selectedCoins.map((c) => toLotusOutput(walletCoinToResolvedCoin(c))),
              ...resolvedMintInputs.map(() => undefined),
            ];

            const signingTx = {
              lock: lotusLock,
              inputs: [
                ...preparedInputs.map((pi) => ({
                  kind: 'spend',
                  prevTxid: fromHex(pi.prevTxid, 32),
                  prevIndex: pi.prevIndex,
                  sequence: pi.sequence,
                  pathIndex: pi.pathIndex,
                  witnesses: pi.witnesses.map((w) => ({
                    script: w.scriptBytes,
                    siblings: w.proofBytes,
                    arguments: w.unsignedArgs,
                  })),
                })),
                ...templates.map(({ ri, template, coin }) =>
                  buildWalletFundingInput({
                    coin: {
                      txid: ri.txid,
                      outIdx: ri.outIdx,
                      transferRulesRoot: coin.transferRulesRoot,
                    },
                    script: template.script,
                    sigArgs: [...template.arguments(new Uint8Array(64))],
                    transferRulesByRoot,
                  }),
                ),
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

            const signedContractInputs = signContractInputs(
              signingTx,
              resolvedCoinsForSigning,
              signChain,
            );

            // Sign each wallet funding input (witnessIndex 1 when ruled token, 0 when unruled).
            const signedWalletInputs = templates.map(({ ri, template, coin }, idx) => {
              const inputIndex = preparedInputs.length + idx;
              const witnessIndex = coin.transferRulesRoot ? 1 : 0;
              const digest = lotusSignatureMessage(signChain, signingTx, resolvedCoinsForSigning, {
                inputIndex,
                witnessIndex,
                mode: 0,
              });
              const sig = schnorr.sign(digest, ri.secret, randomBytes(32));
              return buildWalletFundingInput({
                coin: {
                  txid: ri.txid,
                  outIdx: ri.outIdx,
                  transferRulesRoot: coin.transferRulesRoot,
                },
                script: template.script,
                sigArgs: [...template.arguments(sig)],
                transferRulesByRoot,
              });
            });

            const signedMintInputs = signMintInputs(
              signingTx,
              resolvedCoinsForSigning,
              signChain,
              preparedInputs.length + templates.length,
            );

            const finalTx = {
              lock: lotusLock,
              inputs: [...signedContractInputs, ...signedWalletInputs, ...signedMintInputs],
              ...(lotusReads.length > 0 ? { reads: lotusReads } : {}),
              outputs: txOutputs,
            };

            const rawTx = encodeLotusTransaction(signChain, finalTx);
            const ids = lotusTransactionIdentities(signChain, finalTx);
            const finalTxid = toHex(ids.txid);
            if (finalTxid !== txidHex) {
              throw new Error('Finalized contract transaction txid mismatch.');
            }
            return {
              txid: finalTxid,
              txHash: toHex(ids.txhash ?? ids.txHash),
              rawHex: toHex(rawTx),
              rawTx,
            };
          },
        });
      }

      // Pure contract spend (0 wallet funding coins)
      const signedContractInputs = signContractInputs(
        unsignedTx,
        allLotusResolvedCoins,
        activeChain,
      );
      const signedMintInputs = signMintInputs(
        unsignedTx,
        allLotusResolvedCoins,
        activeChain,
        preparedInputs.length,
      );
      const finalTx = {
        lock: lotusLock,
        inputs: [...signedContractInputs, ...signedMintInputs],
        ...(lotusReads.length > 0 ? { reads: lotusReads } : {}),
        outputs: txOutputs,
      };
      const finalizedWire = encodeLotusTransaction(activeChain, finalTx);
      const ids = lotusTransactionIdentities(activeChain, finalTx);
      const finalizedTxid = toHex(ids.txid);
      const finalizedTxhash = toHex(ids.txhash ?? ids.txHash);
      if (finalizedTxid !== txidHex) {
        throw new Error('Finalized contract transaction txid mismatch.');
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
