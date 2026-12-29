/** Offline P01 multi-input planner. Execution and chain context are outside this module. */
import { bytes, commitmentHasher, concat, cs, hex, resolveCommitmentProfile, uint, unhex, type CommitmentProfile } from "./compiler.js";
import { assertMoneyRange } from "./runtime.js";
import { checkTransactionWireSize, outputPolicyLimits } from "./limits.js";
import {
  assertContractArtifact,
  encodeCallValue,
  type CallValue,
  type ContractArtifact,
} from "./call-runtime.js";
export { instantiateContractArtifact } from "./template.js";
import {
  feeRequirement,
  staticInvocationCu,
  type FieldSizes,
  type CostShape,
  type FeePolicy,
  type FeeRequirement,
} from "./fees.js";
const PROFILE = "P01-P02-P03-candidate-2026-10-14";
export type AssetOutput = {
  flags: 0 | 1 | 2 | 3 | 4 | 5;
  value: bigint;
  tokenId?: string;
  stateRoot?: string;
  branches: string[];
  paths: number[][];
};
/**
 * How a Signature slot is filled (P01). `null` or "FULL" asks for a mode 00 signature
 * over the whole transaction. "OWN_INPUT_ALL_OUTPUTS" (mode 01) and
 * "OWN_INPUT_ONE_OUTPUT" (mode 02, paired with the output at the input's index) cover
 * only this input and the outputs; they are defined for spends only. "ABSTAIN" asks for
 * no signature and leaves the slot empty. The plain forms CHECKSIG and CHECKMULTISIG
 * push false for any signature that does not verify, the empty one included; the VERIFY
 * forms fail the script (P03). There is no 64-zero abstain value.
 */
export type SigningMode = "FULL" | "OWN_INPUT_ALL_OUTPUTS" | "OWN_INPUT_ONE_OUTPUT" | "ABSTAIN";
const MODE_BYTE = { FULL: 0, OWN_INPUT_ALL_OUTPUTS: 1, OWN_INPUT_ONE_OUTPUT: 2 } as const;
/** A witness argument: a typed value, or for a Signature slot a SigningMode or null. */
export type WitnessValue = CallValue | SigningMode;
export type SelectedWitness = {
  artifact: ContractArtifact;
  methodName: string;
  args: Record<string, WitnessValue>;
};
export type SpendInput = {
  kind: "spend";
  prevTxid: string;
  prevIndex: number;
  sequence: number;
  coin: AssetOutput;
  pathIndex: number;
  witnesses: SelectedWitness[];
};
export type MintInput = {
  kind: "mint";
  artifact: ContractArtifact;
  methodName: string;
  args: Record<string, WitnessValue>;
};
export type PlannedInput = SpendInput | MintInput;
/**
 * A read input (input kind 05): a coin the transaction reads without spending
 * it. Its 41 wire bytes follow every other input; it runs no script, adds no
 * value, tokens or fee, and the coin stays in the coin set. Contracts see it
 * through TXREADCOUNT and READCOIN (`tx.reads[j]`).
 */
export type ReadInput = {
  prevTxid: string;
  prevIndex: number;
};
export type TransactionIntent = {
  profile: typeof PROFILE;
  commitmentProfile?: CommitmentProfile;
  chainId: string;
  lock?: bigint;
  /** Fee parameters and policy; see fees.ts. */
  fee: FeePolicy;
  inputs: PlannedInput[];
  /** Read inputs, in wire order after `inputs`. They count in the 256-input cap. */
  reads?: ReadInput[];
  outputs: AssetOutput[];
  /**
   * A native change output. The planner computes the fee from the final transaction
   * shape and gives the change the rest; change below the dust limit is dropped and
   * paid as fee. Without it the fee is whatever the outputs leave.
   */
  change?: TransactionChange;
};
export type TransactionChange = {
  /** The change output's policy; flags 0. Its value is computed. */
  output: Omit<AssetOutput, "value"> & { value?: bigint };
  /** Position among the outputs; defaults to the end. */
  index?: number;
};
export type SignatureRequest = {
  key: string;
  argument: string;
  /** The P01 mode byte; a wallet must show partial modes as such. */
  mode: 0 | 1 | 2;
  signingMode: Exclude<SigningMode, "ABSTAIN">;
  /** The 32-byte message to sign with BIP340; the signer returns 64 bytes. */
  digest: string;
  inputIndex: number;
  witnessIndex: number;
  branchIndex?: number;
  tokenId?: string;
  positiveDelta?: bigint;
  leaf: string;
  feeAtoms: bigint;
};
const stages = {
  framing: "passed",
  proof: "passed",
  accounting: "passed",
  signature: "unavailable",
  invocation: "unavailable",
  contextual: "unavailable",
  block: "unavailable",
} as const;
export type TransactionPlan = {
  intent: TransactionIntent;
  seal: string;
  unsignedWire: Uint8Array;
  projectedFullBytes: number;
  txid: string;
  feeAtoms: bigint;
  /** The consensus floor (C14a, C14b). */
  minimumFeeAtoms: bigint;
  /** The floor the fee policy requires: the consensus floor or the cu share. */
  requiredFeeAtoms: bigint;
  maxFeeAtoms: bigint;
  feeRequirement: FeeRequirement;
  tokenDeltas: Record<string, bigint>;
  tokenBurns: Record<string, bigint>;
  requests: SignatureRequest[];
  stages: typeof stages;
  /** Where the planner put the change output in `intent.outputs`, or null. */
  changeIndex: number | null;
};
export type TransactionFinal = {
  wire: Uint8Array;
  txid: string;
  txhash: string;
  stages: typeof stages;
};
function u32(n: number) {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw Error("u32 range");
  return uint(BigInt(n), 4);
}
function snapshot(x: unknown) {
  return JSON.stringify(printable(x));
}
/**
 * `x` with bigints and bytes as text. The artifacts of an intent hold neither, and are large: they stay as
 * they are. They are known by their place in the intent, because an argument may hold any name or text.
 */
