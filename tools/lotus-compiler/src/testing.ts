/**
 * Lotus (XPI) contract testing harness (`@givelotus/compiler/testing`).
 *
 * Provides an in-memory `MockChain` with full P03 VM + C12a deferred-check
 * execution, deterministic BIP-340 `TestWallet`, `expectSuccess` /
 * `expectReject` assertions with `artifact.sourceMap` line mapping, `EMITLOG`
 * capture, and `formatBudgetReport(artifact)` resource budgeting.
 */
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { hex, unhex } from './compiler.js';
import { compileContract, type ContractArtifact as GenericContractArtifact, type MethodArtifact } from './generic.js';
import type { ContractArtifact as RuntimeContractArtifact } from './call-runtime.js';
import {
  contractSpendIntent,
  finalizeTransactionCall,
  prepareTransactionCall,
  type AssetOutput,
  type FeeParameters,
  type PlannedInput,
  type SelectedWitness,
  type SpendInput,
  type TransactionFinal,
  type TransactionIntent,
  type TransactionPlan,
  type WitnessValue,
} from './transaction-runtime.js';
import { feeRequirement, staticInvocationCu } from './fees.js';
import { MAX_MONEY } from './limits.js';
import {
  DEFAULT_MAX_INVOCATION_COST,
  DeferredCheckError,
  MAX_SCRIPT_BYTES,
  TransactionInvocationError,
  VMError,
  decodeTransaction,
  evaluateTransaction,
  identityDigests,
  type DeferredRecord,
  type EmitLogEntry,
  type VmOutput,
} from './vm.js';

export type AnyContractArtifact = GenericContractArtifact | RuntimeContractArtifact;

export const MAX_METHOD_SCRIPT_BYTES = MAX_SCRIPT_BYTES; // 8,192
export const MAX_METHOD_OPCODES = 4096;
export const MAX_METHOD_STATIC_CU = Number(DEFAULT_MAX_INVOCATION_COST); // 1,000,000

export const DEFAULT_TEST_CHAIN_ID = '11'.repeat(32);
export const DEFAULT_FEE_PARAMETERS: FeeParameters = {
  relayAtomsPerKcu: 1000n,
  floorAtomsPerKcu: 1000n,
  dustLimitAtoms: 546n,
};

const PAY_TO_KEY_SOURCE = `pragma edition "2026.2";
contract PayToKey<pk: PublicKey> {
  function spend(sig: Signature) {
    require(checksig(sig, pk));
  }
}
`;

// ---------------------------------------------------------------------------
// Helpers for AssetOutput <-> VmOutput conversion
// ---------------------------------------------------------------------------

export function assetOutputToVmOutput(o: AssetOutput): VmOutput {
  return {
    flags: o.flags,
    value: o.value,
    tokenId: o.tokenId !== undefined ? unhex(o.tokenId, 32) : undefined,
    stateRoot: o.stateRoot !== undefined ? unhex(o.stateRoot, 32) : undefined,
    branches: o.branches.map((b) => unhex(b, 32)),
    paths: o.paths.map((p) => [...p]),
  };
}

export function vmOutputToAssetOutput(o: VmOutput): AssetOutput {
  return {
    flags: o.flags as AssetOutput['flags'],
    value: o.value,
    ...(o.tokenId ? { tokenId: hex(o.tokenId) } : {}),
    ...(o.stateRoot ? { stateRoot: hex(o.stateRoot) } : {}),
    branches: o.branches.map((b) => hex(b)),
    paths: o.paths.map((p) => [...p]),
  };
}

// ---------------------------------------------------------------------------
// Source map resolution
// ---------------------------------------------------------------------------

export type MappedSourceLocation = {
  contract: string;
  method: string;
  op: string;
  file?: string;
  line: number;
  column: number;
  byteStart: number;
  byteEnd: number;
};

