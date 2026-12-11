import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { schnorr } from "@noble/curves/secp256k1";
import { compileContract } from "../dist/generic.js";
import { generateContractTypeScript, generateContractPython } from "../dist/bindings.js";
import { hex, unhex } from "../dist/compiler.js";
import {
  SPEC_FEE_PARAMETERS,
  byteFee,
  cuShareAtoms,
  feeRequirement,
  indexedByteFee,
  transactionCost,
  staticInvocationCu,
  finalizeTransactionCall,
  prepareTransactionCall,
} from "../dist/transaction-runtime.js";
import { linearCost, publishedRateFee, tokenOutputBurn } from "../dist/fees.js";
import { pythonWith, referencePath, referencePython } from "./support.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const secret = unhex("00".repeat(31) + "05");
const owner = hex(schnorr.getPublicKey(secret));
const wallet = compileContract(
  "contract Wallet<owner: PublicKey> { function spend(signature: Signature) { require(checksig(signature, owner)); } }",
  { contract: "Wallet", bindings: { Wallet: { owner } } },
);
const htlc = compileContract(
  `contract Htlc<owner: PublicKey, digest: Bytes32> {
     function claim(signature: Signature, preimage: Bytes32) { require(sha256(preimage) == digest); require(checksig(signature, owner)); }
   }`,
  { contract: "Htlc", bindings: { Htlc: { owner, digest: "66687aadf862bd776c8fc18b8e9f8e20089714856ee233b3902a591d0d5f2925" } } },
);
const out = (artifact, value) => ({ flags: 0, value, branches: [artifact.policy.root], paths: [[0]] });
const spend = (artifact, method, args, value, index = 0) => ({
  kind: "spend", prevTxid: "21".repeat(32), prevIndex: index, sequence: 0xffffffff,
  coin: out(artifact, value), pathIndex: 0, witnesses: [{ artifact, methodName: method, args }],
});
const base = (fee, outputs = [out(wallet, 50_000n)]) => ({
  profile: "P01-P02-P03-candidate-2026-10-14", chainId: "44".repeat(32), fee,
  inputs: [spend(wallet, "spend", { signature: null }, 1_000_000n)], outputs,
});
const required = (fee) => {
  try { prepareTransactionCall(base(fee, [out(wallet, 1_000_000n - 1n)])); } catch (e) {
    const m = /below the required (\d+) atoms/.exec(e.message);
    if (m) return BigInt(m[1]);
    throw e;
  }
  throw new Error("one atom paid enough");
};
const sign = (plan) => Object.fromEntries(plan.requests.map((r) => [r.key, schnorr.sign(unhex(r.digest), secret, new Uint8Array(32))]));

const sharedFees = JSON.parse(readFileSync(new URL("../../lotus-v2-reference/vectors/fee_vectors.json", import.meta.url)));

test("fee schedule matches the shared reference profile", () => {
  const p = SPEC_FEE_PARAMETERS, profile = sharedFees.profile;
  assert.equal(p.wireByteCu, BigInt(profile.wire_byte_cu));
  assert.equal(p.txKneeShift, BigInt(profile.tx_knee_shift));
  assert.equal(p.emaMin, BigInt(profile.ema_min));
  assert.equal(p.linearShift, BigInt(profile.linear_shift));
  assert.equal(p.quadShift, BigInt(profile.quad_shift));
  assert.equal(p.minFeePerKb, BigInt(profile.min_fee_per_kb));
  assert.equal(p.dustLimitAtoms, BigInt(profile.dust_limit));
  assert.ok(sharedFees.vectors.length > 0);
});

for (const vector of sharedFees.vectors) {
  test(`reference fee vector: ${vector.name}`, () => {
    const { byte_fee_index: byteIndex, cu_index: cuIndex } = vector.inputs;
    const parameters = {
      ...SPEC_FEE_PARAMETERS,
      genesisTail: BigInt(sharedFees.profile.genesis_tail),
      genesisWork: BigInt(sharedFees.profile.genesis_work),
      ema: BigInt(vector.inputs.ema_block_cost),
      byteIndexSubsidy: BigInt(byteIndex.subsidy),
      byteIndexWork: BigInt(byteIndex.parent_work),
      blockSubsidy: BigInt(cuIndex.subsidy),
      parentWork: BigInt(cuIndex.parent_work),
      blockCostCu: BigInt(vector.base_cost_cu),
    };
    const cost = transactionCost(BigInt(vector.cost.linear_cost_cu), parameters);
    const byte = indexedByteFee(vector.size_bytes, parameters);
    const share = cuShareAtoms(cost, parameters);
    const burn = tokenOutputBurn(vector.token_outputs, parameters);
    assert.equal(cost, BigInt(vector.cost.transaction_cost_cu));
    assert.equal(byte, BigInt(vector.byte_fee.byte_fee_atoms));
    assert.equal(share, BigInt(vector.cu_share.cu_share_atoms));
    assert.equal(burn, BigInt(vector.token_burn_atoms));
    const recommended = byte > burn + share ? byte : burn + share;
    assert.equal(recommended, BigInt(vector.recommended_fee_atoms));
    assert.equal(recommended, BigInt(vector.fee_paid_atoms));
  });
}