function printable(x: unknown, path = ""): unknown {
  if (typeof x === "bigint") return x.toString();
  if (x instanceof Uint8Array) return hex(x);
  if (Array.isArray(x)) return x.map((v) => printable(v, path));
  if (x === null || typeof x !== "object") return x;
  if (path === ".inputs.artifact" || path === ".inputs.witnesses.artifact") return x;
  return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, printable(v, `${path}.${k}`)]));
}
function comparePath(a: number[], b: number[]) {
  for (let i = 0; i < Math.min(a.length, b.length); i++)
    if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}
export function encodeAssetOutput(o: AssetOutput): Uint8Array {
  return encodeAssetOutputForProfile(o, "reset");
}
function encodeAssetOutputForProfile(o: AssetOutput, profile: CommitmentProfile): Uint8Array {
  const limits = outputPolicyLimits(profile);
  if (
    ![0, 1, 2, 3, 4, 5].includes(o.flags) ||
    !Array.isArray(o.branches) ||
    !Array.isArray(o.paths)
  )
    throw Error("output flags or policy");
  const token = !!(o.flags & 1),
    burn = !!(o.flags & 2),
    hasState = !!(o.flags & 4);
  if (token) {
    if (!o.tokenId || o.tokenId === "00".repeat(32))
      throw Error("token ID required");
    unhex(o.tokenId, 32);
  } else if (o.tokenId !== undefined) throw Error("native output has token ID");
  if (hasState) {
    if (!o.stateRoot || o.stateRoot === "00".repeat(32))
      throw Error("state root required");
    unhex(o.stateRoot, 32);
  } else if (o.stateRoot !== undefined) throw Error("stateless output has state root");
  if (
    o.branches.length < 1 ||
    o.branches.length > limits.branches ||
    new Set(o.branches).size !== o.branches.length
  )
    throw Error("output branch count or duplicate");
  o.branches.forEach((x) => unhex(x, 32));
  if (burn ? o.paths.length !== 0 : o.paths.length < 1 || o.paths.length > limits.paths)
    throw Error("output path count");
  let prev: number[] | undefined;
  for (const p of o.paths) {
    if (
      !Array.isArray(p) ||
      p.length < 1 ||
      p.length > limits.branches ||
      p.some(
        (v, i) =>
          !Number.isInteger(v) ||
          v < 0 ||
          v >= o.branches.length ||
          (i > 0 && v <= p[i - 1]!),
      )
    )
      throw Error("invalid output path");
    if (prev && comparePath(prev, p) >= 0) throw Error("output path order");
    prev = p;
  }
  const wire = concat(
    Uint8Array.of(o.flags),
    uint(o.value, 8),
    ...(token ? [unhex(o.tokenId!, 32)] : []),
    ...(hasState ? [unhex(o.stateRoot!, 32)] : []),
    cs(o.branches.length),
    ...o.branches.map((x) => unhex(x, 32)),
    cs(o.paths.length),
    ...o.paths.map((p) => concat(cs(p.length), ...p.map(cs))),
  );
  if (wire.length > limits.bytes) throw Error("output exceeds the maximum wire size");
  return wire;
}
type Hasher = ReturnType<typeof commitmentHasher>;

