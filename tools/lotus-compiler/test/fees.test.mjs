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
  feeFloor,
  relayFee,
  transactionCost,
  staticInvocationCu,
  finalizeTransactionCall,
  prepareTransactionCall,
} from "../dist/transaction-runtime.js";
import { DEFAULT_MAX_FEE_MULTIPLE, feeRequirement } from "../dist/fees.js";
import { checkTransactionWireSize, MAX_TRANSACTION_BYTES } from "../dist/limits.js";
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

const vectorFile = new URL("../../lotus-v2-reference/vectors/fee_vectors.json", import.meta.url);
const vectors = JSON.parse(readFileSync(vectorFile));
assert.equal(vectors.schema, "lotus/fee-vectors/11");
const rates = (row) => ({
  relayAtomsPerKcu: BigInt(row.rate_per_kcu),
  floorAtomsPerKcu: BigInt(row.floor_rate_per_kcu),
  dustLimitAtoms: BigInt(row.dust_limit_atoms),
});
const launchRates = rates(vectors.rate_vectors.find((row) => row.name === "mainnet-block-1"));

test("the planner's wire parts cannot exceed the transaction size limit", () => {
  const payload = new Uint8Array(MAX_TRANSACTION_BYTES);
  assert.doesNotThrow(() => checkTransactionWireSize([payload]));
  assert.throws(() => checkTransactionWireSize([payload, Uint8Array.of(0)]), /maximum wire size/);
});

test("shared relay fee vectors", () => {
  assert.ok(vectors.fee_rule_vectors.length > 0);
  for (const row of vectors.fee_rule_vectors) {
    const fee = relayFee(BigInt(row.transaction_cost_cu), row.token_outputs, row.coins_spent, row.coins_created, rates(row));
    assert.equal(fee.minimumFeeAtoms, BigInt(row.fee_atoms));
    assert.equal(fee.tokenOutputBurnAtoms, BigInt(row.token_burn_atoms));
    assert.equal(fee.floorFeeAtoms, BigInt(row.floor_fee_atoms));
    assert.equal(fee.removalDiscountAtoms, BigInt(row.removal_discount_atoms));
  }
});

test("shared transaction cost and relay fee vectors", () => {
  assert.ok(vectors.vectors.length > 0);
  for (const row of vectors.vectors) {
    const wireBytes = unhex(row.transaction_hex).length;
    assert.equal(wireBytes, row.size_bytes, row.name);
    const cost = transactionCost(wireBytes, row.cost.invocation_charges_cu.map(BigInt));
    assert.equal(cost, BigInt(row.cost.transaction_cost_cu), row.name);
    const fee = relayFee(cost, row.token_outputs, row.coins_spent, row.coins_created, rates(row.inputs));
    assert.equal(fee.minimumFeeAtoms, BigInt(row.relay_fee_atoms), row.name);
  }
});