export function mapByteOffsetToSource(
  artifact: AnyContractArtifact,
  methodNameOrScriptHex: string,
  byteOffset: number,
): MappedSourceLocation | undefined {
  const methods = (artifact as GenericContractArtifact).methods;
  if (!Array.isArray(methods)) return undefined;
  const method = methods.find(
    (m) => m.name === methodNameOrScriptHex || m.scriptHex === methodNameOrScriptHex,
  ) as MethodArtifact | undefined;
  if (!method || !Array.isArray(method.sourceMap)) return undefined;
  // Find the tightest entry covering byteOffset (or exact byteStart match).
  let best: MethodArtifact['sourceMap'][number] | undefined;
  for (const entry of method.sourceMap) {
    if (byteOffset >= entry.byteStart && byteOffset < entry.byteEnd) {
      if (!best || entry.byteEnd - entry.byteStart <= best.byteEnd - best.byteStart) {
        best = entry;
      }
    }
  }
  if (!best) {
    // Fallback: closest preceding entry
    for (const entry of method.sourceMap) {
      if (entry.byteStart <= byteOffset && (!best || entry.byteStart >= best.byteStart)) {
        best = entry;
      }
    }
  }
  if (!best) return undefined;
  const span = best.source;
  const src = (artifact as GenericContractArtifact).source;
  const sourceFile = span.file ?? (src && 'file' in src ? src.file : undefined);
  const sourceText = src && 'text' in src ? src.text : undefined;
  let line = 1;
  let column = 1;
  if (sourceText !== undefined) {
    const upto = Math.min(span.start, sourceText.length);
    for (let i = 0; i < upto; i++) {
      if (sourceText.charCodeAt(i) === 10) {
        line++;
        column = 1;
      } else {
        column++;
      }
    }
  }
  return {
    contract: artifact.contract,
    method: method.name,
    op: best.op,
    file: sourceFile,
    line,
    column,
    byteStart: best.byteStart,
    byteEnd: best.byteEnd,
  };
}