function indexedRoot(leaves: Uint8Array[], hash: Hasher): Uint8Array {
  if (!leaves.length) return hash("merkleidx", Uint8Array.of(2));
  let nodes = leaves,
    level = 0;
  while (nodes.length > 1) {
    if (nodes.length & 1) nodes = [...nodes, new Uint8Array(32)];
    const next: Uint8Array[] = [];
    for (let i = 0; i < nodes.length; i += 2)
      next.push(
        hash(
          "merkleidx",
          concat(
            Uint8Array.of(1),
            uint(BigInt(level), 2),
            nodes[i]!,
            nodes[i + 1]!,
          ),
        ),
      );
    nodes = next;
    level++;
  }
  return nodes[0]!;
}
function witnesses(input: PlannedInput): SelectedWitness[] {
  return input.kind === "mint"
    ? [
        {
          artifact: input.artifact,
          methodName: input.methodName,
          args: input.args,
        },
      ]
    : input.witnesses;
}
function selected(w: SelectedWitness, root: string, kind: "spend" | "mint", profile: CommitmentProfile) {
  if (resolveCommitmentProfile(w.artifact.commitmentProfile) !== profile) {
    throw Error("artifact commitment profile does not match transaction intent");
  }
  assertContractArtifact(w.artifact);
  const a = w.artifact as ContractArtifact & { kind?: string };
  const m = a.methods.find((x) => x.name === w.methodName) as
    | (ContractArtifact["methods"][number] & { invocation?: string })
    | undefined;
  if (!m) throw Error("unknown method");
  if (
    kind === "mint"
      ? a.kind !== "token" || m.invocation !== "mint"
      : a.kind === "token" || m.invocation === "mint"
  )
    throw Error("wrong artifact or method invocation kind");
  if (m.root !== root || a.policy.root !== root)
    throw Error("witness branch root mismatch");
  if (m.args.length > 32) throw Error("candidate call argument cap");
  if (
    Object.keys(w.args).sort().join(",") !==
    m.args
      .map((x) => x.name)
      .sort()
      .join(",")
  )
    throw Error("argument names mismatch");
  for (const arg of m.args) {
    const value = w.args[arg.name];
    if (arg.type === "Signature") {
      if (value !== null && !(typeof value === "string" && value in MODE_BYTE) && value !== "ABSTAIN")
        throw Error(`signature slot ${arg.name} must be null, "FULL", "OWN_INPUT_ALL_OUTPUTS", "OWN_INPUT_ONE_OUTPUT" or "ABSTAIN"`);
      if (kind === "mint" && (value === "OWN_INPUT_ALL_OUTPUTS" || value === "OWN_INPUT_ONE_OUTPUT"))
        throw Error(`signature slot ${arg.name}: modes 01 and 02 are defined only for spend invocations`);
    } else if (typeof value === "string" && !/^String\([1-9][0-9]*\)$/.test(arg.type) && w.artifact.types?.[arg.type]?.kind !== "enum") {
      throw Error(`argument ${arg.name} is a ${arg.type}, not a signing mode`);
    } else encodeCallValue(arg.type, (value ?? null) as CallValue, w.artifact.types);
  }
  return m;
}
function signingMode(w: SelectedWitness, name: string): SigningMode {
  const value = w.args[name];
  return typeof value === "string" ? (value as SigningMode) : "FULL";
}
function coreWitness(w: SelectedWitness): Uint8Array {
  const m = w.artifact.methods.find((x) => x.name === w.methodName)!;
  return concat(
    bytes(unhex(m.scriptHex)),
    cs(m.proof.length),
    ...m.proof.map((x) => unhex(x, 32)),
  );
}
function valuesFor(
  input: PlannedInput,
  index: number,
  sigs?: Record<string, Uint8Array>,
  projected = false,
): Uint8Array[][] {
  return witnesses(input).map((w, j) => {
    const m = w.artifact.methods.find((x) => x.name === w.methodName)!;
    return m.args.map((arg) => {
      if (arg.type !== "Signature") return encodeCallValue(arg.type, (w.args[arg.name] ?? null) as CallValue, w.artifact.types);
      const mode = signingMode(w, arg.name);
      if (mode === "ABSTAIN") return new Uint8Array();
      const suffix = mode === "FULL" ? new Uint8Array() : Uint8Array.of(MODE_BYTE[mode]);
      if (projected) return new Uint8Array(64 + suffix.length);
      if (!sigs) return new Uint8Array();
      const signature = sigs[`${index}:${j}:${arg.name}`];
      if (!(signature instanceof Uint8Array) || signature.length !== 64)
        throw Error(`signature ${index}:${j}:${arg.name} must be the 64-byte BIP340 signature`);
      return concat(signature, suffix);
    });
  });
}
function inputBytes(
  input: PlannedInput,
  values: Uint8Array[][],
  full: boolean,
): Uint8Array {
  const ws = witnesses(input);
  const encode = (w: SelectedWitness, j: number) =>
    full
      ? concat(coreWitness(w), cs(values[j]!.length), ...values[j]!.map(bytes))
      : coreWitness(w);
  if (input.kind === "mint")
    return concat(
      unhex(input.artifact.policy.root, 32),
      u32(0),
      u32(0xffffffff),
      Uint8Array.of(3),
      encode(ws[0]!, 0),
    );
  return concat(
    unhex(input.prevTxid, 32),
    u32(input.prevIndex),
    u32(input.sequence),
    Uint8Array.of(1),
    cs(input.pathIndex),
    cs(ws.length),
    ...ws.map(encode),
  );
}
/** The 41 wire bytes of a read input, which are also its core. */
export function encodeReadInput(read: ReadInput): Uint8Array {
  return concat(unhex(read.prevTxid, 32), u32(read.prevIndex), u32(0xffffffff), Uint8Array.of(5));
}
function hashParts(intent: TransactionIntent, values: Uint8Array[][][], hash: Hasher, profile: CommitmentProfile) {
  const reads = (intent.reads ?? []).map(encodeReadInput);
  const header = concat(
    u32(7),
    uint(intent.lock ?? 0n, 8),
    uint(BigInt(intent.inputs.length + reads.length), 2),
    uint(BigInt(intent.outputs.length), 2),
  );
  // A read input's core and full encodings are both its 41 bytes; its leaves
  // follow the other inputs' leaves in wire order.
  const core = [...intent.inputs.map((x, i) => inputBytes(x, values[i]!, false)), ...reads];
  const full = [...intent.inputs.map((x, i) => inputBytes(x, values[i]!, true)), ...reads];
  const outputs = intent.outputs.map(output => encodeAssetOutputForProfile(output, profile));
  const wireParts = [header, ...full, ...outputs];
  checkTransactionWireSize(wireParts);
  const outRoot = indexedRoot(outputs.map((x) => hash("output", bytes(x))), hash);
  const chain = unhex(intent.chainId, 32);
  const id = hash(
    "txid",
    concat(
      chain,
      header,
      indexedRoot(core.map((x) => hash("inputcore", x)), hash),
      outRoot,
    ),
  );
  const txhash = hash(
    "txhash",
    concat(
      chain,
      header,
      indexedRoot(full.map((x) => hash("inputfull", x)), hash),
      outRoot,
    ),
  );
  const coinsRoot = indexedRoot(
    intent.inputs.map((x) =>
      hash(
        "coinentry",
        x.kind === "mint" ? Uint8Array.of(0) : bytes(encodeAssetOutputForProfile(x.coin, profile)),
      ),
    ),
    hash,
  );
  return {
    wire: concat(...wireParts),
    core,
    full,
    outputs,
    outputsRoot: outRoot,
    txid: hex(id),
    txhash: hex(txhash),
    coinsRoot,
    // ReadsRoot, committed by signature modes 01 and 02 when the transaction reads.
    readsRoot: reads.length ? indexedRoot(reads.map((x) => hash("inputcore", x)), hash) : new Uint8Array(0),
  };
}
function costShape(
  intent: TransactionIntent,
  parts: ReturnType<typeof hashParts>,
  values: Uint8Array[][][],
): CostShape {
  const inputCount = intent.inputs.length,
    outputCount = intent.outputs.length;
  // Serialized sizes the field reads push, from the transaction itself (P05).
  const pathSizes = (outputs: AssetOutput[]) => {
    const widths: number[] = [];
    for (const o of outputs) o.paths.forEach((path, slot) => { widths[slot] = Math.max(widths[slot] ?? 0, 1 + path.length); });
    return widths;
  };
  const fields: FieldSizes = {
    0xe6: pathSizes(intent.outputs),
    0xe7: parts.outputs.map((o) => o.length),
  };
  return {
    wireBytes: parts.wire.length,
    inputs: intent.inputs.map((input, i) => ({
      kind: input.kind,
      scriptCosts: witnesses(input).map((w, j) => {
        const m = w.artifact.methods.find((x) => x.name === w.methodName)!;
        const script = unhex(m.scriptHex);
        // Arguments are pushed in order; a mint's 16-byte delta goes on top.
        const argumentBytes = values[i]![j]!.map((v) => v.length);
        if (input.kind === "mint") argumentBytes.push(16);
        return intent.fee.invocationCu?.[`${i}:${j}`] ??
          staticInvocationCu(script, argumentBytes, inputCount, outputCount, fields);
      }),
    })),
    outputs: intent.outputs.map(output => ({ burn: !!(output.flags & 2) })),
  };
}
function accounting(intent: TransactionIntent) {
  const ins = new Map<string, bigint>(),
    outs = new Map<string, bigint>(),
    explicit = new Map<string, bigint>();
  let nativeIn = 0n,
    nativeOut = 0n,
    tokenOutputs = 0;
  const record = (m: Map<string, bigint>, id: string, v: bigint) =>
    m.set(id, (m.get(id) ?? 0n) + v);
  for (const input of intent.inputs)
    if (input.kind === "spend") {
      const c = input.coin;
      if (c.flags & 2) throw Error("burn output cannot be spent");
      if (c.flags & 1) record(ins, c.tokenId!, c.value);
      else nativeIn += c.value;
    }
  for (const o of intent.outputs) {
    if (o.flags & 1) {
      record(outs, o.tokenId!, o.value);
      tokenOutputs++;
      if (o.flags & 2) record(explicit, o.tokenId!, o.value);
    } else nativeOut += o.value;
  }
  assertMoneyRange(nativeIn, "native input total");
  assertMoneyRange(nativeOut, "native output total");
  if (nativeOut > nativeIn) throw Error("negative native fee");
  const deltas: Record<string, bigint> = {},
    burns: Record<string, bigint> = {};
  for (const id of new Set([...ins.keys(), ...outs.keys()])) {
    const a = ins.get(id) ?? 0n,
      b = outs.get(id) ?? 0n;
    assertMoneyRange(a, `input total for token ${id}`);
    assertMoneyRange(b, `output total for token ${id}`);
    if (b > a) deltas[id] = b - a;
    const burn = (a > b ? a - b : 0n) + (explicit.get(id) ?? 0n);
    if (burn) burns[id] = burn;
  }
  return { fee: nativeIn - nativeOut, deltas, burns, tokenOutputs };
}
export function prepareTransactionCall(
  intent: TransactionIntent,
): TransactionPlan {
  if (intent.change === undefined) return { ...prepareExact(intent), changeIndex: null };
  const { change, ...rest } = intent;
  const output = change?.output;
  if (!output || output.flags !== 0 || output.tokenId !== undefined)
    throw Error("change output must be native and spendable (flags 0)");
  const at = change.index ?? rest.outputs.length;
  if (!Number.isInteger(at) || at < 0 || at > rest.outputs.length)
    throw Error(`change index ${at} is outside 0..${rest.outputs.length}`);
  let remainder = 0n;
  for (const input of rest.inputs)
    if (input.kind === "spend" && !(input.coin.flags & 1)) remainder += input.coin.value;
  for (const o of rest.outputs) if (!(o.flags & 1)) remainder -= o.value;
  const placed = (value: bigint): TransactionIntent => ({
    ...rest,
    outputs: [...rest.outputs.slice(0, at), { ...output, value }, ...rest.outputs.slice(at)],
  });
  const dust = rest.fee?.parameters?.dustLimitAtoms ?? 0n;
  if (remainder >= 0n) {
    // The change value does not change the shape (u64 on the wire), so a probe with
    // value 0 prices the final transaction exactly.
    const need = prepareExact(placed(0n), at).requiredFeeAtoms;
    if (remainder - need >= dust) return { ...prepareExact(placed(remainder - need)), changeIndex: at };
  }
  const need = remainder >= 0n ? prepareExact(rest, -1).requiredFeeAtoms : undefined;
  if (need === undefined || remainder < need)
    throw Error(`native inputs leave ${remainder} atoms after the outputs, but the fee needs ${need ?? "more"} atoms`);
  return { ...prepareExact(rest), changeIndex: null };
}
/**
 * The fee the intent's final shape requires under its fee policy, without checking that
 * the intent pays it. With `intent.change`, the change output is priced in place.
 */