test("the Python fee helpers match the shared fee rules and serialized transaction vectors", (t) => {
  const python = pythonWith();
  if (!python) return t.skip("set LOTUS_V2_PYTHON to a Python interpreter");
  const code = `
import json, sys
from pathlib import Path
from lotus_v2_fees import fee_policy, fee_requirement

vectors = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))

def equal(actual, expected, label):
    if actual != int(expected):
        raise AssertionError(f"{label}: expected {expected}, got {actual}")

def check(row, rates, wire_bytes, charges, cost_cu, fee_atoms, label):
    policy = fee_policy({"parameters": {
        "relayAtomsPerKcu": rates["rate_per_kcu"],
        "floorAtomsPerKcu": rates["floor_rate_per_kcu"],
        "dustLimitAtoms": rates["dust_limit_atoms"],
    }})
    # Feed the vector's charges independently from its spent and created coin counts.
    shape = {
        "wireBytes": wire_bytes,
        "inputs": [{"kind": "spend", "scriptCosts": []}] * row["coins_spent"]
                  + [{"kind": "mint", "scriptCosts": list(map(int, charges))}],
        "outputs": [{"burn": False}] * row["coins_created"] + [{"burn": True}],
    }
    fee = fee_requirement(shape, row["token_outputs"], policy)
    equal(fee["transactionCostCu"], cost_cu, f"{label} transaction cost")
    equal(fee["minimumFeeAtoms"], fee_atoms, f"{label} minimum fee")
    equal(fee["tokenOutputBurnAtoms"], row["token_burn_atoms"], f"{label} token burn")
    equal(fee["floorFeeAtoms"], row["floor_fee_atoms"], f"{label} floor fee")
    equal(fee["removalDiscountAtoms"], row["removal_discount_atoms"], f"{label} removal discount")
    return fee

for index, row in enumerate(vectors["fee_rule_vectors"]):
    label = f"fee rule {index} ({row['rate_vector']})"
    cost = row["transaction_cost_cu"]
    check(row, row, 0, [cost], cost, row["fee_atoms"], label)

for row in vectors["vectors"]:
    label = row["name"]
    wire_bytes, cost = len(bytes.fromhex(row["transaction_hex"])), row["cost"]
    equal(wire_bytes, row["size_bytes"], f"{label} wire width")
    fee = check(row, row["inputs"], wire_bytes, cost["invocation_charges_cu"], cost["transaction_cost_cu"],
                row["relay_fee_atoms"], label)
    equal(fee["costFeeAtoms"], row["cost_fee_atoms"], f"{label} cost fee")

print(f"Checked {len(vectors['fee_rule_vectors'])} fee rules and {len(vectors['vectors'])} serialized transactions")
`;
  const result = spawnSync(python, ["-B", "-c", code, fileURLToPath(vectorFile)], {
    cwd: join(here, "..", "python"), encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  t.diagnostic(result.stdout.trim());
});

test("shared fee floor and published rate vectors", () => {
  assert.ok(vectors.fee_floor_vectors.length > 0);
  assert.ok(vectors.rate_vectors.length > 0);
  for (const row of vectors.fee_floor_vectors) {
    const floor = feeFloor(BigInt(row.block_size_limit), BigInt(row.subsidy), BigInt(row.floor_base_per_kcu), BigInt(row.block_cost_cu));
    assert.equal(floor.numerator, BigInt(row.numerator));
    assert.equal(floor.denominator, BigInt(row.denominator));
    assert.equal(floor.ratePerKcu, BigInt(row.floor_rate_per_kcu));
    for (const tx of row.transactions) {
      assert.equal(floor.fee(BigInt(tx.transaction_cost_cu)), BigInt(tx.floor_fee_atoms));
    }
  }
  for (const row of vectors.rate_vectors) {
    const floor = feeFloor(BigInt(row.block_size_limit), BigInt(row.subsidy), BigInt(row.floor_base_per_kcu), BigInt(row.recent_block_cost));
    assert.equal(floor.ratePerKcu, BigInt(row.floor_rate_per_kcu));
    assert.equal(4000n * floor.numerator / floor.denominator, BigInt(row.rate_per_kcu));
  }
});

test("adds token dust headroom only to the wallet fee", () => {
  const shape = { wireBytes: 102, inputs: [{kind: "expired-spend", scriptCosts: []}], outputs: [{burn: false}] };
  const fee = feeRequirement(shape, 1, { parameters: launchRates });
  assert.equal(fee.requiredFeeAtoms, fee.minimumFeeAtoms + 200n);
  assert.equal(fee.maxFeeAtoms, BigInt(vectors.broadcast_fee_cap_multiple) * fee.minimumFeeAtoms);
  const native = feeRequirement(shape, 0, { parameters: launchRates });
  assert.equal(native.requiredFeeAtoms, native.minimumFeeAtoms);
});

test("the planner enforces the required fee and signs at that quote", () => {
  const fee = { parameters: launchRates };
  const needed = required(fee);
  const plan = prepareTransactionCall(base(fee, [out(wallet, 1_000_000n - needed)]));
  assert.equal(plan.requiredFeeAtoms, needed);
  assert.ok(plan.feeRequirement.transactionCostCu > 2n * BigInt(plan.projectedFullBytes));
  assert.equal(finalizeTransactionCall(plan, sign(plan)).wire.length, plan.projectedFullBytes);
});

test("the planner rejects fees above the ceiling unless the wallet raises it", () => {
  const fee = { parameters: launchRates };
  const need = required(fee);
  assert.equal(DEFAULT_MAX_FEE_MULTIPLE, BigInt(vectors.broadcast_fee_cap_multiple));
  prepareTransactionCall(base(fee, [out(wallet, 1_000_000n - DEFAULT_MAX_FEE_MULTIPLE * need)]));
  assert.throws(() => prepareTransactionCall(base(fee, [out(wallet, 1_000_000n - DEFAULT_MAX_FEE_MULTIPLE * need - 1n)])),
    /exceeds the ceiling of \d+ atoms/);
  prepareTransactionCall(base({ ...fee, maxFeeAtoms: 1_000_000n }, [out(wallet, 10_000n)]));
});

test("the planner enforces the published dust limit", () => {
  const fee = (dustLimitAtoms) => ({ parameters: { ...launchRates, dustLimitAtoms }, maxFeeAtoms: 1_000_000n });
  assert.throws(() => prepareTransactionCall(base(fee(10_000n), [out(wallet, 9999n)])), /below the dust limit of 10000/);
  prepareTransactionCall(base(fee(10_000n), [out(wallet, 10_000n)]));
  prepareTransactionCall(base(fee(100n), [out(wallet, 545n)]));
  prepareTransactionCall(base(fee(10_000n), [out(wallet, 10_000n), { ...out(wallet, 1n), flags: 2, paths: [] }]));
  assert.throws(() => prepareTransactionCall({ ...base(undefined), fee: undefined }), /fee policy required/);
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
  const fee = { parameters: launchRates };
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
launch_rates = {"relayAtomsPerKcu": 14800, "floorAtomsPerKcu": 3700, "dustLimitAtoms": 10000}
artifact, wallet = json.loads(sys.stdin.read())
out = lambda a, v: {"flags": 0, "value": v, "branches": [a["policy"]["root"]], "paths": [[0]]}
c = Htlc(artifact)
plan = c.prepareClaim({"chainId": "44" * 32, "prevTxid": "31" * 32, "prevIndex": 1, "coin": out(artifact, 20000),
  "otherInputs": [{"kind": "spend", "prevTxid": "21" * 32, "prevIndex": 0, "sequence": 0xffffffff, "coin": out(wallet, 900000),
     "pathIndex": 0, "witnesses": [{"artifact": wallet, "methodName": "spend", "args": {"signature": None}}]}],
  "outputs": [out(wallet, 800000)], "fee": {"parameters": launch_rates}}, {"signature": None, "preimage": bytes(32)})
print(json.dumps([r["key"] for r in plan.requests]))
try:
    c.prepareClaim({"chainId": "44" * 32, "prevTxid": "31" * 32, "prevIndex": 1, "coin": out(artifact, 20000),
      "outputs": [out(wallet, 19999)], "fee": {"parameters": launch_rates}}, {"signature": None, "preimage": bytes(32)})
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

test("the static VM charge follows P05's size pass", () => {
  // Wallet PUSH32 CHECKSIGVERIFY ONE: 35 bytes + PUSH32 2 + batched BIP340 150 + ONE 2.
  assert.equal(staticInvocationCu(unhex(wallet.methods[0].scriptHex), [64], 1, 1), 35n + 2n + 150n + 2n);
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
costs = {op: 210 if op == 0xbb else 150 if op == 0xbc else 49400 if op == 0xbd else 32000 if op == 0xc6 else (lambda c: lambda o, r: c.charge(o, r))(ops.get(op, DEFAULT_OP)) for op in ASSIGNED}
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
const changeIntent = (coin, outputs, fee = { parameters: launchRates }, index) => ({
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
});

test("change below the dust limit is dropped and paid as fee", () => {
  const probe = prepareTransactionCall(changeIntent(1_000_000n, [out(htlc, 300_000n)]));
  const without = prepareTransactionCall({ ...base({ parameters: launchRates, maxFeeAtoms: 1_000_000n }, [out(htlc, 300_000n)]),
    inputs: [spend(wallet, "spend", { signature: null }, 1_000_000n)] }).requiredFeeAtoms;
  // Leave the change one atom below the published dust limit: it is dropped and the fee absorbs it.
  const coin = 300_000n + probe.feeAtoms + launchRates.dustLimitAtoms - 1n;
  const plan = prepareTransactionCall(changeIntent(coin, [out(htlc, 300_000n)]));
  assert.equal(plan.changeIndex, null);
  assert.equal(plan.intent.outputs.length, 1);
  assert.equal(plan.feeAtoms, coin - 300_000n);
  assert.ok(plan.feeAtoms >= without);
  // Exactly the dust limit is kept.
  const kept = prepareTransactionCall(changeIntent(coin + 1n, [out(htlc, 300_000n)]));
  assert.equal(kept.intent.outputs[kept.changeIndex].value, launchRates.dustLimitAtoms);
  // Not enough for the fee even without change.
  assert.throws(() => prepareTransactionCall(changeIntent(300_000n + without - 1n, [out(htlc, 300_000n)])),
    /native inputs leave \d+ atoms after the outputs, but the fee needs \d+/);
  assert.throws(() => prepareTransactionCall({ ...changeIntent(1_000_000n, []), change: { output: { ...change, flags: 1, tokenId: "11".repeat(32) } } }),
    /change output must be native and spendable/);
});

test("a caller fee ceiling below the required fee rejects", () => {
  const need = prepareTransactionCall(changeIntent(1_000_000n, [out(htlc, 300_000n)])).feeAtoms;
  prepareTransactionCall(changeIntent(1_000_000n, [out(htlc, 300_000n)], { parameters: launchRates, maxFeeAtoms: need }));
  assert.throws(() => prepareTransactionCall(changeIntent(1_000_000n, [out(htlc, 300_000n)], { parameters: launchRates, maxFeeAtoms: need - 1n })),
    /exceeds the ceiling/);
});

test("measured invocation costs replace the static estimate", () => {
  const fee = { parameters: launchRates, maxFeeAtoms: 1_000_000n };
  const estimated = prepareTransactionCall(base(fee)).feeRequirement;
  const measured = prepareTransactionCall(base({ ...fee, invocationCu: { "0:0": 100n } })).feeRequirement;
  assert.ok(measured.transactionCostCu < estimated.transactionCostCu);
  assert.throws(() => prepareTransactionCall(base({ ...fee, invocationCu: { "0-0": 1n } })), /not input:witness/);
});

test("generated bindings compute the fee and the change", async () => {
  const { Htlc } = await loadBinding(htlc);
  const contract = new Htlc(htlc);
  const plan = contract.prepareClaim({ chainId: "44".repeat(32), prevTxid: "31".repeat(32), prevIndex: 1, coin: out(htlc, 500_000n),
    outputs: [out(wallet, 100_000n)], change: { output: change }, fee: { parameters: launchRates } },
  { signature: null, preimage: new Uint8Array(32) });
  assert.equal(plan.feeAtoms, plan.requiredFeeAtoms);
  assert.equal(plan.intent.outputs[1].value, 400_000n - plan.feeAtoms);
});

test("the Python planner fills change identically", (t) => {
  const python = pythonWith(["blake3"]);
  if (!python) return t.skip("set LOTUS_V2_PYTHON to a Python with python/requirements.txt");
  const cases = [changeIntent(1_000_000n, [out(htlc, 300_000n)]), changeIntent(1_000_000n, [out(htlc, 300_000n)], undefined, 0)];
  const probe = prepareTransactionCall(cases[0]);
  cases.push(changeIntent(300_000n + probe.feeAtoms + launchRates.dustLimitAtoms - 1n, [out(htlc, 300_000n)]));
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