function resolveErrorSource(
  err: TransactionInvocationError,
  artifacts: readonly AnyContractArtifact[],
): MappedSourceLocation | undefined {
  if (err.byteOffset === undefined) return undefined;
  for (const artifact of artifacts) {
    const mapped = mapByteOffsetToSource(artifact, err.scriptHex, err.byteOffset);
    if (mapped) return mapped;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Budget report
// ---------------------------------------------------------------------------

export type MethodBudget = {
  name: string;
  scriptBytes: number;
  maxScriptBytes: number;
  opcodes: number;
  maxOpcodes: number;
  staticCu: bigint;
  maxStaticCu: bigint;
  withinLimits: boolean;
};

export type ContractBudgetReport = {
  contract: string;
  methods: MethodBudget[];
  allWithinLimits: boolean;
};

export function computeBudgetReport(
  artifact: AnyContractArtifact,
  opts: { inputCount?: number; outputCount?: number } = {},
): ContractBudgetReport {
  const inputCount = opts.inputCount ?? 2;
  const outputCount = opts.outputCount ?? 2;
  const methods: MethodBudget[] = [];
  for (const m of artifact.methods) {
    const script = unhex(m.scriptHex);
    const scriptBytes = (m as MethodArtifact).staticResources?.scriptBytes ?? script.length;
    const opcodes = (m as MethodArtifact).staticResources?.opcodes ?? countOpcodes(script);
    const argSizes = m.args.map((a) => defaultArgSize(a.type));
    const staticCu = staticInvocationCu(script, argSizes, inputCount, outputCount);
    const withinLimits =
      scriptBytes <= MAX_METHOD_SCRIPT_BYTES &&
      opcodes <= MAX_METHOD_OPCODES &&
      staticCu <= DEFAULT_MAX_INVOCATION_COST;
    methods.push({
      name: m.name,
      scriptBytes,
      maxScriptBytes: MAX_METHOD_SCRIPT_BYTES,
      opcodes,
      maxOpcodes: MAX_METHOD_OPCODES,
      staticCu,
      maxStaticCu: DEFAULT_MAX_INVOCATION_COST,
      withinLimits,
    });
  }
  return {
    contract: artifact.contract,
    methods,
    allWithinLimits: methods.every((m) => m.withinLimits),
  };
}

function countOpcodes(script: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < script.length; ) {
    const op = script[i++]!;
    count++;
    if (op >= 1 && op <= 75) i += op;
    else if (op === 0x4c) {
      const first = script[i++]!;
      let len = first;
      if (first === 0xfd) {
        len = script[i]! | (script[i + 1]! << 8);
        i += 2;
      } else if (first === 0xfe) {
        len =
          (script[i]! | (script[i + 1]! << 8) | (script[i + 2]! << 16) | (script[i + 3]! << 24)) >>>
          0;
        i += 4;
      }
      i += len;
    }
  }
  return count;
}

function defaultArgSize(type: string): number {
  if (type === 'Signature') return 64;
  if (type === 'Int' || type === 'Amount' || type === 'Bool') return 16;
  const bounded = /^Bytes\(([0-9]+)\)$/.exec(type)?.[1];
  if (bounded) return Number(bounded);
  return 32;
}

export function formatBudgetReport(
  artifact: AnyContractArtifact,
  opts?: { inputCount?: number; outputCount?: number },
): string {
  const report = computeBudgetReport(artifact, opts);
  const lines: string[] = [`Budget Report: ${report.contract}`];
  const nameWidth = Math.max(6, ...report.methods.map((m) => m.name.length));
  for (const m of report.methods) {
    const bytesPct = ((m.scriptBytes / m.maxScriptBytes) * 100).toFixed(1);
    const opsPct = ((m.opcodes / m.maxOpcodes) * 100).toFixed(1);
    const cuPct = ((Number(m.staticCu) / Number(m.maxStaticCu)) * 100).toFixed(1);
    const status = m.withinLimits ? 'OK' : 'OVER';
    lines.push(
      `  ${m.name.padEnd(nameWidth)}  bytes: ${m.scriptBytes}/${m.maxScriptBytes} (${bytesPct}%)  opcodes: ${m.opcodes}/${m.maxOpcodes} (${opsPct}%)  staticCu: ${m.staticCu}/${m.maxStaticCu} (${cuPct}%)  [${status}]`,
    );
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// TestWallet
// ---------------------------------------------------------------------------

export class TestWallet {
  readonly label: string;
  readonly privateKey: Uint8Array;
  readonly publicKey: Uint8Array;
  readonly publicKeyHex: string;
  readonly artifact: GenericContractArtifact;
  readonly payoutRoot: string;
  readonly payoutRootBytes: Uint8Array;

  constructor(privateKey: Uint8Array, label = 'wallet') {
    if (privateKey.length !== 32) throw new Error('TestWallet privateKey must be 32 bytes');
    this.label = label;
    this.privateKey = Uint8Array.from(privateKey);
    this.publicKey = schnorr.getPublicKey(this.privateKey);
    this.publicKeyHex = hex(this.publicKey);
    this.artifact = compileContract(PAY_TO_KEY_SOURCE, {
      contract: 'PayToKey',
      bindings: { PayToKey: { pk: this.publicKeyHex } },
    });
    this.payoutRoot = this.artifact.policy.root;
    this.payoutRootBytes = unhex(this.payoutRoot, 32);
  }

  static fromSeed(seed: string | Uint8Array): TestWallet {
    const raw = typeof seed === 'string' ? new TextEncoder().encode(seed) : seed;
    const priv = sha256(raw);
    return new TestWallet(priv, typeof seed === 'string' ? seed : 'seed-wallet');
  }

  output(value: bigint, extra?: Partial<AssetOutput>): AssetOutput {
    return {
      flags: 0,
      value,
      branches: [this.payoutRoot],
      paths: [[0]],
      ...extra,
    };
  }

  signDigest(digest: Uint8Array | string): Uint8Array {
    const msg = typeof digest === 'string' ? unhex(digest, 32) : digest;
    return schnorr.sign(msg, this.privateKey);
  }

  spendInput(utxo: MockUtxo, sequence = 0xffffffff): SpendInput {
    return {
      kind: 'spend',
      prevTxid: utxo.txid,
      prevIndex: utxo.vout,
      sequence,
      coin: utxo.output,
      pathIndex: 0,
      witnesses: [
        {
          artifact: this.artifact as unknown as RuntimeContractArtifact,
          methodName: 'spend',
          args: { sig: null },
        },
      ],
    };
  }

  /**
   * Sign all `SignatureRequest` slots in a `TransactionPlan`.
   *
   * - If `signerMap` is a `Record<string, TestWallet>`, keys may be request keys
   *   (e.g. `"0:0:sig"`) or argument names (e.g. `"white_sig"`).
   * - For `PayToKey` wallet inputs belonging to any known wallet, signs automatically
   *   with that wallet.
   * - Remaining unmatched slots default to `this` wallet.
   */
  signPlan(
    plan: TransactionPlan,
    signers?: readonly TestWallet[] | Record<string, TestWallet>,
  ): Record<string, Uint8Array> {
    const byRoot = new Map<string, TestWallet>([[this.payoutRoot, this]]);
    const byName = new Map<string, TestWallet>();
    if (Array.isArray(signers)) {
      for (const w of signers) byRoot.set(w.payoutRoot, w);
    } else if (signers) {
      for (const [k, w] of Object.entries(signers)) {
        byName.set(k, w);
        byRoot.set(w.payoutRoot, w);
      }
    }

    const signatures: Record<string, Uint8Array> = {};
    for (const req of plan.requests) {
      let chosen: TestWallet | undefined = byName.get(req.key) ?? byName.get(req.argument);
      if (!chosen) {
        const inp = plan.intent.inputs[req.inputIndex];
        if (inp && inp.kind === 'spend') {
          const wit = inp.witnesses[req.witnessIndex];
          if (wit) chosen = byRoot.get(wit.artifact.policy.root);
        }
      }
      const resolved = chosen ?? this;
      signatures[req.key] = resolved.signDigest(req.digest);
    }
    return signatures;
  }
}

// ---------------------------------------------------------------------------
// MockChain
// ---------------------------------------------------------------------------

export type MockUtxo = {
  txid: string;
  vout: number;
  output: AssetOutput;
  createdHeight: number;
  createdTime: number;
};

export type SubmitSuccess = {
  ok: true;
  txid: string;
  txhash: string;
  wire: Uint8Array;
  feeAtoms: bigint;
  totalCostCu: bigint;
  createdUtxos: MockUtxo[];
  logs: (EmitLogEntry & { inputIndex: number; witnessIndex: number })[];
  records: DeferredRecord[];
};

export type SubmitReject = {
  ok: false;
  reason: string;
  error: Error;
  inputIndex?: number;
  witnessIndex?: number;
  byteOffset?: number;
  opcodeName?: string;
  sourceLocation?: MappedSourceLocation;
};

export type SubmitResult = SubmitSuccess | SubmitReject;

export type MockChainOptions = {
  chainId?: string;
  height?: number;
  medianTimePast?: number;
  feeParameters?: FeeParameters;
  enforceFees?: boolean;
  enforceDust?: boolean;
};

export type MockChainSnapshot = {
  height: number;
  medianTimePast: number;
  fundNonce: number;
  utxos: Map<string, MockUtxo>;
};

export type MockCallOptions = {
  artifact: AnyContractArtifact;
  method: string;
  utxo: MockUtxo;
  args: Record<string, WitnessValue>;
  outputs: AssetOutput[];
  payer?: TestWallet;
  signers?: readonly TestWallet[] | Record<string, TestWallet>;
  sequence?: number;
  lock?: bigint;
  pathIndex?: number;
  companions?: readonly SelectedWitness[];
  otherInputs?: readonly PlannedInput[];
  inputIndex?: number;
  /**
   * Coins the transaction reads without spending (`tx.reads`). Each must be in
   * the coin set and created at a lower height than the chain's current one.
   */
  reads?: readonly MockUtxo[];
  changeOutput?: Omit<AssetOutput, 'value'>;
  artifacts?: readonly AnyContractArtifact[];
  allowEmitLog?: boolean;
};

export class MockChain {
  readonly chainId: string;
  readonly chainIdBytes: Uint8Array;
  height: number;
  medianTimePast: number;
  readonly feeParameters: FeeParameters;
  readonly enforceFees: boolean;
  readonly enforceDust: boolean;

  private utxos = new Map<string, MockUtxo>();
  private fundNonce = 0;

  constructor(options: MockChainOptions = {}) {
    this.chainId = options.chainId ?? DEFAULT_TEST_CHAIN_ID;
    this.chainIdBytes = unhex(this.chainId, 32);
    this.height = options.height ?? 100;
    this.medianTimePast = options.medianTimePast ?? 1_700_000_000;
    this.feeParameters = options.feeParameters ?? DEFAULT_FEE_PARAMETERS;
    this.enforceFees = options.enforceFees ?? true;
    this.enforceDust = options.enforceDust ?? true;
  }

  private key(txid: string, vout: number): string {
    return `${txid}:${vout}`;
  }

  advanceBlocks(n: number, secondsPerBlock = 120): void {
    if (!Number.isInteger(n) || n < 0) throw new Error('advanceBlocks requires nonnegative integer');
    this.height += n;
    this.medianTimePast += n * secondsPerBlock;
  }

  advanceTime(seconds: number): void {
    if (!Number.isInteger(seconds) || seconds < 0) {
      throw new Error('advanceTime requires nonnegative integer');
    }
    this.medianTimePast += seconds;
  }

  snapshot(): MockChainSnapshot {
    return {
      height: this.height,
      medianTimePast: this.medianTimePast,
      fundNonce: this.fundNonce,
      utxos: new Map(this.utxos),
    };
  }

  restore(snap: MockChainSnapshot): void {
    this.height = snap.height;
    this.medianTimePast = snap.medianTimePast;
    this.fundNonce = snap.fundNonce;
    this.utxos = new Map(snap.utxos);
  }

  fund(target: TestWallet | AssetOutput, amount?: bigint): MockUtxo {
    const output: AssetOutput =
      target instanceof TestWallet
        ? target.output(amount ?? 1_000_000_000n)
        : amount !== undefined
          ? { ...target, value: amount }
          : target;
    const txid = hex(
      sha256(new TextEncoder().encode(`mockchain:fund:${this.fundNonce++}:${this.height}`)),
    );
    const utxo: MockUtxo = {
      txid,
      vout: 0,
      output,
      createdHeight: this.height,
      createdTime: this.medianTimePast,
    };
    this.utxos.set(this.key(txid, 0), utxo);
    return utxo;
  }

  getUtxo(txid: string, vout: number): MockUtxo | undefined {
    return this.utxos.get(this.key(txid, vout));
  }

  utxosOf(walletOrRoot: TestWallet | string): MockUtxo[] {
    const root = walletOrRoot instanceof TestWallet ? walletOrRoot.payoutRoot : walletOrRoot;
    const out: MockUtxo[] = [];
    for (const u of this.utxos.values()) {
      if (u.output.branches.includes(root)) out.push(u);
    }
    return out;
  }

  balanceOf(walletOrRoot: TestWallet | string, tokenId?: string): bigint {
    let total = 0n;
    for (const u of this.utxosOf(walletOrRoot)) {
      const hasToken = (u.output.flags & 1) !== 0;
      if (tokenId === undefined) {
        if (!hasToken) total += u.output.value;
      } else if (hasToken && u.output.tokenId === tokenId) {
        total += u.output.value;
      }
    }
    return total;
  }

  selectFundingInputs(
    wallet: TestWallet,
    neededAtoms: bigint,
    excludeKeys?: ReadonlySet<string>,
  ): { inputs: SpendInput[]; totalAtoms: bigint } {
    const candidates = this.utxosOf(wallet).filter(
      (u) =>
        (u.output.flags & 1) === 0 &&
        (u.output.flags & 4) === 0 &&
        u.output.branches.length === 1 &&
        u.output.branches[0] === wallet.payoutRoot &&
        !(excludeKeys && excludeKeys.has(this.key(u.txid, u.vout))),
    );
    const inputs: SpendInput[] = [];
    let total = 0n;
    for (const u of candidates) {
      inputs.push(wallet.spendInput(u));
      total += u.output.value;
      if (total >= neededAtoms) break;
    }
    if (total < neededAtoms) {
      throw new Error(
        `TestWallet(${wallet.label}) insufficient funds: have ${total} atoms, need ${neededAtoms} atoms`,
      );
    }
    return { inputs, totalAtoms: total };
  }

  submit(
    txInput: Uint8Array | TransactionFinal,
    opts: { artifacts?: readonly AnyContractArtifact[]; allowEmitLog?: boolean } = {},
  ): SubmitResult {
    const wire = txInput instanceof Uint8Array ? txInput : txInput.wire;
    const artifacts = opts.artifacts ?? [];
    try {
      const tx = decodeTransaction(wire);
      const ids = identityDigests(tx, this.chainIdBytes);
      const txidHex = hex(ids.txid);
      const txhashHex = hex(ids.txhash);

      // 1. Resolve spend inputs & check relative locks + double-spends
      const spentKeys = new Set<string>();
      const resolved: (VmOutput | null)[] = [];
      let nativeIn = 0n;
      const tokenIn = new Map<string, bigint>();

      for (let i = 0; i < tx.inputs.length; i++) {
        const inp = tx.inputs[i]!;
        if (inp.flags === 1 || inp.flags === 4) {
          const outpointKey = this.key(hex(inp.prevTxid), inp.prevIndex);
          if (spentKeys.has(outpointKey)) {
            throw new VMError(`duplicate input outpoint ${outpointKey}`);
          }
          const utxo = this.utxos.get(outpointKey);
          if (!utxo) throw new VMError(`unresolved spend ${outpointKey}`);
          spentKeys.add(outpointKey);

          if (inp.sequence !== 0xffffffff) {
            const delay = inp.sequence & 65535;
            if ((inp.sequence & 0x400000) !== 0) {
              if (this.medianTimePast < utxo.createdTime + delay * 512) {
                throw new VMError('relative time lock');
              }
            } else if (this.height < utxo.createdHeight + delay) {
              throw new VMError('relative height lock');
            }
          }
          const coin = assetOutputToVmOutput(utxo.output);
          resolved.push(coin);
          if ((coin.flags & 1) !== 0 && coin.tokenId) {
            const tk = hex(coin.tokenId);
            tokenIn.set(tk, (tokenIn.get(tk) ?? 0n) + coin.value);
          } else {
            nativeIn += coin.value;
          }
        } else if (inp.flags === 3) {
          resolved.push(null);
        } else {
          throw new VMError('coinbase transaction not accepted via submit');
        }
      }

      // 1b. Resolve read inputs. A read coin must stand in the coin set of the
      // block's parent: unspent, and created at a lower height (a coin created
      // in the same block is refused). It is neither spent nor counted.
      for (const read of tx.reads ?? []) {
        const outpointKey = this.key(hex(read.prevTxid), read.prevIndex);
        const utxo = this.utxos.get(outpointKey);
        if (!utxo || utxo.createdHeight >= this.height) {
          throw new VMError(`read coin missing ${outpointKey} (bad-txns-read-missing)`);
        }
        resolved.push(assetOutputToVmOutput(utxo.output));
      }

      // 2. Check absolute locktime
      const lockKind = Number(tx.lock & 255n);
      const lockVal = tx.lock >> 8n;
      if (lockKind === 1 && BigInt(this.height) < lockVal) throw new VMError('absolute lock');
      if (lockKind === 2 && BigInt(this.medianTimePast) < lockVal) throw new VMError('absolute lock');

      // 3. Check asset conservation & dust
      let nativeOut = 0n;
      let tokenOutputCount = 0;
      const tokenOut = new Map<string, bigint>();
      for (const o of tx.outputs) {
        if (o.value < 0n || o.value > MAX_MONEY) throw new VMError('output value outside MoneyRange');
        if ((o.flags & 1) !== 0 && o.tokenId) {
          tokenOutputCount++;
          const tk = hex(o.tokenId);
          tokenOut.set(tk, (tokenOut.get(tk) ?? 0n) + o.value);
        } else {
          if (this.enforceDust && (o.flags & 2) === 0 && o.value < this.feeParameters.dustLimitAtoms) {
            throw new VMError(
              `output value ${o.value} below dust limit ${this.feeParameters.dustLimitAtoms}`,
            );
          }
          nativeOut += o.value;
        }
      }
      if (nativeIn < nativeOut) throw new VMError('native inflation');
      const feeAtoms = nativeIn - nativeOut;

      const mintTokens = new Set<string>();
      for (const inp of tx.inputs) {
        if (inp.flags === 3) mintTokens.add(hex(inp.prevTxid));
      }
      for (const [tk, outAmt] of tokenOut) {
        const inAmt = tokenIn.get(tk) ?? 0n;
        if (outAmt > inAmt && !mintTokens.has(tk)) {
          throw new VMError(`unbacked token inflation for ${tk}`);
        }
      }

      // 4. Execute all P03 VM scripts + C12a deferred checks
      const evalRes = evaluateTransaction(tx, this.chainIdBytes, resolved, {
        allowEmitLog: opts.allowEmitLog ?? true,
      });

      // 5. Check fee policy
      if (this.enforceFees) {
        const costShapeInputs = tx.inputs.map((inp, idx) => ({
          kind: (inp.flags === 3 ? 'mint' : inp.flags === 4 ? 'expired-spend' : 'spend') as
            | 'spend'
            | 'mint'
            | 'expired-spend',
          scriptCosts: evalRes.invocations
            .filter((inv) => inv.inputIndex === idx)
            .map((inv) => inv.result.chargedCost),
        }));
        const req = feeRequirement(
          {
            wireBytes: wire.length,
            inputs: costShapeInputs,
            outputs: tx.outputs.map((o) => ({ burn: (o.flags & 2) !== 0 })),
          },
          tokenOutputCount,
          { parameters: this.feeParameters },
        );
        if (feeAtoms < req.minimumFeeAtoms) {
          throw new VMError(
            `insufficient fee: paid ${feeAtoms} atoms, minimum ${req.minimumFeeAtoms} atoms`,
          );
        }
      }

      // 6. Commit UTXO set changes atomically
      for (const k of spentKeys) this.utxos.delete(k);
      const createdUtxos: MockUtxo[] = [];
      for (let vout = 0; vout < tx.outputs.length; vout++) {
        const o = tx.outputs[vout]!;
        if ((o.flags & 2) !== 0) continue; // burn output is unspendable
        const utxo: MockUtxo = {
          txid: txidHex,
          vout,
          output: vmOutputToAssetOutput(o),
          createdHeight: this.height,
          createdTime: this.medianTimePast,
        };
        this.utxos.set(this.key(txidHex, vout), utxo);
        createdUtxos.push(utxo);
      }

      return {
        ok: true,
        txid: txidHex,
        txhash: txhashHex,
        wire,
        feeAtoms,
        totalCostCu: evalRes.totalCost,
        createdUtxos,
        logs: evalRes.logs,
        records: evalRes.records,
      };
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      if (error instanceof TransactionInvocationError) {
        const sourceLocation = resolveErrorSource(error, artifacts);
        const locStr = sourceLocation
          ? ` at ${sourceLocation.contract}.${sourceLocation.method} (${sourceLocation.file ?? 'contract'}:${sourceLocation.line}:${sourceLocation.column}, op=${sourceLocation.op})`
          : error.byteOffset !== undefined
            ? ` at byte ${error.byteOffset} (${error.opcodeName ?? 'unknown'})`
            : '';
        return {
          ok: false,
          reason: `${error.message}${locStr}`,
          error,
          inputIndex: error.inputIndex,
          witnessIndex: error.witnessIndex,
          byteOffset: error.byteOffset,
          opcodeName: error.opcodeName,
          sourceLocation,
        };
      }
      if (error instanceof DeferredCheckError || error instanceof VMError) {
        return { ok: false, reason: error.message, error };
      }
      return { ok: false, reason: error.message, error };
    }
  }

  /** Convenience wallet-to-output transfer (e.g. funding a Phase 1 contract UTXO). */
  send(
    from: TestWallet,
    outputs: AssetOutput[],
    opts: { lock?: bigint; sequence?: number } = {},
  ): SubmitResult {
    const outTotal = outputs.reduce((acc, o) => acc + ((o.flags & 1) === 0 ? o.value : 0n), 0n);
    const feeBuffer = 50_000n;
    const { inputs } = this.selectFundingInputs(from, outTotal + feeBuffer);
    if (opts.sequence !== undefined) {
      for (const inp of inputs) inp.sequence = opts.sequence;
    }
    const intent: TransactionIntent = {
      profile: 'P01-P02-P03-candidate-2026-10-14',
      chainId: this.chainId,
      ...(opts.lock !== undefined ? { lock: opts.lock } : {}),
      fee: { parameters: this.feeParameters },
      inputs,
      outputs,
      change: { output: { flags: 0, branches: [from.payoutRoot], paths: [[0]] } },
    };
    const plan = prepareTransactionCall(intent);
    const sigs = from.signPlan(plan);
    const final = finalizeTransactionCall(plan, sigs);
    return this.submit(final, { artifacts: [from.artifact] });
  }

  /**
   * Plan, auto-fund (if `payer` is supplied), auto-sign `null` signature slots,
   * finalize, and submit a contract spend call.
   */
  call(options: MockCallOptions): SubmitResult {
    const otherInputs: PlannedInput[] = [...(options.otherInputs ?? [])];
    const usedKeys = new Set<string>([this.key(options.utxo.txid, options.utxo.vout)]);
    for (const inp of otherInputs) {
      if (inp.kind === 'spend') usedKeys.add(this.key(inp.prevTxid, inp.prevIndex));
    }
    for (const read of options.reads ?? []) usedKeys.add(this.key(read.txid, read.vout));

    let change: TransactionIntent['change'];
    if (options.payer) {
      const existingNativeIn =
        ((options.utxo.output.flags & 1) === 0 ? options.utxo.output.value : 0n) +
        otherInputs.reduce(
          (acc, inp) => acc + (inp.kind === 'spend' && (inp.coin.flags & 1) === 0 ? inp.coin.value : 0n),
          0n,
        );
      const nativeOut = options.outputs.reduce(
        (acc, o) => acc + ((o.flags & 1) === 0 ? o.value : 0n),
        0n,
      );
      const feeBuffer = 100_000n;
      const deficit = nativeOut + feeBuffer - existingNativeIn;
      if (deficit > 0n) {
        const { inputs: funding } = this.selectFundingInputs(options.payer, deficit, usedKeys);
        otherInputs.push(...funding);
      }
      change = {
        output: options.changeOutput ?? {
          flags: 0,
          branches: [options.payer.payoutRoot],
          paths: [[0]],
        },
      };
    }

    const intent = contractSpendIntent(
      options.artifact as unknown as RuntimeContractArtifact,
      options.method,
      {
        chainId: this.chainId,
        prevTxid: options.utxo.txid,
        prevIndex: options.utxo.vout,
        sequence: options.sequence,
        coin: options.utxo.output,
        pathIndex: options.pathIndex,
        companions: options.companions,
        otherInputs,
        inputIndex: options.inputIndex,
        reads: options.reads?.map((u) => ({ prevTxid: u.txid, prevIndex: u.vout })),
        outputs: options.outputs,
        change,
        lock: options.lock,
        fee: { parameters: this.feeParameters },
      },
      options.args,
    );

    const plan = prepareTransactionCall(intent);
    const primarySigner =
      options.payer ??
      (Array.isArray(options.signers)
        ? options.signers[0]
        : options.signers
          ? Object.values(options.signers)[0]
          : undefined);
    const signatures = primarySigner ? primarySigner.signPlan(plan, options.signers) : {};
    const final = finalizeTransactionCall(plan, signatures);

    const allArtifacts: AnyContractArtifact[] = [
      options.artifact,
      ...(options.payer ? [options.payer.artifact] : []),
      ...(options.artifacts ?? []),
    ];
    return this.submit(final, { artifacts: allArtifacts, allowEmitLog: options.allowEmitLog });
  }
}

// ---------------------------------------------------------------------------
// Assertion helpers
// ---------------------------------------------------------------------------

export function expectSuccess(
  input: SubmitResult | (() => SubmitResult),
  message?: string,
): SubmitSuccess {
  let result: SubmitResult;
  try {
    result = typeof input === 'function' ? input() : input;
  } catch (err) {
    throw new Error(
      `${message ? `${message}: ` : ''}expected transaction success, but threw: ${(err as Error).message}`,
      { cause: err },
    );
  }
  if (!result.ok) {
    throw new Error(
      `${message ? `${message}: ` : ''}expected transaction success, but rejected: ${result.reason}`,
    );
  }
  return result;
}

export function expectReject(
  input: SubmitResult | (() => SubmitResult),
  reasonPattern?: RegExp | string,
  message?: string,
): SubmitReject {
  let result: SubmitResult;
  try {
    result = typeof input === 'function' ? input() : input;
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    result = { ok: false, reason: error.message, error };
  }
  if (result.ok) {
    throw new Error(
      `${message ? `${message}: ` : ''}expected transaction rejection${reasonPattern ? ` matching ${reasonPattern}` : ''}, but succeeded (txid=${result.txid})`,
    );
  }
  if (reasonPattern !== undefined) {
    const matches =
      typeof reasonPattern === 'string'
        ? result.reason.includes(reasonPattern)
        : reasonPattern.test(result.reason);
    if (!matches) {
      throw new Error(
        `${message ? `${message}: ` : ''}expected rejection matching ${reasonPattern}, got: ${result.reason}`,
      );
    }
  }
  return result;
}