test("a published rate prices a transaction at its token burn plus ceil(C_tx * rate / 1000)", () => {
  // The standard keyhash payment: one 45-byte coin in, two 45-byte outputs, 287 bytes signed.
  const keyhash = {
    wireBytes: 287,
    inputs: [{ kind: "spend", coreBytes: 82, fullBytes: 181, coinOutputBytes: 45, witnesses: [{ scriptBytes: 37, siblings: 0, vmCu: 256n }] }],
    outputs: [{ bytes: 45, burn: false }, { bytes: 45, burn: false }],
  };
  assert.equal(linearCost(keyhash, SPEC_FEE_PARAMETERS), 1529n);
  assert.equal(transactionCost(1529n, SPEC_FEE_PARAMETERS), 1537n);
  // The bare-key payment of the shared vectors.
  assert.equal(transactionCost(1447n, SPEC_FEE_PARAMETERS), 1454n);
  assert.equal(publishedRateFee(1537n, 8000n), 12296n);
  assert.equal(publishedRateFee(1537n, 1n), 2n);
  assert.equal(publishedRateFee(101n, 302584n), 30561n);

  const at = (atomsPerKcu, tokenOutputs = 0) => feeRequirement(keyhash, tokenOutputs, { parameters: SPEC_FEE_PARAMETERS, atomsPerKcu });
  assert.equal(at(8000n).requiredFeeAtoms, 12296n);
  assert.equal(at(8000n).rule, "published-rate");
  assert.equal(at(8000n).maxFeeAtoms, 122960n);
  assert.equal(at(1000n).requiredFeeAtoms, 1537n);
  assert.equal(at(1001n).requiredFeeAtoms, 1539n);
  // A rate below one atom per byte is honored: no separate byte floor is added.
  assert.equal(at(100n).requiredFeeAtoms, 154n);
  // Token outputs add the burn on top.
  assert.equal(at(8000n, 2).requiredFeeAtoms, 2184n + 12296n);
  assert.throws(() => at(0n), /atomsPerKcu must be a positive bigint/);
  assert.throws(() => at(8000), /atomsPerKcu must be a positive bigint/);

  // The planner applies it to the transaction it builds.
  const fee = { parameters: SPEC_FEE_PARAMETERS, atomsPerKcu: 8000n };
  const need = required(fee);
  const plan = prepareTransactionCall(base(fee, [out(wallet, 1_000_000n - need)]));
  assert.equal(plan.feeRequirement.rule, "published-rate");
  assert.equal(need, publishedRateFee(plan.feeRequirement.transactionCostCu, 8000n));
  assert.equal(required({ ...fee, atomsPerKcu: 16000n }), publishedRateFee(plan.feeRequirement.transactionCostCu, 16000n));
});

test("C14b byte fee is indexed and uses MIN_FEE_PER_KB from the parameters", () => {
  const p = SPEC_FEE_PARAMETERS;
  assert.equal(byteFee(250, p), 250n);
  assert.equal(byteFee(1, { ...p, minFeePerKb: 1500n }), 2n); // ceil(1.5)
  assert.equal(indexedByteFee(250, p), 250n);
  // I_sub = 4: sqrt(4) = 2.
  assert.equal(indexedByteFee(250, { ...p, byteIndexSubsidy: 4n }), 500n);
  // I_sub = 2: ceil(250 * sqrt 2) = ceil(353.55) = 354.
  assert.equal(indexedByteFee(250, { ...p, byteIndexSubsidy: 2n }), 354n);
  assert.equal(indexedByteFee(250, { ...p, byteIndexSubsidy: 1n, byteIndexWork: 4n }), 125n);
  // The byte fee does not read the block's own index.
  assert.equal(indexedByteFee(250, { ...p, blockSubsidy: 4n }), 250n);
});