export function estimateTransactionCuAndFee(intent: TransactionIntent): FeeRequirement {
  if (intent.change === undefined) return prepareExact(intent, -1).feeRequirement;
  const { change, ...rest } = intent;
  const at = change.index ?? rest.outputs.length;
  if (!Number.isInteger(at) || at < 0 || at > rest.outputs.length)
    throw Error(`change index ${at} is outside 0..${rest.outputs.length}`);
  const outputs = [...rest.outputs.slice(0, at), { ...change.output, value: 0n } as AssetOutput, ...rest.outputs.slice(at)];
  return prepareExact({ ...rest, outputs }, at).feeRequirement;
}
export type FeeSimulationResult = {
  estimate: FeeRequirement;
  changeOutputIndex: number;
  totalNativeInputs: bigint;
  nonChangeNativeOutputs: bigint;
  requiredFeeAtoms: bigint;
  feeAtoms: bigint;
  changeValue: bigint;
  adjustedOutputs: AssetOutput[];
  adjustedIntent: TransactionIntent;
};
/**
 * Set the value of an existing native output (by default the last native spendable one)
 * so that the transaction pays exactly its required fee. Unlike `intent.change`, which
 * drops change below the dust limit, this rejects it.
 */
export function simulateFeeAndAdjustChange(
  intent: TransactionIntent,
  options: { changeOutputIndex?: number } = {},
): FeeSimulationResult {
  if (!intent || !Array.isArray(intent.inputs) || !Array.isArray(intent.outputs))
    throw Error("simulateFeeAndAdjustChange takes a planner TransactionIntent");
  if (intent.change !== undefined) throw Error("intent already names a change output");
  const native = (o: AssetOutput) => o.flags === 0 && o.tokenId === undefined;
  let at = options.changeOutputIndex ?? -1;
  if (options.changeOutputIndex === undefined) {
    for (let j = intent.outputs.length - 1; j >= 0 && at < 0; j--) if (native(intent.outputs[j]!)) at = j;
    if (at < 0) throw Error("no native spendable change output found");
  } else if (!Number.isInteger(at) || at < 0 || at >= intent.outputs.length)
    throw Error(`changeOutputIndex ${at} is out of range for ${intent.outputs.length} outputs`);
  if (!native(intent.outputs[at]!)) throw Error("designated change output must be a native spendable output");
  const others = intent.outputs.filter((_, j) => j !== at);
  const placed = { ...intent, outputs: others, change: { output: intent.outputs[at]!, index: at } };
  const estimate = estimateTransactionCuAndFee(placed);
  let totalNativeInputs = 0n, nonChangeNativeOutputs = 0n;
  for (const input of intent.inputs)
    if (input.kind === "spend" && !(input.coin.flags & 1)) totalNativeInputs += input.coin.value;
  for (const o of others) if (!(o.flags & 1)) nonChangeNativeOutputs += o.value;
  const changeValue = totalNativeInputs - nonChangeNativeOutputs - estimate.requiredFeeAtoms;
  const dust = intent.fee.parameters.dustLimitAtoms;
  if (changeValue >= 0n && changeValue < dust)
    throw Error(`change of ${changeValue} atoms is below the dust limit of ${dust} atoms`);
  const plan = prepareTransactionCall(placed);
  return {
    estimate: plan.feeRequirement,
    changeOutputIndex: at,
    totalNativeInputs,
    nonChangeNativeOutputs,
    requiredFeeAtoms: plan.requiredFeeAtoms,
    feeAtoms: plan.feeAtoms,
    changeValue,
    adjustedOutputs: plan.intent.outputs,
    adjustedIntent: plan.intent,
  };
}
/**
 * Plan a transaction whose outputs are all given. `probe` (an output index, or -1) skips
 * the fee checks and that output's dust check, to price a shape before its change is known.
 */
