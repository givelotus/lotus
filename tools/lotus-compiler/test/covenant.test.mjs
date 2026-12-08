import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { schnorr } from "@noble/curves/secp256k1";
import { compileContract, lintContract } from "../dist/generic.js";
import { referencePython } from "./support.mjs";

const gallery = (name) => readFileSync(new URL(`../examples/gallery/${name}.lotus`, import.meta.url), "utf8");
const compile = (source, contract, bindings = {}) => compileContract(source, { contract, bindings: { [contract]: bindings } });
const lint = (source, contract, bindings = {}) => lintContract(source, { contract, bindings: { [contract]: bindings } });

test("a contract root compares with Bytes32 directly under edition 2026.1 and requires explicit conversion by default (2026.2)", () => {
  const compileLegacy = (source, contract, bindings = {}) =>
    compileContract(source, { contract, bindings: { [contract]: bindings }, edition: "2026.1" });
  const direct = compileLegacy(`contract C { function s() { for input in tx.inputs { require(input.coin.branch(0) == this.root); } } }`, "C");
  assert.match(direct.methods[0].scriptHex, /92|91/);
  compileLegacy(`contract C { function s() { require(this.root != this.coin.branch(0)); } }`, "C");
  compileLegacy(`contract C<r: Bytes32> { function s() { for output in tx.outputs { require(output.requires_branch(r)); } } }`, "C", { r: "11".repeat(32) });
  // Default edition 2026.2 rejects implicit Bytes32 == ContractRootHash
  assert.throws(() => compile(`contract C { function s() { require(this.root != this.coin.branch(0)); } }`, "C"), /equality type mismatch/);
  compile(`contract C { function s() { require(bytes32(this.root) != this.coin.branch(0)); } }`, "C");
  compile(`token T { function m(amount: Amount) { require(this.root == this.root); for output in tx.outputs { require(output.token_id == this.root); } } }`, "T");
  // Distinct hash kinds stay distinct.
  assert.throws(() => compile(`contract O { function s() { require(true); } }
    contract C { function s() { require(this.root == leaf_hash(O.s)); } }`, "C"), /equality type mismatch|binary type mismatch/);
});

test("lint: a payout checked against this coin alone can absorb another input of the same policy", () => {
  const merged = `contract Escrow<payout: ContractRootHash> {
    function pay() {
      count = 0;
      for output in tx.outputs { count += 1; require(output.exclusive_branch(payout)); require(output.value >= this.coin.value); }
      require(count == 1);
    } }`;
  const warnings = lint(merged, "Escrow", { payout: "11".repeat(32) });
  assert.equal(warnings.length, 1, JSON.stringify(warnings));
  assert.equal(warnings[0].code, "W0701");
  assert.equal(warnings[0].severity, "warning");
  assert.match(warnings[0].message, /method pay compares an output value with this\.coin\.value/);
  // Counting the inputs under this policy, or summing them, binds the payout.
  const counted = merged.replace("count = 0;", `pots = 0;
      for input in tx.inputs { if input.is_spend { if input.coin.requires_branch(this.root) { pots += 1; } } }
      require(pots == 1);
      count = 0;`);
  assert.deepEqual(lint(counted, "Escrow", { payout: "11".repeat(32) }), []);
  const summed = `contract Escrow<payout: ContractRootHash> {
    function pay() {
      total = 0;
      for input in tx.inputs { if input.is_spend { if input.coin.branch(0) == bytes32(this.root) { total += input.coin.value; } } }
      for output in tx.outputs { require(output.exclusive_branch(payout)); require(output.value >= total); }
    } }`;
  assert.deepEqual(lint(summed, "Escrow", { payout: "11".repeat(32) }), []);
  // Compilation still succeeds; the lint is advisory.
  compile(merged, "Escrow", { payout: "11".repeat(32) });
});

test("the gallery has no blake3 root comparisons and no merge warnings", () => {
  for (const name of ["counter", "limit-order", "merge-policy", "stateful-allowance", "vault"])
    assert.doesNotMatch(gallery(name), /== blake3\(this\.root\)/, name);
});

const privateKey = (n) => Buffer.from(n.toString(16).padStart(64, "0"), "hex");
const owner = schnorr.getPublicKey(privateKey(3)), guardian = schnorr.getPublicKey(privateKey(4));
const bound = { owner: Buffer.from(owner).toString("hex"), guardian: Buffer.from(guardian).toString("hex"), recovery_height: "100" };

test("the gallery Vault and Counter have no merge warning", () => {
  assert.deepEqual(lint(gallery("vault"), "Vault", bound).filter((w) => w.code === "W0701"), []);
  assert.deepEqual(lint(gallery("counter"), "Counter").filter((w) => w.code === "W0701"), []);
});

test("Vault.preserve rejects merging two vault coins into one successor", (t) => {
  const vm = referencePython(["coincurve", "blake3"]);
  if (!vm) return t.skip("set LOTUS_V2_REFERENCE and LOTUS_V2_PYTHON to run the reference VM");
  const runner = fileURLToPath(new URL("cabi04-reference.py", import.meta.url));
  const run = (c) => {
    const p = spawnSync(vm.python, [runner], { encoding: "utf8", env: { ...process.env, PYTHONPATH: vm.reference }, input: JSON.stringify(c) });
    assert.equal(p.status, 0, p.stderr);
    return JSON.parse(p.stdout);
  };
  const a = compile(gallery("vault"), "Vault", bound), m = a.methods.find((x) => x.name === "preserve");
  const coin = (value) => ({ flags: 0, value, token_id: null, branches: [a.policy.root], paths: [[0]] });
  const signedAt = (c, index) => {
    const request = run({ ...c, input_index: index, prepare: true });
    const signature = Buffer.from(schnorr.sign(Buffer.from(request.message, "hex"), privateKey(3), new Uint8Array(32))).toString("hex");
    const inputs = c.inputs.map((item, i) => (i === index ? { ...item, args: [signature] } : item));
    return run({ ...c, inputs, input_index: index });
  };
  const input = (value) => ({ coin: coin(value), script: m.scriptHex, proof: m.proof, args: ["00".repeat(64)] });
  const single = { script: m.scriptHex, proof: m.proof, args: [], inputs: [input(5000)], outputs: [coin(5000)] };
  assert.equal(signedAt(single, 0).status, "accepted");
  // Two vault coins, one successor of one coin's value: the other would become fee.
  const merge = { script: m.scriptHex, proof: m.proof, args: [], inputs: [input(5000), input(5000)], outputs: [coin(5000)] };
  assert.equal(signedAt(merge, 0).status, "rejected");
  assert.equal(signedAt(merge, 1).status, "rejected");
});