test("P05 knee 18 and the cu share at E_min", () => {
  const p = SPEC_FEE_PARAMETERS;
  assert.equal(transactionCost(1n << 18n, p), (1n << 18n) + (1n << 18n));
  assert.equal(transactionCost(1000n, p), 1003n); // 1000 + floor(10^6 / 2^18)
  // M = E_min = 2^34, so the burn is 4 atoms per cu, and the fee is twice the burn.
  // Q's share, ceil(1000^2 / 2^32) = 1, is rounded up to one atom of burn.
  assert.equal(cuShareAtoms(1000n, p), 2n * (4000n + 1n));
  assert.equal(cuShareAtoms(1000n, { ...p, ema: 1n << 36n }), 2n * (16000n + 1n));
  assert.equal(cuShareAtoms(1000n, { ...p, blockSubsidy: 4n }), 2n * (8000n + 1n));
  // The cu share does not read the byte-fee index.
  assert.equal(cuShareAtoms(1000n, { ...p, byteIndexSubsidy: 4n }), 2n * (4000n + 1n));
  // Q's counted branch uses the block subsidy: 2^35 cu at E_min = 2^34 is one E_min over, S_n * 1.
  assert.equal(cuShareAtoms(1n << 34n, { ...p, blockSubsidy: 1n << 40n }) > cuShareAtoms(1n << 34n, p), true);
  // Q grows with the rest of the block: (2^20 + 1000)^2 >> 32 - (2^20)^2 >> 32.
  const block = 1n << 20n, q = ((block + 1000n) ** 2n + (1n << 32n) - 1n) / (1n << 32n) - block ** 2n / (1n << 32n);
  assert.equal(cuShareAtoms(1000n, { ...p, blockCostCu: block }), 2n * (4000n + q));
});

test("the planner requires the cu share by default and the consensus rule on request", () => {
  const share = required({ parameters: SPEC_FEE_PARAMETERS });
  const consensus = required({ parameters: SPEC_FEE_PARAMETERS, rule: "consensus" });
  assert.ok(share > 4n * consensus, `${share} vs ${consensus}`);
  const plan = prepareTransactionCall(base({ parameters: SPEC_FEE_PARAMETERS }, [out(wallet, 1_000_000n - share)]));
  assert.equal(plan.requiredFeeAtoms, share);
  assert.equal(plan.feeRequirement.rule, "cu-share");
  assert.ok(plan.feeRequirement.transactionCostCu > 2n * BigInt(plan.projectedFullBytes));
  // The byte floor follows MIN_FEE_PER_KB.
  assert.equal(required({ parameters: { ...SPEC_FEE_PARAMETERS, minFeePerKb: 3000n }, rule: "consensus" }), 3n * consensus);
  const final = finalizeTransactionCall(plan, sign(plan));
  assert.equal(final.wire.length, plan.projectedFullBytes);
});

test("the planner rejects a fee above the ceiling unless the wallet raises it", () => {
  const fee = { parameters: SPEC_FEE_PARAMETERS };
  const need = required(fee);
  prepareTransactionCall(base(fee, [out(wallet, 1_000_000n - 10n * need)]));
  assert.throws(() => prepareTransactionCall(base(fee, [out(wallet, 1_000_000n - 10n * need - 1n)])),
    /exceeds the ceiling of \d+ atoms; check the change output, or set fee.maxFeeAtoms/);
  assert.throws(() => prepareTransactionCall(base(fee, [out(wallet, 900n)])), /exceeds the ceiling/);
  prepareTransactionCall(base({ ...fee, maxFeeAtoms: 1_000_000n }, [out(wallet, 900n)]));
});

test("dust comes from the fee parameters", () => {
  const fee = (dust) => ({ parameters: { ...SPEC_FEE_PARAMETERS, dustLimitAtoms: dust }, maxFeeAtoms: 1_000_000n });
  assert.throws(() => prepareTransactionCall(base(fee(546n), [out(wallet, 545n)])), /below the dust limit of 546 \(C14c\)/);
  prepareTransactionCall(base(fee(546n), [out(wallet, 546n)]));
  prepareTransactionCall(base(fee(100n), [out(wallet, 545n)]));
  // Burn outputs are exempt.
  prepareTransactionCall(base(fee(546n), [out(wallet, 900n), { ...out(wallet, 1n), flags: 2, paths: [] }]));
  assert.throws(() => prepareTransactionCall({ ...base(undefined), fee: undefined }), /fee policy required/);
  assert.throws(() => prepareTransactionCall(base({ parameters: { ...SPEC_FEE_PARAMETERS, minFeePerKb: 1000 } })), /minFeePerKb must be a nonnegative bigint/);
});

