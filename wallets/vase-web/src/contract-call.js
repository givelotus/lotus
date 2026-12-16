import { schnorr } from '@noble/curves/secp256k1';
import { randomBytes } from '@noble/hashes/utils';
import {
  LOTUS_REGTEST,
  encodeLotusTransaction,
  lotusBranchLeaf,
  lotusKeyhashProgram,
  lotusKeyhashTemplate,
  lotusSignatureMessage,
  lotusTransactionIdentities,
} from '@givelotus/nakamoto/lotus';
import {
  assertContractArtifact,
  encodeCallValue,
  finalizeContractCall,
  prepareContractCall,
} from '@givelotus/compiler/call-runtime';
import { feeRequirement, staticInvocationCu } from '@givelotus/compiler/fees';
import { evaluateScript } from '@givelotus/compiler/vm';
import { parseLotusTokenAsset } from '@givelotus/browser-connect/wallet';

const ZERO_32 = new Uint8Array(32);
const ZERO_SIG = new Uint8Array(64);
const DUMMY_KEYHASH_PROGRAM = lotusKeyhashProgram(ZERO_32);
const HEX_RE = /^(?:0x)?([0-9a-fA-F]*)$/;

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
 * Evaluate a compiled Edition "2026.3" `walletCheck` script (`wallet invariant`,
 * `wallet in`, `wallet out`) using the canonical `@givelotus/compiler/vm` P03 VM.
 * Throws on any script failure or VM error (fail-closed).
 */