function prepareExact(
  intent: TransactionIntent,
  probe?: number,
): Omit<TransactionPlan, "changeIndex"> {
  if (intent.profile !== PROFILE) throw Error("unsupported profile");
  const profile = resolveCommitmentProfile(intent.commitmentProfile);
  const hash = commitmentHasher(profile);
  unhex(intent.chainId, 32);
  const lock = intent.lock ?? 0n;
  uint(lock, 8);
  if ((lock & 255n) > 2n || ((lock & 255n) === 0n && lock !== 0n))
    throw Error("invalid P01 lock");
  if (!intent.fee || typeof intent.fee !== "object")
    throw Error(
      "fee policy required: { parameters, maxFeeAtoms?, invocationCu? }",
    );
  for (const key of Object.keys(intent.fee.invocationCu ?? {})) {
    if (!/^(0|[1-9][0-9]*):(0|[1-9][0-9]*)$/.test(key))
      throw Error(`invocationCu key ${key} is not input:witness`);
  }
  const dust = intent.fee.parameters?.dustLimitAtoms;
  if (intent.reads !== undefined && !Array.isArray(intent.reads)) throw Error("reads must be an array");
  const reads = intent.reads ?? [];
  if (
    !intent.inputs.length ||
    intent.inputs.length + reads.length > 256 ||
    intent.outputs.length > 256
  )
    throw Error("input/output count exceeds the C06 cap of 256");
  intent.outputs.forEach(output => encodeAssetOutputForProfile(output, profile));
  // C14c: a spendable native output holds at least the dust limit.
  if (typeof dust !== "bigint" || dust < 0n)
    throw Error("fee parameter dustLimitAtoms must be a nonnegative bigint");
  intent.outputs.forEach((o, j) => {
    if ((o.flags & 3) === 0 && o.value < dust && j !== probe)
      throw Error(
        `native output ${j} holds ${o.value} atoms, below the dust limit of ${dust} (C14c)`,
      );
  });
  // C16a: every output and spent-coin amount, native or token, is in MoneyRange.
  intent.outputs.forEach((o, j) => assertMoneyRange(o.value, `output ${j} value`));
  intent.inputs.forEach((input, i) => {
    if (input.kind === "spend") assertMoneyRange(input.coin.value, `input ${i} coin value`);
  });
  const seen = new Set<string>(),
    mintIds: string[] = [];
  let spends = 0;
  for (const input of intent.inputs) {
    if (input.kind === "mint") {
      const id = input.artifact.policy.root;
      unhex(id, 32);
      if (id === "00".repeat(32)) throw Error("zero mint token ID");
      selected(
        {
          artifact: input.artifact,
          methodName: input.methodName,
          args: input.args,
        },
        id,
        "mint",
        profile,
      );
      const key = `${id}:0`;
      if (seen.has(key)) throw Error("duplicate input outpoint");
      seen.add(key);
      mintIds.push(id);
    } else if (input.kind === "spend") {
      spends++;
      unhex(input.prevTxid, 32);
      u32(input.prevIndex);
      u32(input.sequence);
      if (input.sequence !== 0xffffffff && (input.sequence & ~0x40ffff) !== 0)
        throw Error("invalid P01 sequence");
      const key = `${input.prevTxid}:${input.prevIndex}`;
      if (seen.has(key)) throw Error("duplicate input outpoint");
      seen.add(key);
      encodeAssetOutputForProfile(input.coin, profile);
      if (input.coin.flags & 2) throw Error("burn output cannot be spent");
      if (
        !Number.isInteger(input.pathIndex) ||
        input.pathIndex < 0 ||
        input.pathIndex >= input.coin.paths.length
      )
        throw Error("invalid path index");
      const path = input.coin.paths[input.pathIndex]!;
      if (input.witnesses.length !== path.length)
        throw Error("required witness count");
      input.witnesses.forEach((w, j) =>
        selected(w, input.coin.branches[path[j]!]!, "spend", profile),
      );
    } else throw Error("unsupported input kind");
  }
  if (!spends) throw Error("ordinary transaction needs consuming input");
  // An outpoint appears once across all inputs and reads.
  for (const read of reads) {
    unhex(read.prevTxid, 32);
    u32(read.prevIndex);
    const key = `${read.prevTxid}:${read.prevIndex}`;
    if (seen.has(key)) throw Error("duplicate input outpoint");
    seen.add(key);
  }
  const totals = accounting(intent);
  if (
    snapshot([...mintIds].sort()) !==
    snapshot(Object.keys(totals.deltas).sort())
  )
    throw Error("mint inputs do not match positive token deltas");
  const empty = intent.inputs.map((x, i) => valuesFor(x, i)),
    projected = intent.inputs.map((x, i) => valuesFor(x, i, undefined, true));
  const initial = hashParts(intent, empty, hash, profile),
    predicted = hashParts(intent, projected, hash, profile);
  const fee = feeRequirement(
    costShape(intent, predicted, projected),
    totals.tokenOutputs,
    intent.fee,
  );
  if (probe === undefined && totals.fee < fee.requiredFeeAtoms)
    throw Error(
      `native fee ${totals.fee} is below the required ${fee.requiredFeeAtoms} atoms ` +
        `(${fee.transactionCostCu} cost units, token-output burn ${fee.tokenOutputBurnAtoms})`,
    );
  if (probe === undefined && totals.fee > fee.maxFeeAtoms)
    throw Error(
      `native fee ${totals.fee} exceeds the ceiling of ${fee.maxFeeAtoms} atoms; ` +
        "check the change output, or set fee.maxFeeAtoms to pay more",
    );
  const requests: SignatureRequest[] = [];
  intent.inputs.forEach((input, i) =>
    witnesses(input).forEach((w, j) => {
      const m = w.artifact.methods.find((x) => x.name === w.methodName)!;
      const branchIndex =
        input.kind === "spend"
          ? input.coin.paths[input.pathIndex]![j]!
          : undefined;
      const selector =
        input.kind === "mint"
          ? concat(
              Uint8Array.of(3),
              unhex(input.artifact.policy.root, 32),
              uint(totals.deltas[input.artifact.policy.root]!, 16),
              unhex(m.leaf, 32),
            )
          : concat(
              Uint8Array.of(1),
              u32(i),
              u32(branchIndex!),
              unhex(m.leaf, 32),
            );
      const message = (mode: 0 | 1 | 2): string => {
        if (mode === 0)
          return hex(hash("sighash", concat(unhex(intent.chainId, 32), Uint8Array.of(0),
            unhex(initial.txid, 32), initial.coinsRoot, selector)));
        if (input.kind !== "spend") throw Error("modes 01 and 02 are defined only for spend invocations");
        if (mode === 2 && i >= initial.outputs.length)
          throw Error(`input ${i} signs mode 02 but the transaction has no output ${i}`);
        // OwnInputHash(i) = H_owninput(InputCore(i) || Bytes(CoinOutput(coin_i))).
        const own = hash("owninput", concat(initial.core[i]!, bytes(encodeAssetOutputForProfile(input.coin, profile))));
        const outputs = mode === 1 ? initial.outputsRoot : hash("output", bytes(initial.outputs[i]!));
        // With read inputs, ReadsRoot follows the output commitment.
        return hex(hash("sighash", concat(unhex(intent.chainId, 32), Uint8Array.of(mode), u32(7),
          uint(intent.lock ?? 0n, 8), own, outputs, initial.readsRoot, selector)));
      };
      for (const arg of m.args) {
        if (arg.type !== "Signature") continue;
        const chosen = signingMode(w, arg.name);
        if (chosen === "ABSTAIN") continue;
        const mode = MODE_BYTE[chosen];
        requests.push({
            key: `${i}:${j}:${arg.name}`,
            argument: arg.name,
            mode,
            signingMode: chosen,
            digest: message(mode),
            inputIndex: i,
            witnessIndex: j,
            ...(input.kind === "mint"
              ? {
                  tokenId: input.artifact.policy.root,
                  positiveDelta: totals.deltas[input.artifact.policy.root],
                }
              : { branchIndex: branchIndex! }),
            leaf: m.leaf,
            feeAtoms: totals.fee,
          });
      }
    }),
  );
  return {
    intent,
    seal: snapshot(intent),
    unsignedWire: initial.wire,
    projectedFullBytes: predicted.wire.length,
    txid: initial.txid,
    feeAtoms: totals.fee,
    minimumFeeAtoms: fee.minimumFeeAtoms,
    requiredFeeAtoms: fee.requiredFeeAtoms,
    maxFeeAtoms: fee.maxFeeAtoms,
    feeRequirement: fee,
    tokenDeltas: totals.deltas,
    tokenBurns: totals.burns,
    requests,
    stages,
  };
}
export function finalizeTransactionCall(
  plan: TransactionPlan,
  signatures: Record<string, Uint8Array>,
): TransactionFinal {
  if (snapshot(plan.intent) !== plan.seal)
    throw Error("stale transaction plan");
  const fresh = prepareTransactionCall(plan.intent);
  if (
    fresh.txid !== plan.txid ||
    hex(fresh.unsignedWire) !== hex(plan.unsignedWire) ||
    fresh.projectedFullBytes !== plan.projectedFullBytes ||
    fresh.feeAtoms !== plan.feeAtoms ||
    fresh.minimumFeeAtoms !== plan.minimumFeeAtoms ||
    fresh.requiredFeeAtoms !== plan.requiredFeeAtoms ||
    fresh.maxFeeAtoms !== plan.maxFeeAtoms ||
    snapshot(fresh.tokenDeltas) !== snapshot(plan.tokenDeltas) ||
    snapshot(fresh.tokenBurns) !== snapshot(plan.tokenBurns) ||
    snapshot(fresh.requests) !== snapshot(plan.requests)
  )
    throw Error("stale transaction plan");
  if (
    snapshot(Object.keys(signatures).sort()) !==
    snapshot(fresh.requests.map((x) => x.key).sort())
  )
    throw Error("signature slots mismatch");
  const profile = resolveCommitmentProfile(plan.intent.commitmentProfile);
  const final = hashParts(
    plan.intent,
    plan.intent.inputs.map((x, i) => valuesFor(x, i, signatures)),
    commitmentHasher(profile),
    profile,
  );
  if (final.wire.length !== plan.projectedFullBytes)
    throw Error("projected wire length mismatch");
  return { wire: final.wire, txid: final.txid, txhash: final.txhash, stages };
}