test("the cu share counts script work", () => {
  const p = SPEC_FEE_PARAMETERS;
  const pair = compileContract(
    "contract Pair<a: PublicKey, b: PublicKey> { function spend(x: Signature, y: Signature) { require(checksig(x, a)); require(checksig(y, b)); } }",
    { contract: "Pair", bindings: { Pair: { a: owner, b: owner } } });
  const planFor = (input) => prepareTransactionCall({ ...base({ parameters: p, maxFeeAtoms: 1_000_000n }), inputs: [input], outputs: [out(wallet, 600_000n)] });
  const w = planFor(spend(wallet, "spend", { signature: null }, 1_000_000n)).feeRequirement;
  const h = planFor(spend(htlc, "claim", { signature: null, preimage: new Uint8Array(32) }, 1_000_000n)).feeRequirement;
  const two = planFor(spend(pair, "spend", { x: null, y: null }, 1_000_000n)).feeRequirement;
  assert.ok(h.linearCostCu > w.linearCostCu);
  // A second BIP340 check is 210 cu, and its 64 signature bytes are 128 more.
  assert.ok(two.linearCostCu >= w.linearCostCu + 210n + 128n, `${two.linearCostCu} vs ${w.linearCostCu}`);
  assert.ok(two.cuShareAtoms > w.cuShareAtoms);
});