export function evaluateP03WalletCheck(scriptHex, initialStack, txContext) {
  const vmInputs = txContext.inputs.map((inp) => ({
    flags: 1,
    coin: toVmOutput(inp.coin),
  }));
  const vmOutputs = txContext.outputs.map(toVmOutput);
  const vmTx = {
    lock: txContext.lock ?? 0n,
    inputs: txContext.inputs.map((inp) => ({
      prevTxid: fromHex(inp.prevTxid, 32),
      prevIndex: inp.prevIndex,
      sequence: inp.sequence ?? 0xffffffff,
      flags: 1,
    })),
    outputs: vmOutputs,
  };
  const invocation = {
    inputs: vmInputs,
    outputs: vmOutputs,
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

function coerceCallArgs(methodSpec, rawArgs = {}) {
  const result = {};
  for (const param of methodSpec.args) {
    const val = rawArgs[param.name];
    if (param.type === 'Signature') {
      if (val !== undefined && val !== null) {
        throw new Error(`Signature argument "${param.name}" must be null (wallet-filled).`);
      }
      result[param.name] = null;
      continue;
    }
    if (val === undefined || val === null) {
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
    if (val instanceof Uint8Array) {
      result[param.name] = Uint8Array.from(val);
    } else if (typeof val === 'string') {
      result[param.name] = fromHex(val);
    } else {
      throw new Error(`Argument "${param.name}" (${param.type}) must be a Uint8Array or hex string.`);
    }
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

function findMatchingWalletBindingPubKey(artifact, wallet) {
  if (!Array.isArray(artifact?.bindings) || typeof wallet?.primaryPublicKeyHex !== 'string') {
    return undefined;
  }
  const pkBindings = artifact.bindings.filter(
    (b) => b?.type === 'PublicKey' && typeof b.value === 'string',
  );
  for (const b of pkBindings) {
    const pubHex = b.value.toLowerCase();
    if (pubHex === wallet.primaryPublicKeyHex.toLowerCase()) {
      return pubHex;
    }
  }
  return undefined;
}

function matchesOriginSigner(artifact, methodSpec, coercedArgs, originSigner) {
  if (!originSigner || typeof originSigner.pubkey !== 'string' || typeof originSigner.sign !== 'function') {
    return false;
  }
  const target = originSigner.pubkey.toLowerCase();
  if (Array.isArray(artifact?.bindings)) {
    for (const b of artifact.bindings) {
      if (b?.type === 'PublicKey' && typeof b.value === 'string' && b.value.toLowerCase() === target) {
        return true;
      }
    }
  }
  for (const param of methodSpec?.args ?? []) {
    if (param.type !== 'PublicKey') continue;
    const val = coercedArgs?.[param.name];
    const hex = val instanceof Uint8Array ? toHex(val) : typeof val === 'string' ? val.toLowerCase() : '';
    if (hex === target) return true;
  }
  return false;
}

/**
 * Prepare and locally verify a `kind: 'contractCall'` intent:
 * 1. Authenticates the compiled `lotus/contract-artifact/2` artifact via `@givelotus/compiler/call-runtime`.
 * 2. Runs `prepareContractCall()` (for covenant spends) or `wallet.planOutputs()` (for funding calls).
 * 3. Evaluates every Edition "2026.3" `walletCheck` (`wallet invariant`, `wallet in`, `wallet out`)
 *    locally in the P03 VM evaluator, failing closed if any check fails.
 * 4. Computes exact XPI/token deltas, fee, max fee, and provenance metadata for `CheckoutApproval.vue`.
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

  // Path A: Deploy / fund contract call (no existing covenant UTXO spent; funded from wallet UTXOs)
  if (contractInputs.length === 0) {
    const resolvedOutputs = (intent.outputs ?? []).map((o) => resolveOutputSpec(o, wallet, caip2));
    if (resolvedOutputs.length === 0) {
      throw new Error('Contract call without contractInputs must specify at least one output to fund.');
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

  // Path B: Covenant spend (single-input via prepareContractCall, or co-funded multi-input
  // when contract outputs + fee exceed the spent covenant UTXO value).
  if (contractInputs.length !== 1) {
    throw new Error('Single-covenant contractCall currently supports exactly 1 contractInput.');
  }
  const input = contractInputs[0];
  if (!input.coin) {
    throw new Error('contractInputs[0].coin must be provided to verify the spent covenant UTXO.');
  }
  const resolvedCoin = resolveOutputSpec(input.coin, wallet, caip2);
  const resolvedOutputs = (intent.outputs ?? []).map((o) => resolveOutputSpec(o, wallet, caip2));
  if (resolvedOutputs.length === 0) {
    throw new Error('Contract call must specify at least one output.');
  }

  const coercedArgs = coerceCallArgs(methodSpec, intent.args ?? {});
  const chainId = wallet.chainId;
  if (typeof chainId !== 'string' || !/^[0-9a-f]{64}$/.test(chainId)) {
    throw new Error('Active wallet is missing a valid 32-byte Lotus chainId.');
  }

  const totalOutNative = resolvedOutputs
    .filter((o) => !o.tokenId)
    .reduce((sum, o) => sum + o.value, 0n);

  // Path B2: Co-funded multi-input covenant spend (e.g. `join` adding Black's stake + fee,
  // or `move` paying relay fee from wallet UTXOs while keeping the game pot intact).
  if (totalOutNative >= resolvedCoin.value) {
    if (
      typeof wallet.planCoFundedInputs !== 'function' ||
      typeof wallet.signAndBroadcastCoFundedTransaction !== 'function'
    ) {
      throw new Error('Active wallet does not support co-funded contract calls.');
    }
    if (resolvedCoin.burn) {
      throw new Error('Burn output cannot be spent as a contract input.');
    }
    const sequence = input.sequence ?? 0xffffffff;
    if (sequence !== 0xffffffff && (sequence & ~0x40ffff) !== 0) {
      throw new Error('Invalid P01 sequence bits.');
    }
    const branchIndex = resolvedCoin.branches.indexOf(contractRoot);
    if (branchIndex < 0) {
      throw new Error('Resolved coin policy mismatch: contract root not in coin branches.');
    }
    const pathIndex = resolvedCoin.paths.findIndex(
      (p) => p.length === 1 && p[0] === branchIndex,
    );
    if (pathIndex < 0) {
      throw new Error('Resolved coin policy mismatch: missing single-branch spend path.');
    }

    const contractScriptBytes = fromHex(methodSpec.scriptHex);
    const contractProofBytes = methodSpec.proof.map((p) => fromHex(p, 32));
    const lotusLock = decodeLotusLock(intent.lock ?? 0n);
    const argStack = methodSpec.args.map((param) => {
      if (param.type === 'Signature') {
        if (coercedArgs[param.name] !== null) {
          throw new Error(`Signature argument "${param.name}" must be null.`);
        }
        return Uint8Array.from(ZERO_SIG);
      }
      return encodeCallValue(param.type, coercedArgs[param.name]);
    });
    const argInitialSizes = argStack.map((b) => b.length);
    const tokenOutputCount = resolvedOutputs.filter((o) => Boolean(o.tokenId)).length;
    const deficitAtoms = totalOutNative - resolvedCoin.value;

    const feeForShape = (walletInputCount, hasChange, rate) => {
      const numInputs = 1 + walletInputCount;
      const numOutputs = resolvedOutputs.length + (hasChange ? 1 : 0);
      const probeOutputs = [
        ...resolvedOutputs.map(toLotusOutput),
        ...(hasChange ? [{ value: 0n, branches: [ZERO_32], paths: [[0]] }] : []),
      ];
      const probeInputs = [
        {
          kind: 'spend',
          prevTxid: fromHex(input.prevTxid, 32),
          prevIndex: input.prevIndex,
          sequence,
          pathIndex,
          witnesses: [
            {
              script: contractScriptBytes,
              siblings: contractProofBytes,
              arguments: argStack,
            },
          ],
        },
        ...Array.from({ length: walletInputCount }, () => ({
          kind: 'spend',
          prevTxid: ZERO_32,
          prevIndex: 0,
          sequence: 0xffffffff,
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
        outputs: probeOutputs,
      }).length;
      const contractCu = staticInvocationCu(
        contractScriptBytes,
        argInitialSizes,
        numInputs,
        numOutputs,
      );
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
            { kind: 'spend', scriptCosts: [contractCu] },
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

    const coFundPlan = await wallet.planCoFundedInputs({
      deficitAtoms,
      feeForShape,
    });
    const { selectedCoins, walletInTotal, changeRoot, changeAtoms, feeAtoms, chain } = coFundPlan;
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

    // Compute final txid (InputCore does not commit to witness arguments).
    const unsignedTx = {
      lock: lotusLock,
      inputs: [
        {
          kind: 'spend',
          prevTxid: fromHex(input.prevTxid, 32),
          prevIndex: input.prevIndex,
          sequence,
          pathIndex,
          witnesses: [
            {
              script: contractScriptBytes,
              siblings: contractProofBytes,
              arguments: methodSpec.args.map((param) =>
                param.type === 'Signature'
                  ? new Uint8Array(0)
                  : encodeCallValue(param.type, coercedArgs[param.name]),
              ),
            },
          ],
        },
        ...selectedCoins.map((c) => ({
          kind: 'spend',
          prevTxid: fromHex(c.txid, 32),
          prevIndex: c.outIdx,
          sequence: 0xffffffff,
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
      outputs: txOutputs,
    };
    const txidHex = toHex(lotusTransactionIdentities(chain, unsignedTx).txid);

    // Evaluate EVERY compiled Edition "2026.3" walletCheck locally in P03 VM. Fail closed on any failure!
    const vmTxContext = {
      chainId,
      txid: txidHex,
      lock: intent.lock ?? 0n,
      branchRoot: contractRoot,
      inputIndex: 0,
      selectedPathIndex: pathIndex,
      selectedBranchIndex: branchIndex,
      inputs: [
        {
          prevTxid: input.prevTxid,
          prevIndex: input.prevIndex,
          sequence,
          coin: resolvedCoin,
        },
        ...selectedCoins.map((c) => ({
          prevTxid: c.txid,
          prevIndex: c.outIdx,
          sequence: 0xffffffff,
          coin: { value: c.value, branches: [c.root], paths: [[0]] },
        })),
      ],
      outputs: allResolvedOutputs,
    };

    const rawChecks = extractWalletChecks(artifact, methodName);
    const verifiedChecks = [];
    for (const check of rawChecks) {
      const initialStack = check.kind === 'invariant' ? [] : argStack;
      try {
        evaluateP03WalletCheck(check.scriptHex, initialStack, vmTxContext);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(`Contract wallet check "${check.id}" (${check.kind}) failed: ${detail}`);
      }
      verifiedChecks.push({ id: check.id, kind: check.kind, passed: true });
    }

    let estimatedCu;
    try {
      estimatedCu = staticInvocationCu(
        contractScriptBytes,
        argInitialSizes,
        1 + selectedCoins.length,
        allResolvedOutputs.length,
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
    const coinOwnedByWallet =
      resolvedCoin.branches.length === 1 && ownsRoot(resolvedCoin.branches[0]);
    if (coinOwnedByWallet && resolvedCoin.tokenId) {
      tokenDeltaMap.set(
        resolvedCoin.tokenId,
        (tokenDeltaMap.get(resolvedCoin.tokenId) ?? 0n) - resolvedCoin.value,
      );
    }
    const walletInputsNative =
      walletInTotal + (coinOwnedByWallet && !resolvedCoin.tokenId ? resolvedCoin.value : 0n);
    const xpiDeltaAtoms = walletReceiveNative - walletInputsNative;
    const tokenDeltas = [...tokenDeltaMap.entries()]
      .filter(([, delta]) => delta !== 0n)
      .map(([tokenId, deltaAtoms]) => ({ tokenId, deltaAtoms }));

    return {
      summary: {
        contractName: artifact.contract,
        methodName,
        contractRoot,
        mode: 'cofund',
        feeAtoms,
        maxFeeAtoms,
        xpiDeltaAtoms,
        contractSpendAtoms: resolvedCoin.value,
        contractContinuationAtoms,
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
        const matchedPubKey = findMatchingWalletBindingPubKey(artifact, wallet);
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
              toLotusOutput(resolvedCoin),
              ...selectedCoins.map((c) => ({
                value: c.value,
                branches: [fromHex(c.root, 32)],
                paths: [[0]],
              })),
            ];

            const signingTx = {
              lock: lotusLock,
              inputs: [
                {
                  kind: 'spend',
                  prevTxid: fromHex(input.prevTxid, 32),
                  prevIndex: input.prevIndex,
                  sequence,
                  pathIndex,
                  witnesses: [
                    {
                      script: contractScriptBytes,
                      siblings: contractProofBytes,
                      arguments: methodSpec.args.map((param) =>
                        param.type === 'Signature'
                          ? new Uint8Array(0)
                          : encodeCallValue(param.type, coercedArgs[param.name]),
                      ),
                    },
                  ],
                },
                ...templates.map(({ ri, template }) => ({
                  kind: 'spend',
                  prevTxid: fromHex(ri.txid, 32),
                  prevIndex: ri.outIdx,
                  sequence: 0xffffffff,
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
              outputs: txOutputs,
            };

            // Sign contract input 0 (mode 00 FULL, SEC-06)
            const hasContractSig = methodSpec.args.some((p) => p.type === 'Signature');
            const contractDigest = hasContractSig
              ? lotusSignatureMessage(activeChain, signingTx, resolvedCoins, {
                  inputIndex: 0,
                  witnessIndex: 0,
                  mode: 0,
                })
              : null;
            const useOriginSigner = matchesOriginSigner(artifact, methodSpec, coercedArgs, originSigner);
            const signedContractArgs = methodSpec.args.map((param) =>
              param.type === 'Signature'
                ? (useOriginSigner
                    ? originSigner.sign(contractDigest)
                    : wallet.signContractDigest(toHex(contractDigest), matchedPubKey))
                : encodeCallValue(param.type, coercedArgs[param.name]),
            );

            // Sign each wallet funding input 1..k (mode 00 FULL, SEC-06)
            const signedWalletInputs = templates.map(({ ri, template }, idx) => {
              const digest = lotusSignatureMessage(activeChain, signingTx, resolvedCoins, {
                inputIndex: idx + 1,
                witnessIndex: 0,
                mode: 0,
              });
              const sig = schnorr.sign(digest, ri.secret, randomBytes(32));
              return {
                kind: 'spend',
                prevTxid: fromHex(ri.txid, 32),
                prevIndex: ri.outIdx,
                sequence: 0xffffffff,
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
              inputs: [
                {
                  ...signingTx.inputs[0],
                  witnesses: [
                    {
                      script: contractScriptBytes,
                      siblings: contractProofBytes,
                      arguments: signedContractArgs,
                    },
                  ],
                },
                ...signedWalletInputs,
              ],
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

  const callContext = {
    profile: artifact.target,
    chainId,
    prevTxid: input.prevTxid,
    prevIndex: input.prevIndex,
    sequence: input.sequence ?? 0xffffffff,
    coin: resolvedCoin,
    outputs: resolvedOutputs,
    ...(intent.lock !== undefined ? { lock: intent.lock } : {}),
  };

  // Run @givelotus/compiler's prepareContractCall(): verifies artifact source,
  // coin policy root match, MoneyRange, non-negative fee, and derives P01 digests & walletChecks.
  const callPlan = prepareContractCall(artifact, methodName, callContext, coercedArgs);

  const feeAtoms = resolvedCoin.value - totalOutNative;
  const maxFeeAtoms = intent.maxFeeAtoms ?? feeAtoms;
  if (intent.maxFeeAtoms !== undefined && feeAtoms > intent.maxFeeAtoms) {
    throw new Error(
      `Contract call fee (${feeAtoms} atoms) exceeds maxFeeAtoms (${intent.maxFeeAtoms} atoms).`,
    );
  }

  // Evaluate EVERY compiled Edition "2026.3" walletCheck locally in P03 VM. Fail closed on any failure!
  const argStack = methodSpec.args.map((param) =>
    param.type === 'Signature'
      ? Uint8Array.from(ZERO_SIG)
      : encodeCallValue(param.type, coercedArgs[param.name]),
  );
  const vmTxContext = {
    chainId,
    txid: callPlan.txid,
    lock: intent.lock ?? 0n,
    branchRoot: contractRoot,
    inputIndex: 0,
    inputs: [
      {
        prevTxid: input.prevTxid,
        prevIndex: input.prevIndex,
        sequence: input.sequence ?? 0xffffffff,
        coin: resolvedCoin,
      },
    ],
    outputs: resolvedOutputs,
  };

  const rawChecks = callPlan.walletChecks ?? [];
  const verifiedChecks = [];
  for (const check of rawChecks) {
    const initialStack = check.kind === 'invariant' ? [] : argStack;
    try {
      evaluateP03WalletCheck(check.scriptHex, initialStack, vmTxContext);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`Contract wallet check "${check.id}" (${check.kind}) failed: ${detail}`);
    }
    verifiedChecks.push({ id: check.id, kind: check.kind, passed: true });
  }

  // Estimate static compute units (cu) for transparency.
  let estimatedCu;
  try {
    const initialSizes = argStack.map((b) => b.length);
    estimatedCu = staticInvocationCu(
      fromHex(methodSpec.scriptHex),
      initialSizes,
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
      const matchedPubKey = findMatchingWalletBindingPubKey(artifact, wallet);
      const useOriginSigner = matchesOriginSigner(artifact, methodSpec, coercedArgs, originSigner);
      const signatures = {};
      for (const req of callPlan.requests) {
        signatures[req.argument] = useOriginSigner
          ? originSigner.sign(fromHex(req.digest, 32))
          : wallet.signContractDigest(req.digest, matchedPubKey);
      }
      const finalized = finalizeContractCall(callPlan, signatures);
      const rawHex = toHex(finalized.wire);
      const tx = await wallet.broadcastRawTransaction({
        txid: finalized.txid,
        rawHex,
        broadcast,
      });
      return {
        ...tx,
        txid: finalized.txid,
        txHash: finalized.txhash,
        rawTx: finalized.wire,
      };
    },
  };
}