export {
  DEFAULT_MAX_FEE_MULTIPLE,
  MAX_MONEY,
  READ_INPUT_WIRE_BYTES,
  WIRE_BYTE_COST,
  feeFloor,
  feeRequirement,
  relayFee,
  staticInvocationCu,
  transactionCost,
  type FieldSizes,
  type FeeParameters,
  type FeePolicy,
  type FeeRequirement,
} from "./fees.js";



// ---------------------------------------------------------------------------
// Intents for one contract call among other inputs (used by generated bindings).

export type ContractSpendContext = Readonly<{
  chainId: string;
  commitmentProfile?: CommitmentProfile;
  prevTxid: string;
  prevIndex: number;
  /** Defaults to 0xffffffff (no relative lock). */
  sequence?: number;
  coin: AssetOutput;
  /** The coin path to satisfy; defaults to 0. */
  pathIndex?: number;
  /** Witnesses for the path's other branches, in path order. */
  companions?: readonly SelectedWitness[];
  /** Other inputs, such as fee-paying wallet coins. */
  otherInputs?: readonly PlannedInput[];
  /** Position of the contract input among the inputs; defaults to 0. */
  inputIndex?: number;
  /** Coins the transaction reads without spending (`tx.reads`). */
  reads?: readonly ReadInput[];
  outputs: readonly AssetOutput[];
  /** A change output; the planner then computes the fee and the change value. */
  change?: TransactionChange;
  lock?: bigint;
  fee: FeePolicy;
}>;
export type ContractMintContext = Readonly<{
  chainId: string;
  commitmentProfile?: CommitmentProfile;
  /** The transaction's other inputs; at least one must consume a coin. */
  inputs: readonly PlannedInput[];
  /** Coins the transaction reads without spending (`tx.reads`). */
  reads?: readonly ReadInput[];
  /** Position of the mint input; defaults to the end. */
  inputIndex?: number;
  outputs: readonly AssetOutput[];
  change?: TransactionChange;
  lock?: bigint;
  fee: FeePolicy;
}>;
type Artifact = SelectedWitness["artifact"];