async function loadBinding(artifact) {
  const dir = mkdtempSync(join(here, "..", "dist", ".bindings-"));
  try {
    const source = generateContractTypeScript(artifact)
      .replaceAll("'@givelotus/compiler/transaction-runtime'", `'${pathToFileURL(join(here, "..", "dist", "transaction-runtime.js")).href}'`)
      .replace(/^import type .*$/m, "");
    const ts = await import("typescript");
    const js = ts.default.transpileModule(source, { compilerOptions: { module: ts.default.ModuleKind.ESNext, target: ts.default.ScriptTarget.ES2022 } }).outputText;
    const file = join(dir, "binding.mjs");
    writeFileSync(file, js);
    return await import(pathToFileURL(file).href);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("generated TypeScript bindings plan through the transaction planner, with other inputs", async () => {
  const text = generateContractTypeScript(htlc);
  assert.match(text, /prepareTransactionCall/);
  assert.doesNotMatch(text, /prepareContractCall/);
  const { Htlc } = await loadBinding(htlc);
  const contract = new Htlc(htlc);
  const fee = { parameters: SPEC_FEE_PARAMETERS };
  const context = {
    chainId: "44".repeat(32), prevTxid: "31".repeat(32), prevIndex: 1, coin: out(htlc, 20_000n),
    otherInputs: [spend(wallet, "spend", { signature: null }, 900_000n)],
    outputs: [out(wallet, 800_000n)], fee,
  };
  const plan = contract.prepareClaim(context, { signature: null, preimage: new Uint8Array(32) });
  assert.equal(plan.intent.inputs.length, 2);
  assert.deepEqual(plan.requests.map((r) => r.key), ["0:0:signature", "1:0:signature"]);
  const final = contract.finalizeClaim(plan, sign(plan));
  assert.equal(final.wire.length, plan.projectedFullBytes);
  // The fee policy is enforced through the binding.
  assert.throws(() => contract.prepareClaim({ ...context, otherInputs: [], outputs: [out(wallet, 19_999n)] },
    { signature: null, preimage: new Uint8Array(32) }), /below the required/);
  assert.throws(() => contract.prepareClaim({ ...context, fee: undefined }, { signature: null, preimage: new Uint8Array(32) }), /fee policy required/);
});

test("generated Python bindings plan through the Python transaction planner", (t) => {
  const python = pythonWith(["blake3"]);
  if (!python) return t.skip("set LOTUS_V2_PYTHON to a Python with python/requirements.txt");
  const text = generateContractPython(htlc);
  assert.match(text, /prepare_transaction_call/);
  const dir = mkdtempSync(join(here, "..", "dist", ".bindings-"));
  try {
    writeFileSync(join(dir, "htlc_binding.py"), text);
    const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(join(here, "..", "python"))}); sys.path.insert(0, ${JSON.stringify(dir)})
from htlc_binding import Htlc
from lotus_v2_fees import SPEC_FEE_PARAMETERS
artifact, wallet = json.loads(sys.stdin.read())
out = lambda a, v: {"flags": 0, "value": v, "branches": [a["policy"]["root"]], "paths": [[0]]}
c = Htlc(artifact)
plan = c.prepareClaim({"chainId": "44" * 32, "prevTxid": "31" * 32, "prevIndex": 1, "coin": out(artifact, 20000),
  "otherInputs": [{"kind": "spend", "prevTxid": "21" * 32, "prevIndex": 0, "sequence": 0xffffffff, "coin": out(wallet, 900000),
     "pathIndex": 0, "witnesses": [{"artifact": wallet, "methodName": "spend", "args": {"signature": None}}]}],
  "outputs": [out(wallet, 800000)], "fee": {"parameters": SPEC_FEE_PARAMETERS}}, {"signature": None, "preimage": bytes(32)})
print(json.dumps([r["key"] for r in plan.requests]))
try:
    c.prepareClaim({"chainId": "44" * 32, "prevTxid": "31" * 32, "prevIndex": 1, "coin": out(artifact, 20000),
      "outputs": [out(wallet, 19999)], "fee": {"parameters": SPEC_FEE_PARAMETERS}}, {"signature": None, "preimage": bytes(32)})
except ValueError as e:
    print(str(e))
`;
    const run = spawnSync(python, ["-c", script], { input: JSON.stringify([htlc, wallet]), encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    const [keys, error] = run.stdout.trim().split("\n");
    assert.deepEqual(JSON.parse(keys), ["0:0:signature", "1:0:signature"]);
    assert.match(error, /below the required/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("TypeScript and Python planners compute the same fee requirement", (t) => {
  const python = pythonWith(["blake3"]);
  if (!python) return t.skip("set LOTUS_V2_PYTHON to a Python with python/requirements.txt");
  const intent = { ...base({ parameters: { ...SPEC_FEE_PARAMETERS, ema: 1n << 35n, byteIndexSubsidy: 5n, blockSubsidy: 3n, parentWork: 2n, blockCostCu: 1n << 30n }, maxFeeAtoms: 1_000_000n }),
    inputs: [spend(htlc, "claim", { signature: null, preimage: new Uint8Array(32) }, 1_000_000n), spend(wallet, "spend", { signature: null }, 5_000n, 1)],
    outputs: [out(wallet, 10_000n)] };
  const plan = prepareTransactionCall(intent);
  const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(join(here, "..", "python"))})
from lotus_v2_transaction_runtime import prepare_transaction_call
intent = json.loads(sys.stdin.read())
def ints(o):
    for item in [*o["outputs"], *[i["coin"] for i in o["inputs"]]]:
        item["value"] = int(item["value"])
    for w in o["inputs"][0]["witnesses"]:
        if "preimage" in w["args"]: w["args"]["preimage"] = bytes(32)
ints(intent)
need = prepare_transaction_call(intent).fee_requirement
print(json.dumps({k: str(v) for k, v in need.items()}))
`;
  const run = spawnSync(python, ["-c", script], { input: JSON.stringify(intent, (_, v) => typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? hex(v) : v), encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), Object.fromEntries(Object.entries(plan.feeRequirement).map(([k, v]) => [k, String(v)])));
});

test("L(tx) and the burn parameters match the reference's approved schedule", (t) => {
  const reference = referencePath();
  const python = reference && pythonWith([], reference);
  if (!python) return t.skip("set LOTUS_V2_REFERENCE (and LOTUS_V2_PYTHON) to check against the reference");
  const script = `
import json, sys
from lotus_v2_reference import resources as r
from lotus_v2_reference import calibration as c
rows = []
for tx in (r.payment(1, 2), r.payment(3, 1), r.token_transfer()):
    shape = {"wireBytes": tx.wire, "outputs": [{"bytes": o.length, "burn": o.burn} for o in tx.outputs],
             "inputs": [{"kind": "spend", "coreBytes": i.core, "fullBytes": i.full, "coinOutputBytes": i.coin.length,
                         "witnesses": [{"scriptBytes": w.script, "siblings": w.siblings, "vmCu": str(w.invocation)} for w in i.witnesses]}
                        for i in tx.inputs]}
    rows.append({"shape": shape, "linear": str(r.linear_cost(tx, r.APPROVED)), "invocation": str(r.type1_invocation())})
b = r.APPROVED_BURN
print(json.dumps({"rows": rows, "burn": [b.knee, b.e_min, b.s_lin, b.s_quad], "wire": r.APPROVED.wire_byte,
                  "fee": [c.SPEC_MIN_FEE_PER_KB, c.SPEC_DUST_LIMIT]}))
`;
  const run = spawnSync(python, ["-c", script], { cwd: reference, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const data = JSON.parse(run.stdout);
  const p = SPEC_FEE_PARAMETERS;
  assert.deepEqual(data.burn.map(BigInt), [p.txKneeShift, p.emaMin, p.linearShift, p.quadShift]);
  assert.equal(BigInt(data.wire), p.wireByteCu);
  assert.deepEqual(data.fee.map(BigInt), [p.minFeePerKb, p.dustLimitAtoms]);
  for (const row of data.rows) {
    const shape = { ...row.shape, inputs: row.shape.inputs.map((i) => ({ ...i, witnesses: i.witnesses.map((w) => ({ ...w, vmCu: BigInt(w.vmCu) })) })) };
    assert.equal(feeRequirement(shape, 0, { parameters: p }).linearCostCu, BigInt(row.linear));
  }
});

test("the static VM charge follows P05's size pass", () => {
  // Wallet PUSH32 CHECKSIGVERIFY ONE: 35 bytes + PUSH32 2 + BIP340 210 + ONE 2.
  assert.equal(staticInvocationCu(unhex(wallet.methods[0].scriptHex), [64], 1, 1), 35n + 2n + 210n + 2n);
  // Key-hash spend DUP BLAKE3 PUSH32 EQUALVERIFY CHECKSIG with arguments [64, 32]:
  // 37 bytes + DUP 2 + BLAKE3 3 + PUSH32 2 + EQUALVERIFY 2 + CHECKSIG 210 = 256.
  const keyhash = unhex("7aba20" + "11".repeat(32) + "92bb");
  assert.equal(staticInvocationCu(keyhash, [64, 32], 1, 1), 256n);
  // A loop over the outputs is charged once per output.
  const loop = compileContract(
    "contract L { function s() { for output in tx.outputs { require(output.value > 0); } } }", { contract: "L", bindings: {} });
  const one = staticInvocationCu(unhex(loop.methods[0].scriptHex), [], 1, 1);
  const ten = staticInvocationCu(unhex(loop.methods[0].scriptHex), [], 1, 10);
  assert.ok(ten > one * 5n, `${ten} vs ${one}`);
});

test("the static VM charge matches the reference size pass", (t) => {
  const vm = referencePython(["blake3"]);
  if (!vm) return t.skip("set LOTUS_V2_REFERENCE and LOTUS_V2_PYTHON to check against the reference");
  const gallery = (name) => readFileSync(new URL(`../examples/gallery/${name}.lotus`, import.meta.url), "utf8");
  const scripts = [
    [wallet.methods[0].scriptHex, [64]],
    ["7aba20" + "11".repeat(32) + "92bb", [64, 32]],
    [htlc.methods[0].scriptHex, [64, 32]],
    ...compileContract(gallery("vault"), { contract: "Vault", bindings: { Vault: { owner, guardian: owner, recovery_height: "100" } } })
      .methods.map((m) => [m.scriptHex, [64]]),
    ...compileContract(gallery("counter"), { contract: "Counter", bindings: { Counter: {} } }).methods.map((m) => [m.scriptHex, [16]]),
    ...compileContract(gallery("merge-policy"), { contract: "MergePolicy", bindings: { MergePolicy: {} } }).methods.map((m) => [m.scriptHex, m.args.map(() => 32)]),
  ];
  const fields = { 0xdb: [2, 3], 0xdc: [99, 140], 0xe6: [2], 0xe7: [99, 99, 60] };
  const rows = scripts.flatMap(([script, sizes]) => [[script, sizes, 2, 3], [script, sizes, 5, 1]]);
  const code = `
import json, sys
from lotus_v2_reference.vm import ASSIGNED, VMProfile, decode, static_cost
from lotus_v2_reference.resources import DEFAULT_OP, recommended_opcodes
ops = recommended_opcodes()
costs = {op: 210 if op in (0xbb, 0xbc) else 49400 if op == 0xbd else (lambda c: lambda o, r: c.charge(o, r))(ops.get(op, DEFAULT_OP)) for op in ASSIGNED}
profile = VMProfile(max_script_bytes=8192, max_arguments=64, max_element_bytes=8192, max_stack_items=1000, max_altstack_items=1000,
                    max_vm_bytes=1 << 30, max_ast_depth=64, max_invocation_cost=1 << 60, structural_byte_cost=1,
                    opcode_costs=costs, per_tx_output_cost=1)
data = json.loads(sys.stdin.read())
fields = {int(k): tuple(v) for k, v in data["fields"].items()}
out = []
for script, sizes, ins, outs in data["rows"]:
    raw = bytes.fromhex(script)
    out.append(str(len(raw) + static_cost(decode(raw, profile), profile, input_count=ins, output_count=outs,
                                          initial_sizes=tuple(sizes), script_length=len(raw), field_sizes=fields)))
print(json.dumps(out))
`;
  const run = spawnSync(vm.python, ["-c", code], { cwd: vm.reference, input: JSON.stringify({ rows, fields }), encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const got = JSON.parse(run.stdout);
  rows.forEach(([script, sizes, ins, outs], i) => assert.equal(String(staticInvocationCu(unhex(script), sizes, ins, outs, fields)), got[i], `row ${i}: ${script}`));
  assert.deepEqual(got, rows.map(([script, sizes, ins, outs]) => String(staticInvocationCu(unhex(script), sizes, ins, outs, fields))));
});

test("the Python size pass matches the TypeScript one", (t) => {
  const python = pythonWith(["blake3"]);
  if (!python) return t.skip("set LOTUS_V2_PYTHON to a Python with python/requirements.txt");
  const gallery = (name) => readFileSync(new URL(`../examples/gallery/${name}.lotus`, import.meta.url), "utf8");
  const scripts = [
    ...wallet.methods, ...htlc.methods,
    ...compileContract(gallery("vault"), { contract: "Vault", bindings: { Vault: { owner, guardian: owner, recovery_height: "100" } } }).methods,
    ...compileContract(gallery("counter"), { contract: "Counter", bindings: { Counter: {} } }).methods,
    ...compileContract(gallery("merge-policy"), { contract: "MergePolicy", bindings: { MergePolicy: {} } }).methods,
  ].map((m) => [m.scriptHex, m.args.map(() => 64)]);
  const fields = { 0xdb: [2, 3], 0xdc: [99, 140], 0xe6: [2], 0xe7: [99, 99, 60] };
  const rows = scripts.flatMap(([script, sizes]) => [[script, sizes, 2, 3], [script, sizes, 7, 1]]);
  const code = `
import json, sys
sys.path.insert(0, ${JSON.stringify(join(here, "..", "python"))})
from lotus_v2_vm_cost import static_invocation_cu
data = json.loads(sys.stdin.read())
fields = {int(k): v for k, v in data["fields"].items()}
print(json.dumps([str(static_invocation_cu(bytes.fromhex(s), z, i, o, fields)) for s, z, i, o in data["rows"]]))
`;
  const run = spawnSync(python, ["-c", code], { input: JSON.stringify({ rows, fields }), encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), rows.map(([s, z, i, o]) => String(staticInvocationCu(unhex(s), z, i, o, fields))));
});

// The planner computes the fee from the final shape and fills a change output.
const change = { flags: 0, branches: [wallet.policy.root], paths: [[0]] };
const changeIntent = (coin, outputs, fee = { parameters: SPEC_FEE_PARAMETERS }, index) => ({
  ...base(fee, outputs), inputs: [spend(wallet, "spend", { signature: null }, coin)],
  change: index === undefined ? { output: change } : { output: change, index },
});

test("the planner pays exactly the required fee and puts the rest in change", () => {
  const plan = prepareTransactionCall(changeIntent(1_000_000n, [out(htlc, 300_000n)]));
  assert.equal(plan.changeIndex, 1);
  assert.equal(plan.intent.change, undefined);
  assert.equal(plan.intent.outputs.length, 2);
  assert.equal(plan.feeAtoms, plan.requiredFeeAtoms);
  assert.equal(plan.intent.outputs[1].value, 1_000_000n - 300_000n - plan.feeAtoms);
  // The fee is the one the planner would require of the same transaction written out.
  const explicit = prepareTransactionCall(plan.intent);
  assert.equal(explicit.requiredFeeAtoms, plan.feeAtoms);
  assert.equal(explicit.txid, plan.txid);
  const final = finalizeTransactionCall(plan, sign(plan));
  assert.equal(final.wire.length, plan.projectedFullBytes);
  // Change can be placed anywhere.
  assert.equal(prepareTransactionCall(changeIntent(1_000_000n, [out(htlc, 300_000n)], undefined, 0)).changeIndex, 0);
  // The consensus rule needs less.
  const cheap = prepareTransactionCall(changeIntent(1_000_000n, [out(htlc, 300_000n)], { parameters: SPEC_FEE_PARAMETERS, rule: "consensus" }));
  assert.ok(cheap.feeAtoms < plan.feeAtoms);
  assert.equal(cheap.feeAtoms, cheap.requiredFeeAtoms);
});

test("change below the dust limit is dropped and paid as fee", () => {
  const probe = prepareTransactionCall(changeIntent(1_000_000n, [out(htlc, 300_000n)]));
  const without = prepareTransactionCall({ ...base({ parameters: SPEC_FEE_PARAMETERS, maxFeeAtoms: 1_000_000n }, [out(htlc, 300_000n)]),
    inputs: [spend(wallet, "spend", { signature: null }, 1_000_000n)] }).requiredFeeAtoms;
  // Leave the change 545 atoms (one below dust): it is dropped and the fee absorbs it.
  const coin = 300_000n + probe.feeAtoms + 545n;
  const plan = prepareTransactionCall(changeIntent(coin, [out(htlc, 300_000n)]));
  assert.equal(plan.changeIndex, null);
  assert.equal(plan.intent.outputs.length, 1);
  assert.equal(plan.feeAtoms, coin - 300_000n);
  assert.ok(plan.feeAtoms >= without);
  // Exactly the dust limit is kept.
  const kept = prepareTransactionCall(changeIntent(coin + 1n, [out(htlc, 300_000n)]));
  assert.equal(kept.intent.outputs[kept.changeIndex].value, 546n);
  // Not enough for the fee even without change.
  assert.throws(() => prepareTransactionCall(changeIntent(300_000n + without - 1n, [out(htlc, 300_000n)])),
    /native inputs leave \d+ atoms after the outputs, but the fee needs \d+/);
  assert.throws(() => prepareTransactionCall({ ...changeIntent(1_000_000n, []), change: { output: { ...change, flags: 1, tokenId: "11".repeat(32) } } }),
    /change output must be native and spendable/);
});

test("a caller fee ceiling below the required fee rejects", () => {
  const need = prepareTransactionCall(changeIntent(1_000_000n, [out(htlc, 300_000n)])).feeAtoms;
  prepareTransactionCall(changeIntent(1_000_000n, [out(htlc, 300_000n)], { parameters: SPEC_FEE_PARAMETERS, maxFeeAtoms: need }));
  assert.throws(() => prepareTransactionCall(changeIntent(1_000_000n, [out(htlc, 300_000n)], { parameters: SPEC_FEE_PARAMETERS, maxFeeAtoms: need - 1n })),
    /exceeds the ceiling/);
});

test("measured invocation costs replace the static estimate", () => {
  const fee = { parameters: SPEC_FEE_PARAMETERS, maxFeeAtoms: 1_000_000n };
  const estimated = prepareTransactionCall(base(fee)).feeRequirement;
  const measured = prepareTransactionCall(base({ ...fee, invocationCu: { "0:0": 246n } })).feeRequirement;
  assert.ok(measured.linearCostCu < estimated.linearCostCu);
  assert.throws(() => prepareTransactionCall(base({ ...fee, invocationCu: { "0-0": 1n } })), /not input:witness/);
});

test("generated bindings compute the fee and the change", async () => {
  const { Htlc } = await loadBinding(htlc);
  const contract = new Htlc(htlc);
  const plan = contract.prepareClaim({ chainId: "44".repeat(32), prevTxid: "31".repeat(32), prevIndex: 1, coin: out(htlc, 500_000n),
    outputs: [out(wallet, 100_000n)], change: { output: change }, fee: { parameters: SPEC_FEE_PARAMETERS } },
  { signature: null, preimage: new Uint8Array(32) });
  assert.equal(plan.feeAtoms, plan.requiredFeeAtoms);
  assert.equal(plan.intent.outputs[1].value, 400_000n - plan.feeAtoms);
});

test("the Python planner fills change identically", (t) => {
  const python = pythonWith(["blake3"]);
  if (!python) return t.skip("set LOTUS_V2_PYTHON to a Python with python/requirements.txt");
  const cases = [changeIntent(1_000_000n, [out(htlc, 300_000n)]), changeIntent(1_000_000n, [out(htlc, 300_000n)], undefined, 0)];
  const probe = prepareTransactionCall(cases[0]);
  cases.push(changeIntent(300_000n + probe.feeAtoms + 545n, [out(htlc, 300_000n)]));
  const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(join(here, "..", "python"))})
from lotus_v2_transaction_runtime import prepare_transaction_call
out = []
for intent in json.loads(sys.stdin.read()):
    for item in [*intent["outputs"], *[i["coin"] for i in intent["inputs"]]]:
        item["value"] = int(item["value"])
    plan = prepare_transaction_call(intent)
    out.append({"fee": str(plan.fee_atoms), "change": plan.change_index, "txid": plan.txid,
                "values": [str(o["value"]) for o in plan.intent["outputs"]]})
print(json.dumps(out))
`;
  const run = spawnSync(python, ["-c", script], { input: JSON.stringify(cases, (_, v) => (typeof v === "bigint" ? v.toString() : v)), encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), cases.map((c) => {
    const plan = prepareTransactionCall(c);
    return { fee: String(plan.feeAtoms), change: plan.changeIndex, txid: plan.txid, values: plan.intent.outputs.map((o) => String(o.value)) };
  }));
});