function placed(inputs: readonly PlannedInput[], input: PlannedInput, index: number | undefined): PlannedInput[] {
  const at = index ?? 0;
  if (!Number.isInteger(at) || at < 0 || at > inputs.length)
    throw Error(`inputIndex ${at} is outside 0..${inputs.length}`);
  return [...inputs.slice(0, at), input, ...inputs.slice(at)];
}
export function contractSpendIntent(
  artifact: Artifact,
  methodName: string,
  context: ContractSpendContext,
  args: Record<string, WitnessValue>,
): TransactionIntent {
  if (!context || typeof context !== "object") throw Error("spend context required");
  const pathIndex = context.pathIndex ?? 0;
  const path = context.coin?.paths?.[pathIndex];
  if (!Array.isArray(path)) throw Error(`coin has no path ${pathIndex}`);
  const companions = [...(context.companions ?? [])];
  let own = false;
  const witnesses = path.map((branch) => {
    if (!own && context.coin.branches[branch] === artifact.policy.root) {
      own = true;
      return { artifact, methodName, args };
    }
    const next = companions.shift();
    if (!next) throw Error(`coin path ${pathIndex} needs a witness for branch ${branch}; pass it in companions`);
    return next;
  });
  if (!own) throw Error(`coin path ${pathIndex} does not require contract ${artifact.contract}`);
  if (companions.length) throw Error(`${companions.length} unused companion witness(es)`);
  const input: SpendInput = {
    kind: "spend",
    prevTxid: context.prevTxid,
    prevIndex: context.prevIndex,
    sequence: context.sequence ?? 0xffffffff,
    coin: context.coin,
    pathIndex,
    witnesses,
  };
  return {
    profile: artifact.target,
    chainId: context.chainId,
    ...(context.commitmentProfile === undefined ? {} : { commitmentProfile: context.commitmentProfile }),
    ...(context.lock === undefined ? {} : { lock: context.lock }),
    fee: context.fee,
    inputs: placed(context.otherInputs ?? [], input, context.inputIndex),
    ...(context.reads?.length ? { reads: [...context.reads] } : {}),
    outputs: [...context.outputs],
    ...(context.change === undefined ? {} : { change: context.change }),
  };
}
export function contractMintIntent(
  artifact: Artifact,
  methodName: string,
  context: ContractMintContext,
  args: Record<string, WitnessValue>,
): TransactionIntent {
  if (!context || typeof context !== "object") throw Error("mint context required");
  const inputs = context.inputs ?? [];
  const input: MintInput = { kind: "mint", artifact, methodName, args };
  return {
    profile: artifact.target,
    chainId: context.chainId,
    ...(context.commitmentProfile === undefined ? {} : { commitmentProfile: context.commitmentProfile }),
    ...(context.lock === undefined ? {} : { lock: context.lock }),
    fee: context.fee,
    inputs: placed(inputs, input, context.inputIndex ?? inputs.length),
    ...(context.reads?.length ? { reads: [...context.reads] } : {}),
    outputs: [...context.outputs],
    ...(context.change === undefined ? {} : { change: context.change }),
  };
}
/** True when the plan invokes `methodName` of `artifact` in some input. */
export function planInvokes(plan: TransactionPlan, artifact: Artifact, methodName: string): boolean {
  if (resolveCommitmentProfile(plan.intent.commitmentProfile) !== resolveCommitmentProfile(artifact.commitmentProfile)) return false;
  return plan.intent.inputs.some((input) =>
    input.kind === "mint"
      ? input.artifact.policy.root === artifact.policy.root && input.methodName === methodName
      : input.witnesses.some((w) => w.artifact.policy.root === artifact.policy.root && w.methodName === methodName),
  );
}
